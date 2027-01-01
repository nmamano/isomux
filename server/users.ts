// Per-user records persisted to ~/.isomux/users.json. Keyed in the file
// by stable `id` (random hex) since the userid migration; display name
// lives in the record's `name` field. The id stays put across renames
// so sessions/agents/cronjobs that reference the user by id never break.
//
// On-disk format (post-migration):
//   { "<id1>": { id: "<id1>", name: "Marc", ... },
//     "<id2>": { id: "<id2>", name: "Pau",  ... } }
//
// Legacy (pre-migration) format was keyed by lowercase(name). load()
// detects this shape and migrates: each legacy record gets a fresh id,
// the storage map is rebuilt id-keyed, and the new file is persisted
// immediately (so the on-disk format is upgraded the first time the
// process touches users.json). The pre-userid backup helper in
// migrations.ts captures the original file before this rewrite.

import { validTimeZone } from "../shared/time-zone.ts";
import { join } from "path";
import { STATE_ROOT } from "./config.ts";
import { existsSync, readFileSync } from "fs";
import type {
  PushStart,
  UserRecord,
  UserRole,
  NotifRoomsSetting,
} from "../shared/types.ts";
import { generateUserId } from "../shared/types.ts";
import { lowercaseKey } from "../shared/identity.ts";
import {
  isSupportedLanguage,
  type SupportedLanguageCode,
} from "../shared/languages.ts";
import { isThemeId } from "../shared/theme-ids.ts";
import {
  isRecordingWordList,
  recordingWordsProblem,
} from "../shared/recording-redact.ts";
import {
  changedVoice,
  voiceChoiceOf,
  type VoiceChange,
} from "../shared/voice.ts";
import { atomicWriteFileSync } from "./persistence.ts";
import {
  PACK_VERSION,
  parseMemberPack,
  samePack,
  storedPackNow,
  type MemberPack,
} from "../shared/pack-fit.ts";
import { isRemovedMemberName } from "./removed-members.ts";
import { registerStateCacheReset } from "./state-cache-resets.ts";
import { normalizeRoomViewLists } from "../shared/room-view-level.ts";
import {
  defaultGhostColorForUserId,
  isGhostVariant,
  isHexColor,
  normalizeHexColor,
  type GhostVariant,
} from "../shared/avatar.ts";

const USERS_FILE = join(STATE_ROOT, "users.json");

// Internal storage: id → record. Lookup-by-name iterates and compares
// lowercaseKey(record.name) === lowercaseKey(query). Display-case is
// preserved on the record; the key is opaque.
let users: Record<string, UserRecord> = {};
let loaded = false;
// False after users.json failed to read: the map is empty, not the office.
let fileReadable = true;

// Test-only: drop the in-memory user cache so the next access reloads from the
// (maybe wiped) STATE_ROOT. The test preload runs it before and after each test
// (state-cache-resets.ts) and the in-process harness at each boot. Every change
// is persisted, so between tests it drops only what disk no longer has. Not a
// production path.
export function _testResetUsers(): void {
  users = {};
  loaded = false;
  fileReadable = true;
}
registerStateCacheReset(_testResetUsers);

function normalizeRole(value: unknown): UserRole {
  return value === "owner" ? "owner" : "member";
}

function normalizeNotifRooms(value: unknown): NotifRoomsSetting {
  if (Array.isArray(value) && value.every((x) => typeof x === "string")) {
    return value;
  }
  // Legacy "all" sentinel or any other bad shape → []. The auto-prune
  // on the next update_user (or the claim_user default for a brand-new
  // user) is what bakes the intended explicit list onto disk.
  return [];
}

// Strict string[] normalization for the ACL allow-list. Legacy "all"
// sentinel values are expanded to an explicit snapshot of current
// rooms by migrateAllowedRoomsArrayIfNeeded at boot, so by the time
// this loader runs the on-disk value is either a string[] or
// absent/garbage. Bad values normalize to [] (member-style "no rooms
// visible"); the boot migration preserves the prior "see everything"
// intent for any user that was on "all".
function normalizeAllowedRooms(value: unknown): string[] {
  if (Array.isArray(value) && value.every((x) => typeof x === "string")) {
    return value;
  }
  return [];
}

// Generic "string[] or []" normalizer for the per-user view-preference room-id
// lists (hidden / order). Same shape as normalizeAllowedRooms; named
// for the view fields so call sites read clearly.
function normalizeRoomIdList(value: unknown): string[] {
  if (Array.isArray(value) && value.every((x) => typeof x === "string")) {
    return value;
  }
  return [];
}

