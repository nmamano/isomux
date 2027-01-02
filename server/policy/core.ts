// The policy core (internal-docs/policy-core-design.md): one pure decision
// per (principal, action, resource, context). The loader (facts.ts) builds
// the request from live state; decide() reads only its argument.
//
// The Cedar rules (rules/*.cedar, cedar.ts) decide. A facts-invalid deny or
// an engine failure is a deny with its own code, recorded
// (policy-events.ts), logged once per key, and fails the test it happens in.

import type { ApiTokenArea } from "../../shared/api-token-limits.ts";
import type { AgentSenderTrust } from "../../shared/identity.ts";
import {
  cedarDecide,
  cedarLoadCount,
  cedarLoaded,
  cedarLoadTried,
  loadCedarPolicies,
  type CedarAnswer,
} from "./cedar.ts";
import { recordPolicyEvent } from "./policy-events.ts";

// 0 none, 1 read, 2 write.
export type Level = 0 | 1 | 2;
export type Levels = Record<ApiTokenArea, Level>;

// route.call and route.area: the identity's token limits.
export interface CallerFacts {
  // The identity has token limits at all (absent = full access).
  limited: boolean;
  // The limits have an areas axis (absent = every area).
  hasAreas: boolean;
  // The level per area; 0 for an area the limits leave out.
  lv: Levels;
  repliesOnly: boolean;
}

// The route's tokenArea (server/routes/table.ts).
export interface RouteFacts {
  // The route declares a tokenArea.
  declared: boolean;
  // tokenArea "always".
  always: boolean;
  // The area of an object tokenArea, else "".
  area: ApiTokenArea | "";
  // Its level (1 read, 2 write), else 0.
  level: Level;
  // tokenArea.reply.
  reply: boolean;
}

// agent.fit, agent.write, agent.message and label.text.plain: the sender side
// of the pack rule (shared/pack-fit.ts PackSender).
export interface SenderFacts {
  // packSenderOf / agentPackSender gave a sender (a pack that counts).
  counts: boolean;
  isAgent: boolean;
  // An app that writes as its owner agent (isAgent is true too).
  isApp: boolean;
  // The manager or member behind the sender has a permission pack that counts.
  memberPackCounts: boolean;
  lv: Levels;
  // No rooms limit.
  allRooms: boolean;
  rooms: string[];
  // Index of the ceiling stop in AGENT_ACCESS_STOPS.
  ceilingRank: number;
  // An API token with repliesOnly (label.text.plain only).
  repliesOnlyToken: boolean;
}

// The agent written to (shared/pack-fit.ts FitTarget).
export interface TargetFacts {
  // false: no live agent with this id (the route's own checks answer it).
  known: boolean;
  stopRank: number;
  hasPack: boolean;
  hasFolder: boolean;
  lv: Levels;
  room: string;
  managerAllRooms: boolean;
  managerRooms: string[];
}

export interface FitContext {
  // The sender writes to itself.
  self: boolean;
  // The route (or the enqueue) passes a reply.
  reply: boolean;
  // The target wrote to the sender first.
  heardFrom: boolean;
}
// agent.message: a send, or taking back a waiting one.
export interface MessageContext extends FitContext {
  // The member behind the sender reaches the target's room now.
  roomReached: boolean;
}

// agent.place: the agent's manager and the stop the agent would sit at.
export interface ManagerFacts {
  // A member whose pack sets an agent ceiling.
  hasCeiling: boolean;
  ceilingRank: number;
}
export interface PlacementFacts {
  stopRank: number;
}

// label.agent.*: the sending agent, and the receiver.
export interface AgentSenderFacts {
  // The sender has a live token (false: killed, or gone before its
  // scheduled message fired).
  live: boolean;
  // Of a killed sender, the stop it had when it was killed.
  stopRank: number;
  privileged: boolean;
  // The token's manager user id, "" for none.
  manager: string;
}
export interface ReceiverFacts {
  // The receiver's manager user id, "" for none or an unknown receiver.
  manager: string;
}

// label.shared.plain and label.run.plain: the identity that writes text for
// agents to read (rules/text.cedar).
export interface WriterFacts {
  // Identity scope: "user", "api", "agent", "cron-run" or "app".
  scope: string;
  // An API token with repliesOnly.
  repliesOnly: boolean;
  // The agent's stop (agentAccess, Standard when absent); the rules read it
  // only for scope "agent".
  stopRank: number;
  // packSenderOf gave a sender (a pack that counts).
  packCounts: boolean;
}

// route.guard (row 2, server/policy/route-guard.ts): the identity that calls
// a route. "" for an id it does not carry.
export interface GuardCallerFacts {
  // Identity scope: "user", "api", "agent", "cron-run" or "app".
  scope: string;
  // "owner" or "member".
  role: string;
  userId: string;
  agentId: string;
  cronjobId: string;
  runId: string;
  apiTokenId: string;
  appName: string;
  // index.ts actsForAgent: an agent, or an app with a live owner agent.
  actsForAgent: boolean;
  // apiTokenLimits is set (a token's limits or a member's pack).
  hasTokenLimits: boolean;
  // index.ts tokenRooms is not null.
  roomLimited: boolean;
  caps: string[];
  // index.ts reachAgentId: the agent, or an app's owner agent.
  reachAgentId: string;
}

// The route: its guard id, its stage 1 and the capabilities stage 1 needs
// (any of them).
export interface GuardRouteFacts {
  guard: string;
  stage1: "capability" | "authenticated";
  required: string[];
}

