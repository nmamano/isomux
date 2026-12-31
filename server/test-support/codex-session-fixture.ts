// The fixture of the Codex session tests (backends/codex/*.test.ts), the T2
// adapter-contract tier.
//
// They freeze the Codex App Server -> NormalizedEvent translation by driving
// the REAL CodexSession with curated JSON-RPC provider events through a fake
// transport (CodexTransport, injected via CodexSessionInitOpts.client). Zero
// subprocess, zero LLM: plain `bun test` runs these always. The live
// end-to-end smoke lives in server/backends/live-smoke.test.ts (T3, opt-in).
//
// Fixtures are deliberately minimal - the smallest event stream that exercises
// each translation branch. They are expected to break on Codex SDK/protocol
// bumps; keeping them small keeps a refresh cheap (see
// internal-docs/generic-runtime-refactor.md, Testing strategy -> test tiers).
// Observation is always through the public CodexSession.stream(); we never call
// the private handlers directly, so these exercise the same callback wiring
// production uses (transport.onNotification / onServerRequest / onStderr /
// onExit -> handle* -> enqueue -> stream).

import { expect } from "bun:test";
import { rmSync } from "fs";
import {
  CodexSession,
  type CodexSessionInitOpts,
} from "../backends/codex/session.ts";
import type { CodexTransport } from "../backends/codex/transport.ts";
import type {
  JsonRpcId,
  JsonRpcNotification,
  JsonRpcRequest,
  NotificationHandler,
  ServerRequestHandler,
} from "../backends/codex/client.ts";
import type { InitializeParams } from "../backends/codex/_generated/InitializeParams.ts";
import type { InitializeResponse } from "../backends/codex/_generated/InitializeResponse.ts";
import type { NormalizedEvent } from "../backends/types.ts";
import type { CodexSafetyHookIdentity } from "../backends/codex/safety-hook-install.ts";

export const FIXTURE_THREAD_ID = "thread-fixture-1";

// The codexErrorInfo kinds that take the usage-limit path. Codex 0.172
// reports API spend limits by scope (codex PR #62329); 0.170 sent the
// project and organization ones as usageLimitExceeded. 0.179 adds the
// gateway's own spend limit.
export const CODEX_LIMIT_KINDS = [
  "usageLimitExceeded",
  "apiKeySpendLimitExceeded",
  "projectSpendLimitExceeded",
  "organizationSpendLimitExceeded",
  "gatewaySpendLimitExceeded",
];

// ---------------------------------------------------------------------------
// FakeCodexTransport - curated-event driver for the real adapter.
//
// Implements ONLY the production CodexTransport surface. The fire* / record
// helpers below are test-only and intentionally kept off the interface so the
// production contract stays clean.
// ---------------------------------------------------------------------------
export class FakeCodexTransport implements CodexTransport {
  started = false;
  closed = false;
  threadId = FIXTURE_THREAD_ID;
  // When set, request("thread/start") rejects so we can exercise the
  // bootstrap-failure deferral path.
  bootstrapError: Error | null = null;
  // thread/resume answers with this collaborationMode (the thread's stored
  // mode); thread/settings/update rejects when the error is set.
  resumeCollaborationMode: unknown = null;
  // thread/start and thread/resume answer with this modelProvider when set.
  modelProvider: string | null = null;
  // thread/resume answers with this thread.path (the rollout file).
  resumePath: string | null = null;
  // When set, request("thread/inject_items") rejects with it.
  injectItemsError: Error | null = null;
  settingsUpdateError: Error | null = null;
  // When set, request("turn/steer") rejects with it (codex refuses the steer).
  turnSteerError: Error | null = null;
  // When set, request("skills/extraRoots/set") rejects with it (a Codex
  // without the method).
  extraRootsError: Error | null = null;
  // account/rateLimits/read: resolves with this payload, or rejects when the
  // error is set (unauthenticated / API-key-only logins).
  rateLimitsReadResponse: unknown = null;
  rateLimitsReadError: Error | null = null;
  // When set, the read parks until releaseRateLimitsRead() - lets a test slip
  // a notification in while the request is in flight.
  holdRateLimitsRead = false;
  private rateLimitsReadGate: (() => void) | null = null;
  holdTurnStart = false;
  turnStartPending = false;
  private turnStartGate: ((err?: Error) => void) | null = null;
  readonly requests: { method: string; params?: unknown }[] = [];
  readonly errorResponses: {
    id: JsonRpcId;
    code: number;
    message: string;
  }[] = [];
  // Discovery below Standard (task e77304b1). config/read answers this, or
  // rejects with it when it is an Error; skills/list answers the function of
  // its params, or rejects. The defaults are a member with nothing installed.
  configReadResult: unknown = {
    config: { mcp_servers: {} },
    origins: {},
    layers: null,
  };
  skillsListResult: ((params: { cwds?: string[] }) => unknown) | Error = (
    params,
  ) => ({
    data: (params.cwds ?? []).map((cwd) => ({ cwd, skills: [], errors: [] })),
  });
  // What start() resolves to: the installed hook's identity (task 00f25e1e).
  startResult: CodexSafetyHookIdentity | null = null;
  // When set, start() rejects with it (the safety preflight refused).
  startError: Error | null = null;

