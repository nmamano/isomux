// Agents: state, outfit, permission modes, capabilities, queue, usage, AgentInfo,
// sessions and skills.
// Imported through shared/types.ts.

import type { AgentAccess } from "../agent-access.ts";
import type { AgentAuth, SignIn } from "../contract-shapes.ts";
import type { LogPart } from "../i18n/log-message.ts";
import type { Animal } from "../outfit-options.ts";
import type { AgentVoiceNames } from "../voice.ts";
import type { AskRef } from "./asks.ts";
import type { Attachment } from "./chat.ts";
import { claudeFamilySupportsAutoPermission } from "./models.ts";
import type { ClaudeFamilyModels, EffortLevel } from "./models.ts";

export type AgentState =
  | "idle"
  | "thinking"
  | "tool_executing"
  | "waiting_for_response"
  | "error"
  | "stopped";

// The two-step prompts an agent can be parked on, waiting for a chat reply that
// is read as the answer. `state` cannot express this: all of them
// park the agent at `waiting_for_response`, which is also where an agent that
// merely finished its turn sits. See AgentInfo.pendingPrompt.
export type PendingPromptKind =
  "permission" | "resume" | "model" | "effort" | "cronjob";

export type AgentChoiceInteractionKind =
  "permission" | "resume" | "model" | "effort" | "cronjob";

export interface AgentChoiceInteraction {
  id: string;
  agentId: string;
  kind: AgentChoiceInteractionKind;
  // English. `message` carries the same text as keys for each reader's
  // language (task c37a7365); a client that does not read it shows these.
  title: string;
  instruction: string;
  message?: { title?: LogPart[]; instruction?: LogPart[] };
  choices: {
    value: string;
    label: string;
    description?: string;
    current?: boolean;
    message?: { label?: LogPart[]; description?: LogPart[] };
  }[];
  // A permission interaction only: what the chat shows above its card, so
  // the Inbox card is answered with the same facts (task ddf02829). The
  // backend's reason, and the tool input summary (permissionInputSummary:
  // a Bash command, a file path). Redacted, as log text is.
  permission?: { description?: string; input: Record<string, string> };
}

export interface AgentOutfit {
  costume?:
    | "none"
    | "doctor"
    | "police"
    | "firefighter"
    | "chef"
    | "construction"
    | "astronaut";
  hat: "none" | "cap" | "beanie" | "bow" | "headband";
  color: string; // shirt color hex
  hair: string; // hair color hex
  hairStyle:
    "short" | "long" | "ponytail" | "bun" | "pigtails" | "curly" | "bald";
  skin: string; // skin color hex
  beard: "none" | "stubble" | "full" | "goatee" | "mustache";
  accessory: "glasses" | "headphones" | "bow_tie" | "tie" | "earrings" | null;
  // An animal head in place of the human head, hair and beard (ANIMALS in
  // shared/outfit-options.ts). Absent means a human head.
  animal?: Animal;
}

// Agent engine. An agent is spawned with one of these, but its engine isn't
// frozen: it's a projection of the active conversation. Each session records the
// engine it ran under (sessions.json), so resuming a session restores its engine
// and starting a new conversation can target a different one. The edit dialog
// shows the current engine read-only; switching happens via resume / new
// conversation, not by editing this field.
export type AgentBackendType = "claude" | "codex" | "opencode";

// Engine names are proper nouns and stay as they are in every language.
export const ENGINE_NAMES: Record<AgentBackendType, string> = {
  claude: "Claude",
  codex: "Codex",
  opencode: "OpenCode",
};

// Claude's 4-mode permission enum.
export type ClaudePermissionMode =
  "default" | "acceptEdits" | "bypassPermissions" | "auto";

// Codex's AskForApproval enum (the four string variants - the experimental
// `granular` object variant is deferred per the spec).
export type CodexApprovalPolicy =
  "untrusted" | "on-request" | "on-failure" | "never";

// Codex's SandboxMode enum.
export type CodexSandboxMode =
  "read-only" | "workspace-write" | "danger-full-access";

