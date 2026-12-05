// The payment lifecycle as arithmetic (task 6eb1e7d6; Nil, 2026-11-10: "treat
// like cancellation"). A box powered off when Stripe's retries ran out is kept
// 14 days, the customer is told the date first, and then the provider is asked
// to delete it. Every instant is seeded.
//
// The deletion date is the LATEST of three instants (the agreed design, D2):
//   - 14 days after the proven power-off, counted from the effective date for a
//     box suspended before the terms changed;
//   - the date the suspension mail named (its opener evidence, `deletesAt`);
//   - 14 days after the mail actually went out (the handler's `sentAt`).
// So the server may be kept longer than the mail says, never shorter.

import { describe, expect, test } from "bun:test";
import {
  CUSTOMER_CANCELLATION_REASON,
  decidePaymentLifecycle,
  isLifecycleRow,
  LIFECYCLE_ASSET_GONE,
  PAYMENT_DELETION_EFFECTIVE_AT,
  PAYMENT_DELETION_HELD,
  PAYMENT_LIFECYCLE_REASON,
  paymentDeletionAt,
  paymentDeletionDue,
  paymentOperationId,
  PROMISE_AT_RISK,
  PROMISE_BROKEN,
  RETENTION_MS,
  type LifecyclePhase,
  type PaymentLifecycleInputs,
} from "./lifecycle.ts";
import { checkoutExpiryOperationId } from "./reinstatement.ts";
import { resumeOperationId } from "./resume.ts";
import type { AssetRow, InstanceRow, OperationRow } from "./store.ts";
import { suspensionOperationId } from "./stripe/dunning.ts";

const T = (iso: string): number => Date.parse(iso);
const DAY = 24 * 60 * 60 * 1000;
const EP = "dun-evt_9";
/** A power-off well after the effective date: the plain 14-day case. */
const P = T("2027-03-01T10:00:00Z");

function op(over: Partial<OperationRow>): OperationRow {
  return {
    id: "op-1",
    instance_id: "inst-1",
    kind: "power_off",
    status: "succeeded",
    attempt: 0,
    next_attempt_at: 0,
    lease_until: null,
    lease_holder: null,
    inactivity_deadline_at: 0,
    absolute_deadline_at: 0,
    evidence: "{}",
    evidence_at: 0,
    inactivity_flagged: 0,
    absolute_flagged: 0,
    version: 1,
    created_at: 0,
    updated_at: 0,
    ...over,
  };
}

/** The dunning power_off as its handler leaves it: the opener stamp plus the
 * instant it proved the box off. */
function powerOff(
  episode: string,
  poweredOffAt: number | null,
  status: OperationRow["status"] = "succeeded",
): OperationRow {
  return op({
    id: suspensionOperationId(episode),
    kind: "power_off",
    status,
    evidence: JSON.stringify({
      reason: "dunning",
      subscription: "sub_1",
      episode,
      ...(poweredOffAt === null ? {} : { poweredOff: true, poweredOffAt }),
    }),
  });
}

function powerOn(episode: string, poweredOnAt: number): OperationRow {
  return op({
    id: resumeOperationId(episode),
    kind: "power_on",
    evidence: JSON.stringify({
      reason: "dunning",
      subscription: "sub_1",
      episode,
      poweredOn: true,
      poweredOnAt,
    }),
  });
}

/** The suspension mail's row. `sentAt` is what the handler records when the
 * send succeeded; the opener's `deletesAt` is carried through. */
function notice(
  episode: string,
  over: {
    status?: OperationRow["status"];
    deletesAt: number;
    sentAt?: number;
  },
): OperationRow {
  return op({
    id: paymentOperationId("payment_notice", episode),
    kind: "payment_notice",
    status: over.status ?? "succeeded",
    evidence: JSON.stringify({
      reason: PAYMENT_LIFECYCLE_REASON,
      subscription: "sub_1",
      episode,
      deletesAt: over.deletesAt,
      ...(over.sentAt === undefined ? {} : { sentAt: over.sentAt }),
    }),
  });
}

function asset(over: Partial<AssetRow> = {}): AssetRow {
  return {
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
    version: 1,
    created_at: 0,
    updated_at: 0,
    ...over,
  };
}

