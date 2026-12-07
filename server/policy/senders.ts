// The outside senders (row 16 of internal-docs/policy-core-design.md, task
// 00d83732 slice 16):
//
// - sender.route: which agent a member's Discord or WhatsApp route may feed
//   (agentProblem in server/discord/routes.ts and server/whatsapp/routes.ts).
// - sender.author: a Discord message from a bot or a webhook reaches the
//   agent only on a route with includeBots (server/discord/inbound.ts).
// - sender.match (slice 24): a live Discord route covers a message's place
//   (forPlace in server/discord/routes.ts).
// - sender.echo (slice 24): the integration's own message (the Discord
//   bot's own, an agent's own WhatsApp send) never reaches the agent.
//
// The routes modules make the lookups (the agent, the owner answer, row 2's
// room answer, the id compares) and pass them here. Cedar decides the
// composition (rules/sender.cedar); the TS rules it replaced are frozen in
// server/test-support/senders-frozen.ts. Still TS: the choice of the most
// specific covering route (a selection among allowed routes), WhatsApp's
// row lookup (by its chat id, no rule), and the member's own phone text on
// a row without ownMessages and the "mention" trigger (they decide whether
// a message wakes the agent, not whether it reaches it).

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
export type MatchRequest = Extract<PolicyRequest, { action: "sender.match" }>;
export type EchoRequest = Extract<PolicyRequest, { action: "sender.echo" }>;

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
function allowed(
  req: RouteRequest | AuthorRequest | MatchRequest | EchoRequest,
): DecisionAnswer {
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

// A Discord route and a message's place, as forPlace reads them.
export interface MatchRoute {
  botId: string;
  guildId: string;
  scope: "channel" | "category" | "server";
  targetId: string;
}
export interface MatchPlace {
  botId: string;
  guildId: string;
  channelId: string;
  // Null when the channel is in no category.
  categoryId: string | null;
}

// The facts of sender.match: exact id compares. onCategory is false when
// the place has no category.
export function loadMatchFacts(
  route: MatchRoute,
  place: MatchPlace,
): MatchRequest {
  return {
    action: "sender.match",
    principal: {},
    resource: {
      scope: route.scope,
      sameBot: route.botId === place.botId,
      sameGuild: route.guildId === place.guildId,
      onChannel: route.targetId === place.channelId,
      onCategory:
        place.categoryId !== null && route.targetId === place.categoryId,
      onGuild: route.targetId === place.guildId,
    },
    context: {},
  };
}

// sender.match's answer: true, false or a failure of the policy core.
// forPlace reads a failure as "does not cover".
export function routeCovers(
  route: MatchRoute,
  place: MatchPlace,
): DecisionAnswer {
  return allowed(loadMatchFacts(route, place));
}

// The facts of sender.echo.
export function loadEchoFacts(own: boolean): EchoRequest {
  return {
    action: "sender.echo",
    principal: {},
    resource: { own },
    context: {},
  };
}

// sender.echo's answer: true when the message may reach the agent (it is
// not the integration's own), false, or a failure of the policy core (each
// caller answers it: Discord drops the message; WhatsApp's onMessage logs
// it as a plain line that does not count; the flush skips the delivery).
export function echoAllowed(own: boolean): DecisionAnswer {
  return allowed(loadEchoFacts(own));
}