// The sandbox a Codex agent or schedule with no stored codexSandbox runs with.
export const CODEX_DEFAULT_SANDBOX: CodexSandboxMode = "danger-full-access";

// Union of all backend permission/approval modes. UI uses agentType to
// pick which set is valid.
export type AgentPermissionMode = ClaudePermissionMode | CodexApprovalPolicy;

// Static per-backend capability flags. Embedded in AgentInfo so the UI can
// hide affordances without knowing about specific backends - e.g. greying
// out the "branch" button when capabilities.fork is false. Same shape used
// internally by the Backend interface (server/backends/types.ts re-exports
// it as BackendCapabilities for symmetry).
export interface AgentCapabilities {
  fork: boolean;
  hooks: boolean;
  skills: boolean;
  canUseTool: boolean;
  topicGen: boolean;
  edit: boolean;
  mcp: boolean;
  // The engine reports context use and a compaction point the automatic
  // handoff can act on (internal-docs/auto-handoff-design.md).
  autoHandoff: boolean;
  // The engine reports when a usage limit stopped a turn and when the limit
  // resets, so the agent can resume after the reset (server/limit-resume.ts).
  limitResume: boolean;
}

// All-capabilities-on default. Real server-spawned agents pull capabilities
// from their Backend impl; this fallback is for demo-state fixtures and any
// other shared-code path that needs to instantiate an AgentInfo without
// reaching into the server-side Backend registry.
export const DEFAULT_AGENT_CAPABILITIES: AgentCapabilities = {
  fork: true,
  hooks: true,
  skills: true,
  canUseTool: true,
  topicGen: true,
  edit: true,
  mcp: true,
  autoHandoff: true,
  limitResume: true,
};

// The mode a new agent starts in when nothing names one: the mode of its
// engine that never asks. Existing agents keep their stored mode.
export const NEW_AGENT_PERMISSION_MODE = {
  claude: "bypassPermissions",
  codex: "never",
  opencode: "bypassPermissions",
} as const satisfies Record<AgentBackendType, AgentPermissionMode>;

// A Claude permission mode on a family without Auto. Auto on a limited family
// runs as default, the stricter mode (the server's buildSdkOpts does the same).
// Auto on a family this client does not know stays bypassPermissions.
export function claudePermissionModeFor(
  family: string,
  mode: AgentPermissionMode,
  limited: readonly string[] = [],
): AgentPermissionMode {
  if (mode !== "auto") return mode;
  if (limited.includes(family)) return "default";
  return claudeFamilySupportsAutoPermission(family)
    ? mode
    : "bypassPermissions";
}

