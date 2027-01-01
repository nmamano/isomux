import { expect, it, jest } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";
setUpDomTestFile();
const ws = await import("./ws.ts");
const { act, render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { StoreProvider, useAppState } = await import("./store.tsx");
const { setApiShim } = await import("./api.ts");
const outbox = await import("./log-view/outbox.ts");
const { TASKS_SUMMARY_WS_PARAM, TASKS_SUMMARY_WS_VALUE } =
  await import("../shared/task-board.ts");

// The heartbeat pings every 25 s and gives the pong 5 s. On a slow link the
// pong can wait behind megabytes of replay, so any frame that arrives in the
// grace counts as proof the link is alive (task adeb1267).
// A fake socket starts in CONNECTING, as a real one does; open() moves it to
// OPEN and fires onopen.
function withFakeSocket(
  run: (sockets: FakeSocket[]) => void | Promise<void>,
): void | Promise<void> {
  const original = globalThis.WebSocket;
  const sockets: FakeSocket[] = [];
  class Fake {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = 0;
    binaryType = "blob";
    sent: string[] = [];
    failSend = false;
    onopen?: () => void;
    onmessage?: (e: { data: unknown }) => void;
    onclose?: () => void;
    url: string;
    constructor(url: string) {
      this.url = url;
      sockets.push(this);
    }
    closed = false;
    send(data: string) {
      if (this.failSend) throw new Error("send on a dead socket");
      this.sent.push(data);
    }
    close() {
      this.closed = true;
    }
  }
  globalThis.WebSocket = Fake as unknown as typeof WebSocket;
  ws.setShim(null);
  jest.useFakeTimers();
  const restore = () => {
    jest.useRealTimers();
    ws.setShim(() => {});
    globalThis.WebSocket = original;
  };
  let result: void | Promise<void>;
  try {
    result = run(sockets);
  } catch (err) {
    restore();
    throw err;
  }
  if (result instanceof Promise) return result.finally(restore);
  restore();
}
type FakeSocket = {
  url: string;
  readyState: number;
  sent: string[];
  failSend: boolean;
  closed: boolean;
  onopen?: () => void;
  onmessage?: (e: { data: unknown }) => void;
  onclose?: () => void;
};

const pings = (s: FakeSocket) =>
  s.sent.filter((d) => JSON.parse(d).type === "ping").length;

function open(s: FakeSocket) {
  s.readyState = 1;
  s.onopen?.();
}

function goOnline() {
  window.dispatchEvent(new Event("online"));
}

// The office socket asks for the summary task board (task 9ebe887d); a
// socket without the flag gets the whole board, as a tab from before it did.
it("opens the office socket with the summary task board flag", () => {
  withFakeSocket((sockets) => {
    ws.connect(() => {});
    const url = new URL(sockets[0].url);
    expect(url.pathname).toBe("/ws");
    expect(url.searchParams.get(TASKS_SUMMARY_WS_PARAM)).toBe(
      TASKS_SUMMARY_WS_VALUE,
    );
  });
});

// Task 04db1d0c: the office knows by it if the member is at this page
// (server/presence.ts).
it("a ping says how long ago the last input was, and a hidden page's says nothing", () => {
  const saved = Object.getOwnPropertyDescriptor(document, "visibilityState");
  let hidden = false;
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (hidden ? "hidden" : "visible"),
  });
  try {
    withFakeSocket((sockets) => {
      ws.connect(() => {});
      const s = sockets[0];
      open(s);
      const ago = () =>
        s.sent
          .map((d) => JSON.parse(d) as { type: string; inputAgoMs?: number })
          .filter((d) => d.type === "ping")
          .at(-1)?.inputAgoMs;
      const next = () => {
        jest.advanceTimersByTime(25_000);
        s.onmessage?.({ data: JSON.stringify({ type: "pong" }) });
      };
      jest.advanceTimersByTime(5_000);
      window.dispatchEvent(new Event("keydown"));
      jest.advanceTimersByTime(20_000);
      expect(ago()).toBe(20_000);
      s.onmessage?.({ data: JSON.stringify({ type: "pong" }) });
      next();
      expect(ago()).toBe(45_000);
      hidden = true;
      next();
      expect(pings(s)).toBe(3);
      expect(ago()).toBeUndefined();
    });
  } finally {
    if (saved) Object.defineProperty(document, "visibilityState", saved);
    else
      delete (document as unknown as Record<string, unknown>).visibilityState;
  }
});

