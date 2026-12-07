// Production GuardDeps adapter contract tests (T0, fakes). The adapter's
// ordinary lookups are owned by the route tests that use the live adapter;
// this file keeps the edges no route reaches: a dangling room, a null user,
// a corrupt app registry, and the manager lookup.

import { describe, it, expect } from "bun:test";
import {
  buildProductionGuardDeps,
  type GuardDepsLiveReaders,
} from "../identity/guard-deps.ts";
import type { Identity } from "../identity/index.ts";

function userIdentity(userId: string | null): Identity {
  return { scope: "user", userId, role: "member", capabilities: [] };
}

describe("guard-deps (unit): roomIdForAgent resolves the GLOBAL room id", () => {
  const readers: GuardDepsLiveReaders = {
    roomUser: (userId) =>
      userId === "u1" ? { role: "member", allowedRooms: ["r1"] } : null,
    isLobbyRoom: () => false,
    getAllAgents: () => [
      { id: "a1", roomId: "r1", userId: "u1" },
      { id: "a2", roomId: "r2", userId: "u2" },
      { id: "aDangling", roomId: "rGone", userId: null }, // roomId names no live room; unowned
    ],
    getRooms: () => [{ id: "r1" }, { id: "r2" }],
    // The killed list: "aDead" was spawned by u2 and is gone from the roster.
    // "a1" is LIVE and deliberately answers null here (the reader owns that
    // exclusion), so the two lookups can never both claim the same agent.
    killedAgentManagerUserId: (agentId) => (agentId === "aDead" ? "u2" : null),
    killedAgentLastRoomId: () => null,
    cronRunVisibleTo: () => false,
    memberIsolated: () => false,
    apiTokenHeardFrom: () => false,
    getUserByName: (name) => (name === "Nil" ? { id: "u1" } : null),
    getUserById: (userId) =>
      userId === "u-owner"
        ? { role: "owner" }
        : userId === "u1"
          ? { role: "member" }
          : null,
    listCronjobs: () => [
      { id: "j1", userId: "u7" },
      { id: "jNull", userId: null },
    ],
    listApps: () => [
      { name: "hello", userId: "u7" },
      { name: "orphan", userId: null },
    ],
    listWebhooks: () => [{ id: "wh_0000000000000001", userId: "u7" }],
  };
  const deps = buildProductionGuardDeps(readers);

  it("dangling roomId (names no live room) → null", () => {
    expect(deps.roomIdForAgent("aDangling")).toBeNull();
  });
  it("hasRoomAccess is false for a null userId", () => {
    expect(deps.hasRoomAccess(userIdentity("u1"), "r1")).toBe(true);
    expect(deps.hasRoomAccess(userIdentity(null), "r1")).toBe(false);
  });
  it("appOwnerUserId lets a corrupt registry THROW rather than answering null", () => {
    // Reading "no app has an owner" out of an unreadable registry would deny
    // every caller their own apps while looking like a permission decision.
    // The throw reaches the executor, which answers 500 registry_corrupt with
    // the registry's recovery advice.
    const boom = buildProductionGuardDeps({
      ...readers,
      listApps: () => {
        throw new Error("registry_corrupt");
      },
    });
    expect(() => boom.appOwnerUserId("hello")).toThrow("registry_corrupt");
  });
  it("agentManagerUserId resolves the agent's manager, null for unknown/unowned", () => {
    expect(deps.agentManagerUserId("a1")).toBe("u1");
    expect(deps.agentManagerUserId("a2")).toBe("u2");
    expect(deps.agentManagerUserId("aDangling")).toBeNull(); // unowned
    expect(deps.agentManagerUserId("ghost")).toBeNull(); // unknown
  });
});

// Task c7917a93: the single-agent lookups read one agent by id. A copy of
// the whole roster per lookup, inside the browser-extension re-check that
// ran per agent on every agent update, stalled the server for seconds.
describe("guard-deps (unit): single-agent lookups read the agent by id", () => {
  const agents = [
    {
      id: "a1",
      roomId: "r1",
      userId: "u1",
      spawnedByAgentId: "a0",
      privileged: true,
    },
    { id: "a2", roomId: "r2", userId: "u2" },
    { id: "aDangling", roomId: "rGone", userId: null },
  ];
  const base: GuardDepsLiveReaders = {
    roomUser: () => null,
    isLobbyRoom: () => false,
    getAllAgents: () => agents,
    getRooms: () => [{ id: "r1" }, { id: "r2" }],
    killedAgentManagerUserId: () => null,
    killedAgentLastRoomId: () => null,
    cronRunVisibleTo: () => false,
    memberIsolated: () => false,
    apiTokenHeardFrom: () => false,
    getUserByName: () => null,
    getUserById: () => null,
    userRecordById: (userId) =>
      userId === "u1"
        ? ({ id: "u1", role: "member", allowedRooms: ["r1"] } as never)
        : null,
    listCronjobs: () => [],
    listApps: () => [],
    listWebhooks: () => [],
  };
  const ids = ["a1", "a2", "aDangling", "ghost"];
  const answers = (deps: ReturnType<typeof buildProductionGuardDeps>) =>
    ids.map((id) => ({
      id,
      fit: deps.agentFitTarget?.(id),
      manager: deps.agentManagerOf?.(id),
      room: deps.roomIdForAgent(id),
      spawner: deps.agentSpawnerAgentId(id),
      managerUser: deps.agentManagerUserId(id),
    }));

  it("gives the roster's answers with getAgent and never copies the roster", () => {
    let rosterReads = 0;
    let byIdReads = 0;
    const byId = buildProductionGuardDeps({
      ...base,
      getAllAgents: () => {
        rosterReads++;
        return agents;
      },
      getAgent: (agentId) => {
        byIdReads++;
        return agents.find((a) => a.id === agentId);
      },
    });
    const viaRoster = answers(buildProductionGuardDeps(base));
    // The fixture reaches every branch: a fit target with a manager, an
    // unknown agent, a dangling room, a spawner.
    expect(viaRoster[0]).toMatchObject({
      room: "r1",
      spawner: "a0",
      managerUser: "u1",
      manager: { id: "u1" },
      fit: { roomId: "r1" },
    });
    expect(viaRoster[2].room).toBeNull();
    expect(viaRoster[3]).toMatchObject({ fit: null, managerUser: null });
    expect(answers(byId)).toEqual(viaRoster);
    expect({ rosterReads, byIdReads: byIdReads > 0 }).toEqual({
      rosterReads: 0,
      byIdReads: true,
    });
  });
});
