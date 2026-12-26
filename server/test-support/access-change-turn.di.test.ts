// Access changes of one agent run one at a time (server/agent-manager.ts
// setAccess, setPrivileged, moveAccessDown). Each one is judged by its
// manager's agent ceiling at its turn, not when it was asked for (task
// 0ea00f09, formal/lifecycle/Ceiling.tla). The ceiling and the member records
// are real; the engine and the folder rules' answer are stand-ins. The
// orders between a pack save, a manager change and the queue are in
// formal/lifecycle/conformance-ceiling.test.ts, on the real office.

import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  agentAccessOf,
  CODEX_BELOW_STANDARD_MODELS,
  grantAt,
  type AgentAccess,
} from "../../shared/agent-access.ts";
import { OfficeState } from "../../shared/office-state.ts";
import type { AgentInfo } from "../../shared/types.ts";
import { createAgentManager } from "../agent-manager.ts";
import { engineRunsAccessHere } from "../backends/access-here.ts";
import { createMemberCeiling, type AccessMoveDown } from "../member-ceiling.ts";
import type { FolderAnswer } from "../policy/folders.ts";
import {
  createMember,
  deleteUserById,
  getUserById,
  updateUserById,
} from "../users.ts";
import { FakeBackend, type FakeSession } from "./fake-backend.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const undo of cleanups.splice(0).reverse()) await undo();
});

// Codex on this model runs only at Standard and above.
const STANDARD_ONLY = { agentType: "codex", model: "gpt-5.6-sol" } as const;
const ANY_STOP = { agentType: "claude", model: undefined } as const;
const CODEX_ANY_STOP = {
  agentType: "codex",
  model: CODEX_BELOW_STANDARD_MODELS[0],
} as const;

async function lane(
  opts: {
    engine?: typeof STANDARD_ONLY | typeof ANY_STOP | typeof CODEX_ANY_STOP;
    folder?: FolderAnswer;
  } = {},
) {
  const tag = Math.random().toString(36).slice(2, 8);
  const made = createMember(`Turn${tag}`, { role: "member" });
  if (!made.ok) throw new Error(made.error);
  const member = made.user.id;
  cleanups.push(() => deleteUserById(member));
  const folder = mkdtempSync(join(tmpdir(), "access-turn-"));
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }));

  // A turn stays open until the test ends it.
  const fake = new FakeBackend({
    session: {
      onSend: (_t, _a, s) => s.push({ kind: "assistant_text", text: "..." }),
      abortInPlace: true,
    },
  });
  const stops: AgentAccess[] = [];
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({
      rooms: [{ id: tag, name: tag, prompt: null }],
    }),
    initialRooms: [],
    eventSink: (event) => {
      if (event.type === "agent_updated" && event.changes.access)
        stops.push(event.changes.access);
    },
  });
  mgr.configureAgentTurnDeps();
  const ceiling = createMemberCeiling({
    getUserById,
    getAllAgents: () => mgr.getAllAgents(),
    engineRuns: (agent, access) =>
      engineRunsAccessHere(agent.agentType, access, agent.modelFamily || null),
    folderRefusal: () => opts.folder ?? null,
    setAccess: (id, grant) => mgr.moveAccessDown(id, grant),
  });
  mgr.setMemberCeilingClamp(ceiling.clampedGrant);
  cleanups.push(async () => {
    for (const agent of mgr.getAllAgents()) await mgr.kill(agent.id);
  });

  const engine = opts.engine ?? ANY_STOP;
  const agent = await mgr.spawn(
    `w-${tag}`,
    folder,
    "default",
    undefined,
    undefined,
    tag,
    undefined,
    engine.model,
    undefined,
    undefined,
    engine.agentType,
    undefined,
    member,
  );
  if (!agent) throw new Error("spawn failed");
  const id = agent.id;
  return {
    mgr,
    id,
    fake,
    // Every stop the agent got, in order.
    stops,
    stop: () => agentAccessOf(mgr.getAgent(id)!),
    // The member's record alone, as the save leaves it before it moves any
    // agent down.
    save: (agentCeiling: AgentAccess) => {
      const r = updateUserById(member, {
        pack: { areas: { agents: "write" }, agentCeiling },
      });
      expect(r.ok).toBe(true);
    },
    turn: async (): Promise<FakeSession> => {
      void mgr.sendMessage(id, "long job", "tester").catch(() => {});
      await until(
        () => mgr.getAgent(id)?.state === "thinking" && !!fake.sessions.at(-1),
        "a running turn",
      );
      return fake.sessions.at(-1)!;
    },
  };
}