// Raw lookups and params. The first four are loaded for every request; the
// rest only for a guard whose row in route-guard.ts GUARD_FACTS names them,
// and are "" or false otherwise. A lookup that answers null is "".
export interface GuardContextFacts {
  // The caller's userId names a live office owner (isOfficeOwnerUserId).
  ownerUser: boolean;
  // userIdForUsername(params.username).
  paramUserId: string;
  paramId: string;
  paramRunId: string;
  // Lookups on params.id (params.name for the app), and on the run's job.
  agentManagerUserId: string;
  agentSpawnerAgentId: string;
  killedManagerUserId: string;
  appOwnerUserId: string;
  webhookOwnerUserId: string;
  webhookMakerAgentId: string;
  cronjobCreatorUserId: string;
  cronjobMakerAgentId: string;
  // cronjobCreatorUserId of the caller's own cronjobId (a cron run).
  runJobCreatorUserId: string;
  // roomIdForAgent(params.id) is not null.
  agentLive: boolean;
  // killedAgentLastRoomId(params.id) is not null, and that room exists.
  killedRoomKnown: boolean;
  killedRoomExists: boolean;
  // body.senderAgentId is present; its value when a string, else "".
  bodySenderSet: boolean;
  bodySenderAgentId: string;
  // body.role when a string, else "".
  bodyRole: string;
  // The room answers (rows 9 and 10, which move last): hasRoomAccess on the
  // room the TS resolves (guards.ts resolveRoomId), false when none. The
  // app, webhook and cronjob ones only for a room-limited identity, as the
  // TS asks; false for any other.
  agentRoomAccess: boolean;
  paramRoomAccess: boolean;
  bodyRoomAccess: boolean;
  bodyTargetRoomAccess: boolean;
  killedRoomAccess: boolean;
  appRoomAccess: boolean;
  webhookRoomAccess: boolean;
  cronjobRoomAccess: boolean;
  // A live ordinary room of the params.username member that the caller
  // reaches (guards.ts sharesRoomWithMember, its room arm).
  sharesMemberRoom: boolean;
  // cronRunVisibleTo(caller, params.id).
  cronRunVisible: boolean;
}

// reach.call and prompt.answer (row 6, server/policy/reach.ts): the member
// whose OS user a request acts for (identity/member-reach.ts reachActor).
export interface ReachActorFacts {
  // memberIsolated of the actor's member; for an unresolved actor, of the
  // identity's userId.
  isolated: boolean;
  // The identity names an agent that is gone (or in no live room).
  unresolved: boolean;
  // The actor's member, "" when unresolved or none.
  member: string;
  // identity.userId, "" for none.
  userId: string;
}

// The route's row of REACH_TABLE: its kind ("none" for a route with no
// row), the open body keys of an agentFields row, and whether the route is
// agents.revive.
export interface ReachRouteFacts {
  rule: string;
  open: string[];
  revive: boolean;
}

// Raw lookups for an isolated, resolved actor on a row that reads them;
// "", false or [] otherwise.
export interface ReachContextFacts {
  // roomIdForAgent(the row's agent param) is not null.
  agentLive: boolean;
  // agentManagerUserId of that agent (read only when live).
  agentManager: string;
  // sameMemberOsUser(agentManager, member) (read only when the manager is
  // set and is not the member).
  agentSameOsUser: boolean;
  // The keys of an object body, sorted (agentFields and roomCwd rows).
  bodyKeys: string[];
  // killedAgentManagerUserId(params.id) (agents.revive only).
  killedManager: string;
  // prompt.answer only: the text comes through MCP, or is marked as data
  // (label.text.plain denied: a replies-only token, a pack misfit).
  viaMcp: boolean;
  textIsData: boolean;
}

// record.* (row 8, server/policy/records.ts): the identity that changes a
// stored record inside a handler, or reads a member's message log. "" for an
// id it does not carry.
export interface RecordActorFacts {
  // Identity scope: "user", "api", "agent", "cron-run" or "app".
  scope: string;
  // identity.userId, "" for none.
  userId: string;
  // identity.agentId, "" for none.
  agentId: string;
  // index.ts reachAgentId: the agent, or an app's owner agent; "" for none.
  reachAgentId: string;
  // The agent's stop (agentAccess), or an app's owner agent's below
  // Standard (ownerAgent); Standard when absent. The rules read it only for
  // scope "agent" and "app".
  stopRank: number;
  // isPrivilegedAgent(identity): false for every scope but "agent".
  privileged: boolean;
  // record.chat.delete only, for an identity that is not room-bound:
  // hasOfficeOwnerReach. false otherwise (not looked up).
  officeOwner: boolean;
}

// The stored record the handler changes or reads. "" for an id it does not
// carry, and for every field an action does not read.
export interface RecordFacts {
  // A chat post's or a DM message's userId, or the member of a message log.
  userId: string;
  // A room chat post's agentId.
  agentId: string;
  // A task's createdByAgentId.
  createdByAgentId: string;
}

export const RECORD_ACTIONS = [
  "record.task.change",
  "record.chat.edit",
  "record.chat.delete",
  "record.chat.markRead",
  "record.dm.change",
  "record.messages.read",
] as const;
export type RecordAction = (typeof RECORD_ACTIONS)[number];

// call.* (row 8, server/policy/calls.ts): a handler's decision on who sends
// a request, with what in it. "" for an id the identity does not carry.
export interface CallActorFacts {
  // Identity scope: "user", "api", "agent", "cron-run" or "app".
  scope: string;
  // identity.role: "owner" or "member".
  role: string;
  // identity.agentId, "" for none.
  agentId: string;
}

// What the request asks for. "" and false for what an action does not read.
export interface CallTargetFacts {
  // call.accountScope: the provider account scope, "personal" or "office".
  accountScope: string;
  // call.userFields: the body has a key other than "name".
  otherKeys: boolean;
}

export const CALL_ACTIONS = [
  "call.accountScope",
  "call.appContext",
  "call.userFields",
  "call.killedRoster",
  "call.thumbnailPath",
] as const;
export type CallAction = (typeof CALL_ACTIONS)[number];

// secret.* (row 13, server/policy/secrets.ts): which connection swaps which
// secret, and which app reads which vault secret as a raw value.
// secret.swap: a proxy connection. member: it comes from a member OS user;
// userIds: the members tied to that uid (empty for a connection that is not
// a member's).
export interface SecretClientFacts {
  member: boolean;
  userIds: string[];
}

// secret.appRead: an app. appKey: grantKey(name, createdAt) of the app;
// appOwner: its owner's userId, "" for none.
export interface SecretAppFacts {
  appKey: string;
  appOwner: string;
}

// The secret. scope: "office" or "user"; secretUser: the member of a member
// secret, "" for an office secret; grants: grantKey of each app its grant
// list names (secret.appRead only, empty on secret.swap).
export interface SecretFacts {
  scope: string;
  secretUser: string;
  grants: string[];
}

// folder.* (row 14, server/policy/folders.ts): the folder rules of the
// folder and web stops. The loader does the path geometry
// (server/folder-geometry.ts); Cedar reads only its answers. Each action
// reads only its own facts; the others are false or empty.
// folder.overlap: isAgent (an agent, not a schedule or an app) and
// belowStandard (that agent's stop). folder.keep: roomFolderOnly (its
// manager is a member with a pack) and roomHasFolder (its room has one).
export interface FolderActorFacts {
  isAgent: boolean;
  belowStandard: boolean;
  roomFolderOnly: boolean;
  roomHasFolder: boolean;
}

