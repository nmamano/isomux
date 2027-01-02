// In-memory presence map for the live-avatars feature. One PresenceState
// per active WS CONNECTION whose ghost is renderable - not per auth
// session: a single auth session (cookie) can back many concurrent tabs
// and each tab is its own ghost, so the key is the per-WS connectionId
// generated in server/isomux-office.ts at upgrade time. Off-scene sessions
// (viewMode "away" with no currentRoomId) are kept here for cleanup
// bookkeeping but excluded from the wire by the per-WS broadcast helper
// in server/isomux-office.ts.
//
// Lifecycle:
//   - WS open: nothing yet - wait for the client to send presence_update.
//     The client emits one immediately after session_context arrives.
//   - presence_update: the client sends a global currentRoomId; the server
//     validates it against the sender's room access (live room + canAccess,
//     else null), then setPresence().
//   - presence_update with a tab id (ui/presence-tab.ts, survives a reload):
//     setPresence drops any other connection of the same member with the
//     same tab id at once, so a reloaded page never shows its ghost twice
//     while the old socket's close is late. The replaced connection's later
//     updates are ignored.
//   - A hidden page (ui/page-visible.ts) sends a null room, so its ghost
//     leaves the floor at once and comes back when the page shows again.
//   - WS close (the socket idle timeout included): removePresence();
//     broadcast only if the entry existed.
//   - Every inbound frame (the page's 25 s ping included) is activity
//     (notePresenceActivity). A connection with no frame for
//     PRESENCE_STALE_MS is marked stale by the sweep and leaves the wire,
//     while its socket stays open (iOS answers the socket's own pings for a
//     suspended page); its next frame brings the ghost back.
//
// State is NOT persisted. A server restart wipes the map; clients re-send
// presence_update on their reconnect path (no server-side rehydrate).

import { LOBBY_ROOM_ID, LOBBY_SPOT_IDS } from "../shared/types.ts";
import { PRESENCE_PAGES, type PresencePage } from "../shared/presence-pages.ts";
import {
  assignLobbySpot,
  pickLobbySpot,
  type LobbyAssignment,
} from "./lobby-presence.ts";
import { SEEN_ACTIVE_MS } from "../shared/member-input.ts";
import type { GhostVariant } from "../shared/avatar.ts";

export interface PresenceState {
  connectionId: string;
  userId: string;
  username: string;
  // Per-device label sent by the client (DeviceSettings localStorage).
  // Null when the device hasn't named itself yet.
  device: string | null;
  avatarColor: string;
  avatarVariant: GhostVariant;
  // GLOBAL room id - the SOLE presence room reference. Per-recipient broadcast
  // filters by each recipient's visible rooms but emits this SAME id (no dense
  // remap post-cut). null when the session hasn't sent its first presence_update
  // yet or when the sender's claimed room was rejected by the access sanitizer.
  currentRoomId: string | null;
  focusedAgentId: string | null;
  viewMode: "office" | "log" | "away";
  // The open page whose wall item the ghost stands beside, or null.
  page: PresencePage | null;
  lastSeenAt: number;
  lobbySpotId?: string | null;
  // The sender's tab id (ui/presence-tab.ts); absent or null when none.
  // Server-only: never on the wire to other members.
  tabId?: string | null;
  // Server-only, like tabId. The last input on the page; null or absent while
  // it is hidden.
  lastInputAt?: number | null;
  // The 1:1 chat that shows: the other member's id.
  chatMemberId?: string | null;
  // The agent the member is in a call with.
  callAgentId?: string | null;
}

const presences = new Map<string, PresenceState>();

// Connections whose ghost a newer connection of the same tab took over. A
// late update from one of them is ignored, so it never brings the old ghost
// back nor drops the new one. Its close (or idle timeout) clears the id.
const replaced = new Set<string>();

