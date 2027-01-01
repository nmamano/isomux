// One Codex session.
//
// Implements the BackendSession contract (server/backends/types.ts)
// against the Codex App Server's JSON-RPC lite protocol via the
// JsonRpcLiteClient in ./client.ts. One CodexSession owns one threadId and
// one subprocess for v1 - symmetric with Claude. The client layer is built so
// a future shared-subprocess deployment can swap in without touching this
// adapter (subscribers filter by threadId from day one).
//
// Critical invariants this code maintains:
//
//   1. Exactly one turn_completed NormalizedEvent per send(). Codex emits one
//      turn/completed per turn (Completed or Failed); turn/interrupted maps
//      to status:"interrupted". Subprocess death mid-turn synthesizes a
//      failed turn_completed so the orchestrator's pendingTurn unblocks.
//      A turn that stays silent after a terminal error notification is ended
//      as failed by the turn watchdog, and its late turn/completed is dropped.
//
//   2. Per-thread filtering. Every codex notification with a threadId is
//      filtered against this session's threadId. Sub-agent / review-mode
//      child threads have their own ids and must never resolve our turn.
//      One deliberate carve-out: a KNOWN child thread's
//      item/started and item/completed surface as subagent tool activity -
//      display only, never turn bookkeeping.
//
//   3. experimentalApi: true at initialize. We generated schemas with
//      --experimental, so missing this flag would silently strip experimental
//      fields on the wire.

import type { OfficeAuth } from "../../office-login-sync.ts";
import {
  type AgentAccess,
  belowStandard,
  stopHasFolder,
} from "../../../shared/agent-access.ts";
import { join } from "path";
import { codexBelowStandardDiscovery, codexEmptyCwd } from "./access.ts";
import {
  codexBelowStandardLaunch,
  prepareCodexBelowStandard,
} from "./below-standard-catalog.ts";
import {
  CODEX_CONFINE_ENV,
  codexConfinedTools,
  codexConfineEnvValue,
} from "./confine-env.ts";
import { officeAgentHost } from "../../agent-host.ts";
import { filterMissingToolOutputRepeats } from "../../../shared/codex-diagnostics.ts";
import {
  type AttachmentNotice,
  createSendOrder,
  folderDelivery,
  prepareDelivery,
} from "../../attachment-prompt.ts";
import { errMessage } from "../../../shared/errors.ts";
import { translatorFor } from "../../../shared/i18n/translate.ts";
import {
  type LogMessage,
  msg,
  renderLogText,
} from "../../../shared/i18n/log-message.ts";
import { inertMarkdown, providerText } from "../provider-text.ts";
import { authSignal } from "../auth-signal.ts";
import { effectiveCodexSandbox } from "./sandbox-probe.ts";
import {
  CODEX_DEFAULT_SANDBOX,
  type SubagentOrigin,
} from "../../../shared/types.ts";
import {
  BackendNotConfiguredError,
  StoredSessionNotFoundError,
} from "../../internal-types.ts";
import { findCodexRolloutPath } from "../../cwd-utils.ts";
import {
  codexInstructionsUpdate,
  codexRolloutLines,
} from "./instructions-update.ts";
import type {
  ApprovalDecision,
  AttachmentSpec,
  BackendModel,
  BackendSession,
  ContextUsage,
  NormalizedEvent,
  SendReceipt,
  SubscriptionUsageResult,
} from "../types.ts";
import type { AgentMcpServer } from "../../mcp-servers.ts";
import {
  JsonRpcLiteClient,
  type JsonRpcLiteClientOptions,
  type JsonRpcNotification,
  type JsonRpcRequest,
  PASS,
} from "./client.ts";
import {
  type CodexRefusal,
  parseCodexRefusal,
  SAFETY_WARNING,
} from "./safety-hook.ts";
import type { CodexSafetyHookIdentity } from "./safety-hook-install.ts";
import type { InitializeParams } from "./_generated/InitializeParams.ts";
import type { ThreadTokenUsageUpdatedNotification } from "./_generated/v2/ThreadTokenUsageUpdatedNotification.ts";
import type { AccountRateLimitsUpdatedNotification } from "./_generated/v2/AccountRateLimitsUpdatedNotification.ts";
import type { ErrorNotification } from "./_generated/v2/ErrorNotification.ts";
import type { ToolRequestUserInputResponse } from "./_generated/v2/ToolRequestUserInputResponse.ts";
import type { IsolationForm } from "../../process-isolation.ts";
import { hostForEnv, isMemberEnv } from "../../member-hosts.ts";
import { codexEmptyCwdRoot } from "../empty-folder.ts";
import { requireSafeId } from "../../safe-id.ts";
import {
  createRepeatRefusalGuard,
  repeatRefusalKey,
} from "../../repeat-refusal.ts";
import { CodexApprovals } from "./approvals.ts";
import { CodexBackgroundWork } from "./background-work.ts";
import { CodexContextMeter } from "./context-meter.ts";
import {
  CodexItems,
  isToolActivityItem,
  LATE_TOOL_RESULT_NOTICE,
  TOOL_CALL_ITEMS,
} from "./items.ts";
import {
  CODEX_EFFORT_LIST_TIMEOUT_MS,
  listModelPages,
  runEffortFor,
} from "./models.ts";
import {
  CODEX_CAPACITY_KINDS,
  CODEX_USAGE_LIMIT_KINDS,
  codexProviderRefusal,
  detectCodexAuthError,
  type TurnErrorLike,
} from "./provider-errors.ts";
import { CodexRateLimits } from "./rate-limits.ts";
import { loginInstructions } from "./sign-in.ts";
import {
  BENIGN_STDERR_LINES,
  HOOK_BLOCKED_RECORD,
  MAX_CLAIMED_REFUSAL_REASONS,
  tracingRecords,
} from "./stderr-records.ts";
import {
  codexMcpServerEntries,
  codexApprovalsReviewer,
  codexThreadConfig,
  codexTurnSandboxPolicy,
} from "./thread-config.ts";
import { listThreadTurns } from "./thread-history.ts";
import { holdThread, takeThread } from "./thread-writers.ts";
import {
  CLIENT_INFO_NAME,
  CLIENT_INFO_VERSION,
  type CodexSessionAccess,
  type CodexTransport,
} from "./transport.ts";
import { buildCodexUserInput } from "./user-input.ts";

// What the model receives as the answer to each request_user_input question.
const REQUEST_USER_INPUT_ANSWER =
  "The member cannot see this question. Ask it in your reply, then end your turn and wait for the member's answer.";

//
// State machine:
//
//   constructor()
//        │  (spawn subprocess; start bootstrap)
//        ▼
//   INITIALIZING ──── initialize() + thread/start ────► READY (system_init emitted)
//        │                                                  │
//        │                                                  │  send()/approve()/abort()
//        ▼                                                  │
//      CLOSED  ◄──────── close() ────────────────────────── │
//
// While INITIALIZING, send/approve/abort calls queue or reject (we just
// reject - orchestrator-level state prevents calls until system_init lands).
//
// Stream output is buffered exactly like ClaudeSession: enqueue + wake the
// stream's parked promise; stream() yields from buffer.

export interface CodexSessionInitOpts {
  // From the agent manager's one decision (process-isolation-state.ts):
  // "session" starts the App Server in its own PID namespace.
  isolation?: IsolationForm | null;
  agentId: string;
  cwd: string;
  systemPrompt: string;
  modelFamily: string;
  effort: string;
  permissionMode: string;
  sandbox?: string; // SandboxMode enum string; falls back to CODEX_DEFAULT_SANDBOX
  env?: { [key: string]: string | undefined };
  // The office login of a member office folder (server/office-login-sync.ts).
  officeAuth?: OfficeAuth;
  resumeThreadId?: string;
  // Remote MCP servers for the thread config (codexThreadConfig).
  mcpServers?: AgentMcpServer[];
  // The member skill folder's skills dir (server/member-skill-folder.ts),
  // set as Codex's skills extra root before the thread starts or resumes.
  skillFolder?: string;
  // Codex's native plan collaboration mode: true sets it, false clears it,
  // undefined keeps what a resumed thread has.
  planMode?: boolean;
  // The agent's access slider stop (SessionOpts.access). Absent: standard.
  access?: AgentAccess;
  // The office MCP server's tool names for the agent's token
  // (SessionOpts.officeTools): at folder and web the safety hook allows them
  // by name (confine-env.ts).
  officeTools?: string[];
  // Test seam (T2 adapter contract): inject a fake transport to drive the real
  // translation with curated provider events. Undefined in production, where
  // the constructor builds a real JsonRpcLiteClient.
  client?: CodexTransport;
  // Deterministic timer seam for capacity-retry contract tests and the bound
  // on a usage-limited turn's rate-limit read.
  scheduleRetry?: (delayMs: number, run: () => void) => () => void;
  // Deterministic timer seam for the turn watchdog (CODEX_TURN_ERROR_WATCHDOG_MS).
  scheduleTurnWatchdog?: (delayMs: number, run: () => void) => () => void;
  // Deterministic timer seam for the no-answer watchdog (CODEX_TURN_SILENCE_MS).
  scheduleSilenceWatchdog?: (delayMs: number, run: () => void) => () => void;
  // Deterministic timer seam for the background-terminal poll
  // (CODEX_BACKGROUND_POLL_MS).
  scheduleBackgroundPoll?: (delayMs: number, run: () => void) => () => void;
}

const CODEX_CAPACITY_RETRY_DELAYS_MS = [5_000, 15_000, 30_000] as const;

// The longest a usage-limited turn's end waits for a rate-limit read.
export const CODEX_LIMIT_RESET_READ_MS = 3_000;

// How long a turn may stay silent after a terminal error notification before
// the session ends it as failed itself.
export const CODEX_TURN_ERROR_WATCHDOG_MS = 60_000;
// How long a running turn may stay silent on our thread before the session
// ends it as a provider that never answered (task 95802f3b). Codex itself
// never times out a model request that gets no answer: the turn stays open
// with no event, and a steer it accepted waits with it. Its longest healthy
// silence is a command poll: codex 0.166.0 caps an exec_command wait at 30 s
// and an empty write_stdin poll at 300 s, then asks the model again, so an
// open command does not hold the turn. 0.166.0 has no blocking shell tool:
// with features.unified_exec off, the model still gets exec_command, and a
// "shell" call answers "unsupported call: shell".
export const CODEX_TURN_SILENCE_MS = 10 * 60_000;
// Open items that wait on a tool codex does not bound itself, so a silent
// turn waits on that tool, not on the provider.
const SILENCE_HOLDING_ITEM_TYPES = new Set([
  "mcpToolCall",
  "dynamicToolCall",
  "collabAgentToolCall",
  "sleep",
]);
const CODEX_TURN_WATCHDOG_FALLBACK =
  "Codex sent an error and then stopped responding.";

// Where the current turn is. A starting or backoff value is a fresh object per
// attempt, so a late callback checks that the turn is still its own.
type CodexTurn =
  | { kind: "idle" }
  // turn/start is in flight, for a send or a capacity retry.
  | { kind: "starting"; attempt: "send" | "retry" }
  // turn/start succeeded and the turn has not ended.
  | { kind: "running" }
  // A capacity retry waits on its timer.
  | { kind: "backoff"; cancel: () => void };