// The folder. folder.keep reads every field but insideState; folder.overlap
// reads overlappers; folder.state reads insideState. overlappers: one class
// per other agent whose folder overlaps it ("below", "room", "same" joined
// sorted with "+", "" for none).
export interface FolderPlaceFacts {
  isHome: boolean;
  insideState: boolean;
  overlapsState: boolean;
  overlapsProviderHome: boolean;
  isRoomFolder: boolean;
  overlappers: string[];
  overlapsSchedule: boolean;
  overlapsApp: boolean;
}

export const FOLDER_ACTIONS = [
  "folder.keep",
  "folder.overlap",
  "folder.state",
] as const;
export type FolderAction = (typeof FOLDER_ACTIONS)[number];

// folder.moveShare and folder.roomChange (row 14, server/policy/folders.ts):
// the sharers of a room's folder (roomFolderSharers). folder.moveShare reads
// selfSharer, selfFolderStop and otherSharers (one class per other sharer:
// "" or "folder", at the folder or web stop); folder.roomChange reads
// changes, shared (2 or more sharers) and sharers (one class per sharer
// from "folder" and "pack", its manager is a member with a pack, joined
// sorted with "+"). The principal carries nothing.
export interface RoomShareFacts {
  selfSharer: boolean;
  selfFolderStop: boolean;
  otherSharers: string[];
  changes: boolean;
  shared: boolean;
  sharers: string[];
}

// folder.packSet (row 14): a member with a pack sets an agent's folder only
// to the folder it already has (spawn: the room's). setsFolder: the request
// sets one; sameFolder: it is that folder (sameAgentFolder).
export interface PackActorFacts {
  memberPack: boolean;
}
export interface PackFolderFacts {
  setsFolder: boolean;
  sameFolder: boolean;
}

// schedule.limit and schedule.maker (row 14, server/policy/schedules.ts):
// the limits on a schedule an ordinary agent made. The reaches are
// cron-agent-limits.ts agentReach and jobReach (0 asks, 1 reads, 2 writes
// in its folder, 3 full). schedule.limit reads all but roomGiven and
// sameRoom; schedule.maker reads belowStandard, roomGiven and sameRoom.
export interface ScheduleMakerFacts {
  belowStandard: boolean;
  agentReach: number;
}
export interface ScheduleJobFacts {
  runsInFolder: boolean;
  isCommand: boolean;
  jobReach: number;
  sameHost: boolean;
  folderInside: boolean;
  roomGiven: boolean;
  sameRoom: boolean;
}

export const SHARE_ACTIONS = ["folder.moveShare", "folder.roomChange"] as const;
export type ShareAction = (typeof SHARE_ACTIONS)[number];
export const SCHEDULE_ACTIONS = ["schedule.limit", "schedule.maker"] as const;
export type ScheduleAction = (typeof SCHEDULE_ACTIONS)[number];

// app.open (row 15, server/policy/apps.ts): who opens an app on its host
// (canUserAccessApp, agentMayOpenApp). kind: "member" (a member's user id),
// "token" (a room-limited API token: its own apps count only with the room
// answer), "agent" (an agent's identity, by its manager). known: the
// member's record exists, or the agent is alive. packNoApps: the member, or
// the agent's manager, is a member whose pack has no apps area. hasUser:
// the viewer has a user id. ownApp: that user owns the app. hasCreator,
// creatorLive: the app's maker agent exists and is in a live room;
// creatorRoomAccess: hasRoomAccess on that room (row 9's answer, a fact).
export interface AppViewerFacts {
  kind: string;
  known: boolean;
  packNoApps: boolean;
  isOfficeOwner: boolean;
  hasUser: boolean;
}
export interface AppPlaceFacts {
  ownApp: boolean;
  hasCreator: boolean;
  creatorLive: boolean;
  creatorRoomAccess: boolean;
}

// app.request (row 15): the app host's request rules on the raw headers,
// each classified with exact compares. use: "http" (appHttpRequestAllowed),
// "upgrade" (originAllowed on a WebSocket upgrade), "handshake"
// (mayInitiateHandshake). method: "get", "safe" (HEAD, OPTIONS), "other".
// site (Sec-Fetch-Site): "absent", "same-origin", "none", "other". origin:
// "absent", "null", "own" (the app's exact origin), "other". fetchMeta: any
// of the 4 Sec-Fetch headers is present; navigateDocument: mode navigate
// and dest document.
export interface AppHostRequestFacts {
  use: string;
  method: string;
  site: string;
  origin: string;
  fetchMeta: boolean;
  navigateDocument: boolean;
}

export const APP_ACTIONS = ["app.open", "app.request"] as const;
export type AppAction = (typeof APP_ACTIONS)[number];

// sender.route (row 16, server/policy/senders.ts): which agent a member's
// Discord or WhatsApp route may feed (agentProblem). exists: the agent
// exists; own: its manager is the route's member; chatOnly: it is at Chat;
// roomAccess: the member reaches the agent's room as a direct message
// from the member would (row 2's room answer, a fact); isOfficeOwner: the
// member is an office owner.
export interface RouteMemberFacts {
  isOfficeOwner: boolean;
}
export interface RouteAgentFacts {
  exists: boolean;
  own: boolean;
  chatOnly: boolean;
  roomAccess: boolean;
}

// sender.author (row 16): a Discord message from a bot or a webhook
// (automated) reaches the agent only on a route with includeBots.
export interface DiscordAuthorFacts {
  automated: boolean;
  includeBots: boolean;
}

// sender.match (row 16): a live Discord route covers the place of a
// message (forPlace in server/discord/routes.ts). The loader makes the id
// compares: sameBot and sameGuild, the route's bot and guild are the
// place's; onChannel, onCategory, onGuild: the route's target is the
// place's channel, its category (false when the place has no category) or
// its guild. A thread is its parent channel (a lookup of the place).
// scope: "channel", "category" or "server"; a string, so the facts-invalid
// rule can see any other value.
export interface MatchRouteFacts {
  scope: string;
  sameBot: boolean;
  sameGuild: boolean;
  onChannel: boolean;
  onCategory: boolean;
  onGuild: boolean;
}

// sender.echo (row 16): the message is the integration's own (the Discord
// bot's own message, an agent's own WhatsApp send), a loop guard.
export interface EchoMessageFacts {
  own: boolean;
}

