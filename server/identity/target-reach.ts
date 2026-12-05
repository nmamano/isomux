// Whether the owner of a schedule or a webhook reaches the agent it messages,
// and whether a hook owner may run a schedule. The cron and webhook handlers,
// the webhook ingress, a schedule's delivery and formal/guard-calls.ts call
// these, each with its own readers of the office.

import type { UserRecord } from "../../shared/types.ts";
import { isSafeScopeId } from "../memory-store.ts";
import { identityFitsAgent } from "./agent-fit.ts";
import { tokenRooms, type Identity } from "./index.ts";
import type { GuardDeps } from "./guards.ts";
import { withMemberPack } from "./member-pack.ts";

export interface TargetReachDeps {
  userById(userId: string): UserRecord | null;
  // A live agent's room, or null.
  agentRoomId(agentId: string): string | null;
  // The rooms a member reaches: every live ordinary room for an owner, the
  // grants for a member.
  accessibleRoomIdsFor(user: UserRecord): Set<string>;
  guardDeps(): GuardDeps;
}

// The owner (not the caller) reaches the agent's room and, with a permission
// pack, fits the agent (the messaging rule).
export function ownerReachesAgent(
  ownerUserId: string | null,
  agentId: string,
  deps: TargetReachDeps,
): "ok" | "invalid_id" | "unavailable" {
  if (!isSafeScopeId(agentId)) return "invalid_id";
  const owner = ownerUserId ? deps.userById(ownerUserId) : null;
  const roomId = deps.agentRoomId(agentId);
  if (!owner || roomId === null) return "unavailable";
  if (!deps.accessibleRoomIdsFor(owner).has(roomId)) return "unavailable";
  const identity = withMemberPack(
    { scope: "user", userId: owner.id, role: owner.role, capabilities: [] },
    (id) => deps.userById(id) ?? undefined,
  );
  return identityFitsAgent(identity, agentId, deps.guardDeps())
    ? "ok"
    : "unavailable";
}

// A room-limited token reaches only the agents in its rooms; every other
// caller reaches any agent.
export function callerReachesAgent(
  identity: Identity,
  agentId: string,
  deps: TargetReachDeps,
): boolean {
  if (tokenRooms(identity) === null) return true;
  const roomId = deps.agentRoomId(agentId);
  return roomId !== null && deps.guardDeps().hasRoomAccess(identity, roomId);
}

// The target agent of a schedule or a webhook owned by ownerUserId and
// written by identity: the owner reaches it, and so does the caller.
export function agentTargetReachable(
  identity: Identity,
  ownerUserId: string | null,
  agentId: string,
  deps: TargetReachDeps,
): boolean {
  return (
    ownerReachesAgent(ownerUserId, agentId, deps) === "ok" &&
    callerReachesAgent(identity, agentId, deps)
  );
}

export interface CronjobRunDeps {
  userById(userId: string): UserRecord | null;
  listCronjobs(): readonly { id: string; userId?: string | null }[];
}

// Whether a hook owned by userId may run the schedule: an office owner, or
// the member who created it.
export function ownerMayRunCronjob(
  userId: string | null,
  cronjobId: string,
  deps: CronjobRunDeps,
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
