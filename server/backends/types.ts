import type { SessionFiles } from "../engine-session-store.ts";
import type { AgentAccess } from "../../shared/agent-access.ts";
import type { OfficeAuth } from "../office-login-sync.ts";
import type { LogMessage, LogText } from "../../shared/i18n/log-message.ts";
import type { AgentMcpServer } from "../mcp-servers.ts";
import type { IsolationForm } from "../process-isolation.ts";
import type { FallbackFamily, KeyCannotPay } from "../provider-fallback.ts";
// Backend abstraction shared by Claude (claude-agent-sdk) and Codex (App Server).
//
// SessionManager holds the session lifecycle; agent-manager.ts holds queue / abort / fork
// and agent-one-shots.ts topic-gen, both in backend-agnostic form; engines implement this contract under
// server/backends/{claude,codex}/ and the dispatch lives in
// server/backends/index.ts (`getBackend(agentType)`).
//
// All session-lifecycle methods (`createSession`, `resumeSession`) are
// synchronous to mirror the Claude SDK's current shape - backends defer
// any handshake (Codex `initialize` / first `thread/started`) and surface
// the assigned id via the first `system_init` NormalizedEvent on the stream.

// Static per-backend, embedded in the agent payload sent to the UI. The UI
// hides affordances when a capability is false (e.g. greys out the "branch"
// button on a backend without fork support). The wire shape lives in
// shared/types.ts as AgentCapabilities; this is just an alias so backend
// code reads naturally.

import type {
  AgentCapabilities,
  ReportedBackgroundTask,
} from "../../shared/types.ts";
export type BackendCapabilities = AgentCapabilities;

// `filename` (relative to the agent's attachments dir) is resolved to an
// on-disk path via persistence.getFilePath; the shared attachment convention
// (server/attachment-prompt.ts) turns each spec into a path-notice prompt
// line - bytes are never read or embedded.

import type { Attachment, SubagentOrigin } from "../../shared/types.ts";
export type AttachmentSpec = Attachment;
// Re-exported so backend code can name it without reaching into shared/. The
// wire/disk shape lives there because it travels as LogEntry.metadata.subagent.
export type { SubagentOrigin };

// The orchestrator pre-builds the system prompt and resolves env vars before
// handing off - so backends don't need to know about office/room/user state.
// `modelFamily`, `effort`, and `permissionMode` are deliberately untyped at
// this layer: each backend's `getModelOptions()` / `getPermissionModes()`
// defines its own value space (Claude: opus/sonnet/haiku × default/acceptEdits/
// bypassPermissions/auto; Codex: gpt-5 family × sandbox × approvalPolicy).

export interface CreateSessionOptions {
  // Claude resume: the cost the CLI restores from the transcript, read on
  // the agent's host after the prepare step and before the CLI's first
  // output; null when the transcript cannot be read. A throw stops the
  // start: out of resumeSession on an office host, as a failed start of
  // the CLI on a runner host.
  onRestoredCost?: (restoredCostUSD: number | null) => void;
  // How this session runs in its own PID namespace, decided once with its
  // system prompt line (server/process-isolation-state.ts). Absent: not.
  isolation?: IsolationForm | null;
  agentId: string;
  cwd: string;
  systemPrompt: string;
  modelFamily: string;
  effort: string;
  permissionMode: string;
  // Internal caller classification for OpenCode permission profiles. Only an
  // explicit true may select the interactive profile; unattended callers
  // omit it and retain the narrower cron profile.
  interactive?: boolean;
  // Codex-only: SandboxMode string ("read-only" / "workspace-write" /
  // "danger-full-access"). Claude backend ignores. Undefined falls back to
  // CODEX_DEFAULT_SANDBOX.
  sandbox?: string;
  // Codex: the home is a member office folder (server/office-login-sync.ts):
  // the app-server keeps its sign-in in memory and logs in with the office's
  // access token, and asks this for a new one on a 401.
  officeAuth?: OfficeAuth;
  env?: { [key: string]: string | undefined };
  // Stable identity of the configured environment sources. Backends that
  // share a process use this for grouping instead of restart-volatile
  // entries inherited from process.env.
  environmentKey?: string;
  // Hash of configured environment-file contents only. Shared-process
  // backends use it to replace a server without changing profile identity.
  environmentRevision?: string;
  // Called after each main-thread tool batch, before the next model request,
  // by backends that declare `toolBoundaryDelivery`. A string return reaches
  // the model as context inside the running turn; null delivers nothing.
  // Synchronous and cheap: the backend awaits it before the model continues.
  takeToolBoundaryMessage?: () => string | null;
  // Remote MCP servers Isomux registers for this agent (server/mcp-servers.ts).
  // Their headers can carry a credential: a backend gives them to its engine
  // only through a channel that is neither argv nor the environment.
  mcpServers?: AgentMcpServer[];
  // OpenCode: the skill folders its own skill tool reads (one list per
  // member, see SessionEnvironmentOptions).
  skillPaths?: string[];
  // Claude and Codex: the member skill folder (server/member-skill-folder.ts)
  // the engine's own skill tool reads besides its own folders. Claude gets it
  // as an additional directory, Codex as a skills extra root.
  skillFolder?: string;
  // The engine's native plan mode for the new session: true starts in it,
  // false leaves it, undefined keeps what a resumed session already has.
  // Only backends that declare `planMode` read it.
  planMode?: boolean;
  // The agent's access slider stop. Below standard the backend confines the
  // engine to the stop (tools, setting sources, MCP servers, the folder hook,
  // attachments). Absent: standard.
  access?: AgentAccess;
  // OpenCode below standard: the office MCP server's tool names for this
  // agent, which the session rules allow by exact name.
  officeTools?: string[];
  // A resume: the store folder of the resumed session
  // (server/engine-session-store.ts), which a backend with sessionFiles
  // restores from before the engine starts. Absent: the session has no
  // store, and only the touch runs.
  engineSessionStore?: string;
}