// target.reach (row 16, server/policy/targets.ts): the owner of a webhook
// or a schedule reaches its target agent (ownerReachesAgent); use "write"
// adds the caller at a create or an update (agentTargetReachable). known:
// the owner's record exists; validId: a safe agent id; placed: the agent
// is in a live room; roomAccess: the owner has access to that room (row 9);
// fits: the owner, capped by its pack, fits the agent (row 4's agent.fit);
// callerLimited: the caller is a room-limited token; callerRoomAccess: it
// has access to the agent's room.
export interface TargetOwnerFacts {
  known: boolean;
  callerLimited: boolean;
}
export interface TargetAgentFacts {
  use: string;
  validId: boolean;
  placed: boolean;
  roomAccess: boolean;
  fits: boolean;
  callerRoomAccess: boolean;
}

// target.job (row 16): the owner of a webhook runs its schedule target
// (ownerMayRunCronjob). ownsJob: the job's maker is the owner.
export interface JobOwnerFacts {
  known: boolean;
  isOfficeOwner: boolean;
}
export interface TargetJobFacts {
  jobExists: boolean;
  ownsJob: boolean;
}

// token.write and token.list (server/policy/inbox.ts): an agent writes to the
// inbox of an API token, and lists the tokens it may write to. stopRank: the
// agent's live stop.
export interface InboxWriterFacts {
  stopRank: number;
}
// live: the token exists and has not expired. sameManager: its member manages
// the agent. memberRoomAccess: that member can access the agent's room now.
// roomLimited: the token's own limits name rooms (a member pack's rooms do not
// count); roomInToken: the agent's room is one of them. wroteToAgent: the
// token wrote to the agent.
export interface TokenInboxFacts {
  live: boolean;
  sameManager: boolean;
  memberRoomAccess: boolean;
  roomLimited: boolean;
  roomInToken: boolean;
  wroteToAgent: boolean;
}

// ask.see and ask.ownerView (row 18, server/policy/asks.ts): who sees and
// answers an ask (askVisibleTo), and an office owner who sees another
// member's (askShownToOwnerAsOther). use "sudo" adds the owner role
// (sudo-requests.ts answerable). isOfficeOwner is the audience's answer
// (false for a room-limited token); roleOwner is the member's role, read
// only on "sudo". kind: "none" (no value request), "secret" (kind absent
// on disk), "variable", "mcp-server", "discord-bot", "pass-on" or "other"
// (a later release's kind). scope:
// "none", "personal" or "office".
export interface AskViewerFacts {
  hasUser: boolean;
  isOfficeOwner: boolean;
  roleOwner: boolean;
  isAskMember: boolean;
  isRequestMember: boolean;
  isSecretOwner: boolean;
}
export interface AskItemFacts {
  use: string;
  hasAgent: boolean;
  roomKnown: boolean;
  canSeeRoom: boolean;
  roomAsk: boolean;
  roomHidden: boolean;
  scope: string;
  answerUserSet: boolean;
  answerIsViewer: boolean;
  ownerSet: boolean;
  kind: string;
  ownerManagesAgent: boolean;
  sudoAsk: boolean;
  isApp: boolean;
}

// ask.name (row 18): who an ask may name, and who may open one. use
// "sudoOpener": the agent is not below Standard (sudo-requests.ts open);
// "sudo": the named member is an office owner; "secret": the named
// answerer is the value's owner, an office owner, or any member for a
// personal secret or variable owned by the manager (forManager).
export interface AskOpenerFacts {
  limited: boolean;
}
export interface AskNomineeFacts {
  use: string;
  answerSet: boolean;
  answerIsOwner: boolean;
  isOfficeOwner: boolean;
  forManager: boolean;
}

// ask.answer (row 18): the pass-on card (use "passOn": only its owner) and
// a copy of the member's own value (use "copyFrom": not the scope's user),
// both only by a person with a user.
export interface AskAnswererFacts {
  hasUser: boolean;
  human: boolean;
}
export interface AskValueFacts {
  use: string;
  isRequestOwner: boolean;
  isScopeUser: boolean;
}

// step.name (row 18, server/policy/step-asks.ts): which member a step ask
// may name, per step kind. kind: one of the 11 step kinds with a naming
// rule; scope: "personal" or "office" for provider-sign-in and
// mcp-sign-in, "" for every other kind. managerId: the agent's manager,
// only for browser-pairing and a personal provider or MCP sign-in;
// targetId: the member the step changes, only for member-sessions,
// sign-in-links-revoke, session-revoke and api-token-revoke ("" when not
// read). isOfficeOwner is not read for browser-pairing and a personal
// provider sign-in (false).
export interface StepMemberFacts {
  userId: string;
  isOfficeOwner: boolean;
}
export interface StepNomineeFacts {
  kind: string;
  scope: string;
  managerId: string;
  targetId: string;
}

// room.access (row 9, server/policy/rooms.ts): room access. use "room":
// the lobby, an office owner or a granted room; "all": an office owner or
// a member granted every live room but the lobby; "guard": within a
// room-limited token's rooms, then "all" or "room". A fact the answer does
// not need is not read (false).
export interface RoomUserFacts {
  hasUser: boolean;
  owner: boolean;
  granted: boolean;
  grantedAll: boolean;
  tokenLimited: boolean;
  inTokenRooms: boolean;
}
export interface RoomTargetFacts {
  use: string;
  lobby: boolean;
}

