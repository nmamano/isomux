// Makes the member of a new person and gives them their account, in one step of
// the caller: a first sign-in (http.ts), or an owner's click (company-waiting.ts
// in routes/handlers). The caller took the seat and asked rules.ts, holds the
// auth mutex, and calls tellNewMember() after it.

import type { AuditActor } from "../../shared/audit.ts";
import { recordAudit } from "../audit-store.ts";
import { deleteUserById } from "../users.ts";
import { dropCompanyToken, getCompanyAccount } from "./accounts.ts";
import { keepVerifiedAddress, makeCompanyMember } from "./new-member.ts";
import type { CompanyIdentity } from "./provider.ts";

// The member first, then their account (rules.ts). When the account cannot be
// saved, neither the member nor the refresh token stays.
export function addCompanyMember({
  name,
  inOwnersGroup,
  identity,
  actor,
  saveAccount,
}: {
  name: string;
  inOwnersGroup: boolean;
  identity: CompanyIdentity;
  actor: AuditActor;
  saveAccount: (userId: string) => void;
}): string {
  const userId = makeCompanyMember(name, inOwnersGroup);
  try {
    saveAccount(userId);
  } catch (err) {
    // With the record on the disk they are a member, whatever threw after it.
    if (getCompanyAccount(userId)) throw err;
    for (const drop of [dropCompanyToken, deleteUserById])
      try {
        drop(userId);
      } catch {
        console.error("[company-sign-in] a new member without account stays");
      }
    throw err;
  }
  recordAudit({
    actor,
    operation: "companyAccount.newMember",
    targets: [userId],
    fields: [],
  });
  keepVerifiedAddress(userId, identity);
  return userId;
}
