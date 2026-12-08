// The store's message flights (task 57e942cd): each agent_message_flight
// frame appends { id, from, to }; the office view draws each id once. The
// list keeps the newest MAX_FLIGHTS, and ids keep counting after the cap
// drops the oldest, so a view never takes a new send for one it drew.

import { describe, it, expect } from "bun:test";
import { reducer, initialState, MAX_FLIGHTS, type AppState } from "./store.tsx";

type Action = Parameters<typeof reducer>[1];
const run = (state: AppState, ...actions: unknown[]) =>
  actions.reduce<AppState>((s, a) => reducer(s, a as Action), state);
const flight = (from: string, to: string) => ({
  type: "agent_message_flight",
  fromAgentId: from,
  toAgentId: to,
});

describe("message flights", () => {
  it("appends each send with the next id, oldest first", () => {
    const s = run(initialState, flight("a1", "a2"), flight("a2", "a1"));
    expect(s.flights).toEqual([
      { id: 1, from: "a1", to: "a2" },
      { id: 2, from: "a2", to: "a1" },
    ]);
  });

  it("keeps the newest MAX_FLIGHTS, and ids keep counting past the cap", () => {
    const sends = Array.from({ length: MAX_FLIGHTS + 3 }, (_, i) =>
      flight(`a${i}`, `b${i}`),
    );
    const s = run(initialState, ...sends);
    expect(s.flights.map((f) => f.id)).toEqual(
      Array.from({ length: MAX_FLIGHTS }, (_, i) => i + 4),
    );
    expect(s.flights.at(-1)).toEqual({
      id: MAX_FLIGHTS + 3,
      from: `a${MAX_FLIGHTS + 2}`,
      to: `b${MAX_FLIGHTS + 2}`,
    });
    // One more after the cap: the next id, not a reused one.
    expect(run(s, flight("x", "y")).flights.at(-1)?.id).toBe(MAX_FLIGHTS + 4);
  });

  it("a full_state and an agent_outbound log entry add no flight", () => {
    const s = run(
      initialState,
      {
        type: "full_state",
        agents: [
          { id: "a1", name: "One", roomId: "r1" },
          { id: "a2", name: "Two", roomId: "r1" },
        ],
        recentCwds: [],
        office: { prompt: null, name: null },
        rooms: [{ id: "r1", name: "Room" }],
        killedAgents: [],
        interactions: [],
      },
      {
        type: "log_entry",
        entry: {
          id: "e1",
          agentId: "a1",
          timestamp: 1,
          kind: "agent_outbound",
          content: "hi",
          metadata: { recipient_agent_id: "a2" },
        },
      },
    );
    expect(s.flights).toEqual([]);
  });
});
