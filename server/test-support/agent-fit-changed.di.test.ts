// Task d6e8b37e: the agent manager's onAgentFitChanged hook. The office marks
// a messaging route dead from it at once when its agent stops fitting (a
// kill, another manager, a move to Chat stop), so a revive never gives a
// route back silently. The hook must fire on every such change, after the
// change (getAgent already shows the new state, since the routes module
// re-reads the agent), and on nothing else.
//
// Task d2621657: its beforeAgentKill hook, which reads the agent as it leaves.
//
// Seam: createAgentManager with a FakeBackend and no restoreAgents.

import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeBackend } from "./fake-backend.ts";
import { OfficeState } from "../../shared/office-state.ts";
import { agentAccessOf } from "../../shared/agent-access.ts";
import { createAgentManager } from "../agent-manager.ts";
import { createMember, deleteUserById } from "../users.ts";

const users: string[] = [];
const folders: string[] = [];
afterEach(() => {
  for (const id of users.splice(0)) deleteUserById(id);
  for (const dir of folders.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function member(name: string): string {
  const made = createMember(name, { role: "member" });
  if (!made.ok) throw new Error(made.error);
  users.push(made.user.id);
  return made.user.id;
}

// What the hook saw: the id, and the agent as getAgent showed it then.
interface Seen {
  agentId: string;
  agent: { userId: string | null; access: string; roomId: string } | null;
}

async function setup(
  opts: { throws?: boolean; beforeAgentKill?: (agentId: string) => void } = {},
) {
  const room = `room-fit-${Math.random().toString(36).slice(2)}`;
  const alice = member(`FitAlice${room.slice(-6)}`);
  const bob = member(`FitBob${room.slice(-6)}`);
  const seen: Seen[] = [];
  const mgr = createAgentManager({
    resolveBackend: () =>
      new FakeBackend({
        session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
      }),
    officeState: new OfficeState({
      rooms: [
        { id: room, name: room, prompt: null },
        { id: `${room}-b`, name: `${room}-b`, prompt: null },
      ],
    }),
    initialRooms: [],
    beforeAgentKill: opts.beforeAgentKill,
    onAgentFitChanged: (agentId) => {
      const info = mgr.getAgent(agentId);
      seen.push({
        agentId,
        agent: info
          ? {
              userId: info.userId,
              access: agentAccessOf(info),
              roomId: info.roomId,
            }
          : null,
      });
      if (opts.throws) throw new Error("hook failed");
    },
  });
  mgr.configureAgentTurnDeps();
  const cwd = mkdtempSync(join(tmpdir(), "t-d6e8b37e-fit-"));
  folders.push(cwd);
  const info = await mgr.spawn(
    "Fit agent",
    cwd,
    "default",
    undefined,
    undefined,
    room,
    undefined,
    undefined,
    undefined,
    "Alice",
    "claude",
    undefined,
    alice,
  );
  if (!info) throw new Error("spawn failed");
  // The enabling condition: the agent is Alice's and above Chat stop.
  expect(mgr.getAgent(info.id)?.userId).toBe(alice);
  expect(agentAccessOf(mgr.getAgent(info.id)!)).not.toBe("chat");
  return { mgr, seen, id: info.id, alice, bob, room };
}

describe("onAgentFitChanged", () => {
  it("fires on a kill, after the agent left: getAgent shows it gone", async () => {
    const { mgr, seen, id } = await setup();
    seen.length = 0;
    await mgr.kill(id);
    expect(seen).toEqual([{ agentId: id, agent: null }]);
  });

  it("fires on a manager change, with the new manager in place", async () => {
    const { mgr, seen, id, bob } = await setup();
    seen.length = 0;
    const moved = await mgr.setManager(id, bob, "Bob", "Owner");
    expect(moved && typeof moved === "object" ? moved.userId : moved).toBe(bob);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((s) => s.agentId === id)).toBe(true);
    // The first call already sees the new manager.
    expect(seen[0].agent?.userId).toBe(bob);
  });

  it("fires on a move to Chat stop, with the new stop in place", async () => {
    const { mgr, seen, id } = await setup();
    seen.length = 0;
    const lowered = await mgr.setAccess(id, { access: "chat" });
    expect(lowered && typeof lowered === "object").toBe(true);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((s) => s.agentId === id)).toBe(true);
    expect(seen[0].agent?.access).toBe("chat");
  });

  it("does not fire on a turn's state updates; the same agent's access change then does", async () => {
    const { mgr, seen, id } = await setup();
    seen.length = 0;
    await mgr.sendMessage(id, "hello", "Alice");
    // The enabling condition: the turn ran and is over.
    expect(mgr.getAgentLogs(id).some((e) => e.kind === "text")).toBe(true);
    expect(seen).toEqual([]);
    // The positive control: the hook is wired in this manager.
    await mgr.setAccess(id, { access: "chat" });
    expect(seen.length).toBeGreaterThan(0);
  });

  // Task 9bc398c2: a route to an agent in a room its member cannot access is
  // dead (agent_out_of_rooms), so a move to another room is a fit change. A
  // move within the room changes the desk only.
  // MUTANT: the onAgentFitChanged filter without "roomId" (dies on the move);
  // one that fires on any agent_updated with a desk (dies on the desk move).
  it("fires on a move to another room, with the new room in place; a desk move in the same room does not fire", async () => {
    const { mgr, seen, id, room } = await setup();
    const roomB = `${room}-b`;
    seen.length = 0;
    const moved = mgr.placeAgent(id, roomB);
    expect(moved.ok).toBe(true);
    expect(mgr.getAgent(id)?.roomId).toBe(roomB);
    // The hook ran after the move: getAgent shows the new room.
    expect(seen.map((s) => [s.agentId, s.agent?.roomId])).toEqual([
      [id, roomB],
    ]);
    seen.length = 0;
    const desk = mgr.getAgent(id)!.desk;
    const other = desk === 0 ? 1 : 0;
    const shifted = mgr.placeAgent(id, roomB, other);
    // The enabling condition: the desk changed, the room did not.
    expect([
      shifted.ok,
      mgr.getAgent(id)?.desk,
      mgr.getAgent(id)?.roomId,
    ]).toEqual([true, other, roomB]);
    expect(seen).toEqual([]);
    // And back to the first room: it fires again.
    expect(mgr.placeAgent(id, room).ok).toBe(true);
    expect(seen.map((s) => [s.agentId, s.agent?.roomId])).toEqual([[id, room]]);
  });

  it("a hook that throws does not stop a manager change or a kill", async () => {
    const { mgr, seen, id, bob } = await setup({ throws: true });
    seen.length = 0;
    await mgr.setManager(id, bob, "Bob", "Owner");
    expect(mgr.getAgent(id)?.userId).toBe(bob);
    await mgr.kill(id);
    expect(mgr.getAgent(id)).toBeFalsy();
    expect(mgr.getKilledAgentSummaries().some((a) => a.id === id)).toBe(true);
    // The hook ran (and threw) on both.
    expect(seen.some((s) => s.agent?.userId === bob)).toBe(true);
    expect(seen.some((s) => s.agent === null)).toBe(true);
  });
});

describe("beforeAgentKill", () => {
  // MUTANTS: the hook after agents.delete; an await between the two; no catch
  // around the hook.
  it("runs once on a kill, while the agent is in its room, and nothing runs between it and the removal; a throw does not stop the kill", async () => {
    const calls: (string | undefined)[] = [];
    let after: unknown = "not read";
    const w = await setup({
      beforeAgentKill: (agentId) => {
        calls.push(w.mgr.getAgent(agentId)?.roomId);
        queueMicrotask(() => (after = w.mgr.getAgent(agentId)));
        throw new Error("hook failed");
      },
    });
    // A session and its consumer, so the kill has something to wait for.
    await w.mgr.sendMessage(w.id, "hello", "Alice");
    const roomB = `${w.room}-b`;
    expect(w.mgr.placeAgent(w.id, roomB).ok).toBe(true);
    expect(calls).toEqual([]);
    await w.mgr.kill(w.id);
    expect(calls).toEqual([roomB]);
    expect(after).toBeUndefined();
    expect(w.mgr.getKilledAgentSummaries().some((a) => a.id === w.id)).toBe(
      true,
    );
    // No agent, no leaving.
    await w.mgr.kill(w.id);
    expect(calls).toHaveLength(1);
  });
});
