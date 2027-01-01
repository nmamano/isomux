// Signing in: accept a link or an email code, and claim a new office.
import type {
  UserRole,
  UserRecord,
  SessionSource,
} from "../../shared/types.ts";
import { confirmMemberEmail } from "../mail/member-emails.ts";
import { adminLinkUsed } from "../company-sign-in/accounts.ts";
import { isRemovedMemberName } from "../removed-members.ts";
import { discardSetupKey } from "../setup-key.ts";
import {
  EMAIL_CODE_WRONG_TRIES,
  codeBindings,
  dropCodeBindings,
  type CodeBinding,
} from "../mail/email-code.ts";
import {
  SUPPORTED_LANGUAGES,
  type SupportedLanguageCode,
} from "../../shared/languages.ts";
import {
  claimUser,
  completeFirstSignIn,
  deleteUserById,
  getUserById,
  getUserByName,
  hasOwner,
  updateUserById,
} from "../users.ts";
import {
  addressStillHeld,
  emailLinkUsable,
  inviteTarget,
  letsLink,
} from "./invites.ts";
import { endBeforeReturn } from "./refusal.ts";
import {
  madeByAdminSocket,
  ensureLoaded,
  hashOf,
  invites,
  mutate,
  onInviteConsumedHook,
  persistInvites,
  persistSessions,
  randomToken,
  safeHashEq,
  sessions,
  type StoredInvite,
  type StoredSession,
} from "./state.ts";

// Injected by server/isomux-office.ts at boot. New owners need a snapshot of
// every current room id as their initial allowedRooms (the strict
// string[] model has no "all" sentinel, so "owners see every room" has
// to be materialized at creation time). auth.ts is intentionally kept
// free of agent-manager dependencies; the provider sidesteps a cycle.
let roomsSnapshotProvider: (() => string[]) | null = null;
export function setRoomsSnapshotProvider(fn: () => string[]): void {
  roomsSnapshotProvider = fn;
}
function snapshotRoomIds(): string[] {
  return roomsSnapshotProvider ? roomsSnapshotProvider() : [];
}
// A Render setup claim happens before the office server boots, so its normal
// owner-created hook does not exist yet. The boot path consumes this flag and
// runs the same onboarding seed. A normal HTTP claim consumes it in that hook.
let ownerClaimedInThisProcess = false;

export function takeOwnerClaimedInThisProcess(): boolean {
  const claimed = ownerClaimedInThisProcess;
  ownerClaimedInThisProcess = false;
  return claimed;
}

export interface AcceptOk {
  ok: true;
  rawSessionId: string;
  expiresAt: number;
  absoluteExpiresAt: number;
  username: string;
  role: UserRole;
  isBootstrap: boolean;
  inviteNeedsName: boolean;
  // The accept confirmed the member's address (a confirm row, or a row bound
  // to an address for a member who never signed in).
  confirmedAddress?: true;
}
export interface AcceptErr {
  ok: false;
  error:
    | "not_found"
    | "consumed"
    | "expired"
    | "needs_name"
    | "invalid_name"
    | "name_taken"
    | "invalid_language"
    | "role_mismatch"
    | "owner_exists";
}

// Mark every still-unconsumed bootstrap invite as consumed. Called after a
// successful bootstrap accept (siblings are now stale) and when an accept is
// refused because an owner exists (the invite itself is stale). Best-effort:
// a persist failure is logged but doesn't abort the caller, since the
// hasOwner() recheck in acceptInvite still catches any survivor.
function markAllUnconsumedBootstrapInvitesConsumed(): void {
  const stale: StoredInvite[] = [];
  for (const inv of invites!.values()) {
    if (inv.bootstrap && !inv.consumed) stale.push(inv);
  }
  if (stale.length === 0) return;
  const now = Date.now();
  for (const inv of stale) {
    inv.consumed = true;
    inv.consumedAt = now;
  }
  try {
    persistInvites();
  } catch (err) {
    for (const inv of stale) {
      inv.consumed = false;
      inv.consumedAt = null;
    }
    console.error(
      `[auth] failed to sweep ${stale.length} stale bootstrap invite(s); they will be retried on the next owner-creating accept`,
      err,
    );
  }
}

