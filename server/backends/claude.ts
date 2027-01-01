import {
  prepareResume,
  type SessionFiles,
  type SessionFilesPrepare,
} from "../engine-session-store.ts";
import { randomUUID } from "node:crypto";
import { claudeSessionStore } from "./claude/session-store.ts";
import { withAgentSpawn } from "./claude/agent-spawn.ts";
import {
  watchClaudeProcess,
  type ClaudeProcessWatch,
} from "./claude/process-watch.ts";
import {
  claudeSessionKeyStep,
  type ClaudeKeyStep,
} from "./claude/engine-env.ts";
import { hostForEnv, isMemberEnv } from "../member-hosts.ts";
// `msg` names the SDK message throughout this file.
import {
  msg as logMsg,
  type LogMessage,
} from "../../shared/i18n/log-message.ts";
// Claude backend.
//
// With server/backends/claude/, owns every `@anthropic-ai/...` import.
// agent-manager talks to this module through the Backend / BackendSession
// interface only:
//
//   orchestrator        ────────►  claudeBackend.createSession(opts)
//                                          │
//                                          ▼
//   for await (ev of session.stream())  ◄──┤
//   session.send(text, attachments)        │
//   session.approve(approvalId, decision)  │
//   session.close()                        │
//                                          ▼
//                            @anthropic-ai/claude-agent-sdk
//
// The SDK's per-tool approval flow (canUseTool callback) is bridged into the
// NormalizedEvent stream + session.approve() abstraction with an internal
// pendingApprovals correlation map: handleCanUseTool stores the SDK's resolve,
// yields an approval_request event, and approve() looks the resolve up by
// approvalId and feeds it the corresponding PermissionResult.
//
// cronjob-manager.ts still imports the SDK directly - cronjobs are Claude-
// only at v1.

import {
  query,
  forkSession as sdkForkSession,
  getSessionMessages as sdkGetSessionMessages,
  type EffortLevel as SdkEffortLevel,
  type SDKMessage,
  type SDKResultMessage,
  type SDKUserMessage,
  type SessionMessage,
  type GetSessionMessagesOptions,
  type ForkSessionOptions,
  type CanUseTool,
  type HookEvent,
  type HookCallbackMatcher,
  type Options,
  type PermissionMode,
  type PermissionResult,
  type PermissionUpdate,
  type SDKControlReloadPluginsResponse,
  type SlashCommand,
} from "@anthropic-ai/claude-agent-sdk";

// Internal session-options shape - the boundary between the orchestrator-
// facing `buildSdkOpts` and the SDK adapters. Defined here (not aliased to an
// SDK type) so adapter changes don't ripple into every caller. Every field is
// a valid SDK `Options` field, so `sessionOptsToV1` can spread it verbatim.
//
// `systemPrompt` uses the SDK's typed option (preset + append) rather than a
// raw `--append-system-prompt` CLI flag: the typed option travels inside the
// `initialize` control request over the child's stdin, so the multi-KB prompt
// never appears in the process argv (argv is world-readable via
// /proc/<pid>/cmdline and dumped wholesale by `systemctl status`).
export interface SdkSessionOptions {
  // The CLI runs in its own PID namespace (withAgentSpawn).
  isolate?: boolean;
  // The agent or run whose session it is (withAgentSpawn).
  owner?: string;
  // A resume through a runner host: the step the runner runs before it
  // starts the CLI (withAgentSpawn, server/engine-session-store.ts).
  prepare?: SessionFilesPrepare;
  // A resume through a runner host: the transcript the runner reads the
  // restored cost from after the prepare, and where its answer goes.
  costState?: CostStateRead;
  onRestoredCost?: (restoredCostUSD: number | null) => void;
  // A session: the key step's env file (withAgentSpawn,
  // server/backends/claude/engine-env.ts).
  claudeKeys?: ClaudeKeyStep;
  model: string;
  pathToClaudeCodeExecutable: string;
  systemPrompt?: Options["systemPrompt"];
  effort?: SdkEffortLevel;
  // The SDK's "flag settings" layer (`--settings`), typed straight off the
  // SDK so this stays a faithful subset. Carries CLAUDE_LAUNCH_SETTINGS;
  // a future writer must merge into it, never assign over it.
  settings?: Options["settings"];
  env?: { [key: string]: string | undefined };
  cwd: string;
  permissionMode: PermissionMode;
  allowDangerouslySkipPermissions?: boolean;
  hooks?: Partial<Record<HookEvent, HookCallbackMatcher[]>>;
  disallowedTools?: string[];
  canUseTool?: CanUseTool;
  // The member skill folder (server/member-skill-folder.ts). Claude reads
  // .claude/skills and .claude/commands of an additional directory through
  // its "project" setting source, which the session leaves on (settingSources
  // unset).
  additionalDirectories?: string[];
  // Below standard only (buildSdkOpts): the exact built-in tools, no setting
  // source, and no MCP server but the ones the session registers.
  tools?: string[];
  settingSources?: Options["settingSources"];
  strictMcpConfig?: boolean;
}
import type { ContentBlockParam } from "@anthropic-ai/sdk/resources/messages/messages.mjs";

import { errMessage } from "../../shared/errors.ts";
import {
  permissionAuditText,
  permissionInputSummary,
} from "../permission-audit.ts";
import {
  FAMILY_TO_MODEL,
  MODEL_FAMILIES,
  effortLevelsFor,
} from "../../shared/types.ts";
import type { ModelFamily } from "../../shared/types.ts";
import { officeAgentHost } from "../agent-host.ts";
import { loadClaudeIsomuxLabel, saveFile } from "../persistence.ts";
import {
  createSendOrder,
  deliveredNotices,
  folderDelivery,
  formatAttachmentLines,
  inlineImages,
  prepareDelivery,
  type AttachmentDelivery,
} from "../attachment-prompt.ts";
import { createSafetyHooksForEnv, type SafetyDenial } from "../safety-hooks.ts";
import { safetyDenialEvent } from "./safety-denial.ts";
import type { FolderConfinement } from "../safety-policy.ts";
import {
  belowStandard,
  claudeToolsForStop,
  stopHasFolder,
} from "../../shared/agent-access.ts";
import {
  claudeProjectDir,
  claudeStoredSessionState,
  claudeTranscriptRestoredCostUSD,
} from "../cwd-utils.ts";
import { claudeTranscriptPath } from "../claude-session-files.ts";
import { isSafeId, requireSafeId } from "../safe-id.ts";
import type { CostStateRead } from "../agent-runner/frames.ts";
import { CLAUDE_NATIVE_BIN } from "../engine-binaries.ts";
import {
  claudeProviderId,
  claudeSignInState,
  isClaudeCloudSelected,
  isClaudeCodeInstalled,
  limitedClaudeFamilies,
  withCloudModelDefaults,
} from "./claude-install-check.ts";

import type {
  ApprovalDecision,
  AttachmentSpec,
  Backend,
  BackendCapabilities,
  BackendModel,
  BackendSession,
  CommandRow,
  ContextUsage,
  CreateSessionOptions,
  ListModelsOptions,
  ModelOption,
  ForkSessionBeforeMessageResult,
  NormalizedEvent,
  LoginInstructions,
  NormalizedMessage,
  OneShotOptions,
  PermissionModeOption,
  SendReceipt,
  SessionPluginReload,
  StoredSessionState,
  SubscriptionUsageResult,
} from "./types.ts";
import type { AgentMcpServer } from "../mcp-servers.ts";
import { OneShotUsageLimitError } from "./one-shot-errors.ts";
import { isUsageLimitNotice } from "../stored-session-text.ts";
import { vendorReach } from "./vendor-reach.ts";
import {
  claudeAuthSignal,
  detectClaudeAuthError,
} from "./claude/auth-error.ts";
import {
  CLAUDE_USAGE_MIN_INTERVAL_MS,
  normalizeClaudeSubscriptionUsage,
  USAGE_LIMITS_ONLY,
} from "./claude/subscription-usage.ts";
import {
  translateSDKMessage,
  type ImageSink,
  type TranslateOptions,
} from "./claude/translate.ts";
import {
  ClaudeBackgroundTaskLevel,
  ClaudeUsageLimitTracker,
  TaskBreadcrumbTracker,
} from "./claude/task-tracking.ts";

// The terminal sign-out runs `claude` when the member has it on PATH, and
// otherwise the binary bundled with the Agent SDK, so it never needs an
// install.
// An isolated member's env runs the CLI of the member's runtime.
function loginCommand(env?: { [key: string]: string | undefined }): string {
  if (!isMemberEnv(env) && isClaudeCodeInstalled(env)) return "claude";
  const bin = hostForEnv(env).claudeBin();
  return /^[\w@%+=:,./-]+$/.test(bin)
    ? bin
    : `'${bin.replaceAll("'", `'"'"'`)}'`;
}

