// The store's chat logs: how entries land, load, clear and survive a
// reconnect.

import { describe, it, expect } from "bun:test";
import { reducer, initialState, type AppState } from "./store.tsx";
import { EMPTY_ROOM_CHAT } from "./room-chats-reducer.ts";
import { LOBBY_ROOM_ID } from "../shared/types.ts";
import { entry } from "./test-support/log-entry.ts";

type FullState = Extract<Parameters<typeof reducer>[1], { type: "full_state" }>;
const lazyFullState = (agentIds: string[], socketGen: number): FullState =>
  ({
    type: "full_state",
    agents: agentIds.map((id) => ({ id, name: id, roomId: "r1" })),
    recentCwds: [],
    office: { prompt: null, name: null },
    rooms: [{ id: "r1", name: "Room" }],
    killedAgents: [],
    interactions: [],
    logsOnOpen: true,
    socketGen,
  }) as unknown as FullState;
const run = (state: AppState, actions: Parameters<typeof reducer>[1][]) =>
  actions.reduce(reducer, state);

// The store reducer's `log_entries_batch` action (Phase 3d slice 2b).
// This is the first transport slice that changes transcript delivery from
// per-entry `log_entry` event replay to a single fetched batch, so the merge is
// the correctness core: a fetched historical batch and the live entries that
// arrive during an active run share ONE stream (keyed by `entry.agentId =
// cronjobRunStreamId(runId)`) and ONE id-dedupe map (`logEntryIds`). The batch
// must be equivalent to replaying each entry as a `log_entry` - append unseen
// ids, skip already-seen ones - so overlapping live entries are neither dropped
// nor duplicated. (cron.getRun's REST shape + 404 are covered server-side.)
describe("reducer: log_entries_batch", () => {
  const S = "cronrun-run1";

  it("merges a historical batch into the live stream without dropping or duplicating", () => {
    // A live entry arrived first (the active-run `log_entry` compat bridge).
    const live = entry("live-1", S, 100);
    const seeded = reducer(initialState, { type: "log_entry", entry: live });

    // The fetched batch overlaps the live entry and adds two historical ones.
    const merged = reducer(seeded, {
      type: "log_entries_batch",
      entries: [
        entry("hist-1", S, 50),
        live, // same id as the live entry - must be deduped, not duplicated
        entry("hist-2", S, 75),
      ],
    });

    const stream = merged.logs.get(S) ?? [];
    // Unseen entries appended in batch order; the duplicate live id is skipped.
    expect(stream.map((e) => e.id)).toEqual(["live-1", "hist-1", "hist-2"]);
    // The live entry object is preserved by reference (not dropped/replaced).
    expect(stream.find((e) => e.id === "live-1")).toBe(live);
    // The dedupe set tracks every id now in the stream.
    const seen = merged.logEntryIds.get(S);
    expect(seen?.has("live-1")).toBe(true);
    expect(seen?.has("hist-1")).toBe(true);
    expect(seen?.has("hist-2")).toBe(true);
    expect(seen?.size).toBe(3);
  });

  it("is a no-op (returns the same state) when every entry is already seen", () => {
    const live = entry("live-1", S, 100);
    const seeded = reducer(initialState, { type: "log_entry", entry: live });
    const after = reducer(seeded, {
      type: "log_entries_batch",
      entries: [live],
    });
    // Referential equality - a duplicate-only batch must not clone state.
    expect(after).toBe(seeded);
  });

  it("routes entries to their own streams by agentId", () => {
    const T = "cronrun-run2";
    const merged = reducer(initialState, {
      type: "log_entries_batch",
      entries: [entry("a", S, 1), entry("b", T, 2), entry("c", S, 3)],
    });
    expect((merged.logs.get(S) ?? []).map((e) => e.id)).toEqual(["a", "c"]);
    expect((merged.logs.get(T) ?? []).map((e) => e.id)).toEqual(["b"]);
  });
});

