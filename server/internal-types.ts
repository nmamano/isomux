import type { FlushState } from "./queue-flush.ts";
import type { EngineTurn } from "./idle-release.ts";
import type {
  AgentBackendType,
  AgentInfo,
  AgentChoiceInteraction,
  BackgroundTask,
  KilledAgentSummary,
  LogEntry,
  PendingPromptKind,
  QueuedMessage,
  SkillInfo,
  SubscriptionUsageWire,
} from "../shared/types.ts";
import type { SignInNotice } from "./provider-fallback.ts";
import type { SettingsNoticeArm } from "./settings-notice.ts";
import type {
  BackendSession,
  CommandRow,
  EnginePlugin,
  NormalizedEvent,
} from "./backends/types.ts";
import type { SessionManager } from "./session-manager.ts";
import type { DeliveryAttempt, StallState } from "./delivery-attempt.ts";
import type { UntakenSend } from "./untaken-send.ts";
import type { LogMessage, LogPart } from "../shared/i18n/log-message.ts";
import type { OfficeEvent } from "../shared/office-state.ts";
import type { BillingAccount } from "./member-usage-cap.ts";
import type { FallbackAccount } from "./provider-fallback.ts";
import type { AutoHandoffTrigger } from "./auto-handoff.ts";
import type { FailedTurnRecovery } from "./failed-turn-lines.ts";

// A committed context-fullness sample (design: internal-docs/
// context-fullness-visibility.md). Window occupancy of the CURRENT
// conversation - prompt size of the last turn vs the model's window - NOT
// cumulative usage accounting (that lives in sessions.json via
// accumulateSessionUsage; keep the two separate). `model` labels the window
// the sample was measured against, so a stale pre-model-swap sample can't get
// relabeled by the agent's current model. `percentage` is the backend's raw
// float (0..100), never a rounded display value.
export interface ContextUsageSnapshot {
  model: string;
  totalTokens: number;
  maxTokens: number;
  percentage: number;
  sampledAtMs: number;
  source: "turn_completed" | "usage_update" | "on_demand";
  // The engine's own compaction point in tokens (ContextUsage.
  // autoCompactThreshold), when it compacts by itself and says where. Feeds the
  // automatic-handoff trigger only; not on the wire.
  compactAtTokens?: number;
}

// A handoff the server runs, from the moment it arms until the reset (or an
// exit): the automatic one, or a member's typed /handoff (`manual`). In memory
// only. See internal-docs/auto-handoff-design.md, Appendix C.
export type AutoHandoffPhase = {
  // Set synchronously when the brief turn starts and never cleared on this
  // object: the brief turn's own idle transition must not start a second one.
  briefStarted: boolean;
  // The reply the handoff carries into the fresh chat (task d45313eb).
  // Undefined until captured; null when there was nothing to carry. An auto
  // or manual phase captures at its brief turn's start, a setting phase when
  // newConversation arms it.
  carriedReply?: string | null;
} & (
  | {
      // A full context (internal-docs/auto-handoff-design.md sections 2-6).
      kind: "auto";
      trigger: AutoHandoffTrigger;
      // The sample that armed it, for the prompt and the member's lines.
      totalTokens: number;
      percentage: number;
    }
  | {
      // A member's /handoff (section 7).
      kind: "manual";
      // The member who typed /handoff, and the text after the command.
      manual: ManualHandoffRequest;
      // The chat entry of the member's "/handoff" echo, which the capture
      // passes over.
      echoEntryId?: string;
    }
  | {
      // A setting change that started a new conversation (section 8).
      kind: "setting";
      setting: SettingHandoffRequest;
      // The background work the change's close ended. The change's line
      // naming it is in the chat the handoff's reset wipes: that reset
      // writes it again.
      endedBackground?: BackgroundTask[];
    }
);

// What a setting handoff names: the change, and the conversation the brief
// is written from.
export interface SettingHandoffRequest {
  change:
    | { kind: "engine"; from: AgentBackendType; to: AgentBackendType }
    | { kind: "manager"; from: string | null; to: string }
    | { kind: "folder"; from: string; to: string };
  // The member who made the change, when known.
  changedBy?: string;
  // The conversation the rules and the open work are in. Two changes in a
  // row keep the first one's source.
  previousSessionId: string;
  // The change cut a running turn of that conversation: its last request
  // may be unfinished.
  cutTurn: boolean;
}

export interface ManualHandoffRequest {
  username?: string;
  device?: string;
  note?: string;
  // When the member asked for it.
  sentAt: number;
}

// Flags that belong to one turn. A turn can end with no turn_completed
// (stream end or error, abort), so a flag that only the turn's end clears
// would act on the next turn: beginTurn starts each turn with a fresh record.
export interface TurnFlags {
  // The backend said this turn needs sign-in (auth_needed), or the send was
  // stopped as signed out. One sign-in card per turn, and the turn's end
  // leaves the desk waiting instead of red.
  authNeeded: boolean;
  // The reset time a usage_limit_stop reported for this turn, read when it
  // ends to arm the resume (server/limit-resume.ts).
  limitStopResetsAtMs: number | null;
  // A usage limit stopped this turn on the member's own sign-in and the
  // agent falls back to the office sign-in: its end queues the continue
  // instead of arming the resume (server/provider-fallback.ts).
  limitStopFallback: boolean;
  // This turn wrote the OpenCode free usage limit notice, which stands in
  // for its error line.
  freeLimitNotice: boolean;
  // The check of an isolated member's folder after this turn failed
  // (member-folder-hint.ts), once per turn. Settles when its line, if any, is
  // in the chat; never rejects.
  folderCheck: Promise<void> | null;
  // The chat has a line that names the folder as the cause of this turn's
  // failure (failed-turn-folder.ts).
  folderTold: boolean;
  // The member whose spoken words alone started this turn (a call with the
  // agent, task d49f6630), and whether it ran a tool: their next words
  // interrupt it while no tool ran.
  callFrom: string | null;
  toolRan: boolean;
  // This turn wrote a text.
  wroteText: boolean;
  // A usage limit, or a key that cannot pay, stopped this turn
  // (usage_limit_stop, any engine, with or without a reset time). A failed
  // turn's recovery skips it.
  limitStopped: boolean;
  // What this turn's failure lines in the chat say (failed-turn-lines.ts).
  failureLines: string[];
}