// Connections that sent no frame for PRESENCE_STALE_MS. Only a frame
// (notePresenceActivity) clears the mark, never setPresence: a lobby move
// rewrites other members' entries and must not bring a silent ghost back.
// Close and tab takeover drop it.
const stale = new Set<string>();

// A page that stopped sending (suspended, killed, network gone) while its
// socket stays open leaves the wire after this long with no inbound frame.
export const PRESENCE_STALE_MS = 60_000;

// An inbound frame on the connection. Returns true when it brings a ghost
// back on the wire (a stale entry with a room).
export function notePresenceActivity(
  connectionId: string,
  now: number = Date.now(),
): boolean {
  const p = presences.get(connectionId);
  if (!p) return false;
  presences.set(connectionId, { ...p, lastSeenAt: now });
  if (!stale.delete(connectionId)) return false;
  return p.currentRoomId !== null;
}

// Mark the entries with no frame for PRESENCE_STALE_MS. Returns true when a
// ghost that was on the wire (an entry with a room) left it.
export function sweepStalePresence(now: number = Date.now()): boolean {
  let changed = false;
  for (const p of presences.values()) {
    if (stale.has(p.connectionId)) continue;
    if (now - p.lastSeenAt <= PRESENCE_STALE_MS) continue;
    stale.add(p.connectionId);
    if (p.currentRoomId !== null) changed = true;
  }
  return changed;
}

export function isPresenceStale(connectionId: string): boolean {
  return stale.has(connectionId);
}

// The longest tab id the server keeps; a longer one counts as none.
export const MAX_PRESENCE_TAB_ID_LENGTH = 64;

// The tab id from a presence_update, or null when it is not a usable string.
export function presenceTabFromWire(raw: unknown): string | null {
  return typeof raw === "string" &&
    raw.length > 0 &&
    raw.length <= MAX_PRESENCE_TAB_ID_LENGTH
    ? raw
    : null;
}

// The page's wall item counts only while the sender is away from the office
// view; anything else on the wire is dropped to null.
export function presencePageFromWire(
  viewMode: PresenceState["viewMode"],
  raw: unknown,
): PresencePage | null {
  return viewMode === "away" &&
    (PRESENCE_PAGES as readonly unknown[]).includes(raw)
    ? (raw as PresencePage)
    : null;
}

// Test-only: drop all presence so a fresh in-process harness boot starts with
// no ghosts from a prior boot's sockets. Not a production path.
export function _testClearPresence(): void {
  presences.clear();
  replaced.clear();
  stale.clear();
  uses.clear();
}

// Upsert. Returns true if the visible-to-clients state actually changed
// (so callers can avoid a no-op broadcast on a repeated identical
// update - e.g. focus-change handlers that fire from multiple effect
// dependencies on the same dispatch).
export function setPresence(state: PresenceState): boolean {
  if (replaced.has(state.connectionId)) return false;
  // A reload: the same member's same tab on a new connection. Drop the old
  // connection's ghost now, before the lobby spot pick, so its spot is free.
  let tookOver = false;
  if (state.tabId) {
    for (const [connectionId, p] of presences) {
      if (
        connectionId !== state.connectionId &&
        p.userId === state.userId &&
        p.tabId === state.tabId
      ) {
        presences.delete(connectionId);
        replaced.add(connectionId);
        stale.delete(connectionId);
        tookOver = true;
      }
    }
  }
  const existing = presences.get(state.connectionId);
  if (state.currentRoomId === LOBBY_ROOM_ID) {
    if (
      existing?.currentRoomId === LOBBY_ROOM_ID &&
      state.lobbySpotId === undefined
    ) {
      state = {
        ...state,
        lobbySpotId: existing.lobbySpotId,
      };
    } else if (state.lobbySpotId === undefined) {
      const next = assignLobbySpot(
        lobbyAssignments(),
        LOBBY_SPOT_IDS,
        state.connectionId,
        Math.random,
      );
      state = { ...state, ...next };
    }
  } else {
    state = { ...state, lobbySpotId: undefined };
  }
  presences.set(state.connectionId, state);
  noteUse(state);
  if (!existing || tookOver) return true;
  return (
    existing.username !== state.username ||
    existing.device !== state.device ||
    existing.avatarColor !== state.avatarColor ||
    existing.avatarVariant !== state.avatarVariant ||
    existing.currentRoomId !== state.currentRoomId ||
    existing.focusedAgentId !== state.focusedAgentId ||
    existing.viewMode !== state.viewMode ||
    existing.page !== state.page ||
    existing.lobbySpotId !== state.lobbySpotId
  );
}