function instance(serviceState: string = "suspended"): InstanceRow {
  return {
    id: "inst-1",
    run_id: null,
    name: "cp2.test.isomux.app",
    plan: "V153",
    region: "EU",
    service_state: serviceState,
    goal: "live",
    version: 1,
  } as unknown as InstanceRow;
}

const UNPAID = {
  id: "sub_1",
  status: "unpaid",
  endedAt: null,
  cancellationReason: null,
};

function decide(
  over: Partial<Omit<PaymentLifecycleInputs, "now">> & { now: number },
) {
  return decidePaymentLifecycle({
    instance: instance(),
    asset: asset(),
    operations: [powerOff(EP, P)],
    subscription: UNPAID,
    ...over,
  });
}

const kinds = (d: { open: { kind: string }[] }): string[] =>
  d.open.map((o) => o.kind).sort();
const raisedKeys = (d: { attention: { kind: string; key: string }[] }) =>
  d.attention.filter((a) => a.kind === "raise").map((a) => a.key);
const clearedKeys = (d: { attention: { kind: string; key: string }[] }) =>
  d.attention.filter((a) => a.kind === "clear").map((a) => a.key);

/** Fails the test if the decision opens any deletion step. */
function expectNoDeletion(d: { open: { kind: string }[] }): void {
  expect(
    kinds(d).filter((k) => k === "cancel_asset" || k === "remove_dns"),
  ).toEqual([]);
}

/** Fails the test unless the decision opens exactly the two deletion steps,
 * with this episode's ids and the payment stamp. */
function expectDeletion(
  d: {
    open: { kind: string; id: string; evidence: Record<string, unknown> }[];
  },
  episode: string = EP,
): void {
  const steps = d.open.filter(
    (o) => o.kind === "cancel_asset" || o.kind === "remove_dns",
  );
  expect(steps.map((o) => o.kind).sort()).toEqual([
    "cancel_asset",
    "remove_dns",
  ]);
  for (const step of steps) {
    expect(step.id).toBe(paymentOperationId(step.kind as never, episode));
    expect(step.evidence.reason).toBe(PAYMENT_LIFECYCLE_REASON);
    // Not a cancellation row: decideLifecycle's stray arm and requestResume's
    // cancellation refusal must not read it as one.
    expect(
      isLifecycleRow(op({ evidence: JSON.stringify(step.evidence) })),
    ).toBe(false);
  }
}

describe("paymentDeletionAt: 14 days, never counted from before the terms changed", () => {
  test("a box powered off after the effective date gets exactly 14 days", () => {
    expect(paymentDeletionAt(P)).toBe(P + RETENTION_MS);
    expect(paymentDeletionAt(PAYMENT_DELETION_EFFECTIVE_AT + 1)).toBe(
      PAYMENT_DELETION_EFFECTIVE_AT + 1 + RETENTION_MS,
    );
  });

  test("a box powered off at or before the effective date counts from it", () => {
    const floor = PAYMENT_DELETION_EFFECTIVE_AT + RETENTION_MS;
    expect(paymentDeletionAt(PAYMENT_DELETION_EFFECTIVE_AT)).toBe(floor);
    expect(paymentDeletionAt(PAYMENT_DELETION_EFFECTIVE_AT - 1)).toBe(floor);
    // The live case (task 6eb1e7d6): Stripe's last retry about 22 Nov 2026.
    expect(paymentDeletionAt(T("2026-11-22T06:00:00Z"))).toBe(floor);
    // A box suspended long before the change, too.
    expect(paymentDeletionAt(T("2026-08-01T00:00:00Z"))).toBe(floor);
  });
});