// The running turn's stop, held until `release`. The engine reports the end of
// the turn at once.
function heldAbort(running: FakeSession) {
  const gate = Promise.withResolvers<void>();
  cleanups.push(() => gate.resolve());
  const abort = running.abort.bind(running);
  running.abort = async () => {
    await abort();
    running.push({ kind: "turn_completed", status: "interrupted" });
    await gate.promise;
  };
  return {
    waits: () => until(() => running.abortCount === 1, "the abort"),
    release: () => gate.resolve(),
  };
}

async function until(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await Bun.sleep(2);
  }
}

describe("a change lands at its manager's ceiling", () => {
  const rows: {
    ceiling: AgentAccess;
    folder?: FolderAnswer;
    asked: AgentAccess;
    lands: AgentAccess;
  }[] = [
    { ceiling: "office", asked: "privileged", lands: "office" },
    { ceiling: "office", asked: "chat", lands: "chat" },
    { ceiling: "web", asked: "folder", lands: "folder" },
    // The folder rules refuse the folder: Office, as a pack save.
    { ceiling: "web", folder: "refused", asked: "folder", lands: "office" },
    // They make no choice: no refusal, and the session gate decides.
    {
      ceiling: "web",
      folder: { failure: "policy_engine_error" },
      asked: "folder",
      lands: "folder",
    },
  ];
  for (const row of rows)
    it(`asked for ${row.asked} under ${row.ceiling}${row.folder ? `, folder rules: ${JSON.stringify(row.folder)}` : ""}: ${row.lands}`, async () => {
      const l = await lane({ folder: row.folder });
      l.save(row.ceiling);
      expect(l.stop()).toBe("standard");
      const answer = await l.mgr.setAccess(l.id, grantAt(row.asked));
      expect((answer as AgentInfo).access).toBe(row.lands);
      expect(l.stops).toEqual([row.lands]);
    });

  // MUTANT: the ceiling read only before the abort (dies: Web lands).
  it("reads the ceiling again after it stopped the running turn", async () => {
    const l = await lane();
    const held = heldAbort(await l.turn());
    const change = l.mgr.setAccess(l.id, grantAt("web"));
    await held.waits();
    l.save("office");
    held.release();
    // A start above the ceiling rejects; the stop below tells it.
    await Promise.allSettled([change]);
    expect(l.stops).toEqual(["office"]);
  });

  // MUTANT: the stop asked for compared with the agent's (dies: a new session).
  it("changes nothing, and lets the turn go on, when it lands at the agent's own stop", async () => {
    const l = await lane();
    l.save("office");
    await l.mgr.setAccess(l.id, grantAt("office"));
    const running = await l.turn();
    const sessions = l.fake.sessions.length;
    await l.mgr.setAccess(l.id, grantAt("privileged"));
    expect({
      stops: l.stops,
      newSessions: l.fake.sessions.length - sessions,
      aborts: running.abortCount,
      closed: running.closed,
    }).toEqual({ stops: ["office"], newSessions: 0, aborts: 0, closed: false });
  });

  // No swap follows the stop of the turn, so its end shows on the desk.
  // MUTANT: no endStopForSwap after the change (dies: thinking for good).
  it("ends the turn it stopped when the ceiling went back up and nothing lands", async () => {
    const l = await lane();
    await l.mgr.setAccess(l.id, grantAt("web"));
    const held = heldAbort(await l.turn());
    const sessions = l.fake.sessions.length;
    l.save("office");
    const change = l.mgr.setAccess(l.id, grantAt("privileged"));
    await held.waits();
    l.save("web");
    held.release();
    await change;
    expect({
      stops: l.stops,
      newSessions: l.fake.sessions.length - sessions,
    }).toEqual({ stops: ["web"], newSessions: 0 });
    await until(
      () => l.mgr.getAgent(l.id)?.state !== "thinking",
      "the end of the stopped turn",
    );
  });

  // MUTANT: the engine read only before the abort (dies: Office lands).
  it("reads the engine again after it stopped the running turn", async () => {
    const l = await lane({ engine: CODEX_ANY_STOP });
    const held = heldAbort(await l.turn());
    const change = l.mgr.setAccess(l.id, grantAt("office"));
    await held.waits();
    const edit = l.mgr.editAgent(l.id, { modelFamily: STANDARD_ONLY.model });
    await until(
      () => l.mgr.getAgent(l.id)?.modelFamily === STANDARD_ONLY.model,
      "the model edit",
    );
    held.release();
    const [answer] = await Promise.allSettled([change, edit]);
    expect(l.stops).toEqual([]);
    expect(answer).toMatchObject({ value: "engine_below_standard" });
  });

  // MUTANT: "down" read from the stop asked for (dies on the stops at the abort).
  for (const [label, raise] of [
    ["setAccess", (l: Lane) => l.mgr.setAccess(l.id, grantAt("privileged"))],
    ["setPrivileged", (l: Lane) => l.mgr.setPrivileged(l.id, true)],
  ] as const)
    it(`${label}: a raise that lands as a move down stops the running turn first`, async () => {
      const l = await lane();
      const running = await l.turn();
      const stopsAtAbort: AgentAccess[] = [];
      const abort = running.abort.bind(running);
      running.abort = () => {
        stopsAtAbort.push(l.stop());
        return abort();
      };
      l.save("office");
      await Promise.allSettled([raise(l)]);
      expect({
        stops: l.stops,
        stopsAtAbort,
        privileged: l.mgr.getAgent(l.id)?.privileged ?? false,
      }).toEqual({
        stops: ["office"],
        stopsAtAbort: ["standard"],
        privileged: false,
      });
    });
});
type Lane = Awaited<ReturnType<typeof lane>>;

