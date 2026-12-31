// Test-only Backend implementation.
//
// Scripts NormalizedEvents deterministically so the T1 test tier can drive
// AgentManager / CronjobManager without any real LLM call or subprocess. It is
// injected through the managers' backend resolver (deps.resolveBackend), so the
// production getBackend dispatch is never reached under test.
//
// Design notes (mirrors the real BackendSession lifecycle in
// server/backends/claude.ts so it exercises the same orchestrator paths):
//   - stream() yields from an internal buffer and parks on a wake promise when
//     empty; endStream()/close() unblock a parked generator.
//   - push()/pushAll() are the test-facing scripting surface. Pushes after
//     close() or endStream() are ignored (the real stream is terminated too).
//   - close() and abort() are idempotent.
//
// Not imported by any production path.

import type {
  Backend,
  BackendCapabilities,
  BackendSession,
  CreateSessionOptions,
  NormalizedEvent,
  NormalizedMessage,
  ApprovalDecision,
  AttachmentSpec,
  ContextUsage,
  ModelOption,
  PermissionModeOption,
  BackendModel,
  ListModelsOptions,
  LoginInstructions,
  OneShotOptions,
  ForkSessionBeforeMessageResult,
  SubscriptionUsageResult,
  StoredSessionState,
  SessionAccessOptions,
  SendReceipt,
  SharedServer,
  TokenUsage,
} from "../backends/types.ts";
import { DEFAULT_AGENT_CAPABILITIES } from "../../shared/types.ts";

// The time stamps the office puts in what an engine gets (server/sent-time.ts).
// `text` of a send, a steer and a tool-boundary delivery leaves them out, so a
// test about something else compares what it wrote; `raw` is what the engine
// got. The pattern is this file's own: a fault in the server's strip shows.
const SENT_STAMP_RE =
  /\[\d{4}-\d\d-\d\d \d\d:\d\d (?:[A-Z]{2,5}|GMT[+-][\d:]+)\] /g;
export const sentStampsIn = (raw: string): string[] =>
  raw.match(SENT_STAMP_RE) ?? [];
const withoutSentStamps = (raw: string): string =>
  raw.replace(SENT_STAMP_RE, "");

export interface FakeSentMessage {
  text: string;
  // With the time stamps (sentStampsIn).
  raw: string;
  attachments?: AttachmentSpec[];
}