const IDLE_TURN: CodexTurn = { kind: "idle" };
const RUNNING_TURN: CodexTurn = { kind: "running" };

// Agents whose skipped instructions check is logged: once per process.
const unsearchedMemberRollouts = new Set<string>();

// codex-rs's thread/resume error for a thread with no rollout file, followed
// by the thread id (checked in the bundled binary, 2026-11-15).
const CODEX_ROLLOUT_NOT_FOUND = "no rollout found for thread id ";

export class CodexSession implements BackendSession {
  private client: CodexTransport;
  private readonly closing = Promise.withResolvers<void>();
  private threadId: string | null = null;
  private activeTurnId: string | null = null;
  // Steer ids sent with turn/steer that codex has not recorded yet.
  private readonly pendingSteerIds = new Set<string>();
  private buffer: NormalizedEvent[] = [];
  // Events behind an image that an isolated member's host still reads
  // (enqueueLater): a slot without evs holds the line.
  private pendingOut: { evs?: NormalizedEvent[] }[] = [];
  private resolveWake: (() => void) | null = null;
  private ended = false;
  private closed = false;
  // Written only through setTurn. Every turn_completed leaves it idle, so a
  // turn ends once (endTurn).
  private turn: CodexTurn = IDLE_TURN;
  // Codex can deliver completed tool items after the matching turn/completed.
  // The orchestrator keeps those results as evidence, and this latch adds one
  // terminal breadcrumb per episode rather than one repeated line per item.
  // A successful turn/start clears it for the next real turn.
  private lateToolResultNoticeEmitted = false;
  // Distinguishes a genuinely late item from a curated/pre-turn item received
  // while the session is idle. Armed only by the terminal notification that
  // establishes the ordering defect.
  private lateToolResultNoticeArmed = false;
  // Auth-error coalescing for codex stderr. Codex CLI internally retries the
  // OpenAI websocket 5+ times on 401 with exponential backoff, emitting one
  // `ERROR ... 401 Unauthorized` stderr line per retry. Forwarding each one
  // as system_text triggers the auth-detect path in agent-manager on every
  // line and pastes the sign-in card repeatedly, producing an "infinite loop"
  // UX. Symmetric with the Claude SDK,
  // which emits at most one auth signal per send: gate auth-shaped stderr
  // to one signal per user-initiated turn (`authSignalsAllowedThisTurn`
  // opens before turn/start in send(), closes on turn/completed or send
  // failure; `authSignalEmittedThisTurn` is the once-per-turn latch).
  // Pre-turn stderr (codex's startup websocket pre-warm) is silenced.
  private authSignalsAllowedThisTurn = false;
  private authSignalEmittedThisTurn = false;
  private readonly missingToolOutputNotices = new Set<string>();
  // Set when we ourselves issue turn/interrupt to short-circuit codex's
  // ~12s websocket retry budget on a doomed-by-auth turn. The natural
  // turn/completed from codex will land with status="interrupted"; the
  // turn/completed handler maps it back to status="failed" + the standard
  // auth summary so the user sees a clear failure, not a vague "interrupted".
  private selfInterruptedForAuth = false;
  // Set when a turn watchdog sent turn/interrupt for the turn it ends. Codex
  // then tells the model the user interrupted it, so the turn's end carries
  // backendStopped.
  private watchdogInterruptSent = false;
  private capacityErrorThisAttempt: string | null = null;
  // The refusal line of this attempt's terminal error notification. Codex
  // sends the same error again on the failed turn/completed, which shows it.
  private refusalThisAttempt: LogMessage | null = null;
  // This attempt's last terminal error notification, for the turn watchdog.
  private terminalErrorThisAttempt: TurnErrorLike | null = null;
  private cancelTurnWatchdog: (() => void) | null = null;
  // The no-answer watchdog (CODEX_TURN_SILENCE_MS): armed while a turn is
  // starting or running, and re-armed by traffic on our thread.
  private cancelSilenceWatchdog: (() => void) | null = null;
  // Ids of the open items that hold the no-answer watchdog.
  private readonly silenceHoldingItems = new Set<string>();
  // The member's abort sent turn/interrupt for the running turn: the
  // no-answer watchdog waits for that turn's end.
  private abortInFlight = false;
  // The turn the watchdog ended. Its own turn/completed can still arrive,
  // even after the next turn started, and is dropped. A known id is kept
  // until that completion; an unknown id (null) drops the first completion
  // while no turn is in flight, until the next successful turn/start.
  private abandonedTurn: { id: string | null } | null = null;
  // The provider Codex reports for the thread (thread/start, thread/resume).
  private modelProvider = "openai";
  // A usage limit ended this turn (a kind in CODEX_USAGE_LIMIT_KINDS).
  private usageLimitThisTurn = false;
  // Codex stops no model that repeats a refused call (task bf05ce14): the
  // third refusal of the same call in a thread (this one or a child's), with
  // no call of that thread starting in between, interrupts that thread's
  // turn. The hook runs as one process per call, so the count lives here.
  private readonly repeatRefusals = createRepeatRefusalGuard();
  // Codex's limit error, held until the turn's end shows whether a reset time
  // replaces it: its sentence names the server's time zone, and agent-manager
  // words the reset for each reader (endUsageLimitedTurn).
  private heldLimitEvents: NormalizedEvent[] = [];
  // Hook-blocked stderr records of this turn that no refused card claimed
  // yet, and the reasons of cards whose record has not come yet. stderr and
  // hook/completed come on different pipes, so either can come first. A
  // claimed reason outlives the turn: its record can come after the turn end.
  private heldRefusalRecords: string[] = [];
  private claimedRefusalReasons: string[] = [];
  // Items of this attempt the chat already shows: completed items and tool
  // cards shown at item/started. A capacity retry runs only while it is 0.
  private shownItemsThisAttempt = 0;
  private capacityRetryCount = 0;
  // The sandbox mode the thread runs with (effectiveCodexSandbox), set at
  // bootstrap. Picks the turn-level policy in turnStartParams.
  private effectiveSandbox = "";
  // The effort this session sends in its collaboration mode's settings and
  // on each turn/start (runEffortFor). The stored effort until model/list
  // answers; null sends none.
  private runEffort: string | null = null;
  // The notice of the model/list read, started at bootstrap without a wait
  // (resolveRunEffort). Never rejects.
  private effortReady: Promise<string | null> = Promise.resolve(null);
  // Settles when the model/list answer has reached the thread: the mode set
  // at bootstrap re-sent with the resolved effort, and the notice posted.
  // send() and setPlanMode() await it. Never rejects.
  private effortApplied: Promise<void> = Promise.resolve();
  // The collaboration mode last sent and the effort it carried; null before
  // any.
  private modeSent: { plan: boolean; effort: string | null } | null = null;
  // Resolves when bootstrap (initialize + thread/start) completes - success
  // or failure. send() / approve() / abort() await this so they don't race
  // the async setup. On failure threadId stays null; callers see a clear
  // "bootstrap failed" error instead of "not initialized yet."
  private bootstrapPromise: Promise<void>;
  // Captured at bootstrap-failure time, re-thrown by send() on the
  // first user message attempt so the actionable error (install hint,
  // auth failure, etc.) lands in chat AND transitions the agent to
  // error state THEN - matches Claude's lazy-auth UX where the agent
  // looks idle from spawn until the user actually messages it.
  private bootstrapError: Error | null = null;
  // The resumed thread id, when bootstrap failed because Codex has no
  // rollout for it (thread/resume).
  private bootstrapSessionNotFound: string | null = null;
  // Exact hooks.json source and matcher position installed for this process.
  // hook/completed does not include the command, so both fields are required
  // to distinguish Isomux's run from a user hook in the same file.
  private safetyHookIdentity: CodexSafetyHookIdentity | null = null;
  // Below standard (access.ts): every tool source off, no network or
  // approvals. At chat and office the thread runs in an empty folder,
  // read-only.
  private readonly belowStandard: boolean;
  // At folder and web: the thread runs in the agent's folder,
  // workspace-write, and the safety hook is confined to it.
  private readonly inFolder: boolean;
  // Below standard: the empty folder and the thread config from discovery,
  // set by bootstrap before the thread starts or resumes.
  private belowStandardThread: {
    cwd: string;
    config: Record<string, unknown>;
  } | null = null;

  // The parts of the session that keep their own state.
  private readonly rateLimits: CodexRateLimits;
  private readonly approvals: CodexApprovals;
  private readonly items: CodexItems;
  private readonly contextMeter: CodexContextMeter;
  private readonly background: CodexBackgroundWork;

  constructor(private readonly opts: CodexSessionInitOpts) {
    // JsonRpcLiteClient.start() applies the isomux CODEX_HOME default so
    // every codex subprocess (session bootstrap + listModels + oneShot +
    // fork + read) spawns under the same effective env. A managed personal
    // CODEX_HOME (see internal-docs/isolation-design.md) is honored
    // verbatim by withIsomuxCodexHome.
    // Below standard the app-server runs in the thread's empty folder too
    // (bootstrap makes it before the client starts).
    this.belowStandard = !!opts.access && belowStandard(opts.access);
    this.inFolder = this.belowStandard && stopHasFolder(opts.access!);
    const clientOpts: JsonRpcLiteClientOptions = {
      cwd:
        this.belowStandard && !this.inFolder
          ? join(
              codexEmptyCwdRoot(hostForEnv(opts.env).agentRoot()),
              requireSafeId(opts.agentId),
            )
          : opts.cwd,
      env: this.inFolder
        ? {
            ...(opts.env ?? officeAgentHost().baseEnv()),
            [CODEX_CONFINE_ENV]: codexConfineEnvValue({
              access: opts.access!,
              folder: opts.cwd,
              tools: codexConfinedTools(opts.officeTools ?? []),
            }),
          }
        : opts.env,
      owner: opts.agentId,
      ...(opts.officeAuth ? { officeAuth: opts.officeAuth } : {}),
      ...(this.belowStandard ? codexBelowStandardLaunch(opts.env) : {}),
    };
    this.client = opts.client ?? new JsonRpcLiteClient(clientOpts);
    const access: CodexSessionAccess = {
      bootstrapped: () => this.bootstrapPromise,
      threadId: () => this.threadId,
      closed: () => this.closed,
      bootstrapError: () => this.bootstrapError,
      request: (method, params) => this.client.request(method, params),
    };
    this.rateLimits = new CodexRateLimits(access);
    this.approvals = new CodexApprovals((ev) => this.enqueue(ev));
    this.items = new CodexItems(opts, {
      enqueue: (ev) => this.enqueue(ev),
      enqueueLater: (read) => this.enqueueLater(read),
      claimRefusalRecord: (reason) => this.claimRefusalRecord(reason),
      threadCwd: () => this.belowStandardThread?.cwd ?? this.opts.cwd,
    });
    this.contextMeter = new CodexContextMeter(
      {
        resumed: Boolean(opts.resumeThreadId),
        modelFamily: opts.modelFamily,
      },
      (ev) => this.enqueue(ev),
    );
    this.background = new CodexBackgroundWork(
      {
        ...access,
        enqueue: (ev) => this.enqueue(ev),
        child: (threadId) => this.items.child(threadId),
      },
      opts.scheduleBackgroundPoll,
    );
    this.client.onStderr((chunk) => this.handleStderr(chunk));
    this.client.onNotification((n) => this.handleNotification(n));
    this.client.onServerRequest((req) => this.handleServerRequest(req));
    this.client.onExit((code, signal) =>
      this.handleSubprocessExit(code, signal),
    );
    this.bootstrapPromise = this.bootstrap();
  }

