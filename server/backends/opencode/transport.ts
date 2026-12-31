import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  openCodeErrorMessage,
  openCodeProviderLine,
  openCodeModelUnavailableRefusal,
  openCodeProviderRefusal,
  openCodeRetryMessage,
} from "./errors.ts";
import type { NormalizedEvent } from "../types.ts";
import { authSignal } from "../auth-signal.ts";
import { effortUnavailableNotice } from "../effort-notice.ts";
import type {
  ApprovalDecision,
  NormalizedMessage,
  TokenUsage,
} from "../types.ts";
import {
  OPENCODE_CRON_AGENT,
  openCodeAgentRules,
  openCodeSupervisor,
  type OpenCodeLease,
  type OpenCodeSupervisor,
} from "./supervisor.ts";
import { openCodeMcpServerConfig } from "./config-layers.ts";
import {
  openCodeConfigLayersRefusal,
  openCodeMcpCollisionRefusal,
} from "./access.ts";
import { OPENCODE_OFFICE_MCP_SERVER, type OpenCodeRule } from "./stop-rules.ts";
import { MCP_SERVER_PREFIX } from "../../../shared/mcp-servers.ts";
import type { AgentMcpServer } from "../../mcp-servers.ts";
import {
  openCodeAuthorityBroker,
  type OpenCodeAuthorityBinding,
  type OpenCodeAuthorityBroker,
} from "./authority-broker.ts";
import { OPENCODE_TURN_HANDLE_PLACEHOLDER } from "./office-proxy-shared.ts";

import {
  openCodeConfigFilePath,
  openCodeLogPath,
  openCodeSafetyPluginDir,
} from "./profile-paths.ts";
import { OpenCodeUnsupportedHostError } from "./runtime.ts";
import { OPENCODE_ADOPTION_HEALTH_TIMEOUT_MS } from "./server-health.ts";
import {
  OPENCODE_DENIAL_FRAME,
  OPENCODE_SAFETY_PLUGIN_ID,
} from "./safety-plugin-tool.ts";
import { safetyDenialEvent } from "../safety-denial.ts";
import { SAFETY_WARNING } from "../codex/safety-hook.ts";
import {
  evaluateOpenCodePermission,
  type OpenCodeEvaluate,
  type OpenCodePermissionEnvelope,
} from "./safety-adapter.ts";
import {
  DEFAULT_EFFORT,
  type EffortLevel,
  type ReportedBackgroundTask,
} from "../../../shared/types.ts";
import {
  joinLogText,
  msg,
  type LogText,
} from "../../../shared/i18n/log-message.ts";
import { providerText } from "../provider-text.ts";
import {
  allowDiscoveredModels,
  discoverOpenCodeModels,
  folderPath,
  keptCatalog,
  OPENCODE_CATALOG_LOAD_LIMIT_MS,
  OPENCODE_EVENT_STREAM_DEADLINE_MS,
  OPENCODE_LIST_POLL_MS,
  pauseFor,
  realDeadlineScheduler,
  type DiscoveredOpenCodeModel,
  type OpenCodeDeadlineScheduler,
} from "./catalog.ts";
import {
  asRecord,
  frameSession,
  listData,
  numberField,
  parseSseChunk,
  stringField,
} from "./records.ts";
import { fillAuthority, toolText, untilAborted } from "./transport-helpers.ts";
import { allowTokens, stepModelCall } from "./step-tokens.ts";
import { releaseFollowedStops, StoppedSubagents } from "./stopped-subagents.ts";
import {
  armFromMessages,
  finishedAfterInput,
  OPEN_REASONING_REPLAY,
  OPEN_TEXT_REPLAY,
  outcomeFrame,
  sseFrames,
  turnReplayFrames,
} from "./turn-replay.ts";

// The catalog load moved to catalog.ts; its names stay importable here.
export {
  allowDiscoveredModels,
  discoverOpenCodeModels,
  OPENCODE_CATALOG_LOAD_LIMIT_MS,
  OPENCODE_EVENT_STREAM_DEADLINE_MS,
  type DiscoveredOpenCodeModel,
  type OpenCodeDeadlineScheduler,
};

// The OpenCode 2 transport (task e47be82a): the /api routes and the
// /api/event frames of @opencode/cli 2.1.4, as recorded on 2026-10-25 in
// fixtures/v2 and internal-docs/opencode-gate/report-2.1.4.md. 2.2.5, 2.2.7,
// 2.4.4 and the pinned 2.6.6 passed the same live tests (report-<version>.md
// there).

export const OPENCODE_PERMISSION_ID_WARNING =
  "Isomux stopped this turn: OpenCode asked to use a tool but sent no id " +
  "with the request, so Isomux had no way to answer it. Tell the office " +
  "owner and check the Isomux service logs.";

export const OPENCODE_AUTH_FAILURE =
  "OpenCode authentication is not configured.";

// The one OpenCode sign-in predicate: the turn's auth signal and the
// backend's detectAuthError both use it.
export function detectOpenCodeAuthError(text: string): boolean {
  return text.includes(OPENCODE_AUTH_FAILURE);
}

import {
  OPENCODE_EVENT_STREAM_LOST_FAILURE,
  OPENCODE_SERVER_STOPPED_FAILURE,
} from "./failure-texts.ts";

export { OPENCODE_EVENT_STREAM_LOST_FAILURE, OPENCODE_SERVER_STOPPED_FAILURE };

export const OPENCODE_SERVER_UNRESPONSIVE_FAILURE =
  "The OpenCode server stopped responding during this turn. Send your message again.";

// The pauses before a turn moves from a dropped stream to a new one, one per
// drop: a turn that loses more streams than this fails.
const OPENCODE_STREAM_DROP_PAUSES_MS = [1_000, 3_000];

export const OPENCODE_SAFETY_PLUGIN_MISSING_FAILURE =
  "OpenCode did not load the Isomux safety checks for this folder, so this turn did not run. Tell the office owner and check the Isomux service logs.";

export const OPENCODE_SETTINGS_MISSING_FAILURE =
  "OpenCode did not load the Isomux settings for this folder, so this turn did not run. Tell the office owner and check the Isomux service logs.";

export const OPENCODE_FOLDER_SETUP_NOTICE =
  "OpenCode is still setting up this folder. The first turn can take a few minutes.";

export const OPENCODE_FOLDER_SETUP_FAILURE =
  "OpenCode did not finish setting up this folder in 3 minutes. Send your message again to keep waiting.";

export const OPENCODE_INSTRUCTIONS_TOO_LARGE_FAILURE =
  "OpenCode refused this agent's system prompt because it is too large, so this turn did not run. Shorten the instructions or memory added to it.";

export const OPENCODE_TURN_STALLED_FAILURE =
  "OpenCode stopped this turn without finishing it. Send your message again.";

export const OPENCODE_COMPACTION_FAILED_NOTICE = "Context compaction failed.";

// A server that still answers health while a folder opens is setting up the
// folder, not frozen, so the turn waits up to this bound. The bound is kept
// from 1.18.35, which installed its plugin SDK into each new config folder
// first: 50-83 s, measured 2026-10-15. 2.1.4 no longer does that (gate P5),
// but at folder open it still imports the folder's .opencode/plugins and
// starts its local MCP commands, with no time limit of its own. A slow 2.1.4
// folder open was not measured.
export const OPENCODE_FOLDER_SETUP_LIMIT_MS = 3 * 60_000;

// Heartbeats keep a stream alive while the turn's session makes no progress,
// for example after a sequence collision (upstream #53146) stops its writes.
// After this long without a frame of the turn's sessions, and while no
// request of the turn waits for the member, the turn asks the server whether
// the session still runs.
export const OPENCODE_TURN_PROGRESS_CHECK_MS = 60_000;
// Between turns, how long the stream stays open after the last background
// work ended with no execution of the agent's session yet: the wake comes
// right after the work's end (task be6635ff).
export const OPENCODE_WAKE_WAIT_MS = 30_000;
// A stream between turns that ends is opened again after this pause, at
// most OPENCODE_WATCH_RETRIES times in a row.
const OPENCODE_WATCH_RETRY_MS = 1_000;
const OPENCODE_WATCH_RETRIES = 3;
// The instruction entry that carries the agent's system prompt. 2.1.4 puts
// it in the system message as <context key="isomux">, and a changed value
// reaches the model at the next step as an update (2026-10-25). 2.1.4 takes
// at most 256 KiB per entry and answers 413 above it; the system prompts of
// this office's OpenCode agents were 19-41 KB on 2026-10-25.
const OPENCODE_INSTRUCTIONS_KEY = "isomux";

// A failure whose message is already member-facing copy. `detail` goes to
// the service log only.
class OpenCodeTurnFailure extends Error {
  readonly detail?: OpenCodeSafetyPluginDetail;
  constructor(
    message: string,
    options?: ErrorOptions & { detail?: OpenCodeSafetyPluginDetail },
  ) {
    super(message, options);
    if (options?.detail) this.detail = options.detail;
  }
}

// The folder setup bound passed on a server that answers health. The server
// is not marked: other agents' turns on it are fine, and a replacement would
// start the setup again.
class OpenCodeFolderSetupFailure extends OpenCodeTurnFailure {}

// The member stopped the turn before its prompt went out.
class OpenCodeTurnStopped extends Error {}

// A turn's first attempt, lost with its server, as its retry needs it.
interface LostAttempt {
  failure: string;
  kind: OpenCodeTurnRetry["failure"];
  at?: OpenCodeTurnStep;
  serverPid: number;
  // The id the attempt gave its input; null when no prompt went out.
  input: string | null;
}

// The frames of a turn's session before its run does anything: the input is
// queued, the run starts, and the session takes its instructions and model
// (fixtures/v2). Any other frame of the turn, its input's delivery included,
// is an effect, and the turn is not retried.
export const RUN_START_FRAMES = new Set([
  "session.inbox.enqueued",
  "session.execution.started",
  "session.instructions.updated",
  "session.model.selected",
]);

export type OpenCodeServerProbe =
  "healthy" | "unhealthy" | "refused" | "silent";

// providerExplains: the provider's own line follows, so this one does not
// repeat that the provider refused.
export function openCodeModelUnavailableFailure(
  model: string,
  providerExplains = false,
): string {
  return providerExplains
    ? `OpenCode cannot use model \`${model}\`.`
    : `OpenCode cannot use model \`${model}\`: the provider refused this model.`;
}

export function openCodeModelGoneFailure(model: string): string {
  return `OpenCode no longer lists model \`${model}\`.`;
}

// A paid model of an OpenCode key provider is missing from the catalog
// because the server's key cannot pay for it (missing, or a workspace with
// no balance), not because OpenCode dropped the model (issue #130): with
// such a key OpenCode hides every paid model and keeps the free ones.
export function openCodePaidCatalogHiddenFailure(model: string): string {
  return (
    `OpenCode cannot use paid model \`${model}\`: the OpenCode server's key is ` +
    "missing or cannot pay for it. Check the OpenCode key in Integrations > " +
    "Model providers, or pick another model."
  );
}

export const OPENCODE_EFFORT_CATALOG_UNAVAILABLE =
  "OpenCode did not return its model list, so this turn runs at the model's default effort.";

// The MCP server configs Isomux sent, per server process, folder and name:
// a hash of url and headers, so a rotated header is sent again. Only a
// cache: after an Isomux restart it is empty, and every server is sent again.
const sentMcpServers = new WeakMap<
  OpenCodeSupervisor,
  { serverKey: string; sent: Map<string, string> }
>();

function mcpServerHash(server: AgentMcpServer): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        server.url,
        Object.entries(server.headers).sort(([a], [b]) => a.localeCompare(b)),
      ]),
    )
    .digest("hex");
}

// The folders whose Isomux top layer was found, per server process (C3).
const checkedConfigs = new WeakMap<
  OpenCodeSupervisor,
  { serverKey: string; folders: Set<string> }
>();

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

type EventSink = (event: NormalizedEvent) => void;

export async function handleOpenCodePermission(
  event: OpenCodePermissionEnvelope,
  options: {
    cwd: string;
    autoApprove: boolean;
    warningState: { shown: boolean };
    reply: (reply: "once" | "reject", message?: string) => Promise<void>;
    sink: EventSink;
    evaluate?: OpenCodeEvaluate;
    // A refusal of a call the chat shows: its refused card replaces the
    // system line (task fcfffe51).
    onRefusal?: (reason: string) => void;
  },
): Promise<"answered" | "prompt"> {
  const result = await evaluateOpenCodePermission(
    event,
    options.cwd,
    options.evaluate,
  );
  if (result.kind === "fail_open") {
    if (!options.warningState.shown) {
      options.warningState.shown = true;
      options.sink({
        kind: "system_text",
        text: SAFETY_WARNING,
      });
    }
    if (!options.autoApprove) return "prompt";
    await options.reply("once");
    return "answered";
  }
  if (result.decision.decision === "deny") {
    // With a message, 2.1.4 fails only this tool with the reason, and the
    // turn goes on (2026-10-25).
    if (options.onRefusal) {
      options.onRefusal(result.decision.reason);
      await options.reply("reject", result.decision.reason);
      return "answered";
    }
    await options.reply("reject", result.decision.reason);
    options.sink({
      kind: "system_text",
      text: result.decision.reason,
    });
    return "answered";
  }
  if (options.autoApprove) {
    await options.reply("once");
    return "answered";
  }
  return "prompt";
}

interface TrackedTool {
  callId: string;
  name: string;
  input: Record<string, unknown>;
  callEmitted: boolean;
  terminal: boolean;
  calledAt?: number;
  // The shell command a shell tool runs, from its progress frame.
  shellId?: string;
}

// What a turn's shell sweep may remove: the running shells of these sessions
// that started at or after since, except the kept ones.
interface ShellSweepScope {
  sessions: Set<string>;
  kept: Set<string>;
  since: number;
}

function toolCall(tool: TrackedTool): NormalizedEvent {
  return {
    kind: "tool_call",
    toolUseId: tool.callId,
    name: tool.name,
    input: tool.input,
  };
}