const CAPABILITIES: BackendCapabilities = {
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

// The SDK tool that asks the member to approve a plan and leave plan mode.
const EXIT_PLAN_MODE_TOOL = "ExitPlanMode";

const PERMISSION_MODES: PermissionModeOption[] = [
  { value: "default", label: "Default - prompt for each tool" },
  { value: "acceptEdits", label: "Accept edits automatically" },
  { value: "bypassPermissions", label: "Bypass all permissions" },
  { value: "auto", label: "Auto - Isomux decides via /resolve" },
];

// ClaudeSession and the backend module-level functions depend on these
// abstract interfaces, not on the raw SDK exports. Production wiring uses
// `realV1SdkClient` (backed by V1 `query()`); tests inject a `FakeSdkClient`
// via `createClaudeBackend(fakeClient)`.
//
// `SdkConversation.messages()` is a single AsyncIterable covering ALL turns of
// the conversation. V1's `query()` returns exactly that shape, so the adapter
// is a thin wrap.

export interface SdkConversation {
  /** One stream of SDK messages spanning every turn of the conversation. */
  messages(): AsyncIterable<SDKMessage>;
  /** Push a user message into the conversation. False: the conversation
   *  closed before the push. */
  send(msg: string | SDKUserMessage): Promise<void | false>;
  /** Tear down the conversation. Idempotent; never throws. */
  close(): void;
  /** Per-session context-usage breakdown for /context, or null when unavailable. */
  getContextUsage(): Promise<ContextUsage | null>;
  /** Plan-allowance usage of the signed-in claude.ai account (tri-state; see SubscriptionUsageResult). */
  getSubscriptionUsage(options?: {
    forceRefresh?: boolean;
  }): Promise<SubscriptionUsageResult>;
  /** The session's MCP servers now (no model turn), or null when unavailable. */
  getMcpServers?(): Promise<
    { name: string; status?: string; source?: string; tools?: number }[] | null
  >;
  /** Switch the live session's permission mode (Query.setPermissionMode). */
  setPermissionMode(mode: PermissionMode): Promise<void>;
  /** Load plugins again in the running process (Query.reloadPlugins). */
  reloadPlugins?(): Promise<SessionPluginReload>;
  /** The process's commands and skills (Query.initializationResult). */
  listCommands?(): Promise<CommandRow[]>;
  /** Resolves when the CLI exited or its start failed. Absent (a stand-in
   *  with no process): the end of messages() is the end. */
  readonly processEnded?: Promise<void>;
}

export interface SdkOneShotOptions {
  // As SdkSessionOptions.isolate.
  isolate?: boolean;
  prompt: string;
  model: string;
  pathToClaudeCodeExecutable: string;
  systemPrompt?: string;
  settings?: Options["settings"];
  env?: { [key: string]: string | undefined };
  // OneShotOptions.signal.
  signal?: AbortSignal;
}

// Backend-native memory is off in every isomux launch: isomux memory is the
// only memory an office agent has, so it carries over when the agent's backend
// changes. Without this the CLI reads and writes
// ~/.claude/projects/<sanitized-cwd>/memory/ on its own and injects
// that MEMORY.md into every session in the cwd.
//
// Why the typed setting and not CLAUDE_CODE_DISABLE_AUTO_MEMORY in env:
// Options.env REPLACES the child's environment instead of merging with
// process.env, and buildSdkOpts sets env only when the caller supplied one,
// so injecting a single variable would either wipe the inherited environment
// for env-less agents or freeze it into a build-time snapshot. The env var
// is also parsed for truthiness ("false" and "0" leave memory ON) and is
// undocumented, while `settings.autoMemoryEnabled` is the documented switch:
// "When false, Claude will not read from or write to the auto-memory
// directory". It lands in the flag-settings layer, which outranks
// ~/.claude/settings.json. The one thing that still beats it is an operator
// envFile setting CLAUDE_CODE_DISABLE_AUTO_MEMORY to an explicitly falsy
// value ("0"/"false"), which the CLI checks before settings.
const CLAUDE_MEMORY_OFF_SETTINGS: Extract<Options["settings"], object> = {
  autoMemoryEnabled: false,
};

// Use the flag-settings env layer so the CLI keeps the inherited environment.
// The umbrella switch also disables updates and plugin command-source runs;
// only vendor usage metrics and error reporting are disabled here. A session
// launch takes claudeLaunchSettings, which adds the WebFetch check below.
export const CLAUDE_LAUNCH_SETTINGS: Extract<Options["settings"], object> = {
  ...CLAUDE_MEMORY_OFF_SETTINGS,
  env: { DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1" },
};

// The host Claude Code calls at start on a gateway route.
export const CLAUDE_START_HOST = "api.anthropic.com";

// The routes on which Claude Code makes no start call to Anthropic.
const CLAUDE_OWN_ROUTES = new Set(["bedrock", "vertex", "foundry"]);

// Whether `env` selects a gateway URL: Anthropic's API through another host.
function claudeGatewayRoute(env: { [key: string]: string | undefined }) {
  const provider = claudeProviderId(env);
  return provider !== "anthropic" && !CLAUDE_OWN_ROUTES.has(provider);
}

// At boot: on a gateway route, start the probe of the start host, so the
// sessions the office resumes find its result.
export function primeClaudeStartProbe(env: {
  [key: string]: string | undefined;
}): void {
  if (claudeGatewayRoute(env)) vendorReach().reachNow(CLAUDE_START_HOST);
}

// The settings of a launch for the route `env` selects. Off the Anthropic
// route (Bedrock, Vertex, Foundry, a gateway URL), WebFetch skips its
// blocklist check, which sends each domain to api.anthropic.com and fails
// when an office's egress allows only its model route.
//
// A gateway URL still counts as Anthropic's own API to Claude Code, which
// calls api.anthropic.com at start (/api/claude_cli/bootstrap and the
// fast-mode status, with the gateway's API key) and waits for the bootstrap
// when a firewall drops the host: about 1.5 s at each SDK start, 10 s in
// `claude -p` (a refused host costs nothing). When the host is silent, the
// launch turns on CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, the bootstrap's
// only switch.
// Claude Code 2.1.332, read 2026-12-16, gates on it:
// - calls to Anthropic hosts, which fail anyway: bootstrap, fast-mode
//   status, preconnect, model catalog and capabilities, quota probe,
//   feedback and share, changelog, promos, claude.ai connectors, org memory,
//   Projects, DesignSync, artifacts, attachment upload, remote sessions and
//   bridge, vitals, claude.ai plugin search and downloads;
// - update checks (the office pins the binary);
// - interactive-UI reads a headless session never shows: PR and MR status
//   badges (gh, glab, git's saved sign-in), the terminal title;
// - auto mode's "sibling docs" read through gh;
// - fetching a marketplace plugin that is enabled but not yet installed.
//   Installed plugins still load.
function claudeLaunchSettings(env: {
  [key: string]: string | undefined;
}): Extract<Options["settings"], object> {
  if (claudeProviderId(env) === "anthropic") return CLAUDE_LAUNCH_SETTINGS;
  const settings = { ...CLAUDE_LAUNCH_SETTINGS, skipWebFetchPreflight: true };
  if (
    claudeGatewayRoute(env) &&
    vendorReach().reachNow(CLAUDE_START_HOST) === "silent"
  )
    settings.env = {
      ...settings.env,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    };
  return settings;
}

// Remote MCP servers for a session (server/mcp-servers.ts). Never part of
// SdkSessionOptions: the SDK puts the `mcpServers` option on the CLI's argv as
// --mcp-config, headers included. These go over the control channel with
// setMcpServers after query() starts, on create and on every resume.
export interface SdkMcpRegistration {
  agentId: string;
  servers: Record<
    string,
    { type: "http"; url: string; headers: Record<string, string> }
  >;
}

export interface SdkClient {
  createSession(
    opts: SdkSessionOptions,
    mcp?: SdkMcpRegistration,
  ): SdkConversation;
  resumeSession(
    sessionId: string,
    opts: SdkSessionOptions,
    mcp?: SdkMcpRegistration,
  ): SdkConversation;
  oneShotPrompt(opts: SdkOneShotOptions): Promise<string>;
  forkSession(
    sessionId: string,
    opts: ForkSessionOptions,
  ): Promise<{ sessionId: string }>;
  getSessionMessages(
    sessionId: string,
    opts?: GetSessionMessagesOptions,
  ): Promise<SessionMessage[]>;
}

// V1's `query()` consumes an AsyncIterable<SDKUserMessage> as its prompt and
// returns a single `Query` generator that spans all turns. `send()` pushes
// into the input iterable; `close()` ends the iterable + best-effort
// `interrupt()`s the query.

// Exported for test coverage of the passthrough + optional `resume` add-on.
// Internal otherwise. SdkSessionOptions is a strict subset of the SDK's
// `Options` (see the interface comment above) but for isolate, which goes to
// withAgentSpawn, so this is a plain spread by design. Do not translate
// `systemPrompt` into `extraArgs`: extraArgs is rendered onto the child's
// argv.
export function sessionOptsToV1(
  {
    isolate: _isolate,
    owner: _owner,
    prepare: _prepare,
    costState: _costState,
    onRestoredCost: _onRestoredCost,
    claudeKeys: _claudeKeys,
    ...opts
  }: SdkSessionOptions,
  resumeSessionId?: string,
): Options {
  return {
    ...opts,
    ...(resumeSessionId ? { resume: resumeSessionId } : {}),
  };
}

// Minimal pushable async iterable. Used as the `prompt` argument to
// `query()` so we can drive multi-turn conversations imperatively (each
// `send()` pushes a user message into the iterable; the SDK reads it on the
// next turn boundary).
export interface PushableInput<T> {
  iterable: AsyncIterable<T>;
  push(item: T): void;
  end(): void;
}

export function makePushableInput<T>(): PushableInput<T> {
  const queue: T[] = [];
  const waiters: Array<(v: IteratorResult<T>) => void> = [];
  let ended = false;
  return {
    iterable: {
      [Symbol.asyncIterator]() {
        return {
          next(): Promise<IteratorResult<T>> {
            if (queue.length > 0) {
              return Promise.resolve({ value: queue.shift()!, done: false });
            }
            if (ended) {
              return Promise.resolve({ value: undefined as never, done: true });
            }
            return new Promise((resolve) => {
              waiters.push(resolve);
            });
          },
        };
      },
    },
    push(item) {
      if (ended) return;
      if (waiters.length > 0) {
        const w = waiters.shift()!;
        w({ value: item, done: false });
      } else {
        queue.push(item);
      }
    },
    end() {
      if (ended) return;
      ended = true;
      while (waiters.length > 0) {
        const w = waiters.shift()!;
        w({ value: undefined as never, done: true });
      }
    },
  };
}

// A command row as isomux keeps it: `builtin` only when true.
function toCommandRow(command: SlashCommand): CommandRow {
  return {
    name: command.name,
    description: command.description,
    ...(command.aliases ? { aliases: command.aliases } : {}),
    ...(command.builtin ? { builtin: true } : {}),
  };
}

// Anything that satisfies our use of V1's `Query` interface. Lets tests stub
// `query()` without depending on the full SDK shape.
export interface V1QueryLike extends AsyncIterable<SDKMessage> {
  // Return type deliberately loose, like getContextUsage below: SDK 0.3.219
  // widened this to resolve with an interrupt receipt (`still_queued` message
  // uuids) instead of void. We ignore the value, so decoupling from the SDK's
  // exact shape keeps the next widening from breaking the build.
  interrupt(): Promise<unknown>;
  getContextUsage(): Promise<unknown>;
  // The structured data behind `/usage`. OPTIONAL and untyped on purpose:
  // the SDK ships it under a name that shouts it may change or vanish in any
  // release (usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET), so
  // isomux treats its very existence as a runtime question - if a future SDK
  // renames or drops it, the typeof check below turns the pill off instead of
  // failing the build or throwing at runtime.
  usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?: (opts?: {
    skipBehaviors?: boolean;
  }) => Promise<unknown>;
  // Optional so test stubs need not carry it.
  mcpServerStatus?: () => Promise<unknown>;
  setPermissionMode?: (mode: PermissionMode) => Promise<unknown>;
  setMcpServers?: (servers: SdkMcpRegistration["servers"]) => Promise<unknown>;
  reloadPlugins?: (options?: {
    holdOnCacheImpact?: boolean;
  }) => Promise<unknown>;
  initializationResult?: () => Promise<unknown>;
}

// How long an MCP status read may take (the post-turn read for the
// integrations list, and the status line after setMcpServers).
const MCP_STATUS_TIMEOUT_MS = 5_000;
// How long the first message waits for setMcpServers. The CLI answers once it
// has tried to connect the servers: about 1.5 s on a fresh session with the
// Anthropic API reachable (measured 2026-10-13).
const MCP_SET_TIMEOUT_MS = 10_000;

// One line with the name and status of each server Isomux set, read from the
// session once setMcpServers answers (an operator can see that the session
// reached them). The names are Isomux's own: no URL, header or error text.
async function logMcpStatus(
  q: V1QueryLike,
  mcp: SdkMcpRegistration,
): Promise<void> {
  if (typeof q.mcpServerStatus !== "function") return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const servers = await Promise.race([
      q.mcpServerStatus(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), MCP_STATUS_TIMEOUT_MS);
      }),
    ]);
    if (!Array.isArray(servers)) return;
    const ours = (servers as { name?: unknown; status?: unknown }[]).filter(
      (server) => typeof server.name === "string" && server.name in mcp.servers,
    );
    console.log(
      `[mcp] ${mcp.agentId} status: ${ours
        .map((server) => `${server.name as string}=${String(server.status)}`)
        .join(" ")}`,
    );
  } catch {
    // A status that cannot be read is not logged.
  } finally {
    clearTimeout(timer);
  }
}

