// The usage rule: what a session, a resume and a fork each add to the
// lifetime totals of /isomux-usage and GET /api/usage. Both readers (agents in
// usage-report.ts, schedule runs in cronjob-manager.ts) sum sessionUsageTotal.
//
// - Each session entry (an agent's sessions.json, a run's sessions map) holds
//   only the usage of the turns that ran in that session, counted from zero.
//   Its total is priorRunsUsage + usage.
// - A resume continues the same entry: the roll moves `usage` into
//   `priorRunsUsage`, and `resumeCostBaseUSD` keeps a cumulative cost from
//   counting the restored part again.
// - A fork is a new entry that starts at zero on every engine. Claude: the SDK
//   forkSession copies the messages but no cost-state line (probed 2026-12-07,
//   claude-agent-sdk 0.3.332), so the fork's cost counts on from zero. If a
//   later SDK copies cost-state, the fork entry has no reported total, the
//   resume base is min(restored, 0) = none, and the fork counts the parent's
//   cost again. Codex: the fork opens as a resumed thread, and the adapter
//   counts only its own turns. OpenCode: cost and tokens are per turn.
// - Lifetime is the sum of the session totals. Nothing is subtracted; a
//   `forkBaseUsage` stored by older servers is ignored.
import type { PersistedUsage } from "./persistence.ts";

// `cacheRead` is discounted cache hits; `cacheCreation` is the 1.25x write
// tier. Raw `input_tokens` (uncached) is usually ~10 - just the new user
// message - so "cached as a % of totalIn" is always ~100% and meaningless.
// The useful signal is hit-rate over *cacheable* input: cacheRead / (cacheRead
// + cacheCreation), which drops when the cache expires and gets rewritten.
export interface UsageBucket {
  totalIn: number;
  cacheRead: number;
  cacheCreation: number;
  totalOut: number;
  costUSD: number;
}

export function emptyBucket(): UsageBucket {
  return {
    totalIn: 0,
    cacheRead: 0,
    cacheCreation: 0,
    totalOut: 0,
    costUSD: 0,
  };
}

export function addBucket(dst: UsageBucket, src: UsageBucket) {
  dst.totalIn += src.totalIn;
  dst.cacheRead += src.cacheRead;
  dst.cacheCreation += src.cacheCreation;
  dst.totalOut += src.totalOut;
  dst.costUSD += src.costUSD;
}

export function sessionUsageTotal(entry: {
  usage?: PersistedUsage;
  priorRunsUsage?: PersistedUsage;
}): UsageBucket {
  const total = emptyBucket();
  for (const part of [entry.priorRunsUsage, entry.usage]) {
    if (!part) continue;
    total.cacheRead += part.cacheReadInputTokens;
    total.cacheCreation += part.cacheCreationInputTokens;
    total.totalIn +=
      part.inputTokens +
      part.cacheReadInputTokens +
      part.cacheCreationInputTokens;
    total.totalOut += part.outputTokens;
    total.costUSD += part.costUSD;
  }
  return total;
}
