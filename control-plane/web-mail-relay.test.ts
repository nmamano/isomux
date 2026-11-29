// Hosted Isomux's mail relay through the web tier (task 3be8a01f part 6a), as
// the deployed web role (WEB_GRANTS, least privilege).
//
// POST /api/mail/v1/send is called by an office, server to server: the relay
// key is its only credential, with no session and no origin check. The order
// is the per-address limiter, the Bearer, the per-key limiter (before any
// lookup, so made-up keys cannot load the database), then the key, the body,
// the cap and the send. Each refusal has its own status and {error}.
//
// POST /api/mail-relay-key is the office page's "Make a key": the origin, the
// session, then the domain; the key is shown once.
//
// The rules themselves (body, sanitizer, cap, keys) are in mail-relay.test.ts.
//
// Outside a Next request `auth()` and `next/headers` throw: the session and
// the language are stand-ins; the services and the database are real.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import * as path from "node:path";
import { WEB_GRANTS } from "./roles.ts";
import { accountForDevSignIn } from "./signup.ts";
import { Store } from "./store.ts";
import {
  dropLeastPrivilegedRoles,
  leastPrivilegedDsn,
} from "./testing/least-privilege.ts";
import {
  openTestStoreOn,
  PG_TEST_HOOK_TIMEOUT_MS,
  releaseTestStores,
  testDsn,
} from "./testing/pg.ts";
import {
  MAIL_RELAY_DAILY_CAP,
  MAIL_RELAY_KEY_SHAPE,
  type RelayMail,
} from "./mail-relay.ts";

const WEB = path.join(import.meta.dir, "web");
const AUTH_MODULE = path.join(WEB, "auth.ts");
const LANGUAGE_MODULE = path.join(WEB, "lib/i18n/request.server.ts");
const SERVICES_MODULE = path.join(WEB, "lib/services.server.ts");

let session: { accountId: string; expires: string } | null = null;

const realAuth = { ...(await import(AUTH_MODULE)) };
const realLanguage = { ...(await import(LANGUAGE_MODULE)) };
await mock.module(AUTH_MODULE, () => ({
  ...realAuth,
  auth: async () => session,
}));
await mock.module(LANGUAGE_MODULE, () => ({
  ...realLanguage,
  languageForRequest: async () => "en",
}));

type Post = { POST: (request: Request) => Promise<Response> };
const SEND = (await import(
  path.join(WEB, "app/api/mail/v1/send/route.ts")
)) as Post;
const MAKE = (await import(
  path.join(WEB, "app/api/mail-relay-key/route.ts")
)) as Post;
const { setMailRelaySenderForTest } = (await import(SERVICES_MODULE)) as {
  setMailRelaySenderForTest: (
    s: ((mail: RelayMail) => Promise<boolean>) | null,
  ) => void;
};

const SECRET = "web-mail-relay-secret-0123456789abcdef";
const ORIGIN = "https://cloud.example.com";
const SESSION_END = "2999-01-01T00:00:00.000Z";
const TOKEN = "Q".repeat(43);
const STORE_SLOT = Symbol.for("isomux.control-plane.web.store");
const ENV_KEYS = [
  "AUTH_SECRET",
  "AUTH_URL",
  "CONTROL_PLANE_DB",
  "MAIL_RELAY_RESEND_KEY",
  "MAIL_RELAY_FROM",
];
let savedEnv: Record<string, string | undefined> = {};
let mails: RelayMail[] = [];
let sendAnswer = true;

async function resetSlot(): Promise<void> {
  const held = ((globalThis as { [STORE_SLOT]?: { opening?: Promise<Store> } })[
    STORE_SLOT
  ] ??= {});
  const opening = held.opening;
  delete held.opening;
  if (opening) await (await opening).close().catch(() => {});
}

beforeEach(async () => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  await resetSlot();
  process.env.AUTH_SECRET = SECRET;
  process.env.AUTH_URL = ORIGIN;
  delete process.env.MAIL_RELAY_RESEND_KEY;
  delete process.env.MAIL_RELAY_FROM;
  session = null;
  mails = [];
  sendAnswer = true;
  setMailRelaySenderForTest(async (mail) => {
    mails.push(mail);
    return sendAnswer;
  });
});

afterEach(async () => {
  setMailRelaySenderForTest(null);
  await resetSlot();
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await releaseTestStores();
}, PG_TEST_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await mock.module(AUTH_MODULE, () => realAuth);
  await mock.module(LANGUAGE_MODULE, () => realLanguage);
  await dropLeastPrivilegedRoles();
}, PG_TEST_HOOK_TIMEOUT_MS);

let seq = 0;
let addresses = 0;
/** Each request from its own address, so no test spends another's quota. */
function address(): string {
  addresses += 1;
  return `203.0.${Math.floor(addresses / 250)}.${addresses % 250}`;
}

interface Seeded {
  owner: Store;
  accountId: string;
  instanceId: string;
  host: string;
}