// Remove. Idempotent: returns true only if an entry actually existed.
// Used by the close handler so reconnect churn doesn't spam
// presence_list to every other client.
export function removePresence(connectionId: string): boolean {
  replaced.delete(connectionId);
  stale.delete(connectionId);
  return presences.delete(connectionId);
}

export function getPresence(connectionId: string): PresenceState | undefined {
  return presences.get(connectionId);
}

// Snapshot of all current presence rows. Per-recipient VISIBILITY filtering
// happens in the broadcast helper (server/isomux-office.ts) - entries carry the stable
// currentRoomId unchanged (no remap) - so this module stays free of
// room-projection dependencies.
export function listAllPresence(): PresenceState[] {
  return Array.from(presences.values());
}

// Re-denormalize a user's inline display fields across every presence
// entry that belongs to them. Called after update_user succeeds so
// other clients see the rename / color change / variant change on
// their existing ghosts without waiting for the next presence_update
// from the user themselves. Optionally also clamps currentRoomId
// against a new allowedRooms snapshot (covers the access-revoke race
// where a member's tab still thinks it can see a room the owner just
// removed). Returns true if any visible state changed so callers can
// broadcast conditionally.
export function refreshPresenceForUser(
  userId: string,
  display: { name: string; avatarColor: string; avatarVariant: GhostVariant },
  allowedRoomIds?: ReadonlySet<string>,
): boolean {
  let changed = false;
  for (const [connectionId, p] of presences) {
    if (p.userId !== userId) continue;
    let next: PresenceState = p;
    if (
      p.username !== display.name ||
      p.avatarColor !== display.avatarColor ||
      p.avatarVariant !== display.avatarVariant
    ) {
      next = {
        ...next,
        username: display.name,
        avatarColor: display.avatarColor,
        avatarVariant: display.avatarVariant,
      };
      changed = true;
    }
    if (
      allowedRoomIds !== undefined &&
      next.currentRoomId !== null &&
      next.currentRoomId !== LOBBY_ROOM_ID &&
      !allowedRoomIds.has(next.currentRoomId)
    ) {
      next = { ...next, currentRoomId: null, lastSeenAt: Date.now() };
      changed = true;
    }
    if (next !== p) {
      presences.set(connectionId, next);
    }
  }
  return changed;
}

function lobbyAssignments(): LobbyAssignment[] {
  return listAllPresence()
    .filter((p) => p.currentRoomId === LOBBY_ROOM_ID)
    .map((p) => ({
      connectionId: p.connectionId,
      lobbySpotId: p.lobbySpotId ?? null,
    }));
}

function applyLobbyAssignments(rows: LobbyAssignment[]): boolean {
  let changed = false;
  for (const row of rows) {
    const current = presences.get(row.connectionId)!;
    if (setPresence({ ...current, ...row })) changed = true;
  }
  return changed;
}

export function moveLobbyPresence(
  connectionId: string,
  spotId: string,
): boolean {
  return applyLobbyAssignments(
    pickLobbySpot(lobbyAssignments(), LOBBY_SPOT_IDS, connectionId, spotId),
  );
}

// When the last input was, from a frame's inputAgoMs, or null when it is not a
// usable number.
export function inputAtFromWire(raw: unknown, now: number): number | null {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0
    ? now - raw
    : null;
}

