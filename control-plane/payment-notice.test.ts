// The payment-suspension mail's handler (task 6eb1e7d6): one mail to the
// account, keyed by the operation id so a retry cannot deliver twice, naming
// the date the opener fixed, and none for a customer who paid in between.

import { afterEach, describe, expect, test } from "bun:test";
import {
  PAYMENT_LIFECYCLE_REASON,
  paymentOperationId,
  RETENTION_MS,
} from "./lifecycle.ts";
import {
  paymentNoticeHandler,
  paymentReminderHandler,
  renderPaymentNotice,
  renderPaymentReminder,
  requeuePaymentNotice,
  type PaymentNoticeMail,
} from "./payment-notice.ts";
import { resumeOperationId } from "./resume.ts";
import { suspensionOperationId } from "./stripe/dunning.ts";
import type { ServiceState, Store } from "./store.ts";
import {
  openTestStore,
  PG_TEST_HOOK_TIMEOUT_MS,
  releaseTestStores,
} from "./testing/pg.ts";
import { ensureAccount, insertSubscription } from "./stripe/billing-store.ts";
import { RemoteBudget, type HandlerContext } from "./tick.ts";
import { STOREFRONT_ORIGIN } from "./welcome-mail.ts";

afterEach(async () => {
  await releaseTestStores();
}, PG_TEST_HOOK_TIMEOUT_MS);

const DAY = 24 * 60 * 60 * 1000;
const EP = "dun-evt_9";
const P = Date.parse("2027-03-01T10:00:00Z");
const NOW = P + 60_000;
const OWNER = "owner@example.test";

async function bed(
  over: {
    serviceState?: ServiceState;
    status?: string;
    deletesAt?: number;
    /** The office's name on the dashboard (its route key); null for an
     * instance with no reservation. */
    officeName?: string | null;
    /** The store's clock; NOW when not given. */
    clock?: () => number;
    /** Stripe ended the subscription (a dispute): the row says so, and the
     * opener stamped `ended` on the mail's evidence (task 4f950673). */
    ended?: boolean;
  } = {},
): Promise<{ store: Store; ctx: HandlerContext }> {
  const store = await openTestStore(over.clock ?? (() => NOW));
  const instance = await store.createInstance({
    id: "inst-1",
    run_id: null,
    name: "cp2.test.isomux.app",
    plan: "V153",
    region: "EU",
    service_state: over.serviceState ?? "suspended",
    goal: "live",
    access_window_expires_at: null,
  });
  const asset = await store.createAsset({
    id: "asset-1",
    instance_id: "inst-1",
    provider: "contabo",
    provider_id: "203474835",
    intent_id: null,
    asset_state: "active",
    ipv4: "169.58.97.2",
    service_ends_at: null,
    host_key_fingerprint: null,
    next_reconcile_at: 0,
  });
  if (over.officeName !== null)
    await store.sqlRun(
      "insert into name_reservations (name, id, account_id, instance_id, plan, " +
        "checkout_generation, checkout_state, version, created_at, updated_at) " +
        "values ($1, 'res-1', 'acct-1', 'inst-1', 'V153', 1, 'reconciled', 1, $2, $2)",
      [over.officeName ?? "cp2", P - 60 * DAY],
    );
  await store.tx(async () => {
    const account = await ensureAccount(store, { id: "acct-1", email: OWNER });
    await insertSubscription(store, {
      id: "sub_1",
      account_id: account.id,
      instance_id: "inst-1",
      stripe_customer_id: "cus_1",
      status: over.status ?? (over.ended ? "canceled" : "unpaid"),
      current_period_end: P - 20 * DAY,
      cancel_at_period_end: 0,
      ended_at: over.ended ? P - 60_000 : null,
      canceled_at: over.ended ? P - 60_000 : null,
      cancellation_reason: over.ended ? "payment_disputed" : null,
      discount_percent_off: null,
      discount_coupon_id: null,
      discount_ends_at: null,
      ever_full_discount: 0,
      latest_invoice_id: null,
      payment_failures: 4,
      exhaustion_observed_at: P - 1000,
      coupon_grace_until: null,
      episode_id: EP,
      episode_state: "suspension_requested",
      last_event_id: null,
      last_event_created: null,
    });
  });
  const op = await store.enqueue({
    id: paymentOperationId("payment_notice", EP),
    instance_id: "inst-1",
    kind: "payment_notice",
    inactivity_deadline_at: 0,
    absolute_deadline_at: 0,
    evidence: {
      reason: PAYMENT_LIFECYCLE_REASON,
      subscription: "sub_1",
      episode: EP,
      deletesAt: over.deletesAt ?? P + RETENTION_MS,
      ...(over.ended ? { ended: true } : {}),
    },
  });
  const ctx: HandlerContext = {
    store,
    op,
    instance,
    asset,
    fence: { id: op.id, version: op.version, holder: "h" },
    budget: new RemoteBudget(NOW + 60_000, NOW + 300_000, () => NOW),
    now: NOW,
    report: () => {},
    audit: () => Promise.resolve(),
  };
  return { store, ctx };
}