export function interruptedToolResults(
  tools: Iterable<TrackedTool>,
): NormalizedEvent[] {
  const results: NormalizedEvent[] = [];
  for (const tool of tools) {
    if (!tool.terminal) {
      tool.terminal = true;
      if (!tool.callEmitted) {
        tool.callEmitted = true;
        results.push(toolCall(tool));
      }
      results.push({
        kind: "tool_result",
        toolUseId: tool.callId,
        content: "Tool interrupted.",
        isError: true,
      });
    }
  }
  return results;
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

export class OpenCodeTransport {
  private readonly supervisor: OpenCodeSupervisor;
  private readonly cwd: string;
  private readonly model: string;
  private readonly effort: string;
  private readonly systemPrompt: string | undefined;
  private readonly agentToken: string | undefined;
  private readonly agentId: string | undefined;
  private readonly authorityBroker: OpenCodeAuthorityBroker;
  private readonly agent: string | undefined;
  private readonly resumedSessionId?: string;
  private readonly toolEnvironment?: () => Promise<Record<string, string>>;
  // What the last turn's "environment" step sent, for its subagents.
  private turnEnvironment: Record<string, string> | null = null;
  private readonly contractShapeSink?: (shape: string) => void;
  private readonly safeErrorSink?: OpenCodeSafeErrorSink;
  private readonly streamSilenceSink?: OpenCodeStreamSilenceSink;
  private readonly streamDropSink?: OpenCodeStreamDropSink;
  private readonly turnRetrySink?: OpenCodeTurnRetrySink;
  private readonly completedStepSink?: (
    breakdown: OpenCodeContextBreakdown,
  ) => void;
  private readonly eventStreamDeadlineMs: number;
  private readonly deadlineScheduler: OpenCodeDeadlineScheduler;
  private readonly safetyCheck: OpenCodeEvaluate | undefined;
  private lease: OpenCodeLease | null = null;
  private prefetchedCatalog: {
    serverKey: string;
    load: Promise<DiscoveredOpenCodeModel[]>;
  } | null = null;
  private sessionId: string | null = null;
  // The agent the session runs with, as far as this transport set it: the
  // create value, or the last switch. null for a resumed session, whose
  // stored agent can be another mode's (2.1.4's prompt has no agent field).
  private sessionAgent: string | null = null;
  private initializing: Promise<{
    sessionId: string;
    settle: () => void;
  }> | null = null;
  private abortController: AbortController | null = null;
  private activeTurn = false;
  private abortRequested = false;
  private stopPreStreamWait: (() => void) | null = null;
  private folderSetupNoticeShown = false;
  // Set when this turn's prompt request starts. A later mark for a server
  // that stopped answering replaces it even while other turns run on it.
  private promptSent = false;
  // The open turn's end has begun (its terminal frame arrived): a steer
  // admitted now could only wait for the next turn, so steer() refuses it.
  private turnClosing = false;
  private promptSentAt = 0;
  private turnInput: TurnInput = {
    id: null,
    armed: false,
    early: [],
    rejected: false,
    rejecting: [],
  };
  // A failed turn's session stop that is still in flight. The next prompt
  // waits on it, so that the late interrupt does not stop the next turn.
  private sessionStop: Promise<void> | null = null;
  // Open permission requests: request id -> OpenCode session id. OpenCode
  // runs the tool calls of one step in parallel, and each can ask at once.
  private pendingPermissions = new Map<string, string>();
  // Agent steers admitted into OpenCode's inbox that it has not delivered
  // yet: the inbox id (msg_<steerId>, chosen here so the delivered frame is
  // recognized even when it outruns the admit's answer) -> the orchestrator's
  // steer id and the admit, which a cancel waits on so it never races it.
  private readonly pendingSteers = new Map<
    string,
    { steerId: string; admitted: Promise<boolean> }
  >();
  // The open turn's question forms: form id -> session id.
  private openForms = new Map<string, string>();
  // The open turn's subagent sessions, nested ones included, and the ones of
  // earlier turns that still run in the background.
  private subagentSessions = new Set<string>();
  // The adapter's sink, for what OpenCode does between turns.
  private sessionSink: EventSink | null = null;
  // The background work of the agent's session and its subagents, as the
  // desk lists it: agent:<child session>, command:<shell id>, job:<job id>.
  // Since 2.4.4 every subagent runs in the background, and the end of any of
  // this work wakes the agent's session (task be6635ff).
  private background = new Map<string, ReportedBackgroundTask>();
  // A subagent's running job, by child session: a stop cancels the job. A
  // subagent that a report woke runs with no job.
  private childJobs = new Map<string, string>();
  // A subagent's parent session: 2.6.6 lets a subagent start its own, and
  // the end of one wakes its parent (task d4f350f0).
  private childParents = new Map<string, string>();
  // A subagent's label by its entry's key, for when it runs again.
  private childLabels = new Map<string, string>();
  // Subagents on the list because the end of one of theirs wakes them, until
  // they start: the wait that takes one off when it does not.
  private childWakes = new Map<string, unknown>();
  // Entries whose label is the fallback: no title or description yet.
  private fallbackLabels = new Set<string>();
  private readonly stoppedSubagents: StoppedSubagents;
  // A turn ended while subagents run on: its lease turn and its authority
  // binding stay until the last one ends, as on 2.2.7, where the child ran
  // inside the turn (releaseChildHold).
  private childHold = false;
  private reportedBackground = "[]";
  // When background work last ended: its wake can still come.
  private backgroundEndedAt = 0;
  // The stream read between turns (watchBackground).
  private watcher: AbortController | null = null;
  // A turn of OpenCode's own, from the start of the execution Isomux did not
  // send to its end.
  private engineTurnRun: Promise<void> | null = null;
  // The shells the open turn's tools moved to the background, or that ended
  // with their tool. A stop does not remove them.
  private keptShells = new Set<string>();
  // The open turn's sink, so a request that OpenCode closes outside a member
  // answer can be withdrawn from the orchestrator.
  private turnSink: EventSink | null = null;
  // The open turn did something a second prompt could repeat or contradict:
  // a frame of its run beyond the input's queueing, or a steer (task
  // 824be3df). Only a turn without one is retried.
  private turnEffect = false;
  // From a retry's start until its turn begins on the new server: a stop
  // then only marks the turn, since no prompt is out to interrupt.
  private retrying = false;
  // A failed turn's input that may still be a pending inbox row.
  private staleInput: { id: string } | null = null;
  // Restarts the open turn's progress check after a member answer.
  private resumeProgressCheck: (() => void) | null = null;
  private closed = false;
  private authorityBinding: OpenCodeAuthorityBinding | null = null;
  private readonly limited: OpenCodeLimitedSession | undefined;
  private readonly prepare: (() => Promise<void>) | undefined;

  constructor(options: OpenCodeTransportOptions) {
    this.supervisor = options.supervisor ?? openCodeSupervisor;
    this.cwd = options.cwd;
    this.model = options.model;
    this.effort = options.effort ?? DEFAULT_EFFORT;
    this.agentToken = options.agentToken;
    this.agentId = options.agentId;
    this.authorityBroker = options.authorityBroker ?? openCodeAuthorityBroker;
    if (this.agentToken && this.agentId) {
      this.authorityBinding = this.authorityBroker.bind(
        this.agentId,
        this.agentToken,
      );
    }
    const binding = this.authorityBinding;
    this.systemPrompt =
      binding && options.systemPrompt !== undefined
        ? fillAuthority(options.systemPrompt, binding)
        : options.systemPrompt;
    this.agent = options.agent;
    this.resumedSessionId = options.sessionId;
    this.toolEnvironment = options.toolEnvironment;
    this.contractShapeSink = options.contractShapeSink;
    this.safeErrorSink = options.safeErrorSink;
    this.streamSilenceSink = options.streamSilenceSink;
    this.streamDropSink = options.streamDropSink;
    this.turnRetrySink = options.turnRetrySink;
    this.completedStepSink = options.completedStepSink;
    this.eventStreamDeadlineMs =
      options.eventStreamDeadlineMs ?? OPENCODE_EVENT_STREAM_DEADLINE_MS;
    this.deadlineScheduler = options.deadlineScheduler ?? realDeadlineScheduler;
    this.stoppedSubagents = new StoppedSubagents(
      (path, init) => this.request(path, init),
      this.deadlineScheduler,
      this.eventStreamDeadlineMs,
    );
    this.safetyCheck = options.safetyCheck;
    this.limited = options.limited;
    this.prepare = options.prepare;
  }

  // The rules a session of `agent` gets at create and at a switch.
  private sessionRules(agent: string): OpenCodeRule[] {
    return this.limited ? this.limited.rules : openCodeAgentRules(agent);
  }

  async getModelContextLimit(): Promise<number | null> {
    return (await this.getModelLimits())?.context ?? null;
  }

  // The chosen model's limits from the kept catalog, or null when the
  // catalog gives it no context limit.
  async getModelLimits(): Promise<{
    context: number;
    input?: number;
  } | null> {
    const models = await this.outsideTurn(() => this.catalog().catch(() => []));
    const model = models.find((entry) => entry.id === this.model);
    if (model?.contextLimit === undefined) return null;
    return {
      context: model.contextLimit,
      ...(model.inputLimit !== undefined ? { input: model.inputLimit } : {}),
    };
  }

  modelId(): string {
    return this.model;
  }

  // The agent this transport's mode runs with: build for a normal session.
  private modeAgent(): string {
    return this.agent ?? "build";
  }

  private catalog(): Promise<DiscoveredOpenCodeModel[]> {
    if (!this.lease)
      return Promise.reject(
        new Error("OpenCode transport is not initialized."),
      );
    return keptCatalog(
      this.supervisor,
      this.lease,
      this.cwd,
      this.deadlineScheduler,
    );
  }

  // The variant for the chosen effort on the server that receives the
  // prompt, or the notice that this turn runs at the model's default effort.
  private async resolveEffort(): Promise<{
    variant?: EffortLevel;
    notice?: string;
  }> {
    const lease = this.lease!;
    for (;;) {
      const serverKey = lease.serverKey;
      // A turn makes one catalog request at most: a failed prefetch for this
      // server is the answer, not a reason to load again.
      const prefetch = this.prefetchedCatalog;
      this.prefetchedCatalog = null;
      const resolved = await this.effortFrom(
        prefetch && prefetch.serverKey === serverKey
          ? prefetch.load
          : this.catalog(),
      );
      if (lease.serverKey === serverKey) return resolved;
    }
  }

  private async effortFrom(
    catalog: Promise<DiscoveredOpenCodeModel[]>,
  ): Promise<{ variant?: EffortLevel; notice?: string }> {
    let models: DiscoveredOpenCodeModel[];
    try {
      models = await this.withinCatalogWait(catalog);
    } catch {
      return { notice: OPENCODE_EFFORT_CATALOG_UNAVAILABLE };
    }
    const levels: string[] =
      models
        .find((model) => model.id === this.model)
        ?.supportedEfforts.map((option) => option.level) ?? [];
    if (levels.includes(this.effort))
      return { variant: this.effort as EffortLevel };
    // A model without variants has no effort to honor (the dialogs hide the
    // field), and a model missing from the catalog fails at the prompt.
    if (levels.length === 0) return {};
    return { notice: effortUnavailableNotice(this.model, this.effort) };
  }

  // One initialization at a time, so one lease. The caller whose initialize
  // acquires owns the hold that acquire takes and ends it with the settle it
  // gets back. A caller that waited for another one's initialization runs as
  // on an initialized transport: no hold outside a turn, and a turn takes its
  // own at beginTurn. A failed initialization ends its own hold.
  private async initialize(
    sink: EventSink,
    withinTurn = false,
    onStep?: (step: OpenCodeTurnStep) => void,
  ): Promise<{ sessionId: string; settle: () => void }> {
    if (this.sessionId) return { sessionId: this.sessionId, settle: () => {} };
    onStep?.("acquire");
    while (this.initializing) {
      await this.initializing.catch(() => {});
      if (this.sessionId) {
        sink({
          kind: "system_init",
          sessionId: this.sessionId,
          model: this.model,
        });
        return { sessionId: this.sessionId, settle: () => {} };
      }
    }
    if (this.closed) throw new Error("OpenCode transport is closed.");
    const run = (async () => {
      try {
        return await this.openSession(sink, withinTurn, onStep);
      } finally {
        this.initializing = null;
      }
    })();
    this.initializing = run;
    return run;
  }

  private async openSession(
    sink: EventSink,
    withinTurn: boolean,
    onStep?: (step: OpenCodeTurnStep) => void,
  ): Promise<{ sessionId: string; settle: () => void }> {
    if (this.prepare) {
      onStep?.("access");
      try {
        await this.prepare();
      } catch (error) {
        throw new OpenCodeTurnFailure(
          error instanceof Error && error.message
            ? error.message
            : "Isomux could not prepare this agent's OpenCode session.",
          { cause: error },
        );
      }
    }
    const lease = await this.supervisor.acquire();
    // close() ran during the acquire and had no lease to release.
    if (this.closed) {
      lease.release();
      throw new Error("OpenCode transport is closed.");
    }
    // An initialization that failed after its acquire left its lease.
    this.lease?.release();
    this.lease = lease;
    const settle = () => lease.settle();
    try {
      // A turn-sending transport loads the catalog alongside the session.
      if (this.systemPrompt !== undefined) {
        const load = this.catalog();
        load.catch(() => {});
        this.prefetchedCatalog = { serverKey: lease.serverKey, load };
      }
      let sessionId: string;
      if (this.resumedSessionId) {
        sessionId = this.resumedSessionId;
      } else {
        onStep?.("session");
        const agent = this.modeAgent();
        const init = {
          method: "POST",
          // C1: the agent and its full rule list. The location has no
          // workspace: 2.1.4 then runs shell commands with the session's
          // environment (core/src/shell.ts:268-272).
          body: JSON.stringify({
            title: "Isomux OpenCode session",
            location: { directory: this.cwd },
            agent,
            permissions: this.sessionRules(agent),
          }),
        };
        const body = allowSession(
          withinTurn
            ? await this.withinDeadline(
                (signal) =>
                  this.request("/api/session", { ...init, signal }).then((r) =>
                    r.json(),
                  ),
                { notice: sink },
              )
            : await this.request("/api/session", init).then((r) => r.json()),
        );
        this.contractShapeSink?.("http:session:{data:{id:string}}");
        sessionId = body.id;
        this.sessionAgent = agent;
      }
      this.sessionId = sessionId;
      sink({ kind: "system_init", sessionId, model: this.model });
      return { sessionId, settle };
    } catch (error) {
      settle();
      throw error;
    }
  }

  // A turn's sink: the turn's end (its usage, the requests it leaves, its
  // session's stop after a failure) before the turn_completed goes out. An
  // owned turn and a turn of OpenCode's own share it.
  private turnEmitter(
    sink: EventSink,
    billedSteps: Map<string, { usage?: TokenUsage; cost?: number }>,
    state: {
      settled: () => boolean;
      settle: () => void;
      promptOut: () => boolean;
      promptInput: () => string | null;
      turnStarted: () => boolean;
      controller: () => AbortController | undefined;
    },
  ): EventSink {
    return (event) => {
      if (event.kind === "turn_completed") {
        if (state.settled()) return;
        state.settle();
        // OpenCode charges per step and per compaction. A repeated frame
        // replaces its snapshot; it must not charge the turn twice.
        let usage: TokenUsage | undefined;
        let cost: number | undefined;
        for (const step of billedSteps.values()) {
          if (step.usage) {
            usage ??= {
              inputTokens: 0,
              outputTokens: 0,
              cacheReadInputTokens: 0,
              cacheCreationInputTokens: 0,
            };
            usage.inputTokens += step.usage.inputTokens;
            usage.outputTokens += step.usage.outputTokens;
            usage.cacheReadInputTokens += step.usage.cacheReadInputTokens;
            usage.cacheCreationInputTokens +=
              step.usage.cacheCreationInputTokens;
          }
          if (step.cost !== undefined) cost = (cost ?? 0) + step.cost;
        }
        event = {
          ...event,
          ...(usage ? { usage } : {}),
          ...(cost !== undefined ? { cost } : {}),
          ...(usage || cost !== undefined
            ? {
                costMode: "turn" as const,
                usageId: createHash("sha256")
                  .update(
                    JSON.stringify([
                      this.sessionId,
                      [...billedSteps.keys()].sort(),
                    ]),
                  )
                  .digest("hex"),
              }
            : {}),
        };
        this.activeTurn = false;
        this.retrying = false;
        // The input of a failed turn can still be a pending inbox row, which
        // OpenCode promotes with the next prompt: the next turn cancels it.
        const promptInput = state.promptInput();
        if (
          event.status === "failed" &&
          state.promptOut() &&
          promptInput &&
          !this.turnInput.armed
        )
          this.staleInput = { id: promptInput };
        // A request still open when the turn ends can never be answered, so
        // OpenCode gets a reject and does not wait on it. A request that
        // arrives late is refused in the same way (consumeEvents).
        // A request of a subagent that runs on in the background stays: its
        // card stays open, and the stream between turns reads its answer.
        const rejected = this.rejectPendingPermission(true);
        // A turn that fails after its prompt went out stops its session, so
        // that it does not run on unseen. The interrupt comes after the
        // reject, as in abort(). A stopped server has nothing to stop, and a
        // marked one is replaced. After a failure OpenCode reported itself,
        // the session is idle already and the interrupt changes nothing: one
        // rule for every failure is deliberate.
        if (
          event.status === "failed" &&
          state.promptOut() &&
          event.error !== OPENCODE_SERVER_STOPPED_FAILURE &&
          event.error !== OPENCODE_SERVER_UNRESPONSIVE_FAILURE &&
          this.sessionId
        ) {
          const path = `/api/session/${encodeURIComponent(this.sessionId)}/interrupt`;
          const scope = this.shellSweepScope();
          const stop: Promise<void> = rejected
            .then(() => this.request(path, { method: "POST" }))
            .then(
              () => undefined,
              () => undefined,
            )
            // A steer this turn admitted must not outlive it; the next turn
            // waits this chain out before its prompt.
            .then(() => this.cancelPendingSteers())
            .then(() => this.sweepLeakedShells(scope))
            .finally(() => {
              if (this.sessionStop === stop) this.sessionStop = null;
            });
          this.sessionStop = stop;
        }
        for (const [id, owner] of this.pendingPermissions) {
          if (this.liveChild(owner)) continue;
          this.pendingPermissions.delete(id);
          sink({ kind: "approval_withdrawn", approvalId: id });
        }
        this.openForms.clear();
        this.turnSink = null;
        this.resumeProgressCheck = null;
        // A subagent that runs on keeps the turn's server and its office
        // calls (releaseChildHold).
        // A turn that ended before it began keeps a hold it found while
        // children run, and ends it when none does.
        const held = this.childHold;
        const hold =
          (state.turnStarted() || held) && this.liveChildren().length > 0;
        this.childHold = hold;
        if (!hold) {
          this.authorityBinding?.deactivate();
          if (state.turnStarted() || held) this.lease?.endTurn();
        }
        state.controller()?.abort();
        sink(event);
        // Background work that runs on: read on until it ends and its wake
        // comes.
        this.watchBackground();
        return;
      }
      sink(event);
    };
  }

  // Resolves with the id of the input once OpenCode answered the prompt
  // (settleInputs), false when OpenCode did not get it, or null when it can
  // have it but gave no answer.
  async send(
    parts: OpenCodePromptPart[],
    sink: EventSink,
  ): Promise<string | null | false> {
    // The owned turn reads a stream of its own. A turn of OpenCode's own ends
    // first: the desk shows it busy, so a message waits for it anyway.
    this.stopWatcher();
    if (this.engineTurnRun) await this.engineTurnRun;
    this.stopWatcher();
    const billedSteps = new Map<
      string,
      { usage?: TokenUsage; cost?: number }
    >();
    let settled = false;
    let turnStarted = false;
    let controller: AbortController | undefined;
    // Set when this turn's prompt request starts. this.promptSent can still
    // hold the previous turn's value until this turn begins.
    let promptOut = false;
    // The id the current attempt gave its prompt's input; null until its
    // prompt goes out.
    let promptInput: string | null = null;
    // What send returns: false until an attempt's prompt request starts.
    let taken: string | null | false = false;
    // The step a failure happened in, for the journal.
    let step: OpenCodeTurnStep | undefined;
    // 1 for the first attempt, 2 for its one retry on a new server (task
    // 824be3df). A late failure or event of a previous attempt is dropped.
    let attempt = 1;
    // The pid of the server the current attempt's turn began on.
    let attemptPid = 0;
    let settingsNoticeShown = false;
    this.turnEffect = false;
    this.sessionSink = sink;
    const emit = this.turnEmitter(sink, billedSteps, {
      settled: () => settled,
      settle: () => {
        settled = true;
      },
      promptOut: () => promptOut,
      promptInput: () => promptInput,
      turnStarted: () => turnStarted,
      controller: () => controller,
    });
    this.turnSink = emit;
    const fail = (
      error: unknown,
      context: string,
      at = step,
      from = attempt,
    ): void => {
      // Late failures after settlement or intentional close are deliberately
      // silent, and so are a previous attempt's.
      if (settled || this.closed || from !== attempt) return;
      const safeError = allowTransportError(
        error instanceof OpenCodeTurnFailure ? error.cause : error,
      );
      const failure =
        error instanceof OpenCodeUnsupportedHostError ||
        error instanceof OpenCodeTurnFailure
          ? error.message
          : `${context} (${safeError.name}${safeError.code ? `/${safeError.code}` : ""}; HTTP status: ${safeError.statusCode ?? "unavailable"}).`;
      // Observability must not stop delivery of the failed completion.
      try {
        this.safeErrorSink?.(safeError, {
          ...this.errorContext(failure, at),
          ...(error instanceof OpenCodeTurnFailure && error.detail
            ? { detail: error.detail }
            : {}),
        });
      } catch {
        console.error("OpenCode error sink failed.");
      }
      const lost = from === 1 ? this.serverLoss(error) : null;
      if (lost) {
        retry({ failure, kind: lost, at });
        return;
      }
      const sessionNotFound = stringField(asRecord(error), "sessionNotFound");
      emit({
        kind: "turn_completed",
        status: "failed",
        error: failure,
        ...(sessionNotFound ? { sessionNotFound } : {}),
      });
    };
    // GitHub #87: the shared server stopped answering or stopped, and the
    // turn had no effect yet, so it goes once more to the server that
    // replaces it. The turn stays open: activeTurn holds, so a stop works
    // in place, and promptSent drops, so a steer is refused until the new
    // prompt.
    const retry = (from: {
      failure: string;
      kind: OpenCodeTurnRetry["failure"];
      at?: OpenCodeTurnStep;
    }): void => {
      const lost: LostAttempt = {
        ...from,
        // A first attempt that failed before its turn began lost the
        // server its lease had then.
        serverPid: attemptPid || (this.lease?.pid ?? 0),
        input: promptOut ? promptInput : null,
      };
      attempt = 2;
      this.retrying = true;
      this.promptSent = false;
      promptOut = false;
      promptInput = null;
      // The input the next turn cancels if this retry never gets to it. A
      // first attempt that failed before its prompt never reached the
      // cancel of an earlier turn's input, so that one is kept.
      if (lost.input !== null && !this.turnInput.armed)
        this.staleInput = { id: lost.input };
      this.resumeProgressCheck = null;
      this.authorityBinding?.deactivate();
      if (turnStarted) this.lease?.endTurn();
      turnStarted = false;
      controller?.abort();
      runAttempt(2, lost).catch(() => {
        console.error("OpenCode turn retry failed.");
      });
    };
    if (this.systemPrompt === undefined) {
      fail(
        new Error(),
        "OpenCode cannot send a turn without an Isomux system prompt",
      );
      return taken;
    }
    if (this.systemPrompt.includes(OPENCODE_TURN_HANDLE_PLACEHOLDER)) {
      fail(
        new Error(),
        "OpenCode cannot send office instructions without an authority binding",
      );
      return taken;
    }
    // A skill's office calls carry the turn handle placeholder too
    // (command-handlers.ts executeSkill).
    let turnText = parts
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("\n\n");
    // Files go out only as data: URIs: 2.1.4 reads a file: URI from the
    // server's own disk (probe pf, 2026-11-01).
    const files = parts.flatMap((part) =>
      part.type === "file" && part.uri.startsWith("data:")
        ? [{ uri: part.uri, mime: part.mime, name: part.name }]
        : [],
    );
    if (turnText.includes(OPENCODE_TURN_HANDLE_PLACEHOLDER)) {
      if (!this.authorityBinding) {
        fail(
          new Error(),
          "OpenCode cannot send office calls without an authority binding",
        );
        return taken;
      }
      turnText = fillAuthority(turnText, this.authorityBinding);
    }
    this.folderSetupNoticeShown = false;
    // One attempt: from the session to the prompt's answer. lost: the first
    // attempt, when this is its retry.
    const runAttempt = async (
      mine: number,
      lost?: LostAttempt,
    ): Promise<void> => {
      const stale = () => settled || this.closed || attempt !== mine;
      const emitHere: EventSink = (event) => {
        if (attempt === mine) emit(event);
      };
      // The event stream reports its own failures, whatever step the turn
      // is in.
      const failInStream = (error: unknown, context: string): void =>
        fail(error, context, "event_stream", mine);
      // Set once the retry passed its checks and the member saw its notice.
      let announced = false;
      let settleAcquire = () => {};
      try {
        const { sessionId, settle } = await this.initialize(
          emitHere,
          true,
          (next) => {
            step = next;
          },
        );
        settleAcquire = settle;
        if (stale()) return;
        step = "begin_turn";
        await this.lease!.beginTurn();
        turnStarted = true;
        if (stale()) return;
        attemptPid = this.lease!.pid;
        // A saved setting's server replacement waits for this turn, so the
        // turn runs on the previous settings (task d4a7031e).
        if (this.lease!.replacementPending && !settingsNoticeShown) {
          settingsNoticeShown = true;
          emitHere({
            kind: "system_text",
            text: msg("systemEntries.openCodePreviousSettings"),
          });
        }
        this.authorityBinding?.activate(this.lease!.pid);
        this.activeTurn = true;
        // A stop while the retry waited for the new server stays.
        if (!lost) this.abortRequested = false;
        this.retrying = false;
        if (this.abortRequested) {
          emitHere({ kind: "turn_completed", status: "interrupted" });
          return;
        }
        this.promptSent = false;
        this.turnClosing = false;
        this.turnInput = {
          id: null,
          armed: false,
          early: [],
          rejected: false,
          rejecting: [],
        };
        controller = new AbortController();
        this.abortController = controller;
        if (lost) {
          // The first attempt's input must not run with this prompt, and an
          // input OpenCode already took must not go in twice.
          const lostInput = lost.input;
          if (lostInput !== null) {
            let clear = false;
            // Bounded as a request before the stream: a replacement that does
            // not answer is marked, and a stop ends the wait.
            try {
              clear = await this.withinDeadline(
                (signal) => this.clearLostInput(sessionId, lostInput, signal),
                { signal: controller.signal, notice: emitHere },
              );
            } catch (error) {
              if (error instanceof OpenCodeTurnStopped) throw error;
              clear = false;
            }
            if (stale()) return;
            if (!clear) {
              emitHere({
                kind: "turn_completed",
                status: "failed",
                error: lost.failure,
              });
              return;
            }
            this.staleInput = null;
          }
          announced = true;
          emitHere({
            kind: "system_text",
            text: msg("systemEntries.openCodeTurnRetried"),
          });
          try {
            this.turnRetrySink?.({
              ...(this.agentId ? { agentId: this.agentId } : {}),
              sessionId,
              failure: lost.kind,
              ...(lost.at ? { step: lost.at } : {}),
              serverPid: lost.serverPid,
            });
          } catch {
            console.error("OpenCode turn retry sink failed.");
          }
        }
        step = "event_stream";
        try {
          await this.consumeEvents(
            sessionId,
            emitHere,
            controller.signal,
            failInStream,
            billedSteps,
          );
        } catch (error) {
          if (
            controller.signal.aborted ||
            error instanceof OpenCodeTurnStopped ||
            error instanceof OpenCodeFolderSetupFailure
          )
            throw error;
          // No prompt is out yet, so recovery replays nothing. When the guard
          // keeps a live server another turn uses, a missed deadline fails the
          // turn in member words.
          step = "recovery";
          try {
            await this.lease!.recoverBeforePrompt();
          } catch (recoveryError) {
            throw error instanceof OpenCodeTurnFailure ? error : recoveryError;
          }
          this.authorityBinding?.activate(this.lease!.pid);
          step = "event_stream";
          await this.consumeEvents(
            sessionId,
            emitHere,
            controller.signal,
            failInStream,
            billedSteps,
          );
        }
        if (stale()) return;
        const session = encodeURIComponent(sessionId);
        // 1010dd4b: the session's shell commands run with the environment of
        // the agent's conversation, without the server's password. The store
        // is in memory, so a replaced server needs it again: every turn.
        if (this.toolEnvironment) {
          step = "environment";
          const variables = await this.withinDeadline(
            (bounded) => untilAborted(this.toolEnvironment!(), bounded),
            { signal: controller.signal, notice: emitHere },
          );
          this.turnEnvironment = variables;
          if (stale()) return;
          await this.request(`/api/session/${session}/environment`, {
            method: "PUT",
            signal: controller.signal,
            body: JSON.stringify({ variables }),
          });
        }
        if (stale()) return;
        step = "mcp";
        await this.syncMcpServers(controller.signal, emitHere);
        if (stale()) return;
        step = "config";
        await this.requireIsomuxConfig(controller.signal, emitHere);
        if (stale()) return;
        step = "safety_plugin";
        await this.requireSafetyPlugin(controller.signal, emitHere);
        if (stale()) return;
        if (this.limited) {
          step = "access";
          await this.requireLimitedFolder(controller.signal, emitHere);
          if (stale()) return;
        }
        // After beginTurn and recovery, which can each replace the server.
        const { variant, notice } = await this.resolveEffort();
        if (stale()) return;
        await this.previousSessionStop();
        if (stale()) return;
        // A steer row a previous turn's cancel could not reach (its server was
        // replaced mid-turn) must not ride into this run: OpenCode promotes
        // pending steers before the input they were never claimed with.
        await this.cancelPendingSteers();
        if (stale()) return;
        await this.cancelStaleInput(sessionId);
        if (stale()) return;
        // A stop during the waits above: no prompt is out, so none goes.
        if (this.abortRequested) {
          emitHere({ kind: "turn_completed", status: "interrupted" });
          return;
        }
        if (notice) emitHere({ kind: "system_text", text: notice });
        // R7: the session runs with this mode's agent and its rules. 2.1.4
        // changes an agent only through this route; PATCH ignores the field
        // (2026-10-25).
        const agent = this.modeAgent();
        if (this.sessionAgent !== agent) {
          // Rules set on the session come after the agent's own, so the
          // session takes the new agent's rules first (C1).
          step = "permissions";
          await this.request(`/api/session/${session}`, {
            method: "PATCH",
            signal: controller.signal,
            body: JSON.stringify({ permissions: this.sessionRules(agent) }),
          });
          if (stale()) return;
          step = "agent";
          await this.request(`/api/session/${session}/agent`, {
            method: "POST",
            signal: controller.signal,
            body: JSON.stringify({ agent }),
          });
          this.sessionAgent = agent;
        }
        if (stale()) return;
        // A PUT of the same value changes nothing for the model.
        step = "instructions";
        try {
          await this.request(
            `/api/experimental/session/${session}/instructions/entries/${OPENCODE_INSTRUCTIONS_KEY}`,
            {
              method: "PUT",
              signal: controller.signal,
              body: JSON.stringify({ value: this.systemPrompt }),
            },
          );
        } catch (error) {
          if (asRecord(error).statusCode === 413)
            throw new OpenCodeTurnFailure(
              OPENCODE_INSTRUCTIONS_TOO_LARGE_FAILURE,
              { cause: error },
            );
          throw error;
        }
        if (stale()) return;
        // E4: an explicit model on every prompt. Without one, 2.1.4 runs the
        // prompt on its default free cloud model.
        step = "model";
        const [providerID, modelID] = splitModel(this.model);
        await this.request(`/api/session/${session}/model`, {
          method: "POST",
          signal: controller.signal,
          body: JSON.stringify({
            model: { providerID, id: modelID, ...(variant ? { variant } : {}) },
          }),
        });
        if (stale()) return;
        await releaseFollowedStops(sessionId);
        if (stale()) return;
        if (this.abortRequested) {
          emitHere({ kind: "turn_completed", status: "interrupted" });
          return;
        }
        step = "prompt";
        // The transport names the input, so a lost prompt is found by its id
        // even when its answer never came (task 864e01b1). A retry names its
        // input anew.
        const chosen = `msg_isomux-input-${randomUUID()}`;
        promptInput = chosen;
        promptOut = true;
        const postPrompt = () => {
          taken = null;
          this.promptSent = true;
          this.promptSentAt = Date.now();
          return this.request(`/api/session/${session}/prompt`, {
            method: "POST",
            signal: controller!.signal,
            body: JSON.stringify({
              id: chosen,
              text: turnText,
              ...(files.length > 0 ? { files } : {}),
            }),
          });
        };
        let response: Response;
        try {
          response = await postPrompt();
        } catch (error) {
          const gone = stringField(asRecord(error), "locationNotFound");
          if (!gone) throw error;
          // The session's folder is gone (a model can move its session with
          // OpenCode's session.move tool, into a folder deleted later). The
          // session goes back to the agent's folder and the prompt goes once
          // more, with the same id: the 404 took no input. No steer is
          // admitted until then, or it would run before the input.
          this.promptSent = false;
          taken = false;
          try {
            await this.request(`/api/session/${session}/move`, {
              method: "POST",
              signal: controller.signal,
              body: JSON.stringify({ directory: this.cwd }),
            });
          } catch (moveError) {
            // Only OpenCode's refusal drops the session (the manager starts
            // a new conversation); a move with no answer fails as today.
            if (typeof asRecord(moveError).statusCode !== "number")
              throw moveError;
            throw Object.assign(moveError as Error, {
              sessionNotFound: sessionId,
            });
          }
          // The move runs a busy period of its own (session.execution.started
          // and .succeeded, 2.4.4): its end comes before this input is
          // delivered, so decideEarly skips it.
          if (stale()) return;
          if (this.abortRequested) {
            emitHere({ kind: "turn_completed", status: "interrupted" });
            return;
          }
          emitHere({
            kind: "system_text",
            text: msg("systemEntries.openCodeSessionMoved", {
              from: gone,
              to: this.cwd,
            }),
          });
          try {
            response = await postPrompt();
          } catch (againError) {
            if (stringField(asRecord(againError), "locationNotFound"))
              throw Object.assign(againError as Error, {
                sessionNotFound: sessionId,
              });
            throw againError;
          }
        }
        const input = stringField(
          asRecord(asRecord(await response.json()).data),
          "id",
        );
        // The first attempt's prompt answered late, after its retry began.
        if (attempt !== mine) return;
        this.contractShapeSink?.("http:prompt:{data:{id:string}}");
        if (input !== chosen)
          throw new Error("OpenCode returned an invalid prompt answer.");
        this.turnInput.id = input;
        taken = input;
        // The send's receipt names the first attempt's input, which the
        // retry withdrew: the office's record takes the new id.
        if (lost?.input)
          emitHere({ kind: "input_renamed", from: lost.input, to: input });
        this.turnInput.onId?.();
      } catch (error) {
        if (attempt !== mine) return;
        if (error instanceof OpenCodeTurnStopped) {
          emitHere({ kind: "turn_completed", status: "interrupted" });
          return;
        }
        // A retry that failed before its checks passed ends as the first
        // attempt did; the new error goes to the journal as its cause.
        if (lost && !announced) {
          fail(
            new OpenCodeTurnFailure(lost.failure, { cause: error }),
            "",
            step,
            mine,
          );
          return;
        }
        fail(error, "OpenCode turn failed", step, mine);
      } finally {
        // A turn that ended before beginTurn, even a silent one after close(),
        // still holds its acquire; after beginTurn this is a no-op.
        settleAcquire();
      }
    };
    await runAttempt(1);
    return taken;
  }

  // The shared server was lost under the turn, and nothing the turn did
  // could repeat: the one case a turn is retried (task 824be3df).
  private serverLoss(error: unknown): OpenCodeTurnRetry["failure"] | null {
    if (
      this.turnEffect ||
      this.abortRequested ||
      this.closed ||
      !(error instanceof OpenCodeTurnFailure)
    )
      return null;
    if (error.message === OPENCODE_SERVER_UNRESPONSIVE_FAILURE)
      return "unresponsive";
    if (error.message === OPENCODE_SERVER_STOPPED_FAILURE) return "stopped";
    return null;
  }

  // On the new server, before the retry's prompt. False when OpenCode
  // already took the lost input into the conversation: a delivered input
  // keeps the id the transport gave it, answered or not.
  private async clearLostInput(
    sessionId: string,
    input: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    const messages = (await this.readMessages(sessionId, signal)).map(asRecord);
    if (
      messages.some(
        (message) =>
          stringField(message, "id") === input && message.type === "user",
      )
    )
      return false;
    await this.cancelPendingInput(sessionId, input, signal);
    return true;
  }

  // A frozen 2.2.7 or 2.4.4 server keeps an answered input as a pending inbox row,
  // and its replacement promotes that row with the next prompt (probe,
  // 2026-12-03). A cancel of a row that is gone answers 204 or 404.
  private async cancelPendingInput(
    sessionId: string,
    input: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const session = encodeURIComponent(sessionId);
    const rows = listData(
      await this.request(
        `/api/session/${session}/inbox`,
        signal ? { signal } : {},
      ).then((r) => r.json()),
    ).map(asRecord);
    for (const row of rows) {
      const id = stringField(row, "id");
      if (id !== input) continue;
      await this.request(
        `/api/session/${session}/inbox/${encodeURIComponent(id)}`,
        { method: "DELETE", ...(signal ? { signal } : {}) },
      ).catch((error: unknown) => {
        if (asRecord(error).statusCode !== 404) throw error;
      });
    }
  }

  // The previous turn failed with its input maybe still pending. Best
  // effort, as the steer cancel: a row this misses runs with this prompt.
  private async cancelStaleInput(sessionId: string): Promise<void> {
    const stale = this.staleInput;
    if (!stale) return;
    this.staleInput = null;
    await this.cancelPendingInput(sessionId, stale.id).catch(() => undefined);
  }

  // Waits up to the stream deadline for a failed turn's session stop. A
  // stop request to a server that froze must not hold the next turn.
  private async previousSessionStop(): Promise<void> {
    const stop = this.sessionStop;
    if (!stop) return;
    let timer: unknown;
    const bound = new Promise<void>((resolve) => {
      timer = this.deadlineScheduler.setTimeout(
        resolve,
        this.eventStreamDeadlineMs,
      );
    });
    try {
      await Promise.race([stop, bound]);
    } finally {
      this.deadlineScheduler.clearTimeout(timer);
    }
  }

  // An agent steer into the running turn, through OpenCode's own inbox
  // (internal-docs/steer-delivery-design.md §3.5, probed on 2.2.5).
  // delivery:"steer" makes the run promote the text at its next step
  // boundary: the running tool finishes and the next model request carries
  // the steer, with no interrupt. resume:false admits WITHOUT scheduling a
  // run, so a steer that misses the run's last boundary check stays a
  // pending inbox row instead of starting an unowned run; the turn's end
  // cancels it and the orchestrator's flush delivers it. Answers false,
  // never throws, when no turn is running or OpenCode refused the admit.
  async steer(text: string, steerId: string): Promise<boolean> {
    if (
      !this.activeTurn ||
      !this.promptSent ||
      this.abortRequested ||
      this.turnClosing ||
      !this.sessionId
    )
      return false;
    const inboxId = `msg_${steerId}`;
    this.turnEffect = true;
    const admitted = this.admitSteer(inboxId, text);
    this.pendingSteers.set(inboxId, { steerId, admitted });
    if (await admitted) return true;
    const entry = this.pendingSteers.get(inboxId);
    if (entry?.admitted === admitted) this.pendingSteers.delete(inboxId);
    return false;
  }

  private async admitSteer(inboxId: string, text: string): Promise<boolean> {
    if (!this.sessionId) return false;
    try {
      const response = await this.request(
        `/api/session/${encodeURIComponent(this.sessionId)}/prompt`,
        {
          method: "POST",
          body: JSON.stringify({
            id: inboxId,
            text,
            delivery: "steer",
            resume: false,
          }),
        },
      );
      const data = asRecord(asRecord(await response.json()).data);
      // The admit must carry the id this transport chose: the delivered
      // frame and the cancel both key on it. A duplicate id is a 409 the
      // catch below turns into a refusal.
      if (stringField(data, "id") !== inboxId) return false;
      this.contractShapeSink?.("http:prompt:{data:{id:string}}");
      return true;
    } catch {
      return false;
    }
  }

  // Every steer this turn admitted that OpenCode has not delivered: cancel
  // its inbox row, so no later run promotes it after the orchestrator
  // released the items to the flush (a duplicate for the model). The cancel
  // route answers 204 for every row of an existing session - it swallows the
  // conflict of a delivered or unknown one (2.2.5
  // server/src/handlers/session.ts, session.inbox.cancel) - so the pending
  // list decides first: a row still listed is cancelled; a row gone from it
  // was promoted into the run, which is the delivery this stream missed and
  // is reported as such. Runs at the terminal frame, before the completion
  // is emitted: the run has stopped and only Isomux wakes the session, so the
  // list cannot change between the read and the cancel. Also runs before the
  // next turn's prompt, and after the interrupt on the failed turn's stop
  // chain and on close(). 2.2.5 answers the interrupt before the run stops,
  // so there a promote in flight can commit after the read, and the flush
  // sends its items again (at-least-once, steer-delivery-design.md §3.1).
  private async cancelPendingSteers(): Promise<void> {
    if (this.pendingSteers.size === 0) return;
    const entries = [...this.pendingSteers.entries()];
    this.pendingSteers.clear();
    const sessionId = this.sessionId;
    if (!sessionId) return;
    const session = encodeURIComponent(sessionId);
    await Promise.all(
      entries.map(async ([inboxId, entry]) => {
        if (!(await entry.admitted)) return;
        let pending = false;
        try {
          const list = listData(
            await this.request(`/api/session/${session}/inbox`).then((r) =>
              r.json(),
            ),
          );
          pending = list.some(
            (row) => stringField(asRecord(row), "id") === inboxId,
          );
        } catch {
          // A list this turn cannot read leaves the items to the flush.
          return;
        }
        if (!pending) {
          this.turnSink?.({
            kind: "steer_delivered",
            steerId: entry.steerId,
          });
          return;
        }
        try {
          await this.request(
            `/api/session/${session}/inbox/${encodeURIComponent(inboxId)}`,
            { method: "DELETE" },
          );
        } catch {
          // Best effort: a row this cancel missed is promoted by the next
          // run, which the flush's copy then duplicates (at-least-once, the
          // policy of §3.1).
        }
      }),
    );
  }

  async abort(): Promise<void> {
    // The stopped subagents leave the desk's list before anything else, so
    // the list's change reaches the agent manager before the turn's end: a
    // list that empties with no owned turn reads as work that ended on its
    // own, whose wake the next message waits for.
    const children = this.takeLiveChildren();
    // No prompt is out during a pre-stream wait, so OpenCode has nothing to
    // interrupt, and a request to this folder would wait on its setup too.
    if (this.stopPreStreamWait) {
      this.stopPreStreamWait();
      void this.stopChildren(children);
      return;
    }
    // The retry's turn has not begun, and its server may not answer.
    if (this.retrying) {
      this.abortRequested = true;
      return;
    }
    if (!this.sessionId) return;
    this.abortRequested = true;
    await this.rejectPendingPermission();
    // No resume: queued input stays parked (T5).
    await this.request(
      `/api/session/${encodeURIComponent(this.sessionId)}/interrupt`,
      { method: "POST" },
    ).catch(() => undefined);
    // The parent's interrupt leaves its subagents running, and each one's
    // end would wake it again with nobody reading.
    await this.stopChildren(children);
    // A parked steer is cancelled at the interrupted frame, once the run has
    // stopped: 2.2.5 answers the interrupt before that, while a promote can
    // still be in flight.
  }

  async approve(approvalId: string, decision: ApprovalDecision): Promise<void> {
    const sessionId = this.pendingPermissions.get(approvalId);
    if (!sessionId || !this.ownsSession(sessionId)) return;
    // C2: Isomux never sends "always", which 2.1.4 saves for the whole
    // project (gate P2). OpenCode agents offer Allow once and Deny only, so
    // no session rule list changes.
    if (decision.kind !== "allow_once" && decision.kind !== "deny") {
      throw new Error("OpenCode supports Allow once and Deny.");
    }
    // Out of the map while the reply is in flight, so an abort cannot answer
    // it a second time.
    this.pendingPermissions.delete(approvalId);
    this.resumeProgressCheck?.();
    try {
      await this.replyPermission(
        sessionId,
        approvalId,
        decision.kind === "allow_once" ? "once" : "reject",
        decision.kind === "deny" ? decision.reason : undefined,
      );
    } catch (err) {
      // Another reject of the session closed the request first: 2.1.4
      // answers 404, and the request is gone (2026-10-25).
      if (asRecord(err).statusCode === 404) return;
      // OpenCode did not take the answer, so the request is still open,
      // unless its turn ended meanwhile.
      if (this.activeTurn && this.ownsSession(sessionId))
        this.pendingPermissions.set(approvalId, sessionId);
      throw err;
    }
    // Only after OpenCode took the reject: it closes every open request of
    // the session, so none of the others can be answered after it.
    if (decision.kind === "deny") this.forgetPermissions(sessionId);
  }

  async getSessionMessages(): Promise<NormalizedMessage[]> {
    return this.outsideTurn(async (sessionId) => {
      const messages = allowMessages(await this.readMessages(sessionId));
      this.contractShapeSink?.("http:message:list");
      return messages;
    });
  }

  // Every item of a session, oldest first. T7: 2.1.4 refuses a cursor
  // together with an order, so later pages name the cursor only.
  private async readMessages(
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<unknown[]> {
    const items: unknown[] = [];
    const path = `/api/session/${encodeURIComponent(sessionId)}/message`;
    let query = "?limit=200&order=asc";
    for (;;) {
      const body = asRecord(
        await this.request(`${path}${query}`, signal ? { signal } : {}).then(
          (r) => r.json(),
        ),
      );
      const page: unknown = body.data;
      if (!Array.isArray(page))
        throw new Error("OpenCode returned an invalid message list.");
      items.push(...(page as unknown[]));
      const next = stringField(asRecord(body.cursor), "next");
      if (!next || page.length === 0) return items;
      query = `?cursor=${encodeURIComponent(next)}&limit=200`;
    }
  }

  // OpenCode copies the messages before messageId; null copies them all.
  async forkAtMessage(messageId: string | null): Promise<string> {
    return this.outsideTurn(async (sessionId) => {
      const response = await this.request(
        `/api/session/${encodeURIComponent(sessionId)}/fork`,
        {
          method: "POST",
          body: JSON.stringify(messageId === null ? {} : { before: messageId }),
        },
      );
      const child = allowSession(await response.json()).id;
      this.contractShapeSink?.("http:fork:{data:{id:string}}");
      return child;
    });
  }

  // Of these inputs (their prompt ids), the ones the conversation holds.
  // Each other one is withdrawn from the inbox, where a frozen server keeps
  // an answered input that a later prompt would promote. A failed read or
  // withdraw cannot tell (null).
  async settleInputs(inputIds: string[]): Promise<Set<string> | null> {
    try {
      return await this.outsideTurn(async (sessionId) => {
        const messages = (await this.readMessages(sessionId)).map(asRecord);
        const held = new Set(
          inputIds.filter((id) =>
            messages.some(
              (message) =>
                stringField(message, "id") === id && message.type === "user",
            ),
          ),
        );
        for (const id of inputIds)
          if (!held.has(id)) await this.cancelPendingInput(sessionId, id);
        return held;
      });
    } catch {
      return null;
    }
  }

  async deleteSession(): Promise<void> {
    await this.outsideTurn(async (sessionId) => {
      await this.request(`/api/session/${encodeURIComponent(sessionId)}`, {
        method: "DELETE",
      });
    });
  }

  // Work outside a turn keeps the hold its acquire took until it ends, so a
  // pending server replacement waits for it. A transport that already has
  // its session took no new hold.
  private async outsideTurn<T>(
    work: (sessionId: string) => Promise<T>,
  ): Promise<T> {
    const { sessionId, settle } = await this.initialize(() => undefined);
    try {
      return await work(sessionId);
    } finally {
      settle();
    }
  }

  // Read when the turn stops, before the next turn clears its state.
  private shellSweepScope(): ShellSweepScope {
    return {
      sessions: new Set([
        ...(this.sessionId ? [this.sessionId] : []),
        ...this.subagentSessions,
      ]),
      kept: new Set(this.keptShells),
      since: this.promptSentAt,
    };
  }

  // OpenCode 2.1.4 can end a stopped turn and leave its shell command
  // running: a stop that lands after the spawn, before the shell tool sets
  // up its cancel, ends the tool and not the process (task 1c6c1b25). So a
  // stop removes the turn's running shells, and keeps the ones its tools
  // moved to the background and those of other sessions or earlier turns.
  // OpenCode adds a shell to the list once its spawn returns; a spawn still
  // pending at the end of the busy period can add it after this read, and
  // no 2.1.4 signal orders the two. Errors are dropped, as for the stop.
  private async sweepLeakedShells(scope: ShellSweepScope): Promise<void> {
    const bounded = new AbortController();
    const timer = this.deadlineScheduler.setTimeout(
      () => bounded.abort(),
      this.eventStreamDeadlineMs,
    );
    try {
      const rows = listData(
        await this.request(folderPath("/api/shell", this.cwd), {
          signal: bounded.signal,
        }).then((response) => response.json()),
      ).map(asRecord);
      const leaked = rows.flatMap((row) => {
        const id = stringField(row, "id");
        const session = stringField(asRecord(row.metadata), "sessionID");
        const started = numberField(asRecord(row.time), "started");
        return id &&
          row.status === "running" &&
          session &&
          scope.sessions.has(session) &&
          started !== null &&
          started >= scope.since &&
          !scope.kept.has(id)
          ? [id]
          : [];
      });
      await Promise.all(
        leaked.map((id) =>
          this.request(
            folderPath(`/api/shell/${encodeURIComponent(id)}`, this.cwd),
            { method: "DELETE", signal: bounded.signal },
          ).catch(() => undefined),
        ),
      );
    } catch {
      // The stop stands without the sweep. A server that stopped took its
      // shells with it.
    } finally {
      this.deadlineScheduler.clearTimeout(timer);
    }
  }

  // A subagent session of the agent's that runs in the background.
  private liveChild(sessionId: string): boolean {
    return (
      sessionId !== this.sessionId && this.background.has(`agent:${sessionId}`)
    );
  }

  private liveChildren(): string[] {
    return [...this.background.keys()].flatMap((key) => childOf(key) ?? []);
  }

  // Background shells stay (task 1c6c1b25); their end shows as a turn of
  // OpenCode's own.
  private async stopChildren(children: string[]): Promise<void> {
    if (children.length === 0 || !this.sessionId) return;
    const parents = children.flatMap((child) => this.parentsOf(child));
    await this.stoppedSubagents.stop(
      this.sessionId,
      children,
      parents,
      this.childJobs,
    );
  }

  // The live subagents, off the desk's list: a stop ends them, and no wake
  // is waited for.
  private takeLiveChildren(): string[] {
    const children = this.liveChildren();
    this.stoppedSubagents.add(
      children.flatMap((child) => [child, ...this.parentsOf(child)]),
    );
    for (const child of children) this.dropBackground(`agent:${child}`);
    this.reportBackground();
    this.releaseChildHold();
    return children;
  }

  // The subagents between a subagent and the agent's session, nearest first.
  private parentsOf(child: string): string[] {
    const parents: string[] = [];
    let parent = this.childParents.get(child);
    while (parent && parent !== this.sessionId && !parents.includes(parent)) {
      parents.push(parent);
      parent = this.childParents.get(parent);
    }
    return parents;
  }

  // The last subagent ended after its turn: the turn's lease turn and
  // authority binding end now.
  private releaseChildHold(): void {
    if (
      !this.childHold ||
      this.activeTurn ||
      this.engineTurnRun ||
      this.liveChildren().length > 0
    )
      return;
    this.childHold = false;
    this.authorityBinding?.deactivate();
    this.lease?.endTurn();
  }

  private addBackground(key: string, task: ReportedBackgroundTask): void {
    if (this.stoppedSubagents.has(childOf(key) ?? "")) return;
    const known = this.background.get(key);
    if (!task.label) task = { ...task, label: this.childLabels.get(key) ?? "" };
    // A label read later replaces only the fallback of an entry that had
    // none.
    if (known && (!this.fallbackLabels.has(key) || task.label === "")) return;
    if (task.label) this.fallbackLabels.delete(key);
    else this.fallbackLabels.add(key);
    if (task.kind === "agent" && task.label)
      this.childLabels.set(key, task.label);
    this.background.set(key, {
      ...task,
      label: task.label || (task.kind === "agent" ? "subagent" : task.kind),
    });
    this.reportBackground();
  }

  // The work ended by itself: its end wakes the session that started it.
  private endBackground(key: string): void {
    if (!this.dropBackground(key)) return;
    this.backgroundEndedAt = Date.now();
    this.expectParentWake(childOf(key));
    this.reportBackground();
    this.releaseChildHold();
  }

  private dropBackground(key: string): boolean {
    this.fallbackLabels.delete(key);
    this.clearChildWake(childOf(key));
    return this.background.delete(key);
  }

  // A subagent of a subagent ended: the parent runs again at once, so it
  // takes the ended one's place on the list. The desk and the hold
  // (releaseChildHold) see no gap.
  private expectParentWake(child: string | null): void {
    const parent = child && this.parentsOf(child)[0];
    if (!parent || this.background.has(`agent:${parent}`)) return;
    this.childRuns(parent);
    if (!this.background.has(`agent:${parent}`)) return;
    this.childWakes.set(
      parent,
      this.deadlineScheduler.setTimeout(() => {
        this.childWakes.delete(parent);
        this.endBackground(`agent:${parent}`);
      }, OPENCODE_WAKE_WAIT_MS),
    );
  }

  private clearChildWake(child: string | null): void {
    if (!child) return;
    this.deadlineScheduler.clearTimeout(this.childWakes.get(child));
    this.childWakes.delete(child);
  }

  // The desk's list of background work, sent when it changes.
  private reportBackground(): void {
    const tasks = [...this.background].map(([id, task]) => ({ ...task, id }));
    const reported = JSON.stringify(tasks);
    if (reported === this.reportedBackground) return;
    this.reportedBackground = reported;
    this.sessionSink?.({ kind: "background_tasks", tasks });
  }

  // A subagent session that runs: an adopted one, or one that runs again.
  private childRuns(sessionId: string, label = "", parent?: string): void {
    if (parent) this.childParents.set(sessionId, parent);
    if (this.stoppedSubagents.has(sessionId)) return;
    this.adoptSubagent(sessionId);
    this.addBackground(`agent:${sessionId}`, {
      id: sessionId,
      kind: "agent",
      label,
    });
  }

  // What a frame says about the background work, in a turn and between
  // turns: a job's start or end (experimental.job.updated, owner =
  // sessionID), a subagent's run and its end, and the synthetic item that
  // reports an end to the agent's session.
  private trackBackground(type: string, data: Record<string, unknown>): void {
    if (type === "experimental.job.updated") {
      const info = asRecord(data.info);
      const owner = stringField(info, "sessionID");
      if (!owner || !this.ownsSession(owner)) return;
      const entry = this.jobEntry(info);
      if (!entry) return;
      if (info.status !== "running") {
        const child = stringField(info, "childSessionID");
        if (child && this.childJobs.get(child) === info.id)
          this.childJobs.delete(child);
        this.endBackground(entry.key);
      } else this.addBackground(entry.key, entry.task);
      return;
    }
    const session = stringField(data, "sessionID");
    if (!session) return;
    if (session !== this.sessionId) {
      if (
        type === "session.inbox.enqueued" &&
        this.stoppedSubagents.reopenedBy(session, data)
      )
        this.childRuns(session);
      if (!this.subagentSessions.has(session)) return;
      if (type === "session.execution.started") {
        this.clearChildWake(session);
        this.childRuns(session);
      } else if (TERMINAL_FRAMES.has(type))
        this.endBackground(`agent:${session}`);
      return;
    }
    if (type !== "session.inbox.enqueued") return;
    const item = asRecord(data.item);
    if (item.type !== "synthetic") return;
    const metadata = asRecord(asRecord(item.payload).metadata);
    const shell = stringField(metadata, "shellID");
    if (metadata.source === "shell" && shell)
      this.endBackground(`command:${shell}`);
    const child = stringField(metadata, "childID");
    if (metadata.source === "subagent" && child)
      this.endBackground(`agent:${child}`);
  }

  // A job of GET /api/experimental/job or experimental.job.updated as an
  // entry of the desk's list; a subagent's child is adopted.
  private jobEntry(
    info: Record<string, unknown>,
  ): { key: string; task: ReportedBackgroundTask } | null {
    const id = stringField(info, "id");
    if (!id) return null;
    const title = stringField(info, "title") ?? "";
    if (info.kind === "subagent") {
      const child = stringField(info, "childSessionID");
      if (!child) return null;
      const owner = stringField(info, "sessionID");
      if (owner && owner !== child) {
        this.childParents.set(child, owner);
        // A listed job can name a parent whose own frames were lost.
        if (owner !== this.sessionId) this.adoptSubagent(owner);
      }
      if (info.status === "running" && !this.stoppedSubagents.has(child)) {
        this.childJobs.set(child, id);
        this.adoptSubagent(child);
      }
      const key = `agent:${child}`;
      return {
        key,
        task: {
          id: key,
          kind: "agent",
          label: stringField(info, "description") ?? title,
        },
      };
    }
    const shell = info.kind === "shell" ? stringField(info, "shellID") : null;
    const key = shell ? `command:${shell}` : `job:${id}`;
    return {
      key,
      task: {
        id: key,
        kind: info.kind === "codemode" ? "workflow" : "command",
        label: stringField(info, "command") ?? title,
      },
    };
  }

  // A stream between turns opened: frames sent while none was open are
  // lost, so the list follows the running jobs of the agent's session and
  // its descendants, and the known subagents that run with no job. A list
  // that cannot be read leaves the list as it is.
  private async resyncJobs(
    sessionId: string,
    signal: AbortSignal,
  ): Promise<void> {
    const read = (path: string): Promise<unknown> =>
      this.request(path, { signal }).then((response) => response.json());
    let rows: Record<string, unknown>[];
    let active: Record<string, unknown>;
    try {
      const [jobs, sessions] = await Promise.all([
        read(
          `/api/experimental/job?sessionID=${encodeURIComponent(sessionId)}&descendants=true&status=running`,
        ),
        read("/api/session/active"),
      ]);
      rows = listData(jobs).map(asRecord);
      active = asRecord(asRecord(sessions).data);
    } catch {
      return;
    }
    if (signal.aborted) return;
    const listed = new Map<string, ReportedBackgroundTask>();
    for (const row of rows) {
      if (row.status !== "running") continue;
      const entry = this.jobEntry(row);
      if (entry) listed.set(entry.key, entry.task);
    }
    for (const child of [...this.childJobs.keys()])
      if (!listed.has(`agent:${child}`)) this.childJobs.delete(child);
    for (const child of [...this.subagentSessions])
      if (active[child] !== undefined && !listed.has(`agent:${child}`)) {
        const id = `agent:${child}`;
        listed.set(id, { id, kind: "agent", label: "" });
      }
    // Added first: an ended subagent whose parent works wakes nothing more.
    for (const [key, task] of listed) {
      this.clearChildWake(childOf(key));
      this.addBackground(key, task);
    }
    // A subagent that is about to wake is in neither list yet.
    for (const key of [...this.background.keys()])
      if (!listed.has(key) && !this.childWakes.has(childOf(key) ?? ""))
        this.endBackground(key);
  }

  // Between turns, while background work runs or its wake can still come,
  // the stream stays open: a subagent's request reaches the member, the
  // work's end updates the desk, and an execution of the agent's session
  // that Isomux did not send becomes a turn of OpenCode's own (task
  // be6635ff).
  private watchBackground(): void {
    if (
      this.watcher ||
      this.closed ||
      this.activeTurn ||
      this.engineTurnRun ||
      !this.sessionId ||
      !this.lease ||
      !this.sessionSink ||
      !this.backgroundWatched()
    )
      return;
    const controller = new AbortController();
    this.watcher = controller;
    void this.runWatcher(this.sessionId, this.lease, controller)
      .catch(() => undefined)
      .finally(() => {
        if (this.watcher === controller) this.watcher = null;
      });
  }

  private backgroundWatched(): boolean {
    return (
      this.background.size > 0 ||
      Date.now() - this.backgroundEndedAt < OPENCODE_WAKE_WAIT_MS
    );
  }

  private stopWatcher(): void {
    const watcher = this.watcher;
    this.watcher = null;
    watcher?.abort();
  }

  private async runWatcher(
    sessionId: string,
    lease: OpenCodeLease,
    controller: AbortController,
  ): Promise<void> {
    const signal = controller.signal;
    const warningState = { shown: false };
    // The synthetic item of the wake that comes next: the turn's input.
    let wakeInput: string | null = null;
    // An item since the last execution is no report of a stopped subagent.
    let ownWake = false;
    // Ends the read once nothing runs and the wake did not come in time.
    let waitTimer: unknown;
    const armWait = (): void => {
      this.deadlineScheduler.clearTimeout(waitTimer);
      if (signal.aborted || this.background.size > 0) return;
      waitTimer = this.deadlineScheduler.setTimeout(
        () => {
          if (!this.backgroundWatched()) controller.abort();
          else armWait();
        },
        Math.max(
          0,
          this.backgroundEndedAt + OPENCODE_WAKE_WAIT_MS - Date.now(),
        ),
      );
    };
    let failures = 0;
    try {
      while (!signal.aborted && !this.closed) {
        let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
        try {
          const response = await this.request("/api/event", { signal });
          if (!response.body) throw new Error("No event stream body.");
          reader = response.body.getReader();
        } catch {
          reader = null;
        }
        if (reader) {
          failures = 0;
          await this.resyncJobs(sessionId, signal);
          armWait();
          const decoder = new TextDecoder();
          let buffer = "";
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done || signal.aborted) break;
              buffer =
                `${buffer}${decoder.decode(value, { stream: true })}`.replaceAll(
                  "\r\n",
                  "\n",
                );
              let boundary: number;
              while ((boundary = buffer.indexOf("\n\n")) >= 0) {
                const frame = parseSseChunk(buffer.slice(0, boundary));
                buffer = buffer.slice(boundary + 2);
                if (!frame || signal.aborted) continue;
                const type = typeof frame.type === "string" ? frame.type : "";
                const data = asRecord(frame.data);
                const session = frameSession(frame);
                if (
                  session === sessionId &&
                  type === "session.inbox.enqueued"
                ) {
                  wakeInput = stringField(data, "inboxID") ?? wakeInput;
                  if (!this.stoppedSubagents.reportOf(data)) ownWake = true;
                }
                if (
                  session === sessionId &&
                  type === "session.execution.started" &&
                  !this.stoppedSubagents.cuts(sessionId, frame, ownWake)
                ) {
                  // The turn takes the stream over where this read stopped.
                  if (this.watcher === controller) this.watcher = null;
                  this.deadlineScheduler.clearTimeout(waitTimer);
                  this.startEngineTurn(
                    sessionId,
                    { reader, decoder, buffer, stop: controller },
                    {
                      id: wakeInput,
                      at: numberField(frame, "created") ?? undefined,
                    },
                  );
                  return;
                }
                await this.watchedFrame(
                  type,
                  data,
                  session,
                  frame,
                  warningState,
                );
                armWait();
              }
            }
          } catch {
            // The stream failed: opened again below.
          }
          void reader.cancel().catch(() => undefined);
        }
        if (signal.aborted || this.closed) return;
        // The server is gone, and its background work with it.
        if (
          lease.serverStopped(lease.pid) ||
          ++failures > OPENCODE_WATCH_RETRIES
        ) {
          this.background.clear();
          this.fallbackLabels.clear();
          this.reportBackground();
          this.releaseChildHold();
          return;
        }
        await this.pause(OPENCODE_WATCH_RETRY_MS, signal).catch(
          () => undefined,
        );
      }
    } finally {
      this.deadlineScheduler.clearTimeout(waitTimer);
    }
  }

  // One frame between turns, other than the wake's start.
  private async watchedFrame(
    type: string,
    data: Record<string, unknown>,
    session: string | null,
    frame: Record<string, unknown>,
    warningState: { shown: boolean },
  ): Promise<void> {
    const sink = this.sessionSink;
    if (!sink) return;
    if (type === "session.created") {
      const parentId = stringField(data, "parentID");
      if (session && parentId && this.ownsSession(parentId))
        this.childRuns(session, stringField(data, "title") ?? "", parentId);
      return;
    }
    this.trackBackground(type, data);
    if (!session || session === this.sessionId) return;
    if (!this.subagentSessions.has(session)) return;
    if (type === "permission.replied") {
      const request = stringField(data, "requestID");
      if (request && this.pendingPermissions.delete(request))
        sink({ kind: "approval_withdrawn", approvalId: request });
      return;
    }
    if (type !== "permission.asked") return;
    const id = stringField(data, "id");
    if (!id || this.pendingPermissions.has(id)) return;
    this.contractShapeSink?.(`sse:${safeJournalName(frame.type)}`);
    const handled = await handleOpenCodePermission(
      {
        id,
        sessionId: session,
        action: data.action,
        resources: data.resources,
        metadata: data.metadata,
      },
      {
        cwd: this.cwd,
        autoApprove: !!this.agent,
        warningState,
        reply: (reply, message) =>
          this.replyPermission(session, id, reply, message),
        evaluate: this.safetyCheck,
        sink,
      },
    );
    if (handled === "answered") return;
    this.askMember(id, session, data, sink);
  }

  // A request only the member can answer: its card.
  private askMember(
    id: string,
    sessionId: string,
    data: Record<string, unknown>,
    sink: EventSink,
  ): string {
    const permissionName =
      typeof data.action === "string" ? data.action : "unknown tool";
    const displayPatterns = Array.isArray(data.resources)
      ? data.resources.filter(
          (value): value is string => typeof value === "string",
        )
      : [];
    this.pendingPermissions.set(id, sessionId);
    sink({
      kind: "approval_request",
      approvalId: id,
      toolName: permissionName,
      input: displayPatterns.length ? { patterns: displayPatterns } : {},
      title: `OpenCode wants to use ${permissionName}`,
    });
    return permissionName;
  }

  private startEngineTurn(
    sessionId: string,
    opened: OpenedEventStream,
    input: EngineTurnInput,
  ): void {
    const run: Promise<void> = this.runEngineTurn(sessionId, opened, input)
      .catch(() => {
        console.error("OpenCode turn of its own failed.");
      })
      .finally(() => {
        if (this.engineTurnRun === run) this.engineTurnRun = null;
        this.watchBackground();
      });
    this.engineTurnRun = run;
  }

  // An execution of the agent's session that Isomux did not send: the wake
  // of background work's end. It runs as an owned turn does after its
  // prompt, on the stream the read between turns hands over.
  private async runEngineTurn(
    sessionId: string,
    opened: OpenedEventStream,
    input: EngineTurnInput,
  ): Promise<void> {
    const sink = this.sessionSink!;
    const billedSteps = new Map<
      string,
      { usage?: TokenUsage; cost?: number }
    >();
    let settled = false;
    let turnStarted = false;
    const controller = new AbortController();
    controller.signal.addEventListener("abort", () => opened.stop.abort(), {
      once: true,
    });
    const emit = this.turnEmitter(sink, billedSteps, {
      settled: () => settled,
      settle: () => {
        settled = true;
      },
      promptOut: () => true,
      // A turn of OpenCode's own: its input is delivered already (armed).
      promptInput: () => null,
      turnStarted: () => turnStarted,
      controller: () => controller,
    });
    const fail = (error: unknown, context: string): void => {
      if (settled || this.closed) return;
      const safeError = allowTransportError(
        error instanceof OpenCodeTurnFailure ? error.cause : error,
      );
      const failure =
        error instanceof OpenCodeTurnFailure
          ? error.message
          : `${context} (${safeError.name}${safeError.code ? `/${safeError.code}` : ""}; HTTP status: ${safeError.statusCode ?? "unavailable"}).`;
      try {
        this.safeErrorSink?.(safeError, {
          ...this.errorContext(failure, "event_stream"),
          ...(error instanceof OpenCodeTurnFailure && error.detail
            ? { detail: error.detail }
            : {}),
        });
      } catch {
        console.error("OpenCode error sink failed.");
      }
      emit({ kind: "turn_completed", status: "failed", error: failure });
    };
    this.turnSink = emit;
    // The wake came: after this turn the read stays only for work that
    // still runs, or ends later.
    this.backgroundEndedAt = 0;
    // The desk shows the turn busy before its first part ends.
    emit({ kind: "turn_started" });
    this.activeTurn = true;
    this.abortRequested = false;
    this.promptSent = true;
    this.promptSentAt = Date.now();
    this.turnClosing = false;
    // Never sent again: the execution runs already.
    this.turnEffect = true;
    // The silence recovery reads the turn's end from the session's idle
    // time after the execution's start.
    this.turnInput = {
      id: input.id ?? `isomux-wake-${Date.now()}`,
      armed: true,
      ...(input.at !== undefined ? { deliveredAt: input.at } : {}),
      early: [],
      rejected: false,
      rejecting: [],
    };
    this.abortController = controller;
    try {
      await this.lease!.beginTurn();
      turnStarted = true;
      if (settled) return;
      this.authorityBinding?.activate(this.lease!.pid);
      await this.consumeEvents(
        sessionId,
        emit,
        controller.signal,
        fail,
        billedSteps,
        opened,
      );
    } catch (error) {
      if (controller.signal.aborted && settled) return;
      fail(error, "OpenCode turn failed");
    }
  }

  canAbortInPlace(): boolean {
    return this.activeTurn;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopWatcher();
    for (const child of [...this.childWakes.keys()]) this.clearChildWake(child);
    this.childHold = false;
    // release() only drops the supervisor reference count. It must keep this
    // lease's endpoint fields usable until this close-time reject and
    // interrupt chain finishes.
    if (this.activeTurn) {
      const scope = this.promptSent ? this.shellSweepScope() : null;
      // No terminal frame comes after close, so a parked steer is cancelled
      // here, or the next prompt to this session promotes it.
      void this.rejectPendingPermission()
        .then(() => this.abort())
        .then(() => this.cancelPendingSteers())
        .then(() => (scope ? this.sweepLeakedShells(scope) : undefined));
    } else if (this.liveChildren().length > 0) {
      // Nobody reads the session after this: a subagent's end would wake
      // it unseen.
      void this.stopChildren(this.takeLiveChildren());
    }
    this.abortController?.abort();
    this.authorityBinding?.deactivate();
    this.authorityBinding?.unbind();
    this.authorityBinding = null;
    this.lease?.endTurn();
    this.lease?.release();
  }

  private async consumeEvents(
    sessionId: string,
    sink: EventSink,
    signal: AbortSignal,
    onFailure: (error: unknown, context: string) => void,
    billedSteps: Map<string, { usage?: TokenUsage; cost?: number }>,
    // A turn of OpenCode's own reads on the stream that found it.
    opened?: OpenedEventStream,
  ): Promise<void> {
    const lease = this.lease!;
    const serverPid = lease.pid;
    let reader: ReadableStreamDefaultReader<Uint8Array>;
    let decoder: TextDecoder;
    if (opened) {
      reader = opened.reader;
      decoder = opened.decoder;
    } else {
      const response = await this.withinDeadline(
        (bounded) => this.request("/api/event", { signal: bounded }),
        { signal, notice: sink },
      );
      if (!response.body) throw new Error("OpenCode event stream has no body.");
      reader = response.body.getReader();
      decoder = new TextDecoder();
    }
    const turn = this.turnInput;
    // Text and reasoning by (kind, message, ordinal), tools by (message, id)
    // (T6). Each event is a chat entry, and OpenCode 2 sends a delta every
    // few tokens: a part shows once, whole, when it ends (task 3cb130ad).
    const parts = new Map<
      string,
      { reasoning: boolean; text: string; shown: boolean }
    >();
    const reasoningStarted = new Map<string, number>();
    const showPart = (
      part: { reasoning: boolean; text: string; shown: boolean },
      durationMs?: number,
    ): void => {
      if (part.shown) return;
      part.shown = true;
      if (!part.text) return;
      sink(
        part.reasoning
          ? {
              kind: "thinking",
              text: part.text,
              ...(durationMs !== undefined ? { durationMs } : {}),
            }
          : { kind: "assistant_text", text: part.text },
      );
    };
    // A turn that ends in the middle of a part keeps what the model wrote.
    const showOpenParts = (): void => {
      for (const part of parts.values()) showPart(part);
    };
    const tools = new Map<string, TrackedTool>();
    // The safety plugin's refusals of this turn's calls (task fcfffe51):
    // the reason, by the call's key in `tools`.
    const refusals = new Map<string, string>();
    const seenPermissions = new Set<string>();
    const safetyWarningState = { shown: false };
    // A subagent of an earlier turn that runs on in the background stays the
    // agent's, and so does one that its end will wake.
    const kept = new Set(
      this.liveChildren().flatMap((child) => [child, ...this.parentsOf(child)]),
    );
    for (const session of this.subagentSessions)
      if (!kept.has(session)) this.subagentSessions.delete(session);
    this.keptShells.clear();
    this.stoppedSubagents.forgetCuts();
    // What a silence report names: the turn's open steps, its running
    // tools, its permission names and its last frames.
    const openSteps = new Set<string>();
    const runningTools = new Set<string>();
    const permissionNames = new Map<string, string>();
    let retryAttempt: number | undefined;
    let lastEvent: OpenCodeStreamFrame | undefined;
    let lastTurnEvent: OpenCodeStreamFrame | undefined;
    let lastStepError: unknown;
    let settled = false;
    // A turn that ends on a sign-in failure sends auth_needed first.
    const settle = (
      event: NormalizedEvent,
      options: {
        authNeeded?: boolean;
        usageLimit?: boolean;
        resetsAtMs?: number;
        freeLimit?: boolean;
      } = {},
    ): void => {
      if (settled) return;
      settled = true;
      this.deadlineScheduler.clearTimeout(progressTimer);
      showOpenParts();
      if (options.usageLimit)
        sink({
          kind: "usage_limit_stop",
          ...(options.resetsAtMs !== undefined
            ? { resetsAtMs: options.resetsAtMs }
            : {}),
          ...(options.freeLimit
            ? {
                freeLimit: {
                  keyless:
                    this.lease?.hasLaunchVariable("OPENCODE_API_KEY") !== true,
                },
              }
            : {}),
        });
      if (options.authNeeded) {
        sink({ kind: "auth_needed" });
        sink(event);
        return;
      }
      for (const out of authSignal(event, detectOpenCodeAuthError)) sink(out);
    };
    const fail = (error: unknown, context: string): void => {
      if (settled) return;
      settled = true;
      this.deadlineScheduler.clearTimeout(progressTimer);
      showOpenParts();
      onFailure(error, context);
    };
    let buffer = opened?.buffer ?? "";
    let deadline: unknown;
    const armDeadline = (): void => {
      this.deadlineScheduler.clearTimeout(deadline);
      if (signal.aborted || settled) return;
      deadline = this.deadlineScheduler.setTimeout(() => {
        if (signal.aborted || settled) return;
        silence = { report: silenceAtDeadline() };
        // A recovery that ended the turn wakes the loop below, which waits on
        // the stream it cancelled.
        void recover("silence")
          .catch((error) => {
            reportSilence("error");
            fail(error, "OpenCode event stream recovery failed");
          })
          .finally(() => {
            reportSilence("ended");
            if (settled || signal.aborted) deliver({ value: null });
          });
      }, this.eventStreamDeadlineMs);
    };
    // T9: the progress check. It runs after the prompt went out, restarts at
    // every frame of the turn's sessions, and waits while a request of the
    // turn waits for the member: a session parked on a permission stays in
    // /api/session/active, with its parent (2026-10-25), but a member can
    // take hours to answer.
    let progressTimer: unknown;
    let checking = false;
    const armProgress = (): void => {
      this.deadlineScheduler.clearTimeout(progressTimer);
      if (signal.aborted || settled || !this.promptSent) return;
      if (this.pendingPermissions.size > 0 || this.openForms.size > 0) return;
      progressTimer = this.deadlineScheduler.setTimeout(() => {
        if (signal.aborted || settled || checking) return;
        checking = true;
        void checkProgress()
          .catch(() => armProgress())
          .finally(() => {
            checking = false;
          });
      }, OPENCODE_TURN_PROGRESS_CHECK_MS);
    };
    this.resumeProgressCheck = armProgress;
    const checkProgress = async (): Promise<void> => {
      const read = (path: string): Promise<unknown> =>
        this.request(path, { signal }).then((r) => r.json());
      const [rawSession, active] = await Promise.all([
        read(`/api/session/${encodeURIComponent(sessionId)}`),
        read("/api/session/active"),
      ]);
      if (signal.aborted || settled) return;
      const session = asRecord(asRecord(rawSession).data);
      const messages = await this.readMessages(sessionId, signal);
      if (signal.aborted || settled) return;
      armFromMessages(turn, messages);
      const finished = finishedAfterInput(session, messages, turn);
      if (finished) {
        deliver({
          value: sseFrames([
            ...turnReplayFrames(sessionId, messages, turn.id),
            outcomeFrame(sessionId, finished),
          ]),
          fresh: true,
          replay: true,
        });
        return;
      }
      if (asRecord(asRecord(active).data)[sessionId] !== undefined) {
        armProgress();
        return;
      }
      fail(
        new OpenCodeTurnFailure(OPENCODE_TURN_STALLED_FAILURE, {
          cause: new Error(),
        }),
        "",
      );
      deliver({ value: null });
    };
    const streamFailure = async (error: unknown): Promise<unknown> =>
      (await this.serverGone(lease, serverPid))
        ? new OpenCodeTurnFailure(OPENCODE_SERVER_STOPPED_FAILURE, {
            cause: error,
          })
        : error;
    // The pump reads the body on its own, so any chunk resets the deadline,
    // a heartbeat comment included, also while the loop below awaits a
    // permission reply. A fresh read starts a new connection: the loop drops
    // the old one's partial frame. at: when the pump read the chunk.
    // replay: frames Isomux built from a read, not from the stream.
    // connection: the pump's end or error of that connection (a drop). An end
    // without it only wakes the loop after the turn settled.
    type Read =
      | {
          value: Uint8Array | null;
          fresh?: true;
          replay?: true;
          at?: number;
          connection?: number;
        }
      | { error: unknown; connection: number };
    const pending: Read[] = [];
    let waiter: PromiseWithResolvers<Read> | null = null;
    const deliver = (read: Read): void => {
      const current = waiter;
      waiter = null;
      if (!current) pending.push(read);
      else current.resolve(read);
    };
    // The prompt answer decides the frames that came before it.
    // T9 starts here too: a prompt that OpenCode took but never delivers
    // (its insert failed) sends no frame of the turn, only heartbeats.
    turn.onId = () => {
      armProgress();
      deliver({ value: new Uint8Array(0) });
    };
    // A recovery moves the turn to a new connection. The silent one's pump
    // then stops delivering, and the loop ignores the end or error it queued
    // before, so neither fails the turn.
    let connection = 0;
    let connectionChunks = 0;
    let connectionLastChunkAt = 0;
    const pump = (current: ReadableStreamDefaultReader<Uint8Array>): void => {
      const id = ++connection;
      connectionChunks = 0;
      reader = current;
      void (async () => {
        try {
          for (;;) {
            const { done, value } = await current.read();
            if (id !== connection) return;
            if (done) break;
            connectionChunks++;
            connectionLastChunkAt = Date.now();
            armDeadline();
            deliver({ value, at: Date.now() });
          }
          deliver({ value: null, connection: id });
        } catch (error) {
          if (id === connection) deliver({ error, connection: id });
        }
      })();
    };
    // One journal line per silence: what the turn waited on at the deadline,
    // the health probe, and how the recovery ended. It is written before the
    // recovery's effects, so it comes before a failure's own line.
    let silence: {
      report: Omit<OpenCodeStreamSilence, "probe" | "outcome">;
      probe?: OpenCodeServerProbe;
    } | null = null;
    const reportSilence = (outcome: OpenCodeSilenceOutcome): void => {
      const current = silence;
      silence = null;
      if (!current) return;
      try {
        this.streamSilenceSink?.({
          ...current.report,
          ...(current.probe ? { probe: current.probe } : {}),
          outcome,
        });
      } catch {
        console.error("OpenCode stream silence sink failed.");
      }
    };
    // What the turn waits on now: the fields the silence and drop lines share.
    const turnState = () => {
      const permissions = [...this.pendingPermissions.keys()].map(
        (id) => permissionNames.get(id) ?? "unknown",
      );
      const running = [...runningTools].map((key) =>
        safeJournalName(tools.get(key)?.name),
      );
      const waitingOn: OpenCodeStreamSilence["waitingOn"] = !this.promptSent
        ? "prompt_not_sent"
        : permissions.length > 0
          ? "permission"
          : running.length > 0
            ? "tool"
            : lastTurnEvent?.type === "session.retry.scheduled"
              ? "retry"
              : openSteps.size > 0
                ? "model"
                : "none";
      const { openCodeLog } = this.errorContext();
      return {
        ...(this.agentId ? { agentId: this.agentId } : {}),
        sessionId,
        ...(lastEvent ? { lastEvent } : {}),
        ...(lastTurnEvent ? { lastTurnEvent } : {}),
        ...(this.promptSent
          ? { promptSentAt: new Date(this.promptSentAt).toISOString() }
          : {}),
        waitingOn,
        ...(running.length > 0 ? { tools: running } : {}),
        ...(permissions.length > 0 ? { permissions } : {}),
        ...(waitingOn === "retry" && retryAttempt !== undefined
          ? { retryAttempt }
          : {}),
        ...(this.subagentSessions.size > 0
          ? { subagents: this.subagentSessions.size }
          : {}),
        ...(openCodeLog ? { openCodeLog } : {}),
      };
    };
    const silenceAtDeadline = (): Omit<
      OpenCodeStreamSilence,
      "probe" | "outcome"
    > => ({
      ...turnState(),
      silence: recoveries + 1,
      deadlineAt: new Date().toISOString(),
    });
    // One journal line per drop, written where its end is known: before the
    // failure's own line, as the silence line is.
    let drops = 0;
    let dropped: {
      report: Omit<OpenCodeStreamDrop, "outcome" | "reason">;
      reason?: OpenCodeDropFailure;
    } | null = null;
    const dropAt = (error?: unknown): void => {
      const safe = error === undefined ? null : allowTransportError(error);
      dropped = {
        report: {
          ...turnState(),
          drop: drops + 1,
          droppedAt: new Date().toISOString(),
          how: safe ? "reset" : "ended",
          ...(safe?.name ? { errorName: safe.name } : {}),
          ...(safe?.code ? { errorCode: safe.code } : {}),
          chunks: connectionChunks,
          ...(connectionChunks > 0
            ? { sinceLastChunkMs: Date.now() - connectionLastChunkAt }
            : {}),
          promptConfirmed: turn.id !== null,
        },
      };
    };
    const reportDrop = (
      outcome: OpenCodeDropOutcome,
      reason?: OpenCodeDropFailure,
    ): void => {
      const current = dropped;
      dropped = null;
      if (!current) return;
      try {
        this.streamDropSink?.({
          ...current.report,
          outcome,
          ...(outcome === "failed" && reason ? { reason } : {}),
        });
      } catch {
        console.error("OpenCode stream drop sink failed.");
      }
    };
    // The server did not answer: it is marked, and the supervisor replaces it.
    const unresponsive = (): void => {
      reportSilence("marked");
      lease.markUnresponsive(serverPid, this.promptSent);
      fail(
        new OpenCodeTurnFailure(OPENCODE_SERVER_UNRESPONSIVE_FAILURE, {
          cause: new Error(),
        }),
        "",
      );
    };
    // The server answers, so only this turn fails. The turn's end stops its
    // session (send).
    const failAlone = (): void => {
      if (settled || signal.aborted) return;
      reportSilence("failed_alone");
      reportDrop("failed", "resubscribe_failed");
      fail(
        new OpenCodeTurnFailure(OPENCODE_EVENT_STREAM_LOST_FAILURE, {
          cause: new Error(),
        }),
        "",
      );
    };
    // A missed deadline is evidence about this stream, not about the shared
    // server, which other agents' turns use. Only a server that does not
    // answer is marked. Otherwise the turn moves to a new stream and catches
    // up on what the silent one missed, or fails alone. T2: /api/event
    // replays nothing, so the catch-up comes from the session's state.
    // A "drop" (the stream reset or ended) never marks the server: a server
    // that refuses health or answers it with an error gives false, and one
    // too busy to answer it in time (silent) still gets the new stream, or
    // the turn fails alone. A drop is not a silence: it has its own bound.
    let recoveries = 0;
    const recover = async (mode: "silence" | "drop"): Promise<boolean> => {
      // The first stream may be recovered even when it got nothing after its
      // connect frame. A later one must have delivered a heartbeat or a
      // frame, so a folder whose streams connect and go silent does not loop.
      const recoverable =
        mode === "drop" || recoveries++ === 0 || connectionChunks > 1;
      connection++;
      void reader.cancel().catch(() => undefined);
      const probe = await this.probeServer(lease);
      if (silence) silence.probe = probe;
      if (dropped) dropped.report.probe = probe;
      if (signal.aborted || settled) return true;
      // A drop on a server too busy to answer health (silent) goes on.
      if (mode === "drop" && (probe === "refused" || probe === "unhealthy")) {
        if (dropped) dropped.reason = "server_unhealthy";
        return false;
      }
      if (probe === "refused" || probe === "unhealthy") {
        unresponsive();
        return true;
      }
      if (!recoverable) {
        failAlone();
        return true;
      }
      // One bound for the requests below. The new stream subscribes first, so
      // nothing after the reads is lost.
      const bounded = new AbortController();
      signal.addEventListener("abort", () => bounded.abort(), { once: true });
      let expired = false;
      const timer = this.deadlineScheduler.setTimeout(() => {
        expired = true;
        bounded.abort();
      }, this.eventStreamDeadlineMs);
      const read = (path: string): Promise<unknown> =>
        this.request(path, { signal: bounded.signal }).then((r) => r.json());
      let next: Response;
      let rawSession: unknown;
      let requests: unknown[] = [];
      let messages: unknown[] = [];
      let promptSent = false;
      try {
        next = await this.request("/api/event", { signal: bounded.signal });
        // OpenCode registers the listener before it answers, so a prompt
        // sent after this point is seen on the new stream.
        promptSent = this.promptSent;
        const [session, own, folder, items] = await Promise.all([
          read(`/api/session/${encodeURIComponent(sessionId)}`),
          read(`/api/session/${encodeURIComponent(sessionId)}/permission`),
          // A subagent's requests are in its own session's list only; the
          // folder's list holds every open request, each with its session.
          read(folderPath("/api/permission/request", this.cwd)),
          promptSent
            ? this.readMessages(sessionId, bounded.signal)
            : Promise.resolve([]),
        ]);
        rawSession = session;
        messages = items;
        requests = [...listData(own), ...listData(folder)];
        await this.adoptSubagents(requests, read);
      } catch {
        if (signal.aborted || settled) return true;
        // A server that answered health is kept: its folder may be stuck
        // while other folders' turns run on it.
        if (mode === "silence" && expired && probe === "silent") unresponsive();
        else failAlone();
        return true;
      } finally {
        this.deadlineScheduler.clearTimeout(timer);
      }
      if (signal.aborted || settled || !next.body) {
        void next.body?.cancel().catch(() => undefined);
        failAlone();
        return true;
      }
      if (promptSent) armFromMessages(turn, messages);
      const missed = promptSent
        ? turnReplayFrames(sessionId, messages, turn.id)
        : [];
      const finished = promptSent
        ? finishedAfterInput(
            asRecord(asRecord(rawSession).data),
            messages,
            turn,
          )
        : null;
      if (finished) {
        // The session went idle while its stream was silent. The loop below
        // settles the turn from what it missed and the outcome.
        void next.body.cancel().catch(() => undefined);
        reportSilence("completed");
        reportDrop("completed");
        deliver({
          value: sseFrames([...missed, outcomeFrame(sessionId, finished)]),
          fresh: true,
          replay: true,
        });
        return true;
      }
      // A request asked while the stream was silent. The loop below drops
      // other sessions' requests and the ones it already handled.
      const asked = requests.map((data) => ({
        type: "permission.asked",
        data,
      }));
      reportSilence("recovered");
      reportDrop("recovered");
      deliver({
        value: sseFrames([...missed, ...asked]),
        fresh: true,
        replay: true,
      });
      pump(next.body.getReader());
      armDeadline();
      return true;
    };
    // A stream that reset or ended before the turn settled is evidence about
    // the connection, not the turn: after a pause, the turn moves to a new
    // stream as after a silence. Only a turn OpenCode confirmed (its id) on a
    // stream that delivered something; a stopped server fails at once, so
    // the turn is retried on its replacement. False: the turn fails, and the
    // drop's line names the reason.
    const recoverFromDrop = async (): Promise<boolean> => {
      const refuse = (reason: OpenCodeDropFailure): false => {
        if (dropped) dropped.reason = reason;
        return false;
      };
      if (turn.id === null) return refuse("prompt_unconfirmed");
      if (connectionChunks === 0) return refuse("nothing_received");
      if (drops >= OPENCODE_STREAM_DROP_PAUSES_MS.length)
        return refuse("drop_limit");
      if (settled || signal.aborted) return false;
      // No stream is open, so nothing re-arms the deadline until recover().
      this.deadlineScheduler.clearTimeout(deadline);
      if (await this.serverGone(lease, serverPid)) return false;
      await this.pause(OPENCODE_STREAM_DROP_PAUSES_MS[drops++], signal);
      if (settled || signal.aborted) return false;
      if (await this.serverGone(lease, serverPid)) return false;
      if (settled || signal.aborted) return false;
      return recover("drop");
    };
    // A stream that ended or failed with the turn open. A drop of the turn's
    // stream on a server that runs fails in member words; the error line keeps
    // its cause. Any other failure keeps its own words.
    const failStream = async (error: unknown, context: string) => {
      const failure = await streamFailure(error);
      if (signal.aborted || settled) return;
      if (!dropped) {
        fail(failure, context);
        return;
      }
      if (failure !== error) {
        reportDrop("server_stopped");
        fail(failure, context);
        return;
      }
      reportDrop("failed", dropped.reason);
      fail(
        new OpenCodeTurnFailure(OPENCODE_EVENT_STREAM_LOST_FAILURE, {
          cause: error,
        }),
        "",
      );
    };
    armDeadline();
    pump(reader);
    // A handed-over stream's frames that are already read.
    if (opened?.buffer) deliver({ value: new Uint8Array(0) });
    const nextChunk = (): Promise<Read> => {
      waiter = Promise.withResolvers<Read>();
      const { promise } = waiter;
      const read = pending.shift();
      if (read) deliver(read);
      return promise;
    };
    // An end of this turn's busy period, mapped to the turn's end.
    const terminal = async (frame: Record<string, unknown>): Promise<void> => {
      this.turnClosing = true;
      // A steer the run never picked up is cancelled before the completion
      // reaches the orchestrator, whose flush would send its items again.
      // A cancel that finds the row promoted reports the delivery first.
      await this.cancelPendingSteers();
      const data = asRecord(frame.data);
      if (frame.type === "session.execution.succeeded") {
        settle({ kind: "turn_completed", status: "completed" });
        return;
      }
      if (frame.type === "session.execution.interrupted") {
        // T3: a Deny without a message ends the busy period like this. A
        // member's stop wins over it.
        if (!this.abortRequested) await Promise.all(turn.rejecting);
        if (!this.abortRequested && turn.rejected) {
          for (const result of interruptedToolResults(tools.values()))
            sink(result);
          settle({ kind: "turn_completed", status: "completed" });
          return;
        }
        if (this.abortRequested || data.reason !== "shutdown") {
          // The busy period is over, so every shell whose spawn returned is
          // in the list. The sweep runs before the turn ends, on the turn's
          // lease.
          if (this.abortRequested)
            await this.sweepLeakedShells(this.shellSweepScope());
          for (const result of interruptedToolResults(tools.values()))
            sink(result);
          settle({ kind: "turn_completed", status: "interrupted" });
          return;
        }
        // A shutdown that Isomux did not cause is a failure.
        fail(new Error(), "OpenCode shut down the turn");
        return;
      }
      const error = allowError(data.error ?? lastStepError);
      try {
        this.safeErrorSink?.(error, this.errorContext());
      } catch {
        /* Logging cannot end a turn. */
      }
      const refusal = openCodeProviderRefusal(error, splitModel(this.model)[0]);
      const failure =
        refusal === null
          ? await this.classifyProviderFailure(error, signal)
          : null;
      if (
        failure === "authentication" ||
        failure === "provider_not_connected"
      ) {
        const signIn = await this.signInFailure(error, failure);
        settle(
          {
            kind: "turn_completed",
            status: "failed",
            error: signIn.error,
            ...(signIn.pickModel ? { pickModel: true as const } : {}),
          },
          { authNeeded: signIn.authNeeded },
        );
        return;
      }
      // Another model fixes this turn: the line offers the picker.
      if (
        failure === "model_gone" ||
        failure === "model_refused" ||
        failure === "paid_model_hidden"
      ) {
        settle({
          kind: "turn_completed",
          status: "failed",
          error:
            failure === "model_gone"
              ? openCodeModelGoneFailure(this.model)
              : failure === "paid_model_hidden"
                ? openCodePaidCatalogHiddenFailure(this.model)
                : openCodeModelUnavailableFailure(this.model),
          pickModel: true,
          ...(failure === "model_gone" ? { goneModel: this.model } : {}),
          modelUnavailable: true,
        });
        return;
      }
      settle(
        {
          kind: "turn_completed",
          status: "failed",
          error: refusal ?? openCodeErrorMessage(error),
          // Another model fixes the turn: the line offers the picker.
          ...(refusal !== null && openCodeModelUnavailableRefusal(error)
            ? { modelUnavailable: true as const, pickModel: true as const }
            : {}),
        },
        {
          usageLimit: refusal !== null && openCodePlanLimit(error, this.model),
          resetsAtMs: error.resetsAtMs,
          freeLimit: error.name === "provider.free-limit",
        },
      );
    };
    // The frames that came before the prompt answer, decided by its id.
    const decideEarly = async (): Promise<boolean> => {
      if (turn.id === null) return false;
      const early = turn.early.splice(0);
      for (const item of early) {
        if (item.kind === "delivered") {
          if (item.id === turn.id && !turn.armed) {
            turn.armed = true;
            turn.deliveredAt = item.at;
          }
        } else if (turn.armed) {
          await terminal(item.frame);
          return true;
        }
      }
      return false;
    };
    void (async () => {
      try {
        while (!signal.aborted) {
          const read = await nextChunk();
          if ("error" in read || read.value === null) {
            // A drop of a connection a recovery left is stale.
            if (read.connection !== undefined && read.connection !== connection)
              continue;
            if (read.connection !== undefined) {
              dropAt("error" in read ? read.error : undefined);
              if (await recoverFromDrop()) {
                if (settled || signal.aborted) break;
                continue;
              }
            }
            if ("error" in read) throw read.error;
            break;
          }
          if (read.fresh) {
            buffer = "";
            decoder = new TextDecoder();
          }
          if (await decideEarly()) return;
          buffer =
            `${buffer}${decoder.decode(read.value, { stream: true })}`.replaceAll(
              "\r\n",
              "\n",
            );
          let boundary: number;
          while ((boundary = buffer.indexOf("\n\n")) >= 0) {
            const frame = parseSseChunk(buffer.slice(0, boundary));
            buffer = buffer.slice(boundary + 2);
            if (!frame) continue;
            const type = typeof frame.type === "string" ? frame.type : "";
            const data = asRecord(frame.data);
            const frameSessionId = frameSession(frame);
            if (!read.replay) {
              const seen = {
                type: safeJournalName(frame.type),
                at: new Date(read.at ?? Date.now()).toISOString(),
              };
              lastEvent = seen;
              if (frameSessionId === sessionId) lastTurnEvent = seen;
            }
            this.trackBackground(type, data);
            if (!frameSessionId) continue;
            // A subagent's session: OpenCode's subagent tool runs it as a
            // child session.
            if (type === "session.created") {
              const parentId = stringField(data, "parentID");
              if (parentId && this.ownsSession(parentId)) {
                this.turnEffect = true;
                this.childRuns(
                  frameSessionId,
                  stringField(data, "title") ?? "",
                  parentId,
                );
              }
              continue;
            }
            const own = frameSessionId === sessionId;
            // A subagent waits on its requests like the agent does, and
            // nothing else answers them. Its other frames are its own.
            if (
              !own &&
              !(
                this.subagentSessions.has(frameSessionId) &&
                (type.startsWith("permission.") || type.startsWith("form."))
              )
            )
              continue;
            // Isomux's own replay frames are no OpenCode shape.
            if (!OPEN_PART_REPLAY_FRAMES.has(type))
              this.contractShapeSink?.(`sse:${safeJournalName(type)}`);
            if (!RUN_START_FRAMES.has(type)) this.turnEffect = true;
            armProgress();
            const created = numberField(frame, "created") ?? undefined;
            const message = stringField(data, "assistantMessageID") ?? "";
            if (type === "session.inbox.delivered") {
              const inbox = stringField(data, "inboxID");
              if (!inbox) continue;
              // A steer this transport admitted: OpenCode promoted it into
              // the run, so the model reads it before its next request. The
              // orchestrator logs its items on this event.
              const steered = this.pendingSteers.get(inbox);
              if (steered !== undefined) {
                this.pendingSteers.delete(inbox);
                sink({ kind: "steer_delivered", steerId: steered.steerId });
                continue;
              }
              if (turn.id === null)
                turn.early.push({ kind: "delivered", id: inbox, at: created });
              else if (inbox === turn.id && !turn.armed) {
                turn.armed = true;
                turn.deliveredAt = created;
              }
              continue;
            }
            if (TERMINAL_FRAMES.has(type)) {
              if (turn.id === null) {
                turn.early.push({ kind: "terminal", frame });
                continue;
              }
              // A late end of an earlier busy period.
              if (!turn.armed) continue;
              await terminal(frame);
              return;
            }
            if (type === "session.step.started") {
              if (message) openSteps.add(message);
              continue;
            }
            if (
              type === "session.step.ended" ||
              type === "session.step.failed"
            ) {
              if (message) openSteps.delete(message);
              if (type === "session.step.failed") lastStepError = data.error;
              const tokens = allowTokens(data.tokens);
              const cost = numberField(data, "cost");
              if (message && (tokens || cost !== null))
                billedSteps.set(message, {
                  ...(tokens ? { usage: tokens.usage } : {}),
                  ...(cost !== null ? { cost } : {}),
                });
              if (type === "session.step.ended" && tokens) {
                this.completedStepSink?.(tokens.context);
                sink(stepModelCall(message, tokens.usage));
              }
              continue;
            }
            if (
              type === "session.compaction.ended" ||
              type === "session.compaction.failed"
            ) {
              const tokens = allowTokens(data.tokens);
              const cost = numberField(data, "cost");
              if (tokens || cost !== null)
                billedSteps.set(
                  `compaction:${stringField(data, "inputID") ?? stringField(frame, "id") ?? type}`,
                  {
                    ...(tokens ? { usage: tokens.usage } : {}),
                    ...(cost !== null ? { cost } : {}),
                  },
                );
              // T4: a failed compaction does not fail the turn.
              if (type === "session.compaction.failed")
                sink({
                  kind: "system_text",
                  text: OPENCODE_COMPACTION_FAILED_NOTICE,
                });
              else sink({ kind: "compacted" });
              continue;
            }
            if (type === "session.retry.scheduled") {
              const attempt = numberField(data, "attempt");
              if (
                attempt === null ||
                !Number.isSafeInteger(attempt) ||
                attempt < 2
              )
                continue;
              // Attempt 2 is the first retry.
              retryAttempt = attempt - 1;
              sink({
                kind: "system_text",
                text: openCodeRetryMessage(
                  stringField(asRecord(data.error), "message") ?? undefined,
                  retryAttempt,
                  splitModel(this.model)[0],
                ),
              });
              continue;
            }
            if (
              type === "session.text.delta" ||
              type === "session.text.ended" ||
              type === "session.reasoning.delta" ||
              type === "session.reasoning.ended" ||
              (read.replay && OPEN_PART_REPLAY_FRAMES.has(type))
            ) {
              const ordinal = numberField(data, "ordinal") ?? 0;
              const reasoning =
                type.startsWith("session.reasoning.") ||
                type === OPEN_REASONING_REPLAY;
              const key = `${message}:${ordinal}`;
              const partKey = `${reasoning ? "reasoning" : "text"}:${key}`;
              let part = parts.get(partKey);
              if (!part) {
                part = { reasoning, text: "", shown: false };
                parts.set(partKey, part);
              }
              // A recovery can replay a part that already showed.
              if (part.shown) continue;
              if (type.endsWith(".delta")) {
                part.text += stringField(data, "delta") ?? "";
                continue;
              }
              // An ended frame, or the replay of a part that can still
              // stream, holds the whole part as far as it went. A shorter
              // copy is a frame older than the deltas.
              const whole = stringField(data, "text") ?? "";
              if (whole.length >= part.text.length) part.text = whole;
              if (!type.endsWith(".ended")) continue;
              const started = reasoningStarted.get(key);
              showPart(
                part,
                reasoning && started !== undefined && created !== undefined
                  ? Math.max(0, created - started)
                  : undefined,
              );
              continue;
            }
            if (type === "session.reasoning.started") {
              const ordinal = numberField(data, "ordinal") ?? 0;
              if (created !== undefined)
                reasoningStarted.set(`${message}:${ordinal}`, created);
              continue;
            }
            // The safety plugin refused a call of this session: its refused
            // card goes before the call's result. The frame only proves the
            // refusal; the card's tool is the call's own.
            if (type === OPENCODE_DENIAL_FRAME) {
              const id = stringField(data, "id");
              const denied = stringField(data, "messageID");
              if (id && denied)
                refusals.set(
                  `${denied}:${id}`,
                  stringField(data, "reason") ?? "",
                );
              continue;
            }
            if (type.startsWith("session.tool.")) {
              const id = stringField(data, "id");
              if (!id) continue;
              const key = `${message}:${id}`;
              let tool = tools.get(key);
              if (!tool) {
                tool = {
                  callId: key,
                  name: stringField(data, "name") ?? "unknown",
                  input: {},
                  callEmitted: false,
                  terminal: false,
                };
                tools.set(key, tool);
              }
              if (type === "session.tool.input.started") {
                tool.name = stringField(data, "name") ?? tool.name;
                continue;
              }
              if (type === "session.tool.called") {
                tool.input = asRecord(data.input);
                tool.calledAt ??= created;
                const subagent = stringField(tool.input, "sessionID");
                if (tool.name === "subagent" && subagent) {
                  // A call that names a stopped child reopens it.
                  this.stoppedSubagents.reopen(subagent);
                  this.childParents.set(subagent, sessionId);
                  this.adoptSubagent(subagent);
                }
                if (!tool.callEmitted && !tool.terminal) {
                  tool.callEmitted = true;
                  runningTools.add(key);
                  sink(toolCall(tool));
                }
                continue;
              }
              if (type === "session.tool.progress") {
                // The subagent tool names its child session before the
                // child runs, new or reopened.
                const child = stringField(asRecord(data.metadata), "sessionID");
                if (tool.name === "subagent" && child)
                  this.childRuns(
                    child,
                    stringField(tool.input, "description") ?? "",
                    sessionId,
                  );
                tool.shellId =
                  stringField(asRecord(data.metadata), "shellID") ??
                  tool.shellId;
                continue;
              }
              if (
                type !== "session.tool.success" &&
                type !== "session.tool.failed"
              )
                continue;
              runningTools.delete(key);
              // A background command's tool succeeds while its shell runs.
              if (type === "session.tool.success" && tool.shellId) {
                this.keptShells.add(tool.shellId);
                // Its end wakes the agent's session.
                if (asRecord(data.metadata).status === "running")
                  this.addBackground(`command:${tool.shellId}`, {
                    id: `command:${tool.shellId}`,
                    kind: "command",
                    label: stringField(tool.input, "command") ?? "",
                  });
              }
              if (tool.terminal) continue;
              tool.terminal = true;
              if (!tool.callEmitted) {
                tool.callEmitted = true;
                sink(toolCall(tool));
              }
              const success = type === "session.tool.success";
              const refusal = refusals.get(key);
              refusals.delete(key);
              if (!success && refusal !== undefined)
                sink(
                  safetyDenialEvent({
                    toolUseId: tool.callId,
                    toolName: tool.name,
                    reason: refusal,
                  }),
                );
              // T3: a shell command that exits non-zero is a success frame
              // with its exit code.
              const exit = numberField(asRecord(data.metadata), "exit");
              sink({
                kind: "tool_result",
                toolUseId: tool.callId,
                content: success
                  ? toolText(data.content)
                  : (stringField(asRecord(data.error), "message") ?? ""),
                ...(tool.calledAt !== undefined && created !== undefined
                  ? { durationMs: Math.max(0, created - tool.calledAt) }
                  : {}),
                ...(!success || (exit !== null && exit !== 0)
                  ? { isError: true }
                  : {}),
              });
              continue;
            }
            if (type === "permission.replied") {
              // OpenCode closed a request: by a member answer, which took it
              // out of the map, or by another reject of its session.
              const request = stringField(data, "requestID");
              if (request && this.pendingPermissions.delete(request)) {
                sink({ kind: "approval_withdrawn", approvalId: request });
                armProgress();
              }
              continue;
            }
            if (type === "permission.asked") {
              const id = stringField(data, "id");
              if (!id) {
                sink({
                  kind: "system_text",
                  text: OPENCODE_PERMISSION_ID_WARNING,
                });
                settle({
                  kind: "turn_completed",
                  status: "failed",
                  error: OPENCODE_PERMISSION_ID_WARNING,
                });
                return;
              }
              if (seenPermissions.has(id)) continue;
              seenPermissions.add(id);
              const envelope: OpenCodePermissionEnvelope = {
                id,
                sessionId: frameSessionId,
                action: data.action,
                resources: data.resources,
                metadata: data.metadata,
              };
              // After the turn settles, no member can answer a request and
              // no one reads what its tool does, so it is refused unseen.
              const refuseLate = (): void =>
                void this.replyPermission(frameSessionId, id, "reject").catch(
                  () => undefined,
                );
              if (signal.aborted) {
                refuseLate();
                continue;
              }
              // The call of an ask of this session's own tool: a policy
              // refusal of it is its refused card, as the plugin's is. A
              // subagent's calls have no cards, so its refusal stays a line.
              const source = asRecord(data.source);
              const sourceMessage = stringField(source, "messageID");
              const sourceCall = stringField(source, "id");
              const callKey =
                own && source.type === "tool" && sourceMessage && sourceCall
                  ? `${sourceMessage}:${sourceCall}`
                  : null;
              const handled = await handleOpenCodePermission(envelope, {
                cwd: this.cwd,
                autoApprove: !!this.agent,
                warningState: safetyWarningState,
                reply: (reply, message) =>
                  this.replyPermission(frameSessionId, id, reply, message),
                evaluate: this.safetyCheck,
                sink,
                ...(callKey
                  ? {
                      onRefusal: (reason: string) =>
                        refusals.set(callKey, reason),
                    }
                  : {}),
              });
              if (handled === "answered") continue;
              if (signal.aborted) {
                refuseLate();
                continue;
              }
              const permissionName = this.askMember(
                id,
                frameSessionId,
                data,
                sink,
              );
              this.deadlineScheduler.clearTimeout(progressTimer);
              permissionNames.set(id, safeJournalName(permissionName));
              continue;
            }
            if (type === "form.created") {
              const form = asRecord(data.form);
              const id = stringField(form, "id");
              if (!id || asRecord(form.metadata).kind !== "question") continue;
              this.openForms.set(id, frameSessionId);
              this.deadlineScheduler.clearTimeout(progressTimer);
              sink({
                kind: "input_request",
                inputType: "question",
                requestId: id,
              });
              continue;
            }
            if (type === "form.cancelled" || type === "form.replied") {
              const id = stringField(data, "id") ?? stringField(data, "formID");
              if (id) this.openForms.delete(id);
              armProgress();
            }
          }
        }
        if (!signal.aborted && !settled) {
          this.deadlineScheduler.clearTimeout(deadline);
          await failStream(
            new Error(),
            "OpenCode event stream ended before turn completion",
          );
        }
      } catch (error) {
        if (!signal.aborted && !settled) {
          this.deadlineScheduler.clearTimeout(deadline);
          await failStream(error, "OpenCode event stream failed");
        }
      } finally {
        // The turn ended or was stopped while its drop was open.
        reportDrop("ended");
        this.deadlineScheduler.clearTimeout(deadline);
        this.deadlineScheduler.clearTimeout(progressTimer);
      }
    })();
    // The pump adds hops between a read and its handling. One event-loop turn
    // lets the loop settle what the stream already holds (an early failure)
    // before the caller submits the prompt.
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  // The turn's subagent sessions among the sessions of open requests: their
  // session.created frames were lost in a silence. A child names its parent;
  // the walk stops at a session the turn owns, at a root, or after 8 levels.
  private async adoptSubagents(
    requests: unknown[],
    read: (path: string) => Promise<unknown>,
  ): Promise<void> {
    const parents = new Map<string, string | null>();
    for (const request of requests) {
      const start = stringField(asRecord(request), "sessionID");
      if (!start || this.ownsSession(start)) continue;
      const chain: string[] = [];
      let current: string | null = start;
      for (let level = 0; current && level < 8; level++) {
        if (this.ownsSession(current)) {
          for (const session of chain) {
            const parent = parents.get(session);
            if (parent) this.childParents.set(session, parent);
            this.adoptSubagent(session);
          }
          break;
        }
        chain.push(current);
        if (!parents.has(current)) {
          const session = asRecord(
            asRecord(await read(`/api/session/${encodeURIComponent(current)}`))
              .data,
          );
          parents.set(current, stringField(session, "parentID"));
        }
        current = parents.get(current) ?? null;
      }
    }
  }

  // A killed server resets its streams before the kernel reaps its process,
  // so the process check alone can still find it running (task e68394c4). A
  // server that refuses a new connection has stopped too.
  private async serverGone(
    lease: OpenCodeLease,
    pid: number,
  ): Promise<boolean> {
    if (lease.serverStopped(pid)) return true;
    if ((await this.probeServer(lease)) === "refused") return true;
    return lease.serverStopped(pid);
  }

  private async replyPermission(
    sessionId: string,
    id: string,
    reply: "once" | "reject",
    message?: string,
  ): Promise<void> {
    const sent = this.request(
      `/api/session/${encodeURIComponent(sessionId)}/permission/${encodeURIComponent(id)}/reply`,
      {
        method: "POST",
        body: JSON.stringify({
          decision: reply,
          ...(message ? { message } : {}),
        }),
      },
    );
    // A reject without a message of the turn's own session ends its busy
    // period (T3), once OpenCode took it. A 404 means another reject closed
    // the request, and that reject counts.
    if (reply === "reject" && !message && sessionId === this.sessionId) {
      const turn = this.turnInput;
      turn.rejecting.push(
        sent.then(
          () => {
            turn.rejected = true;
          },
          () => undefined,
        ),
      );
    }
    await sent;
  }

  private errorContext(
    failure?: string,
    step?: OpenCodeTurnStep,
  ): OpenCodeErrorContext {
    // Before acquire returns a lease, the supervisor names the same profile.
    const profileDir = this.lease?.profileDir ?? this.supervisor.profileDir;
    return {
      ...(this.agentId ? { agentId: this.agentId } : {}),
      ...(failure ? { failure } : {}),
      ...(step ? { step } : {}),
      ...(profileDir ? { openCodeLog: openCodeLogPath(profileDir) } : {}),
    };
  }

  // A subagent's session of the open turn. A child does not inherit its
  // parent's environment (probe, 2026-10-25), so it gets the turn's. A child
  // shell command that runs before this PUT lands, or after it failed, runs
  // with the server's environment.
  private adoptSubagent(sessionId: string): void {
    if (this.subagentSessions.has(sessionId)) return;
    this.subagentSessions.add(sessionId);
    // Kept, not asked again: a wait here would give the child's first shell
    // commands the server's environment.
    if (!this.turnEnvironment) return;
    void this.request(
      `/api/session/${encodeURIComponent(sessionId)}/environment`,
      {
        method: "PUT",
        body: JSON.stringify({ variables: this.turnEnvironment }),
      },
    ).catch(() => undefined);
  }

  // The agent's session or one of the open turn's subagent sessions.
  private ownsSession(sessionId: string): boolean {
    return sessionId === this.sessionId || this.subagentSessions.has(sessionId);
  }

  // One reject per session is enough: OpenCode rejects the other open
  // requests of that session with it.
  // keepLive: the requests of subagents that run on in the background stay.
  private async rejectPendingPermission(keepLive = false): Promise<void> {
    const firstByOwner = new Map<string, string>();
    for (const [id, owner] of this.pendingPermissions)
      if (
        this.ownsSession(owner) &&
        !(keepLive && this.liveChild(owner)) &&
        !firstByOwner.has(owner)
      )
        firstByOwner.set(owner, id);
    await Promise.all(
      [...firstByOwner].map(([owner, id]) => {
        this.forgetPermissions(owner);
        return this.replyPermission(owner, id, "reject").catch(() => undefined);
      }),
    );
  }

  private forgetPermissions(sessionId: string): void {
    for (const [id, owner] of this.pendingPermissions) {
      if (owner !== sessionId) continue;
      this.pendingPermissions.delete(id);
      this.turnSink?.({ kind: "approval_withdrawn", approvalId: id });
    }
  }

  // The turn stops waiting at the deadline; the shared load goes on. A slow
  // catalog is no sign of a frozen server, so the server is not marked.
  private async withinCatalogWait<T>(work: Promise<T>): Promise<T> {
    let timer: unknown;
    const expired = new Promise<never>((_resolve, reject) => {
      timer = this.deadlineScheduler.setTimeout(
        () => reject(new Error("OpenCode catalog wait expired.")),
        this.eventStreamDeadlineMs,
      );
    });
    try {
      return await Promise.race([work, expired]);
    } finally {
      this.deadlineScheduler.clearTimeout(timer);
    }
  }

  // A pause on the deadline scheduler, ended early by the signal.
  private pause(ms: number, signal?: AbortSignal): Promise<void> {
    return pauseFor(this.deadlineScheduler, ms, signal);
  }

  // A request a turn makes before its stream reads. A frozen server accepts
  // the connection and never answers, so only this bound reaches the mark.
  // At the bound, a server that answers health is setting up the folder: the
  // same request keeps waiting, up to the folder setup bound. The bounded
  // signal follows the turn's signal for the response lifetime.
  private async withinDeadline<T>(
    work: (signal: AbortSignal) => Promise<T>,
    options: { signal?: AbortSignal; notice?: EventSink } = {},
  ): Promise<T> {
    const lease = this.lease!;
    const serverPid = lease.pid;
    const bounded = new AbortController();
    if (options.signal?.aborted) bounded.abort();
    options.signal?.addEventListener("abort", () => bounded.abort(), {
      once: true,
    });
    let expired: "unresponsive" | "setup" | null = null;
    let stopped = false;
    let waiting = true;
    const stop = () => {
      stopped = true;
      bounded.abort();
    };
    this.stopPreStreamWait = stop;
    const expire = (reason: "unresponsive" | "setup") => {
      if (!waiting) return;
      expired = reason;
      bounded.abort();
    };
    let timer = this.deadlineScheduler.setTimeout(() => {
      void this.probeServer(lease)
        .then((probe) => {
          if (!waiting) return;
          if (probe !== "healthy") {
            expire("unresponsive");
            return;
          }
          if (!this.folderSetupNoticeShown) {
            this.folderSetupNoticeShown = true;
            try {
              options.notice?.({
                kind: "system_text",
                text: OPENCODE_FOLDER_SETUP_NOTICE,
              });
            } catch {
              /* A notice cannot end the wait. */
            }
          }
          timer = this.deadlineScheduler.setTimeout(
            () => expire("setup"),
            OPENCODE_FOLDER_SETUP_LIMIT_MS - this.eventStreamDeadlineMs,
          );
        })
        // Not expected: the wait then ends as at a server that is not healthy.
        .catch(() => expire("unresponsive"));
    }, this.eventStreamDeadlineMs);
    try {
      const result = await work(bounded.signal);
      // A stop that landed after the answer and before this line.
      if (stopped) throw new OpenCodeTurnStopped();
      return result;
    } catch (error) {
      if (stopped) throw new OpenCodeTurnStopped();
      if (expired === "setup")
        throw new OpenCodeFolderSetupFailure(OPENCODE_FOLDER_SETUP_FAILURE, {
          cause: error,
        });
      if (expired !== "unresponsive") throw error;
      lease.markUnresponsive(serverPid, false);
      throw new OpenCodeTurnFailure(OPENCODE_SERVER_UNRESPONSIVE_FAILURE, {
        cause: error,
      });
    } finally {
      waiting = false;
      if (this.stopPreStreamWait === stop) this.stopPreStreamWait = null;
      this.deadlineScheduler.clearTimeout(timer);
    }
  }

  // 1010dd4b: the folder's Isomux MCP servers become the supervisor's
  // current list before every prompt, so a change reaches the next turn
  // without a new server. 2.1.4 keeps a run-time add per folder until the
  // server stops, above any config layer's server of that name
  // (config/plugin/mcp.ts:51-53). Removal reads the folder's list and is
  // stateless, so it holds across an Isomux restart that adopted the
  // server: every name with Isomux's prefix (shared/mcp-servers.ts) that
  // the list lacks is Isomux's to remove. A PUT answers before the server
  // connects (probe, 2026-10-25), so a slow MCP server does not hold the
  // turn.
  private async syncMcpServers(
    signal: AbortSignal,
    notice: EventSink,
  ): Promise<void> {
    // Below standard the session's own servers: the office one carries this
    // agent's token, so it never goes in the server's list every folder gets.
    const servers = this.limited
      ? this.limited.mcpServers
      : this.lease!.mcpServers;
    const body: unknown = await this.withinDeadline(
      (bounded) =>
        this.request(folderPath("/api/mcp", this.cwd), {
          signal: bounded,
        }).then((r) => r.json()),
      { signal, notice },
    );
    const serverKey = this.lease!.serverKey;
    let kept = sentMcpServers.get(this.supervisor);
    if (!kept || kept.serverKey !== serverKey) {
      kept = { serverKey, sent: new Map() };
      sentMcpServers.set(this.supervisor, kept);
    }
    const sent = kept.sent;
    const key = (name: string) => `${this.cwd}\0${name}`;
    const wanted = new Set(servers.map((server) => server.name));
    const listed = new Set<string>();
    const path = (name: string) =>
      folderPath(`/api/experimental/mcp/${encodeURIComponent(name)}`, this.cwd);
    // Every request names its own server, and OpenCode 2.2.5 applies each
    // under its reconcile lock (core/src/mcp/index.ts), so they all go out
    // together. allSettled: none outlives the sync, and the first failure in
    // the old order (removals in list order, then adds) is the one thrown.
    const requests: Promise<void>[] = [];
    for (const row of listData(body).map(asRecord)) {
      const name = stringField(row, "name");
      if (!name) continue;
      listed.add(name);
      // Isomux's: the member's connections (prefix), and below standard the
      // office server a run at another stop left in this folder.
      const isomuxs =
        name.startsWith(MCP_SERVER_PREFIX) ||
        (this.limited !== undefined && name === OPENCODE_OFFICE_MCP_SERVER);
      if (!isomuxs || wanted.has(name)) continue;
      sent.delete(key(name));
      requests.push(
        this.request(path(name), { method: "DELETE", signal }).then(
          () => {},
          (error: unknown) => {
            // Another turn in the folder removed it first.
            if (asRecord(error).statusCode !== 404) throw error;
          },
        ),
      );
    }
    for (const server of servers) {
      const hash = mcpServerHash(server);
      // A server the folder still lists with the config Isomux sent: a
      // repeated PUT costs up to 0.94 s (probe, 2026-10-25) and changes
      // nothing. One OpenCode marks failed stays listed; OpenCode retries it.
      if (listed.has(server.name) && sent.get(key(server.name)) === hash)
        continue;
      sent.delete(key(server.name));
      requests.push(
        this.request(path(server.name), {
          method: "PUT",
          signal,
          body: JSON.stringify({ config: openCodeMcpServerConfig(server) }),
        }).then(() => {
          sent.set(key(server.name), hash);
        }),
      );
    }
    const failed = (await Promise.allSettled(requests)).find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (failed) throw failed.reason;
  }

  // C3: 2.1.4 drops a malformed OPENCODE_CONFIG_CONTENT with only a
  // warning, and the folder then runs without Isomux's rules. Isomux's top
  // layer is the document without a path that defines the cron agent: a
  // well-known remote document has no path either. Once per server process
  // and folder; only a pass is kept.
  private async requireIsomuxConfig(
    signal: AbortSignal,
    notice: EventSink,
  ): Promise<void> {
    const serverKey = this.lease!.serverKey;
    let kept = checkedConfigs.get(this.supervisor);
    if (!kept || kept.serverKey !== serverKey) {
      kept = { serverKey, folders: new Set() };
      checkedConfigs.set(this.supervisor, kept);
    }
    if (kept.folders.has(this.cwd)) return;
    const body: unknown = await this.withinDeadline(
      (bounded) =>
        this.request(folderPath("/api/config", this.cwd), {
          signal: bounded,
        }).then((r) => r.json()),
      { signal, notice },
    );
    const entries = Array.isArray(body) ? body.map(asRecord) : [];
    const loaded = entries.some((entry) => {
      if (entry.type !== "document" || entry.path !== undefined) return false;
      const agent = asRecord(asRecord(entry.info).agents)[OPENCODE_CRON_AGENT];
      return typeof agent === "object" && agent !== null;
    });
    if (!loaded)
      throw new OpenCodeTurnFailure(OPENCODE_SETTINGS_MISSING_FAILURE);
    kept.folders.add(this.cwd);
  }

  // Below standard, before every prompt (task e77304b1): the folder loads
  // no config layer but Isomux's and the member's config dir (the limited
  // server runs with project config off; this fails closed if a later
  // OpenCode ignores that), and no MCP server but ours is named like the
  // office one. Config layers name a server before /api/mcp lists it.
  private async requireLimitedFolder(
    signal: AbortSignal,
    notice: EventSink,
  ): Promise<void> {
    const read = (path: string): Promise<unknown> =>
      this.withinDeadline(
        (bounded) =>
          this.request(folderPath(path, this.cwd), { signal: bounded }).then(
            (r) => r.json(),
          ),
        { signal, notice },
      );
    const config = await read("/api/config");
    const configDir = await this.withinDeadline(
      (bounded) => untilAborted(this.lease!.configDir(), bounded),
      { signal, notice },
    );
    const refusal =
      openCodeConfigLayersRefusal(
        config,
        configDir,
        openCodeConfigFilePath(this.lease!.profileDir),
      ) ??
      openCodeMcpCollisionRefusal(
        config,
        await read("/api/mcp"),
        (this.limited?.mcpServers ?? []).map((server) => server.name),
      );
    if (refusal) throw new OpenCodeTurnFailure(refusal);
  }

  // S2: OpenCode loads plugins fail-open, lazily per folder, and a project
  // plugin with the same id displaces Isomux's, so before every prompt the
  // folder's plugin rows must show the Isomux plugin active and alone with
  // its id. 2.1.4 named an active row by the plugin's entry file and a failed
  // one by the folder (gate sp-p3, 2026-10-25); 2.2.5 names both by the
  // folder.
  private async requireSafetyPlugin(
    signal: AbortSignal,
    notice: EventSink,
  ): Promise<void> {
    const dir = openCodeSafetyPluginDir(this.lease!.profileDir);
    const ours = (row: Record<string, unknown>): boolean => {
      const source = asRecord(row.source);
      return (
        source.type === "local" &&
        (source.path === dir || source.path === join(dir, "index.js"))
      );
    };
    const refuse = (detail: OpenCodeSafetyPluginDetail) =>
      new OpenCodeTurnFailure(OPENCODE_SAFETY_PLUGIN_MISSING_FAILURE, {
        detail,
      });
    for (let waited = 0; ; waited += OPENCODE_LIST_POLL_MS) {
      const body: unknown = await this.withinDeadline(
        (bounded) =>
          this.request(folderPath("/api/plugin", this.cwd), {
            signal: bounded,
          }).then((r) => r.json()),
        { signal, notice },
      );
      const rows = listData(body).map(asRecord);
      const claimants = rows.filter(
        (row) => row.id === OPENCODE_SAFETY_PLUGIN_ID,
      );
      const own = rows.filter(ours);
      // Another row with the plugin's id, or two of them: an impostor.
      if (claimants.some((row) => !ours(row)) || claimants.length > 1)
        throw refuse("safety_plugin:impostor");
      const failed = own.find((row) => {
        const status = asRecord(row.state).status;
        return status !== "active" && status !== "loading";
      });
      if (failed) {
        // 2.1.4 gives a failed module load a ref, which names its line in
        // the OpenCode log (plugin/supervisor.ts:61).
        const ref = asRecord(failed.state).ref;
        const id =
          typeof ref === "string" ? /^err_([0-9a-f]{8})$/.exec(ref)?.[1] : null;
        throw refuse(
          id ? `safety_plugin:failed:err_${id}` : "safety_plugin:failed",
        );
      }
      if (
        own.some(
          (row) =>
            asRecord(row.state).status === "active" &&
            row.id === OPENCODE_SAFETY_PLUGIN_ID,
        )
      )
        return;
      // An empty list, our row loading, or no row of ours yet: the folder's
      // plugins still load (active after 357-1842 ms in 20 new folders,
      // 2026-10-25).
      // The log names what the last poll saw.
      if (waited >= this.eventStreamDeadlineMs)
        throw refuse(
          own.some((row) => asRecord(row.state).status === "loading")
            ? "safety_plugin:timeout:ours_loading"
            : own.length > 0
              ? "safety_plugin:timeout:ours_active_unnamed"
              : rows.length > 0
                ? "safety_plugin:timeout:not_listed"
                : "safety_plugin:timeout:empty",
        );
      await this.pause(OPENCODE_LIST_POLL_MS, signal);
      if (signal.aborted || this.abortRequested) return;
    }
  }

  // One health request, bounded by the adoption health timeout on the
  // deadline scheduler. "refused" is a failed connection: a killed server
  // closes its listener with its streams.
  private async probeServer(
    lease: OpenCodeLease,
  ): Promise<OpenCodeServerProbe> {
    const probe = new AbortController();
    const timer = this.deadlineScheduler.setTimeout(
      () => probe.abort(),
      OPENCODE_ADOPTION_HEALTH_TIMEOUT_MS,
    );
    try {
      const response = await fetch(new URL("/api/info", lease.baseUrl), {
        headers: { authorization: lease.authHeader },
        signal: probe.signal,
      });
      await response.body?.cancel().catch(() => undefined);
      return response.ok ? "healthy" : "unhealthy";
    } catch {
      return probe.signal.aborted ? "silent" : "refused";
    } finally {
      this.deadlineScheduler.clearTimeout(timer);
    }
  }

  private async request(
    path: string,
    init: RequestInit = {},
  ): Promise<Response> {
    if (!this.lease) throw new Error("OpenCode transport is not initialized.");
    const url = new URL(path, this.lease.baseUrl);
    const response = await fetch(url, {
      ...init,
      headers: {
        authorization: this.lease.authHeader,
        // 2.6.6 compresses the stream for a client that takes gzip, as Bun's
        // fetch does. On loopback that gains nothing.
        ...(path === "/api/event" ? { "accept-encoding": "identity" } : {}),
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...init.headers,
      },
    });
    if (!response.ok) {
      const notFound =
        response.status === 404
          ? await notFoundIn(response)
          : (await response.body?.cancel().catch(() => undefined), undefined);
      throw Object.assign(
        new Error(`OpenCode HTTP ${response.status} at ${url.pathname}.`),
        { statusCode: response.status, ...notFound },
      );
    }
    return response;
  }

  private async classifyProviderFailure(
    error: SafeOpenCodeError,
    signal: AbortSignal,
  ): Promise<OpenCodeProviderFailure> {
    if (error.statusCode === 403) return "model_refused";
    if (error.statusCode === 401 || error.name === "provider.auth")
      return "authentication";
    if (error.name !== "provider.no-route") return null;
    // R4: 2.1.4 lists no provider for a moment after a start, and an
    // unknown model fails at once. An empty list is waited for, as the
    // catalog is; a list that stays empty decides nothing.
    try {
      for (let waited = 0; ; waited += OPENCODE_LIST_POLL_MS) {
        // A Stop or a close ends the wait: nothing reads the answer.
        if (signal.aborted || this.abortRequested) return null;
        const providers = listData(
          await this.request(folderPath("/api/provider", this.cwd), {
            signal,
          }).then((r) => r.json()),
        ).map(asRecord);
        if (providers.length > 0) {
          const provider = splitModel(this.model)[0];
          // 2.2.5 says "enabled" for a provider set up in config and "auto"
          // for one found from an env key or a sign-in; a provider with no
          // key has no row (probed 2026-11-24). "disabled" and unknown
          // values stay not connected on purpose.
          const connected = providers.some(
            (row) =>
              row.id === provider &&
              CONNECTED_ACTIVATIONS.has(String(row.activation)),
          );
          if (!connected) return "provider_not_connected";
          // A connected provider whose catalog lists only free models has
          // its paid models hidden by an unpayable or missing key, so the
          // requested paid model is not gone from OpenCode (issue #130).
          if (await this.paidCatalogHidden(provider))
            return "paid_model_hidden";
          return "model_gone";
        }
        if (waited >= this.eventStreamDeadlineMs) return null;
        await this.pause(OPENCODE_LIST_POLL_MS, signal);
      }
    } catch {
      return null;
    }
  }

  // Whether a connected OpenCode key provider's catalog lists only free
  // models: OpenCode hides all paid models when its OPENCODE_API_KEY cannot
  // pay, and keeps the free ones. A catalog with paid models listed (or one
  // that does not load, or has none for the provider) keeps the old reading,
  // as does a requested free model that is still listed.
  private async paidCatalogHidden(provider: string): Promise<boolean> {
    if (!OPENCODE_KEY_PROVIDERS.has(provider)) return false;
    const models = await this.withinCatalogWait(this.catalog()).catch(() => []);
    const own = models.filter((model) => splitModel(model.id)[0] === provider);
    if (own.length === 0) return false;
    if (models.find((model) => model.id === this.model)?.isFree === true)
      return false;
    return own.every((model) => model.isFree === true);
  }

  // The sign-in line and its OPENCODE_API_KEY guidance only when that key
  // would fix the failure: a model of a provider the key serves that is not
  // free, on a server started without the key. Otherwise a free model's
  // refusal, a rejected key or another provider's failure would read as
  // missing sign-in (task 10a09ec8). OpenCode's own words go with either.
  private async signInFailure(
    error: SafeOpenCodeError,
    failure: "authentication" | "provider_not_connected",
  ): Promise<{ error: LogText; authNeeded: boolean; pickModel?: true }> {
    const provider = splitModel(this.model)[0];
    const words = providerText(error.message);
    const withWords = (line: LogText): LogText =>
      words === null
        ? line
        : joinLogText([line, openCodeProviderLine(provider, words)], "\n");
    if (await this.needsOpenCodeKey(provider))
      return { error: withWords(OPENCODE_AUTH_FAILURE), authNeeded: true };
    // A model of a connected provider fixes the turn.
    if (failure === "provider_not_connected")
      return {
        error: withWords(
          openCodeModelUnavailableFailure(this.model, words !== null),
        ),
        authNeeded: false,
        pickModel: true,
      };
    // Without OpenCode's words, another model is the fix that needs no
    // config.
    if (words === null)
      return {
        error: `OpenCode could not sign in to the provider of model \`${this.model}\`.`,
        authNeeded: false,
        pickModel: true,
      };
    return { error: openCodeProviderLine(provider, words), authNeeded: false };
  }

  private async needsOpenCodeKey(provider: string): Promise<boolean> {
    if (!OPENCODE_KEY_PROVIDERS.has(provider)) return false;
    if (this.lease?.hasLaunchVariable("OPENCODE_API_KEY") === true)
      return false;
    // A catalog that does not load, or a model it does not list, is not free.
    const models = await this.withinCatalogWait(this.catalog()).catch(() => []);
    return models.find((model) => model.id === this.model)?.isFree !== true;
  }
}