// A pending message waiting for the agent to flush it. Senders can be human
// members or other agents; both go through the same queue and flush together
// when the agent next transitions to an idle state. Durable:
// the per-agent queue is mirrored to ~/.isomux/message-queues.json and
// replayed on boot, so a restart no longer drops queued messages (delivery is
// at-least-once - a crash between backend accept and the durable removal can
// replay an already-delivered message).
export interface QueuedMessage {
  id: string; // 8-char hex; UI uses this to cancel
  sender:
    // timeZone: the sending device's zone when it differed from the zone of
    // the agent's session at the send (task 2f7ee072).
    // call: spoken on a call with the agent (SendMessageReq.call), with
    // callHeard from the same request.
    | {
        kind: "user";
        username?: string;
        device?: string;
        timeZone?: string;
        call?: true;
        callHeard?: string;
      }
    | { kind: "agent"; agentId: string; agentName: string; roomName: string }
    | { kind: "cronjob"; cronjobId: string; cronjobName: string }
    // A registered app messaging an agent (POST /api/app/message).
    // Only the NAME is carried, and it comes from the app's token rather than its
    // request: an app cannot claim to be another app, an agent, or a member. The
    // name is also the reason nothing here needs escaping - app names are
    // [a-z0-9-] by registration, so no name can forge the prefix delimiters the
    // flush text uses.
    | { kind: "app"; appName: string }
    // A signed delivery from an outside service, through a webhook the owner
    // registered (internal-docs/webhooks-design.md section 4a). The id and the
    // name come from the hook record, never from the request. Names are
    // [a-z0-9-], so the prefix needs no escaping either.
    | { kind: "webhook"; webhookId: string; webhookName: string }
    // A message from a member's contact in a messaging app (WhatsApp is the
    // only one today), through one of the member's contact rows (task
    // d03a61d8). The name is the row's, set by the member, never the
    // contact's own name in the app.
    | { kind: "messaging"; app: string; routeId: string; routeName: string };
  text: string; // what we show in chat (raw user input)
  // What we send to the SDK in place of `text`. Set when the queued item is a
  // pre-expanded slash command (e.g. /subagent-review → full skill prompt).
  // Stays undefined for plain user messages.
  sdkText?: string;
  // A slash command the engine expands itself (CommandConfig.native, or one
  // the SDK reports): the flush sends it alone, as typed, with no prefix or
  // note, because the engine expands it only at the start of a message.
  native?: boolean;
  // True when the message landed while the agent was busy (thinking /
  // tool_executing). Used at flush time to warn the agent that the sender
  // hadn't yet seen its most recent reply when sending this. "own_call": spoken
  // words that waited behind that member's own call turn, so what the call had
  // not read of its answer is not read (CALL_UNREAD_NOTE).
  queuedDuringBusyTurn?: boolean | "own_call";
  // Set when this message was created by the scheduled-message scheduler (a
  // sender agent's earlier POST with deliverAt): the epoch-ms time it was
  // scheduled to fire. Used at flush time to mark the message as scheduled -
  // and, for a self-addressed one, as coming from the agent's own past self -
  // so the receiver doesn't read it as a live conversational turn.
  scheduledFor?: number;
  // Set alongside scheduledFor when the sender agent no longer existed at fire
  // time because scheduled messages always deliver.
  // Surfaced in the flush prefix so the receiver knows a reply cannot land.
  scheduledSenderGone?: boolean;
  // Set when this is a self-handoff brief injected by POST /api/agents/:id/handoff
  // at the head of the agent's queue, for its freshly-reset session. Used at flush
  // time to mark the message as coming from the agent's previous session, so the
  // fresh copy treats it as its own brief instead of replying to itself.
  handoff?: boolean;
  // Set when the item is a member's reply to, or dismissal of, one of the
  // receiver's asks. The flush prefix names it and the chat entry links
  // to it.
  ask?: AskRef;
  // A member send's outbox attempt id (the clientMessageId of the member
  // message route). The client drops its Sending row when a frame names it.
  clientMessageId?: string;
  // Accepted through an agent's "steer":true while the receiver was running a
  // turn. On a backend with tool-boundary delivery it lets the next main-thread
  // tool batch deliver the queue inside that turn. Lives and dies with the item.
  // Also on a member's words spoken on a call while their own call turn, which
  // ran a tool, was running.
  steer?: boolean;
  // Set when a send-now aborted the receiver's running turn to deliver this
  // item. The flush then names the cause, so the receiver does not read the
  // cut tool call's "rejected by the user" text as a human decision.
  // call_words: spoken words that cut a call turn before it ran a tool.
  interruptCause?: "agent_steer" | "member_send_now" | "call_words";
  // Set when a conversation change (/clear, new-conversation, engine switch,
  // resume to another session, edit-fork) carried this message to the next
  // session. The flush then tells the receiver it was written for the
  // context before the change.
  carried?: boolean;
  // Set when a direct send was queued again because its session ended or
  // changed before the backend took it, and the chat already shows it: its
  // delivery writes no second chat entry. A conversation change or a dropped
  // conversation clears it, because it empties the chat.
  echoed?: boolean;
  // The resume isomux sends itself after a usage limit reset
  // (server/limit-resume.ts). The sender is the receiver; `text` is the whole
  // agent-facing message, and the chat shows a system line instead of it.
  limitResume?: boolean;
  // With limitResume or fallbackContinue: the members of the turn the usage
  // limit stopped, so the resumed turn is still theirs.
  limitResumeMemberIds?: string[];
  // The turn isomux sends itself after a usage limit stopped a turn on the
  // member's own sign-in and the agent moved to the office sign-in
  // (server/provider-fallback.ts). Same shape as limitResume; the chat shows
  // the switch line instead of it.
  fallbackContinue?: boolean;
  // The wake isomux sends itself after a server restart
  // (server/restart-wake.ts): true when it cut the agent's turn, "background"
  // when it ended only background work. Same shape as limitResume.
  restartWake?: true | "background";
  // An office notice: `text` is the whole agent-facing message, and the chat
  // already shows the system line it stands for, so its delivery writes no
  // chat entry. The sender is the member whose act it reports (a secret
  // request's answer), so the turn stays theirs, or the webhook it is about
  // (server/webhook-notice.ts). The agent reads no sender label.
  notice?: boolean;
  // A message sent again after the provider refused the office-seeded free
  // model it went to: the flush sends it on its own, and a second refusal is
  // not retried.
  modelRetry?: boolean;
  // A messaging delivery's link to its rows in the message log
  // (server/messaging/message-log.ts), copied when the message is sent again.
  // Everyone who sees the agent sees its queue: it says nothing of the chat.
  logRef?: string;
  attachments?: Attachment[];
  queuedAt: number;
  // When the message was sent, on an item that went back in the queue: its
  // `queuedAt` is newer. Absent: `queuedAt`. The agent reads it with the
  // message (server/sent-time.ts).
  sentAt?: number;
}

