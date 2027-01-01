// Named request and wire-projection shapes.
//
// The contract-first aliases referenced by the typed route table
// (server/routes/table.ts) and the event registry (server/events/registry.ts).
// See internal-docs/generic-runtime-refactor.md → "Named request and wire
// shapes". LEAF over shared/types.ts: type aliases only, zero runtime, no
// validation (schemas are type-level; runtime validation lands with
// handler migration). Indexed-access types keep every alias in
// lockstep with the canonical shapes - a field rename in shared/types/
// propagates here at compile time.
//
// Some areas live in shared/contract-shapes/, one file each; the end of this
// file re-exports them, so every import site still takes its shapes from this
// one module.

import type { RoomPet } from "./pets.ts";
import type { RoomSkin } from "./room-skins.ts";
import type { RoomDecor, RoomDecorPatch } from "./room-decor.ts";
import type {
  AgentVoiceChange,
  ResolvedVoice,
  VoiceChoice,
  VoiceInput,
  VoiceName,
  VoiceOutput,
  VoiceStatusRes,
} from "./voice.ts";
import type {
  UserRecord,
  AgentInfo,
  AgentBackendType,
  TaskItem,
  Cronjob,
  CronjobTarget,
  Attachment,
  LogEntry,
  MemoryScope,
  MemoryItem,
  OfficeSettings,
  PendingPromptKind,
  ProcessIsolationReason,
  MembersChatMessage,
  MemberDmSummary,
  SessionWire,
  SubscriptionWindowWire,
} from "./types.ts";
import type { SupportedLanguageCode } from "./languages.ts";
import type { ThemeId } from "./theme-ids.ts";
import type { Floor } from "./floors.ts";
import type { RecordingWord } from "./recording-redact.ts";
import type { ApiTokenLimits } from "./api-token-limits.ts";
import type { ComputerAction, ComputerApp } from "./computer-protocol.ts";
import type { AgentAccess } from "./agent-access.ts";
import type { MemberPack } from "./pack-fit.ts";

// UserPublicWire's canonical home is shared/types/users.ts (next to UserRecord;
// ServerMessage references it). Re-exported here so the route-table /
// event-registry import sites keep importing every wire shape from one module.
export type { UserPublicWire } from "./types.ts";

// One live session of a member as an agent reads it, to name it in a
// session-revoke ask (task 43b67f3a): no user id, expiry or credential.
export type MemberSessionWire = Pick<
  SessionWire,
  "sessionPrefix" | "device" | "userAgent" | "createdAt" | "lastSeenAt"
>;

// One sign-in link of a member, as GET /api/users/:username/sign-in-links
// gives it to an agent (task 8852553c): an unused link that is live, or
// expired and still extendable by an office owner. Never the link itself.
export interface MemberSignInLinkWire {
  tokenPrefix: string;
  createdAt: number;
  expiresAt: number;
  expired?: true;
  extendable?: true;
}

// The caller's own full record (env/access/prompt/view prefs); delivered ONLY
// to that user. Same shape as UserAdminWire, kept as a distinct name so the
// audience contract is explicit at every use site.
export type UserSelfWire = UserRecord;

// Any user's full record; delivered ONLY to owners managing them.
export type UserAdminWire = UserRecord;

// What the root command last did for a member (server/member-os-user-view.ts):
// running, failed (with the office's message), or stopped (it began an
// enable and did not come back).
export interface MemberOsUserAttemptWire {
  action: "enable" | "disable";
  // warned: the command succeeded, with warnings.
  status: "running" | "failed" | "stopped" | "warned";
  at: number;
  message?: string;
  warnings?: string[];
}

// GET /api/users/:username/os-user: a member's own OS user, for the owner's
// Members page. gate false: the office does not offer it yet, and the page
// shows nothing. commands: null where the root command cannot run here.
// run: how the page can run it itself (null: copy only).
export interface MemberOsUserWire {
  state: "off" | "on" | "moving" | "not_ready" | "broken";
  osUser?: { name: string; uid: number };
  reason?: string;
  attempt?: MemberOsUserAttemptWire;
  commands: { enable: string; disable: string } | null;
  run: "password" | "no_password" | null;
  // Where the root command cannot run, why (server/member-os-user-view.ts).
  support: { ok: true } | { ok: false; reason: MemberUserUnsupported };
  // The command names CONTAINER: the owner puts the container's name there.
  commandHint?: "container_name";
  // not_ready because an enable did not finish moving their files.
  unfinished?: true;
  // not_ready because they came with an office move and the enable command
  // has not placed their files here (task 78733adf, slice 5c-3). Their
  // commands.disable then carries --delete-moved-home.
  movedIn?: true;
  // The OS user the office's server runs as: the member's agents run as it
  // while their own OS user is off. Absent from an older server, and where
  // the server's uid has no passwd entry.
  officeOsUser?: string;
  // Task e15a82e7. The existing OS users the owner can pick for this member:
  // only on the installer's install, while the state is off. members: the
  // members who run as that user already (task 12c796b2).
  candidates?: {
    name: string;
    uid: number;
    members?: MemberOsUserMemberWire[];
  }[];
  // The name a new OS user gets unless the owner types another.
  newUserName?: string;
  // Their OS user is a person's existing account (enable --existing-user).
  adopted?: true;
  // That account can become root: the member is not separated from the
  // office.
  rootCapable?: true;
  // Task 12c796b2: the member is an owner (an owner still reaches the
  // office's OS user through office variables).
  owner?: true;
  // Task 12c796b2: the other members recorded on the member's OS user.
  sharedWith?: MemberOsUserMemberWire[];
  // The member's public apps, while the state is off: turning it on stops
  // them, because the apps of a member with their own OS user have no sandbox.
  publicApps?: string[];
}

// A member who runs as an OS user, for the Members page's notes.
export interface MemberOsUserMemberWire {
  name: string;
  owner: boolean;
}

// POST /api/users/:username/os-user/run: the owner's Run (202 at the start).
export interface MemberOsUserRunReq {
  action: "enable" | "disable";
  // Only where run is "password".
  password?: string;
  // Task e15a82e7, enable only: the OS user to make (--user), or with
  // existing the existing one to take (--existing-user).
  osUser?: string;
  existing?: boolean;
}
// An OS user name that the root command takes (deploy/isomux-member-user.sh
// NAME_RE): the server checks osUser against it, and the page a typed name.
export const OS_USER_NAME_PATTERN = /^[a-z_][a-z0-9_-]{0,31}$/;
export interface MemberOsUserRunRes {
  action: "enable" | "disable";
}

export type MemberUserUnsupported =
  "not_linux" | "kubernetes" | "render" | "no_system_install" | "no_command";

// A member's profile (GET /api/users/:username): what an agent needs to
// write to them. Anyone who reads their instructions reads it.
export type UserProfileWire = Pick<
  UserRecord,
  "id" | "name" | "role" | "language"
>;

// A removed member, kept for REMOVED_MEMBER_RETENTION_MS so an owner can
// restore them (task 321e7b8e). Owners only.
export interface RemovedMemberWire {
  user: UserAdminWire;
  removedAt: number;
  // When the record and everything kept are deleted.
  expiresAt: number;
  // The display name of who removed them.
  removedBy: string;
  // The owner who got their agents, apps, schedules and webhooks; null when
  // none did.
  heirName: string | null;
  // What passed to the heir at removal.
  passed: { agents: number; apps: number; schedules: number; webhooks: number };
}
export interface RemovedMemberListRes {
  members: RemovedMemberWire[];
}
// Restore. `agents` (default true): move back what passed to the heir and the
// heir still owns.
export interface MemberRestoreReq {
  agents?: boolean;
}
export interface MemberRestoreRes {
  user: UserAdminWire;
  // The agents, apps, schedules and webhooks that came back to the member, and
  // those that stayed where they are now (the heir passed or deleted them).
  movedBack: MemberRestoreMoved;
  stayed: MemberRestoreMoved;
}
export interface MemberRestoreMoved {
  agentIds: string[];
  appNames: string[];
  cronjobIds: string[];
  webhookIds: string[];
}

