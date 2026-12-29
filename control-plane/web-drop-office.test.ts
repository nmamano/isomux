// "Choose another name or plan" on an unpaid office (task 9dea2d4d), at the
// service the signup route calls: the real facade, on a real database, as the
// web tier's role, against a Stripe that keeps its sessions and replays saved
// answers as the real one does.
//
// THE RULE UNDER TEST: the payment page ends first, and the office goes only
// when Stripe says that page is over. So a visitor never pays the old price for
// a dropped office, and never loses an office they paid for.
//
// The last part is an unpaid office whose promotional code stops working
// (task b736939a), which "Continue signup" meets too.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { WEB_GRANTS } from "./roles.ts";
import {
  accountForDevSignIn,
  advanceExpiredOrdinaryCheckout,
  recordOrdinaryCheckoutSession,
  recordTerminalOrdinarySession,
  reservationByName,
  reserveOffice,
  type ReservationRow,
} from "./signup.ts";
import { Store } from "./store.ts";
import { insertSubscription } from "./stripe/billing-store.ts";
import {
  dropLeastPrivilegedRoles,
  leastPrivilegedDsn,
} from "./testing/least-privilege.ts";
import {
  openTestStoreOn,
  PG_TEST_HOOK_TIMEOUT_MS,
  releaseTestStores,
  TARGET_IS_LOCAL,
  testDsn,
} from "./testing/pg.ts";
import { translatorFor } from "./web/lib/i18n/translate.ts";
import { SUPPORT_EMAIL } from "./web/lib/support-email.ts";
import {
  continueSignup,
  dropUnpaidOffice,
  signUpOffice,
  signupPageState,
} from "./web/lib/services.server.ts";

/** The symbol the facade caches its store on (web-store-lifetime.test.ts). */
const STORE_SLOT = Symbol.for("isomux.control-plane.web.store");

const ENV: Record<string, string> = {
  AUTH_URL: "https://cloud.example.test",
  CONTROL_PLANE_ENTRY_PRICE_ID: "price_entry",
  CONTROL_PLANE_POWERUSER_PRICE_ID: "price_poweruser",
  CONTROL_PLANE_STRIPE_MODE: "test",
  STRIPE_TEST_SECRET_KEY: "sk_test_NOT_A_REAL_KEY_ONLY_A_SHAPE",
};
const ENV_KEYS = [...Object.keys(ENV), "CONTROL_PLANE_DB"];

type Answer = { status: number; body: Record<string, unknown> };

const SESSIONS = "/v1/checkout/sessions";

class FakeStripe {
  sessions = new Map<string, { status: string; price: string | null }>();
  calls: string[] = [];
  /** What the expire request does. `lost` ends the session and answers 500. */
  expire: "works" | "lost" | "fails" | "forbidden" = "works";
  read: "works" | "down" | "live-mode" = "works";
  create: "works" | "refused" = "works";
  /** What a read of any promotional code gives. */
  coupon: "works" | "gone" | "down" = "works";
  /** Another request's work, just before Stripe answers this call. */
  during: ((call: string) => Promise<void>) | null = null;
  private saved = new Map<string, { sent: string; answer: Answer }>();
  private made = 0;

  /** Stripe forgets a key after 24 hours. */
  forgetKeys(): void {
    this.saved.clear();
  }

  open(): string[] {
    return [...this.sessions]
      .filter(([, session]) => session.status === "open")
      .map(([id]) => id);
  }

  fetch = async (
    url: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const { pathname } = new URL(url instanceof Request ? url.url : url);
    const method = init?.method ?? "GET";
    const call = `${method} ${pathname}`;
    this.calls.push(call);
    await this.during?.(call);
    const sent = typeof init?.body === "string" ? init.body : "";
    const key = new Headers(init?.headers).get("Idempotency-Key");
    const kept = key === null ? undefined : this.saved.get(key);
    const answer: Answer =
      kept === undefined
        ? this.answer(method, pathname, new URLSearchParams(sent))
        : kept.sent === sent
          ? kept.answer
          : refusal(400, "this key was used with other parameters");
    if (key !== null && kept === undefined)
      this.saved.set(key, { sent, answer });
    return Response.json(answer.body, { status: answer.status });
  };