describe("decidePaymentLifecycle: the mail first", () => {
  test("the first pass after a proven power-off opens the mail, naming the date, and deletes nothing", () => {
    const d = decide({ now: P + 60_000 });
    expect(kinds(d)).toEqual(["payment_notice"]);
    const mail = d.open[0]!;
    expect(mail.id).toBe(paymentOperationId("payment_notice", EP));
    expect(mail.evidence.reason).toBe(PAYMENT_LIFECYCLE_REASON);
    expect(mail.evidence.episode).toBe(EP);
    expect(mail.evidence.deletesAt).toBe(P + RETENTION_MS);
    expect(d.phase).toBe("suspended");
    expect(d.finish).toBe(false);
  });

  test("a box suspended before the terms changed is told the floor date", () => {
    const early = T("2026-11-22T06:00:00Z");
    const d = decide({
      operations: [powerOff(EP, early)],
      now: early + 60_000,
    });
    expect(kinds(d)).toEqual(["payment_notice"]);
    expect(d.open[0]!.evidence.deletesAt).toBe(
      PAYMENT_DELETION_EFFECTIVE_AT + RETENTION_MS,
    );
  });

  test("no proven power-off, no clock: nothing is opened, however late", () => {
    for (const operations of [
      [powerOff(EP, P, "running")],
      [powerOff(EP, P, "ambiguous")],
      [powerOff(EP, P, "failed")],
      // Succeeded, but the handler recorded no instant.
      [powerOff(EP, null)],
    ]) {
      const d = decide({ operations, now: P + 400 * DAY });
      expect(kinds(d)).toEqual([]);
    }
  });
});

describe("decidePaymentLifecycle: deletion only at the date, and only after the mail", () => {
  const sentAt = P + 60_000;
  const named = P + RETENTION_MS;
  // The latest of the three: sentAt + 14 days is a minute after `named`.
  const due = sentAt + RETENTION_MS;

  test("nothing before the date; both steps AT it (the boundary fires on the instant)", () => {
    const operations = [
      powerOff(EP, P),
      notice(EP, { deletesAt: named, sentAt }),
    ];
    expectNoDeletion(decide({ operations, now: named }));
    expectNoDeletion(decide({ operations, now: due - 1 }));
    const at = decide({ operations, now: due });
    expectDeletion(at);
    expect(at.phase).toBe("deprovision_due");
    expect(at.finish).toBe(false);
    expectDeletion(decide({ operations, now: due + 1 }));
  });

  test("a box suspended on 22 Nov 2026 is kept to the floor date, not 14 days from the power-off", () => {
    const early = T("2026-11-22T06:00:00Z");
    const floor = PAYMENT_DELETION_EFFECTIVE_AT + RETENTION_MS;
    const operations = [
      powerOff(EP, early),
      notice(EP, { deletesAt: floor, sentAt: early + 60_000 }),
    ];
    // 14 days after the power-off and after the mail have both passed.
    expectNoDeletion(decide({ operations, now: early + RETENTION_MS + DAY }));
    expectNoDeletion(decide({ operations, now: floor - 1 }));
    expectDeletion(decide({ operations, now: floor }));
  });

  test("the date the mail named wins when it is later than the computed one", () => {
    // As if the effective date moved in a later release: the customer read
    // `later`, so nothing happens before it.
    const later = P + 30 * DAY;
    const operations = [
      powerOff(EP, P),
      notice(EP, { deletesAt: later, sentAt }),
    ];
    expectNoDeletion(decide({ operations, now: due + DAY }));
    expectNoDeletion(decide({ operations, now: later - 1 }));
    expectDeletion(decide({ operations, now: later }));
  });

  test("a mail that went out late still gives the customer 14 days", () => {
    const late = P + 13 * DAY;
    const operations = [
      powerOff(EP, P),
      notice(EP, { deletesAt: named, sentAt: late }),
    ];
    expectNoDeletion(decide({ operations, now: named + DAY }));
    expectNoDeletion(decide({ operations, now: late + RETENTION_MS - 1 }));
    expectDeletion(decide({ operations, now: late + RETENTION_MS }));
  });

  test("a mail that has not succeeded holds the deletion, and says so", () => {
    for (const status of [
      "pending",
      "running",
      "ambiguous",
      "failed",
    ] as const) {
      const d = decide({
        operations: [powerOff(EP, P), notice(EP, { status, deletesAt: named })],
        now: P + 60 * DAY,
      });
      expectNoDeletion(d);
    }
    const failed = decide({
      operations: [
        powerOff(EP, P),
        notice(EP, { status: "failed", deletesAt: named }),
      ],
      now: P + 60 * DAY,
    });
    expect(raisedKeys(failed)).toContain(PAYMENT_DELETION_HELD);
    // No mail row at all past the date: still no deletion.
    expectNoDeletion(decide({ now: P + 60 * DAY }));
    // A mail the handler skipped (the customer had paid) carries no send
    // instant: it is not a mail that went out.
    expectNoDeletion(
      decide({
        operations: [powerOff(EP, P), notice(EP, { deletesAt: named })],
        now: P + 60 * DAY,
      }),
    );
  });

  test("the held row clears once the mail succeeded", () => {
    const d = decide({
      operations: [powerOff(EP, P), notice(EP, { deletesAt: named, sentAt })],
      now: due,
    });
    expect(raisedKeys(d)).not.toContain(PAYMENT_DELETION_HELD);
    expect(clearedKeys(d)).toContain(PAYMENT_DELETION_HELD);
  });
});

