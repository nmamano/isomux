// The limits on an agent that another agent spawns (task eb98cff1). Every
// agent spawns into its manager's rooms (agent:spawn). An agent without
// agent:manage below full reach spawns no agent that reaches more than itself,
// in permission mode or in folder. Every agent's spawn counts against the
// spawn rate of its spawn tree, a sanity limit for a loop of agents that spawn
// agents (task 471410a2). It counts spawns, not live agents, so idle agents
// never block a spawn.

import { realpathSync } from "fs";
import { CODEX_DEFAULT_SANDBOX, type AgentInfo } from "../shared/types.ts";
import { folderInside, folderInsideFor } from "./cron-agent-limits.ts";

// Spawns one spawn tree may make in any window of SPAWN_RATE_WINDOW_MS. A
// lead that seats a batch of workers and reviewers stays under it; a loop of
// agents that spawn agents reaches it within minutes.
export const SPAWN_RATE_LIMIT = 30;
export const SPAWN_RATE_WINDOW_MS = 10 * 60_000;

// A slot taken, with release() to give it back when the spawn makes no
// agent, or the wait until the tree may spawn again.
export type SpawnSlot =
  { ok: true; release(): void } | { ok: false; waitMs: number };

export interface SpawnRateWindow {
  // Checks and takes a slot in one synchronous step, so parallel spawns of
  // one tree cannot all pass the check before any of them counts.
  take(root: string): SpawnSlot;
}

// A sliding window per spawn tree root. In memory: a restart clears it. A
// restart is a human act (or a crash) that a loop of agents cannot cause.
export function createSpawnRateWindow(
  now: () => number = Date.now,
): SpawnRateWindow {
  const spawns = new Map<string, { at: number }[]>();
  return {
    take(root) {
      const t = now();
      // Sweep every root, so a tree that stopped spawning holds nothing.
      for (const [key, list] of spawns) {
        const kept = list.filter((s) => t - s.at < SPAWN_RATE_WINDOW_MS);
        if (kept.length) spawns.set(key, kept);
        else spawns.delete(key);
      }
      const list = spawns.get(root) ?? [];
      if (list.length >= SPAWN_RATE_LIMIT)
        return { ok: false, waitMs: list[0].at + SPAWN_RATE_WINDOW_MS - t };
      const entry = { at: t };
      list.push(entry);
      spawns.set(root, list);
      return {
        ok: true,
        release() {
          const current = spawns.get(root);
          const i = current ? current.indexOf(entry) : -1;
          if (i !== -1) current!.splice(i, 1);
        },
      };
    },
  };
}

// The refusal message of a full spawn tree.
export function spawnRateMessage(retryAfterSec: number): string {
  return `Your spawn tree spawned ${SPAWN_RATE_LIMIT} agents in the last ${SPAWN_RATE_WINDOW_MS / 60_000} minutes. Spawn again in ${retryAfterSec} seconds.`;
}

// The API error codes of the two refusals.
export const SPAWN_EXCEEDS_AGENT = "spawn_exceeds_agent";
export const SPAWN_LIMIT = "spawn_limit";

export type SpawnLimitAgent = Pick<
  AgentInfo,
  "agentType" | "permissionMode" | "codexSandbox" | "cwd"
>;

type SpawnTree = Pick<AgentInfo, "spawnedByAgentId" | "spawnRootAgentId">;

// The spawn-tree fields of a record, without empty keys: for the persisted
// agent, the killed-agent snapshot and the restore.
export function spawnTreeFields(record: SpawnTree): SpawnTree {
  return {
    ...(record.spawnedByAgentId
      ? { spawnedByAgentId: record.spawnedByAgentId }
      : {}),
    ...(record.spawnRootAgentId
      ? { spawnRootAgentId: record.spawnRootAgentId }
      : {}),
  };
}

// The tree of an agent that `spawner` spawns.
export function childSpawnTree(spawner: Pick<AgentInfo, "id"> & SpawnTree) {
  return {
    spawnedByAgentId: spawner.id,
    spawnRootAgentId: spawner.spawnRootAgentId ?? spawner.id,
  };
}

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
export function hasFullReach(agent: Mode): boolean {
  if (agent.agentType === "codex")
    return (
      agent.permissionMode === "never" &&
      sandboxOf(agent) === "danger-full-access"
    );
  return agent.permissionMode === "bypassPermissions";
}

// Same engine: no axis looser than the spawner's. Another engine: only that
// engine's strictest mode.
function modeWithin(child: Mode, spawner: Mode): boolean {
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

// The refusal reason when the child, with its RESOLVED mode and sandbox,
// reaches more than the spawner, else null.
export function spawnExceedsAgent(
  child: SpawnLimitAgent,
  spawner: SpawnLimitAgent,
  realpath: (path: string) => string = realpathSync,
): string | null {
  const before = refusalBeforeFolder(child, spawner);
  if (typeof before !== "object" || before === null) return before;
  return folderInside(child.cwd, spawner.cwd, realpath)
    ? null
    : SPAWN_FOLDER_REFUSAL;
}

const SPAWN_FOLDER_REFUSAL =
  "An agent you spawn must work in your working folder or a folder inside it.";

// The refusal found before the folder, or `{ checkFolder: true }`.
function refusalBeforeFolder(
  child: SpawnLimitAgent,
  spawner: SpawnLimitAgent,
): string | null | { checkFolder: true } {
  if (hasFullReach(spawner)) return null;
  if (!modeWithin(child, spawner))
    return "An agent you spawn cannot have more permissions than you. Use your engine with your mode or a stricter one, or another engine in its strictest mode: permissionMode default for Claude and OpenCode, untrusted with codexSandbox read-only for Codex.";
  return { checkFolder: true };
}

// spawnExceedsAgent on the host of the spawner's manager `userId` (the
// child's too): an isolated member's folders resolve as the member
// (folderInsideFor).
export async function spawnExceedsAgentFor(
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
