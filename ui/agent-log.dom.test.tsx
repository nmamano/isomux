// The load of a chat that a surface shows, when it gets no answer (task
// e390a963): useAgentLog and useSessionReadResend in the real store over a
// fake socket, on fake timers. A load that stays silent pings the link; a link
// that answers nothing, or answers but never sends the load, gets a new
// socket, on which the chat asks again. The waits double per failed socket, so
// a slow link gets no reconnect loop. The last case is an agent removed and
// back under a surface that stays (the app page's chat, a call). The heartbeat
// itself: ui/ws-heartbeat.dom.test.tsx; what the chat draws meanwhile:
// ui/App.chat-loading.dom.test.tsx.

import { afterEach, beforeEach, expect, it, jest } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, render } = await import("@testing-library/react");
const { createElement, useEffect, useState } = await import("react");
const { agentIn, commands, entry, setUpLazyChatTests, sockets } =
  await import("./test-support/lazy-chat-fixture.tsx");
const { mountedLoadPending, sendOpenLog, useAgentLog } =
  await import("./agent-log.ts");
const { LOAD_CHECK_MS, LOAD_RENEW_MS, LOAD_WAIT_CAP_MS } =
  await import("./load-watch.ts");
const { openSessionRead, useSessionReadResend } =
  await import("./log-view/previous-conversation.tsx");
const { RECENT_TAIL } = await import("../shared/log-stream.ts");
const { StoreProvider, useDispatch } = await import("./store.tsx");
const { connect, setShim, shimEmit, socketGeneration } =
  await import("./ws.ts");
type FakeSocket = import("./test-support/lazy-chat-fixture.tsx").FakeSocket;
type Dispatch = ReturnType<typeof useDispatch>;

setUpLazyChatTests();

const A = "a1";
const B = "a2";
const agents = [agentIn(A, 0), agentIn(B, 1)];
// verifyLink's grace: no frame in it after the ping means a new socket.
const PING_GRACE_MS = 3_000;

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

let show: (agentIds: string[]) => void;
let dispatch: Dispatch;
function Surface({ agentId }: { agentId: string }) {
  useAgentLog(agentId);
  useSessionReadResend(agentId);
  return null;
}
// One surface per listed agent; an agent listed twice has two surfaces.
function Host() {
  const [shown, setShown] = useState<string[]>([]);
  const send = useDispatch();
  useEffect(() => {
    dispatch = send;
    show = (agentIds) => act(() => setShown(agentIds));
  }, [send]);
  return shown.map((agentId, i) => createElement(Surface, { key: i, agentId }));
}

const fullState = {
  type: "full_state",
  agents,
  rooms: [{ id: "r1", name: "First room", prompt: null }],
  office: { name: "Test Office" },
  recentCwds: [],
  killedAgents: [],
  interactions: [],
  logsOnOpen: true,
};
const deliver = (s: FakeSocket, msg: unknown) =>
  act(() => s.onmessage?.({ data: JSON.stringify(msg) }));
function open(s: FakeSocket) {
  s.readyState = 1;
  act(() => s.onopen?.());
}
function hydrate(s: FakeSocket) {
  open(s);
  deliver(s, fullState);
}
function start(): FakeSocket {
  render(createElement(StoreProvider, null, createElement(Host)));
  hydrate(sockets[0]);
  return sockets[0];
}
const last = () => sockets.at(-1)!;
const pings = (s: FakeSocket) => commands(s, "ping").length;
const opens = (s: FakeSocket, agentId: string) =>
  commands(s, "open_log").filter((c) => c.agentId === agentId);

// Time on a dead link: nothing answers.
const dead = (ms: number) => act(() => void jest.advanceTimersByTime(ms));
// Time on a live link: each ping gets its pong, and nothing else comes.
const answered = new Map<FakeSocket, number>();
function live(ms: number) {
  for (let left = ms; left > 0; left -= 100) {
    dead(Math.min(left, 100));
    const s = last();
    if (s.readyState === 1 && pings(s) > (answered.get(s) ?? 0)) {
      answered.set(s, pings(s));
      deliver(s, { type: "pong" });
    }
  }
}
const laneEntry = (s: FakeSocket, id: string, requestId: string) =>
  deliver(s, { type: "log_entry", entry: entry(id, B), requestId });
