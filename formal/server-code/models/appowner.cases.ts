import type { Cases } from "../cases.ts";

export default {
  uses: ["appoffice"],
  byHand: ["server/isomux-office.ts"],
  clean: {
    remove: {
      MAX_STEPS: 7,
      REMOVES: "max",
      MOVES: "",
      CHANGES: "kill start stop",
    },
    move: { MAX_STEPS: 7, TROUBLES: "none", MOVES: "vera olga" },
    register: {
      MAX_STEPS: 7,
      REMOVES: "max",
      TROUBLES: "none",
      MOVES: "",
      REGISTERS: "human agent",
      CHANGES: "deleteApp stop start",
    },
    pack: {
      START: "human",
      REMOVES: "",
      TROUBLES: "none",
      MOVES: "",
      PACKS: "none work read",
      REGISTERS: "human",
      FOLDER_WAIT: true,
      CHANGES: "start stop deleteApp",
      RESTARTS: 1,
    },
    crash: { REMOVES: "max", MOVES: "", CHANGES: "kill start", RESTARTS: 1 },
  },
  bugs: {
    noPassApps: {
      in: "remove",
      breaks: "removedOwnsNothing",
      edits: {
        "part:member-removal": [
          ["passed.apps = passMemberAppsToHeir(target.id, heir);", ""],
        ],
      },
    },
    // An app whose pass to the heir failed runs on for a member with no record.
    noBackstop: {
      in: "remove",
      breaks: "removedEnds",
      edits: {
        "part:member-removal": [
          [
            "if (!refusal) stopAppsThatMayNotRun((app) => app.userId === target.id);",
            "",
          ],
        ],
      },
    },
    // An app that is registered while the removal of its owner runs.
    registerInRemoval: {
      in: "register",
      breaks: "removedOwnsNothing",
      edits: {
        "server/app-registry.ts": [
          ["      assertMemberOpen(input.userId);\n", ""],
        ],
      },
    },
    // An agent goes to a member, and that member is removed before the agent's apps follow.
    moveToRemoved: {
      in: "move",
      breaks: "removedOwnsNothing",
      edits: {
        "server/app-registry.ts": [
          [
            "      if (patch.owner) assertMemberOpen(patch.owner.userId);\n",
            "",
          ],
        ],
      },
    },
    // A pack without apps comes while a register waits for its folder checks.
    installUnchecked: {
      in: "pack",
      breaks: "onlyWhoMayRun",
      edits: {
        "server/app-supervisor-router.ts": [
          [
            "    if (!refusal) return supervisorFor(",
            "    return supervisorFor(",
          ],
        ],
      },
    },
    noPackStop: {
      in: "pack",
      breaks: "onlyWhoMayRun",
      edits: {
        model: [
          [
            '    stopAppsThatMayNotRun((one) => one.userId === idOf("max"));\n',
            "",
          ],
        ],
      },
    },
  },
  reached: {
    passThrew: {
      in: "remove",
      when: 'seen.threw && gone(idOf("max")) && app()?.userId === idOf("max")',
    },
    heirStarts: {
      in: "remove",
      when: 'gone(idOf("max")) && app()?.userId === "00000001" && systemd.process !== "none"',
    },
    startRefused: {
      in: "remove",
      when: 'seen.startRefused && gone(idOf("max"))',
    },
    registerRefused: { in: "register", when: "seen.registerRefused" },
    bootAfterPass: {
      in: "crash",
      when: 'restarts === 1 && removing.length === 0 && app()?.userId === "00000001" && !gone(idOf("max"))',
    },
  },
} satisfies Cases;
