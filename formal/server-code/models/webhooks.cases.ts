import type { Cases } from "../cases.ts";

export default {
  byHand: ["server/office-users-routes.ts"],
  clean: {
    owners: { SECRET: true, MANAGER: true },
    delete: { DELETE: true, MAX_CHANGES: 4, MAX_ARRIVALS: 1 },
    reach: { ROOMS: true },
    dedup: {
      MAX_CHANGES: 1,
      MAX_SENT: 2,
      MAX_ARRIVALS: 3,
      SLOTS: 2,
      BODIES: 2,
    },
    claim: { EDIT: false, MAX_CHANGES: 0, SLOTS: 2 },
    crash: {
      EDIT: false,
      CRASHES: 1,
      MAX_CHANGES: 0,
      MAX_SENT: 2,
      MAX_ARRIVALS: 3,
      SLOTS: 2,
      BODIES: 2,
    },
    crashTwice: {
      EDIT: false,
      CRASHES: 2,
      MAX_CHANGES: 0,
      MAX_SENT: 1,
      MAX_ARRIVALS: 4,
      SLOTS: 2,
    },
  },
  bugs: {
    noRunCheck: {
      in: "owners",
      breaks: "ownerRightsAtDispatch",
      edits: {
        "server/webhooks/ingress.ts": [
          [
            `      if (runnable !== "ok") return unavailable(CRONJOB_DETAIL[runnable]);
`,
            "",
          ],
        ],
        model: [
          ["const MAX_CHANGES: number = 2;", "const MAX_CHANGES: number = 4;"],
          ["export const toggle = ", "const toggle = "],
          ["export const remove = ", "const remove = "],
          ["export const readSecret = ", "const readSecret = "],
        ],
      },
    },
    dispatchedRetryable: {
      in: "dedup",
      breaks: "replayOnce",
      edits: {
        "server/webhooks/deliveries.ts": [
          [
            `  "target_unavailable",
]);

// One hook`,
            `  "target_unavailable",
  "dispatched",
]);

// One hook`,
          ],
        ],
      },
    },
    noRotateAtPass: {
      in: "delete",
      breaks: "noFormerHolder",
      edits: {
        "part:webhook-moves": [
          [
            `      webhookRegistry.rotateSecret(id);
`,
            "",
          ],
        ],
        model: [
          ['const MAKER: string = "a1";', 'const MAKER: string = "ana";'],
        ],
      },
    },
    noSecretRecheck: {
      in: "owners",
      breaks: "noFormerHolderStrict",
      edits: {
        "server/webhooks/ingress.ts": [
          [
            `          current.target.agentId !== target.agentId ||
          registry.readSecret(record.id) !== secret
`,
            `          current.target.agentId !== target.agentId
`,
          ],
        ],
      },
    },
    markOwner: {
      in: "reach",
      breaks: "markedOutside",
      edits: {
        "server/webhooks/ingress.ts": [
          [
            `          { kind: "webhook", webhookId: record.id, webhookName: record.name },
          plan.block,`,
            `          { kind: "user", userId: record.userId } as never,
          plan.block,`,
          ],
        ],
      },
    },
    gapOfficeRead: {
      in: "owners",
      breaks: "noFormerHolder",
      edits: {
        model: [
          [
            "const SEE_OFFICE_READS: boolean = false;",
            "const SEE_OFFICE_READS: boolean = true;",
          ],
        ],
      },
    },
  },
  reached: {
    agentRun: {
      in: "reach",
      when: 'runs["1"] > 0 && registry.get(HOOK)?.target.kind === "agent"',
    },
    jobRun: {
      in: "reach",
      when: 'runs["1"] > 0 && registry.get(HOOK)?.target.kind === "cronjob" && changes === 1',
    },
    retry: {
      in: "dedup",
      when: '!(!registry.readDeliveries(HOOK, 5).some((row) => row.attempts > 1 && row.outcome === "dispatched"))',
    },
    passedRuns: {
      in: "delete",
      when: 'roles.ana === "gone" && registry.get(HOOK)?.enabled',
    },
    officeRead: { in: "owners", when: "holders.some((h) => h.officeRead)" },
    cutRunsAgain: { in: "crash", when: 'runs["1"] === 2 && cuts["1"] === 1' },
  },
} satisfies Cases;
