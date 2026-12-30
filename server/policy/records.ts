// The record checks inside handlers (row 8 of
// internal-docs/policy-core-design.md, task 00d83732 slice 9): a handler
// decides on the stored record it then changes. One function per decision
// point; the handler keeps its status and code. Cedar decides
// (rules/record.cedar); the TS rules it replaced are frozen in
// server/test-support/records-frozen.ts.
//
// - record.task.change: tasks.update, claim, done and delete.
// - record.chat.edit, record.chat.delete, record.chat.markRead: room chat.
// - record.dm.change: a member DM's edit and delete.
// - record.messages.read: an agent's read of a member's whole message log.
//
// The loader makes the lookups of the TS rule, in its order, and no other:
// the owner answer only for a chat delete by an identity that is not
// room-bound. Every other fact is on the identity or the record.

import { agentAccessOf } from "../../shared/agent-access.ts";
import { reachAgentId, type Identity } from "../identity/index.ts";
import {
  decide,
  type DecisionAnswer,
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
  type PolicyRequest,
  type RecordAction,
} from "./core.ts";
import { stopRank } from "./facts.ts";

export type RecordRequest = Extract<PolicyRequest, { action: RecordAction }>;

// The record fields the rules read; absent is "".
export interface RecordFields {
  userId?: string;
  agentId?: string;
  createdByAgentId?: string;
}

// Whether an agent identity is at the privileged stop: the stop its token
// was minted with, or for a token from before the slider, its privileged
// set. Never chat:room, which every agent stop holds.
export function isPrivilegedAgent(identity: Identity): boolean {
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
export function isRoomBoundAgent(identity: Identity): boolean {
  return identity.scope === "agent" && !isPrivilegedAgent(identity);
}

// The facts of one record decision. `isOwner` is called only for
// record.chat.delete by an identity that is not room-bound, once.
export function loadRecordFacts(
  action: RecordAction,
  identity: Identity,
  record: RecordFields,
  isOwner?: (identity: Identity) => boolean,
): RecordRequest {
  const officeOwner =
    action === "record.chat.delete" &&
    !isRoomBoundAgent(identity) &&
    isOwner?.(identity) === true;
  return {
    action,
    principal: {
      scope: identity.scope,
      userId: identity.userId ?? "",
      agentId: identity.agentId ?? "",
      reachAgentId: reachAgentId(identity) ?? "",
      // An app's is its owner agent's stop (Identity.ownerAgent).
      stopRank: stopRank(
        identity.agentAccess ?? identity.ownerAgent?.access ?? "standard",
      ),
      privileged: isPrivilegedAgent(identity),
      officeOwner,
    },
    resource: {
      userId: record.userId ?? "",
      agentId: record.agentId ?? "",
      createdByAgentId: record.createdByAgentId ?? "",
    },
    context: {},
  };
}

// The answer of rules/record.cedar.
function allowed(
  action: RecordAction,
  identity: Identity,
  record: RecordFields,
  isOwner?: (identity: Identity) => boolean,
): DecisionAnswer {
  const decision = decide(loadRecordFacts(action, identity, record, isOwner));
  if (decision.allow) return true;
  if (
    decision.code === POLICY_FACTS_INVALID ||
    decision.code === POLICY_ENGINE_ERROR
  )
    return decision.code;
  return false;
}

// tasks.update, claim, done, delete: an agent below Standard, or an app of
// one, changes only the tasks that agent created.
export function taskChangeAllowed(
  identity: Identity,
  task: { createdByAgentId?: string },
): DecisionAnswer {
  return allowed("record.task.change", identity, {
    createdByAgentId: task.createdByAgentId,
  });
}

// A room chat post's edit: only its writer.
export function chatEditAllowed(
  identity: Identity,
  post: { userId: string; agentId?: string },
): DecisionAnswer {
  return allowed("record.chat.edit", identity, {
    userId: post.userId,
    agentId: post.agentId,
  });
}

// A room chat post's delete: its writer, or an office owner that is not a
// room-bound agent.
export function chatDeleteAllowed(
  identity: Identity,
  post: { userId: string; agentId?: string },
  isOwner: (identity: Identity) => boolean,
): DecisionAnswer {
  return allowed(
    "record.chat.delete",
    identity,
    { userId: post.userId, agentId: post.agentId },
    isOwner,
  );
}

// A room chat read pointer: a room-bound agent would move its manager's.
export function chatMarkReadAllowed(identity: Identity): DecisionAnswer {
  return allowed("record.chat.markRead", identity, {});
}

// A member DM message's edit or delete: only the member who wrote it.
export function dmChangeAllowed(
  identity: Identity,
  message: { userId: string },
): DecisionAnswer {
  return allowed("record.dm.change", identity, { userId: message.userId });
}

// All rows of a member's message log (GET /api/messaging/log): an agent of
// that member at Standard or above. On false the agent reads its own rows
// only.
export function messageLogReadAllowed(
  identity: Identity,
  memberId: string,
): DecisionAnswer {
  return allowed("record.messages.read", identity, { userId: memberId });
}