// One waiting message as GET /api/agents/:id/queue returns it to an agent:
// no pre-expanded skill body (an agent pays for it in context), attachments by
// name, and only the markers that change what the message means.
export type QueuedMessageView = Pick<
  QueuedMessage,
  | "id"
  | "sender"
  | "text"
  | "queuedAt"
  | "steer"
  | "scheduledFor"
  | "handoff"
  | "carried"
  | "notice"
> & { attachments?: string[] };

// A message scheduled for future delivery (POST /api/agents/:id/messages with
// deliverAt). Durable: persisted to ~/.isomux/scheduled-messages.json and
// reloaded on boot; at fire time it hands off to the (also durable)
// QueuedMessage queue. Sender name/room are SNAPSHOTS taken at schedule time: delivery
// re-resolves the live display when the sender still exists (fresher name) and
// falls back to the snapshot when it doesn't (scheduled messages always
// deliver; the receiver is told when the sender is gone).
export interface ScheduledMessageEntry {
  id: string; // "sm_" + 8-char hex; the list/cancel handle
  senderAgentId: string;
  senderName: string;
  senderRoomName: string;
  // The sender's manager at the time of the schedule, for a sender that is
  // gone since. Entries from before this field have none.
  senderUserId?: string;
  receiverAgentId: string;
  text: string;
  // Optional retry-dedup key, scoped per sender. Persisted so idempotency
  // survives restarts: a duplicate schedule POST returns the ORIGINAL id.
  clientMessageId?: string;
  deliverAt: number; // epoch ms (parsed from the RFC3339 request field)
  createdAt: number;
}

// Context-window fullness snapshot pushed to the UI over agent_updated
// (internal-docs/context-fullness-visibility.md). Same shape as the server's
// internal ContextUsageSnapshot minus `source`. `percentage` is the backend's
// raw float (0..100) - round only for display so the icon's color band and the
// injected [context check] notices key off the same value. Absent/undefined =>
// the indicator is hidden (no committed measurement: fresh/blank conversation,
// Codex before its first turn, right after a server restart).
export interface ContextUsageWire {
  model: string;
  totalTokens: number;
  maxTokens: number;
  percentage: number;
  sampledAtMs: number;
}

// One plan-allowance window (Claude's five_hour / seven_day / per-model
// windows, Codex's primary / secondary rate-limit windows). `usedPercent` is
// the backend's raw float (0..100) - round only for display, same rule as
// ContextUsageWire.percentage.
export interface SubscriptionWindowWire {
  // Display label already resolved server-side ("Weekly", "5-hour",
  // "Weekly (Opus)"), so the UI never has to know per-backend window names.
  label: string;
  // Short tag the pill shows beside its bar ("WK", "5h"), or null.
  // A server from before the field sends none.
  shortLabel?: string | null;
  // The window's length in minutes, or null when the backend does not know it.
  durationMins?: number | null;
  usedPercent: number;
  resetsAtMs: number | null; // epoch ms, or null when the backend omits it
  // The model family the window limits, in the engine's modelFamily
  // vocabulary ("fable", "opus"). Absent: the window limits every model.
  modelFamily?: string;
}

