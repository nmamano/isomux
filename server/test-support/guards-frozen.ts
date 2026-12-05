// The TS route guards as they decided before the switch (task 00d83732,
// slice 6): server/identity/guards.ts and stage 1 of
// server/identity/dispatch.ts as of main d07d936a0, copied verbatim apart
// from import paths, the outcome type (production's) and the unused 401
// constant. TEST ONLY: no production file imports it. It is the oracle of the
// route.guard grid (server/policy/route-guard.test.ts), as the slice 2 rules
// frozen in server/policy/core.test.ts are for theirs, and it answers which
// guards refuse a member before reading office state
// (routes-member-pack.test.ts). A later change to a guard rule edits
// rules/guard.cedar and this copy in the same commit.
//
// ---------------------------------------------- server/identity/guards.ts

import {
  actsForAgent,
  cronOwnOnly,
  identityHasCapability,
  reachAgentId,
  tokenRooms,
  type Identity,
} from "../identity/index.ts";
import type { FitTarget } from "../../shared/pack-fit.ts";
import type { UserRecord } from "../../shared/types.ts";
import type { AuthzOutcome } from "../identity/guards.ts";
import type { GuardId } from "../policy/route-guard.ts";
import type { RouteAuth } from "../routes/table.ts";

// What the agent ceiling reads of a member.
export type CeilingManager = Pick<
  UserRecord,
  "id" | "name" | "role" | "pack" | "allowedRooms"
>;

// Every guard (and the dispatcher) returns this. Shared, frozen singletons keep
// the envelope strings identical across the whole authz surface - tests pin the
// `code`, not just the status - and make the non-leak contract STRUCTURAL: a
// hidden resource and a missing one return the very same FORBIDDEN value, so the
// guard cannot reveal which.
// The production outcome type, so frozen and live answers compare.
export type { AuthzOutcome };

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

// What a guard sees. `params`/`body` are extracted by the route layer; contract
// tests pass them directly. `body` is `unknown` - guards that read it
// (senderMustEqualTokenAgent) narrow defensively.
export interface GuardContext {
  identity: Identity;
  params: Readonly<Record<string, string | undefined>>;
  body?: unknown;
  deps: GuardDeps;
}

export type Guard = (ctx: GuardContext) => AuthzOutcome;

// The policy id of each guard (task 00d83732, row 2 of
// internal-docs/policy-core-design.md): the export name of an atom, the
// factory with its argument, and "and(a,b)" / "or(a,b)" of the parts' ids. The
// Cedar shadow (server/policy/route-guard.ts) finds a route's rule by it.
const guardIds = new WeakMap<Guard, string>();

// Gives `guard` the id `id`, unless it has one (an alias keeps the first).
export function named<G extends Guard>(id: string, guard: G): G {
  if (!guardIds.has(guard)) guardIds.set(guard, id);
  return guard;
}

// The policy id of `guard`, or undefined for one that was never named (or a
// composition with such a part).
export function guardId(guard: Guard): string | undefined {
  return guardIds.get(guard);
}