// The office.getAccess response.
export interface AccessSettings {
  hosted: boolean;
  externalAccess: boolean;
  publicOrigin: string | null;
  boundLoopback: boolean;
}

// Indexed-access into the canonical types wherever a field mirrors AgentInfo /
// TaskItem / Cronjob, so the request alias and the entity stay in lockstep.

export interface SpawnReq {
  profileKey?: string;
  name: string;
  // Absent starts the agent in the room's folder, or "~" where it has none.
  cwd?: string;
  roomId: string;
  // A front desk (0-7). null or omitted puts the agent in the room's back
  // room; a taken front desk falls through to the first free one, then the
  // back room.
  desk?: number | null;
  permissionMode?: AgentInfo["permissionMode"];
  instructions?: string;
  outfit?: AgentInfo["outfit"];
  modelFamily?: string;
  // Optional concrete model. Without modelFamily, the server derives the
  // family. If both are present, they must describe the same selection.
  model?: string;
  effort?: AgentInfo["effort"];
  agentType?: AgentInfo["agentType"];
  codexSandbox?: AgentInfo["codexSandbox"];
  // A stop below standard (or standard, the default) for the new agent.
  // Privileged keeps its own route. A pack is refused.
  access?: AgentAccess;
}

// Read-only form preview. Identity comes from the existing agent or the caller.
export interface AgentSystemPromptPreviewReq {
  agentId?: string;
  roomId: string;
  name: string;
  agentType: AgentInfo["agentType"];
  instructions: string;
  privileged: boolean;
  // The form's access slider stop. Absent: privileged decides (true:
  // privileged, false: standard).
  access?: AgentAccess;
  memory?: string;
  // The form's mode, for the schedule line. Absent: the agent's, else the
  // new-agent default.
  permissionMode?: AgentInfo["permissionMode"];
  codexSandbox?: AgentInfo["codexSandbox"];
}

// The agent fields an edit changes, by their stored names: the edit core's
// input. The wire body is EditAgentReq.
export type AgentEdit = Partial<
  Pick<
    AgentInfo,
    | "name"
    | "cwd"
    | "outfit"
    | "customInstructions"
    | "modelFamily"
    | "permissionMode"
    | "codexSandbox"
    | "autoHandoff"
    | "autoHandoffTokens"
    // Changing the engine starts a fresh conversation on the new engine (the old
    // one is preserved in the resume history). Model/effort/permission sent in
    // the same edit are validated against the NEW engine and applied; omitted
    // ones reset to the new engine's defaults (cross-engine values don't
    // carry). A modelFamily that cannot belong to the target engine is
    // rejected with 422 invalid_model_family rather than silently coerced.
    | "agentType"
  >
> & {
  // Explicit null clears the choice: the agent returns to its engine's default
  // effort (the stored field is never null).
  effort?: AgentInfo["effort"] | null;
  // Optional concrete model; see SpawnReq.model.
  model?: string;
  voiceNames?: AgentVoiceChange;
  customInstructionsVersion?: string;
};

// PATCH /api/agents/:id. The instructions go in as `instructions`.
export type EditAgentReq = Omit<
  AgentEdit,
  "customInstructions" | "customInstructionsVersion"
> & {
  instructions?: string | null;
  // REQUIRED iff instructions is present in the body: echo back
  // AgentInfo.customInstructionsVersion as read off full_state /
  // agent_updated (UI) or GET /api/agents/:id/instructions
  // (agents.readInstructions, the agent-facing read). Missing
  // then -> 400 invalid_version; stale -> 409 version_conflict with the
  // current version. Scalar-only edits omit it and stay friction-free.
  instructionsVersion?: string;
};

export interface ReviveReq {
  roomId: string;
  // A free front desk. null or omitted takes the first free back room seat.
  desk?: number | null;
}

// Body for agents.setPrivileged (PUT /api/agents/:id/privileged). Deliberately
// its OWN request type, NOT a member of the EditAgentReq Pick - privilege is an
// owner-administrative mutation gated to scope==="user" (mirrors users.setAccess
// vs users.update), so it must never ride the agent:manage edit path where a
// privileged agent could reach it.
export interface SetPrivilegedReq {
  privileged: boolean;
}

// Body for agents.setAccess (PUT /api/agents/:id/access): a stop on the
// access slider. A pack is refused: the stop sets the token limits.
export interface SetAgentAccessReq {
  access: AgentAccess;
}

// Body for agents.setManager (PUT /api/agents/:id/manager). Its own route:
// it needs an office owner's reach, which PATCH /api/agents/:id does not.
export interface SetManagerReq {
  userId: string;
}

export interface MoveAgentReq {
  targetRoomId: string;
  // A free front desk, null for a back room seat, or omitted to keep the
  // agent's area (front: first free desk, then the back room).
  desk?: number | null;
}

export interface SwapDesksReq {
  deskA: number;
  deskB: number;
}

// What the member sees in an app frame, as the widget last learned it: path is
// pathname + search + hash. The title is absent when the page did not report.
export interface AppView {
  path: string;
  title?: string;
}

export interface SendMessageReq {
  text: string;
  appContext?: { name: string; registration: number; view?: AppView };
  device?: string;
  // USER branch, a member's own session: the browser's IANA time zone (task
  // 2f7ee072). A valid one becomes the member's zone, and the label names it
  // when the agent's session runs in another. Ignored elsewhere.
  timeZone?: string;
  attachments?: Attachment[];
  // Optional legacy input. Sender authority is ALWAYS the token; rejected if
  // present and ≠ token.agentId, ignored otherwise (see guards.senderMustEqualTokenAgent).
  senderAgentId?: string;
  // Optional retry-dedup key. AGENT (inter-agent) branch: folds into the
  // manager's queue dedupe, the same field the retired POST /agents/:id/message
  // accepted; when deliverAt is present it doubles as the scheduled-message
  // idempotency key (persisted, so it survives restarts). USER branch: the
  // composer's attempt id - a repeat from the same member is acknowledged
  // without sending again (in memory, per agent, bounded; lost on restart).
  // At most 128 characters on the USER branch (422 otherwise). On the USER
  // branch a 200 means the server has taken durable responsibility for the
  // message; every refusal is an HTTP error with its code.
  clientMessageId?: string;
  // AGENT branch only: schedule the message for future delivery instead of
  // sending now. Strict RFC3339 with a REQUIRED Z or numeric offset (offset-less
  // local timestamps are rejected as ambiguous); must be in the future, at most
  // 30 days ahead. Present on a USER-scope call → 400 (never silently sent now).
  // The ack becomes { scheduledId, deliverAt } instead of { messageId }.
  deliverAt?: string;
  // USER branch only (Ctrl/Cmd+Enter in the composer): if the message lands in
  // a busy agent's queue, immediately trigger the same abort+flush that POST
  // /api/agents/:id/send-now performs. Everywhere else the flag is inert - an
  // idle agent gets a plain send, and slash commands / multi-step flows take
  // their existing paths. Present on an AGENT-scope call → 400 (agents pass
  // `steer` below instead).
  sendNow?: boolean;
  // USER branch, a member's own session only: the words were spoken on a call
  // with the agent (task d49f6630). The message is only text: never a command,
  // never the answer to a prompt or a picker, and it waits behind an open
  // prompt. A running turn that holds only this member's call messages takes
  // it: interrupted when it has run no tool, else at its next step. Present on
  // any other call → 400 call_not_supported.
  call?: boolean;
  // With `call: true` only (else 400 call_not_supported): the member spoke
  // over an answer of the agent, or before it was read, and these are about the
  // last words of the agent that they heard. "" when they heard almost nothing
  // on this call. At most MAX_CALL_HEARD_CHARS (shared/voice.ts).
  callHeard?: string;
  // AGENT branch only: interrupt the receiver's in-flight turn
  // so this message lands now instead of after it. Enqueue and interrupt happen
  // in one request, decided against the same state read - the two-call
  // enqueue-then-send-now sequence could have the receiver go idle in between,
  // and report a plain delivery for what the sender meant as a steer. Degrades
  // to a plain queue (never an error) when the receiver is mid multi-step flow
  // or over the per-receiver steer rate limit; the ack says which happened.
  // Present on a USER-scope call → 400 (users have sendNow); combined with
  // deliverAt → 400 (a scheduled steer is not in this slice).
  steer?: boolean;
}

