// A read of a past session (task cf2a3311, GitHub #112) in the store: the
// frames of open_log with a sessionId (matched by their request id) land in
// sessionReads for the agent and never in the agent's chat (logs) or its own
// load (logStreams). The agent's chat goes on as before while a read runs,
// loads or fails.

import { describe, expect, it } from "bun:test";
import { initialState, reducer, type AppState } from "./store.tsx";
import type { LogEntry } from "../shared/types.ts";

type Action = Parameters<typeof reducer>[1];
type FullState = Extract<Action, { type: "full_state" }>;

const A = "a1";
const B = "a2";
const entry = (id: string, agentId: string): LogEntry => ({
  id,
  agentId,
  timestamp: 1,
  kind: "text",
  content: `content-${id}`,
});
const lazyFullState = (agentIds: string[]): FullState =>
  ({
    type: "full_state",
    agents: agentIds.map((id) => ({ id, name: id, roomId: "r1" })),
    recentCwds: [],
    office: { prompt: null, name: null },
    rooms: [{ id: "r1", name: "Room" }],
    killedAgents: [],
    interactions: [],
    logsOnOpen: true,
    socketGen: 1,
  }) as unknown as FullState;
const framed = (id: string, agentId: string, requestId: string): Action => ({
  type: "log_entry",
  entry: entry(id, agentId),
  requestId,
});
const live = (id: string, agentId: string): Action => ({
  type: "log_entry",
  entry: entry(id, agentId),
});
const run = (state: AppState, actions: Action[]) =>
  actions.reduce(reducer, state);
const ids = (state: AppState, agentId: string) =>
  (state.logs.get(agentId) ?? []).map((e) => e.id);
const readIds = (state: AppState, agentId: string) =>
  (state.sessionReads.get(agentId)?.entries ?? []).map((e) => e.id);

// Agent A's chat shows h1 and h2 (its own load done), on a lazy socket.
function shown(): AppState {
  return run(reducer(initialState, lazyFullState([A, B])), [
    { type: "log_open_sent", agentId: A, requestId: "own" },
    framed("h1", A, "own"),
    framed("h2", A, "own"),
    { type: "log_open_done", agentId: A, requestId: "own" },
  ]);
}

describe("reducer: a read of a past session", () => {
  it("puts the read's frames in the read, once each and in order, and leaves the chat alone; a live entry meanwhile goes to the chat", () => {
    const before = shown();
    // Enabling condition: the chat shows its log.
    expect(ids(before, A)).toEqual(["h1", "h2"]);
    let s = reducer(before, {
      type: "session_read_sent",
      agentId: A,
      sessionId: "past",
      requestId: "read1",
    });
    expect(s.sessionReads.get(A)).toMatchObject({
      sessionId: "past",
      requestId: "read1",
      state: "loading",
    });
    s = run(s, [
      framed("p1", A, "read1"),
      live("h3", A),
      framed("p2", A, "read1"),
      // A frame sent twice (a resend after a reconnect): one copy.
      framed("p1", A, "read1"),
    ]);
    expect(readIds(s, A)).toEqual(["p1", "p2"]);
    expect(ids(s, A)).toEqual(["h1", "h2", "h3"]);
    expect(s.logStreams.get(A)?.state).toBe(before.logStreams.get(A)?.state);
    s = reducer(s, {
      type: "log_open_done",
      agentId: A,
      requestId: "read1",
    });
    expect(s.sessionReads.get(A)?.state).toBe("complete");
    expect(readIds(s, A)).toEqual(["p1", "p2"]);
    expect(ids(s, A)).toEqual(["h1", "h2", "h3"]);
    expect(s.logsComplete).toEqual(before.logsComplete);
  });

  it("keeps a read apart from the agent's own load running at the same time", () => {
    let s = run(reducer(initialState, lazyFullState([A])), [
      { type: "log_open_sent", agentId: A, requestId: "own" },
      {
        type: "session_read_sent",
        agentId: A,
        sessionId: "past",
        requestId: "read1",
      },
      framed("h1", A, "own"),
      framed("p1", A, "read1"),
      { type: "log_open_done", agentId: A, requestId: "read1" },
    ]);
    // The read's done does not end the own load.
    expect(s.logStreams.get(A)?.state).toBe("loading");
    expect(s.logStreams.get(A)?.replay.map((e) => e.id)).toEqual(["h1"]);
    s = reducer(s, { type: "log_open_done", agentId: A, requestId: "own" });
    expect(ids(s, A)).toEqual(["h1"]);
    expect(readIds(s, A)).toEqual(["p1"]);
    expect(s.sessionReads.get(A)?.state).toBe("complete");
  });

  it("a refused read says so and keeps the chat", () => {
    const s = run(shown(), [
      {
        type: "session_read_sent",
        agentId: A,
        sessionId: "past",
        requestId: "read1",
      },
      {
        type: "log_open_done",
        agentId: A,
        requestId: "read1",
        refused: true,
      },
    ]);
    expect(s.sessionReads.get(A)?.state).toBe("refused");
    expect(readIds(s, A)).toEqual([]);
    expect(ids(s, A)).toEqual(["h1", "h2"]);
    expect(s.logStreams.has(A)).toBe(true);
  });

  it("a new read replaces the old one, whose late frames and done are dropped; a close drops the read, and its late frames reach nothing", () => {
    let s = run(shown(), [
      {
        type: "session_read_sent",
        agentId: A,
        sessionId: "older",
        requestId: "read1",
      },
      framed("o1", A, "read1"),
      {
        type: "session_read_sent",
        agentId: A,
        sessionId: "past",
        requestId: "read2",
      },
      framed("o2", A, "read1"),
      {
        type: "log_open_done",
        agentId: A,
        requestId: "read1",
      },
      framed("p1", A, "read2"),
    ]);
    expect(s.sessionReads.get(A)).toMatchObject({
      sessionId: "past",
      requestId: "read2",
      state: "loading",
    });
    expect(readIds(s, A)).toEqual(["p1"]);
    expect(ids(s, A)).toEqual(["h1", "h2"]);

    s = run(s, [
      { type: "session_read_closed", agentId: A },
      framed("p2", A, "read2"),
      {
        type: "log_open_done",
        agentId: A,
        requestId: "read2",
      },
    ]);
    expect(s.sessionReads.has(A)).toBe(false);
    expect(ids(s, A)).toEqual(["h1", "h2"]);
  });

  it("a read of one agent leaves another agent's read alone", () => {
    const s = run(shown(), [
      {
        type: "session_read_sent",
        agentId: A,
        sessionId: "pa",
        requestId: "ra",
      },
      {
        type: "session_read_sent",
        agentId: B,
        sessionId: "pb",
        requestId: "rb",
      },
      framed("a1", A, "ra"),
      framed("b1", B, "rb"),
      { type: "session_read_closed", agentId: A },
    ]);
    expect(s.sessionReads.has(A)).toBe(false);
    expect(readIds(s, B)).toEqual(["b1"]);
    expect(ids(s, B)).toEqual([]);
  });
});