describe("decidePaymentLifecycle: what it never deletes", () => {
  const sentAt = P + 60_000;
  const told = [
    powerOff(EP, P),
    notice(EP, { deletesAt: P + RETENTION_MS, sentAt }),
  ];
  const late = P + 60 * DAY;

  test("a box that was resumed for this episode", () => {
    const d = decide({
      instance: instance("live"),
      operations: [...told, powerOn(EP, P + 3 * DAY)],
      subscription: { ...UNPAID, status: "active" },
      now: late,
    });
    expect(kinds(d)).toEqual([]);
    expect(raisedKeys(d)).not.toContain(PAYMENT_DELETION_HELD);
  });

  test("a resumed episode stays resumed while the next one is still open", () => {
    // Paid and powered on; a later invoice is past_due, with no new power-off
    // yet. The resumed episode is still the latest dunning suspension, and it
    // owes nothing: even a provider asset gone now is not this machine's end.
    const d = decide({
      instance: instance("live"),
      asset: asset({ asset_state: "absent" }),
      operations: [...told, powerOn(EP, P + 3 * DAY)],
      subscription: { ...UNPAID, status: "past_due" },
      now: late,
    });
    expect(kinds(d)).toEqual([]);
    expect(d.finish).toBe(false);
    expect(raisedKeys(d)).not.toContain(PROMISE_BROKEN);
  });

  test("a subscription that is paid again, before the power-on lands", () => {
    for (const status of ["active", "trialing"]) {
      const d = decide({
        operations: told,
        subscription: { ...UNPAID, status },
        now: late,
      });
      expectNoDeletion(d);
    }
  });

  test("a customer cancellation: that is the cancellation machine's", () => {
    const d = decide({
      operations: told,
      subscription: {
        id: "sub_1",
        status: "canceled",
        endedAt: P + DAY,
        cancellationReason: CUSTOMER_CANCELLATION_REASON,
      },
      now: late,
    });
    expect(kinds(d)).toEqual([]);
  });

  test("an older episode that was resumed does not start the clock for the newer one", () => {
    const A = "dun-evt_1";
    const aOff = P - 90 * DAY;
    const operations = [
      powerOff(A, aOff),
      notice(A, { deletesAt: aOff + RETENTION_MS, sentAt: aOff + 60_000 }),
      powerOn(A, aOff + 5 * DAY),
      powerOff(EP, P),
    ];
    // Long past A's date, one day into EP's suspension.
    const d = decide({ operations, now: P + DAY });
    expectNoDeletion(d);
    expect(kinds(d)).toEqual(["payment_notice"]);
    expect(d.open[0]!.id).toBe(paymentOperationId("payment_notice", EP));
    expect(d.open[0]!.evidence.deletesAt).toBe(P + RETENTION_MS);
  });
});

describe("decidePaymentLifecycle: a subscription Stripe ended unpaid is still this machine's", () => {
  test("canceled with reason payment_failed deletes at the date", () => {
    const sentAt = P + 60_000;
    const d = decide({
      operations: [
        powerOff(EP, P),
        notice(EP, { deletesAt: P + RETENTION_MS, sentAt }),
      ],
      subscription: {
        id: "sub_1",
        status: "canceled",
        endedAt: P + 2 * DAY,
        cancellationReason: "payment_failed",
      },
      now: sentAt + RETENTION_MS,
    });
    expectDeletion(d);
  });
});

