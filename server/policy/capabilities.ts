// The capability set of an identity (row 1 of
// internal-docs/policy-core-design.md, task 00d83732 slice 23):
// capability.hold, one decision per (holder class, capability name).
//
// A holder class is one of 8: a member's session ("user"), an API token
// ("api"), an agent, a privileged agent, a cron run, an app alone, an app
// with a live agent owner and an app with a live privileged owner. The set
// of a class is built once per rules load (memo keyed on cedarLoadCount()
// and the class) and warmed at boot (warmCapabilities), so a request makes
// no decision. A failure of the policy core throws a
// CapabilityPolicyFailure and memoises nothing; the front door answers 500
// with its code. The sets, with the reasons for each, are the arms of
// rules/capability.cedar; the TS lists they replace are frozen in
// server/test-support/capabilities-frozen.ts.

import type { Capability } from "../identity/index.ts";
import { cedarLoadCount } from "./cedar.ts";
import {
  decide,
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
  type PolicyFailure,
  type PolicyRequest,
} from "./core.ts";

export type CapabilityHoldRequest = Extract<
  PolicyRequest,
  { action: "capability.hold" }
>;

// Every capability, in the order a set lists them.
export const CAPABILITIES = [
  "audit:read",
  "office:read",
  "agent:manage",
  "agent:converse",
  "agent:spawn",
  "agent:privilege",
  "room:manage",
  "view:manage",
  "user:self",
  "user:env",
  "integration:manage",
  "user:admin",
  "user:create",
  "user:prompt",
  "user:rename",
  "user:pins",
  "office:admin",
  "office:settings",
  "office:rescue",
  "device:manage",
  "invite:manage",
  "secret:show",
  "session:manage",
  "cron:read",
  "cron:manage",
  "cron:own",
  "editor:use",
  "file:upload",
  "terminal:use",
  "task:read",
  "task:write",
  "memory:read",
  "memory:write",
  "pager:raise",
  "pager:read",
  "pager:write",
  "app:read",
  "app:write",
  "app:message",
  "app:ask",
  "webhook:read",
  "webhook:write",
  "chat:members",
  "chat:room",
  "log:read",
  "voice:use",
  "agent:send-as-self",
  "agent:send-as-cron",
  "api:discover-agents",
  "api:send-message",
  "agent:send-to-api-token",
  "api:drain-inbox",
  "self:affordance",
] as const satisfies readonly Capability[];

// CAPABILITIES names every Capability: a name added to the type and not
// here fails to compile.
type MissingCapability = Exclude<Capability, (typeof CAPABILITIES)[number]>;
const ALL_LISTED: [MissingCapability] extends [never] ? true : never = true;
void ALL_LISTED;

export type CapHolderKind = "user" | "api" | "agent" | "cron-run" | "app";

// privileged: an agent's flag, or an app's live owner agent's. ownerAgent:
// an app with a live owner agent.
export interface CapHolder {
  kind: CapHolderKind;
  privileged?: boolean;
  ownerAgent?: boolean;
}

// The policy core made no choice while building a set.
export class CapabilityPolicyFailure extends Error {
  constructor(readonly failure: PolicyFailure["failure"]) {
    super(`capability set: ${failure}`);
    this.name = "CapabilityPolicyFailure";
  }
}

// The code of a CapabilityPolicyFailure, else null: the front door answers
// 500 with it.
export function capabilityFailureCode(err: unknown): string | null {
  return err instanceof CapabilityPolicyFailure ? err.failure : null;
}

export function loadCapabilityFacts(
  holder: CapHolder,
  name: string,
): CapabilityHoldRequest {
  return {
    action: "capability.hold",
    principal: {
      kind: holder.kind,
      privileged: holder.privileged === true,
      ownerAgent: holder.ownerAgent === true,
    },
    resource: { name },
    context: {},
  };
}

// Whether the holder holds the capability, or a throw on a failure.
function holds(holder: CapHolder, name: Capability): boolean {
  const decision = decide(loadCapabilityFacts(holder, name));
  if (decision.allow) return true;
  if (
    decision.code === POLICY_FACTS_INVALID ||
    decision.code === POLICY_ENGINE_ERROR
  )
    throw new CapabilityPolicyFailure(decision.code);
  return false;
}

function classKey(holder: CapHolder): string {
  return `${holder.kind}|${holder.privileged === true}|${holder.ownerAgent === true}`;
}

// The sets of the current rules load: a new load (a planted set in a test)
// starts an empty memo.
let memoCount = -1;
const memo = new Map<string, readonly Capability[]>();

// The capability set of a holder class.
export function capabilitySet(holder: CapHolder): readonly Capability[] {
  const key = classKey(holder);
  if (memoCount === cedarLoadCount()) {
    const known = memo.get(key);
    if (known) return known;
  }
  const set = CAPABILITIES.filter((name) => holds(holder, name));
  // Read after the decisions: the first decision of a process loads the
  // rules.
  const count = cedarLoadCount();
  if (count !== memoCount) {
    memo.clear();
    memoCount = count;
  }
  memo.set(key, set);
  return set;
}

// The 8 holder classes.
export const CAP_HOLDER_CLASSES: readonly CapHolder[] = [
  { kind: "user" },
  { kind: "api" },
  { kind: "agent", privileged: false },
  { kind: "agent", privileged: true },
  { kind: "cron-run" },
  { kind: "app", ownerAgent: false },
  { kind: "app", ownerAgent: true, privileged: false },
  { kind: "app", ownerAgent: true, privileged: true },
];

// Builds every class's set (through the memo), at boot: the error text of a
// failure, or null.
export function warmCapabilities(): string | null {
  try {
    for (const holder of CAP_HOLDER_CLASSES) capabilitySet(holder);
    return null;
  } catch (err) {
    const code = capabilityFailureCode(err);
    if (code === null) throw err;
    return `the capability sets could not be built (${code})`;
  }
}

// The sets by holder, for the identity builders.
export function userCapabilities(): readonly Capability[] {
  return capabilitySet({ kind: "user" });
}
export function apiCapabilities(): readonly Capability[] {
  return capabilitySet({ kind: "api" });
}
export function agentCapabilities(privileged: boolean): readonly Capability[] {
  return capabilitySet({ kind: "agent", privileged });
}
export function runCapabilities(): readonly Capability[] {
  return capabilitySet({ kind: "cron-run" });
}
// ownerPrivileged: the live owner agent's flag, or null for an app with no
// live owner agent.
export function appCapabilities(
  ownerPrivileged: boolean | null,
): readonly Capability[] {
  return ownerPrivileged === null
    ? capabilitySet({ kind: "app", ownerAgent: false })
    : capabilitySet({
        kind: "app",
        ownerAgent: true,
        privileged: ownerPrivileged,
      });
}