// An engine that cannot run at the ceiling: the agent stays above it with no
// session until an owner acts, so a step down must still land.
describe("an agent whose engine cannot run at the ceiling", () => {
  // MUTANT: "cannot" refuses every change (dies: it stays Privileged).
  for (const [label, lower] of [
    ["setAccess", (l: Lane) => l.mgr.setAccess(l.id, grantAt("standard"))],
    ["setPrivileged", (l: Lane) => l.mgr.setPrivileged(l.id, false)],
  ] as const)
    it(`${label}: goes down from Privileged to Standard`, async () => {
      const l = await lane({ engine: STANDARD_ONLY });
      await l.mgr.setPrivileged(l.id, true);
      expect(l.stop()).toBe("privileged");
      l.save("office");
      expect(await lower(l)).toMatchObject({
        access: "standard",
        privileged: false,
      });
    });

  it("setAccess: a raise is refused and changes nothing", async () => {
    const l = await lane({ engine: STANDARD_ONLY });
    l.save("office");
    expect(await l.mgr.setAccess(l.id, grantAt("privileged"))).toBe(
      "engine_below_standard",
    );
    expect(l.stops).toEqual([]);
  });

  it("setPrivileged: a raise answers the agent as it is", async () => {
    const l = await lane({ engine: STANDARD_ONLY });
    l.save("office");
    expect(await l.mgr.setPrivileged(l.id, true)).toMatchObject({ id: l.id });
    expect({ stops: l.stops, stop: l.stop() }).toEqual({
      stops: [],
      stop: "standard",
    });
  });
});

describe("moveAccessDown", () => {
  // MUTANTS: `from` read when it was asked for (dies on the first row); the
  // move applied to a lower agent (dies on the others).
  for (const [before, from, end] of [
    ["web", "web", "office"],
    ["office", null, "office"],
    ["chat", null, "chat"],
  ] as const)
    it(`behind a change to ${before}: takes it from ${from ?? "nowhere"}`, async () => {
      const l = await lane();
      const first = l.mgr.setAccess(l.id, grantAt(before));
      const down = await l.mgr.moveAccessDown(l.id, grantAt("office"));
      await first;
      const { agent, from: took } = down as AccessMoveDown;
      expect({ access: agent.access, took }).toEqual({
        access: end,
        took: from,
      });
      expect(l.stop()).toBe(end);
    });
});