/** One more account owning one live office, in the same database. */
async function addOffice(owner: Store) {
  seq += 1;
  const accountId = (
    await accountForDevSignIn(owner, `owner${seq}@acme.example`)
  ).id;
  const label = `webrelay${seq}`;
  const instanceId = `inst-web-relay-${seq}`;
  await owner.createInstance({
    id: instanceId,
    run_id: null,
    name: `${label}.isomux.app`,
    plan: "V153",
    region: "EU",
    service_state: "live",
    goal: "handed_off",
    access_window_expires_at: null,
  });
  const now = owner.now();
  await owner.sqlRun(
    "insert into name_reservations (name, id, account_id, instance_id, plan, coupon_id, version, created_at, updated_at) " +
      "values ($6, $1, $2, $3, 'monthly', null, 1, $4, $5)",
    [`res-${instanceId}`, accountId, instanceId, now, now, label],
  );
  return { accountId, instanceId, host: `${label}.isomux.app` };
}

/** A bootstrapped schema, one account owning one live office; the facade
 * runs as the web role. */
async function seed(): Promise<Seeded> {
  const dsn = await testDsn();
  await (await Store.open(dsn)).close();
  const owner = await openTestStoreOn(dsn);
  const first = await addOffice(owner);
  process.env.CONTROL_PLANE_DB = await leastPrivilegedDsn({
    dsn,
    grants: WEB_GRANTS,
  });
  return { owner, ...first };
}

async function answer(response: Promise<Response>) {
  const r = await response;
  const text = await r.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON: kept as text.
  }
  return {
    status: r.status,
    noStore: (r.headers.get("cache-control") ?? "").includes("no-store"),
    body,
  };
}

function make(
  instanceId: unknown,
  opts: { origin?: string; raw?: string } = {},
): Promise<Response> {
  return MAKE.POST(
    new Request(`${ORIGIN}/api/mail-relay-key`, {
      method: "POST",
      headers: {
        origin: opts.origin ?? ORIGIN,
        "content-type": "application/json",
        "x-forwarded-for": address(),
      },
      body: opts.raw ?? JSON.stringify({ instanceId }),
    }),
  );
}

async function madeKey(s: Seeded): Promise<string> {
  session = { accountId: s.accountId, expires: SESSION_END };
  const r = await answer(make(s.instanceId));
  session = null;
  if (r.status !== 200) throw new Error(`make key: ${r.status}`);
  return (r.body as { key: string }).key;
}

const mailBody = (over: Record<string, unknown> = {}) => ({
  to: "casey@example.com",
  kind: "email",
  memberName: "Casey",
  officeName: "Acme Labs",
  token: TOKEN,
  language: "en",
  ...over,
});

