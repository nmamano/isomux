// The endpoint behind "Report" in the phone apps (task fc77b54c). Anyone can
// post to it and it has no bot check, so its limits and what it does with the
// text are the contract. The real handler runs with a fetch that stands in for
// Resend and records every call.

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
  spyOn,
} from "bun:test";
import handler, { APP_REPORT_LIMITS } from "./app-report.ts";

const RESEND = "https://api.resend.com/emails";
const KEY = "resend-key-test";
// In every text and in every fault of the stand-in, so that a log line that
// quotes one of them is seen.
const PRIVATE = "private-words-of-the-person";
const DAY_S = 86_400;

const realFetch = globalThis.fetch;
const realKey = process.env.RESEND_API_KEY;

let calls: { url: string; init: RequestInit }[] = [];
let resend: () => Promise<Response>;
let logged: string[] = [];
let spies: { mockRestore(): void }[] = [];
let lastIp = 0;
// The limits live as long as the process: each test starts two days after the
// one before it, with addresses of its own.
let start = Date.parse("2027-01-01T12:00:00Z");
const at = (seconds: number) => setSystemTime(new Date(start + seconds * 1000));
const newIp = () => `2001:db8::${(++lastIp).toString(16)}`;

beforeEach(() => {
  start += 2 * DAY_S * 1000;
  at(0);
  calls = [];
  logged = [];
  process.env.RESEND_API_KEY = KEY;
  resend = () => Promise.resolve(Response.json({ id: "mail-1" }));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input instanceof Request ? input.url : input),
      init: init ?? {},
    });
    return resend();
  }) as typeof fetch;
  spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
    spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map((arg) => Bun.inspect(arg)).join(" "));
    }),
  );
});
afterEach(() => {
  for (const spy of spies) spy.mockRestore();
  setSystemTime();
  globalThis.fetch = realFetch;
  if (realKey === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = realKey;
  // Whatever a test did: a log line never holds the text or the key.
  for (const secret of [PRIVATE, KEY])
    expect(logged.filter((entry) => entry.includes(secret))).toEqual([]);
});

function send(
  body: unknown,
  {
    ip = newIp(),
    type = "application/json",
    method = "POST",
  }: { ip?: string; type?: string | null; method?: string } = {},
): Promise<Response> {
  const headers = new Headers({
    "x-forwarded-for": `${ip}, 10.0.0.1`,
    "user-agent": "TestPhone/1.0",
  });
  if (type !== null) headers.set("content-type", type);
  return Promise.resolve(
    handler(
      new Request("https://isomux.com/api/app-report", {
        method,
        headers,
        body:
          method === "POST"
            ? // Bytes, so that Request adds no content type of its own.
              new TextEncoder().encode(
                typeof body === "string" ? body : JSON.stringify(body),
              )
            : undefined,
      }),
    ),
  );
}

async function errorOf(res: Response) {
  expect(res.headers.get("cache-control")).toBe("no-store");
  const { error } = (await res.json()) as {
    error: { code: string; field?: string };
  };
  return [res.status, error.code, error.field ?? null];
}

const mail = (index = 0) =>
  JSON.parse(String(calls[index]!.init.body)) as Record<string, unknown>;

it("mails the text to our mailbox, and nothing else of the request", async () => {
  const text = `${PRIVATE}\r\nBcc: victim@example.com\nReply-To: a@example.com`;
  const ip = newIp();
  const res = await send(
    { message: `  ${text}\n`, subject: "Buy", to: "victim@example.com" },
    { ip, type: "Application/JSON; charset=utf-8" },
  );
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
  expect(res.headers.get("cache-control")).toBe("no-store");
  await send({ message: "Another text" });

  expect(calls.map((call) => call.url)).toEqual([RESEND, RESEND]);
  const { init } = calls[0]!;
  expect(init.method).toBe("POST");
  expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${KEY}`);
  expect(init.signal).toBeInstanceOf(AbortSignal);
  // No reply_to, no headers, no html.
  expect(Object.keys(mail()).sort()).toEqual(["from", "subject", "text", "to"]);
  expect(mail().from).toMatch(/@isomux\.com>?$/);
  expect([mail().to].flat()).toEqual(["llc@isomux.com"]);
  expect(mail().text).toContain(text);
  expect(mail().text).not.toContain(ip);
  expect(mail().text).not.toContain("TestPhone");
  // The two mails differ in their text only.
  expect(mail().text).not.toBe(mail(1).text);
  expect({ ...mail(), text: "" }).toEqual({ ...mail(1), text: "" });
});

describe("the longest text", () => {
  for (const [name, letter] of [
    ["Japanese", "日"],
    ["quotes, which JSON writes with two characters", '"'],
  ] as const)
    it(`takes 5,000 characters of ${name}`, async () => {
      const message = letter.repeat(5_000);
      expect((await send({ message: `\n${message} ` })).status).toBe(200);
      expect(mail().text).toContain(message);
    });
});

describe("a request that it refuses sends no mail", () => {
  const good = { message: PRIVATE };
  const cases: [
    string,
    unknown,
    { type?: string | null; method?: string },
    (string | number | null)[],
  ][] = [
    ["a GET", null, { method: "GET" }, [405, "method_not_allowed", null]],
    // The content types that a page of any other site can post without asking.
    ...[
      "text/plain",
      "text/plain; x=application/json",
      "application/x-www-form-urlencoded",
      "multipart/form-data; boundary=x",
      null,
    ].map(
      (type) =>
        [
          `content type ${type}`,
          good,
          { type },
          [415, "unsupported_media_type", null],
        ] as (typeof cases)[number],
    ),
    [
      // Fewer characters than the cap has bytes.
      "a body over the cap in bytes",
      { message: PRIVATE, more: "é".repeat(10_000) },
      {},
      [413, "request_too_large", null],
    ],
    ["broken JSON", `{"message": "${PRIVATE}`, {}, [400, "invalid_json", null]],
    ["null", "null", {}, [400, "invalid_json", null]],
    ["a list", [PRIVATE], {}, [400, "invalid_json", null]],
    ...[undefined, 5, [PRIVATE], "", " \n ", "m".repeat(5_001)].map(
      (message) =>
        [
          `the message ${JSON.stringify(message)}`.slice(0, 40),
          { message },
          {},
          [400, "invalid_request", "message"],
        ] as (typeof cases)[number],
    ),
  ];
  for (const [name, body, options, expected] of cases)
    it(name, async () => {
      expect(await errorOf(await send(body, options))).toEqual(expected);
      expect(calls).toHaveLength(0);
    });

  it("a server without the key", async () => {
    delete process.env.RESEND_API_KEY;
    expect(await errorOf(await send(good))).toEqual([
      503,
      "not_configured",
      null,
    ]);
    expect(calls).toHaveLength(0);
  });
});

it("gives no other site leave to post", async () => {
  const res = await send(null, { method: "OPTIONS" });
  expect(res.status).toBe(405);
  expect(
    [...res.headers.keys()].filter((name) => name.startsWith("access-control")),
  ).toEqual([]);
});

for (const [name, answer] of [
  ["an error", () => Promise.resolve(new Response(PRIVATE, { status: 500 }))],
  ["a refused key", () => Promise.resolve(new Response(KEY, { status: 401 }))],
  [
    "no connection",
    () => Promise.reject(new TypeError(`failed: ${PRIVATE} ${KEY}`)),
  ],
] satisfies [string, () => Promise<Response>][])
  it(`says that nothing was sent when Resend gives ${name}, and logs it`, async () => {
    resend = answer;
    expect(await errorOf(await send({ message: PRIVATE }))).toEqual([
      502,
      "send_failed",
      null,
    ]);
    expect(calls).toHaveLength(1);
    // We learn of it. afterEach checks what the line holds.
    expect(logged).toHaveLength(1);
  });

describe("the limits", () => {
  // Counts for the address, and sends no mail.
  const bad = (ip: string) => send("{", { ip });

  it("takes 3 posts in 10 minutes from one address, good or bad", async () => {
    const ip = newIp();
    for (let i = 0; i < 3; i++) expect((await bad(ip)).status).toBe(400);
    at(60);
    const res = await send({ message: PRIVATE }, { ip });
    expect(res.headers.get("retry-after")).toBe("540");
    expect((await errorOf(res)).slice(0, 2)).toEqual([
      429,
      "rate_limit_exceeded",
    ]);
    expect(calls).toHaveLength(0);
    // Another address has its own count.
    expect((await send({ message: PRIVATE })).status).toBe(200);
    at(601);
    expect((await send({ message: PRIVATE }, { ip })).status).toBe(200);
  });

  it("takes 10 posts a day from one address", async () => {
    const ip = newIp();
    for (let i = 0; i < 10; i++) {
      at(i * 601);
      expect((await bad(ip)).status).toBe(400);
    }
    at(10 * 601);
    expect((await bad(ip)).status).toBe(429);
    at(DAY_S);
    expect((await bad(ip)).status).toBe(400);
  });

  // The day's mails are shared with the sign-in mails of cloud.isomux.com.
  it("sends 20 mails a day for all addresses, also when they come at once", async () => {
    expect(APP_REPORT_LIMITS.mailsPerDay).toBe(20);
    // Requests that never get to a mail take nothing from the day.
    for (let i = 0; i < 25; i++) expect((await bad(newIp())).status).toBe(400);
    delete process.env.RESEND_API_KEY;
    for (let i = 0; i < 25; i++)
      expect((await send({ message: PRIVATE })).status).toBe(503);
    process.env.RESEND_API_KEY = KEY;

    // A mail that fails was tried, so it counts.
    resend = () => Promise.resolve(new Response("", { status: 500 }));
    for (let i = 0; i < 5; i++)
      expect((await send({ message: PRIVATE })).status).toBe(502);

    const held = Promise.withResolvers<void>();
    resend = () => held.promise.then(() => Response.json({ id: "mail" }));
    const posts = Array.from({ length: 18 }, () => send({ message: PRIVATE }));
    // The refused ones do not wait for Resend.
    const refused = await Promise.race([...posts, Bun.sleep(1_000)]);
    expect(refused?.status).toBe(429);
    const wait = Number(refused!.headers.get("retry-after"));
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(DAY_S);
    held.resolve();
    const statuses = (await Promise.all(posts)).map((res) => res.status);
    expect(statuses.filter((status) => status === 200)).toHaveLength(15);
    expect(statuses.filter((status) => status === 429)).toHaveLength(3);
    expect(calls).toHaveLength(20);

    at(DAY_S + 1);
    expect((await send({ message: PRIVATE })).status).toBe(200);
  });
});
