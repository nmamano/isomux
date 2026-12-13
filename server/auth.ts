// Invite + cookie-session auth. State lives in two flat files alongside the
// rest of ~/.isomux/. Both are touched under a single in-process mutex so
// invite acceptance (mark-consumed + upsert-user + create-session) cannot
// interleave with concurrent acceptances of the same token.
//
// Threat model and the security stance for each primitive are documented at
// the relevant operation.

import { join } from "path";
import { STATE_ROOT } from "./config.ts";
import { existsSync, readFileSync } from "fs";
import { randomBytes, createHash, timingSafeEqual } from "crypto";
import type {
  UserRole,
  UserRecord,
  InviteWire,
  InviteKind,
  SessionSource,
  SessionWire,
  SessionContext,
} from "../shared/types.ts";
import { atomicWriteFileSync } from "./persistence.ts";
import {
  addressHash,
  confirmMemberEmail,
  getMemberEmail,
  removeMemberEmail,
} from "./mail/member-emails.ts";
import { isRemovedMemberName } from "./removed-members.ts";
import { discardSetupKey } from "./setup-key.ts";
import { officeIdFile, readOrCreateOfficeId } from "./office-id.ts";
import {
  EMAIL_CODE_WRONG_TRIES,
  codeBindings,
  dropCodeBindings,
  emailCodeOf,
  type CodeBinding,
} from "./mail/email-code.ts";
import {
  SUPPORTED_LANGUAGES,
  type SupportedLanguageCode,
} from "../shared/languages.ts";
import {
  claimUser,
  completeFirstSignIn,
  deleteUserById,
  getUserById,
  getUserByName,
  hasOwner,
  updateUserById,
} from "./users.ts";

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

const ISOMUX_DIR = STATE_ROOT;
const INVITES_FILE = join(ISOMUX_DIR, "invites.json");
const SESSIONS_FILE = join(ISOMUX_DIR, "sessions.json");

// Raw tokens never persist.
interface StoredInvite {
  tokenHash: string; // sha256(rawToken) hex; the map key duplicates this for convenience
  tokenPrefix: string; // first 8 chars of the raw base64url token, kept clear for UI
  // What the link is for; a mint replaces only the member's rows of its kind.
  kind: InviteKind;
  // confirm (and, later, email) rows: sha256 of the address the link was
  // mailed to (server/mail/member-emails.ts addressHash). The link confirms
  // only while the member still holds that exact address.
  addressHash?: string;
  // The member a sign-in link signs in as. Rename-proof: accept resolves the
  // current name from this id. Absent only on legacy new-member and bootstrap
  // rows; loadInvitesFromDisk binds the other legacy rows at boot.
  userId?: string;
  // Name at mint time; on legacy rows the binding itself. null when the
  // invitee chooses their name (legacy new-member and bootstrap invites).
  username: string | null;
  // Legacy new-member invite (minted before members were created up front):
  // accepting it creates the member. No path mints these anymore.
  newUser?: true;
  label?: string;
  language?: SupportedLanguageCode | null;
  memberPrompt?: string | null;
  role: UserRole;
  createdBy: string | null; // null for bootstrap
  createdAt: number;
  expiresAt: number;
  consumed: boolean;
  consumedAt: number | null;
  bootstrap: boolean;
  // Legacy new-member invites only: room grants that seed the created
  // record's allowedRooms on accept.
  allowedRooms?: string[];
}

interface StoredSession {
  sessionIdHash: string; // sha256(rawSessionId) hex
  sessionPrefix: string; // first 8 chars of the raw base64url id, kept clear for UI
  // Stable user identity. `userId` is authoritative for who owns the
  // session; the display name is resolved from the user record at
  // validation time, so a rename flows through to all in-flight sessions
  // automatically. Legacy on-disk sessions carry `username` instead; the
  // loader resolves them to userId via getUserByName.
  userId: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  absoluteExpiresAt: number;
  userAgent: string | null;
  // Last-known device label (client-supplied via presence_update, already
  // sanitized there: trimmed, capped, empty→null). LAST NON-NULL WINS: a tab
  // that hasn't named its device never erases a previously learned label -
  // one session is one device, so the label is expected to be stable.
  // Optional on disk (absent on legacy rows → null on the wire).
  device?: string | null;
  // How the session was signed in; absent on rows older than the field.
  source?: SessionSource;
}

// Module state is mutated only under `mutate()`.
let invites: Map<string, StoredInvite> | null = null;
let sessions: Map<string, StoredSession> | null = null;
// A Render setup claim happens before the office server boots, so its normal
// owner-created hook does not exist yet. The boot path consumes this flag and
// runs the same onboarding seed. A normal HTTP claim consumes it in that hook.
let ownerClaimedInThisProcess = false;

export function takeOwnerClaimedInThisProcess(): boolean {
  const claimed = ownerClaimedInThisProcess;
  ownerClaimedInThisProcess = false;
  return claimed;
}

// Mutex: a chain of promises. Each `mutate` awaits the previous link before
// running, so concurrent invite acceptances and revocations serialize. The
// chain lives at module scope so it survives across the call sites we care
// about (HTTP handlers, WS handlers, bootstrap).
let mutexTail: Promise<unknown> = Promise.resolve();
function mutate<T>(fn: () => Promise<T> | T): Promise<T> {
  const run = mutexTail.then(() => fn());
  // Swallow errors on the tail so a thrown caller doesn't poison the chain.
  mutexTail = run.catch(() => undefined);
  return run;
}

const INVITE_KINDS: ReadonlySet<unknown> = new Set<InviteKind>([
  "owner",
  "self",
  "email",
  "confirm",
]);
const SESSION_SOURCES: ReadonlySet<unknown> = new Set<SessionSource>([
  "invite",
  "device",
  "email",
  "admin",
  "claim",
]);

// The kind of a row with no kind, or with a value this version does not know
// (a hand edit, a file from a newer version): an unknown kind would escape
// every same-kind compare and live on beside its replacement. Before kinds,
// only the lifetime told a New device link from an owner's link; a wrong
// guess only leaves one extra legacy link until it expires.
function legacyInviteKind(v: StoredInvite): InviteKind {
  return v.expiresAt - v.createdAt === SELF_INVITE_TTL_MS ? "self" : "owner";
}

// True once loadInvitesFromDisk has bound or dropped a legacy row;
// ensureLoaded() persists the result once, like sessionsNeedsPersist below.
let invitesNeedsPersist = false;

// Legacy sign-in links for existing members (recovery, self-invite,
// owner-login rows minted before StoredInvite.userId) carry only a username.
// The load binds each to the userId that name has NOW - at boot, before any
// member edit can run - so a later rename or name reuse cannot redirect it.
// A row whose name resolves to nobody is dropped: accept then shows the
// invalid-link page. After the load, accept resolves these rows only by id.
// Legacy new-member and bootstrap rows create their member and stay as-is.
function loadInvitesFromDisk(): Map<string, StoredInvite> {
  const map = new Map<string, StoredInvite>();
  try {
    if (!existsSync(INVITES_FILE)) return map;
    const raw = readFileSync(INVITES_FILE, "utf-8");
    if (!raw.trim()) return map;
    const parsed = JSON.parse(raw) as Record<string, StoredInvite>;
    let bound = 0;
    let dropped = 0;
    let kinded = 0;
    for (const [k, raw] of Object.entries(parsed)) {
      if (!raw || typeof raw.tokenHash !== "string") continue;
      let v = raw;
      if (!INVITE_KINDS.has(v.kind)) {
        v = { ...v, kind: legacyInviteKind(v) };
        kinded++;
      }
      if (!v.userId && !v.newUser && !v.bootstrap) {
        const user = getUserByName(v.username);
        if (!user) {
          dropped++;
          continue;
        }
        map.set(k, { ...v, userId: user.id });
        bound++;
        continue;
      }
      map.set(k, v);
    }
    if (bound || dropped) {
      console.log(
        `[migration] invites: bound ${bound} legacy sign-in link(s) to userId, dropped ${dropped} with no matching member`,
      );
      invitesNeedsPersist = true;
    }
    if (kinded) {
      console.log(
        `[migration] invites: gave ${kinded} sign-in link(s) a kind by their lifetime`,
      );
      invitesNeedsPersist = true;
    }
  } catch (err) {
    console.error("Failed to load invites.json:", err);
  }
  return map;
}

// True once loadSessionsFromDisk has migrated at least one session out of
// the legacy `username` schema. ensureLoaded() observes this and forces a
// persist on the first call so the upgraded shape sticks on disk; without
// it the migration logic would run every boot (idempotent but noisy in
// logs and disk-traffic on busy servers).
let sessionsNeedsPersist = false;