// How much of the BACKEND ACCOUNT's subscription allowance has been burned.
// Account-scoped, NOT conversation-scoped: every agent signed in to the same
// claude.ai account / CODEX_HOME reports the same figure, and it deliberately
// survives /clear, fork and resume (the quota doesn't reset when a
// conversation does). Absent/undefined => the pill shows its unknown "?" state
// (API key / Bedrock / Vertex Claude sessions, Codex before any rate-limit data
// has arrived, right after a server restart).
export interface SubscriptionUsageWire {
  // Backend-reported plan name ("max", "pro", "plus", ...), or null.
  plan: string | null;
  // At least one entry whenever this object exists, in a stable display order
  // (the plan-shaped window first). Every entry is a popover row.
  windows: SubscriptionWindowWire[];
  // Index into `windows` of the headline one: whichever is closest to its
  // limit, among those that limit the agent's model, picked server-side.
  primaryIndex: number;
  // Indexes into `windows` of the pill's rows: the short window, then the long
  // one. A server from before the field sends none.
  shownIndexes?: number[];
  // When the manager committed this cache entry.
  sampledAtMs: number;
  // When Isomux asked the provider for the data. A backend cache replay keeps
  // its original value, so repeated reads cannot make old data look newer.
  observedAtMs: number;
}

// What the browser knows about an agent
// One piece of background work an agent's session runs. The UI words the
// kind; label is the backend's one-line description.
export interface BackgroundTask {
  id: string;
  kind: "agent" | "command" | "workflow";
  label: string;
  // Epoch ms the office first saw the task (backends report no start time).
  startedAt: number;
}

// A backend's report of one task; the office stamps startedAt.
export type ReportedBackgroundTask = Omit<BackgroundTask, "startedAt">;

// An agent's topic generation: "generating" while it runs; "usage_limit" or
// "failed" when the last one gave no label; null otherwise.
export type TopicState = "generating" | "usage_limit" | "failed" | null;

// Why an agent failed (AgentInfo.failure). The text is the error entry's own
// pair (logTextFields): the English `content`, and the parts as `message`
// so each reader sees it in their language (logEntryText).
export interface AgentFailure {
  // When the agent entered error (ms).
  since: number;
  content: string;
  message?: LogPart[];
  // turnMemberIds at the failure. turnMemberIds is not persisted, so the
  // failure keeps its own copy of who started the failed turn.
  memberIds: string[];
  // The member whose Inbox has one card for this failure and others with the
  // same cause (server/opencode-outages.ts): they get no Failed card.
  toldOnCard?: string;
}