export interface FakeSessionConfig {
  // When true (default), createSession/resumeSession enqueues a system_init
  // immediately, mirroring the real contract where the backend-assigned id is
  // surfaced via the first system_init event (see backends/types.ts).
  autoSystemInit?: boolean;
  // slashCommands carried on the auto system_init (default []).
  slashCommands?: string[];
  // canAbortInPlace() return value (default false, matching Claude).
  abortInPlace?: boolean;
  // getContextUsage() return value (default null, matching Codex v1). The
  // function form is called per invocation and lets a test control resolution
  // timing/values (context-fullness commit-protocol races and ordering).
  contextUsage?: ContextUsage | null | (() => Promise<ContextUsage | null>);
  // getSubscriptionUsage() return value. Default "unknown" (nothing learned),
  // which is the Codex-before-any-rate-limit-data shape and leaves the pill
  // untouched. Function form for tests that need per-call control over the
  // value or its resolution timing.
  subscriptionUsage?:
    | SubscriptionUsageResult
    | ((options?: {
        forceRefresh?: boolean;
      }) => Promise<SubscriptionUsageResult>);
  // Optional auto-responder invoked on each send() - lets a test script a
  // reply turn without reaching into the session mid-flight. `text` has no
  // time stamps; session.sent has the raw text.
  onSend?: (
    text: string,
    attachments: AttachmentSpec[] | undefined,
    session: FakeSession,
  ) => void;
  // When true, send() parks on a test-controlled promise instead of resolving
  // immediately - settle it with releaseSends()/failSends(). Models a backend
  // whose send RPC is in flight (queue-reliability tests hold a turn in the
  // send window and inject send failures).
  manualSend?: boolean;
  // When set, setPlanMode() rejects with it.
  planModeError?: Error;
  // When true, the session implements BackendSession.steer() (a push session,
  // like Codex). Each call lands in steerCalls; it stays pending until the
  // test resolves it, unless steerAnswer auto-resolves it.
  steerPush?: boolean;
  steerAnswer?: boolean;
  // When true, close() marks the session closed (pushes ignored, closed
  // observable) but does NOT end the stream - a parked stream() stays parked
  // until the test calls endStream() explicitly. Models a wedged subprocess
  // whose stream never terminates after close (the bounded-drain scenarios);
  // releasable so swap-race tests can unblock the drain mid-test.
  hangOnClose?: boolean;
  // When true, the process lives on after the stream ended: processEnded()
  // stays open until the test calls endProcess(). Default: the process ends
  // with its stream (so with hangOnClose, at endStream()).
  processOutlivesStream?: boolean;
  // When set, the session implements BackendSession.reloadSkills() (like
  // Codex): each call counts in reloadSkillsCount and runs this hook first.
  onReloadSkills?: (session: FakeSession) => void;
  // When true, the session implements BackendSession.startEarly() (like
  // OpenCode): each call counts in startEarlyCount.
  startsEarly?: boolean;
  // When true, send() returns a receipt with a fresh input id (unique across
  // every session of the process), like a backend that names the inputs it
  // takes. The ids land in receipts, in send order.
  inputIds?: boolean;
  // Declares BackendSession.sendStep and serverWait: the test sets `step` and
  // `serverWaitState` of the session.
  reportsSend?: boolean;
  // When set, the session implements BackendSession.settleInputs with it:
  // the test plays the engine's answer. Each call lands in settleCalls.
  settleInputs?: (
    inputIds: string[],
    session: FakeSession,
  ) => Promise<Set<string> | null>;
}

let fakeInputCounter = 0;

// A scriptable BackendSession. Construct via FakeBackend.createSession /
// resumeSession; drive it from a test with push()/pushAll()/completeTurn().
export class FakeSession implements BackendSession {
  readonly opts: CreateSessionOptions;
  readonly sessionId: string;
  readonly isResume: boolean;
  readonly sent: FakeSentMessage[] = [];
  readonly approvals: { approvalId: string; decision: ApprovalDecision }[] = [];
  // Every setPlanMode() call, in order.
  readonly planModeCalls: boolean[] = [];
  abortCount = 0;
  closed = false;
  // Every steer() call, in order (steerPush sessions only). resolve() answers
  // the call: true = the engine accepted it for the active turn.
  readonly steerCalls: {
    text: string;
    raw: string;
    steerId: string;
    resolve: (ok: boolean) => void;
  }[] = [];
  // Present only when FakeSessionConfig.steerPush is set: the orchestrator
  // tells push sessions apart by this method.
  steer?: (text: string, steerId: string) => Promise<boolean>;
  // Present only when FakeSessionConfig.onReloadSkills is set.
  reloadSkills?: () => Promise<void>;
  reloadSkillsCount = 0;
  // Present only when FakeSessionConfig.startsEarly is set.
  startEarly?: () => void;
  startEarlyCount = 0;
  // The receipt ids send() returned (inputIds sessions only), in order.
  readonly receipts: string[] = [];
  // Every settleInputs() call's ids, in order (settleInputs sessions only).
  readonly settleCalls: string[][] = [];
  // Present only when FakeSessionConfig.reportsSend is set.
  sendStep?: () => string | null;
  serverWait?: () => { waiting: boolean; waitedMs: number };
  step: string | null = null;
  serverWaitState = { waiting: false, waitedMs: 0 };
  // Present only when FakeSessionConfig.settleInputs is set.
  settleInputs?: (inputIds: string[]) => Promise<Set<string> | null>;