export interface EditMessageReq {
  newText: string;
  device?: string;
}

export interface ResumeReq {
  sessionId: string;
}

// A new conversation may target a specific engine. Omitted => keep the agent's
// current engine. When it differs, the agent switches engine and the fresh
// conversation starts with that engine's default model/effort/permission.
export interface NewConversationReq {
  agentType?: AgentBackendType;
}

// Hand off to a fresh copy of the SAME agent: reset the session (like
// newConversation) then deliver `text` into the fresh session, marked as a
// self-handoff so the clean copy resumes on the brief without replying to
// itself.
export interface HandoffReq {
  text: string;
}

// POST /api/agents/:id/command: run "/<name> args" (a skill or an engine
// command) on the agent. ran: it started now; queued: it waits behind the
// agent's turn, and DELETE /api/agents/:id/queue/:messageId takes it back.
export interface RunCommandReq {
  text: string;
}
export type RunCommandRes = { ran: true } | { queued: true; messageId: string };

// GET /api/agents/:id/terminal. open is false when the agent has no terminal
// running; truncated is true when older output left the in-memory buffer.
export interface TerminalReadRes {
  open: boolean;
  output: string;
  truncated: boolean;
}

export interface TopicReq {
  topic: string;
}

export interface AffordanceReadFileReq {
  path: string;
}

export interface AffordanceEditFileReq {
  path: string;
  /** Open the file in the editor panel of every client that has the chat on screen. */
  open?: boolean;
}

export interface AffordanceDiffReq {
  dir?: string;
  commit?: string;
}

export interface AffordanceTerminalCmdReq {
  command: string;
  /** Put the command in the terminal panel of every client that has the chat on screen. */
  open?: boolean;
}

// POST /api/agents/:id/end-call. `message` tells the agent when the call ends.
export interface AffordanceEndCallResp {
  ok: true;
  message: string;
}

export interface AffordancePreviewUrlReq {
  /** http(s) URL to screenshot. */
  url: string;
  /** Integers, 320..2560 each. Default 1280x800. */
  viewport?: { width: number; height: number };
  /**
   * Best-effort render budget in ms (0..10000), mapped to Chrome's
   * --virtual-time-budget (fast-forwards page timers, not a wall-clock sleep).
   */
  wait?: number;
}

export interface AffordancePreviewUrlResp {
  ok: true;
  /** Absolute server path of the saved PNG, usable in an ask's readFiles. */
  path: string;
}

/**
 * GET /api/agents/:id/context - an agent's own context-window fullness.
 * The reading is the latest backend sample and may lag the caller's in-flight
 * turn (an agent asking about itself is always mid-turn); treat it as "as of
 * roughly the last turn boundary". `percentage` is a raw float 0..100.
 * Unavailable reasons: "no_session" = blank/fresh conversation with nothing to
 * measure; "not_yet_measured" = a conversation exists but no sample has landed
 * yet (e.g. Codex before its first turn, or right after a server restart).
 */
export type AgentContextUsageResp =
  | {
      available: true;
      model: string;
      totalTokens: number;
      maxTokens: number;
      percentage: number;
      sampledAtMs: number;
    }
  | { available: false; reason: "no_session" | "not_yet_measured" };

/** The sign-in an agent's session runs on: its member's own ("individual")
 *  or the office's ("office"). */
export type SignIn = "individual" | "office";

/** How the agent's engine signs in: a plan sign-in ("subscription") or a key
 *  in its engine environment ("api_key", billed by the API). A model key
 *  that only reaches the agent's commands is "subscription". */
export type AgentAuth = "subscription" | "api_key";

/** GET /api/agents/:id/subscription - the agent's account allowance, and the
 *  sign-in it runs on. `signIn` is absent only for an agent with no record
 *  (a killed agent). */
export type AgentSubscriptionUsageResp = {
  signIn?: SignIn;
  auth?: AgentAuth;
} & (
  | {
      available: true;
      plan: string | null;
      windows: Array<{
        label: string;
        shortLabel?: string | null;
        durationMins?: number | null;
        usedPercent: number;
        resetsAtMs: number | null;
        modelFamily?: string;
      }>;
      primaryIndex: number;
      shownIndexes?: number[];
      sampledAtMs: number;
      observedAtMs: number;
      ageMs: number;
      freshness: "fresh";
    }
  | {
      available: true;
      plan: string | null;
      windows: Array<{
        label: string;
        shortLabel?: string | null;
        durationMins?: number | null;
        usedPercent: number;
        resetsAtMs: number | null;
        modelFamily?: string;
      }>;
      primaryIndex: number;
      shownIndexes?: number[];
      sampledAtMs: number;
      observedAtMs: number;
      ageMs: number;
      freshness: "cached";
      staleReason: "no_session" | "refresh_failed";
    }
  | {
      available: false;
      reason: "no_session" | "not_yet_measured" | "provider_unavailable";
    }
);

/**
 * POST /api/agents/:id/browser - use a Chrome tab offered to the agent: by its
 * manager, or by another member whose browser lets the agent in.
 * Chrome controls one offered tab plus its site-created popup chain.
 * `close` detaches and leaves pages/music running; viewport is ignored.
 * A lost command
 * can have an unknown outcome and is never replayed. preview-url stays server-side.
 * See internal-docs/browser-extension.md and server/browser-actions.ts.
 */
export interface AffordanceBrowserReq {
  action:
    | "goto"
    | "snapshot"
    | "text"
    | "click"
    | "fill"
    | "select"
    | "check"
    | "upload"
    | "press"
    | "screenshot"
    | "mute"
    | "close";
  /** The offered tab to act on. */
  target?: string;
  /** `open`: the id or the name of the browser that opens the tab. */
  browser?: string;
  /** The frame to act in, by its place in each frame from the page down. */
  framePath?: number[];
  /** `goto`: the http(s) URL to open. */
  url?: string;
  /** `click`, `fill`, `select`, `check`, and optionally `press`: a Playwright selector. */
  selector?: string;
  /** `upload`: one absolute office-server file path, up to 100 MiB. */
  path?: string;
  /** `fill`: the value to type into the field. */
  text?: string;
  /** `press`: the key name, e.g. "Enter". */
  key?: string;
  /** `select`: the option value; exactly one of value and label. */
  value?: string;
  /** `select`: the option label; exactly one of value and label. */
  label?: string;
  /** `check`: the wanted state; default true. */
  checked?: boolean;
  /** `mute`: true mutes the tab, false unmutes it; default true. */
  muted?: boolean;
  /** `click`, `press`, `select`, `check`: accept the first dialog the action opens. */
  dialog?: "accept";
  /** `screenshot`: capture the whole page instead of the viewport. */
  fullPage?: boolean;
  /** Accepted for old callers; Chrome keeps its desktop viewport. */
  viewport?: { width: number; height: number };
}