export interface SessionEnvironmentOptions {
  env?: { [key: string]: string | undefined };
  environmentKey?: string;
  environmentRevision?: string;
  // OpenCode: the servers of the shared server's config file. Undefined keeps
  // the config the server has (callers that do not start an agent session).
  mcpServers?: AgentMcpServer[];
  // OpenCode: the skill folders of the shared server's config. Undefined
  // keeps the list the server has.
  skillPaths?: string[];
  // OpenCode: the agent's stop. Below standard the session runs on the
  // member's limited server and profile (backends/opencode/access.ts).
  // Absent: standard.
  access?: AgentAccess;
}

export interface SessionAccessOptions extends SessionEnvironmentOptions {
  cwd: string;
  modelFamily: string;
  permissionMode: string;
  interactive?: boolean;
}

// Same shape Claude's `result` message reports, normalized to camelCase. Codex
// emits these via `thread/tokenUsage/updated` and on `turn/completed`.

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
}

// This is the single contract that `processNormalizedEvent` consumes.
// Per-backend translation happens at the backend boundary:
//
//   Claude SDK message  →  NormalizedEvent (Claude adapter)
//   Codex notification  →  NormalizedEvent (Codex adapter)
//
// approval_request: when emitted, the turn is paused (Codex: server is waiting
// for the response to the ServerRequest; Claude: the SDK's canUseTool callback
// is awaiting a resolve). The orchestrator calls `session.approve()` to unblock.

// A plugin a running engine process loaded, as the Claude CLI reports it:
// `path` is the plugin's folder, or "builtin" for one built into the CLI;
// `source` is its name@marketplace key.
export interface EnginePlugin {
  name: string;
  path: string;
  source?: string;
}

// A command or skill a running engine process offers, as the Claude CLI
// reports it. `builtin` marks Claude Code's own.
export interface CommandRow {
  name: string;
  description?: string;
  aliases?: string[];
  builtin?: boolean;
}

// A finished in-place plugin reload of a live session.
export interface SessionPluginReload {
  plugins: EnginePlugin[];
  // The session's commands after the reload.
  commands: CommandRow[];
  // True when the reload changed the session's tool list, so the next turn
  // cannot use the prompt cache.
  toolsChanged: boolean;
  // Plugins or plugin parts that did not load.
  errorCount: number;
}
// A cause of failed OpenCode turns that other agents and schedules of the same
// member can share (server/opencode-outages.ts).
export type OutageReason = "model_gone" | "key_missing" | "key_cannot_pay";
export interface TurnOutage {
  reason: OutageReason;
  // The two key reasons: the models that need no key. Never empty: a list
  // that did not load gives no outage.
  freeModels?: string[];
}