export interface AgentInfo {
  id: string;
  name: string;
  desk: number; // 0-7 a front desk; 8-107 a back room seat (shared/desks.ts)
  // Stable global room id (matches RoomWire.id) - the SOLE room reference on the
  // wire and the authority for all room logic. This replaced the
  // legacy dense per-recipient `room` index; clients match agents to rooms by id.
  roomId: string;
  cwd: string;
  outfit: AgentOutfit;
  // Backend-specific permission/approval mode. For Claude this is the
  // canonical 4-mode enum; for Codex this is the AskForApproval enum
  // (untrusted/on-request/on-failure/never); OpenCode uses "default". The
  // spawn UX picks one backend at a time, so modes never need combining.
  permissionMode: AgentPermissionMode;
  // Backend-specific model identifier. For Claude this is a ModelFamily
  // ("opus"/"sonnet"/"haiku"); for Codex this is the GPT-5 family value
  // ("gpt-5.5"/"gpt-5.6-sol"/"gpt-6-astra"/"gpt-5.6-terra"/...); OpenCode
  // uses a composite provider/model id. Display logic narrows on agentType.
  modelFamily: string;
  effort: EffortLevel;
  state: AgentState;
  // A label or null, never a placeholder: a generation in progress shows in
  // topicState instead.
  topic: string | null;
  // The topic generation: running, or why the last one gave no label.
  // Runtime only, never persisted.
  topicState: TopicState;
  // Timestamp of the agent's last cached log entry, in full_state only (task
  // 9ebe887d): the order of background chat loads. Stale between full_states.
  lastEntryAt?: number;
  customInstructions: string | null;
  // Optimistic-concurrency token over the customInstructions blob (task
  // 44a2c98d): versionOf(customInstructions ?? "") from shared/blob-version.ts,
  // maintained in LOCKSTEP wherever customInstructions is set (OfficeState
  // spawn/editAgent + the server's load/restore paths). A PATCH that carries
  // customInstructions must echo this token back (customInstructionsVersion in
  // EditAgentReq); a mismatch is a 409 version_conflict. Scalar-only edits
  // (name/cwd/model/...) don't require it. READ surfaces: the UI edit dialog
  // reads the agent off full_state / agent_updated; agents read blob + version
  // via GET /api/agents/:id/instructions (agents.readInstructions, task
  // 68891fa1 - open to every authenticated identity with room access to the
  // agent; the version is a concurrency token, not an authorization gate).
  customInstructionsVersion: string;
  // Which engine this agent runs on. Fixed at spawn time. Existing agents
  // persisted before this field landed default to "claude" on load.
  agentType: AgentBackendType;
  // Static capabilities of this agent's backend. Populated server-side from
  // the Backend implementation; UI uses these to gate affordances.
  capabilities: AgentCapabilities;
  // The Claude families limited in the env of this agent's manager (see
  // SessionContext.limitedClaudeFamilies). The edit dialog gates on it, so an
  // owner editing another member's agent sees that agent's options. Derived,
  // never persisted; sent again when office or the manager's personal
  // variables are saved.
  limitedClaudeFamilies?: string[];
  // The models Claude families run in the same env (ClaudeFamilyModels), for
  // the model labels. Derived and refreshed like limitedClaudeFamilies.
  claudeFamilyModels?: ClaudeFamilyModels;
  // Codex-only: sandbox mode (CodexSandboxMode). Stored separately from
  // permissionMode because Codex's permission model has two orthogonal axes
  // (sandbox + approval-policy) while Claude has one. Undefined for Claude
  // agents.
  codexSandbox?: CodexSandboxMode;
  // OpenCode only: the model id that OpenCode's model list no longer has, as
  // the last check or a failed turn found it. Null once cleared (a model
  // change, or a check that lists it). Derived, never persisted.
  goneModel?: string | null;
  // OpenCode only: the free model the office seeded this agent on, or later
  // moved it to. While modelFamily equals it, a refused model moves the agent
  // to another free model. A member's model change deletes it. Persisted.
  officeFreeModel?: string;
  // The user who spawned this agent. `userId` is the stable identity
  // reference used for per-user env lookup (drives buildEnvFor at spawn /
  // resume / cronjob-fire time) and identifies the agent's manager - the
  // user shown in the system prompt user section and whose managed variables load
  // on session recreate. Set at spawn; an office owner can give the agent
  // another manager (agents.setManager), and a deleted member's agents pass
  // to the oldest office owner. Both fields change together.
  // `manager` is the matching display snapshot of the manager's name; it goes
  // stale across renames, so code that needs the manager reads the record by
  // userId. Both null on legacy unowned agents that pre-date the user/device
  // split.
  userId: string | null;
  manager: string | null;
  // The agent that spawned this one, when an agent did (absent when a member,
  // an API token or a privileged agent's app did). That agent may kill it.
  // Persisted.
  spawnedByAgentId?: string;
  // The first agent of the spawn tree this agent belongs to: the spawner's
  // root, or the spawner itself. The spawn rate limit counts spawns per root.
  // Persisted.
  spawnRootAgentId?: string;
  // Privileged agents carry their spawning user's room-scoped operator
  // capabilities in their bearer token (drive other agents' sessions: resume,
  // listSessions, sendNow, newConversation, lifecycle, cron over their own
  // jobs). Scope STAYS "agent" - privilege only adds capabilities, never
  // impersonates the user. Bound to the token (re-minted on toggle), mirrored
  // here for the UI toggle state. Settable only by a user via the dedicated
  // agents.setPrivileged route; never by an agent. Absent/false on normal
  // agents. Derived from access since the access slider: true exactly at
  // the privileged stop.
  privileged?: boolean;
  // The agent's stop on the access slider (shared/agent-access.ts). Absent on
  // agents from before the slider: read it with agentAccessOf. Settable only
  // by a user via agents.setAccess (or agents.setPrivileged); never by an
  // agent.
  access?: AgentAccess;
  // Automatic handoff: when the context crosses the trigger after a completed
  // turn, the server has the agent write a brief and hands off to a fresh
  // session (internal-docs/auto-handoff-design.md). Absent reads as true; the
  // server sets it only when off.
  autoHandoff?: boolean;
  // The automatic handoff's token trigger (shared/auto-handoff.ts). Absent
  // reads as AUTO_HANDOFF_DEFAULT_TOKENS.
  autoHandoffTokens?: number;
  // The agent's own voice for calls and read aloud. Absent or empty: the
  // listener's voice.
  voiceNames?: AgentVoiceNames;

