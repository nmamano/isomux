// Member reach (row 6 of internal-docs/policy-core-design.md): the fact
// loader of reach.call and prompt.answer (rules/reach.cedar), which decide
// identity/member-reach.ts reachRuleRefusal and promptAnswerRefusal (task
// 00d83732: in shadow in slice 7, deciding since slice 8).
//
// The loader makes the lookups of the old TS rule (frozen in
// test-support/reach-frozen.ts), in its order, and no other:
// reachActor and memberIsolated for every actor; the agent, same-OS-user and
// killed-agent lookups only for an isolated, resolved actor on a row that
// reads them. An office with no isolated member makes no further lookup.

import type { GuardDeps } from "../identity/guards.ts";
import type { Identity } from "../identity/index.ts";
import { reachActor, type ReachRule } from "../identity/member-reach.ts";
import type {
  PolicyRequest,
  ReachActorFacts,
  ReachContextFacts,
  ReachRouteFacts,
} from "./core.ts";

type ReachFamily = Extract<PolicyRequest, { principal: ReachActorFacts }>;
export type ReachRequest = ReachFamily & { action: "reach.call" };
export type PromptRequest = ReachFamily & { action: "prompt.answer" };

const NO_CONTEXT: ReachContextFacts = {
  agentLive: false,
  agentManager: "",
  agentSameOsUser: false,
  bodyKeys: [],
  killedManager: "",
  viaMcp: false,
  textIsData: false,
};

function actorFacts(identity: Identity, deps: GuardDeps): ReachActorFacts {
  const isolated = (userId: string | null): boolean =>
    userId !== null && deps.memberIsolated?.(userId) === true;
  const actor = reachActor(identity, deps);
  if (actor.kind === "unresolved")
    return {
      isolated: isolated(identity.userId),
      unresolved: true,
      member: "",
      userId: identity.userId ?? "",
    };
  return {
    isolated: isolated(actor.userId),
    unresolved: false,
    member: actor.userId ?? "",
    userId: identity.userId ?? "",
  };
}

function routeFacts(
  rule: ReachRule | undefined,
  opId: string | undefined,
): ReachRouteFacts {
  return {
    rule: rule?.kind ?? "none",
    open: rule?.kind === "agentFields" ? [...rule.open].sort() : [],
    revive: rule?.kind === "result" && opId === "agents.revive",
  };
}

function bodyKeysOf(body: unknown): string[] {
  return typeof body === "object" && body !== null
    ? Object.keys(body).sort()
    : [];
}

// The agent lookups of ownsAgent, in its order: the room, then the manager,
// then the same OS user only for a manager that is set and is not the
// member.
function agentFacts(
  member: string,
  agentId: string,
  deps: GuardDeps,
): Pick<ReachContextFacts, "agentLive" | "agentManager" | "agentSameOsUser"> {
  if (deps.roomIdForAgent(agentId) === null)
    return { agentLive: false, agentManager: "", agentSameOsUser: false };
  const manager = deps.agentManagerUserId(agentId);
  return {
    agentLive: true,
    agentManager: manager ?? "",
    agentSameOsUser:
      manager !== null &&
      manager !== member &&
      deps.sameMemberOsUser?.(manager, member) === true,
  };
}

// The facts of one reachRuleRefusal call: the route's row (undefined for a
// route with no row), its params and body, and the route's opId.
export function loadReachFacts(
  identity: Identity,
  rule: ReachRule | undefined,
  params: Readonly<Record<string, string | undefined>>,
  body: unknown,
  deps: GuardDeps,
  opId?: string,
): ReachRequest {
  const principal = actorFacts(identity, deps);
  const resource = routeFacts(rule, opId);
  const context = { ...NO_CONTEXT };
  if (principal.isolated && !principal.unresolved && rule) {
    switch (rule.kind) {
      case "agent":
        Object.assign(
          context,
          agentFacts(principal.member, params[rule.param] ?? "", deps),
        );
        break;
      case "agentFields":
        Object.assign(
          context,
          agentFacts(principal.member, params[rule.param] ?? "", deps),
        );
        context.bodyKeys = bodyKeysOf(body);
        break;
      case "result":
        if (resource.revive)
          context.killedManager =
            deps.killedAgentManagerUserId(params.id ?? "") ?? "";
        break;
      case "roomCwd":
        context.bodyKeys = bodyKeysOf(body);
        break;
      default:
        break;
    }
  }
  return { action: "reach.call", principal, resource, context };
}

// The facts of a message's prompt-answer check (conversation.ts): the agent
// row of agentReachRefusal on `agentId`, and how the text came.
export function loadPromptAnswerFacts(
  identity: Identity,
  agentId: string,
  how: { viaMcp: boolean; textIsData: boolean },
  deps: GuardDeps,
): PromptRequest {
  const reach = loadReachFacts(
    identity,
    { kind: "agent", param: "id" },
    { id: agentId },
    undefined,
    deps,
  );
  return {
    action: "prompt.answer",
    principal: reach.principal,
    resource: reach.resource,
    context: {
      ...reach.context,
      viaMcp: how.viaMcp,
      textIsData: how.textIsData,
    },
  };
}
