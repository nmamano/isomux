// Whether an agent may write to another agent first, by the message rule
// (task 2c7d0523): the answer that a send gives now, without its reply right.

import type { GuardDeps } from "../identity/guards.ts";
import type { Identity } from "../identity/index.ts";
import {
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
  type PolicyFailure,
} from "../policy/core.ts";
import { authorizeRoute } from "./executor.ts";
import { API_ROUTES } from "./table.ts";

export interface MayWriteFirstDeps {
  // The agent as its token has it now, or null when it has none.
  identityNow(agentId: string): Identity | null;
  agentExists(agentId: string): boolean;
  guardDeps(): GuardDeps;
}

function firstSend() {
  const route = API_ROUTES.find((r) => r.opId === "agents.sendMessage");
  if (!route) throw new Error("agents.sendMessage is missing from API_ROUTES");
  return {
    ...route,
    tokenArea: { area: "agents", level: "write" },
  } as const;
}

export function mayWriteFirst(
  fromAgentId: string,
  toAgentId: string,
  deps: MayWriteFirstDeps,
): boolean | PolicyFailure {
  // The rule allows an unknown agent: a send answers it with a 404 of its own.
  if (!deps.agentExists(toAgentId)) return false;
  const identity = deps.identityNow(fromAgentId);
  if (!identity) return false;
  const refused = authorizeRoute(
    firstSend(),
    identity,
    { id: toAgentId },
    undefined,
    deps.guardDeps(),
  );
  if (refused === null) return true;
  return refused.kind === "error" &&
    (refused.code === POLICY_FACTS_INVALID ||
      refused.code === POLICY_ENGINE_ERROR)
    ? { failure: refused.code }
    : false;
}
