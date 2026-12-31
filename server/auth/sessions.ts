// Sessions: validate, list, revoke and end them, and the check that an office
// keeps a signed-in owner.
import type {
  UserRole,
  UserRecord,
  SessionWire,
  SessionContext,
} from "../../shared/types.ts";
import { companyAllows, companyStanding } from "../company-sign-in/accounts.ts";
import { companyContextFor } from "../company-sign-in/settings.ts";
import { getUserById } from "../users.ts";
import {
  ensureLoaded,
  fireSessionsChangedHook,
  forceExpireSocketsForSession,
  hashOf,
  mutate,
  persistSessions,
  type RevokeResult,
  safeHashEq,
  saveEnds,
  sessions,
  type StoredSession,
  unsavedEnds,
} from "./state.ts";

// Whether the caller of a request is still signed in when the request acts:
// the member's record exists and, for a cookie caller, its session is live;
// for another caller, company sign-in did not pause the member.
// A request can finish after an admin revoke or a member delete that started
// once its identity was resolved (the body arrives later).
export function callerLive(
  userId: string | null,
  callerSessionIdHash: string | null | undefined,
): boolean {
  if (!userId || !getUserById(userId)) return false;
  return callerSessionIdHash
    ? isSessionHashLive(callerSessionIdHash)
    : companyStanding(userId) === "open";
}

// The lockout check runs inside mutate(), so two concurrent revokes cannot
// both pass it against the same pre-delete state. Owners see every session,
// so its order against the prefix match leaks nothing.
export async function revokeSessionByPrefix(
  prefix: string,
): Promise<ScopedSessionRevokeResult> {
  return mutate(() => {
    ensureLoaded();
    const matches: string[] = [];
    for (const [k, v] of sessions!) {
      if (v.sessionPrefix === prefix) matches.push(k);
      if (matches.length > 1) break;
    }
    if (matches.length === 0) return "not_found";
    if (matches.length > 1) return "ambiguous";
    const hash = matches[0];
    if (wouldRevokeLeaveOfficeUnreachable(hash)) return "would_strand_office";
    const prev = sessions!.get(hash)!;
    sessions!.delete(hash);
    try {
      persistSessions();
    } catch (err) {
      sessions!.set(hash, prev);
      throw err;
    }
    forceExpireSocketsForSession(hash);
    fireSessionsChangedHook();
    return "ok";
  });
}

export type LogoutResult = "ok" | "not_found" | "would_strand_office";

// Same in-mutex lockout check as revokeSessionByPrefix.
export async function logoutBySessionHash(
  sessionIdHash: string,
): Promise<LogoutResult> {
  return mutate(() => {
    ensureLoaded();
    const prev = sessions!.get(sessionIdHash);
    if (!prev) return "not_found";
    if (wouldRevokeLeaveOfficeUnreachable(sessionIdHash)) {
      return "would_strand_office";
    }
    sessions!.delete(sessionIdHash);
    try {
      persistSessions();
    } catch (err) {
      sessions!.set(sessionIdHash, prev);
      throw err;
    }
    forceExpireSocketsForSession(sessionIdHash);
    fireSessionsChangedHook();
    return "ok";
  });
}

// Evict all active sessions belonging to a user. Called by delete_user so
// the deleted user's open tabs land on the login wall instead of idling
// with an orphaned session that the per-message recheck would only catch
// on the next interaction, and by the admin socket's revoke. Each socket
// gets `session_expired` then close via forceExpireSocketsForSession.
//
// Persist-failure semantics differ from logoutBySessionHash/revokeSessionByPrefix
// on purpose: those are user-requested mutations on otherwise-valid sessions,
// so a disk write failure rolls them back and surfaces the error. Here the
// caller ends authority (a deleted user, an operator's revoke), and a rollback
// would keep it. Log loudly and continue; `saved: false` tells the caller
// the sessions come back at a restart. For a deleted user they sign nobody in
// while there is no record, and endSessionsForRestore ends them before a
// restore.
export async function evictSessionsForUserId(
  userId: string,
): Promise<{ count: number; saved: boolean }> {
  return mutate(() => evictSessionsOf(userId));
}