  private notificationHandler: NotificationHandler | null = null;
  private serverRequestHandler: ServerRequestHandler | null = null;
  private stderrHandler: ((chunk: string) => void) | null = null;
  private exitHandler:
    ((code: number | null, signal: NodeJS.Signals | null) => void) | null =
    null;

  // ----- CodexTransport (production surface) -----
  // The options of each start (task 8db21c8b: isolate).
  readonly startOptions: ({ isolate?: boolean } | undefined)[] = [];
  start(options?: {
    isolate?: boolean;
  }): Promise<CodexSafetyHookIdentity | null> {
    this.started = true;
    this.startOptions.push(options);
    if (this.startError) return Promise.reject(this.startError);
    return Promise.resolve(this.startResult);
  }

  initialize(_params: InitializeParams): Promise<InitializeResponse> {
    return Promise.resolve({
      userAgent: "fake-codex",
      codexHome: "/tmp/fake-codex-home",
      platformFamily: "unix",
      platformOs: "linux",
    });
  }

  request<T = unknown>(method: string, params?: unknown): Promise<T> {
    this.requests.push({ method, params });
    if (method === "thread/start" || method === "thread/resume") {
      if (this.bootstrapError) return Promise.reject(this.bootstrapError);
      return Promise.resolve({
        thread: { id: this.threadId },
        ...(this.modelProvider !== null
          ? { modelProvider: this.modelProvider }
          : {}),
        ...(method === "thread/resume"
          ? {
              collaborationMode: this.resumeCollaborationMode,
              thread: { id: this.threadId, path: this.resumePath },
            }
          : {}),
      } as T);
    }
    if (method === "config/read")
      return this.configReadResult instanceof Error
        ? Promise.reject(this.configReadResult)
        : Promise.resolve(this.configReadResult as T);
    if (method === "skills/list")
      return this.skillsListResult instanceof Error
        ? Promise.reject(this.skillsListResult)
        : Promise.resolve(
            this.skillsListResult((params ?? {}) as { cwds?: string[] }) as T,
          );
    if (method === "thread/inject_items" && this.injectItemsError)
      return Promise.reject(this.injectItemsError);
    if (method === "thread/settings/update" && this.settingsUpdateError)
      return Promise.reject(this.settingsUpdateError);
    if (method === "turn/steer" && this.turnSteerError)
      return Promise.reject(this.turnSteerError);
    if (method === "skills/extraRoots/set" && this.extraRootsError)
      return Promise.reject(this.extraRootsError);
    if (method === "turn/start" && this.holdTurnStart) {
      this.turnStartPending = true;
      return new Promise<T>((resolve, reject) => {
        this.turnStartGate = (err) => (err ? reject(err) : resolve({} as T));
      });
    }
    if (method === "account/rateLimits/read") {
      if (this.rateLimitsReadError)
        return Promise.reject(this.rateLimitsReadError);
      if (!this.holdRateLimitsRead) {
        return Promise.resolve(this.rateLimitsReadResponse as T);
      }
      return new Promise<T>((resolve) => {
        this.rateLimitsReadGate = () =>
          resolve(this.rateLimitsReadResponse as T);
      });
    }
    // turn/start, turn/interrupt, etc.: resolve with an empty payload.
    return Promise.resolve({} as T);
  }

