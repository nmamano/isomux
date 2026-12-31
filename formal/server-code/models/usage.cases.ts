import type { Cases } from "../cases.ts";

export default {
  clean: {
    claude: { MAX_STARTS: 2 },
    claudeStarts: { MAX_TURNS: 1 },
    claudeFaults: { MAX_STARTS: 2, WRITE_FAIL: true, READ_FAIL: true },
    claudeNull: { MAX_STARTS: 2, OFFICE_NULL: true },
    codex: { ENGINE: "codex", MAX_TURNS: 3, MAX_STARTS: 2 },
    codexFaults: { ENGINE: "codex", WRITE_FAIL: true, READ_FAIL: true },
    opencode: { ENGINE: "opencode", REDELIVER: true },
    opencodeFaults: {
      ENGINE: "opencode",
      MAX_STARTS: 2,
      WRITE_FAIL: true,
      READ_FAIL: true,
      REDELIVER: true,
    },
  },
  bugs: {
    noBase: {
      in: "claude",
      breaks: "noDoubleCount",
      edits: {
        model: [
          [
            'const RESTORED = ENGINE === "claude" ? ("last-reported" as const) : null;',
            "const RESTORED = null;",
          ],
          [
            `const refines =
    resumes &&
    ENGINE === "claude"`,
            'const refines = false && ENGINE === "claude"',
          ],
        ],
      },
    },
    noMin: {
      in: "claude",
      breaks: "countedOnce",
      edits: {
        "server/persistence/sessions.ts": [
          [": Math.min(restoredCostUSD, lastReported);", ": restoredCostUSD;"],
        ],
        model: [
          ["const MAX_TURNS: number = 2;", "const MAX_TURNS: number = 3;"],
        ],
      },
    },
    noRefine: {
      in: "claude",
      breaks: "countedOnce",
      edits: {
        model: [
          [
            `const refines =
    resumes &&
    ENGINE === "claude"`,
            'const refines = false && ENGINE === "claude"',
          ],
        ],
      },
    },
    noDedupe: {
      in: "opencode",
      breaks: "noDoubleCount",
      edits: {
        "server/persistence/sessions.ts": [
          [
            `      existing.lastAccountedUsageId === accounting.usageId
`,
            `      existing.lastAccountedUsageId === "never"
`,
          ],
        ],
      },
    },
    codexNoBaseline: {
      in: "codex",
      breaks: "noDoubleCount",
      edits: {
        "server/backends/codex/context-meter.ts": [
          [
            "if (resumed && !this.resumeBaselineSet) {",
            'if (resumed && !this.resumeBaselineSet && notif.turnId === "") {',
          ],
        ],
      },
    },
    rollGoesOnDrops: {
      in: "claudeFaults",
      breaks: "lifetimeNeverDrops",
      edits: {
        "server/persistence/sessions.ts": [
          [
            `    rollSessionUsage(agentId, sessionId, restoredCostUSD);
  } catch (err) {
    throw usageNotSavedError(err);
  }`,
            `    rollSessionUsage(agentId, sessionId, restoredCostUSD);
  } catch {}`,
          ],
        ],
      },
    },
    splitRolled: {
      in: "claude",
      breaks: "splitMatchesTotal",
      edits: {
        "server/persistence/sessions.ts": [
          [
            `    priorRunsUsage: rolled,
    usage: undefined,`,
            `    priorRunsUsage: rolled,
    usage: undefined,
    split: undefined,`,
          ],
        ],
      },
    },
  },
  reached: {
    reanchor: {
      in: "claudeNull",
      when: "alive && !pending && (loadSessionsMap(AGENT)[alive] as any)?.resumeCostBaseUSD === 0",
    },
    based: {
      in: "claude",
      when: "!(!entries().some(([, entry]) => entry.resumeCostBaseUSD > 0 && entry.usage?.costUSD > 0))",
    },
    forkCounts: {
      in: "claude",
      when: 'created.length === 2 && ran.includes("s2") && lifetime().tok > 1 && (loadSessionsMap(AGENT).s2 as any)?.usage?.outputTokens > 0',
    },
    rollStops: {
      in: "claudeFaults",
      when: "!alive && starts === 2 && ran.length === 1 && turns === 1 && costState.s1 > 0 && counted.s1 > 0",
    },
    codexReplay: { in: "codex", when: "!(!pending?.replay)" },
    dedupe: {
      in: "opencode",
      when: "last.s1 && !pending && lifetime().tok === 1 && turns === 1",
    },
    againCounts: {
      in: "opencodeFaults",
      when: "last.s1 && last.s1.report.used.tok === 1 && !last.s1.lost && gap.tok === 0 && turns === 1",
    },
  },
} satisfies Cases;