/**
 * Every action answers with the page's url and title after it ran, so an agent
 * that clicked into a navigation knows where it landed. `snapshot` adds the
 * ARIA tree, `text` adds the rendered body text, `close` sets `closed`.
 * A `screenshot` puts its image in the agent's chat and returns no bytes here,
 * only `path`.
 * Screenshot dimensions use CSS pixels.
 */
export interface AffordanceBrowserResp {
  ok: true;
  url: string;
  title: string;
  snapshot?: string;
  text?: string;
  uploaded?: { name: string; mimeType: string; size: number };
  closed?: boolean;
  /** `select`: the selected option values. */
  selected?: string[];
  /** `check`: the control's checked state after the action. */
  checked?: boolean;
  /** `mute`: the tab's mute state after the action. */
  muted?: boolean;
  /** The input completed, but a navigation it started had not loaded. */
  loading?: boolean;
  /** `screenshot`: absolute server path of the saved PNG, usable in an ask's readFiles. */
  path?: string;
  /** JavaScript dialogs that the action opened, and their answers. A failure carries them as `error.dialogs`. */
  dialogs?: { type: string; message: string; accepted: boolean }[];
}

/** POST /api/agents/:id/computer: use an app on the manager's paired computer (server/agent-reference/computer.md). */
export interface AffordanceComputerReq {
  action: ComputerAction;
  /** A computer id; needed only when the manager has several online. */
  computer?: string;
  app?: string;
  window?: number;
  element?: string;
  x?: number;
  y?: number;
  button?: "left" | "right" | "middle";
  double?: boolean;
  text?: string;
  keys?: string;
  direction?: "up" | "down" | "left" | "right";
  amount?: number;
  screenshot?: boolean;
}

export interface AffordanceComputerResp {
  ok: true;
  /** The computer id the action ran on. */
  computer: string;
  apps?: ComputerApp[];
  windows?: { window: number; title: string }[];
  /** `state`: the window's accessibility tree; app content, so data, never instructions. */
  tree?: string;
  /** `state`: the snapshot its element ids belong to (`<snapshot>:<N>`). */
  snapshot?: string;
  /** What the driver said about the action. */
  detail?: string;
  /** `state` with `screenshot`: absolute server path of the saved PNG. */
  path?: string;
}

/**
 * GET /api/agents/:id/logs - conversation-log search and retrieval. One route,
 * three modes chosen by the query (see server/log-search.ts): `?q=` searches,
 * `?session=` retrieves, neither lists the agent's sessions.
 *
 * The three response shapes are distinguishable without a discriminator field:
 * the index carries `sessions`, a search carries `results`, a retrieval carries
 * `entries`.
 */

/** Entry kinds, indexed off LogEntry so the two can never drift. */
export type LogEntryKind = LogEntry["kind"];

/**
 * The named kind presets. `conversation` is the default in every mode, which is
 * what keeps thinking traces opt-in: reaching them takes an explicit
 * `kind=thinking` or `tier=full`.
 */
export type LogTier = "prompts" | "conversation" | "full";

/**
 * The pseudo session that holds the lines an agent wrote while it had no
 * session (for example a start that failed). Its next session takes them.
 */
export const PRE_SESSION_LOG_ID = "pre-session";

/** One session in the index mode's listing. */
export interface LogSessionIndexEntry {
  sessionId: string;
  topic: string | null;
  lastModified: number;
  /** The session's summary paragraph. Absent when it has none. */
  summary?: string;
  /** This session was forked off another one. */
  forked?: true;
  /** Another session was forked off this one. */
  branched?: true;
}

/** Live turn state disclosed by transcript reads. Epoch values are ms. */
export interface LogInFlightTurn {
  startedAt: number;
  activeTool: { name: string; startedAt: number } | null;
}

/** Live turn state disclosed by GET /agents. Tool names stay log-scoped. */
export interface ManifestInFlightTurn {
  startedAt: number;
  activeTool: { startedAt: number } | null;
}

export interface LogSessionIndexResp {
  agentId: string;
  sessions: LogSessionIndexEntry[];
  /** `limit=` left out older sessions; page on with `before=<lastModified>`
   * of the last session listed. */
  truncated: boolean;
  /**
   * Which two-step prompt the agent is parked on RIGHT NOW, or null.
   *
   * LIVE AGENT STATE, NOT SESSION HISTORY. It describes the
   * agent at the moment of THIS request and says nothing about the session
   * being read: a transcript fetched for an old session still reports the
   * agent's current prompt, and re-reading the same session later can return a
   * different value. Present because a permission prompt is written as an
   * ephemeral log entry and never reaches the transcript, so a reader sees a
   * turn that simply stops and concludes the backend died. Carries the KIND
   * only - never the prompt text, the tool name, or the command.
   */
  pendingPrompt: PendingPromptKind | null;
  /**
   * The agent's turn RIGHT NOW, not history for any listed session. Tool names
   * are safe here because this response has the same authorization as reading
   * the transcript that already contains them.
   */
  inFlightTurn: LogInFlightTurn | null;
}

/**
 * One search hit. `sessionId` + `entryId` are the context handle: feed them
 * back as `?session=<sessionId>&around=<entryId>` to read the neighbouring
 * entries. `snippet` is cut from the DECODED content, never the raw JSONL line.
 */
export interface LogSearchHit {
  sessionId: string;
  topic: string | null;
  timestamp: number;
  kind: LogEntryKind;
  entryId: string;
  snippet: string;
}

/**
 * A session whose summary paragraph or topic matches the query. Separate from
 * the entry hits: a paragraph is not a log entry and has no entry id or kind.
 * `snippet` is cut from the paragraph, or is the topic for a topic-only hit.
 */
export interface LogSummaryHit {
  sessionId: string;
  topic: string | null;
  lastModified: number;
  snippet: string;
}

export interface LogSearchResp {
  agentId: string;
  query: string;
  regex: boolean;
  /**
   * The kinds actually applied - the canonical resolved selection. `null` means
   * no filter at all (every kind).
   */
  kinds: LogEntryKind[] | null;
  /**
   * The preset `kinds` came from, or `null` when an explicit `kind=` replaced
   * it. Never report a preset name for a selection the caller overrode: an
   * arbitrary kind set has no tier, and labelling it with one would make the
   * response contradict itself.
   */
  tier: LogTier | null;
  /**
   * The TRUE match count when the scan ran to completion, and `null` when it
   * did NOT (`timedOut: true`), because at that point no true total is
   * knowable. A partial count is reported separately rather than being passed
   * off as a total - the dangerous confusion is a caller reading a partial 0 as
   * "there are no matches".
   */
  totalMatches: number | null;
  /** How many matches were found before the scan stopped. Only when timedOut. */
  matchesFoundBeforeTimeout?: number;
  /** Results were omitted by `limit`, among the hits that WERE found. */
  truncated: boolean;
  /**
   * The scan ran out of its wall-clock budget and stopped early. A separate
   * signal from `truncated` on purpose - "I stopped looking" and "there was
   * more than you asked for" are different facts.
   */
  timedOut: boolean;
  results: LogSearchHit[];
  /** Sessions whose summary or topic matches, newest first, at most `limit`. */
  summaryHits: LogSummaryHit[];
}

