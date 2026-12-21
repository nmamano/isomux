// The Claude sign-in error predicates, shared by the session (claude.ts) and
// the message translator (translate.ts).
import type { NormalizedEvent } from "../types.ts";
import { authSignal } from "../auth-signal.ts";
import { isClaudeCloudProvider } from "../claude-install-check.ts";

// A 403 is the provider refusing the request, not a sign-in failure
// (task 2bd836d5; translateSDKMessage quotes it). A 401 stands alone, not
// inside a longer number such as a timestamp (task 81a336ae). Any CLI text
// that tells the member to run `claude auth login` is a sign-in failure: the
// sign-in card is the fix, never the command (task 604d052b).
const AUTH_ERROR_PATTERNS =
  /unauthori[zs]ed|not authenticated|authentication|failed to authenticate(?!\. API Error: 403\b)|auth.*expired|login reached its time limit|claude auth login|invalid.*token|login.*required|not logged in|run \/login|\b401\b/i;

// The one Claude sign-in predicate: the session's auth signals and the
// backend's detectAuthError both use it.
export function detectClaudeAuthError(text: string): boolean {
  return AUTH_ERROR_PATTERNS.test(text);
}

// Bedrock and Vertex own authentication and access failures: their words
// pass through, and Claude's sign-in guidance applies only to other
// providers. `provider` is the session's claudeProviderId.
export function claudeAuthSignal(
  ev: NormalizedEvent,
  provider: string | undefined,
): NormalizedEvent[] {
  if (isClaudeCloudProvider(provider)) return [ev];
  return authSignal(ev, detectClaudeAuthError);
}