  private readonly inputIds: boolean;
  private buffer: NormalizedEvent[] = [];
  private resolveWake: (() => void) | null = null;
  private ended = false;
  private streamError: Error | null = null;
  private readonly abortInPlace: boolean;
  private readonly contextUsage: FakeSessionConfig["contextUsage"];
  private readonly subscriptionUsage: FakeSessionConfig["subscriptionUsage"];
  private readonly onSend?: FakeSessionConfig["onSend"];
  private readonly manualSend: boolean;
  private readonly hangOnClose: boolean;
  private readonly processOutlivesStream: boolean;
  // Whether the session's process runs, for the test to read.
  processRunning = true;
  private readonly processEnd = Promise.withResolvers<void>();
  private readonly planModeError?: Error;
  private sendWaiters: {
    resolve: (receipt?: SendReceipt) => void;
    reject: (err: unknown) => void;
  }[] = [];

  constructor(
    opts: CreateSessionOptions,
    sessionId: string,
    isResume: boolean,
    cfg: FakeSessionConfig = {},
  ) {
    this.opts = opts;
    this.sessionId = sessionId;
    this.isResume = isResume;
    this.abortInPlace = cfg.abortInPlace ?? false;
    this.contextUsage = cfg.contextUsage ?? null;
    this.subscriptionUsage = cfg.subscriptionUsage ?? { kind: "unknown" };
    this.onSend = cfg.onSend;
    this.manualSend = cfg.manualSend ?? false;
    this.hangOnClose = cfg.hangOnClose ?? false;
    this.processOutlivesStream = cfg.processOutlivesStream ?? false;
    this.planModeError = cfg.planModeError;
    this.inputIds = cfg.inputIds ?? false;
    if (cfg.reportsSend) {
      this.sendStep = () => this.step;
      this.serverWait = () => this.serverWaitState;
    }
    const settle = cfg.settleInputs;
    if (settle) {
      this.settleInputs = (inputIds) => {
        this.settleCalls.push([...inputIds]);
        return settle(inputIds, this);
      };
    }
    if (cfg.steerPush) {
      const answer = cfg.steerAnswer;
      this.steer = (raw, steerId) =>
        new Promise<boolean>((resolve) => {
          const text = withoutSentStamps(raw);
          this.steerCalls.push({ text, raw, steerId, resolve });
          if (answer !== undefined) resolve(answer);
        });
    }
    const onReloadSkills = cfg.onReloadSkills;
    if (onReloadSkills) {
      this.reloadSkills = async () => {
        onReloadSkills(this);
        this.reloadSkillsCount++;
      };
    }
    if (cfg.startsEarly) {
      this.startEarly = () => {
        this.startEarlyCount++;
      };
    }
    if (cfg.autoSystemInit ?? true) {
      this.push({
        kind: "system_init",
        sessionId,
        slashCommands: cfg.slashCommands ?? [],
      });
    }
  }

  // Enqueue one event. Ignored once the session is closed/ended (the real
  // stream is terminated at that point too).
  push(ev: NormalizedEvent): void {
    if (this.closed || this.ended) return;
    this.buffer.push(ev);
    this.wake();
  }

  pushAll(evs: NormalizedEvent[]): void {
    for (const ev of evs) this.push(ev);
  }

  // Convenience: optional assistant text followed by a turn_completed boundary.
  completeTurn(opts?: {
    text?: string;
    status?: "completed" | "interrupted" | "failed";
    usage?: TokenUsage;
    cost?: number;
    error?: string;
    causedByProviderCapacity?: boolean;
  }): void {
    if (opts?.text !== undefined) {
      this.push({ kind: "assistant_text", text: opts.text });
    }
    this.push({
      kind: "turn_completed",
      status: opts?.status ?? "completed",
      usage: opts?.usage,
      cost: opts?.cost,
      error: opts?.error,
      causedByProviderCapacity: opts?.causedByProviderCapacity,
    });
  }

