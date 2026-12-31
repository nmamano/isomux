import type { Cases } from "../cases.ts";

export default {
  clean: {
    plain: {},
    save: { ARMS: 1, CHANGES: 1, FAILED_SAVES: 1 },
  },
  bugs: {
    noResumeKey: {
      in: "plain",
      breaks: "resumeOnce",
      edits: {
        "server/handoff-and-wake.ts": [
          [
            `      clientMessageId: limitResumeKey(agentId, dueAt),
`,
            "",
          ],
        ],
      },
    },
    dropMemOnly: {
      in: "plain",
      breaks: "noResumeAfterDrop",
      edits: {
        "server/handoff-and-wake.ts": [
          [
            `    limitResumeTimers.delete(agentId);
    if (agents.get(agentId) === managed) persistResumeClear();`,
            "    limitResumeTimers.delete(agentId);",
          ],
        ],
      },
    },
    gapDropBack: {
      in: "save",
      breaks: "noResumeAfterDrop",
      edits: {
        model: [["!late || failures > 0", "!late"]],
      },
    },
  },
  reached: {
    afterRestart: {
      in: "plain",
      when: "Object.keys(sent).length === 1 && crashes === 1 && arms === 1 && up",
    },
    dropped: { in: "plain", when: "!(dropped.length === 0)" },
    keyAgain: {
      in: "plain",
      when: "up && crashes === 1 && Object.keys(sent).length === 1 && managed()?.limitResumeAt === Number(Object.keys(sent)[0])",
    },
    saveRetry: {
      in: "save",
      when: "up && failures === 1 && timers.length > 0 && managed()?.limitResumeAt === null",
    },
  },
} satisfies Cases;