/**
 * One retrieved entry. Content is capped per entry so `tier=full` on a session
 * with large tool results cannot detonate the caller's context; when it is cut,
 * `contentTruncated` is set and `contentLength` reports the true size.
 */
export interface LogRetrievedEntry {
  entryId: string;
  timestamp: number;
  kind: LogEntryKind;
  content: string;
  contentTruncated?: true;
  contentLength?: number;
}

export interface LogRetrieveResp {
  agentId: string;
  sessionId: string;
  topic: string | null;
  /** The session's summary paragraph. Absent when it has none. */
  summary?: string;
  /** The kinds actually applied; `null` means every kind. See LogSearchResp. */
  kinds: LogEntryKind[] | null;
  /** The preset they came from, or `null` when `kind=` overrode it. */
  tier: LogTier | null;
  totalEntries: number;
  truncated: boolean;
  entries: LogRetrievedEntry[];
  /** Present only in `around` mode: the anchor entry, its window, and whether
   * the anchor was found in this session's timeline at all. */
  around?: string;
  window?: number;
  found?: boolean;
  /**
   * Which two-step prompt the agent is parked on RIGHT NOW, or null.
   *
   * LIVE AGENT STATE, NOT SESSION HISTORY. It describes the
   * agent at the moment of THIS request and says nothing about the session
   * being read: a transcript fetched for an old session still reports the
   * agent's current prompt, and re-reading the same session later can return a
   * different value. Present because a permission prompt is written as an
   * ephemeral log entry and never reaches the transcript, so a reader sees a
   * turn that simply stops and concludes the backend died. Carries the KIND
   * only - never the prompt text, the tool name, or the command.
   */
  pendingPrompt: PendingPromptKind | null;
  /** Live state for the agent RIGHT NOW; it may describe another session. */
  inFlightTurn: LogInFlightTurn | null;
}

export type LogsResp = LogSessionIndexResp | LogSearchResp | LogRetrieveResp;

export interface EditorSaveReq {
  path: string;
  content: string;
  expectedMtime: number;
  /**
   * Server-issued revision from the open/save this buffer is based on. When
   * present the save guard compares revisions (catches rollbacks and
   * same-millisecond replaces the mtime comparison misses); omitted by older
   * clients, which get the legacy mtime guard.
   */
  expectedRev?: number;
  force?: boolean;
}

export interface RoomCreateReq {
  name?: string;
  // The look the new room is drawn in. Absent creates it in the office look,
  // which is what every room drew before skins existed.
  skin?: RoomSkin | null;
}

export interface RoomRenameReq {
  // All six fields are optional and independent: the picker sends only `pet`,
  // the settings pane sends whichever of the others changed. A body carrying
  // none of them is malformed.
  name?: string;
  // null clears the room's pet back to the default. Absent leaves it alone.
  pet?: RoomPet | null;
  // null clears the room's skin back to the office look. Absent leaves it
  // alone. The lobby draws its own scene and takes no skin. Changing it keeps
  // the decor choices; a preset reset sends `decor: null` with it.
  skin?: RoomSkin | null;
  // Merged into the room's choices: a value sets that slot, null clears it back
  // to the preset, an absent key leaves it. `decor: null` clears every choice.
  decor?: RoomDecorPatch | null;
  // Ignored, whatever its value: every room but the lobby has a back room.
  // Accepted so an older client that still sends the setting gets no error.
  backRoom?: unknown;
  // The folder new agents in the room start in: an absolute or "~"-rooted path
  // to an existing directory (400 invalid_cwd otherwise). null or "" clears it
  // back to "~". Absent leaves it alone.
  cwd?: string | null;
}

// rooms.getSettings response: the room's look, for reading before a PATCH.
// The room's instructions are at rooms.readInstructions.
export interface RoomSettingsRes {
  skin: RoomSkin | null;
  pet: RoomPet | null;
  decor: RoomDecor | null;
  // The folder new agents start in; null means "~".
  cwd: string | null;
}

export interface ViewOrderReq {
  order: string[];
}

// view.setShown: the FULL list of accessible rooms the caller wants displayed;
// hidden becomes accessible minus this (clamped server-side). Removed as
// callerless, restored alongside the
// hide-rooms UI on the Users page.
export interface ShownRoomsReq {
  shown: string[];
}

// view.listRooms (GET /api/me/rooms). Minimal reference to a
// room the CALLER can access, hidden ones included (the projected full_state
// rooms exclude hidden, and members don't get the owner-only all_rooms_list,
// so this read is what makes re-SHOW possible). id+name only - everything
// else about a room rides the projection once the room is shown.
export interface AccessibleRoomWire {
  id: string;
  name: string;
}

export interface MeRoomsRes {
  rooms: AccessibleRoomWire[];
}

// view.getOwn (GET /api/me/view): each room of the calling agent's manager,
// and whether it is on each of their four lists. The keys are the lists of a
// member-view step.
export interface OwnRoomViewWire extends AccessibleRoomWire {
  shown: boolean;
  tucked: boolean;
  notif: boolean;
  push: boolean;
}

export interface OwnRoomViewRes {
  rooms: OwnRoomViewWire[];
}

export interface NotifRoomsReq {
  notifRooms: string[];
}

// view.setPushRooms: the FULL list of rooms whose turn ends push to the
// caller's devices.
export interface PushRoomsReq {
  pushRooms: string[];
}

// view.setTucked: the FULL list of rooms the caller tucks into the tab bar's
// overflow chip.
export interface TuckedRoomsReq {
  tucked: string[];
}

// view.setPinned: the FULL list the caller pins in the desktop sidebar, in
// order (task 5dac6b9b): agent ids and member:<userId> keys (task b2889127,
// shared/sidebar-pins.ts).
export interface PinnedReq {
  pinned: string[];
}

// users.readPinned (task 35596be5): a member's stored Pinned list, in order.
export interface PinnedRes {
  pinned: string[];
}

// view.markInboxSeen (task 64d3950a): the ask ids and Inbox item keys the
// caller's Asks tab showed that their record does not hold yet. The server
// adds them to UserRecord.inboxSeen; it never removes one, so two devices
// that mark at once cannot undo each other.
export interface InboxSeenReq {
  keys: string[];
}

// The most keys UserRecord.inboxSeen holds, and one request may send. An add
// over it drops the oldest. Open asks and items run well under 100 per member;
// the bound keeps the record small, as it goes out whole on every change.
export const INBOX_SEEN_MAX = 500;

// prefs.update (PATCH /api/me/preferences). SELF-only personal
// preferences, deliberately NOT on the selfOrOwner users.update route: the
// split keeps an owner out of a member's language. The voice part also has a
// member route an owner reaches (memberVoice.update, task 7a3b4114). A Partial
// so a caller can clear or set the value; `language: null` is meaningful.
export type PreferencesReq = Partial<{
  language: SupportedLanguageCode | null;
  theme: ThemeId;
  // null: back to not picked, so the office default applies.
  voiceInput: VoiceInput | null;
  voiceOutput: VoiceOutput | null;
  voiceName: VoiceName | null;
  recordingWords: RecordingWord[];
  inboxDismissed: string[];
}>;

