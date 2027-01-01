// Users: records, sessions, invites and presence.
// Imported through shared/types.ts.

import type { CompanyNoticeWire } from "../contract-shapes/company-sign-in.ts";
import type { GhostVariant } from "../avatar.ts";
import type { SupportedLanguageCode } from "../languages.ts";
import type { MemberPack } from "../pack-fit.ts";
import type { PresencePage } from "../presence-pages.ts";
import type { RecordingWord } from "../recording-redact.ts";
import type { ThemeId } from "../theme-ids.ts";
import type {
  VoiceChoice,
  VoiceInput,
  VoiceName,
  VoiceOutput,
} from "../voice.ts";
import type { ClaudeFamilyModels } from "./models.ts";

// Per-user record stored server-side in ~/.isomux/users.json. Keyed by
// `id` (stable hex) since the V2 identity-id migration; display name lives
// in the `name` field and can be renamed without breaking sessions/agents/
// cronjobs that reference the user via id.
//
// Both notifRooms and allowedRooms are strict string[] - no "all"
// sentinel. New users get an explicit snapshot of the rooms they're
// allowed to see at creation time; the create_room handler appends
// new room ids to the right users' lists as the office evolves.
export type NotifRoomsSetting = string[];

export type UserRole = "owner" | "member";

export type PushStart = "kept" | "raised";

export interface UserRecord {
  id: string; // stable 8-char hex; the storage key in users.json
  name: string; // display case, e.g. "Nil"; case-insensitively unique
  notifRooms: NotifRoomsSetting;
  createdAt: number;
  role: UserRole; // app-level role; owner can invite users, revoke sessions, and set per-user room access
  // Visual identity for the live-avatars feature. avatarColor is a hex
  // string ("#rrggbb"); avatarVariant picks one of the 8 ghost shapes in
  // shared/avatar.ts → GHOST_VARIANTS. Defaults are filled in at read
  // time in server/users.ts (hash-derived color, "classic" variant) so
  // legacy records without these fields render correctly. Editable
  // through update_user.
  avatarColor: string;
  avatarVariant: GhostVariant;
  // Member room-access GRANTS - strict string[] of roomIds a member
  // may access. ACCESS is rule-based: OWNERS reach every room by rule and IGNORE
  // this field (it is [] for an owner post-migration); members access exactly
  // the rooms granted here. No "all" sentinel. New members default to `[]` until
  // an owner grants access (users.setAccess, owner-only) or they create their
  // own room (the creator gets a grant). There is NO create_room owner fan-out.
  // WHICH accessible rooms a user shows, and in what order, is the separate view
  // preference (`hidden`/`order` below) - never this field.
  allowedRooms: string[];
  // View preference (per-user, non-security). These split the
  // VIEW (which accessible rooms a user shows, and in what order) out of
  // ACCESS (allowedRooms / owner rule). They never gate security; the
  // projection applies them ON TOP of the access set.
  //   - `hidden`: rooms the user has explicitly hidden from their own view.
  //     Effective shown = accessible \ hidden. An owner who hides a room
  //     still has ACCESS to it (a re-show consults only access, never this).
  //   - `order`: SPARSE explicit room order. Effective order = the rooms
  //     listed here (that are accessible+shown), in this order, then any
  //     remaining accessible+shown rooms in the office's room order. A
  //     brand-new or never-reordered user has `order: []` and falls back to
  //     the office order, so newly-created rooms append at the end for free.
  //   - `tucked`: shown rooms the user moved off the tab bar into its
  //     overflow chip. Unlike `hidden`, a tucked room stays in the projection,
  //     so its agents and presence still reach the user. A hidden room keeps
  //     its tucked flag; hidden wins at display.
  // All default to `[]` (backfilled on load for legacy records).
  hidden: string[];
  order: string[];
  tucked: string[];
  // Rooms whose turn ends also push to the member's devices
  // (server/web-push-delivery.ts). Independent of notifRooms, and held within
  // the shown rooms by the same clamp. Defaults to `[]`.
  pushRooms: string[];
  // How the member's notifications began (server/push-start.ts). "raised": the
  // first device took the rooms on their tab bar to Push, and a later room
  // starts there too. "kept": they had a device or a room at Push before.
  // Absent: no device yet. Only the server writes it.
  pushStart?: PushStart;
  // Self-described member profile prompt. Auto-injected into the system
  // prompt of every agent owned by this user, so the agent has standing
  // context about who its owner is. Other agents can also look up this
  // field for any user via ~/.isomux/users.json when a different member
  // messages them. Optional; null/empty means no profile prompt.
  // Named "member" rather than "owner" because the field exists on every
  // user record regardless of role (member is the superset; UserRole
  // "owner" is the admin-privilege flag).
  memberPrompt: string | null;
  // Personal preferences, written through PATCH /api/me/preferences, never
  // through the selfOrOwner users.update route. The language is SELF-only;
  // the voice fields also have PATCH /api/users/:username/voice, which an
  // owner reaches for a member (task 7a3b4114). They ride the same private
  // channels as the rest of this record (self + admin), never the public
  // wire.
  //
  // `language`: one of shared/languages.ts SUPPORTED_LANGUAGES, or null when
  // the user has never picked one. Drives the reply-language clause in the
  // agent system prompt plus the voice input/output locale. null means "no
  // clause" - agents behave exactly as they did before the setting existed.
  language: SupportedLanguageCode | null;
  // `theme`: the member's theme on every device. Absent: never picked, and
  // each browser keeps its own earlier pick, else the system's light or dark.
  theme?: ThemeId;
  // `voiceInput`: what the composer mic uses (shared/voice.ts). Absent means
  // not picked: the office default that applies, else "browser"
  // (resolveVoice).
  voiceInput?: VoiceInput;
  // `voiceOutput`: what read aloud uses, and `voiceName`, a Google or an
  // OpenAI voice: absent as for `voiceInput`.
  voiceOutput?: VoiceOutput;
  voiceName?: VoiceName;
  // `recordingWords`: the member's words and their stand-ins for recording
  // mode (shared/recording-redact.ts). Absent means never saved: the
  // default list (the office name) applies.
  recordingWords?: RecordingWord[];
  // The failed-agent Inbox items the member dismissed (task ddf02829), as
  // "<agentId>:<since>" keys (ui/inbox-agent-items.ts failureKey). Absent
  // reads as none. Written whole through prefs.update.
  inboxDismissed?: string[];
  // The ask ids and Inbox item keys the member's Asks tab showed, on any of
  // their devices (task 64d3950a), oldest first: the Inbox badge counts only
  // the open ones not in it. Only added to, through view.markInboxSeen, and
  // capped at INBOX_SEEN_MAX (the oldest go). Absent reads as none.
  inboxSeen?: string[];
  // The desktop sidebar's Pinned list (task 5dac6b9b), in the member's order,
  // written whole through view.setPinned: pinned agent ids and
  // member:<userId> keys (task b2889127, shared/sidebar-pins.ts). Absent
  // reads as none.
  pinnedAgents?: string[];
  // The agents the member last sent a message to from a signed-in session,
  // newest first (task 5dac6b9b): the sidebar's Recent list. The server
  // writes it on agents.sendMessage; absent reads as none.
  recentAgents?: string[];
  // The IANA time zone the member's browser last reported (task 2f7ee072):
  // their agents' TZ and the zone of the schedule times they set. Absent:
  // never reported.
  timeZone?: string;
  // Set when an owner creates the member (users.create); removed by the
  // member's first accepted sign-in link. Absent on every other record,
  // legacy ones included: absent means "has signed in".
  pendingSignIn?: true;
  // A member's permission pack (task 134b8f77): every identity of this member
  // (session, API tokens, agents, cron runs, apps) is capped to its areas.
  // Absent = a full member. Never on an owner.
  pack?: MemberPack;
}