  private async bootstrap(): Promise<void> {
    try {
      // The folder the thread runs in below standard: the agent's own at
      // folder and web, an empty one at chat and office.
      let threadCwd: string | null = null;
      if (this.belowStandard) {
        const { access, modelFamily, env } = this.opts;
        await prepareCodexBelowStandard(access!, modelFamily, env);
        threadCwd = this.inFolder
          ? this.opts.cwd
          : await codexEmptyCwd(this.opts.agentId, this.opts.env);
      }
      this.safetyHookIdentity = await this.client.start(
        this.opts.isolation === "session" ? { isolate: true } : {},
      );
      const initParams: InitializeParams = {
        clientInfo: {
          name: CLIENT_INFO_NAME,
          version: CLIENT_INFO_VERSION,
          title: null,
        },
        capabilities: {
          experimentalApi: true,
          // Decline attestation/generate: the adapter doesn't handle that server
          // request yet, so opting in would surface
          // unhandled requests. 0.144 made this capability required.
          requestAttestation: false,
          optOutNotificationMethods: null,
        },
      };
      await this.client.initialize(initParams);
      // The rest of the start does not wait for model/list: thread/start
      // carries no effort, and applyResolvedEffort brings the answer to the
      // thread before the first turn.
      this.effortReady = this.resolveRunEffort();
      if (threadCwd) {
        // Discovery at every start and resume, from the folder the thread
        // gets. Isomux's own servers (the office one at office, and the
        // files one at folder and web) stay on.
        this.belowStandardThread = {
          cwd: threadCwd,
          config: await codexBelowStandardDiscovery(
            this.client,
            threadCwd,
            (this.opts.mcpServers ?? []).map((server) => server.name),
            this.opts.access,
          ),
        };
      }
      await this.setSkillRoots();

      // Below standard the thread is read-only, or workspace-write in the
      // agent's folder at folder and web, whatever the agent's stored sandbox
      // and the container's probe say: where the sandbox cannot run, Codex
      // fails the patch rather than write unsandboxed.
      const sandboxChoice = this.belowStandard
        ? {
            sandbox: this.inFolder ? "workspace-write" : "read-only",
            fellBack: false,
          }
        : await effectiveCodexSandbox(
            this.opts.sandbox ?? CODEX_DEFAULT_SANDBOX,
          );
      this.effectiveSandbox = sandboxChoice.sandbox;
      const approvalsReviewer = await codexApprovalsReviewer(
        this.client,
        this.opts.cwd,
        this.approvalPolicy(),
      );
      // The thread stores its collaboration mode, so a resumed thread can
      // already be in plan mode.
      let threadInPlanMode = false;
      if (this.opts.resumeThreadId) {
        // The process of the session this one replaces can still hold the
        // thread.
        await takeThread(
          this.opts.resumeThreadId,
          this.client.processEnded?.(),
          this.closing.promise,
        );
        if (this.closed) throw new Error("CodexSession: session is closed");
        // Resume an existing thread. Pass current settings as overrides so
        // a UI-side change to permissionMode/sandbox/model propagates
        // instead of being stuck on whatever the thread was born with -
        // editAgent replaceSession → resumeSession is the path that
        // exercises this, and without the overrides the resumed thread
        // silently keeps the original policy. developerInstructions does not
        // reach the thread's history: applyCurrentInstructions carries a
        // changed systemPrompt.
        const resumeResp = await this.client.request<{
          thread: { id: string; path?: string | null };
          modelProvider?: string;
          collaborationMode?: { mode?: string } | null;
        }>("thread/resume", {
          threadId: this.opts.resumeThreadId,
          excludeTurns: true,
          approvalPolicy: this.approvalPolicy(),
          ...approvalsReviewer,
          sandbox: sandboxChoice.sandbox,
          model: this.opts.modelFamily,
          developerInstructions: this.opts.systemPrompt,
          persistExtendedHistory: false,
          config: this.belowStandardThread
            ? this.belowStandardConfig(this.belowStandardThread)
            : codexThreadConfig(this.opts.mcpServers),
          // A thread started at standard in the agent's folder moves to the
          // empty folder when the agent moves down.
          ...(this.belowStandardThread
            ? { cwd: this.belowStandardThread.cwd }
            : {}),
        });
        this.threadId = resumeResp.thread.id;
        if (resumeResp.modelProvider)
          this.modelProvider = resumeResp.modelProvider;
        threadInPlanMode = resumeResp.collaborationMode?.mode === "plan";
        await this.applyCurrentInstructions(
          resumeResp.thread.id,
          resumeResp.thread.path ?? null,
        );
      } else {
        const startParams = {
          ...this.buildThreadStartParams(sandboxChoice.sandbox),
          ...approvalsReviewer,
        };
        const startResp = await this.client.request<{
          thread: { id: string };
          modelProvider?: string;
        }>("thread/start", startParams);
        this.threadId = startResp.thread.id;
        const processEnded = this.client.processEnded?.();
        if (processEnded) holdThread(this.threadId, processEnded);
        if (startResp.modelProvider)
          this.modelProvider = startResp.modelProvider;
      }

      this.enqueue({
        kind: "system_init",
        sessionId: this.threadId,
        slashCommands: [],
        model: this.opts.modelFamily,
      });
      // An unset planMode keeps the thread's stored mode. Plan mode is set
      // again on a thread already in it: the stored mode carries the model
      // and effort it was set with, and it outranks the thread/resume
      // overrides.
      const plan = this.opts.planMode ?? threadInPlanMode;
      if (plan || threadInPlanMode) {
        let on = plan;
        try {
          await this.setCollaborationMode(plan);
        } catch (err) {
          on = threadInPlanMode;
          this.enqueueSignalled({ kind: "system_text", text: errMessage(err) });
        }
        this.enqueue({ kind: "plan_mode", on });
      }
      if (sandboxChoice.fellBack) {
        this.enqueue({
          kind: "system_text",
          text: msg("systemEntries.codexSandboxUnavailable"),
        });
      }
      this.effortApplied = this.applyResolvedEffort();
    } catch (err) {
      // Defer the error to send(): we want this agent to look idle from
      // spawn so the desk indicator doesn't go red before the user has
      // even tried it (Claude's auth-failure UX is the reference). Emit
      // system_init so the orchestrator transitions us to idle instead
      // of leaving the agent in pre-init; sessionId is unused for a
      // never-started thread (nothing to persist, nothing to resume).
      this.bootstrapError =
        err instanceof Error ? err : new Error(errMessage(err));
      const resumed = this.opts.resumeThreadId;
      if (
        resumed &&
        errMessage(err).includes(`${CODEX_ROLLOUT_NOT_FOUND}${resumed}`)
      )
        this.bootstrapSessionNotFound = resumed;
      this.enqueue({
        kind: "system_init",
        sessionId: "",
        slashCommands: [],
        model: this.opts.modelFamily,
      });
      this.markEnded();
      // The office drops a session whose stream ended and does not close it.
      // Left open, its App Server would run on and hold the thread.
      void this.client.close();
    }
  }

  // A resumed thread reads the developer instructions it started with
  // (instructions-update.ts): append the current prompt when it differs. A
  // failure keeps the thread on its earlier instructions, so it is logged
  // and never blocks the resume.
  private async applyCurrentInstructions(
    threadId: string,
    rolloutPath: string | null,
  ): Promise<void> {
    // An isolated member's Codex home is searched only through their host,
    // which has no rollout search yet: without a path, skip the check.
    if (!rolloutPath && isMemberEnv(this.opts.env)) {
      if (!unsearchedMemberRollouts.has(this.opts.agentId)) {
        unsearchedMemberRollouts.add(this.opts.agentId);
        console.log(
          `[codex] ${this.opts.agentId}: the resume named no rollout file; the instructions check is skipped`,
        );
      }
      return;
    }
    try {
      const path = rolloutPath || findCodexRolloutPath(threadId, this.opts.env);
      if (!path) throw new Error("no rollout file for the thread");
      const update = await codexInstructionsUpdate(
        codexRolloutLines(path, this.opts.env),
        this.opts.systemPrompt,
      );
      if (!update) return;
      await this.client.request("thread/inject_items", {
        threadId,
        items: [update],
      });
    } catch (err) {
      console.error(
        `[codex] ${this.opts.agentId}: the resumed thread keeps its earlier instructions: ${errMessage(err)}`,
      );
    }
  }