// Owner-creation core used by both the setup form (claimOwnership)
// and the legacy bootstrap-invite acceptance path (acceptInvite bootstrap
// branch). Mutates user state so the named user becomes an owner with full
// allowedRooms, then returns the resulting user record alongside a
// `rollback` closure that restores the prior state.
//
// The caller MUST invoke rollback if any subsequent persistence step
// (invite-consumed write, session create+persist) throws. Without rollback,
// a partial failure can leave the office with an owner record but no
// session: hasOwner() returns true, the claim form disappears, and
// acceptInvite's mutex-held owner_exists guard refuses a retry. Rollback
// closes that stranded-office state.
//
// For a new user, rollback deletes the just-created record. For an
// existing user being promoted, rollback restores the prior role and
// allowedRooms. If rollback's own disk writes fail, the helper logs a
// catastrophic-state message and propagates nothing further (the original
// error is what the caller is already rethrowing).
function commitBootstrapOwnerUser(chosenName: string): {
  user: UserRecord;
  rollback: () => void;
} {
  const existing = getUserByName(chosenName);
  if (!existing) {
    const created = claimUser(chosenName, {
      role: "owner",
      // Owners reach every room by RULE, so allowedRooms (member
      // GRANTS) stays EMPTY for an owner - no room snapshot. Materializing
      // owner grants is the demotion bomb a later owner→member demotion would
      // inherit. notifRooms still seeds from current rooms so a new owner is
      // notified for their office by default (notifRooms ⊆ shown ⊆ accessible
      // holds: an owner shows every room).
      notifRooms: snapshotRoomIds(),
    });
    const createdId = created.id;
    return {
      user: created,
      rollback: () => {
        try {
          deleteUserById(createdId);
        } catch (err) {
          console.error(
            `[auth] catastrophic: bootstrap rollback could not delete just-created user ${createdId}; the office is now stranded with an owner record but no session. Once the underlying disk issue is fixed, try the owner-login recovery CLI ('bun run server/isomux-office.ts owner-login --name <chosen-name>') against the running server; if the partial record is malformed (e.g. missing fields after a half-write), remove ${createdId} from users.json by hand and re-open the claim form.`,
            err,
          );
        }
      },
    };
  }
  // Existing user - snapshot the prior state and build a single rollback
  // closure BEFORE any mutation. Each direction is ONE updateUserById write
  // (role + allowedRooms together), so the users.ts access hook fires once,
  // on the final state: two writes would re-project a connected member
  // through a roomless intermediate (grants cleared, role still member).
  // Every post-write failure path (the getUserById sanity check finds the
  // row gone, or the caller hits a downstream persist failure and invokes
  // rollback explicitly) reuses the same closure. If a rollback's own disk
  // write fails we log catastrophic and let the original error propagate.
  const prevRole = existing.role;
  const prevAllowedRooms = [...existing.allowedRooms];
  // The promotion can take rooms to Push (server/push-start.ts).
  const prevNotifRooms = [...existing.notifRooms];
  const prevPushRooms = [...existing.pushRooms];
  const userId = existing.id;
  const restorePriorState = () => {
    try {
      const rr = updateUserById(userId, {
        role: prevRole,
        allowedRooms: prevAllowedRooms,
        notifRooms: prevNotifRooms,
        pushRooms: prevPushRooms,
      });
      if (!rr.ok) {
        console.error(
          `[auth] bootstrap rollback: role/allowedRooms restore returned not-ok for ${userId}: ${rr.error}`,
        );
      }
    } catch (err) {
      console.error(
        `[auth] bootstrap rollback: role/allowedRooms restore threw for ${userId}`,
        err,
      );
    }
  };

  // Promote and CLEAR owner grants in one write (rule covers owner access; an
  // owner carrying materialized grants is the demotion bomb). Clearing is
  // idempotent - already [] for a previously-migrated owner. If the write
  // returns not-ok or throws, the user is unchanged on disk (updateUserById
  // reverts on a persist failure), so we propagate without invoking rollback.
  // notifRooms is left untouched (a promoted member keeps their notif prefs;
  // the invariant still holds because an owner shows every room).
  const r = updateUserById(userId, { role: "owner", allowedRooms: [] });
  if (!r.ok) {
    throw new Error(
      `bootstrap owner promotion: role/allowedRooms write failed for ${existing.name}: ${r.error}`,
    );
  }
  const updated = getUserById(userId);
  if (!updated) {
    // Unreachable today (the auth mutex serializes everything that could
    // delete this record), but if the mutex contract ever loosens, this
    // is where a stranded role/allowedRooms write would land. Roll the
    // mutation back before throwing.
    restorePriorState();
    throw new Error(
      `bootstrap owner promotion: user ${userId} vanished mid-flow; rolled allowedRooms/role back to prior state`,
    );
  }
  return {
    user: updated,
    rollback: restorePriorState,
  };
}

