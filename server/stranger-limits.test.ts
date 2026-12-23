// The limits of people who are not signed in (task 505d8d4f). How the relays
// use them is in server/test-support/public-apps.test.ts and app-proxy.test.ts.

import {
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
  spyOn,
} from "bun:test";
import {
  STRANGER_HTTP_PER_APP,
  STRANGER_HTTP_TOTAL,
  STRANGER_REQUESTS_PER_SECOND,
  STRANGER_WS_PER_APP,
  STRANGER_WS_TOTAL,
  _testResetStrangerLimits,
  _testStrangersInFlight,
  countStrangerRequest,
  limitedBody,
  logRelayFailure,
  takeStrangerPlace,
  type StrangerPlace,
  type StrangerPool,
} from "./stranger-limits.ts";

beforeEach(() => _testResetStrangerLimits());

const POOLS: [StrangerPool, number, number][] = [
  ["http", STRANGER_HTTP_PER_APP, STRANGER_HTTP_TOTAL],
  ["ws", STRANGER_WS_PER_APP, STRANGER_WS_TOTAL],
];

describe("places", () => {
  for (const [pool, perApp, total] of POOLS)
    it(`${pool}: one app cannot fill the pool, all apps together can, and a place comes back once`, () => {
      const other: StrangerPool = pool === "http" ? "ws" : "http";
      const taken: StrangerPlace[] = [];
      const apps = total / perApp;
      expect(apps).toBeGreaterThan(1);
      for (let a = 0; a < apps; a++) {
        for (let i = 0; i < perApp; i++) {
          const place = takeStrangerPlace(pool, `app${a}`);
          expect(place).not.toBeNull();
          taken.push(place!);
        }
        expect(takeStrangerPlace(pool, `app${a}`)).toBeNull();
      }
      expect(_testStrangersInFlight(pool)).toEqual({ total, apps });
      expect(takeStrangerPlace(pool, "one-more")).toBeNull();
      expect(takeStrangerPlace(other, "app0")).not.toBeNull();

      taken[0].release();
      taken[0].release();
      expect(_testStrangersInFlight(pool).total).toBe(total - 1);
      expect(takeStrangerPlace(pool, "one-more")).not.toBeNull();
      expect(takeStrangerPlace(pool, "app0")).toBeNull();
    });
});

it("counts new requests per app and second", () => {
  const take = (key: string, now: number) => countStrangerRequest(key, now);
  for (let i = 0; i < STRANGER_REQUESTS_PER_SECOND; i++)
    expect(take("a", 5_000)).toBe(true);
  expect(take("a", 5_000)).toBe(false);
  expect(take("b", 5_000)).toBe(true);
  expect(take("a", 6_001)).toBe(true);
});

it("logs one failure a minute for each app, and starts again after it", () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  const linesAt = (at: number, key: string) => {
    setSystemTime(at);
    const before = log.mock.calls.length;
    logRelayFailure({ key, stranger: true }, "it failed:", new Error("why"));
    return log.mock.calls.length - before;
  };
  try {
    const start = 1_000_000;
    expect([
      linesAt(start, "a"),
      linesAt(start + 59_000, "a"),
      linesAt(start + 59_000, "b"),
      linesAt(start + 61_000, "a"),
      linesAt(start + 62_000, "a"),
      // A clock that went back must not hold the log shut.
      linesAt(start - 3_600_000, "a"),
    ]).toEqual([1, 0, 1, 1, 0, 1]);
    // The cause is in the line, on one line, whatever its size.
    logRelayFailure(
      { key: "c", stranger: true },
      "it failed:",
      new Error(`why\n${"x".repeat(10_000)}`),
    );
    const line = String(log.mock.calls.at(-1)?.[0]);
    expect(line).toContain("why");
    expect(line).not.toContain("\n");
    expect(line.length).toBeLessThan(1_000);
  } finally {
    setSystemTime();
    log.mockRestore();
  }
});

describe("a body", () => {
  const post = (body: BodyInit, headers: Record<string, string> = {}) =>
    new Request("https://hello.office.example/", {
      method: "POST",
      body,
      headers,
    });
  const chunks = (...sizes: number[]) =>
    new ReadableStream<Uint8Array>({
      start(c) {
        for (const size of sizes) c.enqueue(new Uint8Array(size).fill(65));
        c.close();
      },
    });
  // The size that came through, or "error" for a stream that failed.
  async function through(req: Request, max: number) {
    let calls = 0;
    const got = limitedBody(req, max, () => void calls++);
    if (got.refused) return { size: "refused" as const, calls };
    if (got.body === null) return { size: null, calls };
    const size = await new Response(got.body).arrayBuffer().then(
      (b) => b.byteLength,
      () => "error" as const,
    );
    return { size, calls };
  }

  it("is refused by its length, before a byte is read", async () => {
    const at = { "Content-Length": "10" };
    expect(await through(post("0123456789", at), 9)).toEqual({
      size: "refused",
      calls: 0,
    });
    expect(await through(post("0123456789", at), 10)).toEqual({
      size: 10,
      calls: 0,
    });
  });

  it("is counted when it has no length, or a false one", async () => {
    expect(await through(post(chunks(4, 4, 2)), 10)).toEqual({
      size: 10,
      calls: 0,
    });
    expect(await through(post(chunks(4, 4, 3)), 10)).toEqual({
      size: "error",
      calls: 1,
    });
    expect(
      await through(post(chunks(4, 4, 3, 9), { "Content-Length": "5" }), 10),
    ).toEqual({ size: "error", calls: 1 });
  });

  it("a GET has none", async () => {
    expect(
      await through(new Request("https://hello.office.example/"), 10),
    ).toEqual({ size: null, calls: 0 });
  });
});