// Registers the servers and settles within MCP_SET_TIMEOUT_MS, never with a
// rejection. The log names the servers only: the SDK's error text can carry
// the URL. The status line is not waited for.
export function registerMcpServers(
  q: V1QueryLike,
  mcp: SdkMcpRegistration | undefined,
  timeoutMs = MCP_SET_TIMEOUT_MS,
): Promise<void> | null {
  if (!mcp || Object.keys(mcp.servers).length === 0) return null;
  if (typeof q.setMcpServers !== "function") {
    console.warn(`[mcp] ${mcp.agentId}: this SDK cannot set MCP servers`);
    return null;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const set = q
    .setMcpServers(mcp.servers)
    .then((result) => {
      const errors =
        result && typeof result === "object"
          ? (result as { errors?: Record<string, unknown> }).errors
          : undefined;
      const failed = Object.keys(errors ?? {});
      if (failed.length > 0)
        console.warn(
          `[mcp] ${mcp.agentId}: could not connect ${failed.sort().join(", ")}`,
        );
      void logMcpStatus(q, mcp);
    })
    .catch(() => {
      console.warn(`[mcp] ${mcp.agentId}: setting the MCP servers failed`);
    });
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      console.warn(
        `[mcp] ${mcp.agentId}: setting the MCP servers did not answer in time`,
      );
      resolve();
    }, timeoutMs);
  });
  return Promise.race([set, timeout]).finally(() => clearTimeout(timer));
}

export function wrapV1Query(
  q: V1QueryLike,
  input: PushableInput<SDKUserMessage>,
  abortController: AbortController,
  // The setMcpServers call. Every message waits for it, so the first turn
  // already has the servers; they are pushed in the order they were sent.
  mcpReady?: Promise<void> | null,
): SdkConversation {
  let closed = false;
  // Throttle state for the experimental /usage call (see
  // CLAUDE_USAGE_MIN_INTERVAL_MS). Per conversation, which is the right scope:
  // the answer describes the account, and every conversation on this box is
  // asking about the same one, but a shared cache would need a lifetime story
  // nobody has asked for.
  let lastUsage: { atMs: number; result: SubscriptionUsageResult } | null =
    null;
  let usageInFlight: Promise<SubscriptionUsageResult> | null = null;
  return {
    messages(): AsyncIterable<SDKMessage> {
      return q;
    },
    async send(msg) {
      if (closed) return false;
      const userMsg: SDKUserMessage =
        typeof msg === "string"
          ? {
              type: "user",
              message: { role: "user", content: msg },
              parent_tool_use_id: null,
            }
          : msg;
      if (mcpReady) await mcpReady;
      if (closed) return false;
      input.push(userMsg);
    },
    close() {
      if (closed) return;
      closed = true;
      // End the input iterable first so `query()` sees no-more-input via the
      // normal exit path; then best-effort interrupt to abort any in-flight
      // tool execution. Both must be swallowed - `SdkConversation.close` is
      // documented "never throws", and feedSDKMessages relies on that. The
      // outer try guards a sync throw from `interrupt()` (SDK types say it
      // returns Promise<void>, but the contract here is stronger than the SDK
      // contract); the inner `.catch` handles a promise rejection.
      try {
        input.end();
      } catch {}
      try {
        q.interrupt().catch(() => {});
      } catch {}
      // Force the SDK subprocess to actually terminate. input.end() + interrupt()
      // unwind a healthy or idle turn cleanly, but a session closed mid-turn
      // (e.g. /clear during an active turn) can leave the `claude` child hung in
      // its read loop, never exiting - leaking ~165MB per agent. abortController
      // is the SDK's documented cancel lever ("when aborted, the query will stop
      // and clean up resources"), which tears the subprocess down. Best-effort
      // and swallowed: close() is documented "never throws".
      try {
        abortController.abort();
      } catch {}
    },
    async setPermissionMode(mode) {
      if (typeof q.setPermissionMode !== "function")
        throw new Error("This Claude SDK cannot change the permission mode.");
      await q.setPermissionMode(mode);
    },
    async getContextUsage(): Promise<ContextUsage | null> {
      try {
        // The single ingestion point for Claude fullness readings: the per-turn
        // sampler, GET .../context, and /context all reach the SDK through
        // here. The bundled CLI's numbers pass through untouched -- it reports
        // the window the session actually gets, which isomux can't derive.
        return (await q.getContextUsage()) as ContextUsage;
      } catch {
        return null;
      }
    },
    async reloadPlugins(): Promise<SessionPluginReload> {
      if (typeof q.reloadPlugins !== "function")
        throw new Error("This Claude SDK cannot reload plugins.");
      // The hold reports whether applying changes the session's tool list,
      // which costs the next turn its prompt cache. The reload applies
      // either way; the caller tells the member the cost.
      let response = (await q.reloadPlugins({
        holdOnCacheImpact: true,
      })) as SDKControlReloadPluginsResponse;
      const toolsChanged = response.held === true;
      if (toolsChanged)
        response = (await q.reloadPlugins()) as SDKControlReloadPluginsResponse;
      return {
        plugins: response.plugins.map((plugin) => ({
          name: plugin.name,
          path: plugin.path,
          ...(plugin.source ? { source: plugin.source } : {}),
        })),
        commands: response.commands.map(toCommandRow),
        toolsChanged,
        errorCount: response.error_count,
      };
    },
    async listCommands(): Promise<CommandRow[]> {
      if (typeof q.initializationResult !== "function")
        throw new Error("This Claude SDK cannot list commands.");
      const init = (await q.initializationResult()) as {
        commands: SlashCommand[];
      };
      return init.commands.map(toCommandRow);
    },
    async getMcpServers() {
      if (typeof q.mcpServerStatus !== "function") return null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        // A control request that never settles must not hold a closure per
        // turn, so the read gives up and reports nothing.
        const servers = (await Promise.race([
          q.mcpServerStatus(),
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), MCP_STATUS_TIMEOUT_MS);
          }),
        ])) as
          | {
              name: string;
              status?: string;
              scope?: string;
              source?: string;
              tools?: unknown;
            }[]
          | null;
        if (!Array.isArray(servers)) return null;
        // The status call names the origin `scope`; init names it `source`.
        // Of the tools only the count is kept: each entry carries
        // server-written descriptions and MCP Apps data.
        return servers.map((server) => {
          const source = server.source ?? server.scope;
          return {
            name: server.name,
            status: server.status,
            ...(source ? { source } : {}),
            ...(Array.isArray(server.tools)
              ? { tools: server.tools.length }
              : {}),
          };
        });
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    },
    async getSubscriptionUsage(options): Promise<SubscriptionUsageResult> {
      const usage = q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
      // Absent method = the SDK renamed or dropped the experimental API. That
      // is authoritative in its own way: we will never learn a number here, so
      // clear the pill rather than freeze whatever it last showed.
      if (typeof usage !== "function") return { kind: "unavailable" };
      // Serve the recent answer instead of paying for a fresh RPC, and
      // single-flight concurrent callers onto one request. The interval is
      // measured INITIATION to initiation: `now` is captured before the call
      // and stored in the throttle cache, so a slow response can't stretch the
      // gap to "RPC duration + 60s". observedAtMs is the later receipt time.
      const now = Date.now();
      if (
        !options?.forceRefresh &&
        lastUsage &&
        now - lastUsage.atMs < CLAUDE_USAGE_MIN_INTERVAL_MS
      ) {
        return lastUsage.result;
      }
      if (usageInFlight) {
        const result = await usageInFlight;
        return options?.forceRefresh && result.kind === "usage"
          ? { ...result, refreshed: true }
          : result;
      }
      const call: Promise<SubscriptionUsageResult> = (async () => {
        try {
          const normalized = normalizeClaudeSubscriptionUsage(
            await usage.call(q, USAGE_LIMITS_ONLY),
          );
          const result: SubscriptionUsageResult =
            normalized.kind === "usage"
              ? {
                  ...normalized,
                  observedAtMs: Date.now(),
                }
              : normalized;
          lastUsage = { atMs: now, result };
          return result;
        } catch {
          // A failed call teaches us nothing - the caller keeps whatever it
          // had. Deliberately NOT cached, so the next event retries.
          return { kind: "unknown" as const };
        }
      })().finally(() => {
        if (usageInFlight === call) usageInFlight = null;
      });
      usageInFlight = call;
      const result = await call;
      return options?.forceRefresh && result.kind === "usage"
        ? { ...result, refreshed: true }
        : result;
    },
  };
}