export function freshTurnFlags(): TurnFlags {
  return {
    authNeeded: false,
    limitStopResetsAtMs: null,
    limitStopFallback: false,
    freeLimitNotice: false,
    folderCheck: null,
    folderTold: false,
    callFrom: null,
    toolRan: false,
    wroteText: false,
    limitStopped: false,
    failureLines: [],
  };
}

export interface ManagedAgent {
  // Readonly to enforce that AgentInfo mutation goes through OfficeState
  // (officeState.updateAgent / setTopic / etc.). The shared-reference
  // invariant means OfficeState's mutations land here automatically.
  // The single legitimate escape hatch is `withAgentRollback` in
  // agent-manager, which casts to mutate before a side effect that may need
  // to revert the change.
  readonly info: Readonly<AgentInfo>;
  // The per-agent session lifecycle object (server/session-manager.ts): the
  // BackendSession slot, its consumer, the per-turn deferred and the swap /
  // abort bookkeeping live there. Read and write them as
  // `managed.sessionManager.<field>`.
  readonly sessionManager: SessionManager<ManagedAgent>;
  // Root captured from the actual Claude launch, before system_init assigns an id.
  launchedClaudeConfigDir?: string;
  // The member skill folder the current Claude or Codex session was given
  // (server/member-skill-folder.ts), and the env it was built from: a menu
  // refresh rebuilds that same folder.
  launchedSkillFolder?: string;
  launchedSkillEnv?: { [key: string]: string | undefined };
  // The TZ the last session was launched with, or the server's zone when its
  // env set none (task 2f7ee072). Read only while that session runs.
  launchedTimeZone?: string;
  // The latest Claude resume of this agent (agent-manager createSession): an
  // answer of an older one's restored cost (a replaced session) is ignored.
  restoredCostRoll?: symbol;
  // True when that launch selected Bedrock or Vertex: the session has no
  // claude.ai login, so its init must not overwrite the sign-in's connectors.
  launchedClaudeCloud?: boolean;
  // Where the running Claude session's API credential comes from, from its
  // init ("none" = a claude.ai login). Unset until the first init.
  claudeApiKeySource?: string;
  // The account the installed session bills, captured at its launch. The
  // member usage cap compares it with the office sign-in.
  billingAccount?: BillingAccount;
  // The day (dayStartMs) the chat last showed the member usage heads-up. In
  // memory only: a restart can show it once more that day.
  usageHeadsUpDay?: number;
  // The engine's native plan mode is on (/plan). In memory only: a server
  // restart clears it. Every new session of the agent starts in plan mode
  // while it is set.
  planMode?: boolean;
  slashCommands: {
    name: string;
    description?: string;
    aliasFor?: string;
    autoRun?: boolean;
  }[];
  skills: SkillInfo[];
  sdkReportedCommands: string[];
  // The plugins the agent's live Claude process reports (init or
  // /reload-plugins), or null when no live process reported them. In memory
  // only; it goes when the process goes.
  reportedPlugins: EnginePlugin[] | null;
  // The commands and skills the live Claude process offers, or null when no
  // live process reported them. Same lifecycle as reportedPlugins.
  reportedSkills: CommandRow[] | null;
  thinkingStartedAt: number;
  // Live turn timing. These are in-memory only and reset on every terminal
  // boundary/session install. `lastNormalizedEventAt` is the watchdog's
  // quiescence clock; before the first event it falls back to turnStartedAt.
  turnStartedAt: number;
  lastNormalizedEventAt: number;
  // Prevent a warn-only watchdog signature from writing every sweep. Reset
  // with the rest of the live turn state.
  busyTurnWatchdogObserved: boolean;
  // Per-turn active tools. The value includes the display name so the logs API
  // can describe the oldest active call without re-reading the transcript.
  // `subagent`: a call the agent's subagent made, not the agent itself.
  toolCallTimestamps: Map<
    string,
    { name: string; startedAt: number; subagent: boolean }
  >;
  // Bumped by any path that resets the conversation (/clear, /resume, fork,
  // newConversation) and by a typed topic. generateTopic captures this at start and discards the
  // result if it changed during the await - otherwise an in-flight LLM call
  // would stomp on the cleared state when it finally returns.
  topicGenToken: number;
  // Set by a failed topic. key is "<agentType>:<one-shot model>"; while it
  // matches, automatic triggers wait until retryAt, and each further failure
  // doubles the wait. A success clears it; the manual refresh ignores it.
  // In-memory only.
  topicBackoff: { key: string; failures: number; retryAt: number } | null;
  // Conversation entries added to this session since the last rolling
  // summary trigger (task ac41c60e). A hint only: it starts at 0 after a
  // restart or a resume, and the write reads the session's file.
  summaryPending: { sessionId: string; count: number } | null;
  // See internal-docs/context-fullness-visibility.md.
  // Latest committed fullness measurement for the CURRENT conversation, or null
  // when none exists (fresh/blank conversation, resumed-but-not-yet-sampled,
  // backend can't report - e.g. a new Codex thread before its first turn's
  // tokenUsage notification). In-memory only; lost on server restart. Claude
  // repopulates it at the end of the first completed turn. Codex repopulates
  // it when the thread resumes (on wake), from the usage codex 0.160.0
  // replays after thread/resume (measured 2026-10-19).
  contextUsage: ContextUsageSnapshot | null;
  // Conversation-generation token. Bumped SYNCHRONOUSLY (never after an await)
  // by every path that resets or switches the conversation (/clear, engine
  // switch, resume to a different session, edit-fork, abandoned codex thread).
  // An async getContextUsage() refresh captures it at initiation and commits
  // only if it still matches - a late resolution from the old conversation can
  // never repopulate the new one. Same pattern as topicGenToken above, kept
  // separate because setTopic bumps that one without a conversation reset.
  contextGen: number;
  // Monotonic sample-initiation counter; a commit also requires
  // seq > contextUsageCommittedSeq, so an older in-flight request can never
  // overwrite a newer committed sample. Both init 0 and stay global across
  // generations (never reset).
  contextSampleSeq: number;
  contextUsageCommittedSeq: number;
  // Latest pending fire-and-forget refresh, identity-guarded on clear (an older
  // promise's finally must not evict a newer one; a generation reset nulls the
  // slot so nothing waits on an orphaned old-conversation request). The pre-send
  // context-notice step in runAgentTurn awaits it with a bounded timeout so a
  // just-finished turn's sample lands before the notice is evaluated.
  contextSampleInFlight: Promise<void> | null;
  // Agent-facing fullness thresholds already fired THIS generation (the raw
  // percentage values that were crossed, e.g. 60, 85). Evaluated and mutated
  // EXCLUSIVELY by the pre-send notice step in runAgentTurn, at send-accept time
  // - never by the sample-commit path, so a committed high sample can't consume
  // a notice before an outbound message exists to carry it. Reset with the
  // generation (resetContextUsage); restored on edit-fork rollback; preserved on
  // model change (the conversation continues, already-fired notices stay fired).
  firedAgentThresholds: Set<number>;
  // Member-facing fullness thresholds already fired THIS generation: the
  // ephemeral chat system line ("Context is NN% full. ...") emitted by the
  // sample-commit path (maybeEmitUiContextNotice in agent-manager). Deliberately
  // SEPARATE from firedAgentThresholds - different audiences, and one firing
  // must never suppress the other. Same lifecycle: reset with the generation
  // (resetContextUsage); restored on edit-fork rollback; preserved on model
  // change.
  firedUiThresholds: Set<number>;
  // The formatted notice waiting to ride out on the next message, or null when
  // there is nothing to say (every scope under the ratio) or it has already gone
  // out. Armed by createBackendSession, which already renders the memory layer;
  // consumed by the pre-send step in runAgentTurn at send-accept time, on the
  // same never-before-send rule as firedAgentThresholds.
  memoryNotice: string | null;
  // Whether this conversation has already had its memory notice. Arming skips
  // an agent whose flag is set, which makes the notice once per CONVERSATION
  // rather than once per session process - a model/effort change rebuilds the
  // session mid-conversation and must not re-fire it. Same lifecycle as
  // firedAgentThresholds: cleared with the generation (resetContextUsage),
  // restored on edit-fork rollback (rollback puts the SAME conversation back,
  // so its already-fired notice stays fired). In-memory only, like every other
  // notice flag here - a server restart forgets it, and the next session start
  // may re-notice.
  memoryNoticeFired: boolean;
  // The edited text while an edited message's turn runs (editMessage), else
  // unset. Every error entry written meanwhile keeps it (FAILED_EDIT_TEXT_KEY),
  // so a turn that fails late still offers the text back.
  editTurnText?: string;
  // The wake-up line waiting to ride out on the next message, or null when the
  // wake had nothing to warn about (idle eviction, fresh session). Armed by the
  // two dormant-wake paths in agent-manager for a server restart or an
  // unexpected backend death; consumed by the pre-send step in runAgentTurn on
  // the same never-before-send rule as memoryNotice. Without it the warning
  // reaches only the isomux log, and the agent - the one holding a tool result
  // that falsely claims its member rejected the running command - never sees it.
  // No companion "fired" flag: every wake re-arms it, and there is nothing to
  // suppress across a conversation.
  wakeNotice: string | null;
  // Set while a move to or from the office sign-in waits to be told on the
  // next turn, else null (server/session-accounts.ts alignAccountNow).
  // Consumed when a send that carried it is accepted and the slot still holds
  // the value sent. Kept across a conversation boundary: it describes the
  // account, not the transcript. A sign-in change outside the fallback (a
  // personal sign-in or sign-out, a key set or removed) is not announced;
  // GET /api/agents/:id/subscription still gives the right answer.
  signInNotice: SignInNotice | null;
  // Set while an agent's abort waits to be explained on the next turn, else
  // null. Armed by abortByAgent with a fresh object each time, so runAgentTurn
  // can tell the arm it sent from a later one; consumed on the same
  // never-before-send rule, and dropped at a conversation boundary.
  stopNotice: StopNoticeArm | null;
  // When the process guard last stopped this agent's session.
  processesStoppedAt?: number;
  // Set while a settings restart waits to be explained on the next turn, else
  // null (server/settings-notice.ts). A later edit replaces it with a merged
  // object, so runAgentTurn can tell the arm it sent from a later one; consumed
  // on the same never-before-send rule, and dropped at a conversation boundary.
  settingsNotice: SettingsNoticeArm | null;
  // Automatic handoff (internal-docs/auto-handoff-design.md). All in memory
  // and all per conversation: resetContextUsage clears them, except that
  // newConversation sets autoHandoffOpened and autoHandoffNotice for a
  // conversation an automatic handoff opened.
  // The running attempt, or null.
  autoHandoffPhase: AutoHandoffPhase | null;
  // The loop guard paused the mode for this conversation (section 6). The
  // fullness notices fire as before once this is set.
  autoHandoffPaused: boolean;
  // Brief turns of this conversation that failed in a row, temporary failures
  // not counted. From AUTO_HANDOFF_BACKOFF_FAILURES on, each failure sets
  // autoHandoffWait. A sample below the trigger zeroes both.
  autoHandoffFailures: number;
  // Completed turns above the trigger that still pass without arming.
  autoHandoffWait: number;
  // While the brief turn runs: its text after the last tool call, its turn
  // status, and whether a usage limit stopped it. Filled by the
  // normalized-event handler.
  autoHandoffCapture: {
    chunks: string[];
    status: string | null;
    limitStopped: boolean;
  } | null;
  // Opened by an automatic handoff and not yet sampled. A first sample at or
  // above the trigger pauses the mode for this conversation (the loop guard).
  autoHandoffOpened: boolean;
  // The fresh session's one-shot notice; consumed by runAgentTurn on the
  // never-before-send rule, like wakeNotice. A failed setting handoff puts
  // its pointer to the previous conversation here too.
  autoHandoffNotice: string | null;
  // The conversation a setting handoff reads, while the current conversation
  // was opened by a setting change and ran no turn but its brief turn. A
  // second change in that window reads the same conversation. Cleared at
  // every conversation boundary (resetContextUsage) and when the failure
  // pointer goes out.
  settingHandoffSource: {
    sessionId: string;
    cutTurn: boolean;
    // The reply the first change carried, for a second change in the window.
    carriedReply?: string | null;
  } | null;
  // The fresh session's one-shot block with the reply the handoff carried
  // (task d45313eb). Consumed by runAgentTurn on the never-before-send rule,
  // like autoHandoffNotice; cleared at every conversation boundary.
  lastReplyNotice: string | null;
  // The running turn's flags (TurnFlags). beginTurn replaces the record, so
  // nothing in it outlives its turn. Write through managed.turnFlags, never
  // a local copy: a write to a replaced record is lost.
  turnFlags: TurnFlags;
  // The last turn needed a sign-in that its engine does not have: until a
  // sign-in that reaches the agent, or its next turn (signInChanged in
  // server/agent-manager.ts).
  signInNeeded: boolean;
  // Resume after a usage limit (server/limit-resume.ts): the pending
  // resume's fire time (persisted as agents.json limitResumeAt).
  limitResumeAt: number | null;
  // The agents whose message reached this one, so it may reply to them under
  // the pack rule (server/identity/agent-fit.ts). Persisted as agents.json
  // heardFrom; a kill of either side drops the pair.
  heardFrom?: Set<string>;
  // The members this agent opened an ask to, so a member with a permission
  // pack may reply to it. Persisted as agents.json heardFromMembers; a kill
  // drops it.
  heardFromMembers?: Set<string>;
  // When OpenCode last refused this agent with its free usage limit
  // (limitResumeClock ms): topic generation on an office free model waits
  // OPENCODE_FALLBACK_RETRY_MS after it. In memory only.
  openCodeFreeLimitAt?: number;
  // The OPENCODE_API_KEY the live OpenCode session started with.
  launchedOpenCodeKey?: string;
  // The agent's sessions run on the office sign-in because its member's own
  // sign-in reached its usage limit or cannot pay (persisted as agents.json
  // officeFallback). Only the account check at turn start changes it, after
  // the conversation moved.
  officeFallback: boolean;
  // Recovery copy held until the first event proves whether this wake failed
  // only because its provider needs sign-in. That auth path has one notice.
  pendingFreshRecoveryNotice: boolean;
  // Latest committed reading for the ACCOUNT this agent's backend is signed in
  // to, or null when there is none (Claude API-key/Bedrock/Vertex sessions,
  // Codex before any rate-limit payload, backend call failed). Deliberately
  // NOT tied to contextGen: quota is account-scoped, so /clear, fork and
  // resume leave it alone. Every agent on the same account shows the latest
  // reading any of them took (task 967a09d1). In-memory only; lost on server
  // restart and repopulated at the end of the next turn on the account.
  subscriptionUsage: SubscriptionUsageWire | null;
  // ACCOUNT-identity generation token. Bumped SYNCHRONOUSLY (never after an
  // await) by every path that can change which account the agent's backend
  // talks to - engine switch, cross-engine resume, the rollback of a failed
  // one, a usage account key change (another directory or auth variable) and
  // a sign-in or sign-out in the agent's directory. A refresh captures it at
  // initiation and commits only if it still matches, so a Claude read started
  // before a switch to Codex can't repopulate Claude figures afterwards.
  // Deliberately NOT bumped by /clear, fork, same-engine resume, or a
  // same-engine model change that stay on one account: the quota doesn't
  // reset when a conversation does.
  subscriptionGen: number;
  // The usage account key (server/usage-account.ts) of the installed session,
  // captured at its launch.
  launchedUsageKey?: string | null;
  // The key derived for the agent while it has no session, and the stored
  // session id and fallback state (session-accounts.ts nextAccountStamp) it
  // was derived for.
  idleUsageKey?: {
    sessionId: string | null;
    stamp: string;
    key: string | null;
  };
  // The account the agent's next turn runs on while it has no session
  // (session-accounts.ts nextAccount), cached the same way: its sign-in and
  // its idle usage key both come from it.
  idleNextAccount?: {
    sessionId: string | null;
    stamp: string;
    account: FallbackAccount | null;
  };
  // The key `subscriptionUsage` belongs to. Undefined until first resolved.
  subscriptionKey?: string | null;
  // Monotonic sample-initiation counter plus the highest seq committed, so a
  // slow older refresh can never overwrite a newer reading - in either
  // direction: an authoritative CLEAR commits through the same guard. Same
  // discipline as contextSampleSeq / contextUsageCommittedSeq above, minus the
  // generation token (there's no conversation to belong to).
  subscriptionSampleSeq: number;
  subscriptionCommittedSeq: number;
  pendingResume: boolean;
  pendingResumeSessions: {
    sessionId: string;
    lastModified: number;
    topic: string | null;
  }[];
  pendingModelPick: boolean;
  pendingEffortPick: boolean;
  pendingInteraction?: AgentChoiceInteraction | null;
  pendingInteractionAdded?: AgentChoiceInteraction | null;
  // The text of the last error entry of the current turn (logged or
  // ephemeral), for the failure record (server/agent-failure.ts). Cleared at
  // every turn start, so it never names an earlier turn's error.
  lastErrorText?: { content: string; message?: LogPart[]; at: number } | null;
  // The member whose shared card covers this turn's failure
  // (server/opencode-outages.ts), for the same record. Cleared with it.
  failureOnCard?: string | null;
  pendingInteractionRemoved?: { interactionId: string; agentId: string } | null;
  // Auto-mode permission prompt two-step state. Carries the approvalId for
  // routing plus enough to interpret the reply; the backend holds the
  // SDK-side resolver and the rules themselves, applied when session.approve()
  // is called with "allow_persistent" or "allow_prefix".
  pendingPermission: {
    approvalId: string;
    toolName: string;
    inputSummary: Record<string, string>;
    allowPersistent: boolean;
    // Human-readable form of the broader session rule the backend offered.
    // Display + gate only: the rule itself stays inside the backend, which
    // applies it on an "allow_prefix" decision. Undefined means no prefix
    // option was shown, so an unmatched number denies with that as the reason.
    allowPrefixLabel?: string;
    // The card that asks for this request. A click on any other card never
    // answers it.
    interactionId?: string;
  } | null;
  // Permission requests that arrived while pendingPermission was open, oldest
  // first. Claude's parallel subagents can ask at the same time, and each
  // request has its own backend resolver, so none may overwrite another. The
  // next one opens when the open one is answered. `session` is the session
  // that asked: a request from a replaced session is never shown.
  queuedPermissions: {
    event: Extract<NormalizedEvent, { kind: "approval_request" }>;
    inputSummary: Record<string, string>;
    session: BackendSession | null;
  }[];
  ptySidecar: import("./agent-host.ts").AgentProcess | null;
  // What runs in that sidecar's session (left-processes.ts).
  ptySession?: import("./left-processes.ts").TrackedSession;
  ptyBuffer: string;
  // The secrets or variables in this agent's scope changed after its
  // terminal started: the terminal keeps its old environment until it
  // restarts, and the panel says so. A new terminal clears it.
  ptyEnvStale?: boolean;
  // The recording of this terminal session, when the office records
  // terminals (server/terminal-recorder.ts). Set at the start only.
  ptyRecording?: import("./terminal-recorder.ts").TerminalRecording | null;
  // The members who opened this terminal session, for the one terminal.join
  // audit row per member. Reset when the session ends.
  ptyMembers?: Set<string>;
  // Message queue: human + agent senders accumulate here while the agent is
  // busy (state thinking/tool_executing). On transition to idle/waiting_for_response,
  // all entries flush together as one coalesced SDK prompt with sender labels.
  // Mirrored to ~/.isomux/message-queues.json and
  // replayed on boot. Every mutation site MUST persist - acceptance goes
  // through enqueueMessage's transactional write; every post-accept mutation
  // must call persistQueueState (best-effort) alongside its emitQueueUpdate.
  messageQueue: QueuedMessage[];
  // Set synchronously by claimAutoResume when an inbound message claims
  // recovery of an errored backend. Later messages join the same durable
  // queue instead of starting a second resume against the same transcript.
  autoResumeInProgress: boolean;
  // A turn that ended in error started the recovery of its queue
  // (recoverQueueAfterFailedTurn, failed-turn-lines.ts). Still "none" when the
  // folder stopped the recovery: nothing was tried. Once per failure streak: a
  // completed turn or an incoming message that claims the recovery sets "none".
  failedTurnRecovery: FailedTurnRecovery;
  // The queue's flush state (server/queue-flush.ts): the running flush and the
  // holds. requestFlush is the only way to start a flush. A flush's own
  // finally clears its run. The queue watchdog clears the run of a flush that
  // hangs, after it closed the session: a let-go flush checks the run after
  // each wait and sends nothing more, so at most one flush can ever be
  // sending. A conversation change holds the
  // queue while it swaps sessions (one hold per change, released only by
  // that change); a send that failed for a missing or signed-out backend
  // holds it so the flush does not retry in a loop (the next message
  // releases it). In memory only.
  flush: FlushState;
  // The sends the engine has not taken yet (server/untaken-send.ts).
  untakenSends: Set<UntakenSend>;
  // The running turn's input, kept so the turn can be sent again on another
  // free model after its model was refused (RunAgentTurnOpts.resend). Null
  // when the turn has none, or once it emitted output or ran a tool.
  freeModelResend: QueuedMessage[] | null;
  // The running turn is such a resend: a second refusal is not retried.
  freeModelRetryTurn: boolean;
  // Messages a backend process accepted (runAgentTurn) in a turn it has not
  // ended (server/unsaved-delivery.ts). Mirrored to the agent's message-queue
  // record. When the session they went to is dropped because the engine
  // never saved it, they go back to the head of the queue. When a turn ended
  // without turn_completed and the session resumes, the engine is asked
  // which of them it saved (reconcileUnsavedDelivery). Unset: none.
  unsavedDelivery?: UnsavedDelivery | null;
  // The running reconcile of that record: a second caller waits for it and
  // never asks the engine a second time. In memory only.
  unsavedReconcile?: Promise<number> | null;
  // Date.now() of the queue watchdog's last recovery for this agent: a pause
  // follows it, so that each step of the ladder (queue-watchdog.ts) gets a
  // full try.
  lastForcedRecoveryAt: number;
  // The deliveries under way (server/delivery-attempt.ts), and where the queue
  // watchdog stands with them. In memory only.
  attempts: Set<DeliveryAttempt>;
  stall: StallState;
  // Date.now() of each agent-initiated steer that actually interrupted a turn
  // of THIS receiver, newest last, pruned to the rate-limit
  // window on each check. Per receiver across all senders: what the limit
  // protects is this agent's ability to finish a turn, not any one sender's
  // manners. Only real interruptions are recorded - a steer at an idle receiver
  // costs it nothing. In-memory only; a restart starting a fresh window is
  // correct (no turn survives it to be interrupted). Human "Send now" is not
  // counted and not limited.
  recentSteers: number[];
  // Queue items the session's PostToolBatch hook delivered inside the running
  // turn (internal-docs/steer-delivery-design.md). They stay in messageQueue
  // (and on disk) until that session's turn_completed drains them; a claim
  // whose session is no longer the installed one is stale and its items flush
  // again (at-least-once). Object references, not queue ids: ids are reused.
  // A push session (BackendSession.steer, Codex) claims items as `pending`
  // under their steer id until the engine records them; turn_completed
  // releases what is still pending instead of draining it.
  boundaryClaim?: {
    session: BackendSession;
    items: Set<QueuedMessage>;
    pending?: Map<string, QueuedMessage[]>;
  };
  // clientMessageId → expiresAtMs. Per-receiver dedup window for HTTP retries.
  // 5 min TTL; entries are pruned lazily inside enqueueMessage. Persisted with
  // the queue so a retry arriving after a restart still dedupes against a
  // replayed item.
  queueDedupe: Map<string, number>;
  // Wall-clock ms of the agent's last activity (turn start, inbound message, or
  // session install/wake). The idle-eviction sweep demotes a live agent to lazy
  // once this is older than the idle threshold. In-memory only; not persisted
  // (a restart lazy-restores everyone regardless).
  lastActiveAt: number;
  // A turn the engine runs with no isomux-owned turn (Claude starts one when
  // background work ends), else null. On an engine that declares such turns
  // (Backend.engineTurns) its events move the desk to busy; on another (late
  // Codex activity) they do not, and this is what keeps a release from
  // cutting it (engineTurnHoldsRelease in idle-release.ts). In-memory only.
  engineTurn: EngineTurn | null;
  // Until when a flush waits for the turn the engine starts after background
  // work ended with no owned turn (ENGINE_TURN_GRACE_MS), else 0. The turn's
  // first event, an owned turn or a new process ends the wait. In-memory only.
  engineTurnAwaitedUntil: number;
  // Background work ended during the current owned turn, on an engine that
  // reports such an end in a turn of its own after it
  // (Backend.inTurnBackgroundEndGetsOwnTurn). beginTurn clears it. In-memory
  // only.
  backgroundEndedInTurn: boolean;
  // A release closed the process while an engine turn had a tool call open.
  // The wake after it tells the agent; read once. The close sets cutWork too,
  // which is saved.
  releaseCutTool: boolean;
  // The end of a process cut, or may have cut, a turn or a tool call, and no
  // turn has told the agent. Not for a Stop. The next wake or turn then warns.
  // The turn that takes the notice ends it (runAgentTurn), not the wake text:
  // a call's early start writes that text with no turn
  // (PersistedAgent.cutWork).
  cutWork: boolean;
  // The background work a release ended (the idle sweep past
  // BACKGROUND_HOLD_MS, an environment change at a turn start, an account
  // switch), a backend's death ended, or a restart ended (restored from the
  // agent's record), else null. The wake after it names the tasks to the
  // agent, which would otherwise wait for completion notices that never come;
  // so does the next turn, when a swap started the process with no wake.
  // Saved with the agent until that wake reads it. Only a restart's list
  // makes the office wake the agent itself (backgroundWakeOwed).
  releasedBackgroundTasks: BackgroundTask[] | null;
  // The live background list as the agent's record saves it. It follows
  // info.backgroundTasks, but a task that ends stays in it until no server
  // stop shows as the cause (stop-holds.ts): the
  // record must keep what a restart ends.
  savedBackgroundTasks: BackgroundTask[] | null;
  // The last run's end ended releasedBackgroundTasks, and the wake that tells
  // the agent is not queued yet (server/restart-wake.ts). A turn's start, a
  // new conversation or a skip ends it, not the read of the list: a flush can
  // wake the process and start no turn. The record keeps it beside the list
  // (PersistedAgent.backgroundWakeOwed).
  backgroundWakeOwed: boolean;
  // A Stop ended the last turn, and no turn started since. Work that still
  // runs then (Codex, OpenCode) owes no wake at a restart. In-memory only.
  lastTurnStopped: boolean;
  // When a restart wake last started a turn, for RESTART_WAKE_AGAIN_MS.
  restartWokenAt: number | null;
}