  // Mirrored to ~/.isomux/message-queues.json and replayed on boot (task
  // 9870b472) - a restart no longer empties it. Live source of truth is the
  // manager's in-memory queue; this wire copy is spliced in by getAllAgents.
  queue: QueuedMessage[];
  // True while server is closing the old SDK session and installing a new one
  // (~3s drain). UI shows a "restarting session" hint while this is true.
  sessionSwapping: boolean;
  // True when the agent has no live backend subprocess - it was idle-evicted
  // (the inactivity sweep demoted it) or lazy-restored on boot. It keeps its
  // session on disk and resumes transparently on the next message. Tracks
  // `ManagedAgent.session === null` as the single source of truth (set in
  // lockstep wherever the session is closed/installed). Carried on the wire for
  // future presentation; v1 renders no badge. Absent/false on live agents.
  dormant?: boolean;
  // The user ids of the members whose messages started the current (or
  // most recent) turn; empty for a turn an agent, app, schedule or webhook
  // started. Its end sets the Unread badge, sound and push for these members
  // only (shared/turn-end.ts).
  turnMemberIds: string[];
  // Which two-step prompt the agent is parked on, or null/absent when it is not
  // parked. A parked agent sits at state
  // `waiting_for_response` - the same state as one that has simply finished a
  // turn - and the prompt itself is written as an EPHEMERAL log entry, so it
  // never reaches disk and never appears in the logs API. Without this field an
  // operator (or a manager agent) reading a transcript sees a turn that stops
  // mid-way and concludes the backend died.
  //
  // LIVE STATE, NOT HISTORY. It describes the agent right now; it is not part
  // of any recorded transcript. Carries the KIND of prompt only - never its
  // text, the tool name, or the command - so rendering it discloses nothing
  // beyond "this agent is waiting for an answer". In-memory server-side and NOT
  // part of PersistedAgent: a restart clears it, which is correct, because the
  // pending prompt does not survive a restart either. Clears go over the wire
  // as EXPLICIT null for the same JSON.stringify reason as contextUsage below.
  pendingPrompt?: PendingPromptKind | null;
  // The agent's last failure (task ddf02829): set when it enters state
  // error, cleared when its next turn starts (thinking/tool_executing) and
  // with the agent. Persisted, so it outlives the restart that brings an
  // errored agent back idle. The Inbox shows it to the agent's manager and
  // to the members who started the failed turn. Clears go over the wire as
  // EXPLICIT null, as pendingPrompt.
  failure?: AgentFailure | null;
  // Background work the live session still runs (Claude background agents,
  // commands and workflows; Codex subagents and background terminals). Live
  // only: not persisted, and cleared with the session. Explicit null when
  // empty, for the same JSON.stringify reason as contextUsage below.
  backgroundTasks?: BackgroundTask[] | null;
  // Live context-window fullness of the CURRENT conversation, pushed over
  // agent_updated (internal-docs/context-fullness-visibility.md). Absent or
  // null while there's no committed measurement (fresh conversation, Codex
  // pre-first-turn, right after a server restart) - the UI battery indicator
  // shows its unknown state ("?", always visible).
  // Clears go over the wire as EXPLICIT null, never undefined:
  // JSON.stringify drops undefined-valued keys, so an undefined clear would
  // vanish in serialization and the client's spread-merge would keep the
  // stale reading. In-memory server-side and NOT part of PersistedAgent, so
  // a restart clears it until the next completed turn repopulates it.
  contextUsage?: ContextUsageWire | null;
  // Subscription-allowance usage of the account this agent's backend is signed
  // in to, pushed over agent_updated. Absent or null when the backend can't
  // report it - the UI hides the pill entirely (unlike the context battery,
  // which has a visible "unknown" state). Clears go over the wire as EXPLICIT
  // null for the same JSON.stringify reason as contextUsage above. In-memory
  // server-side and NOT part of PersistedAgent.
  subscriptionUsage?: SubscriptionUsageWire | null;
  // The sign-in the agent runs on: its member's own ("individual") or the
  // office's ("office") - the same value as the subscription route's signIn
  // (server/usage-readings.ts refreshSignIn). Absent until the server first
  // works it out, and from an older server. In-memory, NOT in PersistedAgent.
  signIn?: SignIn;
  // How its engine signs in (AgentAuth), beside who pays. Same lifetime as
  // signIn.
  auth?: AgentAuth;
}