// Who sees what (row 10, server/policy/visibility.ts). The facts are
// yes/no flags, never ids ("this viewer made it" is an equality flag), so
// a list, a full_state or a fanout makes a few distinct requests, not one
// per item. The room answer (roomAccess, creatorRoomAccess) is read only
// when the rule needs it; a fact not read is false.
//
// schedule.see: use "see" (cronjobVisibleTo) or "manage"
// (cronjobManageFor).
export interface ScheduleViewerFacts {
  hasUser: boolean;
  officeOwner: boolean;
  canRead: boolean;
  canManage: boolean;
  ownOnly: boolean;
  ownNeedsRoom: boolean;
}
export interface ScheduleItemFacts {
  use: string;
  makerIsViewer: boolean;
  makerAgentIsOwn: boolean;
  liveRoom: boolean;
  roomAccess: boolean;
}
// webhook.see (webhookVisibleTo).
export interface HookViewerFacts {
  hasUser: boolean;
  participates: boolean;
  officeWide: boolean;
  ownNeedsRoom: boolean;
}
export interface HookItemFacts {
  ownerIsViewer: boolean;
  liveRoom: boolean;
  roomAccess: boolean;
}
// task.see (taskVisibleTo).
export interface BoardViewerFacts {
  seesClosedRooms: boolean;
}
export interface BoardTaskFacts {
  global: boolean;
  accessible: boolean;
  live: boolean;
}
// app.see: use "see" (appVisibleTo) or "owner" (the owner's wire form with
// canManage, for a viewer who sees the app).
export interface AppListViewerFacts {
  hasUser: boolean;
  officeOwner: boolean;
  ownNeedsRoom: boolean;
}
// spawn.limit (row 14, server/policy/spawns.ts): the limits on an agent
// that a limited agent spawns. Classes, not free strings: engine "claude",
// "codex", "opencode" or "other"; mode one of the 7 known modes or "other";
// sandbox (codex only, after its default) one of the 3 or "other", else "".
// use "reach": the spawner's full reach; "mode": the child's mode within the
// spawner's; "folder": the child's folder inside the spawner's. A fact the
// use does not read is "" or false.
export interface SpawnAgentFacts {
  engine: string;
  mode: string;
  sandbox: string;
}
export interface SpawnChildFacts {
  use: string;
  engine: string;
  mode: string;
  sandbox: string;
  sameEngine: boolean;
  folderInside: boolean;
}
// member.change (rows 7 and 8, server/policy/members.ts): who revokes a
// sign-in link or a session, and who changes a member's role or access.
// isOfficeOwner: the caller's record role is owner. userScope: the identity's
// scope is "user" (a member's browser session; false for an agent and an
// API token). use "invite-revoke" or "session-revoke": own, the link or
// session is bound to the caller, read only below office owner; "role" and
// "access" (users.update). A fact the use does not read is false.
export interface MemberActorFacts {
  isOfficeOwner: boolean;
  userScope: boolean;
}
export interface MemberTargetFacts {
  use: string;
  own: boolean;
}
// capability.hold (row 1, server/policy/capabilities.ts): whether a holder
// class holds a capability. kind: "user", "api", "agent", "cron-run" or
// "app"; privileged: an agent's flag, or an app's live owner agent's;
// ownerAgent: an app with a live owner agent. name: one of the 53
// capabilities.
export interface CapHolderFacts {
  kind: string;
  privileged: boolean;
  ownerAgent: boolean;
}
export interface CapNameFacts {
  name: string;
}
export interface ListedAppFacts {
  use: string;
  ownerIsViewer: boolean;
  hasCreator: boolean;
  creatorLive: boolean;
  creatorRoomSet: boolean;
  creatorRoomAccess: boolean;
}

export const AGENT_LABEL_ACTIONS = [
  "label.agent.sameManagerPrivileged",
  "label.agent.sameManager",
  "label.agent.plain",
] as const;
export type AgentLabelAction = (typeof AGENT_LABEL_ACTIONS)[number];

export type PolicyRequest =
  | {
      action: "route.call";
      principal: CallerFacts;
      resource: RouteFacts;
      context: { heardFrom: boolean };
    }
  | {
      action: "route.area";
      principal: CallerFacts;
      resource: RouteFacts;
      context: Record<string, never>;
    }
  | {
      action: "agent.fit" | "agent.write" | "label.text.plain";
      principal: SenderFacts;
      resource: TargetFacts;
      context: FitContext;
    }
  | {
      action: "agent.message";
      principal: SenderFacts;
      resource: TargetFacts;
      context: MessageContext;
    }
  | {
      action: "agent.place";
      principal: ManagerFacts;
      resource: PlacementFacts;
      context: Record<string, never>;
    }
  | {
      action: AgentLabelAction;
      principal: AgentSenderFacts;
      resource: ReceiverFacts;
      context: Record<string, never>;
    }
  | {
      action: "route.guard";
      principal: GuardCallerFacts;
      resource: GuardRouteFacts;
      context: GuardContextFacts;
    }
  | {
      action: "reach.call" | "prompt.answer";
      principal: ReachActorFacts;
      resource: ReachRouteFacts;
      context: ReachContextFacts;
    }
  | {
      action: CallAction;
      principal: CallActorFacts;
      resource: CallTargetFacts;
      context: Record<string, never>;
    }
  | {
      action: FolderAction;
      principal: FolderActorFacts;
      resource: FolderPlaceFacts;
      context: Record<string, never>;
    }
  | {
      action: ShareAction;
      principal: Record<string, never>;
      resource: RoomShareFacts;
      context: Record<string, never>;
    }
  | {
      action: "folder.packSet";
      principal: PackActorFacts;
      resource: PackFolderFacts;
      context: Record<string, never>;
    }
  | {
      action: ScheduleAction;
      principal: ScheduleMakerFacts;
      resource: ScheduleJobFacts;
      context: Record<string, never>;
    }
  | {
      action: "app.open";
      principal: AppViewerFacts;
      resource: AppPlaceFacts;
      context: Record<string, never>;
    }
  | {
      action: "app.request";
      principal: Record<string, never>;
      resource: AppHostRequestFacts;
      context: Record<string, never>;
    }
  | {
      action: "sender.route";
      principal: RouteMemberFacts;
      resource: RouteAgentFacts;
      context: Record<string, never>;
    }
  | {
      action: "sender.author";
      principal: Record<string, never>;
      resource: DiscordAuthorFacts;
      context: Record<string, never>;
    }
  | {
      action: "sender.match";
      principal: Record<string, never>;
      resource: MatchRouteFacts;
      context: Record<string, never>;
    }
  | {
      action: "sender.echo";
      principal: Record<string, never>;
      resource: EchoMessageFacts;
      context: Record<string, never>;
    }
  | {
      action: "target.reach";
      principal: TargetOwnerFacts;
      resource: TargetAgentFacts;
      context: Record<string, never>;
    }
  | {
      action: "target.job";
      principal: JobOwnerFacts;
      resource: TargetJobFacts;
      context: Record<string, never>;
    }
  | {
      action: "token.write";
      principal: InboxWriterFacts;
      resource: TokenInboxFacts;
      context: Record<string, never>;
    }
  | {
      action: "token.list";
      principal: InboxWriterFacts;
      resource: Record<string, never>;
      context: Record<string, never>;
    }
  | {
      action: "ask.see";
      principal: AskViewerFacts;
      resource: AskItemFacts;
      context: Record<string, never>;
    }
  | {
      action: "ask.ownerView";
      principal: AskViewerFacts;
      resource: AskItemFacts;
      context: Record<string, never>;
    }
  | {
      action: "ask.name";
      principal: AskOpenerFacts;
      resource: AskNomineeFacts;
      context: Record<string, never>;
    }
  | {
      action: "ask.answer";
      principal: AskAnswererFacts;
      resource: AskValueFacts;
      context: Record<string, never>;
    }
  | {
      action: "step.name";
      principal: StepMemberFacts;
      resource: StepNomineeFacts;
      context: Record<string, never>;
    }
  | {
      action: "room.access";
      principal: RoomUserFacts;
      resource: RoomTargetFacts;
      context: Record<string, never>;
    }
  | {
      action: "schedule.see";
      principal: ScheduleViewerFacts;
      resource: ScheduleItemFacts;
      context: Record<string, never>;
    }
  | {
      action: "webhook.see";
      principal: HookViewerFacts;
      resource: HookItemFacts;
      context: Record<string, never>;
    }
  | {
      action: "task.see";
      principal: BoardViewerFacts;
      resource: BoardTaskFacts;
      context: Record<string, never>;
    }
  | {
      action: "spawn.limit";
      principal: SpawnAgentFacts;
      resource: SpawnChildFacts;
      context: Record<string, never>;
    }
  | {
      action: "capability.hold";
      principal: CapHolderFacts;
      resource: CapNameFacts;
      context: Record<string, never>;
    }
  | {
      action: "member.change";
      principal: MemberActorFacts;
      resource: MemberTargetFacts;
      context: Record<string, never>;
    }
  | {
      action: "app.see";
      principal: AppListViewerFacts;
      resource: ListedAppFacts;
      context: Record<string, never>;
    }
  | {
      action: "secret.swap";
      principal: SecretClientFacts;
      resource: SecretFacts;
      context: Record<string, never>;
    }
  | {
      action: "secret.appRead";
      principal: SecretAppFacts;
      resource: SecretFacts;
      context: Record<string, never>;
    }
  | {
      action: RecordAction;
      principal: RecordActorFacts;
      resource: RecordFacts;
      context: Record<string, never>;
    }
  | {
      action: "label.shared.plain" | "label.run.plain";
      principal: WriterFacts;
      resource: Record<string, never>;
      context: Record<string, never>;
    };

