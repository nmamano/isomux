// Identity & capabilities - the stable type / capability / auth-helper surface
// for contract enforcement. See internal-docs/generic-runtime-refactor.md →
// "Identities and capabilities".
//
// This module is a LEAF: it imports only shared types and the standard library.
// It does NOT import auth-middleware, the managers, or the token store
// (server/identity/tokens.ts imports FROM here, never the reverse), so the
// capability/type surface stays free of cycles and side effects.
//
import type { UserRole } from "../../shared/types.ts";
import type { ApiTokenLimits } from "../../shared/api-token-limits.ts";
import type { AgentAccess } from "../../shared/agent-access.ts";
import type { MemberPack } from "../../shared/pack-fit.ts";

// A token (or cookie) resolves to one of four identity scopes. Scope is
// orthogonal to role: a USER identity additionally carries owner/member, which
// guards consult; AGENT, CRON-RUN and APP identities are non-user and never
// gate on role (see Identity.role).
//
// APP is the odd one out and deliberately so: it is the scope of a registered
// app's own server process (server/app-tokens.ts), which is agent-AUTHORED code
// running unattended. It acts with its owner agent's reach (ownerAgentId) but is
// never that agent, so every write records the app. Adding it here rather than
// off to one side is what makes every `switch (identity.scope)` in the guard
// catalog fail to compile until it has decided about apps.
export type TokenScope = "user" | "agent" | "cron-run" | "app" | "api";

