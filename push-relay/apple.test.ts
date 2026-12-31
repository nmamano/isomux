// The relay's side of Apple's push service, against a stand-in that speaks
// HTTP/2 over TLS.
import { afterEach, describe, expect, it } from "bun:test";
import { verify } from "node:crypto";
import net, { type AddressInfo } from "node:net";
import { createApple, type AppleOptions } from "./apple.ts";
import type { PushMessage, PushService } from "./push-service.ts";
import {
  appleKeys,
  gate,
  startApple,
  TEST_CA,
  type Answer,
} from "./test-stand-ins.ts";

const NOW = Date.UTC(2027, 0, 15, 12);
const TOKEN = "ab".repeat(32);
const OK: Answer = { status: 200 };
const never = () => new Promise<Answer>(() => {});

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const end of cleanup.splice(0).reverse()) await end();
});

let now = NOW;
let logged: string[] = [];

function connect(origin: string, options: Partial<AppleOptions> = {}) {
  now = NOW;
  logged = [];
  const apple = createApple({
    keyPem: appleKeys.pem,
    keyId: "APPLEKEY01",
    teamId: "TEAM000001",
    topic: "com.example.app",
    timeoutMs: 3000,
    now: () => now,
    log: (line) => logged.push(line),
    origin,
    ca: TEST_CA,
    ...options,
  });
  cleanup.push(() => apple.close());
  return apple;
}

async function setup(
  answer: Parameters<typeof startApple>[0],
  options: Partial<AppleOptions> = {},
  streams?: Parameters<typeof startApple>[1],
) {
  const server = await startApple(answer, streams);
  cleanup.push(() => server.stop());
  return { server, apple: connect(server.origin, options) };
}

const message = (change: Partial<PushMessage> = {}): PushMessage => ({
  token: TOKEN,
  id: "office-1",
  body: new Uint8Array([1, 2, 3, 250]),
  ttl: 3600,
  ...change,
});

const decode = (part: string) =>
  JSON.parse(Buffer.from(part, "base64url").toString());

describe("a message to Apple", () => {
  it("is an alert that the app opens, with the relay's signed token", async () => {
    const { server, apple } = await setup(() => OK);
    expect(await apple.send(message({ topic: "same-thing" }))).toBe("taken");

    const [request] = server.requests;
    expect(request).toMatchObject({
      method: "POST",
      path: `/3/device/${TOKEN}`,
      headers: {
        "apns-topic": "com.example.app",
        "apns-push-type": "alert",
        "apns-priority": "10",
        "apns-expiration": String(NOW / 1000 + 3600),
        "apns-collapse-id": "same-thing",
      },
    });
    expect(JSON.parse(request.body)).toEqual({
      aps: {
        alert: { "loc-key": "relay.message" },
        sound: "default",
        "mutable-content": 1,
      },
      o: "office-1",
      m: "AQID-g",
    });

    const [scheme, jwt] = request.headers.authorization!.split(" ");
    const [header, claims, signature] = jwt.split(".");
    expect(scheme.toLowerCase()).toBe("bearer");
    expect(decode(header)).toMatchObject({ alg: "ES256", kid: "APPLEKEY01" });
    expect(decode(claims)).toEqual({ iss: "TEAM000001", iat: NOW / 1000 });
    expect(
      verify(
        "sha256",
        Buffer.from(`${header}.${claims}`),
        { key: appleKeys.publicKey, dsaEncoding: "ieee-p1363" },
        Buffer.from(signature, "base64url"),
      ),
    ).toBe(true);
  });

  it("with a TTL of 0 is not kept, and with no topic replaces nothing", async () => {
    const { server, apple } = await setup(() => OK);
    expect(await apple.send(message({ ttl: 0 }))).toBe("taken");
    // For Apple, 0 means one try. A time that is over is not the same.
    expect(server.requests[0].headers["apns-expiration"]).toBe("0");
    expect(server.requests[0].headers).not.toHaveProperty("apns-collapse-id");
  });

  it("signs again after 40 minutes, not for each message", async () => {
    const { server, apple } = await setup(() => OK);
    await apple.send(message());
    now = NOW + 39 * 60_000;
    await apple.send(message());
    now = NOW + 41 * 60_000;
    await apple.send(message());
    const [first, second, third] = server.requests.map(
      (r) => r.headers.authorization!,
    );
    expect(second).toBe(first);
    expect(decode(third.split(".")[1]).iat).toBe(now / 1000);
  });
});

it.each([
  [410, "Unregistered", "dead"],
  [410, "ExpiredToken", "dead"],
  // Also for each phone when the relay is set up for the wrong environment.
  [400, "BadDeviceToken", "refused"],
  [400, "DeviceTokenNotForTopic", "refused"],
  [403, "InvalidProviderToken", "refused"],
  [403, "ExpiredProviderToken", "refused"],
  [404, "BadPath", "refused"],
  [413, "PayloadTooLarge", "refused"],
  [429, "TooManyProviderTokenUpdates", "refused"],
  [429, "TooManyRequests", "unavailable"],
  [500, "InternalServerError", "unavailable"],
  [503, "ServiceUnavailable", "unavailable"],
] as const)("Apple's %i %s is %s", async (status, reason, result) => {
  const { apple } = await setup(() => ({ status, body: { reason } }));
  expect(await apple.send(message())).toBe(result);
  if (result === "refused") expect(logged.join("\n")).toContain(reason);
});