export type NormalizedEvent =
  // First event from a fresh or resumed session/thread. Carries the backend-
  // assigned id; orchestrator persists this as SessionManager.sessionId.
  // sessionId is optional only as a defensive fallback for transports that
  // could emit an init without it (the Claude SDK always supplies one); the
  // orchestrator guards session-related side effects on its presence so
  // slash_commands/skills still reach the UI in the edge case.
  | {
      kind: "system_init";
      sessionId?: string;
      slashCommands?: string[];
      model?: string;
      // Claude only: the session's MCP servers and where its API credential
      // came from ("none" = a claude.ai login). Feeds the claude.ai connector
      // list on the integrations page (server/claude-connectors.ts).
      mcpServers?: { name: string; status?: string; source?: string }[];
      apiKeySource?: string;
      // Claude only: the plugins the session's process loaded.
      plugins?: EnginePlugin[];
    }
  // Final or streamed assistant text. Backends may emit multiple per turn.
  | { kind: "assistant_text"; text: string }
  // Reasoning / thinking text. `durationMs` set on the final chunk if known.
  | { kind: "thinking"; text: string; durationMs?: number }
  // A file the backend shows the member, such as a picture it generated. The
  // orchestrator persists it as the existing file-view log card. A picture the
  // agent opened for itself is an attachment of its tool_result.
  | { kind: "file_view"; title: string; attachments: AttachmentSpec[] }
  // Tool call. Pairs with a tool_result by `toolUseId`. `subagent` is set when
  // the call came from a subagent the agent spawned rather than from the agent
  // itself - without it the two are indistinguishable in the transcript.
  | {
      kind: "tool_call";
      toolUseId: string;
      name: string;
      input: Record<string, unknown>;
      subagent?: SubagentOrigin;
    }
  // Tool result. `toolUseId` matches the prior tool_call.
  | {
      kind: "tool_result";
      toolUseId: string;
      content: string;
      attachments?: AttachmentSpec[];
      durationMs?: number;
      isError?: boolean;
      subagent?: SubagentOrigin;
    }
  // Per-tool approval ask. Orchestrator's /resolve UX takes over. `suggestions`
  // are intentionally NOT exposed here - backends keep them internally and
  // apply them automatically on `allow_persistent`. Keeps the orchestrator
  // free of backend-specific permission rule shapes.
  //
  // The allow labels are deliberate display-only cracks in this wall.
  // `allowPersistentLabel` states that this request can represent the normal
  // session-persistent choice. A backend that omits it cannot receive that
  // choice. `allowPrefixLabel` states that the backend has a broader rule:
  // when a backend can offer a BROADER session-scoped allow than "this exact
  // call" (Codex: the prefix rule it suggests alongside an exec approval), it
  // puts the human-readable form of that rule here and the orchestrator offers
  // it as an extra choice. The rule itself never crosses the boundary - the
  // orchestrator answers with `allow_prefix` and the backend applies whatever
  // it was holding for that approvalId.
  //
  // `allowPrefixExample` is a second ready-made label: a shorter prefix worth
  // suggesting as an alternative. Both arrive display-ready and the
  // orchestrator must not take them apart - what counts as a token is the
  // backend's business, and a label it re-split could disagree with the rule
  // the backend would actually store.
  | {
      kind: "approval_request";
      approvalId: string;
      toolName: string;
      input: Record<string, unknown>;
      title?: string;
      description?: string;
      allowPersistentLabel?: string;
      allowPrefixLabel?: string;
      allowPrefixExample?: string;
    }
  // The backend settled an approval_request by itself, so no answer can reach
  // it any more: the SDK cancelled the request, a reject closed its siblings,
  // or the turn ended. The orchestrator drops the request, or closes its card,
  // and records no member choice for it.
  | { kind: "approval_withdrawn"; approvalId: string }
  // The engine recorded a BackendSession.steer() text in the running turn:
  // the model reads it before its next request. `steerId` is the id that
  // steer() was called with.
  | { kind: "steer_delivered"; steerId: string }
  // A usage limit stopped the running turn. Emitted before that turn's
  // turn_completed. Claude and Codex emit it only when the reset time
  // (epoch ms) is known (server/limit-resume.ts); OpenCode emits it for a
  // refusal of its own Zen or Go plan, with the reset time when the refusal
  // names one. `family`: a Claude stop that only one model family's weekly
  // limit caused (server/provider-fallback.ts). `freeLimit`: an OpenCode
  // refusal named provider.free-limit, the free usage limit OpenCode keeps
  // per network; `keyless` when the session launched without
  // OPENCODE_API_KEY. `keyCannotPay`: no limit, but an OPENCODE_API_KEY with
  // no plan or no balance: the provider refused it ("refused"), or OpenCode
  // lists no paid model for it ("hidden", which names no cause).
  | {
      kind: "usage_limit_stop";
      resetsAtMs?: number;
      family?: FallbackFamily;
      freeLimit?: { keyless: boolean };
      keyCannotPay?: KeyCannotPay;
    }
  // Backend requested interactive input that is not a tool permission. The
  // payload stays backend-owned and default-denied; callers only need the
  // reviewed request kind and id to fail an unattended turn visibly.
  | {
      kind: "input_request";
      inputType: "question";
      requestId: string;
    }
  // The start of a turn the engine runs on its own (Backend.engineTurns),
  // sent before its first output: OpenCode shows a part only when it ends.
  // It opens the engine turn on the desk; within an owned turn it does
  // nothing. No log entry.
  | { kind: "turn_started" }
  // Turn boundary. Cost is cumulative session/process USD by default.
  // costMode:"turn" reports this turn's cost instead; usageId identifies its
  // billed parts for persistent latest-turn deduplication of tokens and cost.
  | {
      kind: "turn_completed";
      status: "completed" | "interrupted" | "failed";
      usage?: TokenUsage;
      cost?: number;
      costMode?: "turn";
      usageId?: string;
      // The engine ended work on an input of its own (Claude: a notice about
      // background work) and answered no message of the office. It never ends
      // a turn the office started, and it says nothing about what the engine
      // saved (ManagedAgent.unsavedDelivery).
      engineInput?: true;
      // Isomux's own words are a message; a provider's text stays a string.
      error?: LogText;
      // The engine's process or its event stream ended in this turn, or the
      // process is replaced: a tool call may have run in part. Never for a
      // turn the engine ended itself.
      engineDied?: true;
      // The backend stayed healthy, but the provider refused the turn after
      // bounded capacity retries. The orchestrator keeps the session usable.
      causedByProviderCapacity?: boolean;
      // The provider sent nothing for the backend's no-answer window, so the
      // backend stopped the turn. As for capacity, the session stays usable:
      // `error` is the chat line and the queue is delivered next.
      providerNoAnswer?: true;
      // The backend itself interrupted the turn in the engine (a watchdog, a
      // sign-in short-cut), so the engine may tell the model the user did:
      // the orchestrator's next turn says who stopped it.
      backendStopped?: true;
      // `error` is a provider refusal line (server/backends/provider-text.ts):
      // the orchestrator shows it as it is, without auth detection.
      providerRefusal?: boolean;
      // The member can fix this turn by picking another model: the chat line
      // offers the model picker.
      pickModel?: true;
      // The model the backend's model list no longer has.
      goneModel?: string;
      // The model the backend cannot route, with no proof that it is gone: it
      // is paid and hidden, or free and gone. Never set with goneModel.
      unlistedModel?: string;
      // The provider will not serve this model now, but another model of
      // the same provider can serve this turn: the model is not in the
      // list, refused, or "Model is unavailable". Not set for a provider
      // that is not connected or a free usage limit.
      modelUnavailable?: true;
      // OpenCode only: why every turn on this model or key fails until a
      // member acts.
      outage?: TurnOutage;
      // A failed turn whose engine has no stored conversation for the id the
      // session resumed: that id.
      sessionNotFound?: string;
    }
  | {
      kind: "provider_capacity_retry";
      attempt: number;
      maxAttempts: number;
      delayMs: number;
    }
  // Running token totals between turns (Codex-only at v1). `tokenUsage` is
  // the *delta* since the prior usage event - the orchestrator's accumulator
  // sums these into the session's cumulative total. Backends whose transport
  // reports cumulative totals (e.g. Codex `thread/tokenUsage/updated`) must
  // compute the delta against their last-known cumulative before emitting.
  | { kind: "usage_update"; tokenUsage: TokenUsage }
  // One model call of the agent's own thread, after its blocks: it feeds only
  // the usage split (server/usage-split.ts), never the totals. `inputTokens`
  // counts input, cache read and cache write. Reports with the same `callId`
  // are one call (Claude sends one message per block); the last one counts.
  // No `outputTokens`: the engine does not report the call's own output, and
  // the call takes a part of its turn's output.
  | {
      kind: "model_call";
      callId?: string;
      inputTokens: number;
      outputTokens?: number;
    }
  // The engine compacted the context mid-conversation.
  | { kind: "compacted"; summary?: string }
  // Backend-level error (stream / RPC failure, etc.).
  // Isomux's own words are a message; a backend's text stays a string.
  // engineDied: as on turn_completed.
  | {
      kind: "error";
      message: string | LogMessage;
      code?: string;
      engineDied?: true;
    }
  // The provider refused the member's credentials. The backend decides this
  // (server/backends/auth-signal.ts) and sends it before the error or
  // turn_completed it belongs to; the orchestrator shows the sign-in card.
  | { kind: "auth_needed" }
  // Whether the engine's native plan mode is on, as the engine reports it.
  // Backends emit it when the mode is known or changes (Claude also leaves
  // plan mode by itself when the member approves ExitPlanMode).
  | { kind: "plan_mode"; on: boolean }
  // Free-text system breadcrumb (e.g. Codex auto-decline notice for an
  // elicitation request). Renders as a system-kind log entry.
  //
  // The orchestrator never reads it for sign-in trouble: a backend sends
  // auth_needed for that.
  //
  // `claudeAccessDenied` marks Claude's refusal to let a signed-in account use
  // Claude Code (SDK assistant error `oauth_org_not_allowed`). The code does
  // not say why: an expired subscription and an admin block both send it.
  | {
      kind: "system_text";
      text: LogText;
      claudeAccessDenied?: true;
    }
  // Background-task lifecycle breadcrumb (Claude-only at v1). Emitted when a
  // genuinely-background task (run_in_background Bash/Agent, workflow, or a
  // task backgrounded mid-run) starts or settles, so the transcript shows a
  // visible trigger for the wake turn that follows a settle. Foreground
  // subagents are deliberately filtered out by the adapter (they already
  // render as tool calls). `label` is pre-sanitized one-line text; `phase`
  // lets the UI style settle outcomes distinctly. `report` is a background
  // agent's final message, set only on its settle; the UI shows it when the
  // member opens the line.
  | {
      kind: "task_lifecycle";
      phase: "started" | "completed" | "failed" | "stopped";
      taskId: string;
      label: string;
      report?: string;
    }
  // The full list of background work the session runs now (REPLACE
  // semantics), sent only when it changes: Claude from the SDK's
  // background_tasks_changed level, Codex from running child threads and
  // background terminals, OpenCode from its background subagents, shells
  // and jobs. Never a turn event: it moves no state and stamps no activity,
  // except a task's end with no owned turn on an engine that declares
  // engineTurns (a turn of the engine's own follows).
  | { kind: "background_tasks"; tasks: ReportedBackgroundTask[] }
  // The engine took a sent input again under a new id (an OpenCode turn
  // retried on a new server): the unsaved-delivery record's receipt `from`
  // becomes `to`. Not a turn event: it moves no state and writes no log.
  | { kind: "input_renamed"; from: string; to: string }
  // A tool call was auto-denied without an interactive prompt: newer Claude
  // SDKs emit system/permission_denied for the deny short-circuit in
  // canUseTool - auto-mode classifier, deny rules, dontAsk mode. A refusal
  // of the Isomux safety hooks is one too, on every backend: Claude's hook
  // callback, the Codex hook's report in hook/completed, the OpenCode
  // plugin's denied RPC event (safety-denial.ts, task fcfffe51). The denied
  // tool_result still reaches the model either way; this event just makes
  // the denial visible natively in the transcript. Older SDKs never emit the
  // subtype, so absence is normal. `message` and `decisionReason` are
  // pre-sanitized one-line text from the backend adapter.
  | {
      kind: "permission_denied";
      toolUseId: string;
      toolName: string;
      /** The rejection message returned to the model in the tool_result. */
      message: string;
      /** Human-readable reason from the deciding component, when available. */
      decisionReason?: string;
      /**
       * Subagent id when the denied tool call originated inside a subagent
       * (mirrors the SDK's agent_id; a Codex child's
       * SubagentOrigin.parentToolUseId). Preserved so stored transcripts
       * keep the origin distinguishable; not displayed at v1.
       */
      agentId?: string;
    };

