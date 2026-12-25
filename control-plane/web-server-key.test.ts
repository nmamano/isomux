// POST /api/server-key (task 82efc8d6), as the deployed web role: who may send
// a public key, and what the answers give away. The rules of the save itself
// are in customer-key.test.ts.
//
// Outside a Next request `auth()` throws: the session is a stand-in; the
// services and the database are real.

import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import * as path from "node:path";
import { WEB_GRANTS } from "./roles.ts";
import { accountForDevSignIn, reserveOffice } from "./signup.ts";
import type { Store } from "./store.ts";
import { insertSubscription } from "./stripe/billing-store.ts";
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

const WEB = path.join(import.meta.dir, "web");
const AUTH_MODULE = path.join(WEB, "auth.ts");
let session: { accountId: string; expires: string } | null = null;
const realAuth = { ...(await import(AUTH_MODULE)) };
await mock.module(AUTH_MODULE, () => ({
  ...realAuth,
  auth: async () => session,
}));
const { POST } = (await import(
  path.join(WEB, "app/api/server-key/route.ts")
)) as { POST: (request: Request) => Promise<Response> };

const ORIGIN = "https://cloud.example.com";
const STORE_SLOT = Symbol.for("isomux.control-plane.web.store");
const KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcH";
const OTHER_KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI";
const ENV_KEYS = ["AUTH_URL", "CONTROL_PLANE_DB"];
let savedEnv: Record<string, string | undefined> = {};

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
  process.env.AUTH_URL = ORIGIN;
  session = null;
});
afterEach(async () => {
  await resetSlot();
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await releaseTestStores();
}, PG_TEST_HOOK_TIMEOUT_MS);
afterAll(async () => {
  await mock.module(AUTH_MODULE, () => realAuth);
  await dropLeastPrivilegedRoles();
}, PG_TEST_HOOK_TIMEOUT_MS);

const post = (body: unknown, origin = ORIGIN) =>
  POST(
    new Request(`${ORIGIN}/api/server-key`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );

test("only the office's signed-in owner, from our own page, saves a key; no answer holds one", async () => {
  const dsn = await testDsn();
  const store = await openTestStoreOn(dsn);
  const owner = await accountForDevSignIn(store, "owner@example.com");
  const stranger = await accountForDevSignIn(store, "stranger@example.com");
  const office = await reserveOffice(store, {
    accountId: owner.id,
    officeName: "acme",
    plan: "office",
  });
  if (!office.ok) throw new Error(office.reason);
  const instanceId = office.reservation.instance_id;
  await store.tx(() =>
    insertSubscription(store, {
      id: "sub-1",
      account_id: owner.id,
      instance_id: instanceId,
      stripe_customer_id: "cus-1",
      status: "active",
      current_period_end: null,
      cancel_at_period_end: 0,
      ended_at: null,
      canceled_at: null,
      cancellation_reason: null,
      discount_percent_off: null,
      discount_coupon_id: null,
      discount_ends_at: null,
      ever_full_discount: 0,
      latest_invoice_id: null,
      payment_failures: 0,
      exhaustion_observed_at: null,
      coupon_grace_until: null,
      episode_id: null,
      last_event_id: null,
      last_event_created: null,
    }),
  );
  process.env.CONTROL_PLANE_DB = await leastPrivilegedDsn({
    dsn,
    grants: WEB_GRANTS,
  });
  const stored = async () =>
    (await store.getInstance(instanceId))?.customer_ssh_key ?? null;
  const as = (accountId: string) => {
    session = { accountId, expires: "2999-01-01T00:00:00.000Z" };
  };
  const good = { instanceId, publicKey: KEY };

  expect((await post(good)).status).toBe(401);
  as(owner.id);
  expect((await post(good, "https://evil.example.com")).status).toBe(403);
  for (const bad of ["not json", {}, { instanceId }, { publicKey: KEY }])
    expect((await post(bad)).status).toBe(400);
  as(stranger.id);
  const foreign = await post(good);
  expect([foreign.status, await foreign.json()]).toMatchObject([
    409,
    { ok: false, code: "not_yours" },
  ]);
  expect(await stored()).toBeNull();

  as(owner.id);
  const saved = await post(good);
  expect([saved.status, await saved.json()]).toEqual([200, { ok: true }]);
  expect(await stored()).toBe(KEY);

  const second = await post({ instanceId, publicKey: OTHER_KEY });
  const answer = await second.text();
  expect([second.status, JSON.parse(answer)]).toMatchObject([
    409,
    { ok: false, code: "key_already_saved" },
  ]);
  expect(answer).not.toContain(KEY.split(" ")[1]);
  expect(answer).not.toContain("SHA256:");
  expect(await stored()).toBe(KEY);
});