describe("decidePaymentLifecycle: the end", () => {
  const sentAt = P + 60_000;
  const due = sentAt + RETENTION_MS;
  const deleting = [
    powerOff(EP, P),
    notice(EP, { deletesAt: P + RETENTION_MS, sentAt }),
    op({
      id: paymentOperationId("cancel_asset", EP),
      kind: "cancel_asset",
      evidence: JSON.stringify({
        reason: PAYMENT_LIFECYCLE_REASON,
        episode: EP,
      }),
    }),
  ];

  test("provider truth ends it: the data end, DNS removed, no broken promise", () => {
    const d = decide({
      operations: deleting,
      asset: asset({ asset_state: "cancelled" }),
      now: due + 20 * DAY,
    });
    expect(d.phase).toBe("ended");
    expect(d.finish).toBe(true);
    expect(d.open.map((o) => o.id)).toContain(
      paymentOperationId("remove_dns", EP),
    );
    expect(kinds(d)).not.toContain("cancel_asset");
    expect(clearedKeys(d)).toContain(LIFECYCLE_ASSET_GONE);
    expect(raisedKeys(d)).not.toContain(PROMISE_BROKEN);
  });

  test("an office already recorded as deprovisioned is not finished twice", () => {
    const d = decide({
      instance: instance("deprovisioned"),
      operations: deleting,
      asset: asset({ asset_state: "cancelled" }),
      now: due + 20 * DAY,
    });
    expect(d.finish).toBe(false);
  });

  test("an asset gone before the date the customer was told is a broken promise", () => {
    const d = decide({
      operations: [
        powerOff(EP, P),
        notice(EP, { deletesAt: P + RETENTION_MS, sentAt }),
      ],
      asset: asset({ asset_state: "absent" }),
      now: P + 3 * DAY,
    });
    expect(d.finish).toBe(true);
    expect(raisedKeys(d)).toContain(PROMISE_BROKEN);
  });

  test("a provider term that ends before the date is a promise at risk", () => {
    const d = decide({
      operations: [
        powerOff(EP, P),
        notice(EP, { deletesAt: P + RETENTION_MS, sentAt }),
      ],
      asset: asset({ service_ends_at: "2027-03-05" }),
      now: P + DAY,
    });
    expect(raisedKeys(d)).toContain(PROMISE_AT_RISK);
    expectNoDeletion(d);
  });
});

