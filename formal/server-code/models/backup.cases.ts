import type { Cases } from "../cases.ts";

export default {
  uses: ["backup", "secrets"],
  byHand: ["server/office-users-routes.ts"],
  clean: {
    credsA: { KINDS: "session link apiToken secret" },
    credsB: { KINDS: "browser computer appSession session" },
    email: { KINDS: "apiToken secret email" },
    memory: { KINDS: "agentToken code session" },
    member: { KINDS: "session apiToken secret", MEMBER: true },
    memberEmail: { KINDS: "secret email", MEMBER: true },
    agent: { KINDS: "agentToken", AGENT: true },
    lock: {
      KINDS: "session computer appSession",
      LOCK: true,
      ROOT_INSTALL: true,
    },
    lockState: { KINDS: "session computer appSession", LOCK: true },
  },
  bugs: {
    backupSecrets: {
      in: "credsA",
      breaks: "noSecretValueAfterRestore",
      edits: {
        "server/backup-exclusions.ts": [
          [
            `  {
    id: "secret-store",
    archivePatterns: (root) => rootedDirectory(root, "secrets"),
  },
`,
            "",
          ],
        ],
      },
    },
    deleteKeepsTokens: {
      in: "member",
      breaks: "deletedMemberStaysOut",
      edits: {
        model: [
          [
            `    for (const kind of KINDS.split(" ") as Kind[]) stop(kind);
    const`,
            `    for (const kind of KINDS.split(" ") as Kind[]) if (kind !== "apiToken") stop(kind);
    const`,
          ],
        ],
      },
    },
    archiveKeepsValues: {
      in: "member",
      breaks: "noSecretValueAfterRestore",
      edits: {
        model: [
          [
            `{
      secrets: secrets.exportShapes(USER, []),
      mcpServers: [],
    }`,
            '{ secrets: isLive("secret") ? [{ name: "KEEP" }] : [], mcpServers: [] } as never',
          ],
          [
            `    secrets.importShapes(USER, readArchivedConnections(USER).secrets);
`,
            `    if (readArchivedConnections(USER).secrets.length)
      secrets.create({ kind: "user", userId: USER }, { name: "KEY", value: "value-u1", hosts: ["api.x"], form: { kind: "authorization" } });
`,
          ],
        ],
      },
    },
    rootMarkerInRoot: {
      in: "lock",
      breaks: "lockSurvivesRestore",
      edits: {
        model: [
          [
            'const ROOT_MARKER = "/etc/isomux/lockdown";',
            'const ROOT_MARKER = at("LOCKDOWN");',
          ],
        ],
      },
    },
    isolationNotRead: {
      in: "agent",
      breaks: "noWiderAgent",
      edits: {
        model: [
          [
            `const runsAs = () =>
  !isIsolated() ?`,
            `const runsAs = () =>
  restored || !isIsolated() ?`,
          ],
        ],
      },
    },
    computerNotLocked: {
      in: "lock",
      breaks: "lockEndsAll",
      edits: {
        "server/lockdown.ts": [
          [
            `  "computers.json",
`,
            "",
          ],
        ],
      },
    },
    noRestoredBoot: {
      in: "credsA",
      breaks: "noRevivedCredential",
      edits: {
        model: [
          [
            `  endSignInsOfRestoredCopy(STATE_ROOT, now());
`,
            "",
          ],
        ],
      },
    },
    noRestoredBootLock: {
      in: "lock",
      breaks: "lockEndsAll",
      edits: {
        model: [
          [
            `  endSignInsOfRestoredCopy(STATE_ROOT, now());
`,
            "",
          ],
        ],
      },
    },
    gapEmailRollback: {
      in: "email",
      breaks: "noRevivedCredential",
      edits: {
        model: [
          [
            'const SEE_GAPS: string = "";',
            'const SEE_GAPS: string = "emailRollback";',
          ],
        ],
      },
    },
    gapMemberRollback: {
      in: "member",
      breaks: "deletedMemberStaysOut",
      edits: {
        model: [
          [
            'const SEE_GAPS: string = "";',
            'const SEE_GAPS: string = "memberRollback";',
          ],
        ],
      },
    },
    gapLevelRollback: {
      in: "agent",
      breaks: "noWiderAgent",
      edits: {
        model: [
          [
            'const SEE_GAPS: string = "";',
            'const SEE_GAPS: string = "levelRollback";',
          ],
        ],
      },
    },
    gapKillRollback: {
      in: "agent",
      breaks: "noWiderAgent",
      edits: {
        model: [
          [
            'const SEE_GAPS: string = "";',
            'const SEE_GAPS: string = "killRollback";',
          ],
        ],
      },
    },
    gapRoleRollback: {
      in: "agent",
      breaks: "noWiderAgent",
      edits: {
        model: [
          [
            'const SEE_GAPS: string = "";',
            'const SEE_GAPS: string = "roleRollback";',
          ],
        ],
      },
    },
    gapIsolationRollback: {
      in: "agent",
      breaks: "noWiderAgent",
      edits: {
        model: [
          [
            'const SEE_GAPS: string = "";',
            'const SEE_GAPS: string = "isolationRollback";',
          ],
        ],
      },
    },
    gapStateLockRollback: {
      in: "lockState",
      breaks: "lockSurvivesRestore",
      edits: {
        model: [
          [
            'const SEE_GAPS: string = "";',
            'const SEE_GAPS: string = "stateLockRollback";',
          ],
        ],
      },
    },
  },
  reached: {
    revokedThenRestored: {
      in: "email",
      when: "restored && ended.some((kind) => isLive(kind))",
    },
    restoreThenMemberRestore: {
      in: "member",
      when: 'restored && deleted && onPurpose && isActive() && !(at("users.json") in copy!.files)',
    },
    nobodyNewBox: {
      in: "agent",
      when: 'before && runsAs() === "nobody" && osUser === "none"',
    },
    lockedRestore: { in: "lock", when: "!(!before?.locked)" },
    unlocked: { in: "lock", when: "lockedOnce && !isLocked()" },
    restoredBootEnds: {
      in: "credsA",
      when: 'before && (["session", "link", "apiToken"] as Kind[]).some((kind) => copy!.files[at(FILE_OF[kind])] === "live")',
    },
  },
} satisfies Cases;
