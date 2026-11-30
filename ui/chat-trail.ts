// Where Back goes from a chat (task 68ead740; Nil: "esc, back button and
// browser back arrow always go back to where you came from"). The trail is a
// stack of the views a chat was opened from, top last. Back from a chat pops
// the top and restores it whole; a chat with no trail (restored at boot,
// opened by a cold /agents/<id> link) goes up to its agent's room view
// instead. Tab/Shift+Tab and the phone swipe cycle between agents, and the
// phone's chat switcher steps between human chats (task 58678b09): both keep
// the trail as it is, so Back never undoes a cycle.
//
// Invariant: the trail is non-empty only while a chat (an agent's or a human
// chat) is open - a view with no chat clears it - so only the bottom entry
// can have a null chat key. trailAfter keeps this itself; it does not rely on
// the caller. Pure and DOM-free, like ui/page-stack.ts.

import { isBackSeat } from "../shared/desks.ts";
import { LOBBY_ROOM_ID } from "../shared/types.ts";
import type { PageStack } from "./page-stack.ts";
import { humanChatId, type HumanChatKey } from "./human-chat.ts";
import type { PageCloseTarget } from "./page-close.tsx";

/** One view of the office, as Back restores it. */
export type TrailView = {
  /** The open pages, bottom first (ui/page-stack.ts). */
  pages: PageStack;
  /** The open agent chat, or null. */
  agentId: string | null;
  /** The open human chat (a room's chat or a DM), or null. */
  humanChat: HumanChatKey | null;
  /** The current room (the store's currentRoomId). */
  roomId: string | null;
  /** The Lobby shows. */
  lobby: boolean;
  /** The current room's back screen is open. */
  backRoom: boolean;
  /** The agent chat panel over the Inbox, or null. Not a chat key. */
  inboxChat: string | null;
};

/** The views behind the open chat, bottom first; the last is where Back goes. */
export type ChatTrail = readonly TrailView[];

/** A chat change that must not push: a cycle between agents or a step in
 *  the phone's chat switcher (both "cycle"), a Back that
 *  restores a trail entry, the boot restore or a cold /agents/<id> link.
 *  `to` is the chat key the change goes to; the intent counts only for a
 *  change to that key. */
export type TrailIntent = {
  kind: "cycle" | "back" | "boot";
  to: string;
} | null;

/** Most entries a trail keeps; the oldest go first. A sanity bound. */
export const TRAIL_CAP = 50;

/** The view's chat, as one string, or null when no chat is open. A human
 *  chat comes first, as in the content render; a page over a chat keeps the
 *  chat's key; the Inbox chat panel is not a chat. */
export function chatKeyOf(view: TrailView): string | null {
  if (view.humanChat !== null) return humanChatKey(view.humanChat);
  if (view.agentId !== null) return agentChatKey(view.agentId);
  return null;
}

/** The chat key of a human chat, for an intent. */
export function humanChatKey(chat: HumanChatKey): string {
  return `human:${humanChatId(chat)}`;
}

/** The chat key of an agent's chat, for an intent. */
export function agentChatKey(agentId: string): string {
  return `agent:${agentId}`;
}

/** The trail after the view changed from `prev` to `next`. A change to
 *  another chat pushes `prev` unless `intent` names that chat; a view with no
 *  chat clears the trail; anything else leaves it. */
export function trailAfter(
  trail: ChatTrail,
  prev: TrailView,
  next: TrailView,
  intent: TrailIntent,
): ChatTrail {
  const to = chatKeyOf(next);
  if (to === null) return trail.length === 0 ? trail : [];
  const from = chatKeyOf(prev);
  if (to === from) return trail;
  if (intent !== null && intent.to === to) return trail;
  // Only the bottom entry has no chat: a push from such a view starts anew.
  const kept = from === null ? [] : trail;
  return [...kept, prev].slice(-TRAIL_CAP);
}

/** The trail Back reads from `view`: the top entries that would change
 *  nothing go - the same chat with no page over it, which a cycle back to
 *  the chat a door left leaves on top. */
export function backTrailOf(trail: ChatTrail, view: TrailView): ChatTrail {
  const key = chatKeyOf(view);
  let end = trail.length;
  while (end > 0) {
    const top = trail[end - 1];
    if (top.pages.length > 0 || chatKeyOf(top) !== key) break;
    end--;
  }
  return end === trail.length ? trail : trail.slice(0, end);
}

/** What Back from a chat names and goes to when `view` is the trail's top:
 *  its top page, its human chat, its agent (by `agentName`; an agent that is
 *  gone counts as no chat), its back screen, the Lobby, or the office. */
export function trailTarget(
  view: TrailView,
  agentName: (agentId: string) => string | null,
): PageCloseTarget {
  const top = view.pages.at(-1);
  if (top !== undefined) return { kind: "page", page: top };
  if (view.humanChat !== null) return { kind: "chat", chat: view.humanChat };
  const name = view.agentId === null ? null : agentName(view.agentId);
  if (name !== null) return { kind: "agent", name };
  // The Lobby shows over the room, so it wins over that room's back screen.
  if (view.lobby) return { kind: "lobby" };
  if (view.backRoom) return { kind: "backRoom" };
  return { kind: "office" };
}

/** What Back names and goes to from an agent's chat with no trail: up to the
 *  room view the agent sits in - the back screen for a back seat, the Lobby
 *  for the receptionist, else the office. */
export function fallbackTarget(agent: {
  desk: number;
  roomId: string;
}): PageCloseTarget {
  if (isBackSeat(agent.desk)) return { kind: "backRoom" };
  if (agent.roomId === LOBBY_ROOM_ID) return { kind: "lobby" };
  return { kind: "office" };
}
