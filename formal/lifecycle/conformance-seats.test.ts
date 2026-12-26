// The conformance block of Seats.tla against the server. JOIN_CHECKS: what
// revive() reads again after its last wait for the runner of the manager's OS
// user, driven through a real agent manager. One row for each fact: the revive
// is held at that wait, the fact changes, and the revive goes on.

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { OfficeState } from "../../shared/office-state.ts";
import * as agentFolder from "../../server/agent-folder.ts";
import { createAgentManager } from "../../server/agent-manager.ts";
import { createMember, deleteUserById } from "../../server/users.ts";
import { FakeBackend } from "../../server/test-support/fake-backend.ts";
import { isolateMember } from "../../server/test-support/member-host-fixture.ts";
import { parseConformanceBlock, stringSet } from "../tla-literal.ts";

const DEFS = parseConformanceBlock(
  readFileSync(join(import.meta.dir, "Seats.tla"), "utf8"),
);

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const undo of cleanups.splice(0).reverse()) await undo();
});

function folder(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "seats-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Three rooms and Alice, who has her own OS user.
async function office() {
  const tag = Math.random().toString(36).slice(2, 8);
  const [a, b, c] = ["a", "b", "c"].map((room) => `${room}-${tag}`);
  const made = createMember(`Seats${tag}`, { role: "member" });
  if (!made.ok) throw new Error(made.error);
  const alice = made.user.id;
  cleanups.push(() => deleteUserById(alice));
  const iso = await isolateMember(alice);
  cleanups.push(() => iso.dispose());

  const fake = new FakeBackend({
    session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
  });
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({
      rooms: [a, b, c].map((id) => ({
        id,
        name: id,
        prompt: null,
        canCloseWhenEmpty: true,
      })),
    }),
    initialRooms: [],
  });
  mgr.configureAgentTurnDeps();
  const added: string[] = [];
  mgr.onEvent((event) => {
    if (event.type === "agent_added") added.push(event.agent.id);
  });
  cleanups.push(async () => {
    for (const agent of mgr.getAllAgents()) await mgr.kill(agent.id);
  });

  const spawn = async (
    name: string,
    opts: { room?: string; desk?: number; userId?: string } = {},
  ) => {
    const info = await mgr.spawn(
      `${name}-${tag}`,
      folder(),
      "default",
      opts.desk,
      undefined,
      opts.room ?? a,
      undefined,
      "opencode/fake",
      "high",
      undefined,
      "opencode",
      undefined,
      opts.userId,
    );
    if (!info) throw new Error(`spawn ${name} failed`);
    return info;
  };
  // An agent of Alice's, killed in room a after one turn: its session has its
  // own folder, so a revive waits for her runner twice.
  const killed = async (name: string) => {
    const { id } = await spawn(name, { userId: alice });
    await mgr.sendMessage(id, "hello");
    await mgr.kill(id);
    return id;
  };
  return { mgr, fake, added, spawn, killed, iso, a, b, c, tag };
}
type Office = Awaited<ReturnType<typeof office>>;
type Revived = Awaited<ReturnType<Office["mgr"]["revive"]>>;

// The revives, all held at their last look at a folder while `during` runs,
// then let go together.
async function heldRevives(
  revives: (() => Promise<Revived>)[],
  during: () => unknown,
): Promise<Revived[]> {
  const gate = Promise.withResolvers<void>();
  const slot = new AsyncLocalStorage<{ looks: number; arrived: () => void }>();
  const real = agentFolder.agentCwdProblem;
  const spy = spyOn(agentFolder, "agentCwdProblem").mockImplementation(
    async (...args) => {
      const answer = await real(...args);
      const held = slot.getStore();
      if (held && ++held.looks === 2) {
        held.arrived();
        await gate.promise;
      }
      return answer;
    },
  );
  try {
    const running: Promise<Revived>[] = [];
    for (const revive of revives) {
      const at = Promise.withResolvers<void>();
      const run = slot.run({ looks: 0, arrived: at.resolve }, revive);
      running.push(run);
      await Promise.race([
        at.promise,
        run.then((r) => {
          throw new Error(`no second look: ${JSON.stringify(r)}`);
        }),
      ]);
    }
    await during();
    gate.resolve();
    return await Promise.all(running);
  } finally {
    gate.resolve();
    spy.mockRestore();
  }
}

type Row = {
  // The revive's target; room a, the agent's last room, when absent.
  room?: (o: Office) => string;
  desk?: number;
  change: (o: Office, id: string) => unknown;
  // The refusal's field, or none.
  field?: string;
  // A new revive after the change works: only the held one was out of date.
  retryWorks?: boolean;
};

