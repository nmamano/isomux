// The TS target rules as they decided before the switch (task 00d83732,
// slice 16), copied verbatim from main 6d5d6d42
// (server/identity/target-reach.ts) apart from names: ownerReachesAgent,
// callerReachesAgent, agentTargetReachable and ownerMayRunCronjob. The
// helpers that need a live office or another rule are passed in as
// functions: isSafeScopeId, tokenRooms, and the owner's fit (withMemberPack
// then identityFitsAgent, row 4). TEST ONLY: no production file imports it,
// and it imports types only. It is the oracle of the target grid. A later
// change to a target rule edits rules/target.cedar and this copy in the
// same commit.

import type { Identity } from "../identity/index.ts";
import type { GuardDeps } from "../identity/guards.ts";
import type { UserRecord } from "../../shared/types.ts";

export interface FrozenTargetReachDeps {
  userById(userId: string): UserRecord | null;
  agentRoomId(agentId: string): string | null;
  accessibleRoomIdsFor(user: UserRecord): Set<string>;
  guardDeps(): GuardDeps;
  isSafeScopeId(id: string): boolean;
  tokenRooms(identity: Identity): ReadonlySet<string> | null;
  // identityFitsAgent of the owner, capped by its pack (withMemberPack).
  ownerFits(owner: UserRecord, agentId: string): boolean;
}

export function frozenOwnerReachesAgent(
  ownerUserId: string | null,
  agentId: string,
  deps: FrozenTargetReachDeps,
): "ok" | "invalid_id" | "unavailable" {
  if (!deps.isSafeScopeId(agentId)) return "invalid_id";
  const owner = ownerUserId ? deps.userById(ownerUserId) : null;
  const roomId = deps.agentRoomId(agentId);
  if (!owner || roomId === null) return "unavailable";
  if (!deps.accessibleRoomIdsFor(owner).has(roomId)) return "unavailable";
  return deps.ownerFits(owner, agentId) ? "ok" : "unavailable";
}

export function frozenCallerReachesAgent(
  identity: Identity,
  agentId: string,
  deps: FrozenTargetReachDeps,
): boolean {
  if (deps.tokenRooms(identity) === null) return true;
  const roomId = deps.agentRoomId(agentId);
  return roomId !== null && deps.guardDeps().hasRoomAccess(identity, roomId);
}

export function frozenAgentTargetReachable(
  identity: Identity,
  ownerUserId: string | null,
  agentId: string,
  deps: FrozenTargetReachDeps,
): boolean {
  return (
    frozenOwnerReachesAgent(ownerUserId, agentId, deps) === "ok" &&
    frozenCallerReachesAgent(identity, agentId, deps)
  );
}

export interface FrozenCronjobRunDeps {
  userById(userId: string): UserRecord | null;
  listCronjobs(): readonly { id: string; userId?: string | null }[];
}

export function frozenOwnerMayRunCronjob(
  userId: string | null,
  cronjobId: string,
  deps: FrozenCronjobRunDeps,
): "ok" | "missing" | "forbidden" {
  const job = deps
    .listCronjobs()
    .find((candidate) => candidate.id === cronjobId);
  if (!job) return "missing";
  if (userId === null) return "forbidden";
  const owner = deps.userById(userId);
  if (!owner) return "forbidden";
  if (owner.role === "owner") return "ok";
  return job.userId === userId ? "ok" : "forbidden";
}