  // Play the SDK's main-thread PostToolBatch hook: what the orchestrator's
  // callback hands the model at this tool boundary (null: nothing).
  toolBoundary(): string | null {
    const raw = this.toolBoundaryRaw();
    return raw === null ? null : withoutSentStamps(raw);
  }

  // The same with the time stamps.
  toolBoundaryRaw(): string | null {
    return this.opts.takeToolBoundaryMessage?.() ?? null;
  }

  // Terminate the event stream (idempotent). Unblocks a parked stream().
  endStream(): void {
    if (this.ended) return;
    this.ended = true;
    this.streamOver();
  }

  failStream(err: Error): void {
    if (this.ended) return;
    this.streamError = err;
    this.ended = true;
    this.streamOver();
  }

  // Settle all parked manualSend sends successfully (in call order), or with
  // `receipt` in place of their own.
  releaseSends(receipt?: SendReceipt): void {
    const waiters = this.sendWaiters;
    this.sendWaiters = [];
    for (const w of waiters) w.resolve(receipt);
  }

  // Settle all parked manualSend sends with a rejection (in call order).
  failSends(err: unknown): void {
    const waiters = this.sendWaiters;
    this.sendWaiters = [];
    for (const w of waiters) w.reject(err);
  }

  private wake(): void {
    if (this.resolveWake) {
      const r = this.resolveWake;
      this.resolveWake = null;
      r();
    }
  }

  async *stream(): AsyncGenerator<NormalizedEvent, void> {
    while (true) {
      while (this.buffer.length > 0) {
        yield this.buffer.shift()!;
      }
      if (this.ended) {
        if (this.streamError) throw this.streamError;
        return;
      }
      await new Promise<void>((resolve) => {
        this.resolveWake = resolve;
      });
    }
  }

  async send(
    raw: string,
    attachments?: AttachmentSpec[],
  ): Promise<SendReceipt | void> {
    const text = withoutSentStamps(raw);
    this.sent.push({ text, raw, attachments });
    const inputId = this.inputIds ? `fake-input-${++fakeInputCounter}` : null;
    if (inputId) this.receipts.push(inputId);
    this.onSend?.(text, attachments, this);
    if (this.manualSend) {
      const receipt = await new Promise<SendReceipt | undefined>(
        (resolve, reject) => {
          this.sendWaiters.push({ resolve, reject });
        },
      );
      if (receipt) return receipt;
    }
    if (inputId) return { inputId };
  }

  // Set by a test to make approve() reject, modelling a backend that will not
  // (or can no longer) accept a permission decision. The orchestrator has to
  // treat that as "the prompt is NOT resolved" rather than reporting success,
  // so the path needs to be reachable under test.
  approveError: Error | null = null;

  // Set by a test to act when approve() is called - as a real backend does
  // when an answer also closes other requests (OpenCode's reject closes every
  // open request of the session).
  onApprove: ((approvalId: string, decision: ApprovalDecision) => void) | null =
    null;

  setPlanMode(on: boolean): Promise<void> {
    this.planModeCalls.push(on);
    return this.planModeError
      ? Promise.reject(this.planModeError)
      : Promise.resolve();
  }

  approve(approvalId: string, decision: ApprovalDecision): Promise<void> {
    if (this.approveError) return Promise.reject(this.approveError);
    this.approvals.push({ approvalId, decision });
    this.onApprove?.(approvalId, decision);
    return Promise.resolve();
  }

  // Like ClaudeSession, a session that cannot abort in place rejects: the
  // caller checks canAbortInPlace() first.
  async abort(): Promise<void> {
    this.abortCount++;
    if (!this.abortInPlace) {
      throw new Error(
        "FakeSession.abort() is unsupported - check canAbortInPlace() first.",
      );
    }
  }

  canAbortInPlace(): boolean {
    return this.abortInPlace;
  }

  async getContextUsage(): Promise<ContextUsage | null> {
    const v = this.contextUsage;
    return typeof v === "function" ? v() : (v ?? null);
  }