// The reminder (task 5f4c2004): one more mail about 3 days before the date.
// The window is computed from the CURRENT date (the latest of the three
// instants) on every pass, so it follows a date that moved later. The lead is
// written out here, not imported: 3 days is the task's number.
describe("decidePaymentLifecycle: one reminder, 3 days before the date", () => {
  const LEAD = 3 * DAY;
  const sentAt = P + 60_000;
  const due = sentAt + RETENTION_MS;
  const told = [
    powerOff(EP, P),
    notice(EP, { deletesAt: P + RETENTION_MS, sentAt }),
  ];
  const REMINDER = paymentOperationId("payment_reminder", EP);

  function reminder(
    episode: string,
    status: OperationRow["status"] = "pending",
  ): OperationRow {
    return op({
      id: paymentOperationId("payment_reminder", episode),
      kind: "payment_reminder" as OperationRow["kind"],
      status,
      evidence: JSON.stringify({
        reason: PAYMENT_LIFECYCLE_REASON,
        subscription: "sub_1",
        episode,
      }),
    });
  }

  const reminders = (d: {
    open: { kind: string; id: string; evidence: Record<string, unknown> }[];
  }) => d.open.filter((o) => o.kind === "payment_reminder");

  test("opens exactly in [date - 3 days, date), with this episode's id and the date it names", () => {
    expect(
      reminders(decide({ operations: told, now: due - LEAD - 1 })),
    ).toEqual([]);
    for (const now of [due - LEAD, due - DAY, due - 1]) {
      const d = decide({ operations: told, now });
      const opened = reminders(d);
      expect(opened.length).toBe(1);
      expect(opened[0]!.id).toBe(REMINDER);
      expect(opened[0]!.evidence).toMatchObject({
        reason: PAYMENT_LIFECYCLE_REASON,
        subscription: "sub_1",
        episode: EP,
        deletesAt: due,
      });
      expect(d.phase).toBe("suspended");
      expectNoDeletion(d);
    }
    // At the date the deletion owns the pass; the reminder is not opened.
    const at = decide({ operations: told, now: due });
    expectDeletion(at);
    expect(reminders(at)).toEqual([]);
  });

  test("never before the suspension mail went out", () => {
    // Inside the window of the computed date, so only the missing send
    // instant keeps the reminder shut.
    const now = P + RETENTION_MS - DAY;
    const unsent: [string, OperationRow[]][] = [
      ["no mail row", [powerOff(EP, P)]],
      ...(["pending", "running", "ambiguous", "failed"] as const).map(
        (status): [string, OperationRow[]] => [
          status,
          [
            powerOff(EP, P),
            notice(EP, { status, deletesAt: P + RETENTION_MS }),
          ],
        ],
      ),
      // The handler skipped it (the customer paid then): succeeded, no sentAt.
      [
        "skipped",
        [powerOff(EP, P), notice(EP, { deletesAt: P + RETENTION_MS })],
      ],
    ];
    for (const [label, operations] of unsent) {
      const d = decide({ operations, now });
      expect({ label, phase: d.phase }).toEqual({ label, phase: "suspended" });
      expect({ label, reminders: reminders(d) }).toEqual({
        label,
        reminders: [],
      });
    }
    // The enabling condition: the same instant with the mail sent opens it.
    expect(
      reminders(
        decide({
          operations: [
            powerOff(EP, P),
            notice(EP, { deletesAt: P + RETENTION_MS, sentAt: P + 60_000 }),
          ],
          now,
        }),
      ).length,
    ).toBe(1);
  });

  test("once per suspension: a reminder row in any state is never opened again", () => {
    // The enabling condition: without the row, this instant opens it.
    expect(reminders(decide({ operations: told, now: due - DAY })).length).toBe(
      1,
    );
    for (const status of [
      "pending",
      "running",
      "ambiguous",
      "succeeded",
      "failed",
    ] as const) {
      const d = decide({
        operations: [...told, reminder(EP, status)],
        now: due - DAY,
      });
      expect({ status, reminders: reminders(d) }).toEqual({
        status,
        reminders: [],
      });
      expect(d.phase).toBe("suspended");
    }
  });

  test("a reminder of an older, resumed episode does not stand in for the newer one", () => {
    const EP2 = "dun-evt_10";
    const P2 = P + 40 * DAY;
    const sent2 = P2 + 60_000;
    const due2 = sent2 + RETENTION_MS;
    const operations = [
      ...told,
      reminder(EP, "succeeded"),
      powerOn(EP, P + 13 * DAY),
      powerOff(EP2, P2),
      notice(EP2, { deletesAt: P2 + RETENTION_MS, sentAt: sent2 }),
    ];
    const opened = reminders(decide({ operations, now: due2 - DAY }));
    expect(opened.map((o) => o.id)).toEqual([
      paymentOperationId("payment_reminder", EP2),
    ]);
    expect(opened[0]!.evidence.deletesAt).toBe(due2);
  });

  test("follows a date that moved later: a late mail, or a later named date", () => {
    // A mail sent on day 13: the date is 14 days after it, not after the
    // power-off, and the reminder waits for that date's window.
    const late = P + 13 * DAY;
    const lateOps = [
      powerOff(EP, P),
      notice(EP, { deletesAt: P + RETENTION_MS, sentAt: late }),
    ];
    const lateDue = late + RETENTION_MS;
    // Inside the window of the power-off's date, outside the real one.
    expect(
      reminders(decide({ operations: lateOps, now: P + RETENTION_MS - DAY })),
    ).toEqual([]);
    expect(
      reminders(decide({ operations: lateOps, now: lateDue - LEAD - 1 })),
    ).toEqual([]);
    const atLate = reminders(
      decide({ operations: lateOps, now: lateDue - LEAD }),
    );
    expect(atLate.length).toBe(1);
    expect(atLate[0]!.evidence.deletesAt).toBe(lateDue);

    // The mail named a later date than either computed one.
    const named = P + 30 * DAY;
    const namedOps = [
      powerOff(EP, P),
      notice(EP, { deletesAt: named, sentAt }),
    ];
    expect(reminders(decide({ operations: namedOps, now: due - DAY }))).toEqual(
      [],
    );
    expect(
      reminders(decide({ operations: namedOps, now: named - LEAD - 1 })),
    ).toEqual([]);
    const atNamed = reminders(
      decide({ operations: namedOps, now: named - LEAD }),
    );
    expect(atNamed.length).toBe(1);
    expect(atNamed[0]!.evidence.deletesAt).toBe(named);
  });

  test("never for an office that is no longer the payment lifecycle's to delete", () => {
    const now = due - DAY;
    const cases: [
      string,
      Partial<Omit<PaymentLifecycleInputs, "now">>,
      LifecyclePhase,
    ][] = [
      [
        "resumed",
        { operations: [...told, powerOn(EP, P + 3 * DAY)] },
        "serving",
      ],
      ["paid up", { subscription: { ...UNPAID, status: "active" } }, "serving"],
      [
        "trialing",
        { subscription: { ...UNPAID, status: "trialing" } },
        "serving",
      ],
      ["not suspended", { instance: instance("live") }, "serving"],
      [
        "customer cancellation",
        {
          subscription: {
            ...UNPAID,
            status: "canceled",
            endedAt: P,
            cancellationReason: CUSTOMER_CANCELLATION_REASON,
          },
        },
        "serving",
      ],
      ["asset gone", { asset: asset({ asset_state: "absent" }) }, "ended"],
    ];
    for (const [label, over, phase] of cases) {
      const d = decide({ operations: told, ...over, now });
      expect({ label, phase: d.phase }).toEqual({ label, phase });
      expect({ label, reminders: reminders(d) }).toEqual({
        label,
        reminders: [],
      });
    }
    // The enabling condition: the same instant with none of these opens it.
    expect(reminders(decide({ operations: told, now })).length).toBe(1);
  });
});