export type PolicyAction = PolicyRequest["action"];

export const POLICY_ACTIONS: readonly PolicyAction[] = [
  "route.call",
  "route.area",
  "agent.fit",
  "agent.write",
  "agent.message",
  "label.text.plain",
  "agent.place",
  ...AGENT_LABEL_ACTIONS,
  "label.shared.plain",
  "label.run.plain",
  "route.guard",
  "reach.call",
  "prompt.answer",
  ...RECORD_ACTIONS,
  ...CALL_ACTIONS,
  "secret.swap",
  "secret.appRead",
  ...FOLDER_ACTIONS,
  ...SHARE_ACTIONS,
  "folder.packSet",
  ...SCHEDULE_ACTIONS,
  ...APP_ACTIONS,
  "sender.route",
  "sender.author",
  "sender.match",
  "sender.echo",
  "target.reach",
  "target.job",
  "token.write",
  "token.list",
  "ask.see",
  "ask.ownerView",
  "ask.name",
  "ask.answer",
  "step.name",
  "room.access",
  "schedule.see",
  "webhook.see",
  "task.see",
  "app.see",
  "spawn.limit",
  "member.change",
  "capability.hold",
];

// The principal and resource entity types of each action in
// rules/policy.cedarschema.
export const ACTION_TYPES: Readonly<
  Record<PolicyAction, { principal: string; resource: string }>
> = {
  "route.call": { principal: "Caller", resource: "Route" },
  "route.area": { principal: "Caller", resource: "Route" },
  "agent.fit": { principal: "Sender", resource: "Target" },
  "agent.write": { principal: "Sender", resource: "Target" },
  "agent.message": { principal: "Sender", resource: "Target" },
  "label.text.plain": { principal: "Sender", resource: "Target" },
  "agent.place": { principal: "Manager", resource: "Placement" },
  "label.agent.sameManagerPrivileged": {
    principal: "AgentSender",
    resource: "Receiver",
  },
  "label.agent.sameManager": { principal: "AgentSender", resource: "Receiver" },
  "label.agent.plain": { principal: "AgentSender", resource: "Receiver" },
  "label.shared.plain": { principal: "Writer", resource: "Surface" },
  "label.run.plain": { principal: "Writer", resource: "Surface" },
  "route.guard": { principal: "GuardCaller", resource: "GuardRoute" },
  "reach.call": { principal: "ReachActor", resource: "ReachRoute" },
  "prompt.answer": { principal: "ReachActor", resource: "ReachRoute" },
  "record.task.change": { principal: "RecordActor", resource: "Record" },
  "record.chat.edit": { principal: "RecordActor", resource: "Record" },
  "record.chat.delete": { principal: "RecordActor", resource: "Record" },
  "record.chat.markRead": { principal: "RecordActor", resource: "Record" },
  "record.dm.change": { principal: "RecordActor", resource: "Record" },
  "record.messages.read": { principal: "RecordActor", resource: "Record" },
  "call.accountScope": { principal: "CallActor", resource: "CallTarget" },
  "call.appContext": { principal: "CallActor", resource: "CallTarget" },
  "call.userFields": { principal: "CallActor", resource: "CallTarget" },
  "call.killedRoster": { principal: "CallActor", resource: "CallTarget" },
  "call.thumbnailPath": { principal: "CallActor", resource: "CallTarget" },
  "secret.swap": { principal: "SecretClient", resource: "Secret" },
  "secret.appRead": { principal: "SecretApp", resource: "Secret" },
  "folder.keep": { principal: "FolderActor", resource: "FolderPlace" },
  "folder.overlap": { principal: "FolderActor", resource: "FolderPlace" },
  "folder.state": { principal: "FolderActor", resource: "FolderPlace" },
  "folder.moveShare": { principal: "ShareActor", resource: "RoomShare" },
  "folder.roomChange": { principal: "ShareActor", resource: "RoomShare" },
  "folder.packSet": { principal: "PackActor", resource: "PackFolder" },
  "schedule.limit": { principal: "ScheduleMaker", resource: "ScheduleJob" },
  "schedule.maker": { principal: "ScheduleMaker", resource: "ScheduleJob" },
  "app.open": { principal: "AppViewer", resource: "AppPlace" },
  "app.request": { principal: "AppRequester", resource: "AppHostRequest" },
  "sender.route": { principal: "RouteMember", resource: "RouteAgent" },
  "sender.author": { principal: "AuthorSource", resource: "DiscordAuthor" },
  "sender.match": { principal: "MatchPlace", resource: "MatchRoute" },
  "sender.echo": { principal: "EchoSource", resource: "EchoMessage" },
  "target.reach": { principal: "TargetOwner", resource: "TargetAgent" },
  "target.job": { principal: "JobOwner", resource: "TargetJob" },
  "token.write": { principal: "InboxWriter", resource: "TokenInbox" },
  "token.list": { principal: "InboxWriter", resource: "TokenList" },
  "ask.see": { principal: "AskViewer", resource: "AskItem" },
  "ask.ownerView": { principal: "AskViewer", resource: "AskItem" },
  "ask.name": { principal: "AskOpener", resource: "AskNominee" },
  "ask.answer": { principal: "AskAnswerer", resource: "AskValue" },
  "step.name": { principal: "StepMember", resource: "StepNominee" },
  "room.access": { principal: "RoomUser", resource: "RoomTarget" },
  "schedule.see": { principal: "ScheduleViewer", resource: "ScheduleItem" },
  "webhook.see": { principal: "HookViewer", resource: "HookItem" },
  "task.see": { principal: "BoardViewer", resource: "BoardTask" },
  "app.see": { principal: "AppListViewer", resource: "ListedApp" },
  "spawn.limit": { principal: "SpawnAgent", resource: "SpawnChild" },
  "member.change": { principal: "MemberActor", resource: "MemberTarget" },
  "capability.hold": { principal: "CapHolder", resource: "CapName" },
};

