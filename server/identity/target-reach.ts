// Whether the owner of a schedule or a webhook reaches the agent it messages,
// and whether a hook owner may run a schedule. The cron and webhook handlers,
// the webhook ingress, a schedule's delivery and formal/guard-calls.ts call
// these, each with its own readers of the office.

import type { UserRecord } from "../../shared/types.ts";
import type { PolicyFailure } from "../policy/core.ts";
import {
  targetJob,
  targetReach,
  type TargetReachLookups,
} from "../policy/targets.ts";
import { isSafeScopeId } from "../memory-store.ts";
import { identityFitsAgent } from "./agent-fit.ts";
import { tokenRooms, type Identity } from "./index.ts";
import type { GuardDeps } from "./guards.ts";
import { withMemberPack } from "./member-pack.ts";

export interface TargetReachDeps {
  userById(userId: string): UserRecord | null;
  // A live agent's room, or null.
  agentRoomId(agentId: string): string | null;
  // Whether the room is one the member reaches (accessibleRoomIdsFor: every
  // live ordinary room for an owner, the grants for a member), with one
  // room.access decision.
  inAccessibleRooms(user: UserRecord, roomId: string): boolean;
  guardDeps(): GuardDeps;
}

// The owner (not the caller) reaches the agent's room and, with a permission
// pack, fits the agent (the messaging rule). Decided by target.reach, use
// "dispatch" (server/policy/targets.ts); a failure is the rules making no
// choice, and each caller answers it on purpose.
export function ownerReachesAgent(
  ownerUserId: string | null,
  agentId: string,
  deps: TargetReachDeps,
): "ok" | "invalid_id" | "unavailable" | PolicyFailure {
  return targetReach(reachLookups("dispatch", ownerUserId, agentId, deps));
}

function reachLookups(
  use: "dispatch" | "write",
  ownerUserId: string | null,
  agentId: string,
  deps: TargetReachDeps,
  identity?: Identity,
): TargetReachLookups {
  const validId = isSafeScopeId(agentId);
  const owner = validId && ownerUserId ? deps.userById(ownerUserId) : null;
  const roomId = validId ? deps.agentRoomId(agentId) : null;
  return {
    use,
    validId,
    known: owner !== null,
    placed: roomId !== null,
    roomAccess: () =>
      owner !== null &&
      roomId !== null &&
      deps.inAccessibleRooms(owner, roomId),
    fits: () =>
      owner !== null &&
      identityFitsAgent(
        withMemberPack(
          {
            scope: "user",
            userId: owner.id,
            role: owner.role,
            capabilities: [],
          },
          (id) => deps.userById(id) ?? undefined,
        ),
        agentId,
        deps.guardDeps(),
      ),
    callerLimited: () =>
      identity !== undefined && tokenRooms(identity) !== null,
    callerRoomAccess: () =>
      identity !== undefined &&
      roomId !== null &&
      deps.guardDeps().hasRoomAccess(identity, roomId),
  };
}

// The target agent of a schedule or a webhook owned by ownerUserId and
// written by identity: the owner reaches it, and so does the caller (a
// room-limited token reaches only the agents in its rooms). Decided by
// target.reach, use "write". Any answer but "ok" refuses; a failure is
// answered on purpose by each caller.
export function agentTargetReachable(
  identity: Identity,
  ownerUserId: string | null,
  agentId: string,
  deps: TargetReachDeps,
): "ok" | "invalid_id" | "unavailable" | PolicyFailure {
  return targetReach(
    reachLookups("write", ownerUserId, agentId, deps, identity),
  );
}

export interface CronjobRunDeps {
  userById(userId: string): UserRecord | null;
  listCronjobs(): readonly { id: string; userId?: string | null }[];
}

// Whether a hook owned by userId may run the schedule: an office owner, or
// the member who created it. Decided by target.job.
export function ownerMayRunCronjob(
  userId: string | null,
  cronjobId: string,
  deps: CronjobRunDeps,
): "ok" | "missing" | "forbidden" | PolicyFailure {
  const job = deps
    .listCronjobs()
    .find((candidate) => candidate.id === cronjobId);
  const owner = userId === null ? null : () => deps.userById(userId);
  let record: UserRecord | null = null;
  return targetJob({
    jobExists: job !== undefined,
    known: () => {
      record = owner ? owner() : null;
      return record !== null;
    },
    isOfficeOwner: () => record?.role === "owner",
    ownsJob: () => job?.userId === userId,
  });
}
