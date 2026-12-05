// A handler's decision on who sends a request, with what in it (row 8 of
// internal-docs/policy-core-design.md, task 00d83732 slice 12). One function
// per decision point; the handler keeps its place in its checks, its status
// and its code.
//
// - call.accountScope: providerAccounts.start, callback and disconnect.
// - call.appContext: agents.sendMessage with an app context.
// - call.userFields: users.update by a caller that is not a session.
// - call.killedRoster: agents.discovery?killed=1.
// - call.thumbnailPath: apps.setThumbnail by path.
//
// Cedar decides (rules/call.cedar); the TS rules it replaced are frozen in
// server/test-support/calls-frozen.ts. The loader takes the raw inputs (the
// identity, the scope string, the body) and makes no lookup.

import type { ProviderAccountScope } from "../../shared/types.ts";
import type { Identity } from "../identity/index.ts";
import {
  decide,
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
  type CallAction,
  type DecisionAnswer,
  type PolicyRequest,
} from "./core.ts";

export type CallRequest = Extract<PolicyRequest, { action: CallAction }>;

// The facts of one call decision. `accountScope`: call.accountScope only
// (absent is "", which call-facts-invalid refuses there). `body`:
// call.userFields only; its keys give otherKeys.
export function loadCallFacts(
  action: CallAction,
  identity: Identity,
  inputs: { accountScope?: string; body?: unknown } = {},
): CallRequest {
  const body = inputs.body;
  return {
    action,
    principal: {
      scope: identity.scope,
      role: identity.role,
      agentId: identity.agentId ?? "",
    },
    resource: {
      accountScope:
        action === "call.accountScope" ? (inputs.accountScope ?? "") : "",
      otherKeys:
        action === "call.userFields" &&
        typeof body === "object" &&
        body !== null &&
        Object.keys(body).some((key) => key !== "name"),
    },
    context: {},
  };
}

// The answer of rules/call.cedar.
function allowed(
  action: CallAction,
  identity: Identity,
  inputs?: { accountScope?: string; body?: unknown },
): DecisionAnswer {
  const decision = decide(loadCallFacts(action, identity, inputs));
  if (decision.allow) return true;
  if (
    decision.code === POLICY_FACTS_INVALID ||
    decision.code === POLICY_ENGINE_ERROR
  )
    return decision.code;
  return false;
}

// Only an office owner, by session, signs the office account in or out
// (Nil, 2026-10-14).
export function accountScopeAllowed(
  identity: Identity,
  accountScope: ProviderAccountScope,
): DecisionAnswer {
  return allowed("call.accountScope", identity, { accountScope });
}

// Only a session or an API token attaches an app context to a message.
export function appContextAllowed(identity: Identity): DecisionAnswer {
  return allowed("call.appContext", identity);
}

// A caller that is not a session (a privileged agent, or an app with one as
// its owner) changes only the name. By key, so a null or empty field is
// refused too. `body` is an object: the handler answers 422 otherwise.
export function userFieldsAllowed(
  identity: Identity,
  body: object,
): DecisionAnswer {
  return allowed("call.userFields", identity, { body });
}

// A cron run never lists the killed roster: it carries its creator's
// userId, so it would out-reach the killed-agent log route.
export function killedRosterAllowed(identity: Identity): DecisionAnswer {
  return allowed("call.killedRoster", identity);
}

// Only an agent gives an app thumbnail as a path: it is read as the host of
// the agent's manager.
export function thumbnailPathAllowed(identity: Identity): DecisionAnswer {
  return allowed("call.thumbnailPath", identity);
}
