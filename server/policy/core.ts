// The policy core (internal-docs/policy-core-design.md): one pure decision
// per (principal, action, resource, context). The loader (facts.ts) builds
// the request from live state; decide() reads only its argument.
//
// Slice 1 (task 00d83732): the TS rules (ts-rules.ts) decide, and the Cedar
// rules (rules/*.cedar, cedar.ts) run in shadow on the same request. A
// difference is recorded (shadow-registry.ts), logged once per key in
// production, and fails the test it happens in.

import type { ApiTokenArea } from "../../shared/api-token-limits.ts";
import type { AgentSenderTrust } from "../../shared/identity.ts";
import {
  cedarDecide,
  cedarLoaded,
  cedarShippedLoaded,
  loadCedarPolicies,
  type CedarAnswer,
} from "./cedar.ts";
import { recordShadowEvent, shadowEventCount } from "./shadow-registry.ts";
import { tsDecide } from "./ts-rules.ts";

// 0 none, 1 read, 2 write.
export type Level = 0 | 1 | 2;
export type Levels = Record<ApiTokenArea, Level>;

// route.call and route.area: the identity's token limits.
export interface CallerFacts {
  // The identity has token limits at all (absent = full access).
  limited: boolean;
  // The limits have an areas axis (absent = every area).
  hasAreas: boolean;
  // The level per area; 0 for an area the limits leave out.
  lv: Levels;
  repliesOnly: boolean;
}

// The route's tokenArea (server/routes/table.ts).
export interface RouteFacts {
  // The route declares a tokenArea.
  declared: boolean;
  // tokenArea "always".
  always: boolean;
  // The area of an object tokenArea, else "".
  area: ApiTokenArea | "";
  // Its level (1 read, 2 write), else 0.
  level: Level;
  // tokenArea.reply.
  reply: boolean;
}

// agent.fit, agent.write and label.text.plain: the sender side of the pack
// rule (shared/pack-fit.ts PackSender).
export interface SenderFacts {
  // packSenderOf / agentPackSender gave a sender (a pack that counts).
  counts: boolean;
  isAgent: boolean;
  lv: Levels;
  // No rooms limit.
  allRooms: boolean;
  rooms: string[];
  // Index of the ceiling stop in AGENT_ACCESS_STOPS.
  ceilingRank: number;
  // An API token with repliesOnly (label.text.plain only).
  repliesOnlyToken: boolean;
}

// The agent written to (shared/pack-fit.ts FitTarget).
export interface TargetFacts {
  // false: no live agent with this id (the route's own checks answer it).
  known: boolean;
  stopRank: number;
  hasPack: boolean;
  hasFolder: boolean;
  lv: Levels;
  room: string;
  managerAllRooms: boolean;
  managerRooms: string[];
}

export interface FitContext {
  // The sender writes to itself.
  self: boolean;
  // The route (or the enqueue) passes a reply.
  reply: boolean;
  // The target wrote to the sender first.
  heardFrom: boolean;
}

// agent.place: the agent's manager and the stop the agent would sit at.
export interface ManagerFacts {
  // A member whose pack sets an agent ceiling.
  hasCeiling: boolean;
  ceilingRank: number;
}
export interface PlacementFacts {
  stopRank: number;
}

// label.agent.*: the sending agent's live token, and the receiver.
export interface AgentSenderFacts {
  // The sender has a live token (false: killed, or gone before its
  // scheduled message fired).
  live: boolean;
  stopRank: number;
  privileged: boolean;
  // The token's manager user id, "" for none.
  manager: string;
}
export interface ReceiverFacts {
  // The receiver's manager user id, "" for none or an unknown receiver.
  manager: string;
}

export const AGENT_LABEL_ACTIONS = [
  "label.agent.sameManagerPrivileged",
  "label.agent.sameManager",
  "label.agent.plain",
] as const;
export type AgentLabelAction = (typeof AGENT_LABEL_ACTIONS)[number];

export type PolicyRequest =
  | {
      action: "route.call";
      principal: CallerFacts;
      resource: RouteFacts;
      context: { heardFrom: boolean };
    }
  | {
      action: "route.area";
      principal: CallerFacts;
      resource: RouteFacts;
      context: Record<string, never>;
    }
  | {
      action: "agent.fit" | "agent.write" | "label.text.plain";
      principal: SenderFacts;
      resource: TargetFacts;
      context: FitContext;
    }
  | {
      action: "agent.place";
      principal: ManagerFacts;
      resource: PlacementFacts;
      context: Record<string, never>;
    }
  | {
      action: AgentLabelAction;
      principal: AgentSenderFacts;
      resource: ReceiverFacts;
      context: Record<string, never>;
    };

