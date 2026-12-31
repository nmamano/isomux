// The types of the OpenCode transport: its options, the records its sinks get,
// and the state that the parts of a turn share.
import type { NormalizedEvent } from "../types.ts";
import type { OpenCodeSupervisor } from "./supervisor.ts";
import type { OpenCodeRule } from "./stop-rules.ts";
import type { AgentMcpServer } from "../../mcp-servers.ts";
import type { OpenCodeAuthorityBroker } from "./authority-broker.ts";
import type { OpenCodeEvaluate } from "./safety-adapter.ts";
import type { OpenCodeDeadlineScheduler } from "./catalog.ts";

// A turn's first attempt, lost with its server, as its retry needs it.
export interface LostAttempt {
  failure: string;
  kind: OpenCodeTurnRetry["failure"];
  at?: OpenCodeTurnStep;
  serverPid: number;
  // The id the attempt gave its input; null when no prompt went out.
  input: string | null;
}

export type OpenCodeServerProbe =
  "healthy" | "unhealthy" | "refused" | "silent";

export interface OpenCodeTransportOptions {
  cwd: string;
  model: string;
  effort?: string;
  // Administrative transports used only for history/fork operations have no
  // prompt. Any transport that sends a turn must provide one.
  systemPrompt?: string;
  agentToken?: string;
  agentId?: string;
  authorityBroker?: OpenCodeAuthorityBroker;
  agent?: string;
  supervisor?: OpenCodeSupervisor;
  sessionId?: string;
  // The environment of the session's shell commands, from the env the
  // agent's conversation started with (supervisor.toolEnvironment). Asked at
  // each turn, since a member's host answers it; a rejection fails that turn.
  toolEnvironment?: () => Promise<Record<string, string>>;
  contractShapeSink?: (shape: string) => void;
  safeErrorSink?: OpenCodeSafeErrorSink;
  streamSilenceSink?: OpenCodeStreamSilenceSink;
  streamDropSink?: OpenCodeStreamDropSink;
  turnRetrySink?: OpenCodeTurnRetrySink;
  completedStepSink?: (breakdown: OpenCodeContextBreakdown) => void;
  eventStreamDeadlineMs?: number;
  deadlineScheduler?: OpenCodeDeadlineScheduler;
  // The policy check of a permission request. Default: off the office
  // thread (safety-check-pool.ts); a test on a driven clock checks inline.
  safetyCheck?: OpenCodeEvaluate;
  // A session below standard (task e77304b1, backends/opencode/access.ts).
  limited?: OpenCodeLimitedSession;
  // Runs before the session is created or resumed: the empty folder, a move
  // across the standard line. A throw fails the turn with its message.
  prepare?: () => Promise<void>;
}

// What a session below standard runs with: its full rule list, at create and
// at every agent switch, and its own MCP servers (the office one, with this
// agent's token), which go into its own folder only. The checks before each
// prompt refuse project config and a server named like the office one.
export interface OpenCodeLimitedSession {
  rules: OpenCodeRule[];
  mcpServers: AgentMcpServer[];
}

export interface OpenCodeContextBreakdown {
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
}

// A text part, or a file below standard: an inline image as a data: URI.
export type OpenCodePromptPart =
  | { type: "text"; text: string }
  | { type: "file"; uri: string; mime: string; name: string };

export type EventSink = (event: NormalizedEvent) => void;

// What a turn's shell sweep may remove: the running shells of these sessions
// that started at or after since, except the kept ones.
export interface ShellSweepScope {
  sessions: Set<string>;
  kept: Set<string>;
  since: number;
}

// The state of one turn that the stream loop and send() share.
export interface TurnInput {
  // The id of the prompt's input, from the prompt answer. null until then.
  id: string | null;
  // The turn's busy period began: OpenCode delivered this turn's input.
  armed: boolean;
  // The server time of that delivery, for "idle after the prompt".
  deliveredAt?: number;
  // Frames that come before the prompt answer, in order: the deliveries and
  // the terminal frames of the session, decided once the id is known.
  early: Array<
    | { kind: "delivered"; id: string; at?: number }
    | { kind: "terminal"; frame: Record<string, unknown> }
  >;
  // Isomux rejected a request of the turn's own session without a message.
  // 2.6.6 then ends the busy period as interrupted/user (2.4.4: /shutdown,
  // T3), which a member's Deny on 1.18.35 ended as completed (2026-10-25).
  rejected: boolean;
  // Those rejects still in flight. Each sets rejected once OpenCode takes
  // it, and the interrupted frame can come before the reply's answer.
  rejecting: Array<Promise<void>>;
  // Wakes the loop when the id arrives, to decide the early frames.
  onId?: () => void;
}

// An event stream a read between turns hands to the turn of OpenCode's own
// it found: the reader, what it decoded and did not parse yet, and the
// read's request, which the turn's end aborts.
export interface OpenedEventStream {
  reader: ReadableStreamDefaultReader<Uint8Array>;
  decoder: TextDecoder;
  buffer: string;
  stop: AbortController;
}

// The execution a turn of OpenCode's own runs: the synthetic item that woke
// it, and the server time of its start.
export interface EngineTurnInput {
  id: string | null;
  at?: number;
}

// What the Isomux side knows about a failure. Every field is Isomux-authored:
// `failure` is the text the member reads.
export interface OpenCodeErrorContext {
  agentId?: string;
  failure?: string;
  step?: OpenCodeTurnStep;
  openCodeLog?: string;
  detail?: OpenCodeSafetyPluginDetail;
}