// Before a removed member comes back: false when the end of their sessions is
// not on disk. The file is always written: validateByHash drops a session with
// no user record from memory only, so an old one can be in the file with no
// session here and no mark in unsavedEnds.
export async function endSessionsForRestore(userId: string): Promise<boolean> {
  return mutate(() => {
    evictSessionsOf(userId);
    unsavedEnds.sessions = true;
    return saveEnds();
  });
}

// The body of evictSessionsForUserId. Caller holds the mutex.
function evictSessionsOf(userId: string): { count: number; saved: boolean } {
  ensureLoaded();
  const hashes: string[] = [];
  for (const [hash, s] of sessions!) {
    if (s.userId === userId) hashes.push(hash);
  }
  if (hashes.length === 0) return { count: 0, saved: true };
  for (const hash of hashes) sessions!.delete(hash);
  // Fail closed: memory and sockets end the sessions now even when the
  // write fails; `saved: false` tells the caller they come back at a restart.
  let saved = true;
  try {
    persistSessions();
  } catch (err) {
    saved = false;
    unsavedEnds.sessions = true;
    console.error(
      `[auth] evictSessionsForUserId persist failed (userId=${userId}, count=${hashes.length}):`,
      err,
    );
  }
  for (const hash of hashes) forceExpireSocketsForSession(hash);
  // Fire once per batch - the broadcast replaces the whole list, so
  // per-hash firing would just be redundant fanout.
  fireSessionsChangedHook();
  return { count: hashes.length, saved };
}

// Validation (per-request hot path: must be O(1), no IO).

export interface SessionLookup {
  sessionIdHash: string;
  // 8-char display prefix, copied from the stored session record. Sent
  // on the wire as `SessionContext.currentSessionPrefix` so the UI can
  // identify the user's own row in the Access pane sessions table.
  sessionPrefix: string;
  // Stable identity. Use this for env selection, agent ownership, and any
  // server-side authority check.
  userId: string;
  // Current display name, resolved from the user record at validation
  // time so a rename propagates without reconnect. Use for message
  // attribution, log stamping, and UI labels - anything where the value
  // is observed at the moment of the action.
  username: string;
  role: UserRole;
  needsRolling: boolean; // caller should persist a refreshed lastSeenAt+expiresAt
  // The session's ABSOLUTE cap (not the rolling expiresAt), so a caller
  // re-issuing the cookie under a different name anchors Max-Age to the same
  // moment the original cookie was anchored to - a migration must never
  // extend a session's life.
  absoluteExpiresAt: number;
}

// Validate a raw session cookie value. Returns null if the cookie is missing,
// unknown, expired (rolling or absolute), or for a user whose record vanished.
// Updates lastSeenAt in memory on every hit; persistence is throttled by the
// caller (we'd hammer disk otherwise).
let lastPersist = 0;
const PERSIST_THROTTLE_MS = 30_000; // re-persist lastSeenAt at most every 30s

// For _testResetState only.
export function resetPersistThrottle(): void {
  lastPersist = 0;
}

export function validateSession(
  rawCookie: string | null,
): SessionLookup | null {
  if (!rawCookie) return null;
  ensureLoaded();
  const hash = hashOf(rawCookie);
  return validateByHash(hash);
}

// Per-message recheck path. WS handlers cache the session hash at upgrade and
// re-validate by hash on every message; this avoids reconstructing the
// (now-discarded) raw cookie and is identical to validateSession otherwise.
export function revalidateByHash(sessionIdHash: string): SessionLookup | null {
  ensureLoaded();
  return validateByHash(sessionIdHash);
}

// Whether a stored session may be honored, as a read only: it never changes
// the store. validateByHash acts on the result, and the bare-name fallback in
// readSessionCookies uses it alone, so both agree on what is live.
type SessionLiveness =
  | { live: true; session: StoredSession; user: UserRecord }
  | { live: false; stale: boolean };