function loadSessionsFromDisk(): Map<string, StoredSession> {
  const map = new Map<string, StoredSession>();
  try {
    if (!existsSync(SESSIONS_FILE)) return map;
    const raw = readFileSync(SESSIONS_FILE, "utf-8");
    if (!raw.trim()) return map;
    // Legacy sessions carried `username` as the identity field; new
    // sessions carry `userId`. The loader migrates the legacy shape by
    // resolving username → user.id via getUserByName, and evicts any
    // session whose username no longer matches a known user.
    type AnySession = Partial<StoredSession> & {
      username?: string;
    };
    const parsed = JSON.parse(raw) as Record<string, AnySession>;
    let migrated = 0;
    let evicted = 0;
    for (const [k, v] of Object.entries(parsed)) {
      if (!v || typeof v.sessionIdHash !== "string") continue;
      if (typeof v.userId === "string" && v.userId) {
        // Already in new shape. Rebuilt field by field, so a stale username
        // or any other junk is dropped; a source this version does not know
        // is dropped too.
        map.set(k, {
          sessionIdHash: v.sessionIdHash,
          sessionPrefix: v.sessionPrefix ?? "",
          userId: v.userId,
          createdAt: v.createdAt ?? Date.now(),
          lastSeenAt: v.lastSeenAt ?? Date.now(),
          expiresAt: v.expiresAt ?? 0,
          absoluteExpiresAt: v.absoluteExpiresAt ?? 0,
          userAgent: v.userAgent ?? null,
          ...(typeof v.device === "string" && v.device
            ? { device: v.device }
            : {}),
          ...(SESSION_SOURCES.has(v.source) ? { source: v.source } : {}),
        });
        continue;
      }
      if (typeof v.username !== "string") continue;
      const owner = getUserByName(v.username);
      if (!owner) {
        evicted++;
        console.log(
          `[migration] evicting session ${v.sessionPrefix ?? "?"}… (username="${v.username}" no longer maps to a user record)`,
        );
        continue;
      }
      map.set(k, {
        sessionIdHash: v.sessionIdHash,
        sessionPrefix: v.sessionPrefix ?? "",
        userId: owner.id,
        createdAt: v.createdAt ?? Date.now(),
        lastSeenAt: v.lastSeenAt ?? Date.now(),
        expiresAt: v.expiresAt ?? 0,
        absoluteExpiresAt: v.absoluteExpiresAt ?? 0,
        userAgent: v.userAgent ?? null,
      });
      migrated++;
    }
    if (migrated || evicted) {
      console.log(
        `[migration] sessions: migrated ${migrated} to userId, evicted ${evicted} orphans`,
      );
      sessionsNeedsPersist = true;
    }
  } catch (err) {
    console.error("Failed to load sessions.json:", err);
  }
  return map;
}

// Auth state mutations must surface persistence failures to the caller so
// the caller can roll back in-memory state. Swallowing here would let
// accept/mint/revoke report success while disk diverges from memory - on
// the next restart the user would be locked out (consumed invite + lost
// session) or able to reuse a "revoked" invite.
function persistInvites() {
  if (!invites) return;
  const obj: Record<string, StoredInvite> = {};
  for (const [k, v] of invites) obj[k] = v;
  atomicWriteFileSync(INVITES_FILE, JSON.stringify(obj, null, 2));
}

function persistSessions() {
  if (!sessions) return;
  const obj: Record<string, StoredSession> = {};
  for (const [k, v] of sessions) obj[k] = v;
  atomicWriteFileSync(SESSIONS_FILE, JSON.stringify(obj, null, 2));
}

// Boot hook: load (and so migrate) the auth state before the office serves
// any request. bootPrelude calls it, so legacy sign-in links bind to ids
// before a member edit can rename anyone. Throws, stopping the boot, when the
// binding cannot be saved.
export function loadAuthState(): void {
  ensureLoaded();
}

function ensureLoaded() {
  if (invites === null) {
    invites = loadInvitesFromDisk();
    if (invitesNeedsPersist) {
      // The id binding must be on disk before anything can rename a member:
      // otherwise the next boot re-binds by the then-current name. A failed
      // save throws (bootPrelude aborts the boot) and leaves the store
      // unloaded, so any retry re-runs the binding and the save.
      try {
        persistInvites();
      } catch (err) {
        invites = null;
        throw new Error(
          `[migration] could not save the legacy sign-in link binding to invites.json; refusing to start: ${(err as Error).message}`,
          { cause: err },
        );
      }
      invitesNeedsPersist = false;
    }
  }
  if (sessions === null) {
    sessions = loadSessionsFromDisk();
    // If the loader migrated any sessions out of the legacy `username`
    // schema, force a persist now so disk picks up the upgraded shape
    // and the next boot doesn't re-run the same migration.
    if (sessionsNeedsPersist) {
      sessionsNeedsPersist = false;
      try {
        persistSessions();
      } catch (err) {
        console.error("[migration] post-load sessions persist failed:", err);
      }
    }
  }
}

// Hooks for the dispatcher to be notified of acceptance events. Used so
// isomux-office.ts can broadcast updated invite/session lists to owner WSes when
// an invite is consumed via HTTP (which never touches the WS dispatch
// path and therefore wouldn't otherwise trigger a fan-out). Defaults to
// no-op so auth.ts stays standalone; isomux-office.ts overrides at boot.

let onInviteConsumedHook: () => void = () => {};

export function setOnInviteConsumed(cb: () => void): void {
  onInviteConsumedHook = cb;
}

// Fired whenever the active-sessions set changes via server-initiated
// invalidation: revoke, logout, evict-after-delete, hot-path expiry,
// hot-path orphan cleanup. The dispatcher wires this to broadcast a
// fresh sessions_active_list to owners so their AccessPane sessions
// table stays current without each call site having to remember.
// Mirrors setOnInviteConsumed; bare signal because the broadcast fans
// out the full filtered list via listActiveSessions().
let onSessionsChangedHook: () => void = () => {};

export function setOnSessionsChanged(cb: () => void): void {
  onSessionsChangedHook = cb;
}

// Wrap the broadcast call so a hook exception (network, serialization)
// cannot fail the auth mutation that triggered it. Logs and continues.
function fireSessionsChangedHook(): void {
  try {
    onSessionsChangedHook();
  } catch (err) {
    console.error("[auth] onSessionsChangedHook threw:", err);
  }
}

const TOKEN_BYTES = 32; // 256 bits of entropy
const PREFIX_LEN = 8;

function randomToken(): { raw: string; hash: string; prefix: string } {
  const buf = randomBytes(TOKEN_BYTES);
  const raw = buf.toString("base64url");
  const hash = createHash("sha256").update(raw).digest("hex");
  return { raw, hash, prefix: raw.slice(0, PREFIX_LEN) };
}

