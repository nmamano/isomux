import type { Cases } from "../cases.ts";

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
    "server/discord/gateway.ts",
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
      WITHDRAWS: false,
      AGENT_CHANGES: "kill move chat",
      "type ThePlace": "c1",
      "type TheChange": '="a2" | "a1" | "p1"',
      "type TheDraft": 0,
    },
    catchUp: {
      ...NO_CHANGES,
      MAX_IN: 2,
      MAX_REPLIES: 0,
      MAX_STEPS: 0,
      DROPS: 1,
      "type ThePlace": "c1",
      "type TheDraft": 0,
    },
    direct: {
      MAX_STEPS: 3,
      WITHDRAWS: false,
      AGENT_CHANGES: "kill chat",
      "type TheAgent": "a1",
      "type ThePlace": "c1",
      "type TheChange": '="bot" | "read" | "ask" | "p1"',
      "type TheDraft": 0,
    },
    drafts: {
      ...NO_CHANGES,
      MAX_STEPS: 0,
      WITHDRAWS: true,
      "type TheKind":
        '="send" | "dontSend" | "dismiss" | "postpone" | "rewrite" | "words"',
      "type ThePlace": "c1",
      "type TheTakes": "=true | false",
      "type TheDraft": 0,
    },
    changes: {
      WITHDRAWS: false,
      AGENT_CHANGES: "kill move chat",
      SHADOWS: true,
      "type TheKind": "send",
      "type TheOutcome": "ok",
      "type ThePlace": "c1",
      "type TheChange": '="a2" | "a1" | "bot" | "read" | "p1"',
      "type TheDraft": 0,
    },
    thread: {
      MAX_STEPS: 1,
      WITHDRAWS: false,
      AGENT_CHANGES: "chat",
      IN_FLIGHT: true,
      RESTARTS: 1,
      SHADOWS: true,
      "type TheAgent": "a1",
      "type TheKind": "send",
      "type TheOutcome": "ok",
      "type ThePlace": "t1",
      "type TheChange": "read",
      "type TheDraft": 0,
    },
    told: {
      MAX_STEPS: 1,
      SHADOWS: true,
      "type TheAgent": "a1",
      "type ThePlace": "c1",
      "type TheChange": "read",
      "type TheDraft": 0,
    },
    race: {
      MAX_STEPS: 1,
      IN_FLIGHT: true,
      RESTARTS: 1,
      "type TheAgent": "a1",
      "type ThePlace": "c1",
      "type TheChange": "read",
      "type TheDraft": 0,
    },
    nonce: {
      ...NO_CHANGES,
      MAX_STEPS: 0,
      IN_FLIGHT: true,
      RESTARTS: 1,
      NONCE_ENDS: 1,
      "type ThePlace": "c1",
      "type TheTakes": "=true | false",
      "type TheDraft": 0,
    },
    tell: {
      ...NO_CHANGES,
      MAX_STEPS: 0,
      MAX_TRIES: 3,
      RESTARTS: 1,
      FAILED_WRITES: 1,
      NONCE_ENDS: 1,
      "type TheKind": "send",
      "type TheOutcome": '="ok" | "okNotNoted"',
      "type ThePlace": "c1",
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
      "type ThePlace": "c1",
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
      "type ThePlace": "c1",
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
      "type ThePlace": "c1",
      "type TheDraft": 0,
    },
  },
  bugs: {
    // A Send before the server's channels came: the route seems to be gone, and the draft closes.
    refusedEarly: {
      in: "tell",
      breaks: "refusedForCause",
      edits: {
        "server/discord/replies.ts": [
          [
            "return view?.awaiting(route.guildId) ? null : view;",
            "return view;",
          ],
        ],
      },
    },
    // The catch-up starts at "ready", when no channel is known yet.
    missedLost: {
      in: "catchUp",
      breaks: "missedIsRead",
      edits: {
        model: [
          [
            `      onReady: (id: string, bot: string) => inbound.onReady(id, bot),
      onGuild: (id: string, bot: string, guild: string) =>
        void inbound.onGuild(id, bot, guild),`,
            '      onReady: (id: string, bot: string) => {\n        inbound.onReady(id, bot);\n        void inbound.onGuild(id, bot, "12");\n      },\n      onGuild: () => {},',
          ],
        ],
      },
    },
    // A Send went out, the disk write after it failed, and Discord forgot its nonce.
    sentForgotten: {
      in: "tell",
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
        "server/discord/inbound.ts": [
          [
            "const text = buildDiscordBlock({",
            "const text = lines[0].line.text + buildDiscordBlock({",
          ],
        ],
      },
    },
    // Another route took the channel since the draft was made.
    noCoverCheck: {
      in: "changes",
      breaks: "sendOnLiveRoute",
      edits: {
        "server/discord/replies.ts": [
          [
            "    deps.routes.forPlace(userId, { ...place, botId: route.botId })?.id !==\n    route.id",
            "    place === null",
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
            "  const discord = createDiscordReplies({\n    routes,",
            '  const discord = createDiscordReplies({\n    routes: { ...routes, get: (user: string, id: string) => ({ ...routes.get(user, id), replyMode: "bot" }) },',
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
            'reason: outcome === "failed" ? "failed" : "unknown"',
            'reason: "failed"',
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
            `    isOk
      ? { ok: true, id: "1" }`,
            `    isOk || outcome === "failed"
      ? { ok: true, id: "1" }`,
          ],
        ],
      },
    },
    cursorLost: {
      in: "catchUp",
      breaks: "takenOnce",
      edits: {
        model: [['writeCursors("", id, bot, cursors)', "void cursors"]],
      },
    },
  },
  reached: {
    catchUp: {
      in: "catchUp",
      when: "posted.some((one) => one.missed && taken.includes(one.name))",
    },
    threadSent: { in: "thread", when: 'Object.values(told).includes("Sent")' },
    lookupThenRefused: {
      in: "thread",
      when: 'Object.values(told).includes("Not sent") && seen.refused && restarts === 1 && steps === 1',
    },
    maybe: {
      in: "drafts",
      when: 'Object.values(told).includes("May have gone out")',
    },
    ringAgain: { in: "tell", when: "seen.again && restarts === 1" },
    restored: { in: "members", when: 'phase === "live" && steps === 4' },
  },
} satisfies Cases;