function send(
  authorization: string | null,
  body: unknown,
  extra: Record<string, string> = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-forwarded-for": address(),
    ...extra,
  };
  if (authorization !== null) headers.authorization = authorization;
  return SEND.POST(
    new Request(`${ORIGIN}/api/mail/v1/send`, {
      method: "POST",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

describe("the relay route as the web role", () => {
  test("a key made on the office page sends one mail with the office's own link; no session, any origin", async () => {
    const s = await seed();
    const key = await madeKey(s);
    expect(key).toMatch(MAIL_RELAY_KEY_SHAPE);
    expect(
      await answer(
        send(`Bearer ${key}`, mailBody(), {
          origin: "https://elsewhere.example",
          // A host the request names is never the link's.
          "x-forwarded-host": "evil.example",
          host: "evil.example",
        }),
      ),
    ).toEqual({ status: 200, noStore: true, body: { ok: true } });
    expect(mails.length).toBe(1);
    expect(mails[0].to).toBe("casey@example.com");
    expect(mails[0].text.match(/https?:\/\/\S+/g)).toEqual([
      `https://${s.host}/i/${TOKEN}`,
    ]);
    // The web role counted it.
    expect(
      await s.owner.sqlAll<{ count: number }>(
        "select count from mail_relay_days where instance_id = $1",
        [s.instanceId],
      ),
    ).toEqual([{ count: 1 }]);
  });

  test("no Bearer, another scheme or an unknown key: 401 bad_key, also with a bad body; nothing sent", async () => {
    const s = await seed();
    await madeKey(s);
    for (const [name, auth, b] of [
      ["no header", null, mailBody()],
      ["basic", "Basic abc", mailBody()],
      ["empty bearer", "Bearer ", mailBody()],
      ["unknown key", `Bearer imr_${"Z".repeat(43)}`, mailBody()],
      ["unknown key, bad body", `Bearer imr_${"Z".repeat(43)}`, "{nope"],
    ] as const)
      expect({ name, ...(await answer(send(auth, b))) }).toEqual({
        name,
        status: 401,
        noStore: true,
        body: { error: "bad_key" },
      });
    expect(mails).toEqual([]);
  });

  test("a good key with a bad body: 400 bad_request; at the cap: 429 daily_cap; a failed send: 502", async () => {
    const s = await seed();
    const key = await madeKey(s);
    for (const b of ["{nope", mailBody({ link: "https://evil.example/" })])
      expect(await answer(send(`Bearer ${key}`, b))).toEqual({
        status: 400,
        noStore: true,
        body: { error: "bad_request" },
      });
    sendAnswer = false;
    expect(await answer(send(`Bearer ${key}`, mailBody()))).toEqual({
      status: 502,
      noStore: true,
      body: { error: "send_failed" },
    });
    sendAnswer = true;
    await s.owner.sqlRun(
      "update mail_relay_days set count = $2 where instance_id = $1",
      [s.instanceId, MAIL_RELAY_DAILY_CAP],
    );
    const capped = await answer(send(`Bearer ${key}`, mailBody()));
    expect(capped).toEqual({
      status: 429,
      noStore: true,
      body: { error: "daily_cap" },
    });
    expect(mails.length).toBe(1);
  });

  test("with no relay sender configured: 503 not_configured", async () => {
    const s = await seed();
    const key = await madeKey(s);
    setMailRelaySenderForTest(null);
    expect(await answer(send(`Bearer ${key}`, mailBody()))).toEqual({
      status: 503,
      noStore: true,
      body: { error: "not_configured" },
    });
  });

  test("one address past 120 calls in 10 minutes is refused before the Bearer and the body", async () => {
    const s = await seed();
    const key = await madeKey(s);
    const ip = "198.18.7.7";
    for (let i = 0; i < 120; i++) {
      const r = await send(null, mailBody(), { "x-forwarded-for": ip });
      expect(r.status).toBe(401);
    }
    const r = await send(`Bearer ${key}`, mailBody(), {
      "x-forwarded-for": ip,
    });
    expect(r.status).toBe(429);
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(mails).toEqual([]);
    // The control: the same key from another address is let in.
    expect((await send(`Bearer ${key}`, mailBody())).status).toBe(200);
  });

  test("one key past 60 calls in 10 minutes is refused, from any address, before the key is looked up", async () => {
    await seed();
    const made = `Bearer imr_${"K".repeat(43)}`;
    for (let i = 0; i < 60; i++)
      expect((await send(made, mailBody())).status).toBe(401);
    const r = await send(made, mailBody());
    expect(r.status).toBe(429);
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    // The control: another made-up key from a fresh address is still looked up.
    expect(
      (await send(`Bearer imr_${"L".repeat(43)}`, mailBody())).status,
    ).toBe(401);
  });

  test("the log names no key, token or full address", async () => {
    const s = await seed();
    const key = await madeKey(s);
    const lines: string[] = [];
    const saved = {
      log: console.log,
      error: console.error,
      warn: console.warn,
      info: console.info,
    };
    const grab = (...args: unknown[]) => {
      lines.push(
        args
          .map((a) => (typeof a === "string" ? a : JSON.stringify(a)))
          .join(" "),
      );
    };
    console.log = console.error = console.warn = console.info = grab;
    try {
      await send(`Bearer ${key}`, mailBody({ to: "zq7person@example.com" }));
      sendAnswer = false;
      await send(`Bearer ${key}`, mailBody({ to: "zq7person@example.com" }));
      await send(`Bearer ${key}`, mailBody({ kind: "nope" }));
    } finally {
      Object.assign(console, saved);
    }
    const all = lines.join("\n");
    // The enabling condition: the relay logged its sends.
    expect(all).toContain(s.instanceId);
    expect(all).not.toContain(key.slice(4));
    expect(all).not.toContain(TOKEN);
    expect(all).not.toContain("zq7person");
  });
});

describe("making a key on the office page", () => {
  test("the owner gets a new key once, not cached; it stops the one before", async () => {
    const s = await seed();
    session = { accountId: s.accountId, expires: SESSION_END };
    const first = await answer(make(s.instanceId));
    expect(first).toEqual({
      status: 200,
      noStore: true,
      body: { ok: true, key: expect.stringMatching(MAIL_RELAY_KEY_SHAPE) },
    });
    const second = await answer(make(s.instanceId));
    const k1 = (first.body as { key: string }).key;
    const k2 = (second.body as { key: string }).key;
    expect(k2).not.toBe(k1);
    session = null;
    expect((await send(`Bearer ${k1}`, mailBody())).status).toBe(401);
    expect((await send(`Bearer ${k2}`, mailBody())).status).toBe(200);
  });

  test("signed out 401, off-site 403, a bad body 400, another account's office 404; no key is made", async () => {
    const s = await seed();
    const other = await addOffice(s.owner);
    session = null;
    expect((await make(s.instanceId)).status).toBe(401);
    session = { accountId: s.accountId, expires: SESSION_END };
    expect(
      (await make(s.instanceId, { origin: "https://elsewhere.example" }))
        .status,
    ).toBe(403);
    expect((await make(null, { raw: "{nope" })).status).toBe(400);
    expect((await make(42)).status).toBe(400);
    expect((await make(other.instanceId)).status).toBe(404);
    expect(await s.owner.sqlAll("select id from mail_relay_keys")).toEqual([]);
    // The control: the owner's own office.
    expect((await make(s.instanceId)).status).toBe(200);
  });
});
