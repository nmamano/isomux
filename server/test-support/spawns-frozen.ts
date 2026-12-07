// The spawn limits as the TS decided them before the switch to Cedar (task
// 00d83732 slice 21): hasFullReach, modeWithin, rank, refusalBeforeFolder
// and spawnExceedsAgentFor of server/spawn-agent-limits.ts on main
// 28263abe, verbatim but for the names, and the models list gate of
// server/routes/handlers/backends.ts. The oracle of
// server/policy/spawns.test.ts. Do not change it to make a test pass.

import { CODEX_DEFAULT_SANDBOX, type AgentInfo } from "../../shared/types.ts";
import { folderInsideFor } from "../cron-agent-limits.ts";

type SpawnLimitAgent = Pick<
  AgentInfo,
  "agentType" | "permissionMode" | "codexSandbox" | "cwd"
>;

// Each list goes from the strictest value to the loosest.
const CLAUDE_MODES = ["default", "acceptEdits", "auto", "bypassPermissions"];
const OPENCODE_MODES = ["default", "bypassPermissions"];
const CODEX_APPROVALS = ["untrusted", "on-request", "never"];
const CODEX_SANDBOXES = ["read-only", "workspace-write", "danger-full-access"];

// A value not in the list counts as the loosest for the child and as the
// strictest for the spawner, so an unknown value never lets a child through.
function rank(
  order: readonly string[],
  value: string | undefined,
  unknown: "loosest" | "strictest",
): number {
  const i = value === undefined ? -1 : order.indexOf(value);
  if (i !== -1) return i;
  return unknown === "loosest" ? order.length : -1;
}

type Mode = Pick<AgentInfo, "agentType" | "permissionMode" | "codexSandbox">;

const sandboxOf = (agent: Mode) => agent.codexSandbox ?? CODEX_DEFAULT_SANDBOX;

// Full access without approvals: nothing a child can exceed.
export function frozenHasFullReach(agent: Mode): boolean {
  if (agent.agentType === "codex")
    return (
      agent.permissionMode === "never" &&
      sandboxOf(agent) === "danger-full-access"
    );
  return agent.permissionMode === "bypassPermissions";
}

// Same engine: no axis looser than the spawner's. Another engine: only that
// engine's strictest mode.
export function frozenModeWithin(child: Mode, spawner: Mode): boolean {
  const same = child.agentType === spawner.agentType;
  if (child.agentType === "codex")
    return same
      ? rank(CODEX_APPROVALS, child.permissionMode, "loosest") <=
          rank(CODEX_APPROVALS, spawner.permissionMode, "strictest") &&
          rank(CODEX_SANDBOXES, sandboxOf(child), "loosest") <=
            rank(CODEX_SANDBOXES, sandboxOf(spawner), "strictest")
      : child.permissionMode === "untrusted" &&
          sandboxOf(child) === "read-only";
  const order = child.agentType === "opencode" ? OPENCODE_MODES : CLAUDE_MODES;
  return same
    ? rank(order, child.permissionMode, "loosest") <=
        rank(order, spawner.permissionMode, "strictest")
    : child.permissionMode === "default";
}

const SPAWN_FOLDER_REFUSAL =
  "An agent you spawn must work in your working folder or a folder inside it.";

// The refusal found before the folder, or `{ checkFolder: true }`.
function refusalBeforeFolder(
  child: SpawnLimitAgent,
  spawner: SpawnLimitAgent,
): string | null | { checkFolder: true } {
  if (frozenHasFullReach(spawner)) return null;
  if (!frozenModeWithin(child, spawner))
    return "An agent you spawn cannot have more permissions than you. Use your engine with your mode or a stricter one, or another engine in its strictest mode: permissionMode default for Claude and OpenCode, untrusted with codexSandbox read-only for Codex.";
  return { checkFolder: true };
}

// spawnExceedsAgent on the host of the spawner's manager `userId` (the
// child's too): an isolated member's folders resolve as the member
// (folderInsideFor).
export async function frozenSpawnExceedsAgentFor(
  child: SpawnLimitAgent,
  spawner: SpawnLimitAgent,
  userId: string | null,
): Promise<string | null> {
  const before = refusalBeforeFolder(child, spawner);
  if (typeof before !== "object" || before === null) return before;
  return (await folderInsideFor(child.cwd, spawner.cwd, userId))
    ? null
    : SPAWN_FOLDER_REFUSAL;
}

// The models list gate of an agent without agent:manage
// (routes/handlers/backends.ts): refused below full reach when `cwd` is
// not inside the agent's folder.
export async function frozenModelsListRefused(
  agent: SpawnLimitAgent,
  cwd: string,
  userId: string | null,
  inside: (
    cwd: string,
    agentCwd: string,
    userId: string | null,
  ) => Promise<boolean>,
): Promise<boolean> {
  return !frozenHasFullReach(agent) && !(await inside(cwd, agent.cwd, userId));
}
