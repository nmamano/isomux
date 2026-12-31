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
      LATE: false,
      "type TheKind": "send",
      "type TheOutcome": "ok",
      "type TheChange": '="a2" | "a1" | "bot" | "read" | "p1"',
      "type TheDraft": 0,
    },
    told: {
      MAX_STEPS: 1,
      UPDATES: false,
      "type TheAgent": "a1",
      "type TheChange": "p1",
      "type TheDraft": 0,
    },
    race: {
      MAX_STEPS: 1,
      IN_FLIGHT: true,
      RESTARTS: 1,
      UPDATES: false,
      "type TheAgent": "a1",
      "type TheChange": "p1",
      "type TheDraft": 0,
    },
    cut: {
      ...NO_CHANGES,
      MAX_STEPS: 0,
      IN_FLIGHT: true,
      BRIDGE_CUTS: 1,
      FAILED_WRITES: 1,
      "type TheOutcome": '="ok" | "failed" | "okNotNoted"',
      "type TheTakes": "=true | false",
      "type TheDraft": 0,
    },
    tell: {
      ...NO_CHANGES,
      MAX_STEPS: 0,
      MAX_TRIES: 3,
      RESTARTS: 1,
      FAILED_WRITES: 1,
      LATE: false,
      "type TheKind": "send",
      "type TheOutcome": '="ok" | "okNotNoted"',
      "type TheTakes": "=true | false",
      "type TheDraft": 0,
    },
    two: {
      ...NO_CHANGES,
      MAX_REPLIES: 2,
      MAX_STEPS: 0,
      "type TheOutcome": "ok",
    },
    others: {
      WITHDRAWS: false,
      STEP_ASKS: true,
      AGENT_CHANGES: "",
      LATE: false,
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
      "type TheOutcome": "ok",
      "type TheDraft": 0,
    },
    membersOwner: {
      ...NO_CHANGES,
      OWNER: true,
      MAX_IN: 1,
      MAX_STEPS: 4,
      MEMBERS: true,
      LATE: false,
      "type TheKind": "send",
      "type TheOutcome": "ok",
      "type TheDraft": 0,
    },
  },
  bugs: {
    // A Send went out, and the disk write after it failed. The bridge remembers its sends too, until it ends.
    sentForgotten: {
      in: "cut",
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
        "server/whatsapp/inbound.ts": [
          [
            "const text = buildWhatsAppBlock({",
            "const text = lines[0].text + buildWhatsAppBlock({",
          ],
        ],
      },
    },
    noFlushCheck: {
      in: "inbound",
      breaks: "onlyRoutedAgent",
      edits: {
        "server/whatsapp/inbound.ts": [
          [
            "const problem = deps.check(p.userId, route);",
            "const problem = null;",
          ],
        ],
        model: [["  routes.checkAgent(agent);\n", ""]],
      },
    },
    // The office marks a draft before its Send leaves, and no agent withdraws a draft that is on its way.
    noEarlyMark: {
      in: "race",
      breaks: "agentToldTruth",
      edits: {
        "server/routes/handlers/asks-answer.ts": [
          [
            "store.markSendUnknown(entry.id, tryId);\n          markedNow = !markedBefore;",
            "markedNow = !markedBefore;",
          ],
        ],
      },
    },
    noLock: {
      in: "race",
      breaks: "closedSendsNothing",
      edits: {
        "server/routes/handlers/asks-context.ts": [
          ["has: (id: string) => store.answering(id),", "has: () => false,"],
        ],
      },
    },
    // The rest are in the model: the office around the server code does not do its part.
    agentNotChecked: {
      in: "inbound",
      breaks: "noSilentRevive",
      edits: { model: [["  routes.checkAgent(agent);\n", ""]] },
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
            "  const whatsapp = createWhatsAppReplies({\n    routes,",
            "  const whatsapp = createWhatsAppReplies({\n    routes: { ...routes, get: (user: string, id: string) => ({ ...routes.get(user, id), sendDirect: true }) },",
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
    failureIsSuccess: {
      in: "drafts",
      breaks: "wentToldTruth",
      edits: {
        model: [
          [
            '  if (outcome === "failed") flight.refuse(new Error("refused"));\n  else flight.answer(',
            "  flight.answer(",
          ],
        ],
      },
    },
    logNotMarked: {
      in: "inbound",
      breaks: "takenOnce",
      edits: {
        model: [
          [
            '    paused: () => false,\n    chatLog: (id: string, chat: string) => openChatLog("", id, chat),',
            '    paused: () => false,\n    chatLog: (id: string, chat: string) => ({ ...openChatLog("", id, chat), mark: () => {} }),',
          ],
        ],
      },
    },
  },
  reached: {
    maybe: {
      in: "drafts",
      when: 'Object.values(told).includes("May have gone out")',
    },
    outLate: { in: "drafts", when: "seen.outLate" },
    ringAgain: { in: "tell", when: "seen.again && restarts === 1" },
    refusedMoved: {
      in: "changes",
      when: 'Object.values(told).includes("Not sent") && seen.refused && live()?.agentId === "a2"',
    },
    restored: { in: "members", when: 'phase === "live" && steps === 4' },
    bridgeCut: {
      in: "cut",
      when: 'bridgeCuts === 1 && excused.length === 1 && Object.values(told).includes("Sent")',
    },
  },
} satisfies Cases;
