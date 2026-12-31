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
export const WAITING_CARD_KEY = "company-sign-in:waiting";
export const SEATS_CARD_KEY = "company-sign-in:seats";
export const SECRET_CARD_KEY = "company-sign-in:secret";
export const KEPT_OWNER_CARD_KEY = "company-sign-in:kept-owner";

// The cards that list people: the paused members, and who waits for an owner.
// The list is not in the ask: the ask history keeps texts for good, and agents
// read asks.
export type CompanyListCard = "paused" | "waiting";
type Entry = Pick<AskEntry, "office" | "page">;
const hasKey = (entry: Entry, key: string) =>
  entry.office?.feature === COMPANY_SIGN_IN_OFFICE.feature &&
  entry.page?.key === key;
export const isPausedCard = (entry: Entry) => hasKey(entry, PAUSED_CARD_KEY);
export const isWaitingCard = (entry: Entry) => hasKey(entry, WAITING_CARD_KEY);