  private answer(method: string, path: string, sent: URLSearchParams): Answer {
    if (method === "GET" && path.startsWith("/v1/coupons/")) {
      if (this.coupon === "down") return refusal(503, "down");
      if (this.coupon === "gone") return refusal(404, "no such coupon");
      return {
        status: 200,
        body: { livemode: false, valid: true, percent_off: 100 },
      };
    }
    if (method === "POST" && path === "/v1/customers")
      return this.create === "refused"
        ? refusal(400, "no customer for you")
        : { status: 200, body: { id: "cus_1", livemode: false } };
    if (method === "POST" && path === SESSIONS) {
      const id = `cs_${++this.made}`;
      this.sessions.set(id, {
        status: "open",
        price: sent.get("line_items[0][price]"),
      });
      return { status: 200, body: this.view(id) };
    }
    const [, id, verb] =
      /^\/v1\/checkout\/sessions\/([^/]+)(?:\/(expire))?$/.exec(path) ?? [];
    const session = id === undefined ? undefined : this.sessions.get(id);
    if (verb === "expire" && method === "POST") {
      if (this.expire === "forbidden")
        return refusal(403, "this key may not end a session");
      if (this.expire === "fails") return refusal(500, "try later");
      if (!session) return refusal(404, "no such session");
      if (session.status !== "open")
        return refusal(400, "only an open session can be expired");
      session.status = "expired";
      if (this.expire === "lost") return refusal(500, "the answer was lost");
      return { status: 200, body: this.view(id!) };
    }
    if (method === "GET" && id !== undefined) {
      if (this.read === "down") return refusal(503, "down");
      if (!session) return refusal(404, "no such session");
      return {
        status: 200,
        body: { ...this.view(id), livemode: this.read === "live-mode" },
      };
    }
    throw new Error(`the fake Stripe has no answer for ${method} ${path}`);
  }

  private view(id: string): Record<string, unknown> {
    const { status } = this.sessions.get(id)!;
    return {
      id,
      status,
      url: status === "open" ? `https://checkout.stripe.test/${id}` : null,
      expires_at: Math.floor(Date.now() / 1000) + 86_400,
      payment_status: status === "complete" ? "paid" : "unpaid",
      livemode: false,
    };
  }
}

function refusal(status: number, message: string): Answer {
  return { status, body: { error: { type: "fake_error", message } } };
}

let savedEnv: Record<string, string | undefined> = {};
const realFetch = globalThis.fetch;
const realTimeout = globalThis.setTimeout;
let stripe: FakeStripe;
let logged: string[];
let errorSpy: ReturnType<typeof spyOn<Console, "error">>;
let owner: Store;
let mine: string;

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
  Object.assign(process.env, ENV);
  await resetSlot();
  const dsn = await testDsn();
  await (await Store.open(dsn)).close();
  owner = await openTestStoreOn(dsn);
  mine = (await accountForDevSignIn(owner, "me@example.com")).id;
  // The web tier's own role: a write it may not make is refused here as it is
  // in production. A shared branch gets no roles, so there it is the owner.
  process.env.CONTROL_PLANE_DB = TARGET_IS_LOCAL
    ? await leastPrivilegedDsn({ dsn, grants: WEB_GRANTS })
    : dsn;
  stripe = new FakeStripe();
  globalThis.fetch = stripe.fetch as typeof fetch;
  // The client's pauses between its own retries (500 and 1000 ms).
  globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) =>
    realTimeout(
      fn,
      ms === 500 || ms === 1000 ? 0 : ms,
      ...(rest as []),
    )) as typeof setTimeout;
  logged = [];
  errorSpy = spyOn(console, "error").mockImplementation((...parts) => {
    logged.push(parts.map(String).join(" "));
  });
}, PG_TEST_HOOK_TIMEOUT_MS);

afterEach(async () => {
  errorSpy.mockRestore();
  globalThis.fetch = realFetch;
  globalThis.setTimeout = realTimeout;
  await resetSlot();
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await releaseTestStores();
}, PG_TEST_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await dropLeastPrivilegedRoles();
}, PG_TEST_HOOK_TIMEOUT_MS);

async function row(name = "acme"): Promise<ReservationRow> {
  const found = await reservationByName(owner, name);
  if (!found) throw new Error(`no reservation of ${name}`);
  return found;
}