function finish(s: FakeSocket, agentId: string, extra: object = {}) {
  const { requestId } = opens(s, agentId).at(-1)!;
  deliver(s, { type: "log_open_done", agentId, requestId, ...extra });
}

it("a load with no answer pings the link, and a link that stays silent gets a new socket that asks again once it is hydrated", () => {
  const first = start();
  show([A]);
  expect(opens(first, A)).toHaveLength(1);
  dead(LOAD_CHECK_MS - 100);
  expect(pings(first)).toBe(0);
  dead(200);
  expect(pings(first)).toBe(1);
  dead(PING_GRACE_MS);
  expect(sockets).toHaveLength(2);

  // Not hydrated yet: the old load is not a load of this socket.
  open(sockets[1]);
  show([A, B]);
  live(LOAD_RENEW_MS + 2_000);
  expect(sockets).toHaveLength(2);
  expect(pings(sockets[1])).toBe(0);

  deliver(sockets[1], fullState);
  expect(opens(sockets[1], A)).toHaveLength(1);
  // Enabling condition: B was asked before the full_state, and again on it.
  // The wait counts from the second ask.
  expect(opens(sockets[1], B)).toHaveLength(2);
  dead(1_000);
  expect(pings(sockets[1])).toBe(0);
});

it("the check waits double after a failed socket, so one large entry on a slow link is not a loop", () => {
  start();
  show([A]);
  dead(LOAD_CHECK_MS + PING_GRACE_MS + 100);
  expect(sockets).toHaveLength(2);
  hydrate(sockets[1]);
  dead(2 * LOAD_CHECK_MS - 100);
  expect(pings(sockets[1])).toBe(0);
  dead(200);
  expect(pings(sockets[1])).toBe(1);
  dead(PING_GRACE_MS);
  expect(sockets).toHaveLength(3);
});

it("a socket that drops for another reason keeps the first waits", () => {
  const first = start();
  show([A]);
  dead(1_000);
  act(() => {
    first.readyState = 3;
    first.onclose?.();
  });
  dead(2_100);
  expect(sockets).toHaveLength(2);
  hydrate(sockets[1]);
  dead(LOAD_CHECK_MS + 100);
  expect(pings(sockets[1])).toBe(1);
});

it("loads that replace each other do not put the check off, and with no load on screen nothing is checked", () => {
  const s = start();
  show([A]);
  dead(LOAD_CHECK_MS - 2_000);
  show([B]);
  expect(opens(s, B)).toHaveLength(1);
  dead(2_100);
  expect(pings(s)).toBe(1);
  deliver(s, { type: "pong" });
  finish(s, B);

  // A load the member left with no answer: the next chat checks at once.
  show([A]);
  dead(1_000);
  show([]);
  dead(2 * LOAD_CHECK_MS);
  expect(pings(s)).toBe(1);
  show([A]);
  dead(100);
  expect(pings(s)).toBe(2);
});

it("on a link that answers, a load that never comes gets one ping per socket, and new sockets with doubled waits up to the cap; a load that ends resets them", () => {
  start();
  show([A]);
  const waits = [1, 2, 4, 8].map((n) => n * LOAD_RENEW_MS);
  // Enabling condition: the next doubling is past the cap.
  expect(16 * LOAD_RENEW_MS).toBeGreaterThan(LOAD_WAIT_CAP_MS);
  waits.push(LOAD_WAIT_CAP_MS);
  for (const [i, wait] of waits.entries()) {
    expect(opens(last(), A)).toHaveLength(1);
    live(wait - 500);
    expect(sockets).toHaveLength(i + 1);
    // Under the heartbeat's 25 s, every ping is the watch's.
    if (i === 0) expect(pings(last())).toBe(1);
    live(1_000);
    expect(sockets).toHaveLength(i + 2);
    hydrate(last());
  }
  finish(last(), A);
  show([B]);
  live(LOAD_RENEW_MS - 500);
  expect(sockets).toHaveLength(waits.length + 1);
  live(1_000);
  expect(sockets).toHaveLength(waits.length + 2);
});

it("two surfaces on one load ping once and renew once, and the one that stays keeps the watch", () => {
  const s = start();
  show([A, A]);
  expect(opens(s, A)).toHaveLength(1);
  live(LOAD_RENEW_MS - 500);
  expect(pings(s)).toBe(1);
  live(1_000);
  expect(sockets).toHaveLength(2);
  hydrate(sockets[1]);
  // One of the two goes: the other still shows the load.
  show([A]);
  live(2 * LOAD_RENEW_MS - 500);
  expect(sockets).toHaveLength(2);
  live(1_000);
  expect(sockets).toHaveLength(3);
});

