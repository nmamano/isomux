// The relay as phones and offices see it. The offices' requests come from the
// office's own code (server/web-push-crypto.ts).
import { afterEach, describe, expect, it } from "bun:test";
import {
  encryptPushPayload,
  generateVapidKeys,
  vapidAuthorization,
  type VapidKeys,
} from "../server/web-push-crypto.ts";
import { createApple } from "./apple.ts";
import { createGoogle } from "./google.ts";
import type { PushMessage, PushResult, PushService } from "./push-service.ts";
import { createRelay, type RelayOptions } from "./relay.ts";
import { createSealer, type Phone } from "./seal.ts";
import {
  appleKeys,
  gate,
  startApple,
  startGoogle,
  TEST_CA,
} from "./test-stand-ins.ts";

const ORIGIN = "https://push.example.com";
const START = Date.UTC(2027, 0, 15, 12);
const HOUR = 3_600_000;
const IOS = "ab".repeat(32);
const ANDROID = "phone:token_of-android";
const SUBJECT = "https://example.com";
const OFFICE_IP = "192.0.2.1";
const officeA = await generateVapidKeys();
const officeB = await generateVapidKeys();
const seal = (n: number) => new Uint8Array(32).fill(n);

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const end of cleanup.splice(0).reverse()) await end();
});

/** A push service that takes everything, until `result` changes. */
function fakeService() {
  const service = {
    sent: [] as PushMessage[],
    checks: 0,
    result: async (): Promise<PushResult> => "taken",
    good: async () => true,
    send(message: PushMessage) {
      service.sent.push(message);
      return service.result();
    },
    check() {
      service.checks++;
      return service.good();
    },
    close: async () => {},
  };
  return service satisfies PushService;
}

function setup(change: Partial<RelayOptions> = {}) {
  const state = { now: START };
  const logged: string[] = [];
  const ios = fakeService();
  const android = fakeService();
  const relay = createRelay({
    origin: ORIGIN,
    sealer: createSealer([seal(1)]),
    services: { ios, android },
    now: () => state.now,
    log: (line) => logged.push(line),
    ...change,
  });

  const register = (
    body: unknown,
    ip = OFFICE_IP,
    headers: Record<string, string> = {},
  ) =>
    relay.fetch(
      // A proxy in front ends TLS: the request does not show the origin.
      new Request("http://127.0.0.1:9/register", {
        method: "POST",
        headers,
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
      ip,
    );

  /** Registers a phone and gives its address. */
  const address = async (change: Record<string, unknown> = {}) => {
    const response = await register({ ...phone(), ...change });
    expect(response.status).toBe(201);
    return ((await response.json()) as { endpoint: string }).endpoint;
  };

  const send = async (
    endpoint: string,
    {
      headers = {},
      body = new Uint8Array(200).fill(7),
      ip = OFFICE_IP,
      office = officeA,
    }: {
      headers?: Record<string, string | null>;
      body?: BodyInit;
      ip?: string;
      office?: VapidKeys;
    } = {},
  ) => {
    const all = new Headers({
      TTL: "3600",
      Urgency: "high",
      "Content-Encoding": "aes128gcm",
      Authorization: await vapidAuthorization(
        endpoint,
        office,
        SUBJECT,
        state.now,
      ),
    });
    for (const [name, value] of Object.entries(headers))
      if (value === null) all.delete(name);
      else all.set(name, value);
    return relay.fetch(
      new Request(`http://127.0.0.1:9${new URL(endpoint).pathname}`, {
        method: "POST",
        headers: all,
        body,
      }),
      ip,
    );
  };

  return { relay, state, logged, ios, android, register, address, send };
}

const phone = (kind: Phone = "ios") => ({
  phone: kind,
  token: kind === "ios" ? IOS : ANDROID,
  key: officeA.publicKey,
  id: "office-1",
});

const mark = (response: Response) => response.headers.get("X-Isomux-Relay");

const chunked = (bytes: number, chunk = 100) => {
  let left = bytes;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (left <= 0) return controller.close();
      controller.enqueue(new Uint8Array(Math.min(chunk, left)));
      left -= chunk;
    },
  });
};