/** A visitor chose Entry and left the payment page `cs_1` open. */
async function unpaidOffice(couponId?: string): Promise<ReservationRow> {
  const made = await signUpOffice({
    language: "en",
    accountId: mine,
    officeName: "acme",
    plan: "office",
    couponId,
  });
  expect(made.ok).toBe(true);
  const held = await row();
  expect(held).toMatchObject({
    checkout_state: "pending",
    checkout_session_id: "cs_1",
  });
  expect(stripe.open()).toEqual(["cs_1"]);
  stripe.calls = [];
  return held;
}

/** The same office when our save failed after Stripe made `cs_1`. */
async function unrecordedOffice(couponId?: string): Promise<ReservationRow> {
  await unpaidOffice(couponId);
  await owner.sqlRun(
    "update name_reservations set checkout_state='opening', checkout_session_id=null, " +
      "checkout_expires_at=null, checkout_next_check_at=null where name='acme'",
  );
  return row();
}

const drop = (language: "en" | "es" = "en") =>
  dropUnpaidOffice(language, mine, "acme");

const HELD = { kind: "continue", officeName: "acme", plan: "office" } as const;

/** A refusal in Spanish that names no detail, with the detail in our log under
 * the reference the visitor can send to support. */
function expectRefused(
  result: Awaited<ReturnType<typeof dropUnpaidOffice>>,
  detail: string,
): void {
  if (result.kind !== "refused") throw new Error(`not refused: ${result.kind}`);
  const reference = /PAY-[0-9A-F]{10}/.exec(result.reason)?.[0];
  expect(reference).toBeDefined();
  // The random reference can hold a short detail such as "500" by chance.
  expect(result.reason.replace(reference!, "")).not.toContain(detail);
  const line = logged.find((entry) => entry.includes(reference!));
  expect(line).toContain(detail);
  expect(line).toContain(mine);
}

describe("an office that was paid is kept", () => {
  test("paid in another tab, and no webhook has told us yet", async () => {
    const before = await unpaidOffice();
    stripe.sessions.get("cs_1")!.status = "complete";

    expect(await drop()).toEqual({ kind: "paid" });
    expect(await row()).toEqual(before);
    expect(stripe.sessions.get("cs_1")!.status).toBe("complete");
  });

  test("the subscription is linked: Stripe is not asked", async () => {
    const before = await unpaidOffice();
    await owner.tx(() =>
      insertSubscription(owner, {
        id: "sub-1",
        account_id: mine,
        instance_id: before.instance_id,
        stripe_customer_id: "cus_1",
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
        episode_state: "none",
        last_event_id: null,
        last_event_created: null,
      }),
    );

    expect(await drop()).toEqual({ kind: "paid" });
    expect(await row()).toEqual(before);
    expect(stripe.calls).toEqual([]);
  });
});

describe("an open payment page", () => {
  test.each(["acme", "other"])(
    "ends, and a new signup for %s on the other plan starts afresh",
    async (officeName) => {
      const old = await unpaidOffice();
      expect(await signupPageState(mine)).toEqual(HELD);

      expect(await drop()).toEqual({ kind: "form" });
      expect(stripe.open()).toEqual([]);
      expect(await signupPageState(mine)).toEqual({ kind: "new" });

      const again = await signUpOffice({
        language: "en",
        accountId: mine,
        officeName,
        plan: "poweruser",
      });
      expect(again).toMatchObject({ ok: true });
      const next = await row(officeName);
      expect(next).toMatchObject({ account_id: mine, plan: "poweruser" });
      expect(next.id).not.toBe(old.id);
      expect(next.instance_id).not.toBe(old.instance_id);
      // The one page that can still be paid sells the new plan.
      expect(stripe.open()).toEqual([next.checkout_session_id!]);
      expect(stripe.sessions.get(next.checkout_session_id!)!.price).toBe(
        "price_poweruser",
      );
    },
  );

  test("the answer to the end was lost, and Stripe then reads expired", async () => {
    await unpaidOffice();
    stripe.expire = "lost";
    expect(await drop()).toEqual({ kind: "form" });
    expect(await signupPageState(mine)).toEqual({ kind: "new" });
  });

  test("Stripe has no such page", async () => {
    await unpaidOffice();
    stripe.sessions.delete("cs_1");
    expect(await drop()).toEqual({ kind: "form" });
    expect(await signupPageState(mine)).toEqual({ kind: "new" });
  });

  test("a failed end leaves the office, and the next press is a new request", async () => {
    // Stripe replays a saved 500 for a day to the same idempotency key.
    const before = await unpaidOffice();
    stripe.expire = "fails";
    const refused = await drop("es");
    expectRefused(refused, "500");
    expect(refused).toMatchObject({
      reason: expect.stringContaining(
        translatorFor("es").t("errors.checkoutSessionUnavailable"),
      ),
    });
    expect(await row()).toEqual(before);
    expect(await signupPageState(mine)).toEqual(HELD);

    stripe.expire = "works";
    expect(await drop("es")).toEqual({ kind: "form" });
    expect(stripe.open()).toEqual([]);
  });

  // In each case Stripe has not said that the page is over.
  test.each([
    [
      "our key may not end it",
      () => void (stripe.expire = "forbidden"),
      "this key may not end a session",
    ],
    ["the read back fails", () => void (stripe.read = "down"), "503"],
    [
      "the read back is from the other Stripe mode",
      () => void (stripe.read = "live-mode"),
      "configured test mode",
    ],
    [
      "our key does not fit the mode",
      () => void (process.env.STRIPE_TEST_SECRET_KEY = "rk_live_WRONG"),
      "configured test mode",
    ],
  ])("nothing changes when %s", async (_name, arrange, detail) => {
    const before = await unpaidOffice();
    arrange();
    expectRefused(await drop("es"), detail);
    expect(await row()).toEqual(before);
    expect(await signupPageState(mine)).toEqual(HELD);
  });
});

