// The companion's socket to the office, against a small fake office that
// speaks the wire protocol (shared/computer-protocol.ts).
import { test, expect, afterEach } from "bun:test";
import type { Server, ServerWebSocket } from "bun";
import {
  connect,
  parsePairingKey,
  socketUrl,
  type OfficeConnection,
  type OfficeHooks,
} from "./office";
import {
  COMPUTER_PROTOCOL,
  COMPUTER_SOCKET_PATH,
} from "../shared/computer-protocol";

test.each([
  [
    "https://office.example.com",
    "wss://office.example.com" + COMPUTER_SOCKET_PATH,
  ],
  [
    "https://office.example.com:8443",
    "wss://office.example.com:8443" + COMPUTER_SOCKET_PATH,
  ],
  ["http://localhost:4000", "ws://localhost:4000" + COMPUTER_SOCKET_PATH],
  ["http://127.0.0.1:4000", "ws://127.0.0.1:4000" + COMPUTER_SOCKET_PATH],
  ["http://[::1]:4000", "ws://[::1]:4000" + COMPUTER_SOCKET_PATH],
  ["http://office.example.com", undefined],
  ["http://localhost.evil.example", undefined],
  ["http://100.64.0.1:4000", undefined],
  ["ftp://office.example.com", undefined],
  ["office.example.com", undefined],
])("socket url for %p", (origin, url) => {
  expect(socketUrl(origin)).toBe(url);
});

test("a pairing key is an office origin and a code; anything else does not parse", () => {
  expect(parsePairingKey("https://office.example.com#abc_DEF-123")).toEqual({
    origin: "https://office.example.com",
    code: "abc_DEF-123",
  });
  // Pasted with the line end a copy usually brings.
  expect(parsePairingKey("  https://office.example.com#abc\r\n")).toEqual({
    origin: "https://office.example.com",
    code: "abc",
  });
  for (const bad of [
    "",
    "abc",
    "https://office.example.com",
    "https://office.example.com#",
    "#abc",
    "https://office.example.com/path#abc",
  ])
    expect(parsePairingKey(bad)).toBeUndefined();
});

type Frame = Record<string, unknown>;
let server: Server<unknown> | undefined;
let connection: OfficeConnection | undefined;
afterEach(() => {
  connection?.close();
  connection = undefined;
  void server?.stop(true);
  server = undefined;
});

// A fake office: records each socket's frames and lets the test answer.
function fakeOffice() {
  const sockets: {
    ws: ServerWebSocket<unknown>;
    frames: Frame[];
    closed: boolean;
  }[] = [];
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req, srv) {
      if (
        new URL(req.url).pathname === COMPUTER_SOCKET_PATH &&
        srv.upgrade(req, { data: undefined })
      )
        return undefined;
      return new Response("no", { status: 404 });
    },
    websocket: {
      open(ws) {
        sockets.push({ ws, frames: [], closed: false });
      },
      message(ws, data) {
        sockets.find((s) => s.ws === ws)!.frames.push(JSON.parse(String(data)));
      },
      close(ws) {
        sockets.find((s) => s.ws === ws)!.closed = true;
      },
    },
  });
  const url = `ws://127.0.0.1:${server.port}${COMPUTER_SOCKET_PATH}`;
  const until = async <T>(
    get: () => T | undefined,
    what: string,
  ): Promise<T> => {
    for (let i = 0; i < 400; i++) {
      const v = get();
      if (v !== undefined) return v;
      await Bun.sleep(5);
    }
    throw new Error("timed out waiting for " + what);
  };
  const frame = (i: number, kind: string) =>
    until(
      () => sockets[i]?.frames.find((f) => f.kind === kind),
      `socket ${i} ${kind}`,
    );
  return { url, sockets, until, frame };
}

const hello = {
  companion: "0.1.0",
  os: "windows 11",
  computerName: "Mom laptop",
};

test("pair with a code, then reconnect with the credential the office gave", async () => {
  const office = fakeOffice();
  const paired: string[] = [];
  connection = connect(
    office.url,
    { code: "the-code" },
    () => Promise.reject(new Error("no calls")),
    hello,
    {
      paired: (c) => paired.push(c),
      reconnectMs: 20,
    },
  );
  const first = await office.frame(0, "hello");
  expect(first).toMatchObject({
    version: COMPUTER_PROTOCOL,
    code: "the-code",
    ...hello,
  });
  expect(first.credential).toBeUndefined();
  office.sockets[0].ws.send(
    JSON.stringify({ kind: "paired", credential: "C".repeat(43) }),
  );
  await office.until(() => paired[0], "paired hook");
  expect(paired).toEqual(["C".repeat(43)]);
  // The office goes away (a restart): the companion comes back, now with the
  // credential; the single-use code is never sent again.
  office.sockets[0].ws.close();
  const second = await office.frame(1, "hello");
  expect(second.credential).toBe("C".repeat(43));
  expect(second.code).toBeUndefined();
});