export type PolicyAction = PolicyRequest["action"];

export const POLICY_ACTIONS: readonly PolicyAction[] = [
  "route.call",
  "route.area",
  "agent.fit",
  "agent.write",
  "label.text.plain",
  "agent.place",
  ...AGENT_LABEL_ACTIONS,
];

// The principal and resource entity types of each action in
// rules/policy.cedarschema.
export const ACTION_TYPES: Readonly<
  Record<PolicyAction, { principal: string; resource: string }>
> = {
  "route.call": { principal: "Caller", resource: "Route" },
  "route.area": { principal: "Caller", resource: "Route" },
  "agent.fit": { principal: "Sender", resource: "Target" },
  "agent.write": { principal: "Sender", resource: "Target" },
  "label.text.plain": { principal: "Sender", resource: "Target" },
  "agent.place": { principal: "Manager", resource: "Placement" },
  "label.agent.sameManagerPrivileged": {
    principal: "AgentSender",
    resource: "Receiver",
  },
  "label.agent.sameManager": { principal: "AgentSender", resource: "Receiver" },
  "label.agent.plain": { principal: "AgentSender", resource: "Receiver" },
};

// The policy ids of rules/*.cedar. A TS rule names the one that decides.
export const POLICY_IDS = {
  noLimits: "no-limits",
  tokenAllAreas: "token-all-areas",
  tokenAlways: "token-always",
  tokenArea: "token-area",
  repliesOnly: "replies-only",
  routeFactsInvalid: "route-facts-invalid",
  fitSelf: "fit-self",
  fitNoPack: "fit-no-pack",
  fitUnknown: "fit-unknown",
  fitChat: "fit-chat",
  fitPack: "fit-pack",
  writeReply: "write-reply",
  labelRepliesOnly: "label-replies-only",
  fitFactsInvalid: "fit-facts-invalid",
  placeNoCeiling: "place-no-ceiling",
  placeWithinCeiling: "place-within-ceiling",
  placeFactsInvalid: "place-facts-invalid",
  labelPlain: "label-plain",
  labelSameManager: "label-same-manager",
  labelSameManagerPrivileged: "label-same-manager-privileged",
  labelFactsInvalid: "label-facts-invalid",
} as const;

export const FACTS_INVALID_IDS: ReadonlySet<string> = new Set([
  POLICY_IDS.routeFactsInvalid,
  POLICY_IDS.fitFactsInvalid,
  POLICY_IDS.placeFactsInvalid,
  POLICY_IDS.labelFactsInvalid,
]);

// The code of a deny by a facts-invalid policy: the loader and the rules
// disagree, a bug and not a refusal.
export const POLICY_FACTS_INVALID = "policy_facts_invalid";

// allow: the policies that permit (TS names one). deny: the forbid that
// decided, or null for no permit (default deny).
export type Decision =
  | { allow: true; rules: string[] }
  | { allow: false; code: string; rule: string | null };

// The decision for one request: the TS rules' answer. The Cedar shadow runs
// on the same request when its rules are loaded (bootPolicyShadow; in a test
// process at the first decision).
export function decide(req: PolicyRequest): Decision {
  const decision = tsDecide(req);
  if (cedarLoaded() || loadForTests()) shadow(req, decision);
  for (const fn of listeners) fn(req, decision);
  return decision;
}

const listeners = new Set<(req: PolicyRequest, decision: Decision) => void>();

// Called after each decision with the request and the TS answer (the trace
// checking of task 06452ac6). Returns the unsubscribe.
export function onDecision(
  fn: (req: PolicyRequest, decision: Decision) => void,
): () => void {
  const own = (req: PolicyRequest, decision: Decision) => fn(req, decision);
  listeners.add(own);
  return () => listeners.delete(own);
}

let loadTried = false;

// Loads and preparses the Cedar rules, off the request path, at boot. A load
// failure logs one error line and leaves the shadow off (TS still decides).
export function bootPolicyShadow(): void {
  loadTried = true;
  // A server started again in one process (the test harness) keeps the set.
  if (cedarShippedLoaded()) return;
  try {
    loadCedarPolicies();
  } catch (error) {
    recordShadowEvent({
      kind: "engine-error",
      action: "load",
      detail: String(error),
    });
    console.error(
      `[policy] the Cedar shadow did not load; the TS rules decide alone: ${String(error)}`,
    );
  }
}

