// The outside senders (row 16 of internal-docs/policy-core-design.md, task
// 00d83732 slice 16):
//
// - sender.route: which agent a member's Discord or WhatsApp route may feed
//   (agentProblem in server/discord/routes.ts and server/whatsapp/routes.ts).
// - sender.author: a Discord message from a bot or a webhook reaches the
//   agent only on a route with includeBots (server/discord/inbound.ts).
//
// The routes modules make the lookups (the agent, the owner answer, row 2's
// room answer) and pass them here. Cedar decides the composition
// (rules/sender.cedar); the TS rules it replaced are frozen in
// server/test-support/senders-frozen.ts. The route match, the bot's own
// message, WhatsApp's own phone text and the "mention" trigger stay TS: the
// first is a lookup, the second a loop guard, the last two decide whether a
// message wakes the agent, not whether it reaches it.

import type { AgentAccess } from "../../shared/agent-access.ts";
import {
  decide,
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
  type DecisionAnswer,
  type PolicyFailure,
  type PolicyRequest,
} from "./core.ts";

export type RouteRequest = Extract<PolicyRequest, { action: "sender.route" }>;
export type AuthorRequest = Extract<PolicyRequest, { action: "sender.author" }>;

// Why a route's agent does not take the route's messages, in the order the
// old rule named them; the last is new in slice 16 (Isomux PM, 2026-12-06:
// a route acts with its member's reach).
export type RouteAgentDead =
  "agent_gone" | "agent_not_yours" | "agent_chat_only" | "agent_out_of_rooms";

export interface RouteAgentLookups {
  // The agent, or null when it does not exist.
  agent: { userId: string | null; access: AgentAccess } | null;
  isOfficeOwner(): boolean;
  // Row 2's room answer: the member reaches the agent's room as its direct
  // message to the agent would.
  roomAccess(): boolean;
}

// The facts of sender.route. Lookup economy: a missing agent reads nothing
// more; the room answer is read only for the member's own agent and a
// member who is not an office owner.
export function loadRouteFacts(
  memberUserId: string,
  lookups: RouteAgentLookups,
): RouteRequest {
  const agent = lookups.agent;
  if (agent === null)
    return {
      action: "sender.route",
      principal: { isOfficeOwner: false },
      resource: {
        exists: false,
        own: false,
        chatOnly: false,
        roomAccess: false,
      },
      context: {},
    };
  const isOfficeOwner = lookups.isOfficeOwner();
  const own = agent.userId === memberUserId;
  return {
    action: "sender.route",
    principal: { isOfficeOwner },
    resource: {
      exists: true,
      own,
      chatOnly: agent.access === "chat",
      roomAccess: own && !isOfficeOwner && lookups.roomAccess(),
    },
    context: {},
  };
}

// The answer of rules/sender.cedar: true, false or a failure of the policy
// core (policy_facts_invalid, policy_engine_error).
function allowed(req: RouteRequest | AuthorRequest): DecisionAnswer {
  const decision = decide(req);
  if (decision.allow) return true;
  if (
    decision.code === POLICY_FACTS_INVALID ||
    decision.code === POLICY_ENGINE_ERROR
  )
    return decision.code;
  return false;
}

function failureOf(answer: DecisionAnswer): PolicyFailure | null {
  return answer === POLICY_FACTS_INVALID || answer === POLICY_ENGINE_ERROR
    ? { failure: answer }
    : null;
}

// agentProblem's answer: null when the route may feed the agent, the dead
// kind in the old order otherwise, or a failure of the policy core (the
// rules made no choice: each caller answers it on purpose, D1).
export function routeAgentProblem(
  memberUserId: string,
  lookups: RouteAgentLookups,
): RouteAgentDead | null | PolicyFailure {
  const req = loadRouteFacts(memberUserId, lookups);
  const answer = allowed(req);
  if (answer === true) return null;
  const failure = failureOf(answer);
  if (failure) return failure;
  const { principal: p, resource: r } = req;
  if (!r.exists) return "agent_gone";
  if (!r.own && !p.isOfficeOwner) return "agent_not_yours";
  if (r.chatOnly) return "agent_chat_only";
  return "agent_out_of_rooms";
}

// The facts of sender.author.
export function loadAuthorFacts(
  automated: boolean,
  includeBots: boolean,
): AuthorRequest {
  return {
    action: "sender.author",
    principal: {},
    resource: { automated, includeBots },
    context: {},
  };
}

// sender.author's answer. A failure is a refusal: the message is dropped.
export function authorAllowed(
  automated: boolean,
  includeBots: boolean,
): boolean {
  return allowed(loadAuthorFacts(automated, includeBots)) === true;
}