function sessionLiveness(hash: string, now: number): SessionLiveness {
  const session = sessions!.get(hash);
  if (!session) return { live: false, stale: false };
  if (!safeHashEq(session.sessionIdHash, hash)) {
    return { live: false, stale: false };
  }
  if (session.expiresAt < now || session.absoluteExpiresAt < now) {
    return { live: false, stale: true };
  }
  // Resolve user by stable id. delete_user evicts active sessions
  // proactively via evictSessionsForUserId, so this branch is the
  // fallback that catches stale-cookie / stale-disk cases where the
  // user record vanished without the proactive path firing. A rename
  // flows the new display name through without disrupting the session.
  const user = getUserById(session.userId);
  if (!user) return { live: false, stale: true };
  // A pause (company-sign-in/rules.ts). Never stale: a session works again
  // after a hold, and a refusal ends its sessions itself.
  if (!companyAllows(user.id, "session", session.source === "admin"))
    return { live: false, stale: false };
  return { live: true, session, user };
}

// Whether the office session with this hash is live, as a read only: unlike
// revalidateByHash it does not roll the session, touch lastSeenAt or delete it.
export function isSessionHashLive(sessionIdHash: string): boolean {
  ensureLoaded();
  return sessionLiveness(sessionIdHash, Date.now()).live;
}

export function isLiveSession(rawSessionId: string): boolean {
  ensureLoaded();
  return sessionLiveness(hashOf(rawSessionId), Date.now()).live;
}

function validateByHash(hash: string): SessionLookup | null {
  const now = Date.now();
  const liveness = sessionLiveness(hash, now);
  if (!liveness.live) {
    if (!liveness.stale) return null;
    // Expired, or the user record was removed (the session is orphaned and
    // unsafe to honor). Memory changed even though we don't persist here
    // (hot-path: the throttled-persist further down covers steady-state
    // drift); the owner UI still wants the row removed from its sessions
    // table.
    sessions!.delete(hash);
    forceExpireSocketsForSession(hash);
    fireSessionsChangedHook();
    return null;
  }
  const { session, user } = liveness;
  const rollingTtlMs = 30 * 24 * 60 * 60 * 1000;
  const newExpires = Math.min(now + rollingTtlMs, session.absoluteExpiresAt);
  let needsRolling = false;
  if (newExpires > session.expiresAt + 60_000) {
    session.expiresAt = newExpires;
    needsRolling = true;
  }
  session.lastSeenAt = now;
  // Throttled rolling persist on the hot path. Failures here are non-fatal
  // (the in-memory state is the authoritative read source until restart),
  // and propagating would block validation on a disk hiccup. Log and move
  // on; the next successful write picks up the latest state.
  if (now - lastPersist > PERSIST_THROTTLE_MS) {
    lastPersist = now;
    try {
      persistSessions();
    } catch (err) {
      console.error("[auth] throttled sessions persist failed:", err);
    }
  }
  return {
    sessionIdHash: hash,
    sessionPrefix: session.sessionPrefix,
    userId: user.id,
    username: user.name,
    role: user.role,
    needsRolling,
    absoluteExpiresAt: session.absoluteExpiresAt,
  };
}

function toSessionWire(v: StoredSession): SessionWire {
  // Display name is derived from the user record at wire-formatting time.
  // If the user has been deleted, fall back to "(deleted)" so the row
  // still renders before the orphan-session sweeper evicts it on the
  // next request.
  const user = getUserById(v.userId);
  return {
    sessionPrefix: v.sessionPrefix,
    userId: v.userId,
    username: user?.name ?? "(deleted)",
    createdAt: v.createdAt,
    lastSeenAt: v.lastSeenAt,
    expiresAt: v.expiresAt,
    absoluteExpiresAt: v.absoluteExpiresAt,
    userAgent: v.userAgent,
    device: v.device ?? null,
    ...(v.source ? { source: v.source } : {}),
  };
}

// Called from the presence_update path with an already-sanitized non-empty
// label. Returns true only when the stored value actually changed, so the
// caller can fan out sessions_active_list conditionally. Persist failures are
// non-fatal (same posture as the rolling lastSeen persist): the in-memory
// value is authoritative until restart, and the next successful sessions
// write picks it up.
export function noteSessionDeviceByHash(
  sessionIdHash: string,
  device: string,
): boolean {
  ensureLoaded();
  const session = sessions!.get(sessionIdHash);
  if (!session) return false;
  if ((session.device ?? null) === device) return false;
  session.device = device;
  try {
    persistSessions();
  } catch (err) {
    console.error("[auth] device-label sessions persist failed:", err);
  }
  return true;
}

