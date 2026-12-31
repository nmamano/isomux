import type { Cases } from "../cases.ts";

export default {
  uses: ["runs"],
  clean: {
    crash: {},
    save: { LAST: 5, MAX_RUNS: 2, RESTARTS: 1, CRASH: false, FAILED_SAVES: 1 },
    saveTwice: {
      LAST: 3,
      MAX_RUNS: 1,
      RESTARTS: 1,
      CRASH: false,
      FAILED_SAVES: 2,
    },
    wait: { LAST: 6, MAX_RUNS: 2, RESTARTS: 0, FAMILIES: "wait", CRASH: false },
    waitEdit: {
      LAST: 5,
      MAX_RUNS: 2,
      RESTARTS: 0,
      CHANGES: 1,
      FAMILIES: "wait edit",
      CRASH: false,
    },
    offAndOn: {
      LAST: 5,
      MAX_RUNS: 2,
      RESTARTS: 0,
      CHANGES: 2,
      FAMILIES: "edit",
      CRASH: false,
    },
    triggers: {
      LAST: 3,
      MAX_RUNS: 2,
      RESTARTS: 0,
      FAMILIES: "triggers",
      CRASH: false,
    },
    triggersEdit: {
      LAST: 2,
      MAX_RUNS: 2,
      RESTARTS: 0,
      CHANGES: 1,
      FAMILIES: "triggers edit",
      CRASH: false,
    },
    office: {
      KIND: "command",
      LAST: 2,
      MAX_RUNS: 1,
      RESTARTS: 0,
      CHANGES: 2,
      FAMILIES: "maker pack triggers",
      CRASH: false,
    },
    memberSession: {
      ISOLATED: true,
      LAST: 2,
      MAX_RUNS: 1,
      RESTARTS: 0,
      CHANGES: 2,
      FAMILIES: "maker pack triggers",
      CRASH: false,
    },
    memberCommand: {
      KIND: "command",
      ISOLATED: true,
      LAST: 2,
      MAX_RUNS: 1,
      RESTARTS: 0,
      CHANGES: 2,
      FAMILIES: "maker pack triggers",
      CRASH: false,
    },
    target: {
      KIND: "target",
      LAST: 2,
      MAX_RUNS: 1,
      RESTARTS: 0,
      CHANGES: 2,
      FAMILIES: "maker triggers",
      CRASH: false,
    },
    none: {
      TIMED: false,
      LAST: 2,
      MAX_RUNS: 2,
      RESTARTS: 0,
      FAMILIES: "triggers wait",
      CRASH: false,
    },
  },
  bugs: {
    saveThenRow: {
      in: "crash",
      breaks: "noSlotLost",
      edits: {
        "server/cronjob-manager.ts": [
          [
            `        fire(job, "scheduled", {
          slot: { at: slotAt, commit: () => moveJobPastFire(job, now) },
        });`,
            `        moveJobPastFire(job, now);
        fire(job, "scheduled", { slot: { at: slotAt, commit: () => {} } });`,
          ],
        ],
      },
    },
    noSlotCheck: {
      in: "crash",
      breaks: "oneRunPerSlot",
      edits: {
        "server/cronjob-manager.ts": [
          [
            `        if (moveJobPastSlotsWithRows(job, now)) dirty = true;
`,
            "",
          ],
        ],
      },
    },
    ignoreWait: {
      in: "wait",
      breaks: "waitHolds",
      edits: {
        "server/cronjob-next-slot.ts": [
          [
            "    return hasLimitWait(job, now) ? limitHold(job, signInOf(job), now) : null;",
            "    return null;",
          ],
        ],
      },
    },
    turnOnKeepsSlot: {
      in: "offAndOn",
      breaks: "noCatchUpAfterOn",
      edits: {
        "server/cronjob-manager.ts": [
          [
            "(next.enabled && !prev.enabled)",
            "(next.enabled && !prev.enabled && prev.limitWaitUntil !== undefined)",
          ],
        ],
      },
    },
    startsAfterEnd: {
      in: "memberSession",
      breaks: "makerLimitsAtStart",
      edits: {
        "server/cronjob-manager.ts": [
          [
            `      owns(owner) &&
      !isStopping() &&`,
            "      !isStopping() &&",
          ],
        ],
      },
    },
  },
  reached: {
    skipped: {
      in: "wait",
      when: 'rows().some((row) => row.status === "skipped")',
    },
    wentOn: { in: "crash", when: "!(wentOn.length === 0)" },
    cutTwice: { in: "crash", when: "seen.cutTwice" },
    told: { in: "crash", when: "!(told.length === 0)" },
    catchUp: { in: "crash", when: "seen.caught" },
    waitOver: { in: "wait", when: "seen.waitOver" },
    lateRefusedSession: { in: "memberSession", when: "seen.lateRefused" },
    lateRefusedTarget: { in: "target", when: "seen.lateRefused" },
    onThenRan: {
      in: "offAndOn",
      when: "turnedOnLate && scheduled().some((row) => row.slotAt / STEP > turnedOnAt)",
    },
  },
} satisfies Cases;