export type AgentEvent =
  | OfficeEvent
  | { type: "interaction_added"; interaction: AgentChoiceInteraction }
  | { type: "interaction_removed"; interactionId: string; agentId: string }
  // `open: true` asks a client with this chat on screen to open the card's
  // panel (edit-file / terminal-command `open`). It rides the live event only:
  // the entry, the log cache, the JSONL and the connect replay never carry it.
  | { type: "log_entry"; entry: LogEntry; open?: true }
  // An agent sent a message to another agent in the same room (the office
  // view's envelope). Ids only: no text.
  | { type: "agent_message_flight"; fromAgentId: string; toAgentId: string }
  // `rollback: true` marks a clear that RESTORES a prior visible timeline
  // (failed edit-fork rollback) rather than establishing a new conversation
  // boundary - clients keep transient per-conversation cues (the unread dot)
  // instead of dropping them.
  | { type: "clear_logs"; agentId: string; rollback?: boolean }
  | {
      type: "slash_commands";
      agentId: string;
      commands: {
        name: string;
        description?: string;
        aliasFor?: string;
        autoRun?: boolean;
      }[];
      skills: SkillInfo[];
    }
  | { type: "terminal_output"; agentId: string; data: string }
  | {
      type: "terminal_status";
      envStale?: true;
      recorded?: true;
      agentId: string;
      process: string;
      shell: boolean;
    }
  | {
      type: "terminal_exit";
      agentId: string;
      exitCode: number;
      // Why the terminal did not start, when Isomux refused it.
      reason?: LogMessage;
    }
  // Killed-agent chip lifecycle. Emitted by kill() and revive() in
  // agent-manager. Routed through routeAgentEventToWs with per-session
  // ACL filtering on both variants: drop the event if the agent's
  // `lastRoomId` isn't in the session's visible set. Carrying
  // lastRoomId on both ends keeps the route filter symmetric and
  // closes a minor info-leak on the removed variant.
  | { type: "killed_agent_added"; agent: KilledAgentSummary }
  | { type: "killed_agent_removed"; agentId: string; lastRoomId: string };