// Office-wide user display metadata: the ONLY user shape allowed on an `all`
// event or the public roster. Excludes allowedRooms, memberPrompt, and
// view prefs by construction, so sensitive fields can never ride an `all`
// channel. Canonical home (next to UserRecord; ServerMessage references
// it); re-exported from contract-shapes.ts so the server
// route-table / event-registry import sites keep importing from one module.
export type UserPublicWire = Pick<
  UserRecord,
  "id" | "name" | "role" | "avatarColor" | "avatarVariant" | "createdAt"
>;

// Sent to the client over the WS at connect time so the UI knows whether to
// render owner-only surfaces (Access pane, "Sign out" reachability, etc.).
// Display name is derived from the user record at the moment of send, so a
// rename propagates to the wire on the next session_context emission.
export interface SessionContext {
  userId: string;
  username: string;
  role: UserRole;
  // 8-char display prefix of the current session. Lets the Access pane
  // identify "this is my row" without trusting the client to track it.
  // Used to hide the Revoke button on the user's own session row (the
  // server-side gate is the actual safety enforcement; this is UX only).
  currentSessionPrefix: string;
  // Per-WS-connection id (live-avatars feature). Multiple tabs of the
  // same user share `currentSessionPrefix` because the auth session is
  // cookie-scoped, but each tab gets its own connectionId so the per-
  // tab ghost identity stays distinct (per-session presence in the
  // design memo means per-tab, not per-cookie). Generated server-side
  // on WS open, sent down in session_context, and round-tripped in
  // every PresenceInfo so clients can filter their OWN connection's
  // ghost from the scene when in LogView.
  connectionId: string;
  // The Claude families that run an older model without effort and Auto in
  // this member's env (Bedrock or Vertex without a 5.x pin). The spawn and
  // edit dialogs pass it to the claudeFamilySupports* gates. Sent again when
  // office or personal variables are saved.
  limitedClaudeFamilies?: string[];
  // The models Claude families run in this member's env (ClaudeFamilyModels),
  // for the model labels in the spawn and cronjob dialogs.
  claudeFamilyModels?: ClaudeFamilyModels;
  // The office's voice default as it applies to this member (shared/voice.ts
  // officeVoiceFor): only what a key that reaches them can run. Sent again
  // when the default, a variable or a secret changes.
  officeVoice?: VoiceChoice;
  // Company sign-in is live: the sign-in page of a member then keeps the place
  // of their company account while it loads. Sent again when the switch turns.
  companySignIn?: boolean;
  // For an office owner: company sign-in is on with an owners group, so the
  // access page of a member asks who decides their role, and keeps the place of
  // the reason while it asks. Sent again when that changes.
  companyOwnersGroup?: boolean;
  // Of this connection's session. Sent again when it changes.
  companyNotice?: CompanyNoticeWire;
}

