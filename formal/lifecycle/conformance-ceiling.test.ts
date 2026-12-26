// The conformance block of Ceiling.tla against the server. JUDGED_AT_LANDING:
// what an access change, a move down, a manager change and the undo of a
// failed host move judge when they land. Each entry is driven through the
// real office: a change waits, a pack or a choice changes, and it goes on.

import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { setAgentHostMoveDeps } from "../../server/agent-host-move.ts";
import type { MoveOutResult } from "../../server/member-move-out.ts";
import {
  FakeBackend,
  type FakeSession,
} from "../../server/test-support/fake-backend.ts";
import {
  startTestServer,
  type TestServer,
} from "../../server/test-support/harness.ts";
import { isolateMember } from "../../server/test-support/member-host-fixture.ts";
import { getUserByName } from "../../server/users.ts";
import {
  agentAccessOf,
  grantAt,
  type AgentAccess,
} from "../../shared/agent-access.ts";
import { parseConformanceBlock, stringSet } from "../tla-literal.ts";

const DEFS = parseConformanceBlock(
  readFileSync(join(import.meta.dir, "Ceiling.tla"), "utf8"),
);

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const undo of cleanups.splice(0).reverse()) await undo();
});

async function until(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await Bun.sleep(2);
  }
}

interface Person {
  id: string;
  name: string;
}

// Morgan owns the office. Alice and Casey are members with no pack; with
// `isolated`, Alice has her own OS user, so an agent that passes between her
// and another member moves between hosts.
async function office(opts: { isolated?: boolean } = {}) {
  // A turn stays open until the office ends it.
  const fakeBackend = new FakeBackend({
    storedSessionState: "durable",
    session: {
      onSend: (_t, _a, s) => s.push({ kind: "assistant_text", text: "..." }),
      abortInPlace: true,
    },
  });
  const srv: TestServer = await startTestServer({ fakeBackend });
  cleanups.push(() => srv.stop());
  const am = srv.agentManager;
  const room = am.getRooms()[0].id;
  const owner = await srv.seedOwner("Morgan");
  const member = async (name: string): Promise<Person> => {
    const { username } = await srv.seedMember(name);
    return { id: getUserByName(username)!.id, name: username };
  };
  const alice = await member("Alice");
  const casey = await member("Casey");

  const put = async (path: string, body: unknown): Promise<number> => {
    const res = await srv.http(path, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      rawSessionId: owner.rawSessionId,
    });
    await res.text();
    return res.status;
  };
  // A pack save; the agents' moves down are queued when it answers.
  const save = async (who: Person, agentCeiling: AgentAccess) =>
    expect(
      await put(`/api/users/${who.name}/access`, {
        allowedRooms: [room],
        pack: { areas: { agents: "write" }, agentCeiling },
      }),
    ).toBe(200);
  for (const who of [alice, casey])
    expect(
      await put(`/api/users/${who.name}/access`, { allowedRooms: [room] }),
    ).toBe(200);
  if (opts.isolated) {
    const iso = await isolateMember(alice.id);
    cleanups.push(() => iso.dispose());
  }

  const folder = realpathSync(mkdtempSync(join(tmpdir(), "ceiling-")));
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }));
  const agent = await am.spawn(
    "Worker",
    folder,
    "default",
    undefined,
    undefined,
    room,
    undefined,
    undefined,
    undefined,
    alice.name,
    "claude",
    undefined,
    alice.id,
  );
  if (!agent) throw new Error("spawn failed");
  const { id } = agent;
  const now = () => {
    const info = am.getAgent(id)!;
    return { access: agentAccessOf(info), manager: info.userId };
  };
  expect(now()).toEqual({ access: "standard", manager: alice.id });
  const sessions = () =>
    fakeBackend.sessions.filter((s) => s.opts.agentId === id);

  return {
    am,
    id,
    alice,
    casey,
    save,
    now,
    give: (to: Person) => put(`/api/agents/${id}/manager`, { userId: to.id }),
    liveStops: () =>
      sessions()
        .filter((s) => !s.closed)
        .map((s) => s.opts.access ?? "standard"),
    // The agent in a turn.
    turn: async (): Promise<FakeSession> => {
      void am.sendMessage(id, "long job", "Morgan").catch(() => {});
      await until(
        () => am.getAgent(id)?.state === "thinking" && sessions().length > 0,
        "a running turn",
      );
      return sessions().at(-1)!;
    },
    // Every access change asked for so far has landed. Under Standard this
    // one changes nothing itself.
    settled: () => am.setPrivileged(id, false),
  };
}
type Office = Awaited<ReturnType<typeof office>>;