// One-shot text completion: no tools, no thinking, no filesystem context and
// no MCP servers. tools: [] also drops ToolSearch, so without
// strictMcpConfig the claude.ai connectors that finish connecting before the
// request load as full schemas (about +36k input tokens on sonnet,
// measured 2026-10-22).
export function oneShotQueryOptions({
  model,
  pathToClaudeCodeExecutable,
  systemPrompt,
  settings,
  env,
}: Omit<SdkOneShotOptions, "prompt">): Options {
  return {
    model,
    pathToClaudeCodeExecutable,
    tools: [],
    thinking: { type: "disabled" },
    settingSources: [],
    strictMcpConfig: true,
    cwd: "/tmp",
    ...(systemPrompt ? { systemPrompt } : {}),
    ...(settings ? { settings } : {}),
    ...(env ? { env } : {}),
  };
}

// The answer of a one-shot. A turn that ended on an API error (a usage limit,
// "Not logged in") is a "success" result with is_error true and the error
// text as its result: that throws, with the text, so the callers' auth
// detector still sees a sign-in notice. A usage-limit notice throws
// OneShotUsageLimitError.
export function oneShotResultText(result: SDKResultMessage | null): string {
  if (!result) {
    throw new Error("oneShotPrompt: stream ended without a result message");
  }
  if (result.subtype !== "success") {
    throw new Error(`oneShotPrompt failed: ${result.subtype}`);
  }
  if (result.is_error) {
    const message = `oneShotPrompt failed: ${result.result || "success with is_error"}`;
    if (result.result && isUsageLimitNotice(result.result))
      throw new OneShotUsageLimitError(message);
    throw new Error(message);
  }
  return result.result;
}

// The transcript, the two side files the CLI's sweep deletes with it, and
// the session's own folder (subagents, tool results).
function claudeSessionFiles(
  sessionId: string,
  opts: { cwd: string; env?: { [key: string]: string | undefined } },
): SessionFiles {
  const id = requireSafeId(sessionId);
  return {
    root: claudeProjectDir(opts.cwd, opts.env),
    entries: [
      `${id}.jsonl`,
      `${id}.ccr-tip.json`,
      `${id}.precompact.json`,
      `${id}/`,
    ],
  };
}

// The conversation with its process's end: messages() tells the watch when
// the stream is over.
function withProcess(
  conversation: SdkConversation,
  process: ClaudeProcessWatch,
): SdkConversation {
  return {
    ...conversation,
    async *messages() {
      try {
        yield* conversation.messages();
      } finally {
        process.queryEnded();
      }
    },
    processEnded: process.ended,
  };
}

export const realV1SdkClient: SdkClient = {
  createSession(opts, mcp) {
    const input = makePushableInput<SDKUserMessage>();
    // Threaded into close() so it can force the SDK subprocess to terminate
    // (see wrapV1Query.close); the SDK otherwise owns the child and exposes no
    // pid to kill.
    const abortController = new AbortController();
    const process = watchClaudeProcess();
    const q = query({
      prompt: input.iterable,
      options: process.watch(
        withAgentSpawn(
          { ...sessionOptsToV1(opts), abortController },
          {
            ...{ session: { owner: opts.owner }, isolate: opts.isolate },
            claudeKeys: opts.claudeKeys,
          },
        ),
      ),
    });
    return withProcess(
      wrapV1Query(q, input, abortController, registerMcpServers(q, mcp)),
      process,
    );
  },
  resumeSession(sessionId, opts, mcp) {
    const input = makePushableInput<SDKUserMessage>();
    const abortController = new AbortController();
    const process = watchClaudeProcess();
    const q = query({
      prompt: input.iterable,
      options: process.watch(
        withAgentSpawn(
          { ...sessionOptsToV1(opts, sessionId), abortController },
          {
            ...{ session: { owner: opts.owner }, isolate: opts.isolate },
            prepare: opts.prepare,
            costState: opts.costState,
            onRestoredCost: opts.onRestoredCost,
            claudeKeys: opts.claudeKeys,
          },
        ),
      ),
    });
    return withProcess(
      wrapV1Query(q, input, abortController, registerMcpServers(q, mcp)),
      process,
    );
  },
  async oneShotPrompt({ prompt, isolate, signal, ...opts }) {
    signal?.throwIfAborted();
    const abortController = new AbortController();
    const process = watchClaudeProcess();
    const q = query({
      prompt,
      options: process.watch(
        withAgentSpawn(
          { ...oneShotQueryOptions(opts), abortController },
          { ...{ session: {}, isolate } },
        ),
      ),
    });
    const stop = () => {
      abortController.abort();
      process.stop();
    };
    signal?.addEventListener("abort", stop, { once: true });
    let result: SDKResultMessage | null = null;
    try {
      for await (const msg of q) {
        if (msg.type === "result") {
          result = msg;
          break;
        }
      }
    } finally {
      process.queryEnded();
      // The caller counts the call as running until its process is gone.
      if (signal) await process.ended;
      signal?.removeEventListener("abort", stop);
    }
    return oneShotResultText(result);
  },
  forkSession(sessionId, opts) {
    return sdkForkSession(sessionId, opts);
  },
  getSessionMessages(sessionId, opts) {
    return sdkGetSessionMessages(sessionId, opts);
  },
};

// Concurrency notes:
//   - feedSDKMessages runs as a background task in the constructor. It pumps
//     translated NormalizedEvents into `buffer`, then resolves any waiter.
//   - handleCanUseTool fires from the SDK's event loop. It stores the SDK's
//     `resolve` in pendingApprovals and queues an approval_request event.
//   - stream() yields from `buffer` and parks on `resolveWake` when empty.
//   - approve() resolves the SDK-side `resolve` so the SDK proceeds.
//   - close() resolves any in-flight approvals with deny so the SDK and any
//     orchestrator-side awaiter both unblock.

// The servers as setMcpServers takes them, or undefined when there are none.
export function sdkMcpRegistration(
  agentId: string,
  servers: AgentMcpServer[] | undefined,
): SdkMcpRegistration | undefined {
  if (!servers || servers.length === 0) return undefined;
  return {
    agentId,
    servers: Object.fromEntries(
      servers.map((server) => [
        server.name,
        {
          type: "http" as const,
          url: server.url,
          headers: { ...server.headers },
        },
      ]),
    ),
  };
}

// The refusals of the safety hooks that wait for their tool result (task
// 0faacc4e). The SDK reports a PreToolUse refusal only as the result's text,
// so the hook reports it here, and the session shows it as a refused card
// (permission_denied) before that result. An entry goes at its result, at
// the SDK's own permission_denied for the call, and at close.
class SafetyDenials {
  private readonly byId = new Map<string, SafetyDenial>();
  readonly record = (denial: SafetyDenial): void => {
    this.byId.set(denial.toolUseId, denial);
  };
  take(toolUseId: string): SafetyDenial | undefined {
    const denial = this.byId.get(toolUseId);
    this.byId.delete(toolUseId);
    return denial;
  }
  clear(): void {
    this.byId.clear();
  }
}

