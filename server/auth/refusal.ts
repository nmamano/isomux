// What ends a member's sign-ins as a whole: an admin's revoke, and company
// sign-in's refusal.
import { removeMemberEmail } from "../mail/member-emails.ts";
import {
  companyStanding,
  disconnectCompanyAccount,
} from "../company-sign-in/accounts.ts";
import { dropCodeBindings } from "../mail/email-code.ts";
import { getUserById } from "../users.ts";
import { removeInvitesOf } from "./invites.ts";
import { evictSessionsOf } from "./sessions.ts";
import {
  ADMIN_CLI_CREATED_BY,
  invites,
  mutate,
  onInviteConsumedHook,
  persistInvites,
  saveEnds,
  unsavedEnds,
} from "./state.ts";

export interface RevokeSignInsResult<T> {
  sessions: { count: number; saved: boolean };
  links: number;
  linksSaved: boolean;
  email: { removed: boolean; saved: boolean };
  // Disconnected: a stolen session can have connected the thief's account.
  companyAccount: { removed: boolean; saved: boolean };
  inside: T;
}

// Admin revoke: the member's sessions, unused links, sign-in email and,
// through `alsoInside` (the paired devices and their pending codes), in ONE
// mutex section, so no accept, mint or pairing lands between the steps. The
// email goes too: a stolen owner session can set its own address and sign in
// by email after the revoke. It must stay synchronous: the pairing and email
// stores are not under this mutex, and an await here would let a pair request
// or an address change in between. A failed links or email write still runs
// the later steps.
export async function revokeSignIns<T>(
  user: { id: string; name: string },
  alsoInside: () => T,
): Promise<RevokeSignInsResult<T>> {
  return mutate(() => {
    const sessions = evictSessionsOf(user.id);
    let links = 0;
    let linksSaved = true;
    try {
      links = removeInvitesOf(user);
    } catch (err) {
      linksSaved = false;
      console.error(`[auth] revokeSignIns: the invites write failed:`, err);
    }
    const email = { removed: false, saved: true };
    try {
      email.removed = removeMemberEmail(user.id) !== null;
    } catch {
      // No error text: it can carry the file's content (personal data).
      email.saved = false;
      console.error(`[auth] revokeSignIns: the sign-in email write failed`);
    }
    const companyAccount = { removed: false, saved: true };
    try {
      companyAccount.removed = disconnectCompanyAccount(user.id);
    } catch {
      companyAccount.saved = false;
      console.error(`[auth] revokeSignIns: the company account write failed`);
    }
    return {
      sessions,
      links,
      linksSaved,
      email,
      companyAccount,
      inside: alsoInside(),
    };
  });
}

// Ends what a refused member has: their sessions, their unused links and codes
// but a link of the admin socket, and the unused links that they made for
// others. Memory first; false when a write failed, and the caller asks again
// later. Caller holds the mutex.
export type EndRefused = (userId: string) => boolean;
export function endRefused(userId: string): boolean {
  evictSessionsOf(userId);
  const name = getUserById(userId)?.name;
  const keys: string[] = [];
  for (const [k, v] of invites!) {
    if (v.consumed || v.createdBy === ADMIN_CLI_CREATED_BY) continue;
    const made = v.createdById
      ? v.createdById === userId
      : name !== undefined && v.createdBy === name;
    if (made || v.userId === userId) keys.push(k);
  }
  if (keys.length > 0) {
    for (const k of keys) invites!.delete(k);
    dropCodeBindings(keys);
    unsavedEnds.invites = true;
    try {
      persistInvites();
    } catch (err) {
      console.error("[auth] a refused member's links were not saved:", err);
    }
    try {
      onInviteConsumedHook();
    } catch (err) {
      console.error("[auth] onInviteConsumedHook threw:", err);
    }
  }
  return saveEnds();
}

// Before a sign-in ends a member's refusal: what the refusal ended must be gone
// from the disk too, also when no turn of the check ended it yet. Else it works
// again with the member. Throws when it cannot be saved. Caller holds the mutex.
export function endBeforeReturn(userId: string): void {
  if (companyStanding(userId) === "refused" && !endRefused(userId))
    throw new Error("ended sessions or links are not saved");
}
