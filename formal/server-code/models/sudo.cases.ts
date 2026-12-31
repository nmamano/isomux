import type { Cases } from "../cases.ts";

export default {
  byHand: ["server/routes/table/asks.ts"],
  clean: {
    small: { MAX_CLICKS: 1, MAX_STOPS: 0 },
    base: {},
    two: { MAX_OPEN: 2, MAX_CLICKS: 1, MAX_STOPS: 0 },
    twoStop: { MAX_OPEN: 2, MAX_CLICKS: 1, NO_PASSWORD_NEEDED: true },
    lockout: { MAX_CLICKS: 4, MAX_STOPS: 0, PASSWORDS: "wrong" },
    outlives: { ROOT_OUTLIVES_STOP: true },
    wide: { ROOT_OUTLIVES_STOP: true, NO_PASSWORD_NEEDED: true },
  },
  bugs: {
    anyMember: {
      in: "base",
      breaks: "rootOnlyApproved",
      edits: {
        "server/sudo-requests.ts": [
          [
            '    if (!userId || !seen) return { ok: false, status: 403, code: "forbidden" };',
            '    if (!userId) return { ok: false, status: 403, code: "forbidden" };',
          ],
        ],
      },
    },
    noBusy: {
      in: "base",
      breaks: "atMostOnce",
      edits: {
        "server/sudo-requests.ts": [
          [
            `      if (busy.has(agentId)) return inProgress;
      const held = rowHolds(requestId);
      if (held === null) return requestFailed;
      if (held) return inProgress;
      busy.add(agentId);`,
            "      busy.add(agentId);",
          ],
        ],
      },
    },
    withdrawWhileBusy: {
      in: "base",
      breaks: "noRunAfterClose",
      edits: {
        "server/sudo-requests.ts": [
          [
            "      busy.has(agentId) || rowHolds(requestId) !== false,",
            "      false,",
          ],
        ],
      },
    },
    lockoutOpen: {
      in: "lockout",
      breaks: "lockoutBound",
      edits: {
        "server/sudo-requests.ts": [
          [
            `          deps.asks.remove(entry.id, { outcome: "refused", byUserId: userId });
`,
            "",
          ],
        ],
      },
    },
    recoverReruns: {
      in: "base",
      breaks: "restartNoRerun",
      edits: {
        "server/sudo-requests.ts": [
          [
            `        dropRow(row.requestId);
      }
`,
            `        dropRow(row.requestId);
        void deps.start({ command: row.command, cwd: "", password: "", ownOsUser: false });
      }
`,
          ],
        ],
      },
    },
    gapRefusalsReset: {
      in: "lockout",
      breaks: "lockoutBound",
      edits: {
        model: [
          ["stops > 0 ||", ""],
          ["const MAX_STOPS: number = 0;", "const MAX_STOPS: number = 1;"],
        ],
      },
    },
  },
  reached: {
    start: { in: "base", when: "!(Object.keys(started).length === 0)" },
    finish: { in: "base", when: 'Object.values(told).includes("end")' },
    lockout: {
      in: "lockout",
      when: 'Object.values(closed).includes("lockedOut")',
    },
    withdraw: {
      in: "base",
      when: 'Object.values(closed).includes("withdrawn")',
    },
    restartTold: {
      in: "base",
      when: 'Object.values(told).includes("unknown")',
    },
    orphanStart: {
      in: "outlives",
      when: 'orphans.length === 0 && stops === 1 && up && Object.keys(started).length === 1 && told["1"] !== undefined',
    },
  },
} satisfies Cases;
