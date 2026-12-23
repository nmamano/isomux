// The ask answer rules as they were before task 00d83732 slice 18 moved
// them into the policy core (server/policy/asks.ts, rules/ask.cedar),
// verbatim at main 50ddb196 but for the names (frozenAskVisibleTo,
// frozenAskShownToOwnerAsOther). The grids compare the live answers with
// these. Test support only.

import { askAgentId } from "../asks.ts";
import { askMemberIds, type AskAudienceDeps } from "../ask-audience.ts";
import type { AskEntry } from "../../shared/types.ts";

// Whether a member sees an ask and may answer it, decided live: the member
// it names, or for an office secret request any office owner (or the one
// owner the request names), and in both
// cases only while the member can reach the agent's room. Every list and push
// of the member's own asks, and every answer check, goes through here; an
// office owner's view of other members' asks is askShownToOwnerAsOther.
export function frozenAskVisibleTo(
  entry: AskEntry,
  userId: string | null,
  deps: AskAudienceDeps,
): boolean {
  if (!userId) return false;
  // An ask with no agent has no room: its member only.
  if (askAgentId(entry) === null) return userId === entry.memberUserId;
  const roomId = deps.agentRoomId(entry.agentId);
  if (roomId === null || !deps.canSeeRoom(userId, roomId)) return false;
  // The answerer must still be allowed to write the secrets the value goes
  // to (task 315a62c0): their own, or any as an office owner, or the
  // manager's as the member the request names (task 8956535e).
  if (entry.secret?.scope === "office")
    return (
      deps.isOfficeOwner(userId) &&
      (entry.secret.answerUserId === undefined ||
        entry.secret.answerUserId === userId)
    );
  if (entry.room) return !deps.roomHidden(userId, roomId);
  if (!askMemberIds(entry, deps).includes(userId)) return false;
  const owner = entry.secret?.ownerUserId;
  if (owner === undefined || owner === userId || deps.isOfficeOwner(userId))
    return true;
  // The member a secret or variable request names (task 8956535e), while
  // the request's owner still manages the agent: the value goes to the
  // manager. A kept app's request after a manager move fails here.
  const kind = entry.secret?.kind;
  return (
    (kind === undefined || kind === "variable") &&
    entry.memberUserId === userId &&
    deps.agentManagerId !== undefined &&
    deps.agentManagerId(entry.agentId) === owner
  );
}

// Whether an office owner sees and may answer an ask as another member's: an
// ask askVisibleTo does not admit for them, not a secret or sudo request, whose agent is
// in a room they can reach.
export function frozenAskShownToOwnerAsOther(
  entry: AskEntry,
  userId: string | null,
  deps: AskAudienceDeps,
): boolean {
  // A room ask is for every member who shows the room: an owner who hides it
  // does not get it back here.
  if (
    !userId ||
    !deps.isOfficeOwner(userId) ||
    entry.secret ||
    entry.sudo ||
    entry.room
  )
    return false;
  if (frozenAskVisibleTo(entry, userId, deps)) return false;
  // An app's page with no agent shows to every owner, as an app page with no
  // room did; the office's page about a member's feature to nobody else.
  if (askAgentId(entry) === null) return entry.app !== undefined;
  const roomId = deps.agentRoomId(entry.agentId);
  return roomId !== null && deps.canSeeRoom(userId, roomId);
}
