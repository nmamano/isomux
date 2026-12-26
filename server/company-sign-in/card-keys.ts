// The office source and the page keys of the owners' cards of company sign-in,
// and its actor in the audit log. A leaf: server/ask-wire.ts reads it for the
// member wire.

import type { AuditActor } from "../../shared/audit.ts";
import type { AskEntry } from "../../shared/types.ts";

export const COMPANY_SIGN_IN_OFFICE = {
  feature: "company-sign-in",
  name: "Company sign-in",
} as const;

export const COMPANY_SIGN_IN_ACTOR: AuditActor = {
  kind: "company_sign_in",
  id: "company-sign-in",
  name: COMPANY_SIGN_IN_OFFICE.name,
};

export const PAUSED_CARD_KEY = "company-sign-in:paused";
export const UNCHECKED_CARD_KEY = "company-sign-in:unchecked";

// The card that lists the paused members. The list is not in the ask: the ask
// history keeps texts for good, and agents read asks.
export function isPausedCard(
  entry: Pick<AskEntry, "office" | "page">,
): boolean {
  return (
    entry.office?.feature === COMPANY_SIGN_IN_OFFICE.feature &&
    entry.page?.key === PAUSED_CARD_KEY
  );
}