// The subagent an entry of the background list is; null for other work.
function childOf(key: string): string | null {
  return key.startsWith("agent:") ? key.slice("agent:".length) : null;
}

// GET /api/provider activations of a connected provider.
const CONNECTED_ACTIVATIONS = new Set(["enabled", "auto"]);

const TERMINAL_FRAMES = new Set([
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
]);

const OPEN_PART_REPLAY_FRAMES = new Set([
  OPEN_TEXT_REPLAY,
  OPEN_REASONING_REPLAY,
]);

// An event stream a read between turns hands to the turn of OpenCode's own
// it found: the reader, what it decoded and did not parse yet, and the
// read's request, which the turn's end aborts.
interface OpenedEventStream {
  reader: ReadableStreamDefaultReader<Uint8Array>;
  decoder: TextDecoder;
  buffer: string;
  stop: AbortController;
}

// The execution a turn of OpenCode's own runs: the synthetic item that woke
// it, and the server time of its start.
interface EngineTurnInput {
  id: string | null;
  at?: number;
}

export function splitModel(model: string): [string, string] {
  const slash = model.indexOf("/");
  if (slash < 1 || slash === model.length - 1) {
    throw new Error("OpenCode model must use provider/model form.");
  }
  return [model.slice(0, slash), model.slice(slash + 1)];
}