describe("from the office to the phone", () => {
  it("the largest message fits at Apple and at Google", async () => {
    const appleServer = await startApple(() => ({ status: 200 }));
    const googleServer = startGoogle({});
    const common = { timeoutMs: 3000, now: () => START, log: () => {} };
    const ios = createApple({
      ...common,
      keyPem: appleKeys.pem,
      keyId: "APPLEKEY01",
      teamId: "TEAM000001",
      topic: "com.example.app",
      origin: appleServer.origin,
      ca: TEST_CA,
    });
    const android = createGoogle({
      ...common,
      account: googleServer.account,
      origin: googleServer.origin,
    });
    const { address, relay } = setup({ services: { ios, android } });
    const http = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (request, server) =>
        relay.fetch(request, server.requestIP(request)!.address),
    });
    cleanup.push(
      () => appleServer.stop(),
      () => googleServer.stop(),
      () => ios.close(),
      () => android.close(),
      () => http.stop(true),
    );

    const device = await generateVapidKeys();
    const id = "i".repeat(64);
    // 103 bytes come on top: 2,816 in all.
    const body = await encryptPushPayload(new Uint8Array(2713).fill(65), {
      p256dh: device.publicKey,
      auth: Buffer.from(new Uint8Array(16)).toString("base64url"),
    });
    expect(body.byteLength).toBe(2816);
    for (const kind of ["ios", "android"] as const) {
      const endpoint = await address({ ...phone(kind), id });
      const response = await fetch(
        `http://127.0.0.1:${http.port}${new URL(endpoint).pathname}`,
        {
          method: "POST",
          headers: {
            TTL: "86400",
            Urgency: "high",
            Topic: "t".repeat(32),
            "Content-Encoding": "aes128gcm",
            Authorization: await vapidAuthorization(
              endpoint,
              officeA,
              SUBJECT,
              START,
            ),
          },
          body,
        },
      );
      expect(response.status).toBe(201);
    }

    const closed = Buffer.from(body).toString("base64url");
    const [toApple] = appleServer.requests;
    expect(toApple.path).toEndWith(IOS);
    expect(JSON.parse(toApple.body)).toMatchObject({ o: id, m: closed });
    expect(Buffer.byteLength(toApple.body)).toBeLessThanOrEqual(4096);
    const { message } = JSON.parse(googleServer.requests[0].body);
    expect(message).toMatchObject({
      token: ANDROID,
      data: { o: id, m: closed },
    });
    expect(
      Object.entries<string>(message.data).join("").length,
    ).toBeLessThanOrEqual(4096);
  });

  it.each([
    ["taken", 201],
    ["dead", 410],
    ["refused", 502],
    ["unavailable", 503],
  ] as const)(
    "a service's %s is %i, and only a dead token has the mark",
    async (result, status) => {
      const { address, send, ios } = setup();
      ios.result = async () => result;
      const response = await send(await address());
      expect(response.status).toBe(status);
      expect(mark(response)).toBe(result === "dead" ? "token-dead" : null);
      expect(ios.sent).toHaveLength(1);
    },
  );

  it("a fault of the relay is 503, and its text goes nowhere", async () => {
    const { address, send, ios, logged } = setup();
    ios.result = async () => {
      throw new Error(`cannot send to ${IOS}`);
    };
    const response = await send(await address());
    expect(response.status).toBe(503);
    expect(mark(response)).toBeNull();
    expect(await response.text()).not.toContain(IOS);
    expect(logged).toHaveLength(1);
    expect(logged[0]).not.toContain(IOS);
  });
});

