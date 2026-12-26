// Test support for the provider account tests.
import {
  setProviderFallbackForTests,
  type ProviderFallback,
} from "../provider-fallback.ts";

// The office fallback's account changes (task 2008c993): a member's own
// sign-in or sign-out ends their fallback entry for that provider. Runs `body`
// with a fallback that records each change, and puts the office's back.
export async function withFallbackChanges(
  body: (changes: Array<[string, string]>) => Promise<void>,
): Promise<void> {
  const changes: Array<[string, string]> = [];
  const recording: ProviderFallback = {
    isEnabled: () => true,
    setEnabled: () => {},
    entry: () => null,
    start: () => {},
    accountChanged: (userId, provider) => {
      changes.push([userId, provider]);
    },
  };
  const previous = setProviderFallbackForTests(recording);
  try {
    await body(changes);
  } finally {
    setProviderFallbackForTests(previous);
  }
}

export const disconnectedAccountClient = () => ({
  start: async () => {},
  read: async () => ({ connected: false }),
  close: async () => {},
});