function allowSession(raw: unknown): { id: string } {
  const id = stringField(asRecord(asRecord(raw).data), "id");
  if (!id) throw new Error("OpenCode returned an invalid session shape.");
  return { id };
}

// The member's messages and the model's answers. The items OpenCode writes
// itself (a model or agent switch, an idle marker, an instruction update)
// are not part of the conversation, and no fork can target them.
export function allowMessages(raw: unknown): NormalizedMessage[] {
  if (!Array.isArray(raw)) {
    throw new Error("OpenCode returned an invalid message list.");
  }
  const messages: NormalizedMessage[] = [];
  for (const value of raw) {
    const item = asRecord(value);
    if (item.type !== "user" && item.type !== "assistant") continue;
    const uuid = stringField(item, "id");
    if (!uuid) throw new Error("OpenCode returned an invalid message shape.");
    const text =
      item.type === "user"
        ? (stringField(item, "text") ?? "")
        : (Array.isArray(item.content) ? item.content.map(asRecord) : [])
            .filter((part) => part.type === "text")
            .map((part) => stringField(part, "text") ?? "")
            .join("");
    messages.push({ uuid, role: item.type, text });
  }
  return messages;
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

// name: the 2.1.4 error type of an OpenCode failure ("provider.auth"), or a
// reviewed class name of a local one.
// OpenCode answers a route of a session it does not have with 404 and
// {"_tag":"SessionNotFoundError","sessionID":...} (2.2.5, measured
// 2026-11-15): that id, as sessionNotFound. 2.4.4 answers the prompt of a
// session whose folder is gone with 404 and
// {"_tag":"LocationNotFoundError","location":{"directory":...}} (measured
// 2026-12-09): that folder, as locationNotFound. Reads at most 4 KiB of the
// body.
const SESSION_NOT_FOUND_BODY_MAX = 4096;
async function notFoundIn(
  response: Response,
): Promise<
  { sessionNotFound: string } | { locationNotFound: string } | undefined
> {
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size <= SESSION_NOT_FOUND_BODY_MAX) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
  } catch {
    return undefined;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  if (size > SESSION_NOT_FOUND_BODY_MAX) return undefined;
  try {
    const body = asRecord(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    if (body._tag === "SessionNotFoundError") {
      const sessionNotFound = stringField(body, "sessionID");
      return sessionNotFound ? { sessionNotFound } : undefined;
    }
    if (body._tag === "LocationNotFoundError") {
      const locationNotFound = stringField(
        asRecord(body.location),
        "directory",
      );
      return locationNotFound ? { locationNotFound } : undefined;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export interface SafeOpenCodeError {
  name?: string;
  code?: string;
  message?: string;
  statusCode?: number;
  isRetryable?: boolean;
  // A plan limit's reset (epoch ms), when OpenCode names one.
  resetsAtMs?: number;
}

// Exception messages, paths, headers and arbitrary names can contain secrets.
// Project local failures onto reviewed class names and a valid HTTP status.
function allowTransportError(error: unknown): SafeOpenCodeError {
  const value = asRecord(error);
  const names = [
    "Error",
    "TypeError",
    "SyntaxError",
    "RangeError",
    "ReferenceError",
    "URIError",
    "EvalError",
    "AggregateError",
    "AbortError",
    "TimeoutError",
  ];
  const name =
    typeof value.name === "string" && names.includes(value.name)
      ? value.name
      : "UnknownError";
  const status = value.statusCode;
  const codes = [
    "ConnectionRefused",
    "ECONNREFUSED",
    "ECONNRESET",
    "EPIPE",
    "ETIMEDOUT",
    "ENOTFOUND",
    "EAI_AGAIN",
    "ERR_STREAM_PREMATURE_CLOSE",
  ];
  return {
    name,
    ...(typeof value.code === "string"
      ? { code: codes.includes(value.code) ? value.code : "UnknownCode" }
      : {}),
    ...(typeof status === "number" &&
    Number.isInteger(status) &&
    status >= 100 &&
    status <= 599
      ? { statusCode: status }
      : {}),
  };
}

// OpenCode names (event, tool and permission types) go to the journal only
// in this shape, so no free text from OpenCode or a provider reaches it.
function safeJournalName(value: unknown): string {
  return typeof value === "string" && /^[a-zA-Z0-9._:-]{1,80}$/.test(value)
    ? value
    : "unknown";
}

// A structured error {type, message, status, response, retryAfterMs}. The
// response body is the provider's raw answer (T10). For a plan limit, one
// date match is read from it, the reset; nothing else of it is kept or
// logged.
function allowError(value: unknown): SafeOpenCodeError {
  const error = asRecord(value);
  const status = error.status;
  const resetsAtMs = PLAN_LIMIT_TYPES.has(error.type as string)
    ? planLimitReset(error, Date.now())
    : undefined;
  return {
    ...(typeof error.type === "string" ? { name: error.type } : {}),
    ...(typeof error.message === "string" ? { message: error.message } : {}),
    ...(typeof status === "number" &&
    Number.isInteger(status) &&
    status >= 100 &&
    status <= 599
      ? { statusCode: status }
      : {}),
    ...(resetsAtMs !== undefined ? { resetsAtMs } : {}),
  };
}

// The limits of the OpenCode Zen and Go plans behind OPENCODE_API_KEY, by the
// 2.4.4 error type: each stops until the reset.
const PLAN_LIMIT_TYPES = new Set([
  "provider.quota",
  "provider.free-limit",
  "provider.go-limit",
  "provider.budget-limit",
]);

// A reset further away than this is no reset, as in OpenCode's own TUI.
const PLAN_LIMIT_MAX_RESET_MS = 45 * 24 * 60 * 60 * 1000;

// When a plan limit resets, as OpenCode's TUI reads it: the body's
// "resetsAt", else retryAfterMs. Undefined when neither is in bounds.
function planLimitReset(
  error: Record<string, unknown>,
  now: number,
): number | undefined {
  const inBounds = (at: number) =>
    Number.isFinite(at) && at > now && at <= now + PLAN_LIMIT_MAX_RESET_MS;
  const body = asRecord(error.response).body;
  if (typeof body === "string") {
    const match = /"resetsAt"\s*:\s*"([^"]{1,64})"/.exec(body);
    const at = match ? Date.parse(match[1]) : NaN;
    if (inBounds(at)) return at;
  }
  const retryAfterMs = error.retryAfterMs;
  if (typeof retryAfterMs === "number" && inBounds(now + retryAfterMs))
    return now + retryAfterMs;
  return undefined;
}

export type OpenCodeProviderFailure =
  | "authentication"
  | "model_refused"
  | "model_gone"
  | "paid_model_hidden"
  | "provider_not_connected"
  | null;

// The providers OPENCODE_API_KEY signs in to: OpenCode Zen and OpenCode Go.
const OPENCODE_KEY_PROVIDERS = new Set(["opencode", "opencode-go"]);

// A refusal of the OpenCode Zen or Go plan behind OPENCODE_API_KEY: a usage
// limit stop, which the office fallback acts on (server/provider-fallback.ts),
// with the reset when the refusal names one.
function openCodePlanLimit(
  error: Readonly<SafeOpenCodeError>,
  model: string,
): boolean {
  return (
    PLAN_LIMIT_TYPES.has(error.name ?? "") &&
    OPENCODE_KEY_PROVIDERS.has(splitModel(model)[0])
  );
}