// Four explicit variants matching the /resolve UX. The Claude backend
// translates `allow_persistent` into session-scoped suggestion updates; the
// Codex backend maps it to codex's own `acceptForSession` (that session
// remembers the exact canonicalized command).
//
// `allow_prefix` is only ever offered when the preceding approval_request
// carried an `allowPrefixLabel`: it means "allow this call, and stop asking
// about commands that start the same way". `prefixText` is the user's own
// choice of how much to cover, passed through as the RAW TEXT they typed;
// omitted means "whatever the backend proposed". Deliberately unparsed: what
// counts as a command token is backend-shaped knowledge, so the backend does
// the splitting AND the validating - a prefix that isn't the start of the
// command being approved is refused there. Answering an approval can
// therefore never widen anything beyond that approval.
// Today only Codex offers this. Like every variant here it is session-scoped
// and in-memory: nothing is written to disk or shared with another agent.

export type ApprovalDecision =
  | { kind: "allow_persistent" }
  | { kind: "allow_prefix"; prefixText?: string }
  | { kind: "allow_once" }
  | { kind: "deny"; reason?: string };

// Returned by `Backend.getSessionMessages`. The single consumer at v1 is
// `editMessage` in agent-manager, which finds the matching user message by
// content + occurrence index to compute the fork point. Only `uuid`, `role`,
// and `text` are needed for that lookup.