// Exported for test injection; non-test consumers should go through
// `claudeBackend.createSession` / `claudeBackend.resumeSession`.
export class ClaudeSession implements BackendSession {
  private conversation: SdkConversation;
  private buffer: NormalizedEvent[] = [];
  private resolveWake: (() => void) | null = null;
  private ended = false;
  private closed = false;
  private readonly imageSink: ImageSink;
  // Per-session by construction: dies with the session, so tracked-task state
  // can never go stale across resume/swap (each new session gets a fresh one).
  private readonly taskTracker = new TaskBreadcrumbTracker();
  private readonly backgroundLevel = new ClaudeBackgroundTaskLevel();
  private readonly usageLimitTracker = new ClaudeUsageLimitTracker();
  // The translated CLI limit sentence, held until the turn's result says
  // whether a usage-limit stop replaces it.
  private heldLimitEvents: NormalizedEvent[] = [];
  private pendingApprovals = new Map<
    string,
    {
      resolve: (r: PermissionResult) => void;
      input: Record<string, unknown>;
      suggestions?: PermissionUpdate[];
    }
  >();
  private readonly streamEnd = Promise.withResolvers<void>();
  private readonly bypassPermissions: boolean;
  // The mode the session leaves plan mode to on /plan. Approving ExitPlanMode
  // needs no help: the CLI itself returns to the mode it was in before plan.
  private readonly baseMode: PermissionMode;
  // Last plan state the CLI reported (init/status permissionMode).
  private reportedPlanMode = false;
  // The member turned plan mode on (start planMode or setPlanMode). The
  // model can also enter plan mode itself (EnterPlanMode); that plan is not
  // the member's, so it gets main's handling and no plan_mode report.
  private memberPlanMode = false;
  // Set while the start-in-plan-mode request runs; send() waits for it so the
  // first message cannot reach the CLI before the mode change.
  private planModeReady: Promise<void> | null = null;

  // What settleInputs reads the stored conversation with.
  private readonly store: {
    sdkClient: SdkClient;
    cwd: string;
    env?: { [key: string]: string | undefined };
    sessionId?: string;
  };

  constructor(
    private readonly agentId: string,
    sdkClient: SdkClient,
    sdkOpts: SdkSessionOptions,
    resumeSessionId?: string,
    mcpServers?: AgentMcpServer[],
    planMode?: boolean,
    private readonly translateOptions: TranslateOptions = {},
    // Below standard: how attachments reach the agent (attachment-prompt.ts).
    private readonly attachmentDelivery?: AttachmentDelivery,
    // Filled by the safety hooks of sdkOpts (buildSdkOpts).
    private readonly denials: SafetyDenials = new SafetyDenials(),
  ) {
    this.store = {
      sdkClient,
      cwd: sdkOpts.cwd,
      env: sdkOpts.env,
      sessionId: resumeSessionId,
    };
    this.bypassPermissions = sdkOpts.permissionMode === "bypassPermissions";
    this.baseMode = sdkOpts.permissionMode ?? "default";
    this.imageSink = ({ data, mediaType, suggestedName }) =>
      saveFile(this.agentId, data, mediaType, suggestedName);
    const optsWithApproval: SdkSessionOptions = {
      ...sdkOpts,
      canUseTool: (toolName, input, callOpts) =>
        this.handleCanUseTool(toolName, input, callOpts),
    };
    const mcp = sdkMcpRegistration(agentId, mcpServers);
    this.conversation = resumeSessionId
      ? sdkClient.resumeSession(resumeSessionId, optsWithApproval, mcp)
      : sdkClient.createSession(optsWithApproval, mcp);
    void this.feedSDKMessages();
    // Entered after launch rather than through options.permissionMode, so
    // the CLI records the configured mode to return to on approval. A resumed
    // session does not keep plan mode; the orchestrator asks again.
    if (planMode) {
      this.memberPlanMode = true;
      this.planModeReady = this.conversation
        .setPermissionMode("plan")
        .catch((err) => {
          this.memberPlanMode = false;
          for (const ev of claudeAuthSignal(
            { kind: "system_text", text: errMessage(err) },
            this.translateOptions.provider,
          ))
            this.enqueue(ev);
          this.enqueue({ kind: "plan_mode", on: false });
        })
        .finally(() => {
          this.planModeReady = null;
        });
    }
  }

  async setPlanMode(on: boolean): Promise<void> {
    // Set before the request: the CLI's status report can arrive first.
    const previous = this.memberPlanMode;
    this.memberPlanMode = on;
    try {
      await this.conversation.setPermissionMode(on ? "plan" : this.baseMode);
    } catch (err) {
      this.memberPlanMode = previous;
      throw err;
    }
  }

  private observePlanMode(msg: SDKMessage) {
    if (msg.type !== "system") return;
    if (msg.subtype !== "init" && msg.subtype !== "status") return;
    const mode = (msg as { permissionMode?: unknown }).permissionMode;
    if (typeof mode !== "string") return;
    const on = mode === "plan";
    if (on === this.reportedPlanMode) return;
    this.reportedPlanMode = on;
    if (!this.memberPlanMode) return;
    // Leaving plan mode (an approved plan) ends the member's plan too.
    if (!on) this.memberPlanMode = false;
    this.enqueue({ kind: "plan_mode", on });
  }

  private async feedSDKMessages() {
    try {
      // The conversation iterable is a single stream across all turns; the
      // SDK adapter handles turn boundaries internally. We just
      // translate each message into NormalizedEvents and enqueue them. On
      // throw - typically subprocess exit, mid-stream abort, or transport
      // failure - if we initiated the close, exit quietly; otherwise emit a
      // normalized `error` event so the orchestrator can log + update state.
      // We MUST swallow here: feedSDKMessages runs as
      // `void this.feedSDKMessages()`, so an uncaught rejection becomes
      // unhandled and crashes the whole Bun process.
      for await (const msg of this.conversation.messages()) {
        this.observePlanMode(msg);
        // Before the translation: a stop it reports goes ahead of the
        // result's turn_completed, and replaces the CLI's limit sentence,
        // which names the server's time zone (agent-manager words the reset
        // for each reader). With no stop the sentence goes out as before.
        const limitSentence = ClaudeUsageLimitTracker.isLimitMessage(msg);
        const stop = this.usageLimitTracker.observe(msg);
        if (msg.type === "result") {
          if (stop.length > 0) this.heldLimitEvents = [];
          else this.flushHeldLimitEvents();
        }
        for (const ev of stop) this.enqueue(ev);
        for (const ev of translateSDKMessage(
          msg,
          this.imageSink,
          this.translateOptions,
        )) {
          // The SDK's own card for the call wins; a hook refusal's card goes
          // before the call's result.
          const denial =
            ev.kind === "permission_denied" || ev.kind === "tool_result"
              ? this.denials.take(ev.toolUseId)
              : undefined;
          const out =
            denial && ev.kind === "tool_result"
              ? [safetyDenialEvent(denial), ev]
              : [ev];
          for (const one of out) {
            if (limitSentence) this.heldLimitEvents.push(one);
            else this.enqueue(one);
          }
        }
        // Background-task lifecycle breadcrumbs ride after the message's
        // translated events (task_started for a tool arrives in a later SDK
        // message than the tool_use itself, so ordering is naturally correct).
        for (const ev of this.taskTracker.observe(msg)) {
          this.enqueue(ev);
        }
        for (const ev of this.backgroundLevel.observe(msg)) this.enqueue(ev);
      }
    } catch (err) {
      this.flushHeldLimitEvents();
      if (!this.closed) {
        for (const ev of claudeAuthSignal(
          { kind: "error", message: errMessage(err), engineDied: true },
          this.translateOptions.provider,
        ))
          this.enqueue(ev);
      }
    } finally {
      this.flushHeldLimitEvents();
      this.ended = true;
      this.streamEnd.resolve();
      this.wake();
    }
  }

  // A stream that ends before the result still shows the held sentence.
  private flushHeldLimitEvents() {
    const held = this.heldLimitEvents;
    this.heldLimitEvents = [];
    for (const ev of held) this.enqueue(ev);
  }

  private enqueue(ev: NormalizedEvent) {
    this.buffer.push(ev);
    this.wake();
  }

  private wake() {
    if (this.resolveWake) {
      const r = this.resolveWake;
      this.resolveWake = null;
      r();
    }
  }

  private handleCanUseTool(
    toolName: string,
    input: Record<string, unknown>,
    callOpts: Parameters<CanUseTool>[2],
  ): Promise<PermissionResult> {
    // ExitPlanMode in a plan the member asked for is the member's approval,
    // so it is asked even under bypassPermissions: allowing it here would run
    // the plan unseen.
    const memberApproval =
      toolName === EXIT_PLAN_MODE_TOOL && this.memberPlanMode;
    // A permissions.ask rule in the member's or the project's settings is
    // their own request for a prompt, so bypass does not answer it. The CLI
    // marks a plain ask rule with decisionReasonType "rule", which SDK
    // 0.3.322 passes at run time and 0.3.332 still leaves out of the
    // CanUseTool type.
    const askRule =
      callOpts.matchedAskRule !== undefined ||
      (callOpts as { decisionReasonType?: unknown }).decisionReasonType ===
        "rule";
    if (this.bypassPermissions && !memberApproval && !askRule) {
      // The CLI still asks under bypassPermissions for checks it treats as
      // bypass-immune, for example a Bash command its parser cannot read
      // ("Dangerous rm operation not ruled out"). Isomux's own safety hooks
      // already ran, so allow it and keep a record for maintainers only.
      const reason = callOpts.decisionReason
        ? ` (${JSON.stringify(permissionAuditText(callOpts.decisionReason))})`
        : "";
      console.warn(
        `[permission] ${this.agentId}: allowed a ${toolName} request that ` +
          `the Claude CLI asked about under bypassPermissions${reason}: ` +
          JSON.stringify(permissionInputSummary(toolName, input)),
      );
      return Promise.resolve({ behavior: "allow", updatedInput: input });
    }
    return new Promise<PermissionResult>((resolve) => {
      const approvalId = callOpts.toolUseID;
      // Several requests can be open at once: the SDK asks one at a time
      // within one agent, but parallel subagents each ask on their own. Each
      // has a distinct toolUseID. A second request with the SAME id should
      // not happen; deny the older one defensively.
      const existing = this.pendingApprovals.get(approvalId);
      if (existing) {
        try {
          existing.resolve({
            behavior: "deny",
            message: "Superseded by newer request.",
          });
        } catch {}
      }
      this.pendingApprovals.set(approvalId, {
        resolve,
        input,
        suggestions: callOpts.suggestions,
      });
      // The prompt shows no tool input, so the plan goes into the chat as an
      // agent message just before its approval request.
      if (toolName === EXIT_PLAN_MODE_TOOL && typeof input.plan === "string")
        this.enqueue({ kind: "assistant_text", text: input.plan });
      this.enqueue({
        kind: "approval_request",
        approvalId,
        toolName,
        input,
        title: callOpts.title ?? `Claude wants to use ${toolName}`,
        description: callOpts.description ?? callOpts.decisionReason,
        allowPersistentLabel:
          "Allow - and don't ask again for similar calls this session",
      });
      callOpts.signal.addEventListener(
        "abort",
        () => {
          const pending = this.pendingApprovals.get(approvalId);
          // The CLI cancels a pending request (control_cancel_request, for
          // example on interrupt). close() empties the map first, so a
          // session teardown reaches no request here.
          if (pending) {
            this.pendingApprovals.delete(approvalId);
            pending.resolve({ behavior: "deny", message: "Request aborted." });
            this.enqueue({ kind: "approval_withdrawn", approvalId });
          }
        },
        { once: true },
      );
    });
  }