function recorder() {
  const sent: { mail: PaymentNoticeMail; key: string }[] = [];
  const handler = paymentNoticeHandler({
    send: async (mail, key) => {
      sent.push({ mail, key });
    },
  });
  return { sent, handler };
}

describe("the payment notice handler", () => {
  test("sends one mail to the account, keyed by the operation id, and records when", async () => {
    const b = await bed();
    const r = recorder();
    const result = await r.handler.run(b.ctx);
    expect(result.kind).toBe("done");
    expect(r.sent.length).toBe(1);
    expect(r.sent[0]!.key).toBe(b.ctx.op.id);
    expect(r.sent[0]!.mail.to).toBe(OWNER);
    const evidence = (result as { evidence: Record<string, unknown> }).evidence;
    // The deletion reads these back from the succeeded row (design D2).
    expect(evidence.sentAt).toBe(NOW);
    expect(evidence.deletesAt).toBe(P + RETENTION_MS);
    expect(evidence.reason).toBe(PAYMENT_LIFECYCLE_REASON);
    expect(evidence.episode).toBe(EP);
  });

  test("the mail names the date, and a retry sends the same mail", async () => {
    const first = await bed();
    const a = recorder();
    await a.handler.run(first.ctx);
    await a.handler.run(first.ctx);
    // Same key and same body: Resend refuses a reused key with another body.
    expect(a.sent.length).toBe(2);
    expect(a.sent[1]).toEqual(a.sent[0]!);
    await releaseTestStores();

    const later = await bed({ deletesAt: P + RETENTION_MS + DAY });
    const b = recorder();
    await b.handler.run(later.ctx);
    expect(b.sent[0]!.mail.text).not.toBe(a.sent[0]!.mail.text);
  });

  test("a retry later the same day sends the same mail", async () => {
    // Resend refuses a reused key with another body, so the body may not
    // depend on the minute the retry runs.
    const b = await bed();
    const r = recorder();
    await r.handler.run(b.ctx);
    await r.handler.run({ ...b.ctx, now: NOW + 30 * 60_000 });
    expect(r.sent.length).toBe(2);
    expect(r.sent[1]).toEqual(r.sent[0]!);
  });

  test("an ended subscription's mail is its own variant, picked from the opener's evidence, with the link and the date", async () => {
    const vars = {
      officeName: "cp2.test.isomux.app",
      officeUrl: `${STOREFRONT_ORIGIN}/office/cp2`,
      deletesAt: P + RETENTION_MS,
    };
    const endedMail = renderPaymentNotice({ ...vars, ended: true });
    // The enabling condition: the two variants differ.
    expect(endedMail).not.toEqual(
      renderPaymentNotice({ ...vars, ended: false }),
    );
    // Still a function of the date: a retry renders the same body.
    expect(
      renderPaymentNotice({
        ...vars,
        deletesAt: vars.deletesAt + DAY,
        ended: true,
      }),
    ).not.toEqual(endedMail);
    const links = (endedMail.text.match(/https:\/\/\S+/g) ?? []).map((l) =>
      l.replace(/[.,;:)]+$/, ""),
    );
    expect(links).toContain(vars.officeUrl);

    const ended = await bed({ ended: true });
    const r = recorder();
    expect((await r.handler.run(ended.ctx)).kind).toBe("done");
    expect({
      subject: r.sent[0]!.mail.subject,
      text: r.sent[0]!.mail.text,
    }).toEqual(endedMail);
    await releaseTestStores();

    // The control: an unpaid subscription's mail is the payment variant.
    const unpaid = await bed();
    const u = recorder();
    await u.handler.run(unpaid.ctx);
    expect({
      subject: u.sent[0]!.mail.subject,
      text: u.sent[0]!.mail.text,
    }).toEqual(renderPaymentNotice({ ...vars, ended: false }));
  });

  test("the mail links the office's page on the dashboard, where the card is updated", async () => {
    // The dashboard routes on the reserved name, not on the hostname.
    const b = await bed({ officeName: "cp2" });
    // The enabling condition: the two differ, so the link shows which one.
    expect(b.ctx.instance.name).not.toBe("cp2");
    const r = recorder();
    await r.handler.run(b.ctx);
    const links = r.sent[0]!.mail.text.match(/https:\/\/\S+/g) ?? [];
    expect(links.map((l) => l.replace(/[.,;:)]+$/, ""))).toContain(
      `${STOREFRONT_ORIGIN}/office/cp2`,
    );
  });

  test("an office with no reservation still gets its mail, with a link to the dashboard", async () => {
    const b = await bed({ officeName: null });
    const r = recorder();
    const result = await r.handler.run(b.ctx);
    expect(result.kind).toBe("done");
    expect(r.sent.length).toBe(1);
    const links = (r.sent[0]!.mail.text.match(/https:\/\/\S+/g) ?? []).map(
      (l) => l.replace(/[.,;:)]+$/, ""),
    );
    // The enabling condition: the mail has a link at all.
    expect(links.length).toBeGreaterThan(0);
    for (const link of links)
      expect(link.startsWith(STOREFRONT_ORIGIN)).toBe(true);
    expect(links.some((l) => l.includes("/office/"))).toBe(false);
  });

  test("a mail that goes out late names a date at least 14 days away, and records it", async () => {
    // A Resend outage or a missing key held the mail for 20 days. The date the
    // opener fixed is now in the past; the customer must not read it.
    const b = await bed();
    const late = P + 20 * DAY;
    const r = recorder();
    const result = await r.handler.run({ ...b.ctx, now: late });
    expect(result.kind).toBe("done");
    const evidence = (result as { evidence: Record<string, unknown> }).evidence;
    // The deletion reads the named date back from this row (design D2).
    expect(evidence.deletesAt as number).toBeGreaterThanOrEqual(
      late + RETENTION_MS,
    );
    expect(evidence.sentAt).toBe(late);

    const onTime = recorder();
    await onTime.handler.run(b.ctx);
    expect(r.sent[0]!.mail.text).not.toBe(onTime.sent[0]!.mail.text);
  });

  test("a customer who paid in between gets no mail", async () => {
    for (const over of [
      { serviceState: "live" as ServiceState },
      { status: "active" },
      { status: "trialing" },
    ]) {
      const b = await bed(over);
      const r = recorder();
      const result = await r.handler.run(b.ctx);
      expect(result.kind).toBe("done");
      expect(r.sent.length).toBe(0);
      const evidence = (result as { evidence: Record<string, unknown> })
        .evidence;
      // No send instant: the deletion must never count this as a mail that
      // went out.
      expect(evidence.sentAt).toBeUndefined();
      await releaseTestStores();
    }
  });

  test("a failed send is thrown to the ticker, which may retry it", async () => {
    const b = await bed();
    const handler = paymentNoticeHandler({
      send: async () => {
        throw new Error("resend 503");
      },
    });
    expect(handler.timeoutIsRetryable).toBe(true);
    let thrown: unknown = null;
    try {
      await handler.run(b.ctx);
    } catch (err) {
      thrown = err;
    }
    expect(thrown instanceof Error ? thrown.message : String(thrown)).toContain(
      "resend 503",
    );
  });
});