  async getSubscriptionUsage(options?: {
    forceRefresh?: boolean;
  }): Promise<SubscriptionUsageResult> {
    const v = this.subscriptionUsage;
    if (typeof v === "function") return v(options);
    return v ?? { kind: "unknown" };
  }

  processEnded(): Promise<void> {
    return this.processEnd.promise;
  }

  // The process exits (processOutlivesStream sessions; else the end of the
  // stream calls it).
  endProcess(): void {
    this.processRunning = false;
    this.processEnd.resolve();
  }

  private streamOver(): void {
    this.wake();
    if (!this.processOutlivesStream) this.endProcess();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.hangOnClose) {
      // Wedged-subprocess model: the stream stays parked (pushes are ignored
      // via `closed`, but the generator never returns) until the test calls
      // endStream() explicitly.
      return;
    }
    this.endStream();
  }
}

// The shared server of a FakeBackend (Backend.sharedServer): the test writes
// what describe() says and answers each replace(). By default a replacement
// works at once, and the server is then new and unused.
export class FakeSharedServer implements SharedServer {
  state: ReturnType<SharedServer["describe"]> = {
    phase: "running",
    startedAt: 0,
    stale: false,
    waiters: 0,
    holds: 0,
    turns: [],
  };
  // Every replace() call, in order.
  readonly replaceCalls: { olderThan: number }[] = [];
  // In place of the default answer.
  onReplace?: (opts: {
    olderThan: number;
  }) => ReturnType<SharedServer["replace"]>;

  describe(): ReturnType<SharedServer["describe"]> {
    return this.state;
  }

  async replace(opts: {
    olderThan: number;
  }): ReturnType<SharedServer["replace"]> {
    this.replaceCalls.push(opts);
    if (this.onReplace) return this.onReplace(opts);
    if (this.state.startedAt > opts.olderThan) return "newer";
    if (this.state.turns.some((turn) => turn.progressing)) return "in_use";
    this.state = {
      ...this.state,
      startedAt: Date.now(),
      stale: false,
      waiters: 0,
      turns: [],
    };
    return "replaced";
  }
}

export interface FakeBackendConfig {
  // Declares Backend.sharedServer with this server for each side, or with one
  // for each (default: absent).
  sharedServer?: FakeSharedServer | NonNullable<Backend["sharedServer"]>;
  // Declares Backend.awaitCurrentServer with it (default: absent).
  awaitCurrentServer?: Backend["awaitCurrentServer"];
  capabilities?: BackendCapabilities;
  // Declare Backend.toolBoundaryDelivery. The session then carries the
  // orchestrator's callback in opts; toolBoundary() plays the SDK hook.
  toolBoundaryDelivery?: boolean;
  // Declare Backend.engineTurns (the engine starts turns of its own).
  engineTurns?: boolean;
  // Declare Backend.inTurnBackgroundEndGetsOwnTurn.
  inTurnBackgroundEndGetsOwnTurn?: boolean;
  // Declare Backend.planMode (a native plan mode the session can switch).
  planMode?: boolean;
  modelOptions?: ModelOption[];
  permissionModes?: PermissionModeOption[];
  models?: BackendModel[];
  // detectAuthError predicate (default: never an auth error).
  isAuthError?: (text: string) => boolean;
  // Declares Backend.isKnownSignedOut with this answer (default: absent).
  signedOut?: (env?: { [key: string]: string | undefined }) => boolean;
  loginInstructions?: Omit<LoginInstructions, "kind" | "cardEligible"> & {
    kind?: LoginInstructions["kind"];
    cardEligible?: boolean;
  };
  // Declares Backend.logoutCommand with this answer (default: absent).
  logoutCommand?:
    | string
    | ((env: { [key: string]: string | undefined } | undefined) => string);
  // oneShotPrompt response (default deterministic). Function form receives the
  // prompt + opts so topic-gen-style assertions can vary the reply.
  oneShot?:
    | string
    | ((prompt: string, opts: OneShotOptions) => string | Promise<string>);
  forkResult?: ForkSessionBeforeMessageResult;
  // When set, forkSessionBeforeMessage rejects with it.
  forkError?: Error;
  sessionMessages?: NormalizedMessage[];
  storedSessionState?:
    StoredSessionState | ((sessionId: string) => StoredSessionState);
  sessionResumableError?: string | ((sessionId: string) => string | null);
  // Per-session defaults applied to every created/resumed FakeSession.
  session?: FakeSessionConfig;
  // The id of each created session (default fake-session-<n>). Real Claude
  // session ids and Codex thread ids are UUIDs, and the Codex rollout lookup
  // matches only those.
  newSessionId?: () => string;
}

