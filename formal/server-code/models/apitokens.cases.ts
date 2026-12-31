import type { Cases } from "../cases.ts";

export default {
  uses: ["logs"],
  byHand: ["server/office-users-routes.ts", "server/isomux-office.ts"],
  clean: {
    reach: { ACCESS1: "office", POSTS: 1, OPS: "a1 a2" },
    // An agent at Office and a token with no room limit: it writes only after the token wrote to it.
    relay: {
      FAMILIES: "level",
      KIND1: "full",
      ACCESS1: "office",
      REQUESTS: 1,
      POSTS: 2,
      OPS: "a1",
      POSTERS: "a1",
    },
    pack: {
      FAMILIES: "pack level",
      KIND1: "full",
      KIND2: "talkToAgents",
      OPS: "a1 a2 owner",
    },
    life: {
      FAMILIES: "tokens roles",
      ACCESS1: "office",
      POSTS: 1,
      OPS: "a1 owner drain",
      POSTERS: "a1",
    },
    // A drain or a send waits in the store's lock, while its token expires, or its owner loses the room or gets a pack.
    drainWait: {
      FAMILIES: "tokens",
      REQUESTS: 2,
      POSTS: 0,
      OPS: "a1 drain",
      MAX_STEPS: 1,
    },
    sendWait: {
      FAMILIES: "tokens",
      REQUESTS: 2,
      POSTS: 0,
      OPS: "a1",
      MAX_STEPS: 1,
    },
    sendWaitReach: {
      FAMILIES: "rooms",
      REQUESTS: 2,
      POSTS: 0,
      OPS: "a1",
      MAX_STEPS: 1,
    },
    sendWaitPack: {
      FAMILIES: "pack level",
      KIND1: "full",
      REQUESTS: 2,
      POSTS: 0,
      OPS: "a1",
      MAX_STEPS: 1,
    },
    replies: {
      FAMILIES: "level kill tokens",
      KIND1: "repliesOnly",
      KIND2: "repliesAll",
      OPS: "a1 a2",
      POSTERS: "a1 a2",
      MAX_STEPS: 1,
    },
    inbox: {
      FAMILIES: "tokens",
      ACCESS1: "office",
      OPS: "drain",
      POSTS: 2,
      MAX_STEPS: 1,
    },
    delete: {
      FAMILIES: "delete mint",
      KIND2: "talkToAgents",
      OWNER2: "ana",
      START2: false,
      REQUESTS: 2,
      POSTS: 0,
      OPS: "a1 drain",
    },
    mintLate: {
      FAMILIES: "delete mint",
      KIND2: "talkToAgents",
      OWNER1: "olga",
      OWNER2: "ana",
      START2: false,
      REQUESTS: 2,
      POSTS: 0,
      OPS: "a1",
    },
    writeFail: {
      FAMILIES: "",
      KIND1: "repliesOnly",
      ACCESS1: "standard",
      POSTS: 2,
      OPS: "a1 drain",
      POSTERS: "a1",
      FAILED_WRITES: 1,
      RESTARTS: 1,
    },
  },
  bugs: {
    sentIsToldAsFailed: {
      in: "writeFail",
      breaks: "toldTheTruth",
      edits: {
        "server/api-tokens.ts": [
          [
            `      console.error(
        "Could not log a message that an API token sent:",`,
            `      throw err;
      console.error(
        "Could not log a message that an API token sent:",`,
          ],
        ],
      },
    },
    drainTimeOfCall: {
      in: "drainWait",
      breaks: "noDeadInbox",
      edits: {
        "server/api-tokens.ts": [
          [
            `): Promise<ApiTokenInboxDrainRes | null> {
`,
            `): Promise<ApiTokenInboxDrainRes | null> {
  at ??= Date.now();
`,
          ],
        ],
      },
    },
    mintIgnoresClose: {
      in: "mintLate",
      breaks: "noTokenOfRemoved",
      edits: {
        "server/api-tokens.ts": [["      memberClosed(input.userId) ||\n", ""]],
        // The executor has the same check.
        "server/routes/executor.ts": [
          [
            '  return route.opId !== "sessions.logout" && memberClosed(identity.userId);',
            "  return false;",
          ],
        ],
      },
    },
    heardOnFailedWrite: {
      in: "writeFail",
      breaks: "heardHonest",
      edits: {
        "server/api-tokens.ts": [["      if (heard)\n", "      if (false)\n"]],
      },
    },
    noInboxRoomCheck: {
      in: "reach",
      breaks: "inboxToAddressee",
      edits: {
        model: [
          [
            "getAgent: (id: string) => agents[id as Agent] ?? null,",
            'getAgent: (id: string) => agents[id as Agent] ? { ...agents[id as Agent], roomId: "r1" } : null,',
          ],
        ],
      },
    },
    postBeforeSend: {
      in: "relay",
      breaks: "inboxByStop",
      edits: {
        "server/api-tokens.ts": [
          [
            "wroteToAgent: apiTokenWroteTo(tokenId, agent.id),",
            "wroteToAgent: true,",
          ],
        ],
      },
    },
    tokenReadOnce: {
      in: "life",
      breaks: "noDeadCall",
      edits: {
        model: [
          [
            "{ resolveAgain: () => authenticateAgain(req, false) }",
            "{ resolveAgain: () => identity }",
          ],
        ],
      },
    },
    tokenReadOnceReach: {
      in: "pack",
      breaks: "withinReach",
      edits: {
        model: [
          [
            "{ resolveAgain: () => authenticateAgain(req, false) }",
            "{ resolveAgain: () => identity }",
          ],
        ],
      },
    },
    allTextPlain: {
      in: "pack",
      breaks: "markedText",
      edits: {
        model: [
          [
            `textIsPlain: (identity: any, agentId: string) =>
        textIsPlain(identity, agentId, guardDeps)`,
            "textIsPlain: () => true",
          ],
        ],
      },
    },
    heardFromAll: {
      in: "replies",
      breaks: "repliesOnlyReplies",
      edits: {
        model: [
          [
            "  apiTokenHeardFrom,\n} as never);",
            "  apiTokenHeardFrom: () => true,\n} as never);",
          ],
        ],
      },
    },
    noMemberReach: {
      in: "reach",
      breaks: "inboxWithinReach",
      edits: {
        model: [
          [
            "memberHasRoomAccess: memberReaches",
            "memberHasRoomAccess: () => true",
          ],
        ],
      },
    },
    deleteKeepsTokens: {
      in: "delete",
      breaks: "noRemovedToken",
      edits: {
        model: [
          [
            'void revokeApiTokensOfUser(ana).then(() => (deleting = "closed"));',
            'void Promise.resolve(0).then(() => (deleting = "closed"));',
          ],
          [
            'void revokeApiTokensOfUser(ana).then(() => (deleting = "back"));',
            'void Promise.resolve(0).then(() => (deleting = "back"));',
          ],
        ],
      },
    },
  },
  reached: {
    sendRefusedInLock: { in: "sendWaitReach", when: "seen.refusedInLock" },
    drainDead: { in: "drainWait", when: "seen.drainRefused" },
    replyOfRepliesOnly: { in: "replies", when: "seen.data && sent === 1" },
    limitedAnswer: { in: "relay", when: "seen.limitedAnswer" },
    limitedFirst: { in: "reach", when: "seen.limitedFirst" },
    restored: { in: "delete", when: 'deleting === "restored"' },
    mintAfterRemoval: {
      in: "mintLate",
      when: "seen.mintRefused && sessionEnded && waited.length > 0",
    },
    readAfterRestart: {
      in: "writeFail",
      when: "restarts === 1 && entries === 1 && seen.drain",
    },
  },
} satisfies Cases;