// The policy ids of rules/*.cedar. A TS rule names the one that decides.
export const POLICY_IDS = {
  noLimits: "no-limits",
  tokenAllAreas: "token-all-areas",
  tokenAlways: "token-always",
  tokenArea: "token-area",
  repliesOnly: "replies-only",
  repliesOnlyTrustedWrite: "replies-only-trusted-write",
  routeFactsInvalid: "route-facts-invalid",
  fitSelf: "fit-self",
  fitNoPack: "fit-no-pack",
  fitUnknown: "fit-unknown",
  fitChat: "fit-chat",
  fitPack: "fit-pack",
  messageFirst: "message-first",
  writeReply: "write-reply",
  labelRepliesOnly: "label-replies-only",
  fitFactsInvalid: "fit-facts-invalid",
  placeNoCeiling: "place-no-ceiling",
  placeWithinCeiling: "place-within-ceiling",
  placeFactsInvalid: "place-facts-invalid",
  labelPlain: "label-plain",
  labelSameManager: "label-same-manager",
  labelSameManagerPrivileged: "label-same-manager-privileged",
  labelFactsInvalid: "label-facts-invalid",
  sharedPlain: "shared-plain",
  sharedRepliesOnly: "shared-replies-only",
  sharedBelowStandard: "shared-below-standard",
  sharedPack: "shared-pack",
  runMember: "run-member",
  runFullToken: "run-full-token",
  writerFactsInvalid: "writer-facts-invalid",
  guardStage1: "guard-stage-1",
  guardFactsInvalid: "guard-facts-invalid",
  reachFactsInvalid: "reach-facts-invalid",
  recordFactsInvalid: "record-facts-invalid",
  callFactsInvalid: "call-facts-invalid",
  secretFactsInvalid: "secret-facts-invalid",
  folderFactsInvalid: "folder-facts-invalid",
  shareFactsInvalid: "share-facts-invalid",
  packFactsInvalid: "pack-facts-invalid",
  scheduleFactsInvalid: "schedule-facts-invalid",
  appFactsInvalid: "app-facts-invalid",
  requestFactsInvalid: "request-facts-invalid",
  senderFactsInvalid: "sender-facts-invalid",
  senderMatchFactsInvalid: "sender-match-facts-invalid",
  targetFactsInvalid: "target-facts-invalid",
  jobFactsInvalid: "job-facts-invalid",
  inboxFactsInvalid: "inbox-facts-invalid",
  tokenListFactsInvalid: "token-list-facts-invalid",
  askFactsInvalid: "ask-facts-invalid",
  nameFactsInvalid: "name-facts-invalid",
  answerFactsInvalid: "answer-facts-invalid",
  stepFactsInvalid: "step-facts-invalid",
  roomFactsInvalid: "room-facts-invalid",
  scheduleSeeFactsInvalid: "schedule-see-facts-invalid",
  webhookSeeFactsInvalid: "webhook-see-facts-invalid",
  taskSeeFactsInvalid: "task-see-facts-invalid",
  appSeeFactsInvalid: "app-see-facts-invalid",
  spawnFactsInvalid: "spawn-facts-invalid",
  memberFactsInvalid: "member-facts-invalid",
  capabilityFactsInvalid: "capability-facts-invalid",
} as const;

export const FACTS_INVALID_IDS: ReadonlySet<string> = new Set([
  POLICY_IDS.routeFactsInvalid,
  POLICY_IDS.fitFactsInvalid,
  POLICY_IDS.placeFactsInvalid,
  POLICY_IDS.labelFactsInvalid,
  POLICY_IDS.writerFactsInvalid,
  POLICY_IDS.guardFactsInvalid,
  POLICY_IDS.reachFactsInvalid,
  POLICY_IDS.recordFactsInvalid,
  POLICY_IDS.callFactsInvalid,
  POLICY_IDS.secretFactsInvalid,
  POLICY_IDS.folderFactsInvalid,
  POLICY_IDS.shareFactsInvalid,
  POLICY_IDS.packFactsInvalid,
  POLICY_IDS.scheduleFactsInvalid,
  POLICY_IDS.appFactsInvalid,
  POLICY_IDS.requestFactsInvalid,
  POLICY_IDS.senderFactsInvalid,
  POLICY_IDS.senderMatchFactsInvalid,
  POLICY_IDS.targetFactsInvalid,
  POLICY_IDS.jobFactsInvalid,
  POLICY_IDS.inboxFactsInvalid,
  POLICY_IDS.tokenListFactsInvalid,
  POLICY_IDS.askFactsInvalid,
  POLICY_IDS.nameFactsInvalid,
  POLICY_IDS.answerFactsInvalid,
  POLICY_IDS.stepFactsInvalid,
  POLICY_IDS.roomFactsInvalid,
  POLICY_IDS.scheduleSeeFactsInvalid,
  POLICY_IDS.webhookSeeFactsInvalid,
  POLICY_IDS.taskSeeFactsInvalid,
  POLICY_IDS.appSeeFactsInvalid,
  POLICY_IDS.spawnFactsInvalid,
  POLICY_IDS.memberFactsInvalid,
  POLICY_IDS.capabilityFactsInvalid,
]);