// The agent's next move down waits for its turn to stop, still at Standard. A
// second stop of the turn (a host move's hold) lets it go on: the hold waits
// for the turn's end.
async function heldAbort(o: Office) {
  const running = await o.turn();
  const gate = Promise.withResolvers<void>();
  cleanups.push(() => gate.resolve());
  let stopAtHold: AgentAccess | null = null;
  running.abort = () => {
    running.abortCount++;
    if (running.abortCount === 1) return gate.promise;
    stopAtHold ??= o.now().access;
    gate.resolve();
    return Promise.resolve();
  };
  return {
    // The agent's stop when a host move held it.
    stopAtHold: () => stopAtHold,
    waits: () => until(() => running.abortCount > 0, "the abort"),
    release: () => gate.resolve(),
  };
}

// The files of a move between hosts: `copying` runs while they are copied.
// With `pinsFail` the move to the office fails after that, before the agent
// has its new manager.
function hostMove(opts: {
  copying: () => Promise<unknown>;
  pinsFail?: boolean;
}): void {
  setAgentHostMoveDeps({
    cwdProblem: async () => null,
    officeFolder: () => "fits",
    planOut: () => ({}) as never,
    transferOut: async () => {
      await opts.copying();
      return {
        pins: [],
        left: [],
        undo: () => {},
        done: () => {},
        removeMemberCopy: async () => {},
      } as unknown as MoveOutResult;
    },
    applyPins: () => {
      if (opts.pinsFail) throw new Error("stand-in pin write failed");
    },
    appsLeave: async () => [],
    appsArrive: () => {},
    removeShareFiles: () => {},
  });
  cleanups.push(() => setAgentHostMoveDeps(null));
}

const ROWS: Record<string, [string, () => Promise<void>][]> = {
  ceiling: [
    [
      "a change that waits behind another lands at the pack saved in between",
      async () => {
        const o = await office();
        // The first change has landed and waits for the old session to end.
        const running = await o.turn();
        const end = running.close.bind(running);
        running.close = () => {};
        cleanups.push(end);
        const first = o.am.setAccess(o.id, grantAt("office"));
        const second = o.am.setAccess(o.id, grantAt("standard"));
        await until(() => o.now().access === "office", "the first change");
        await o.save(o.alice, "office");
        end();
        // A start above the ceiling rejects; the stop below tells it.
        await Promise.allSettled([first, second]);
        await o.settled();
        expect(o.now().access).toBe("office");
        // It runs: a session above the ceiling is refused.
        expect(o.liveStops()).toEqual(["office"]);
      },
    ],
  ],
  stop: [
    [
      "a pack save's move down leaves the member's lower choice",
      async () => {
        const o = await office();
        const held = await heldAbort(o);
        const chat = o.am.setAccess(o.id, grantAt("chat"));
        await held.waits();
        expect(o.now().access).toBe("standard");
        await o.save(o.alice, "office");
        held.release();
        await chat;
        await o.settled();
        expect(o.now().access).toBe("chat");
      },
    ],
  ],
  manager: [
    [
      "a pack saved while the agent moves down for its new manager holds",
      async () => {
        const o = await office();
        await o.save(o.casey, "office");
        const held = await heldAbort(o);
        const given = o.give(o.casey);
        await held.waits();
        await o.save(o.casey, "chat");
        expect(o.now()).toEqual({ access: "standard", manager: o.alice.id });
        held.release();
        expect(await given).toBe(200);
        await o.settled();
        expect(o.now()).toEqual({ access: "chat", manager: o.casey.id });
      },
    ],
    [
      "a pack saved while the agent's files move between hosts holds",
      async () => {
        const o = await office({ isolated: true });
        await o.save(o.casey, "office");
        hostMove({ copying: () => o.save(o.casey, "chat") });
        expect(await o.give(o.casey)).toBe(200);
        await o.settled();
        expect(o.now()).toEqual({ access: "chat", manager: o.casey.id });
      },
    ],
  ],
  undo: [
    [
      "a failed host move leaves the lower choice that landed while it ran",
      async () => {
        const o = await office({ isolated: true });
        await o.save(o.casey, "office");
        const held = await heldAbort(o);
        const chat = o.am.setAccess(o.id, grantAt("chat"));
        await held.waits();
        hostMove({ copying: () => chat, pinsFail: true });
        expect(await o.give(o.casey)).toBe(500);
        await o.settled();
        // The move began at Standard, before the choice landed.
        expect(held.stopAtHold()).toBe("standard");
        expect(o.now()).toEqual({ access: "chat", manager: o.alice.id });
      },
    ],
  ],
};

describe("JUDGED_AT_LANDING: what is judged when a change lands", () => {
  it("lists the entries this file drives", () => {
    expect(
      stringSet(DEFS.get("JUDGED_AT_LANDING")!, "JUDGED_AT_LANDING"),
    ).toEqual(Object.keys(ROWS).sort());
  });

  for (const [entry, rows] of Object.entries(ROWS))
    for (const [label, run] of rows) it(`${entry}: ${label}`, run);
});
