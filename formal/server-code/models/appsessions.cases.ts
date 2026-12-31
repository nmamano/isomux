import type { Cases } from "../cases.ts";

export default {
  uses: ["apps"],
  byHand: [
    "server/isomux-office.ts",
    "server/office-agents-routes.ts",
    "server/office-users-routes.ts",
    "server/routes/handlers/apps.ts",
  ],
  clean: {
    socket: {
      MAX_STEPS: 8,
      WHO: "vera",
      CHANGES: "signOut kill revive room grant remove",
    },
    expire: {
      MAX_STEPS: 7,
      WHO: "vera",
      HTTP: true,
      CHANGES: "signOut",
      EXPIRES: true,
    },
    stream: { MAX_STEPS: 8, WHO: "vera", HTTP: true, SOCKETS: false },
    two: { MAX_CODES: 2, CHANGES: "signOut remove" },
    delete: {
      MAX_STEPS: 7,
      WHO: "vera",
      HTTP: true,
      CHANGES: "",
      DELETES: true,
    },
    restart: {
      MAX_STEPS: 7,
      WHO: "vera",
      HTTP: true,
      SOCKETS: false,
      CHANGES: "remove signOut",
      DELETES: true,
      RESTARTS: 1,
    },
  },
  bugs: {
    // Both barriers against another registration with the same label: the check of a session, and the load of app-sessions.json.
    noCreatedAt: {
      in: "restart",
      breaks: "sessionOnlyThatApp",
      edits: {
        "server/app-auth.ts": [
          ["    row.appCreatedAt !== ctx.createdAt\n", "    false\n"],
          ["    row.appCreatedAt === app.createdAt\n", "    true\n"],
        ],
      },
    },
    noPurge: {
      in: "delete",
      breaks: "deleteEnds",
      edits: {
        model: [
          [
            `  invalidateAppRegistration(
    record.hostLabel,
    appRegistrationGeneration(record),
  );`,
            "",
          ],
        ],
      },
    },
    noRetire: {
      in: "delete",
      breaks: "deleteEnds",
      edits: { model: [["  retireAppRegistration(record);\n", ""]] },
    },
    noRecheckOnKill: {
      in: "socket",
      breaks: "relayOnlyWithAccess",
      edits: { "part:app-access": [["recheckOpenAppConnections();", ""]] },
    },
    // An access that goes while the socket connects to the app.
    lostInDial: {
      in: "socket",
      breaks: "relayOnlyWithAccess",
      edits: { "server/app-ws-relay.ts": [["  relay.recheck();\n", ""]] },
    },
    // An access that goes while an HTTP answer is open.
    lostInStream: {
      in: "stream",
      breaks: "relayOnlyWithAccess",
      edits: {
        "server/app-proxy.ts": [
          ["access ? watchAppAccess(recheckAccess) : null", "null"],
        ],
      },
    },
    noLiveCheck: {
      in: "socket",
      breaks: "sessionRowsLive",
      edits: {
        "server/app-auth.ts": [
          [
            "const office = revalidateByHash(record.officeSessionHash);",
            "const office = revalidateByHash(record.officeSessionHash) ?? { userId: ctx.app.userId!, absoluteExpiresAt: 1e12 };",
          ],
        ],
      },
    },
    noEvictRecheck: {
      in: "socket",
      breaks: "removedEnds",
      edits: {
        model: [
          [
            "      void evictSessionsForUserId(users.vera.id).then(() => {\n        access.announceAppAudienceChanges(new Map());\n        rechecked();\n      });\n",
            "",
          ],
        ],
      },
    },
  },
  reached: {
    frame: { in: "socket", when: "seen.frame" },
    streamCut: {
      in: "stream",
      when: 'answers.some((one) => one.stream.state === "cut")',
    },
    recheckCloses: { in: "expire", when: "seen.closed" },
    rolledBack: {
      in: "restart",
      when: 'seen.rolledBack && cookies.length > 0 && isSessionHashLive(hashOf("vera"))',
    },
    againOpen: { in: "delete", when: "seen.reopened && app() !== null" },
    relayAfterBoot: {
      in: "restart",
      when: "restarts === 1 && seen.relay && requests.length > 0 && !seen.rolledBack",
    },
  },
} satisfies Cases;
