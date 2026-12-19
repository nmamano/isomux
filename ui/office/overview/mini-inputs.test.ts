// What one small room of the office overview draws (task 6edb6b07, agreed at
// the design): one selector feeds both the small room's state override and
// its memo compare. Both directions matter: a compare that misses an input
// leaves a small room stale (an agent that started work still idle in it),
// and one that sees unrelated changes re-renders every small room on each
// log line, which is the cost the cheap small room exists to avoid.
//
// The states come from the real reducer, so "the same object" means what the
// store really keeps: agent_updated keeps every other agent's object.

import { describe, expect, it } from "bun:test";
import { miniRoomInputs, sameMiniInputs } from "./mini-inputs.ts";
import { initialState, reducer, type AppState } from "../../store.tsx";
import { BACK_SEAT_BASE } from "../../../shared/desks.ts";
import {
  LOBBY_ROOM_ID,
  type AgentInfo,
  type PresenceInfo,
} from "../../../shared/types.ts";

type Action = Parameters<typeof reducer>[1];
const run = (state: AppState, ...actions: unknown[]) =>
  actions.reduce<AppState>((s, a) => reducer(s, a as Action), state);

const agent = (id: string, roomId: string, desk: number) =>
  ({
    id,
    name: `Agent ${id}`,
    roomId,
    desk,
    state: "idle",
    outfit: { color: "#4A90D9" },
  }) as unknown as AgentInfo;

const base = run(initialState, {
  type: "full_state",
  agents: [
    agent("a1", "r1", 0),
    agent("a2", "r1", BACK_SEAT_BASE),
    agent("b1", "r2", 0),
    agent("desk", LOBBY_ROOM_ID, 0),
  ],
  rooms: [
    { id: "r1", name: "One", prompt: null, canCloseWhenEmpty: true },
    { id: "r2", name: "Two", prompt: null, canCloseWhenEmpty: true },
  ],
  office: { name: "Office" },
  recentCwds: [],
  killedAgents: [],
  interactions: [],
});

const presence = (id: string, roomId: string): PresenceInfo => ({
  connectionId: id,
  userId: `u-${id}`,
  username: id,
  device: null,
  avatarColor: "#4a90d9",
  avatarVariant: "classic",
  currentRoomId: roomId,
  focusedAgentId: null,
  viewMode: "office",
});

const openTask = (id: string) =>
  ({
    id,
    title: id,
    status: "open",
    priority: "P2",
  }) as unknown as AppState["tasks"][number];

const updated = (agentId: string, changes: Partial<AgentInfo>) => ({
  type: "agent_updated",
  agentId,
  changes,
});

function same(roomId: string, after: AppState): boolean {
  return sameMiniInputs(
    miniRoomInputs(base, roomId),
    miniRoomInputs(after, roomId),
  );
}

describe("a room's small room", () => {
  it("reads two selections of one state as the same", () => {
    expect(same("r1", base)).toBe(true);
  });

  it("stays the same through changes it does not draw", () => {
    const cases: [string, AppState][] = [
      [
        "another room's agent works",
        run(base, updated("b1", { state: "thinking" })),
      ],
      [
        "its back-seat agent works",
        run(base, updated("a2", { state: "thinking" })),
      ],
      [
        "a message flies",
        run(base, {
          type: "agent_message_flight",
          fromAgentId: "a1",
          toAgentId: "b1",
        }),
      ],
      [
        "another room is renamed",
        run(base, { type: "room_renamed", roomId: "r2", name: "Deux" }),
      ],
      [
        "a member stands in another room",
        { ...base, presences: [presence("c1", "r2")] },
      ],
      [
        "another room's agent needs attention",
        { ...base, needsAttention: new Set(["b1"]) },
      ],
      ["a chat opens", run(base, { type: "focus", agentId: "b1" })],
    ];
    const seen = cases.map(([what, after]) => [what, same("r1", after)]);
    expect(seen).toEqual(cases.map(([what]) => [what, true]));
  });

  it("differs on each change it draws", () => {
    const cases: [string, AppState][] = [
      ["its agent works", run(base, updated("a1", { state: "thinking" }))],
      ["its agent is renamed", run(base, updated("a1", { name: "New name" }))],
      [
        "it is renamed",
        run(base, { type: "room_renamed", roomId: "r1", name: "Uno" }),
      ],
      [
        "an agent sits at its desks",
        run(base, updated("b1", { roomId: "r1", desk: 3 })),
      ],
      ["a member stands in it", { ...base, presences: [presence("c1", "r1")] }],
      [
        "its agent needs attention",
        { ...base, needsAttention: new Set(["a1"]) },
      ],
      // The wall's task board draws a note per open task, up to two
      // (Walls' taskCount, office-wide).
      ["a task opens", { ...base, tasks: [openTask("t1")] }],
    ];
    const seen = cases.map(([what, after]) => [what, same("r1", after)]);
    expect(seen).toEqual(cases.map(([what]) => [what, false]));
  });
});

describe("the Lobby's small room", () => {
  it("differs when the receptionist changes or a room's front agent changes state (the lobby's star)", () => {
    const cases: [string, AppState][] = [
      [
        "the receptionist works",
        run(base, updated("desk", { state: "thinking" })),
      ],
      [
        "a front agent changes state",
        run(base, updated("b1", { state: "thinking" })),
      ],
    ];
    const seen = cases.map(([what, after]) => [
      what,
      same(LOBBY_ROOM_ID, after),
    ]);
    expect(seen).toEqual(cases.map(([what]) => [what, false]));
  });

  it("stays the same when only a back-seat agent changes", () => {
    expect(
      same(LOBBY_ROOM_ID, run(base, updated("a2", { state: "thinking" }))),
    ).toBe(true);
  });
});