export interface NormalizedMessage {
  uuid: string;
  role: "user" | "assistant" | "system" | "result";
  text: string;
}

// Subset of SDKControlGetContextUsageResponse used by the /context UI. Other
// backends synthesize it from what they report; a backend with no reading
// returns null from getContextUsage.
export interface ContextUsage {
  model: string;
  totalTokens: number;
  maxTokens: number;
  percentage: number;
  categories?: { name: string; tokens: number }[];
  memoryFiles?: { path: string; tokens: number }[];
  systemPromptSections?: { name: string; tokens: number }[];
  isAutoCompactEnabled?: boolean;
  autoCompactThreshold?: number;
  // An engine's own compaction point in tokens, for the automatic handoff
  // only (server/auto-handoff.ts). Not shown by /context: for OpenCode it is
  // the default-path point, which member config can move. Claude reports its
  // point through autoCompactThreshold above instead.
  compactAtTokens?: number;
}

// Backend-agnostic subscription-allowance reading. Same shape as
// SubscriptionUsageWire minus `sampledAtMs` (the orchestrator stamps that at
// commit time). Backends that can't report it return null from
// getSubscriptionUsage - the UI then hides the pill.
export interface SubscriptionUsageWindow {
  label: string;
  // Short tag for the pill ("WK", "5h"), or null when the backend cannot name
  // the window's length. Data, like label.
  shortLabel: string | null;
  // The window's length in minutes, or null when the backend does not know it.
  durationMins: number | null;
  usedPercent: number;
  resetsAtMs: number | null;
  // The model family the window limits, in the engine's modelFamily
  // vocabulary ("fable", "opus"). Absent: the window limits every model.
  modelFamily?: string;
}

export interface SubscriptionUsage {
  plan: string | null;
  // Non-empty by construction: a backend with no usable window reports
  // "unavailable" instead of an empty array. Order is the backend's stable
  // DISPLAY order (most plan-shaped first), NOT a ranking - the orchestrator
  // picks which windows the pill shows.
  windows: SubscriptionUsageWindow[];
}

// Three outcomes, not two. The difference matters because the reading is
// long-lived: it survives /clear and refreshes only when the manager samples
// it (on turn completion and on a usage update during a turn), so
// "the call blew up once" and "this account has no plan allowance" must not
// be the same value.
//   usage       - a reading; replaces whatever was displayed.
//   unavailable - AUTHORITATIVE absence. The backend answered and there is no
//                 plan allowance to report (Claude API-key / Bedrock / Vertex
//                 sessions, a signed-out account). Clears the pill.
//   unknown     - we learned nothing this time (RPC failed, nothing pushed
//                 yet). Leaves the previous reading standing, so a transient
//                 blip can't blank a valid number.
export type SubscriptionUsageResult =
  | {
      kind: "usage";
      usage: SubscriptionUsage;
      // Provider-observation time. Production adapters set this when they
      // receive or cache the provider payload, so a later manager read cannot
      // make old data look new. Injected backends may omit it; the manager
      // falls back to receipt time for them.
      observedAtMs?: number;
      // True when this invocation waited for a provider request to complete.
      // A pushed snapshot may still have an older observedAtMs when it
      // overtakes that request, but the on-demand refresh itself succeeded.
      refreshed?: boolean;
    }
  | { kind: "unavailable" }
  | { kind: "unknown" };

// What BackendSession.send returns. `inputId`: the id of the input in the
// engine's conversation (Claude: the user line's uuid; Codex: the turn id;
// OpenCode: the prompt's message id). `taken: false`: the session closed, was
// stopped or ended by itself before the engine got the input, and it never
// gets it from this send. An `inputId` beside it can still go to settleInputs,
// which does not find it.
export interface SendReceipt {
  inputId?: string;
  taken?: false;
}

export interface BackendSession {
  // Stream of normalized events. The persistent consumer (SessionManager.consume)
  // iterates this for the session's lifetime; `close()` ends the iteration.
  stream(): AsyncIterable<NormalizedEvent>;

  // Per-session context usage breakdown for /context. Returns null when the
  // backend doesn't support it (Codex at v1) or the session isn't ready.
  getContextUsage(): Promise<ContextUsage | null>;

  // How much of the signed-in account's subscription allowance is spent.
  // Account-scoped, not conversation-scoped. See SubscriptionUsageResult for
  // why "no plan limits apply" and "the call failed" are different answers.
  // Implementations must swallow their own errors and resolve "unknown"
  // rather than reject - the Claude side rides an explicitly experimental SDK
  // API, and a future change there must degrade to a stale-or-hidden pill,
  // never a crash. Periodic sampling may use a backend cache because this is
  // called on every cumulative-usage event. An on-demand self-check sets
  // forceRefresh so the backend asks the provider before it answers.
  getSubscriptionUsage(options?: {
    forceRefresh?: boolean;
  }): Promise<SubscriptionUsageResult>;

  // Claude only: the session's MCP servers as the engine reports them now,
  // with no model turn, or null when unavailable. Never rejects. Feeds the
  // claude.ai connector list (server/claude-connectors.ts). `tools` is the
  // server's tool count, when it reported its tools.
  getMcpServers?(): Promise<
    { name: string; status?: string; source?: string; tools?: number }[] | null
  >;