test("ping gets pong; a call gets its result with the same id", async () => {
  const office = fakeOffice();
  const calls: Frame[] = [];
  connection = connect(
    office.url,
    { credential: "C".repeat(43) },
    (call) => {
      calls.push(call as unknown as Frame);
      return Promise.resolve({
        kind: "result",
        id: call.id,
        ok: true,
        detail: "done",
      });
    },
    hello,
    { reconnectMs: 20 },
  );
  await office.frame(0, "hello");
  office.sockets[0].ws.send(JSON.stringify({ kind: "ping" }));
  await office.frame(0, "pong");
  const call = {
    kind: "call",
    id: "c-1",
    agent: { id: "a", name: "Helper" },
    action: "apps",
    args: {},
  };
  office.sockets[0].ws.send(JSON.stringify(call));
  const result = await office.frame(0, "result");
  expect(result).toEqual({
    kind: "result",
    id: "c-1",
    ok: true,
    detail: "done",
  });
  expect(calls).toEqual([call]);
});

test("a handler that throws still answers its call, as a failure", async () => {
  const office = fakeOffice();
  connection = connect(
    office.url,
    { credential: "C".repeat(43) },
    () => Promise.reject(new Error("boom")),
    hello,
    {
      reconnectMs: 20,
    },
  );
  await office.frame(0, "hello");
  office.sockets[0].ws.send(
    JSON.stringify({
      kind: "call",
      id: "c-2",
      agent: { id: "a", name: "H" },
      action: "apps",
      args: {},
    }),
  );
  expect(await office.frame(0, "result")).toMatchObject({
    id: "c-2",
    ok: false,
  });
  expect(office.sockets[0].closed).toBe(false);
});

test("refused stops for good: no reconnect, the refused hook runs", async () => {
  const office = fakeOffice();
  let refused = 0;
  connection = connect(
    office.url,
    { credential: "C".repeat(43) },
    () => Promise.reject(new Error("x")),
    hello,
    {
      refused: () => refused++,
      reconnectMs: 20,
    },
  );
  await office.frame(0, "hello");
  office.sockets[0].ws.send(JSON.stringify({ kind: "refused" }));
  expect(await connection.done).toBe("refused");
  expect(refused).toBe(1);
  await Bun.sleep(200);
  expect(office.sockets).toHaveLength(1);
});

test("close() ends it: done is closed and nothing reconnects", async () => {
  const office = fakeOffice();
  connection = connect(
    office.url,
    { credential: "C".repeat(43) },
    () => Promise.reject(new Error("x")),
    hello,
    {
      reconnectMs: 20,
    },
  );
  await office.frame(0, "hello");
  connection.close();
  expect(await connection.done).toBe("closed");
  await Bun.sleep(200);
  expect(office.sockets).toHaveLength(1);
});

test("an office that goes silent is left and dialled again", async () => {
  // After a sleep or a network change the socket can stay open on this side
  // while the office has long closed it. The office pings every 15 s; a
  // companion that hears nothing for longer starts over.
  const office = fakeOffice();
  const status: string[] = [];
  connection = connect(
    office.url,
    { credential: "C".repeat(43) },
    () => Promise.reject(new Error("x")),
    hello,
    {
      reconnectMs: 20,
      // Tests only, like reconnectMs: how long without any frame from the office.
      silenceMs: 150,
      status: (s) => status.push(s),
    } as OfficeHooks,
  );
  await office.frame(0, "hello");
  // Socket 0 hears nothing; the companion closes it and opens socket 1.
  expect((await office.frame(1, "hello")).credential).toBe("C".repeat(43));
  expect(office.sockets[0].closed).toBe(true);
  // The tray shows the companion is dialling again.
  expect(status).toEqual(["connecting", "connecting"]);
  // While pings come, it stays.
  const live = office.sockets[1];
  const pinger = setInterval(
    () => live.ws.send(JSON.stringify({ kind: "ping" })),
    50,
  );
  try {
    await Bun.sleep(400);
    expect(office.sockets).toHaveLength(2);
    expect(live.closed).toBe(false);
  } finally {
    clearInterval(pinger);
  }
});

test("status: connecting at each dial, connected when the office accepts", async () => {
  const office = fakeOffice();
  const status: string[] = [];
  connection = connect(
    office.url,
    { code: "the-code" },
    () => Promise.reject(new Error("no calls")),
    hello,
    { status: (s) => status.push(s), reconnectMs: 20 },
  );
  await office.frame(0, "hello");
  expect(status).toEqual(["connecting"]);
  // Pairing is accepted with "paired"; a later dial with "ready".
  office.sockets[0].ws.send(
    JSON.stringify({ kind: "paired", credential: "C".repeat(43) }),
  );
  await office.until(() => status[1], "connected");
  office.sockets[0].ws.send(JSON.stringify({ kind: "ping" }));
  await office.frame(0, "pong");
  office.sockets[0].ws.close();
  await office.frame(1, "hello");
  office.sockets[1].ws.send(JSON.stringify({ kind: "ready" }));
  await office.until(() => status[3], "connected again");
  expect(status).toEqual([
    "connecting",
    "connected",
    "connecting",
    "connected",
  ]);
});

