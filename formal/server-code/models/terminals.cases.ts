import type { Cases } from "../cases.ts";

export default {
  uses: ["terminal"],
  byHand: ["server/isomux-office.ts", "server/office-users-routes.ts"],
  clean: {
    rooms: { WHO: "olga vera", READERS: "vera b", MAX_FRAMES: 2 },
    members: {
      WHO: "olga mia",
      FRAMES: "open input",
      READERS: "mia a",
      CHANGES: "roles pack",
      MAX_FRAMES: 2,
    },
    removal: {
      WHO: "mia olga",
      FRAMES: "open input",
      READERS: "mia a",
      CHANGES: "roles removal",
      MAX_FRAMES: 2,
    },
    kill: {
      WHO: "mia olga",
      FRAMES: "open input",
      READERS: "a",
      CHANGES: "kill manager",
      MAX_FRAMES: 2,
    },
    session: {
      WHO: "mia",
      FRAMES: "open input",
      READERS: "",
      CHANGES: "session",
      MAX_FRAMES: 2,
    },
    recorded: {
      WHO: "olga mia",
      FRAMES: "open input",
      READERS: "mia b",
      CHANGES: "roles",
      RECORDED: true,
      MAX_FRAMES: 2,
    },
    propose: {
      WHO: "olga vera",
      FRAMES: "open",
      READERS: "",
      PROPOSALS: 1,
      MAX_CHANGES: 1,
      MAX_FRAMES: 2,
    },
  },
  bugs: {
    noReach: {
      in: "rooms",
      breaks: "replayOnlyAllowed",
      edits: {
        "server/terminal-access.ts": [
          [
            "  return agentReachRefusal(identity, agentId, deps.guard) === null;",
            "  return true;",
          ],
        ],
      },
    },
    readWithoutPack: {
      in: "members",
      breaks: "termReadOnlyAllowed",
      edits: {
        "server/identity/member-pack.ts": [
          [
            "  if (!member) return identity;\n",
            "  if (!member || member) return identity;\n",
          ],
        ],
      },
    },
    recordingForAll: {
      in: "recorded",
      breaks: "recordingOnlyAuditReaders",
      edits: {
        "server/routes/table/office.ts": [
          [
            `message: "No such terminal recording." },
      },
    },
    auth: cap("audit:read", "auditOwner"),`,
            `message: "No such terminal recording." },
      },
    },
    auth: cap("audit:read", "operationalAuthenticated"),`,
          ],
        ],
      },
    },
    recordedNotTold: {
      in: "recorded",
      breaks: "recordedNotice",
      edits: {
        "part:terminal": [
          [
            "          ...(event.recorded ? { recorded: true as const } : {}),\n",
            "",
          ],
        ],
      },
    },
    proposalWithControlKey: {
      in: "propose",
      breaks: "proposalOwnPty",
      edits: {
        "server/affordance-checks.ts": [
          ["  if (TERMINAL_CONTROL_BYTES.test(command))\n", "  if (false)\n"],
        ],
      },
    },
    sessionNotReadAgain: {
      in: "session",
      breaks: "termInputOnlyAllowed",
      edits: {
        model: [
          ['  if (sessions[name] === "live") return true;', "  return true;"],
        ],
      },
    },
    revokeKeepsSocket: {
      in: "session",
      breaks: "termOutputOnlyRoom",
      edits: {
        model: [
          [
            '  sessions = { ...sessions, [name]: "none" };\n  drop(name);\n};',
            '  sessions = { ...sessions, [name]: "none" };\n};',
          ],
        ],
      },
    },
    removeKeepsSession: {
      in: "removal",
      breaks: "removedNoTerminal",
      edits: {
        model: [
          [
            '    deleteUserById(mia.id);\n    endSession("mia");',
            "    deleteUserById(mia.id);",
          ],
        ],
      },
    },
    killKeepsPty: {
      in: "kill",
      breaks: "termOnManagerHost",
      edits: { model: [['    killTerminal("a");\n', ""]] },
    },
  },
  reached: {
    readWithPack: { in: "members", when: "seen.readWithPack" },
    outputAfterExpiry: { in: "session", when: "seen.outputExpired" },
    managerChangeKeeps: {
      in: "removal",
      when: 'agents.get("a")?.info.userId === idOf.olga && agents.get("a").ptySidecar !== null',
    },
    proposalTyped: {
      in: "propose",
      when: 'sidecars.some((one) => one.typed.some((data) => data.includes("ls")))',
    },
  },
} satisfies Cases;