  // Answers the held turn/start: resolves it, or rejects it with err.
  releaseTurnStart(err?: Error): void {
    const release = this.turnStartGate;
    this.turnStartGate = null;
    this.holdTurnStart = false;
    this.turnStartPending = false;
    release?.(err);
  }

  respondWithError(id: JsonRpcId, code: number, message: string): void {
    this.errorResponses.push({ id, code, message });
  }

  onNotification(handler: NotificationHandler): () => void {
    this.notificationHandler = handler;
    return () => {
      this.notificationHandler = null;
    };
  }

  onServerRequest(handler: ServerRequestHandler): () => void {
    this.serverRequestHandler = handler;
    return () => {
      this.serverRequestHandler = null;
    };
  }

  onStderr(handler: (chunk: string) => void): () => void {
    this.stderrHandler = handler;
    return () => {
      this.stderrHandler = null;
    };
  }

  onExit(
    handler: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): () => void {
    this.exitHandler = handler;
    return () => {
      this.exitHandler = null;
    };
  }

  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }

  // ----- test drivers (NOT part of CodexTransport) -----
  fireNotification(method: string, params?: unknown): void {
    if (!this.notificationHandler) throw new Error("no notification handler");
    const n: JsonRpcNotification = {
      method,
      ...(params !== undefined ? { params } : {}),
    };
    this.notificationHandler(n);
  }

  fireServerRequest(req: JsonRpcRequest): Promise<unknown> {
    if (!this.serverRequestHandler)
      throw new Error("no server-request handler");
    return this.serverRequestHandler(req);
  }

  fireStderr(chunk: string): void {
    if (!this.stderrHandler) throw new Error("no stderr handler");
    this.stderrHandler(chunk);
  }

  fireExit(code: number | null, signal: NodeJS.Signals | null = null): void {
    if (!this.exitHandler) throw new Error("no exit handler");
    this.exitHandler(code, signal);
  }

  rateLimitsReadParked(): boolean {
    return this.rateLimitsReadGate !== null;
  }

  releaseRateLimitsRead(): void {
    const gate = this.rateLimitsReadGate;
    this.rateLimitsReadGate = null;
    gate?.();
  }

  interruptCount(): number {
    return this.requests.filter((r) => r.method === "turn/interrupt").length;
  }
}

// ---------------------------------------------------------------------------
// Harness helpers
// ---------------------------------------------------------------------------
export const DEFAULT_OPTS = {
  agentId: "test-agent",
  cwd: "/tmp",
  systemPrompt: "",
  modelFamily: "gpt-5.5",
  effort: "",
  // The one mode whose start asks Codex nothing before the thread. The others
  // read the approvals reviewer first (session-bootstrap.test.ts).
  permissionMode: "never",
};