// The display prefix of a stored session, or null. A read only.
export function sessionPrefixOfHash(sessionIdHash: string): string | null {
  ensureLoaded();
  return sessions!.get(sessionIdHash)?.sessionPrefix ?? null;
}

export function listActiveSessions(): SessionWire[] {
  ensureLoaded();
  const now = Date.now();
  const result: SessionWire[] = [];
  for (const v of sessions!.values()) {
    if (v.expiresAt < now || v.absoluteExpiresAt < now) continue;
    result.push(toSessionWire(v));
  }
  return result.sort((a, b) => b.lastSeenAt - a.lastSeenAt);
}

// Self-scoped session list for the member UI. Filters by stable userId
// (StoredSession.userId is rename-stable) so a member can see and
// revoke their own devices without leaking other users' sessions.
export function listActiveSessionsForUserId(userId: string): SessionWire[] {
  ensureLoaded();
  const now = Date.now();
  const result: SessionWire[] = [];
  for (const v of sessions!.values()) {
    if (v.expiresAt < now || v.absoluteExpiresAt < now) continue;
    if (v.userId !== userId) continue;
    result.push(toSessionWire(v));
  }
  return result.sort((a, b) => b.lastSeenAt - a.lastSeenAt);
}

// Session revoke result: RevokeResult plus "would_strand_office" when the
// revoke would leave the office with no active owner session.
export type ScopedSessionRevokeResult = RevokeResult | "would_strand_office";

// Same atomic find-check-delete pattern as the scoped invite revoker.
// Identity is by stable userId (StoredSession.userId), so a rename does
// not affect the scope check. The lockout-prevention check runs ONLY
// after the row has been confirmed to belong to the caller - that
// ordering is load-bearing for confidentiality: running it on any
// prefix (as a precheck outside the scope test) would let a member
// probe whether a foreign prefix corresponds to the last owner
// session, since the "blocked" response would diverge from
// "not_found". Sockets bound to the revoked session are force-closed
// inside the same mutate so the disconnect cannot precede the
// persisted revoke.
export async function revokeActiveSessionByPrefixForUserId(
  prefix: string,
  userId: string,
): Promise<ScopedSessionRevokeResult> {
  return mutate(() => {
    ensureLoaded();
    const now = Date.now();
    const matches: string[] = [];
    for (const [k, v] of sessions!) {
      if (v.sessionPrefix !== prefix) continue;
      if (v.expiresAt < now || v.absoluteExpiresAt < now) continue;
      matches.push(k);
      if (matches.length > 1) break;
    }
    if (matches.length === 0) return "not_found";
    if (matches.length > 1) return "ambiguous";
    const hash = matches[0];
    const row = sessions!.get(hash)!;
    if (row.userId !== userId) return "not_found";
    // Confidentiality-critical: this check is *after* the scope test
    // so a foreign last-owner prefix can never produce a divergent
    // response. For a member whose role hasn't changed since WS open
    // it's a no-op (their session can't be owner-bearing); the check
    // exists for the in-flight promotion case.
    if (wouldRevokeLeaveOfficeUnreachable(hash)) {
      return "would_strand_office";
    }
    sessions!.delete(hash);
    try {
      persistSessions();
    } catch (err) {
      sessions!.set(hash, row);
      throw err;
    }
    forceExpireSocketsForSession(hash);
    fireSessionsChangedHook();
    return "ok";
  });
}

export function sessionContextFor(
  lookup: SessionLookup,
  connectionId: string,
): SessionContext {
  return {
    userId: lookup.userId,
    username: lookup.username,
    role: lookup.role,
    currentSessionPrefix: lookup.sessionPrefix,
    // Per-WS id (live-avatars). The caller owns the connectionId since
    // it's set at WS upgrade time; auth.ts deliberately stays agnostic
    // about the per-connection slot on WsData.
    connectionId,
    ...companyContextFor(lookup.role),
  };
}

