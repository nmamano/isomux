// The conformance block of Seats.tla against the server. JOIN_CHECKS: what
// revive() reads again after its last wait for the runner of the manager's OS
// user, driven through a real agent manager. One row for each fact: the revive
// is held at that wait, the fact changes, and the revive goes on. JOIN_WAITS:
// what it waits for before those checks, driven with an old session that the
// test ends.

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { OfficeState } from "../../shared/office-state.ts";
import * as agentFolder from "../../server/agent-folder.ts";
import { localAgentFs, type AgentFs } from "../../server/agent-host.ts";
import { createAgentManager } from "../../server/agent-manager.ts";
import {
  claudeEnvFilePath,
  claudeVertexKeyFilePath,
} from "../../server/backends/claude/engine-env.ts";
import { createMember, deleteUserById } from "../../server/users.ts";
import {
  FakeBackend,
  type FakeSessionConfig,
} from "../../server/test-support/fake-backend.ts";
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

  // Read at the start of each session.
  const session: FakeSessionConfig = {
    onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }),
  };
  const fake = new FakeBackend({ session });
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
  // The events that move an agent between the live and the killed ones.
  const moves: string[] = [];
  const hear = (event: Parameters<Parameters<typeof mgr.onEvent>[0]>[0]) => {
    if (event.type === "agent_added") added.push(event.agent.id);
    if (/^(agent|killed_agent)_(added|removed)$/.test(event.type))
      moves.push(event.type);
  };
  mgr.onEvent(hear);
  cleanups.push(async () => {
    for (const old of fake.sessions) old.endStream();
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
  // The same agent, whose kill is still under way: its old session goes on
  // until endOld().
  const killing = async (name: string) => {
    session.hangOnClose = true;
    const { id } = await spawn(name, { userId: alice });
    await mgr.sendMessage(id, "hello");
    session.hangOnClose = false;
    const old = fake.sessionForAgent(id)!;
    const sessions = fake.sessions.length;
    moves.length = 0;
    const kill = mgr.kill(id);
    expect(old.closed).toBe(true);
    expect(old.processRunning).toBe(true);
    return {
      id,
      kill,
      endOld: () => old.endStream(),
      oldRuns: () => old.processRunning,
      opened: () => fake.sessions.length - sessions,
    };
  };
  return {
    ...{ mgr, fake, added, moves, hear, spawn, killed, killing },
    ...{ iso, a, b, c, tag },
  };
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

// `promise`'s answer, or "waits" when it has none after `ms`.
function soon<T>(promise: Promise<T>, ms = 1000): Promise<T | "waits"> {
  return Promise.race([
    promise,
    new Promise<"waits">((resolve) => setTimeout(resolve, ms, "waits")),
  ]);
}

// A revive that is past its last look at a folder: with nothing left to wait
// for, it has joined or was refused. Boxed, so that this does not await it.
async function pastItsLook(revive: () => Promise<Revived>) {
  const real = agentFolder.agentCwdProblem;
  const looked = Promise.withResolvers<void>();
  let looks = 0;
  const spy = spyOn(agentFolder, "agentCwdProblem").mockImplementation(
    async (...args) => {
      const answer = await real(...args);
      if (++looks === 2) looked.resolve();
      return answer;
    },
  );
  try {
    const answer = revive();
    expect(await soon(looked.promise)).toBeUndefined();
    for (let i = 0; i < 5; i++) await new Promise(setImmediate);
    return { answer };
  } finally {
    spy.mockRestore();
  }
}

describe("JOIN_WAITS: what a revive waits for before those checks", () => {
  const REMOVED = ["agent_removed", "killed_agent_added"];
  const BACK = ["agent_added", "killed_agent_removed"];

  it("lists the waits this file drives", () => {
    expect(stringSet(DEFS.get("JOIN_WAITS")!, "JOIN_WAITS")).toEqual(["kill"]);
  });

  it("kill: the revive joins after the old session's end and the kill's events", async () => {
    const o = await office();
    const k = await o.killing("held");
    const { answer } = await pastItsLook(() => o.mgr.revive(k.id, o.a));
    expect({ opened: k.opened(), moves: [...o.moves] }).toEqual({
      opened: 0,
      moves: [],
    });
    k.endOld();
    await k.kill;
    expect((await answer).ok).toBe(true);
    expect(o.moves).toEqual([...REMOVED, ...BACK]);
    expect(k.opened()).toBe(1);
    expect(o.mgr.getAgent(k.id)).toBeTruthy();
  });

  it("kill: the revive joins after the removal of the key files, the kill's caller does not wait for it", async () => {
    const o = await office();
    const removal = Promise.withResolvers<void>();
    cleanups.push(() => removal.resolve());
    const removed: string[] = [];
    const fs: AgentFs = {
      ...localAgentFs,
      rm: async (path, options) => {
        removed.push(path);
        await removal.promise;
        await localAgentFs.rm(path, options);
      },
    };
    Object.assign(o.iso.member.host, { fs });
    const k = await o.killing("held");
    k.endOld();
    expect(await soon(k.kill)).toBeUndefined();
    const root = o.iso.member.host.agentRoot();
    expect(removed.sort()).toEqual(
      [
        claudeEnvFilePath(root, k.id),
        claudeVertexKeyFilePath(root, k.id),
      ].sort(),
    );
    const { answer } = await pastItsLook(() => o.mgr.revive(k.id, o.a));
    // A session's start writes them again: none may start before.
    expect(k.opened()).toBe(0);
    removal.resolve();
    expect((await answer).ok).toBe(true);
    expect(k.opened()).toBe(1);
  });

  it("kill: the checks come after the wait", async () => {
    const o = await office();
    const k = await o.killing("held");
    const { answer } = await pastItsLook(() => o.mgr.revive(k.id, o.a, 0));
    await o.spawn("other", { desk: 0 });
    k.endOld();
    const refused = await answer;
    expect(refused.ok ? "joined" : refused.field).toBe("desk");
    expect(o.mgr.getAgent(k.id)).toBeFalsy();
  });

  it("kill: a revive that cannot work is refused at once", async () => {
    const o = await office();
    const k = await o.killing("held");
    await o.spawn("other", { desk: 0 });
    const refused = await soon(o.mgr.revive(k.id, o.a, 0));
    expect(refused).toMatchObject({ ok: false, field: "desk" });
    expect(k.oldRuns()).toBe(true);
  });

  it("kill: an old session that never ends holds the revive no longer than the kill", async () => {
    const o = await office();
    o.mgr._testSetConsumerDrainTimeout(200);
    const k = await o.killing("held");
    const answer = await soon(o.mgr.revive(k.id, o.a), 2000);
    expect(answer).toMatchObject({ ok: true });
    expect(k.oldRuns()).toBe(true);
    expect(o.moves).toEqual([...REMOVED, ...BACK]);
  });

  it("kill: one that throws lets the revive through", async () => {
    const o = await office();
    const k = await o.killing("held");
    cleanups.push(() => o.mgr.onEvent(o.hear));
    o.mgr.onEvent((event) => {
      if (event.type === "agent_removed") throw new Error("no listener");
      o.hear(event);
    });
    const thrown = k.kill.then(
      () => "ended",
      (err: Error) => err.message,
    );
    const { answer } = await pastItsLook(() => o.mgr.revive(k.id, o.a));
    k.endOld();
    expect(await thrown).toBe("no listener");
    expect(await soon(answer)).toMatchObject({ ok: true });
  });
});