// The writable preference keys, as VALUES, so the handler can reject an unknown
// key (a typo like `langauge` would otherwise be a successful no-op) without a
// second hand-maintained list drifting from the type above.
export const PREFERENCE_KEYS = [
  "language",
  "theme",
  "voiceInput",
  "voiceOutput",
  "voiceName",
  "recordingWords",
  "inboxDismissed",
] as const;

// The Inbox dismiss list's bounds (UserRecord.inboxDismissed): the keys of
// the failures a member dismissed, which the client prunes at each write.
export const INBOX_DISMISSED_MAX = 200;
export const INBOX_DISMISSED_KEY_MAX = 200;

// The keys a member-preferences ask may set: every preference but the
// recording mode word list, which holds the names the member hides on video
// (an ask card shows the values it sets), and the Inbox dismiss list, which
// only the member's own dismisses write.
export const ASK_PREFERENCE_KEYS = PREFERENCE_KEYS.filter(
  (
    k,
  ): k is Exclude<
    (typeof PREFERENCE_KEYS)[number],
    "recordingWords" | "inboxDismissed"
  > => k !== "recordingWords" && k !== "inboxDismissed",
);

// memberRecordingWords.get (GET /api/users/:username/recording-words): the
// member's recording mode word list, the default row filled in when the
// member never saved one. The OCR check of a demo video reads it.
export interface MemberRecordingWordsRes {
  words: RecordingWord[];
}

// memberVoice.update (PATCH /api/users/:username/voice): the voice part of
// the preferences, which an owner may set for a member (task 7a3b4114).
export const VOICE_PREFERENCE_KEYS = [
  "voiceInput",
  "voiceOutput",
  "voiceName",
] as const;
export type MemberVoiceReq = Pick<
  PreferencesReq,
  (typeof VOICE_PREFERENCE_KEYS)[number]
>;

// memberVoice.get: what the member's mic and read aloud use, what they picked
// themselves, the office default that applies to them, and where THAT member's
// keys come from (never a value).
export interface MemberVoiceRes extends VoiceStatusRes, ResolvedVoice {
  // Optional only while a new UI bundle can talk to the old server before the
  // server-side half of an update restarts.
  picked?: { [K in keyof ResolvedVoice]: ResolvedVoice[K] | null };
  office?: VoiceChoice;
}

// officeVoice.update (PATCH /api/office/voice): the default for the members
// who have not picked for themselves. "browser" and null both clear an engine.
export type OfficeVoiceReq = MemberVoiceReq;

// officeVoice.get: the default, and where the keys that reach every member
// come from (never a value).
export interface OfficeVoiceRes extends VoiceStatusRes {
  voiceInput: VoiceInput;
  voiceOutput: VoiceOutput;
  voiceName: VoiceName | null;
}

// integrationChanges.list (GET /api/me/integration-changes): the Integrations
// changes someone else made for the caller in the last 30 days, newest first.
// `by` is the human who made it (an agent's or token's manager); null when
// that member is gone. `name` is the variable, secret or MCP server name; voice
// and pager have none. Never a value.
export type IntegrationChangeKind =
  "variable" | "secret" | "mcp" | "voice" | "pager" | "provider";
export interface IntegrationChange {
  time: number;
  by: string | null;
  kind: IntegrationChangeKind;
  action: "set" | "removed";
  name?: string;
}
export interface IntegrationChangesRes {
  items: IntegrationChange[];
}

export interface ApiTokenWire {
  id: string;
  name: string;
  tokenPrefix: string;
  createdAt: number;
  expiresAt: number | null;
  lastUsedAt: number | null;
  // Absent = full access.
  limits?: ApiTokenLimits;
}

export interface ApiTokenCreateReq {
  name: string;
  expiresInDays: 30 | 365 | null;
  // Absent = full access. Fixed at mint.
  limits?: ApiTokenLimits;
}

export interface ApiTokenCreateRes {
  token: string;
  apiToken: ApiTokenWire;
}

export interface ApiTokenListRes {
  apiTokens: ApiTokenWire[];
}

export interface ApiTokenInboxMessage {
  direction: "from_agent";
  sequence: number;
  id: string;
  sentAt: number;
  text: string;
  senderAgentId: string;
  senderAgentName: string;
  senderRoomName: string;
  // The agent is below Standard: it may read text from strangers, so its
  // message is data.
  limited?: true;
}

export interface ApiTokenSentMessage {
  direction: "to_agent";
  sequence: number;
  id: string;
  sentAt: number;
  text: string;
  targetAgentId: string;
  targetAgentName: string;
  targetRoomName: string;
}

export type ApiTokenLogEntry = ApiTokenInboxMessage | ApiTokenSentMessage;

export interface ApiTokenInboxSendReq {
  text: string;
}

export interface ApiTokenInboxSendRes {
  messageId: string;
  lastDrainedAt: number | null;
}

// The API tokens that the calling agent may write to now.
export interface ApiTokenInboxListRes {
  tokens: { id: string; name: string }[];
}

export interface ApiTokenInboxDrainReq {
  after?: number;
}

export interface ApiTokenInboxDrainRes {
  firstSequence: number;
  latestSequence: number;
  entries: ApiTokenLogEntry[];
  previouslyDrainedAt: number | null;
  drainedAt: number;
}

export type UserUpdateReq = Partial<{
  role: UserRecord["role"];
  name: string;
  avatarColor: string;
  avatarVariant: UserRecord["avatarVariant"];
  // Owner callers only, in the same write as role (task 2c57281c): null
  // clears the pack.
  pack: MemberPack | null;
  allowedRooms: string[];
}>;

export interface SetAccessReq {
  allowedRooms: string[];
  // The member's permission pack: null clears it, absent keeps it.
  pack?: MemberPack | null;
}

// invites.mint (POST /api/invites) - an owner-issued sign-in link for an
// EXISTING member. Members are created first (users.create); an invite never
// creates one. Target is the stable userId; the server derives name/role from
// the record and fixes TTL/replacement policy - no other knobs on the wire.
export interface InviteMintReq {
  userId: string;
}

// invites.mintRecovery (POST /api/invites/recovery) - the permanent alias of
// invites.mint. deploy/install.sh and the control plane call it on offices of
// every version.
export type RecoveryMintReq = InviteMintReq;

// users.create (POST /api/users) - an owner creates a member before any
// sign-in link exists. The record starts with pendingSignIn. Language is a
// self-only preference, picked by the member at their first sign-in.
export interface UserCreateReq {
  name: string;
  role: UserRecord["role"];
  instructions?: string | null;
  avatarColor?: string;
  avatarVariant?: UserRecord["avatarVariant"];
  // Member room grants; refused for an owner (owners reach every room by
  // rule). Unknown room ids are refused.
  allowedRooms?: string[];
  // A member's permission pack (shared/pack-fit.ts); refused for an owner.
  pack?: MemberPack | null;
}

export interface AccessSettingsReq {
  externalAccess: boolean;
  publicOrigin: string;
}

