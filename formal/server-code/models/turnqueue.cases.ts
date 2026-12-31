import type { Cases } from "../cases.ts";

export default {
  uses: ["turns"],
  clean: {
    plain: { CANCELS: 1, RELEASES: 1, OWN_TURNS: 1 },
    claude: { LATE_CLOSE: true, FAILURES: 1, STOPS: 1 },
    inplace: { IN_PLACE: true, SEND_WAITS: true, FAILURES: 1, STOPS: 1 },
    cancel: { SEND_WAITS: true, LATE_ID: true, CANCELS: 1, FAILURES: 1 },
    crash: { SEND_WAITS: true, LATE_ID: true, CRASHES: 1 },
    write: { CRASHES: 1, FAILED_WRITES: 1, CANCELS: 1 },
    writeId: { LATE_ID: true, CRASHES: 1, FAILED_WRITES: 1 },
    answer: { LATE_ANSWER: true, FAILURES: 1, CANCELS: 1, STOPS: 1 },
    release: { RELEASES: 2, LATE_CLOSE: true, OWN_TURNS: 1, FAILURES: 1 },
    lateEnv: { RELEASES: 1, OWN_TURNS: 1, BACKGROUND: true, DESK_SHOWS: false },
    three: { FAILURES: 1, MESSAGES: 3 },
    notell: {
      IN_PLACE: true,
      TELLS: false,
      FAILURES: 1,
      STOPS: 1,
      MESSAGES: 3,
    },
    edit: { LATE_CLOSE: true, EDITS: 1 },
    editNotell: { TELLS: false, EDITS: 1, FAILURES: 1 },
  },
  bugs: {
    bootMissesSession: {
      in: "crash",
      breaks: "noLoss",
      edits: {
        "server/unsaved-delivery.ts": [
          [
            "  return unsaved?.open && unsaved.sessionId !== null",
            "  return false && unsaved?.open && unsaved.sessionId !== null",
          ],
        ],
      },
    },
    cancelNotWritten: {
      in: "write",
      breaks: "cancelHonest",
      edits: {
        "part:turns": [
          [
            "      persistQueueStateThrow(agentId, managed);\n",
            "      persistQueueState(agentId, managed);\n",
          ],
        ],
      },
    },
    namelessNotRecovered: {
      in: "cancel",
      breaks: "nothingStuck",
      edits: {
        "part:turns": [
          [
            "    const nameless = namelessUnsaved(managed);",
            "    const nameless = false;",
          ],
        ],
      },
    },
    noPostSwapKick: {
      in: "edit",
      breaks: "noIdleStall",
      edits: {
        "server/session-manager.ts": [
          [
            `    this.deps.requestFlush(this.agentId, "post-swap");
`,
            "",
          ],
        ],
      },
    },
    releaseLate: {
      in: "lateEnv",
      breaks: "releaseOnlyWhenQuiet",
      edits: {
        "part:turns": [
          [
            `      !engineTurnHoldsRelease(managed.engineTurn, Date.now()) &&
      !engineTurnAwaited(managed, Date.now()) &&
`,
            "",
          ],
        ],
      },
    },
    engineForgets: {
      in: "three",
      breaks: "noDuplicate",
      edits: {
        model: [
          [
            `asked.resolve(
    new Set(
      asked.ids.filter((id) => (conversations[proc.sid] ?? []).includes(id)),
    ),
  );`,
            "asked.resolve(new Set());",
          ],
        ],
      },
    },
    engineClaimsAll: {
      in: "claude",
      breaks: "noLoss",
      edits: {
        model: [
          [
            `asked.resolve(
    new Set(
      asked.ids.filter((id) => (conversations[proc.sid] ?? []).includes(id)),
    ),
  );`,
            "asked.resolve(new Set(asked.ids));",
          ],
        ],
      },
    },
  },
  reached: {
    envWaited: {
      in: "lateEnv",
      when: 'up && agents.get(A).sessionManager.releasedReason === "env" && counts.ownTurns === 1',
    },
    cancelRefused: {
      in: "cancel",
      when: "up && agents.get(A).messageQueue.some((m: any) => agents.get(A).flush.running?.batch?.has(m))",
    },
    reconciled: {
      in: "three",
      when: "up && counts.failures === 1 && Object.keys(conversations).length === 1 && (conversations.s1 ?? []).length > 1 && procs.length === 2 && procs[0].names.some((name) => !procs[0].saved && saves.includes(name))",
    },
    sendNowResent: {
      in: "claude",
      when: "counts.stops === 1 && counts.failures === 0 && stopped.length === 0 && saves.length === 2 && procs.length === 2 && !procs[0].saved && procs[0].names.length > 0",
    },
    inPlaceResent: {
      in: "inplace",
      when: "counts.stops === 1 && counts.failures === 0 && stopped.length === 0 && procs.length === 1 && saves.length === 2 && inputs === 2",
    },
    replayAfterCrash: {
      in: "crash",
      when: 'saves.filter((name) => name === "m1").length === 2',
    },
  },
} satisfies Cases;
