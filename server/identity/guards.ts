// The route guards' shared types and helpers. Since task 00d83732 slice 6 the
// Cedar rules decide every route guard (server/policy/rules/guard.cedar,
// server/policy/route-guard.ts); this file keeps the outcome envelope, the
// GuardDeps seam the fact loader reads office state through, and the helpers
// that other code calls.
//
// LEAF MODULE: imports only ./index.ts (Identity/Capability). It must NOT import
// server/isomux-office.ts, the managers, or users.ts - mutable office state
// reaches the rules ONLY through the injected `GuardDeps` seam.

import type { ApiTokenRefusalCase } from "../api-tokens.ts";
import {
  actsForAgent,
  identityHasCapability,
  tokenRooms,
  type Identity,
} from "./index.ts";
import type { FitTarget } from "../../shared/pack-fit.ts";
import type { UserRecord } from "../../shared/types.ts";

// What the agent ceiling reads of a member.
export type CeilingManager = Pick<
  UserRecord,
  "id" | "name" | "role" | "pack" | "allowedRooms"
>;

// runAuthorize returns this (routes/executor.ts). Shared, frozen singletons keep
// the envelope strings identical across the whole authz surface - tests pin the
// `code`, not just the status - and make the non-leak contract STRUCTURAL: a
// hidden resource and a missing one return the very same FORBIDDEN value, so the
// guard cannot reveal which.
export type AuthzOutcome =
  | { ok: true }
  | { ok: false; status: 403 | 500; code: string; message?: string };

export const ALLOW: AuthzOutcome = Object.freeze({ ok: true });

// The single 403 envelope shared by EVERY denial - a missing capability, a
// failed owner/self/scope check, and an inaccessible-or-missing resource alike.
// Uniform by design: a caller cannot distinguish "you lack the capability" from
// "that room is hidden" from "that agent does not exist".
export const FORBIDDEN: AuthzOutcome = Object.freeze({
  ok: false,
  status: 403,
  code: "forbidden",
});

