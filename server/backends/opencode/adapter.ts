import { join } from "node:path";
import { openCodeAuthorityBrokerForEnv } from "./authority-broker.ts";
import {
  logOpenCodeError,
  logOpenCodeStreamDrop,
  logOpenCodeStreamSilence,
  logOpenCodeTurnRetry,
  OpenCodeFreeLimitError,
} from "./errors.ts";
// OpenCode backend boundary. The production singleton uses the pinned OC1
// server transport.

import type {
  ApprovalDecision,
  AttachmentSpec,
  Backend,
  BackendCapabilities,
  BackendModel,
  BackendSession,
  ContextUsage,
  CreateSessionOptions,
  ForkSessionBeforeMessageResult,
  ListModelsOptions,
  NormalizedEvent,
  NormalizedMessage,
  OneShotOptions,
  PermissionModeOption,
  SendReceipt,
  SessionAccessOptions,
  SessionEnvironmentOptions,
  StoredSessionState,
  SubscriptionUsageResult,
} from "../types.ts";
import {
  msg,
  renderLogText,
  type LogMessage,
} from "../../../shared/i18n/log-message.ts";
import { translatorFor } from "../../../shared/i18n/translate.ts";
import { OPENCODE_TRACER_MODEL } from "../../../shared/types.ts";
import { discoverOpenCodeModels } from "./catalog.ts";
import { detectOpenCodeAuthError, splitModel } from "./transport-failures.ts";
import { OpenCodeTransport } from "./transport.ts";
import type {
  OpenCodeContextBreakdown,
  OpenCodePromptPart,
  OpenCodeSafeErrorSink,
} from "./transport-types.ts";
import {
  OPENCODE_CRON_AGENT,
  OPENCODE_INTERACTIVE_BYPASS_AGENT,
  openCodeSessionStarted,
  openCodeSupervisorForEnvironment,
  reloadOpenCodeServer,
  updateOpenCodeSupervisorSettings,
  awaitOpenCodeServerSettings,
  sharedOpenCodeServer,
  type OpenCodeSupervisor,
} from "./supervisor.ts";
import { inspectOpenCodeProfileSession } from "./storage.ts";
import {
  findOpenCodeSessionProfileOnHost,
  moveOpenCodeSession,
  moveOpenCodeSessionAcross,
  openCodeSessionStateOnHost,
} from "./session-transfer.ts";
import {
  belowStandard,
  stopHasFolder,
  stopHasPack,
  type AgentAccess,
} from "../../../shared/agent-access.ts";
import {
  OPENCODE_LIMITED_ONE_SHOT_DIR,
  openCodeBelowStandardRefusal,
  openCodeEmptyCwd,
  openCodeOneShotDirs,
  openCodeLaunchEnvFor,
  openCodeProfileKey,
  openCodeStopAgent,
  openCodeStopRules,
} from "./access.ts";
import { makeEmptyFolder } from "../empty-folder-host.ts";
import { OneShotUsageLimitError } from "../one-shot-errors.ts";
import { openCodeProfilePaths } from "./profile-paths.ts";
import type { AgentMcpServer } from "../../mcp-servers.ts";
import type { OpenCodeLimitedSession } from "./transport-types.ts";
import { AGENT_ROOT } from "../../split/roots.ts";
import { markedEnv } from "../../agent-host.ts";
import { hostForEnv, isMemberEnv } from "../../member-hosts.ts";
import { openCodeEmptyCwdRoot } from "../empty-folder.ts";
import { requireSafeId } from "../../safe-id.ts";

// The folder topic labels run in. The agent's folder would apply its project
// config, plugins and AGENTS.md to a labelling call; Claude's one-shot uses a
// neutral cwd and no settings layers too. It is in agent space: in the default
// install that is the state root, which the office safety policy keeps agents
// from writing; in split mode the policy does not cover it.
export const OPENCODE_ONE_SHOT_DIR = join(AGENT_ROOT, "opencode", "one-shot");
import {
  createSendOrder,
  deliveredNotices,
  folderDelivery,
  formatAttachmentLines,
  inlineImages,
  prepareDelivery,
  resolveAttachmentNotices,
  type AttachmentDelivery,
} from "../../attachment-prompt.ts";

function authGuidance(): LogMessage {
  return msg("systemEntries.loginInstructions.openCode");
}

