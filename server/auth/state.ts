// The state of invite and session auth: the rows, their files, the mutex, the
// hooks, tokens and the open sockets of each session. Code outside
// server/auth/ imports from server/auth.ts only: some functions here need the
// mutex held by their caller.
import { join } from "path";
import { STATE_ROOT } from "../config.ts";
import { existsSync, readFileSync } from "fs";
import { randomBytes, createHash, timingSafeEqual } from "crypto";
import type {
  UserRole,
  InviteKind,
  SessionSource,
} from "../../shared/types.ts";
import { atomicWriteFileSync } from "../persistence.ts";
import type { SupportedLanguageCode } from "../../shared/languages.ts";
import { getUserByName } from "../users.ts";

const ISOMUX_DIR = STATE_ROOT;
const INVITES_FILE = join(ISOMUX_DIR, "invites.json");
const SESSIONS_FILE = join(ISOMUX_DIR, "sessions.json");

// Raw tokens never persist.
export interface StoredInvite {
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
  // The member behind createdBy, an agent's manager too. Absent on rows of
  // earlier versions and where no member made the link.
  createdById?: string;
  createdAt: number;
  expiresAt: number;
  consumed: boolean;
  consumedAt: number | null;
  bootstrap: boolean;
  // Legacy new-member invites only: room grants that seed the created
  // record's allowedRooms on accept.
  allowedRooms?: string[];
}

export interface StoredSession {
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
export let invites: Map<string, StoredInvite> | null = null;
export let sessions: Map<string, StoredSession> | null = null;

// Mutex: a chain of promises. Each `mutate` awaits the previous link before
// running, so concurrent invite acceptances and revocations serialize. The
// chain lives at module scope so it survives across the call sites we care
// about (HTTP handlers, WS handlers, bootstrap).
let mutexTail: Promise<unknown> = Promise.resolve();
export function mutate<T>(fn: () => Promise<T> | T): Promise<T> {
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
  "company",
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
export function persistInvites() {
  if (!invites) return;
  const obj: Record<string, StoredInvite> = {};
  for (const [k, v] of invites) obj[k] = v;
  atomicWriteFileSync(INVITES_FILE, JSON.stringify(obj, null, 2));
  unsavedEnds.invites = false;
}

export function persistSessions() {
  if (!sessions) return;
  const obj: Record<string, StoredSession> = {};
  for (const [k, v] of sessions) obj[k] = v;
  atomicWriteFileSync(SESSIONS_FILE, JSON.stringify(obj, null, 2));
  unsavedEnds.sessions = false;
}

// Sessions and links that ended in memory and are still in the file: a restart
// would bring them back. Each good write of the file clears its mark.
export const unsavedEnds = { invites: false, sessions: false };
export function saveEnds(): boolean {
  for (const [file, persist] of [
    ["invites", persistInvites],
    ["sessions", persistSessions],
  ] as const)
    if (unsavedEnds[file])
      try {
        persist();
      } catch {
        // Logged when it first failed.
      }
  return !unsavedEnds.invites && !unsavedEnds.sessions;
}

// Boot hook: load (and so migrate) the auth state before the office serves
// any request. bootPrelude calls it, so legacy sign-in links bind to ids
// before a member edit can rename anyone. Throws, stopping the boot, when the
// binding cannot be saved.
export function loadAuthState(): void {
  ensureLoaded();
}

export function ensureLoaded() {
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

// For _testResetState only.
export function resetStore(): void {
  invites = null;
  sessions = null;
  wsBySession.clear();
  mutexTail = Promise.resolve();
  sessionsNeedsPersist = false;
  invitesNeedsPersist = false;
  unsavedEnds.invites = unsavedEnds.sessions = false;
}

// Hooks for the dispatcher to be notified of acceptance events. Used so
// isomux-office.ts can broadcast updated invite/session lists to owner WSes when
// an invite is consumed via HTTP (which never touches the WS dispatch
// path and therefore wouldn't otherwise trigger a fan-out). Defaults to
// no-op so auth.ts stays standalone; isomux-office.ts overrides at boot.

export let onInviteConsumedHook: () => void = () => {};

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
export function fireSessionsChangedHook(): void {
  try {
    onSessionsChangedHook();
  } catch (err) {
    console.error("[auth] onSessionsChangedHook threw:", err);
  }
}

const TOKEN_BYTES = 32; // 256 bits of entropy
const PREFIX_LEN = 8;

export function randomToken(): { raw: string; hash: string; prefix: string } {
  const buf = randomBytes(TOKEN_BYTES);
  const raw = buf.toString("base64url");
  const hash = createHash("sha256").update(raw).digest("hex");
  return { raw, hash, prefix: raw.slice(0, PREFIX_LEN) };
}

export function hashOf(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

// Constant-time hex string compare. Inputs must be the same length, which
// they are here (sha256 hex = 64 chars). Guards against timing side channels
// during the Map.get → compare path.
export function safeHashEq(a: string, b: string): boolean {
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

// createdBy of the links the admin socket mints, with no createdById.
export const ADMIN_CLI_CREATED_BY = "(admin-cli)";
// Whether the admin socket made this link. A member can have that name too,
// but their links carry their id.
export function madeByAdminSocket(
  row: Pick<StoredInvite, "createdBy" | "createdById">,
): boolean {
  return row.createdBy === ADMIN_CLI_CREATED_BY && !row.createdById;
}

export type RevokeResult = "ok" | "not_found" | "ambiguous";

// Echoing-prevention: don't allow log lines to leak raw cookies/tokens. The
// auth code never logs raw values; this helper just gives a safe printable
// for debug paths.
export function safePrefix(rawToken: string): string {
  return rawToken.slice(0, PREFIX_LEN);
}

// In a list, not at the declaration: the word is part of the text that the
// models' fingerprints cover (formal/sources.ts).
export { forceExpireSocketsForSession };