export type EventHandler = (event: AgentEvent) => void;

// Thrown at an in-flight turn's deferred when its session is swapped out
// from under it (abort / resume / model switch / etc.). Callers of
// sendMessage / executeSkill / editMessage filter this out so a user-
// initiated interrupt doesn't surface as a scary log entry.
//
// `reason` rides along so catch sites can tell WHY the swap happened without
// racing any external flag: "settings" marks a deliberate settings-driven
// replace (model/effort/permission/sandbox/cwd edit) - flushQueue's handler
// words its interrupt notice as expected behavior instead of a stall.
// "carry" marks a conversation change that carries the queue to the next
// session (handoff, /clear, new-conversation, engine switch, resume to another
// session, edit-fork), so flushQueue's handler writes no notice at all.
// Undefined for every other swap (abort slow path, setPrivileged, watchdog
// forced recovery, re-resume of the current session, ...).
export type SwapReason = "settings" | "carry";
export class SessionSwappedError extends Error {
  readonly reason?: SwapReason;
  constructor(message = "Session replaced.", reason?: SwapReason) {
    super(message);
    this.name = "SessionSwappedError";
    this.reason = reason;
  }
}

// A newer turn claimed the session while an older caller still owned the
// per-turn deferred. Callers discriminate this ownership handoff from backend
// failures without coupling control flow to the diagnostic message text.
export class TurnSupersededError extends Error {
  constructor(message = "Superseded by a new turn.") {
    super(message);
    this.name = "TurnSupersededError";
  }
}

