// What a signed-in member must do before company sign-in pauses them
// (SessionContext.companyNotice).

import { companySignInReady } from "../../shared/company-sign-in.ts";
import type { CompanyNoticeWire } from "../../shared/contract-shapes.ts";
import {
  companyAccountsUnreadable,
  companyStanding,
  getCompanyAccount,
  getCompanyToken,
} from "./accounts.ts";
import { HOLD_AFTER_MS } from "./rules.ts";
import { companyRules, companySignInLive, draftClientKey } from "./settings.ts";

const TELL_BEFORE_MS = 30 * 24 * 60 * 60 * 1000;

export function companyNoticeFor(member: {
  userId: string;
  role: "owner" | "member";
}): CompanyNoticeWire | null {
  if (!companySignInReady()) return null;
  const rules = companyRules();
  // Whoever is signed in then came by a link of the admin socket.
  if (rules === "unreadable" || companyAccountsUnreadable())
    return member.role === "owner" ? { kind: "records-damaged" } : null;
  const { userId } = member;
  const record = getCompanyAccount(userId);
  const stored = getCompanyToken(userId);
  if (
    !companySignInLive() ||
    !record?.account ||
    !stored ||
    companyStanding(userId) !== "open"
  )
    return null;
  const { clientKey, endsAt } = stored;
  if (clientKey !== rules.clientKey) {
    // No check can ask about them, so the last good answer stays the last.
    const at = Math.min(record.lastGoodAt + HOLD_AFTER_MS, endsAt ?? Infinity);
    if (clientKey === draftClientKey()) return { kind: "take-new-values", at };
    return record.issuer === rules.issuer
      ? { kind: "sign-in-again", at }
      : { kind: "connect-again", at };
  }
  return endsAt !== null && endsAt - Date.now() <= TELL_BEFORE_MS
    ? { kind: "sign-in-again", at: endsAt }
    : null;
}