  // Does now, with no turn, the start work that the backend leaves to the
  // first send. Returns at once; when it fails, the send does it again. Absent
  // when the session's creation starts all.
  startEarly?(): void;

  // Send a user turn. Attachments are never inlined: each becomes one
  // path-notice text line (shared convention in server/attachment-prompt.ts)
  // and the agent opens the file on demand. Backends only differ in the wire
  // wrapper (Claude: ContentBlockParam[]; Codex: UserInput text items).
  // Resolves when the engine took the input, or with `taken: false` when a
  // close, a stop or the end of the process came first; the receipt names the input in
  // the engine's conversation (settleInputs). A resend is a new send, so it
  // gets a new id: Claude drops a second input with an id it already has.
  send(
    text: string,
    attachments?: AttachmentSpec[],
  ): Promise<SendReceipt | void>;

  // Inputs an earlier process of this conversation took (send's receipt
  // ids), or this session took in a turn that was interrupted or ended
  // without turn_completed:
  // the ids the conversation holds. Every other id is never taken later (a
  // backend withdraws what it still holds). Null: the backend cannot tell.
  // The caller calls it only after the process that took the inputs closed
  // or its turn ended. Never rejects.
  settleInputs?(inputIds: string[]): Promise<Set<string> | null>;

  // What a send in flight does now, in the engine's own words for its steps,
  // or null. For the queue watchdog: its log line, and a send whose step
  // changes is not stuck.
  sendStep?(): string | null;

  // Whether the send in flight waits for the engine's shared server, which
  // must be replaced before a new turn, and how long this turn waited there
  // in all.
  serverWait?(): { waiting: boolean; waitedMs: number };

  // Resolve a previously-yielded approval_request. Idempotent per approvalId.
  approve(approvalId: string, decision: ApprovalDecision): Promise<void>;

  // Cancel the in-flight turn. Two dispatch paths in the orchestrator,
  // selected by canAbortInPlace() below:
  //   - In-place (Codex when interruptible): `turn/interrupt` RPC against
  //     the active threadId+turnId; the session stays alive and the natural
  //     turn_completed (status="interrupted") flows through the consumer.
  //   - Replace (Claude or non-interruptible Codex): orchestrator calls
  //     close() and installs a replacement session.
  // Callers check canAbortInPlace() first: Claude's abort() rejects.
  abort(): Promise<void>;

  // True when abort() will interrupt the in-flight turn in place without
  // closing the underlying subprocess. The orchestrator uses this to skip
  // replaceSession()'s ~1-2s close+respawn drain for healthy Codex sessions.
  // Claude returns false (the SDK has no fine-grained interrupt); Codex
  // returns true when both threadId and the active turnId are set.
  canAbortInPlace(): boolean;

  // Push sessions of backends that declare `toolBoundaryDelivery` (Codex):
  // put `text` into the running turn at the engine's next step. Resolves true
  // when the engine accepted it for the active turn, false when no turn is
  // active or the engine refused; never rejects. Acceptance is not delivery:
  // the session emits steer_delivered with `steerId` when the engine records
  // the text, and an interrupt before then drops it.
  steer?(text: string, steerId: string): Promise<boolean>;

  // Turn the engine's native plan mode on or off. Present only on sessions
  // of backends that declare `planMode`.
  setPlanMode?(on: boolean): Promise<void>;

  // Make the engine read its skill folders again after the member skill
  // folder changed (Codex: skills/extraRoots/set). Never rejects.
  reloadSkills?(): Promise<void>;

  // Load the engine's plugins again inside the running process, keeping the
  // conversation. Claude only.
  reloadPlugins?(): Promise<SessionPluginReload>;

  // The commands and skills the running process offers. Claude only.
  listCommands?(): Promise<CommandRow[]>;

  // Close the session and release resources. Idempotent. Must unblock any
  // parked `stream()` generator.
  close(): void;

  // Resolves when the session is closed and nothing of it runs any more,
  // also for a session that was never installed. Never rejects.
  // - Claude: the CLI process exited (or its start failed).
  // - Codex: the App Server's process group ended, or close() came before
  //   its start.
  // - OpenCode: close(). Its server is the member's, shared by their agents.
  processEnded(): Promise<void>;
}

export interface ModelOption {
  value: string; // backend-specific (Claude: "opus"; Codex: "gpt-5")
  label: string; // UI label
}

export interface PermissionModeOption {
  value: string; // backend-specific value
  label: string; // UI label
}

export interface OneShotOptions {
  // As CreateSessionOptions.isolation. Claude reads it; a Codex one-shot
  // thread is always read-only (its own sandbox), and OpenCode runs on the
  // member's shared server.
  isolation?: IsolationForm | null;
  // Working directory. Used by Codex (sandbox + RPC client) but ignored by
  // the Claude backend, which forces a neutral cwd internally so caller-cwd
  // context (git status, CLAUDE.md autoload) can't leak into the response.
  cwd?: string;
  modelFamily: string;
  systemPrompt?: string;
  env?: { [key: string]: string | undefined };
  // Codex: the home is a member office folder (server/office-login-sync.ts):
  // the app-server keeps its sign-in in memory and logs in with the office's
  // access token, and asks this for a new one on a 401.
  officeAuth?: OfficeAuth;
  environmentKey?: string;
  environmentRevision?: string;
  // OpenCode: see SessionEnvironmentOptions.
  skillPaths?: string[];
  // The stop of the agent the one-shot runs for. Below standard the backend
  // confines the one-shot like the agent's session. Absent: standard.
  access?: AgentAccess;
  // Abort ends the request and the process behind it; oneShotPrompt rejects
  // once that process ended.
  signal?: AbortSignal;
}