// The session ended or changed before the backend took the message: while the
// turn waited ahead of its send (task 694ad993), or while send() itself waited
// (task 8c15e93e: a woken Codex session still booting). Not thrown after a
// Stop. A direct send queues its message again, and the next flush delivers it
// to the next session. `chatKept`: the chat still shows the message.
export class SwappedBeforeSendError extends SessionSwappedError {
  readonly chatKept: boolean;
  constructor(
    message: string,
    reason: SwapReason | undefined,
    chatKept: boolean,
  ) {
    super(message, reason);
    this.name = "SwappedBeforeSendError";
    this.chatKept = chatKept;
  }
}

// Thrown by a backend session.send() when the backend isn't usable at all -
// CLI not installed, auth missing, etc. - i.e. the failure is about the
// agent's setup, not about the turn. sendMessage / flushQueue / editMessage
// catch this and route it to a calmer presentation than a real turn error:
// the `message` lands in chat as a system log entry, the agent stays in idle
// instead of transitioning to error, and the user can edit/retry. The
// message itself should already be user-actionable (install hint, login
// prompt, etc.) - it's surfaced verbatim with no "Error:" prefix.
//
// `command` is an optional shell command the member can run to resolve the
// not-configured state (install command, login command). When present, the
// catch site emits a terminal-command card alongside the system message so
// the user can click [Copy to terminal] instead of retyping it.
export class BackendNotConfiguredError extends Error {
  command?: string;
  constructor(message: string, command?: string) {
    super(message);
    this.name = "BackendNotConfiguredError";
    this.command = command;
  }
}