// A Backend whose sessions are scriptable FakeSessions. Construct one per test,
// optionally configured, and inject it via the managers' resolveBackend dep.
export class FakeBackend implements Backend {
  readonly capabilities: BackendCapabilities;
  readonly toolBoundaryDelivery: boolean;
  readonly engineTurns: boolean;
  readonly inTurnBackgroundEndGetsOwnTurn: boolean;
  readonly planMode: boolean;

  readonly sessions: FakeSession[] = [];
  createSessionCount = 0;
  resumeSessionCount = 0;
  oneShotCount = 0;
  listModelsCount = 0;
  forkCount = 0;
  lastForkAccess?: SessionAccessOptions;
  // Target of the last forkSessionBeforeMessage call (null: whole history).
  lastForkTarget?: string | null;
  lastMessagesAccess?: SessionAccessOptions;

  private readonly cfg: FakeBackendConfig;
  private readonly storedSessionOverrides = new Map<
    string,
    StoredSessionState
  >();
  private readonly sessionResumableErrorOverrides = new Map<
    string,
    string | null
  >();
  private sessionCounter = 0;
  readonly sharedServer?: Backend["sharedServer"];
  readonly awaitCurrentServer?: Backend["awaitCurrentServer"];
  readonly isKnownSignedOut?: (env?: {
    [key: string]: string | undefined;
  }) => boolean;
  readonly logoutCommand?: (opts?: {
    env?: { [key: string]: string | undefined };
  }) => string;
  // The opts of each logoutCommand call, in order.
  readonly logoutCalls: Array<{
    env?: { [key: string]: string | undefined };
  }> = [];

  constructor(cfg: FakeBackendConfig = {}) {
    this.cfg = cfg;
    this.capabilities = cfg.capabilities ?? { ...DEFAULT_AGENT_CAPABILITIES };
    this.toolBoundaryDelivery = cfg.toolBoundaryDelivery ?? false;
    this.engineTurns = cfg.engineTurns ?? false;
    this.inTurnBackgroundEndGetsOwnTurn =
      cfg.inTurnBackgroundEndGetsOwnTurn ?? false;
    this.planMode = cfg.planMode ?? false;
    const { sharedServer } = cfg;
    if (sharedServer)
      this.sharedServer =
        typeof sharedServer === "function" ? sharedServer : () => sharedServer;
    if (cfg.awaitCurrentServer)
      this.awaitCurrentServer = cfg.awaitCurrentServer;
    if (cfg.signedOut) this.isKnownSignedOut = cfg.signedOut;
    const logout = cfg.logoutCommand;
    if (logout !== undefined) {
      this.logoutCommand = (opts) => {
        this.logoutCalls.push({ env: opts?.env });
        return typeof logout === "function" ? logout(opts?.env) : logout;
      };
    }
  }

  get lastSession(): FakeSession | undefined {
    return this.sessions[this.sessions.length - 1];
  }

  // Most-recently-created session for an agent (across reconnects).
  sessionForAgent(agentId: string): FakeSession | undefined {
    for (let i = this.sessions.length - 1; i >= 0; i--) {
      if (this.sessions[i].opts.agentId === agentId) return this.sessions[i];
    }
    return undefined;
  }

  setStoredSessionState(sessionId: string, state: StoredSessionState): void {
    this.storedSessionOverrides.set(sessionId, state);
  }

