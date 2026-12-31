// The relay's side of Google's push service, against a stand-in.
import { afterEach, describe, expect, it } from "bun:test";
import { verify } from "node:crypto";
import { createGoogle, type GoogleOptions } from "./google.ts";
import type { PushMessage } from "./push-service.ts";
import {
  accessToken,
  gate,
  googleError,
  googleKeys,
  startGoogle,
  type Answer,
} from "./test-stand-ins.ts";

const NOW = Date.UTC(2027, 0, 15, 12);
const TOKEN = "phone:token_of-android";
const never = () => new Promise<Answer>(() => {});

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const end of cleanup.splice(0).reverse()) await end();
});

let now = NOW;
let logged: string[] = [];

function setup(
  handlers: Parameters<typeof startGoogle>[0] = {},
  options: Partial<GoogleOptions> = {},
) {
  now = NOW;
  logged = [];
  const server = startGoogle(handlers);
  const google = createGoogle({
    account: server.account,
    timeoutMs: 3000,
    now: () => now,
    log: (line) => logged.push(line),
    origin: server.origin,
    ...options,
  });
  cleanup.push(
    () => server.stop(),
    () => google.close(),
  );
  return { server, google };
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

describe("a message to Google", () => {
  it("is a data message that wakes the phone", async () => {
    const { server, google } = setup();
    expect(await google.send(message({ topic: "same-thing" }))).toBe("taken");
    const [request] = server.requests;
    expect(request.path).toBe("/v1/projects/test-project/messages:send");
    expect(request.authorization).toBe("Bearer access-1");
    const sent = JSON.parse(request.body);
    // The whole message: no collapse key and no text for the phone to show.
    expect(sent).toEqual({
      message: {
        fid: TOKEN,
        data: { o: "office-1", m: "AQID-g" },
        android: { priority: expect.any(String), ttl: "3600s" },
      },
    });
    expect(sent.message.android.priority.toUpperCase()).toBe("HIGH");
  });

  it("uses an access token that the service account signed for", async () => {
    const { server, google } = setup();
    await google.send(message());
    const form = new URLSearchParams(server.tokenRequests[0]);
    expect(form.get("grant_type")).toBe(
      "urn:ietf:params:oauth:grant-type:jwt-bearer",
    );
    const [header, claims, signature] = form.get("assertion")!.split(".");
    expect(decode(header)).toMatchObject({ alg: "RS256", kid: "google-key-1" });
    expect(decode(claims)).toMatchObject({
      iss: googleKeys.account.client_email,
      aud: server.account.token_uri,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      iat: NOW / 1000,
    });
    expect(decode(claims).exp).toBeGreaterThan(NOW / 1000);
    expect(decode(claims).exp).toBeLessThanOrEqual(NOW / 1000 + 3600);
    expect(
      verify(
        "sha256",
        Buffer.from(`${header}.${claims}`),
        googleKeys.publicKey,
        Buffer.from(signature, "base64url"),
      ),
    ).toBe(true);
  });
});

it.each([
  [404, "NOT_FOUND", "UNREGISTERED", "dead"],
  // A wrong project or path: it says nothing about the phone.
  [404, "NOT_FOUND", undefined, "refused"],
  [400, "INVALID_ARGUMENT", "INVALID_ARGUMENT", "refused"],
  [403, "PERMISSION_DENIED", "SENDER_ID_MISMATCH", "refused"],
  [401, "UNAUTHENTICATED", "THIRD_PARTY_AUTH_ERROR", "refused"],
  [429, "RESOURCE_EXHAUSTED", "QUOTA_EXCEEDED", "unavailable"],
  [500, "INTERNAL", "INTERNAL", "unavailable"],
  [503, "UNAVAILABLE", "UNAVAILABLE", "unavailable"],
] as const)("Google's %i %s %s is %s", async (status, name, code, result) => {
  const { google } = setup({
    send: () => googleError(status, name, code, TOKEN),
  });
  expect(await google.send(message())).toBe(result);
  expect(logged.join("\n")).not.toContain(TOKEN);
  if (result === "refused") expect(logged.join("\n")).toContain(code ?? name);
});

it("a Google that says nothing is unavailable, for the token and for the message", async () => {
  for (const handlers of [{ token: never }, { send: never }]) {
    const { google } = setup(handlers, { timeoutMs: 300 });
    const start = performance.now();
    expect(await google.send(message())).toBe("unavailable");
    expect(performance.now() - start).toBeLessThan(1500);
  }
});

it("a Google that cannot be reached is unavailable", async () => {
  const { server, google } = setup();
  await server.stop();
  expect(await google.send(message())).toBe("unavailable");
  expect(await google.check()).toBe(false);
});

describe("Google's access token", () => {
  it("is asked for once by a burst, and again 5 minutes before its end", async () => {
    const { server, google } = setup();
    await Promise.all(Array.from({ length: 10 }, () => google.send(message())));
    now = NOW + 54 * 60_000;
    expect(await google.send(message())).toBe("taken");
    expect(server.requests.map((r) => r.authorization)).toEqual(
      Array.from({ length: 11 }, () => "Bearer access-1"),
    );
    now = NOW + 56 * 60_000;
    expect(await google.send(message())).toBe("taken");
    expect(server.requests.at(-1)!.authorization).toBe("Bearer access-2");
    expect(server.tokenRequests).toHaveLength(2);
  });

  it("goes after a 401 for it, not after a late 401 for the one before", async () => {
    const late = gate<Answer>();
    const arrived = gate();
    const refused = googleError(401, "UNAUTHENTICATED");
    const { server, google } = setup({
      send: () => {
        if (server.requests.length === 1) {
          arrived.open();
          return late.opened;
        }
        return server.requests.length === 2 ? refused : { status: 200 };
      },
    });
    const first = google.send(message());
    await arrived.opened;
    expect(await google.send(message())).toBe("refused");
    expect(await google.send(message())).toBe("taken");
    late.open(refused);
    expect(await first).toBe("refused");
    expect(await google.send(message())).toBe("taken");
    expect(server.requests.map((r) => r.authorization)).toEqual([
      "Bearer access-1",
      "Bearer access-1",
      "Bearer access-2",
      "Bearer access-2",
    ]);
  });

  it.each([
    [400, "refused"],
    [401, "refused"],
    [500, "unavailable"],
  ] as const)(
    "that Google answers with %i is %s, and the next send asks again",
    async (status, result) => {
      const { server, google } = setup({
        token: (count) =>
          count === 1
            ? { status, body: { error: "invalid_grant" } }
            : accessToken(count),
      });
      expect(await google.send(message())).toBe(result);
      expect(server.requests).toHaveLength(0);
      expect(await google.send(message())).toBe("taken");
    },
  );
});

describe("the check of Google's key", () => {
  it.each([
    [googleError(400, "INVALID_ARGUMENT", "INVALID_ARGUMENT"), true],
    [googleError(404, "NOT_FOUND", "UNREGISTERED"), true],
    [googleError(404, "NOT_FOUND"), false],
    [googleError(403, "PERMISSION_DENIED"), false],
    [googleError(401, "UNAUTHENTICATED"), false],
    [googleError(503, "UNAVAILABLE", "UNAVAILABLE"), false],
  ])("is a dry run (case %#)", async (answer, good) => {
    const { server, google } = setup({ send: () => answer });
    expect(await google.check()).toBe(good);
    expect(server.requests).toHaveLength(1);
    const sent = JSON.parse(server.requests[0].body);
    expect(sent.validate_only).toBe(true);
    // The same target field as a real message, and no second one.
    expect(sent.message).toEqual({
      fid: expect.any(String),
      data: expect.anything(),
    });
  });

  it("fails when Google gives no access token", async () => {
    const { server, google } = setup({
      token: () => ({ status: 400, body: { error: "invalid_grant" } }),
    });
    expect(await google.check()).toBe(false);
    expect(server.tokenRequests).toHaveLength(1);
  });
});
