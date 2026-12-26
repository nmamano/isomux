// Which owners count while company sign-in pauses members: a paused one cannot
// come in, so the office neither picks nor protects them as an owner. Apart
// from users.ts, which company-sign-in/accounts.ts reads.

import type { UserRecord } from "../shared/types.ts";
import {
  companyAccountsUnreadable,
  companyStanding,
} from "./company-sign-in/accounts.ts";
import { getUserById, listUsers } from "./users.ts";

export const isOpenOwner = (user: UserRecord): boolean =>
  user.role === "owner" && companyStanding(user.id) === "open";

export function openOwners(): UserRecord[] {
  return listUsers().filter(isOpenOwner);
}

// True if deleting or demoting `userId` would leave the office with no owner
// who can come in. False when the target is no owner. While the records of
// company sign-in cannot be read, nobody knows who is paused, so every owner
// counts: an owner who left must be removed before the records start empty.
export function wouldDeleteLeaveNoOwner(userId: string): boolean {
  if (getUserById(userId)?.role !== "owner") return false;
  const counts = companyAccountsUnreadable()
    ? listUsers().filter((user) => user.role === "owner")
    : openOwners();
  return !counts.some((owner) => owner.id !== userId);
}

const otherOwnerPaused = (userId: string): boolean =>
  !companyAccountsUnreadable() &&
  listUsers().some(
    (u) => u.id !== userId && u.role === "owner" && !isOpenOwner(u),
  );

// Why wouldDeleteLeaveNoOwner refuses.
export function lastOwnerReason(userId: string): string {
  return otherOwnerPaused(userId)
    ? "Company sign-in paused every other owner. Promote another user to owner first, then retry."
    : "This is the last owner record. Promote another user to owner first, then retry.";
}

// Why the removal or the demotion of the last signed-in owner is refused.
export function lastSignedInOwnerReason(userId: string): string {
  return (
    (otherOwnerPaused(userId)
      ? "No other office owner can come in now, and company sign-in paused at least one of them. "
      : "No other office owner is signed in, so no owner could sign in again from a browser. ") +
    "Have another owner sign in first, then retry."
  );
}