describe("an office with no recorded payment page", () => {
  test("the page Stripe made under its key is found and ended", async () => {
    await unrecordedOffice();
    expect(await drop()).toEqual({ kind: "form" });
    // No second page was made: the same key gave the first one back.
    expect([...stripe.sessions.keys()]).toEqual(["cs_1"]);
    expect(stripe.open()).toEqual([]);
    expect(await signupPageState(mine)).toEqual({ kind: "new" });
  });

  test("a page that was paid is kept, and now the poll knows it", async () => {
    const before = await unrecordedOffice();
    stripe.sessions.get("cs_1")!.status = "complete";
    expect(await drop()).toEqual({ kind: "paid" });
    expect(await row()).toMatchObject({
      id: before.id,
      checkout_state: "pending",
      checkout_session_id: "cs_1",
    });
  });

  test("nothing changes when Stripe does not give the page", async () => {
    const before = await unrecordedOffice();
    stripe.forgetKeys();
    stripe.create = "refused";
    expectRefused(await drop("es"), "no customer for you");
    expect(await row()).toEqual(before);
    expect(await signupPageState(mine)).toEqual(HELD);
  });
});

describe("an office this account does not hold unpaid", () => {
  test("another account's office and an unknown name get one answer, and Stripe hears nothing", async () => {
    const before = await unpaidOffice();
    const stranger = (await accountForDevSignIn(owner, "you@example.com")).id;
    expect(await dropUnpaidOffice("en", stranger, "acme")).toEqual({
      kind: "form",
    });
    expect(await dropUnpaidOffice("en", mine, "nobody")).toEqual({
      kind: "form",
    });
    expect(await row()).toEqual(before);
    expect(stripe.calls).toEqual([]);
  });

  test("a second press after the drop", async () => {
    await unpaidOffice();
    expect(await drop()).toEqual({ kind: "form" });
    const over = await row();
    stripe.calls = [];
    expect(await drop()).toEqual({ kind: "form" });
    expect(await row()).toEqual(over);
    expect(stripe.calls).toEqual([]);
  });
});