// How a session from this row was signed in. A bootstrap row is the first
// owner's setup claim, the same event as claimOwnership.
function sessionSourceOf(invite: StoredInvite): SessionSource {
  if (invite.bootstrap) return "claim";
  switch (invite.kind) {
    case "self":
      return "device";
    case "email":
    case "confirm":
      return "email";
    case "owner":
      return madeByAdminSocket(invite) ? "admin" : "invite";
  }
}

// A session that is not saved yet. Identity is the stable user.id; the
// username on the wire is derived at validate time from the live user record,
// so a later rename flows through automatically.
export function newSession(
  userId: string,
  source: SessionSource,
  userAgent: string | null,
): { rawSessionId: string; session: StoredSession } {
  const { raw: rawSessionId, hash, prefix } = randomToken();
  const now = Date.now();
  const rollingTtlMs = 30 * 24 * 60 * 60 * 1000;
  // Session absolute cap is 1 year. This is a deliberate
  // usability/security trade-off: the cookie carries HttpOnly,
  // SameSite=Lax, Secure-on-HTTPS, host-only scope, and a
  // per-message server-side recheck that propagates a revoke
  // within ~1s, so the residual risk of a long session is
  // dominated by shared-device scenarios where the user forgot to
  // sign out (covered in the security audit's external-access
  // analysis under "session lifetime on shared devices"). The
  // 30-day rolling refresh still evicts truly idle sessions long
  // before the absolute cap fires; the absolute cap exists as a
  // hard upper bound for sessions kept warm by continued use.
  const absoluteTtlMs = 365 * 24 * 60 * 60 * 1000;
  const session: StoredSession = {
    sessionIdHash: hash,
    sessionPrefix: prefix,
    userId,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: now + rollingTtlMs,
    absoluteExpiresAt: now + absoluteTtlMs,
    userAgent,
    source,
  };
  return { rawSessionId, session };
}

// Accept an invite token. A sign-in link binds the new session to its member
// (resolved by id, so a rename between mint and accept is harmless) and
// never creates one. Legacy rows that create a member: a bootstrap invite
// and an unnamed new-member invite need `chosenName`.
export async function acceptInvite(
  rawToken: string,
  ctx: {
    userAgent: string | null;
    chosenName?: string | null;
    language?: string | null;
  },
): Promise<AcceptOk | AcceptErr> {
  return mutate(() => {
    ensureLoaded();
    const hash = hashOf(rawToken);
    const invite = invites!.get(hash);
    if (!invite) return { ok: false, error: "not_found" };
    // Constant-time check to guard against any path where the Map.get had
    // accepted via prefix matching in the future.
    if (!safeHashEq(invite.tokenHash, hash))
      return { ok: false, error: "not_found" };
    // A wall row signs in only through its code (peekInvite).
    if (invite.kind === "email") return { ok: false, error: "not_found" };
    return acceptRow(invite, ctx);
  });
}

