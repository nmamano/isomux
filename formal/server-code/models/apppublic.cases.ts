import type { Cases } from "../cases.ts";

export default {
  uses: ["appoffice"],
  byHand: ["server/routes/executor.ts"],
  clean: {
    publish: { MAX_STEPS: 8, CHANGES: "stop signOut" },
    owner: { MAX_STEPS: 8, CHANGES: "demote pack remove start" },
    open: {
      MAX_STEPS: 6,
      PUBLIC: true,
      STRANGERS: "http socket",
      FAILED_WRITES: 1,
      CHANGES: "stop start demote",
    },
    off: {
      MAX_STEPS: 6,
      PUBLIC: true,
      FAILED_WRITES: 1,
      RESTARTS: 1,
      CHANGES: "stop",
    },
    boot: {
      MAX_STEPS: 6,
      PUBLIC: true,
      STRANGERS: "",
      RESTARTS: 2,
      OLDER: true,
      CHANGES: "demote pack",
      CALLS: true,
    },
  },
  bugs: {
    // An off comes while a publish waits.
    noOffCheck: {
      in: "publish",
      breaks: "strangerOnlyPublic",
      edits: {
        "server/app-public.ts": [
          [
            "if ((offs.get(key) ?? 0) !== offsBefore) {",
            "if ((offs.get(key) ?? 0) < offsBefore) {",
          ],
        ],
      },
    },
    // An off cuts no open socket, and the recheck of the socket does not see that the door is closed.
    noDoorRecheck: {
      in: "open",
      breaks: "strangersRechecked",
      edits: {
        "server/app-public.ts": [["    deps.closeStrangers(app);\n", ""]],
        model: [
          [
            "  door: (record: any) => publicApps.door(record),",
            '  door: (record: any) => (openSockets().length > 0 ? "open" : publicApps.door(record)),',
          ],
        ],
      },
    },
    // Each of the three barriers against a token of an app in a sandbox.
    noIsoCheck: {
      in: "boot",
      breaks: "sandboxNoCalls",
      edits: {
        "server/app-tokens.ts": [["  if (isIsolated(app)) return null;\n", ""]],
        "server/app-isolation.ts": [
          ["      if (!isolated) return;\n", "      return;\n"],
        ],
        "server/app-token-reconcile.ts": [
          [
            "    if (isIsolated(app)) {\n      try {",
            "    if (isIsolated(app)) {\n      continue;\n      try {",
          ],
        ],
      },
    },
    // The boot starts an app in its sandbox again although its owner may not run apps.
    bootStarts: {
      in: "boot",
      breaks: "onlyWhoMayRun",
      edits: {
        "server/app-isolation.ts": [
          ["if (wanted && deps.mayRun(app))", "if (wanted)"],
        ],
        "server/app-supervisor-router.ts": [
          ["    if (refusal) throw refusal;\n", ""],
        ],
      },
    },
    // The switch starts the app of a member who was removed in the meantime.
    noStartCheck: {
      in: "owner",
      breaks: "removedOwnerStopped",
      edits: {
        "server/app-isolation.ts": [["    deps.refuseStart(name);\n", ""]],
        "server/app-supervisor-router.ts": [
          ["    if (refusal) throw refusal;\n", ""],
        ],
      },
    },
    noPublishRecheck: {
      in: "publish",
      breaks: "publishByOwner",
      edits: {
        model: [
          [
            `signedIn[by] && getUserById(id)?.role === "owner"
          ? { identity`,
            "true ? { identity",
          ],
        ],
      },
    },
    // This server comes back after an older one without its boot passes.
    noBootPass: {
      in: "boot",
      breaks: "unitFitsRecord",
      edits: { model: [["plain: true };\n    boot();\n", "plain: true };\n"]] },
    },
  },
  reached: {
    strangerFrame: { in: "open", when: "seen.frame" },
    stoppedByOff: { in: "publish", when: 'seen.refused === "made_private"' },
    startRefused: {
      in: "owner",
      when: 'seen.refused === "sandbox_failed" && !runs() && app()?.isolated !== true && !mayRun(app()!.userId)',
    },
    offForgotten: { in: "off", when: "seen.offForgotten" },
    switchKept: {
      in: "owner",
      when: 'seen.switchKept && app()?.userId === idOf("max") && publishing === null',
    },
    plainUnit: { in: "boot", when: "seen.plain" },
  },
} satisfies Cases;