// Each test file passes closeCodexSessions to its own afterAll: it closes the
// sessions so their stream() generators unblock, and removes the temp source
// dirs (image fixtures). It empties both lists, since test files that share a
// process share this module.
const liveSessions: CodexSession[] = [];
export const tempDirs: string[] = [];
export function closeCodexSessions(): void {
  for (const s of liveSessions.splice(0)) {
    try {
      s.close();
    } catch {
      // ignore
    }
  }
  for (const d of tempDirs.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

export function start(
  fake: FakeCodexTransport = new FakeCodexTransport(),
  overrides: Partial<CodexSessionInitOpts> = {},
): {
  session: CodexSession;
  fake: FakeCodexTransport;
  it: AsyncIterator<NormalizedEvent>;
} {
  const session = new CodexSession({
    ...DEFAULT_OPTS,
    ...overrides,
    client: fake,
  });
  liveSessions.push(session);
  return { session, fake, it: session.stream() };
}

export function retryClock(label = "retry") {
  const pending: Array<{
    delayMs: number;
    run: () => void;
    cancelled: boolean;
  }> = [];
  return {
    pending,
    scheduleRetry(delayMs: number, run: () => void) {
      const timer = { delayMs, run, cancelled: false };
      pending.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    async runNext() {
      const timer = pending.find((entry) => !entry.cancelled);
      if (!timer) throw new Error(`no pending ${label} timer`);
      timer.cancelled = true;
      timer.run();
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

// Advance past bootstrap (consume system_init) and return the live iterator.
export async function bootstrapped(
  fake?: FakeCodexTransport,
  overrides?: Partial<CodexSessionInitOpts>,
): Promise<{
  session: CodexSession;
  fake: FakeCodexTransport;
  it: AsyncIterator<NormalizedEvent>;
}> {
  const ctx = start(fake, overrides);
  expectKind(await nextEvent(ctx.it, "system_init"), "system_init");
  return ctx;
}

// Fire an `item/completed` notification carrying a ThreadItem (the most common
// fixture). `threadId` exercises the per-thread filter when set.
export function fireItem(
  fake: FakeCodexTransport,
  item: Record<string, unknown>,
  threadId?: string,
): void {
  fake.fireNotification(
    "item/completed",
    threadId !== undefined ? { item, threadId } : { item },
  );
}

// Read the next event with a timeout so a missing event fails fast and legibly
// instead of hanging the suite. Everything the fake fires is synchronous, so
// real events arrive within microtasks; the 2s budget is pure safety margin.
export async function nextEvent(
  it: AsyncIterator<NormalizedEvent>,
  label: string,
): Promise<NormalizedEvent> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`timed out waiting for ${label}`)),
      2000,
    );
  });
  try {
    const r = await Promise.race([it.next(), timeout]);
    if (r.done) throw new Error(`stream ended while waiting for ${label}`);
    return r.value;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Assert the discriminant and narrow in one step.
export function expectKind<K extends NormalizedEvent["kind"]>(
  ev: NormalizedEvent,
  kind: K,
): Extract<NormalizedEvent, { kind: K }> {
  expect(ev.kind).toBe(kind);
  return ev as Extract<NormalizedEvent, { kind: K }>;
}

// Every feature the thread below Standard turns off (codex/access.ts).
export const FEATURES_OFF = Object.fromEntries(
  [
    "shell_tool",
    "unified_exec",
    "view_image",
    "goals",
    "multi_agent",
    "multi_agent_v2",
    "sleep_tool",
    "apps",
    "plugins",
    "remote_plugin",
    "browser_use",
    "browser_use_external",
    "computer_use",
    "in_app_browser",
    "image_generation",
    "tool_suggest",
    "skill_mcp_dependency_install",
    "memories",
    "request_permissions_tool",
    "code_mode",
    "code_mode_only",
    "standalone_web_search",
    "agent_message_board_mcp",
    "current_time_reminder",
    "deferred_executor",
    "executor_capability_discovery_v2",
    "send_message_to_user_async",
    "token_budget",
    "config_tools",
    // It takes the mcp__ prefix off the tool names, which the hook matches.
    "non_prefixed_mcp_tool_names",
  ].map((key) => [key, false]),
);

export function execApprovalParams(
  command: string,
  suggestion: string[] | null,
): Record<string, unknown> {
  return {
    threadId: FIXTURE_THREAD_ID,
    turnId: "turn-1",
    itemId: `item-${command}`,
    environmentId: "local",
    command: `/bin/bash -lc '${command}'`,
    cwd: "/work",
    commandActions: [{ type: "unknown", command }],
    ...(suggestion ? { proposedExecpolicyAmendment: suggestion } : {}),
  };
}

// Approvals a test deliberately never answers. Session teardown rejects the
// parked handler promise, and an unobserved rejection fails the whole run.
export function ignoreUnanswered(p: Promise<unknown>): void {
  p.catch(() => {});
}

export function fireExecApproval(
  fake: FakeCodexTransport,
  id: string,
  command: string,
  suggestion: string[] | null,
): Promise<unknown> {
  return fake.fireServerRequest({
    id,
    method: "item/commandExecution/requestApproval",
    params: execApprovalParams(command, suggestion),
  });
}