function hashOf(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

// Constant-time hex string compare. Inputs must be the same length, which
// they are here (sha256 hex = 64 chars). Guards against timing side channels
// during the Map.get → compare path.
function safeHashEq(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

// WS registry: sessionIdHash → sockets currently authenticated with that
// session. Populated at upgrade; cleared at close. Used to force-close on
// revoke so the WS doesn't keep pumping messages until the next client send.

// The real caller is Bun's ServerWebSocket. The notify-before-close contract
// below relies on `send`.
type ClosableSocket = { send: (data: string) => void; close: () => void };
const wsBySession = new Map<string, Set<ClosableSocket>>();

export function registerSocket(sessionIdHash: string, ws: ClosableSocket) {
  let set = wsBySession.get(sessionIdHash);
  if (!set) {
    set = new Set();
    wsBySession.set(sessionIdHash, set);
  }
  set.add(ws);
}

export function unregisterSocket(sessionIdHash: string, ws: ClosableSocket) {
  const set = wsBySession.get(sessionIdHash);
  if (!set) return;
  set.delete(ws);
  if (set.size === 0) wsBySession.delete(sessionIdHash);
}

// Notify-then-close contract for server-initiated session invalidation:
// revoke, logout, expiry, orphan-after-user-delete. The client's WS
// onclose handler (ui/ws.ts) blindly retries on close, so closing without
// `session_expired` first leaves the browser in a 2s reconnect loop
// against a 401-returning upgrade. Sending the message first lets the
// store's reload-to-login effect (ui/store.tsx) take over instead.
// Both operations are best-effort: a send on a closing socket may throw,
// a close on an already-closed socket is benign.
function forceExpireSocketsForSession(sessionIdHash: string) {
  const set = wsBySession.get(sessionIdHash);
  if (!set) return;
  for (const ws of set) {
    try {
      ws.send(JSON.stringify({ type: "session_expired" }));
    } catch {}
    try {
      ws.close();
    } catch {}
  }
  wsBySession.delete(sessionIdHash);
}

// Sign-in link acceptance window. 3 days, fixed for owner-issued links
// (invites.mint). Link URLs are bearer tokens; the shorter the acceptance
// window, the smaller the exposure in browser history, the delivery channel,
// and disk-restorable backups. Owners send links that the recipient often
// opens a day or two later, and 24h expired too many of them; if a link
// expires, the owner mints a fresh one.
export const INVITE_TTL_MS = 3 * 24 * 60 * 60 * 1000;
// Member self-invite (invites.mintSelf) is deliberately tighter than
// the standard 3 days. The use case is "I'm at my laptop, I want to add
// my phone right now" - both devices are physically with the member
// and the link is intended to be clicked within seconds. A 1h window
// is more than enough for the legitimate flow and shrinks the
// bearer-URL exposure window by 72x compared to the standard TTL.
export const SELF_INVITE_TTL_MS = 60 * 60 * 1000;

// createdBy of the links the admin socket mints. A member name cannot hold
// parentheses, so accept can tell these rows apart (session source "admin").
export const ADMIN_CLI_CREATED_BY = "(admin-cli)";

// A sign-in link always targets a member that already exists: accepting it
// never creates a member (members are created by users.create). A mint
// replaces the member's prior outstanding link OF THE SAME KIND, so each
// member has at most one live link per kind (task 3be8a01f): a link asked
// for on the sign-in wall cannot kill the member's New device or owner link.
export interface MintOptions {
  userId: string;
  // Required, so every caller states which of the member's links it replaces.
  kind: InviteKind;
  addressHash?: string;
  createdBy: string | null;
  // Acceptance window. Server-side only, never taken from a client wire:
  // INVITE_TTL_MS for owner-issued links, SELF_INVITE_TTL_MS for self-invites,
  // 15min for the admin-socket owner-login.
  ttlMs: number;
  // The cookie session of the person who asked, or null when no session
  // asked (the admin socket, the email sign-in wall). Required, so every
  // caller states it. A request can finish after an admin revoke or a member
  // delete ended that session: the mint checks it again inside its mutex
  // section and refuses (CALLER_SIGNED_OUT).
  callerSessionIdHash: string | null;
  // Wall rows only: sha256 of the asking browser's pending cookie. The mint
  // then keeps the row's code binding in memory (codeBindings).
  pendingHash?: string;
}

export interface MintResult {
  ok: true;
  rawToken: string;
  invite: StoredInvite;
}
export interface MintErr {
  ok: false;
  error: string;
  code: "USER_NOT_FOUND" | "CALLER_SIGNED_OUT";
}

// True when an invite row signs in as `user`. Every such row carries a
// userId: the load binds legacy rows (loadInvitesFromDisk).
function inviteBelongsTo(v: StoredInvite, user: { id: string }): boolean {
  return v.userId === user.id;
}

// Insert a freshly built row, first removing `removeKeys` in the same
// mutation. A persist failure restores the pre-mint state. Caller holds the
// mutex.
function insertInvite(invite: StoredInvite, removeKeys: string[]): void {
  const removed = removeKeys.map((k) => [k, invites!.get(k)!] as const);
  for (const k of removeKeys) invites!.delete(k);
  invites!.set(invite.tokenHash, invite);
  try {
    persistInvites();
  } catch (err) {
    invites!.delete(invite.tokenHash);
    for (const [k, v] of removed) invites!.set(k, v);
    throw err;
  }
  dropCodeBindings(removeKeys);
}

export async function mintInvite(
  opts: MintOptions,
): Promise<MintResult | MintErr> {
  return mutate(() => {
    ensureLoaded();
    if (
      opts.callerSessionIdHash !== null &&
      !isSessionHashLive(opts.callerSessionIdHash)
    )
      return {
        ok: false,
        error: "unauthenticated",
        code: "CALLER_SIGNED_OUT",
      };
    const user = getUserById(opts.userId);
    if (!user)
      return { ok: false, error: "User not found.", code: "USER_NOT_FOUND" };
    const now = Date.now();
    // Expired rows go too (task 1492af52): a replaced link left behind could
    // be extended back to life once the newer one is revoked.
    const prior: string[] = [];
    for (const [k, v] of invites!) {
      if (v.consumed || v.kind !== opts.kind) continue;
      if (inviteBelongsTo(v, user)) prior.push(k);
    }
    const { raw, hash, prefix } = randomToken();
    const invite: StoredInvite = {
      tokenHash: hash,
      tokenPrefix: prefix,
      kind: opts.kind,
      ...(opts.addressHash ? { addressHash: opts.addressHash } : {}),
      userId: user.id,
      username: user.name,
      role: user.role,
      createdBy: opts.createdBy,
      createdAt: now,
      expiresAt: now + opts.ttlMs,
      consumed: false,
      consumedAt: null,
      bootstrap: false,
    };
    insertInvite(invite, prior);
    if (opts.pendingHash && opts.kind === "email")
      codeBindings.set(hash, {
        pendingHash: opts.pendingHash,
        codeHash: hashOf(emailCodeOf(raw)),
        wrongTries: 0,
      });
    return { ok: true, rawToken: raw, invite };
  });
}

// Remove every outstanding link of a member. users.delete calls it, so a
// link minted before the delete cannot sign in once the record is gone, and
// users.restore, so none comes back with the record.
export async function revokeInvitesForUser(user: {
  id: string;
  name: string;
}): Promise<number> {
  return mutate(() => removeInvitesOf(user));
}

// The body of revokeInvitesForUser. Caller holds the mutex. A persist
// failure restores the rows and throws.
function removeInvitesOf(user: { id: string }): number {
  ensureLoaded();
  const removed: [string, StoredInvite][] = [];
  for (const [k, v] of invites!) {
    if (v.consumed || !inviteBelongsTo(v, user)) continue;
    removed.push([k, v]);
  }
  if (removed.length === 0) return 0;
  for (const [k] of removed) invites!.delete(k);
  try {
    persistInvites();
  } catch (err) {
    for (const [k, v] of removed) invites!.set(k, v);
    throw err;
  }
  dropCodeBindings(removed.map(([k]) => k));
  return removed.length;
}

export interface RevokeSignInsResult<T> {
  sessions: { count: number; saved: boolean };
  links: number;
  linksSaved: boolean;
  email: { removed: boolean; saved: boolean };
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
    return { sessions, links, linksSaved, email, inside: alsoInside() };
  });
}

// Whether the caller of a request is still signed in when the request acts:
// the member's record exists and, for a cookie caller, its session is live.
// A request can finish after an admin revoke or a member delete that started
// once its identity was resolved (the body arrives later).
export function callerLive(
  userId: string | null,
  callerSessionIdHash: string | null | undefined,
): boolean {
  if (!userId || !getUserById(userId)) return false;
  return !callerSessionIdHash || isSessionHashLive(callerSessionIdHash);
}

// Look up an invite without consuming it. Used by GET /i/<token> so link
// previewers / chat unfurlers / browser prefetch don't burn the one-time
// invite - actual consumption happens on the subsequent POST.
export interface InvitePeek {
  language?: SupportedLanguageCode | null;
  newUser?: true;
  // The link signs in an owner-created member who has never signed in: the
  // accept page asks for their language.
  firstSignIn?: true;
  label?: string;
  needsName: boolean; // true for bootstrap or otherwise null-username invites
  // A confirm row: the page confirms this address. A signed-out browser
  // also signs in as the member; a browser signed in as the member only
  // confirms.
  confirm?: { address: string };
  username: string | null;
  role: UserRole;
  bootstrap: boolean;
}
export function peekInvite(rawToken: string):
  | InvitePeek
  | {
      error: "not_found" | "consumed" | "expired" | "owner_exists";
      // An expired or spent link from the wall's email field: its page points
      // back to the wall. Only this flag, never the kind, so nothing else
      // branches on a peek error by kind.
      emailLink?: true;
      // Any error of a confirm row: its page never says invite.
      confirmLink?: true;
    } {
  ensureLoaded();
  if (!rawToken) return { error: "not_found" };
  const hash = hashOf(rawToken);
  const invite = invites!.get(hash);
  if (!invite) return { error: "not_found" };
  if (!safeHashEq(invite.tokenHash, hash)) return { error: "not_found" };
  const emailFlag = invite.kind === "email" ? { emailLink: true as const } : {};
  const confirmFlag =
    invite.kind === "confirm" ? { confirmLink: true as const } : {};
  if (invite.consumed)
    return { error: "consumed", ...emailFlag, ...confirmFlag };
  if (invite.expiresAt < Date.now())
    return { error: "expired", ...emailFlag, ...confirmFlag };
  // Render the same stale-invite error the accept path would. peekInvite
  // doesn't take the mutex; acceptInvite is the authoritative gate. This
  // check is for UX, not safety.
  if (invite.bootstrap && hasOwner()) return { error: "owner_exists" };
  const target = inviteTarget(invite);
  if (target === "gone") return { error: "not_found", ...confirmFlag };
  const confirm = invite.kind === "confirm" ? confirmAddressOf(invite) : null;
  if (invite.kind === "confirm" && !confirm)
    return { error: "not_found", ...confirmFlag };
  if (!addressStillHeld(invite)) return { error: "not_found", ...confirmFlag };
  if (invite.kind === "email" && !emailLinkUsable(invite, target))
    return { error: "not_found" };
  return {
    ...(confirm ? { confirm } : {}),
    ...(invite.language ? { language: invite.language } : {}),
    ...(invite.newUser ? { newUser: true as const } : {}),
    ...(target?.pendingSignIn ? { firstSignIn: true as const } : {}),
    ...(invite.label ? { label: invite.label } : {}),
    needsName: invite.username === null,
    username: target ? target.name : invite.username,
    role: invite.role,
    bootstrap: invite.bootstrap,
  };
}

// Whether accepting this invite would add a member: a live legacy new-member
// row (the same branch acceptInvite takes). The enterprise seat gate
// (server/enterprise-seats.ts) asks for a seat first only then.
export function inviteCreatesMember(rawToken: string): boolean {
  ensureLoaded();
  if (!rawToken) return false;
  const hash = hashOf(rawToken);
  const invite = invites!.get(hash);
  if (!invite || !safeHashEq(invite.tokenHash, hash)) return false;
  if (invite.consumed || invite.expiresAt < Date.now()) return false;
  return !invite.bootstrap && inviteTarget(invite) === null;
}