describe("reducer: clear_logs", () => {
  it("clears the agent's unread (needsAttention) dot along with its logs", () => {
    // The dot is per-client state; the server-broadcast clear_logs (fired by
    // new-conversation and every other conversation boundary) is what makes
    // ALL clients drop it - task 8d763325. Seed dots for two agents; the
    // cleared one loses its dot, the other keeps it.
    const seeded = {
      ...reducer(initialState, {
        type: "log_entry",
        entry: entry("e1", "agent-1", 100),
      }),
      needsAttention: new Set(["agent-1", "agent-2"]),
    };
    const after = reducer(seeded, { type: "clear_logs", agentId: "agent-1" });
    expect(after.logs.get("agent-1")).toEqual([]);
    expect(after.needsAttention.has("agent-1")).toBe(false);
    expect(after.needsAttention.has("agent-2")).toBe(true);
  });

  it("keeps the dot on a rollback clear (failed edit-fork restores the prior timeline)", () => {
    const seeded = {
      ...reducer(initialState, {
        type: "log_entry",
        entry: entry("e1", "agent-1", 100),
      }),
      needsAttention: new Set(["agent-1"]),
    };
    const after = reducer(seeded, {
      type: "clear_logs",
      agentId: "agent-1",
      rollback: true,
    });
    // Logs still clear (the server replays the restored entries right after)…
    expect(after.logs.get("agent-1")).toEqual([]);
    // …but the unseen-result dot survives: nothing was semantically retired.
    expect(after.needsAttention.has("agent-1")).toBe(true);
  });
});

// --- Chats that load when they open (task 9ebe887d slice 2) -----------------
// A lazy socket loads one chat per open_log. The replay frames carry the
// request id and land in the stream's buffer; live entries that come meanwhile
// show at once and are kept apart; log_open_done swaps replay ++ live in,
// replacing what the chat showed (a clear missed across a disconnect must not
// join two conversations). A full_state on the same socket is a
// re-projection: the streams stay.
describe("reducer: chats that load when they open", () => {
  const A = "agent-a";
  const B = "agent-b";
  const ids = (state: AppState, agentId: string) =>
    (state.logs.get(agentId) ?? []).map((e) => e.id);
  const replayed = (id: string, agentId: string, requestId: string) =>
    ({
      type: "log_entry",
      entry: entry(id, agentId, 1),
      requestId,
    }) as const;
  const live = (id: string, agentId: string) =>
    ({ type: "log_entry", entry: entry(id, agentId, 2) }) as const;

  // A lazy store that shows `held` for agent A, on socket 1.
  function shown(held: string[] = []): AppState {
    return run(reducer(initialState, lazyFullState([A, B], 1)), [
      ...held.map((id) => live(id, A)),
    ]);
  }

  it("a load keeps the chat on screen and buffers its replay; a frame of another request is ignored", () => {
    let s = shown(["h1"]);
    s = reducer(s, { type: "log_open_sent", agentId: A, requestId: "r1" });
    expect(s.logStreams.get(A)?.state).toBe("loading");
    s = run(s, [replayed("e1", A, "r1"), replayed("x1", A, "r0")]);
    expect(ids(s, A)).toEqual(["h1"]);
    expect(s.logStreams.get(A)?.replay.map((e) => e.id)).toEqual(["e1"]);
  });

  it("a live entry during the load shows at once, and log_open_done swaps in replay then live, once each, replacing what was shown", () => {
    let s = shown(["h1"]);
    s = run(s, [
      { type: "log_open_sent", agentId: A, requestId: "r1" },
      replayed("e1", A, "r1"),
      live("e3", A),
      replayed("e2", A, "r1"),
      // The same entry as a live frame and in the replay (a rollback re-sends
      // the old log live): one copy, at its replay place.
      live("e2", A),
    ]);
    expect(ids(s, A)).toEqual(["h1", "e3", "e2"]);
    s = reducer(s, { type: "log_open_done", agentId: A, requestId: "r1" });
    // h1 is not in the server's log any more: replaced, not merged.
    expect(ids(s, A)).toEqual(["e1", "e2", "e3"]);
    const stream = s.logStreams.get(A)!;
    expect(stream.state).toBe("complete");
    expect(stream.replay).toEqual([]);
    expect(stream.live).toEqual([]);
    // After the load, a live entry appends as before.
    s = reducer(s, live("e4", A));
    expect(ids(s, A)).toEqual(["e1", "e2", "e3", "e4"]);
  });

  it("a load with a tail ends recent; a done of another request is ignored", () => {
    let s = run(shown(), [
      { type: "log_open_sent", agentId: A, requestId: "r1", tail: 100 },
      replayed("e9", A, "r1"),
      { type: "log_open_done", agentId: A, requestId: "r0" },
    ]);
    expect(s.logStreams.get(A)?.state).toBe("loading");
    s = reducer(s, {
      type: "log_open_done",
      agentId: A,
      requestId: "r1",
      tail: 100,
    });
    expect(s.logStreams.get(A)?.state).toBe("recent");
    expect(ids(s, A)).toEqual(["e9"]);
  });

  it("a clear during the load empties both buffers and the chat, and the load goes on", () => {
    let s = run(shown(["h1"]), [
      { type: "log_open_sent", agentId: A, requestId: "r1" },
      replayed("old1", A, "r1"),
      live("old2", A),
      { type: "clear_logs", agentId: A },
    ]);
    const stream = s.logStreams.get(A)!;
    expect(stream.state).toBe("loading");
    expect(stream.replay).toEqual([]);
    expect(stream.live).toEqual([]);
    expect(ids(s, A)).toEqual([]);
    s = run(s, [
      replayed("new1", A, "r1"),
      { type: "log_open_done", agentId: A, requestId: "r1" },
    ]);
    expect(ids(s, A)).toEqual(["new1"]);
  });

  it("a refused load drops the stream and the chat's entries; a close drops the stream", () => {
    let s = run(shown(["h1"]), [
      { type: "log_open_sent", agentId: A, requestId: "r1" },
      {
        type: "log_open_done",
        agentId: A,
        requestId: "r1",
        refused: true,
      },
    ]);
    expect(s.logStreams.has(A)).toBe(false);
    expect(ids(s, A)).toEqual([]);

    s = run(s, [
      { type: "log_open_sent", agentId: B, requestId: "r2" },
      { type: "log_close_sent", agentId: B, requestId: "r2" },
    ]);
    expect(s.logStreams.has(B)).toBe(false);
  });

  it("a full_state on the same socket keeps every stream and chat of an agent still listed, and drops the others", () => {
    let s = run(shown(), [
      { type: "log_open_sent", agentId: A, requestId: "r1" },
      replayed("a1", A, "r1"),
      { type: "log_open_done", agentId: A, requestId: "r1" },
      { type: "log_open_sent", agentId: B, requestId: "r2", tail: 100 },
      replayed("b1", B, "r2"),
      { type: "log_open_done", agentId: B, requestId: "r2", tail: 100 },
    ]);
    // Neither chat is focused: a reconnect would keep at most the focused one.
    expect(s.focusedAgentId).toBeNull();
    s = reducer(s, lazyFullState([A], 1));
    expect(s.logStreams.get(A)?.state).toBe("complete");
    expect(ids(s, A)).toEqual(["a1"]);
    expect(s.logStreams.has(B)).toBe(false);
    expect(ids(s, B)).toEqual([]);
  });
});