it("logs no token and no text of Apple's", async () => {
  const { apple } = await setup(() => ({
    status: 403,
    body: { reason: `Bad token ${TOKEN}` },
  }));
  expect(await apple.send(message())).toBe("refused");
  expect(logged).toHaveLength(1);
  expect(logged[0]).not.toContain(TOKEN);
});

describe("the connection to Apple", () => {
  it("carries a burst from its start, while Apple allows one request at a time", async () => {
    const { server, apple } = await setup(
      () => Bun.sleep(5).then(() => OK),
      {},
      { first: 1, then: 20 },
    );
    const results = await Promise.all(
      Array.from({ length: 50 }, () => apple.send(message())),
    );
    expect(results.filter((r) => r === "taken")).toHaveLength(50);
    expect(server.connections()).toBe(1);
  });

  it("is replaced after no answer, and the other running requests finish", async () => {
    const second = gate<Answer>();
    const arrived = gate();
    const { server, apple } = await setup(
      () => {
        if (server.requests.length === 1) return never();
        if (server.requests.length > 2) return OK;
        arrived.open();
        return second.opened;
      },
      { timeoutMs: 1200 },
    );
    const silent = apple.send(message());
    await Bun.sleep(700);
    const slow = apple.send(message());
    await arrived.opened;
    expect(await silent).toBe("unavailable");

    expect(await apple.send(message())).toBe("taken");
    second.open(OK);
    expect(await slow).toBe("taken");
    expect(server.requests.map((r) => r.connection)).toEqual([1, 1, 2]);
  });

  it("is replaced when Apple ends it, and the running request finishes", async () => {
    const first = gate<Answer>();
    const arrived = gate();
    const { server, apple } = await setup((request) => {
      if (server.requests.length > 1) return OK;
      request.goAway();
      arrived.open();
      return first.opened;
    });
    const running = apple.send(message());
    await arrived.opened;
    // Time for Apple's notice to reach the relay.
    await Bun.sleep(100);
    expect(await apple.send(message())).toBe("taken");
    first.open(OK);
    expect(await running).toBe("taken");
    expect(server.requests.map((r) => r.connection)).toEqual([1, 2]);
  });

  it("that never opens counts in the time for a send, and is tried again", async () => {
    let calls = 0;
    const sockets: net.Socket[] = [];
    const silent = net.createServer((socket) => {
      calls++;
      socket.on("error", () => {});
      sockets.push(socket);
    });
    await new Promise<void>((resolve) =>
      silent.listen(0, "127.0.0.1", () => resolve()),
    );
    cleanup.push(() => {
      for (const socket of sockets) socket.destroy();
      silent.close();
    });
    const { port } = silent.address() as AddressInfo;
    const apple = connect(`https://localhost:${port}`, { timeoutMs: 300 });
    const start = performance.now();
    expect(await apple.send(message())).toBe("unavailable");
    expect(performance.now() - start).toBeLessThan(1500);
    expect(await apple.send(message())).toBe("unavailable");
    expect(calls).toBe(2);
  });

  it("that Apple refuses is unavailable", async () => {
    const server = await startApple(() => OK);
    server.stop();
    const apple = connect(server.origin);
    expect(await apple.send(message())).toBe("unavailable");
    expect(await apple.check()).toBe(false);
  });

  it("closes after the running request", async () => {
    const answer = gate<Answer>();
    const arrived = gate();
    const { apple } = await setup(() => {
      arrived.open();
      return answer.opened;
    });
    const running = apple.send(message());
    await arrived.opened;
    const closed = apple.close();
    answer.open(OK);
    expect(await running).toBe("taken");
    await closed;
  });
});

describe("the check of Apple's key", () => {
  const check = async (answer: Parameters<typeof startApple>[0]) => {
    const { server, apple } = await setup(answer, { timeoutMs: 300 });
    return { good: await (apple satisfies PushService).check(), server };
  };

  it("uses a token of no phone, which Apple refuses only after the key", async () => {
    const { good, server } = await check(() => ({
      status: 400,
      body: { reason: "BadDeviceToken" },
    }));
    expect(good).toBe(true);
    expect(server.requests[0].path).toBe(`/3/device/${"0".repeat(64)}`);
  });

  it.each([
    [
      "refuses the key",
      { status: 403, body: { reason: "InvalidProviderToken" } },
    ],
    ["refuses the topic", { status: 400, body: { reason: "TopicDisallowed" } }],
    ["has a fault", { status: 503, body: { reason: "ServiceUnavailable" } }],
    ["says nothing", null],
  ])("fails when Apple %s", async (_name, answer) => {
    const { good, server } = await check(() => answer ?? never());
    expect(good).toBe(false);
    expect(server.requests).toHaveLength(1);
  });
});