it("a chat opened on its own old prefetch checks the link at once, and renews only after the whole wait on screen", () => {
  const s = start();
  act(
    () =>
      void sendOpenLog(dispatch, A, RECENT_TAIL, {
        prefetch: true,
      }),
  );
  live(2 * LOAD_RENEW_MS);
  expect(sockets).toHaveLength(1);
  const before = pings(s);
  show([A]);
  // Enabling condition: the chat has no load of its own.
  expect(opens(s, A)).toHaveLength(1);
  live(200);
  expect(pings(s)).toBe(before + 1);
  live(LOAD_RENEW_MS - 700);
  expect(sockets).toHaveLength(1);
  live(1_000);
  expect(sockets).toHaveLength(2);
});

it("replay frames of another load keep the watch quiet; it counts from the last one", () => {
  const s = start();
  show([A]);
  for (let i = 0; i < 6; i++) {
    live(LOAD_CHECK_MS - 1_000);
    expect(pings(s)).toBe(0);
    laneEntry(s, `b${i}`, "another-load");
  }
  // Enabling condition: past the renew wait of a silent load.
  expect(6 * (LOAD_CHECK_MS - 1_000)).toBeGreaterThan(LOAD_RENEW_MS);
  expect(sockets).toHaveLength(1);
  // A live entry is not a replay frame: it does not answer the load.
  live(LOAD_CHECK_MS - 1_000);
  const before = pings(s);
  deliver(s, { type: "log_entry", entry: entry("live", B) });
  live(1_100);
  expect(pings(s)).toBe(before + 1);
});

for (const [label, extra] of [
  ["ended", {}],
  ["was refused", { refused: true }],
] as const)
  it(`a load that ${label} is not watched, and the next load gets its own wait`, () => {
    const s = start();
    show([A]);
    dead(LOAD_CHECK_MS - 1_000);
    finish(s, A, extra);
    show([B]);
    expect(opens(s, B)).toHaveLength(1);
    dead(LOAD_CHECK_MS - 100);
    expect(pings(s)).toBe(0);
    finish(s, B, extra);
    live(2 * LOAD_RENEW_MS);
    expect(sockets).toHaveLength(1);
  });

it("a read of a past conversation is watched too, and asks again on the new socket", () => {
  const s = start();
  show([A]);
  finish(s, A);
  act(() => void openSessionRead(dispatch, A, "past-1"));
  dead(LOAD_CHECK_MS + 100);
  expect(pings(s)).toBe(1);
  dead(PING_GRACE_MS);
  expect(sockets).toHaveLength(2);
  hydrate(sockets[1]);
  expect(
    opens(sockets[1], A).filter((c) => c.sessionId === "past-1"),
  ).toHaveLength(1);
});

// The shim has no link: a renewed connect there would hydrate the demo again.
it("under the shim a load with no answer does not connect again", () => {
  let connects = 0;
  const sent: string[] = [];
  setShim(
    (cmd) => sent.push(cmd.type),
    () => connects++,
  );
  try {
    render(createElement(StoreProvider, null, createElement(Host)));
    dead(1);
    act(() => shimEmit(fullState as never));
    show([A]);
    // Enabling conditions: the shim connected once, and the load went out.
    expect(connects).toBe(1);
    expect(sent).toContain("open_log");
    dead(3 * LOAD_RENEW_MS);
    expect(connects).toBe(1);
    expect(sent).not.toContain("ping");
  } finally {
    setShim(null);
    connect(() => {});
  }
});

it("an agent removed and back under a surface that stays loads again, and nothing is asked or held up while it is gone", () => {
  const s = start();
  show([A]);
  finish(s, A);
  deliver(s, { type: "agent_removed", agentId: A });
  expect(opens(s, A)).toHaveLength(1);
  // Nor does it hold the prefetch of the other chats; a listed one would.
  const pending = (listed: typeof agents) =>
    mountedLoadPending(new Map(), socketGeneration(), listed);
  expect(pending([agents[1]])).toBe(false);
  expect(pending(agents)).toBe(true);
  deliver(s, { type: "agent_added", agent: agents[0] });
  expect(opens(s, A)).toHaveLength(2);
});