// The engine has no stored conversation for the id the session resumed.
// When that id is the agent's current session, the office drops it and
// starts a new conversation (agent-manager recoverGoneSession); elsewhere
// it reads as its parent class.
// `beforeSend`: no unsaved-delivery record holds the message, so the caller
// puts it back. A send threw it before the engine took the message (Codex's
// thread/resume), or the send made no record (runAgentTurn: a skill run).
// Otherwise the turn failed and the record holds the message (agent-manager
// turn_completed).
export class StoredSessionNotFoundError extends BackendNotConfiguredError {
  readonly sessionId: string;
  readonly beforeSend: boolean;
  constructor(message: string, sessionId: string, beforeSend: boolean) {
    super(message);
    this.name = "StoredSessionNotFoundError";
    this.sessionId = sessionId;
    this.beforeSend = beforeSend;
  }
}

// Thrown before a send when the agent's engine is known to be signed out, so
// the message never reaches the provider. The catch sites show the sign-in
// notice and card instead of `message`.
export class BackendSignedOutError extends BackendNotConfiguredError {
  constructor(message: string) {
    super(message);
    this.name = "BackendSignedOutError";
  }
}

/**
 * A turn failed after its backend sent auth_needed. The sign-in card (and the
 * error line, when Isomux wrote the error) is already in the chat, so the
 * caller that owns the turn keeps the desk waiting and writes nothing. Keeps
 * the backend's message.
 */