describe("another request runs while Stripe answers", () => {
  /** Runs `work` once, when Stripe gets the request to end `cs_1`. */
  function whileEnding(work: () => Promise<void>): () => boolean {
    let ran = false;
    stripe.during = async (call) => {
      if (ran || call !== `POST ${SESSIONS}/cs_1/expire`) return;
      ran = true;
      await work();
    };
    return () => ran;
  }

  test("the poll records the end first", async () => {
    const held = await unpaidOffice();
    const ran = whileEnding(async () => {
      stripe.sessions.get("cs_1")!.status = "expired";
      await recordTerminalOrdinarySession(owner, held.id, "cs_1");
    });
    expect(await drop()).toEqual({ kind: "form" });
    expect(ran()).toBe(true);
    expect(await signupPageState(mine)).toEqual({ kind: "new" });
  });

  test("a Continue opens the next page: the office is still held, so the form is not the answer", async () => {
    const held = await unpaidOffice();
    let rearmed: ReservationRow | undefined;
    const ran = whileEnding(async () => {
      stripe.sessions.get("cs_1")!.status = "expired";
      await recordTerminalOrdinarySession(owner, held.id, "cs_1");
      const next = await advanceExpiredOrdinaryCheckout(owner, held.id);
      stripe.sessions.set("cs_next", { status: "open", price: "price_entry" });
      await recordOrdinaryCheckoutSession(owner, next!, {
        id: "cs_next",
        expiresAt: Date.now() + 86_400_000,
      });
      rearmed = await row();
    });
    expect((await drop()).kind).toBe("refused");
    expect(ran()).toBe(true);
    expect(rearmed).toMatchObject({
      checkout_state: "pending",
      checkout_session_id: "cs_next",
    });
    expect(await row()).toEqual(rearmed!);
    expect(await signupPageState(mine)).toEqual(HELD);
  });

  test.each(["another account", "this account"])(
    "the name goes to a new signup of %s, which stays as it is",
    async (who) => {
      const held = await unpaidOffice();
      const taker =
        who === "this account"
          ? mine
          : (await accountForDevSignIn(owner, "you@example.com")).id;
      let taken: ReservationRow | undefined;
      const ran = whileEnding(async () => {
        stripe.sessions.get("cs_1")!.status = "expired";
        await recordTerminalOrdinarySession(owner, held.id, "cs_1");
        const made = await reserveOffice(owner, {
          accountId: taker,
          officeName: "acme",
          plan: "poweruser",
        });
        if (made.ok) taken = made.reservation;
      });
      expect(await drop()).toEqual({ kind: "form" });
      expect(ran()).toBe(true);
      expect(taken).toMatchObject({ account_id: taker, plan: "poweruser" });
      expect(await row()).toEqual(taken!);
    },
  );
});