export interface ListModelsOptions {
  cwd: string;
  env?: { [key: string]: string | undefined };
  // Codex: the home is a member office folder (server/office-login-sync.ts):
  // the app-server keeps its sign-in in memory and logs in with the office's
  // access token, and asks this for a new one on a 401.
  officeAuth?: OfficeAuth;

  environmentKey?: string;
  environmentRevision?: string;
  // OpenCode: see SessionEnvironmentOptions.
  skillPaths?: string[];
  includeHidden?: boolean;
  // OpenCode: a server this listing starts stops when it ends, instead of
  // after the idle wait. For a listing no member waits on (the model check).
  stopIfStarted?: boolean;
  // OpenCode: reject when the list of now does not load, in place of the last
  // one that did (the model check).
  currentOnly?: boolean;
  // Abort stops the request and the process behind it; listModels rejects.
  signal?: AbortSignal;
}

// Backend-owned fact about a stored conversation. Callers decide whether a
// missing or empty conversation should start fresh or fail loudly; backends
// own the storage rules needed to classify it.
export type StoredSessionState = "missing" | "empty" | "durable";

export type LoginInstructionKind = "already_authed" | "login" | "not_installed";

export interface LoginInstructions {
  kind: LoginInstructionKind;
  cardEligible: boolean;
  text: LogText;
  commands?: string[];
}

// Per-model effort option as reported by the backend. Codex's
// ReasoningEffortOption maps directly; backends that don't expose
// per-model efforts can return an empty array.
export interface BackendEffortOption {
  level: string;
  description?: string;
}

// Backend-reported model entry. Shape is intentionally lean - UI uses
// `id` as the wire value (matches CreateSessionOptions.modelFamily) and
// `label` for display. `supportedEfforts` re-renders the effort picker
// per model; `defaultEffort` is the model's preferred effort and is used
// as the snap-to value when the current effort isn't supported.
export interface BackendModel {
  id: string;
  label: string;
  description?: string;
  isDefault?: boolean;
  hidden?: boolean;
  isFree?: boolean;
  // OpenCode only: the model's provider is set up in OpenCode's config
  // (activation "enabled"), not found from an env key or a sign-in. Absent
  // when OpenCode did not say.
  providerFromConfig?: boolean;
  supportedEfforts: BackendEffortOption[];
  defaultEffort?: string;
}

// Result of forkSessionBeforeMessage. Backends choose between producing a
// real linked branch (kind: "fork", with the parent sessionId as
// forkedFromSessionId) and a fresh unrelated session (kind: "fresh", no
// sessionId yet - the orchestrator creates the session and waits for
// system_init to fill the id, just like newConversation). agent-manager
// branches on `kind`: fork → createSession(managed, sessionId) +
// persistSessionFork; fresh → createSession(managed) + skip fork metadata.
export type ForkSessionBeforeMessageResult =
  | { kind: "fork"; sessionId: string; forkedFromSessionId: string }
  | { kind: "fresh" };

// Whose turn runs on a shared server.
export type SharedServerOwner =
  { kind: "agent"; id: string } | { kind: "schedule" };

// The server that all of a member's agents of one engine share (OpenCode).
export interface SharedServer {
  describe(): {
    phase: string;
    // Date.now() when this process started the server; 0 for one it found
    // running, which an earlier office started.
    startedAt: number;
    // The server runs with older settings than the current ones.
    stale: boolean;
    waiters: number;
    holds: number;
    // progressing: the engine answered for that turn a short time ago, or the
    // turn waits for a person or a subagent.
    turns: { owner: SharedServerOwner | null; progressing: boolean }[];
  };
  // Stops the server and starts a new one. "newer": it started after
  // `olderThan`, so somebody replaced it already. "in_use": a turn on it makes
  // progress. Never rejects.
  replace(opts: {
    olderThan: number;
  }): Promise<"replaced" | "newer" | "in_use" | "failed">;
}

export interface Backend {
  readonly capabilities: BackendCapabilities;
  // True when an agent steer can wait for the running tool batch instead of
  // aborting. The session decides how: it implements steer() (push, Codex),
  // or createSession/resumeSession honor `takeToolBoundaryMessage` (pull,
  // Claude).
  readonly toolBoundaryDelivery?: boolean;
  // True when the engine starts turns of its own (Claude and OpenCode, when
  // background work ends) and ends each with a turn_completed. Such a turn
  // shows busy on the desk, and messages wait for its end.
  readonly engineTurns?: boolean;
  // True when background work that ends during an owned turn is reported in
  // a turn of the engine's own after that turn, not inside it. Observed on
  // Claude (task 563d9f4d probe): the end arrives while the turn's model
  // request is in flight, and right after turn_completed Claude sends a new
  // request with the notification. OpenCode takes such an end inside the
  // running execution, so it does not set this.
  readonly inTurnBackgroundEndGetsOwnTurn?: boolean;
  // True when the engine has a native plan mode: sessions implement
  // setPlanMode and createSession/resumeSession honor `planMode`.
  readonly planMode?: boolean;
  // True when a session cannot start with an empty modelFamily (OpenCode
  // has no model of its own to fall back on). The agent manager then fills
  // the engine's default before a wake (fillUnsetModel, task eecaaedc).
  readonly requiresModel?: boolean;

  getModelOptions(): ModelOption[];
  getPermissionModes(): PermissionModeOption[];

