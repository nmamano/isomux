// Codex token reports in our terms (the thread/tokenUsage/updated handler of
// adapter.ts).
import type { NormalizedEvent, TokenUsage } from "../types.ts";
import type { TokenUsageBreakdown } from "./_generated/v2/TokenUsageBreakdown.ts";

// Codex TokenUsageBreakdown -> our Claude-style TokenUsage (mapping at the
// thread/tokenUsage/updated handler). null gives all zeros.
export function codexTokenUsage(b: TokenUsageBreakdown | null): TokenUsage {
  return {
    inputTokens: b ? Math.max(0, b.inputTokens - b.cachedInputTokens) : 0,
    outputTokens: b ? b.outputTokens : 0,
    cacheReadInputTokens: b ? b.cachedInputTokens : 0,
    cacheCreationInputTokens: 0,
  };
}

// Per-field a - b, floored at zero.
export function subtractTokenUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: Math.max(0, a.inputTokens - b.inputTokens),
    outputTokens: Math.max(0, a.outputTokens - b.outputTokens),
    cacheReadInputTokens: Math.max(
      0,
      a.cacheReadInputTokens - b.cacheReadInputTokens,
    ),
    cacheCreationInputTokens: 0,
  };
}

// `last` is the usage of the thread's last model call: the usage split's
// model call (server/usage-split.ts). Its input includes the cached part.
export function codexModelCall(
  last: TokenUsageBreakdown,
): Extract<NormalizedEvent, { kind: "model_call" }> {
  return {
    kind: "model_call",
    inputTokens: last.inputTokens,
    outputTokens: last.outputTokens,
  };
}
