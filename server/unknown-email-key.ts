// The office source and page key of an unknown-email card (task 3be8a01f
// part 4). A leaf: server/ask-wire.ts reads it for the member wire.
//
// The key is random (server/mail/unknown-email.ts makes it), never derived
// from the address: ask_history keeps the key forever, and agents read asks.
import type { AskEntry } from "../shared/types.ts";

export const UNKNOWN_EMAIL_OFFICE = {
  feature: "unknown-email",
  name: "Email sign-in",
} as const;

const KEY_PREFIX = "unknown-email:";

export function unknownEmailPageKey(cardKey: string): string {
  return `${KEY_PREFIX}${cardKey}`;
}

// The card key of an unknown-email card, or null for any other ask.
export function unknownEmailCardKeyOf(
  entry: Pick<AskEntry, "office" | "page">,
): string | null {
  if (entry.office?.feature !== UNKNOWN_EMAIL_OFFICE.feature) return null;
  const key = entry.page?.key;
  if (!key?.startsWith(KEY_PREFIX)) return null;
  const cardKey = key.slice(KEY_PREFIX.length);
  return cardKey === "" ? null : cardKey;
}
