import type { Cases } from "../cases.ts";

const STEPS_ONE = {
  MAX_STEPS: 1,
  "type TheAgent": "a1",
  "type TheChange": "read",
  "type TheDraft": 0,
} as const;
const NO_CHANGES = {
  WITHDRAWS: false,
  REMOVES: false,
  AGENT_CHANGES: "",
  UPDATES: false,
  "type TheAgent": "a1",
  "type TheChange": "p1",
} as const;

export default {
  uses: ["messaging"],
  byHand: [
    "server/auth-middleware.ts",
    "server/office-event-fanout.ts",
    "server/office-managers.ts",
    "server/office-users-routes.ts",
    "server/routes/executor.ts",
    "server/routes/table/messaging-apps.ts",
  ],
  clean: {
    inbound: {
      MAX_IN: 2,
      MAX_REPLIES: 0,
      MAX_STEPS: 3,
      WITHDRAWS: false,
      AGENT_CHANGES: "kill move chat",
      "type TheChange": '="a2" | "a1" | "p1"',
      "type TheDraft": 0,
    },
    direct: {
      MAX_STEPS: 3,
      WITHDRAWS: false,
      AGENT_CHANGES: "kill chat",
      "type TheAgent": "a1",
      "type TheChange": '="bot" | "read" | "ask" | "p1"',
      "type TheDraft": 0,
    },
    drafts: {
      ...NO_CHANGES,
      MAX_STEPS: 0,
      WITHDRAWS: true,
      "type TheKind":
        '="send" | "dontSend" | "dismiss" | "postpone" | "rewrite" | "words"',
      "type TheTakes": "=true | false",
      "type TheDraft": 0,
    },
    changes: {
      WITHDRAWS: false,
      AGENT_CHANGES: "kill move chat",
      "type TheKind": "send",
      "type TheOutcome": "ok",
      "type TheChange": '="a2" | "a1" | "bot" | "read" | "p1"',
      "type TheDraft": 0,
    },
    told: STEPS_ONE,
    race: { ...STEPS_ONE, IN_FLIGHT: true, RESTARTS: 1 },
    raceTell: {
      ...NO_CHANGES,
      MAX_STEPS: 0,
      MAX_TRIES: 3,
      RESTARTS: 1,
      FAILED_WRITES: 1,
      "type TheKind": "send",
      "type TheOutcome": '="ok" | "okNotNoted"',
      "type TheTakes": "=true | false",
      "type TheDraft": 0,
    },
    two: {
      ...NO_CHANGES,
      MAX_REPLIES: 2,
      MAX_STEPS: 0,
      "type TheOutcome": '="ok" | "unknownOut"',
    },
    others: {
      WITHDRAWS: false,
      STEP_ASKS: true,
      AGENT_CHANGES: "",
      "type TheAgent": "a1",
      "type TheKind":
        '="send" | "dontSend" | "dismiss" | "postpone" | "rewrite"',
      "type TheOutcome": "ok",
      "type TheWho": '="m" | "owner" | "token" | "agent" | "run" | "app"',
      "type TheChange": '="bot" | "p1"',
      "type TheChanger": '="memberSession" | "memberToken" | "memberStdAgent"',
      "type TheDraft": 0,
    },
    members: {
      ...NO_CHANGES,
      MAX_IN: 1,
      MAX_STEPS: 4,
      MEMBERS: true,
      "type TheOutcome": '="ok" | "unknownOut"',
      "type TheDraft": 0,
    },
    membersOwner: {
      ...NO_CHANGES,
      OWNER: true,
      MAX_IN: 1,
      MAX_STEPS: 4,
      MEMBERS: true,
      "type TheKind": "send",
      "type TheOutcome": "ok",
      "type TheDraft": 0,
    },
    connect: {
      ...NO_CHANGES,
      MAX_IN: 2,
      MAX_REPLIES: 0,
      MAX_STEPS: 1,
      CONNECTS: 1,
      "type TheDraft": 0,
    },
    connectGone: {
      ...NO_CHANGES,
      MAX_IN: 1,
      MAX_REPLIES: 0,
      MAX_STEPS: 4,
      MEMBERS: true,
      CONNECTS: 1,
      "type TheDraft": 0,
    },
  },
  bugs: {
    // A replaced loop writes its position over the one of the new bot.
    oldOffset: {
      in: "connect",
      breaks: "offsetOfOwnBot",
      edits: {
        "server/telegram/transport.ts": [
          [
            'if (updates.length > 0 && phase() !== "retired") {',
            "if (updates.length > 0) {",
          ],
        ],
      },
    },
    // Two loops of one bot hand the same message over.
    takenTwice: {
      in: "connect",
      breaks: "takenOnce",
      edits: {
        "server/telegram/supervisor.ts": [
          [
            "(record.current === member || record.current.bot.id !== bot.id)",
            "true",
          ],
        ],
        "server/telegram/inbound.ts": [
          ["    if (deps.seen.has(key)) {\n", "    if (false) {\n"],
        ],
      },
    },
    // A connect that waited for Telegram ends after the member's removal. Two checks stop it: the member is closed, and their bot was disconnected.
    tokenStays: {
      in: "connectGone",
      breaks: "noTokenOfRemoved",
      edits: {
        "server/telegram/supervisor.ts": [
          [
            "      assertMemberOpen(userId);\n      if (disconnects.get(userId) !== before)\n",
            "      if (false)\n",
          ],
        ],
      },
    },
    // A Send went out, and the disk write after it failed.
    sentForgotten: {
      in: "raceTell",
      breaks: "sendOnce",
      edits: {
        "server/messaging/sent-ids.ts": [
          ["        waiting.set(userId, unsaved);\n", ""],
        ],
      },
    },
    bareText: {
      in: "inbound",
      breaks: "outsideMarked",
      edits: {
        "server/telegram/supervisor.ts": [
          [
            "          route,\n          buildTelegramBlock({",
            "          route,\n          line.text + buildTelegramBlock({",
          ],
        ],
      },
    },
    // The rest are in the model: the office around the server code does not do its part.
    agentNotChecked: {
      in: "inbound",
      breaks: "noSilentRevive",
      edits: { model: [["  routes.checkAgent(agent);\n", ""]] },
    },
    chatStopIgnored: {
      in: "inbound",
      breaks: "onlyRoutedAgent",
      edits: {
        model: [
          [
            "    agent: (id: string) => agentOf(id),\n    isOfficeOwner",
            '    agent: (id: string) => agentOf(id) && { ...agentOf(id), access: "standard" },\n    isOfficeOwner',
          ],
        ],
      },
    },
    chatStopIgnoredSend: {
      in: "changes",
      breaks: "sendOnLiveRoute",
      edits: {
        model: [
          [
            "    agent: (id: string) => agentOf(id),\n    isOfficeOwner",
            '    agent: (id: string) => agentOf(id) && { ...agentOf(id), access: "standard" },\n    isOfficeOwner',
          ],
        ],
      },
    },
    anyAnswerer: {
      in: "others",
      breaks: "onlyMemberAnswers",
      edits: {
        model: [
          [
            `{
    identity: identityOf(who),
    params: { askId: id }`,
            `{
    identity: identityOf("m"),
    params: { askId: id }`,
          ],
        ],
      },
    },
    anyAnswererSend: {
      in: "others",
      breaks: "sendAfterPress",
      edits: {
        model: [
          [
            `{
    identity: identityOf(who),
    params: { askId: id }`,
            `{
    identity: identityOf("m"),
    params: { askId: id }`,
          ],
        ],
      },
    },
    modeIgnored: {
      in: "direct",
      breaks: "directOnlyWhenOff",
      edits: {
        model: [
          [
            "  const telegram = createTelegramReplies({\n    routes,",
            '  const telegram = createTelegramReplies({\n    routes: { ...routes, get: (user: string, id: string) => ({ ...routes.get(user, id), replyMode: "bot" }) },',
          ],
        ],
      },
    },
    noLock: {
      in: "race",
      breaks: "closedSendsNothing",
      edits: {
        model: [
          [
            `const createStore = () =>
  createAskStore({
    persistence: createAskFilePersistence("/asks.json"),
    now: () => 1,
  });`,
            'const createStore = () => ({ ...createAskStore({ persistence: createAskFilePersistence("/asks.json"), now: () => 1 }), answering: () => false });',
          ],
        ],
      },
    },
    updateAnyone: {
      in: "others",
      breaks: "onlyMemberChanges",
      edits: {
        model: [
          ["  if (!mayManage(identity)) return null;", "  void mayManage;"],
        ],
      },
    },
    timeoutIsRefusal: {
      in: "drafts",
      breaks: "agentToldTruth",
      edits: {
        model: [
          [
            'new TelegramApiError(outcome === "failed" ? "server" : "network", "")',
            'new TelegramApiError("bad_request", "")',
          ],
        ],
      },
    },
    failureIsSuccess: {
      in: "drafts",
      breaks: "wentToldTruth",
      edits: {
        model: [
          [
            "  if (isOk) flight.answer(",
            '  if (isOk || outcome === "failed") flight.answer(',
          ],
        ],
      },
    },
  },
  reached: {
    // The agent may take messages again, and its route stays off until the member changes it.
    staysDead: { in: "inbound", when: "seen.staysDead" },
    maybe: {
      in: "drafts",
      when: 'Object.values(told).includes("May have gone out")',
    },
    ringAgain: { in: "raceTell", when: "seen.again && restarts === 1" },
    refusedMoved: {
      in: "changes",
      when: 'Object.values(told).includes("Not sent") && seen.refused && live()?.agentId === "a2"',
    },
    restored: { in: "members", when: 'phase === "live" && steps === 4' },
    twoLoops: {
      in: "connect",
      when: "connects === 1 && asked.length === 0 && taken.length === 1",
    },
  },
} satisfies Cases;