// The id of a composition: its parts' ids, when every part has one.
function composed(
  op: "and" | "or",
  parts: readonly Guard[],
  guard: Guard,
): Guard {
  const ids = parts.map(guardId);
  if (ids.every((id) => id !== undefined))
    named(`${op}(${ids.join(",")})`, guard);
  return guard;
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
  params: GuardContext["params"],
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

// Routes an app may not use even with an owner: the app would be recorded as a
// member or as the agent, or the route acts in the agent's own chat or session.
// Composed onto each such route in the table, so the refusal is visible there.
export const notApp: Guard = ({ identity }) =>
  identity.scope === "app" ? FORBIDDEN : ALLOW;

// Any resolved OFFICE identity satisfies it - a human, an agent, a cron run.
// (The dispatcher already converted "no identity" into 401 before stage 2; this
// is the explicit "any authenticated caller, no object-level restriction"
// marker.)
//
// APP and API scopes are exceptions, and the reason this is no longer a bare
// `() => ALLOW`. On a capability route the exclusion is mostly redundant - an
// app token holds one capability that no other route asks for - but on the
// handful of `authenticated`-kind routes (system.version, sessions.logout) this
// guard IS the whole gate, and "any identity at all" would quietly hand those to
// a registered app the moment app tokens existed. An app is agent-authored code
// serving strangers; an app reaches capability routes through
// operationalAuthenticated with its owner agent's set, never by being merely
// authenticated.
export const authenticated: Guard = ({ identity }) =>
  identity.scope === "app" || identity.scope === "api" ? FORBIDDEN : ALLOW;

// Capability-gated operational routes admit a remote-member API identity, and
// an app with a live owner agent (its capabilities are that agent's). Keep this
// separate from authenticated: that guard is also the whole gate on
// sessions.logout, which has no meaning for an API token and stays denied.
export const operationalAuthenticated: Guard = ({ identity }) =>
  identity.scope === "app" && !actsForAgent(identity) ? FORBIDDEN : ALLOW;

// On-demand agent references are useful to humans, remote API-token callers,
// and agents. Cron runs have their own prompt contract; app code gets one
// purpose-built route and must not gain general office documentation.
// GET /agents, the office directory: every office identity, an app only with a
// live owner agent (it reads the directory as that agent does), and an API
// token only with api:discover-agents.
export const agentDirectoryReader: Guard = (ctx) => {
  const gate = operationalAuthenticated(ctx);
  if (!gate.ok) return gate;
  return ctx.identity.scope !== "api" ||
    identityHasCapability(ctx.identity, "api:discover-agents")
    ? ALLOW
    : FORBIDDEN;
};

// Chat attachments of `:id` (GET /api/files, /api/images). A live agent's
// files follow its room. A killed agent's follow the room it was last in and,
// once that room is gone, an office owner's reach (hasOfficeOwnerReach, so not
// a cron run). A `cronrun-<runId>` stream follows its job's visibility.
// Anything else denies, the same as no access.
export const agentFilesRead: Guard = ({ identity, params, deps }) => {
  // As in requiresRoomAccess: an ownerless app's userId is its owner's.
  if (identity.scope === "app" && !actsForAgent(identity)) return FORBIDDEN;
  const streamId = params.id;
  if (!streamId) return FORBIDDEN;
  const liveRoomId = deps.roomIdForAgent(streamId);
  if (liveRoomId !== null) {
    return deps.hasRoomAccess(identity, liveRoomId) ? ALLOW : FORBIDDEN;
  }
  const killedRoomId = deps.killedAgentLastRoomId(streamId);
  if (killedRoomId !== null) {
    if (deps.roomExists(killedRoomId)) {
      return deps.hasRoomAccess(identity, killedRoomId) ? ALLOW : FORBIDDEN;
    }
    return hasOfficeOwnerReach(identity, deps) ? ALLOW : FORBIDDEN;
  }
  return deps.cronRunVisibleTo(identity, streamId) ? ALLOW : FORBIDDEN;
};

// Chat upload to `:id` (POST /api/upload): a live agent only, by its room.
export const agentFilesUpload: Guard = requiresRoomAccess({
  kind: "paramAgentId",
  name: "id",
});

export const agentReferenceReader: Guard = ({ identity }) =>
  identity.scope === "user" ||
  identity.scope === "api" ||
  identity.scope === "agent" ||
  identity.scope === "cron-run"
    ? ALLOW
    : FORBIDDEN;

export const agentTokenSender: Guard = ({ identity }) =>
  identity.scope === "agent" &&
  typeof identity.agentId === "string" &&
  identity.agentId.length > 0
    ? ALLOW
    : FORBIDDEN;

export const apiTokenInboxSelf: Guard = ({ identity }) =>
  identity.scope === "api" &&
  typeof identity.apiTokenId === "string" &&
  identity.apiTokenId.length > 0
    ? ALLOW
    : FORBIDDEN;

// APP-scope gate: the opt-in half of the rule above, and the ONLY guard that
// admits an app. Paired with the app:message capability on the one route an app
// reaches (apps.sendMessage), which is belt and braces on purpose: the
// capability alone already excludes every other scope, but then a future edit to
// a capability SET would be the only thing standing between an agent token and
// this route. Two independent facts have to change for that to happen.
//
// `appName` is required rather than assumed. It is what the handler resolves the
// app record from, so an app identity without one is a bug upstream, and the
// safe reading of a bug here is "not this app's route".
export const appScope: Guard = ({ identity }) =>
  identity.scope === "app" && !!identity.appName ? ALLOW : FORBIDDEN;

// The caller has an OWNING USER. Composed onto routes that create something a
// user must own afterwards - today apps.register.
//
// This is an identity SEMANTIC, not body validation, which is why it is a guard
// rather than a check in the handler: `userId` is null for an agent token minted
// without a spawning user (mintAgentToken's second parameter is nullable), and
// an app registered by such a token would belong to nobody. It would then be
// invisible and undeletable to the very agent that created it - appOwnerUserId
// returns null, which owner-matches nothing - leaving an office owner as the
// only party who could clean it up. Refusing at the door is the difference
// between "you cannot do that" and a resource nobody can reach.
export const hasOwningUser: Guard = ({ identity }) =>
  identity.userId ? ALLOW : FORBIDDEN;

// USER-only owner gate. `scope === "user"` is REQUIRED so a non-user identity
// can never be authorized via role - role is an inert "member" filler for AGENT
// and CRON-RUN scope (see Identity.role). Stage-1 capabilities already block
// non-users from owner routes; this is defense-in-depth.
export const isOfficeOwnerIdentity = (identity: Identity): boolean =>
  identity.scope === "user" && identity.role === "owner";

export const officeOwner: Guard = ({ identity }) =>
  isOfficeOwnerIdentity(identity) ? ALLOW : FORBIDDEN;

// Lock the office or start an owner export from inside it (task cdd7883d;
// Nil, 2026-11-06: owners and their agents). An owner's browser session, or
// an agent whose manager is an office owner by the live record, with no
// permission pack: an agent below Standard may read text from strangers. Not
// an owner's API token, a cron run or an app, so not hasOfficeOwnerReach.
export const officeOwnerOrOwnersAgent: Guard = ({ identity, deps }) => {
  if (isOfficeOwnerIdentity(identity)) return ALLOW;
  return identity.scope === "agent" &&
    identity.apiTokenLimits === undefined &&
    identity.userId !== null &&
    deps.isOfficeOwnerUserId(identity.userId)
    ? ALLOW
    : FORBIDDEN;
};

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

// A room-limited token's "your own X" arm (an API token, or an agent token
// whose limits carry rooms): the resource's live room must be one it reaches.
// Every other identity passes. Every own arm asks it, an ordinary agent's
// cron:own arm too.
function ownArmInTokenRooms(
  identity: Identity,
  deps: Pick<GuardDeps, "hasRoomAccess" | "resourceRoomId">,
  kind: "app" | "webhook" | "cronjob",
  id: string,
): boolean {
  if (tokenRooms(identity) === null) return true;
  const roomId = deps.resourceRoomId?.(kind, id) ?? null;
  return roomId !== null && deps.hasRoomAccess(identity, roomId);
}

// Owner-only managed-env reads - the office variables, and the name-only read of
// another user's - but an API token has its issuing user's reach. Keep this
// separate from officeOwner: widening officeOwner to API scope would silently
// widen every existing office-owner route.
export const officeEnvOwner: Guard = (ctx) =>
  isEnvOwnerIdentity(ctx.identity, (userId) =>
    ctx.deps.isOfficeOwnerUserId(userId),
  )
    ? ALLOW
    : FORBIDDEN;

// officeEnvOwner's question.
function isEnvOwnerIdentity(
  identity: Identity,
  isOfficeOwnerUserId: GuardDeps["isOfficeOwnerUserId"],
): boolean {
  if (isOfficeOwnerIdentity(identity)) return true;
  if (tokenRooms(identity) !== null) return false;
  return (
    identity.scope === "api" &&
    identity.userId !== null &&
    isOfficeOwnerUserId(identity.userId)
  );
}

// users.create through an office owner's proxy: a privileged agent or an API
// token whose user is an office owner, checked live. A proxy creates a member
// only: role "member", so it cannot mint an owner (the owner role stays with a
// human owner). Room grants are allowed; see the role check below. The body
// limits are part of the authorization, so a refused body is a 403 like any
// other deny. Stage 1 (user:create) keeps ordinary agents, runs and apps out.
export const ownerProxyMemberCreate: Guard = ({ identity, body, deps }) => {
  if (!actsForAgent(identity) && identity.scope !== "api") return FORBIDDEN;
  if (!hasOfficeOwnerReach(identity, deps)) return FORBIDDEN;
  if (typeof body !== "object" || body === null) return FORBIDDEN;
  // Member role only. Room grants are allowed: the manager is an office owner,
  // who reaches every room, and the member still has no sign-in until a human
  // owner mints the link (Nil, 2026-10-03).
  const { role } = body as { role?: unknown };
  if (role !== "member") return FORBIDDEN;
  return ALLOW;
};

// USER-scope gate. Any user identity (owner OR member) passes; AGENT and
// CRON-RUN never do - a privileged agent stays scope==="agent", so it cannot
// pass either. This is the scope half of the agents.setPrivileged double-gate:
// composed with a room-access guard (agentParam) so a user may toggle privilege
// only on an agent they can reach (owner office-wide, member their own rooms),
// while no agent - privileged or not - can ever flip the flag.
export const userScope: Guard = ({ identity }) =>
  identity.scope === "user" ? ALLOW : FORBIDDEN;

// USER-only self gate for /users/:username routes: `:username` must resolve to
// the caller's own userId. scope-gated so an AGENT (which carries its spawning
// user's userId) can never pass as that user.
export const selfUser: Guard = ({ identity, params, deps }) => {
  if (identity.scope !== "user") return FORBIDDEN;
  const username = params.username;
  if (!username) return FORBIDDEN;
  const targetUserId = deps.userIdForUsername(username);
  return targetUserId !== null && targetUserId === identity.userId
    ? ALLOW
    : FORBIDDEN;
};

// Secret-bearing self route: the user's cookie session and that same user's
// durable API identity may reach it. Agent identities keep their spawning
// userId for attribution, but can never pass this scope check.
export const selfUserOrApi: Guard = ({ identity, params, deps }) => {
  if (identity.scope !== "user" && identity.scope !== "api") return FORBIDDEN;
  const username = params.username;
  if (!username || !identity.userId) return FORBIDDEN;
  return deps.userIdForUsername(username) === identity.userId
    ? ALLOW
    : FORBIDDEN;
};

// A human acting for themself: the cookie session or their own API token,
// never an agent.
export const userOrApi: Guard = ({ identity }) =>
  (identity.scope === "user" || identity.scope === "api") && identity.userId
    ? ALLOW
    : FORBIDDEN;

// A member's own integrations (variables, secrets, MCP servers): the member,
// or an office owner for any member, by cookie or by their own API token
// (Nil, 2026-10-13). No agent scope passes either branch. The handler resolves
// :username; an unknown one is its 404.
export const selfOrEnvOwner: Guard = (ctx) =>
  selfUserOrApi(ctx).ok ? ALLOW : officeEnvOwner(ctx);

// The office integrations, read-only: any human of either role, by cookie or
// by their own API token. The handler gives a member names, hosts and notes
// only (Nil, 2026-10-13).
export const officeEnvReader: Guard = userOrApi;

// The integration:manage routes: changes, lists, names and Test, never a
// value. They admit an agent too, with its manager's reach (Nil, 2026-10-14),
// and they reach the manager's Discord bots and routes (discordSelf).
// These guards do not check the privileged flag: stage 1 does, because only
// the PRIVILEGED agent set holds integration:manage. They are separate from
// the env guards above, which also guard the value routes and admit no agent.

// A human, their API token or their agent, with an owning user.
function isIntegrationCaller(identity: Identity): boolean {
  return (
    (identity.scope === "user" ||
      identity.scope === "api" ||
      actsForAgent(identity)) &&
    !!identity.userId
  );
}

// Office changes, and another member's variable names: an owner's reach.
export const integrationOfficeOwner: Guard = ({ identity, deps }) =>
  hasOfficeOwnerReach(identity, deps) ? ALLOW : FORBIDDEN;

// A member's items: the member (or their agent), or an owner for any member.
// The handler resolves :username; an unknown one is its 404.
export const integrationSelfOrOwner: Guard = (ctx) => {
  const { identity, params, deps } = ctx;
  if (!isIntegrationCaller(identity)) return FORBIDDEN;
  const username = params.username;
  if (username && deps.userIdForUsername(username) === identity.userId)
    return ALLOW;
  return integrationOfficeOwner(ctx);
};

// The member's own Discord bots and routes (task c92d60f4): the member by
// cookie, or their privileged agent acting for them. No API token, and no
// owner's reach: the handlers use the caller's own user id.
export const discordSelf: Guard = ({ identity }) =>
  (identity.scope === "user" || actsForAgent(identity)) && identity.userId
    ? ALLOW
    : FORBIDDEN;

// The office lists: any member. The handler gives a non-owner names, hosts
// and notes only.
export const integrationOfficeReader: Guard = ({ identity }) =>
  isIntegrationCaller(identity) ? ALLOW : FORBIDDEN;

// The office.getSettings, office.setSettings and office.getMemberUsageStatus
// routes (cap office:settings):
// an owner's reach (Nil, 2026-10-14). Stage 1 checks the privileged flag: of
// the agent sets, only PRIVILEGED holds office:settings. Separate from
// officeOwner, which stays USER-only for the other owner routes.
export const officeSettingsOwner: Guard = ({ identity, deps }) =>
  hasOfficeOwnerReach(identity, deps) ? ALLOW : FORBIDDEN;

// Any member's sidebar Pinned list (users.readPinned, users.setPinned; task
// 35596be5): an office owner's reach, so an owner, their privileged agent or
// their API token. No target lookup: the handler answers an unknown member
// with 404. A member edits their own list through view.setPinned.
export const memberPinsOwner: Guard = ({ identity, deps }) =>
  hasOfficeOwnerReach(identity, deps) ? ALLOW : FORBIDDEN;

// A member's own OS user, as the owner's Members page reads it: an office
// owner's reach (users.osUser.get).
export const memberOsUserOwner: Guard = ({ identity, deps }) =>
  hasOfficeOwnerReach(identity, deps) ? ALLOW : FORBIDDEN;

// USER edit/delete: self OR office owner. Both branches are USER-gated (each of
// officeOwner and selfUser requires scope === "user").
export const selfOrOwner: Guard = (ctx) =>
  officeOwner(ctx).ok ? ALLOW : selfUser(ctx);

// A privileged agent reads or edits its manager's member prompt, and an API
// token its user's; either one any member's while that user is an office owner,
// checked live on each request. Stage 1 checks user:prompt.
export const proxyMemberPrompt: Guard = ({ identity, params, deps }) => {
  if (
    (!actsForAgent(identity) && identity.scope !== "api") ||
    !identity.userId ||
    !params.username
  )
    return FORBIDDEN;
  const target = deps.userIdForUsername(params.username);
  return target !== null &&
    (target === identity.userId || hasOfficeOwnerReach(identity, deps))
    ? ALLOW
    : FORBIDDEN;
};

// A privileged agent renames its manager, or any member while its manager is
// an office owner, checked live on each request. Stage 1 checks user:rename.
// No API token: the API set keeps the user record out.
export const proxyMemberRename: Guard = ({ identity, params, deps }) => {
  if (!actsForAgent(identity) || !identity.userId || !params.username)
    return FORBIDDEN;
  const target = deps.userIdForUsername(params.username);
  return target !== null &&
    (target === identity.userId || hasOfficeOwnerReach(identity, deps))
    ? ALLOW
    : FORBIDDEN;
};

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

// sessions.listForMember (task 43b67f3a): an agent reads the sessions of its
// manager, or of any member with an office owner's reach, the members whose
// session-revoke ask it can expect to apply. An unknown username denies like
// any other member.
export function memberSessionsReader(usernameParamName = "username"): Guard {
  const guard: Guard = ({ identity, params, deps }) => {
    if (!actsForAgent(identity) || !identity.userId) return FORBIDDEN;
    const username = params[usernameParamName];
    const userId = username ? deps.userIdForUsername(username) : null;
    return userId !== null &&
      (userId === identity.userId || hasOfficeOwnerReach(identity, deps))
      ? ALLOW
      : FORBIDDEN;
  };
  return named(`memberSessionsReader(${usernameParamName})`, guard);
}

// users.readInstructions: a caller that shares a room with the member
// (sharesRoomWithMember). An unknown username denies like a member with no
// shared room.
export function memberSharesRoom(usernameParamName = "username"): Guard {
  const guard: Guard = (ctx) => {
    const gate = operationalAuthenticated(ctx);
    if (!gate.ok) return gate;
    const username = ctx.params[usernameParamName];
    const userId = username ? ctx.deps.userIdForUsername(username) : null;
    return userId !== null &&
      sharesRoomWithMember(ctx.identity, userId, ctx.deps)
      ? ALLOW
      : FORBIDDEN;
  };
  return named(`memberSharesRoom(${usernameParamName})`, guard);
}

// AGENT-only self-affordance gate: the `:id` path param must equal the token's
// agentId. USER and CRON-RUN identities carry no agentId, so they can NEVER
// satisfy it (impossibility-by-construction). The binding must be a NON-EMPTY
// string, so a fabricated identity with a blank agentId cannot `"" === ""`-match
// a blank param (equality then propagates non-emptiness to the param side).
export const agentParamMustEqualTokenAgent: Guard = ({ identity, params }) =>
  identity.scope === "agent" &&
  typeof identity.agentId === "string" &&
  identity.agentId.length > 0 &&
  identity.agentId === params.id
    ? ALLOW
    : FORBIDDEN;

// Inter-agent message: sender authority IS the token (AGENT scope). The legacy
// `body.senderAgentId` is optional input - rejected if present and not equal to
// the token's agentId, ignored otherwise. USER/CRON-RUN can't satisfy (not agent
// scope / no agentId); a blank agentId is rejected too (not a valid sender).
export const senderMustEqualTokenAgent: Guard = ({ identity, body }) => {
  if (
    identity.scope !== "agent" ||
    typeof identity.agentId !== "string" ||
    identity.agentId.length === 0
  )
    return FORBIDDEN;
  if (typeof body === "object" && body !== null) {
    const sender = (body as Record<string, unknown>).senderAgentId;
    if (sender !== undefined && sender !== identity.agentId) return FORBIDDEN;
  }
  return ALLOW;
};

// CRON-RUN-only affordance gate: the `{:id, :runId}` path params must equal the
// token's `{cronjobId, runId}`. USER/AGENT lack these bindings, so they can
// never satisfy it. Both bindings must be NON-EMPTY strings, so a fabricated run
// identity with blank ids cannot `"" === ""`-match blank params.
export const runParamMustEqualTokenRun: Guard = ({ identity, params }) =>
  identity.scope === "cron-run" &&
  typeof identity.cronjobId === "string" &&
  identity.cronjobId.length > 0 &&
  typeof identity.runId === "string" &&
  identity.runId.length > 0 &&
  identity.cronjobId === params.id &&
  identity.runId === params.runId
    ? ALLOW
    : FORBIDDEN;

// USER manages the agent: `:id`'s manager (its spawning user's userId) equals
// the caller's userId. Gates the agents.setPrivileged toggle for a member (an
// owner takes the officeOwner branch). NON-LEAK: an unknown agent (null manager)
// denies identically to a foreign one. A null caller userId never matches.
//
// COMPOSE UNDER userScope: this checks ONLY the userId match, so a non-user
// identity whose userId coincided with the agent's manager would pass it in
// ISOLATION. The route wraps it as `and(userScope, or(officeOwner, this))`, where
// userScope is what keeps every agent (privileged or not) out at stage 2 - do
// NOT use this bare, or a userId coincidence would leak the toggle to an agent.
export function agentManagerMatch(idParamName = "id"): Guard {
  const guard: Guard = ({ identity, params, deps }) => {
    const agentId = params[idParamName];
    if (!agentId) return FORBIDDEN;
    const managerUserId = deps.agentManagerUserId(agentId);
    return managerUserId !== null && managerUserId === identity.userId
      ? ALLOW
      : FORBIDDEN;
  };
  return named(`agentManagerMatch(${idParamName})`, guard);
}

// Room/agent-scoped access. Resolves the room reference (agent → room when the
// ref is an agentId) and then checks access. NON-LEAK: a missing/blank ref, an
// unknown agent, and an inaccessible-but-existing room ALL deny with the
// identical FORBIDDEN envelope - the guard never reveals which.
export function requiresRoomAccess(ref: RoomRef): Guard {
  const guard: Guard = ({ identity, params, body, deps }) => {
    // An APP without a live owner agent reaches no room, and this is checked
    // HERE rather than left to the dep because the dep cannot express it:
    // hasRoomAccess keys on the identity's userId, and an app's userId is its
    // OWNER's. Without this line an ownerless app would inherit every room its
    // owner can reach. With an owner agent the app has that agent's reach, and
    // the agent's is exactly its manager's rooms, which is this userId.
    // A CRON-RUN passes with its creator's rooms on purpose: its userId is the
    // job's creator, and a run acts for its creator as an agent for its manager.
    if (identity.scope === "app" && !actsForAgent(identity)) return FORBIDDEN;
    const roomId = resolveRoomId(ref, params, body, deps);
    if (roomId === null) return FORBIDDEN;
    return deps.hasRoomAccess(identity, roomId) ? ALLOW : FORBIDDEN;
  };
  return named(`requiresRoomAccess(${ref.kind}:${ref.name})`, guard);
}

// App read/delete: the USER who OWNS the app, an office owner, an agent whose
// spawning user owns it, or an API token issued by that owner. Reached by
// apps.get and apps.delete; apps.list
// is filtered per-caller in the handler instead (there is no :name to gate on).
//
// Shaped like cronjobOwnerOrOfficeOwner, with ONE semantic difference that is
// easy to miss when reading them side by side. There, `cron:manage` is the
// PRIVILEGE signal: an ordinary agent does not hold it, so only a deliberately
// privileged one reaches the owner-match. Here `app:read` is BASELINE for every
// agent - an agent managing the apps its user owns is the entire feature, not
// an escalation. What keeps that safe is the owner match itself, which binds an
// agent to its own manager's apps and nobody else's; the capability check
// remains as the participation signal that denies a CRON-RUN identity (which
// holds neither app capability) even when this guard is contract-tested in
// isolation with no stage 1 above it.
//
// An unknown name denies exactly like another user's app, so a denial is never
// an oracle for which names are taken. That matters more here than elsewhere:
// names are unique across the whole office, so "is this name free" is a real
// question a caller might want answered, and registration is the only place it
// gets an answer.
//
// An office owner's reach (hasOfficeOwnerReach), which includes their agents
// and API tokens, deliberately gets office-wide app control.
// Enumeration through apps.list uses a separate visibility seam.
export function appOwnerOrOfficeOwner(nameParamName = "name"): Guard {
  const guard: Guard = (ctx) => {
    const { identity, params, deps } = ctx;
    const participates =
      identity.scope === "user" ||
      identity.scope === "api" ||
      (actsForAgent(identity) && identityHasCapability(identity, "app:read"));
    if (!participates) return FORBIDDEN;
    if (hasOfficeOwnerReach(identity, deps)) return ALLOW;
    const name = params[nameParamName];
    if (!name) return FORBIDDEN;
    const ownerUserId = deps.appOwnerUserId(name);
    return ownerUserId !== null &&
      ownerUserId === identity.userId &&
      ownArmInTokenRooms(identity, deps, "app", name)
      ? ALLOW
      : FORBIDDEN;
  };
  return named(`appOwnerOrOfficeOwner(${nameParamName})`, guard);
}

// Webhook routes with an :id. Shaped like appOwnerOrOfficeOwner, with the
// webhook capability as the participation signal: the owner match binds an
// agent to its own manager's hooks, and an agent or API token of an office
// owner gets office-wide reach. ONE DIFFERENCE: the hook lookup comes before
// the office-owner branch, so an unknown id gets the same 403 for everyone,
// office owners included (design section 7). Every hook has an owner (create
// requires hasOwningUser), so a null owner means an unknown id.
export function webhookOwnerOrOfficeOwner(idParamName = "id"): Guard {
  const guard: Guard = (ctx) => {
    const { identity, params, deps } = ctx;
    const participates =
      identity.scope === "user" ||
      identity.scope === "api" ||
      (actsForAgent(identity) &&
        identityHasCapability(identity, "webhook:read"));
    if (!participates) return FORBIDDEN;
    const id = params[idParamName];
    if (!id) return FORBIDDEN;
    const ownerUserId = deps.webhookOwnerUserId(id);
    if (ownerUserId === null) return FORBIDDEN;
    if (hasOfficeOwnerReach(identity, deps)) return ALLOW;
    return ownerUserId === identity.userId &&
      ownArmInTokenRooms(identity, deps, "webhook", id)
      ? ALLOW
      : FORBIDDEN;
  };
  return named(`webhookOwnerOrOfficeOwner(${idParamName})`, guard);
}

// The rotate route's agent arm (task 37b2876b): the agent that made the hook,
// while its manager still owns it. No office-owner arm: an office owner's
// agent rotates only the hooks it made.
export function webhookMakerAgent(idParamName = "id"): Guard {
  const guard: Guard = ({ identity, params, deps }) => {
    if (identity.scope !== "agent" || !identity.agentId) return FORBIDDEN;
    const id = params[idParamName];
    if (!id) return FORBIDDEN;
    const ownerUserId = deps.webhookOwnerUserId(id);
    return deps.webhookCreatorAgentId(id) === identity.agentId &&
      ownerUserId !== null &&
      ownerUserId === identity.userId
      ? ALLOW
      : FORBIDDEN;
  };
  return named(`webhookMakerAgent(${idParamName})`, guard);
}

// Cronjob mutate/run: the USER who created the cronjob, an office owner, a
// PRIVILEGED agent whose spawning user created it, or the creator's API token.
//
// By default an AGENT carries its spawning user's userId, so a NARROW agent
// inheriting that user's cronjob ownership would be a confused-deputy
// escalation - which is why a normal agent never holds `cron:manage`. A PRIVILEGED agent is granted
// cron:manage deliberately, so here we let it own-match exactly like its user
// would. The privilege signal is the capability itself (keying authz on scope +
// capabilities, never a separate role/flag axis), so a cron-run or normal-agent
// identity - neither of which carries cron:manage - still can't reach the
// owner-match.
//
// An ordinary agent holds cron:own instead, and its arm matches the maker
// agent and that agent's manager, never the user alone (see cronOwnOnly). For
// a room-limited token it also needs the job's room, as every own arm does.
//
// The officeOwner branch is unchanged and still requires scope==="user" + owner,
// so a privileged agent can NEVER get office-wide cron powers - only its own
// jobs. (cron.setPrompt keeps its own officeOwner guard and stays owner-only.)
export function cronjobOwnerOrOfficeOwner(idParamName = "id"): Guard {
  const guard: Guard = (ctx) => {
    const { identity, params, deps } = ctx;
    // An ordinary agent (cron:own, no cron:manage) reaches only the jobs its
    // agent made, and only while they are still its manager's: no office-owner
    // arm and no member-maker arm (task c4233bfd). A room-limited one also
    // needs the job's room.
    if (cronOwnOnly(identity)) {
      const cronjobId = params[idParamName];
      if (!cronjobId) return FORBIDDEN;
      const agentId = reachAgentId(identity);
      const creatorUserId = deps.cronjobCreatorUserId(cronjobId);
      return agentId !== null &&
        deps.cronjobCreatorAgentId(cronjobId) === agentId &&
        creatorUserId !== null &&
        creatorUserId === identity.userId &&
        ownArmInTokenRooms(identity, deps, "cronjob", cronjobId)
        ? ALLOW
        : FORBIDDEN;
    }
    const isUser = identity.scope === "user";
    // The in-guard cap check is the PRIVILEGE SIGNAL, not redundant bookkeeping:
    // do NOT delete it assuming stage-1 `cron:manage` covers it. This guard is
    // contract-tested in isolation (no stage 1), and the check is what tells a
    // privileged agent (granted cron:manage) apart from a narrow one - and from
    // a cron-run, which never holds it. Removing it (or simplifying to a bare
    // `scope === "agent"`) would let any agent own-match cronjobs.
    const isPrivilegedOperator =
      (actsForAgent(identity) || identity.scope === "api") &&
      identityHasCapability(identity, "cron:manage");
    if (!isUser && !isPrivilegedOperator) return FORBIDDEN;
    if (officeOwner(ctx).ok) return ALLOW;
    const cronjobId = params[idParamName];
    if (!cronjobId) return FORBIDDEN;
    const creatorUserId = deps.cronjobCreatorUserId(cronjobId);
    return creatorUserId !== null &&
      creatorUserId === identity.userId &&
      ownArmInTokenRooms(identity, deps, "cronjob", cronjobId)
      ? ALLOW
      : FORBIDDEN;
  };
  return named(`cronjobOwnerOrOfficeOwner(${idParamName})`, guard);
}

// Composite send-message guard. CALLER AUTHORIZATION ONLY:
//   USER     → requiresRoomAccess(:id-as-agent); an absent recipient and a
//              hidden recipient collapse to the same non-leak deny. The sender
//              is derived from the cookie/identity by the handler, never the body.
//   AGENT    → senderMustEqualTokenAgent; cross-room delivery is allowed, so NO
//              room-access check is applied to an agent sender.
//   CRON-RUN → creator-room access, matching the GET /agents projection. A run
//              can message exactly the live agents it can discover. Resolve the
//              live job creator: accessibleRoomIdsForIdentity stays empty for a
//              run, and its board rooms (boardRoomIdsForIdentity) are its job's
//              room only.
//
// NOT in this guard, deliberately: recipient EXISTENCE (for the AGENT branch)
// and pendingPermission OWNERSHIP. Those are send-message SEMANTIC preconditions
// the handler/core op enforces against live orchestrator state - while a
// pendingPermission is set for `:id`, the next message to THAT agent is
// interpreted as an allow/deny, so interpretation must bind to `:id`. They are
// listed on the route contract, not as resourceGuard authorization. Keeping them
// out preserves guard purity (no live-state dependency) while the exported name
// stays `messageSend` to match the spec row.
const messageSendUserGuard = requiresRoomAccess({
  kind: "paramAgentId",
  name: "id",
});
export const messageSend: Guard = (ctx) => {
  switch (ctx.identity.scope) {
    case "user":
      return messageSendUserGuard(ctx);
    case "agent":
      return senderMustEqualTokenAgent(ctx);
    case "cron-run": {
      const cronjobId = ctx.identity.cronjobId;
      const recipientId = ctx.params.id;
      if (!cronjobId || !recipientId) return FORBIDDEN;
      const creatorUserId = ctx.deps.cronjobCreatorUserId(cronjobId);
      if (!creatorUserId || creatorUserId !== ctx.identity.userId)
        return FORBIDDEN;
      const roomId = ctx.deps.roomIdForAgent(recipientId);
      if (!roomId) return FORBIDDEN;
      return ctx.deps.hasRoomAccess(ctx.identity, roomId) ? ALLOW : FORBIDDEN;
    }
    case "api":
      return messageSendUserGuard(ctx);
    // An app messages through POST /api/app/message, which labels it as the
    // app and applies the per-app limits. Here the sender authority is a token
    // agentId, which an app does not have.
    case "app":
      return FORBIDDEN;
  }
};

// Turn abort (agents.abort). A stop is an interruption, so every agent gets the
// reach it has to message and steer, not the operator reach:
//   USER / API → room access to the target, as on every operator route.
//   AGENT      → any agent, privileged or not, as messageSend's agent branch
//                (an absent target is the core's 404). The core applies the
//                steer rate limit and tells the target an agent stopped it.
//   CRON-RUN / APP → deny. The core's stop note names an agent or a member,
//                    never an app.
// agents.kill after the room check: a caller with agent:manage kills any
// agent it reaches; an agent with only agent:spawn kills an agent it spawned.
export const agentKill: Guard = (ctx) => {
  if (identityHasCapability(ctx.identity, "agent:manage")) return ALLOW;
  const target = ctx.params.id;
  return ctx.identity.scope === "agent" &&
    typeof ctx.identity.agentId === "string" &&
    ctx.identity.agentId.length > 0 &&
    typeof target === "string" &&
    ctx.deps.agentSpawnerAgentId(target) === ctx.identity.agentId
    ? ALLOW
    : FORBIDDEN;
};

export const agentAbort: Guard = (ctx) => {
  switch (ctx.identity.scope) {
    case "user":
    case "api":
      return messageSendUserGuard(ctx);
    // Task 9d6ea9e9: an agent stops only agents in its manager's rooms.
    case "agent":
      return and(
        agentTokenSender,
        requiresRoomAccess({ kind: "paramAgentId", name: "id" }),
      )(ctx);
    case "cron-run":
    case "app":
      return FORBIDDEN;
  }
};

// Task DELETE: USER or AGENT only.
//
// A cron run holds task:read + task:write so it can file and complete tasks the
// way its system prompt describes. But `task:write` is one coarse capability
// covering create/update/claim/done/delete, and the surface a run inherited (the
// retired loopback /tasks route) answered DELETE with a 405 wall - so granting a
// run the board would otherwise hand it a delete power it never had, over any
// office-global task. Nothing about an unattended scheduled run wants that.
// USER, AGENT and remote-member API callers keep delete, and an app with a live
// owner agent, which has that agent's reach.
export const taskDelete: Guard = ({ identity }) =>
  identity.scope === "user" ||
  actsForAgent(identity) ||
  identity.scope === "api"
    ? ALLOW
    : FORBIDDEN;

// Scheduled-message OUTBOX guard (agents.listScheduledMessages /
// agents.cancelScheduledMessage). `:id` here is the SENDER whose pending
// scheduled messages are being managed - the deliberate asymmetry with the
// sibling send route, where `:id` is the recipient. Scope-switched like
// messageSend:
//   USER     → room access to the sender agent's room (a member who can reach
//              the agent can inspect/cancel its outbox - same authority shape
//              as cancelling its queued messages). A cancel also needs the
//              sender to fit the caller's pack (AGENT_WRITE_FIT_TABLE).
//   AGENT    → `:id` must equal the token agent: an agent manages ONLY its own
//              outbox. Deliberately NOT room-based - room-mates must not read
//              or cancel each other's pending scheduled messages.
//   API      → the issuing user manages reachable agent outboxes, with the
//              same pack fit on a cancel.
//   CRON-RUN → deny (a run has no outbox).
export const scheduledMessagesOwner: Guard = (ctx) => {
  switch (ctx.identity.scope) {
    case "user":
      return messageSendUserGuard(ctx);
    case "agent":
      return agentParamMustEqualTokenAgent(ctx);
    case "cron-run":
      return FORBIDDEN;
    case "app": // no outbox, and no agent id to bind one to
      return FORBIDDEN;
    case "api":
      return messageSendUserGuard(ctx);
  }
};

// Conversation reset (agents.newConversation): who may clear an agent's session
// and start it fresh.
//   USER     → room access to the target agent (an operator clears agents it
//              can see), unchanged.
//   AGENT    → a PRIVILEGED agent (holds agent:converse - granted so it can
//              drive other agents' sessions the way its user does) clears any
//              agent in an accessible room, exactly as today; an ORDINARY agent
//              (self:affordance only, no agent:converse) may clear ONLY ITSELF.
//              The privilege signal is the CAPABILITY, not scope alone - same
//              shape as cronjobOwnerOrOfficeOwner. It matters here because
//              hasRoomAccess keys on the agent's SPAWNING-USER id, so a bare
//              room check would let any ordinary agent clear every other agent
//              its user owns (a confused-deputy escalation). The self branch
//              binds to the token agentId, so that path is self-only by
//              construction.
//   CRON-RUN → deny (a run has no session to reset).
export const conversationReset: Guard = (ctx) => {
  switch (ctx.identity.scope) {
    case "user":
      return messageSendUserGuard(ctx);
    case "agent":
      return identityHasCapability(ctx.identity, "agent:converse")
        ? messageSendUserGuard(ctx)
        : agentParamMustEqualTokenAgent(ctx);
    case "cron-run":
      return FORBIDDEN;
    // An app has no session of its own; with an owner agent that holds
    // agent:converse it has the room reach of that agent.
    case "app":
      return actsForAgent(ctx.identity) &&
        identityHasCapability(ctx.identity, "agent:converse")
        ? messageSendUserGuard(ctx)
        : FORBIDDEN;
    case "api":
      return messageSendUserGuard(ctx);
  }
};

// Conversation-log READ (agents.logs): who may search and retrieve an agent's
// history.
//   USER     → room access to the target agent, exactly like every other read
//              surface. A member already reads these conversations in the UI.
//   AGENT    → ITSELF, or any agent sitting in a room accessible to its
//              SPAWNING USER. Note that this is broader than "the caller's own
//              room": requiresRoomAccess asks whether the principal can reach
//              the TARGET's room, not whether the two share one, so an agent
//              reaches every room its member can - which is the stated scope.
//   CRON-RUN → deny (a run has no history, and holds no log:read anyway).
// Plus, for a target that has been KILLED: its own member, or an office owner.
//
// WHY THE BARE ROOM CHECK IS CORRECT HERE, when conversationReset above warns
// against exactly that shape: the warning there is about a MUTATION. Clearing
// another agent's session via a room check would be a confused-deputy
// escalation, because hasRoomAccess keys on the agent's SPAWNING-USER id, so
// any ordinary agent could reset every other agent its member owns.
//
// This route is a READ, and "every agent in rooms its member can access" is the
// scope that was chosen for it deliberately - it supersedes an earlier
// self-only design. The spawning-user keying is not an accident being exploited
// here; it is precisely how "its member's rooms" is expressed in this codebase.
// Nothing becomes visible that the member could not already read in the UI.
//
// The SELF branch is checked FIRST and independently, so an agent never loses
// access to its own history because its room's grants changed underneath it.
//
// KILLED AGENTS take a second path (killedAgentLogAccess below), because the
// room path cannot serve them: roomIdForAgent resolves through the LIVE roster,
// so a killed agent - whose logs are all still on disk - denies exactly like an
// unknown id.
const logReadRoomGuard = requiresRoomAccess({
  kind: "paramAgentId",
  name: "id",
});

// Killed-agent log reach. A DIFFERENT rule from the live one,
// not a room check against a stale room: the killed agent's own member - the user
// that spawned it - plus office owners, nobody else. Room grants move after a
// kill and a dead agent's last room is a fact about the past; who spawned it is
// not. Narrower than the live rule too: a room-mate of the killed agent gets
// nothing here unless they share its member.
//
// COMPOSE UNDER A SCOPE SWITCH, like agentManagerMatch: this checks the userId
// match alone, and an AGENT identity carries its spawning user's userId - which
// is what makes "an agent reaches its member's killed agents" work, and what would
// leak the surface to a cron run if this were ever used bare. logSearchAccess
// denies cron-run before reaching it.
const killedAgentLogAccess: Guard = (ctx) => {
  if (officeOwner(ctx).ok) return ALLOW;
  const agentId = ctx.params.id;
  if (!agentId) return FORBIDDEN;
  const managerUserId = ctx.deps.killedAgentManagerUserId(agentId);
  if (managerUserId === null || managerUserId !== ctx.identity.userId)
    return FORBIDDEN;
  // A room-limited token: the killed agent's last room must be one it reaches.
  if (tokenRooms(ctx.identity) === null) return ALLOW;
  const lastRoomId = ctx.deps.killedAgentLastRoomId(agentId);
  return lastRoomId !== null && ctx.deps.hasRoomAccess(ctx.identity, lastRoomId)
    ? ALLOW
    : FORBIDDEN;
};

export const logSearchAccess: Guard = (ctx) => {
  switch (ctx.identity.scope) {
    case "user":
      return logReadRoomGuard(ctx).ok ? ALLOW : killedAgentLogAccess(ctx);
    case "agent":
      return agentParamMustEqualTokenAgent(ctx).ok || logReadRoomGuard(ctx).ok
        ? ALLOW
        : killedAgentLogAccess(ctx);
    case "cron-run":
      return FORBIDDEN;
    // An app without an owner agent reads no conversations: its owning user's
    // id is on the identity, and killedAgentLogAccess own-matches on exactly
    // that. With an owner agent it has the agent's reach without the self
    // branch (an app is not its owner).
    case "app":
      if (!actsForAgent(ctx.identity)) return FORBIDDEN;
      return logReadRoomGuard(ctx).ok ? ALLOW : killedAgentLogAccess(ctx);
    case "api":
      return logReadRoomGuard(ctx).ok ? ALLOW : killedAgentLogAccess(ctx);
  }
};

// Live-agent READ (agents.listSessions and agents.terminal): the same live
// reach as /logs, for every scope that reads conversations. An agent reads
// itself and any agent in a room its member can access (Nil, 2026-09-16: peer
// review and the other bundled skills need a peer's sessions; Nil, 2026-10-20:
// the same for its terminal); humans and their API proxies keep the
// target-room reach. Unlike /logs there is no killed-agent path: a killed
// agent has no current session to list and no terminal to read.
export const liveAgentReadAccess: Guard = (ctx) => {
  switch (ctx.identity.scope) {
    case "user":
    case "api":
      return logReadRoomGuard(ctx);
    case "agent":
      return agentParamMustEqualTokenAgent(ctx).ok || logReadRoomGuard(ctx).ok
        ? ALLOW
        : FORBIDDEN;
    case "cron-run":
      return FORBIDDEN;
    case "app":
      return actsForAgent(ctx.identity) ? logReadRoomGuard(ctx) : FORBIDDEN;
  }
};

// Queued-message cancel (agents.cancelQueued). Two levels of power:
//   - cancel ANY item: a member, an API token, or an app or agent that holds
//     agent:converse, with room access to the target (queueCancelAny). This is
//     the power the route had before sender retract existed.
//   - take back an item the caller SENT: every agent, in any queue, even one
//     it cannot reach (it was allowed to message that agent). The handler
//     enforces the sender match, so queueCancelAccess lets every agent through
//     and the handler asks queueCancelAny which level applies.
// An app never takes the sender branch: it has no agent id of its own, and it
// never holds agent:send-as-self, so the route's capability stops an app whose
// owner is not privileged.
const queueRoomGuard = requiresRoomAccess({ kind: "paramAgentId", name: "id" });
export const queueCancelAny: Guard = (ctx) => {
  if (ctx.identity.scope === "cron-run") return FORBIDDEN;
  if (!identityHasCapability(ctx.identity, "agent:converse")) return FORBIDDEN;
  const identityGate = operationalAuthenticated(ctx);
  return identityGate.ok ? queueRoomGuard(ctx) : identityGate;
};
export const queueCancelAccess: Guard = (ctx) =>
  ctx.identity.scope === "agent" ? ALLOW : queueCancelAny(ctx);

// Typed composition for the route table's compound guards (e.g. agents.move /
// agents.revive need access to BOTH the source and target room). Encoding these
// as combinators rather than free-form strings keeps the route table's authz
// slice machine-checkable: a contract test can reason about `and(g1, g2)` the
// same way it reasons about a leaf guard.

// All must allow (first-deny-wins). The first non-ALLOW outcome is returned
// verbatim, preserving its status/code for the non-leak envelope; if every
// guard allows, ALLOW. An empty composition allows (vacuous truth) - callers
// pass at least one guard in practice.
export function and(...guards: readonly Guard[]): Guard {
  const guard: Guard = (ctx) => {
    for (const g of guards) {
      const outcome = g(ctx);
      if (!outcome.ok) return outcome;
    }
    return ALLOW;
  };
  return composed("and", guards, guard);
}

// Any may allow (first-allow-wins). Returns ALLOW on the first passing guard;
// otherwise the LAST denial verbatim (so a meaningful status/code survives
// rather than a synthesized one). An empty composition denies with FORBIDDEN.
export function or(...guards: readonly Guard[]): Guard {
  const guard: Guard = (ctx) => {
    let lastDeny: AuthzOutcome = FORBIDDEN;
    for (const g of guards) {
      const outcome = g(ctx);
      if (outcome.ok) return ALLOW;
      lastDeny = outcome;
    }
    return lastDeny;
  };
  return composed("or", guards, guard);
}

// agents.setManager (cap agent:manage): an owner's reach (Nil, 2026-10-26).
// Stage 1 keeps ordinary agents out; of the agent sets, only PRIVILEGED holds
// agent:manage. No manager match: a member cannot give an agent away.
export const agentManagerOwner: Guard = ({ identity, deps }) =>
  hasOfficeOwnerReach(identity, deps) ? ALLOW : FORBIDDEN;

// Audit authority: an owner's reach. Separate from officeOwner so existing
// owner-only routes do not acquire agent reach.
export const auditOwner: Guard = ({ identity, deps }) =>
  hasOfficeOwnerReach(identity, deps) ? ALLOW : FORBIDDEN;

// Member UI helpers also serve remote API tokens owned by the member.
export const memberScope: Guard = ({ identity }) =>
  identity.scope === "user" || identity.scope === "api" ? ALLOW : FORBIDDEN;

// The atoms, by export name: a name replaces a factory's id
// (agentFilesUpload), and an alias such as officeEnvReader keeps the name of
// the guard it names.
const atomIds = new Set<string>();
for (const [id, guard] of Object.entries({
  notApp,
  authenticated,
  operationalAuthenticated,
  agentDirectoryReader,
  agentFilesRead,
  agentFilesUpload,
  agentReferenceReader,
  agentTokenSender,
  apiTokenInboxSelf,
  appScope,
  hasOwningUser,
  officeOwner,
  officeOwnerOrOwnersAgent,
  officeEnvOwner,
  ownerProxyMemberCreate,
  userScope,
  selfUser,
  selfUserOrApi,
  userOrApi,
  selfOrEnvOwner,
  officeEnvReader,
  integrationOfficeOwner,
  integrationSelfOrOwner,
  discordSelf,
  integrationOfficeReader,
  officeSettingsOwner,
  memberPinsOwner,
  memberOsUserOwner,
  selfOrOwner,
  proxyMemberPrompt,
  proxyMemberRename,
  agentParamMustEqualTokenAgent,
  senderMustEqualTokenAgent,
  runParamMustEqualTokenRun,
  messageSend,
  agentKill,
  agentAbort,
  taskDelete,
  scheduledMessagesOwner,
  conversationReset,
  logSearchAccess,
  liveAgentReadAccess,
  queueCancelAny,
  queueCancelAccess,
  agentManagerOwner,
  auditOwner,
  memberScope,
})) {
  const had = guardIds.get(guard);
  if (had !== undefined && atomIds.has(had)) continue;
  guardIds.set(guard, id);
  atomIds.add(id);
}

// ----------------------------- stage 1 and the route table's guard helpers

type GuardedAuth = Exclude<RouteAuth, { kind: "public" }>;

// dispatch.ts passesRouteStageOne, for a guarded route and an identity: a
// capability route needs one of its capabilities.
export function frozenStageOne(auth: GuardedAuth, identity: Identity): boolean {
  if (auth.kind === "authenticated") return true;
  const required =
    typeof auth.requiredCapability === "string"
      ? [auth.requiredCapability]
      : auth.requiredCapability;
  return required.some((cap) => identityHasCapability(identity, cap));
}

// dispatch.ts authorize() and the executor's "authenticated" branch: stage 1,
// then the guard of the route's guard id.
export function frozenAuthorize(
  auth: GuardedAuth,
  ctx: GuardContext,
): AuthzOutcome {
  if (!frozenStageOne(auth, ctx.identity)) return FORBIDDEN;
  return FROZEN_GUARDS[auth.guard](ctx);
}

// routes/table.ts, as of d07d936a0.
const roomParam = (name: string): Guard =>
  requiresRoomAccess({ kind: "paramRoomId", name });
const agentParam = (name: string): Guard => {
  const roomAccess = requiresRoomAccess({ kind: "paramAgentId", name });
  return named(`agentParam(${name})`, (ctx) => {
    const identityGate = operationalAuthenticated(ctx);
    return identityGate.ok ? roomAccess(ctx) : identityGate;
  });
};
const bodyRoom = (name: string): Guard =>
  requiresRoomAccess({ kind: "bodyRoomId", name });

// The guard each guard id named on d07d936a0. guardId() of each value is its
// key (route-guard.test.ts).
export const FROZEN_GUARDS: Readonly<Record<GuardId, Guard>> = {
  agentAbort: agentAbort,
  agentDirectoryReader: agentDirectoryReader,
  agentManagerOwner: agentManagerOwner,
  "agentParam(id)": agentParam("id"),
  agentParamMustEqualTokenAgent: agentParamMustEqualTokenAgent,
  agentReferenceReader: agentReferenceReader,
  agentTokenSender: agentTokenSender,
  "and(agentDirectoryReader,requiresRoomAccess(paramAgentId:id))": and(
    agentDirectoryReader,
    requiresRoomAccess({ kind: "paramAgentId", name: "id" }),
  ),
  "and(agentParam(id),agentKill)": and(agentParam("id"), agentKill),
  "and(agentParam(id),requiresRoomAccess(bodyRoomId:targetRoomId))": and(
    agentParam("id"),
    bodyRoom("targetRoomId"),
  ),
  "and(authenticated,agentFilesRead)": and(authenticated, agentFilesRead),
  "and(authenticated,agentFilesUpload)": and(authenticated, agentFilesUpload),
  "and(notApp,agentParam(id))": and(notApp, agentParam("id")),
  "and(notApp,conversationReset)": and(notApp, conversationReset),
  "and(notApp,cronjobOwnerOrOfficeOwner(id))": and(
    notApp,
    cronjobOwnerOrOfficeOwner("id"),
  ),
  "and(notApp,operationalAuthenticated)": and(notApp, operationalAuthenticated),
  "and(operationalAuthenticated,hasOwningUser)": and(
    operationalAuthenticated,
    hasOwningUser,
  ),
  "and(or(userScope,webhookMakerAgent(id)),webhookOwnerOrOfficeOwner(id))": and(
    or(userScope, webhookMakerAgent("id")),
    webhookOwnerOrOfficeOwner("id"),
  ),
  "and(userScope,or(officeOwner,agentManagerMatch(id)))": and(
    userScope,
    or(officeOwner, agentManagerMatch("id")),
  ),
  "and(userScope,webhookOwnerOrOfficeOwner(id))": and(
    userScope,
    webhookOwnerOrOfficeOwner("id"),
  ),
  apiTokenInboxSelf: apiTokenInboxSelf,
  "appOwnerOrOfficeOwner(name)": appOwnerOrOfficeOwner("name"),
  appScope: appScope,
  auditOwner: auditOwner,
  authenticated: authenticated,
  conversationReset: conversationReset,
  "cronjobOwnerOrOfficeOwner(id)": cronjobOwnerOrOfficeOwner("id"),
  discordSelf: discordSelf,
  integrationOfficeOwner: integrationOfficeOwner,
  integrationOfficeReader: integrationOfficeReader,
  integrationSelfOrOwner: integrationSelfOrOwner,
  liveAgentReadAccess: liveAgentReadAccess,
  logSearchAccess: logSearchAccess,
  memberOsUserOwner: memberOsUserOwner,
  memberPinsOwner: memberPinsOwner,
  memberScope: memberScope,
  "memberSessionsReader(username)": memberSessionsReader("username"),
  "memberSharesRoom(username)": memberSharesRoom("username"),
  messageSend: messageSend,
  officeEnvOwner: officeEnvOwner,
  officeOwner: officeOwner,
  officeOwnerOrOwnersAgent: officeOwnerOrOwnersAgent,
  officeSettingsOwner: officeSettingsOwner,
  operationalAuthenticated: operationalAuthenticated,
  "or(officeOwner,ownerProxyMemberCreate)": or(
    officeOwner,
    ownerProxyMemberCreate,
  ),
  "or(selfOrOwner,proxyMemberPrompt)": or(selfOrOwner, proxyMemberPrompt),
  "or(selfOrOwner,proxyMemberRename)": or(selfOrOwner, proxyMemberRename),
  queueCancelAccess: queueCancelAccess,
  "requiresRoomAccess(bodyRoomId:roomId)": bodyRoom("roomId"),
  "requiresRoomAccess(paramRoomId:roomId)": roomParam("roomId"),
  runParamMustEqualTokenRun: runParamMustEqualTokenRun,
  scheduledMessagesOwner: scheduledMessagesOwner,
  selfOrEnvOwner: selfOrEnvOwner,
  selfOrOwner: selfOrOwner,
  selfUserOrApi: selfUserOrApi,
  taskDelete: taskDelete,
  userOrApi: userOrApi,
  userScope: userScope,
  "webhookOwnerOrOfficeOwner(id)": webhookOwnerOrOfficeOwner("id"),
};