// Where OpenCode compacts a session on its own, on its default path: before a
// request whose estimate reaches the ceiling. That is the input window less
// 15%, and less at least 16000 tokens when the window is 32000 or more. The
// input window is the smaller of limit.input and limit.context, or the one
// that is set. Off that path: compaction.auto =
// false turns it off, and compaction.buffer replaces the 15%. The config
// Isomux writes (supervisor.ts) sets neither; Isomux does not read a member's
// own OpenCode config or a Console's. Source: calculateCeiling and inputWindow
// in core/src/session/compaction.ts, 2.6.6; measured on both sides of the
// point (internal-docs/opencode-gate/evidence/2.6.6/compaction-point.json).
// The window the sample's percentage uses is limit.context.
const OPENCODE_COMPACTION_SHARE = 0.15;
const OPENCODE_COMPACTION_RESERVE_MIN = 16_000;
export function openCodeAutoCompactTokens(limits: {
  context: number;
  input?: number;
}): number {
  const window =
    limits.input && limits.context
      ? Math.min(limits.input, limits.context)
      : limits.input || limits.context;
  const reserve = Math.max(
    Math.floor(window * OPENCODE_COMPACTION_SHARE),
    window >= 2 * OPENCODE_COMPACTION_RESERVE_MIN
      ? OPENCODE_COMPACTION_RESERVE_MIN
      : 0,
  );
  return Math.max(0, window - reserve);
}

const CAPABILITIES: BackendCapabilities = {
  fork: true,
  hooks: false,
  skills: true,
  canUseTool: true,
  // oneShotPrompt supports topic generation.
  topicGen: true,
  edit: true,
  mcp: false,
  autoHandoff: true,
  // A plan limit's stop names its reset when OpenCode gives one; the resume
  // arms only then.
  limitResume: true,
};
const PERMISSION_MODES: PermissionModeOption[] = [
  { value: "default", label: "Ask" },
  { value: "bypassPermissions", label: "Bypass all permissions" },
];

function permissionAgent(
  opts: Pick<CreateSessionOptions, "permissionMode" | "interactive">,
): string | undefined {
  if (opts.permissionMode === "bypassPermissions") {
    return opts.interactive === true
      ? OPENCODE_INTERACTIVE_BYPASS_AGENT
      : OPENCODE_CRON_AGENT;
  }
  return undefined;
}

export interface OpenCodeBackendOptions {
  supervisor?: OpenCodeSupervisor;
  // The supervisor of a profile key, with the env, revision and MCP servers
  // a session start gives it (openCodeSupervisorForEnvironment). Wins over
  // `supervisor`. A test seam: the key says which server a session runs on.
  supervisorForEnvironment?: (
    environmentKey: string,
    env: Record<string, string | undefined> | undefined,
    environmentRevision: string | undefined,
    mcpServers: AgentMcpServer[] | undefined,
  ) => OpenCodeSupervisor;
  contractShapeSink?: (shape: string) => void;
  safeErrorSink?: OpenCodeSafeErrorSink;
  bindingAgentSink?: (sessionId: string, agent: string | undefined) => void;
  oneShotTimeoutMs?: number;
}

// Free gateway models were measured at 2-6 s on a good run and 37-190 s on
// a slow one (2026-10-17); the agent manager backs off after a failure.
const ONE_SHOT_TIMEOUT_MS = 120_000;
const ONE_SHOT_CLEANUP_TIMEOUT_MS = 1_000;

function productionModel(model: string): string {
  // The office fills the default before a wake (task eecaaedc); a path that
  // starts a session without that fill still names the fix.
  if (!model) {
    throw new Error(
      "This OpenCode agent has no model. Open agent settings and select a connected model.",
    );
  }
  if (model === OPENCODE_TRACER_MODEL) {
    throw new Error(
      "This OpenCode agent uses the retired tracer model. Open agent settings and select a connected model.",
    );
  }
  splitModel(model);
  return model;
}

// Where and how a session runs, from its stop (task e77304b1). Below
// standard: the stop's agent and rules, the empty folder at chat and office,
// the session's own MCP servers, and how attachments reach it. prepare runs
// before the session is created or resumed.
interface OpenCodeSessionSetup {
  cwd: string;
  agent: string | undefined;
  limited?: OpenCodeLimitedSession;
  prepare?: () => Promise<void>;
  delivery?: AttachmentDelivery;
}

class OpenCodeServerSession implements BackendSession {
  private readonly events: NormalizedEvent[] = [];
  private wake: (() => void) | null = null;
  private ended = false;
  private readonly closing = Promise.withResolvers<void>();
  private readonly transport: OpenCodeTransport;
  private readonly agentId: string;
  private readonly leaveServer: () => void;
  private readonly delivery: AttachmentDelivery | undefined;
  private latestContextBreakdown: OpenCodeContextBreakdown | null = null;