// The accept of one row, found by its token (acceptInvite) or by the asking
// browser's pending cookie (acceptEmailCode). Caller holds the mutex.
function acceptRow(
  invite: StoredInvite,
  ctx: {
    userAgent: string | null;
    chosenName?: string | null;
    language?: string | null;
  },
): AcceptOk | AcceptErr {
  if (invite.consumed) return { ok: false, error: "consumed" };
  if (invite.expiresAt < Date.now()) return { ok: false, error: "expired" };

  // Bootstrap invites are stale the moment an owner exists. Rechecked
  // under the mutex so concurrent acceptances serialize: if a sibling
  // bootstrap accept just minted an owner, this one fails closed. Sweep
  // all unconsumed bootstrap invites in the same mutation so the next
  // attempt sees them as `consumed` rather than retracing this check.
  if (invite.bootstrap && hasOwner()) {
    markAllUnconsumedBootstrapInvitesConsumed();
    return { ok: false, error: "owner_exists" };
  }

  const target = inviteTarget(invite);
  if (target === "gone") return { ok: false, error: "not_found" };
  if (!addressStillHeld(invite)) return { ok: false, error: "not_found" };
  if (!letsLink(invite)) return { ok: false, error: "not_found" };
  if (invite.kind === "email" && !emailLinkUsable(invite, target))
    return { ok: false, error: "not_found" };
  // The accept page asks for a language on a legacy new-member invite and
  // on an owner-created member's first sign-in.
  const asksLanguage = !!invite.newUser || !!target?.pendingSignIn;
  if (
    asksLanguage &&
    ctx.language != null &&
    !SUPPORTED_LANGUAGES.some((l) => l.code === ctx.language)
  )
    return { ok: false, error: "invalid_language" };
  // An unnamed invite asks the recipient for their display name.
  let chosenName: string | null = target ? target.name : invite.username;
  if (target) {
    if (target.role !== invite.role)
      return { ok: false, error: "role_mismatch" };
  } else if (invite.username === null) {
    const raw = (ctx.chosenName ?? "").trim();
    if (!raw) return { ok: false, error: "needs_name" };
    // Cheap shape check; mirrors the constraints implicit elsewhere in the
    // codebase (display names sent to other agents, used as map keys, etc).
    if (raw.length > 64) return { ok: false, error: "invalid_name" };
    if (!/^[\p{L}\p{N} ._'-]+$/u.test(raw))
      return { ok: false, error: "invalid_name" };
    chosenName = raw;
  }
  if (!chosenName) return { ok: false, error: "invalid_name" };

  // The use of this link ends the member's refusal (adminLinkUsed).
  if (target && sessionSourceOf(invite) === "admin") endBeforeReturn(target.id);

  // Idempotent upsert of user record. The role-preservation rule applies
  // to *member* invites: accepting one for an existing user must not flip
  // their role. Bootstrap is the one exception - it's the first-owner
  // recovery / pre-auth-migration path. If no owner exists and a
  // bootstrap invite is being accepted, promote the chosen user (creating
  // them if needed, or promoting an existing pre-auth member record).
  //
  // For the bootstrap branch we capture a rollback closure from
  // commitBootstrapOwnerUser. Without it, a downstream persist failure
  // (invite-consumed write or session create+persist) would leave the
  // office with an owner record but no session, and the Step-1
  // owner_exists guard would block recovery on retry.
  let userRecord = target ?? getUserByName(chosenName);
  if (invite.newUser && (userRecord || isRemovedMemberName(chosenName)))
    return { ok: false, error: "name_taken" };
  let userRollback: (() => void) | null = null;
  let confirmedAddress = false;
  if (target) {
    userRecord = target;
    // A link bound to an address (a wall link, or an owner link mailed
    // from Create member) confirms a never-signed-in member's address,
    // before the first sign-in mark clears. A confirm row confirms for any
    // member (task ad870d94: a member with no session, for example a
    // restored one, signs in with it). If the confirm cannot be saved, the
    // member still signs in (they opened the mail) and the address stays
    // unconfirmed; a never-signed-in member keeps the mark, so the wall
    // still matches the address and they can try again. The language they
    // chose is stored either way.
    if (
      invite.addressHash &&
      (target.pendingSignIn || invite.kind === "confirm")
    ) {
      try {
        confirmedAddress = confirmMemberEmail(target.id, invite.addressHash);
      } catch {
        confirmedAddress = false;
      }
      if (!confirmedAddress)
        console.error(
          "[auth] a sign-in email link signed in, but its address was not confirmed",
        );
    }
    const keepFirstSignIn =
      !!target.pendingSignIn && !!invite.addressHash && !confirmedAddress;
    userRollback = completeFirstSignIn(
      target.id,
      ctx.language as SupportedLanguageCode | null | undefined,
      keepFirstSignIn,
    );
  } else if (invite.bootstrap) {
    const committed = commitBootstrapOwnerUser(chosenName);
    userRecord = committed.user;
    userRollback = committed.rollback;
  } else if (!userRecord) {
    // Legacy new-member invite (the only other row kind that reaches here).
    // An owner invite seeds EMPTY grants (rule covers owner access)
    // but notifRooms from current rooms (so the new owner is notified for
    // their office by default). A member invite seeds allowedRooms from the
    // grants the owner attached at mint time (pruned to rooms that still
    // exist - a room can be deleted between mint and accept); claimUser then
    // seeds notifRooms from those grants. A grant-less member invite lands on
    // the [] defaults - no grants, no notifs - until an owner grants access
    // or they create a room.
    const liveRooms = new Set(snapshotRoomIds());
    const grantRooms = (invite.allowedRooms ?? []).filter((id) =>
      liveRooms.has(id),
    );
    userRecord = claimUser(chosenName, {
      role: invite.role,
      language:
        (ctx.language as SupportedLanguageCode | null | undefined) ??
        invite.language,
      memberPrompt: invite.memberPrompt,
      ...(invite.role === "owner" ? { notifRooms: snapshotRoomIds() } : {}),
      ...(invite.role === "member" && grantRooms.length > 0
        ? { allowedRooms: grantRooms }
        : {}),
    });
    // Retry must still be able to create the user if persistence fails below.
    const createdId = userRecord.id;
    userRollback = () => {
      deleteUserById(createdId);
    };
  }

  const { rawSessionId, session } = newSession(
    userRecord.id,
    sessionSourceOf(invite),
    ctx.userAgent,
  );
  const sessionHash = session.sessionIdHash;
  const now = session.createdAt;

  // Fail-closed ordering: persist the invite-consumed flag BEFORE the
  // session. If we issued a cookie but the invite stayed live, the
  // bearer URL would still be redeemable for a second session - the
  // worse failure mode. The downside of this ordering is that on a rare
  // mid-flow disk failure the invite ends up consumed without a session
  // having been created (the user re-clicks and sees 410); we accept
  // that UX cost to preserve the one-time-bearer guarantee.
  const prevConsumed = invite.consumed;
  invite.consumed = true;
  invite.consumedAt = now;
  try {
    persistInvites();
  } catch (err) {
    invite.consumed = prevConsumed;
    invite.consumedAt = null;
    // Roll back the bootstrap user mutation too (created owner or
    // promoted member). Without this, a persist failure here would
    // strand the office with an owner on disk and no session.
    if (userRollback) userRollback();
    throw err;
  }
  // Before the session, as company-sign-in/rules.ts orders it.
  if (session.source === "admin") adminLinkUsed(userRecord.id);
  sessions!.set(sessionHash, session);
  try {
    persistSessions();
  } catch (err) {
    // Session-persist failure: roll the session out of memory AND roll
    // the invite back to unconsumed so the user can retry. If the
    // invite-revert write also fails we have a permanently-consumed
    // invite with no usable session - catastrophic but isolated: log
    // loudly, propagate to the caller, the user sees 500 and the owner
    // mints a fresh invite.
    sessions!.delete(sessionHash);
    invite.consumed = prevConsumed;
    invite.consumedAt = null;
    try {
      persistInvites();
    } catch (revertErr) {
      console.error(
        "[auth] catastrophic: invite consumed on disk but session " +
          "persist + revert both failed; this invite is now permanently " +
          "unusable. Mint a replacement.",
        err,
        revertErr,
      );
    }
    // Bootstrap owner rollback fires regardless of the invite-revert
    // outcome - the office state on disk must not be left with an
    // owner record but no session.
    if (userRollback) userRollback();
    throw err;
  }

  // Spent: the code of the same mail goes with the link.
  dropCodeBindings([invite.tokenHash]);

  // Fire the post-accept hook so the dispatcher in isomux-office.ts can fan an
  // updated invite/session list out to owner WSes. Without this, a
  // browser that minted the invite while a *separate* browser opens
  // /auth/accept would never see its Access pane refresh - that flow
  // doesn't touch the WS dispatch path and was the gap in the
  // earlier "real-time invites" fix (which only covered reconnect).
  try {
    onInviteConsumedHook();
  } catch (err) {
    console.error("[auth] onInviteConsumedHook threw:", err);
  }

  // Sweep any sibling bootstrap invites now that this office has an owner.
  if (invite.bootstrap) {
    markAllUnconsumedBootstrapInvitesConsumed();
  }

  return {
    ok: true,
    rawSessionId,
    expiresAt: session.expiresAt,
    absoluteExpiresAt: session.absoluteExpiresAt,
    username: userRecord.name,
    role: userRecord.role,
    isBootstrap: invite.bootstrap,
    inviteNeedsName: invite.username === null,
    ...(confirmedAddress ? { confirmedAddress: true as const } : {}),
  };
}

export interface ClaimOk {
  ok: true;
  rawSessionId: string;
  expiresAt: number;
  absoluteExpiresAt: number;
  username: string;
}
export interface ClaimErr {
  ok: false;
  error: "owner_exists" | "needs_name" | "invalid_name";
}

// Owner claim used by the setup form (POST /auth/claim and the container
// setup page). The caller checks the setup key (server/setup-key.ts); this
// function is only the auth-state mutation under the mutex. hasOwner() is rechecked inside the mutex so concurrent claim
// attempts serialize and the second one fails closed with owner_exists.
export async function claimOwnership(
  rawChosenName: string,
  ctx: { userAgent: string | null },
): Promise<ClaimOk | ClaimErr> {
  return mutate(() => {
    ensureLoaded();
    if (hasOwner()) {
      // Clear any pre-redesign bootstrap invite rows that might still
      // sit in invites.json; the office is claimed so they're stale.
      markAllUnconsumedBootstrapInvitesConsumed();
      return { ok: false, error: "owner_exists" };
    }
    const chosenName = rawChosenName.trim();
    if (!chosenName) return { ok: false, error: "needs_name" };
    if (chosenName.length > 64) return { ok: false, error: "invalid_name" };
    if (!/^[\p{L}\p{N} ._'-]+$/u.test(chosenName))
      return { ok: false, error: "invalid_name" };

    // Owner-creation via the shared helper. Returns a rollback closure
    // that's invoked if the session create+persist below throws - without
    // it, a session-persist failure would leave the office with an owner
    // record but no session, and the mutex-held owner_exists guard would
    // block recovery on retry.
    const { user: userRecord, rollback } = commitBootstrapOwnerUser(chosenName);

    const { raw: rawSessionId, hash: sessionHash, prefix } = randomToken();
    const now = Date.now();
    const rollingTtlMs = 30 * 24 * 60 * 60 * 1000;
    const absoluteTtlMs = 365 * 24 * 60 * 60 * 1000;
    const session: StoredSession = {
      sessionIdHash: sessionHash,
      sessionPrefix: prefix,
      userId: userRecord.id,
      createdAt: now,
      lastSeenAt: now,
      expiresAt: now + rollingTtlMs,
      absoluteExpiresAt: now + absoluteTtlMs,
      userAgent: ctx.userAgent,
      source: "claim",
    };
    sessions!.set(sessionHash, session);
    try {
      persistSessions();
    } catch (err) {
      sessions!.delete(sessionHash);
      rollback();
      throw err;
    }

    // Sweep any leftover unconsumed bootstrap invites from prior versions
    // now that this office has an owner. Best-effort.
    markAllUnconsumedBootstrapInvitesConsumed();
    ownerClaimedInThisProcess = true;
    // The setup key has no use once an owner exists. A failed delete leaves a
    // dead key file that the next boot removes.
    try {
      discardSetupKey();
    } catch (err) {
      console.error("[auth] could not delete the setup key file:", err);
    }

    return {
      ok: true,
      rawSessionId,
      expiresAt: session.expiresAt,
      absoluteExpiresAt: session.absoluteExpiresAt,
      username: userRecord.name,
    };
  });
}

export function _testResetOwnerClaimedInThisProcess(): void {
  ownerClaimedInThisProcess = false;
}

export type EmailCodeResult =
  | AcceptOk
  | AcceptErr
  | { ok: false; error: "wrong_code" }
  // The code matched in a browser signed in as another member; nothing spent.
  | { ok: false; error: "conflict"; invitee: string };

// POST /auth/email-code (task f483767d). Every refusal before the code
// matches is "wrong_code" and writes nothing, so no binding and a wrong code
// do the same work. The member check comes after the code matched: a wrong
// code never tells who holds an address. A dead code leaves the link working.
// A wall row creates no member (no seat gate); no language is asked, so the
// member's stored language stays.
export async function acceptEmailCode(
  rawPending: string,
  code: string,
  ctx: { userAgent: string | null; sessionUserId: string | null },
): Promise<EmailCodeResult> {
  return mutate(() => {
    ensureLoaded();
    const pendingHash = hashOf(rawPending);
    const codeHash = hashOf(code);
    let key: string | null = null;
    let binding: CodeBinding | null = null;
    for (const [k, b] of codeBindings)
      if (safeHashEq(b.pendingHash, pendingHash)) {
        key = k;
        binding = b;
      }
    const refused = { ok: false as const, error: "wrong_code" as const };
    if (key === null || binding === null) return refused;
    const row = invites!.get(key);
    if (!row || row.kind !== "email") return refused;
    if (row.consumed || row.expiresAt < Date.now()) return refused;
    if (binding.wrongTries >= EMAIL_CODE_WRONG_TRIES) return refused;
    if (!safeHashEq(binding.codeHash, codeHash)) {
      binding.wrongTries++;
      return refused;
    }
    const target = inviteTarget(row);
    if (!target || target === "gone") return refused;
    if (!addressStillHeld(row) || !emailLinkUsable(row, target)) return refused;
    if (ctx.sessionUserId !== null && ctx.sessionUserId !== target.id)
      return { ok: false, error: "conflict", invitee: target.name };
    return acceptRow(row, { userAgent: ctx.userAgent });
  });
}