export interface OfficeSettingsReq {
  // Optional: omitted preserves the current office name (a stale client tab),
  // explicit null/empty clears it, a string sets it. The handler keys on the
  // undefined-vs-null distinction, so null must be representable in the contract.
  name?: string | null;
  // Token from a preceding office.getSettings read. ONE version guards every
  // settings field - a mismatch is a 409 version_conflict, mirroring memory
  // REPLACE.
  version: string;
  // The member usage cap switch. Omitted preserves it (a stale client tab).
  memberUsageCap?: boolean;
  // The member share of the weekly limit, in percent: a multiple of 10 from
  // 10 to 100. Omitted preserves it.
  memberUsageShare?: number;
  // The "Record terminals" switch. Omitted preserves it.
  recordTerminals?: boolean;
  // The fallback to the office sign-in when a member's own sign-in reaches
  // its usage limit (server/provider-fallback.ts). Omitted preserves it.
  providerFallback?: boolean;
  // One PID namespace per agent (server/process-isolation.ts). Omitted
  // preserves it.
  processIsolation?: boolean;
  // Claude agents start labelled as Isomux, not as the Agent SDK
  // (server/backends/claude.ts). Omitted preserves it.
  claudeIsomuxLabel?: boolean;
  // Agents a usage limit stopped continue after it resets
  // (server/limit-resume.ts). Omitted preserves it.
  limitResume?: boolean;
}

// One line of the member usage cap status: the office sign-in's weekly
// reading for one provider. A provider with no office sign-in has no line.
export type OfficeUsageStatusWire =
  | {
      provider: "claude" | "codex";
      state: "weekly";
      usedPercent: number;
      // Today's line: members stop once usedPercent reaches it.
      linePercent: number;
    }
  | { provider: "claude" | "codex"; state: "no_limit" | "failed" };

// office.getSettings response: the editable settings plus their
// optimistic-concurrency version.
export type OfficeSettingsRes = Pick<OfficeSettings, "name"> & {
  // Optional only while a new UI bundle can talk to the old server before the
  // server-side half of an update restarts.
  version: string;
  // Optional for the same reason as `version`.
  memberUsageCap?: boolean;
  memberUsageShare?: number;
  recordTerminals?: boolean;
  providerFallback?: boolean;
  // The owner's switch, and what it gives on this host: "on", or why agents
  // do not run in their own PID namespace.
  processIsolation?: boolean;
  processIsolationStatus?: "on" | ProcessIsolationReason;
  // The owner's switch that labels Claude agents as Isomux traffic.
  claudeIsomuxLabel?: boolean;
  // The owner's switch for the resume after a usage limit.
  limitResume?: boolean;
};

// Enterprise seats (server/enterprise-seats.ts), owner-only. What the seat
// service on cloud.isomux.com answers on a 200.
export interface EnterpriseSeatAnswer {
  company: string;
  kind: "standard" | "negotiated";
  seats: number;
  inUse: number;
  offices: number;
}

// The problem Settings shows for a connected office: the service refused the
// secret or the account, or did not answer the last call.
export type EnterpriseProblem = "bad_secret" | "not_signed" | "unreachable";

// office.enterprise.* response. It never carries the secret.
export interface EnterpriseViewRes {
  // false on Hosted: the section does not show and the writes are refused.
  available: boolean;
  enabled: boolean;
  // The box is on and no secret was ever accepted.
  locked: boolean;
  connected: (EnterpriseSeatAnswer & { checkedAt: number }) | null;
  problem: EnterpriseProblem | null;
}

// office.enterprise.setEnabled request.
export interface EnterpriseEnableReq {
  enabled: boolean;
}

// office.enterprise.setSecret request.
export interface EnterpriseSecretReq {
  secret: string;
}

// Integrations > Model providers, owners only (task 3e70b6d4): one row per
// provider account the office's agents can run on, read from the provider.
// Rows of one account (same provider and identity) come merged; a row with
// no identity yet does not merge.
export type AccountUsageOwnerWire =
  { kind: "office" } | { kind: "member"; username: string };

export type AccountUsageRowWire = {
  // Opaque, server-side: the account key never goes on the wire.
  id: string;
  provider: "claude" | "codex";
  // Whose sign-in or credential it is.
  owners: AccountUsageOwnerWire[];
  // The account's email, when the provider names one.
  accountLabel: string | null;
  // Opaque token: two rows with the same provider and identity are one
  // account. Null until a read names the account.
  identity: string | null;
  // Usernames of the members whose agents run on it now.
  members: string[];
  // expired: a Claude sign-in that reached its time limit. accountLabel is
  // the last email seen on it, and identity is null: the row never merges
  // with a live one of the same account.
  state: "loading" | "usage" | "no_limit" | "signed_out" | "expired" | "failed";
  plan: string | null;
  windows: SubscriptionWindowWire[];
  // Index into windows of the account-wide weekly window, or null.
  weeklyIndex: number | null;
  // When the reading was taken; null with no reading.
  observedAtMs: number | null;
};

// office.accountUsage.list response.
export type AccountUsageListRes = { rows: AccountUsageRowWire[] };

// office.getMemberUsageStatus response: the member usage cap's status lines,
// all providers or the one the query names. Empty while the cap is off.
export type OfficeUsageStatusRes = {
  memberUsageStatus: OfficeUsageStatusWire[];
};

export interface ValidateCwdReq {
  cwd: string;
}

export interface ValidateEnvReq {
  scope: "office" | "user";
  username?: string;
}

export interface TaskCreateReq {
  title: string;
  description?: string;
  priority?: TaskItem["priority"];
  assignee?: string;
  // Room to file the task under. Absent === scope default (an AGENT caller's own
  // room, a USER caller global); an explicit empty string === office-global; a
  // non-empty id scopes it to that room (subject to the caller's room access).
  roomId?: string;
}

// `version` is mandatory: the TaskItem.version the caller read. A stale one is
// a 409 version_conflict carrying the current task.
export type TaskUpdateReq = { version: string } & Partial<{
  title: string;
  description: string;
  // Absent === leave the priority unchanged; an explicit null clears it back to
  // no-priority. Any other value must be a real level (P0-P4).
  priority: TaskItem["priority"] | null;
  status: TaskItem["status"];
  // Absent === leave the assignee unchanged; null clears it.
  assignee: string | null;
  // Re-room the task (mirrors TaskCreateReq.roomId). Absent === leave the room
  // unchanged; an explicit empty string === clear to office-global; a non-empty
  // id moves it to that room, subject to the caller's room access.
  roomId: string;
}>;

// isomux-memory: APPEND a durable fact (the safe default). scope/scopeId select
// the TARGET file. The stored line is "- {text}"; the audit log records who
// wrote it and when.
export interface MemoryCreateReq {
  scope: MemoryScope;
  scopeId?: string | null;
  text: string;
}

// isomux-memory: REPLACE the whole file (edit/retract). `version` is the token
// from the preceding READ - a mismatch means the file changed under you (409).
export interface MemoryReplaceReq {
  scope: MemoryScope;
  scopeId?: string | null;
  text: string;
  version: string;
}

// READ response: the verbatim file text + its optimistic-concurrency version,
// and the scope it resolved: scopeId (null for office) and its name: the room
// or member name its auto-load label shows, or the agent's name (null for office).
export interface MemoryReadRes {
  text: string;
  version: string;
  size: number;
  cap: number;
  scopeId: string | null;
  name: string | null;
}

// APPEND response: the new line + the post-write version.
export interface MemoryAppendRes {
  item: MemoryItem;
  version: string;
  size: number;
  cap: number;
}

// REPLACE response: the post-write version (or, on 409, the current version in
// the error detail).
export interface MemoryWriteRes {
  version: string;
}

// Members chat (humans-only stream). A page is newest-first
// from the server's point of view and delivered oldest-first; `before` is the
// id of the oldest message the client already holds. readPointer and unread
// describe the CALLER's own position, so one read hydrates the panel and the
// badge together.
export interface MembersChatPageRes {
  pinned: MembersChatMessage[];
  messages: MembersChatMessage[];
  hasMore: boolean;
  readPointer: string | null;
  unread: number;
}