// A subscription Stripe ended (task 4f950673; Nil, 2026-12-05: "Power off,
// email the deletion date, delete after 14 days"). dunning.ts powers the box
// off under episode end-<subscription> (or the open episode's own id), and from
// the proven power-off this machine owns it like any payment suspension. What
// differs: the mails say the subscription ended (the opener's evidence carries
// `ended`), a restart of the subscription (reinstatement) can bring the same
// office back until the deletion date, and the operator's billing row (source:
// the subscription id) clears when the office is reinstated or gone.
describe("decidePaymentLifecycle: a subscription Stripe ended", () => {
  const EPE = "end-sub_1";
  const ENDED_SUB = {
    id: "sub_1",
    status: "canceled",
    endedAt: P - 60_000,
    cancellationReason: "payment_disputed",
  };
  const sentAt = P + 60_000;
  const due = sentAt + RETENTION_MS;
  const told = (episode: string) => [
    powerOff(episode, P),
    notice(episode, { deletesAt: P + RETENTION_MS, sentAt }),
  ];
  const ATTEMPT = "reinstate-sub_1";
  const attempt = (
    state: "pending" | "accepted" | "expired" | "attention",
    expiryProven = false,
  ) => ({ state, attemptId: ATTEMPT, fenceExpiresAt: due, expiryProven });

  test("the mail and the reminder of an ended subscription say so; an unpaid one's do not", () => {
    for (const [label, episode, subscription] of [
      ["disputed, own episode", EPE, ENDED_SUB],
      [
        "failed-payment cancel after a dunning suspension",
        EP,
        { ...ENDED_SUB, cancellationReason: "payment_failed" },
      ],
      ["null reason", EPE, { ...ENDED_SUB, cancellationReason: null }],
    ] as const) {
      const mail = decide({
        operations: [powerOff(episode, P)],
        subscription,
        now: P + 60_000,
      });
      expect([label, kinds(mail)]).toEqual([label, ["payment_notice"]]);
      expect([label, mail.open[0]!.id]).toEqual([
        label,
        paymentOperationId("payment_notice", episode),
      ]);
      expect([label, mail.open[0]!.evidence.ended]).toEqual([label, true]);
      const remind = decide({
        operations: told(episode),
        subscription,
        now: due - DAY,
      });
      const opened = remind.open.filter((o) => o.kind === "payment_reminder");
      expect([label, opened.length]).toEqual([label, 1]);
      expect([label, opened[0]!.evidence.ended]).toEqual([label, true]);
    }
    // The unpaid control: the same rows on a subscription that has not ended.
    const unpaid = decide({ now: P + 60_000 });
    expect(kinds(unpaid)).toEqual(["payment_notice"]);
    expect(unpaid.open[0]!.evidence.ended ?? false).toBe(false);
  });

  test("deletion at the date and only after the mail, like any payment suspension", () => {
    expect(
      kinds(
        decide({
          operations: [powerOff(EPE, P)],
          subscription: ENDED_SUB,
          now: P + 400 * DAY,
        }),
      ).filter((k) => k === "cancel_asset" || k === "remove_dns"),
    ).toEqual([]);
    const operations = told(EPE);
    expectNoDeletion(
      decide({ operations, subscription: ENDED_SUB, now: due - 1 }),
    );
    expectDeletion(
      decide({ operations, subscription: ENDED_SUB, now: due }),
      EPE,
    );
  });

  test("paymentDeletionDue is the instant the machine deletes at", () => {
    const suspension = {
      episode: EPE,
      subscription: "sub_1",
      poweredOffAt: P,
    };
    // No mail sent yet: 14 days from the proven power-off (a lower bound).
    expect(paymentDeletionDue([powerOff(EPE, P)], suspension)).toBe(
      P + RETENTION_MS,
    );
    // The mail named a later date.
    const named = P + RETENTION_MS + 3 * DAY;
    expect(
      paymentDeletionDue(
        [powerOff(EPE, P), notice(EPE, { deletesAt: named, sentAt })],
        suspension,
      ),
    ).toBe(named);
    // The mail went out late: 14 days after it.
    const late = P + 5 * DAY;
    const lateOps = [
      powerOff(EPE, P),
      notice(EPE, { deletesAt: P + RETENTION_MS, sentAt: late }),
    ];
    expect(paymentDeletionDue(lateOps, suspension)).toBe(late + RETENTION_MS);
    // And the machine agrees on that instant, to the millisecond.
    expectNoDeletion(
      decide({
        operations: lateOps,
        subscription: ENDED_SUB,
        now: late + RETENTION_MS - 1,
      }),
    );
    expectDeletion(
      decide({
        operations: lateOps,
        subscription: ENDED_SUB,
        now: late + RETENTION_MS,
      }),
      EPE,
    );
  });

  test("a restart Stripe accepted: nothing is deleted, nothing more is opened, and the billing row clears", () => {
    const d = decide({
      operations: told(EPE),
      subscription: ENDED_SUB,
      reinstatement: attempt("accepted"),
      now: due + DAY,
    });
    expect(kinds(d)).toEqual([]);
    expect(d.phase).toBe("reinstated");
    expect(clearedKeys(d)).toContain("sub_1");
  });

  test("a restart still pending holds the deletion; past its fence the Checkout is expired first", () => {
    const pending = decide({
      operations: told(EPE),
      subscription: ENDED_SUB,
      reinstatement: attempt("pending"),
      now: due - DAY,
    });
    expect(pending.phase).toBe("reinstatement_pending");
    expectNoDeletion(pending);

    // At the fence (the deletion date the attempt was given), with the
    // Checkout not yet proven expired: expire it, delete nothing.
    const fence = decide({
      operations: told(EPE),
      subscription: ENDED_SUB,
      reinstatement: attempt("pending"),
      now: due,
    });
    expect(fence.phase).toBe("checkout_expiry_due");
    expectNoDeletion(fence);
    expect(fence.open.map((o) => [o.kind, o.id])).toEqual([
      ["expire_checkout", checkoutExpiryOperationId(ATTEMPT)],
    ]);

    // Once the expiry is proven, the deletion goes ahead at the date.
    for (const facts of [attempt("pending", true), attempt("expired")]) {
      expectDeletion(
        decide({
          operations: told(EPE),
          subscription: ENDED_SUB,
          reinstatement: facts,
          now: due,
        }),
        EPE,
      );
    }
  });

  test("the provider's end clears the billing row too", () => {
    const d = decide({
      operations: told(EPE),
      subscription: ENDED_SUB,
      asset: asset({ asset_state: "cancelled" }),
      now: due + 20 * DAY,
    });
    expect(d.phase).toBe("ended");
    expect(clearedKeys(d)).toContain("sub_1");
  });
});
