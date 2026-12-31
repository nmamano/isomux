import type { Cases } from "../cases.ts";

export default {
  byHand: ["control-plane/enterprise.ts", "server/office-users-routes.ts"],
  clean: {
    seats: { MAX_REQUESTS: 3 },
    box: {
      TWO_ACCOUNTS: true,
      MAX_STEPS: 6,
      MAX_REQUESTS: 1,
      OTHER_OFFICES: false,
      SETTINGS: true,
    },
  },
  bugs: {
    readAtEnqueue: {
      in: "seats",
      breaks: "noAddPastSeats",
      edits: {
        "server/enterprise-seats.ts": [
          [
            `    takeSeat(add) {
      return serial(async () => {`,
            `    takeSeat(add) {
      const early = deps.countMembers() + 1;
      return serial(async () => {`,
          ],
          [
            "          const r = await call(deps.countMembers() + 1, true);",
            "          const r = await call(early, true);",
          ],
        ],
      },
    },
    uncheckDrops: {
      in: "box",
      breaks: "countedOnceOff",
      edits: {
        "server/enterprise-seats.ts": [
          [
            "          await leave({ secret, office: stored.officeId });",
            "          await zeroOld({ secret, office: stored.officeId });",
          ],
        ],
      },
    },
    pasteNoZero: {
      in: "box",
      breaks: "countedOnceOff",
      edits: {
        "server/enterprise-seats.ts": [
          [
            `        if (old) await leave(old);
`,
            "",
          ],
        ],
      },
    },
    pasteKeepsLeaving: {
      in: "box",
      breaks: "leavingOnlyOld",
      edits: {
        "server/enterprise-seats.ts": [
          [
            `        if (leaving.some((x) => x.secret === candidate))
          setLeaving(leaving.filter((x) => x.secret !== candidate));
`,
            "",
          ],
        ],
      },
    },
    noRelease: {
      in: "seats",
      breaks: "countedOnce",
      edits: {
        model: [
          [
            `      chain.release();
    },
  );`,
            `    },
  );`,
          ],
        ],
      },
    },
  },
  reached: {
    full: { in: "seats", when: "seen.full" },
    race: { in: "seats", when: "seen.race" },
    locked: { in: "box", when: "seen.locked" },
    otherAccount: {
      in: "box",
      when: 'accountNow() === "B" && counted.A === 0 && idle()',
    },
    kept: { in: "box", when: "oldAccounts().length === 1" },
    retried: {
      in: "box",
      when: "seen.retried && oldAccounts().length === 0 && idle()",
    },
  },
} satisfies Cases;