  async *stream(): AsyncGenerator<NormalizedEvent, void> {
    while (true) {
      while (this.buffer.length > 0) {
        yield this.buffer.shift()!;
      }
      if (this.ended) return;
      await new Promise<void>((resolve) => {
        this.resolveWake = resolve;
      });
    }
  }

  // BackendSession.settleInputs (task de7a5f14).
  // The CLI keeps a streamed message's uuid on its transcript line, so the
  // ids found as user lines are saved. A process this session runs could
  // still take an input, so a resumed session answers only for the earlier
  // process's inputs: the caller asks after that process closed. A
  // transcript with no messages (the CLI may have swept it; the resume puts
  // it back) or a failed read cannot tell.
  async settleInputs(inputIds: string[]): Promise<Set<string> | null> {
    const { sdkClient, cwd, env, sessionId } = this.store;
    if (!sessionId) return null;
    try {
      const messages = await sdkClient.getSessionMessages(sessionId, {
        dir: cwd,
        sessionStore: claudeSessionStore(sessionId, cwd, env),
      });
      if (messages.length === 0) return null;
      const held = new Set(
        messages.filter((m) => m.type === "user").map((m) => m.uuid),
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
    // A member's agent at folder and web: every send waits for the one
    // before it, since a send with uploads first waits for their copies.
    if (this.attachmentDelivery?.kind === "member-copy") {
      const delivery = this.attachmentDelivery;
      return this.sendOrder(
        () => prepareDelivery(this.agentId, attachments ?? [], delivery),
        (prepared) => this.sendNow(text, attachments, prepared),
      );
    }
    return this.sendNow(text, attachments, this.attachmentDelivery);
  }

  private readonly sendOrder = createSendOrder();

  private async sendNow(
    text: string,
    attachments: AttachmentSpec[] | undefined,
    delivery: AttachmentDelivery | undefined,
  ): Promise<SendReceipt> {
    if (this.planModeReady) await this.planModeReady;
    // A new uuid per send: the CLI drops a message with a uuid it has, so a
    // resend must never reuse one.
    const uuid = randomUUID();
    const message: SDKUserMessage =
      attachments && attachments.length > 0
        ? buildClaudeUserMessage(this.agentId, text, attachments, delivery)
        : {
            type: "user",
            message: { role: "user", content: text },
            parent_tool_use_id: null,
          };
    const pushed = await this.conversation.send({ ...message, uuid });
    if (pushed === false) return { taken: false };
    // The CLI exited while the send waited (for the MCP servers).
    return this.ended ? { taken: false, inputId: uuid } : { inputId: uuid };
  }

  approve(approvalId: string, decision: ApprovalDecision): Promise<void> {
    const pending = this.pendingApprovals.get(approvalId);
    if (!pending) return Promise.resolve();
    this.pendingApprovals.delete(approvalId);
    let result: PermissionResult;
    switch (decision.kind) {
      case "allow_persistent": {
        // Scope suggested rules to the session so they don't leak across sessions.
        const sessionScoped = pending.suggestions?.map((s) => ({
          ...s,
          destination: "session" as const,
        }));
        result = {
          behavior: "allow",
          updatedInput: pending.input,
          updatedPermissions: sessionScoped,
        };
        break;
      }
      // The Claude backend never sets allowPrefixLabel, so the /resolve UX
      // never offers this option here. Handled anyway so the switch stays
      // exhaustive: a one-shot allow is the safe reading of "allow, and take
      // this rule too" from a backend that has no rule to take.
      case "allow_prefix":
      case "allow_once":
        result = { behavior: "allow", updatedInput: pending.input };
        break;
      case "deny":
        result = {
          behavior: "deny",
          message: decision.reason ?? "User denied.",
        };
        break;
    }
    pending.resolve(result);
    return Promise.resolve();
  }

  async abort(): Promise<void> {
    // Claude has no in-place interrupt RPC. Callers must check canAbortInPlace()
    // first; the orchestrator's hot-abort dispatch gates on that predicate so
    // this method is unreachable from the normal abort path. Throwing here
    // surfaces accidental direct calls instead of silently closing the session
    // (which would leave callers without a replacement).
    throw new Error(
      "ClaudeSession.abort() is unsupported - use close() + a replacement session, or check canAbortInPlace() before calling.",
    );
  }

  canAbortInPlace(): boolean {
    // The Claude SDK has no fine-grained interrupt RPC; aborts always close
    // the subprocess and require a replacement session.
    return false;
  }

  async getContextUsage(): Promise<ContextUsage | null> {
    return this.conversation.getContextUsage();
  }

  async getSubscriptionUsage(options?: {
    forceRefresh?: boolean;
  }): Promise<SubscriptionUsageResult> {
    return this.conversation.getSubscriptionUsage(options);
  }

  async getMcpServers(): Promise<
    { name: string; status?: string; source?: string; tools?: number }[] | null
  > {
    return (await this.conversation.getMcpServers?.()) ?? null;
  }

  async reloadPlugins(): Promise<SessionPluginReload> {
    if (!this.conversation.reloadPlugins)
      throw new Error("This Claude SDK cannot reload plugins.");
    return this.conversation.reloadPlugins();
  }

  async listCommands(): Promise<CommandRow[]> {
    if (!this.conversation.listCommands)
      throw new Error("This Claude SDK cannot list commands.");
    return this.conversation.listCommands();
  }

  processEnded(): Promise<void> {
    return this.conversation.processEnded ?? this.streamEnd.promise;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    // Resolve pending approvals with deny FIRST so any in-flight canUseTool
    // callback unblocks the SDK side - denying after close() would race the
    // already-tearing-down query and the resolves may become no-ops. Then
    // close the conversation so the message stream terminates cleanly.
    for (const [, pending] of this.pendingApprovals) {
      try {
        pending.resolve({ behavior: "deny", message: "Session closed." });
      } catch {}
    }
    this.pendingApprovals.clear();
    this.denials.clear();
    this.conversation.close();
  }
}

// Attachments are NEVER inlined - each becomes one path-notice text line via
// the shared attachment convention (server/attachment-prompt.ts); the agent
// opens files on demand (Read renders images and PDFs). This wrapper only
// puts the shared lines into the SDK's ContentBlockParam shape.

//
// Below standard (`delivery`) an agent cannot open a file in the office
// state: at chat and office an image goes inline and every other file is left
// out; at folder and web the notices name copies in the agent's folder.
function buildClaudeUserMessage(
  agentId: string,
  text: string,
  attachments: AttachmentSpec[],
  delivery?: AttachmentDelivery,
): SDKUserMessage {
  const content: ContentBlockParam[] = [];

  if (text) {
    content.push({ type: "text", text });
  }

  if (delivery?.kind === "inline-images") {
    for (const image of inlineImages(agentId, attachments))
      content.push({
        type: "image",
        source: {
          type: "base64",
          media_type: image.mediaType as
            "image/png" | "image/jpeg" | "image/gif" | "image/webp",
          data: image.data,
        },
      });
  }
  const lines = formatAttachmentLines(
    deliveredNotices(agentId, attachments, delivery),
  );
  if (lines.length > 0) {
    content.push({ type: "text", text: lines.join("\n") });
  }

  // Never emit an empty content array (shared contract with the Codex
  // backend, whose protocol rejects empty input outright).
  if (content.length === 0) {
    content.push({ type: "text", text: "" });
  }

  return {
    type: "user",
    message: { role: "user", content },
    parent_tool_use_id: null,
  };
}

// Shared by createSession / resumeSession. Pulls in safety-hooks, builds the
// typed systemPrompt / effort options, normalizes the model family.

function claudeModelForEnvironment(
  modelFamily: string,
  env: Record<string, string | undefined> = officeAgentHost().baseEnv(),
): string {
  // Passing an alias lets resolved cloud defaults and explicit family pins
  // apply to both turns and topic generation.
  if (isClaudeCloudSelected(env)) return modelFamily;
  return FAMILY_TO_MODEL[modelFamily as ModelFamily] ?? modelFamily;
}

// Tool-boundary delivery (internal-docs/steer-delivery-design.md). The SDK
// fires PostToolBatch once after every call in a tool batch has resolved and
// awaits it before the next model request, so a message returned here reaches
// the model inside the running turn and the tool that was running finishes
// untouched. Subagent batches (agent_id set) are skipped: the message is for
// the main thread. The callback is in-process and synchronous; any throw is
// answered with {} so the CLI never waits on it, and the generous timeout
// keeps the CLI's timeout path (which ends the session) out of reach.
const TOOL_BOUNDARY_HOOK_TIMEOUT_S = 60;

function toolBoundaryHooks(take: () => string | null): HookCallbackMatcher[] {
  return [
    {
      timeout: TOOL_BOUNDARY_HOOK_TIMEOUT_S,
      hooks: [
        async (input) => {
          if (input.hook_event_name !== "PostToolBatch" || input.agent_id)
            return {};
          let text: string | null;
          try {
            text = take();
          } catch {
            return {};
          }
          if (!text) return {};
          return {
            hookSpecificOutput: {
              hookEventName: "PostToolBatch",
              additionalContext: text,
            },
          };
        },
      ],
    },
  ];
}

// The session's refusal lines name the provider its env selects.
function claudeTranslateOptions(opts: CreateSessionOptions): TranslateOptions {
  return {
    provider: claudeProviderId(opts.env ?? officeAgentHost().baseEnv()),
  };
}

// The env every Claude launch hands the SDK: a copy of `env` (Options.env
// replaces the child's environment, so an env-less caller gets the host's
// whole one) with two additions. A value already in the env wins for each; an
// empty value counts as none, as in the SDK and the CLI.
//
// 1. CLAUDE_CODE_ARTIFACT=0, always: Isomux agents keep the claude.ai
//    Artifact tool off. The CLI turns it on for any entrypoint label but
//    sdk-*, so a label from a member's or the office's variable would turn it
//    on (task a7b44e26).
// 2. CLAUDE_CODE_ENTRYPOINT=isomux, while the owner's switch (office setting
//    claudeIsomuxLabel) is on. Without a label the SDK writes "sdk-ts", and
//    with it Anthropic counted the same work against the 5-hour limit about
//    twice as fast (task 11b5ef0c).
//
// Checked in the bundled CLI of agent SDK 0.3.293: a label other than sdk-*
// also makes the CLI treat the session as a non-SDK client.
// 1. The built-in claude-code-guide subagent joins the Agent tool's list.
// 2. Feedback survey and prompt gates open; they need the interactive UI,
//    which a stream session does not have.
// 3. EACCES/EPERM/EROFS on mkdir and open are no longer classed as expected
//    in the CLI's own error reporting, which isomux turns off.
// 4. The CLI stops sampling its child processes' memory.
// 5. The session file no longer marks the session as an SDK one, so it can
//    show in an interactive `claude --resume` list over the same config
//    folder. Isomux resumes by id.
// 6. Telemetry reads the entrypoint as "other"; the user agent names isomux.
// Recheck this list and the Artifact rule when the SDK is upgraded.
function claudeLaunchEnv(
  env: Record<string, string | undefined>,
  isomuxLabel: boolean,
): Record<string, string | undefined> {
  return {
    ...env,
    ...(isomuxLabel && !env.CLAUDE_CODE_ENTRYPOINT
      ? { CLAUDE_CODE_ENTRYPOINT: "isomux" }
      : {}),
    CLAUDE_CODE_ARTIFACT: env.CLAUDE_CODE_ARTIFACT || "0",
  };
}

function buildSdkOpts(
  opts: CreateSessionOptions,
  isomuxLabel: boolean,
  onDeny?: (denial: SafetyDenial) => void,
): SdkSessionOptions {
  const env = withCloudModelDefaults(opts.env ?? officeAgentHost().baseEnv());
  const model = claudeModelForEnvironment(opts.modelFamily, env);
  // A limited family (Sonnet 4.5 and Haiku 4.5 on Bedrock and Vertex) takes no
  // effort and no auto mode. Auto runs as default, the stricter mode, never as
  // bypassPermissions.
  const limited = limitedClaudeFamilies(env).includes(opts.modelFamily);
  const permissionMode =
    limited && opts.permissionMode === "auto" ? "default" : opts.permissionMode;
  const sdkOpts: SdkSessionOptions = {
    ...(opts.isolation === "session" ? { isolate: true } : {}),
    model,
    // permissionMode is `string` at the Backend boundary; narrow at the call site.
    permissionMode: permissionMode as PermissionMode,
    allowDangerouslySkipPermissions:
      permissionMode === "bypassPermissions" ? true : undefined,
    pathToClaudeCodeExecutable: CLAUDE_NATIVE_BIN,
    // "Default with additions": keep the claude_code base prompt and append
    // isomux's assembled prompt. The typed option travels over stdin (the
    // SDK's `initialize` control request), NOT argv - do not route the prompt
    // through extraArgs/CLI flags, which leaks it to `ps`/`systemctl status`.
    systemPrompt: {
      type: "preset",
      preset: "claude_code",
      append: opts.systemPrompt,
      // Render the prompt fresh on every launch, so edited instructions and
      // memory reach an agent when its session restarts. Every Claude launch
      // (create, resume, fork, edit) passes through here: a launch without
      // this flag brings back the prompt the session recorded at its first
      // message, with no error.
      snapshot: false,
    },
    // effort is `string` at the Backend boundary; upstream validateEffort
    // guarantees a Claude-legal level (narrower than shared EffortLevel,
    // which includes Codex-only values). Narrow at the call site, same
    // pattern as permissionMode.
    effort: limited ? undefined : (opts.effort as SdkEffortLevel),
    settings: claudeLaunchSettings(env),
    cwd: opts.cwd,
    hooks: opts.takeToolBoundaryMessage
      ? {
          ...createSafetyHooksForEnv(env, undefined, onDeny),
          PostToolBatch: toolBoundaryHooks(opts.takeToolBoundaryMessage),
        }
      : createSafetyHooksForEnv(env, undefined, onDeny),
    // AskUserQuestion has no usable UI in isomux: the canUseTool approval
    // shows only "Allow/Deny" without rendering the question text, and the
    // headless tool execution returns empty answers - which the agent then
    // rationalizes as "you accepted the defaults". Agents should ask
    // clarifying questions in plain chat instead.
    //
    // SendMessage and ListAgents reach other Claude sessions on the machine,
    // never office agents, so an agent that picks them to message a peer
    // fails (task 8660cc96). The cost: an agent cannot continue a subagent it
    // spawned; it spawns a new one.
    disallowedTools: ["AskUserQuestion", "SendMessage", "ListAgents"],
  };
  const confined = confinedToolsFor(opts);
  if (confined) {
    // Below standard (task e77304b1): the stop's exact built-in tools, no
    // settings, CLAUDE.md, skills or plugins from disk, and only the MCP
    // servers the office passes (the office /mcp). The hook keeps every tool
    // call to the stop and the files to the folder.
    sdkOpts.tools = confined.tools;
    sdkOpts.settingSources = [];
    sdkOpts.strictMcpConfig = true;
    sdkOpts.hooks = {
      ...sdkOpts.hooks,
      ...createSafetyHooksForEnv(env, confined.confine, onDeny),
    };
  } else if (opts.skillFolder) {
    sdkOpts.additionalDirectories = [opts.skillFolder];
  }
  sdkOpts.env = claudeLaunchEnv(env, isomuxLabel);
  sdkOpts.owner = opts.agentId;
  // The agent's commands get a variable key the engine leaves out back
  // through this file (engine-env.ts).
  sdkOpts.claudeKeys = claudeSessionKeyStep(
    hostForEnv(env).agentRoot(),
    opts.agentId,
  );
  return sdkOpts;
}

// The tools and the folder confinement of a session below standard, else
// null.
function confinedToolsFor(
  opts: CreateSessionOptions,
): { tools: string[]; confine: FolderConfinement } | null {
  const access = opts.access;
  if (!access || !belowStandard(access)) return null;
  return {
    tools: claudeToolsForStop(access) ?? [],
    confine: { access, folder: stopHasFolder(access) ? opts.cwd : null },
  };
}

function attachmentDeliveryFor(
  opts: CreateSessionOptions,
): AttachmentDelivery | undefined {
  const access = opts.access;
  if (!access || !belowStandard(access)) return undefined;
  return stopHasFolder(access)
    ? folderDelivery(opts.cwd, () => hostForEnv(opts.env))
    : { kind: "inline-images" };
}

// What the Claude backend reads at each launch. Tests pass their own.
export interface ClaudeBackendDeps {
  // The owner's switch that labels Claude agents as Isomux traffic
  // (office setting claudeIsomuxLabel).
  isomuxLabel?: () => boolean;
}

export function createClaudeBackend(
  sdkClient: SdkClient = realV1SdkClient,
  deps: ClaudeBackendDeps = {},
): Backend {
  // Read at each launch: a change reaches sessions that start after it.
  const isomuxLabel = deps.isomuxLabel ?? loadClaudeIsomuxLabel;
  return {
    capabilities: CAPABILITIES,
    toolBoundaryDelivery: true,
    engineTurns: true,
    inTurnBackgroundEndGetsOwnTurn: true,
    planMode: true,

    getModelOptions(): ModelOption[] {
      return MODEL_FAMILIES.map((m) => ({ value: m.family, label: m.label }));
    },

    getPermissionModes(): PermissionModeOption[] {
      return PERMISSION_MODES;
    },

    async listModels(_opts: ListModelsOptions): Promise<BackendModel[]> {
      // Claude has no runtime model-discovery API: the family list is static
      // and identical across auth tiers. Promote MODEL_FAMILIES to the
      // BackendModel shape so the UI can render Claude through the same
      // fetched-list path it uses for Codex. Effort filtering is a
      // family-level rule from effortLevelsFor.
      return MODEL_FAMILIES.map((m, i) => ({
        id: m.family,
        label: m.label,
        isDefault: i === 0,
        hidden: false,
        supportedEfforts: effortLevelsFor("claude", m.family).map((e) => ({
          level: e.level,
        })),
      }));
    },

    createSession(opts: CreateSessionOptions): BackendSession {
      const denials = new SafetyDenials();
      return new ClaudeSession(
        opts.agentId,
        sdkClient,
        buildSdkOpts(opts, isomuxLabel(), denials.record),
        undefined,
        opts.mcpServers,
        opts.planMode,
        claudeTranslateOptions(opts),
        attachmentDeliveryFor(opts),
        denials,
      );
    },

    resumeSession(
      sessionId: string,
      opts: CreateSessionOptions,
    ): BackendSession {
      const denials = new SafetyDenials();
      const sdkOpts = buildSdkOpts(opts, isomuxLabel(), denials.record);
      // Claude Code's sweep, a few seconds after a process starts, takes
      // any transcript past cleanupPeriodDays, the one it resumes too: the
      // session's files go back from the store and are touched before the
      // CLI starts. A runner host runs the step as its own user.
      const files = claudeSessionFiles(sessionId, opts);
      const prepare: SessionFilesPrepare = {
        ...files,
        store: opts.engineSessionStore ?? null,
      };
      // The cost the CLI restores is read where and when the CLI reads it:
      // on the agent's host, after the step, before the CLI starts. A
      // runner answers it in its spawn reply, before the CLI's output.
      const costState: CostStateRead = {
        path: claudeTranscriptPath(files.root, requireSafeId(sessionId)),
        sessionId,
      };
      if (hostForEnv(opts.env).kind === "runner") {
        sdkOpts.prepare = prepare;
        if (opts.onRestoredCost) {
          sdkOpts.costState = costState;
          sdkOpts.onRestoredCost = opts.onRestoredCost;
        }
      } else {
        prepareResume(prepare);
        opts.onRestoredCost?.(
          claudeTranscriptRestoredCostUSD(costState.path, sessionId),
        );
      }
      return new ClaudeSession(
        opts.agentId,
        sdkClient,
        sdkOpts,
        sessionId,
        opts.mcpServers,
        opts.planMode,
        claudeTranslateOptions(opts),
        attachmentDeliveryFor(opts),
        denials,
      );
    },

    // A transcript with no conversation entry (a process killed during its
    // first turn) is "empty"; anything else is trusted, and the SDK surfaces
    // any other resume error when it starts. Never "missing": see
    // claudeStoredSessionState.
    // An isolated member's transcripts are read through their host, which
    // these sync checks cannot wait for: trusted. The CLI's error at resume
    // then drops the id (agent-manager recoverGoneSession), for a gone
    // or an empty transcript, as for an office agent's gone transcript. Proved by the rig case in
    // member-rig.integration.test.ts, "recovers a member's agent whose
    // stored conversation is gone or empty, and treats a signed-out member
    // Codex as an office one".
    inspectStoredSession(sessionId, opts): StoredSessionState {
      // No session has such an id, for either user.
      if (!isSafeId(sessionId)) return "empty";
      if (isMemberEnv(opts.env)) return "durable";
      return claudeStoredSessionState(opts.cwd, sessionId, opts.env);
    },

    sessionFiles: claudeSessionFiles,

    // A missing transcript is the engine's to answer: its "No conversation
    // found" drops the id and starts a new conversation (agent-manager
    // recoverGoneSession), after the resume step put back what the store
    // had.
    checkSessionResumable(): LogMessage | null {
      return null;
    },

    async forkSessionBeforeMessage(
      sessionId: string,
      targetMessageId: string | null,
      access?: import("./types.ts").SessionAccessOptions,
    ): Promise<ForkSessionBeforeMessageResult> {
      // Find target's position in the transcript so we can decide between
      // fresh-session (target is the first user message) and a real fork at
      // the predecessor uuid. The SDK call is cheap and side-effect-free.
      //
      // firstUserIdx update MUST run before the target-match break, otherwise
      // when target itself is the first user message (especially target at
      // index 0) firstUserIdx stays -1 and the fresh-vs-fork decision below
      // misroutes to fork (with a -1 predecessor index).
      const cwd = access?.cwd ?? process.cwd();
      const options = {
        dir: cwd,
        sessionStore: claudeSessionStore(sessionId, cwd, access?.env),
      };
      const messages = await sdkClient.getSessionMessages(sessionId, options);
      if (targetMessageId === null) {
        // Keep the whole transcript. An empty one has nothing to copy.
        if (messages.length === 0) return { kind: "fresh" };
        const result = await sdkClient.forkSession(sessionId, options);
        return {
          kind: "fork",
          sessionId: result.sessionId,
          forkedFromSessionId: sessionId,
        };
      }
      let targetIdx = -1;
      let firstUserIdx = -1;
      for (let i = 0; i < messages.length; i++) {
        const m = messages[i];
        if (firstUserIdx === -1 && m.type === "user") firstUserIdx = i;
        if (m.uuid === targetMessageId) {
          targetIdx = i;
          break;
        }
      }
      if (targetIdx === -1) {
        throw new Error(
          "forkSessionBeforeMessage: target message not found in session",
        );
      }
      if (targetIdx === firstUserIdx) {
        // First user message: no predecessor to fork at. Return fresh - the
        // orchestrator will create a brand-new session, semantically unrelated
        // to the old one.
        return { kind: "fresh" };
      }
      const predecessorUuid = messages[targetIdx - 1].uuid;
      const result = await sdkClient.forkSession(sessionId, {
        upToMessageId: predecessorUuid,
        ...options,
      });
      return {
        kind: "fork",
        sessionId: result.sessionId,
        forkedFromSessionId: sessionId,
      };
    },

    async getSessionMessages(
      sessionId: string,
      cwd: string,
      access?: import("./types.ts").SessionAccessOptions,
    ): Promise<NormalizedMessage[]> {
      const messages = await sdkClient.getSessionMessages(sessionId, {
        dir: cwd,
        sessionStore: claudeSessionStore(sessionId, cwd, access?.env),
      });
      const out: NormalizedMessage[] = [];
      for (const m of messages) {
        // SessionMessage.type is user/assistant/system (no "result"); narrow
        // to those for the orchestrator's edit-message matching.
        if (m.type !== "user" && m.type !== "assistant" && m.type !== "system")
          continue;
        out.push({
          uuid: m.uuid,
          role: m.type,
          text: flattenSessionMessageText(m),
        });
      }
      return out;
    },

    async oneShotPrompt(prompt: string, opts: OneShotOptions): Promise<string> {
      // One-shot text completion: no tools, no extended thinking, no
      // filesystem context. The earlier `permissionMode: "plan"` config added
      // a planning system prompt + adaptive thinking, which produced
      // 200+-token outputs, ~10s+ latency, and a 20%-ish rate of the model
      // roleplaying as an agent attempting the conversation's task. The
      // adapter sets tools:[] / thinking:disabled / settingSources:[] /
      // strictMcpConfig / cwd:"/tmp" to keep this a pure single-turn label task.
      const env = withCloudModelDefaults(
        opts.env ?? officeAgentHost().baseEnv(),
      );
      const model = claudeModelForEnvironment(opts.modelFamily, env);
      return sdkClient.oneShotPrompt({
        prompt,
        model,
        pathToClaudeCodeExecutable: CLAUDE_NATIVE_BIN,
        systemPrompt: opts.systemPrompt,
        // settingSources: [] skips the filesystem layers but not the
        // built-in default (auto-memory ON), so the flag layer is needed
        // here too or the /tmp cwd gets its own memory folder.
        settings: claudeLaunchSettings(env),
        env: claudeLaunchEnv(env, isomuxLabel()),
        ...(opts.isolation === "session" ? { isolate: true } : {}),
        ...(opts.signal ? { signal: opts.signal } : {}),
      });
    },

    detectAuthError(text: string): boolean {
      return detectClaudeAuthError(text);
    },

    async getLoginInstructions(opts?: {
      env?: { [key: string]: string | undefined };
    }): Promise<LoginInstructions> {
      // Short-circuit: if the office is already signed in (credentials.json
      // present, a macOS Keychain login, API key, or cloud provider selected),
      // the user can /clear a dead session - no walkthrough needed. Symmetric
      // with Codex's signed-in hint. The check honors the agent's merged
      // env, as the engine gets it: a key from the Model providers page
      // counts as authed, a variable key alone does not (engine-env.ts). An
      // "unknown" answer gets the walkthrough below.
      if ((await claudeSignInState(opts?.env)) === "signed_in") {
        return {
          kind: "already_authed",
          cardEligible: false,
          text: logMsg("systemEntries.loginInstructions.claudeSignedIn"),
        };
      }
      // The walkthrough points to Integrations, never to a terminal sign-in
      // (task f92efc92).
      return {
        kind: "login",
        cardEligible: true,
        text: logMsg("systemEntries.loginInstructions.claude"),
      };
    },

    logoutCommand(opts?: {
      env?: { [key: string]: string | undefined };
    }): string {
      return `${loginCommand(opts?.env)} auth logout`;
    },
  };
}

export const claudeBackend: Backend = createClaudeBackend();

// Flatten a session-store message's content into a plain text string. Used by
// getSessionMessages so the orchestrator's editMessage matching can be a
// straight content-equality check.
function flattenSessionMessageText(m: SessionMessage): string {
  const msg = m.message as { content?: unknown } | null | undefined;
  const content = msg?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (b: {
        type?: string;
        text?: unknown;
      }): b is { type: "text"; text: string } =>
        b?.type === "text" && typeof b.text === "string",
    )
    .map((b) => b.text)
    .join("");
}
