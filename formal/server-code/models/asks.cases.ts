import type { Cases } from "../cases.ts";

export default {
  byHand: [
    "server/isomux-office.ts",
    "server/office-session-projection.ts",
    "server/routes/table/asks.ts",
  ],
  clean: {
    race: { PEOPLE: "mgr", MAX_TAPS: 1 },
    taps: { PEOPLE: "mgr", KINDS: "reply dismiss replyAuto", MAX_EDITS: 0 },
    tapsAndEdit: { PEOPLE: "mgr", KINDS: "reply" },
    member: {
      PEOPLE: "mgr",
      KINDS: "reply dismiss postpone rewrite replyAuto",
      QUIET: true,
      MAX_TAPS: 1,
      OFFICE_CHANGES: true,
    },
    memberTwoTaps: {
      PEOPLE: "mgr",
      KINDS: "reply dismiss postpone rewrite replyAuto",
      QUIET: true,
      MAX_EDITS: 0,
      TAKE_BACK: false,
      OFFICE_CHANGES: true,
    },
    several: {
      NAMED: "mgr mem",
      PEOPLE: "mgr mem",
      KINDS: "reply",
      QUIET: true,
      TAKE_BACK: false,
    },
    severalOffice: {
      NAMED: "mgr mem",
      PEOPLE: "mgr mem",
      KINDS: "reply",
      QUIET: true,
      MAX_EDITS: 0,
      TAKE_BACK: false,
      OFFICE_CHANGES: true,
    },
    room: {
      ROOM_ASK: true,
      NAMED: "",
      HIDES: "own",
      PEOPLE: "mem own",
      KINDS: "reply postpone",
      QUIET: true,
      MAX_EDITS: 0,
      TAKE_BACK: false,
      OFFICE_CHANGES: true,
    },
    owner: {
      PEOPLE: "own mem",
      KINDS: "reply",
      QUIET: true,
      MAX_EDITS: 0,
      TAKE_BACK: false,
      OFFICE_CHANGES: true,
    },
    stop: {
      PEOPLE: "mgr",
      KINDS: "reply",
      QUIET: true,
      MAX_EDITS: 0,
      STOPS: 1,
    },
    writeFail: {
      PEOPLE: "mgr",
      KINDS: "reply",
      QUIET: true,
      MAX_EDITS: 0,
      TAKE_BACK: false,
      STOPS: 1,
      FAILED_WRITES: 1,
    },
  },
  bugs: {
    agentAnswers: {
      in: "race",
      breaks: "onlyNamed",
      edits: {
        model: [
          [
            `  if (
    !entry ||
    taps === MAX_TAPS ||
    !guardAllows("memberScope", identity as never, { id: AGENT }, undefined, {
      isOfficeOwnerUserId: (id: string) => owners.includes(id),
    } as never)
  )
    return;`,
            `  void identity;
  if (!entry || taps === MAX_TAPS) return;`,
          ],
        ],
      },
    },
    noReachCheck: {
      in: "severalOffice",
      breaks: "onlyNamed",
      edits: {
        "server/ask-audience.ts": [
          [
            `  const agentId = askAgentId(entry);
  const secret = entry.secret;`,
            `  deps = { ...deps, canSeeRoom: () => true };
  const agentId = askAgentId(entry);
  const secret = entry.secret;`,
          ],
        ],
      },
    },
    noBusy: {
      in: "several",
      breaks: "answerOnce",
      edits: {
        "server/routes/handlers/asks-answer.ts": [
          [
            `    if (delivering.has(entry.id))
      return refuse(`,
            `    if (delivering.has(entry.id) && entry.id === "")
      return refuse(`,
          ],
        ],
      },
    },
    editAtRuleStage: {
      in: "member",
      breaks: "ruleOnAnswered",
      edits: {
        "server/routes/handlers/asks-write.ts": [
          [
            `      atRuleStage(prev) &&
      Object.entries(body).some(`,
            `      atRuleStage(prev) && prev.prompt === "" &&
      Object.entries(body).some(`,
          ],
        ],
      },
    },
    noAnswerVersion: {
      in: "race",
      breaks: "noStaleQuote",
      edits: {
        "server/routes/handlers/asks-answer.ts": [
          [
            `    if (body.updatedAt !== undefined && body.updatedAt !== entry.updatedAt)
      return refuse(`,
            `    if (body.updatedAt !== undefined && body.updatedAt === -1)
      return refuse(`,
          ],
        ],
      },
    },
    deleteInFlight: {
      in: "race",
      breaks: "deletedTakesNone",
      edits: {
        "server/routes/handlers/asks.ts": [
          [
            `      if (delivering.has(entry.id)) return answerOnItsWay();
`,
            "",
          ],
        ],
      },
    },
  },
  reached: {
    reply: {
      in: "race",
      when: 'got().some((message) => message.kind === "reply")',
    },
    ruleDecline: {
      in: "taps",
      when: 'got().some((message) => message.kind === "ruleDecline") && ask() === null',
    },
    secondMember: {
      in: "several",
      when: 'got().some((message) => message.by === "mem")',
    },
    versionRefused: { in: "race", when: "seen.changed" },
    bootSettled: { in: "stop", when: "seen.settled && ask() === null" },
    takeBack: {
      in: "stop",
      when: "taps > 0 && got().length === 0 && flights.length === 0 && ask() !== null && ask()!.updatedAt > 1",
    },
  },
} satisfies Cases;