// The ONLY channel through which guards read mutable office state. Narrow and
// synchronous by contract. Production wiring at the server/isomux-office.ts seam
// supplies the live lookups; tests supply fakes.
export interface GuardDeps {
  // Does this identity have access to `roomId`? Wraps the live RULE-BASED
  // predicate (owners reach every room by rule; members by their grants in
  // `allowedRooms`). NON-LEAK: callers must not branch on the reason; false is
  // false. The body can change without touching this signature.
  hasRoomAccess(identity: Identity, roomId: string): boolean;
  // Whether this agent wrote to this API token, so a replies-only token may
  // answer it (api-tokens.ts apiTokenHeardFrom). False for an unknown token.
  apiTokenHeardFrom(tokenId: string, agentId: string): boolean;
  // The next step of a refused write of this token to this agent
  // (api-tokens.ts apiTokenRefusalCase).
  apiTokenRefusalCase?(tokenId: string, agentId: string): ApiTokenRefusalCase;
  // The messaging rule of permission packs (server/identity/agent-fit.ts).
  // A live agent's stop, pack and room, or null for an unknown one.
  agentFitTarget?(agentId: string): FitTarget | null;
  // A killed agent's last stop and pack, which a revive gives it back, or null
  // for a live or unknown one.
  killedAgentGrant?(agentId: string): Omit<FitTarget, "roomId"> | null;
  // The manager of a live agent, and a user by id, for the agent ceiling of
  // member permission packs.
  agentManagerOf?(agentId: string): CeilingManager | null;
  userById?(userId: string): CeilingManager | null;
  // Whether agent `writerId` wrote to agent `receiverId` (a message that
  // reached it), so the receiver may reply.
  agentHeardFrom?(receiverId: string, writerId: string): boolean;
  // Whether agent `agentId` opened an ask to member `userId`, so a member with
  // a pack may reply to it.
  memberHeardFrom?(userId: string, agentId: string): boolean;
  // The live ordinary room of an app (its maker agent's), a webhook (its
  // target's) or a schedule, or null for none. Read only for a room-limited
  // API token, whose "your own X" arms need the room in its rooms; absent, those
  // arms refuse it.
  resourceRoomId?(
    kind: "app" | "webhook" | "cronjob",
    id: string,
  ): string | null;
  // The agent's current roomId, or null if the agent does not exist. A null
  // collapses with "inaccessible" into one indistinguishable deny.
  roomIdForAgent(agentId: string): string | null;
  // The userId that owns `username`, or null if unknown.
  userIdForUsername(username: string): string | null;
  // The live ordinary rooms member `userId` reaches (the lobby is not one), or
  // none for an unknown member. Absent: no room overlap (sharesRoomWithMember).
  memberRoomIds?(userId: string): readonly string[];
  // The creator userId of `cronjobId`, or null if unknown / unowned.
  cronjobCreatorUserId(cronjobId: string): string | null;
  // The agent that made `cronjobId`, or null if unknown or a member made it.
  cronjobCreatorAgentId(cronjobId: string): string | null;
  // The agent that spawned LIVE agent `agentId`, or null if unknown or no
  // agent spawned it (AgentInfo.spawnedByAgentId).
  agentSpawnerAgentId(agentId: string): string | null;
  // The OWNER userId of the app registered under `name`, or null if no such app
  // exists / it has no owner. Unknown and unowned collapse into the same null,
  // so a caller cannot use a denial to probe which names are taken.
  appOwnerUserId(name: string): string | null;
  // The OWNER userId of webhook `id`, or null if no such hook exists. Every
  // hook has an owner.
  webhookOwnerUserId(id: string): string | null;
  // The agent that made webhook `id`, or null if unknown or a member made it.
  webhookCreatorAgentId(id: string): string | null;
  // Whether userId names a live office owner. Agent and API identities carry
  // their user's id, so app authorization can grant that user's office-wide
  // reach without making Identity.role authoritative outside USER scope.
  isOfficeOwnerUserId(userId: string): boolean;
  // The MANAGER userId of `agentId` - the spawning user (AgentInfo.userId) - or
  // null if the agent is unknown / unowned. Gates agents.setPrivileged: a member
  // may toggle privilege only on agents they manage.
  agentManagerUserId(agentId: string): string | null;
  // The MANAGER userId of a KILLED agent - one that has left the live roster but
  // whose logs remain on disk - or null when `agentId` is LIVE, unknown, or has
  // no recorded manager. Deliberately separate from the two live lookups above:
  // it reads the killed list, and every route that does not want dead agents in
  // scope simply does not ask for it.
  killedAgentManagerUserId(agentId: string): string | null;
  // The room a KILLED agent was last in, or null when `agentId` is live,
  // unknown, or has no recorded room. The room may since have been closed:
  // ask roomExists.
  killedAgentLastRoomId(agentId: string): string | null;
  // Whether `roomId` names a live room (the lobby included).
  roomExists(roomId: string): boolean;
  // Whether `streamId` is a cronjob run's chat stream (cronrun-<runId>) that
  // this identity may see: its job's visibility. False for an unknown run and
  // for any id that is not a run stream; a run whose job is gone is office
  // owners' only.
  cronRunVisibleTo(identity: Identity, streamId: string): boolean;
  // Whether member `userId` has their own OS user (ready, moving or not
  // ready) and is not an owner: the member reach rule
  // (server/identity/member-reach.ts) applies. Absent (test fakes): no
  // member has one.
  memberIsolated?(userId: string): boolean;
  // Whether `a` and `b` run as one OS user (task 12c796b2): an agent of
  // either is the other's to use. Absent (test fakes): never.
  sameMemberOsUser?(a: string, b: string): boolean;
}

// Where a room-scoped guard reads its room reference. An explicit union (rather
// than a stringly-typed lookup) so a route declares intent, and so ref
// resolution is centralized and testable - every unresolved path collapses to
// the same non-leak deny.
export type RoomRef =
  | { kind: "paramRoomId"; name: string } // params[name] is a roomId (e.g. :roomId)
  | { kind: "paramAgentId"; name: string } // params[name] is an agentId → its room (e.g. :id)
  | { kind: "bodyRoomId"; name: string }; // body[name] is a roomId (e.g. SpawnReq.roomId)