// Lockout-prevention helpers
//
// The invariant: the office must always retain at least one owner-role
// user with at least one active session, so an operator can recover
// from inside the browser. Without this, revoking the last owner's last
// session locks the office out (hasOwner() stays true, so the pre-claim
// form never reappears; only shell access can restore).
//
// Centralized here because session revoke, logout, and the demote and
// delete of an owner enforce it, each inside its own mutate() so concurrent
// calls cannot both pass it.

// True if revoking the given session hash would leave the office with
// zero active owner sessions. Used by both session revoke and logout -
// they're the same operation from the lockout-prevention perspective.
// Call it only inside mutate().
export function wouldRevokeLeaveOfficeUnreachable(
  sessionIdHash: string,
): boolean {
  ensureLoaded();
  const target = sessions!.get(sessionIdHash);
  if (!target) return false; // revoking nothing can't lock anyone out
  const targetUser = getUserById(target.userId);
  if (targetUser?.role !== "owner") return false; // target isn't owner-bearing
  for (const hash of sessions!.keys())
    if (hash !== sessionIdHash && ownerSignedIn(hash)) return false;
  return true;
}

// The owner whose session works now. A paused one's does not
// (company-sign-in/rules.ts): it is no way back in.
function ownerSignedIn(hash: string): string | null {
  const found = sessionLiveness(hash, Date.now());
  return found.live && found.user.role === "owner" ? found.user.id : null;
}

// The same check for the member's own live session with this prefix: false
// when the member has no such session. Never another member's session that
// shares the prefix.
export function wouldRevokeMemberSessionStrandOffice(
  userId: string,
  prefix: string,
): boolean {
  ensureLoaded();
  const now = Date.now();
  for (const [hash, s] of sessions!) {
    if (s.userId !== userId || s.sessionPrefix !== prefix) continue;
    if (s.expiresAt < now || s.absoluteExpiresAt < now) continue;
    return wouldRevokeLeaveOfficeUnreachable(hash);
  }
  return false;
}

// True if taking the owner role from this user (demote or delete) would
// leave the office with zero active owner sessions: the user is an owner
// with an active session, and no other owner has one. An office where no
// owner is signed in is already unreachable, so a user with no session
// returns false. Call it only inside mutate().
export function wouldRemovingOwnerStrandOffice(userId: string): boolean {
  ensureLoaded();
  if (getUserById(userId)?.role !== "owner") return false;
  let targetSignedIn = false;
  for (const hash of sessions!.keys()) {
    const owner = ownerSignedIn(hash);
    if (owner === userId) targetSignedIn = true;
    else if (owner) return false;
  }
  return targetSignedIn;
}

// The same check read through the mutex, for a refusal before any side
// effect. A later removeOwnerUnlessStranding checks again with the write.
export async function ownerRemovalWouldStrandOffice(
  userId: string,
): Promise<boolean> {
  return mutate(() => wouldRemovingOwnerStrandOffice(userId));
}

// Runs the check and `apply` (the record write) in one mutate() link, so a
// concurrent logout or session revoke sees either the owner before the write
// or the user after it. `apply` must be synchronous and must not wait on the
// mutex.
export async function removeOwnerUnlessStranding<T>(
  userId: string,
  apply: () => T,
): Promise<T | "would_strand_office"> {
  return mutate(() =>
    wouldRemovingOwnerStrandOffice(userId)
      ? ("would_strand_office" as const)
      : apply(),
  );
}

// Whether this session ended for good: signed out, revoked, expired, or its
// member is gone. False on a hold, after which it works again.
export function isSessionGone(sessionIdHash: string): boolean {
  ensureLoaded();
  if (!sessions!.has(sessionIdHash)) return true;
  const liveness = sessionLiveness(sessionIdHash, Date.now());
  return !liveness.live && liveness.stale;
}

// Closes the open sockets of the member's sessions that work no more, or not
// for now.
export function closeUnusableSockets(userId: string): void {
  ensureLoaded();
  for (const [hash, { userId: id }] of sessions!)
    if (id === userId && !isSessionHashLive(hash))
      forceExpireSocketsForSession(hash);
}

// In a list, not at the declaration: the word is part of the text that the
// models' fingerprints cover (formal/sources.ts).
export { evictSessionsOf };
