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
  ["http://100.104.254.115:4000", undefined],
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
  connection = connect(
    office.url,
    { credential: "C".repeat(43) },
    () => Promise.reject(new Error("x")),
    hello,
    {
      reconnectMs: 20,
      // Tests only, like reconnectMs: how long without any frame from the office.
      silenceMs: 150,
    } as OfficeHooks,
  );
  await office.frame(0, "hello");
  // Socket 0 hears nothing; the companion closes it and opens socket 1.
  expect((await office.frame(1, "hello")).credential).toBe("C".repeat(43));
  expect(office.sockets[0].closed).toBe(true);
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