it("a frame that arrives during the pong grace keeps the socket", () => {
  withFakeSocket((sockets) => {
    ws.connect(() => {});
    open(sockets[0]);
    jest.advanceTimersByTime(25_000);
    // Enabling condition: the heartbeat pinged and now waits for an answer.
    expect(pings(sockets[0])).toBe(1);
    jest.advanceTimersByTime(4_000);
    sockets[0].onmessage?.({
      data: JSON.stringify({ type: "log_entry", entry: { id: "x" } }),
    });
    jest.advanceTimersByTime(2_000);
    expect(sockets).toHaveLength(1);
  });
});

it("with no frame at all during the grace, the socket is replaced", () => {
  withFakeSocket((sockets) => {
    ws.connect(() => {});
    open(sockets[0]);
    jest.advanceTimersByTime(25_000);
    expect(pings(sockets[0])).toBe(1);
    jest.advanceTimersByTime(5_000);
    expect(sockets).toHaveLength(2);
  });
});

// Phone repro (task 0690be6d): the network comes back while the socket is
// closed and waiting out the reconnect backoff, or while a socket opened during
// the outage still hangs in CONNECTING. Either way 'online' opens a new socket
// at once.
for (const [label, lose] of [
  [
    "closed",
    (s: FakeSocket) => {
      open(s);
      s.readyState = 3;
      s.onclose?.();
    },
  ],
  ["still connecting", () => {}],
] as const) {
  it(`'online' with the socket ${label} opens a new socket at once`, () => {
    withFakeSocket((sockets) => {
      ws.connect(() => {});
      lose(sockets[0]);
      jest.advanceTimersByTime(1_000);
      // Enabling condition: nothing has replaced the socket yet.
      expect(sockets).toHaveLength(1);
      goOnline();
      expect(sockets).toHaveLength(2);
      // The pending backoff does not open a third socket on top.
      jest.advanceTimersByTime(2_000);
      expect(sockets).toHaveLength(2);
    });
  });
}

// An open socket may have survived the blip, or may be mid-hydration with the
// banner up; tearing it down would restart the full_state replay. 'online'
// verifies it with a ping instead, the same way a return to the foreground does.
it("'online' with the socket open pings it and keeps it when a frame arrives", () => {
  withFakeSocket((sockets) => {
    ws.connect(() => {});
    open(sockets[0]);
    goOnline();
    expect(sockets).toHaveLength(1);
    expect(pings(sockets[0])).toBe(1);
    jest.advanceTimersByTime(2_000);
    sockets[0].onmessage?.({ data: JSON.stringify({ type: "pong" }) });
    jest.advanceTimersByTime(5_000);
    expect(sockets).toHaveLength(1);
  });
});

it("'online' with the socket open replaces it when no frame answers the ping", () => {
  withFakeSocket((sockets) => {
    ws.connect(() => {});
    open(sockets[0]);
    goOnline();
    expect(pings(sockets[0])).toBe(1);
    expect(sockets).toHaveLength(1);
    jest.advanceTimersByTime(4_000);
    expect(sockets).toHaveLength(2);
  });
});

// iOS can keep a socket in CONNECTING for a long time (SYN retries) and fire
// no 'online' at all. About 8 s in CONNECTING replaces it, and the new socket
// gets the same watchdog.
it("a socket that stays in CONNECTING for about 8 s is replaced", () => {
  withFakeSocket((sockets) => {
    ws.connect(() => {});
    jest.advanceTimersByTime(7_000);
    expect(sockets).toHaveLength(1);
    jest.advanceTimersByTime(2_000);
    expect(sockets).toHaveLength(2);
    expect(sockets[1].readyState).toBe(0);
    jest.advanceTimersByTime(9_000);
    expect(sockets).toHaveLength(3);
  });
});

it("a socket that opens before the CONNECTING timeout is kept", () => {
  withFakeSocket((sockets) => {
    ws.connect(() => {});
    jest.advanceTimersByTime(1_000);
    open(sockets[0]);
    jest.advanceTimersByTime(15_000);
    expect(sockets).toHaveLength(1);
  });
});