// --- Recent then complete (task 9ebe887d slice 3) ----------------------------
// logsComplete names the agents whose rendered entries are the whole log, so a
// chat on screen reopens whole after a reconnect. Only a whole log_open_done
// sets it; anything that replaces or drops the entries drops it.
describe("reducer: which chats show their whole log", () => {
  const A = "agent-a";
  const B = "agent-b";
  // A whole load of `agentId` (request `rid`), or one with a tail.
  const load = (agentId: string, rid: string, tail?: number) =>
    [
      {
        type: "log_open_sent",
        agentId,
        requestId: rid,
        ...(tail !== undefined ? { tail } : {}),
      },
      {
        type: "log_entry",
        entry: entry(`${rid}-e`, agentId, 1),
        requestId: rid,
      },
      {
        type: "log_open_done",
        agentId,
        requestId: rid,
        ...(tail !== undefined ? { tail } : {}),
      },
    ] as Parameters<typeof reducer>[1][];
  const start = () => reducer(initialState, lazyFullState([A, B], 1));

  it("a whole load marks the chat whole; a load with a tail does not, and drops the mark", () => {
    let s = run(start(), load(A, "r1", 100));
    expect(s.logsComplete.has(A)).toBe(false);
    s = run(s, load(A, "r2"));
    expect(s.logsComplete.has(A)).toBe(true);
    // A prefetch after a reconnect replaces the whole log with its tail.
    s = run(s, load(A, "r3", 100));
    expect(s.logsComplete.has(A)).toBe(false);
  });

  it("a load with a tail that the server says holds the whole log ends complete and marks the chat", () => {
    let s = run(start(), [
      { type: "log_open_sent", agentId: A, requestId: "r1", tail: 100 },
      {
        type: "log_open_done",
        agentId: A,
        requestId: "r1",
        tail: 100,
        whole: true,
      } as Parameters<typeof reducer>[1],
    ]);
    expect(s.logStreams.get(A)?.state).toBe("complete");
    expect(s.logsComplete.has(A)).toBe(true);
    // Without the flag, the same load ends recent.
    s = run(s, load(A, "r2", 100));
    expect(s.logStreams.get(A)?.state).toBe("recent");
    expect(s.logsComplete.has(A)).toBe(false);
  });

  it("a load in flight does not drop the mark; its whole end keeps it", () => {
    let s = run(start(), load(A, "r1"));
    s = reducer(s, { type: "log_open_sent", agentId: A, requestId: "r2" });
    expect(s.logsComplete.has(A)).toBe(true);
    s = reducer(s, { type: "log_open_done", agentId: A, requestId: "r2" });
    expect(s.logsComplete.has(A)).toBe(true);
  });

  it("a refusal, a clear and a removed agent drop the mark, and leave the other agents' marks", () => {
    const both = () => run(start(), [...load(A, "r1"), ...load(B, "r2")]);
    // Enabling condition: both chats are whole.
    expect([...both().logsComplete].sort()).toEqual([A, B].sort());

    let s = run(both(), [
      { type: "log_open_sent", agentId: A, requestId: "r3" },
      { type: "log_open_done", agentId: A, requestId: "r3", refused: true },
    ]);
    expect([...s.logsComplete]).toEqual([B]);

    s = reducer(both(), { type: "clear_logs", agentId: A });
    expect([...s.logsComplete]).toEqual([B]);

    s = reducer(both(), {
      type: "agent_removed",
      agentId: A,
      roomId: "r1",
    } as Parameters<typeof reducer>[1]);
    expect([...s.logsComplete]).toEqual([B]);
  });

  it("a new socket keeps the marks of the agents it lists, and drops the others", () => {
    let s = run(start(), [...load(A, "r1"), ...load(B, "r2")]);
    s = reducer(s, lazyFullState([A], 2));
    // The streams go with the old socket; the mark stays for A.
    expect(s.logStreams.has(A)).toBe(false);
    expect([...s.logsComplete]).toEqual([A]);
  });
});