// Task b9cbda78: an office of another protocol sends "outdated" and closes.
// With a credential the companion updates and keeps dialing; nothing is
// unpaired, as it was when a protocol change answered "refused".
test("outdated with a credential: the hook runs, nothing is unpaired, it dials again", async () => {
  const office = fakeOffice();
  let outdated = 0;
  let refused = 0;
  connection = connect(
    office.url,
    { credential: "C".repeat(43) },
    () => Promise.reject(new Error("x")),
    hello,
    {
      outdated: () => outdated++,
      refused: () => refused++,
      reconnectMs: 20,
    },
  );
  await office.frame(0, "hello");
  office.sockets[0].ws.send(JSON.stringify({ kind: "outdated" }));
  office.sockets[0].ws.close(4004);
  expect((await office.frame(1, "hello")).credential).toBe("C".repeat(43));
  expect(outdated).toBeGreaterThanOrEqual(1);
  expect(refused).toBe(0);
  const settled = await Promise.race([
    connection.done,
    Bun.sleep(50).then(() => "running"),
  ]);
  expect(settled).toBe("running");
});

test("outdated with only a pairing code: it stops as outdated, not refused, and does not dial again", async () => {
  const office = fakeOffice();
  let refused = 0;
  connection = connect(
    office.url,
    { code: "the-code" },
    () => Promise.reject(new Error("x")),
    hello,
    { refused: () => refused++, reconnectMs: 20 },
  );
  await office.frame(0, "hello");
  office.sockets[0].ws.send(JSON.stringify({ kind: "outdated" }));
  office.sockets[0].ws.close(4004);
  expect(
    await Promise.race([
      connection.done,
      Bun.sleep(1000).then(() => "still running"),
    ]),
  ).toBe("outdated");
  expect(refused).toBe(0);
  await Bun.sleep(200);
  expect(office.sockets).toHaveLength(1);
});

test("drain: new calls are answered as updating, the call in flight finishes, undrain takes calls again", async () => {
  const office = fakeOffice();
  const handled: string[] = [];
  let finish!: () => void;
  connection = connect(
    office.url,
    { credential: "C".repeat(43) },
    async (call) => {
      handled.push(call.id);
      if (call.id === "slow")
        await new Promise<void>((resolve) => (finish = resolve));
      return { kind: "result", id: call.id, ok: true, detail: call.id };
    },
    hello,
    { reconnectMs: 20 },
  );
  await office.frame(0, "hello");
  const ws = office.sockets[0].ws;
  const send = (id: string) =>
    ws.send(
      JSON.stringify({
        kind: "call",
        id,
        agent: { id: "a", name: "Helper" },
        action: "apps",
        args: {},
      }),
    );
  const result = (id: string) =>
    office.until(
      () =>
        office.sockets[0].frames.find(
          (f) => f.kind === "result" && f.id === id,
        ),
      `result ${id}`,
    );
  send("slow");
  await office.until(
    () => (handled.includes("slow") ? true : undefined),
    "slow call",
  );
  let drained = false;
  const draining = connection.drain().then(() => (drained = true));
  send("during");
  expect(await result("during")).toMatchObject({
    ok: false,
    code: "companion_updating",
  });
  expect(handled).toEqual(["slow"]);
  // The call in flight holds the drain.
  await Bun.sleep(30);
  expect(drained).toBe(false);
  finish();
  expect(await result("slow")).toMatchObject({ ok: true, detail: "slow" });
  await draining;
  expect(drained).toBe(true);
  // With nothing in flight a drain resolves at once.
  expect(
    await Promise.race([
      connection.drain().then(() => "drained"),
      Bun.sleep(50).then(() => "waiting"),
    ]),
  ).toBe("drained");
  connection.undrain();
  send("after");
  expect(await result("after")).toMatchObject({ ok: true, detail: "after" });
  expect(handled).toEqual(["slow", "after"]);
  expect(office.sockets[0].closed).toBe(false);
});

// The promise's value, or "pending" after 1 s: a red run reports the
// assertion, not the test timeout.
const within = <T>(p: Promise<T>) =>
  Promise.race([p, Bun.sleep(1000).then(() => "pending" as const)]);