describe("a phone registers", () => {
  it("and gets an address of the relay that shows nothing", async () => {
    const { address } = setup();
    // Each character of this token takes two in JSON.
    const longest = {
      phone: "android",
      token: '"'.repeat(1024),
      id: "i".repeat(64),
    };
    for (const change of [{}, phone("android"), longest]) {
      const [first, second] = [await address(change), await address(change)];
      expect(first).toMatch(/^https:\/\/push\.example\.com\/send\/[\w-]+$/);
      expect(first.length).toBeLessThanOrEqual(2048);
      expect(second).not.toBe(first);
      const sealed = Buffer.from(first.split("/").at(-1)!, "base64url");
      for (const text of [IOS, ANDROID, "office-1", officeA.publicKey])
        expect(sealed.includes(text)).toBe(false);
    }
  });

  it("with fields that the relay does not know", async () => {
    const { register } = setup();
    expect((await register({ ...phone(), later: true })).status).toBe(201);
  });

  const offCurve = Buffer.alloc(65, 1);
  offCurve[0] = 4;
  it.each<[string, unknown]>([
    ["no JSON", "{"],
    ["no object", [phone()]],
    ["null", "null"],
    ["another kind of phone", { ...phone(), phone: "web" }],
    ["no token", { ...phone(), token: undefined }],
    ["a token that is no text", { ...phone(), token: [IOS] }],
    ["an Apple token that is too short", { ...phone(), token: "a".repeat(62) }],
    ["an Apple token that is too long", { ...phone(), token: "a".repeat(202) }],
    [
      "an Apple token that is not hex",
      { ...phone(), token: "../x".repeat(16) },
    ],
    ["an empty Google token", { ...phone("android"), token: "" }],
    [
      "a Google token that is too long",
      { ...phone("android"), token: "a".repeat(1025) },
    ],
    ["a Google token with a space", { ...phone("android"), token: "a b" }],
    ["no key", { ...phone(), key: undefined }],
    [
      "a key that is not on the curve",
      { ...phone(), key: offCurve.toString("base64url") },
    ],
    ["a short key", { ...phone(), key: officeA.publicKey.slice(0, 44) }],
    ["an empty id", { ...phone(), id: "" }],
    ["an id that is too long", { ...phone(), id: "i".repeat(65) }],
    ["an id with other characters", { ...phone(), id: "a/b" }],
    ["too much text", { ...phone(), more: "x".repeat(4096) }],
  ])("with %s: 400", async (_name, body) => {
    const { register } = setup();
    const response = await register(body);
    expect(response.status).toBe(400);
    expect(mark(response)).toBeNull();
  });
});

describe("the office's signature", () => {
  const swapKey = (header: string, office: VapidKeys) =>
    header.replace(/k=.*/, `k=${office.publicKey}`);
  const sign = (office: VapidKeys, now = START, endpoint = ORIGIN) =>
    vapidAuthorization(endpoint, office, SUBJECT, now);
  const changed = async () => {
    const [header, claims, signature] = (await sign(officeA)).split(".");
    const other = JSON.parse(Buffer.from(claims, "base64url").toString());
    other.sub = "https://other.example.com";
    const text = Buffer.from(JSON.stringify(other)).toString("base64url");
    return `${header}.${text}.${signature}`;
  };

  // The office's own function signs for 12 hours.
  it.each<[string, () => Promise<string | null>]>([
    ["is missing", async () => null],
    ["is not a signature", async () => "vapid t=a.b.c, k=d"],
    ["is another scheme", async () => "Bearer abc"],
    ["is another office's", () => sign(officeB)],
    [
      "is another office's under this one's key",
      async () => swapKey(await sign(officeB), officeA),
    ],
    [
      "is right under another office's key",
      async () => swapKey(await sign(officeA), officeB),
    ],
    ["is for other claims", changed],
    ["is for another service", () => sign(officeA, START, SUBJECT)],
    ["is too old", () => sign(officeA, START - 12 * HOUR - 1000)],
    [
      "is good for over 24 hours",
      () => sign(officeA, START + 12 * HOUR + 60_000),
    ],
  ])("%s: 400", async (_name, authorization) => {
    const { address, send, ios } = setup();
    const endpoint = await address();
    const response = await send(endpoint, {
      headers: { Authorization: await authorization() },
    });
    expect(response.status).toBe(400);
    expect(mark(response)).toBeNull();
    expect(ios.sent).toHaveLength(0);
    // The same request with the right signature passes.
    expect((await send(endpoint)).status).toBe(201);
  });
});

