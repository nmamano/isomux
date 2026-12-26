// What the pages before a sign-in ask about company sign-in.

import { companySignInReady } from "../../shared/company-sign-in.ts";
import {
  hashOf,
  isSessionGone,
  isSessionHashLive,
  readSessionCookie,
} from "../auth.ts";
import { companyAccountsUnreadable } from "./accounts.ts";

// Then only a link of the admin socket signs anybody in.
export const companyRecordsDamaged = (): boolean =>
  companySignInReady() && companyAccountsUnreadable();

// The browser's own session is on hold. A refused member's session is gone, so
// their browser sees what a stranger's sees.
export function browserOnHold(req: Request): boolean {
  const cookie = readSessionCookie(req);
  if (!cookie) return false;
  const hash = hashOf(cookie);
  return !isSessionGone(hash) && !isSessionHashLive(hash);
}