const ROWS: Record<string, Row[]> = {
  entry: [
    {
      // Its last room is another one than the route checked the caller for.
      change: async (o, id) => {
        expect((await o.mgr.revive(id, o.a)).ok).toBe(true);
        o.mgr.moveAgent(id, o.b);
        await o.mgr.kill(id);
        expect(o.mgr.killedAgentLastRoomId(id)).toBe(o.b);
      },
      retryWorks: true,
    },
    {
      // Its folder is another one than the runner looked at.
      change: async (o, id) => {
        expect((await o.mgr.revive(id, o.a)).ok).toBe(true);
        const cwd = folder();
        await o.mgr.editAgent(id, { cwd });
        expect(o.mgr.getAgent(id)?.cwd).toBe(cwd);
        await o.mgr.kill(id);
      },
      retryWorks: true,
    },
  ],
  home: [
    {
      change: (o) => {
        const home = folder();
        o.iso.member.host.home = () => home;
      },
      retryWorks: true,
    },
  ],
  lastRoom: [{ room: (o) => o.b, change: (o) => closed(o, o.a) }],
  room: [
    { room: (o) => o.b, change: (o) => closed(o, o.b), field: "room" },
    // The last room of the list: no room is left at its index.
    { room: (o) => o.c, change: (o) => closed(o, o.c), field: "room" },
  ],
  desk: [
    {
      desk: 0,
      change: (o) => o.spawn("other", { desk: 0 }),
      field: "desk",
    },
  ],
  name: [
    {
      change: (o) => o.spawn("held", { room: o.b }),
      field: "name",
    },
  ],
};

function closed(o: Office, room: string) {
  o.mgr.closeRoom(room);
  expect(o.mgr.getRooms().some((r) => r.id === room)).toBe(false);
}

describe("JOIN_CHECKS: what a revive reads again after its wait", () => {
  it("lists the facts this file drives", () => {
    expect(stringSet(DEFS.get("JOIN_CHECKS")!, "JOIN_CHECKS")).toEqual(
      ["alive", ...Object.keys(ROWS)].sort(),
    );
  });

  it("alive: two revives of one agent give one agent with one session", async () => {
    const o = await office();
    const id = await o.killed("held");
    const sessions = o.fake.sessions.length;
    o.added.length = 0;
    const revive = () => o.mgr.revive(id, o.a);
    const answers = await heldRevives([revive, revive], () => {});
    expect(answers.map((r) => r.ok).sort()).toEqual([false, true]);
    expect(o.fake.sessions.length - sessions).toBe(1);
    expect(o.added).toEqual([id]);
    // The refused one hears what a revive of a live agent hears.
    const refused = answers.find((r) => !r.ok);
    expect(await revive()).toEqual(refused!);
  });

  for (const [fact, rows] of Object.entries(ROWS))
    rows.forEach((row, i) =>
      it(`${fact} (${i + 1}): a change in the wait refuses the revive`, async () => {
        const o = await office();
        const id = await o.killed("held");
        const room = row.room?.(o) ?? o.a;
        const revive = () => o.mgr.revive(id, room, row.desk);
        let sessions = 0;
        const [answer] = await heldRevives([revive], async () => {
          await row.change(o, id);
          sessions = o.fake.sessions.length;
          o.added.length = 0;
        });
        expect(answer.ok).toBe(false);
        expect(answer.ok ? undefined : answer.field).toBe(row.field as never);
        // Nothing of the refused revive stays, and the agent can come back.
        expect(o.fake.sessions.length).toBe(sessions);
        expect(o.added).toEqual([]);
        expect(o.mgr.getAgent(id)).toBeFalsy();
        expect(o.mgr.getKilledAgentSummaries().map((k) => k.id)).toContain(id);
        const retry = await revive();
        if (row.retryWorks) expect(retry.ok).toBe(true);
        // The change refuses a new revive too, with the same answer.
        else expect(retry).toEqual(answer);
      }),
    );

  it("two agents that name no desk get two seats", async () => {
    const o = await office();
    const ids = [await o.killed("one"), await o.killed("two")];
    const answers = await heldRevives(
      ids.map((id) => () => o.mgr.revive(id, o.a)),
      () => {},
    );
    expect(answers.map((r) => r.ok)).toEqual([true, true]);
    const desks = ids.map((id) => o.mgr.getAgent(id)!.desk);
    expect(new Set(desks).size).toBe(2);
  });
});