// Resolve a RoomRef to a concrete roomId, or null when it cannot be resolved
// (missing/blank param, wrong body shape, or an agentId with no live room).
// EVERY null path is a non-leak deny at the call site - never a distinct error.
// The Cedar shadow's loader resolves its room answers with it too
// (server/policy/route-guard.ts).
export function resolveRoomId(
  ref: RoomRef,
  params: Readonly<Record<string, string | undefined>>,
  body: unknown,
  deps: GuardDeps,
): string | null {
  switch (ref.kind) {
    case "paramRoomId": {
      const v = params[ref.name];
      return v ? v : null;
    }
    case "paramAgentId": {
      const agentId = params[ref.name];
      if (!agentId) return null;
      return deps.roomIdForAgent(agentId);
    }
    case "bodyRoomId": {
      if (typeof body !== "object" || body === null) return null;
      const v = (body as Record<string, unknown>)[ref.name];
      return typeof v === "string" && v.length > 0 ? v : null;
    }
  }
}

// USER-only owner gate. `scope === "user"` is REQUIRED so a non-user identity
// can never be authorized via role - role is an inert "member" filler for AGENT
// and CRON-RUN scope (see Identity.role). Stage-1 capabilities already block
// non-users from owner routes; this is defense-in-depth.
export const isOfficeOwnerIdentity = (identity: Identity): boolean =>
  identity.scope === "user" && identity.role === "owner";

// An office owner's reach, the one answer for every guard that gives it: an
// owner by session role, or an agent (an app with a live owner agent counts as
// that agent) or API token whose user is an office owner by the live record,
// checked on each request and never by Identity.role. Cron identities and
// ownerless apps never get it through a matching userId.
export function hasOfficeOwnerReach(
  identity: Identity,
  deps: Pick<GuardDeps, "isOfficeOwnerUserId">,
): boolean {
  if (isOfficeOwnerIdentity(identity)) return true;
  // Owner reach is every room; a room-limited token does not have it.
  if (tokenRooms(identity) !== null) return false;
  return (
    (actsForAgent(identity) || identity.scope === "api") &&
    identity.userId !== null &&
    deps.isOfficeOwnerUserId(identity.userId)
  );
}

// Whether the identity may read member `userId`'s memory and instructions:
// it is that member (or one of their agents or tokens), it has an office
// owner's reach, or it reaches a live ordinary room the member reaches. The
// lobby does not count: every member reaches it. The room check is
// hasRoomAccess, as for room memory, so token rooms and packs apply.
export function sharesRoomWithMember(
  identity: Identity,
  userId: string,
  deps: Pick<
    GuardDeps,
    "hasRoomAccess" | "isOfficeOwnerUserId" | "memberRoomIds"
  >,
): boolean {
  if (identity.scope === "app" && !actsForAgent(identity)) return false;
  if (identity.userId === userId) return true;
  if (hasOfficeOwnerReach(identity, deps)) return true;
  return (deps.memberRoomIds?.(userId) ?? []).some((roomId) =>
    deps.hasRoomAccess(identity, roomId),
  );
}

// Whether `identity` may cancel ANY queued message of agent `agentId`
// (agents.cancelQueued), not only one it sent: a member, an API token, or an
// app or agent that holds agent:converse, with room access to the agent. Every
// agent may take back an item it sent; the handler checks the sender match.
// A handler check (row 8 of internal-docs/policy-core-design.md), not a route
// guard: it stays in TS until row 8 moves.
export function mayCancelAnyQueued(
  identity: Identity,
  agentId: string,
  deps: Pick<GuardDeps, "roomIdForAgent" | "hasRoomAccess">,
): boolean {
  if (identity.scope === "cron-run") return false;
  if (!identityHasCapability(identity, "agent:converse")) return false;
  if (identity.scope === "app" && !actsForAgent(identity)) return false;
  if (!agentId) return false;
  const roomId = deps.roomIdForAgent(agentId);
  return roomId !== null && deps.hasRoomAccess(identity, roomId);
}