describe("a message", () => {
  type Change = { headers?: Record<string, string | null>; body?: BodyInit };
  it.each<[string, Change]>([
    ["no encoding", { headers: { "Content-Encoding": null } }],
    ["another encoding", { headers: { "Content-Encoding": "aesgcm" } }],
    ["no TTL", { headers: { TTL: null } }],
    ["a TTL below 0", { headers: { TTL: "-1" } }],
    ["a TTL that is not whole", { headers: { TTL: "1.5" } }],
    ["an empty topic", { headers: { Topic: "" } }],
    ["a long topic", { headers: { Topic: "t".repeat(33) } }],
    ["a topic with other characters", { headers: { Topic: "a b" } }],
    ["no body", { body: "" }],
  ])("with %s: 400", async (_name, change) => {
    const { address, send, ios } = setup();
    const response = await send(await address(), change);
    expect(response.status).toBe(400);
    expect(ios.sent).toHaveLength(0);
  });

  it("goes on with its id, body, topic and TTL, which is at most 28 days", async () => {
    const { address, send, ios, android } = setup();
    const endpoint = await address();
    const body = new Uint8Array([9, 8, 7]);
    await send(endpoint, { headers: { TTL: "0", Topic: "t-_9" }, body });
    await send(endpoint, { headers: { TTL: "99999999999" }, body });
    expect(ios.sent).toEqual([
      { token: IOS, id: "office-1", body, ttl: 0, topic: "t-_9" },
      { token: IOS, id: "office-1", body, ttl: 28 * 86_400 },
    ]);
    expect(android.sent).toHaveLength(0);
  });

  it("over 2,816 bytes is 413, with or without its length", async () => {
    const { address, send, ios } = setup();
    const endpoint = await address();
    const status = async (body: BodyInit) =>
      (await send(endpoint, { body })).status;
    expect(await status(new Uint8Array(2816))).toBe(201);
    expect(await status(chunked(2816))).toBe(201);
    expect(ios.sent.map((m) => m.body.byteLength)).toEqual([2816, 2816]);
    expect(await status(new Uint8Array(2817))).toBe(413);
    expect(await status(chunked(2817))).toBe(413);
    // It has no end: the relay must stop reading.
    expect(await status(chunked(Infinity))).toBe(413);
    expect(ios.sent).toHaveLength(2);
  });
});

describe("the sealing keys", () => {
  const at = (...keys: number[]) =>
    setup({ sealer: createSealer(keys.map(seal)) });

  it("can change with no loss: both open, the first one seals", async () => {
    const old = await at(1).address();
    const both = at(2, 1);
    expect((await both.send(old)).status).toBe(201);
    expect(both.ios.sent[0].token).toBe(IOS);
    expect((await at(2).send(await both.address())).status).toBe(201);
  });

  it("an address whose key is gone is 400 and stands in the log", async () => {
    const old = await at(1).address();
    const { send, logged, ios } = at(2);
    const response = await send(old);
    expect(response.status).toBe(400);
    expect(mark(response)).toBeNull();
    expect(logged).toHaveLength(1);
    expect(ios.sent).toHaveLength(0);
  });

  it("an address that was changed is 400, whichever part it is", async () => {
    const { address, send, ios } = setup();
    const endpoint = await address();
    const sealed = Buffer.from(endpoint.split("/").at(-1)!, "base64url");
    const variants = [0, 8, 20, sealed.length - 1].map((at) => {
      const copy = Buffer.from(sealed);
      copy[at] ^= 1;
      return copy.toString("base64url");
    });
    for (const text of [...variants, "abc", "a.b", "%00"]) {
      const response = await send(`${ORIGIN}/send/${text}`);
      expect({ text, status: response.status }).toEqual({ text, status: 400 });
    }
    expect(ios.sent).toHaveLength(0);
  });
});

