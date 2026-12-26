// The tokens of an OpenCode step (session.step.ended and the compaction
// frames that transport-turn-frames.ts reads).
import type { NormalizedEvent, TokenUsage } from "../types.ts";
import { asRecord, numberField } from "./records.ts";
import type { OpenCodeContextBreakdown } from "./transport-types.ts";

// A step's tokens: the usage it bills and the context it fills. In 2.1.4
// input leaves out the cache and output leaves out reasoning (the mock's
// 11 prompt tokens with 2 cached arrive as input 9 and cache read 2,
// 2026-10-25). The bill keeps 1.18.35's fields; the summed total stands in
// for 1.18.35's tokens.total, the context of one answer step.
export function allowTokens(
  raw: unknown,
): { usage: TokenUsage; context: OpenCodeContextBreakdown } | null {
  const tokens = asRecord(raw);
  const cache = asRecord(tokens.cache);
  const input = numberField(tokens, "input");
  const output = numberField(tokens, "output");
  if (input === null || output === null) return null;
  const reasoning = numberField(tokens, "reasoning") ?? 0;
  const cacheRead = numberField(cache, "read") ?? 0;
  const cacheWrite = numberField(cache, "write") ?? 0;
  return {
    usage: {
      inputTokens: input,
      outputTokens: output,
      cacheReadInputTokens: cacheRead,
      cacheCreationInputTokens: cacheWrite,
    },
    context: {
      totalTokens: input + output + reasoning + cacheRead + cacheWrite,
      inputTokens: input,
      outputTokens: output,
      reasoningTokens: reasoning,
      cacheReadInputTokens: cacheRead,
      cacheCreationInputTokens: cacheWrite,
    },
  };
}

// A step is one model call: the usage split's (server/usage-split.ts). A
// step reported again has the same message id, so it counts once.
export function stepModelCall(
  message: string | null | undefined,
  usage: TokenUsage,
): Extract<NormalizedEvent, { kind: "model_call" }> {
  return {
    kind: "model_call",
    ...(message ? { callId: message } : {}),
    inputTokens:
      usage.inputTokens +
      usage.cacheReadInputTokens +
      usage.cacheCreationInputTokens,
    outputTokens: usage.outputTokens,
  };
}