describe("reducer: reconnect replay window (full_state → log_replay_complete)", () => {
  const A = "agent-1";
  const B = "agent-2";

  function fullState(): Extract<
    Parameters<typeof reducer>[1],
    { type: "full_state" }
  > {
    return {
      type: "full_state",
      agents: [],
      recentCwds: [],
      office: { prompt: null, name: null },
      rooms: [],
      killedAgents: [],
      interactions: [],
    };
  }

  // Every WS reconnect sends full_state and then replays each visible agent's
  // cached transcript one log_entry frame at a time. Clearing `logs` on
  // full_state is what blanked the conversation on a mobile app switch.
  // Focused, because only the focused agent's transcript is on screen and so
  // only that one is held across the window.
  function seeded() {
    return {
      ...reducer(initialState, { type: "log_entry", entry: entry("e1", A, 1) }),
      focusedAgentId: A,
    };
  }

  it("keeps rendering the cached transcript instead of blanking it", () => {
    const after = reducer(seeded(), fullState());
    expect((after.logs.get(A) ?? []).map((e) => e.id)).toEqual(["e1"]);
    expect(after.logsReplay).not.toBeNull();
  });

  it("buffers the replay away from the rendered logs, then swaps atomically", () => {
    let s = reducer(seeded(), fullState());
    // The replay re-sends the entry we already have plus one that landed
    // while we were disconnected.
    s = reducer(s, { type: "log_entry", entry: entry("e1", A, 1) });
    s = reducer(s, { type: "log_entry", entry: entry("e2", A, 2) });
    // Mid-replay the view still shows exactly the pre-reconnect transcript.
    expect((s.logs.get(A) ?? []).map((e) => e.id)).toEqual(["e1"]);
    expect((s.logsReplay?.logs.get(A) ?? []).map((e) => e.id)).toEqual([
      "e1",
      "e2",
    ]);
    s = reducer(s, { type: "log_replay_complete" });
    expect((s.logs.get(A) ?? []).map((e) => e.id)).toEqual(["e1", "e2"]);
    expect(s.logsReplay).toBeNull();
    // The dedupe map travels with the swap, so a later live entry with a
    // replayed id is still recognized as a duplicate.
    expect(s.logEntryIds.get(A)?.has("e2")).toBe(true);
  });

  it("REPLACES on commit, so entries the server no longer has are dropped", () => {
    // The case the old wipe existed for: the client was away across a /clear
    // and never saw the clear_logs, so a merge would concatenate the two
    // conversations. The replayed set is the server's and wins outright.
    let s = reducer(seeded(), fullState());
    s = reducer(s, { type: "log_entry", entry: entry("fresh", A, 9) });
    s = reducer(s, { type: "log_replay_complete" });
    expect((s.logs.get(A) ?? []).map((e) => e.id)).toEqual(["fresh"]);
    expect(s.logEntryIds.get(A)?.has("e1")).toBe(false);
  });

  it("commits an agent to empty when the replay carried nothing for it", () => {
    let s = reducer(seeded(), fullState());
    s = reducer(s, { type: "log_replay_complete" });
    expect(s.logs.get(A) ?? []).toEqual([]);
  });

  it("opens no window when no agent is open (nothing on screen to protect)", () => {
    const unfocused = {
      ...reducer(initialState, { type: "log_entry", entry: entry("e1", A, 1) }),
      focusedAgentId: null,
    };
    const after = reducer(unfocused, fullState());
    expect(after.logsReplay).toBeNull();
    expect(after.logs.size).toBe(0);
  });

  it("holds only the focused agent's transcript, not every visible agent's", () => {
    // Transcripts run to megabytes; nothing renders the other streams, so
    // holding them across the window would double the client's peak for free.
    let s = reducer(seeded(), { type: "log_entry", entry: entry("b1", B, 2) });
    s = reducer(s, fullState());
    expect([...s.logs.keys()]).toEqual([A]);
  });

  it("opens no window when the open agent has nothing cached (a cold connect to a chat)", () => {
    const after = reducer({ ...initialState, focusedAgentId: A }, fullState());
    expect(after.logsReplay).toBeNull();
    // …and entries then paint straight through, as before.
    const painted = reducer(after, {
      type: "log_entry",
      entry: entry("e1", A, 1),
    });
    expect((painted.logs.get(A) ?? []).map((e) => e.id)).toEqual(["e1"]);
  });

  it("lets a clear_logs mid-replay stick instead of being undone by the commit", () => {
    let s = reducer(seeded(), fullState());
    s = reducer(s, { type: "log_entry", entry: entry("e1", A, 1) });
    s = reducer(s, { type: "clear_logs", agentId: A });
    s = reducer(s, { type: "log_replay_complete" });
    expect(s.logs.get(A) ?? []).toEqual([]);
  });

  it("lets an agent_removed mid-replay stick instead of being undone", () => {
    let s = reducer(seeded(), fullState());
    s = reducer(s, { type: "log_entry", entry: entry("e1", A, 1) });
    s = reducer(s, { type: "agent_removed", agentId: A, roomId: "r1" });
    s = reducer(s, { type: "log_replay_complete" });
    expect(s.logs.has(A)).toBe(false);
  });

  it("buffers a log_entries_batch too, and keeps streams separate", () => {
    let s = reducer(seeded(), fullState());
    s = reducer(s, {
      type: "log_entries_batch",
      entries: [entry("e1", A, 1), entry("b1", B, 5)],
    });
    expect((s.logs.get(B) ?? []).map((e) => e.id)).toEqual([]);
    s = reducer(s, { type: "log_replay_complete" });
    expect((s.logs.get(A) ?? []).map((e) => e.id)).toEqual(["e1"]);
    expect((s.logs.get(B) ?? []).map((e) => e.id)).toEqual(["b1"]);
  });

  it("commit outside a window is a no-op, same state object", () => {
    const before = seeded();
    expect(reducer(before, { type: "log_replay_complete" })).toBe(before);
  });

  it("a second full_state mid-window starts a fresh buffer, not a merge", () => {
    // Two reconnects in quick succession (flaky link). The second must not
    // inherit the first's half-arrived replay, and must restart both deadlines
    // (seq bumps, tick resets to 0).
    let s = reducer(seeded(), fullState());
    s = reducer(s, { type: "log_entry", entry: entry("partial", A, 7) });
    const firstSeq = s.logsReplay?.seq ?? 0;
    s = reducer(s, fullState());
    expect(s.logsReplay?.logs.size).toBe(0);
    expect(s.logsReplay?.seq).toBe(firstSeq + 1);
    // The view still shows the pre-reconnect transcript, not the partial one.
    expect((s.logs.get(A) ?? []).map((e) => e.id)).toEqual(["e1"]);
  });

  it("routes entries normally again once the window has closed", () => {
    // Anything arriving after the fence must append to the rendered logs, not
    // to a buffer that is no longer there.
    let s = reducer(seeded(), fullState());
    s = reducer(s, { type: "log_replay_complete" });
    s = reducer(s, { type: "log_entry", entry: entry("after", A, 3) });
    expect(s.logsReplay).toBeNull();
    expect((s.logs.get(A) ?? []).map((e) => e.id)).toEqual(["after"]);
    // A second commit can't resurrect the buffer it already consumed.
    const settled = s;
    expect(reducer(settled, { type: "log_replay_complete" })).toBe(settled);
  });

  it("drops a cron run transcript at commit, as full_state already did", () => {
    // The server's reconnect replay is agent-only, so an open cron run's
    // fetched transcript is never in the replayed set. The old full_state wipe
    // dropped it outright; this drops it at the same point (the hold keeps only
    // the focused agent's stream). Pinned so the drop stays deliberate: the
    // repair lives in CronjobRunView, which refetches the transcript on every
    // hydration (task 461fe250) rather than once per mount, so the run view
    // refills instead of staying blank. The bump it keys on is asserted below.
    const RUN = "cronrun-run1";
    let s = reducer(seeded(), {
      type: "log_entries_batch",
      entries: [entry("r1", RUN, 4)],
    });
    s = reducer(s, fullState());
    expect(s.logs.has(RUN)).toBe(false);
    s = reducer(s, { type: "log_entry", entry: entry("e1", A, 1) });
    s = reducer(s, { type: "log_replay_complete" });
    expect(s.logs.has(RUN)).toBe(false);
  });

  it("bumps hydrationEpoch on every full_state", () => {
    // The signal a view refetches on. It has to move on EVERY full_state, not
    // just the ones preceded by a disconnect: ws.ts's onVisible() reconnects a
    // frozen mobile socket without ever signalling `connected` false, so an
    // edge on that flag is not something every reconnect produces.
    let s = reducer(initialState, fullState());
    expect(s.hydrationEpoch).toBe(1);
    s = reducer(s, { type: "connected" });
    s = reducer(s, fullState());
    expect(s.hydrationEpoch).toBe(2);
    // Still connected the whole way through - the epoch moved anyway.
    expect(s.connected).toBe(true);
  });
});

