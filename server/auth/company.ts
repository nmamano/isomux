// Company sign-in's steps under the auth mutex.
import { companyStanding } from "../company-sign-in/accounts.ts";
import { completeFirstSignIn, getUserById } from "../users.ts";
import { type AcceptOk, newSession } from "./accept.ts";
import { removeInvitesOf } from "./invites.ts";
import { endBeforeReturn, endRefused, type EndRefused } from "./refusal.ts";
import {
  ensureLoaded,
  mutate,
  onInviteConsumedHook,
  persistSessions,
  saveEnds,
  sessions,
} from "./state.ts";

// The member's unused links and codes go: their company account is the only
// way in now. Caller holds the mutex and saved the account.
function dropLinksOfConnected(user: { id: string }): void {
  try {
    removeInvitesOf(user, { connected: true });
  } catch (err) {
    // They open nothing for a member with an account (companyAllows).
    console.error("[auth] a member's old links were not removed:", err);
  }
  try {
    onInviteConsumedHook();
  } catch (err) {
    console.error("[auth] onInviteConsumedHook threw:", err);
  }
}

// Connects a company account to a member. `save` runs in the auth
// mutex: it saves the account and returns null, or says why not.
export async function connectCompanyAccount<R>(
  userId: string,
  save: () => R | null,
): Promise<R | null> {
  return mutate(() => {
    const refused = save();
    if (refused === null) {
      dropLinksOfConnected({ id: userId });
      // An owner's click on a member with the mark can bring a refusal back.
      if (companyStanding(userId) === "refused") endRefused(userId);
    }
    return refused;
  });
}

// Signs a member in with their company account (task ab6183d8). `decide` runs in
// the auth mutex, reads everything again and saves the account; it names the
// member, or says why not, and nothing is made. No invite row is written.
export async function acceptCompanyAccount<R>(
  userAgent: string | null,
  decide: (ends: CompanyEnds) => { userId: string } | { refused: R },
): Promise<AcceptOk | { ok: false; refused: R }> {
  return mutate(() => {
    ensureLoaded();
    const decided = decide({ endRefused, endBeforeReturn });
    if ("refused" in decided) return { ok: false, refused: decided.refused };
    const user = getUserById(decided.userId);
    if (!user) throw new Error("the member is gone");
    const { rawSessionId, session } = newSession(user.id, "company", userAgent);
    sessions!.set(session.sessionIdHash, session);
    let undoFirstSignIn: (() => void) | null = null;
    try {
      undoFirstSignIn = completeFirstSignIn(user.id, null);
      persistSessions();
    } catch (err) {
      sessions!.delete(session.sessionIdHash);
      undoFirstSignIn?.();
      throw err;
    }
    dropLinksOfConnected(user);
    return {
      ok: true,
      rawSessionId,
      expiresAt: session.expiresAt,
      absoluteExpiresAt: session.absoluteExpiresAt,
      username: user.name,
      role: user.role,
      isBootstrap: false,
      inviteNeedsName: false,
    };
  });
}
export interface CompanyEnds {
  endRefused: EndRefused;
  endBeforeReturn: (userId: string) => void;
}

// One step of company sign-in under the auth mutex: `step` reads everything,
// decides and writes with no await.
export async function companyStep<T>(
  step: (endRefused: EndRefused) => T,
): Promise<T> {
  return mutate(() => {
    ensureLoaded();
    saveEnds();
    return step(endRefused);
  });
}
