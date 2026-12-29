// What ends a member's sign-ins as a whole: an admin's revoke, and company
// sign-in's refusal.
import { removeMemberEmail } from "../mail/member-emails.ts";
import {
  companyStanding,
  disconnectCompanyAccount,
} from "../company-sign-in/accounts.ts";
import { dropCodeBindings } from "../mail/email-code.ts";
import { getUserById } from "../users.ts";
import { madeBy, removeInvitesOf } from "./invites.ts";
import { evictSessionsOf } from "./sessions.ts";
import {
  ensureLoaded,
  invites,
  madeByAdminSocket,
  mutate,
  onInviteConsumedHook,
  persistInvites,
  saveEnds,
  type StoredInvite,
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

// Admin revoke: the member's sessions, unused links and those that they made for
// others, sign-in email and, through `alsoInside`, what the office has for them
// (server/office-sign-out.ts), in ONE mutex section, so no accept, mint or
// pairing lands between the steps. The email goes too: a stolen owner session
// can set its own address and sign in by email after the revoke. It must stay
// synchronous: the stores of the office and the email store are not under this
// mutex, and an await here would let a pair request or an address change in
// between. A failed links or email write still runs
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
    // Before the disconnect: that can end a hold, and what waited then goes out.
    const inside = alsoInside();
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
      inside,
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
  const user = { id: userId, name: getUserById(userId)?.name };
  return endLinks(
    (v) => !madeByAdminSocket(v) && (v.userId === userId || madeBy(v, user)),
  );
}

// Ends these unused links: memory first, false when a write failed.
function endLinks(which: (row: StoredInvite) => boolean): boolean {
  const keys: string[] = [];
  for (const [k, v] of invites!) if (!v.consumed && which(v)) keys.push(k);
  if (keys.length > 0) {
    for (const k of keys) invites!.delete(k);
    dropCodeBindings(keys);
    unsavedEnds.invites = true;
    try {
      persistInvites();
    } catch (err) {
      console.error("[auth] ended links were not saved:", err);
    }
    try {
      onInviteConsumedHook();
    } catch (err) {
      console.error("[auth] onInviteConsumedHook threw:", err);
    }
  }
  return saveEnds();
}

// Ends the unused links that this person made for others; those that sign in as
// themselves stay. Memory first; false when the write failed. Caller holds the
// mutex.
export function endLinksMadeBy(user: { id: string; name: string }): boolean {
  ensureLoaded();
  return endLinks((v) => v.userId !== user.id && madeBy(v, user));
}

// One step under the auth mutex, for a role that is written with
// endLinksMadeBy: no link is made, used or extended in it. `step` must not
// wait.
export async function authStep<T>(step: () => T): Promise<T> {
  return mutate(step);
}

// Before a sign-in ends a member's refusal: what the refusal ended must be gone
// from the disk too, also when no turn of the check ended it yet. Else it works
// again with the member. Throws when it cannot be saved. Caller holds the mutex.
export function endBeforeReturn(userId: string): void {
  if (companyStanding(userId) === "refused" && !endRefused(userId))
    throw new Error("ended sessions or links are not saved");
}