// The office keeps the code it was reserved with, and "Continue signup" has no
// code field. So the reader hears either to set the office up again, only when
// the name is free for that, or to write to support, with a reference.
describe("the promotional code of an unpaid office stops working", () => {
  const CODE = "LAUNCH 50";
  const COUPON_READ = "GET /v1/coupons/LAUNCH%2050";
  const es = translatorFor("es").t;
  const SET_UP_AGAIN = {
    ok: false,
    reason: es("errors.couponRefusedSetUpAgain"),
  } as const;
  const goOn = () => continueSignup("es", mine, "acme");

  /** The words for a code that only support can help with. No refusal code: it
   * would send a form to a code field that this office does not read. */
  function expectSupport(
    result: Awaited<ReturnType<typeof continueSignup>>,
  ): void {
    if (result.ok || !("reason" in result)) throw new Error("not refused");
    expect(Object.keys(result).sort()).toEqual(["ok", "reason"]);
    expectSupportWords(result.reason);
  }
  function expectSupportWords(reason: string): void {
    expect(reason).toStartWith(
      `${es("errors.couponRefusedHeld", { support: SUPPORT_EMAIL })} `,
    );
    const reference = /PAY-[0-9A-F]{10}/.exec(reason)?.[0];
    expect(reference).toBeDefined();
    const line = logged.find((entry) => entry.includes(reference!));
    expect(line).toContain(CODE);
    expect(line).toContain("no such coupon");
    expect(line).toContain(mine);
  }
  const created = () => stripe.calls.filter((call) => call.startsWith("POST"));

  test.each([
    ["expired", () => void (stripe.sessions.get("cs_1")!.status = "expired")],
    ["is gone", () => void stripe.sessions.delete("cs_1")],
  ])(
    "the payment page %s: the name is free, and the office can be set up without the code",
    async (_name, end) => {
      const old = await unpaidOffice(CODE);
      end();
      stripe.coupon = "gone";
      expect(await goOn()).toEqual(SET_UP_AGAIN);
      expect(await signupPageState(mine)).toEqual({ kind: "new" });
      expect(created()).toEqual([]);

      const again = await signUpOffice({
        language: "es",
        accountId: mine,
        officeName: "acme",
        plan: "office",
      });
      expect(again).toMatchObject({ ok: true });
      const next = await row();
      expect(next).toMatchObject({ account_id: mine, coupon_id: null });
      expect(next.id).not.toBe(old.id);
    },
  );

  test("the payment page expired and Stripe cannot read the code: nothing changes, and the next Continue opens a page", async () => {
    const before = await unpaidOffice(CODE);
    stripe.sessions.get("cs_1")!.status = "expired";
    stripe.coupon = "down";
    const refused = await goOn();
    expect(refused).toMatchObject({
      ok: false,
      reason: expect.stringContaining(es("errors.checkoutReservedTransient")),
    });
    expect(stripe.calls).toContain(COUPON_READ);
    expect(await row()).toEqual(before);
    expect(created()).toEqual([]);

    stripe.coupon = "works";
    expect(await goOn()).toMatchObject({
      ok: true,
      checkoutUrl: "https://checkout.stripe.test/cs_2",
    });
    expect(await row()).toMatchObject({
      id: before.id,
      checkout_state: "pending",
      checkout_session_id: "cs_2",
    });
  });

  test("the payment page is still open: it opens, and the code is not read again", async () => {
    await unpaidOffice(CODE);
    stripe.coupon = "gone";
    expect(await goOn()).toMatchObject({
      ok: true,
      checkoutUrl: "https://checkout.stripe.test/cs_1",
    });
    expect(stripe.calls).not.toContain(COUPON_READ);
  });

  // Stripe can still hold a page that can be paid, so the name is not let go.
  test("with no recorded payment page, Continue and another name both send to support, and the office is kept", async () => {
    const before = await unrecordedOffice(CODE);
    stripe.coupon = "gone";
    expectSupport(await goOn());
    const dropped = await drop("es");
    if (dropped.kind !== "refused") throw new Error(dropped.kind);
    expectSupportWords(dropped.reason);
    expect(await row()).toEqual(before);
    expect(await signupPageState(mine)).toEqual(HELD);
    expect(created()).toEqual([]);
  });

  test("it stops between the two reads of one signup: the office is reserved, so the form gets no refusal of the code", async () => {
    let reads = 0;
    stripe.during = async (call) => {
      if (call === COUPON_READ && ++reads === 2) stripe.coupon = "gone";
    };
    const result = await signUpOffice({
      language: "es",
      accountId: mine,
      officeName: "acme",
      plan: "office",
      couponId: CODE,
    });
    expect(reads).toBe(2);
    expectSupport(result);
    expect(await row()).toMatchObject({
      coupon_id: CODE,
      checkout_state: "opening",
    });
  });

  // The answer comes from the row as it is after the wait on Stripe.
  describe("another request moves the office while Stripe answers", () => {
    async function goOnWhile(work: () => Promise<void>) {
      await unpaidOffice(CODE);
      stripe.sessions.get("cs_1")!.status = "expired";
      stripe.coupon = "gone";
      let ran = false;
      stripe.during = async (call) => {
        if (ran || call !== COUPON_READ) return;
        ran = true;
        await work();
      };
      const result = await goOn();
      expect(ran).toBe(true);
      return result;
    }

    test("another Continue opened the next page: the office is still held", async () => {
      let rearmed: ReservationRow | undefined;
      const result = await goOnWhile(async () => {
        const held = await row();
        await recordTerminalOrdinarySession(owner, held.id, "cs_1");
        const next = await advanceExpiredOrdinaryCheckout(owner, held.id);
        await recordOrdinaryCheckoutSession(owner, next!, {
          id: "cs_next",
          expiresAt: Date.now() + 86_400_000,
        });
        rearmed = await row();
      });
      expectSupport(result);
      expect(rearmed).toMatchObject({ checkout_session_id: "cs_next" });
      expect(await row()).toEqual(rearmed!);
      expect(await signupPageState(mine)).toEqual(HELD);
    });

    test("the name went to another account, whose office stays as it is", async () => {
      const taker = (await accountForDevSignIn(owner, "you@example.com")).id;
      let taken: ReservationRow | undefined;
      const result = await goOnWhile(async () => {
        await recordTerminalOrdinarySession(owner, (await row()).id, "cs_1");
        const made = await reserveOffice(owner, {
          accountId: taker,
          officeName: "acme",
          plan: "poweruser",
        });
        if (made.ok) taken = made.reservation;
      });
      expect(result).toEqual(SET_UP_AGAIN);
      expect(taken).toMatchObject({ account_id: taker });
      expect(await row()).toEqual(taken!);
    });
  });
});