  setSessionResumableError(sessionId: string, error: string | null): void {
    this.sessionResumableErrorOverrides.set(sessionId, error);
  }

  getModelOptions(): ModelOption[] {
    return this.cfg.modelOptions ?? [{ value: "fake", label: "Fake" }];
  }

  getPermissionModes(): PermissionModeOption[] {
    return this.cfg.permissionModes ?? [{ value: "default", label: "Default" }];
  }

  async listModels(_opts: ListModelsOptions): Promise<BackendModel[]> {
    this.listModelsCount++;
    return (
      this.cfg.models ?? [
        { id: "fake", label: "Fake", supportedEfforts: [], isDefault: true },
      ]
    );
  }

  createSession(opts: CreateSessionOptions): BackendSession {
    this.createSessionCount++;
    const sessionId =
      this.cfg.newSessionId?.() ?? `fake-session-${++this.sessionCounter}`;
    const session = new FakeSession(opts, sessionId, false, this.cfg.session);
    this.sessions.push(session);
    return session;
  }

  resumeSession(sessionId: string, opts: CreateSessionOptions): BackendSession {
    this.resumeSessionCount++;
    const session = new FakeSession(opts, sessionId, true, this.cfg.session);
    this.sessions.push(session);
    return session;
  }

  checkSessionResumable(
    sessionId: string,
    _opts: {
      cwd: string;
      env?: { [key: string]: string | undefined };
    },
  ): string | null {
    if (this.sessionResumableErrorOverrides.has(sessionId)) {
      return this.sessionResumableErrorOverrides.get(sessionId) ?? null;
    }
    const error = this.cfg.sessionResumableError;
    return typeof error === "function" ? error(sessionId) : (error ?? null);
  }

  inspectStoredSession(
    sessionId: string,
    _opts?: {
      cwd: string;
      env?: { [key: string]: string | undefined };
    },
  ): StoredSessionState {
    const override = this.storedSessionOverrides.get(sessionId);
    if (override) return override;
    const state = this.cfg.storedSessionState ?? "durable";
    return typeof state === "function" ? state(sessionId) : state;
  }

  async forkSessionBeforeMessage(
    _sessionId: string,
    targetMessageId: string | null,
    access?: SessionAccessOptions,
  ): Promise<ForkSessionBeforeMessageResult> {
    this.forkCount++;
    this.lastForkAccess = access;
    this.lastForkTarget = targetMessageId;
    if (this.cfg.forkError) throw this.cfg.forkError;
    return this.cfg.forkResult ?? { kind: "fresh" };
  }

  async getSessionMessages(
    _sessionId: string,
    _cwd: string,
    access?: SessionAccessOptions,
  ): Promise<NormalizedMessage[]> {
    this.lastMessagesAccess = access;
    return this.cfg.sessionMessages ?? [];
  }

  async oneShotPrompt(prompt: string, opts: OneShotOptions): Promise<string> {
    this.oneShotCount++;
    const r = this.cfg.oneShot;
    if (typeof r === "function") return r(prompt, opts);
    return r ?? "fake response";
  }

  detectAuthError(text: string): boolean {
    return this.cfg.isAuthError ? this.cfg.isAuthError(text) : false;
  }

  async getLoginInstructions(
    _opts?: Parameters<Backend["getLoginInstructions"]>[0],
  ): Promise<LoginInstructions> {
    const configured = this.cfg.loginInstructions;
    // As the real backends answer: a signed-in answer never shows the card.
    // A login answer shows it when it names a command, unless the test says
    // otherwise (Claude's names none and sets cardEligible itself).
    if (!configured)
      return {
        kind: "already_authed",
        cardEligible: false,
        text: "fake login instructions",
      };
    return {
      ...configured,
      kind:
        configured.kind ??
        (configured.commands?.length ? "login" : "already_authed"),
      cardEligible: configured.cardEligible ?? !!configured.commands?.length,
    };
  }
}