// memberPrompt is self-described user context auto-injected into the
// system prompt of every agent owned by this user. Trim whitespace and
// treat empty strings as absent (null) so the system-prompt builder
// can use a simple truthiness check.
function normalizeMemberPrompt(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

// Personal preferences are read-time normalized, like the avatar fields: a
// legacy record without a language reads as "never chosen" (null), and the
// real field lands on the next save.
// An unrecognized language code (hand-edited file, or a code we dropped from
// SUPPORTED_LANGUAGES) degrades to null rather than being preserved, so the
// system-prompt clause can never be built from a language we don't know.
function normalizeLanguage(value: unknown): SupportedLanguageCode | null {
  return isSupportedLanguage(value) ? value : null;
}

// The theme: absent means never picked, and a theme this version does not have
// reads as that.
function themeOf(value: unknown): Pick<UserRecord, "theme"> {
  return isThemeId(value) ? { theme: value } : {};
}

// The recording mode word list (task 6e08239a): absent means never saved
// (the default row applies), and [] is a choice. A hand-edited list the
// route would refuse reads as never saved.
function recordingWordsOf(value: unknown): Pick<UserRecord, "recordingWords"> {
  if (!isRecordingWordList(value) || recordingWordsProblem(value) !== null)
    return {};
  return {
    recordingWords: value.map(({ word, standIn }) => ({ word, standIn })),
  };
}

// The Inbox dismiss list (task ddf02829): absent and [] both mean none, so
// [] is not stored. A hand-edited list keeps only its string keys.
function inboxDismissedOf(value: unknown): Pick<UserRecord, "inboxDismissed"> {
  if (!Array.isArray(value)) return {};
  const keys = value.filter(
    (k): k is string => typeof k === "string" && k !== "",
  );
  return keys.length > 0 ? { inboxDismissed: keys } : {};
}

// The Inbox seen marks (task 64d3950a), normalized as the dismiss list is.
function inboxSeenOf(value: unknown): Pick<UserRecord, "inboxSeen"> {
  const keys = inboxDismissedOf(value).inboxDismissed;
  return keys ? { inboxSeen: keys } : {};
}

// The sidebar's pinned list (agent ids and member:<userId> keys) and recent
// agents (task 5dac6b9b): absent and [] both mean none, so [] is not stored.
// A hand-edited list keeps its string entries, first place wins. The rules
// (dead entries, the bounds) live in server/sidebar-agents.ts; this only
// keeps the shape.
function agentIdListOf<K extends "pinnedAgents" | "recentAgents">(
  key: K,
  value: unknown,
): Partial<Pick<UserRecord, K>> {
  if (!Array.isArray(value)) return {};
  const ids = [
    ...new Set(
      value.filter((id): id is string => typeof id === "string" && id !== ""),
    ),
  ];
  return ids.length > 0 ? ({ [key]: ids } as Partial<Pick<UserRecord, K>>) : {};
}

// Avatar color (live-avatars feature). Stored as a normalized lowercase
// "#rrggbb" string. Legacy records without the field - or any record
// where the value isn't a valid hex color - fall back to a stable
// hash-of-userId pick from the curated palette. Read-time only; no
// file rewrite on boot (the new field lands on the next user-edit save).
function normalizeAvatarColor(value: unknown, userId: string): string {
  if (isHexColor(value)) return normalizeHexColor(value);
  return defaultGhostColorForUserId(userId);
}

// Avatar variant (live-avatars feature). One of the 8 GHOST_VARIANTS.
// Default for legacy records is "classic" - same body as the original
// PoC and the lowest-disruption fallback for anyone whose stored value
// drifts out of the supported set.
function normalizeAvatarVariant(value: unknown): GhostVariant {
  return isGhostVariant(value) ? value : "classic";
}

function pushStartOf(value: unknown): { pushStart?: PushStart } {
  return value === "kept" || value === "raised" ? { pushStart: value } : {};
}

// Treat a raw object as a user record. Used both for the post-migration
// format (id-keyed) and the legacy name-keyed format - the id field is
// optional here; load() assigns one if it's missing.
// `turnEndPush` is the retired one-box turn-end push (main only, never
// released); load() turns it into pushRooms.
type RawUserRecord = Partial<UserRecord> & {
  name?: unknown;
  turnEndPush?: unknown;
  // The version of the pack (shared/pack-fit.ts), on disk only.
  packVersion?: unknown;
};

function load(): Record<string, UserRecord> {
  if (loaded) return users;
  loaded = true;
  // Parse + normalize happens inside a try/catch so a corrupt or
  // unreadable users.json falls back to an empty map (current behavior:
  // surface the error in the log, then let the server continue with no
  // users). The migration persist is OUTSIDE that catch so a write
  // failure during the one-shot upgrade does NOT silently empty the
  // in-memory map - it propagates to the caller (server boot) and
  // halts the process. Operator restores from the pre-userid backup
  // bundle or fixes filesystem perms before retrying.
  let migratedAny = false;
  let leveled = 0;
  let withChats = 0;
  try {
    if (!existsSync(USERS_FILE)) {
      users = {};
      return users;
    }
    const parsed = JSON.parse(readFileSync(USERS_FILE, "utf-8")) as Record<
      string,
      RawUserRecord
    >;
    const result: Record<string, UserRecord> = {};
    const existingIds: string[] = [];
    // First pass: collect any ids that are already present, so the id
    // generator doesn't collide with them on the second pass.
    for (const value of Object.values(parsed)) {
      if (value && typeof value.id === "string" && value.id) {
        existingIds.push(value.id);
      }
    }
    for (const [storageKey, value] of Object.entries(parsed)) {
      if (!value || typeof value.name !== "string") continue;
      let id: string;
      if (typeof value.id === "string" && value.id) {
        id = value.id;
      } else {
        // Legacy record without an id - mint a fresh one. Existing
        // legacy sessions/agents/cronjobs that referenced this user by
        // name resolve to this new id at their own load time.
        id = generateUserId(existingIds);
        existingIds.push(id);
        migratedAny = true;
        console.log(
          `[migration] minted id=${id} for legacy user "${value.name}" (was keyed by "${storageKey}")`,
        );
      }
      // The retired turnEndPush box covered every room with notifications
      // on, so those rooms become the push rooms. Runs once: the rewrite
      // below drops turnEndPush.
      if ("turnEndPush" in value) migratedAny = true;
      const storedNotif = normalizeNotifRooms(value.notifRooms);
      const storedPush =
        value.turnEndPush === true && value.pushRooms === undefined
          ? [...storedNotif]
          : normalizeRoomIdList(value.pushRooms);
      // Each room sits on one view level (shared/room-view-level.ts): a
      // hidden or tucked room has no notifications or push, and a push room
      // notifies. A record from before the levels moves once to the nearest
      // level that keeps what the member gets.
      const stored = {
        hidden: normalizeRoomIdList(value.hidden),
        tucked: normalizeRoomIdList(value.tucked),
        notifRooms: storedNotif,
        pushRooms: storedPush,
      };
      const view = normalizeRoomViewLists(stored);
      if (
        view.notifRooms.join("\u0000") !== storedNotif.join("\u0000") ||
        view.pushRooms.join("\u0000") !== storedPush.join("\u0000")
      ) {
        migratedAny = true;
        leveled++;
      }
      const { notifRooms, pushRooms } = view;
      const { converted, ...pack } = loadedPack(value, id);
      if (converted) {
        migratedAny = true;
        withChats++;
      }
      result[id] = {
        id,
        name: value.name,
        // Default Room was removed (superseded by reload view-restore). A
        // legacy `defaultRoomId` field in an existing users.json is tolerated
        // and simply ignored here - reads never break, the field is dropped on
        // the next rewrite.
        notifRooms,
        createdAt:
          typeof value.createdAt === "number" ? value.createdAt : Date.now(),
        role: normalizeRole(value.role),
        allowedRooms: normalizeAllowedRooms(value.allowedRooms),
        // Backfill view prefs to [] for legacy records lacking them.
        hidden: view.hidden,
        order: normalizeRoomIdList(value.order),
        tucked: view.tucked,
        pushRooms,
        ...pushStartOf(value.pushStart),
        memberPrompt: normalizeMemberPrompt(value.memberPrompt),
        avatarColor: normalizeAvatarColor(value.avatarColor, id),
        avatarVariant: normalizeAvatarVariant(value.avatarVariant),
        language: normalizeLanguage(value.language),
        ...themeOf(value.theme),
        ...voiceChoiceOf(value),
        ...recordingWordsOf(value.recordingWords),
        ...inboxDismissedOf(value.inboxDismissed),
        ...inboxSeenOf(value.inboxSeen),
        ...agentIdListOf("pinnedAgents", value.pinnedAgents),
        ...agentIdListOf("recentAgents", value.recentAgents),
        ...timeZoneOf(value.timeZone),
        ...(value.pendingSignIn === true
          ? { pendingSignIn: true as const }
          : {}),
        ...pack,
      };
    }
    users = result;
    if (leveled > 0) {
      console.log(
        `[migration] moved the room view lists of ${leveled} user(s) onto one level per room`,
      );
    }
    if (withChats > 0) {
      console.log(
        `[migration] ${withChats} member(s) at Read only or Work with agents now read the chats of their rooms`,
      );
    }
  } catch (err) {
    console.error("Failed to load users.json:", err);
    users = {};
    fileReadable = false;
    return users;
  }
  if (migratedAny) {
    // Outside the parse-catch on purpose: if this write fails, propagate
    // so server boot aborts. Continuing with the migration applied in
    // memory but absent from disk would let acceptInvite issue sessions
    // for owners whose id-keyed shape vanishes on the next restart.
    persist();
  }
  return users;
}

// A member's pack from users.json. A pack on an owner, or one that does not
// parse (a hand-edited file), is dropped with a log line. `converted`: an old
// level, which the file must get as it counts now.
function loadedPack(
  value: { role?: unknown; pack?: unknown; packVersion?: unknown },
  id: string,
): { pack?: MemberPack; converted?: boolean } {
  if (value.pack === undefined) return {};
  const pack =
    normalizeRole(value.role) === "member" ? parseMemberPack(value.pack) : null;
  if (pack) {
    const now = storedPackNow(pack, value.packVersion);
    return { pack: now, converted: now !== pack };
  }
  console.warn(
    `[users] dropped the permission pack of user ${id}: ${normalizeRole(value.role) === "member" ? "it does not parse" : "an owner has none"}`,
  );
  return {};
}

// users.json is auth state: roles ride here, and acceptInvite calls
// claimUser/updateUserById before persisting the session. A swallowed write
// failure would let us issue a session for an in-memory owner whose role
// vanishes on restart. Persist must throw so callers can roll back.
function persist() {
  const stored = Object.fromEntries(
    Object.entries(users).map(([id, user]) => [
      id,
      user.pack ? { ...user, packVersion: PACK_VERSION } : user,
    ]),
  );
  atomicWriteFileSync(USERS_FILE, JSON.stringify(stored, null, 2));
}

export function listUsers(): UserRecord[] {
  load();
  return Object.values(users).sort((a, b) => a.name.localeCompare(b.name));
}

// False when users.json did not read, so an id with no record may be a live
// member's (task cfcb76f8: an app owner with no record does not run).
export function usersFileReadable(): boolean {
  load();
  return fileReadable;
}

// Resolve by stable identity id. Hot path: session validation, env
// selection, agent ownership. O(1) since users is id-keyed.
export function getUserById(
  id: string | null | undefined,
): UserRecord | undefined {
  if (!id) return undefined;
  load();
  return users[id];
}

// Resolve by case-insensitive display name. Used by invite minting
// (existing-user check) and invite acceptance. O(n) iteration over users;
// n is small (single-digit to low-hundreds) and the operation is rare.
export function getUserByName(
  name: string | null | undefined,
): UserRecord | undefined {
  if (!name) return undefined;
  load();
  const key = lowercaseKey(name);
  for (const u of Object.values(users)) {
    if (lowercaseKey(u.name) === key) return u;
  }
  return undefined;
}

// Compatibility wrapper. `getUser(name)` is the name-only lookup that
// existed pre-migration; kept here so a handful of call sites don't need
// updating in lockstep. Prefer getUserById for identity-bearing reads,
// getUserByName for invite/UI flows.
export function getUser(name: string): UserRecord | undefined {
  return getUserByName(name);
}

// True if any user has role "owner". Used by the bootstrap-on-empty-state
// path to decide whether to mint a bootstrap invite on server start.
export function hasOwner(): boolean {
  load();
  for (const u of Object.values(users)) if (u.role === "owner") return true;
  return false;
}

// Idempotent: if a record with this display name (case-insensitive)
// already exists, return it unchanged. Otherwise mint a fresh id and
// create the record. New records default to role "member"; pass
// role: "owner" only from the bootstrap flow.
export function claimUser(
  name: string,
  initial?: {
    language?: UserRecord["language"];
    memberPrompt?: string | null;
    notifRooms?: NotifRoomsSetting;
    role?: UserRole;
    allowedRooms?: string[];
    avatarColor?: string;
    avatarVariant?: string;
    pendingSignIn?: true;
    // A member's permission pack; dropped for an owner.
    pack?: MemberPack;
  },
): UserRecord {
  load();
  const existing = getUserByName(name);
  if (existing) return existing;
  const id = generateUserId(Object.keys(users));
  const role: UserRole = initial?.role === "owner" ? "owner" : "member";
  // Resolved allowedRooms is the basis for the default notifRooms - a
  // new user gets notified for every room they can see by default
  // (parallels the prior "notifRooms: all" semantics but now stored
  // as an explicit list).
  const resolvedAllowed = initial?.allowedRooms ?? [];
  const record: UserRecord = {
    id,
    name: name.trim(),
    notifRooms: initial?.notifRooms ?? [...resolvedAllowed],
    createdAt: Date.now(),
    role,
    // ACL allow-list. Strict string[] - no sentinel. New members
    // default to [] (no rooms visible until an owner grants access or
    // the member creates their own room). New owners need a snapshot
    // of current room ids passed in by the caller (invite acceptance
    // in auth.ts) to preserve "owners see everything" semantics; they
    // default to [] here if the caller omits the snapshot.
    allowedRooms: resolvedAllowed,
    // New users start with nothing hidden and the
    // default office-order room order.
    hidden: [],
    order: [],
    tucked: [],
    pushRooms: [],
    memberPrompt: normalizeMemberPrompt(initial?.memberPrompt),
    // Live-avatars defaults. Color is deterministic per user-id so the
    // same user gets a consistent hue across restarts; variant is the
    // baseline ghost shape. Both are user-editable post-creation.
    avatarColor:
      initial?.avatarColor !== undefined
        ? normalizeAvatarColor(initial.avatarColor, id)
        : defaultGhostColorForUserId(id),
    avatarVariant: normalizeAvatarVariant(initial?.avatarVariant),
    // Legacy invites can seed preferences; other creation paths start unset.
    language: normalizeLanguage(initial?.language),
    ...(initial?.pendingSignIn ? { pendingSignIn: true as const } : {}),
    ...(initial?.pack && role === "member" ? { pack: initial.pack } : {}),
  };
  users[id] = record;
  try {
    persist();
  } catch (err) {
    delete users[id];
    throw err;
  }
  return record;
}

// Display-name rule shared by member creation, the first-owner claim and the
// legacy invitee-chosen name.
export function isValidMemberName(name: string): boolean {
  return name.length <= 64 && /^[\p{L}\p{N} ._'-]+$/u.test(name);
}

// Why createMember would refuse this name, or null. The enterprise seat gate
// checks it before it asks for a seat.
export function memberNameRefusal(
  rawName: string,
): { code: "invalid_name" | "name_taken"; error: string } | null {
  load();
  const name = rawName.trim();
  if (!name || !isValidMemberName(name))
    return {
      code: "invalid_name",
      error:
        "Names use letters, digits, spaces and . _ ' - (at most 64 characters).",
    };
  if (getUserByName(name))
    return { code: "name_taken", error: `User "${name}" already exists` };
  if (isRemovedMemberName(name))
    return { code: "name_taken", error: removedNameError(name) };
  return null;
}

// Owner-created member (users.create). Unlike claimUser this refuses an
// existing name, and the record is marked pendingSignIn until the member
// accepts their first sign-in link.
export function createMember(
  rawName: string,
  initial: {
    role: UserRole;
    memberPrompt?: string | null;
    notifRooms?: string[];
    allowedRooms?: string[];
    avatarColor?: string;
    avatarVariant?: string;
    pack?: MemberPack;
  },
):
  | { ok: true; user: UserRecord }
  | { ok: false; code: "invalid_name" | "name_taken"; error: string } {
  const refusal = memberNameRefusal(rawName);
  if (refusal) return { ok: false, ...refusal };
  return {
    ok: true,
    user: claimUser(rawName.trim(), { ...initial, pendingSignIn: true }),
  };
}

// First accepted sign-in link of an owner-created member: removes
// pendingSignIn and stores the language the member picked. Returns a rollback
// for the caller's later persist failures; null when nothing changed.
export function completeFirstSignIn(
  id: string,
  language: SupportedLanguageCode | null | undefined,
  // Store the language but keep the first sign-in mark (a sign-in email
  // link whose address could not be confirmed).
  keepPending = false,
): (() => void) | null {
  load();
  const existing = users[id];
  if (!existing?.pendingSignIn) return null;
  if (keepPending && language == null) return null;
  const { pendingSignIn: _, ...rest } = existing;
  users[id] = {
    ...(keepPending ? existing : rest),
    ...(language != null ? { language } : {}),
  };
  try {
    persist();
  } catch (err) {
    users[id] = existing;
    throw err;
  }
  return () => {
    users[id] = existing;
    persist();
  };
}

// Fired after a persisted write changes what rooms a user can access: their
// role (owners reach every room by rule) or their allowedRooms as a SET (an
// order-only edit is no change). Every writer of either field goes through
// setUserRoleById or updateUserById, so this hook is the one owner of the
// invariant "an access change re-projects the user's live sockets":
// isomux-office.ts wires it at boot to refresh the cached ws.data.session and
// re-send that user's rooms, board and cronjobs. Two writers stay outside it on
// purpose, because no socket can exist for them: pruneStaleRoomRefs (boot
// only) and claimUser/createMember (a new user). Defaults to no-op so users.ts
// stays standalone; mirrors auth.ts's setOnSessionsChanged.
// previousAllowedRooms lets the listener tell a real change from a strip of a
// room that no longer exists (rooms.close).
export type UserAccessChange = {
  role: boolean;
  allowedRooms: boolean;
  previousAllowedRooms: readonly string[];
  // The permission pack changed by value (areas and ceiling).
  pack: boolean;
  // The record before the change, for the room chats a member newly reaches.
  previous: Pick<UserRecord, "role" | "allowedRooms" | "pack">;
};
let onUserAccessChangedHook: (
  userId: string,
  changed: UserAccessChange,
) => void = () => {};

export function setOnUserAccessChanged(
  cb: (userId: string, changed: UserAccessChange) => void,
): void {
  onUserAccessChangedHook = cb;
}

// The rooms that start at Push in a write that changes the member's access
// (server/office-push-start.ts). Defaults to none, as the access hook.
let roomsToPushAtAccess: (
  before: UserRecord,
  after: UserRecord,
) => readonly string[] = () => [];

export function setRoomsToPushAtAccess(cb: typeof roomsToPushAtAccess): void {
  roomsToPushAtAccess = cb;
}

// An exception must not fail the write.
function roomsToPush(before: UserRecord, after: UserRecord): readonly string[] {
  if (
    before.role === after.role &&
    sameRoomSet(before.allowedRooms, after.allowedRooms)
  )
    return [];
  try {
    return roomsToPushAtAccess(before, after);
  } catch (err) {
    console.error("[users] roomsToPushAtAccess threw:", err);
    return [];
  }
}

// A member's instructions changed (task 33891b5b): a rule ask may wait for
// a line in them. Defaults to no-op, as the access hook.
let onMemberPromptChangedHook: () => void = () => {};

export function setOnMemberPromptChanged(cb: () => void): void {
  onMemberPromptChangedHook = cb;
}

function sameRoomSet(a: readonly string[], b: readonly string[]): boolean {
  const set = new Set(a);
  return set.size === new Set(b).size && b.every((id) => set.has(id));
}

// Post-persist: the on-disk record is authoritative, notify the transport
// layer. A hook exception must not fail the (already-persisted) mutation.
function notifyAccessChange(
  id: string,
  before: UserRecord,
  after: UserRecord,
): void {
  const changed: UserAccessChange = {
    role: before.role !== after.role,
    allowedRooms: !sameRoomSet(before.allowedRooms, after.allowedRooms),
    previousAllowedRooms: before.allowedRooms,
    pack: !samePack(before.pack, after.pack),
    previous: {
      role: before.role,
      allowedRooms: before.allowedRooms,
      ...(before.pack ? { pack: before.pack } : {}),
    },
  };
  if (!changed.role && !changed.allowedRooms && !changed.pack) return;
  try {
    onUserAccessChangedHook(id, changed);
  } catch (err) {
    console.error("[users] onUserAccessChangedHook threw:", err);
  }
}

// An isolated member is not removed until removal moves their agents (task
// b94dfd25, slice 3): a removal passes the agents to an heir that may run as
// the office user. The removal route refuses; the record of their OS user
// outlives the user record either way (server/member-os-users.ts).
export const ISOLATED_REMOVAL_ERROR =
  "A member with their own OS user cannot be removed yet. Turn off their OS user first.";

// Promote/demote an existing user by id. No-op if the user doesn't exist
// or already has the target role. No production caller today (bootstrap
// promotion writes role + allowedRooms in one updateUserById); tests use it
// to set a role.
export function setUserRoleById(id: string, role: UserRole): boolean {
  load();
  const existing = users[id];
  if (!existing) return false;
  if (existing.role === role) return true;
  const { pack, ...rest } = existing;
  users[id] = { ...rest, role, ...(pack && role === "member" ? { pack } : {}) };
  try {
    persist();
  } catch (err) {
    users[id] = existing;
    throw err;
  }
  notifyAccessChange(id, existing, users[id]);
  return true;
}

// Compatibility wrapper. `setUserRole(name, role)` resolves by name and
// delegates to setUserRoleById.
export function setUserRole(name: string, role: UserRole): boolean {
  const u = getUserByName(name);
  if (!u) return false;
  return setUserRoleById(u.id, role);
}

// A removed member keeps their name until a restore or a delete (task
// 321e7b8e): records that name a member, such as task assignees, would
// otherwise reach a new person. "already exists" is what callers map to
// name_taken.
function removedNameError(name: string): string {
  return `User "${name}" already exists in Removed members. Restore or delete them first.`;
}

// Restore of a removed member (task 321e7b8e): the record comes back with its
// id. Refused when the id is live or a live user has the name.
export function restoreUserRecord(record: UserRecord):
  | { ok: true; user: UserRecord }
  | {
      ok: false;
      code: "exists" | "name_taken" | "member_os_user";
      error: string;
    } {
  load();
  if (users[record.id])
    return { ok: false, code: "exists", error: "The member is live." };
  if (getUserByName(record.name))
    return {
      ok: false,
      code: "name_taken",
      error: `User "${record.name}" already exists`,
    };
  users[record.id] = record;
  try {
    persist();
  } catch (err) {
    delete users[record.id];
    throw err;
  }
  return { ok: true, user: record };
}

// Delete by id. No-op if the user doesn't exist (idempotent). Sessions
// for this user are not evicted here - that's auth.ts's responsibility
// via the validate-then-evict path. Agents/cronjobs that referenced this
// user keep their userId; subsequent buildEnvFor calls resolve to no env.
export function deleteUserById(id: string): boolean {
  load();
  const existing = users[id];
  if (!existing) return false;
  delete users[id];
  try {
    persist();
  } catch (err) {
    users[id] = existing;
    throw err;
  }
  return true;
}

// Compatibility wrapper: delete by display name.
export function deleteUser(name: string): boolean {
  const u = getUserByName(name);
  if (!u) return false;
  return deleteUserById(u.id);
}

// Update an existing user's mutable fields. `name` change is allowed
// post-migration: the storage key is `id`, so a rename is purely a
// display-string change and sessions/agents/cronjobs referencing this
// user by id are unaffected. Case-insensitive uniqueness is still
// enforced on rename to avoid two users with the same effective name.
export function updateUserById(
  id: string,
  changes: Partial<
    Pick<
      UserRecord,
      | "name"
      | "role"
      | "notifRooms"
      | "allowedRooms"
      | "hidden"
      | "order"
      | "tucked"
      | "pushRooms"
      | "pushStart"
      | "memberPrompt"
      | "avatarColor"
      | "avatarVariant"
      | "language"
      | "theme"
      | "recordingWords"
      | "inboxDismissed"
      | "inboxSeen"
      | "pinnedAgents"
      | "recentAgents"
    >
  > &
    VoiceChange & {
      allowedRooms?: string[];
      pack?: MemberPack | null;
    },
): { ok: true; user: UserRecord } | { ok: false; error: string } {
  load();
  const existing = users[id];
  if (!existing) return { ok: false, error: `User id=${id} not found` };

  let nextName = existing.name;
  if (changes.name !== undefined) {
    const trimmed = String(changes.name).trim();
    if (!trimmed) return { ok: false, error: "Name cannot be empty" };
    // Case-insensitive collision check against OTHER users (case-only
    // changes to the same user pass through; the existing record is
    // skipped in the comparison).
    const newKey = lowercaseKey(trimmed);
    for (const u of Object.values(users)) {
      if (u.id === id) continue;
      if (lowercaseKey(u.name) === newKey) {
        return { ok: false, error: `User "${trimmed}" already exists` };
      }
    }
    if (isRemovedMemberName(trimmed))
      return { ok: false, error: removedNameError(trimmed) };
    nextName = trimmed;
  }

  const next: UserRecord = {
    id: existing.id,
    name: nextName,
    notifRooms:
      changes.notifRooms !== undefined
        ? normalizeNotifRooms(changes.notifRooms)
        : existing.notifRooms,
    createdAt: existing.createdAt,
    // The HTTP caller checks owner authority before passing a role.
    role: changes.role ?? existing.role,
    allowedRooms:
      changes.allowedRooms !== undefined
        ? normalizeAllowedRooms(changes.allowedRooms)
        : existing.allowedRooms,
    // View prefs are writable by SERVER-SIDE callers via updateUserById
    // (the owner-access migration and view.* routes), but NOT
    // exposed on the client update_user wire (that command omits hidden/order),
    // so a client cannot set them through here. Preserve when absent.
    hidden:
      changes.hidden !== undefined
        ? normalizeRoomIdList(changes.hidden)
        : existing.hidden,
    order:
      changes.order !== undefined
        ? normalizeRoomIdList(changes.order)
        : existing.order,
    tucked:
      changes.tucked !== undefined
        ? normalizeRoomIdList(changes.tucked)
        : existing.tucked,
    pushRooms:
      changes.pushRooms !== undefined
        ? normalizeRoomIdList(changes.pushRooms)
        : existing.pushRooms,
    ...pushStartOf(changes.pushStart ?? existing.pushStart),
    memberPrompt:
      changes.memberPrompt !== undefined
        ? normalizeMemberPrompt(changes.memberPrompt)
        : existing.memberPrompt,
    avatarColor:
      changes.avatarColor !== undefined
        ? normalizeAvatarColor(changes.avatarColor, existing.id)
        : existing.avatarColor,
    avatarVariant:
      changes.avatarVariant !== undefined
        ? normalizeAvatarVariant(changes.avatarVariant)
        : existing.avatarVariant,
    // Personal preferences: writable only by the self-scoped
    // PUT /api/me/preferences path (the client update_user wire omits them),
    // same posture as the view prefs above. Preserve when absent.
    language:
      changes.language !== undefined
        ? normalizeLanguage(changes.language)
        : existing.language,
    ...themeOf(changes.theme ?? existing.theme),
    ...changedVoice(existing, changes),
    ...recordingWordsOf(changes.recordingWords ?? existing.recordingWords),
    ...inboxDismissedOf(changes.inboxDismissed ?? existing.inboxDismissed),
    ...inboxSeenOf(changes.inboxSeen ?? existing.inboxSeen),
    ...agentIdListOf(
      "pinnedAgents",
      changes.pinnedAgents ?? existing.pinnedAgents,
    ),
    ...agentIdListOf(
      "recentAgents",
      changes.recentAgents ?? existing.recentAgents,
    ),
    ...timeZoneOf(existing.timeZone),
    ...(existing.pendingSignIn ? { pendingSignIn: true as const } : {}),
  };
  // A pack is a member's only: a promotion to owner drops it. The caller
  // refuses a pack for an owner.
  const pack = changes.pack === undefined ? existing.pack : changes.pack;
  if (pack && next.role === "member") next.pack = pack;
  const raised = roomsToPush(existing, next);
  if (raised.length > 0) {
    next.pushRooms = [...new Set([...next.pushRooms, ...raised])];
    next.notifRooms = [...new Set([...next.notifRooms, ...raised])];
  }

  users[id] = next;
  try {
    persist();
  } catch (err) {
    users[id] = existing;
    throw err;
  }
  notifyAccessChange(id, existing, next);
  if (existing.memberPrompt !== next.memberPrompt)
    try {
      onMemberPromptChangedHook();
    } catch (err) {
      console.error("[users] onMemberPromptChangedHook threw:", err);
    }
  return { ok: true, user: next };
}

// Walk every user record and remove any roomIds from allowedRooms /
// notifRooms that aren't in the supplied set of currently-valid room
// ids. Persisted in one write if anything was touched. Used at boot
// to clean up references to rooms that were closed in an earlier
// process before the close_room handler began pruning user records
// inline. Returns the count of users whose records changed.
export function pruneStaleRoomRefs(validRoomIds: string[]): number {
  load();
  const validSet = new Set(validRoomIds);
  let touched = 0;
  for (const key of Object.keys(users)) {
    const u = users[key];
    const newAllowed = u.allowedRooms.filter((id) => validSet.has(id));
    const newNotif = u.notifRooms.filter((id) => validSet.has(id));
    const newPush = u.pushRooms.filter((id) => validSet.has(id));
    if (
      newAllowed.length !== u.allowedRooms.length ||
      newNotif.length !== u.notifRooms.length ||
      newPush.length !== u.pushRooms.length
    ) {
      users[key] = {
        ...u,
        allowedRooms: newAllowed,
        notifRooms: newNotif,
        pushRooms: newPush,
      };
      touched++;
    }
  }
  if (touched > 0) {
    persist();
  }
  return touched;
}

// Compatibility wrapper for the WS dispatch path which still passes
// display name. Resolves to id via case-insensitive lookup, then
// delegates.
export function updateUser(
  name: string,
  changes: Partial<
    Pick<
      UserRecord,
      | "name"
      | "notifRooms"
      | "allowedRooms"
      | "memberPrompt"
      | "avatarColor"
      | "avatarVariant"
    >
  > & { allowedRooms?: string[] },
): { ok: true; user: UserRecord } | { ok: false; error: string } {
  const existing = getUserByName(name);
  if (!existing) return { ok: false, error: `User ${name} not found` };
  return updateUserById(existing.id, changes);
}

// The zone a session of member `userId` reported (task 2f7ee072): stored
// when it is a valid zone and differs from the stored one. Returns the new
// record when it changed, else null.
export function noteUserTimeZone(
  userId: string,
  value: unknown,
): UserRecord | null {
  load();
  const existing = users[userId];
  const zone = validTimeZone(value);
  if (!existing || !zone || existing.timeZone === zone) return null;
  const next: UserRecord = { ...existing, timeZone: zone };
  users[userId] = next;
  try {
    persist();
  } catch (err) {
    users[userId] = existing;
    throw err;
  }
  return next;
}

// The stored zone field: absent unless it is a valid zone.
function timeZoneOf(value: unknown): { timeZone?: string } {
  const zone = validTimeZone(value);
  return zone ? { timeZone: zone } : {};
}