// bun test sets NODE_ENV to "test": there the first decision loads the
// shadow, so every test that reaches a decision checks it.
function loadForTests(): boolean {
  if (loadTried || process.env.NODE_ENV !== "test") return false;
  bootPolicyShadow();
  return cedarLoaded();
}

// Logged keys: a systematic difference logs once per process, not once per
// call.
const logged = new Set<string>();

function logOnce(key: string, line: string): void {
  if (logged.has(key)) return;
  logged.add(key);
  console.error(line);
}

// The facts and both answers, as the log and the event carry them: ids,
// areas and levels only.
function describe(req: PolicyRequest, ts: Decision, cedar: string): string {
  const tsText = ts.allow
    ? `allow ${ts.rules.join(",")}`
    : `deny ${ts.rule ?? "(no permit)"}`;
  return `${req.action}: ts ${tsText}; cedar ${cedar}; facts ${JSON.stringify({
    principal: req.principal,
    resource: req.resource,
    context: req.context,
  })}`;
}

// Whether Cedar's answer is the TS answer: the same allow, and the rule TS
// names among Cedar's reasons (a deny with no rule: no reason either).
function sameAnswer(ts: Decision, cedar: CedarAnswer): boolean {
  if (ts.allow !== cedar.allow) return false;
  const rule = ts.allow ? ts.rules[0] : ts.rule;
  return rule === null || rule === undefined
    ? cedar.reasons.length === 0
    : cedar.reasons.includes(rule);
}

function shadow(req: PolicyRequest, ts: Decision): void {
  let cedar: CedarAnswer;
  try {
    cedar = cedarDecide(req);
  } catch (error) {
    const detail = describe(req, ts, `threw ${String(error)}`);
    recordShadowEvent({ kind: "engine-error", action: req.action, detail });
    logOnce(
      `error ${req.action}`,
      `[policy] the Cedar shadow failed: ${detail}`,
    );
    return;
  }
  const factsInvalid =
    !cedar.allow && cedar.reasons.some((id) => FACTS_INVALID_IDS.has(id));
  if (!factsInvalid && cedar.errors.length === 0 && sameAnswer(ts, cedar))
    return;
  // Only an event builds its detail: the facts as JSON.
  const detail = describe(
    req,
    ts,
    `${cedar.allow ? "allow" : "deny"} ${cedar.reasons.join(",") || "(no permit)"}${
      cedar.errors.length > 0 ? ` errors ${cedar.errors.join("; ")}` : ""
    }`,
  );
  if (factsInvalid) {
    recordShadowEvent({ kind: "facts-invalid", action: req.action, detail });
    logOnce(
      `facts ${req.action} ${cedar.reasons.join(",")}`,
      `[policy] ${POLICY_FACTS_INVALID}: the loader gave facts no office holds: ${detail}`,
    );
    return;
  }
  if (cedar.errors.length > 0) {
    recordShadowEvent({ kind: "engine-error", action: req.action, detail });
    logOnce(
      `error ${req.action} ${cedar.errors.join(",")}`,
      `[policy] a Cedar rule errored: ${detail}`,
    );
    return;
  }
  recordShadowEvent({ kind: "mismatch", action: req.action, detail });
  const tsRule = ts.allow ? ts.rules.join(",") : (ts.rule ?? "");
  logOnce(
    `mismatch ${req.action} ${ts.allow} ${tsRule} ${cedar.allow} ${cedar.reasons.join(",")}`,
    `[policy] shadow mismatch (count ${shadowEventCount()}): ${detail}`,
  );
}

// The label an agent's message to another agent carries: the most trusted of
// AGENT_LABEL_ACTIONS that decide allows, else "limited" (the floor).
// undefined is the plain label (no marker).
export function agentSenderLabel(
  principal: AgentSenderFacts,
  resource: ReceiverFacts,
): AgentSenderTrust | undefined {
  for (const action of AGENT_LABEL_ACTIONS)
    if (decide({ action, principal, resource, context: {} }).allow)
      return AGENT_LABEL_TRUST[action];
  return "limited";
}

const AGENT_LABEL_TRUST: Readonly<
  Record<AgentLabelAction, AgentSenderTrust | undefined>
> = {
  "label.agent.sameManagerPrivileged": "same-manager-privileged",
  "label.agent.sameManager": "same-manager",
  "label.agent.plain": undefined,
};