describe("the operator's lever for a held deletion", () => {
  /** The bed plus the dunning power_off the lever reads the episode from, with
   * the mail in `status`. */
  async function held(status: "failed" | "succeeded" | "pending") {
    const b = await bed();
    await b.store.enqueue({
      id: suspensionOperationId(EP),
      instance_id: "inst-1",
      kind: "power_off",
      status: "succeeded",
      inactivity_deadline_at: 0,
      absolute_deadline_at: 0,
      evidence: {
        reason: "dunning",
        subscription: "sub_1",
        episode: EP,
        poweredOffAt: P,
      },
    });
    if (status !== "pending") {
      // As the ticker leaves a fatal or done row: the opener's stamp kept.
      await b.store.sqlRun(
        "update operations set status = $1, version = version + 1 where id = $2",
        [status, b.ctx.op.id],
      );
    }
    return b;
  }

  test("a failed mail goes back in the queue and is then sent", async () => {
    const b = await held("failed");
    expect(await requeuePaymentNotice(b.store, "inst-1", "op-nil")).toBe(
      "requeued",
    );
    const row = (await b.store.getOperation(b.ctx.op.id))!;
    expect(row.status).toBe("pending");
    const r = recorder();
    const result = await r.handler.run({ ...b.ctx, op: row });
    expect(result.kind).toBe("done");
    expect(r.sent.length).toBe(1);
    const evidence = (result as { evidence: Record<string, unknown> }).evidence;
    expect(evidence.episode).toBe(EP);
    expect(evidence.deletesAt).toBe(P + RETENTION_MS);
    const audit = await b.store.sqlAll<{ action: string; actor: string }>(
      "select action, actor from audit_events where target = $1",
      [b.ctx.op.id],
    );
    expect(audit.some((a) => a.actor === "op-nil")).toBe(true);
  });

  test("a mail that is pending or was sent is left alone", async () => {
    for (const status of ["pending", "succeeded"] as const) {
      const b = await held(status);
      const before = (await b.store.getOperation(b.ctx.op.id))!;
      expect(await requeuePaymentNotice(b.store, "inst-1", "op-nil")).toBe(
        "not_failed",
      );
      const after = (await b.store.getOperation(b.ctx.op.id))!;
      expect(after.version).toBe(before.version);
      expect(after.status).toBe(status);
      await releaseTestStores();
    }
  });
});