// A ping's input (ui/ws.ts).
export function notePresenceInput(connectionId: string, inputAt: number): void {
  const p = presences.get(connectionId);
  if (!p) return;
  const next = { ...p, lastInputAt: inputAt };
  presences.set(connectionId, next);
  noteUse(next);
}

// A ping's inputAgoMs: absent from a hidden page, and then nothing changes.
export function noteInput(connectionId: string, inputAgoMs: unknown): void {
  const at = inputAtFromWire(inputAgoMs, Date.now());
  if (at !== null) notePresenceInput(connectionId, at);
}

// Where the member is, from a presence_update.
export function presenceWhereFromWire(
  cmd: { inputAgoMs?: unknown; chatMemberId?: unknown; callAgentId?: unknown },
  now: number,
): Pick<PresenceState, "lastInputAt" | "chatMemberId" | "callAgentId"> {
  const idOf = (raw: unknown) =>
    typeof raw === "string" && raw.length > 0 && raw.length <= 128 ? raw : null;
  return {
    lastInputAt: inputAtFromWire(cmd.inputAgoMs, now),
    chatMemberId: idOf(cmd.chatMemberId),
    callAgentId: idOf(cmd.callAgentId),
  };
}

// The newest input by member, and by member and the 1:1 chat it was in. It
// outlives the connection.
const uses = new Map<string, number>();
const chatKey = (userId: string, memberId: string) => `${userId}\0${memberId}`;

function noteUse(p: PresenceState): void {
  const at = p.lastInputAt ?? null;
  if (at === null) return;
  noteUseAt(p.userId, at);
  if (p.chatMemberId) noteUseAt(chatKey(p.userId, p.chatMemberId), at);
}

function noteUseAt(key: string, at: number): void {
  uses.set(key, Math.max(uses.get(key) ?? at, at));
}

// The last input on a page that is hidden now (hiddenInputAgoMs). It moves
// lastUse only: the member is not at the office by it.
export function noteInputBeforeHide(userId: string, agoMs: unknown): void {
  const at = inputAtFromWire(agoMs, Date.now());
  if (at !== null) noteUseAt(userId, at);
}

// Asked now, not read from `stale`: the sweep comes later.
const sends = (p: PresenceState, now: number) =>
  now - p.lastSeenAt <= PRESENCE_STALE_MS;

const inUse = (p: PresenceState, now: number) =>
  sends(p, now) &&
  p.lastInputAt !== undefined &&
  p.lastInputAt !== null &&
  now - p.lastInputAt <= SEEN_ACTIVE_MS;

export type ChatInView = { agentId: string } | { memberId: string };

// Whether the member uses a page of the office now.
export function atOffice(userId: string, now: number): boolean {
  return listAllPresence().some((p) => p.userId === userId && inUse(p, now));
}

// Whether the member is in a call with the agent, also on a hidden page.
export function inCall(userId: string, agentId: string, now: number): boolean {
  return listAllPresence().some(
    (p) => p.userId === userId && p.callAgentId === agentId && sends(p, now),
  );
}

// Whether the member uses this chat now, or is in a call with the agent.
export function inChat(userId: string, chat: ChatInView, now: number): boolean {
  if ("agentId" in chat && inCall(userId, chat.agentId, now)) return true;
  return listAllPresence().some(
    (p) =>
      p.userId === userId &&
      inUse(p, now) &&
      ("memberId" in chat
        ? p.chatMemberId === chat.memberId
        : p.viewMode === "log" && p.focusedAgentId === chat.agentId),
  );
}

// The member's newest input on any page, also of a connection that is gone.
// Null: none since the server started.
export function lastUse(userId: string): number | null {
  return uses.get(userId) ?? null;
}

// The same for their 1:1 chat with this member.
export function lastChatUse(userId: string, memberId: string): number | null {
  return uses.get(chatKey(userId, memberId)) ?? null;
}