// The code of a deny by a facts-invalid policy: the loader and the rules
// disagree, a bug and not a refusal.
export const POLICY_FACTS_INVALID = "policy_facts_invalid";

// The code of a deny because the engine failed: no rules loaded, Cedar threw,
// or a rule errored. A bug, not a refusal.
export const POLICY_ENGINE_ERROR = "policy_engine_error";

// The answer of a handler decision (records.ts, calls.ts, secrets.ts): true allowed,
// false refused (the handler's 403), or a policy core failure, which a route
// answers with a 500 and no message (decisionRefusal in executor.ts).
export type DecisionAnswer =
  boolean | typeof POLICY_FACTS_INVALID | typeof POLICY_ENGINE_ERROR;

// A policy core failure carried in an answer that is not a DecisionAnswer
// (a refusal text, a breach kind): the rules made no choice.
export interface PolicyFailure {
  failure: typeof POLICY_FACTS_INVALID | typeof POLICY_ENGINE_ERROR;
}

// allow: the policies that permit, sorted. deny: code "forbidden" with the
// forbid that decided (the first in sorted order), or null for no permit
// (default deny); or a failure code (POLICY_FACTS_INVALID,
// POLICY_ENGINE_ERROR).
export type Decision =
  | { allow: true; rules: string[] }
  | { allow: false; code: string; rule: string | null };

// The decision for one request: Cedar's answer with the loaded rules. The
// rules load at boot (bootPolicy) or at the first decision of the process,
// once; with none loaded, every decision is a deny.
export function decide(req: PolicyRequest): Decision {
  const decision = cedarDecision(req);
  for (const fn of listeners) fn(req, decision);
  return decision;
}

const listeners = new Set<(req: PolicyRequest, decision: Decision) => void>();

// Called after each decision with the request and the answer (the trace
// checking of task 06452ac6). Returns the unsubscribe.
export function onDecision(
  fn: (req: PolicyRequest, decision: Decision) => void,
): () => void {
  const own = (req: PolicyRequest, decision: Decision) => fn(req, decision);
  listeners.add(own);
  return () => listeners.delete(own);
}

// Loads and preparses the Cedar rules, off the request path. Returns the
// error, or null when they loaded. The office's main process calls it at boot
// and refuses to start on an error; any other process loads at its first
// decision. One try per process.
export function bootPolicy(): string | null {
  if (cedarLoaded()) return null;
  if (cedarLoadTried()) return "the policy rules did not load";
  try {
    loadCedarPolicies();
    return null;
  } catch (error) {
    const detail = String(error);
    recordPolicyEvent({ kind: "engine-error", action: "load", detail });
    console.error(`[policy] the Cedar rules did not load: ${detail}`);
    return detail;
  }
}

// Logged keys: a systematic failure logs once per loaded rule set, not once
// per call.
const logged = new Set<string>();

function logOnce(key: string, line: string): void {
  const own = `${cedarLoadCount()} ${key}`;
  if (logged.has(own)) return;
  logged.add(own);
  console.error(line);
}

// The facts and Cedar's answer, as the log and the event carry them: ids,
// areas and levels only.
function describe(req: PolicyRequest, cedar: string): string {
  return `${req.action}: cedar ${cedar}; facts ${JSON.stringify({
    principal: req.principal,
    resource: req.resource,
    context: req.context,
  })}`;
}

function engineError(req: PolicyRequest, why: string, key: string): Decision {
  const detail = describe(req, why);
  recordPolicyEvent({ kind: "engine-error", action: req.action, detail });
  logOnce(
    `error ${req.action} ${key}`,
    `[policy] ${POLICY_ENGINE_ERROR}: ${detail}`,
  );
  return { allow: false, code: POLICY_ENGINE_ERROR, rule: null };
}

function cedarDecision(req: PolicyRequest): Decision {
  if (!cedarLoaded() && bootPolicy() !== null)
    return engineError(req, "no rules loaded", "unloaded");
  let cedar: CedarAnswer;
  try {
    cedar = cedarDecide(req);
  } catch (error) {
    return engineError(req, `threw ${String(error)}`, "threw");
  }
  const reasons = [...cedar.reasons].sort();
  const answer = `${cedar.allow ? "allow" : "deny"} ${reasons.join(",") || "(no permit)"}`;
  // A facts-invalid deny wins over every other forbid beside it.
  const invalid = cedar.allow
    ? undefined
    : reasons.find((id) => FACTS_INVALID_IDS.has(id));
  if (invalid !== undefined) {
    const detail = describe(req, answer);
    recordPolicyEvent({ kind: "facts-invalid", action: req.action, detail });
    logOnce(
      `facts ${req.action} ${reasons.join(",")}`,
      `[policy] ${POLICY_FACTS_INVALID}: the loader gave facts no office holds: ${detail}`,
    );
    return { allow: false, code: POLICY_FACTS_INVALID, rule: invalid };
  }
  // Cedar skips a policy that errors, so a forbid that errors would let the
  // request through: any error is a deny.
  if (cedar.errors.length > 0)
    return engineError(
      req,
      `${answer} errors ${cedar.errors.join("; ")}`,
      cedar.errors.join(","),
    );
  return cedar.allow
    ? { allow: true, rules: reasons }
    : { allow: false, code: "forbidden", rule: reasons[0] ?? null };
}

// The label an agent's message to another agent carries: the most trusted of
// AGENT_LABEL_ACTIONS that decide allows, else "limited" (the floor).
// undefined is the plain label (no marker).
export function agentSenderLabel(
  principal: AgentSenderFacts,
  resource: ReceiverFacts,
): AgentSenderTrust | undefined {
  for (const action of AGENT_LABEL_ACTIONS)
    if (decide({ action, principal, resource, context: {} }).allow)
      return AGENT_LABEL_TRUST[action];
  return "limited";
}

const AGENT_LABEL_TRUST: Readonly<
  Record<AgentLabelAction, AgentSenderTrust | undefined>
> = {
  "label.agent.sameManagerPrivileged": "same-manager-privileged",
  "label.agent.sameManager": "same-manager",
  "label.agent.plain": undefined,
};