// The member an invite row signs in as, by id only. null for the rows that
// create a member at accept (legacy new-member and bootstrap invites). "gone"
// when the row can no longer sign anyone in: its member was deleted.
function inviteTarget(invite: StoredInvite): UserRecord | null | "gone" {
  if (invite.bootstrap || invite.newUser) return null;
  return getUserById(invite.userId) ?? "gone";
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
  const userId = existing.id;
  const restorePriorState = () => {
    try {
      const rr = updateUserById(userId, {
        role: prevRole,
        allowedRooms: prevAllowedRooms,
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
      return invite.createdBy === ADMIN_CLI_CREATED_BY ? "admin" : "invite";
  }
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

  // Create the session. Identity is the stable user.id; the username
  // field on the wire is derived at validate time from the live user
  // record, so a later rename flows through automatically.
  const { raw: rawSessionId, hash: sessionHash, prefix } = randomToken();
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
    sessionIdHash: sessionHash,
    sessionPrefix: prefix,
    userId: userRecord.id,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: now + rollingTtlMs,
    absoluteExpiresAt: now + absoluteTtlMs,
    userAgent: ctx.userAgent,
    source: sessionSourceOf(invite),
  };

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

// The address a confirm row confirms, while the member still holds the
// address it was mailed to; null otherwise.
// A wall link (kind email) still works only while the member holds the
// address it was sent to, and that address is one the wall matches now:
// confirmed, or the member never signed in.
function emailLinkUsable(
  invite: StoredInvite,
  target: UserRecord | null | "gone",
): boolean {
  if (!target || target === "gone" || !confirmAddressOf(invite)) return false;
  const current = getMemberEmail(target.id);
  return !!current && (current.confirmedAt !== null || !!target.pendingSignIn);
}

// A row bound to an address (it carries an address hash) works only while
// its member still holds that address. A row with no hash is bound to none.
function addressStillHeld(invite: StoredInvite): boolean {
  return !invite.addressHash || confirmAddressOf(invite) !== null;
}

function confirmAddressOf(invite: StoredInvite): { address: string } | null {
  if (!invite.userId || !invite.addressHash) return null;
  const current = getMemberEmail(invite.userId);
  if (!current || addressHash(current.email) !== invite.addressHash)
    return null;
  return { address: current.email };
}

// Remove the member's unused rows that carry an address hash, of any kind
// (confirm, email, and an owner link mailed from Create member): a change or
// removal of the member's email kills them. Returns how many went.
export async function revokeAddressBoundInvites(
  userId: string,
): Promise<number> {
  return mutate(() => {
    ensureLoaded();
    const keys: string[] = [];
    for (const [k, v] of invites!)
      if (!v.consumed && v.userId === userId && v.addressHash) keys.push(k);
    if (keys.length > 0) removeInvites(keys);
    return keys.length;
  });
}

// POST /auth/accept on a confirm row in a browser signed in as its member
// (task 3be8a01f): makes no session. Confirms the member's address when
// sessionUserId is that member and the member still holds the address the
// link went to. A signed-out browser takes acceptInvite instead.
export type ConfirmEmailResult =
  | { ok: true; userId: string }
  | {
      ok: false;
      error:
        | "not_found"
        | "consumed"
        | "expired"
        | "not_signed_in"
        | "wrong_member"
        | "address_changed";
    };
export async function confirmEmailInvite(
  rawToken: string,
  sessionUserId: string | null,
): Promise<ConfirmEmailResult> {
  return mutate((): ConfirmEmailResult => {
    ensureLoaded();
    if (!rawToken) return { ok: false, error: "not_found" };
    const hash = hashOf(rawToken);
    const invite = invites!.get(hash);
    if (
      !invite ||
      !safeHashEq(invite.tokenHash, hash) ||
      invite.kind !== "confirm" ||
      !invite.userId ||
      !invite.addressHash
    )
      return { ok: false, error: "not_found" };
    if (invite.consumed) return { ok: false, error: "consumed" };
    if (invite.expiresAt < Date.now()) return { ok: false, error: "expired" };
    if (!getUserById(invite.userId)) return { ok: false, error: "not_found" };
    if (!sessionUserId) return { ok: false, error: "not_signed_in" };
    if (sessionUserId !== invite.userId)
      return { ok: false, error: "wrong_member" };
    if (!confirmAddressOf(invite))
      return { ok: false, error: "address_changed" };
    // Spend the link first (fail closed), then confirm; a failed confirm
    // gives the link back.
    const now = Date.now();
    invite.consumed = true;
    invite.consumedAt = now;
    try {
      persistInvites();
    } catch (err) {
      invite.consumed = false;
      invite.consumedAt = null;
      throw err;
    }
    let confirmed = false;
    try {
      confirmed = confirmMemberEmail(invite.userId, invite.addressHash);
    } finally {
      if (!confirmed) {
        invite.consumed = false;
        invite.consumedAt = null;
        persistInvites();
      }
    }
    if (!confirmed) return { ok: false, error: "address_changed" };
    try {
      onInviteConsumedHook();
    } catch (err) {
      console.error("[auth] onInviteConsumedHook threw:", err);
    }
    return { ok: true, userId: invite.userId };
  });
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

export type RevokeResult = "ok" | "not_found" | "ambiguous";

// Find at most two matching rows; if more than one matches the same display
// prefix we refuse to revoke either, so an extremely unlikely 8-char prefix
// collision can't silently target the wrong record. The owner UI surfaces
// the ambiguous outcome so they can copy a longer identifier (not yet
// exposed in V1; for now they'd see "ambiguous" and need to mint a new one
// or wait for natural expiry).
export async function revokeInviteByPrefix(
  prefix: string,
): Promise<RevokeResult> {
  return mutate(() => {
    ensureLoaded();
    const matches: string[] = [];
    for (const [k, v] of invites!) {
      if (v.tokenPrefix === prefix) matches.push(k);
      if (matches.length > 1) break;
    }
    if (matches.length === 0) return "not_found";
    if (matches.length > 1) return "ambiguous";
    const k = matches[0];
    removeInvites([k, ...olderUnconsumedKeys(invites!.get(k)!)]);
    return "ok";
  });
}

// Why an owner cannot extend a link (task 1492af52), or null when they can.
// "replaced": a newer link of the same member and kind exists, which only a
// file written before mints dropped expired rows can hold. "not_extendable":
// the row is not of kind owner (task 3be8a01f: only an owner's link is
// renewable, so a new kind never becomes renewable by accident), is consumed,
// a bootstrap or legacy new-member row, or its member is gone, or it was
// issued for less than INVITE_TTL_MS. A short window is deliberate (the
// admin socket's 15min owner login) and must not grow to 3 days; an extend
// only lengthens the window, so an extended link stays extendable. Live or
// expired does not matter.
function extendRefusal(v: StoredInvite): "replaced" | "not_extendable" | null {
  if (v.kind !== "owner") return "not_extendable";
  if (v.consumed || v.bootstrap || v.newUser) return "not_extendable";
  if (v.expiresAt - v.createdAt < INVITE_TTL_MS) return "not_extendable";
  if (!getUserById(v.userId)) return "not_extendable";
  // Extending would bring back a link that no longer works.
  if (!addressStillHeld(v)) return "not_extendable";
  for (const other of invites!.values())
    if (
      other !== v &&
      other.userId === v.userId &&
      other.kind === v.kind &&
      other.createdAt > v.createdAt
    )
      return "replaced";
  return null;
}

// Keys of the member's unconsumed rows of the same kind made before `row`.
// Only a file written before task 1492af52 holds such rows; a revoke drops
// them with the newer link, so the older one does not become the member's
// newest link of that kind.
function olderUnconsumedKeys(row: StoredInvite): string[] {
  const keys: string[] = [];
  for (const [k, v] of invites!)
    if (
      v !== row &&
      !v.consumed &&
      v.userId === row.userId &&
      v.kind === row.kind &&
      v.createdAt < row.createdAt
    )
      keys.push(k);
  return keys;
}

// Remove `keys` in one mutation; a persist failure puts them back. Caller
// holds the mutex.
function removeInvites(keys: string[]): void {
  const removed = keys.map((k) => [k, invites!.get(k)!] as const);
  for (const k of keys) invites!.delete(k);
  try {
    persistInvites();
  } catch (err) {
    for (const [k, v] of removed) invites!.set(k, v);
    throw err;
  }
  dropCodeBindings(keys);
}

// The owner-list wire of a row: marked expired, and extendable when an owner
// can give it another INVITE_TTL_MS.
export function ownerInviteWire(v: StoredInvite, now = Date.now()): InviteWire {
  return {
    ...toInviteWire(v),
    ...(v.expiresAt < now ? { expired: true as const } : {}),
    ...(extendRefusal(v) === null ? { extendable: true as const } : {}),
  };
}

// Result of extendInvite (task 1492af52).
export type ExtendResult =
  | { ok: true; invite: StoredInvite }
  | {
      ok: false;
      error: "not_found" | "ambiguous" | "replaced" | "not_extendable";
    };

// Give an owner-made sign-in link another INVITE_TTL_MS from now, live or
// expired. The token and its URL stay the same. A live link never gets
// shorter.
export async function extendInvite(prefix: string): Promise<ExtendResult> {
  return mutate((): ExtendResult => {
    ensureLoaded();
    const matches: StoredInvite[] = [];
    for (const v of invites!.values()) {
      if (v.tokenPrefix === prefix) matches.push(v);
      if (matches.length > 1) break;
    }
    if (matches.length === 0) return { ok: false, error: "not_found" };
    if (matches.length > 1) return { ok: false, error: "ambiguous" };
    const row = matches[0];
    const refusal = extendRefusal(row);
    if (refusal) return { ok: false, error: refusal };
    const prev = row.expiresAt;
    row.expiresAt = Math.max(prev, Date.now() + INVITE_TTL_MS);
    try {
      persistInvites();
    } catch (err) {
      row.expiresAt = prev;
      throw err;
    }
    return { ok: true, invite: { ...row } };
  });
}

// The expired link a guest holds, when an owner can still extend it: what
// the expired-link page needs to offer the renewal request. null otherwise.
export interface InviteRenewal {
  tokenPrefix: string;
  userId: string;
  memberName: string;
  // The display name that made the link (StoredInvite.createdBy).
  createdBy: string | null;
}
export function expiredInviteRenewal(rawToken: string): InviteRenewal | null {
  ensureLoaded();
  if (!rawToken) return null;
  const hash = hashOf(rawToken);
  const row = invites!.get(hash);
  if (!row || !safeHashEq(row.tokenHash, hash)) return null;
  return renewalOf(row);
}

function renewalOf(row: StoredInvite): InviteRenewal | null {
  if (row.expiresAt >= Date.now() || extendRefusal(row)) return null;
  const member = getUserById(row.userId);
  if (!member) return null;
  return {
    tokenPrefix: row.tokenPrefix,
    userId: member.id,
    memberName: member.name,
    createdBy: row.createdBy,
  };
}

// Whether the link with this display prefix is still an expired link an
// owner can extend: an open renewal page for it stays open only then.
export function inviteRenewableByPrefix(prefix: string): boolean {
  ensureLoaded();
  let found: StoredInvite | null = null;
  for (const v of invites!.values()) {
    if (v.tokenPrefix !== prefix) continue;
    if (found) return false;
    found = v;
  }
  return !!found && renewalOf(found) !== null;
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
// the sessions come back at a restart. For a deleted user the next
// validateSession on any reused cookie re-evicts the disk row.
export async function evictSessionsForUserId(
  userId: string,
): Promise<{ count: number; saved: boolean }> {
  return mutate(() => evictSessionsOf(userId));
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
  return { live: true, session, user };
}

// Whether the office session with this hash is live, as a read only: unlike
// revalidateByHash it does not roll the session, touch lastSeenAt or delete it.
export function isSessionHashLive(sessionIdHash: string): boolean {
  ensureLoaded();
  return sessionLiveness(sessionIdHash, Date.now()).live;
}

function isLiveSession(rawSessionId: string): boolean {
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

// Pure shape helper: StoredInvite → the InviteWire the owner/member UIs render.
// Exported so the isomux-office.ts invites seam builds the mint-response wire
// from ONE source of truth (the same helper listInvites/listInvitesForUser
// use) instead of duplicating the field list. Read-only - never widens mutation.
export function toInviteWire(v: StoredInvite): InviteWire {
  return {
    tokenPrefix: v.tokenPrefix,
    kind: v.kind,
    // Current name for id-bound rows, so a rename shows in the list at once.
    username: (v.userId && getUserById(v.userId)?.name) || v.username,
    ...(v.label ? { label: v.label } : {}),
    role: v.role,
    createdBy: v.createdBy,
    createdAt: v.createdAt,
    expiresAt: v.expiresAt,
    ...(v.bootstrap ? { bootstrap: true as const } : {}),
    ...(v.allowedRooms?.length ? { allowedRooms: [...v.allowedRooms] } : {}),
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

// Whether an office owner sees the link: unused, and live or expired but
// still extendable (task 1492af52). The one row set of the owners' list, an
// agent's read of a member's links and the sign-in-link steps (task
// 8852553c).
function ownerSees(v: StoredInvite, now: number): boolean {
  if (v.consumed) return false;
  return v.expiresAt >= now || extendRefusal(v) === null;
}

export function listInvites(): InviteWire[] {
  ensureLoaded();
  const now = Date.now();
  const result: InviteWire[] = [];
  for (const v of invites!.values())
    if (ownerSees(v, now)) result.push(ownerInviteWire(v, now));
  return result.sort((a, b) => b.createdAt - a.createdAt);
}

// A member's links an office owner sees (task 8852553c): unused, and live
// or expired but still extendable. The one row set of the agent read route,
// the sign-in-link-extend step and the sign-in-links-revoke step.
export function listOwnerInvitesForUserId(userId: string): InviteWire[] {
  ensureLoaded();
  const now = Date.now();
  const result: InviteWire[] = [];
  for (const v of invites!.values())
    if (inviteBelongsTo(v, { id: userId }) && ownerSees(v, now))
      result.push(ownerInviteWire(v, now));
  return result.sort((a, b) => b.createdAt - a.createdAt);
}

// Self-scoped invite list for the member UI: the member's own outstanding
// links, by id.
export function listInvitesForUser(user: {
  id: string;
  name: string;
}): InviteWire[] {
  ensureLoaded();
  const now = Date.now();
  const result: InviteWire[] = [];
  for (const v of invites!.values()) {
    if (v.consumed) continue;
    if (v.expiresAt < now) continue;
    if (!inviteBelongsTo(v, user)) continue;
    result.push(toInviteWire(v));
  }
  return result.sort((a, b) => b.createdAt - a.createdAt);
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

// Scoped revoke: atomic find-check-delete inside one mutate() for the
// member self-revoke path. The non-scoped revokeInviteByPrefix would
// require a separate authorization read first, splitting the auth
// invariant across the mutex boundary; doing it all in one mutate keeps
// the check and the mutation atomic. Ambiguity is detected at the
// prefix level (so an astronomically unlikely collision between two
// outstanding invites refuses regardless of caller scope); a unique
// prefix that doesn't belong to the caller returns "not_found" so we
// don't reveal that another user holds that prefix.
export async function revokeOutstandingInviteByPrefixForUser(
  prefix: string,
  user: { id: string; name: string },
): Promise<RevokeResult> {
  return mutate(() => {
    ensureLoaded();
    const now = Date.now();
    const matches: string[] = [];
    for (const [k, v] of invites!) {
      if (v.tokenPrefix !== prefix) continue;
      // An expired link an owner can still extend is the member's to take
      // back too (task 8852553c).
      if (!ownerSees(v, now)) continue;
      matches.push(k);
      if (matches.length > 1) break;
    }
    if (matches.length === 0) return "not_found";
    if (matches.length > 1) return "ambiguous";
    const k = matches[0];
    const row = invites!.get(k)!;
    if (!inviteBelongsTo(row, user)) return "not_found";
    removeInvites([k, ...olderUnconsumedKeys(row)]);
    return "ok";
  });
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
  const now = Date.now();
  for (const [hash, s] of sessions!) {
    if (hash === sessionIdHash) continue;
    if (s.expiresAt < now || s.absoluteExpiresAt < now) continue;
    const u = getUserById(s.userId);
    if (u?.role === "owner") return false; // another active owner session exists
  }
  return true;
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
  const now = Date.now();
  let targetSignedIn = false;
  for (const s of sessions!.values()) {
    if (s.expiresAt < now || s.absoluteExpiresAt < now) continue;
    if (s.userId === userId) targetSignedIn = true;
    else if (getUserById(s.userId)?.role === "owner") return false;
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

// Note: wouldDeleteLeaveNoOwner() lives in users.ts.
// isomux-office.ts imports it directly from there; we don't re-export through
// auth.ts to keep the user-record predicates close to the data.

// The base of each office's session cookie names. Every office on a host wrote
// these names bare before task c9f250af; browsers scope cookies by host, not
// by port, so two offices on one host read and cleared each other's cookie.
//
// An office never writes or clears a bare name, but reads it as a fallback
// (readSessionCookies), so an office that updates from a release before
// v2026.10.23 keeps its browsers signed in (task 6e4a9789). Remove the fallback
// only when no office can still hold a live session older than its office-id
// file, never after a fixed number of releases: a session lives at most 365
// days, but an office still on an older release makes that file only at its
// update.
export const SHARED_COOKIE_NAME = "isomux_session";
export const SHARED_HOST_COOKIE_NAME = "__Host-isomux_session";

// Each office writes its own names: the bare names plus `_<office id>`
// (server/office-id.ts).
//
// The `__Host-` name: the prefix is browser-enforced. A cookie carrying it is
// only accepted with `Secure`, `Path=/`, and NO `Domain` attribute - so a page
// on a sibling subdomain (an app origin under the office host) cannot write a
// cookie the office will read. That is the whole point: it forecloses cookie
// shadowing before app hostnames exist.
//
// Because the prefix requires `Secure`, the name is only WRITABLE on an HTTPS
// deployment. On HTTPS only the `__Host-` name is read: a page on a subdomain
// can write the plain name. On plain HTTP both names are read
// (readSessionCookies), so an office that moves from HTTPS to loopback signs
// nobody out.
let officeId: string | undefined;

// Called once at boot (bootPrelude), so a failure to read or write the id file
// stops the boot. Code that runs without a boot (a test that imports auth.ts
// alone) loads it on first use.
export function loadOfficeId(): void {
  const read = readOrCreateOfficeId();
  if (read.replaced) {
    console.error(
      `[auth] ${officeIdFile()} was ${read.replaced.problem}; moved it to ${read.replaced.asidePath} and made a new office id. Browsers that already signed in with the previous id must sign in again.`,
    );
  }
  officeId = read.id;
}

export function officeSessionCookieNames(): { host: string; plain: string } {
  if (officeId === undefined) loadOfficeId();
  return {
    host: `${SHARED_HOST_COOKIE_NAME}_${officeId}`,
    plain: `${SHARED_COOKIE_NAME}_${officeId}`,
  };
}

// Every name an office writes or wrote, for any office id. The app proxy
// strips all of them, so no app receives an office session.
const SESSION_COOKIE_NAME_PATTERN =
  /^(?:__Host-)?isomux_session(?:_[0-9a-f]{12})?$/;
export function isSessionCookieName(name: string): boolean {
  return SESSION_COOKIE_NAME_PATTERN.test(name);
}

// Precedence: office-config.json's `publicOrigin` (registered via
// setPublicOriginFallback at boot) > localhost fallback. The config value is
// operator-authored; we never infer the origin from request headers.
let cachedFallbackOrigin: string | null = null;

export function setPublicOriginFallback(origin: string | null): void {
  cachedFallbackOrigin = origin;
}

// The actual bound loopback port. Production sets this to server.port (== PORT,
// so the localhost fallback stays byte-for-byte unchanged); the in-process test
// harness boots on an ephemeral port and sets it to that port, so origin checks
// (WS upgrade + HTTP form posts) and minted localhost URLs match the real
// listener instead of a hardcoded 4000. Null until startServer sets it, in
// which case the legacy process.env.PORT || "4000" fallback applies.
let boundLoopbackPort: number | null = null;
export function setLoopbackOriginPort(port: number | null): void {
  boundLoopbackPort = port;
}
// The effective loopback port: the actual bound port when startServer set it
// (tests use an ephemeral port), else process.env.PORT, else 4000.
export function loopbackPort(): string {
  return String(boundLoopbackPort ?? process.env.PORT ?? "4000");
}
function loopbackOrigin(): string {
  return `http://localhost:${loopbackPort()}`;
}

// Captured once at boot via freezeBootState(). Three predicates derive from
// the captured values:
//   isProcessPreClaim()     - true if this process started before any owner
//                             existed. Drives the setup banner and the
//                             setup key.
//   isOutsideReachabilityBlocked() - true before claim or while external
//                             access is disabled. Drives public-origin,
//                             cookie, invite-URL, and Access-pane policy.
//   isProcessBoundLoopback() - true when outside reachability is blocked or
//                             networkBind explicitly selects loopback. Drives
//                             only the OS listener.
// Both decisions are locked at boot. A restart applies access or bind changes,
// and a successful claim cannot change either policy mid-process.
let bootHadOwner: boolean | null = null;
let bootExternalAccess: boolean | null = null;
let bootNetworkBind: "auto" | "loopback" | "all" | null = null;

export function freezeBootState(opts: {
  externalAccess: boolean;
  networkBind: "auto" | "loopback" | "all";
}): void {
  bootHadOwner = hasOwner();
  bootExternalAccess = opts.externalAccess;
  bootNetworkBind = opts.networkBind;
}

// Auto-init safety net: if freezeBootState() wasn't called (e.g. tests
// importing auth.ts standalone), default to the strictest interpretation
// - pre-claim, loopback-only - so callers can't accidentally mint a
// Secure-flagged cookie over an HTTP connection.
function ensureBootCaptured(): void {
  if (bootHadOwner === null) bootHadOwner = hasOwner();
  if (bootExternalAccess === null) bootExternalAccess = false;
  if (bootNetworkBind === null) bootNetworkBind = "loopback";
}

export function isProcessPreClaim(): boolean {
  ensureBootCaptured();
  return bootHadOwner === false;
}

export function isProcessBoundLoopback(): boolean {
  return isOutsideReachabilityBlocked() || bootNetworkBind === "loopback";
}

export function isOutsideReachabilityBlocked(): boolean {
  ensureBootCaptured();
  return bootHadOwner === false || bootExternalAccess !== true;
}

export function buildPublicOrigin(): {
  origin: string;
  isHttps: boolean;
  source: "config" | "localhost";
} {
  // Outside reachability blocked (pre-claim, or external access off): the
  // configured public origin can't be reached anyway. Using it here would
  // mismatch the connection: the cookie's Secure flag would be set
  // (configured origin is HTTPS) and the browser would reject the cookie on
  // the actual HTTP loopback connection. Force the localhost fallback so
  // cookie attributes, allowed-origin checks, and minted URLs all match the
  // connection. The JSON value re-engages on the next process boot when
  // external access can be turned on. The listener bind is separate policy.
  if (isOutsideReachabilityBlocked()) {
    const fallback = loopbackOrigin();
    return { origin: fallback, isHttps: false, source: "localhost" };
  }
  if (cachedFallbackOrigin) {
    return {
      origin: cachedFallbackOrigin,
      isHttps: cachedFallbackOrigin.startsWith("https://"),
      source: "config",
    };
  }
  const fallback = loopbackOrigin();
  return { origin: fallback, isHttps: false, source: "localhost" };
}

// Which of this office's names a freshly written cookie carries. `__Host-`
// only on HTTPS - the same `isHttps` that adds `Secure` picks the name, so the
// server is structurally incapable of writing the prefixed name without the
// attributes the prefix demands (a browser would silently drop such a cookie,
// which on the login path means a session that never starts).
function writeSlot(isHttps: boolean): "host" | "plain" {
  return isHttps ? "host" : "plain";
}

// The office's other name, read when the write name is absent. Only on plain
// HTTP: a `__Host-` cookie left from an HTTPS past. On HTTPS the plain name is
// never read, because a page on a subdomain can write it.
function fallbackSlot(isHttps: boolean): "host" | null {
  return isHttps ? null : "host";
}

// The name this boot writes. Tests use it to present a session the way a
// browser that signed in here would.
export function sessionCookieName(): string {
  return officeSessionCookieNames()[writeSlot(buildPublicOrigin().isHttps)];
}

// Attribute order is load-bearing only in that the plain-HTTP arm must stay
// byte-for-byte what it was before the `__Host-` work; keep it as-is.
function cookieLine(
  name: string,
  value: string,
  maxAgeSec: number,
  isHttps: boolean,
): string {
  const attrs = [
    `${name}=${value}`,
    `Path=/`,
    `HttpOnly`,
    `SameSite=Lax`,
    `Max-Age=${maxAgeSec}`,
  ];
  if (isHttps) attrs.push("Secure");
  return attrs.join("; ");
}

function maxAgeUntil(absoluteExpiresAt: number): number {
  return Math.max(0, Math.floor((absoluteExpiresAt - Date.now()) / 1000));
}

// Build the Set-Cookie header value. Caller picks Max-Age (we anchor to the
// absolute cap so the cookie naturally expires when the session can't be
// rolled any further).
export function setCookieHeader(
  rawSessionId: string,
  absoluteExpiresAt: number,
): string {
  const { isHttps } = buildPublicOrigin();
  return cookieLine(
    officeSessionCookieNames()[writeSlot(isHttps)],
    rawSessionId,
    maxAgeUntil(absoluteExpiresAt),
    isHttps,
  );
}

// The session cookies a request can carry for this office: its own two
// names, and the two bare names of the fallback.
type OwnCookieSlot = "host" | "plain";
export type SessionCookieSlot = OwnCookieSlot | "bareHost" | "barePlain";
const OWN_SLOTS: readonly OwnCookieSlot[] = ["host", "plain"];

function slotName(slot: OwnCookieSlot): string {
  return officeSessionCookieNames()[slot];
}

// A clear for one of this office's names; a bare name is never cleared. A
// `__Host-` clear carries `Secure` because the prefix rules apply to a
// deletion too, so on a loopback office it is best-effort: Chrome accepts it
// from http://localhost, Safari has not.
function clearLine(slot: OwnCookieSlot, isHttps: boolean): string {
  return cookieLine(slotName(slot), "", 0, slot === "host" || isHttps);
}

// Sign-out clears both of this office's names, on every deployment. Not just
// the one this office would write today: an office that has been on HTTPS and
// then went back to loopback leaves browsers holding a `__Host-` cookie, which
// is still read - so a sign-out that skipped it would revoke the session
// server-side and leave the cookie sitting in the browser.
export function clearCookieHeaders(): string[] {
  const { isHttps } = buildPublicOrigin();
  return [clearLine("plain", isHttps), clearLine("host", isHttps)];
}

// The session cookies as they arrived, plus which one the request is claiming.
// `null` means ABSENT; a present cookie with an empty value is `""`. The
// distinction matters: a present `__Host-` cookie with an empty value still
// wins the selection, and the request fails closed rather than being rescued
// by another cookie alongside it.
export interface SessionCookies {
  values: Record<SessionCookieSlot, string | null>;
  // Name precedence is decided by PRESENCE, never by validity: this office's
  // write name, then (on plain HTTP only) its other name. On HTTPS only the
  // `__Host-` name is read, so a plain cookie, injected from a subdomain or
  // stale, cannot authenticate or be promoted. On plain HTTP the plain name
  // goes first: there the office cannot reliably clear a `__Host-` cookie
  // (Safari refuses Secure cookies from http://localhost), and a stale one
  // left from an HTTPS past would otherwise hide every new sign-in.
  //
  // Only when no name of this office that it reads is present, the bare names are
  // read in the same order, and one is selected only when its value is a live
  // session of this office. Another office on the same host wrote the same
  // names, and a bare cookie left after a sign-out stays in the browser, so a
  // bare value that is not live here is not this office's cookie: it selects
  // nothing. On HTTPS only the bare `__Host-` name is read: a page on a
  // subdomain can plant the bare plain name, and no HTTPS office wrote it.
  selected: string | null;
  selectedName: SessionCookieSlot | null;
}

// Parse the `Cookie` request header. Multi-cookie strings ("a=1; b=2") parsed
// without bringing in a dependency. It reads the session store for the bare
// names, but never changes it.
export function readSessionCookies(req: Request): SessionCookies {
  const names = officeSessionCookieNames();
  const values: Record<SessionCookieSlot, string | null> = {
    host: null,
    plain: null,
    bareHost: null,
    barePlain: null,
  };
  const header = req.headers.get("cookie");
  if (header) {
    for (const part of header.split(";")) {
      const idx = part.indexOf("=");
      if (idx <= 0) continue;
      const name = part.slice(0, idx).trim();
      const slot: SessionCookieSlot | null =
        name === names.host
          ? "host"
          : name === names.plain
            ? "plain"
            : name === SHARED_HOST_COOKIE_NAME
              ? "bareHost"
              : name === SHARED_COOKIE_NAME
                ? "barePlain"
                : null;
      // First occurrence wins per name: RFC 6265 has the browser send the
      // more specific match first, and a later duplicate under the same name
      // must never overwrite it.
      if (slot !== null && values[slot] === null) {
        values[slot] = part.slice(idx + 1).trim();
      }
    }
  }
  const pick = (slot: SessionCookieSlot | null): SessionCookies => ({
    values,
    selected: slot === null ? null : values[slot],
    selectedName: slot,
  });
  const { isHttps } = buildPublicOrigin();
  const write = writeSlot(isHttps);
  if (values[write] !== null) return pick(write);
  const fallback = fallbackSlot(isHttps);
  if (fallback !== null && values[fallback] !== null) return pick(fallback);
  const bare: SessionCookieSlot[] = isHttps
    ? ["bareHost"]
    : ["barePlain", "bareHost"];
  for (const slot of bare) {
    const value = values[slot];
    if (value && isLiveSession(value)) return pick(slot);
  }
  return pick(null);
}

// The raw session id to validate, or null when there is nothing to validate.
// An empty selected value is "nothing to validate" - and because selection
// already happened, an empty `__Host-` cookie lands here as null instead of
// falling back to another cookie on the same request.
export function readSessionCookie(req: Request): string | null {
  return readSessionCookies(req).selected || null;
}

// Why the bearer path of the HTTP gate gave no identity. `empty` is
// "Authorization: Bearer" with no token, which curl sends when the variable
// it names is unset. `revoked` names the agent or run that held the token,
// never the token.
export type BearerRefusal =
  | { state: "none" | "empty" | "malformed" | "unknown" | "off_box" }
  | { state: "revoked"; holder: string };

export type BrowserSessionDiagnostic =
  | { outcome: "cookie_absent"; gate: "http" | "ws"; bearer?: BearerRefusal }
  | {
      outcome: "cookie_rejected";
      gate: "http" | "ws";
      selected: SessionCookieSlot;
      othersPresent: boolean;
      marker?: string;
      bearer?: BearerRefusal;
    }
  | {
      outcome: "session_matched";
      gate: "ws";
      selected: SessionCookieSlot;
      sessionPrefix: string;
    };

// The write name was selected while the fallback name, which the office would
// otherwise have read, was present too.
function othersOverridden(
  cookies: SessionCookies,
  selected: SessionCookieSlot,
): boolean {
  const { isHttps } = buildPublicOrigin();
  const fallback = fallbackSlot(isHttps);
  return (
    selected === writeSlot(isHttps) &&
    fallback !== null &&
    cookies.values[fallback] !== null
  );
}

// Browser-lockout diagnostics deliberately cover only the two auth gates:
// authenticate() and the /ws upgrade. handleLogout and
// redirectConsumedVisitorIfSignedIn also read cookies, but a rejection there
// is not evidence that a browser was unexpectedly locked out.
//
// The ordinary HTTP hot path (a valid cookie under one of this office's names)
// returns before allocating a diagnostic object. A matched prefix is emitted
// only for a WS connection, rather than once for every HTTP request.
export function browserSessionDiagnostic(
  cookies: SessionCookies,
  lookup: SessionLookup | null,
  gate: "http" | "ws",
): BrowserSessionDiagnostic | null {
  const selected = cookies.selectedName;
  if (selected === null) return { outcome: "cookie_absent", gate };
  if (!lookup) {
    return {
      outcome: "cookie_rejected",
      gate,
      selected,
      // Only the office's fallback name, and only when the write name
      // hid it: a bare cookie is selected only when its session is live, so
      // it never overrides anything, and on HTTPS no other own name is read.
      othersPresent: othersOverridden(cookies, selected),
      // Non-reversible: distinguishes a recurring stale cookie from changing
      // ones; never the cookie value itself.
      marker: cookies.selected
        ? hashOf(cookies.selected).slice(0, 6)
        : undefined,
    };
  }
  if (gate === "http") return null;
  return {
    outcome: "session_matched",
    gate,
    selected,
    sessionPrefix: lookup.sessionPrefix,
  };
}

const SLOT_LABELS: Record<SessionCookieSlot, string> = {
  host: "__Host",
  plain: "plain",
  bareHost: "bare__Host",
  barePlain: "bare_plain",
};

const BROWSER_DIAGNOSTIC_WINDOW_MS = 60_000;
const BROWSER_DIAGNOSTIC_KEY_LIMIT = 256;
let browserDiagnosticWindowStartedAt = 0;
const browserDiagnosticKeys = new Set<string>();
let browserDiagnosticCapReported = false;

function browserFamily(userAgent: string | null): string {
  if (!userAgent) return "Unknown/Unknown";
  const browser = /Edg\//.test(userAgent)
    ? "Edge"
    : /OPR\//.test(userAgent)
      ? "Opera"
      : /Chrome\//.test(userAgent)
        ? "Chrome"
        : /Firefox\//.test(userAgent)
          ? "Firefox"
          : /Safari\//.test(userAgent)
            ? "Safari"
            : "Other";
  const os = /Windows/.test(userAgent)
    ? "Windows"
    : /(?:iPhone|iPad|iPod)/.test(userAgent)
      ? "iOS"
      : /Android/.test(userAgent)
        ? "Android"
        : /Macintosh|Mac OS X/.test(userAgent)
          ? "macOS"
          : /Linux/.test(userAgent)
            ? "Linux"
            : "Other";
  return `${browser}/${os}`;
}

export function formatBrowserSessionDiagnostic(
  diagnostic: BrowserSessionDiagnostic,
  req: Request,
): string {
  const rawPath = new URL(req.url).pathname;
  // /i/<token> carries a live invite credential. Non-GET requests can reach
  // the auth wall, so collapse every such path before it enters a log or a
  // dedupe key. No other office route carries an opaque secret in its path.
  const path = (rawPath.startsWith("/i/") ? "/i/<redacted>" : rawPath).slice(
    0,
    120,
  );
  const bearer =
    "bearer" in diagnostic && diagnostic.bearer
      ? `bearer=${diagnostic.bearer.state}${diagnostic.bearer.state === "revoked" ? ` holder=${diagnostic.bearer.holder}` : ""} `
      : "";
  const context = `${bearer}gate=${diagnostic.gate} path=${path} client=${browserFamily(req.headers.get("user-agent"))}`;
  switch (diagnostic.outcome) {
    case "cookie_absent":
      return `[auth] browser session cookie absent ${context}`;
    case "cookie_rejected": {
      const selection = `selected=${SLOT_LABELS[diagnostic.selected]}${diagnostic.othersPresent ? " others_overridden=yes" : ""}`;
      const detail = diagnostic.marker
        ? `${selection} marker=${diagnostic.marker}`
        : selection;
      return `[auth] browser session cookie rejected as invalid or stale ${detail} ${context}`;
    }
    case "session_matched":
      return `[auth] browser session matched ${diagnostic.sessionPrefix}… selected=${SLOT_LABELS[diagnostic.selected]} ${context}`;
  }
}

export function emitBrowserSessionDiagnostic(
  diagnostic: BrowserSessionDiagnostic | null,
  req: Request,
  now = Date.now(),
): void {
  if (!diagnostic) return;
  const line = formatBrowserSessionDiagnostic(diagnostic, req);
  if (now - browserDiagnosticWindowStartedAt >= BROWSER_DIAGNOSTIC_WINDOW_MS) {
    browserDiagnosticWindowStartedAt = now;
    browserDiagnosticKeys.clear();
    browserDiagnosticCapReported = false;
  }
  if (browserDiagnosticKeys.has(line)) return;
  if (browserDiagnosticKeys.size >= BROWSER_DIAGNOSTIC_KEY_LIMIT) {
    if (!browserDiagnosticCapReported) {
      browserDiagnosticCapReported = true;
      console.log("[auth] browser session diagnostics capped for this window");
    }
    return;
  }
  browserDiagnosticKeys.add(line);
  console.log(line);
}

export function _testResetBrowserSessionDiagnostics(): void {
  browserDiagnosticWindowStartedAt = 0;
  browserDiagnosticKeys.clear();
  browserDiagnosticCapReported = false;
}

// The two-step migration onto this office's write name, as Set-Cookie lines.
// The two steps never share a response.
//
// PURE: it re-reads no request and re-validates nothing. Callers pass the
// cookies they parsed plus the SessionLookup that authenticated the request,
// and a selected value that does not hash to that session migrates nothing, so
// this can never act for a different identity than the one the caller
// authorized.
//
//   1. UPGRADE - the request authenticated through a name other than the
//      write name: this office's other name (on loopback, after a move from
//      HTTPS) or a bare name. Write precedence puts the write name first,
//      so it is absent. Re-issue the SAME raw session id under the write name
//      and clear nothing.
//   2. RETIRE - the write name came back from the browser (so it accepted the
//      upgrade) and authenticated this request. Clear this office's other
//      name if it carries the SAME value: that is the copy step 1 made from.
//      A bare name is never cleared: it reads as absent once its session
//      ends.
//
// Splitting the steps is what makes the migration incapable of signing anyone
// out: nothing is ever cleared until its replacement has been OBSERVED. A
// browser that refuses the new cookie (an office declaring HTTPS while its
// terminator actually serves plain HTTP) just keeps the old one forever.
export function sessionCookieMigrationHeaders(
  cookies: SessionCookies,
  lookup: SessionLookup,
): string[] {
  const { selected, selectedName } = cookies;
  if (selectedName === null || !selected) return [];
  if (hashOf(selected) !== lookup.sessionIdHash) return [];
  const { isHttps } = buildPublicOrigin();
  const write = writeSlot(isHttps);
  if (selectedName !== write) {
    return [
      cookieLine(
        slotName(write),
        selected,
        maxAgeUntil(lookup.absoluteExpiresAt),
        isHttps,
      ),
    ];
  }
  const lines: string[] = [];
  for (const slot of OWN_SLOTS) {
    if (slot !== write && cookies.values[slot] === selected) {
      lines.push(clearLine(slot, isHttps));
    }
  }
  return lines;
}

// Echoing-prevention: don't allow log lines to leak raw cookies/tokens. The
// auth code never logs raw values; this helper just gives a safe printable
// for debug paths.
export function safePrefix(rawToken: string): string {
  return rawToken.slice(0, PREFIX_LEN);
}

// Test helpers (NOT exposed via routes; only callable from in-process tests).
// A runtime no-auth bypass is forbidden, so tests exercise the real path
// through this helper.
export interface TestSeedResult {
  rawToken: string;
  rawSessionId: string;
  username: string;
  role: UserRole;
}

// Insert a legacy invite row, a kind no production path mints anymore but
// invites.json can still hold: a bootstrap invite, or a new-member invite (the
// default).
export async function _testMintLegacyInvite(row: {
  username: string | null;
  role: UserRole;
  bootstrap?: boolean;
  label?: string;
  language?: SupportedLanguageCode;
  memberPrompt?: string;
  allowedRooms?: string[];
  createdBy?: string | null;
  ttlMs?: number;
}): Promise<{ rawToken: string; invite: StoredInvite }> {
  return mutate(() => {
    ensureLoaded();
    const { raw, hash, prefix } = randomToken();
    const now = Date.now();
    const invite: StoredInvite = {
      tokenHash: hash,
      tokenPrefix: prefix,
      kind: "owner",
      username: row.username,
      ...(row.bootstrap ? {} : { newUser: true as const }),
      ...(row.label ? { label: row.label } : {}),
      ...(row.language ? { language: row.language } : {}),
      ...(row.memberPrompt ? { memberPrompt: row.memberPrompt } : {}),
      role: row.role,
      createdBy: row.createdBy ?? null,
      createdAt: now,
      expiresAt: now + (row.ttlMs ?? INVITE_TTL_MS),
      consumed: false,
      consumedAt: null,
      bootstrap: !!row.bootstrap,
      ...(row.allowedRooms?.length ? { allowedRooms: row.allowedRooms } : {}),
    };
    insertInvite(invite, []);
    return { rawToken: raw, invite };
  });
}

export async function _testSeedOwner(
  displayName: string,
): Promise<TestSeedResult> {
  const m = await _testMintLegacyInvite({
    username: null,
    role: "owner",
    bootstrap: true,
  });
  const a = await acceptInvite(m.rawToken, {
    userAgent: "test",
    chosenName: displayName,
  });
  if (!a.ok) throw new Error(`seed: accept failed: ${a.error}`);
  return {
    rawToken: m.rawToken,
    rawSessionId: a.rawSessionId,
    username: a.username,
    role: a.role,
  };
}

// Back-date (or extend) a live session's expiry stamps so tests can drive the
// expiry branches of validateByHash - rolling expiry, the absolute cap, and the
// refresh clamp - without a clock seam or a 30-day wait. Writes through to disk
// so a cold reload sees the same stamps. Test-only; no production caller.
export function _testSetSessionExpiry(
  rawSessionId: string,
  fields: { expiresAt?: number; absoluteExpiresAt?: number },
): boolean {
  ensureLoaded();
  const session = sessions!.get(hashOf(rawSessionId));
  if (!session) return false;
  if (fields.expiresAt !== undefined) session.expiresAt = fields.expiresAt;
  if (fields.absoluteExpiresAt !== undefined)
    session.absoluteExpiresAt = fields.absoluteExpiresAt;
  persistSessions();
  return true;
}

// Drop the in-memory caches; intended for tests only. Does not touch disk.
// Both maps go back to `null`, the not-yet-loaded sentinel, so the next
// ensureLoaded() re-reads invites.json / sessions.json - matching what a real
// process restart does, and mirroring users.ts's `loaded = false`. (Assigning
// empty Maps instead would leave the module permanently "loaded" with nothing,
// so a harness cold-restart over preserved state would silently serve an empty
// auth state and reject every still-valid cookie.)
export function _testResetState() {
  invites = null;
  sessions = null;
  // A restart ends every pending email code (codeBindings).
  codeBindings.clear();
  wsBySession.clear();
  // Repeated in-process harness boots must not inherit a prior run's mutex
  // chain, persist throttle, or boot state. Reset them so each boot starts
  // from a known-idle auth module.
  mutexTail = Promise.resolve();
  sessionsNeedsPersist = false;
  invitesNeedsPersist = false;
  lastPersist = 0;
  _testResetBootState();
  // Re-read from the state root on next use, as a restart does.
  officeId = undefined;
}

// Return the boot captures and the origin/port to the state of a process
// that never booted; the next read falls back to the strict pre-boot default.
// Tests only: the harness calls it on stop(), so a later test file in the same
// process does not inherit the last boot's public origin.
export function _testResetBootState(): void {
  bootHadOwner = null;
  bootExternalAccess = null;
  bootNetworkBind = null;
  cachedFallbackOrigin = null;
  boundLoopbackPort = null;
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

// The code for the /i/ page of a live, bound wall row in a browser that did
// not ask; null otherwise (after a restart: no binding, no code).
export function emailCodeForOtherBrowser(
  rawToken: string,
  rawPending: string | null,
): string | null {
  ensureLoaded();
  if (!rawToken) return null;
  const hash = hashOf(rawToken);
  const row = invites!.get(hash);
  if (!row || !safeHashEq(row.tokenHash, hash)) return null;
  const binding = codeBindings.get(hash);
  if (row.kind !== "email" || !binding) return null;
  if (row.consumed || row.expiresAt < Date.now()) return null;
  const asked = rawPending !== null && hashOf(rawPending);
  return asked && safeHashEq(binding.pendingHash, asked)
    ? null
    : emailCodeOf(rawToken);
}

// The pending cookie's name this boot writes and reads (email-code-cookie.ts).
export function emailCodeCookieName(): string {
  if (officeId === undefined) loadOfficeId();
  const prefix = buildPublicOrigin().isHttps ? "__Host-" : "";
  return `${prefix}isomux_email_code_${officeId}`;
}
