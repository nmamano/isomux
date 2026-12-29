// What the pages before a sign-in ask about company sign-in.

import { companySignInReady } from "../../shared/company-sign-in.ts";
import {
  hashOf,
  isSessionGone,
  isSessionHashLive,
  readSessionCookie,
} from "../auth.ts";
import { emailSignInLive } from "../mail/email-sign-in-settings.ts";
import { matchableMemberCount } from "../mail/email-sign-in.ts";
import { companyAccountsUnreadable } from "./accounts.ts";
import { companyRules } from "./settings.ts";

// Then only a link of the admin socket signs anybody in.
export const companyRecordsDamaged = (): boolean =>
  companySignInReady() && companyAccountsUnreadable();

// Whether the pages draw the email field. Not while "Only company accounts" is on
// and no member can get a code: everybody would wait for a mail that never comes.
export function emailFieldShown(): boolean {
  if (!emailSignInLive()) return false;
  const rules = companyRules();
  return (
    rules === "unreadable" || !rules.onlyCompany || matchableMemberCount() > 0
  );
}

// The browser's own session is on hold. A refused member's session is gone, so
// their browser sees what a stranger's sees.
export function browserOnHold(req: Request): boolean {
  const cookie = readSessionCookie(req);
  if (!cookie) return false;
  const hash = hashOf(cookie);
  return !isSessionGone(hash) && !isSessionHashLive(hash);
}