export class AuthNeededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthNeededError";
  }
}

/** A Codex turn stopped after bounded provider-capacity retries. */
export class ProviderCapacityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderCapacityError";
  }
}

/** A Codex turn stopped because the provider sent no answer
 * (CODEX_TURN_SILENCE_MS). A subclass, so every capacity check treats it the
 * same: the session stays usable and the queue is delivered next. */
export class ProviderNoAnswerError extends ProviderCapacityError {
  constructor(message: string) {
    super(message);
    this.name = "ProviderNoAnswerError";
  }
}

// True while the agent is part-way through a two-step pending flow (the
// previous turn ended asking for a permission decision / resume pick / model
// pick / effort pick). The next user message gets interpreted as the pick, so
// callers that would otherwise queue or defer must take the pending-* path
// instead. Pure derivation from ManagedAgent - lives here so the queueing
// gate in sendMessage and the deferral gate in executeSkill stay in lockstep.
export function inMultiStepFlow(managed: ManagedAgent): boolean {
  return !!(
    managed.pendingPermission ||
    managed.pendingResume ||
    managed.pendingModelPick ||
    managed.pendingEffortPick ||
    managed.pendingInteraction?.kind === "cronjob"
  );
}

// Whether the agent waits for a member's answer (a picker, a multi-step flow
// or a permission prompt). A sender that must not answer it is refused while
// it is open (409 awaits_member_answer).
export function awaitsMemberAnswer(managed: ManagedAgent): boolean {
  return (
    inMultiStepFlow(managed) ||
    !!managed.pendingInteraction ||
    managed.queuedPermissions.length > 0
  );
}

