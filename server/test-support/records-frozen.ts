// The TS record checks as they decided before the switch (task 00d83732,
// slice 9): server/policy/records.ts as of 9682aa1fb (isPrivilegedAgent,
// isRoomBoundAgent, taskChangeAllowed, ownsPost, chatEditAllowed,
// chatDeleteAllowed, chatMarkReadAllowed and dmChangeAllowed), copied verbatim apart from import paths and names. They
// were mayChange (tasks.ts), ownsPost and the delete and markRead checks
// (members-chat.ts) and the DM author check (member-dms.ts). TEST ONLY: no
// production file imports it. It is the oracle of the record grid
// (server/policy/records.test.ts). A later change to a record rule edits
// rules/record.cedar and this copy in the same commit.

import { agentAccessOf, belowStandard } from "../../shared/agent-access.ts";
import type { Identity } from "../identity/index.ts";

// Whether an agent identity is at the privileged stop: the stop its token
// was minted with, or for a token from before the slider, its privileged
// set. Never chat:room, which every agent stop holds.
function isPrivilegedAgent(identity: Identity): boolean {
  if (identity.scope !== "agent") return false;
  if (identity.agentAccess) return identity.agentAccess === "privileged";
  return (
    agentAccessOf({
      privileged: identity.capabilities.includes("chat:members"),
    }) === "privileged"
  );
}

// An agent that is not privileged: it reaches only its live room, edits only
// its own posts and has no read pointer of its own.
function isRoomBoundAgent(identity: Identity): boolean {
  return identity.scope === "agent" && !isPrivilegedAgent(identity);
}

// An agent below Standard changes only the tasks it created.
export function frozenTaskChangeAllowed(
  identity: Identity,
  task: { createdByAgentId?: string },
): boolean {
  const limited =
    identity.scope === "agent" &&
    identity.agentAccess !== undefined &&
    belowStandard(identity.agentAccess);
  return !limited || task.createdByAgentId === identity.agentId;
}

// Whether identity wrote `post`: a room-bound agent by its agent id, any
// other identity by its user id.
function ownsPost(
  identity: Identity,
  post: { userId: string; agentId?: string },
): boolean {
  if (isRoomBoundAgent(identity))
    return !!identity.agentId && post.agentId === identity.agentId;
  return !!identity.userId && post.userId === identity.userId;
}

export function frozenChatEditAllowed(
  identity: Identity,
  post: { userId: string; agentId?: string },
): boolean {
  return ownsPost(identity, post);
}

// Its writer, or an office owner that is not a room-bound agent.
export function frozenChatDeleteAllowed(
  identity: Identity,
  post: { userId: string; agentId?: string },
  isOwner: (identity: Identity) => boolean,
): boolean {
  const ownerReach = !isRoomBoundAgent(identity) && isOwner(identity);
  return ownsPost(identity, post) || ownerReach;
}

// A room-bound agent would move its manager's pointer.
export function frozenChatMarkReadAllowed(identity: Identity): boolean {
  return !!identity.userId && !isRoomBoundAgent(identity);
}

// Only the member who wrote a DM message edits or deletes it.
export function frozenDmChangeAllowed(
  identity: Identity,
  message: { userId: string },
): boolean {
  return message.userId === identity.userId;
}