// Wire shape for an outstanding invite (owner UI). Raw token never crosses
// the wire - only the 8-char display prefix.
// What a sign-in link is for (task 3be8a01f). A member has at most one live
// link of each kind: a new link replaces only the older one of its kind.
// owner: made by an owner or the admin socket. self: New device. email: asked
// for on the sign-in wall. confirm: confirms a member's email address.
export type InviteKind = "owner" | "self" | "email" | "confirm";

// How a session was signed in (task 3be8a01f). Absent on sessions made
// before the field existed.
export type SessionSource =
  "invite" | "device" | "email" | "admin" | "claim" | "company";

export interface InviteWire {
  tokenPrefix: string;
  kind: InviteKind;
  username: string | null; // null when the invitee chooses their name (legacy)
  label?: string;
  role: UserRole;
  createdBy: string | null; // null for bootstrap (no owner existed yet)
  createdAt: number;
  expiresAt: number;
  bootstrap?: true; // present on bootstrap invites so the UI can label them
  // Owner list only (task 1492af52): the link has expired, and an owner can
  // still extend it.
  expired?: true;
  // An owner can give the link another 3 days (POST /api/invites/:prefix/extend).
  extendable?: true;
  // Legacy new-member invites only: room grants attached at mint time, which
  // seed the created record's allowedRooms on accept. Present only when
  // non-empty. Sign-in links for existing members never carry grants.
  allowedRooms?: string[];
}

// Wire shape for a single live-presence entry (live-avatars feature).
// One PresenceInfo per active WS connection whose ghost is renderable;
// off-scene sessions (viewMode "away" with no currentRoomId) are omitted
// from the broadcast entirely. Display fields (username, avatarColor,
// avatarVariant) are baked into the wire so clients don't need to join
// against the users map at render time - avoids races where a fresh
// presence_list arrives before users_list catches up.
export interface PresenceInfo {
  // Per-connection id matching SessionContext.connectionId on the
  // owning client. Stable for the lifetime of the WS; replaced on
  // reconnect. The React key + sort key for ghosts; clients identify
  // their OWN ghost by comparing this against
  // state.sessionContext.connectionId.
  connectionId: string;
  // Stable user id. The click-to-open-user-settings shortcut on a ghost
  // resolves to this id so the modal preopens the right user even if
  // their display name has just changed.
  userId: string;
  username: string;
  // Per-device label set in DeviceSettings (e.g. "Phone", "Laptop").
  // Surfaced on the name-tag chip so other members can tell which of
  // a user's devices the ghost belongs to. null when the device hasn't
  // picked a label - the chip falls back to just the username.
  device: string | null;
  avatarColor: string;
  avatarVariant: GhostVariant;
  // Global stable room id (matches RoomWire.id) where this session's ghost
  // appears - the SOLE presence room reference, ALWAYS a global id. Recipients
  // render the ghost only when it matches their OWN selected room id. null when
  // the session has not yet sent its first presence_update or is off-scene.
  currentRoomId: string | null;
  // Absent on older servers; null means waiting beside the lobby floor.
  lobbySpotId?: string | null;
  focusedAgentId: string | null;
  viewMode: "office" | "log" | "away";
  // Absent on older servers. The wall item the ghost stands beside.
  page?: PresencePage | null;
}

// Wire shape for an active session (owner UI).
export interface SessionWire {
  sessionPrefix: string; // 8-char display prefix; not the full token
  // Stable owning-user id (authoritative on the stored session). The Users
  // page groups sessions per user by this, so a rename or casing change can
  // never split one user's sessions across roster rows.
  userId: string;
  username: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  absoluteExpiresAt: number;
  userAgent: string | null;
  // Last-known device label for this session - the same client-supplied label
  // (DeviceSettings localStorage) that presence name-tags show, e.g. "Phone".
  // Stamped server-side from the session's own presence_update stream; null
  // until the device names itself. Read-only exposure: there
  // is no API to set it directly.
  device: string | null;
  // How the session was signed in; absent on sessions older than the field.
  source?: SessionSource;
}
