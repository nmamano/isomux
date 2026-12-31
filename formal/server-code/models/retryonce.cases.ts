import type { Cases } from "../cases.ts";
import type { Edits } from "../code.ts";

// The transport reads the id of an input out of the prompt's answer. With no answer it has no id, and the last user message counts as the input.
const idFromAnswer: Edits = {
  "server/backends/opencode/transport.ts": [
    [
      "input: promptOut ? promptInput : null,",
      'input: promptOut ? (this.turn.input.id ?? "unknown") : null,',
    ],
    [
      'stringField(message, "id") === input && message.type === "user",',
      '(input === "unknown" ? message === messages.at(-1) : stringField(message, "id") === input) && message.type === "user",',
    ],
    [
      "if (id !== input) continue;",
      'if (input !== "unknown" && id !== input) continue;',
    ],
  ],
};

export default {
  uses: ["opencode"],
  clean: {
    silent: { DEATHS: false, "type TheSilence": "frozen" },
    slow: { DEATHS: false, "type TheSilence": "slow" },
    exit: { "type TheSilence": "frozen" },
    oldLost: { OLD_LOST: true, DEATHS: false, "type TheSilence": "slow" },
    stop: {
      DEATHS: false,
      STOPS: true,
      STARTS: true,
      "type TheSilence": "frozen",
    },
    steer: { DEATHS: false, STEERS: true, "type TheSilence": "frozen" },
    other: {
      OTHER_TURN: true,
      DEATHS: false,
      RETURNS: true,
      "type TheSilence": "slow",
    },
    twice: { DEATHS: false, FAILURES: 2, "type TheSilence": "frozen" },
  },
  bugs: {
    answerId: { in: "slow", breaks: "noDoubleAct", edits: idFromAnswer },
    answerIdClean: {
      in: "oldLost",
      breaks: "retryWhenClean",
      edits: idFromAnswer,
    },
    noHistoryCheck: {
      in: "slow",
      breaks: "noTextTwice",
      edits: {
        "server/backends/opencode/transport.ts": [
          [
            'stringField(message, "id") === input && message.type === "user",',
            'stringField(message, "id") === "" && message.type === "user",',
          ],
        ],
      },
    },
    noCancel: {
      in: "silent",
      breaks: "noTextTwice",
      edits: {
        "server/backends/opencode/transport.ts": [
          [
            "    await this.cancelPendingInput(sessionId, input, signal);\n",
            "",
          ],
        ],
      },
    },
    endsTwice: {
      in: "stop",
      breaks: "completesOnce",
      edits: {
        "server/backends/opencode/transport.ts": [
          ["        state.settle();\n", ""],
        ],
      },
    },
    noKill: {
      in: "slow",
      breaks: "noDoubleAct",
      edits: {
        model: [
          [
            "const KILLS_FIRST: boolean = true;",
            "const KILLS_FIRST: boolean = false;",
          ],
        ],
      },
    },
    noPersist: {
      in: "slow",
      breaks: "noDoubleAct",
      edits: {
        model: [
          [
            "const PERSISTS: boolean = true;",
            "const PERSISTS: boolean = false;",
          ],
        ],
      },
    },
    noDeadline: {
      in: "silent",
      breaks: "notStuck",
      edits: { model: [["    timers = [...timers, timer];\n", ""]] },
    },
  },
  reached: {
    retriedOk: {
      in: "silent",
      when: 'ends[0] === "completed" && inputs.length === 2 && lease.record.pid === 42',
    },
    retryRefused: { in: "slow", when: "seen.taken" },
    secondLossFails: { in: "twice", when: "seen.second" },
    stopInRetryWait: {
      in: "stop",
      when: 'ends[0] === "interrupted" && seen.stopInWait',
    },
    retryOnSameServer: {
      in: "other",
      when: "inputs.length > 0 && lease.record.pid === 41 && seen.sameServer",
    },
    steered: { in: "steer", when: 'steered && ends[0] === "failed"' },
  },
} satisfies Cases;
