// What a Codex error is: a provider refusal, a capacity error, a usage limit
// or a sign-in failure.

import type { LogMessage } from "../../../shared/i18n/log-message.ts";
import { providerRefusal, providerText } from "../provider-text.ts";

// A provider refusal as the member line (task 2bd836d5), or null when the
// error is not one: a 401 and "unauthorized" stay on the sign-in path, and
// usage limits, capacity and Codex's own failures keep their paths.
export function codexProviderRefusal(
  error:
    { message?: string | null; codexErrorInfo?: unknown } | null | undefined,
  provider: string,
): LogMessage | null {
  if (!error || !isCodexRefusal(error.codexErrorInfo)) return null;
  const message = providerText(error.message ?? undefined);
  return message === null ? null : providerRefusal(provider, message);
}

const CODEX_REFUSAL_KINDS = new Set([
  "rateLimitExceeded",
  "flexUnavailable",
  // Codex 0.165 stops retrying and keeps the provider's words (0.164 sent
  // the 4xx as an HTTP variant, a refusal by the rule below).
  "modelNotFound",
  // Codex 0.169: a provider's workspace inference hook denied the request.
  // Codex does not retry it and keeps the provider's words.
  "inferenceHookDenied",
  "cyberPolicy",
  // Codex 0.160 (codex-rs/protocol/src/error.rs); in the generated
  // CodexErrorInfo from 0.172.
  "bioPolicy",
  "invalidPrompt",
  "misalignmentPolicyViolation",
]);

// Capacity errors take the provider-capacity retry. Codex 0.166 gives
// policyCapacityUnavailable the same retry advice as serverOverloaded.
export const CODEX_CAPACITY_KINDS: ReadonlySet<unknown> = new Set([
  "serverOverloaded",
  "policyCapacityUnavailable",
]);

// Usage-limit errors end the turn and take the usage-limit path (a reset
// time when the sign-in has one). Codex 0.172 reports API spend limits by
// scope; 0.170 sent the project and organization ones as
// usageLimitExceeded (codex PR #62329). 0.179 adds a managed gateway's.
export const CODEX_USAGE_LIMIT_KINDS: ReadonlySet<unknown> = new Set([
  "usageLimitExceeded",
  "apiKeySpendLimitExceeded",
  "projectSpendLimitExceeded",
  "organizationSpendLimitExceeded",
  "gatewaySpendLimitExceeded",
]);

// The variants that carry the provider's HTTP status.
const CODEX_HTTP_KINDS = [
  "httpConnectionFailed",
  "responseStreamConnectionFailed",
  "responseTooManyFailedAttempts",
];

function isCodexRefusal(info: unknown): boolean {
  if (typeof info === "string") return CODEX_REFUSAL_KINDS.has(info);
  if (!info || typeof info !== "object") return false;
  for (const kind of CODEX_HTTP_KINDS) {
    const variant = (info as Record<string, unknown>)[kind];
    if (!variant || typeof variant !== "object") continue;
    const status = (variant as { httpStatusCode?: unknown }).httpStatusCode;
    return (
      typeof status === "number" &&
      status >= 400 &&
      status <= 499 &&
      status !== 401
    );
  }
  return false;
}

// A 403 is the provider refusing the request, not a sign-in failure (task
// 2bd836d5): Codex logs it on stderr, and a match there would interrupt the
// turn before the refusal reaches the member. A 401 stands alone: Codex's
// stderr timestamps ("58.401255Z") hold it by chance (task 81a336ae).
const AUTH_ERROR_PATTERNS =
  /unauthori[zs]ed|not authenticated|authentication|auth.*expired|invalid.*token|login.*required|chatgpt.*login|openai_api_key|\b401\b/i;

// The one Codex sign-in predicate: the session's auth signals and
// codexBackend.detectAuthError both use it.
export function detectCodexAuthError(text: string): boolean {
  return AUTH_ERROR_PATTERNS.test(text);
}

export type TurnErrorLike = {
  message?: string | null;
  codexErrorInfo?: unknown;
};