// The capability lattice. A capability gates a class of operations; the route
// table's `requiredCapability` is checked against the identity's set before any
// handler runs. The set grows additively (capability-lattice expansion is a
// follow-up); do not repurpose an existing capability's meaning.
export type Capability =
  | "audit:read"
  // USER (browser) capabilities - held by any human identity (owner or member),
  // narrowed further by resource guards (officeOwner, selfOrOwner, …).
  | "office:read"
  | "agent:manage"
  | "agent:converse"
  // Spawn an agent, and kill an agent this agent spawned. Held by the AGENT
  // baseline (so the PRIVILEGED set too); USER and API spawn through
  // agent:manage. Never passed to an app (capability-app-never in
  // server/policy/rules/capability.cedar).
  | "agent:spawn"
  // Grant/revoke an agent's `privileged` flag. USER-only and deliberately
  // ABSENT from both AGENT and the privileged-agent set, so it is the stage-1
  // half of the double-gate on agents.setPrivileged: no agent - privileged or
  // not - can ever flip the flag (stage 2 additionally requires scope==="user").
  | "agent:privilege"
  | "room:manage"
  | "view:manage"
  | "user:self"
  | "user:env"
  // Change the variables, secrets and MCP servers, with their notes, and read
  // their lists, names and Test results: never a value. Held by USER, API and
  // the PRIVILEGED agent set (Nil, 2026-10-14); absent from the AGENT baseline,
  // RUN and APP. The value reads stay with user:env and secret:show, which no
  // agent set holds. Its guards give each caller its user's reach: the user's
  // own items, and the office's and every member's when the user is an owner.
  | "integration:manage"
  | "user:admin"
  // users.create through an office owner's proxy: a privileged agent or an API
  // token. Held by the PRIVILEGED agent and API sets only. A human creates
  // members through user:admin. The route guard limits a proxy to a member
  // (room grants allowed), and only while its user is an office owner.
  | "user:create"
  | "user:prompt"
  // users.update through a privileged agent: its manager's name, or any
  // member's while the manager is an office owner. Held by the PRIVILEGED agent
  // set only (so also by an app with a live privileged owner agent). The
  // handler lets any caller that is not a human send only the name.
  | "user:rename"
  // Read and replace any member's sidebar Pinned list (users.readPinned,
  // users.setPinned; task 35596be5), so an owner can set up a member's
  // sidebar before they sign in. Held by USER, API and the PRIVILEGED agent
  // set; its guard admits only an office owner's reach. A member edits their
  // own list through view.setPinned.
  | "user:pins"
  | "office:admin"
  // Read and change the office prompt, the office name, the member usage cap
  // switch and the members' share of the weekly limit, and read the cap's
  // status (office.getSettings, office.setSettings and
  // office.getMemberUsageStatus). Held by USER, API and the PRIVILEGED agent set (Nil,
  // 2026-10-14); absent from the AGENT baseline, RUN and APP. Its guard admits
  // an owner, or a token or agent whose user is an office owner. office:admin
  // keeps the other owner routes (access, update, storage).
  | "office:settings"
  // Lock the office and start an owner export from inside it (task cdd7883d).
  // Held by USER and the AGENT baseline (so the PRIVILEGED set too); absent
  // from API, RUN and APP. Its guard admits an owner, or an agent whose
  // manager is an office owner. The export's download stays office:admin.
  | "office:rescue"
  // Download the computer companion and the browser extension, and read, pair,
  // reload and unpair the caller's user's own computers and browsers (task
  // 1901f7af): an agent reaches its manager's. Held by USER and the AGENT
  // baseline (so the PRIVILEGED set too); absent from API, RUN and APP.
  | "device:manage"
  | "invite:manage"
  // Show a saved secret's value: the member's own, or an office one for an
  // owner. Held by USER and API only; no agent, run or app set holds it, so
  // the value never reaches an agent token (Nil, 2026-10-13).
  | "secret:show"
  | "session:manage"
  | "cron:read"
  | "cron:manage"
  // Read, change, delete and run only the schedules this agent made, within
  // its own mode and folder (server/cron-agent-limits.ts). The AGENT baseline;
  // cron:manage, where held, is the wider right and wins.
  | "cron:own"
  | "editor:use"
  | "file:upload"
  | "terminal:use"
  // Shared by USER and AGENT - the global task board.
  | "task:read"
  | "task:write"
  // Shared by USER and AGENT - isomux-memory (durable shared facts).
  | "memory:read"
  | "memory:write"
  // The pager. pager:raise is held by AGENT and APP: a page's source and
  // target come from the raising token, so a human or an API token has nothing
  // to raise as. An app also resolves its own pages with it. Reading, acking
  // and resolving follow room access for humans and agents alike, the same as
  // the task board, and an app page is also open to the app owner and office
  // owners.
  | "pager:raise"
  | "pager:read"
  | "pager:write"
  // Shared by USER and AGENT - the app registry. BASELINE for an ordinary
  // agent, not a privileged extra: an agent registering the app it just built
  // is the entire feature. Object-level scoping (your own apps; an office owner
  // sees all) is the appOwnerOrOfficeOwner guard's job, not the capability's.
  | "app:read"
  | "app:write"
  // APP-identity only: a registered app messaging the agent that built it. Deliberately absent from USER and
  // AGENT - a human has the chat box and an agent has agents.sendMessage, so
  // granting it anywhere else would only widen what a stolen token reaches.
  | "app:message"
  // APP-identity only, like app:message: a registered app opens asks in the
  // name of its message target agent (POST /api/app/asks). An agent manages
  // its own asks with self:affordance.
  | "app:ask"
  // Shared by USER, AGENT and API - the webhook registry. Like app:read and
  // app:write, a BASELINE agent capability; the webhookOwnerOrOfficeOwner
  // guard scopes it to the caller's own hooks. CRON-RUN and APP do not hold
  // it: a run has nobody to hand a hook URL to.
  | "webhook:read"
  | "webhook:write"
  // The 1:1 chats between members: humans and their proxies only. Held by
  // USER, API and the PRIVILEGED agent set; deliberately absent from the AGENT
  // baseline, RUN and APP sets, so an ordinary agent, a cron run or an app can
  // neither read nor write them (Nil, 2026-09-05).
  | "chat:members"
  // The room chats (task 5b055cf3): people and agents are native users. Held by
  // USER, API and the AGENT baseline (so every agent stop); the room chat
  // handlers narrow an agent that is not privileged to its live room. Absent
  // from RUN and never inherited by an APP: neither has a room or an author
  // shape.
  | "chat:room"
  // Shared by USER and AGENT - reading conversation logs (history search and
  // session retrieval, GET /api/agents/:id/logs). DELIBERATELY NOT office:read:
  // an ordinary agent token does not carry office:read, and widening that
  // capability to reach this route would drag every other office:read surface
  // along with it. Its own capability is what keeps the widening surgical.
  | "log:read"
  // Voice through a provider (voice.status, voice.transcribe, voice.speak): each
  // call spends the caller's user's voice key (server/voice-key.ts). Held by
  // USER, API and the AGENT baseline (so the PRIVILEGED set too). An app with
  // a live owner agent inherits it (appCapabilities); that guards nothing the
  // owner lacks, since the agent's own env already holds the key. RUN and
  // plain APP do not hold it.
  | "voice:use"
  // Non-user sender/affordance capabilities. Deliberately absent from USER
  // scope: a human is not an agent or cron run and has no own-chat.
  | "agent:send-as-self"
  // CRON-RUN only: send a message attributed to the live scheduled job. Kept
  // distinct from agent:send-as-self because a run is never an agent.
  | "agent:send-as-cron"
  // Durable personal API-token scope. Separate discovery and send capabilities
  // keep the credential from inheriting any broader browser surface.
  | "api:discover-agents"
  | "api:send-message"
  | "agent:send-to-api-token"
  | "api:drain-inbox"
  | "self:affordance";