  // The session's effort from the model's levels in model/list (issue #94),
  // and the notice to post when the stored effort is not one of them.
  private async resolveRunEffort(): Promise<string | null> {
    this.runEffort = this.opts.effort || null;
    if (!this.runEffort) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), CODEX_EFFORT_LIST_TIMEOUT_MS);
    });
    let models: BackendModel[] | null;
    try {
      models = await Promise.race([
        listModelPages(this.client, true),
        timedOut,
      ]);
    } catch (err) {
      console.warn(
        `[codex] ${this.opts.agentId}: model/list failed; the session sends the stored effort: ${errMessage(err)}`,
      );
      return null;
    } finally {
      clearTimeout(timer);
    }
    const resolved = runEffortFor(
      this.opts.modelFamily,
      this.runEffort,
      models,
    );
    this.runEffort = resolved.effort;
    return resolved.notice;
  }

  // After a successful bootstrap: when model/list answers, re-send the mode
  // set at bootstrap if it carried another effort (the mode's settings
  // outrank the turn's effort), then post the notice. A refused re-send
  // leaves the thread on the settings it has, with the error in the chat.
  private async applyResolvedEffort(): Promise<void> {
    try {
      const notice = await this.effortReady;
      if (this.closed || !this.threadId) return;
      const sent = this.modeSent;
      if (sent && sent.effort !== this.runEffort) {
        try {
          await this.setCollaborationMode(sent.plan);
        } catch (err) {
          this.enqueueSignalled({ kind: "system_text", text: errMessage(err) });
        }
      }
      if (notice && !this.closed)
        this.enqueue({ kind: "system_text", text: notice });
    } catch (err) {
      console.warn(
        `[codex] ${this.opts.agentId}: the model/list effort did not reach the thread: ${errMessage(err)}`,
      );
    }
  }

  // EXPERIMENTAL in the app-server schema. developer_instructions null keeps
  // Codex's own instructions for the mode.
  private async setCollaborationMode(plan: boolean): Promise<void> {
    const effort = this.runEffort;
    await this.client.request("thread/settings/update", {
      threadId: this.threadId,
      collaborationMode: {
        mode: plan ? "plan" : "default",
        settings: {
          model: this.opts.modelFamily,
          reasoning_effort: effort,
          developer_instructions: null,
        },
      },
    });
    this.modeSent = { plan, effort };
  }

  // Codex reads the member skill folder as a skills extra root. Setting it
  // again also drops Codex's cached skill list, so a reload picks up a
  // changed folder. A Codex without the method (or any refusal) is logged
  // once per session and never blocks the thread.
  private skillRootsRefusalLogged = false;
  private async setSkillRoots(): Promise<void> {
    const folder = this.opts.skillFolder;
    if (!folder || this.belowStandard) return;
    try {
      await this.client.request("skills/extraRoots/set", {
        extraRoots: [folder],
      });
    } catch (err) {
      if (this.skillRootsRefusalLogged) return;
      this.skillRootsRefusalLogged = true;
      console.error(
        `[codex] ${this.opts.agentId}: skills/extraRoots/set failed, the agent's own skill tool misses the member skill folder: ${errMessage(err)}`,
      );
    }
  }

  async reloadSkills(): Promise<void> {
    await this.bootstrapPromise;
    if (this.closed) return;
    await this.setSkillRoots();
  }

  async setPlanMode(on: boolean): Promise<void> {
    await this.bootstrapPromise;
    await this.effortApplied;
    if (this.closed)
      throw new Error("CodexSession.setPlanMode: session is closed");
    if (!this.threadId)
      throw new BackendNotConfiguredError(
        this.bootstrapError?.message ?? "Codex bootstrap failed",
      );
    await this.setCollaborationMode(on);
    this.enqueue({ kind: "plan_mode", on });
  }

  // Below standard nothing asks for approval: the thread has no tool that
  // would.
  private approvalPolicy(): string {
    return this.belowStandard ? "never" : this.opts.permissionMode;
  }

  // Below standard: the discovery's disables (memories pins included) plus
  // Isomux's own servers, without the standard sandbox network key. Isomux's
  // servers go into the same nested mcp_servers table as the disables: Codex
  // applies a key and a dotted key under it in no fixed order, so a
  // `mcp_servers.<name>` key next to the table could be lost.
  private belowStandardConfig(thread: {
    config: Record<string, unknown>;
  }): Record<string, unknown> {
    const { mcp_servers: disabled, ...rest } = thread.config;
    const servers = {
      ...(disabled as Record<string, unknown> | undefined),
      ...codexMcpServerEntries(this.opts.mcpServers, true),
    };
    return Object.keys(servers).length > 0
      ? { ...rest, mcp_servers: servers }
      : rest;
  }

  private buildThreadStartParams(sandbox: string): Record<string, unknown> {
    // sandbox is a SandboxMode enum string; approvalPolicy is the
    // AskForApproval enum string. We deliberately keep this as a plain
    // Record so the codegen union strictness doesn't fight us - the wire
    // schema is what we're targeting.
    const params: Record<string, unknown> = {
      cwd: this.belowStandardThread?.cwd ?? this.opts.cwd,
      developerInstructions: this.opts.systemPrompt,
      model: this.opts.modelFamily,
      sandbox,
      approvalPolicy: this.approvalPolicy(),
      experimentalRawEvents: false,
      // persistExtendedHistory is deprecated in 0.130 and ignored by the
      // server, but the wire schema still requires the field.
      persistExtendedHistory: false,
      config: this.belowStandardThread
        ? this.belowStandardConfig(this.belowStandardThread)
        : codexThreadConfig(this.opts.mcpServers),
    };
    return params;
  }

  async *stream(): AsyncGenerator<NormalizedEvent, void> {
    while (true) {
      while (this.buffer.length > 0) {
        yield this.buffer.shift()!;
      }
      if (this.ended && this.pendingOut.length === 0) return;
      await new Promise<void>((resolve) => {
        this.resolveWake = resolve;
      });
    }
  }

  // BackendSession.settleInputs (task de7a5f14).
  // An input is named by its turn (turn/start's answer comes before Codex
  // writes the input), so a stored turn that holds a userMessage item is a
  // saved input. A turn of a closed process takes nothing later. A failed
  // read cannot tell. A Send now waits for this answer.
  async settleInputs(inputIds: string[]): Promise<Set<string> | null> {
    if (!this.threadId) return null;
    try {
      const turns = await listThreadTurns(
        this.client,
        this.threadId,
        "full",
        new Set(inputIds),
      );
      const held = new Set(
        turns
          .filter((turn) =>
            turn.items.some(
              (item) => (item as { type?: unknown })?.type === "userMessage",
            ),
          )
          .map((turn) => turn.id),
      );
      return new Set(inputIds.filter((id) => held.has(id)));
    } catch {
      return null;
    }
  }

  async send(
    text: string,
    attachments?: AttachmentSpec[],
  ): Promise<SendReceipt> {
    // A member's agent at folder and web: their runner makes the copies, and
    // every send waits for the one before it.
    if (this.inFolder && hostForEnv(this.opts.env).member !== undefined) {
      const delivery = folderDelivery(this.opts.cwd, () =>
        hostForEnv(this.opts.env),
      );
      return this.sendOrder(
        () => prepareDelivery(this.opts.agentId, attachments ?? [], delivery),
        (prepared) =>
          this.sendNow(
            text,
            attachments,
            prepared.kind === "copied" ? prepared.notices : null,
          ),
      );
    }
    return this.sendNow(text, attachments, null);
  }

  private readonly sendOrder = createSendOrder();

  private async sendNow(
    text: string,
    attachments: AttachmentSpec[] | undefined,
    copies: AttachmentNotice[] | null,
  ): Promise<SendReceipt> {
    // Wait for bootstrap (initialize + thread/start) to finish so callers
    // who fire send() immediately after a session swap don't race. After
    // bootstrap, threadId is either set (success) or still null (bootstrap
    // failed - the orchestrator already saw the `error` event from
    // bootstrap and routed it; raising here surfaces the same condition to
    // the awaiting sendMessage / flushQueue caller).
    await this.bootstrapPromise;
    await this.effortApplied;
    if (this.closed) throw new Error("CodexSession.send: session is closed");
    if (!this.threadId) {
      // Bootstrap failed - wrap the captured error in BackendNotConfiguredError
      // so sendMessage / flushQueue / editMessage know to surface this calmly
      // (system log entry, agent stays idle) rather than as a real turn error
      // that flips the agent to error state. The actionable text (auth prompt,
      // bundled-binary missing hint, etc.) is already in bootstrapError.message
      // and gets surfaced verbatim - no "Error:" wrapping.
      const message =
        this.bootstrapError?.message ?? "Codex bootstrap failed; cannot send";
      if (this.bootstrapSessionNotFound)
        throw new StoredSessionNotFoundError(
          message,
          this.bootstrapSessionNotFound,
          true,
        );
      throw new BackendNotConfiguredError(message);
    }

    const input = buildCodexUserInput(
      text,
      attachments,
      this.opts.agentId,
      this.belowStandard,
      this.inFolder ? this.opts.cwd : null,
      copies,
    );
    this.capacityRetryCount = 0;
    this.capacityErrorThisAttempt = null;
    this.refusalThisAttempt = null;
    this.terminalErrorThisAttempt = null;
    this.clearTurnWatchdog();
    this.usageLimitThisTurn = false;
    this.shownItemsThisAttempt = 0;
    // Open the auth-stderr gate before turn/start. The gate must be open
    // during turn/start's await window because codex's websocket retry burst
    // can land on stderr before the RPC returns. If turn/start itself throws,
    // close the gate so subsequent unsolicited codex stderr stays silent.
    this.authSignalsAllowedThisTurn = true;
    this.authSignalEmittedThisTurn = false;
    // The turn runs only after turn/start succeeds. If the request throws
    // (e.g. wire error) we don't want handleSubprocessExit to later synthesize
    // a phantom failed turn_completed for a turn that never actually started
    // - the orchestrator would surface a bogus mid-turn failure.
    const starting: CodexTurn = { kind: "starting", attempt: "send" };
    this.setTurn(starting);
    let answer: unknown;
    try {
      answer = await this.client.request(
        "turn/start",
        this.turnStartParams(input),
      );
    } catch (err) {
      // If turn/start itself rejects with an auth-shaped error (a future
      // codex revision could pre-check auth before accepting the turn),
      // emit the same single auth signal we'd emit from stderr so the
      // user still gets the sign-in card. Without this, flushQueue's
      // generic catch logs "Error flushing queue: ..." with no auth
      // detection and the login card is lost on this code path. The
      // helper enforces the once-per-turn latch; the post-throw clears
      // also close the gate so any remaining auth-shaped notification
      // for this dead turn stays silent.
      const message = errMessage(err);
      if (detectCodexAuthError(message)) {
        this.enqueueAuthAwareSystemText(
          `Codex auth error during turn start: ${message}`,
        );
      }
      this.authSignalsAllowedThisTurn = false;
      this.authSignalEmittedThisTurn = false;
      this.selfInterruptedForAuth = false;
      this.watchdogInterruptSent = false;
      if (this.turn === starting) this.setTurn(IDLE_TURN);
      throw err;
    }
    // A turn/completed or an exit during turn/start already ended the turn.
    if (this.turn === starting) this.setTurn(RUNNING_TURN);
    this.lateToolResultNoticeEmitted = false;
    this.lateToolResultNoticeArmed = false;
    if (this.abandonedTurn?.id === null) this.abandonedTurn = null;
    const turnId = (answer as { turn?: { id?: unknown } } | undefined)?.turn
      ?.id;
    return typeof turnId === "string" ? { inputId: turnId } : {};
  }

  private scheduleCapacityRetry(delayMs: number, run: () => void): () => void {
    if (this.opts.scheduleRetry) return this.opts.scheduleRetry(delayMs, run);
    const timer = setTimeout(run, delayMs);
    return () => clearTimeout(timer);
  }

  // The one writer of this.turn: a backoff it replaces stops its timer. It
  // also owns the no-answer watchdog: armed when a turn starts, cleared when
  // the turn ends or waits in backoff.
  private setTurn(next: CodexTurn): void {
    if (this.turn.kind === "backoff" && this.turn !== next) this.turn.cancel();
    const wasLive =
      this.turn.kind === "starting" || this.turn.kind === "running";
    this.turn = next;
    if (next.kind === "starting" || next.kind === "running") {
      if (!wasLive) this.armSilenceWatchdog();
    } else {
      this.clearSilenceWatchdog();
      this.silenceHoldingItems.clear();
      this.abortInFlight = false;
    }
  }

  private armSilenceWatchdog(): void {
    this.cancelSilenceWatchdog?.();
    const schedule =
      this.opts.scheduleSilenceWatchdog ??
      ((delayMs: number, run: () => void) => {
        const timer = setTimeout(run, delayMs);
        timer.unref?.();
        return () => clearTimeout(timer);
      });
    this.cancelSilenceWatchdog = schedule(CODEX_TURN_SILENCE_MS, () => {
      this.cancelSilenceWatchdog = null;
      this.fireSilenceWatchdog();
    });
  }

  private clearSilenceWatchdog(): void {
    this.cancelSilenceWatchdog?.();
    this.cancelSilenceWatchdog = null;
  }

  // Nothing on our thread for CODEX_TURN_SILENCE_MS: unless the turn waits
  // on something other than the provider, end it as failed, as the error
  // watchdog does, so the queue is delivered.
  private fireSilenceWatchdog(): void {
    if (this.closed) return;
    if (
      this.turn.kind === "starting" ||
      this.approvals.hasOpen() ||
      this.silenceHoldingItems.size > 0 ||
      this.abortInFlight
    ) {
      this.armSilenceWatchdog();
      return;
    }
    if (this.turn.kind !== "running") return;
    const turnId = this.activeTurnId;
    this.abandonedTurn = { id: turnId };
    if (this.threadId && turnId) {
      this.watchdogInterruptSent = true;
      this.client
        .request("turn/interrupt", { threadId: this.threadId, turnId })
        .catch(() => {});
    }
    this.activeTurnId = null;
    this.settleTurn(
      "failed",
      null,
      undefined,
      msg("systemEntries.backendFailure.providerNoAnswer", {
        minutes: CODEX_TURN_SILENCE_MS / 60_000,
      }),
    );
  }

  // Tracks the open items that hold the no-answer watchdog.
  private noteSilenceHoldingItem(item: unknown, started: boolean): void {
    const it = item as { type?: unknown; id?: unknown } | null;
    if (
      typeof it?.type !== "string" ||
      typeof it.id !== "string" ||
      !SILENCE_HOLDING_ITEM_TYPES.has(it.type)
    )
      return;
    if (started && this.turn.kind !== "idle")
      this.silenceHoldingItems.add(it.id);
    else this.silenceHoldingItems.delete(it.id);
  }

  // A turn_completed is owed to the orchestrator: codex accepted a turn of
  // this send. send's own turn/start window owes none (send throws instead).
  private owesTurnEnd(): boolean {
    const t = this.turn;
    return (
      t.kind === "running" ||
      t.kind === "backoff" ||
      (t.kind === "starting" && t.attempt === "retry")
    );
  }

  // Leaves the turn. Returns false when no turn_completed was owed, so the
  // caller emits none.
  private endTurn(): boolean {
    const owed = this.owesTurnEnd();
    this.setTurn(IDLE_TURN);
    return owed;
  }

  private clearCapacityRetry(): void {
    this.capacityErrorThisAttempt = null;
    this.shownItemsThisAttempt = 0;
    this.capacityRetryCount = 0;
  }

  private armTurnWatchdog(): void {
    this.cancelTurnWatchdog?.();
    const schedule =
      this.opts.scheduleTurnWatchdog ??
      ((delayMs: number, run: () => void) => {
        const timer = setTimeout(run, delayMs);
        timer.unref?.();
        return () => clearTimeout(timer);
      });
    this.cancelTurnWatchdog = schedule(CODEX_TURN_ERROR_WATCHDOG_MS, () => {
      this.cancelTurnWatchdog = null;
      this.fireTurnWatchdog();
    });
  }

  private clearTurnWatchdog(): void {
    this.cancelTurnWatchdog?.();
    this.cancelTurnWatchdog = null;
  }

  // Codex sent a terminal error and then nothing on our thread for
  // CODEX_TURN_ERROR_WATCHDOG_MS: end the turn as turn/completed would have.
  private fireTurnWatchdog(): void {
    if (this.closed) return;
    // An open approval waits for the member, not for Codex.
    if (this.turn.kind === "starting" || this.approvals.hasOpen()) {
      this.armTurnWatchdog();
      return;
    }
    if (!this.owesTurnEnd()) return;
    const turnId = this.activeTurnId;
    this.abandonedTurn = { id: turnId };
    // Direct, not requestSelfInterruptForAuth: that latch remaps the status.
    if (this.threadId && turnId) {
      this.watchdogInterruptSent = true;
      this.client
        .request("turn/interrupt", { threadId: this.threadId, turnId })
        .catch(() => {});
    }
    this.activeTurnId = null;
    this.settleTurn(
      "failed",
      this.terminalErrorThisAttempt,
      CODEX_TURN_WATCHDOG_FALLBACK,
    );
  }

  private finishCapacityBackoff(
    status: "interrupted" | "failed",
    error: string,
    died: { engineDied?: true } = {},
  ): boolean {
    if (this.turn.kind !== "backoff") return false;
    this.flushHeldRefusalRecords();
    this.endTurn();
    this.clearCapacityRetry();
    this.clearTurnWatchdog();
    this.activeTurnId = null;
    this.enqueue({ kind: "turn_completed", status, error, ...died });
    return true;
  }

  // The params of every turn/start: a user turn and a capacity retry.
  private turnStartParams(input: unknown[]): Record<string, unknown> {
    const sandboxPolicy = codexTurnSandboxPolicy(
      this.effectiveSandbox,
      this.belowStandard,
    );
    return {
      threadId: this.threadId,
      input,
      ...(sandboxPolicy ? { sandboxPolicy } : {}),
      // thread/start carries no effort (it does not wait for model/list)
      // and thread/resume takes none: the turn is where the effort reaches
      // the thread.
      ...(this.runEffort ? { effort: this.runEffort } : {}),
    };
  }

  private retryCapacityTurn(delayMs: number): void {
    const retryNumber = this.capacityRetryCount;
    this.enqueue({
      kind: "provider_capacity_retry",
      attempt: retryNumber,
      maxAttempts: CODEX_CAPACITY_RETRY_DELAYS_MS.length,
      delayMs,
    });
    const backoff: CodexTurn = { kind: "backoff", cancel: () => {} };
    this.setTurn(backoff);
    backoff.cancel = this.scheduleCapacityRetry(delayMs, () => {
      if (this.turn !== backoff || this.closed || !this.threadId) return;
      this.capacityErrorThisAttempt = null;
      this.refusalThisAttempt = null;
      this.terminalErrorThisAttempt = null;
      this.shownItemsThisAttempt = 0;
      const starting: CodexTurn = { kind: "starting", attempt: "retry" };
      this.setTurn(starting);
      // The failed turn already persisted the original user item. An empty
      // turn asks Codex to run from that history without appending it again.
      // A turn/completed, an exit or a close during the request ended this
      // attempt: its result then changes nothing.
      void this.client
        .request("turn/start", this.turnStartParams([]))
        .then(() => {
          if (this.closed) return;
          if (this.turn === starting) this.setTurn(RUNNING_TURN);
          this.lateToolResultNoticeEmitted = false;
          this.lateToolResultNoticeArmed = false;
          if (this.abandonedTurn?.id === null) this.abandonedTurn = null;
        })
        .catch((err) => {
          if (this.closed || this.turn !== starting) return;
          this.setTurn(IDLE_TURN);
          const message = errMessage(err);
          this.enqueue({
            kind: "turn_completed",
            status: "failed",
            error: message,
          });
        });
    });
  }

  async approve(approvalId: string, decision: ApprovalDecision): Promise<void> {
    await this.bootstrapPromise;
    this.approvals.approve(approvalId, decision);
  }

  async abort(): Promise<void> {
    if (
      this.finishCapacityBackoff(
        "interrupted",
        "Provider-capacity retry interrupted.",
      )
    )
      return;
    await this.bootstrapPromise;
    if (this.closed) return;
    if (!this.threadId || !this.activeTurnId) {
      // Nothing to interrupt - no in-flight turn (either bootstrap failed
      // or no send happened yet).
      return;
    }
    this.abortInFlight = true;
    try {
      await this.client.request("turn/interrupt", {
        threadId: this.threadId,
        turnId: this.activeTurnId,
      });
    } catch (err) {
      this.enqueueSignalled({
        kind: "system_text",
        text: `Codex interrupt failed: ${errMessage(err)}`,
      });
    }
    // Release any in-flight server-initiated approval requests so the parked
    // JsonRpcLiteClient handler frames don't leak across to the next turn.
    // close() can use respondWithError because client.close() runs synchronously
    // right after and short-circuits the deferred-rejection's auto-respond - the
    // hot-abort path doesn't close the client, so we must resolve cleanly to
    // avoid double-responding on the wire (one -32000, then a -32603 from the
    // catch in JsonRpcLiteClient.handleServerRequest). Routing through
    // mapApprovalDecision keeps the wire shape identical to a user-driven deny.
    this.approvals.denyAll();
  }

  // turn/steer with the active turn as expectedTurnId: codex accepts the text
  // only while that turn runs, and records it (a userMessage item whose
  // clientId is steerId, surfaced as steer_delivered) after the running tool.
  async steer(text: string, steerId: string): Promise<boolean> {
    const threadId = this.threadId;
    const turnId = this.activeTurnId;
    if (!threadId || !turnId) return false;
    this.pendingSteerIds.add(steerId);
    try {
      await this.client.request("turn/steer", {
        threadId,
        input: [{ type: "text", text, text_elements: [] }],
        expectedTurnId: turnId,
        clientUserMessageId: steerId,
      });
      return true;
    } catch {
      this.pendingSteerIds.delete(steerId);
      return false;
    }
  }

  // Codex recorded a steer this session sent: its userMessage item carries
  // the steer id as clientId. Started and completed both carry it; the first
  // one reports it.
  private noteSteerRecorded(item: unknown): void {
    const it = item as { type?: unknown; clientId?: unknown } | null;
    if (it?.type !== "userMessage" || typeof it.clientId !== "string") return;
    if (!this.pendingSteerIds.delete(it.clientId)) return;
    this.enqueue({ kind: "steer_delivered", steerId: it.clientId });
  }

  canAbortInPlace(): boolean {
    return (
      !this.closed &&
      this.threadId !== null &&
      (this.activeTurnId !== null || this.turn.kind === "backoff")
    );
  }

  processEnded(): Promise<void> {
    return this.client.processEnded?.() ?? this.closing.promise;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearTurnWatchdog();
    this.clearSilenceWatchdog();
    this.background.stop();
    this.finishCapacityBackoff(
      "failed",
      "Codex session closed during provider-capacity backoff.",
    );
    // Tell codex about in-flight approvals before tearing down. Respond on
    // the wire FIRST: the deferred rejection below would also trigger an
    // auto-respond, but by the time that fires we've called client.close()
    // and the response is dropped - so the explicit respondWithError is what
    // codex actually sees. Then reject the deferred so the parked handler
    // frame unwinds and the promise frees.
    this.approvals.rejectAll((id, code, message) =>
      this.client.respondWithError(id, code, message),
    );
    // Fire-and-forget close on the client; subprocess exit handler tidies up.
    void this.client.close();
    this.closing.resolve();
    this.markEnded();
  }

  getContextUsage(): Promise<ContextUsage | null> {
    return this.contextMeter.getContextUsage();
  }

  getSubscriptionUsage(options?: {
    forceRefresh?: boolean;
  }): Promise<SubscriptionUsageResult> {
    return this.rateLimits.getSubscriptionUsage(options);
  }

  private enqueue(ev: NormalizedEvent): void {
    // Behind an image that an isolated member's runner still reads: wait in
    // line, so the events keep their order.
    if (this.pendingOut.length > 0) {
      this.pendingOut.push({ evs: [ev] });
      return;
    }
    this.buffer.push(ev);
    this.wake();
  }

  // An event whose content is read first (an image through an isolated
  // member's host). Its place in the order is kept; the promise never
  // rejects.
  private enqueueLater(read: Promise<NormalizedEvent[]>): void {
    const slot: { evs?: NormalizedEvent[] } = {};
    this.pendingOut.push(slot);
    void read.then((evs) => {
      slot.evs = evs;
      while (this.pendingOut.length > 0 && this.pendingOut[0].evs)
        this.buffer.push(...this.pendingOut.shift()!.evs!);
      this.wake();
    });
  }

  // End a turn a usage limit stopped: the reset time goes ahead of the
  // turn_completed (server/limit-resume.ts). The pushed snapshot usually has
  // it already. When it does not, or its reset is already past (the cache
  // still shows the window that stopped an earlier turn), one bounded
  // account/rateLimits/read is awaited first, so a push that comes after the
  // error costs seconds, not the resume. No reset time found: the turn ends
  // with no stop event.
  private endUsageLimitedTurn(turnCompleted: NormalizedEvent): void {
    const resetsAtMs = () => this.rateLimits.resetsAtMs();
    const finish = (at: number | null) => {
      if (at !== null) {
        this.heldLimitEvents = [];
        this.enqueue({ kind: "usage_limit_stop", resetsAtMs: at });
      } else this.flushHeldLimitEvents();
      this.enqueue(turnCompleted);
    };
    const known = resetsAtMs();
    if (known !== null && known > Date.now()) {
      finish(known);
      return;
    }
    let cancel: (() => void) | undefined;
    const bound = new Promise<void>((res) => {
      cancel = this.scheduleCapacityRetry(CODEX_LIMIT_RESET_READ_MS, res);
    });
    void Promise.race([this.rateLimits.readRateLimits(), bound]).then(() => {
      cancel?.();
      finish(resetsAtMs());
    });
  }

  // Funnel for codex text that streams within a turn and can repeat (stderr,
  // advisory and retrying error notifications). Applies the per-turn
  // auth-coalescing gate: the first auth-shaped string of a user-initiated
  // turn becomes the turn's one auth_needed (the text itself is dropped; the
  // sign-in card explains it), and the rest are silent. Other text goes out
  // as system_text.
  private enqueueAuthAwareSystemText(text: string): void {
    if (detectCodexAuthError(text)) {
      if (!this.authSignalsAllowedThisTurn) return;
      if (this.authSignalEmittedThisTurn) return;
      this.authSignalEmittedThisTurn = true;
      this.enqueue({ kind: "auth_needed" });
      // Short-circuit codex's websocket retry budget. The retries are doomed,
      // and without an interrupt the agent sits in "thinking" for ~12s
      // before turn/completed lands - misleading UX (the model never ran).
      this.requestSelfInterruptForAuth();
      return;
    }
    this.enqueue({ kind: "system_text", text });
  }

  // One codex-sourced event that is not part of a repeating stream: an
  // auth-shaped one is preceded (error, failed turn) or replaced (text) by
  // auth_needed. Text Isomux wrote itself uses plain enqueue.
  private enqueueSignalled(ev: NormalizedEvent): void {
    for (const out of authSignal(ev, detectCodexAuthError)) this.enqueue(out);
  }

  // A turn that ends with no reset time still shows Codex's limit error.
  private flushHeldLimitEvents(): void {
    const held = this.heldLimitEvents;
    this.heldLimitEvents = [];
    for (const ev of held) this.enqueue(ev);
  }

  // Fire-and-forget turn/interrupt when an auth signal latches. Best-effort:
  // if activeTurnId hasn't been observed yet (turn/started notification
  // hasn't arrived) or codex doesn't honor the interrupt, we fall back to
  // the natural ~12s retry-exhaustion timer.
  private requestSelfInterruptForAuth(): void {
    if (this.selfInterruptedForAuth) return;
    if (!this.threadId || !this.activeTurnId) return;
    this.selfInterruptedForAuth = true;
    this.client
      .request("turn/interrupt", {
        threadId: this.threadId,
        turnId: this.activeTurnId,
      })
      .catch(() => {});
  }

  private wake(): void {
    if (this.resolveWake) {
      const r = this.resolveWake;
      this.resolveWake = null;
      r();
    }
  }

  private markEnded(): void {
    this.ended = true;
    this.wake();
  }

  // Ends the turn: one turn_completed for codex's turn/completed and for the
  // turn watchdogs alike. `noAnswer` is the no-answer watchdog's line.
  private settleTurn(
    rawStatus: "completed" | "interrupted" | "failed",
    turnError: TurnErrorLike | null | undefined,
    fallbackError?: string,
    noAnswer?: LogMessage,
  ): void {
    const rawError = turnError?.message ?? undefined;
    const capacityError = this.capacityErrorThisAttempt;
    const wasSelfInterruptForAuth = this.selfInterruptedForAuth;
    // Isomux interrupted the turn and codex ended it as interrupted, so codex
    // tells the model the user did. A watchdog's end is synthesized; codex
    // gets the interrupt all the same.
    const backendStopped =
      this.watchdogInterruptSent ||
      (wasSelfInterruptForAuth && rawStatus === "interrupted");
    this.watchdogInterruptSent = false;
    this.terminalErrorThisAttempt = null;
    // hook/completed comes before turn/completed: no card claims these now.
    this.flushHeldRefusalRecords();
    // The turn ends in any state, even before turn/start returned.
    this.endTurn();
    this.lateToolResultNoticeArmed = true;
    // "Model not supported" safety net. The spawn / edit dialog now
    // fetches model/list per-auth, so this branch should be rare -
    // most commonly it'll fire when the user's auth tier changed since
    // the agent was created. Re-opening settings reloads the list.
    if (
      rawError &&
      /model.*not supported|not supported.*model/i.test(rawError)
    ) {
      this.enqueue({
        kind: "system_text",
        text: "This Codex model isn't available on your current login. Open the agent's settings to refresh the model list and pick one that is.",
      });
    }
    // If we self-interrupted to short-circuit a doomed-by-auth turn,
    // remap status="interrupted" → "failed" so the member sees a clear
    // failure (not a misleading "interrupted" - which the UI treats as
    // a user-initiated stop). Substitute the error to the same auth
    // summary used for the stderr-driven path; the codex-emitted error
    // on a client-interrupt is usually empty or unhelpful.
    const status = wasSelfInterruptForAuth ? "failed" : rawStatus;
    // The turn failed on the sign-in failure this turn already signalled
    // (auth_needed): it ends with no error, and the sign-in card explains
    // it. A turn that ends on some other error keeps it.
    const turnLevelAuthShaped = !!rawError && detectCodexAuthError(rawError);
    const causedByAuth =
      this.authSignalEmittedThisTurn &&
      (wasSelfInterruptForAuth || turnLevelAuthShaped);
    const refusal = causedByAuth
      ? null
      : (this.refusalThisAttempt ??
        codexProviderRefusal(turnError, this.modelProvider));
    this.refusalThisAttempt = null;
    // Any other error text can quote the provider: bounded and redacted.
    const error = causedByAuth
      ? undefined
      : (refusal ?? providerText(rawError) ?? fallbackError);
    // Close the per-turn auth-coalescing gate now that the turn has
    // settled. Next user send opens it again in send().
    this.authSignalsAllowedThisTurn = false;
    this.authSignalEmittedThisTurn = false;
    this.selfInterruptedForAuth = false;
    // An auth-shaped turn error with no signal earlier in the turn gets its
    // auth_needed now, ahead of the turn's end.
    const signalled = authSignal(
      {
        kind: "turn_completed",
        status,
        error: noAnswer ?? capacityError ?? error,
        ...(noAnswer ? { providerNoAnswer: true as const } : {}),
        ...(backendStopped ? { backendStopped: true as const } : {}),
        ...(capacityError && !noAnswer
          ? { causedByProviderCapacity: true }
          : {}),
        ...(refusal !== null && !capacityError && !noAnswer
          ? { providerRefusal: true }
          : {}),
      },
      detectCodexAuthError,
    );
    const turnCompleted = signalled.pop()!;
    for (const ev of signalled) this.enqueue(ev);
    const usageLimited =
      this.usageLimitThisTurn ||
      CODEX_USAGE_LIMIT_KINDS.has(turnError?.codexErrorInfo);
    this.usageLimitThisTurn = false;
    if (usageLimited) this.endUsageLimitedTurn(turnCompleted);
    else {
      this.flushHeldLimitEvents();
      this.enqueue(turnCompleted);
    }
    this.clearCapacityRetry();
  }

  private handleNotification(n: JsonRpcNotification): void {
    const params = n.params as Record<string, unknown> | null | undefined;
    // Codex settled a server request itself (for example when its turn
    // ended). An approval we still hold was not answered by the member, so
    // withdraw it. Request ids are unique per connection, so this runs before
    // the thread filter. approve() deletes its entry first, so a member answer
    // never comes back here.
    if (n.method === "serverRequest/resolved") {
      this.approvals.withdraw(String(params?.requestId));
      return;
    }
    // Per-thread filter: every notification carrying a threadId must match
    // ours. Sub-agent / review-mode child threads have their own ids.
    const eventThreadId = params?.threadId;
    if (
      eventThreadId !== undefined &&
      this.threadId &&
      eventThreadId !== this.threadId
    ) {
      // Carve-out: a KNOWN child thread's started and completed items
      // surface as subagent tool activity. Everything else from foreign
      // threads - turn lifecycle, token usage, deltas - stays dropped, so
      // parent turn bookkeeping is untouched.
      // A known child's Isomux hook run: its refused calls get cards too.
      if (n.method === "hook/completed") {
        const origin = this.items.child(eventThreadId as string);
        if (origin) this.handleHookCompleted(params, origin);
      }
      if (n.method === "item/started" || n.method === "item/completed") {
        const origin = this.items.child(eventThreadId as string);
        if (origin && params?.item) {
          if (n.method === "item/started") {
            this.noteCallStarted(eventThreadId as string, params.item);
            this.items.translateStartedItem(params.item, origin);
          } else this.items.translateCompletedItem(params.item, origin);
        }
      }
      // A known child counts as background work while it is active.
      if (
        (n.method === "thread/status/changed" ||
          n.method === "thread/closed") &&
        this.items.child(eventThreadId as string)
      ) {
        const status = params?.status as { type?: string } | undefined;
        this.background.childRunning(
          eventThreadId as string,
          n.method === "thread/status/changed" && status?.type === "active",
        );
      }
      return;
    }
    // Traffic on our thread keeps a turn alive after a terminal error;
    // threadless pushes (account rate limits) say nothing about it.
    if (
      this.cancelTurnWatchdog &&
      this.threadId &&
      eventThreadId === this.threadId
    )
      this.armTurnWatchdog();
    // Any traffic on our thread is an answer: the no-answer window restarts.
    if (
      this.cancelSilenceWatchdog &&
      this.threadId &&
      eventThreadId === this.threadId
    )
      this.armSilenceWatchdog();

    switch (n.method) {
      case "turn/started": {
        const turn = params?.turn as { id?: string } | undefined;
        if (turn?.id) this.contextMeter.ownTurnStarted(turn.id);
        // A late start of the turn the watchdog ended names that turn.
        if (this.abandonedTurn?.id === null && this.turn.kind === "idle") {
          if (turn?.id) this.abandonedTurn = { id: turn.id };
          break;
        }
        if (turn?.id) this.activeTurnId = turn.id;
        break;
      }
      case "turn/completed": {
        const turn = params?.turn as
          | { id?: string; status?: string; error?: TurnErrorLike | null }
          | undefined;
        const abandoned = this.abandonedTurn;
        if (
          abandoned &&
          (abandoned.id === null
            ? !this.owesTurnEnd()
            : turn?.id === abandoned.id)
        ) {
          this.abandonedTurn = null;
          break;
        }
        this.clearTurnWatchdog();
        // A steer the turn did not record was dropped with it; the
        // orchestrator delivers it again (agent-manager drainBoundaryClaim).
        this.pendingSteerIds.clear();
        const rawStatus = mapTurnStatus(turn?.status);
        const capacityError = this.capacityErrorThisAttempt;
        // Codex can deliver completed items after turn/completed. This gate
        // prevents an item the chat already shows (a completed item or a
        // card shown at start) from being replayed. A late item can
        // still arrive after we schedule the empty-input continuation; that
        // continuation resumes from persisted history and does not repeat the
        // original user prompt.
        const canRetryCapacity =
          rawStatus === "failed" &&
          capacityError !== null &&
          this.shownItemsThisAttempt === 0 &&
          this.capacityRetryCount < CODEX_CAPACITY_RETRY_DELAYS_MS.length;
        this.activeTurnId = null;
        if (canRetryCapacity) {
          const delayMs =
            CODEX_CAPACITY_RETRY_DELAYS_MS[this.capacityRetryCount];
          this.capacityRetryCount += 1;
          this.retryCapacityTurn(delayMs);
          break;
        }
        this.settleTurn(rawStatus, turn?.error);
        void this.background.refreshBackgroundTerminals();
        break;
      }

      case "thread/tokenUsage/updated":
        // Typed against the generated v2 schema so tsc catches future wire
        // drift - this handler was previously broken by exactly that kind of
        // schema mismatch (was reading `params.usage`, never existed in v2).
        this.contextMeter.update(
          params as ThreadTokenUsageUpdatedNotification | null | undefined,
        );
        break;

      // ThreadStartedNotification is { thread } with NO top-level threadId,
      // so it reaches this switch even when it announces a child thread. A
      // thread whose parentThreadId is ours is a subagent (or review-mode)
      // thread: register it so its tool items surface with a subagent
      // origin. Our own thread (parentThreadId null) falls through.
      case "thread/started": {
        const thread = params?.thread as
          | {
              id?: string;
              parentThreadId?: string | null;
              agentNickname?: string | null;
              agentRole?: string | null;
              preview?: string;
            }
          | null
          | undefined;
        if (
          thread?.id &&
          thread.parentThreadId &&
          thread.parentThreadId === this.threadId
        )
          this.items.addChild({ ...thread, id: thread.id });
        break;
      }

      case "item/started": {
        // The record of a steer, or the card of a tool call that now runs.
        // Everything else waits for item/completed.
        const item = params?.item;
        if (this.threadId) this.noteCallStarted(this.threadId, item);
        this.noteSteerRecorded(item);
        this.noteSilenceHoldingItem(item, true);
        if (
          item &&
          this.items.translateStartedItem(item) &&
          this.turn.kind !== "idle"
        )
          this.shownItemsThisAttempt += 1;
        break;
      }
      case "item/completed": {
        const item = params?.item;
        if (item) {
          this.noteSteerRecorded(item);
          this.noteSilenceHoldingItem(item, false);
          if (this.turn.kind !== "idle") this.shownItemsThisAttempt += 1;
          this.items.translateCompletedItem(item);
          if (
            this.turn.kind === "idle" &&
            this.lateToolResultNoticeArmed &&
            isToolActivityItem(item) &&
            !this.lateToolResultNoticeEmitted
          ) {
            this.lateToolResultNoticeEmitted = true;
            this.enqueue({
              kind: "system_text",
              text: LATE_TOOL_RESULT_NOTICE,
            });
          }
        }
        break;
      }
      // Streaming deltas (item/agentMessage/delta, item/reasoning/textDelta,
      // item/reasoning/summaryTextDelta) are intentionally ignored. Codex
      // emits them at sub-word granularity (one entry per token), and
      // Isomux's log-view treats each text entry as its own row - surfacing
      // every delta produces a wall of one-word lines followed by the same
      // text repeated whole on item/completed. Single-entry-per-message
      // matches Claude's behavior and is much more readable. Streaming UX
      // could be reintroduced later via an in-place "append to last text
      // entry" mechanism, but that's a UI-level change, not a wire change.
      case "item/agentMessage/delta":
      case "item/reasoning/textDelta":
      case "item/reasoning/summaryTextDelta":
        break;

      // Account-scoped, so it carries no threadId and the per-thread filter
      // above lets it through. Codex pushes these as SPARSE rolling updates:
      // a field that arrives null means "unknown right now", not "cleared",
      // hence mergeRateLimits rather than an assignment.
      case "account/rateLimits/updated": {
        const notif = params as
          AccountRateLimitsUpdatedNotification | null | undefined;
        if (notif?.rateLimits)
          this.rateLimits.mergeRateLimits(notif.rateLimits);
        break;
      }

      case "thread/compacted": {
        // ContextCompactedNotification is { threadId, turnId } - no `summary`
        // on the wire, so the old params.summary read was always undefined.
        // Emit the bare marker (matches the contextCompaction item path in
        // CodexItems.translateCompletedItem).
        this.enqueue({ kind: "compacted" });
        break;
      }

      case "error": {
        // ErrorNotification carries the text at params.error.message (TurnError),
        // not params.message; the old read was always undefined and silently
        // swallowed real errors. A retryable stream error does not end the
        // turn: keep it visible as a plain system entry, without rejecting the
        // orchestrator's pending turn or involving the auth-error funnel.
        const notification = params as ErrorNotification | null | undefined;
        const message = notification?.error.message;
        if (
          notification &&
          notification.willRetry !== true &&
          this.turn.kind !== "idle"
        ) {
          this.terminalErrorThisAttempt = notification.error;
          this.armTurnWatchdog();
        }
        // A usage limit ends the turn; turn/completed follows and reports
        // the reset time (endUsageLimitedTurn).
        if (
          notification?.willRetry === false &&
          CODEX_USAGE_LIMIT_KINDS.has(notification.error.codexErrorInfo)
        )
          this.usageLimitThisTurn = true;
        if (
          message &&
          notification.willRetry === false &&
          CODEX_CAPACITY_KINDS.has(notification.error.codexErrorInfo)
        ) {
          this.capacityErrorThisAttempt = message;
          break;
        }
        // A refusal waits for the failed turn/completed that repeats it, so
        // the member reads it once.
        if (notification?.willRetry !== true) {
          const refusal = codexProviderRefusal(
            notification?.error,
            this.modelProvider,
          );
          if (refusal !== null) {
            this.refusalThisAttempt = refusal;
            break;
          }
        }
        // The text can quote the provider, so it is bounded and redacted.
        const shown = providerText(message);
        if (shown !== null) {
          // A retrying error repeats like stderr, so it takes the per-turn
          // auth gate; a terminal one is a single event.
          if (notification?.willRetry === true)
            this.enqueueAuthAwareSystemText(inertMarkdown(shown));
          else if (
            CODEX_USAGE_LIMIT_KINDS.has(notification?.error.codexErrorInfo)
          )
            this.heldLimitEvents.push(
              ...authSignal(
                { kind: "error", message: shown },
                detectCodexAuthError,
              ),
            );
          else this.enqueueSignalled({ kind: "error", message: shown });
        }
        break;
      }
      case "hook/completed":
        this.handleHookCompleted(params);
        break;
      // Warning/GuardianWarningNotification carry a ready `message`. Route it
      // through the auth-aware funnel: an auth-shaped warning IS the one allowed
      // auth signal for the turn (the coalescing/self-interrupt is intended).
      case "warning":
      case "guardianWarning": {
        const text = params?.message as string | undefined;
        if (text) this.enqueueAuthAwareSystemText(`[${n.method}] ${text}`);
        break;
      }
      // ModelReroutedNotification has NO `message` (the old read silently
      // dropped it, 5acf4941); build the notice from { fromModel, toModel,
      // reason }. PLAIN enqueue, not the auth-aware funnel - a safety reroute is
      // not an auth signal and must not coalesce with or trip the auth interrupt.
      case "model/rerouted": {
        const from = params?.fromModel as string | undefined;
        const to = params?.toModel as string | undefined;
        const reason = params?.reason as string | undefined;
        if (from && to) {
          const why = reason ? ` (${reason})` : "";
          this.enqueue({
            kind: "system_text",
            text: `[${n.method}] model rerouted from ${from} to ${to}${why}`,
          });
        }
        break;
      }
      // Deprecation/ConfigWarningNotification carry { summary, details? }, NOT
      // `message` - also silently dropped before (same bug class as
      // model/rerouted; an unfiled extension of 5acf4941). PLAIN enqueue, not
      // the auth-aware funnel: a configWarning text can legitimately contain an
      // auth-shaped token (a malformed `openai_api_key` config key, a 401/403),
      // which the funnel would drop or latch as the turn's auth interrupt.
      case "deprecationNotice":
      case "configWarning": {
        const summary = params?.summary as string | undefined;
        const details = params?.details as string | undefined;
        if (summary) {
          const extra = details ? ` (${details})` : "";
          this.enqueue({
            kind: "system_text",
            text: `[${n.method}] ${summary}${extra}`,
          });
        }
        break;
      }

      case "item/plan/delta": {
        // Deltas arrive at token granularity; the completed plan item below is
        // the durable card we want in the log.
        break;
      }

      // Everything else (hook/*, fuzzy*, mcpServer/*, thread/realtime/*,
      // account/*, app/*, fs/*, process/*, windows*, externalAgentConfig/*,
      // remoteControl/*, thread/goal/*, rawResponseItem/*, item/auto-
      // ApprovalReview/*, item/commandExecution/outputDelta, etc.): ignored
      // at v1. The "item/...outputDelta" streams could feed richer UI later.
      default:
        break;
    }
  }

  // A hook/completed: only the Isomux hook's own run counts (the identity
  // of its hooks.json entry). A run Codex blocked whose warning entry is the
  // hook's report (safety-hook.ts) is a refused call, which Codex shows as no
  // item: the call, its refused card and its result (task fcfffe51). Any
  // other warning or error entry, or a failed run, is a fault of the check.
  private handleHookCompleted(
    params: Record<string, unknown> | null | undefined,
    subagent?: SubagentOrigin,
  ): void {
    const run = params?.run as
      | {
          sourcePath?: unknown;
          displayOrder?: unknown;
          status?: unknown;
          entries?: unknown;
        }
      | undefined;
    const identity = this.safetyHookIdentity;
    const isIsomuxRun =
      !!identity &&
      run?.sourcePath === identity.sourcePath &&
      Number(run?.displayOrder) === identity.displayOrder;
    if (!isIsomuxRun) return;
    const entries = Array.isArray(run?.entries)
      ? (run.entries as Array<{ kind?: unknown; text?: unknown }>)
      : [];
    const blocked = run?.status === "blocked";
    let refusal: CodexRefusal | null = null;
    let fault = run?.status === "failed";
    for (const entry of entries) {
      if (entry.kind === "error") fault = true;
      if (entry.kind !== "warning") continue;
      const parsed: CodexRefusal | null =
        blocked && typeof entry.text === "string" && !refusal
          ? parseCodexRefusal(entry.text)
          : null;
      if (parsed) refusal = parsed;
      else fault = true;
    }
    if (fault) {
      this.enqueue({ kind: "system_text", text: SAFETY_WARNING });
      return;
    }
    if (refusal)
      this.items.showRefusal(
        refusal,
        entries,
        subagent,
        this.stopsRepeat(params, refusal),
      );
  }

  // A call of this thread started: its refusals count again.
  private noteCallStarted(threadId: string, item: unknown): void {
    const type = (item as { type?: unknown } | null)?.type;
    if (typeof type === "string" && TOOL_CALL_ITEMS.has(type))
      this.repeatRefusals.passed(threadId);
  }

  // Counts a refusal of the thread in params. At the limit, interrupts that
  // thread's turn (errors dropped) and returns true when it could send the
  // interrupt. Never throws.
  private stopsRepeat(
    params: Record<string, unknown> | null | undefined,
    refusal: CodexRefusal,
  ): boolean {
    try {
      const threadId =
        typeof params?.threadId === "string" ? params.threadId : this.threadId;
      if (!threadId) return false;
      const stop = this.repeatRefusals.refused(
        threadId,
        repeatRefusalKey(refusal.toolName, refusal.toolInput),
      );
      const turnId = params?.turnId;
      // No turn to interrupt: nothing stops, and the card says nothing.
      if (!stop || typeof turnId !== "string" || !turnId) return false;
      this.client
        .request("turn/interrupt", { threadId, turnId })
        .catch(() => undefined);
      return true;
    } catch {
      return false;
    }
  }

  private async handleServerRequest(req: JsonRpcRequest): Promise<unknown> {
    const params = req.params as Record<string, unknown> | null | undefined;
    // Per-thread filter on server requests that target a thread.
    if (
      params?.threadId !== undefined &&
      this.threadId &&
      params.threadId !== this.threadId
    ) {
      return PASS;
    }

    switch (req.method) {
      // item/permissions/requestApproval has a richer response shape
      // (GrantedPermissionProfile + scope + strictAutoReview) that doesn't
      // map cleanly to our 3-option /resolve UX - auto-decline at v1.
      case "applyPatchApproval":
      case "execCommandApproval":
      case "item/commandExecution/requestApproval":
      case "item/fileChange/requestApproval":
        return this.approvals.request(req, params);

      case "item/permissions/requestApproval":
        this.enqueue({
          kind: "system_text",
          text: `Auto-declined permissions request from codex (v1 doesn't expose permission-profile changes - use the spawn dialog to pick a different sandbox/approval policy).`,
        });
        throw new Error(
          "Permissions profile changes are not supported in Isomux v1.",
        );

      case "item/tool/requestUserInput": {
        // Isomux has no question card, so the model must ask in the chat,
        // as a Claude agent does with AskUserQuestion off. A JSON-RPC error
        // cannot say that: Codex's app-server (bespoke_event_handling.rs)
        // replaces any client error with empty answers, and core
        // (tools/handlers/request_user_input.rs) sends the model only the
        // answers. So every question gets the instruction as a free-form
        // answer (Codex sets isOther on every question). Never an option
        // label: the model would read it as the member's choice.
        const questions = Array.isArray(params?.questions)
          ? (params.questions as unknown[])
          : [];
        const answers: ToolRequestUserInputResponse["answers"] = {};
        for (const q of questions) {
          const id = (q as { id?: unknown } | null)?.id;
          if (typeof id === "string") {
            answers[id] = { answers: [REQUEST_USER_INPUT_ANSWER] };
          }
        }
        return { answers } satisfies ToolRequestUserInputResponse;
      }

      case "mcpServer/elicitation/request":
        // Confirmed against the schema: { action: "accept" | "decline" | "cancel" }.
        this.enqueue({
          kind: "system_text",
          text: `Auto-declined MCP elicitation request (v1 doesn't surface MCP elicitation UX).`,
        });
        return { action: "decline" };

      case "item/tool/call":
        // DynamicToolCallResponse shape is { contentItems, success }, no
        // canceled field. We could synthesize a "tool not implemented"
        // failure response, but a JSON-RPC error is clearer for v1: the
        // agent sees the tool call failed at the protocol level rather than
        // as an opaque "tool returned this" reply.
        this.enqueue({
          kind: "system_text",
          text: `Auto-declined dynamic tool call from codex (v1 doesn't expose dynamic tools).`,
        });
        throw new Error(
          "Isomux v1 does not implement item/tool/call (dynamic tools).",
        );

      case "account/chatgptAuthTokens/refresh":
        // We don't have a token store; respond with an error so codex falls
        // back to user-facing login flow.
        // auth_needed brings the sign-in walkthrough, so the error states
        // the problem only. Isomux wrote this text, so it signals directly
        // rather than through authSignal.
        this.enqueue({ kind: "auth_needed" });
        this.enqueue({
          kind: "error",
          message: msg("systemEntries.codexTokenRefresh"),
        });
        throw new Error(
          `No token store: ${renderLogText(translatorFor("en"), loginInstructions())}`,
        );

      // Untested at v1: attestation/generate (codex requests an attestation
      // token for upstream OpenAI calls). Falls to method-not-found via PASS
      // below. If codex hard-fails on missing attestation in some flows,
      // wire a real handler here. Subprocess-death synthesis covers the
      // worst-case (hung turn) regardless.
      default:
        // Unknown server request - let the client respond method-not-found.
        return PASS;
    }
  }

  private handleStderr(chunk: string): void {
    // Codex stderr is opaque process output. Route to the agent log as
    // system_text so the member has visibility. Codex's rust tracing colors
    // its log lines, so strip ANSI CSI sequences - the escapes would be
    // persisted verbatim and reach the chat as literal bytes (task
    // ebe1bc1e). Then trim trailing newlines and skip pure whitespace.
    const text = filterMissingToolOutputRepeats(
      // eslint-disable-next-line no-control-regex -- ESC is the point here
      chunk.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").trimEnd(),
      this.missingToolOutputNotices,
    );
    // A chunk is one pipe read and can carry several lines, so drop the
    // benign ones line by line and keep the rest.
    const lines = text
      .split("\n")
      .filter((line) => !BENIGN_STDERR_LINES.some((re) => re.test(line)));
    const kept = tracingRecords(lines)
      .filter((record) => !this.holdRefusalRecord(record))
      .join("\n");
    if (!kept.trim()) return;
    // Route through the auth-aware gate so codex's websocket retry burst
    // produces at most one user-visible signal per turn (Claude-SDK parity).
    this.enqueueAuthAwareSystemText(`[codex stderr] ${kept}`);
  }

  // True when a hook-blocked record leaves the chunk: a card claimed it, or
  // it waits for one until the turn end. With no turn in flight, an
  // unclaimed record goes out at once.
  private holdRefusalRecord(record: string): boolean {
    if (!record.includes(HOOK_BLOCKED_RECORD)) return false;
    const claimed = this.claimedRefusalReasons.findIndex((reason) =>
      record.includes(reason),
    );
    if (claimed >= 0) {
      this.claimedRefusalReasons.splice(claimed, 1);
      return true;
    }
    if (!this.owesTurnEnd()) return false;
    this.heldRefusalRecords.push(record);
    return true;
  }

  // A refused card claims one record with its reason: a held one, else the
  // next that comes. A reason with no text but periods claims none.
  private claimRefusalRecord(hookReason: string): void {
    const reason = hookReason.replace(/\.+$/, "");
    if (!reason) return;
    const held = this.heldRefusalRecords.findIndex((record) =>
      record.includes(reason),
    );
    if (held >= 0) {
      this.heldRefusalRecords.splice(held, 1);
      return;
    }
    this.claimedRefusalReasons.push(reason);
    if (this.claimedRefusalReasons.length > MAX_CLAIMED_REFUSAL_REASONS) {
      this.claimedRefusalReasons.shift();
    }
  }

  // Records no card claimed go out as any other stderr.
  private flushHeldRefusalRecords(): void {
    const held = this.heldRefusalRecords;
    this.heldRefusalRecords = [];
    for (const record of held) {
      this.enqueueAuthAwareSystemText(`[codex stderr] ${record}`);
    }
  }

  private handleSubprocessExit(
    code: number | null,
    signal: NodeJS.Signals | null,
  ): void {
    if (this.closed || this.ended) return;
    this.flushHeldLimitEvents();
    this.flushHeldRefusalRecords();
    this.claimedRefusalReasons = [];
    if (
      this.finishCapacityBackoff(
        "failed",
        `codex subprocess exited${code != null ? ` (code ${code})` : ""}${signal ? ` (signal ${signal})` : ""} during provider-capacity backoff`,
        { engineDied: true },
      )
    ) {
      this.markEnded();
      return;
    }
    // The per-turn auth-coalescing gate must close on subprocess death so an
    // unlikely-but-possible later stderr (e.g. drained late) doesn't sneak
    // through with a stale-open gate.
    this.clearTurnWatchdog();
    this.authSignalsAllowedThisTurn = false;
    this.authSignalEmittedThisTurn = false;
    this.selfInterruptedForAuth = false;
    this.watchdogInterruptSent = false;
    // If a turn was in flight when codex died, synthesize a failed
    // turn_completed so the orchestrator's pendingTurn unblocks.
    if (this.endTurn()) {
      // A refusal latched before the exit is still the reason the turn failed.
      const refusal = this.refusalThisAttempt;
      this.refusalThisAttempt = null;
      this.enqueue(
        refusal !== null
          ? {
              kind: "turn_completed",
              status: "failed",
              error: refusal,
              providerRefusal: true,
              engineDied: true,
            }
          : {
              kind: "turn_completed",
              status: "failed",
              error: `codex subprocess exited${code != null ? ` (code ${code})` : ""}${signal ? ` (signal ${signal})` : ""} mid-turn`,
              engineDied: true,
            },
      );
    } else {
      this.enqueue({
        kind: "system_text",
        text: `Codex subprocess exited${code != null ? ` (code ${code})` : ""}${signal ? ` (signal ${signal})` : ""}.`,
      });
    }
    this.markEnded();
  }
}

function mapTurnStatus(
  status: string | undefined,
): "completed" | "interrupted" | "failed" {
  switch (status) {
    case "completed":
      return "completed";
    case "interrupted":
      return "interrupted";
    case "failed":
      return "failed";
    default:
      return "failed";
  }
}