// Which two-step prompt an agent is parked on, or null when it is not parked.
// The same parked states inMultiStepFlow reduces to a boolean,
// kept as a named value so the state can be SHOWN rather than only acted on: a
// prompt-parked agent used to be indistinguishable from one whose backend had
// died, because the prompt itself is written as an ephemeral log entry that
// never reaches disk.
//
// DELIBERATELY AN ENUM AND NOTHING MORE (PendingPromptKind, shared/types.ts).
// It discloses that the agent is waiting and what KIND of answer it wants -
// never the prompt text, the tool name, or the command. This value rides on
// AgentInfo, which reaches every client that can see the agent, so widening it
// would create a new disclosure surface out of what is meant to be a status
// indicator.
export function pendingPromptOf(
  managed: ManagedAgent,
): PendingPromptKind | null {
  if (managed.pendingPermission) return "permission";
  if (managed.pendingResume) return "resume";
  if (managed.pendingModelPick) return "model";
  if (managed.pendingEffortPick) return "effort";
  if (managed.pendingInteraction?.kind === "cronjob") return "cronjob";
  return null;
}

// Result of sendNow / abort. Both used to be void with an unconditional 204,
// which made "I did the thing" and "I could not and said nothing" identical on
// the wire. Same shape as CancelResult so the route
// layer maps them with the existing `fail(status, code, message)` helper.
export type SendNowResult =
  | { ok: true }
  | { ok: false; status: 404 | 409; code: string; message: string };

// Result of cancelQueued. `persist_failed`: the removal could not be saved, so
// the message still waits; a restart would otherwise deliver it.
export type CancelQueuedResult =
  | { ok: true; item: QueuedMessage }
  | { ok: false; reason: "not_queued" | "persist_failed" };

// One agent stop's claim on ManagedAgent.stopNotice (server/stop-notice-arms.ts).
// An arm goes in before its abort runs, so it is "pending" until the abort
// answers. `backing` links the live arms it replaced: a failed head stands for
// those (a pending one, or a confirmed stop not yet explained), and only those.
export type StopNoticeArm = {
  text: string;
  state: "pending" | "confirmed" | "failed";
  backing: StopNoticeArm | null;
};

export type AbortResult =
  | { ok: true }
  | { ok: false; status: 404 | 409 | 429 | 500; code: string; message: string };

// Why a requested steer did not interrupt the receiver. Every
// reason degrades to a plain queue rather than failing the send: the message is
// always accepted, only the interruption is refused.
//   multi_step_flow - the receiver is part-way through a permission / resume /
//     model / effort pick, where the next message is read as the pick. Aborting
//     there would kill a turn and still not deliver (flushQueue declines to run
//     in a multi-step flow).
//   rate_limited - too many interruptions of this receiver in the recent
//     window; letting them through would keep it from ever finishing a turn.
//   auto_handoff - an automatic handoff, or the handoff of a setting change
//     (auto-handoff-design.md section 8), is under way; the message waits
//     for the fresh session.
//   handoff - a member's /handoff is under way; the same.
//   outside_rooms - the sender is an agent whose manager cannot reach the
//     receiver's room: it may message that agent but not cut its turn.
export type SteerDeclineReason =
  | "multi_step_flow"
  | "rate_limited"
  | "auto_handoff"
  | "handoff"
  | "outside_rooms";

// Result of enqueueMessage. `status` is the HTTP status the WS/HTTP layer
// should forward for the failure case. `steered` / `steerDeclined` are present
// only when the caller asked to steer (and never on a deduped retry, which
// touched nothing).
export type EnqueueResult =
  | {
      ok: true;
      queued: boolean;
      deduped?: boolean;
      messageId?: string;
      steered?: boolean;
      steerDeclined?: SteerDeclineReason;
    }
  | {
      ok: false;
      error: string;
      status: number;
      // Set with error "usage_cap": when the member usage cap lets the input
      // through again.
      usageCap?: { retryAtMs: number };
    };

// Immediate acceptance result for a human-attributed message. This resolves
// when the manager accepts or rejects the message, not when the turn finishes.
export type UserSendAcceptance =
  | { ok: true }
  | {
      ok: false;
      status: 401 | 403 | 404 | 409 | 429 | 500;
      code: string;
      message: string;
      // 403 forbidden: the {area, level} the sender's limits lack.
      detail?: Record<string, unknown>;
    };

// A cron run-message outcome (task 44872c41). `deduped`: a resend whose
// clientMessageId matched an accepted attempt; nothing was sent again.
export type RunSendResult =
  { ok: true; deduped?: boolean } | Extract<UserSendAcceptance, { ok: false }>;

// ManagedAgent.unsavedDelivery. `sessionId` is the engine's id of the session
// that accepted the items, null while that session had not reported one.
// `session` binds a null-id record to the process that accepted it; it is
// never persisted, so a record read at boot has none.
// `groups`: one per accepted send, in send order. `inputId` is the send's
// receipt id (BackendSession.settleInputs), null when the backend gave none
// or the record predates ids.
// `open`: the record's conversation is still the agent's. A conversation
// change takes it out (closeUnsavedConversation), so a boot can tell a
// cleared conversation from one that agents.json missed. Unset on a record
// that an older server wrote.
export interface UnsavedDelivery {
  sessionId: string | null;
  session: BackendSession | null;
  groups: UnsavedSend[];
  open?: true;
}

// `unknown`: settleInputs could not tell for this group, so it is not sent
// again and wakes nothing; it goes at the next turn end. In memory only: a
// boot asks once more.
// `turn`: the turn deferred that was open when the send was accepted, so a
// Stop finds its own send. In memory only.
// `undoInterrupt`: a Send now cut that turn. Run when the group goes back
// because its turn never ran (stampInterrupt). In memory only.
export interface UnsavedSend {
  inputId: string | null;
  items: QueuedMessage[];
  unknown?: true;
  turn?: unknown;
  undoInterrupt?: () => void;
}