// A connection the office has let in (it answered the hello with ready).
async function accepted(office: ReturnType<typeof fakeOffice>) {
  let ready = 0;
  connection = connect(
    office.url,
    { credential: "C".repeat(43) },
    () => Promise.reject(new Error("x")),
    hello,
    { ready: () => ready++, reconnectMs: 20 },
  );
  await office.frame(0, "hello");
  office.sockets[0].ws.send(JSON.stringify({ kind: "ready" }));
  await office.until(() => (ready ? true : undefined), "ready");
  return connection;
}

test("unpair: the office answers unpaired, so true; then the connection stops and does not dial again", async () => {
  const office = fakeOffice();
  const c = await accepted(office);
  const answer = c.unpair(5000);
  expect(await office.frame(0, "unpair")).toEqual({ kind: "unpair" });
  office.sockets[0].ws.send(JSON.stringify({ kind: "unpaired" }));
  office.sockets[0].ws.close(1000);
  expect(await answer).toBe(true);
  expect(await within(c.done)).toBe("closed");
  await Bun.sleep(200);
  expect(office.sockets).toHaveLength(1);
});

test("unpair: an office that refuses the computer does not list it either, so true", async () => {
  const office = fakeOffice();
  const c = await accepted(office);
  const answer = c.unpair(5000);
  await office.frame(0, "unpair");
  office.sockets[0].ws.send(JSON.stringify({ kind: "refused" }));
  expect(await answer).toBe(true);
  expect(await c.done).toBe("refused");
});

test("unpair: false when the office did not answer: not yet let in, closed first, or silent until the timeout", async () => {
  // Hello sent, not yet answered: nothing to ask on.
  const waiting = fakeOffice();
  connection = connect(
    waiting.url,
    { credential: "C".repeat(43) },
    () => Promise.reject(new Error("x")),
    hello,
    { reconnectMs: 20 },
  );
  await waiting.frame(0, "hello");
  let started = performance.now();
  expect(await connection.unpair(3000)).toBe(false);
  expect(performance.now() - started).toBeLessThan(2000);
  expect(waiting.sockets[0].frames.some((f) => f.kind === "unpair")).toBe(
    false,
  );
  connection.close();
  void server?.stop(true);

  // The office closes the socket before it answers.
  const closing = fakeOffice();
  let c = await accepted(closing);
  let answer = c.unpair(3000);
  await closing.frame(0, "unpair");
  started = performance.now();
  closing.sockets[0].ws.close(1001);
  expect(await answer).toBe(false);
  expect(performance.now() - started).toBeLessThan(2000);
  c.close();
  void server?.stop(true);

  // The office (an older one) ignores the frame.
  const silent = fakeOffice();
  c = await accepted(silent);
  started = performance.now();
  answer = c.unpair(150);
  await silent.frame(0, "unpair");
  expect(await within(answer)).toBe(false);
  expect(performance.now() - started).toBeGreaterThanOrEqual(140);
  expect(performance.now() - started).toBeLessThan(2000);
});

// F4 (formal/companion): the member picked Unpair; a call the office sent
// before it read the unpair frame must not act on the computer.
test("unpair: while it waits for the office, a new call is answered as unpairing and not run; the call in flight finishes", async () => {
  const office = fakeOffice();
  const handled: string[] = [];
  let finish!: () => void;
  let ready = 0;
  connection = connect(
    office.url,
    { credential: "C".repeat(43) },
    async (call) => {
      handled.push(call.id);
      if (call.id === "slow")
        await new Promise<void>((resolve) => (finish = resolve));
      return { kind: "result", id: call.id, ok: true, detail: call.id };
    },
    hello,
    { ready: () => ready++, reconnectMs: 20 },
  );
  await office.frame(0, "hello");
  const ws = office.sockets[0].ws;
  ws.send(JSON.stringify({ kind: "ready" }));
  await office.until(() => (ready ? true : undefined), "ready");
  const send = (id: string) =>
    ws.send(
      JSON.stringify({
        kind: "call",
        id,
        agent: { id: "a", name: "Helper" },
        action: "apps",
        args: {},
      }),
    );
  const result = (id: string) =>
    office.until(
      () =>
        office.sockets[0].frames.find(
          (f) => f.kind === "result" && f.id === id,
        ),
      `result ${id}`,
    );
  send("slow");
  await office.until(
    () => (handled.includes("slow") ? true : undefined),
    "slow call",
  );
  const answer = connection.unpair(5000);
  await office.frame(0, "unpair");
  send("during");
  expect(await result("during")).toMatchObject({
    ok: false,
    code: "companion_unpairing",
  });
  expect(handled).toEqual(["slow"]);
  finish();
  expect(await result("slow")).toMatchObject({ ok: true, detail: "slow" });
  ws.send(JSON.stringify({ kind: "unpaired" }));
  expect(await within(answer)).toBe(true);
  expect(handled).toEqual(["slow"]);
});