  // A saved env variable, secret or MCP server, with the inputs a session
  // start passes. A backend with a shared server takes them now, if that
  // server exists.
  updateSavedSettings?(opts: {
    environmentKey: string;
    env: { [key: string]: string | undefined } | undefined;
    environmentRevision: string;
    mcpServers: AgentMcpServer[];
  }): void;

  // The same inputs as updateSavedSettings, for a change a turn must not
  // start without (the office sign-in fallback, server/provider-fallback.ts):
  // resolves once the shared server of this environment runs with them, or
  // at once when none runs. A replacement waits for the server's running
  // turns, so this can wait as long as the longest of them. New turns wait
  // behind this call.
  awaitCurrentServer?(opts: {
    environmentKey: string;
    env: { [key: string]: string | undefined } | undefined;
    environmentRevision: string;
    mcpServers: AgentMcpServer[];
    // Abort ends this caller's wait.
    signal?: AbortSignal;
  }): Promise<void>;

  // The running shared server of this environment and access, or null when
  // there is none in this process. Absent: the engine has a process for each
  // session.
  sharedServer?(opts: {
    environmentKey: string;
    access?: AgentAccess;
  }): SharedServer | null;

  // Loads the engine's plugins and config again for the shared server of
  // this environment: "reloaded" when it happened now, "pending" when it
  // waits for the turns and held work on that server.
  reloadPlugins?(opts: {
    environmentKey: string;
  }): Promise<"reloaded" | "pending">;

  // Fetch the auth-appropriate model list from the underlying backend. For
  // Codex this calls `model/list` over the JSON-RPC App Server; for backends
  // without a runtime model API this returns the static getModelOptions()
  // shape promoted to BackendModel. Throws on auth failure or transport
  // error - caller is responsible for surfacing.
  listModels(opts: ListModelsOptions): Promise<BackendModel[]>;

  createSession(opts: CreateSessionOptions): BackendSession;
  resumeSession(sessionId: string, opts: CreateSessionOptions): BackendSession;
  inspectStoredSession(
    sessionId: string,
    opts: {
      cwd: string;
      env?: { [key: string]: string | undefined };
      environmentKey?: string;
    },
  ): StoredSessionState;
  // The files the engine resumes this session from, by id: never a listing
  // beyond the session's own folder (server/engine-session-store.ts). No
  // IO. Absent: the office keeps no link to this engine's sessions.
  sessionFiles?(
    sessionId: string,
    opts: { cwd: string; env?: { [key: string]: string | undefined } },
  ): SessionFiles | null;
  checkSessionResumable(
    sessionId: string,
    opts: {
      cwd: string;
      env?: { [key: string]: string | undefined };
      environmentKey?: string;
    },
  ): string | LogMessage | null;
  // A stored session missing from this environment's storage: look for it
  // in the backend's other storage and bring it here. True when it is now
  // stored here. Only an explicit resume of a session the agent owns calls it.
  recoverStoredSession?(
    sessionId: string,
    opts: SessionEnvironmentOptions & { cwd: string },
  ): Promise<boolean>;

  // Branch a conversation so that `targetMessageId` and everything after it
  // is replaced. The backend resolves predecessor / first-message semantics
  // internally - agent-manager just passes the edited message's id. null
  // keeps the whole history: the edited message never reached the backend.
  //   - Claude: middle → SDK forkSession at predecessor; first → fresh session
  //   - Codex: thread/fork with beforeTurnId = the target's turn (always
  //     linked, including first-message - gives /resume parity)
  forkSessionBeforeMessage(
    sessionId: string,
    targetMessageId: string | null,
    access?: SessionAccessOptions,
  ): Promise<ForkSessionBeforeMessageResult>;
  getSessionMessages(
    sessionId: string,
    cwd: string,
    access?: SessionAccessOptions,
  ): Promise<NormalizedMessage[]>;

  // Single-prompt operation used by topic generation. Returns the assistant
  // text. Throws on failure.
  oneShotPrompt(prompt: string, opts: OneShotOptions): Promise<string>;

  // Inspect a thrown / surfaced error string for known auth-failure signals.
  detectAuthError(text: string): boolean;

  // True when local credential state shows that a send cannot authenticate.
  // The orchestrator then keeps the message from the backend and shows the
  // sign-in notice. Absent: the backend reports its own auth failures.
  isKnownSignedOut?(env?: { [key: string]: string | undefined }): boolean;

  // User-facing instructions for re-authenticating. `text` is surfaced as a
  // system log entry after an auth-error is detected; each entry in
  // `commands`, when present, is emitted as an adjacent terminal-command card
  // the user can click to copy into the built-in terminal. Multiple commands
  // render as a stack of cards in the order returned.
  //
  // `opts.env` carries the agent's resolved spawn env (process.env + office
  // variables + managed personal variables, in that override order), with
  // the engine's card key. Backends that detect a key sign-in (e.g. the Codex
  // card key) check it to avoid telling a user to "sign in" when a key
  // already authenticates them.
  getLoginInstructions(opts?: {
    env?: { [key: string]: string | undefined };
    environmentKey?: string;
    modelFamily?: string;
    // Set when a chat turn needs sign-in (the auth-needed path), absent on a
    // typed /login. Credentials that exist on disk are then not proof of a
    // working sign-in. Codex reads it; Claude ignores it.
    credentialsRejected?: boolean;
  }): Promise<LoginInstructions>;

  // The terminal command that signs the engine out, without the config
  // directory prefix the /logout fallback adds. `opts.env` is the agent's
  // resolved spawn env, as for getLoginInstructions.
  logoutCommand?(opts?: {
    env?: { [key: string]: string | undefined };
  }): string;
}