describe("reducer: room_order_updated", () => {
  // An order-only view change (task 49bebe8d). full_state would drop every
  // stream but the focused one and clear the unread badges; this frame
  // carries only the rooms, so nothing else may move.
  it("replaces the rooms and leaves transcripts, badges and the rest as they were", () => {
    const room = (id: string) => ({
      id,
      name: id,
      type: "office" as const,
      prompt: null,
      canCloseWhenEmpty: false,
    });
    let s = reducer(initialState, {
      type: "log_entry",
      entry: entry("a1", "agent-a", 1),
    });
    s = reducer(s, { type: "log_entry", entry: entry("b1", "agent-b", 2) });
    const before: AppState = {
      ...s,
      rooms: [room("r1"), room("r2")],
      currentRoomId: "r2",
      focusedAgentId: "agent-a",
      needsAttention: new Set(["agent-b"]),
      slashCommands: new Map([["agent-b", { commands: [], skills: [] }]]),
      stateChangedAt: new Map([["agent-b", 5]]),
      hydrationEpoch: 3,
      roomChats: { [LOBBY_ROOM_ID]: { ...EMPTY_ROOM_CHAT, loaded: true } },
    };
    const after = reducer(before, {
      type: "room_order_updated",
      rooms: [room("r2"), room("r1")],
    });
    expect(after.rooms.map((r) => r.id)).toEqual(["r2", "r1"]);
    expect(after.currentRoomId).toBe("r2");
    for (const key of [
      "logs",
      "logEntryIds",
      "logsReplay",
      "needsAttention",
      "slashCommands",
      "stateChangedAt",
      "hydrationEpoch",
      "roomChats",
      "focusedAgentId",
    ] as const) {
      expect(after[key]).toBe(before[key]);
    }
    expect([...after.logs.keys()].sort()).toEqual(["agent-a", "agent-b"]);
  });
});