export interface SessionInfo {
  sessionId: string;
  lastModified: number;
  topic: string | null;
  // Short first-user-message preview used when a generated topic is absent.
  // Optional for sessions persisted before this metadata was introduced.
  firstUserMessage?: string | null;
  // The cwd this session runs in. Source of truth is per-session metadata
  // (sessions.json); the agent's own cwd is just a denormalized mirror of the
  // active session's cwd. Optional/null for legacy sessions persisted before
  // per-session cwd existed - callers fall back to the agent cwd then.
  cwd?: string | null;
  // The engine + model this session runs under. Source of truth is per-session
  // metadata (sessions.json). null for legacy sessions persisted before
  // per-session engine existed - the resume picker omits the badge then.
  // Selecting a session whose engine differs from the agent's current one flips
  // the agent to that engine; agentType is thus a projection of the live session.
  agentType?: AgentBackendType | null;
  modelFamily?: string | null;
  branched?: boolean; // true if another session was forked from this one
  forked?: boolean; // true if this session is a fork (was created by editing a message)
  // The conversation summary paragraph; null when the session has none.
  summary?: string | null;
}

export type SkillOrigin = "user" | "project" | "plugin" | "isomux" | "claude";
export interface SkillInfo {
  name: string;
  origin: SkillOrigin;
  description?: string;
  /**
   * Marks this entry as an alias of another skill. The other skill is the
   * canonical name (typically the on-disk directory name); this one is a
   * friendlier alias declared via SKILL.md frontmatter. /help groups
   * canonicals + aliases so the user sees a single line per skill.
   */
  aliasFor?: string;
}

// Maximum number of revive chips offered in the spawn menu. Applied
// server-side after ACL filtering and on the client when merging diff
// events into state - shared so the two never drift.
export const KILLED_AGENT_CHIP_CAP = 12;

// Summary of a killed agent shown as a "revive" chip in the spawn menu.
// Carries only what the chip needs to render + the id + lastRoomId for
// ACL filtering on the wire (cwd/customInstructions stay server-side and
// are loaded from agent-history at revive time). Sorted by killedAt desc
// in the UI; the server applies per-session ACL filtering before sending.
export interface KilledAgentSummary {
  id: string;
  name: string;
  agentType: AgentBackendType;
  lastRoomId: string;
  lastRoomName: string;
  topic: string | null;
  killedAt: number; // ms timestamp
}