  constructor(
    opts: CreateSessionOptions,
    model: string,
    supervisor: OpenCodeSupervisor,
    sessionId?: string,
    contractShapeSink?: (shape: string) => void,
    safeErrorSink?: OpenCodeSafeErrorSink,
    private readonly onSessionId?: (sessionId: string) => void,
    setup: OpenCodeSessionSetup = {
      cwd: opts.cwd,
      agent: permissionAgent(opts),
    },
  ) {
    this.agentId = opts.agentId;
    this.delivery = setup.delivery;
    const startEnv = opts.env && { ...opts.env };
    // One marker for the whole conversation, over the server's own
    // (server/process-guard.ts).
    const marker = markedEnv({}, opts.agentId);
    this.leaveServer = openCodeSessionStarted(
      supervisor.guardKey,
      opts.agentId,
    );
    this.transport = new OpenCodeTransport({
      cwd: setup.cwd,
      model,
      effort: opts.effort,
      systemPrompt: opts.systemPrompt,
      agentToken: opts.env?.ISOMUX_AGENT_TOKEN,
      agentId: opts.agentId,
      // The office's broker, or for a member's agent their own
      // (authority-broker.ts); a member's that cannot be made stops the start.
      authorityBroker: opts.env?.ISOMUX_AGENT_TOKEN
        ? openCodeAuthorityBrokerForEnv(opts.env)
        : undefined,
      agent: setup.agent,
      supervisor,
      sessionId,
      limited: setup.limited,
      prepare: setup.prepare,
      // 1010dd4b: this conversation's shell commands get the member's env
      // as it was when the conversation started, as for Claude and Codex.
      toolEnvironment: async () => ({
        ...(await supervisor.toolEnvironment(startEnv)),
        ...marker,
      }),
      contractShapeSink,
      safeErrorSink,
      streamSilenceSink: logOpenCodeStreamSilence,
      streamDropSink: logOpenCodeStreamDrop,
      turnRetrySink: logOpenCodeTurnRetry,
      completedStepSink: (breakdown) => {
        this.latestContextBreakdown = breakdown;
      },
    });
  }

  private push = (event: NormalizedEvent): void => {
    if (this.ended) return;
    if (event.kind === "system_init" && event.sessionId) {
      this.onSessionId?.(event.sessionId);
    }
    this.events.push(event);
    const wake = this.wake;
    this.wake = null;
    wake?.();
  };

