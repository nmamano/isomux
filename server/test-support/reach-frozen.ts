// The TS member reach rule as it decided before the switch (task 00d83732,
// slice 8): server/identity/member-reach.ts as of main 46f9140d4
// (tsReachRuleRefusal and its helpers, and promptAnswerRefusal), copied
// verbatim apart from import paths and names. TEST ONLY: no production file
// imports it. It is the oracle of the reach grids (server/policy/reach.test.ts),
// as guards-frozen.ts is for the route guards. A later change to a reach rule
// edits rules/reach.cedar and this copy in the same commit.

import type { AgentWriteRefusal } from "../identity/agent-fit.ts";
import type { GuardDeps } from "../identity/guards.ts";
import type { Identity } from "../identity/index.ts";
import {
  MEMBER_REACH,
  reachActor,
  type ReachRule,
} from "../identity/member-reach.ts";

const NOT_YOURS =
  "This agent runs as another OS user than yours, so you cannot do this.";
const NO_ROOM_SETTING =
  "You have your own OS user, so you cannot set a room's folder or instructions.";
const NOT_YOUR_RESULT =
  "You have your own OS user, so you can spawn or revive only agents that you manage.";
const AGENT_GONE = "The agent that sent this request no longer exists.";
const NOT_OWNER = "This needs an office owner.";

// The member an isolated actor acts for, null when the actor is not isolated
// (every rule then passes), or UNRESOLVED (every gated rule refuses).
const UNRESOLVED = Symbol("unresolved");

function isolatedActor(
  identity: Identity,
  deps: GuardDeps,
): string | null | typeof UNRESOLVED {
  const isolated = (userId: string | null): userId is string =>
    userId !== null && deps.memberIsolated?.(userId) === true;
  const actor = reachActor(identity, deps);
  // A gone agent's token: refused only when the member who spawned it has
  // their own OS user, so an office with no isolated member is unchanged.
  if (actor.kind === "unresolved")
    return isolated(identity.userId) ? UNRESOLVED : null;
  return isolated(actor.userId) ? actor.userId : null;
}

function refusal(message: string): AgentWriteRefusal {
  return { status: 403, code: MEMBER_REACH, message };
}

// Whether `agentId` is managed by `member`, or by another member who runs
// as the same OS user (task 12c796b2: they share every file already). While
// the member's own host is not ready, their own agent passes: the write runs
// nowhere until the host is ready.
function ownsAgent(member: string, agentId: string, deps: GuardDeps): boolean {
  if (deps.roomIdForAgent(agentId) === null) return false;
  const manager = deps.agentManagerUserId(agentId);
  return (
    manager === member ||
    (manager !== null && deps.sameMemberOsUser?.(manager, member) === true)
  );
}

export function frozenReachRuleRefusal(
  rule: ReachRule | undefined,
  identity: Identity,
  params: Readonly<Record<string, string | undefined>>,
  body: unknown,
  deps: GuardDeps,
  opId?: string,
): AgentWriteRefusal | null {
  const member = isolatedActor(identity, deps);
  // Not isolated: the office is unchanged. This exit comes first.
  if (member === null) return null;
  if (rule?.kind === "open") return null;
  // No row: a route this table does not know is refused (the completeness
  // test keeps this from happening).
  if (!rule) return refusal(NOT_OWNER);
  if (member === UNRESOLVED) return refusal(AGENT_GONE);
  switch (rule.kind) {
    case "owners":
      return refusal(NOT_OWNER);
    case "agent":
      return ownsAgent(member, params[rule.param] ?? "", deps)
        ? null
        : refusal(NOT_YOURS);
    case "agentFields": {
      if (ownsAgent(member, params[rule.param] ?? "", deps)) return null;
      const keys =
        typeof body === "object" && body !== null ? Object.keys(body) : [];
      return keys.every((key) => rule.open.includes(key))
        ? null
        : refusal(NOT_YOURS);
    }
    case "result": {
      const manager =
        opId === "agents.revive"
          ? deps.killedAgentManagerUserId(params.id ?? "")
          : identity.userId;
      return manager === member ? null : refusal(NOT_YOUR_RESULT);
    }
    case "roomCwd":
      return typeof body === "object" && body !== null && "cwd" in body
        ? refusal(NO_ROOM_SETTING)
        : null;
    case "refuse":
      return refusal(rule.message);
  }
}

// The TS prompt-answer refusal (member-reach.ts promptAnswerRefusal as of
// slice 7): MCP, text marked as data, or the agent rule on the target.
export function frozenPromptAnswerRefusal(
  identity: Identity,
  agentId: string,
  how: { viaMcp: boolean; textIsData: boolean },
  deps: GuardDeps,
): boolean {
  return (
    how.viaMcp ||
    how.textIsData ||
    frozenReachRuleRefusal(
      { kind: "agent", param: "id" },
      identity,
      { id: agentId },
      undefined,
      deps,
    ) !== null
  );
}
