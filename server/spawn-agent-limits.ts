// The limits on an agent that another agent spawns (task eb98cff1). Every
// agent spawns into its manager's rooms (agent:spawn). An agent without
// agent:manage below full reach spawns no agent that reaches more than itself,
// in permission mode or in folder. Every agent's spawn counts against the
// spawn rate of its spawn tree, a sanity limit for a loop of agents that spawn
// agents (task 471410a2). It counts spawns, not live agents, so idle agents
// never block a spawn.

import type { AgentInfo } from "../shared/types.ts";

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

// The limit rule itself (spawnLimitRefusal, spawnerFullReach,
// modelsListRefused) is Cedar's: server/policy/spawns.ts,
// rules/spawn.cedar.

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