  async *stream(): AsyncIterable<NormalizedEvent> {
    while (true) {
      while (this.events.length > 0) yield this.events.shift()!;
      if (this.ended) return;
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
  }

  async getContextUsage(): Promise<ContextUsage | null> {
    const breakdown = this.latestContextBreakdown;
    if (!breakdown) return null;
    let limits: Awaited<ReturnType<OpenCodeTransport["getModelLimits"]>>;
    try {
      limits = await this.transport.getModelLimits();
    } catch {
      return null;
    }
    if (limits === null) return null;
    const maxTokens = limits.context;
    return {
      model: this.transport.modelId(),
      totalTokens: breakdown.totalTokens,
      maxTokens,
      percentage: Math.min(100, (breakdown.totalTokens / maxTokens) * 100),
      categories: [
        { name: "Input", tokens: breakdown.inputTokens },
        { name: "Cached input", tokens: breakdown.cacheReadInputTokens },
        {
          name: "Cache creation",
          tokens: breakdown.cacheCreationInputTokens,
        },
        { name: "Output", tokens: breakdown.outputTokens },
        { name: "Reasoning", tokens: breakdown.reasoningTokens },
      ],
      compactAtTokens: openCodeAutoCompactTokens(limits),
    };
  }

  async getSubscriptionUsage(_options?: {
    forceRefresh?: boolean;
  }): Promise<SubscriptionUsageResult> {
    return { kind: "unavailable" };
  }

  // BackendSession.settleInputs (task de7a5f14).
  settleInputs(inputIds: string[]): Promise<Set<string> | null> {
    return this.transport.settleInputs(inputIds);
  }

  // The first send starts the shared server when it does not run, which takes
  // about 2 s.
  startEarly(): void {
    this.transport.start(this.push).catch(() => {});
  }

  async send(
    text: string,
    attachments?: AttachmentSpec[],
  ): Promise<SendReceipt> {
    // A member's agent at folder and web: their runner makes the copies, and
    // every send waits for the one before it.
    if (this.delivery?.kind === "member-copy") {
      const delivery = this.delivery;
      return this.sendOrder(
        () => prepareDelivery(this.agentId, attachments ?? [], delivery),
        (prepared) => this.sendNow(text, attachments, prepared),
      );
    }
    return this.sendNow(text, attachments, this.delivery);
  }

  private readonly sendOrder = createSendOrder();

  private async sendNow(
    text: string,
    attachments: AttachmentSpec[] | undefined,
    delivery: AttachmentDelivery | undefined,
  ): Promise<SendReceipt> {
    const input = await this.transport.send(
      delivery
        ? limitedPromptParts(text, attachments, this.agentId, delivery)
        : buildOpenCodePromptParts(text, attachments, this.agentId),
      this.push,
    );
    if (input === false) return { taken: false };
    return input === null ? {} : { inputId: input };
  }

  async approve(approvalId: string, decision: ApprovalDecision): Promise<void> {
    await this.transport.approve(approvalId, decision);
  }

  async abort(): Promise<void> {
    await this.transport.abort();
  }

  // Push delivery of an agent steer (message-queue pushBoundarySteer): the
  // transport admits it into OpenCode's inbox with resume:false, so it folds
  // into the running turn or waits to be cancelled - it never starts a run of
  // its own. Delivery is the inbox event, reported as steer_delivered.
  async steer(text: string, steerId: string): Promise<boolean> {
    if (this.ended) return false;
    return this.transport.steer(text, steerId);
  }

  canAbortInPlace(): boolean {
    return this.transport.canAbortInPlace();
  }

  sendStep(): string | null {
    return this.transport.sendStep();
  }

  serverWait(): { waiting: boolean; waitedMs: number } {
    return this.transport.serverWait();
  }

  processEnded(): Promise<void> {
    return this.closing.promise;
  }

  close(): void {
    if (this.ended) return;
    this.ended = true;
    this.closing.resolve();
    this.leaveServer();
    this.transport.close();
    const wake = this.wake;
    this.wake = null;
    wake?.();
  }

  async deleteStoredSession(): Promise<void> {
    await this.transport.deleteSession();
  }
}

// A file of a prompt below standard: an inline image at chat and office, as
// a data: URI. The prompt never carries another scheme: 2.1.4 reads a
// file: URI from the server's disk.
export interface OpenCodePromptFile {
  uri: string;
  mime: string;
  name: string;
}

// The files and notices a prompt below standard carries for `attachments`
// under `delivery`: inline-images, the images as data: URIs (every other
// file is left out); copy, no file, and the notices name the copies in the
// folder.
export function openCodePromptAttachments(
  agentId: string,
  attachments: AttachmentSpec[],
  delivery: AttachmentDelivery,
): { files: OpenCodePromptFile[]; text: string | null } {
  if (delivery.kind !== "inline-images") {
    const lines = formatAttachmentLines(
      deliveredNotices(agentId, attachments, delivery),
    );
    return { files: [], text: lines.length > 0 ? lines.join("\n") : null };
  }
  const files: OpenCodePromptFile[] = [];
  for (const spec of attachments)
    for (const image of inlineImages(agentId, [spec]))
      files.push({
        uri: `data:${image.mediaType};base64,${image.data}`,
        mime: image.mediaType,
        name: spec.originalName,
      });
  return { files, text: null };
}

// The prompt parts of a session below standard: the text, the notices of
// the copies at folder and web, the inline images at chat and office.
function limitedPromptParts(
  text: string,
  attachments: AttachmentSpec[] | undefined,
  agentId: string,
  delivery: AttachmentDelivery,
): OpenCodePromptPart[] {
  const { files, text: notes } = openCodePromptAttachments(
    agentId,
    attachments ?? [],
    delivery,
  );
  return [
    { type: "text", text },
    ...(notes ? [{ type: "text" as const, text: notes }] : []),
    ...files.map((file) => ({ type: "file" as const, ...file })),
  ];
}

export function buildOpenCodePromptParts(
  text: string,
  attachments: AttachmentSpec[] | undefined,
  agentId: string,
): Array<{ type: "text"; text: string }> {
  const parts: Array<{ type: "text"; text: string }> = [];
  if (text) parts.push({ type: "text", text });
  const lines = formatAttachmentLines(
    resolveAttachmentNotices(agentId, attachments ?? []),
  );
  if (lines.length > 0) parts.push({ type: "text", text: lines.join("\n") });
  if (parts.length === 0) parts.push({ type: "text", text: "" });
  return parts;
}

export function createOpenCodeBackend(
  options: OpenCodeBackendOptions = {},
): Backend {
  const safeErrorSink = options.safeErrorSink ?? logOpenCodeError;
  const bindings = new Map<
    string,
    {
      cwd: string;
      supervisor: OpenCodeSupervisor;
      model: string;
      agent?: string;
    }
  >();
  const setBinding = (
    sessionId: string,
    binding: {
      cwd: string;
      supervisor: OpenCodeSupervisor;
      model: string;
      agent?: string;
    },
  ) => {
    bindings.set(sessionId, binding);
    options.bindingAgentSink?.(sessionId, binding.agent);
  };
  // The server of the session's stop: the member's own at standard, the
  // member's limited server below it (project config off, no MCP server in
  // the server's list: the office server carries one agent's token and goes
  // into that agent's folder only). Never one for the other.
  const supervisorFor = (
    opts: SessionEnvironmentOptions,
  ): OpenCodeSupervisor => {
    const below = opts.access !== undefined && belowStandard(opts.access);
    const env = below
      ? openCodeLaunchEnvFor(opts.env ?? {}, opts.access)
      : opts.env;
    const mcpServers = below ? [] : opts.mcpServers;
    if (options.supervisorForEnvironment) {
      if (!opts.environmentKey)
        throw new Error("OpenCode session environment identity is required.");
      return options.supervisorForEnvironment(
        openCodeProfileKey(opts.environmentKey, opts.access),
        env,
        opts.environmentRevision,
        mcpServers,
      );
    }
    if (options.supervisor) return options.supervisor;
    if (!opts.environmentKey) {
      throw new Error("OpenCode session environment identity is required.");
    }
    return openCodeSupervisorForEnvironment(
      openCodeProfileKey(opts.environmentKey, opts.access),
      env,
      opts.environmentRevision,
      mcpServers,
      opts.skillPaths,
    );
  };
  // The stop on the other side of the standard line.
  const otherSide = (access: AgentAccess | undefined): AgentAccess =>
    access !== undefined && belowStandard(access) ? "standard" : "chat";
  const profileDirOf = (
    environmentKey: string,
    access: AgentAccess | undefined,
  ): string =>
    openCodeProfilePaths(openCodeProfileKey(environmentKey, access)).profileDir;
  // Reads as the office user: only storedState, which skips a member's
  // profile. Every other read goes through the profile's host.
  const sessionState = (
    sessionId: string,
    environmentKey: string,
    access: AgentAccess | undefined,
  ): StoredSessionState =>
    inspectOpenCodeProfileSession(
      profileDirOf(environmentKey, access),
      sessionId,
    );
  // A session is stored on the side of the stop it last ran at. At a start
  // or resume on this side, a copy on the other side is the latest: it moves
  // here first, and a failed read or move refuses the start. `to`: this
  // side's server, which the caller asked for before any wait: supervisorFor
  // applies the settings in `opts`, which can be old after one.
  const moveHere = async (
    sessionId: string,
    opts: SessionEnvironmentOptions,
    to: OpenCodeSupervisor,
  ): Promise<void> => {
    if (!opts.environmentKey) return;
    const other = otherSide(opts.access);
    const state = await openCodeSessionStateOnHost(
      profileDirOf(opts.environmentKey, other),
      sessionId,
    );
    if (state === "missing") return;
    await moveOpenCodeSessionAcross({
      sessionId,
      from: supervisorFor({ ...opts, access: other, mcpServers: undefined }),
      to,
    });
  };
  // Where and how a session at the stop of `opts` runs. `resumed`: the
  // stored session it goes on with, and the server it runs on.
  const setupFor = (
    opts: CreateSessionOptions,
    resumed?: { sessionId: string; supervisor: OpenCodeSupervisor },
  ): OpenCodeSessionSetup => {
    const move =
      resumed && (() => moveHere(resumed.sessionId, opts, resumed.supervisor));
    const access = opts.access;
    if (access === undefined || !belowStandard(access))
      return {
        cwd: opts.cwd,
        agent: permissionAgent(opts),
        ...(move ? { prepare: move } : {}),
      };
    const folder = stopHasFolder(access);
    return {
      // Chat and office have no file tools: a folder Isomux makes, empty.
      cwd: folder
        ? opts.cwd
        : join(
            openCodeEmptyCwdRoot(hostForEnv(opts.env).agentRoot()),
            requireSafeId(opts.agentId),
          ),
      // Plan and bypass agents never run below standard.
      agent: openCodeStopAgent(access) ?? undefined,
      limited: {
        rules: openCodeStopRules(
          access,
          stopHasPack(access) ? (opts.officeTools ?? []) : [],
        ),
        mcpServers: stopHasPack(access) ? (opts.mcpServers ?? []) : [],
      },
      prepare: async () => {
        const refusal = openCodeBelowStandardRefusal(access);
        if (refusal) throw new Error(refusal);
        if (!folder) await openCodeEmptyCwd(opts.agentId, opts.env);
        await move?.();
      },
      delivery: folder
        ? folderDelivery(opts.cwd, () => hostForEnv(opts.env))
        : { kind: "inline-images" },
    };
  };
  const transportForSession = (sessionId: string): OpenCodeTransport => {
    const binding = bindings.get(sessionId);
    if (!binding) {
      throw new Error(
        "OpenCode session is not bound to this Isomux agent process.",
      );
    }
    return new OpenCodeTransport({
      cwd: binding.cwd,
      model: binding.model,
      agent: binding.agent,
      supervisor: binding.supervisor,
      sessionId,
      contractShapeSink: options.contractShapeSink,
      safeErrorSink,
    });
  };
  // A binding of a server that is closed (the member's host changed) is
  // made again.
  const liveBinding = (sessionId: string) => {
    const binding = bindings.get(sessionId);
    return binding && !binding.supervisor.isClosed ? binding : undefined;
  };
  const bindSession = async (
    sessionId: string,
    cwd: string,
    access: SessionAccessOptions | undefined,
  ): Promise<{
    cwd: string;
    supervisor: OpenCodeSupervisor;
    model: string;
    agent?: string;
  }> => {
    const existing = liveBinding(sessionId);
    if (existing) return existing;
    if (!access) {
      throw new Error(
        "OpenCode session access requires its model and environment identity.",
      );
    }
    const model = productionModel(access.modelFamily);
    const agent = permissionAgent(access);
    // Before the reads, as in moveHere.
    const ownSide = supervisorFor(access);
    // A history read or fork goes to the side that holds the session.
    const { environmentKey } = access;
    const other = otherSide(access.access);
    const missingAt = async (key: string, side: AgentAccess | undefined) =>
      (await openCodeSessionStateOnHost(profileDirOf(key, side), sessionId)) ===
      "missing";
    const onOtherSide =
      environmentKey !== undefined &&
      (await missingAt(environmentKey, access.access)) &&
      !(await missingAt(environmentKey, other));
    // A resume during the reads bound the session, and may move it.
    const resumed = liveBinding(sessionId);
    if (resumed) return resumed;
    const binding = {
      cwd,
      supervisor: onOtherSide
        ? supervisorFor({ ...access, access: other, mcpServers: undefined })
        : ownSide,
      model,
      ...(agent ? { agent } : {}),
    };
    setBinding(sessionId, binding);
    return binding;
  };
  const storedState = (
    sessionId: string,
    opts: SessionEnvironmentOptions,
  ): StoredSessionState => {
    if (!opts.environmentKey)
      throw new Error("OpenCode session environment identity is required.");
    // An isolated member's profile is in their agent space, which this sync
    // check does not read: trusted. The server's 404 for the session then
    // drops the id (transport notFoundIn, agent-manager
    // recoverGoneSession; transport-session-gone.test.ts). An empty session
    // resumes.
    if (isMemberEnv(opts.env)) return "durable";
    const own = sessionState(sessionId, opts.environmentKey, opts.access);
    if (own === "durable") return own;
    return sessionState(
      sessionId,
      opts.environmentKey,
      otherSide(opts.access),
    ) === "durable"
      ? "durable"
      : own;
  };
  return {
    capabilities: CAPABILITIES,
    // Agent steers ride the session's own inbox (OpenCodeSession.steer) into
    // the running turn instead of aborting it, as on Claude and Codex
    // (internal-docs/steer-delivery-design.md §3.5).
    toolBoundaryDelivery: true,
    // Background work that ends after a turn wakes the agent's session, and
    // OpenCode runs an execution Isomux did not send: a turn of its own.
    engineTurns: true,
    // productionModel refuses an empty model.
    requiresModel: true,
    getModelOptions: () => [],
    getPermissionModes: () => PERMISSION_MODES,
    // A saved setting reaches both of the member's servers: the limited one
    // with its own env (project config off) and no MCP server in its list.
    updateSavedSettings: (opts) => {
      if (options.supervisor) return;
      updateOpenCodeSupervisorSettings(
        opts.environmentKey,
        opts.env,
        opts.environmentRevision,
        opts.mcpServers,
      );
      updateOpenCodeSupervisorSettings(
        openCodeProfileKey(opts.environmentKey, "chat"),
        openCodeLaunchEnvFor(opts.env ?? {}, "chat"),
        opts.environmentRevision,
        [],
      );
    },
    awaitCurrentServer: async (opts) => {
      if (options.supervisor) return;
      await Promise.all([
        awaitOpenCodeServerSettings(
          opts.environmentKey,
          opts.env,
          opts.environmentRevision,
          opts.mcpServers,
          opts.signal,
        ),
        awaitOpenCodeServerSettings(
          openCodeProfileKey(opts.environmentKey, "chat"),
          openCodeLaunchEnvFor(opts.env ?? {}, "chat"),
          opts.environmentRevision,
          [],
          opts.signal,
        ),
      ]);
    },
    // The server of the agent's side, as supervisorFor.
    sharedServer: (opts) =>
      options.supervisor ??
      sharedOpenCodeServer(
        openCodeProfileKey(opts.environmentKey, opts.access),
      ),
    reloadPlugins: async (opts) => {
      if (options.supervisor) return options.supervisor.requestReload();
      const results = await Promise.all([
        reloadOpenCodeServer(opts.environmentKey),
        reloadOpenCodeServer(openCodeProfileKey(opts.environmentKey, "chat")),
      ]);
      return results.includes("pending") ? "pending" : "reloaded";
    },
    async listModels(opts: ListModelsOptions): Promise<BackendModel[]> {
      const supervisor = supervisorFor(opts);
      // The model route and the model check (opencode-model-check) list
      // here; both get each provider's origin, at one more request.
      const models = await discoverOpenCodeModels(supervisor, opts.cwd, {
        stopIfStarted: opts.stopIfStarted,
        providerOrigin: true,
        currentOnly: opts.currentOnly,
        signal: opts.signal,
      });
      return models.map(({ contextLimit: _contextLimit, ...entry }) => ({
        ...entry,
      }));
    },
    createSession(opts: CreateSessionOptions): BackendSession {
      const model = productionModel(opts.modelFamily);
      const supervisor = supervisorFor(opts);
      const setup = setupFor(opts);
      const { cwd, agent } = setup;
      return new OpenCodeServerSession(
        opts,
        model,
        supervisor,
        undefined,
        options.contractShapeSink,
        safeErrorSink,
        (sessionId) => setBinding(sessionId, { cwd, supervisor, model, agent }),
        setup,
      );
    },
    resumeSession(
      sessionId: string,
      opts: CreateSessionOptions,
    ): BackendSession {
      const model = productionModel(opts.modelFamily);
      const supervisor = supervisorFor(opts);
      const setup = setupFor(opts, { sessionId, supervisor });
      const { cwd, agent } = setup;
      setBinding(sessionId, { cwd, supervisor, model, agent });
      return new OpenCodeServerSession(
        opts,
        model,
        supervisor,
        sessionId,
        options.contractShapeSink,
        safeErrorSink,
        (resolvedSessionId) =>
          setBinding(resolvedSessionId, { cwd, supervisor, model, agent }),
        setup,
      );
    },
    // A session on either side of the standard line resumes: the start moves
    // it to the side of the agent's stop.
    inspectStoredSession(sessionId, opts): StoredSessionState {
      return storedState(sessionId, opts);
    },
    async recoverStoredSession(sessionId, opts): Promise<boolean> {
      if (!opts.environmentKey) return false;
      const fromProfileDir = await findOpenCodeSessionProfileOnHost(
        sessionId,
        opts.environmentKey,
      );
      if (!fromProfileDir) return false;
      return (
        (await moveOpenCodeSession({
          sessionId,
          fromProfileDir,
          target: supervisorFor(opts),
          targetEnvironmentKey: opts.environmentKey,
        })) === "moved"
      );
    },
    checkSessionResumable(sessionId, opts): LogMessage | null {
      const state = storedState(sessionId, opts);
      if (state === "durable") return null;
      return msg(
        state === "empty"
          ? "systemEntries.openCodeSession.empty"
          : "systemEntries.openCodeSession.missing",
        { session: sessionId },
      );
    },
    async forkSessionBeforeMessage(
      sessionId: string,
      targetMessageId: string | null,
      access?: SessionAccessOptions,
    ): Promise<ForkSessionBeforeMessageResult> {
      const parent = await bindSession(sessionId, access?.cwd ?? "", access);
      const transport = transportForSession(sessionId);
      try {
        const childId = await transport.forkAtMessage(targetMessageId);
        setBinding(childId, parent);
        return {
          kind: "fork",
          sessionId: childId,
          forkedFromSessionId: sessionId,
        };
      } finally {
        transport.close();
      }
    },
    async getSessionMessages(
      sessionId: string,
      cwd: string,
      access?: SessionAccessOptions,
    ): Promise<NormalizedMessage[]> {
      await bindSession(sessionId, cwd, access);
      const transport = transportForSession(sessionId);
      try {
        return await transport.getSessionMessages();
      } finally {
        transport.close();
      }
    },
    async oneShotPrompt(prompt: string, opts: OneShotOptions): Promise<string> {
      if (!options.supervisor && !opts.environmentKey) {
        throw new Error(
          "OpenCode one-shot prompt environment identity is required.",
        );
      }
      // Below standard the prompt holds the agent's conversation, strangers'
      // text included: the chat agent, whose rules run no tool, with no MCP
      // server, on the limited server, in an empty folder.
      const below = opts.access !== undefined && belowStandard(opts.access);
      if (below) {
        const refusal = openCodeBelowStandardRefusal(opts.access!);
        if (refusal) throw new Error(refusal);
      }
      const supervisor = supervisorFor(opts);
      // An isolated member's one-shot folders are in their agent space.
      const host = hostForEnv(opts.env);
      const dirs = isMemberEnv(opts.env)
        ? openCodeOneShotDirs(host.agentRoot())
        : {
            plain: OPENCODE_ONE_SHOT_DIR,
            limited: OPENCODE_LIMITED_ONE_SHOT_DIR,
          };
      const dir = below ? dirs.limited : dirs.plain;
      if (below) await makeEmptyFolder(dir, host);
      else await host.fs.mkdir(dir, 0o777);
      const { signal } = opts;
      signal?.throwIfAborted();
      const models = await discoverOpenCodeModels(supervisor, dir);
      signal?.throwIfAborted();
      // Topic text must use the same selection as a live session. Never pick
      // a default or another discovered model when that selection is missing.
      const selected = models.find((model) => model.id === opts.modelFamily);
      if (!selected) {
        throw new Error("OpenCode one-shot selected model is unavailable.");
      }
      const model = productionModel(selected.id);
      const setup: OpenCodeSessionSetup | undefined = below
        ? {
            cwd: dir,
            agent: openCodeStopAgent("chat") ?? undefined,
            limited: { rules: openCodeStopRules("chat", []), mcpServers: [] },
            prepare: async () => {
              await makeEmptyFolder(dir, host);
            },
          }
        : undefined;
      const session = new OpenCodeServerSession(
        {
          agentId: "isomux-opencode-one-shot",
          cwd: dir,
          systemPrompt: opts.systemPrompt ?? "",
          modelFamily: model,
          effort: "high",
          permissionMode: "default",
          env: opts.env,
          environmentKey: opts.environmentKey,
          environmentRevision: opts.environmentRevision,
        },
        model,
        supervisor,
        undefined,
        options.contractShapeSink,
        safeErrorSink,
        undefined,
        setup,
      );
      const timeoutError = new Error("OpenCode one-shot prompt timed out.");
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const stopped = Promise.withResolvers<never>();
      stopped.promise.catch(() => {});
      const stop = () => {
        void session.abort().catch(() => {});
        stopped.reject(new Error("The OpenCode one-shot was stopped."));
      };
      signal?.addEventListener("abort", stop, { once: true });
      try {
        const completion = (async () => {
          // Each event is a whole part of the reply.
          const parts: string[] = [];
          let limitStop:
            Extract<NormalizedEvent, { kind: "usage_limit_stop" }> | undefined;
          for await (const event of session.stream()) {
            if (event.kind === "assistant_text") parts.push(event.text);
            if (event.kind === "usage_limit_stop") limitStop = event;
            if (event.kind === "approval_request") {
              await session.approve(event.approvalId, {
                kind: "deny",
                reason: "One-shot prompts cannot run tools.",
              });
            }
            if (event.kind === "input_request") {
              void session.abort();
              throw new Error(
                "OpenCode one-shot prompt requested interactive input.",
              );
            }
            if (event.kind === "turn_completed") {
              if (event.status !== "completed") {
                if (limitStop?.freeLimit) throw new OpenCodeFreeLimitError();
                // A key that cannot pay has no reset to wait for: the error
                // below, with OpenCode's words.
                if (limitStop && !limitStop.keyCannotPay)
                  throw new OneShotUsageLimitError(
                    "OpenCode usage limit reached.",
                    limitStop.resetsAtMs,
                  );
                throw new Error(
                  event.error === undefined
                    ? "OpenCode one-shot prompt failed."
                    : renderLogText(translatorFor("en"), event.error),
                );
              }
              return parts.join("\n\n");
            }
          }
          throw new Error("OpenCode one-shot prompt ended without completion.");
        })();
        const run = Promise.all([session.send(prompt), completion]).then(
          ([, text]) => text,
        );
        return await Promise.race([
          run,
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => {
              void session.abort();
              reject(timeoutError);
            }, options.oneShotTimeoutMs ?? ONE_SHOT_TIMEOUT_MS);
          }),
          stopped.promise,
        ]);
      } finally {
        signal?.removeEventListener("abort", stop);
        if (timeout) clearTimeout(timeout);
        await Promise.race([
          session.deleteStoredSession().catch(() => undefined),
          Bun.sleep(ONE_SHOT_CLEANUP_TIMEOUT_MS),
        ]);
        session.close();
      }
    },
    detectAuthError(text: string): boolean {
      return detectOpenCodeAuthError(text);
    },
    async getLoginInstructions() {
      return {
        kind: "login",
        cardEligible: false,
        text: authGuidance(),
      };
    },
  };
}

export const opencodeBackend = createOpenCodeBackend();
