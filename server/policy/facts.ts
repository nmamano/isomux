// The fact loader of the policy core: the only place live state becomes the
// facts that core.ts decide() reads.
//
// Rule: facts come from server state and the route table. A value from a
// request (a spawn's access, a room id) enters only after a parser that
// accepts only valid values (parseAgentAccessGrant), so no client can make
// facts that a facts-invalid policy denies: such a deny is a server bug.
// A context flag is one raw lookup (one membership, one field), never a
// condition: the conditions stay in the rules.

import {
  AGENT_ACCESS_STOPS,
  stopHasFolder,
  type AgentAccess,
} from "../../shared/agent-access.ts";
import {
  API_TOKEN_AREAS,
  type ApiTokenAccess,
  type ApiTokenAreaLevels,
  type ApiTokenLimits,
  type RouteTokenArea,
} from "../../shared/api-token-limits.ts";
import type { FitTarget, PackSender } from "../../shared/pack-fit.ts";
import type { UserRecord } from "../../shared/types.ts";
import type {
  AgentLabelAction,
  AgentSenderFacts,
  CallerFacts,
  FitContext,
  Level,
  Levels,
  ManagerFacts,
  MessageContext,
  PolicyRequest,
  ReceiverFacts,
  RouteFacts,
  SenderFacts,
  TargetFacts,
  WriterFacts,
} from "./core.ts";

// The index of `stop` in AGENT_ACCESS_STOPS.
export function stopRank(stop: AgentAccess): number {
  return AGENT_ACCESS_STOPS.indexOf(stop);
}

const LEVEL: Readonly<Record<ApiTokenAccess, Level>> = { read: 1, write: 2 };

// Every area, 0 where `areas` leaves it out.
export function levelsOf(areas: ApiTokenAreaLevels | undefined): Levels {
  return Object.fromEntries(
    API_TOKEN_AREAS.map((area) => {
      const level =
        areas && Object.hasOwn(areas, area) ? areas[area] : undefined;
      return [area, level ? LEVEL[level] : 0];
    }),
  ) as Levels;
}

export function callerFacts(limits: ApiTokenLimits | undefined): CallerFacts {
  return {
    limited: limits !== undefined,
    hasAreas: limits?.areas !== undefined,
    lv: levelsOf(limits?.areas),
    repliesOnly: limits?.repliesOnly === true,
  };
}

export function routeFacts(tokenArea: RouteTokenArea | undefined): RouteFacts {
  if (tokenArea === undefined || tokenArea === "always")
    return {
      declared: tokenArea !== undefined,
      always: tokenArea === "always",
      area: "",
      level: 0,
      reply: false,
    };
  return {
    declared: true,
    always: false,
    area: tokenArea.area,
    level: LEVEL[tokenArea.level],
    reply: tokenArea.reply === true,
  };
}

// A route call (with the replies-only rule for agents) or a route listing
// (route.area: the MCP tool list, chat command areas).
export function routeRequest(
  action: "route.call" | "route.area",
  limits: ApiTokenLimits | undefined,
  tokenArea: RouteTokenArea | undefined,
  heardFrom = false,
): PolicyRequest {
  const principal = callerFacts(limits);
  const resource = routeFacts(tokenArea);
  return action === "route.call"
    ? { action, principal, resource, context: { heardFrom } }
    : { action, principal, resource, context: {} };
}

// `sender` null: no pack that counts.
export function senderFacts(
  sender: PackSender | null,
  repliesOnlyToken = false,
): SenderFacts {
  return {
    counts: sender !== null,
    isAgent: sender?.agent ?? false,
    isApp: sender?.app ?? false,
    memberPackCounts: sender?.memberPack ?? false,
    lv: levelsOf(sender?.areas),
    allRooms: sender?.rooms === undefined,
    rooms: [...(sender?.rooms ?? [])],
    ceilingRank: stopRank(sender?.ceiling ?? "privileged"),
    repliesOnlyToken,
  };
}

// `target` null: no live agent with that id.
export function targetFacts(target: FitTarget | null): TargetFacts {
  const access = target?.access ?? "chat";
  return {
    known: target !== null,
    stopRank: stopRank(access),
    hasPack: target?.pack?.areas !== undefined,
    hasFolder: stopHasFolder(access),
    lv: levelsOf(target?.pack?.areas),
    room: target?.roomId ?? "",
    managerAllRooms: target?.managerRooms === undefined,
    managerRooms: [...(target?.managerRooms ?? [])],
  };
}

export function fitRequest(
  action: "agent.fit" | "agent.write" | "label.text.plain",
  sender: SenderFacts,
  target: TargetFacts,
  context: FitContext,
): PolicyRequest {
  return { action, principal: sender, resource: target, context };
}

export function messageRequest(
  sender: SenderFacts,
  target: TargetFacts,
  context: MessageContext,
): PolicyRequest {
  return {
    action: "agent.message",
    principal: sender,
    resource: target,
    context,
  };
}

export function managerFacts(
  manager: Pick<UserRecord, "role" | "pack"> | null | undefined,
): ManagerFacts {
  const ceiling =
    manager?.role === "member" ? manager.pack?.agentCeiling : undefined;
  return {
    hasCeiling: ceiling !== undefined,
    ceilingRank: stopRank(ceiling ?? "privileged"),
  };
}

export function placeRequest(
  manager: Pick<UserRecord, "role" | "pack"> | null | undefined,
  stop: AgentAccess,
): PolicyRequest {
  return {
    action: "agent.place",
    principal: managerFacts(manager),
    resource: { stopRank: stopRank(stop) },
    context: {},
  };
}

// `token`: the sender's live agent token (getAgentTokenIdentity), or null.
// `killed`: with no token, what a killed sender had (killedSenderIdentity).
export function agentSenderFacts(
  token: {
    userId: string | null;
    privileged: boolean;
    access: AgentAccess;
  } | null,
  killed: { access: AgentAccess } | null = null,
): AgentSenderFacts {
  return {
    live: token !== null,
    stopRank: stopRank(token?.access ?? killed?.access ?? "standard"),
    privileged: token?.privileged ?? false,
    manager: token?.userId ?? "",
  };
}

export function receiverFacts(
  managerUserId: string | null | undefined,
): ReceiverFacts {
  return { manager: managerUserId ?? "" };
}

export function agentLabelRequest(
  action: AgentLabelAction,
  sender: AgentSenderFacts,
  receiver: ReceiverFacts,
): PolicyRequest {
  return { action, principal: sender, resource: receiver, context: {} };
}

// `sender`: packSenderOf(identity), null for no pack that counts.
export function writerFacts(writer: {
  scope: string;
  repliesOnly: boolean;
  agentAccess: AgentAccess | undefined;
  sender: PackSender | null;
}): WriterFacts {
  return {
    scope: writer.scope,
    repliesOnly: writer.repliesOnly,
    stopRank: stopRank(writer.agentAccess ?? "standard"),
    packCounts: writer.sender !== null,
  };
}

export function writerRequest(
  action: "label.shared.plain" | "label.run.plain",
  writer: WriterFacts,
): PolicyRequest {
  return { action, principal: writer, resource: {}, context: {} };
}