describe("the limits", () => {
  /** Runs it `times` times and counts the answers. */
  const count = async (times: number, run: () => Promise<Response>) => {
    const statuses: Record<number, number> = {};
    for (let i = 0; i < times; i++) {
      const { status } = await run();
      statuses[status] = (statuses[status] ?? 0) + 1;
    }
    return statuses;
  };

  it("one phone and office: 60 at once, then 20 a minute", async () => {
    const { address, send, state } = setup();
    // Other spellings of the same phone and office, with another id.
    const endpoints = [
      await address(),
      await address({
        token: IOS.toUpperCase(),
        key: `${officeA.publicKey}=`,
        id: "office-2",
      }),
    ];
    let turn = 0;
    const next = () => send(endpoints[turn++ % 2]);
    expect(await count(60, next)).toEqual({ 201: 60 });
    const full = await next();
    expect(full.status).toBe(429);
    expect(full.headers.get("Retry-After")).toBe("3");
    expect(mark(full)).toBeNull();

    // Another office of the same phone has its own.
    const other = await address({ key: officeB.publicKey });
    expect((await send(other, { office: officeB })).status).toBe(201);

    state.now += 2000;
    expect((await next()).status).toBe(429);
    state.now += 1000;
    expect(await count(2, next)).toEqual({ 201: 1, 429: 1 });
  });

  it("a person with a leaked address cannot use it up", async () => {
    const { address, send } = setup();
    const endpoint = await address();
    expect(await count(70, () => send(endpoint, { office: officeB }))).toEqual({
      400: 70,
    });
    expect((await send(endpoint)).status).toBe(201);
  });

  it("one IP address sends 600 at once, to all phones together", async () => {
    const { address, send } = setup();
    for (let i = 0; i < 10; i++) {
      const endpoint = await address({ token: String(i).repeat(64) });
      expect(await count(60, () => send(endpoint))).toEqual({ 201: 60 });
    }
    const endpoint = await address();
    const full = await send(endpoint);
    expect(full.status).toBe(429);
    expect(full.headers.get("Retry-After")).toBe("1");
    expect((await send(endpoint, { ip: "192.0.2.2" })).status).toBe(201);
  });

  it("one IP address registers 100 at once, then 60 a minute", async () => {
    const { register, state } = setup();
    const from = (ip: string) => () => register(phone(), ip);
    expect(await count(100, from("192.0.2.7"))).toEqual({ 201: 100 });
    const full = await register(phone(), "192.0.2.7");
    expect(full.status).toBe(429);
    expect(full.headers.get("Retry-After")).toBe("1");
    // The same address as a socket for both kinds of IP shows it.
    expect((await register(phone(), "::ffff:192.0.2.7")).status).toBe(429);
    expect((await register(phone(), "::ffff:192.0.2.8")).status).toBe(201);
    state.now += 1000;
    expect(await count(2, from("192.0.2.7"))).toEqual({ 201: 1, 429: 1 });

    expect(await count(100, from("2001:db8:0:1::1"))).toEqual({ 201: 100 });
    expect((await register(phone(), "2001:db8:0:1:9::9")).status).toBe(429);
    expect((await register(phone(), "2001:db8:0:2::1")).status).toBe(201);
  });

  it("behind a proxy, the last address of its header counts", async () => {
    const { register, logged } = setup({ clientIpHeader: "X-Forwarded-For" });
    const from = (value: string) => () =>
      register(phone(), "10.0.0.1", { "X-Forwarded-For": value });
    // The client writes the first one.
    let n = 0;
    expect(
      await count(101, () => from(`198.51.100.${n++}, 192.0.2.7`)()),
    ).toEqual({ 201: 100, 429: 1 });
    expect((await from("192.0.2.7, 192.0.2.8")()).status).toBe(201);
    expect(logged).toEqual([]);

    // With no address in it, all count as the proxy.
    expect((await register(phone(), "10.0.0.1")).status).toBe(201);
    expect(logged).toHaveLength(1);
    expect(await count(100, from("unknown"))).toEqual({ 201: 99, 429: 1 });
    expect(logged.join("\n")).not.toContain("10.0.0.1");
  });

  it("with no proxy in the config, that header is only text", async () => {
    const { register } = setup();
    let n = 0;
    expect(
      await count(101, () =>
        register(phone(), OFFICE_IP, { "X-Forwarded-For": `192.0.2.${n++}` }),
      ),
    ).toEqual({ 201: 100, 429: 1 });
  });
});

describe("the health path", () => {
  const read = async (relay: ReturnType<typeof setup>["relay"]) => {
    const response = await relay.fetch(
      new Request("http://127.0.0.1:9/health"),
      "192.0.2.9",
    );
    return { status: response.status, body: await response.json() };
  };

  it.each([
    [true, true, 200],
    [false, true, 503],
    [true, false, 503],
  ])("apple %p, google %p: %i", async (apple, google, status) => {
    const { relay, ios, android } = setup();
    ios.good = async () => apple;
    android.good = async () => google;
    expect(await read(relay)).toEqual({ status, body: { apple, google } });
  });

  it("asks once a minute, however many ask it", async () => {
    const { relay, ios, android, state } = setup();
    const answer = gate<boolean>();
    ios.good = () => answer.opened;
    const all = [read(relay), read(relay)];
    answer.open(true);
    await Promise.all(all);
    state.now += 59_000;
    ios.good = async () => false;
    expect((await read(relay)).status).toBe(200);
    expect([ios.checks, android.checks]).toEqual([1, 1]);
    state.now += 2000;
    expect((await read(relay)).status).toBe(503);
    expect([ios.checks, android.checks]).toEqual([2, 2]);
  });
});

it.each([
  ["GET", "/", 404],
  ["GET", "/send", 404],
  ["POST", "/registers", 404],
  ["GET", "/register", 405],
  ["GET", "/send/abc", 405],
  ["POST", "/health", 405],
])("%s %s is %i, with no mark", async (method, path, status) => {
  const { relay } = setup();
  const response = await relay.fetch(
    new Request(`http://127.0.0.1:9${path}`, { method }),
    OFFICE_IP,
  );
  expect(response.status).toBe(status);
  expect(mark(response)).toBeNull();
});