it("the CONNECTING timeout of a replaced socket does not replace its successor", () => {
  withFakeSocket((sockets) => {
    ws.connect(() => {});
    jest.advanceTimersByTime(5_000);
    goOnline();
    expect(sockets).toHaveLength(2);
    // The first socket's timeout would have fired here.
    jest.advanceTimersByTime(4_000);
    expect(sockets).toHaveLength(2);
    // The second socket's own timeout still runs.
    jest.advanceTimersByTime(5_000);
    expect(sockets).toHaveLength(3);
  });
});

// A ping that throws reconnects at once (here on a return to the foreground;
// 'online' runs the same check). A pong grace from the old socket must not
// survive that and then tear down the new, healthy socket.
it("a reconnect drops the old socket's pending pong grace", () => {
  withFakeSocket((sockets) => {
    ws.connect(() => {});
    open(sockets[0]);
    jest.advanceTimersByTime(25_000);
    // Enabling condition: the heartbeat grace (5 s) is pending.
    expect(pings(sockets[0])).toBe(1);
    jest.advanceTimersByTime(1_000);
    sockets[0].failSend = true;
    expect(document.visibilityState).toBe("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(sockets).toHaveLength(2);
    open(sockets[1]);
    // The old grace would have expired here.
    jest.advanceTimersByTime(6_000);
    expect(sockets).toHaveLength(2);
  });
});

// Every socket replacement reports the link down (task d249cd25). A check
// that replaced a frozen socket used to leave the store connected, so the
// banner stayed hidden while sends to the new, still CONNECTING socket failed.
// Each case starts from an open socket with nothing reported, except the
// CONNECTING timeout, which starts from a socket that never opened.
for (const [label, setUp, replace] of [
  [
    "the heartbeat pong grace runs out",
    open,
    () => jest.advanceTimersByTime(30_000),
  ],
  [
    "'online' finds no answer to its ping",
    open,
    () => {
      goOnline();
      jest.advanceTimersByTime(3_000);
    },
  ],
  [
    "a return to the foreground finds the socket closed",
    (s: FakeSocket) => {
      open(s);
      // onclose has not fired yet: the case checkLink exists for.
      s.readyState = 3;
    },
    () => document.dispatchEvent(new Event("visibilitychange")),
  ],
  [
    "a return to the foreground cannot send the ping",
    (s: FakeSocket) => {
      open(s);
      s.failSend = true;
    },
    () => document.dispatchEvent(new Event("visibilitychange")),
  ],
  [
    "the socket stays in CONNECTING",
    () => {},
    () => jest.advanceTimersByTime(8_000),
  ],
] as const) {
  it(`reports the link down when ${label}`, () => {
    withFakeSocket((sockets) => {
      const reports: boolean[] = [];
      ws.connect(
        () => {},
        (up) => reports.push(up),
      );
      setUp(sockets[0]);
      // ws.ts is one module for the whole file, so the connect above replaced
      // the previous test's socket. Count only what the trigger reports.
      reports.length = 0;
      expect(document.visibilityState).toBe("visible");
      replace();
      // Enabling condition: the trigger replaced the socket.
      expect(sockets).toHaveLength(2);
      expect(reports).toContain(false);
      expect(reports).not.toContain(true);
    });
  });
}

// The store side: `connected` goes false at the replacement and comes back
// only with the new socket's full_state, which drives the offline banner and
// the composer's not-connected refusal.
it("the store shows the office offline from a socket replacement until the new socket's full_state", () => {
  setApiShim(async () => ({}));
  try {
    withFakeSocket((sockets) => {
      const seen: boolean[] = [];
      function Probe() {
        seen.push(useAppState().connected);
        return null;
      }
      const view = render(
        createElement(StoreProvider, null, createElement(Probe)),
      );
      const connected = () => seen[seen.length - 1];
      const fullState = (s: FakeSocket) =>
        act(() => {
          s.onmessage?.({
            data: JSON.stringify({
              type: "full_state",
              agents: [],
              rooms: [],
              office: { name: "Replacement test", prompt: null },
              recentCwds: [],
              killedAgents: [],
              interactions: [],
            }),
          });
        });
      try {
        act(() => open(sockets[0]));
        fullState(sockets[0]);
        // Enabling condition: the first socket hydrated the store.
        expect(connected()).toBe(true);
        act(() => {
          goOnline();
          jest.advanceTimersByTime(3_000);
        });
        expect(sockets).toHaveLength(2);
        expect(connected()).toBe(false);
        // Open but not hydrated is still offline.
        act(() => open(sockets[1]));
        expect(connected()).toBe(false);
        fullState(sockets[1]);
        expect(connected()).toBe(true);
      } finally {
        view.unmount();
      }
    });
  } finally {
    setApiShim(null);
  }
});

// A store that unmounts disconnects (task c88efa67): ws.ts drops its handler,
// so no frame, close, timer or 'online' event reaches the unmounted tree.
const frame = { type: "ask_removed", id: "a1" } as const;
const deliver = (s: FakeSocket) =>
  s.onmessage?.({ data: JSON.stringify(frame) });

it("after disconnect, nothing reaches the handler and no socket opens", () => {
  withFakeSocket((sockets) => {
    const got: string[] = [];
    const reports: boolean[] = [];
    const onMessage = (msg: { type: string }) => got.push(msg.type);
    ws.connect(onMessage, (up) => reports.push(up));
    open(sockets[0]);
    deliver(sockets[0]);
    // Enabling condition: the socket delivers frames to the handler.
    expect(got).toEqual(["ask_removed"]);
    reports.length = 0;
    ws.disconnect(onMessage);
    expect(sockets[0].closed).toBe(true);
    deliver(sockets[0]);
    ws.shimEmit(frame);
    // The socket still reads OPEN: the heartbeat would ping it.
    jest.advanceTimersByTime(30_000);
    expect(pings(sockets[0])).toBe(0);
    // With the socket OPEN, 'online' would ping and then replace it.
    goOnline();
    jest.advanceTimersByTime(5_000);
    // The close arrives late: the backoff would open a new socket.
    sockets[0].readyState = 3;
    sockets[0].onclose?.();
    jest.advanceTimersByTime(5_000);
    expect(sockets).toHaveLength(1);
    expect(got).toEqual(["ask_removed"]);
    expect(reports).toEqual([]);
  });
});

// React runs an old effect's cleanup after a newer store may have connected.
it("a disconnect for a replaced handler leaves the newer one connected", () => {
  withFakeSocket((sockets) => {
    const older = () => {};
    ws.connect(older, () => {});
    const got: string[] = [];
    const reports: boolean[] = [];
    ws.connect(
      (msg: { type: string }) => got.push(msg.type),
      (up) => reports.push(up),
    );
    open(sockets[1]);
    ws.disconnect(older);
    expect(sockets[1].closed).toBe(false);
    deliver(sockets[1]);
    ws.shimEmit(frame);
    expect(got).toEqual(["ask_removed", "ask_removed"]);
    reports.length = 0;
    sockets[1].readyState = 3;
    sockets[1].onclose?.();
    expect(reports).toEqual([false]);
    jest.advanceTimersByTime(2_000);
    expect(sockets).toHaveLength(3);
  });
});

// Phone freeze (task 203cceda): a socket can leave OPEN or CONNECTING with no
// event at all (iOS WebKit). The heartbeat tick and the CONNECTING timeout
// replace a socket in any state but OPEN.
for (const [label, state] of [
  ["CLOSING", 2],
  ["CLOSED", 3],
] as const) {
  it(`the heartbeat replaces an opened socket that went ${label} with no close event`, () => {
    withFakeSocket((sockets) => {
      ws.connect(() => {});
      open(sockets[0]);
      sockets[0].readyState = state;
      jest.advanceTimersByTime(24_000);
      // Enabling condition: nothing replaced it before the tick.
      expect(sockets).toHaveLength(1);
      jest.advanceTimersByTime(1_000);
      expect(sockets).toHaveLength(2);
    });
  });

  it(`the CONNECTING timeout replaces a socket that went ${label} with no event`, () => {
    withFakeSocket((sockets) => {
      ws.connect(() => {});
      jest.advanceTimersByTime(1_000);
      sockets[0].readyState = state;
      jest.advanceTimersByTime(6_000);
      expect(sockets).toHaveLength(1);
      jest.advanceTimersByTime(1_000);
      expect(sockets).toHaveLength(2);
    });
  });
}

// A member send goes over HTTP, and the chat shows it only when the socket
// echoes it. An HTTP success with no echo yet verifies the link: a ping, and a
// new socket when no frame answers in the grace.
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

async function sendWithAnswer(echoFirst = false) {
  let answer!: () => void;
  setApiShim(
    () => new Promise<unknown>((resolve) => (answer = () => resolve({}))),
  );
  const attempt = outbox.sendAttempt({ agentId: "a1", text: "hello" });
  // Enabling condition: the attempt went out and waits for its answer.
  expect(attempt).not.toBeNull();
  expect(outbox.outboxFor("a1").map((a) => a.id)).toEqual([attempt!.id]);
  if (echoFirst) outbox.acknowledgeAttempts([attempt!.id]);
  answer();
  await flush();
  expect(outbox.outboxFor("a1")).toEqual([]);
}

it("a send the server accepted with no echo yet pings the socket and replaces it when nothing answers", async () => {
  outbox._resetOutboxForTests();
  try {
    await withFakeSocket(async (sockets) => {
      ws.connect(() => {});
      open(sockets[0]);
      await sendWithAnswer();
      expect(pings(sockets[0])).toBe(1);
      jest.advanceTimersByTime(2_900);
      expect(sockets).toHaveLength(1);
      jest.advanceTimersByTime(200);
      expect(sockets).toHaveLength(2);
    });
  } finally {
    setApiShim(null);
  }
});

it("a send with no echo keeps the socket when a frame answers the ping", async () => {
  outbox._resetOutboxForTests();
  try {
    await withFakeSocket(async (sockets) => {
      ws.connect(() => {});
      open(sockets[0]);
      await sendWithAnswer();
      expect(pings(sockets[0])).toBe(1);
      jest.advanceTimersByTime(2_000);
      sockets[0].onmessage?.({ data: JSON.stringify({ type: "pong" }) });
      jest.advanceTimersByTime(10_000);
      expect(sockets).toHaveLength(1);
    });
  } finally {
    setApiShim(null);
  }
});

it("a send whose echo came before the answer does not ping", async () => {
  outbox._resetOutboxForTests();
  try {
    await withFakeSocket(async (sockets) => {
      ws.connect(() => {});
      open(sockets[0]);
      await sendWithAnswer(true);
      expect(pings(sockets[0])).toBe(0);
      jest.advanceTimersByTime(10_000);
      expect(sockets).toHaveLength(1);
    });
  } finally {
    setApiShim(null);
  }
});

// A member whose message vanished sends again at once. The second check must
// not move the first one's deadline.
it("a second send in the grace keeps the first deadline", async () => {
  outbox._resetOutboxForTests();
  try {
    await withFakeSocket(async (sockets) => {
      ws.connect(() => {});
      open(sockets[0]);
      await sendWithAnswer();
      jest.advanceTimersByTime(2_000);
      await sendWithAnswer();
      // Enabling condition: the second send verified the link too.
      expect(pings(sockets[0])).toBe(2);
      jest.advanceTimersByTime(1_100);
      expect(sockets).toHaveLength(2);
    });
  } finally {
    setApiShim(null);
  }
});

// The demo and the App DOM tests run on the shim: there is no link to verify,
// and a reconnect there would hydrate the office again.
it("under the shim a send with no echo does not connect again", async () => {
  outbox._resetOutboxForTests();
  let connects = 0;
  const commands: string[] = [];
  ws.setShim(
    (cmd) => commands.push(cmd.type),
    () => connects++,
  );
  jest.useFakeTimers();
  try {
    ws.connect(() => {});
    jest.advanceTimersByTime(1);
    // Enabling condition: the shim's connect ran once.
    expect(connects).toBe(1);
    await sendWithAnswer();
    jest.advanceTimersByTime(10_000);
    expect(connects).toBe(1);
    expect(commands).not.toContain("ping");
  } finally {
    jest.useRealTimers();
    ws.setShim(() => {});
    setApiShim(null);
  }
});

// A send answered while a replacement socket is still connecting: that socket
// is the reconnect the check would start, so the check leaves it to finish.
it("a send with no echo leaves a replacement socket that is still connecting", async () => {
  outbox._resetOutboxForTests();
  try {
    await withFakeSocket(async (sockets) => {
      ws.connect(() => {});
      open(sockets[0]);
      goOnline();
      jest.advanceTimersByTime(3_000);
      // Enabling condition: the dead socket was replaced, and the new one has
      // not opened yet.
      expect(sockets).toHaveLength(2);
      expect(sockets[1].readyState).toBe(0);
      await sendWithAnswer();
      expect(sockets).toHaveLength(2);
      expect(sockets[1].closed).toBe(false);
    });
  } finally {
    setApiShim(null);
  }
});