// The reminder (task 5f4c2004): about 3 days before the date, to the same
// address, once per suspension. The sender re-decides at SEND time on a fresh
// read: a payment, a resume or a power-on in the last days stops it even though
// the row was opened while it was due.
describe("the payment reminder handler", () => {
  /** The suspension mail went out at NOW, so the date is 14 days after it. */
  const DUE = NOW + RETENTION_MS;
  const IN_WINDOW = DUE - 2 * DAY;
  const REMINDER = paymentOperationId("payment_reminder", EP);
  const stamp = (episode: string) => ({
    reason: PAYMENT_LIFECYCLE_REASON,
    subscription: "sub_1",
    episode,
  });

  async function powerOffRow(store: Store, episode: string, at: number) {
    await store.enqueue({
      id: suspensionOperationId(episode),
      instance_id: "inst-1",
      kind: "power_off",
      status: "succeeded",
      inactivity_deadline_at: 0,
      absolute_deadline_at: 0,
      evidence: {
        ...stamp(episode),
        reason: "dunning",
        poweredOff: true,
        poweredOffAt: at,
      },
    });
  }

  /** A payment-suspended office whose suspension mail went out at NOW, with
   * its reminder opened (pending). The store's clock and ctx.now move
   * together through `at`. */
  async function reminderBed(
    over: { openerDeletesAt?: number; ended?: boolean } = {},
  ) {
    const time = { t: IN_WINDOW };
    const b = await bed({ clock: () => time.t, ended: over.ended });
    await powerOffRow(b.store, EP, P);
    await b.store.sqlRun(
      "update operations set status = 'succeeded', evidence = $1, version = version + 1 where id = $2",
      [
        JSON.stringify({
          ...stamp(EP),
          deletesAt: P + RETENTION_MS,
          sent: true,
          sentAt: NOW,
        }),
        b.ctx.op.id,
      ],
    );
    const op = await b.store.enqueue({
      id: REMINDER,
      instance_id: "inst-1",
      kind: "payment_reminder",
      inactivity_deadline_at: 0,
      absolute_deadline_at: 0,
      evidence: {
        ...stamp(EP),
        deletesAt: over.openerDeletesAt ?? DUE,
        ...(over.ended ? { ended: true } : {}),
      },
    });
    const base: HandlerContext = {
      ...b.ctx,
      op,
      fence: { id: op.id, version: op.version, holder: "h" },
    };
    const at = (t: number): HandlerContext => {
      time.t = t;
      return { ...base, now: t };
    };
    return { store: b.store, at };
  }

  function reminderRecorder() {
    const sent: { mail: PaymentNoticeMail; key: string }[] = [];
    const handler = paymentReminderHandler({
      send: async (mail, key) => {
        sent.push({ mail, key });
      },
    });
    return { sent, handler };
  }

  const evidenceOf = (result: unknown) =>
    (result as { evidence: Record<string, unknown> }).evidence;

  test("sends one mail to the account, keyed by the operation id, naming the date recomputed at send time", async () => {
    // The opener's date is stale on purpose: the mail names the date the
    // deletion will use, read again when it is sent.
    const stale = DUE + 5 * DAY;
    const b = await reminderBed({ openerDeletesAt: stale });
    const r = reminderRecorder();
    const result = await r.handler.run(b.at(IN_WINDOW));
    expect(result.kind).toBe("done");
    expect(r.sent.length).toBe(1);
    expect(r.sent[0]!.key).toBe(REMINDER);
    expect(r.sent[0]!.mail.to).toBe(OWNER);
    expect(evidenceOf(result)).toMatchObject({
      ...stamp(EP),
      deletesAt: DUE,
      sent: true,
      sentAt: IN_WINDOW,
    });

    const vars = {
      officeName: "cp2.test.isomux.app",
      officeUrl: `${STOREFRONT_ORIGIN}/office/cp2`,
    };
    const named = renderPaymentReminder({ ...vars, deletesAt: DUE });
    // The enabling condition: the two dates render different mails.
    expect(renderPaymentReminder({ ...vars, deletesAt: stale })).not.toEqual(
      named,
    );
    expect({
      subject: r.sent[0]!.mail.subject,
      text: r.sent[0]!.mail.text,
    }).toEqual(named);
    // A mail of its own, not the suspension mail again.
    expect(named.subject).not.toBe(
      renderPaymentNotice({ ...vars, deletesAt: DUE }).subject,
    );
    const links = (named.text.match(/https:\/\/\S+/g) ?? []).map((l) =>
      l.replace(/[.,;:)]+$/, ""),
    );
    expect(links).toContain(vars.officeUrl);
  });

  test("an ended subscription's reminder is its own variant, picked from the opener's evidence", async () => {
    const vars = {
      officeName: "cp2.test.isomux.app",
      officeUrl: `${STOREFRONT_ORIGIN}/office/cp2`,
      deletesAt: DUE,
    };
    const endedMail = renderPaymentReminder({ ...vars, ended: true });
    expect(endedMail).not.toEqual(
      renderPaymentReminder({ ...vars, ended: false }),
    );
    // Not the ended suspension mail again either.
    expect(endedMail.subject).not.toBe(
      renderPaymentNotice({ ...vars, ended: true }).subject,
    );
    const links = (endedMail.text.match(/https:\/\/\S+/g) ?? []).map((l) =>
      l.replace(/[.,;:)]+$/, ""),
    );
    expect(links).toContain(vars.officeUrl);

    const b = await reminderBed({ ended: true });
    const r = reminderRecorder();
    expect((await r.handler.run(b.at(IN_WINDOW))).kind).toBe("done");
    expect({
      subject: r.sent[0]!.mail.subject,
      text: r.sent[0]!.mail.text,
    }).toEqual(endedMail);
  });

  test("a retry the same day or the next sends the same mail", async () => {
    // Resend refuses a reused key with another body.
    const b = await reminderBed();
    const r = reminderRecorder();
    for (const t of [IN_WINDOW, IN_WINDOW + 30 * 60_000, IN_WINDOW + DAY])
      expect((await r.handler.run(b.at(t))).kind).toBe("done");
    expect(r.sent.length).toBe(3);
    expect(r.sent[1]).toEqual(r.sent[0]!);
    expect(r.sent[2]).toEqual(r.sent[0]!);
  });

  test("skips at send time when the office stopped being due, though the row was opened", async () => {
    const EP2 = "dun-evt_10";
    const P2 = P + 5 * DAY;
    const cases: [string, (store: Store) => Promise<number>][] = [
      [
        "paid up",
        async (store) => {
          await store.sqlRun(
            "update subscriptions set status = 'active' where id = 'sub_1'",
          );
          return IN_WINDOW;
        },
      ],
      [
        "trialing",
        async (store) => {
          await store.sqlRun(
            "update subscriptions set status = 'trialing' where id = 'sub_1'",
          );
          return IN_WINDOW;
        },
      ],
      [
        "resumed",
        async (store) => {
          await store.enqueue({
            id: resumeOperationId(EP),
            instance_id: "inst-1",
            kind: "power_on",
            status: "succeeded",
            inactivity_deadline_at: 0,
            absolute_deadline_at: 0,
            evidence: { ...stamp(EP), reason: "dunning", poweredOn: true },
          });
          return IN_WINDOW;
        },
      ],
      [
        "not suspended",
        async (store) => {
          await store.sqlRun(
            "update instances set service_state = 'live' where id = 'inst-1'",
          );
          return IN_WINDOW;
        },
      ],
      [
        "asset gone",
        async (store) => {
          await store.sqlRun(
            "update provider_assets set asset_state = 'absent' where id = 'asset-1'",
          );
          return IN_WINDOW;
        },
      ],
      ["at the date", async () => DUE],
      ["after the date", async () => DUE + DAY],
      [
        // Resumed, then suspended again, and that newer episode is in ITS
        // window: its own reminder is due, this one is not.
        "a newer episode",
        async (store) => {
          await store.enqueue({
            id: resumeOperationId(EP),
            instance_id: "inst-1",
            kind: "power_on",
            status: "succeeded",
            inactivity_deadline_at: 0,
            absolute_deadline_at: 0,
            evidence: { ...stamp(EP), reason: "dunning", poweredOn: true },
          });
          await powerOffRow(store, EP2, P2);
          await store.enqueue({
            id: paymentOperationId("payment_notice", EP2),
            instance_id: "inst-1",
            kind: "payment_notice",
            status: "succeeded",
            inactivity_deadline_at: 0,
            absolute_deadline_at: 0,
            evidence: {
              ...stamp(EP2),
              deletesAt: P2 + RETENTION_MS,
              sent: true,
              sentAt: P2 + 60_000,
            },
          });
          return P2 + 60_000 + RETENTION_MS - DAY;
        },
      ],
    ];

    // The enabling condition: the bed as built sends.
    {
      const b = await reminderBed();
      const r = reminderRecorder();
      await r.handler.run(b.at(IN_WINDOW));
      expect(r.sent.length).toBe(1);
      await releaseTestStores();
    }

    for (const [label, change] of cases) {
      const b = await reminderBed();
      const now = await change(b.store);
      const r = reminderRecorder();
      const result = await r.handler.run(b.at(now));
      const evidence = evidenceOf(result);
      expect({ label, kind: result.kind, sent: r.sent.length }).toEqual({
        label,
        kind: "done",
        sent: 0,
      });
      expect({ label, skipped: Boolean(evidence.skipped) }).toEqual({
        label,
        skipped: true,
      });
      expect({ label, sentAt: evidence.sentAt }).toEqual({
        label,
        sentAt: undefined,
      });
      await releaseTestStores();
    }
  });

  test("a failed send is thrown to the ticker, which may retry it", async () => {
    const b = await reminderBed();
    const handler = paymentReminderHandler({
      send: async () => {
        throw new Error("resend 503");
      },
    });
    expect(handler.timeoutIsRetryable).toBe(true);
    let thrown: unknown = null;
    try {
      await handler.run(b.at(IN_WINDOW));
    } catch (err) {
      thrown = err;
    }
    expect(thrown instanceof Error ? thrown.message : String(thrown)).toContain(
      "resend 503",
    );
  });
});