// A resolved caller identity. Produced from a cookie session
// (identityFromSession) or a bearer token (resolveToken in ./tokens.ts).
export interface Identity {
  scope: TokenScope;
  // The owning/acting user. For USER scope this is the human; for AGENT scope
  // the spawning user (drives token-derived attribution); for CRON-RUN scope
  // the cronjob's creator (may be null for an unowned job); for APP scope the
  // user the app belongs to.
  //
  // On APP scope this field is TRUTHFUL: the app owner, who is also the owner
  // agent's manager whenever ownerAgentId is set. Room access keys on it, so an
  // app with an owner reaches that agent's rooms; without one, every guard
  // that owner-matches on userId refuses the app first.
  userId: string | null;
  // Present only on the corresponding scope.
  agentId?: string;
  cronjobId?: string;
  runId?: string;
  // APP scope: the registered app's name (unique, and fixed for its whole life).
  appName?: string;
  // APP scope: the live owner agent whose reach the app has, read on each
  // request (appIdentityFromToken). Absent when the owner is gone, so the app
  // has only the app's own set. A REACH fact only: no attribution path reads it,
  // and agentId stays unset, so no guard can mistake the app for its owner.
  ownerAgentId?: string;
  // APP scope: the live owner agent's slider stop and token limits, present
  // only while that agent sits below Standard. They cut what the app inherits
  // from the agent (its routes and its pack-rule sender), never the app's own
  // routes. Kept apart from apiTokenLimits, which is the member pack's.
  ownerAgent?: { access: AgentAccess; limits: ApiTokenLimits };
  // API scope: stable token id for idempotency and a server-stored display name
  // used in sender attribution. Neither comes from the request body.
  apiTokenId?: string;
  apiTokenName?: string;
  // API scope: the token's limits. AGENT scope below standard: the agent's
  // pack (no area at all at chat), so the executor's limits check covers it
  // too. Any scope of a member with a permission pack: cut to the pack's
  // areas (server/identity/member-pack.ts). Absent = full access.
  apiTokenLimits?: ApiTokenLimits;
  // Any scope whose userId is a member with a permission pack: the pack and
  // the member's rooms, read live with the user record.
  memberPack?: { pack: MemberPack; rooms: readonly string[] };
  // AGENT scope: the access slider stop the token was minted with.
  agentAccess?: AgentAccess;
  // Role is authoritative for USER scope. API scope also carries the issuing
  // user's truthful, live role, although no API guard currently consults it.
  // For AGENT, CRON-RUN, and APP scope it is an inert least-privilege filler
  // ("member"). Authorization for those identities MUST key on scope +
  // capabilities + resource guards, never on
  // role - a role-only guard must never authorize an agent/run identity.
  role: UserRole;
  capabilities: readonly Capability[];
}

// The capability set of each holder class is server/policy/capabilities.ts
// (capability.hold, rules/capability.cedar).

// An agent, or an app acting with its live owner agent's reach (ownerAgentId,
// set by appIdentityFromToken only while that agent is live and shares the app
// owner as manager). EVERY reach check that admits agents goes through this, so
// an app with an owner gets the agent's reach and an app without one gets none
// of it. Self-bound checks never use it: they compare identity.agentId, which an
// app does not carry, so an app is never its owner agent.
export function actsForAgent(identity: Identity): boolean {
  if (identity.scope === "agent") return true;
  return (
    identity.scope === "app" &&
    typeof identity.ownerAgentId === "string" &&
    identity.ownerAgentId.length > 0
  );
}

// The rooms a room-limited API token may reach, or null when the identity has
// no room limit. A room-limited token reaches a room only while its member can
// access it too, and has no office-owner reach.
export function tokenRooms(identity: Identity): ReadonlySet<string> | null {
  const rooms = identity.apiTokenLimits?.rooms;
  return rooms ? new Set(rooms) : null;
}

// Whether the identity's room limit, if any, includes this room. It does not
// check the member's own access.
export function withinTokenRooms(identity: Identity, roomId: string): boolean {
  return identity.apiTokenLimits?.rooms?.includes(roomId) ?? true;
}

// The given rooms without those outside the identity's room limit: the one
// intersection for every room set a room-limited token is given.
export function limitToTokenRooms(
  identity: Identity,
  roomIds: Set<string>,
): Set<string> {
  if (tokenRooms(identity) === null) return roomIds;
  return new Set(
    [...roomIds].filter((roomId) => withinTokenRooms(identity, roomId)),
  );
}

// An ordinary agent, or an app of one: it holds cron:own but not cron:manage,
// so it reaches only the schedules its agent made.
export function cronOwnOnly(identity: Identity): boolean {
  return (
    actsForAgent(identity) &&
    identityHasCapability(identity, "cron:own") &&
    !identityHasCapability(identity, "cron:manage")
  );
}

// The agent whose live reach the caller has: the agent itself, or an app's
// owner agent. For REACH questions only (is that agent privileged); never for
// attribution.
export function reachAgentId(identity: Identity): string | null {
  if (identity.scope === "agent") return identity.agentId || null;
  return actsForAgent(identity) ? identity.ownerAgentId! : null;
}

export function identityHasCapability(
  identity: Identity,
  cap: Capability,
): boolean {
  return identity.capabilities.includes(cap);
}

// Minimal shape needed to mint a USER identity from a validated cookie session.
// Kept narrow (not the full SessionLookup) so this module stays decoupled from
// server/auth.ts.
export interface UserSessionIdentity {
  userId: string;
  role: UserRole;
}

// Parse `Authorization: Bearer <token>`. Case-insensitive scheme, trimmed
// token, single scheme only. Returns null for missing / empty / non-bearer /
// scheme-only headers. Never logs the raw value.
export function readBearerToken(req: Request): string | null {
  const header = req.headers.get("authorization");
  if (!header) return null;
  const match = /^bearer[ \t]+(.+)$/i.exec(header.trim());
  if (!match) return null;
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}