// Why the safety plugin check refused a turn. A timeout names what the last
// poll saw: no plugins, plugins but no row of ours, or our row unusable.
export type OpenCodeSafetyPluginDetail =
  | "safety_plugin:impostor"
  | "safety_plugin:failed"
  | `safety_plugin:failed:err_${string}`
  | "safety_plugin:timeout:empty"
  | "safety_plugin:timeout:not_listed"
  | "safety_plugin:timeout:ours_loading"
  | "safety_plugin:timeout:ours_active_unnamed";

// Where in send() a turn failed. Every step before "prompt" runs before
// OpenCode has the prompt. Choosing the effort has no step: it cannot fail.
export type OpenCodeTurnStep =
  // A turn of OpenCode's own ends first.
  | "engine_turn"
  | "acquire"
  | "session"
  | "begin_turn"
  | "event_stream"
  | "recovery"
  | "environment"
  | "mcp"
  | "config"
  | "safety_plugin"
  | "access"
  | "permissions"
  | "agent"
  | "instructions"
  | "model"
  | "prompt";

export interface OpenCodeStreamFrame {
  type: string;
  at: string;
}

// How a silence's recovery ended. completed: the session finished during the
// silence, and the turn settles from the replay. ended: the turn ended or
// was stopped during the recovery. error: the recovery threw.
export type OpenCodeSilenceOutcome =
  "recovered" | "completed" | "failed_alone" | "marked" | "ended" | "error";

// A turn's event stream sent nothing until the deadline. Every field is
// Isomux-authored or an OpenCode name in a fixed shape; no frame body.
export interface OpenCodeStreamSilence {
  agentId?: string;
  sessionId: string;
  // 1 for the turn's first silence.
  silence: number;
  deadlineAt: string;
  // The last frame on the stream, from any session or the server.
  lastEvent?: OpenCodeStreamFrame;
  // The last frame of the turn's own session.
  lastTurnEvent?: OpenCodeStreamFrame;
  promptSentAt?: string;
  // At the deadline, in this order: no prompt sent yet, a permission request
  // the member has not answered, a running tool, a provider retry, a model
  // step that has not ended, or none of these.
  waitingOn:
    "prompt_not_sent" | "permission" | "tool" | "retry" | "model" | "none";
  tools?: string[];
  permissions?: string[];
  // The retry's number: 1 for the first retry.
  retryAttempt?: number;
  subagents?: number;
  probe?: OpenCodeServerProbe;
  outcome: OpenCodeSilenceOutcome;
  openCodeLog?: string;
}

// A turn that failed only because the shared server stopped responding or
// stopped, before it had any effect, and that the transport sent again once
// (task 824be3df). Every field is Isomux-authored; no prompt text.
export interface OpenCodeTurnRetry {
  agentId?: string;
  sessionId: string;
  // unresponsive: the server was marked; stopped: its process was gone.
  failure: "unresponsive" | "stopped";
  // The step the first attempt failed in.
  step?: OpenCodeTurnStep;
  // The server the first attempt ran on, so a repeat on new servers shows.
  serverPid: number;
}

export type OpenCodeTurnRetrySink = (
  retry: Readonly<OpenCodeTurnRetry>,
) => void;

// How a drop of the turn's stream ended. ended: the member stopped the turn,
// or it settled, during the recovery. failed: the turn failed, for reason.
export type OpenCodeDropOutcome =
  "recovered" | "completed" | "server_stopped" | "ended" | "failed";

export type OpenCodeDropFailure =
  | "prompt_unconfirmed"
  | "nothing_received"
  | "drop_limit"
  | "server_unhealthy"
  | "resubscribe_failed";

// The turn's event stream reset or ended before the turn settled. Every field
// is Isomux-authored or an OpenCode name in a fixed shape; no frame body and
// no error message.
export interface OpenCodeStreamDrop {
  agentId?: string;
  sessionId: string;
  // 1 for the turn's first drop.
  drop: number;
  droppedAt: string;
  how: "reset" | "ended";
  // A reset's error, from allowTransportError.
  errorName?: string;
  errorCode?: string;
  // The chunks the dropped connection delivered, and the time since its last.
  chunks: number;
  sinceLastChunkMs?: number;
  lastEvent?: OpenCodeStreamFrame;
  lastTurnEvent?: OpenCodeStreamFrame;
  promptSentAt?: string;
  waitingOn: OpenCodeStreamSilence["waitingOn"];
  tools?: string[];
  permissions?: string[];
  retryAttempt?: number;
  subagents?: number;
  // OpenCode answered the prompt with the turn's input id.
  promptConfirmed: boolean;
  probe?: OpenCodeServerProbe;
  outcome: OpenCodeDropOutcome;
  // Only with outcome "failed".
  reason?: OpenCodeDropFailure;
  openCodeLog?: string;
}

export type OpenCodeStreamDropSink = (
  drop: Readonly<OpenCodeStreamDrop>,
) => void;

export type OpenCodeStreamSilenceSink = (
  silence: Readonly<OpenCodeStreamSilence>,
) => void;

export type OpenCodeSafeErrorSink = (
  error: Readonly<SafeOpenCodeError>,
  context?: Readonly<OpenCodeErrorContext>,
) => void;

export interface SafeOpenCodeError {
  name?: string;
  code?: string;
  message?: string;
  statusCode?: number;
  isRetryable?: boolean;
  // A plan limit's reset (epoch ms), when OpenCode names one.
  resetsAtMs?: number;
  // The refusal says that the key has no plan or no balance.
  keyCannotPay?: true;
}

export type OpenCodeProviderFailure =
  | "authentication"
  | "model_refused"
  | "model_gone"
  // Not listed, and the list has no paid model of its provider: the server
  // has no key, or a key that may have no balance or plan left.
  | "model_unlisted_without_key"
  | "model_unlisted_with_key"
  // The lists do not say why.
  | "model_unroutable"
  | "provider_not_connected"
  | null;
