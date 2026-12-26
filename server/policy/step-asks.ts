// Which member a step ask may name (row 18 of
// internal-docs/policy-core-design.md, task 00d83732 slice 18b): step.name,
// per step kind. The step-ask families (server/step-asks-links.ts,
// server/step-asks-credentials.ts and server/step-asks-members.ts, all at
// the create) make the lookups and pass them here, at the place of the old
// check and after its existence checks. A deny is the old
// answer of that site. Cedar decides (rules/step.cedar); the TS rules it
// replaced are frozen in server/test-support/step-naming-frozen.ts. The
// other step kinds decide through the route's own guard (authorizeAs) or
// sender.route.

import {
  decide,
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
  type DecisionAnswer,
  type PolicyFailure,
  type PolicyRequest,
} from "./core.ts";

export type StepNameRequest = Extract<PolicyRequest, { action: "step.name" }>;

// The step kinds with a naming rule of their own. A secret-delete step is
// judged as mcp-sign-in: the same scopes, the same facts, the same answer.
export type StepNameKind =
  | "sign-in-link-extend"
  | "member-email"
  | "provider-sign-in"
  | "mcp-sign-in"
  | "browser-pairing"
  | "github-link"
  | "member-sessions"
  | "sign-in-links-revoke"
  | "session-revoke"
  | "api-token-revoke"
  | "member-role";

// The kinds that name the member the step changes, or an office owner.
const SELF_KINDS: ReadonlySet<StepNameKind> = new Set([
  "member-sessions",
  "sign-in-links-revoke",
  "session-revoke",
  "api-token-revoke",
]);

// The facts of step.name. scope: provider-sign-in and mcp-sign-in only.
// managerUserId: the asking agent's manager, read for browser-pairing and
// a personal provider or MCP sign-in. targetUserId: the member the step
// changes (the token's member for api-token-revoke), read for the self
// kinds. isOfficeOwner: the member's office owner role, read only for the
// kinds whose rule reads it.
export interface StepNameInput {
  kind: StepNameKind;
  scope?: "personal" | "office";
  memberUserId: string;
  managerUserId?: string | null;
  targetUserId?: string | null;
  isOfficeOwner(): boolean;
}

// Whether the kind (in its scope) names only the agent's manager.
function managerOnly(kind: StepNameKind, scope: string): boolean {
  return (
    kind === "browser-pairing" ||
    (kind === "provider-sign-in" && scope === "personal")
  );
}

// Whether the kind (in its scope) reads the agent's manager.
function readsManager(kind: StepNameKind, scope: string): boolean {
  return (
    managerOnly(kind, scope) || (kind === "mcp-sign-in" && scope === "personal")
  );
}

// A missing id is "": the rules read it as no id.
const idOf = (id: string | null | undefined): string =>
  typeof id === "string" ? id : "";

export function loadStepNameFacts(input: StepNameInput): StepNameRequest {
  const scope =
    input.kind === "provider-sign-in" || input.kind === "mcp-sign-in"
      ? idOf(input.scope)
      : "";
  return {
    action: "step.name",
    principal: {
      userId: idOf(input.memberUserId),
      isOfficeOwner: managerOnly(input.kind, scope)
        ? false
        : input.isOfficeOwner(),
    },
    resource: {
      kind: input.kind,
      scope,
      managerId: readsManager(input.kind, scope)
        ? idOf(input.managerUserId)
        : "",
      targetId: SELF_KINDS.has(input.kind) ? idOf(input.targetUserId) : "",
    },
    context: {},
  };
}

function failureOf(answer: DecisionAnswer): PolicyFailure | null {
  return answer === POLICY_FACTS_INVALID || answer === POLICY_ENGINE_ERROR
    ? { failure: answer }
    : null;
}

function answerOf(answer: DecisionAnswer): boolean | PolicyFailure {
  return failureOf(answer) ?? answer === true;
}

// The answer of rules/step.cedar: true, false or a failure of the policy
// core (policy_facts_invalid, policy_engine_error).
function allowed(req: StepNameRequest): DecisionAnswer {
  const decision = decide(req);
  if (decision.allow) return true;
  if (
    decision.code === POLICY_FACTS_INVALID ||
    decision.code === POLICY_ENGINE_ERROR
  )
    return decision.code;
  return false;
}

// step.name's answer: true, false (the old refusal of that site) or a
// failure (500 with the code).
export function stepNameAllowed(input: StepNameInput): boolean | PolicyFailure {
  return answerOf(allowed(loadStepNameFacts(input)));
}
