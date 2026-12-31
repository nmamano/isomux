import type { Cases } from "../cases.ts";

export default {
  byHand: [
    "control-plane/lifecycle-tick.ts",
    "control-plane/stripe/reconcile.ts",
  ],
  clean: {
    pay: { MAX_STEPS: 14, TRUTHS: "fails gives-up pays", MAX_TRUTHS: 5 },
    end: {
      MAX_STEPS: 14,
      LOST_EVENTS: 1,
      TIMES: "retention",
      MAIL_FAILS: true,
    },
    coupon: { MAX_STEPS: 13, COUPON: true, TIMES: "hold retention" },
  },
  bugs: {
    // Stripe ended the subscription, and the box stays on.
    noEndPowerOff: {
      in: "end",
      breaks: "endedStops",
      edits: {
        "control-plane/stripe/dunning.ts": [
          [
            "      cancellationReason: subscription.cancellationReason,\n    })\n  ) {",
            '      cancellationReason: subscription.cancellationReason,\n    }) &&\n    state === "coupon_hold"\n  ) {',
          ],
        ],
      },
    },
    noRefresh: {
      in: "end",
      breaks: "endedStops",
      edits: {
        model: [
          ["step(missed && events === 0,", "step(false,"],
          [
            `const quiet = () =>
  events === 0 &&
  !missed &&`,
            "const quiet = () => events === 0 &&",
          ],
        ],
      },
    },
    // The customer pays between the request and the end of the power-off.
    paidInPowerOff: {
      in: "pay",
      breaks: "paidRuns",
      edits: {
        "control-plane/lifecycle.ts": [["{ ...paid, resume: true }", "paid"]],
      },
    },
    deleteUntold: {
      in: "end",
      breaks: "promiseKept",
      edits: {
        "control-plane/lifecycle.ts": [
          [
            "  if (sentAt === null) {",
            "  if (sentAt === null && now < promised) {",
          ],
        ],
      },
    },
    cancelNoGrace: {
      in: "end",
      breaks: "promiseKept",
      edits: {
        "control-plane/lifecycle.ts": [
          [
            "      phase: now >= retentionEnd! ?",
            "      phase: now >= retentionEnd! || facts.poweredOffAt !== null ?",
          ],
        ],
      },
    },
    deletePaid: {
      in: "pay",
      breaks: "paidKeepsData",
      edits: {
        "control-plane/lifecycle.ts": [
          [
            "  if (PAID_UP.has(subscription.status)) {",
            "  if (PAID_UP.has(subscription.status) && now === 0) {",
          ],
        ],
        model: [
          ['const TIMES: string = "";', 'const TIMES: string = "retention";'],
        ],
      },
    },
  },
  reached: {
    resumed: { in: "pay", when: 'seen.resumed && box === "on" && quiet()' },
    disputed: {
      in: "end",
      when: 'box === "off" && stripe.reason === "payment_disputed" && quiet()',
    },
    deleted: {
      in: "end",
      when: 'seen.deleted && instance.service_state === "deprovisioned"',
    },
    refreshed: { in: "end", when: 'lost === 1 && box === "off"' },
    held: { in: "coupon", when: 'seen.held && box === "off"' },
  },
} satisfies Cases;