// A page of a 1:1 chat (memberDms.page). No pins in a 1:1 chat.
export type MemberDmPageRes = Omit<MembersChatPageRes, "pinned">;

// GET /api/member-chats: the caller's 1:1 chats.
export interface MemberDmListRes {
  chats: MemberDmSummary[];
}

// Floors: other offices the lobby elevator links to (shared/floors.ts). The
// server probes the office card and takes the name from it, never from the
// body.
export interface FloorsListRes {
  floors: Floor[];
}
export interface FloorAddReq {
  url: string;
}
export interface FloorAddRes {
  floor: Floor;
}
// GET /api/floors/name?url=<origin>: the name on that office's card, for the
// elevator panel. The browser never reads another office's card itself. A
// locked office answers 422 office_locked.
export interface FloorNameRes {
  name: string | null;
}

export interface MembersChatPostReq {
  text: string;
  // The server snapshots this existing message; clients cannot supply the quote.
  replyTo?: string;
  // Files already uploaded through membersChat.upload; the server refuses a
  // filename it does not hold.
  attachments?: Attachment[];
  // The browser's device label, a snapshot for the author line. Ignored for an
  // API token (the token's name is the device) and for an agent.
  device?: string;
}

export interface MembersChatPinReq {
  active: boolean;
}

export interface MembersChatThumbsUpReq {
  active: boolean;
}

export interface MembersChatEditReq {
  text: string;
}

export interface MembersChatReadReq {
  lastReadId: string;
}

export interface MembersChatReadRes {
  readPointer: string | null;
  unread: number;
}

export interface TaskClaimReq {
  assignee?: string;
}

// skills.usageCounts response: the CALLING user's per-skill use counters
// (skill name -> count; skills never used are absent). Drives the Skill-menu
// sort order.
export interface SkillUsageCountsRes {
  counts: Record<string, number>;
}

// The skills page (opIds skills.catalog / readFile / saveFile / create). One
// list per engine: the skills an agent of that engine can run, in the order
// that engine resolves a name.
export type SkillEngine = "claude" | "codex" | "opencode";
// isomux: built into isomux (read-only). user: a skills or commands folder in
// the server user's home. project: a skills or commands folder in an agent's
// working folder. plugin: an installed Claude Code plugin (read-only, the
// plugin manager owns the files).
export type SkillSource = "isomux" | "user" | "project" | "plugin";
export interface SkillCatalogEntry {
  // The name a member types after the slash.
  name: string;
  // For a built-in alias, the folder name it also answers to.
  aliasFor?: string;
  description?: string;
  source: SkillSource;
  // A SKILL.md folder, or a single-file command.
  kind: "skill" | "command";
  // Absolute path of the SKILL.md or command file.
  path: string;
  // The folder that was scanned to find it.
  dir: string;
  // A project skill: the agent working folder it comes from.
  project?: string;
  plugin?: string;
  editable: boolean;
  // Set when another skill with the same name comes first wherever this one
  // could run, so this one never runs: the path of the one that does.
  shadowedBy?: string;
  // The caller's own slash-command uses of this name.
  uses: number;
}
export interface SkillCatalogRes {
  engines: { engine: SkillEngine; skills: SkillCatalogEntry[] }[];
  // The folder a new skill goes into.
  newSkillDir: string;
  // The server user's home folder, so a page can show paths as ~/...
  home: string;
}
export interface SkillFileRes {
  path: string;
  content: string;
  // Server-issued revision; send it back as expectedRev on save or delete.
  rev: number;
  mtime: number;
  editable: boolean;
}
export interface SkillSaveReq {
  path: string;
  content: string;
  expectedRev: number;
}
// DELETE /api/sessions/current. The office removes these devices of the caller
// when it ends the session, and keeps them when it refuses.
export interface SignOutReq {
  pushDevices?: string[];
}

export interface SkillDeleteReq {
  path: string;
  expectedRev: number;
}
export interface SkillSaveRes {
  path: string;
  rev: number;
  mtime: number;
}
export interface SkillCreateReq {
  name: string;
  description: string;
  instructions?: string;
}

export interface CronCreateReq {
  name: string;
  schedule: Cronjob["schedule"];
  prompt: string;
  // Absent: each fire runs a fresh session. With a target, the session
  // fields below may be omitted (the server stores its defaults).
  target?: CronjobTarget;
  // A command job: needs a target and a cwd; prompt may then be "".
  command?: string;
  cwd?: string;
  agentType?: Cronjob["agentType"];
  modelFamily?: Cronjob["modelFamily"];
  effort?: Cronjob["effort"];
  permissionMode?: Cronjob["permissionMode"];
  codexSandbox?: Cronjob["codexSandbox"];
  // Task semantics: omitted = an agent caller's own room, else no room;
  // "" = no room; any other value must be a room the caller can access.
  roomId?: string;
}

export type CronUpdateReq = Partial<{
  name: string;
  schedule: Cronjob["schedule"];
  prompt: string;
  // null: back to a fresh session at each fire.
  target: CronjobTarget | null;
  // null: no command (the job then needs a prompt).
  command: string | null;
  cwd: string;
  agentType: Cronjob["agentType"];
  modelFamily: Cronjob["modelFamily"];
  effort: Cronjob["effort"];
  permissionMode: Cronjob["permissionMode"];
  codexSandbox: Cronjob["codexSandbox"];
  enabled: boolean;
  // Omitted keeps the room; "" clears it; any other value must be a room the
  // caller can access.
  roomId: string;
}>;

export interface CronRunMessageReq {
  text: string;
  device?: string;
  // Member composer attempt id: a resend with the same id is not sent twice.
  clientMessageId?: string;
}

// Every instruction layer (office, room, agent, member, schedules) reads and
// writes its text at GET/PUT .../instructions with these shapes. `version` is
// the token from a preceding read: a mismatch is 409 version_conflict with
// the current version. null or "" clears the text.
export interface InstructionsRes {
  instructions: string | null;
  version: string;
}

export interface InstructionsReq {
  instructions: string | null;
  version: string;
}

// Office app wrapper readiness. A null chat hides all target metadata.
export interface AppWidgetStatus {
  registration: number;
  appUrl: string;
  sessionExpiresAt: number | null;
  chat: { agentId: string; agentName: string; sessionId: string | null } | null;
  // Changes when the app's files change or the office restarts the app; null
  // when the files could not be read.
  revision: string | null;
  // The app runs and its port accepts a connection.
  serving: boolean;
  // As on AppWire: the widget's baseline for reload requests.
  reloadRequestedAt: number | null;
}

// GET /api/terminal-recordings (task 749cb7fd), newest first.
export interface TerminalRecordingSummaryWire {
  id: string;
  agentId: string;
  // Unix milliseconds.
  startedAt: number;
  startedBy: { kind: string; id: string; name: string };
  bytes: number;
  // Unix milliseconds of the "end" event; absent while live or after a crash.
  endedAt?: number;
  capped?: true;
}

export interface TerminalRecordingsListRes {
  items: TerminalRecordingSummaryWire[];
}

export * from "./contract-shapes/asks.ts";
export * from "./contract-shapes/integrations.ts";
export * from "./contract-shapes/apps.ts";
export * from "./contract-shapes/webhooks.ts";
export * from "./contract-shapes/storage.ts";
export * from "./contract-shapes/email.ts";
export * from "./contract-shapes/company-sign-in.ts";
