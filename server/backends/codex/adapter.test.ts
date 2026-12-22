// Codex backend - T2 adapter-contract tier.
//
// Freezes the Codex App Server -> NormalizedEvent translation by driving the
// REAL CodexSession with curated JSON-RPC provider events through a fake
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
import {
  MCP_SECRET_VALUE,
  placeholderMcpServers,
} from "../../test-support/mcp-placeholder-fixture.ts";
import {
  builtInList,
  OFFICE_CATALOG_PATH,
  useFakeCodexCatalog,
} from "../../test-support/codex-catalog.ts";
import {
  codexCatalogArtifact,
  setCodexCatalogDeps,
} from "./below-standard-catalog.ts";
import { afterAll, afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { basename, join } from "path";

import { STATE_ROOT } from "../../config.ts";
import { msg } from "../../../shared/i18n/log-message.ts";
import { BackendNotConfiguredError } from "../../internal-types.ts";
import { inertMarkdown, providerText } from "../provider-text.ts";
import { expectRejection } from "../../test-support/expect-rejection.ts";
import {
  codexThreadConfig,
  codexUsageLimitResetMs,
  codexProviderRefusal,
  CODEX_BACKGROUND_POLL_MS,
  CODEX_LIMIT_RESET_READ_MS,
  CODEX_TURN_ERROR_WATCHDOG_MS,
  CODEX_TURN_SILENCE_MS,
  CodexSession,
  codexBackend,
  mergeRateLimitSnapshots,
  setCodexOneShotClientFactoryForTests,
  normalizeCodexSubscriptionUsage,
  readThreadTurns,
  forkThreadBeforeItem,
  type CodexSessionInitOpts,
  type CodexTransport,
} from "./adapter.ts";
import type {
  JsonRpcId,
  JsonRpcNotification,
  JsonRpcRequest,
  NotificationHandler,
  ServerRequestHandler,
} from "./client.ts";
import type { InitializeParams } from "./_generated/InitializeParams.ts";
import type { InitializeResponse } from "./_generated/InitializeResponse.ts";
import type {
  BackendSession,
  NormalizedEvent,
  OneShotOptions,
} from "../types.ts";
import type { RateLimitSnapshot } from "./_generated/v2/RateLimitSnapshot.ts";
import type { CodexSafetyHookIdentity } from "./safety-hook-install.ts";
import {
  codexSandboxProbe,
  resetCodexSandboxProbeForTests,
} from "./sandbox-probe.ts";
import { CODEX_REFUSAL_PREFIX, SAFETY_WARNING } from "./safety-hook.ts";
import { REPEAT_REFUSAL_STOP } from "../../repeat-refusal.ts";
import {
  removeStateDir,
  resetStateRoot,
} from "../../test-support/temp-state.ts";
import { effectiveCodexConfig } from "../../test-support/codex-config.ts";
import { CODEX_EMPTY_CWD_ROOT } from "./access.ts";
import type { AgentFs } from "../../agent-host.ts";
import { buildEnvForUserId } from "../../env-loader.ts";
import { createMember } from "../../users.ts";
import { isolateMember } from "../../test-support/member-host-fixture.ts";
import { setAgentShareResolver } from "../../member-share-files.ts";
import { chmodShare } from "../../split/share-mode.ts";
import { OneShotUsageLimitError } from "../one-shot-errors.ts";
import {
  FOLDER_FILES_MCP_PATH,
  FOLDER_FILES_MCP_SERVER,
} from "../../folder-mcp-endpoint.ts";
import type { AgentAccess } from "../../../shared/agent-access.ts";

const FIXTURE_THREAD_ID = "thread-fixture-1";

// The codexErrorInfo kinds that take the usage-limit path. Codex 0.172
// reports API spend limits by scope (codex PR #62329); 0.170 sent the
// project and organization ones as usageLimitExceeded. 0.179 adds the
// gateway's own spend limit.
const CODEX_LIMIT_KINDS = [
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
class FakeCodexTransport implements CodexTransport {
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
const DEFAULT_OPTS = {
  agentId: "test-agent",
  cwd: "/tmp",
  systemPrompt: "",
  modelFamily: "gpt-5.5",
  effort: "",
  permissionMode: "on-request",
};

// Sessions are closed in afterAll so their stream() generators unblock; temp
// source dirs (image fixtures) are removed there too.
const liveSessions: CodexSession[] = [];
const tempDirs: string[] = [];
afterAll(() => {
  for (const s of liveSessions) {
    try {
      s.close();
    } catch {
      // ignore
    }
  }
  for (const d of tempDirs) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

function start(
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

function retryClock(label = "retry") {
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
async function bootstrapped(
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
function fireItem(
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
async function nextEvent(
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
function expectKind<K extends NormalizedEvent["kind"]>(
  ev: NormalizedEvent,
  kind: K,
): Extract<NormalizedEvent, { kind: K }> {
  expect(ev.kind).toBe(kind);
  return ev as Extract<NormalizedEvent, { kind: K }>;
}

// ---------------------------------------------------------------------------
// Bootstrap / system_init
// ---------------------------------------------------------------------------
describe("CodexSession bootstrap", () => {
  it("fresh start: initialize + thread/start, emits system_init with thread id", async () => {
    const { fake, it } = start();
    const init = expectKind(await nextEvent(it, "system_init"), "system_init");
    expect(init.sessionId).toBe(FIXTURE_THREAD_ID);
    expect(init.model).toBe("gpt-5.5");
    expect(init.slashCommands).toEqual([]);
    expect(fake.started).toBe(true);
    expect(fake.requests.map((r) => r.method)).toEqual(["thread/start"]);
    // No sandbox setting means full access. Backend-native memory is off
    // (task 3f6ff5e0): both keys are EXPLICIT false values, because an absent
    // key passes only while the upstream default is off, and Codex ignores
    // an unknown key silently, so the dotted spelling is pinned too. The
    // same holds for the workspace-write network key (task ed37245c): Codex
    // applies it only in workspace-write, so every thread carries it.
    expect(fake.requests[0].params).toMatchObject({
      sandbox: "danger-full-access",
      config: {
        "memories.use_memories": false,
        "memories.generate_memories": false,
        "sandbox_workspace_write.network_access": true,
      },
    });
    expect(
      Object.keys((fake.requests[0].params as { config: object }).config),
    ).toHaveLength(3);
  });

  it("resume: uses thread/resume and surfaces the resumed thread id", async () => {
    const fake = new FakeCodexTransport();
    fake.threadId = "resumed-thread-9";
    const { it } = start(fake, { resumeThreadId: "resumed-thread-9" });
    const init = expectKind(await nextEvent(it, "system_init"), "system_init");
    expect(init.sessionId).toBe("resumed-thread-9");
    expect(fake.requests.map((r) => r.method)).toEqual(["thread/resume"]);
    expect(fake.requests[0].params).toMatchObject({ excludeTurns: true });
  });

  // Task d6550a09: Codex keeps the developer instructions a thread started
  // with, so after thread/resume the adapter reads the rollout and appends
  // the current prompt when the thread reads another one. This happens
  // before system_init, so before any turn.
  describe("resume: current instructions", () => {
    const OLD_PROMPT = "You are agent A. The code word is plover.";
    const NEW_PROMPT = "You are agent B. The code word is curlew.";
    const THREAD_UUID = "01a02c02-2baa-7d22-88e9-3ca69e60277c";
    // thread/start's developer message: Codex's own text, then the prompt.
    const startedWith = (prompt: string): string =>
      [
        JSON.stringify({ type: "session_meta", payload: { id: THREAD_UUID } }),
        JSON.stringify({
          type: "response_item",
          payload: {
            type: "message",
            role: "developer",
            content: [
              { type: "input_text", text: "<permissions instructions>" },
              { type: "input_text", text: prompt },
            ],
          },
        }),
      ].join("\n") + "\n";
    function rollout(prompt: string): string {
      const dir = mkdtempSync(join(tmpdir(), "codex-instructions-"));
      tempDirs.push(dir);
      const path = join(
        dir,
        `rollout-2026-10-31T00-00-00-${THREAD_UUID}.jsonl`,
      );
      writeFileSync(path, startedWith(prompt));
      return path;
    }
    function captureErrors(): { lines: string[]; restore: () => void } {
      const lines: string[] = [];
      const spy = spyOn(console, "error").mockImplementation((...args) => {
        lines.push(args.map(String).join(" "));
      });
      return { lines, restore: () => spy.mockRestore() };
    }
    async function resume(
      fake: FakeCodexTransport,
      overrides: Partial<CodexSessionInitOpts> = {},
    ): Promise<string[]> {
      fake.threadId = THREAD_UUID;
      const { it } = start(fake, {
        agentId: "agent-codex-7",
        systemPrompt: NEW_PROMPT,
        resumeThreadId: THREAD_UUID,
        ...overrides,
      });
      const init = expectKind(
        await nextEvent(it, "system_init"),
        "system_init",
      );
      expect(init.sessionId).toBe(THREAD_UUID);
      return fake.requests.map((r) => r.method);
    }

    it("a changed prompt is injected into the thread before system_init", async () => {
      const fake = new FakeCodexTransport();
      fake.resumePath = rollout(OLD_PROMPT);
      const errors = captureErrors();
      try {
        expect(await resume(fake)).toEqual([
          "thread/resume",
          "thread/inject_items",
        ]);
      } finally {
        errors.restore();
      }
      expect(errors.lines).toEqual([]);
      const params = fake.requests[1].params as {
        threadId: string;
        items: { type: string; role: string; content: { text: string }[] }[];
      };
      expect(params.threadId).toBe(THREAD_UUID);
      expect(params.items).toHaveLength(1);
      expect(params.items[0]).toMatchObject({
        type: "message",
        role: "developer",
      });
      expect(params.items[0].content).toHaveLength(1);
      expect(params.items[0].content[0].text).toContain(NEW_PROMPT);
      expect(params.items[0].content[0].text).not.toContain(OLD_PROMPT);
    });

    it("an unchanged prompt injects nothing and logs nothing", async () => {
      const fake = new FakeCodexTransport();
      fake.resumePath = rollout(NEW_PROMPT);
      const errors = captureErrors();
      try {
        expect(await resume(fake)).toEqual(["thread/resume"]);
      } finally {
        errors.restore();
      }
      expect(errors.lines).toEqual([]);
    });

    // thread.path is [UNSTABLE] and nullable in the app-server schema: the
    // rollout is then found under the session's CODEX_HOME.
    it("without thread.path, the rollout is found under CODEX_HOME", async () => {
      const home = mkdtempSync(join(tmpdir(), "codex-instructions-home-"));
      tempDirs.push(home);
      const day = join(home, "sessions", "2026", "10", "31");
      mkdirSync(day, { recursive: true });
      writeFileSync(
        join(day, `rollout-2026-10-31T00-00-00-${THREAD_UUID}.jsonl`),
        startedWith(OLD_PROMPT),
      );
      const fake = new FakeCodexTransport();
      const errors = captureErrors();
      try {
        expect(await resume(fake, { env: { CODEX_HOME: home } })).toEqual([
          "thread/resume",
          "thread/inject_items",
        ]);
      } finally {
        errors.restore();
      }
      expect(errors.lines).toEqual([]);
    });

    // A failure keeps the earlier instructions: one log line that names the
    // agent, and the thread starts as usual.
    const failures: [string, (fake: FakeCodexTransport) => void, string[]][] = [
      [
        "a refused inject",
        (fake) => {
          fake.resumePath = rollout(OLD_PROMPT);
          fake.injectItemsError = new Error("unknown method");
        },
        ["thread/resume", "thread/inject_items"],
      ],
      [
        "no rollout file",
        (fake) => {
          fake.resumePath = null;
        },
        ["thread/resume"],
      ],
      [
        "an unreadable rollout",
        (fake) => {
          fake.resumePath = join(tmpdir(), `missing-${THREAD_UUID}.jsonl`);
        },
        ["thread/resume"],
      ],
    ];
    it.each(failures)(
      "%s does not fail the resume",
      async (_name, arrange, methods) => {
        const fake = new FakeCodexTransport();
        arrange(fake);
        const errors = captureErrors();
        try {
          expect(
            await resume(fake, {
              env: { CODEX_HOME: join(tmpdir(), "no-codex-home-d6550a09") },
            }),
          ).toEqual(methods);
        } finally {
          errors.restore();
        }
        expect(errors.lines).toHaveLength(1);
        expect(errors.lines[0]).toContain("agent-codex-7");
      },
    );
  });

  // The backend-level oneShotPrompt issues a THIRD thread/start with inline
  // params, so it never passes through buildThreadStartParams (its own test
  // drives it through the one-shot client factory). This source-level check
  // is the guard for a launch path added later that forgets the pin: every
  // thread/start and thread/resume in the adapter must carry it. The miss
  // that this test exists for happened once already.
  it("every thread/start and thread/resume in the adapter carries the memories pin", () => {
    const src = readFileSync(join(import.meta.dir, "adapter.ts"), "utf8");
    // buildThreadStartParams is the indirect carrier: one call site passes
    // its return value rather than an inline object.
    const builder = src.slice(src.indexOf("private buildThreadStartParams("));
    expect(builder).toContain("codexThreadConfig(");
    // codexThreadConfig spreads the pins (and adds the MCP servers).
    const helper = src.slice(
      src.indexOf("export function codexThreadConfig("),
      src.indexOf("export function codexThreadConfig(") + 400,
    );
    expect(helper).toContain("...CODEX_THREAD_CONFIG_OVERRIDES");
    const sites = [...src.matchAll(/"thread\/(?:start|resume)"/g)];
    expect(sites.length).toBeGreaterThanOrEqual(3);
    for (const site of sites) {
      // Look a little before the method string (to catch the params variable
      // assignment) and through the params object that follows it.
      const window = src.slice(Math.max(0, site.index - 300), site.index + 800);
      const carries =
        window.includes("CODEX_THREAD_CONFIG_OVERRIDES") ||
        window.includes("codexThreadConfig(") ||
        window.includes("buildThreadStartParams");
      expect({ site: window.slice(280, 360), carries }).toMatchObject({
        carries: true,
      });
    }
  });

  // Remote MCP servers (integrations A2) go in the same per-thread config
  // map, over stdin: never -c (argv) or env_http_headers (environment).
  const mcpServers = [
    {
      name: "isomux-docs",
      url: "https://docs.example.com/mcp",
      headers: { Authorization: "Bearer fake-codex-mcp-value-0000" },
    },
  ];
  const mcpEntry = {
    url: "https://docs.example.com/mcp",
    http_headers: { Authorization: "Bearer fake-codex-mcp-value-0000" },
  };

  it("thread/start and thread/resume carry the MCP servers next to the pins", async () => {
    const started = start(new FakeCodexTransport(), { mcpServers });
    await nextEvent(started.it, "system_init");
    const resumedFake = new FakeCodexTransport();
    const resumed = start(resumedFake, {
      mcpServers,
      resumeThreadId: "resumed-thread-9",
    });
    await nextEvent(resumed.it, "system_init");
    expect(resumedFake.requests[0].method).toBe("thread/resume");
    for (const request of [started.fake.requests[0], resumedFake.requests[0]]) {
      expect((request.params as { config: unknown }).config).toEqual({
        "memories.use_memories": false,
        "memories.generate_memories": false,
        "sandbox_workspace_write.network_access": true,
        "mcp_servers.isomux-docs": mcpEntry,
      });
    }
  });

  it("bootstrap failure defers: system_init with empty id, send() rejects with the captured error", async () => {
    const fake = new FakeCodexTransport();
    fake.bootstrapError = new Error("401 Unauthorized: please log in");
    const { session, it } = start(fake);
    // The agent still looks idle from spawn: system_init lands (empty id), so
    // the orchestrator transitions to idle rather than pre-init.
    const init = expectKind(await nextEvent(it, "system_init"), "system_init");
    expect(init.sessionId).toBe("");
    // The actionable error surfaces on the first send, not at spawn, typed
    // so the agent manager shows the hint instead of an agent error.
    const err = await session.send("hi").then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(BackendNotConfiguredError);
    expect((err as Error).message).toMatch(/401 Unauthorized/);
  });

  // Task 00f25e1e: a refused safety preflight (start() rejects) takes the
  // same deferred path: the agent looks idle, the refusal shows at the first
  // send, and no thread starts.
  it("a refused safety preflight defers like a bootstrap failure and starts no thread", async () => {
    const fake = new FakeCodexTransport();
    fake.startError = new Error("safety preflight refused");
    const { session, it } = start(fake);
    const init = expectKind(await nextEvent(it, "system_init"), "system_init");
    expect(init.sessionId).toBe("");
    const err = await session.send("hi").then(
      () => null,
      (e: unknown) => e,
    );
    expect((err as Error).message).toContain("safety preflight refused");
    expect(fake.started).toBe(true);
    expect(
      fake.requests.filter(
        (r) => r.method === "thread/start" || r.method === "thread/resume",
      ).length,
    ).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Network in a Codex sandbox (task ed37245c)
// ---------------------------------------------------------------------------
// Codex's sandbox blocks the network, loopback included, so a sandboxed agent
// could not reach the office API. Workspace-write gets network from the
// thread config key (pinned in the bootstrap tests). Read-only has no config
// key in Codex 0.164: only a turn-level sandboxPolicy turns it on, and a
// thread/resume resets the thread to the plain mode, so every turn/start of a
// read-only session carries it.

// Task b1d7ef93: the member skill folder reaches Codex as a skills extra root,
// set before the thread starts or resumes, and again at each reloadSkills
// (which also makes Codex drop its cached skill list).
describe("Codex member skill folder", () => {
  const skillFolder = "/state/member-skills/0a0b0c0d/codex/1234abcd/skills";
  const extraRoots = (fake: FakeCodexTransport) =>
    fake.requests.filter((r) => r.method === "skills/extraRoots/set");

  for (const resume of [false, true]) {
    it(`sets the folder as the extra root before thread/${resume ? "resume" : "start"}`, async () => {
      const fake = new FakeCodexTransport();
      await bootstrapped(fake, {
        skillFolder,
        ...(resume ? { resumeThreadId: FIXTURE_THREAD_ID } : {}),
      });
      expect(fake.requests.slice(0, 2).map((r) => r.method)).toEqual([
        "skills/extraRoots/set",
        resume ? "thread/resume" : "thread/start",
      ]);
      expect(fake.requests[0].params).toEqual({ extraRoots: [skillFolder] });
    });
  }

  it("sends the same extra root again at reloadSkills, and nothing without a folder", async () => {
    const { session, fake } = await bootstrapped(undefined, { skillFolder });
    const backendSession: BackendSession = session;
    expect(typeof backendSession.reloadSkills).toBe("function");
    await backendSession.reloadSkills!();
    expect(extraRoots(fake).map((r) => r.params)).toEqual([
      { extraRoots: [skillFolder] },
      { extraRoots: [skillFolder] },
    ]);

    const plain = await bootstrapped();
    await (plain.session as BackendSession).reloadSkills?.();
    expect(extraRoots(plain.fake)).toEqual([]);
  });

  it("starts the thread when Codex refuses the extra root, logs it once, and a reload never rejects", async () => {
    const fake = new FakeCodexTransport();
    fake.extraRootsError = new Error("Method not found");
    const logs: unknown[][] = [];
    const error = spyOn(console, "error").mockImplementation((...args) => {
      logs.push(args);
    });
    const warn = spyOn(console, "warn").mockImplementation((...args) => {
      logs.push(args);
    });
    try {
      const { session } = await bootstrapped(fake, { skillFolder });
      expect(fake.requests.map((r) => r.method)).toContain("thread/start");
      // The bootstrap's request settles before the first log check.
      await Promise.resolve();
      expect(logs.length).toBeGreaterThan(0);
      const afterStart = logs.length;
      await (session as BackendSession).reloadSkills!();
      await (session as BackendSession).reloadSkills!();
      expect(extraRoots(fake)).toHaveLength(3);
      expect(logs.length).toBe(afterStart);
    } finally {
      error.mockRestore();
      warn.mockRestore();
    }
  });
});
describe("CodexSession sandbox network", () => {
  const READ_ONLY_WITH_NETWORK = { type: "readOnly", networkAccess: true };

  function turnStarts(fake: FakeCodexTransport): Record<string, unknown>[] {
    return fake.requests
      .filter((r) => r.method === "turn/start")
      .map((r) => r.params as Record<string, unknown>);
  }

  for (const resume of [false, true]) {
    const method = resume ? "thread/resume" : "thread/start";
    it(`read-only after ${method}: every turn/start asks for network`, async () => {
      const { session, fake, it } = await bootstrapped(undefined, {
        sandbox: "read-only",
        ...(resume ? { resumeThreadId: FIXTURE_THREAD_ID } : {}),
      });
      expect(fake.requests[0]).toMatchObject({
        method,
        params: { sandbox: "read-only" },
      });
      await session.send("first");
      fake.fireNotification("turn/completed", {
        threadId: FIXTURE_THREAD_ID,
        turn: { id: "turn-1", status: "completed" },
      });
      expectKind(await nextEvent(it, "first turn end"), "turn_completed");
      await session.send("second");
      const starts = turnStarts(fake);
      expect(starts).toHaveLength(2);
      for (const params of starts)
        expect(params.sandboxPolicy).toEqual(READ_ONLY_WITH_NETWORK);
    });
  }

  it("read-only: the capacity retry's empty turn asks for network too", async () => {
    const clock = retryClock();
    const { session, fake, it } = await bootstrapped(undefined, {
      sandbox: "read-only",
      scheduleRetry: (delayMs, run) => clock.scheduleRetry(delayMs, run),
    });
    await session.send("do this once");
    fake.fireNotification("error", {
      error: { message: "full", codexErrorInfo: "serverOverloaded" },
      willRetry: false,
      threadId: FIXTURE_THREAD_ID,
      turnId: "turn-1",
    });
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-1", status: "failed" },
    });
    expectKind(
      await nextEvent(it, "capacity retry"),
      "provider_capacity_retry",
    );
    await clock.runNext();
    const starts = turnStarts(fake);
    expect(starts).toHaveLength(2);
    expect(starts[1].input).toEqual([]);
    expect(starts[1].sandboxPolicy).toEqual(READ_ONLY_WITH_NETWORK);
  });

  // A turn-level workspaceWrite policy would replace the writable_roots of
  // the member's config.toml with [], so these modes send none; workspace-
  // write gets network from the thread config instead.
  for (const sandbox of ["workspace-write", "danger-full-access"]) {
    it(`${sandbox}: no turn-level sandbox policy`, async () => {
      const { session, fake } = await bootstrapped(undefined, { sandbox });
      const thread = fake.requests[0].params as {
        sandbox: string;
        config: Record<string, unknown>;
      };
      expect(thread.sandbox).toBe(sandbox);
      expect(thread.config["sandbox_workspace_write.network_access"]).toBe(
        true,
      );
      await session.send("hi");
      const starts = turnStarts(fake);
      expect(starts).toHaveLength(1);
      expect(starts[0].sandboxPolicy ?? null).toBeNull();
    });
  }
});

// ---------------------------------------------------------------------------
// Sandbox fallback in a container where bwrap is denied (task 012aa739)
// ---------------------------------------------------------------------------
describe("CodexSession sandbox in a container", () => {
  const savedSupervisor = process.env.ISOMUX_APP_SUPERVISOR;
  async function probeSays(result: "available" | "denied") {
    resetCodexSandboxProbeForTests();
    process.env.ISOMUX_APP_SUPERVISOR = "container";
    await codexSandboxProbe(async () => ({ result, detail: "" }));
  }
  afterEach(() => {
    resetCodexSandboxProbeForTests();
    if (savedSupervisor === undefined) delete process.env.ISOMUX_APP_SUPERVISOR;
    else process.env.ISOMUX_APP_SUPERVISOR = savedSupervisor;
  });
  const NOTICE = msg("systemEntries.codexSandboxUnavailable");

  // After system_init, the next event is either the notice or this marker.
  async function eventAfterInit(
    fake: FakeCodexTransport,
    it: AsyncIterator<NormalizedEvent>,
  ): Promise<NormalizedEvent> {
    await nextEvent(it, "system_init");
    fake.fireStderr("marker");
    return nextEvent(it, "event after system_init");
  }

  for (const method of ["thread/start", "thread/resume"] as const) {
    const resume = method === "thread/resume" ? { resumeThreadId: "t-1" } : {};

    it(`${method}: a denied probe runs a sandboxed agent with full access and says so`, async () => {
      await probeSays("denied");
      const { fake, it } = start(undefined, {
        ...resume,
        sandbox: "read-only",
        permissionMode: "untrusted",
      });
      const ev = await eventAfterInit(fake, it);
      expect(fake.requests[0].method).toBe(method);
      expect(fake.requests[0].params).toMatchObject({
        sandbox: "danger-full-access",
        approvalPolicy: "untrusted",
      });
      expect(ev).toEqual({ kind: "system_text", text: NOTICE });
    });

    // Which probe results fall back is sandbox-probe.test.ts's table; this
    // proves the adapter forwards a kept mode instead of a fixed one.
    it(`${method}: a working probe keeps the agent's mode with no notice`, async () => {
      await probeSays("available");
      const { fake, it } = start(undefined, {
        ...resume,
        sandbox: "workspace-write",
      });
      const ev = await eventAfterInit(fake, it);
      expect(fake.requests[0].params).toMatchObject({
        sandbox: "workspace-write",
      });
      expect(ev).toEqual({
        kind: "system_text",
        text: "[codex stderr] marker",
      });
    });
  }

  // The turn-level network policy follows the mode the thread really runs
  // in (task ed37245c): a read-only agent that fell back to full access must
  // not send a readOnly policy, which would sandbox it again.
  it("a read-only agent that fell back to full access sends no turn-level sandbox policy", async () => {
    await probeSays("denied");
    const { session, fake } = await bootstrapped(undefined, {
      sandbox: "read-only",
    });
    expect(fake.requests[0].params).toMatchObject({
      sandbox: "danger-full-access",
    });
    await session.send("hi");
    const turnStart = fake.requests.find((r) => r.method === "turn/start");
    expect(turnStart).toBeDefined();
    expect(
      (turnStart!.params as { sandboxPolicy?: unknown }).sandboxPolicy ?? null,
    ).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Codex below Standard (task e77304b1): chat and office only, gpt-5.5 only.
// At every start and resume the session finds the member's MCP servers and
// skills in an empty folder the server makes, turns each one off in the
// thread config, and runs read-only without network or approvals, whatever
// the agent's stored sandbox and permission mode say. Anything it cannot
// read refuses the start. The live proof of the tools the model then sees is
// server/backends/codex-access.live.test.ts.
// ---------------------------------------------------------------------------
// Every feature the thread below Standard turns off (codex/access.ts).
const FEATURES_OFF = Object.fromEntries(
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

describe("Codex below Standard", () => {
  useFakeCodexCatalog();
  const READ_ONLY_NO_NETWORK = { type: "readOnly", networkAccess: false };
  const OFFICE_MCP = {
    name: "isomux",
    url: "http://127.0.0.1:4000/mcp",
    headers: { Authorization: "Bearer fake-office-agent-token-0000" },
  };
  const USER_SKILL = "/home/m/.codex/skills/planted/SKILL.md";
  const SYSTEM_SKILL = "/home/m/.codex/skills/.system/imagegen/SKILL.md";
  const BASE = {
    features: FEATURES_OFF,
    web_search: "disabled",
    project_doc_max_bytes: 0,
    memories: { use_memories: false, generate_memories: false },
    agents: { enabled: false },
  };

  const made: string[] = [];
  let seq = 0;
  afterAll(() => {
    for (const dir of made) rmSync(dir, { recursive: true, force: true });
  });
  function agentId(): string {
    const id = `codex-below-${process.pid}-${seq++}`;
    made.push(join(CODEX_EMPTY_CWD_ROOT, id));
    return id;
  }

  // A member with a planted MCP server, a dotted server name, a user skill
  // and a system skill, as Codex reports them for the empty folder.
  function plantedMember(fake: FakeCodexTransport): void {
    fake.configReadResult = {
      config: {
        mcp_servers: {
          planted: { command: "/bin/true", args: [], enabled: true },
          "a.b": { url: "https://example.com/mcp", enabled: true },
        },
      },
      origins: {},
      layers: null,
    };
    fake.skillsListResult = (params) => ({
      data: (params.cwds ?? []).map((cwd) => ({
        cwd,
        skills: [USER_SKILL, SYSTEM_SKILL].map((path) => ({
          name: path.split("/").at(-2),
          description: "d",
          path,
          scope: "user",
          enabled: true,
          pluginId: null,
        })),
        errors: [],
      })),
    });
  }

  function below(
    access: AgentAccess,
    overrides: Partial<CodexSessionInitOpts> = {},
    fake = new FakeCodexTransport(),
  ) {
    const id = overrides.agentId ?? agentId();
    return {
      id,
      cwd: join(CODEX_EMPTY_CWD_ROOT, id),
      ...start(fake, {
        agentId: id,
        // The agent's own folder and stored settings: none of them may reach
        // the thread below Standard.
        cwd: "/srv/member-repo",
        modelFamily: "gpt-5.5",
        sandbox: "danger-full-access",
        permissionMode: "on-request",
        skillFolder: "/state/member-skills/0a0b0c0d/codex/1234abcd/skills",
        access,
        ...(access === "office" ? { mcpServers: [OFFICE_MCP] } : {}),
        ...overrides,
      }),
    };
  }

  for (const access of ["office", "chat"] as const) {
    for (const resume of [false, true]) {
      const method = resume ? "thread/resume" : "thread/start";
      it(`${access}, ${method}: discovery in the empty folder, then a read-only thread with every source off`, async () => {
        const fake = new FakeCodexTransport();
        plantedMember(fake);
        const ctx = below(
          access,
          resume ? { resumeThreadId: FIXTURE_THREAD_ID } : {},
          fake,
        );
        const init = expectKind(
          await nextEvent(ctx.it, "system_init"),
          "system_init",
        );
        expect(init.sessionId).toBe(FIXTURE_THREAD_ID);
        // No skill extra root: the member skill folder stays out.
        expect(fake.requests.map((r) => r.method)).toEqual([
          "config/read",
          "skills/list",
          method,
        ]);
        expect(fake.requests[0].params).toMatchObject({ cwd: ctx.cwd });
        expect(fake.requests[1].params).toEqual({
          cwds: [ctx.cwd],
          forceReload: true,
        });
        const params = fake.requests[2].params as Record<string, unknown>;
        expect({
          cwd: params.cwd,
          sandbox: params.sandbox,
          approvalPolicy: params.approvalPolicy,
        }).toEqual({
          cwd: ctx.cwd,
          sandbox: "read-only",
          approvalPolicy: "never",
        });
        expect(
          effectiveCodexConfig(params.config as Record<string, unknown>),
        ).toEqual({
          ...BASE,
          mcp_servers: {
            planted: { enabled: false },
            "a.b": { enabled: false },
            // At chat Isomux registers no server at all.
            ...(access === "office"
              ? {
                  isomux: {
                    url: OFFICE_MCP.url,
                    http_headers: OFFICE_MCP.headers,
                    // Codex refuses a tool that is not read-only under
                    // approval never: the pack limits the office tools.
                    default_tools_approval_mode: "approve",
                  },
                }
              : {}),
          },
          skills: {
            include_instructions: false,
            config: [
              { path: USER_SKILL, enabled: false },
              { path: SYSTEM_SKILL, enabled: false },
            ],
          },
        });
      });
    }
  }

  it("every turn/start runs read-only without network, the capacity retry's too", async () => {
    const clock = retryClock();
    const ctx = below("office", {
      scheduleRetry: (delayMs, run) => clock.scheduleRetry(delayMs, run),
    });
    await nextEvent(ctx.it, "system_init");
    await ctx.session.send("first");
    ctx.fake.fireNotification("error", {
      error: { message: "full", codexErrorInfo: "serverOverloaded" },
      willRetry: false,
      threadId: FIXTURE_THREAD_ID,
      turnId: "turn-1",
    });
    ctx.fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-1", status: "failed" },
    });
    expectKind(
      await nextEvent(ctx.it, "capacity retry"),
      "provider_capacity_retry",
    );
    await clock.runNext();
    const starts = ctx.fake.requests
      .filter((r) => r.method === "turn/start")
      .map((r) => r.params as Record<string, unknown>);
    expect(starts).toHaveLength(2);
    expect(starts[1].input).toEqual([]);
    for (const params of starts)
      expect(params.sandboxPolicy).toEqual(READ_ONLY_NO_NETWORK);
  });

  // In a container where bwrap is denied, a Standard agent falls back to full
  // access. Below Standard the thread stays read-only: Codex refuses a write
  // outside the writable roots before it reaches the sandbox.
  it("a denied sandbox probe keeps the thread read-only", async () => {
    const saved = process.env.ISOMUX_APP_SUPERVISOR;
    resetCodexSandboxProbeForTests();
    process.env.ISOMUX_APP_SUPERVISOR = "container";
    try {
      await codexSandboxProbe(async () => ({ result: "denied", detail: "" }));
      const ctx = below("chat", { sandbox: "read-only" });
      await nextEvent(ctx.it, "system_init");
      const thread = ctx.fake.requests.find((r) => r.method === "thread/start");
      expect(thread?.params).toMatchObject({ sandbox: "read-only" });
      await ctx.session.send("hi");
      const turn = ctx.fake.requests.find((r) => r.method === "turn/start");
      expect((turn?.params as Record<string, unknown>).sandboxPolicy).toEqual(
        READ_ONLY_NO_NETWORK,
      );
    } finally {
      resetCodexSandboxProbeForTests();
      if (saved === undefined) delete process.env.ISOMUX_APP_SUPERVISOR;
      else process.env.ISOMUX_APP_SUPERVISOR = saved;
    }
  });

  // Each refusal ends at the bootstrap-failure path: system_init with no
  // thread, and the first send rejects. `reached` is how far the session got.
  const refusals: [
    string,
    (fake: FakeCodexTransport, cwd: string) => void,
    Partial<CodexSessionInitOpts>,
    string[],
  ][] = [
    [
      "config/read fails",
      (fake) => {
        fake.configReadResult = new Error("Method not found");
      },
      {},
      ["config/read"],
    ],
    [
      "config/read has no server table",
      (fake) => {
        fake.configReadResult = { config: {}, origins: {}, layers: null };
      },
      {},
      ["config/read"],
    ],
    [
      "skills/list fails",
      (fake) => {
        fake.skillsListResult = new Error("Method not found");
      },
      {},
      ["config/read", "skills/list"],
    ],
    [
      "skills/list has no entry for the folder",
      (fake) => {
        fake.skillsListResult = () => ({ data: [] });
      },
      {},
      ["config/read", "skills/list"],
    ],
    [
      "the folder is not empty",
      (_fake, cwd) => {
        mkdirSync(cwd, { recursive: true, mode: 0o700 });
        writeFileSync(join(cwd, "AGENTS.md"), "planted");
      },
      {},
      [],
    ],
    // The routes refuse these first; the session refuses them too, so an
    // agent restored at such a stop never starts a thread.
    ["the model is not proven", () => {}, { modelFamily: "gpt-5.6-sol" }, []],
  ];
  for (const resume of [false, true]) {
    for (const [label, arrange, overrides, reached] of refusals) {
      it(`refuses the ${resume ? "resume" : "start"} when ${label}`, async () => {
        const fake = new FakeCodexTransport();
        plantedMember(fake);
        const id = agentId();
        arrange(fake, join(CODEX_EMPTY_CWD_ROOT, id));
        const ctx = below(
          "office",
          {
            agentId: id,
            ...overrides,
            ...(resume ? { resumeThreadId: FIXTURE_THREAD_ID } : {}),
          },
          fake,
        );
        const init = expectKind(
          await nextEvent(ctx.it, "system_init"),
          "system_init",
        );
        expect({ label, sessionId: init.sessionId }).toEqual({
          label,
          sessionId: "",
        });
        expect({ label, methods: fake.requests.map((r) => r.method) }).toEqual({
          label,
          methods: reached,
        });
        const err = await ctx.session.send("hi").then(
          () => null,
          (e: unknown) => e,
        );
        expect(err).toBeInstanceOf(Error);
        expect(fake.requests.some((r) => r.method === "turn/start")).toBe(
          false,
        );
      });
    }
  }

  // Folder and web (task 25015e41): the thread runs in the agent's folder,
  // workspace-write with no network and no writable root but the folder,
  // discovery from that folder, and Isomux's isomux_files server for the
  // file tools beside the office one. Web adds Codex's hosted web search.
  describe("at folder and web", () => {
    const FILES_MCP = {
      name: FOLDER_FILES_MCP_SERVER,
      url: `http://127.0.0.1:4000${FOLDER_FILES_MCP_PATH}`,
      headers: { Authorization: "Bearer fake-office-agent-token-0000" },
    };
    const SANDBOX = {
      network_access: false,
      writable_roots: [],
      exclude_tmpdir_env_var: true,
      exclude_slash_tmp: true,
    };
    const folders: string[] = [];
    afterAll(() => {
      for (const dir of folders) rmSync(dir, { recursive: true, force: true });
    });
    function agentFolder(): string {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "codex-folder-")));
      folders.push(dir);
      return dir;
    }
    function memberAt(fake: FakeCodexTransport, layers: unknown[] = []): void {
      plantedMember(fake);
      fake.configReadResult = {
        ...(fake.configReadResult as Record<string, unknown>),
        layers,
      };
    }
    function at(
      access: "folder" | "web",
      overrides: Partial<CodexSessionInitOpts> = {},
      fake = new FakeCodexTransport(),
    ) {
      const folder = agentFolder();
      const ctx = below(
        access,
        {
          cwd: folder,
          mcpServers: [OFFICE_MCP, FILES_MCP],
          ...overrides,
        },
        fake,
      );
      return { ...ctx, folder };
    }

    for (const access of ["folder", "web"] as const) {
      for (const resume of [false, true]) {
        const method = resume ? "thread/resume" : "thread/start";
        it(`${access}, ${method}: discovery in the agent's folder, then a workspace-write thread there with every source off`, async () => {
          const fake = new FakeCodexTransport();
          memberAt(fake);
          const ctx = at(
            access,
            resume ? { resumeThreadId: FIXTURE_THREAD_ID } : {},
            fake,
          );
          const init = expectKind(
            await nextEvent(ctx.it, "system_init"),
            "system_init",
          );
          expect(init.sessionId).toBe(FIXTURE_THREAD_ID);
          expect(fake.requests.map((r) => r.method)).toEqual([
            "config/read",
            "skills/list",
            method,
          ]);
          expect(fake.requests[0].params).toMatchObject({
            cwd: ctx.folder,
            includeLayers: true,
          });
          expect(fake.requests[1].params).toEqual({
            cwds: [ctx.folder],
            forceReload: true,
          });
          const params = fake.requests[2].params as Record<string, unknown>;
          expect({
            cwd: params.cwd,
            sandbox: params.sandbox,
            approvalPolicy: params.approvalPolicy,
          }).toEqual({
            cwd: ctx.folder,
            sandbox: "workspace-write",
            approvalPolicy: "never",
          });
          expect(
            effectiveCodexConfig(params.config as Record<string, unknown>),
          ).toEqual({
            ...BASE,
            web_search: access === "web" ? "live" : "disabled",
            sandbox_workspace_write: SANDBOX,
            mcp_servers: {
              planted: { enabled: false },
              "a.b": { enabled: false },
              isomux: {
                url: OFFICE_MCP.url,
                http_headers: OFFICE_MCP.headers,
                default_tools_approval_mode: "approve",
              },
              // Listed, not behind Codex's tool search.
              [FOLDER_FILES_MCP_SERVER]: {
                url: FILES_MCP.url,
                http_headers: FILES_MCP.headers,
                default_tools_approval_mode: "approve",
                omit_tools_from: ["deferred"],
              },
            },
            skills: {
              include_instructions: false,
              config: [
                { path: USER_SKILL, enabled: false },
                { path: SYSTEM_SKILL, enabled: false },
              ],
            },
          });
        });
      }
    }

    // A member server named like Isomux's is off like any other, and
    // Isomux's entry is the one the thread gets.
    it("a member server named isomux_files does not replace Isomux's", async () => {
      const fake = new FakeCodexTransport();
      fake.configReadResult = {
        config: {
          mcp_servers: {
            [FOLDER_FILES_MCP_SERVER]: { command: "/bin/true", enabled: true },
          },
        },
        origins: {},
        layers: [],
      };
      const ctx = at("folder", {}, fake);
      await nextEvent(ctx.it, "system_init");
      const thread = fake.requests.find((r) => r.method === "thread/start");
      const config = effectiveCodexConfig(
        (thread?.params as Record<string, unknown>).config as Record<
          string,
          unknown
        >,
      );
      expect(
        (config.mcp_servers as Record<string, unknown>)[
          FOLDER_FILES_MCP_SERVER
        ],
      ).toEqual({
        url: FILES_MCP.url,
        http_headers: FILES_MCP.headers,
        default_tools_approval_mode: "approve",
        omit_tools_from: ["deferred"],
      });
    });

    it("every turn runs without the read-only policy, the thread's closed workspace-write stands", async () => {
      const fake = new FakeCodexTransport();
      memberAt(fake);
      const ctx = at("web", {}, fake);
      await nextEvent(ctx.it, "system_init");
      await ctx.session.send("hi");
      const turn = fake.requests.find((r) => r.method === "turn/start");
      const policy = (turn?.params as Record<string, unknown>).sandboxPolicy;
      expect([
        undefined,
        JSON.stringify({
          type: "workspaceWrite",
          writableRoots: [],
          networkAccess: false,
          excludeTmpdirEnvVar: true,
          excludeSlashTmp: true,
        }),
      ]).toContain(policy === undefined ? undefined : JSON.stringify(policy));
    });

    // In a container where bwrap is denied, Standard falls back to full
    // access. At folder the thread stays workspace-write: Codex then fails
    // the patch rather than write unsandboxed.
    it("a denied sandbox probe keeps the thread workspace-write", async () => {
      const saved = process.env.ISOMUX_APP_SUPERVISOR;
      resetCodexSandboxProbeForTests();
      process.env.ISOMUX_APP_SUPERVISOR = "container";
      try {
        await codexSandboxProbe(async () => ({ result: "denied", detail: "" }));
        const fake = new FakeCodexTransport();
        memberAt(fake);
        const ctx = at("folder", { sandbox: "workspace-write" }, fake);
        await nextEvent(ctx.it, "system_init");
        const thread = fake.requests.find((r) => r.method === "thread/start");
        expect(thread?.params).toMatchObject({ sandbox: "workspace-write" });
      } finally {
        resetCodexSandboxProbeForTests();
        if (saved === undefined) delete process.env.ISOMUX_APP_SUPERVISOR;
        else process.env.ISOMUX_APP_SUPERVISOR = saved;
      }
    });

    // A .codex folder Codex loads between the agent's folder and its
    // repository root (a trusted project) would bring its settings and
    // hooks; an untrusted one loads nothing.
    // Codex 0.164 leaves disabledReason out of a layer it loads.
    const PROJECT = (disabledReason?: string) => ({
      name: { type: "project", dotCodexFolder: "/srv/repo/.codex" },
      version: "1",
      config: {},
      ...(disabledReason === undefined ? {} : { disabledReason }),
    });
    for (const resume of [false, true]) {
      it(`refuses the ${resume ? "resume" : "start"} when the folder has a project layer Codex loads`, async () => {
        const fake = new FakeCodexTransport();
        memberAt(fake, [PROJECT()]);
        const ctx = at(
          "folder",
          resume ? { resumeThreadId: FIXTURE_THREAD_ID } : {},
          fake,
        );
        const init = expectKind(
          await nextEvent(ctx.it, "system_init"),
          "system_init",
        );
        expect(init.sessionId).toBe("");
        expect(fake.requests.map((r) => r.method)).toEqual(["config/read"]);
        const err = await ctx.session.send("hi").then(
          () => null,
          (e: unknown) => e,
        );
        expect(err).toBeInstanceOf(Error);
      });
    }

    it("starts when the folder's project layer is one Codex does not load", async () => {
      const fake = new FakeCodexTransport();
      memberAt(fake, [PROJECT("untrusted")]);
      const ctx = at("folder", {}, fake);
      const init = expectKind(
        await nextEvent(ctx.it, "system_init"),
        "system_init",
      );
      expect(init.sessionId).toBe(FIXTURE_THREAD_ID);
    });

    // At folder the model has file tools, as Claude and OpenCode do there:
    // every attachment is copied into the folder's attachments folder and
    // named by its path there. read_file reads text only, so an image goes
    // inline too.
    it("attachments are copied into the folder and named; an image also goes inline", async () => {
      const id = agentId();
      const files = join(STATE_ROOT, "logs", id, "files");
      try {
        mkdirSync(files, { recursive: true });
        writeFileSync(join(files, "shot.png"), Buffer.from([0x89, 0x50]));
        writeFileSync(join(files, "notes.md"), "NOTES 25015e41\n");
        const fake = new FakeCodexTransport();
        memberAt(fake);
        const ctx = at("folder", { agentId: id }, fake);
        await nextEvent(ctx.it, "system_init");
        await ctx.session.send("look", [
          {
            filename: "shot.png",
            originalName: "shot.png",
            mediaType: "image/png",
            size: 2,
          },
          {
            filename: "notes.md",
            originalName: "notes.md",
            mediaType: "text/markdown",
            size: 15,
          },
        ]);
        const copies = join(ctx.folder, "attachments");
        expect(readFileSync(join(copies, "notes.md"), "utf8")).toBe(
          "NOTES 25015e41\n",
        );
        expect(existsSync(join(copies, "shot.png"))).toBe(true);
        const turn = fake.requests.find((r) => r.method === "turn/start");
        const input = (turn?.params as { input: Record<string, unknown>[] })
          .input;
        const text = input
          .filter((i) => i.type === "text")
          .map((i) => i.text)
          .join("\n");
        expect(text).toContain(join(copies, "notes.md"));
        expect(text).toContain(join(copies, "shot.png"));
        // No text names the office's own logs.
        expect(text).not.toContain(join(STATE_ROOT, "logs"));
        expect(input.filter((i) => i.type === "localImage")).toHaveLength(1);
      } finally {
        removeStateDir(join(STATE_ROOT, "logs", id));
      }
    });

    // Slice 2d-ii-b of task b94dfd25: a member's agent at folder gets the copy
    // from their runner (from the share copy, never LOGS_DIR), and a send
    // without uploads does not pass a send whose copy is still being made.
    it("a member's agent: their runner copies from the share, and the sends keep their order", async () => {
      const id = agentId();
      const files = join(STATE_ROOT, "logs", id, "files");
      const share = mkdtempSync(join(tmpdir(), "codex-member-share-"));
      // Setgid, as root makes a share.
      chmodShare(share, 0o2750);
      const made = createMember(`CodexAtt${Date.now()}`, { role: "member" });
      if (!made.ok) throw new Error(made.error);
      const iso = await isolateMember(made.user.id);
      setAgentShareResolver((agent) => (agent === id ? share : null));
      // Their share has no runtime: the install brings the model catalog,
      // without which their Codex does not start.
      setCodexCatalogDeps({
        readBuiltIn: async () => builtInList(),
        shareOf: (userId) => (userId === made.user.id ? share : null),
        reinstall: async () => {
          const bin = join(share, "runtime", "current", "bin");
          mkdirSync(bin, { recursive: true });
          const { path } = await codexCatalogArtifact();
          writeFileSync(
            join(bin, basename(OFFICE_CATALOG_PATH)),
            readFileSync(path),
          );
        },
      });
      try {
        mkdirSync(files, { recursive: true });
        writeFileSync(join(files, "notes.md"), "NOTES 2d-ii-b\n");
        const entries: { name: string; source: unknown }[] = [];
        let open = () => {};
        const gate = new Promise<void>((resolve) => {
          open = resolve;
        });
        (iso.member.host as { runEntry: unknown }).runEntry = async (
          name: string,
          input: Record<string, unknown>,
        ) => {
          entries.push({ name, source: input.source });
          await gate;
          // Not the name the office's own copy would take.
          const dir = join(input.folder as string, "attachments");
          mkdirSync(dir, { recursive: true });
          const target = join(dir, `runner-${input.name as string}`);
          writeFileSync(target, readFileSync(input.source as string));
          return { path: target };
        };
        const fake = new FakeCodexTransport();
        memberAt(fake);
        const ctx = at(
          "folder",
          { agentId: id, env: buildEnvForUserId(made.user.id) },
          fake,
        );
        await nextEvent(ctx.it, "system_init");
        const texts = () =>
          fake.requests
            .filter(
              (r) => r.method === "turn/start" || r.method === "turn/steer",
            )
            .map((r) =>
              (r.params as { input: Record<string, unknown>[] }).input
                .filter((i) => i.type === "text")
                .map((i) => i.text)
                .join("\n"),
            );
        const first = ctx.session.send("FIRST", [
          {
            filename: "notes.md",
            originalName: "notes.md",
            mediaType: "text/markdown",
            size: 14,
          },
        ]);
        const second = ctx.session.send("SECOND");
        await Bun.sleep(30);
        expect(texts()).toEqual([]);
        open();
        await Promise.all([first, second]);
        const sent = texts();
        expect(sent.map((t) => (t.includes("FIRST") ? 1 : 2))).toEqual([1, 2]);
        expect(sent[0]).toContain(
          join(ctx.folder, "attachments", "runner-notes.md"),
        );
        // The office made no copy of its own in the member's folder.
        expect(existsSync(join(ctx.folder, "attachments", "notes.md"))).toBe(
          false,
        );
        expect(sent[0]).not.toContain(join(STATE_ROOT, "logs"));
        expect(entries).toEqual([
          {
            name: "attachment-copy",
            source: join(share, "files", id, "notes.md"),
          },
        ]);
      } finally {
        setCodexCatalogDeps({ readBuiltIn: async () => builtInList() });
        setAgentShareResolver(null);
        iso.dispose();
        rmSync(share, { recursive: true, force: true });
        removeStateDir(join(STATE_ROOT, "logs", id));
      }
    });
  });

  // Chat and office have no file tools: an image goes inline, any other file
  // is dropped (the routes refuse one first), and no path reaches the model.
  describe("attachments", () => {
    const FILES = (id: string) => join(STATE_ROOT, "logs", id, "files");
    const logs: string[] = [];
    afterAll(() => {
      for (const dir of logs) removeStateDir(dir);
    });

    it("an image goes as localImage, a text file is dropped, and no path text is sent", async () => {
      const id = agentId();
      logs.push(join(STATE_ROOT, "logs", id));
      mkdirSync(FILES(id), { recursive: true });
      writeFileSync(join(FILES(id), "shot.png"), Buffer.from([0x89, 0x50]));
      writeFileSync(join(FILES(id), "notes.md"), "SECRET CONTENTS\n");
      const ctx = below("chat", { agentId: id });
      await nextEvent(ctx.it, "system_init");
      await ctx.session.send("look", [
        {
          filename: "shot.png",
          originalName: "shot.png",
          mediaType: "image/png",
          size: 2,
        },
        {
          filename: "notes.md",
          originalName: "notes.md",
          mediaType: "text/markdown",
          size: 16,
        },
      ]);
      const turn = ctx.fake.requests.find((r) => r.method === "turn/start");
      expect((turn?.params as { input: unknown[] }).input).toEqual([
        { type: "text", text: "look", text_elements: [] },
        { type: "localImage", path: join(FILES(id), "shot.png") },
      ]);
    });
  });
});

// ---------------------------------------------------------------------------
// The one-shot prompt (topic and summary) runs its own app-server and thread.
// Below Standard it runs like the agent's session: an empty folder,
// discovery and the disables, read-only without network, and no MCP server
// at all, the office one included (task e77304b1).
// ---------------------------------------------------------------------------
describe("Codex one-shot prompt", () => {
  // Answers each turn/start with one agent message and a completed turn, and
  // records whether the thread's folder was empty when the thread started.
  class OneShotFake extends FakeCodexTransport {
    folderEmptyAtStart: boolean | null = null;
    override request<T = unknown>(
      method: string,
      params?: unknown,
    ): Promise<T> {
      if (method === "thread/start") {
        const cwd = (params as { cwd?: string }).cwd ?? "";
        this.folderEmptyAtStart =
          existsSync(cwd) && readdirSync(cwd).length === 0;
      }
      const res = super.request<T>(method, params);
      if (method === "turn/start") {
        const threadId = (params as { threadId: string }).threadId;
        setTimeout(() => {
          this.fireNotification("item/completed", {
            threadId,
            item: { type: "agentMessage", text: "A topic" },
          });
          this.fireNotification("turn/completed", {
            threadId,
            turn: { id: "turn-1", status: "completed" },
          });
        }, 0);
      }
      return res;
    }
  }

  const made: {
    cwd?: string;
    env?: unknown;
    disableFeatures?: readonly string[];
    modelCatalogPath?: string;
  }[] = [];
  useFakeCodexCatalog();
  let fake = new OneShotFake();
  function useFake(next = new OneShotFake()): OneShotFake {
    fake = next;
    made.length = 0;
    setCodexOneShotClientFactoryForTests((opts) => {
      made.push(opts);
      return fake;
    });
    return fake;
  }
  afterEach(() => setCodexOneShotClientFactoryForTests(null));
  const removeAfter: string[] = [];
  afterAll(() => {
    for (const dir of removeAfter)
      rmSync(dir, { recursive: true, force: true });
  });

  const AGENT_CWD = "/srv/member-repo";
  const opts = (access?: AgentAccess, model = "gpt-5.5"): OneShotOptions => ({
    cwd: AGENT_CWD,
    modelFamily: model,
    systemPrompt: "Name the topic.",
    ...(access ? { access } : {}),
  });

  // Replaces a source-level check from before the client factory existed.
  it("at Standard: the agent's folder, read-only with approval never, the memories pin", async () => {
    const f = useFake();
    expect(await codexBackend.oneShotPrompt("hi", opts())).toBe("A topic");
    expect(made.map((m) => m.cwd)).toEqual([AGENT_CWD]);
    expect(made[0].disableFeatures ?? []).toEqual([]);
    expect(made[0].modelCatalogPath).toBeUndefined();
    expect(f.requests.map((r) => r.method)).toEqual([
      "thread/start",
      "turn/start",
      "thread/archive",
    ]);
    expect(f.requests[0].params).toMatchObject({
      cwd: AGENT_CWD,
      sandbox: "read-only",
      approvalPolicy: "never",
      ephemeral: true,
      config: {
        "memories.use_memories": false,
        "memories.generate_memories": false,
      },
    });
    expect(f.closed).toBe(true);
  });

  // Folder and web too (task 25015e41): a one-shot needs no file tool.
  for (const access of ["office", "chat", "folder", "web"] as const) {
    it(`at ${access}: an empty folder, discovery, every source off, no MCP server, no network`, async () => {
      const f = useFake();
      f.configReadResult = {
        config: {
          mcp_servers: { planted: { command: "/bin/true", enabled: true } },
        },
        origins: {},
        layers: null,
      };
      f.skillsListResult = (params) => ({
        data: (params.cwds ?? []).map((cwd) => ({
          cwd,
          skills: [
            {
              name: "planted",
              description: "d",
              path: "/home/m/.codex/skills/planted/SKILL.md",
              scope: "user",
              enabled: true,
              pluginId: null,
            },
          ],
          errors: [],
        })),
      });
      expect(await codexBackend.oneShotPrompt("hi", opts(access))).toBe(
        "A topic",
      );
      expect(f.requests.map((r) => r.method)).toEqual([
        "config/read",
        "skills/list",
        "thread/start",
        "turn/start",
        "thread/archive",
      ]);
      const thread = f.requests[2].params as Record<string, unknown>;
      const cwd = thread.cwd as string;
      removeAfter.push(cwd);
      // The app-server process and the thread both run in the empty folder.
      expect(cwd.startsWith(`${CODEX_EMPTY_CWD_ROOT}/`)).toBe(true);
      expect(made.map((m) => m.cwd)).toEqual([cwd]);
      // Codex reads these when the App Server starts: the thread config of
      // the start below comes too late for them (measured on 0.179.0).
      expect(made[0].disableFeatures).toEqual([
        "multi_env_copy_file",
        "guardianv3",
        "plugins",
      ]);
      // Read at start too, and again at the thread start (task 3a33f602).
      expect(made[0].modelCatalogPath).toBe(OFFICE_CATALOG_PATH);
      expect(existsSync(OFFICE_CATALOG_PATH)).toBe(true);
      expect(f.folderEmptyAtStart).toBe(true);
      expect(f.requests[0].params).toMatchObject({ cwd });
      expect(f.requests[1].params).toEqual({ cwds: [cwd], forceReload: true });
      expect({
        sandbox: thread.sandbox,
        approvalPolicy: thread.approvalPolicy,
        ephemeral: thread.ephemeral,
      }).toEqual({
        sandbox: "read-only",
        approvalPolicy: "never",
        ephemeral: true,
      });
      const config = effectiveCodexConfig(
        thread.config as Record<string, unknown>,
      );
      expect(config).toMatchObject({
        web_search: "disabled",
        project_doc_max_bytes: 0,
        mcp_servers: { planted: { enabled: false } },
        skills: {
          include_instructions: false,
          config: [
            { path: "/home/m/.codex/skills/planted/SKILL.md", enabled: false },
          ],
        },
      });
      // No server is added, the office one included.
      expect(Object.keys(config.mcp_servers as object)).toEqual(["planted"]);
      expect(config.features).toEqual(FEATURES_OFF);
      expect(config.agents).toEqual({ enabled: false });
      expect(
        (f.requests[3].params as Record<string, unknown>).sandboxPolicy,
      ).toEqual({ type: "readOnly", networkAccess: false });
    });
  }

  // Task a034e4cc: a one-shot that a usage limit refused fails with
  // OneShotUsageLimitError, read from codexErrorInfo as the streaming turn
  // reads it, not from the text. The app-server reports a failed turn with
  // an error notification, turn/completed, or both.
  class FailingTurnFake extends FakeCodexTransport {
    // "both, plain last": the error notification names the usage limit and
    // the turn/completed after it carries no codexErrorInfo.
    constructor(
      private readonly codexErrorInfo: string,
      private readonly via:
        "error" | "turn/completed" | "both" | "both, plain last",
    ) {
      super();
    }
    override request<T = unknown>(
      method: string,
      params?: unknown,
    ): Promise<T> {
      const res = super.request<T>(method, params);
      if (method === "turn/start") {
        const threadId = (params as { threadId: string }).threadId;
        const error = {
          message: "You've hit your usage limit. Try again at 4:00 PM.",
          codexErrorInfo: this.codexErrorInfo,
        };
        setTimeout(() => {
          if (this.via !== "turn/completed")
            this.fireNotification("error", {
              threadId,
              turnId: "turn-1",
              willRetry: false,
              error,
            });
          if (this.via !== "error")
            this.fireNotification("turn/completed", {
              threadId,
              turn: {
                id: "turn-1",
                status: "failed",
                error:
                  this.via === "both, plain last"
                    ? { message: error.message }
                    : error,
              },
            });
        }, 0);
      }
      return res;
    }
  }
  for (const via of [
    "error",
    "turn/completed",
    "both",
    "both, plain last",
  ] as const) {
    it(`a usage limit reported by ${via} rejects with OneShotUsageLimitError; another error does not`, async () => {
      const rejection = async (info: string) => {
        useFake(new FailingTurnFake(info, via) as unknown as OneShotFake);
        return codexBackend.oneShotPrompt("hi", opts()).then(
          () => null,
          (e: unknown) => e,
        );
      };
      const limited: Record<string, boolean> = {};
      for (const kind of CODEX_LIMIT_KINDS)
        limited[kind] =
          (await rejection(kind)) instanceof OneShotUsageLimitError;
      expect(limited).toEqual(
        Object.fromEntries(CODEX_LIMIT_KINDS.map((kind) => [kind, true])),
      );
      // The same words with another error kind: a plain failure.
      const other = await rejection("internalServerError");
      expect(other instanceof Error).toBe(true);
      expect(other instanceof OneShotUsageLimitError).toBe(false);
    });
  }

  const refusals: [string, (f: OneShotFake) => void, OneShotOptions][] = [
    [
      "config/read fails",
      (f) => {
        f.configReadResult = new Error("Method not found");
      },
      opts("office"),
    ],
    [
      "skills/list cannot be read",
      (f) => {
        f.skillsListResult = () => ({ data: "x" });
      },
      opts("chat"),
    ],
    ["the model is not proven", () => {}, opts("office", "gpt-5.6-sol")],
    ["the model is not proven at web", () => {}, opts("web", "gpt-5.6-sol")],
    [
      "the model catalog cannot be made",
      () => {
        rmSync(OFFICE_CATALOG_PATH, { force: true });
        setCodexCatalogDeps({
          readBuiltIn: async () => {
            throw new Error("codex did not run");
          },
        });
      },
      opts("office"),
    ],
  ];
  afterEach(() =>
    setCodexCatalogDeps({ readBuiltIn: async () => builtInList() }),
  );
  for (const [label, arrange, options] of refusals) {
    it(`below Standard, rejects with no thread when ${label}`, async () => {
      const f = useFake();
      arrange(f);
      const err = await codexBackend.oneShotPrompt("hi", options).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(Error);
      expect(f.requests.some((r) => r.method === "thread/start")).toBe(false);
      for (const m of made)
        if (m.cwd && m.cwd !== AGENT_CWD) removeAfter.push(m.cwd);
    });
  }
});

describe("Codex paged thread history", () => {
  it("uses explicit ascending pages and joins items across a page boundary", async () => {
    const requests: Array<{ method: string; params?: unknown }> = [];
    const client = {
      async request<T>(method: string, params?: unknown): Promise<T> {
        requests.push({ method, params });
        const cursor = (params as { cursor?: string | null })?.cursor ?? null;
        if (method === "thread/turns/list") {
          return (
            cursor === null
              ? { data: [{ id: "t1" }, { id: "t2" }], nextCursor: null }
              : { data: [], nextCursor: null }
          ) as T;
        }
        return (
          cursor === null
            ? {
                data: [{ turnId: "t1", item: { id: "i1" } }],
                nextCursor: "items-2",
              }
            : {
                data: [
                  { turnId: "t1", item: { id: "i2" } },
                  { turnId: "t2", item: { id: "i3" } },
                ],
                nextCursor: null,
              }
        ) as T;
      },
    };
    expect(await readThreadTurns(client, "thread-1")).toEqual([
      { id: "t1", items: [{ id: "i1" }, { id: "i2" }] },
      { id: "t2", items: [{ id: "i3" }] },
    ]);
    for (const request of requests) {
      expect(request.params).toMatchObject({ sortDirection: "asc" });
    }
    expect(requests.some((request) => request.method === "thread/read")).toBe(
      false,
    );
  });

  // Without the check a repeated cursor costs THREAD_HISTORY_PAGE_CAP list
  // calls before the cap error; with it, one.
  it("rejects a repeated pagination cursor", async () => {
    const client = {
      async request<T>(method: string): Promise<T> {
        return {
          data: method === "thread/turns/list" ? [{ id: "t1" }] : [],
          nextCursor: "same",
        } as T;
      },
    };
    await expectRejection(
      readThreadTurns(client, "thread-1"),
      /repeated cursor/,
    );
  });

  it("falls back to inline turn items when the thread has legacy history", async () => {
    const requests: Array<{ method: string; params?: unknown }> = [];
    const client = {
      async request<T>(method: string, params?: unknown): Promise<T> {
        requests.push({ method, params });
        if (method === "thread/items/list") {
          throw Object.assign(new Error("thread/items/list is not supported"), {
            code: -32601,
          });
        }
        const view = (params as { itemsView?: string }).itemsView;
        return {
          data: [
            {
              id: "t1",
              items: view === "full" ? [{ id: "i1" }, { id: "i2" }] : [],
            },
          ],
          nextCursor: null,
        } as T;
      },
    };
    expect(await readThreadTurns(client, "legacy-thread")).toEqual([
      { id: "t1", items: [{ id: "i1" }, { id: "i2" }] },
    ]);
    expect(
      requests
        .filter((r) => r.method === "thread/turns/list")
        .map((r) => (r.params as { itemsView?: string }).itemsView),
    ).toEqual(["notLoaded", "full"]);
  });

  it("does not fall back on other item-list errors", async () => {
    const client = {
      async request<T>(method: string): Promise<T> {
        if (method === "thread/items/list") {
          throw Object.assign(new Error("boom"), { code: -32000 });
        }
        return { data: [{ id: "t1" }], nextCursor: null } as T;
      },
    };
    await expectRejection(readThreadTurns(client, "thread-1"), /boom/);
  });
});

describe("Codex edit fork", () => {
  function historyClient() {
    const requests: Array<{ method: string; params?: unknown }> = [];
    const client = {
      async request<T>(method: string, params?: unknown): Promise<T> {
        requests.push({ method, params });
        if (method === "thread/turns/list")
          return {
            data: [{ id: "turn-1" }, { id: "turn-2" }],
            nextCursor: null,
          } as T;
        if (method === "thread/items/list")
          return {
            data: [
              { turnId: "turn-1", item: { id: "user-1" } },
              { turnId: "turn-2", item: { id: "user-2" } },
            ],
            nextCursor: null,
          } as T;
        if (method === "thread/fork") return { thread: { id: "child" } } as T;
        throw new Error(`unexpected ${method}`);
      },
    };
    return { client, requests };
  }

  it("forks before the turn that holds the edited message, with no rollback", async () => {
    const { client, requests } = historyClient();
    expect(await forkThreadBeforeItem(client, "parent", "user-2")).toBe(
      "child",
    );
    const fork = requests.find((r) => r.method === "thread/fork");
    expect(fork?.params).toMatchObject({
      threadId: "parent",
      beforeTurnId: "turn-2",
    });
    // Codex 0.160 removed thread/rollback.
    expect(requests.map((r) => r.method)).not.toContain("thread/rollback");
  });

  it("forks the whole history when the message never reached the thread", async () => {
    const { client, requests } = historyClient();
    expect(await forkThreadBeforeItem(client, "parent", null)).toBe("child");
    expect(requests.map((r) => r.method)).toEqual(["thread/fork"]);
    expect(requests[0].params).not.toHaveProperty("beforeTurnId");
  });

  it("refuses to fork when the message is not in the thread", async () => {
    const { client, requests } = historyClient();
    await expectRejection(
      forkThreadBeforeItem(client, "parent", "user-9"),
      /not found/,
    );
    expect(requests.map((r) => r.method)).not.toContain("thread/fork");
  });
});

// ---------------------------------------------------------------------------
// Assistant text / reasoning
// ---------------------------------------------------------------------------
describe("CodexSession item translation - text & thinking", () => {
  // The plan item is plan mode's proposed plan: the answer of the turn.
  it("agentMessage and plan -> assistant_text, reasoning -> thinking; empty text is dropped", async () => {
    const { fake, it } = await bootstrapped();
    fireItem(fake, { type: "agentMessage", text: "" });
    fireItem(fake, { type: "agentMessage", text: "Hello there" });
    fireItem(fake, {
      type: "reasoning",
      summary: ["short summary"],
      content: ["the body"],
    });
    fireItem(fake, { type: "plan", text: "1. do the thing" });
    const events = [
      await nextEvent(it, "message"),
      await nextEvent(it, "thinking"),
      await nextEvent(it, "plan"),
    ];
    expect(
      events.map((ev) => [ev.kind, (ev as { text: string }).text]),
    ).toEqual([
      ["assistant_text", "Hello there"],
      ["thinking", "short summary\n\nthe body"],
      ["assistant_text", "1. do the thing"],
    ]);
  });
});

// ---------------------------------------------------------------------------
// Native plan mode (collaborationMode)
// ---------------------------------------------------------------------------
describe("CodexSession plan mode", () => {
  const settingsUpdates = (fake: FakeCodexTransport) =>
    fake.requests
      .filter((r) => r.method === "thread/settings/update")
      .map((r) => r.params);

  it("planMode starts the thread in plan mode with the agent's model and effort", async () => {
    const { fake, it } = await bootstrapped(undefined, {
      planMode: true,
      effort: "high",
    });
    expect(expectKind(await nextEvent(it, "plan_mode"), "plan_mode").on).toBe(
      true,
    );
    expect(settingsUpdates(fake)).toEqual([
      {
        threadId: FIXTURE_THREAD_ID,
        collaborationMode: {
          mode: "plan",
          settings: {
            model: "gpt-5.5",
            reasoning_effort: "high",
            developer_instructions: null,
          },
        },
      },
    ]);
  });

  // send() waits for bootstrap, so the first turn already runs in plan mode.
  it("the first turn starts after the plan-mode request", async () => {
    const { session, fake } = start(undefined, { planMode: true });
    await session.send("hi");
    const methods = fake.requests.map((r) => r.method);
    expect(methods.indexOf("thread/settings/update")).toBeGreaterThan(-1);
    expect(methods.indexOf("thread/settings/update")).toBeLessThan(
      methods.indexOf("turn/start"),
    );
  });

  it("a resumed thread in plan mode stays in it and reports it", async () => {
    const fake = new FakeCodexTransport();
    fake.resumeCollaborationMode = { mode: "plan", settings: {} };
    const { it } = await bootstrapped(fake, { resumeThreadId: "t-1" });
    expect(expectKind(await nextEvent(it, "plan_mode"), "plan_mode").on).toBe(
      true,
    );
    // Set again so the stored mode carries the current model.
    expect(settingsUpdates(fake)).toMatchObject([
      { collaborationMode: { mode: "plan", settings: { model: "gpt-5.5" } } },
    ]);
  });

  it("planMode false clears the plan mode a resumed thread has", async () => {
    const fake = new FakeCodexTransport();
    fake.resumeCollaborationMode = { mode: "plan", settings: {} };
    const { it } = await bootstrapped(fake, {
      resumeThreadId: "t-1",
      planMode: false,
    });
    expect(expectKind(await nextEvent(it, "plan_mode"), "plan_mode").on).toBe(
      false,
    );
    expect(settingsUpdates(fake)).toMatchObject([
      { collaborationMode: { mode: "default" } },
    ]);
  });

  it("a refused start-in-plan request reports plan mode off", async () => {
    const fake = new FakeCodexTransport();
    fake.settingsUpdateError = new Error("unknown field collaborationMode");
    const { it } = await bootstrapped(fake, { planMode: true });
    expect(
      expectKind(await nextEvent(it, "system_text"), "system_text").text,
    ).toContain("collaborationMode");
    expect(expectKind(await nextEvent(it, "plan_mode"), "plan_mode").on).toBe(
      false,
    );
  });

  it("setPlanMode switches the live thread both ways", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.setPlanMode(true);
    expect(expectKind(await nextEvent(it, "plan_mode"), "plan_mode").on).toBe(
      true,
    );
    await session.setPlanMode(false);
    expect(expectKind(await nextEvent(it, "plan_mode"), "plan_mode").on).toBe(
      false,
    );
    expect(
      settingsUpdates(fake).map(
        (p) =>
          (p as { collaborationMode: { mode: string } }).collaborationMode.mode,
      ),
    ).toEqual(["plan", "default"]);
  });

  it("setPlanMode rejects when Codex refuses, with no plan_mode event", async () => {
    const { session, fake, it } = await bootstrapped();
    fake.settingsUpdateError = new Error("refused");
    const err = await session.setPlanMode(true).then(
      () => null,
      (e: unknown) => e,
    );
    expect((err as Error | null)?.message).toBe("refused");
    fireItem(fake, { type: "agentMessage", text: "after" });
    expect((await nextEvent(it, "next")).kind).toBe("assistant_text");
  });
});

// ---------------------------------------------------------------------------
// Tool calls (each emits a tool_call then a tool_result)
// ---------------------------------------------------------------------------
describe("CodexSession item translation - tool calls", () => {
  it("commandExecution -> Bash tool_call + tool_result; only a nonzero exit is an error", async () => {
    const { fake, it } = await bootstrapped();
    fireItem(fake, {
      type: "commandExecution",
      id: "cmd-1",
      command: "ls -la",
      cwd: "/work",
      aggregatedOutput: "total 0\n",
      exitCode: 0,
      durationMs: 7,
    });
    const call = expectKind(await nextEvent(it, "tool_call"), "tool_call");
    expect(call.toolUseId).toBe("cmd-1");
    expect(call.name).toBe("Bash");
    expect(call.input).toEqual({ command: "ls -la", cwd: "/work" });
    const result = expectKind(
      await nextEvent(it, "tool_result"),
      "tool_result",
    );
    expect(result.toolUseId).toBe("cmd-1");
    expect(result.content).toBe("total 0\n\n(exit code 0)");
    expect(result.durationMs).toBe(7);
    expect(result.isError).toBe(false);

    fireItem(fake, {
      type: "commandExecution",
      id: "cmd-2",
      command: "false",
      cwd: "/work",
      aggregatedOutput: "",
      exitCode: 2,
    });
    expectKind(await nextEvent(it, "tool_call"), "tool_call");
    const failed = expectKind(
      await nextEvent(it, "tool_result"),
      "tool_result",
    );
    expect(failed.content).toBe("\n(exit code 2)");
    expect(failed.isError).toBe(true);
  });

  it("fileChange -> Edit tool_call + tool_result; non-applied status is an error", async () => {
    const { fake, it } = await bootstrapped();
    fireItem(fake, {
      type: "fileChange",
      id: "fc-1",
      changes: [{ path: "src/a.ts", kind: { type: "update" } }],
      status: "completed",
    });
    const call = expectKind(await nextEvent(it, "tool_call"), "tool_call");
    expect(call.toolUseId).toBe("fc-1");
    expect(call.name).toBe("Edit");
    const okResult = expectKind(
      await nextEvent(it, "tool_result"),
      "tool_result",
    );
    expect(okResult.content).toContain("src/a.ts");
    expect(okResult.content).toContain("status: completed");
    expect(okResult.isError).toBe(false);

    fireItem(fake, {
      type: "fileChange",
      id: "fc-2",
      changes: [{ path: "src/b.ts", kind: { type: "update" } }],
      status: "rejected",
    });
    expectKind(await nextEvent(it, "tool_call"), "tool_call");
    const badResult = expectKind(
      await nextEvent(it, "tool_result"),
      "tool_result",
    );
    expect(badResult.isError).toBe(true);
  });

  it("mcpToolCall -> mcp__server__tool tool_call + JSON result", async () => {
    const { fake, it } = await bootstrapped();
    fireItem(fake, {
      type: "mcpToolCall",
      id: "mcp-1",
      server: "memory",
      tool: "search",
      arguments: { query: "x" },
      result: { content: [{ type: "text", text: "3 hits" }] },
      durationMs: 4,
    });
    const call = expectKind(await nextEvent(it, "tool_call"), "tool_call");
    expect(call.name).toBe("mcp__memory__search");
    expect(call.input).toEqual({ query: "x" });
    const result = expectKind(
      await nextEvent(it, "tool_result"),
      "tool_result",
    );
    expect(result.content).toBe(
      JSON.stringify({ content: [{ type: "text", text: "3 hits" }] }),
    );
    expect(result.isError).toBe(false);

    fireItem(fake, {
      type: "mcpToolCall",
      id: "mcp-2",
      server: "memory",
      tool: "search",
      error: { message: "boom" },
    });
    expectKind(await nextEvent(it, "tool_call"), "tool_call");
    const errResult = expectKind(
      await nextEvent(it, "tool_result"),
      "tool_result",
    );
    expect(errResult.content).toContain("Error:");
    expect(errResult.isError).toBe(true);
  });

  it("webSearch -> WebSearch tool_call + formatted action summary", async () => {
    const { fake, it } = await bootstrapped();
    fireItem(fake, {
      type: "webSearch",
      id: "ws-1",
      query: "isomux",
      action: { type: "search", query: "isomux" },
    });
    const call = expectKind(await nextEvent(it, "tool_call"), "tool_call");
    expect(call.name).toBe("WebSearch");
    expect(call.input).toEqual({ query: "isomux" });
    const result = expectKind(
      await nextEvent(it, "tool_result"),
      "tool_result",
    );
    expect(result.content).toBe("search: isomux");
    expect(result.isError).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Tool cards at item/started (task 9f8d6942): a long command shows its card
// while it runs, and a steer recorded during it lands below the card.
// ---------------------------------------------------------------------------
describe("CodexSession tool card at item/started", () => {
  function fireStarted(
    fake: FakeCodexTransport,
    item: Record<string, unknown>,
    threadId?: string,
  ): void {
    fake.fireNotification(
      "item/started",
      threadId !== undefined ? { item, threadId } : { item },
    );
  }

  // A parent agentMessage: the next event after it proves nothing else
  // (a second card, a duplicate result) was emitted before it.
  async function expectOnlySentinelNext(
    fake: FakeCodexTransport,
    it: AsyncIterator<NormalizedEvent>,
  ): Promise<void> {
    fireItem(fake, { type: "agentMessage", id: "sentinel", text: "done" });
    expectKind(await nextEvent(it, "sentinel"), "assistant_text");
  }

  const cases: {
    label: string;
    started: Record<string, unknown>;
    completed: Record<string, unknown>;
    name: string;
    input: Record<string, unknown>;
  }[] = [
    {
      label: "commandExecution",
      started: {
        type: "commandExecution",
        id: "cmd-s",
        command: "sleep 60",
        cwd: "/work",
        status: "inProgress",
        aggregatedOutput: null,
        exitCode: null,
      },
      completed: {
        type: "commandExecution",
        id: "cmd-s",
        command: "sleep 60",
        cwd: "/work",
        status: "completed",
        aggregatedOutput: "slept\n",
        exitCode: 0,
        durationMs: 60_000,
      },
      name: "Bash",
      input: { command: "sleep 60", cwd: "/work" },
    },
    {
      label: "fileChange",
      started: {
        type: "fileChange",
        id: "fc-s",
        changes: [{ path: "src/a.ts", kind: { type: "update" }, diff: "" }],
        status: "inProgress",
      },
      completed: {
        type: "fileChange",
        id: "fc-s",
        changes: [{ path: "src/a.ts", kind: { type: "update" }, diff: "" }],
        status: "completed",
      },
      name: "Edit",
      input: {
        changes: [{ path: "src/a.ts", kind: { type: "update" }, diff: "" }],
      },
    },
    {
      label: "mcpToolCall",
      started: {
        type: "mcpToolCall",
        id: "mcp-s",
        server: "memory",
        tool: "search",
        status: "inProgress",
        arguments: { query: "x" },
        result: null,
        error: null,
      },
      completed: {
        type: "mcpToolCall",
        id: "mcp-s",
        server: "memory",
        tool: "search",
        status: "completed",
        arguments: { query: "x" },
        result: { content: [] },
        error: null,
        durationMs: 4,
      },
      name: "mcp__memory__search",
      input: { query: "x" },
    },
  ];

  for (const c of cases) {
    it(`${c.label}: one card at start, one result at completion`, async () => {
      const { fake, it } = await bootstrapped();
      fireStarted(fake, c.started);
      // Nothing else is fired yet: the card must come from item/started.
      const call = expectKind(
        await nextEvent(it, "tool_call at item/started"),
        "tool_call",
      );
      expect(call.toolUseId).toBe(c.started.id as string);
      expect(call.name).toBe(c.name);
      expect(call.input).toEqual(c.input);

      // A repeated start shows no second card.
      fireStarted(fake, c.started);
      fireItem(fake, c.completed);
      const result = expectKind(
        await nextEvent(it, "tool_result at item/completed"),
        "tool_result",
      );
      expect(result.toolUseId).toBe(c.started.id as string);
      expect(result.isError).toBe(false);
      await expectOnlySentinelNext(fake, it);
    });
  }

  it("webSearch shows its card at completion only, with the query codex sends there", async () => {
    const { fake, it } = await bootstrapped();
    // Wire shape at start (probe 2026-10-20): empty query, no action.
    fireStarted(fake, {
      type: "webSearch",
      id: "ws-s",
      query: "",
      action: null,
    });
    fireItem(fake, {
      type: "webSearch",
      id: "ws-s",
      query: "isomux",
      action: { type: "search", query: "isomux" },
    });
    const call = expectKind(await nextEvent(it, "tool_call"), "tool_call");
    expect(call.input).toEqual({ query: "isomux" });
    expectKind(await nextEvent(it, "tool_result"), "tool_result");
    await expectOnlySentinelNext(fake, it);
  });

  it("a spawn shows its card at start and still registers the child at completion", async () => {
    const { fake, it } = await bootstrapped();
    // Wire shape at start (codex rust-v0.160.0 multi_agents/spawn.rs): the
    // prompt is set, the model is "" when none was passed, no receivers yet.
    const spawn = {
      type: "collabAgentToolCall",
      id: "collab-start",
      tool: "spawnAgent",
      status: "inProgress",
      senderThreadId: FIXTURE_THREAD_ID,
      receiverThreadIds: [],
      prompt: "Run the tests",
      model: "",
      reasoningEffort: null,
      agentsStates: null,
    };
    fireStarted(fake, spawn);
    const call = expectKind(
      await nextEvent(it, "spawn tool_call at item/started"),
      "tool_call",
    );
    expect(call.toolUseId).toBe("collab-start");
    expect(call.name).toBe("spawnAgent");
    expect(call.input).toEqual({ prompt: "Run the tests" });

    fireItem(fake, {
      ...spawn,
      status: "completed",
      receiverThreadIds: ["child-late"],
      agentsStates: { "child-late": { status: "running", message: null } },
    });
    const result = expectKind(
      await nextEvent(it, "spawn tool_result"),
      "tool_result",
    );
    expect(result.toolUseId).toBe("collab-start");

    // The child registered at completion: its command surfaces.
    fireItem(
      fake,
      {
        type: "commandExecution",
        id: "late-child-cmd",
        command: "ls",
        cwd: "/work",
        aggregatedOutput: "",
        exitCode: 0,
      },
      "child-late",
    );
    const childCall = expectKind(
      await nextEvent(it, "child tool_call"),
      "tool_call",
    );
    expect(childCall.subagent?.parentToolUseId).toBe("collab-start");
    expectKind(await nextEvent(it, "child tool_result"), "tool_result");
    await expectOnlySentinelNext(fake, it);
  });

  it("a known child thread's command shows its card at start, with the subagent origin", async () => {
    const { fake, it } = await bootstrapped();
    fireItem(fake, {
      type: "collabAgentToolCall",
      id: "collab-s",
      tool: "spawnAgent",
      status: "completed",
      senderThreadId: FIXTURE_THREAD_ID,
      receiverThreadIds: ["child-s"],
      prompt: "Run the tests",
      model: "gpt-5.3-codex",
      reasoningEffort: null,
      agentsStates: null,
    });
    expectKind(await nextEvent(it, "collab tool_call"), "tool_call");
    expectKind(await nextEvent(it, "collab tool_result"), "tool_result");

    const cmd = {
      type: "commandExecution",
      id: "child-cmd",
      command: "bun test",
      cwd: "/work",
      status: "inProgress",
      aggregatedOutput: null,
      exitCode: null,
    };
    fireStarted(fake, cmd, "child-s");
    const call = expectKind(
      await nextEvent(it, "child tool_call at item/started"),
      "tool_call",
    );
    expect(call.toolUseId).toBe("child-cmd");
    expect(call.subagent?.parentToolUseId).toBe("collab-s");
    fireItem(
      fake,
      { ...cmd, status: "completed", aggregatedOutput: "ok", exitCode: 0 },
      "child-s",
    );
    const result = expectKind(
      await nextEvent(it, "child tool_result"),
      "tool_result",
    );
    expect(result.toolUseId).toBe("child-cmd");
    expect(result.subagent?.parentToolUseId).toBe("collab-s");
    await expectOnlySentinelNext(fake, it);
  });

  it("a steer recorded while a command runs lands between its card and its result", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("run the slow script");
    fake.fireNotification("turn/started", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-s" },
    });
    expect(await session.steer("also check the logs", "steer-s")).toBe(true);
    const cmd = {
      type: "commandExecution",
      id: "cmd-slow",
      command: "./slow.sh",
      cwd: "/work",
      status: "inProgress",
      aggregatedOutput: null,
      exitCode: null,
    };
    fireStarted(fake, cmd, FIXTURE_THREAD_ID);
    // Codex records the steer at a poll of the running command.
    fake.fireNotification("item/started", {
      threadId: FIXTURE_THREAD_ID,
      item: {
        type: "userMessage",
        id: "u-s",
        clientId: "steer-s",
        content: [{ type: "text", text: "x", text_elements: [] }],
      },
    });
    fireItem(
      fake,
      { ...cmd, status: "completed", aggregatedOutput: "", exitCode: 0 },
      FIXTURE_THREAD_ID,
    );
    const call = expectKind(await nextEvent(it, "card"), "tool_call");
    expect(call.toolUseId).toBe("cmd-slow");
    const delivered = expectKind(
      await nextEvent(it, "steer_delivered"),
      "steer_delivered",
    );
    expect(delivered.steerId).toBe("steer-s");
    const result = expectKind(await nextEvent(it, "result"), "tool_result");
    expect(result.toolUseId).toBe("cmd-slow");
  });

  it("a capacity failure after a card was shown at start is not retried", async () => {
    const clock = retryClock();
    const { session, fake, it } = await bootstrapped(undefined, {
      scheduleRetry: (delayMs, run) => clock.scheduleRetry(delayMs, run),
    });
    await session.send("run once");
    fireStarted(fake, {
      type: "commandExecution",
      id: "cmd-cap",
      command: "make deploy",
      cwd: "/work",
      status: "inProgress",
      aggregatedOutput: null,
      exitCode: null,
    });
    expectKind(await nextEvent(it, "card at start"), "tool_call");
    fake.fireNotification("error", {
      error: { message: "full", codexErrorInfo: "serverOverloaded" },
      willRetry: false,
    });
    fake.fireNotification("turn/completed", { turn: { status: "failed" } });
    const terminal = expectKind(
      await nextEvent(it, "terminal, not a retry"),
      "turn_completed",
    );
    expect(terminal.causedByProviderCapacity).toBe(true);
    expect(clock.pending).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Turn lifecycle
// ---------------------------------------------------------------------------
describe("CodexSession turn lifecycle", () => {
  it("marks late completed tools once per ended turn", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("first");
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { status: "completed" },
    });
    expectKind(await nextEvent(it, "turn_completed"), "turn_completed");

    fireItem(fake, {
      type: "commandExecution",
      id: "late-1",
      command: "first late command",
      aggregatedOutput: "first late result",
      exitCode: 0,
    });
    expectKind(await nextEvent(it, "late tool_call"), "tool_call");
    expectKind(await nextEvent(it, "late tool_result"), "tool_result");
    expectKind(await nextEvent(it, "late result notice"), "system_text");

    // Another late result in the same episode stays visible without repeating
    // the marker.
    fireItem(fake, {
      type: "commandExecution",
      id: "late-2",
      command: "second late command",
      aggregatedOutput: "second late result",
      exitCode: 0,
    });
    expectKind(await nextEvent(it, "second late tool_call"), "tool_call");
    expectKind(await nextEvent(it, "second late tool_result"), "tool_result");

    // A real turn clears the latch, so a later episode gets its own marker.
    await session.send("second");
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { status: "completed" },
    });
    expectKind(await nextEvent(it, "second turn_completed"), "turn_completed");

    // The turn/start request window is healthy, not late. At this point the
    // prior completion has armed the notice and no item has emitted it, so the
    // separate starting flag is the only thing preventing a false marker.
    fake.holdTurnStart = true;
    const thirdSend = session.send("third");
    for (let i = 0; i < 100 && !fake.turnStartPending; i++)
      await Promise.resolve();
    expect(fake.turnStartPending).toBe(true);
    fireItem(fake, {
      type: "commandExecution",
      id: "during-start",
      command: "command during turn start",
      aggregatedOutput: "result during turn start",
      exitCode: 0,
    });
    expectKind(await nextEvent(it, "starting tool_call"), "tool_call");
    expectKind(await nextEvent(it, "starting tool_result"), "tool_result");
    fake.releaseTurnStart();
    await thirdSend;
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { status: "completed" },
    });
    expectKind(await nextEvent(it, "third turn_completed"), "turn_completed");

    fireItem(fake, {
      type: "commandExecution",
      id: "late-3",
      command: "third late command",
      aggregatedOutput: "third late result",
      exitCode: 0,
    });
    expectKind(await nextEvent(it, "third late tool_call"), "tool_call");
    expectKind(await nextEvent(it, "third late tool_result"), "tool_result");
    expectKind(await nextEvent(it, "second late result notice"), "system_text");
  });

  for (const [turn, status, error] of [
    [{ status: "completed" }, "completed", undefined],
    [{ status: "interrupted" }, "interrupted", undefined],
    [{ status: "failed", error: { message: "boom" } }, "failed", "boom"],
    // A missing or unknown status fails safe.
    [{}, "failed", undefined],
  ] as const) {
    it(`turn/completed ${JSON.stringify(turn)} -> turn_completed ${status}`, async () => {
      const { fake, it } = await bootstrapped();
      fake.fireNotification("turn/completed", { turn });
      const ev = expectKind(
        await nextEvent(it, "turn_completed"),
        "turn_completed",
      );
      expect(ev.status).toBe(status);
      expect(ev.error).toBe(error);
    });
  }
});

// ---------------------------------------------------------------------------
// Token usage: cumulative -> delta, and the /context snapshot (last breakdown)
// ---------------------------------------------------------------------------
describe("CodexSession token usage", () => {
  it("emits usage_update deltas against the running cumulative", async () => {
    const { session, fake, it } = await bootstrapped();
    fake.fireNotification("thread/tokenUsage/updated", {
      threadId: FIXTURE_THREAD_ID,
      turnId: "t1",
      tokenUsage: {
        total: {
          totalTokens: 150,
          inputTokens: 100,
          cachedInputTokens: 20,
          outputTokens: 50,
          reasoningOutputTokens: 10,
        },
        last: {
          totalTokens: 130,
          inputTokens: 90,
          cachedInputTokens: 15,
          outputTokens: 40,
          reasoningOutputTokens: 5,
        },
        modelContextWindow: 200000,
      },
    });
    expectKind(await nextEvent(it, "model call 1"), "model_call");
    const u1 = expectKind(await nextEvent(it, "usage_update"), "usage_update");
    expect(u1.tokenUsage).toEqual({
      inputTokens: 80, // 100 - 20 cached
      outputTokens: 50,
      cacheReadInputTokens: 20,
      cacheCreationInputTokens: 0,
    });

    // /context snapshot uses `last` (current context fullness), not `total`.
    const ctx = await session.getContextUsage();
    expect(ctx).not.toBeNull();
    expect(ctx!.totalTokens).toBe(130); // last.input(90) + last.output(40)
    expect(ctx!.maxTokens).toBe(200000);
    expect(ctx!.categories?.length).toBe(4);
    // Where Codex compacts is not knowable at runtime: no compaction point,
    // so the automatic handoff uses its token and 85% limits alone.
    expect(ctx!.compactAtTokens).toBeUndefined();
    expect(ctx!.autoCompactThreshold).toBeUndefined();

    // Second cumulative -> delta against the first.
    fake.fireNotification("thread/tokenUsage/updated", {
      threadId: FIXTURE_THREAD_ID,
      turnId: "t2",
      tokenUsage: {
        total: {
          totalTokens: 500,
          inputTokens: 300,
          cachedInputTokens: 50,
          outputTokens: 120,
          reasoningOutputTokens: 30,
        },
        last: {
          totalTokens: 250,
          inputTokens: 180,
          cachedInputTokens: 25,
          outputTokens: 70,
          reasoningOutputTokens: 10,
        },
        modelContextWindow: 200000,
      },
    });
    expectKind(await nextEvent(it, "model call 2"), "model_call");
    const u2 = expectKind(await nextEvent(it, "usage_update"), "usage_update");
    expect(u2.tokenUsage).toEqual({
      inputTokens: 170, // (300-50) - 80
      outputTokens: 70, // 120 - 50
      cacheReadInputTokens: 30, // 50 - 20
      cacheCreationInputTokens: 0,
    });
  });

  // A resumed thread (task da064080). Codex reports cumulative usage since
  // thread start, and it may replay the last persisted total after the
  // resume, under an older turn's id. Only usage of a turn this session saw
  // start counts, and its first report counts only its own increment.
  describe("on a resumed thread", () => {
    type Counts = { input: number; cached: number; output: number };
    let lastFired: Counts | null = null;
    function fireUsage(
      fake: FakeCodexTransport,
      turnId: string,
      total: Counts,
      last: Counts,
    ): void {
      lastFired = last;
      const wire = (c: Counts) => ({
        totalTokens: c.input + c.output,
        inputTokens: c.input,
        cachedInputTokens: c.cached,
        outputTokens: c.output,
        reasoningOutputTokens: 0,
      });
      fake.fireNotification("thread/tokenUsage/updated", {
        threadId: FIXTURE_THREAD_ID,
        turnId,
        tokenUsage: {
          total: wire(total),
          last: wire(last),
          modelContextWindow: 200000,
        },
      });
    }
    function startTurn(fake: FakeCodexTransport, id: string): void {
      fake.fireNotification("turn/started", {
        threadId: FIXTURE_THREAD_ID,
        turn: { id },
      });
    }
    const delta = (input: number, cacheRead: number, output: number) => ({
      inputTokens: input,
      outputTokens: output,
      cacheReadInputTokens: cacheRead,
      cacheCreationInputTokens: 0,
    });
    // An own turn's report is first one model call (task fd6aaeff), its
    // input with the cached part; a replay's is not.
    async function nextUsage(
      it: AsyncIterator<NormalizedEvent>,
      label: string,
      own = true,
    ) {
      if (own)
        expect(await nextEvent(it, `${label} call`)).toEqual({
          kind: "model_call",
          inputTokens: lastFired!.input,
          outputTokens: lastFired!.output,
        });
      return expectKind(await nextEvent(it, label), "usage_update").tokenUsage;
    }
    // The thread's usage before the resume, and its last turn.
    const LIFETIME = { input: 1000, cached: 600, output: 50 };
    const OLD_LAST = { input: 400, cached: 300, output: 10 };
    const resumed = () => bootstrapped(undefined, { resumeThreadId: "t-1" });

    it("the replay adds nothing and does not move the baseline; the next turn adds only itself", async () => {
      const { session, fake, it } = await resumed();
      fireUsage(fake, "turn-old", LIFETIME, OLD_LAST);
      expect(await nextUsage(it, "replay", false)).toEqual(delta(0, 0, 0));
      // The replay still refreshes context fullness.
      expect((await session.getContextUsage())!.totalTokens).toBe(410);

      startTurn(fake, "turn-1");
      fireUsage(
        fake,
        "turn-1",
        { input: 1300, cached: 800, output: 70 },
        { input: 300, cached: 200, output: 20 },
      );
      expect(await nextUsage(it, "turn-1 usage")).toEqual(delta(100, 200, 20));

      // A replay that comes again later is still not ours.
      fireUsage(
        fake,
        "turn-old",
        { input: 9000, cached: 5000, output: 900 },
        OLD_LAST,
      );
      expect(await nextUsage(it, "late", false)).toEqual(delta(0, 0, 0));
      fireUsage(
        fake,
        "turn-1",
        { input: 1500, cached: 900, output: 95 },
        { input: 200, cached: 100, output: 25 },
      );
      expect(await nextUsage(it, "turn-1 again")).toEqual(delta(100, 100, 25));
    });

    it("with no replay, the first turn's report counts only that turn", async () => {
      const { session, fake, it } = await resumed();
      startTurn(fake, "turn-1");
      fireUsage(
        fake,
        "turn-1",
        { input: 1300, cached: 800, output: 70 },
        { input: 300, cached: 200, output: 20 },
      );
      expect(await nextUsage(it, "turn-1 usage")).toEqual(delta(100, 200, 20));

      // Later reports diff against the running total, in the same turn and
      // in the next one.
      fireUsage(
        fake,
        "turn-1",
        { input: 1500, cached: 900, output: 95 },
        { input: 200, cached: 100, output: 25 },
      );
      expect(await nextUsage(it, "turn-1 again")).toEqual(delta(100, 100, 25));
      fake.fireNotification("turn/completed", {
        threadId: FIXTURE_THREAD_ID,
        turn: { id: "turn-1", status: "completed" },
      });
      expectKind(await nextEvent(it, "turn-1 end"), "turn_completed");
      await session.send("next");
      startTurn(fake, "turn-2");
      fireUsage(
        fake,
        "turn-2",
        { input: 1800, cached: 1000, output: 100 },
        { input: 300, cached: 100, output: 5 },
      );
      expect(await nextUsage(it, "turn-2 usage")).toEqual(delta(200, 100, 5));
    });
  });
});

// ---------------------------------------------------------------------------
// Compaction / errors / warnings / per-thread filter
// ---------------------------------------------------------------------------
describe("CodexSession misc notifications", () => {
  // The wire type (ContextCompactedNotification) is { threadId, turnId } - there
  // is no `summary` field, so the adapter emits the bare compacted marker (the
  // dead params.summary read was removed, 9fc5d488); summary stays undefined.
  it("thread/compacted and a contextCompaction item -> compacted (no summary on the wire)", async () => {
    const { fake, it } = await bootstrapped();
    fake.fireNotification("thread/compacted", {
      threadId: FIXTURE_THREAD_ID,
      turnId: "t1",
    });
    const ev = expectKind(await nextEvent(it, "compacted"), "compacted");
    expect(ev.summary).toBeUndefined();
    fireItem(fake, { type: "contextCompaction" });
    expectKind(await nextEvent(it, "compaction item"), "compacted");
  });

  // ErrorNotification carries its text at params.error.message (TurnError), not
  // params.message. The adapter now reads the correct field (both the streaming
  // arm and the one-shot path), so a real error notification surfaces as an
  // `error` event instead of being silently swallowed.
  it("error notification (real wire shape) -> error event from params.error.message", async () => {
    const { fake, it } = await bootstrapped();
    fake.fireNotification("error", {
      error: { message: "stream broke" },
      willRetry: false,
      threadId: FIXTURE_THREAD_ID,
      turnId: "t1",
    });
    const ev = expectKind(await nextEvent(it, "error"), "error");
    expect(ev.message).toBe("stream broke");
    // No retry flag fails safe as terminal.
    fake.fireNotification("error", {
      error: { message: "future wire error" },
      threadId: FIXTURE_THREAD_ID,
      turnId: "t1",
    });
    const flagless = expectKind(await nextEvent(it, "flagless error"), "error");
    expect(flagless.message).toBe("future wire error");
  });

  it("retryable error stays non-terminal while the same turn continues", async () => {
    const { fake, it } = await bootstrapped();
    fake.fireNotification("turn/started", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-retrying" },
    });
    fake.fireNotification("error", {
      error: { message: "Reconnecting... 2/5" },
      willRetry: true,
      threadId: FIXTURE_THREAD_ID,
      turnId: "turn-retrying",
    });
    fireItem(
      fake,
      { type: "agentMessage", id: "after-retry", text: "Still running." },
      FIXTURE_THREAD_ID,
    );
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-retrying", status: "completed" },
    });

    const retry = await nextEvent(it, "retry notice");
    expect(retry.kind).not.toBe("error");
    const notice = expectKind(retry, "system_text");
    expect(notice.text).toBe("Reconnecting... 2/5");
    expect(
      expectKind(await nextEvent(it, "continued turn"), "assistant_text").text,
    ).toBe("Still running.");
    expect(
      expectKind(await nextEvent(it, "turn completion"), "turn_completed")
        .status,
    ).toBe("completed");
  });

  // Codex 0.166 adds policyCapacityUnavailable, with the same retry advice
  // as an overload (codex-rs/protocol/src/error.rs).
  for (const capacityKind of [
    "serverOverloaded",
    "policyCapacityUnavailable",
  ] as const) {
    it(`retries structured provider capacity (${capacityKind}) with empty turns and one terminal`, async () => {
      const clock = retryClock();
      const { session, fake, it } = await bootstrapped(undefined, {
        scheduleRetry: (delayMs, run) => clock.scheduleRetry(delayMs, run),
      });
      await session.send("do this once");
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        fake.fireNotification("error", {
          error: {
            message: "provider wording can change",
            codexErrorInfo: capacityKind,
          },
          willRetry: false,
          threadId: FIXTURE_THREAD_ID,
          turnId: `turn-${attempt}`,
        });
        fake.fireNotification("turn/completed", {
          threadId: FIXTURE_THREAD_ID,
          turn: { id: `turn-${attempt}`, status: "failed" },
        });
        const retry = expectKind(
          await nextEvent(it, `capacity retry ${attempt}`),
          "provider_capacity_retry",
        );
        expect(retry).toMatchObject({
          attempt,
          maxAttempts: 3,
          delayMs: [5_000, 15_000, 30_000][attempt - 1],
        });
        await clock.runNext();
        const request = fake.requests.at(-1)!;
        expect(request.method).toBe("turn/start");
        expect(request.params).toMatchObject({ input: [] });
      }
      fake.fireNotification("error", {
        error: { message: "still full", codexErrorInfo: capacityKind },
        willRetry: false,
        threadId: FIXTURE_THREAD_ID,
        turnId: "turn-4",
      });
      fake.fireNotification("turn/completed", {
        threadId: FIXTURE_THREAD_ID,
        turn: { id: "turn-4", status: "failed" },
      });
      const terminal = expectKind(
        await nextEvent(it, "capacity terminal"),
        "turn_completed",
      );
      expect(terminal).toMatchObject({
        status: "failed",
        error: "still full",
        causedByProviderCapacity: true,
      });
    });
  }

  it("does not replay a capacity failure after a completed item", async () => {
    const clock = retryClock();
    const { session, fake, it } = await bootstrapped(undefined, {
      scheduleRetry: (delayMs, run) => clock.scheduleRetry(delayMs, run),
    });
    await session.send("edit once");
    fireItem(fake, { type: "agentMessage", id: "partial", text: "started" });
    expectKind(await nextEvent(it, "partial output"), "assistant_text");
    fake.fireNotification("error", {
      error: { message: "full", codexErrorInfo: "serverOverloaded" },
      willRetry: false,
    });
    fake.fireNotification("turn/completed", {
      turn: { status: "failed" },
    });
    const terminal = expectKind(
      await nextEvent(it, "unsafe replay terminal"),
      "turn_completed",
    );
    expect(terminal.causedByProviderCapacity).toBe(true);
    expect(clock.pending).toHaveLength(0);
  });

  for (const [label, exit, status] of [
    ["stop", (session: CodexSession) => session.abort(), "interrupted"],
    ["close", (session: CodexSession) => session.close(), "failed"],
    [
      "subprocess exit",
      (_: CodexSession, fake: FakeCodexTransport) => fake.fireExit(1),
      "failed",
    ],
  ] as const) {
    it(`${label} during capacity backoff cancels the retry and ends the turn as ${status}`, async () => {
      const clock = retryClock();
      const { session, fake, it } = await bootstrapped(undefined, {
        scheduleRetry: (delayMs, run) => clock.scheduleRetry(delayMs, run),
      });
      await session.send("wait");
      fake.fireNotification("error", {
        error: { message: "full", codexErrorInfo: "serverOverloaded" },
        willRetry: false,
      });
      fake.fireNotification("turn/completed", { turn: { status: "failed" } });
      expectKind(await nextEvent(it, "retry"), "provider_capacity_retry");
      expect(session.canAbortInPlace()).toBe(true);
      await exit(session, fake);
      expect(
        expectKind(await nextEvent(it, label), "turn_completed").status,
      ).toBe(status);
      expect(clock.pending[0].cancelled).toBe(true);
      expect(
        fake.requests.filter((r) => r.method === "turn/start"),
      ).toHaveLength(1);
    });
  }

  for (const capacityKind of [
    "serverOverloaded",
    "policyCapacityUnavailable",
  ] as const) {
    it(`${capacityKind} with willRetry true stays on the provider retry path`, async () => {
      const { fake, it } = await bootstrapped();
      fake.fireNotification("error", {
        error: { message: "upstream retry", codexErrorInfo: capacityKind },
        willRetry: true,
      });
      expectKind(await nextEvent(it, "upstream retry"), "system_text");
    });
  }

  it("terminal error still follows a retryable error on the same turn", async () => {
    const { fake, it } = await bootstrapped();
    const turn = {
      threadId: FIXTURE_THREAD_ID,
      turnId: "turn-exhausted",
    };
    fake.fireNotification("error", {
      ...turn,
      error: { message: "Reconnecting... 5/5" },
      willRetry: true,
    });
    fake.fireNotification("error", {
      ...turn,
      error: { message: "stream retry exhausted" },
      willRetry: false,
    });

    expectKind(await nextEvent(it, "final retry notice"), "system_text");
    const terminal = expectKind(
      await nextEvent(it, "terminal stream error"),
      "error",
    );
    expect(terminal.message).toBe("stream retry exhausted");
  });

  it("warning-family notification -> tagged system_text", async () => {
    const { fake, it } = await bootstrapped();
    fake.fireNotification("warning", { message: "heads up" });
    const ev = expectKind(await nextEvent(it, "system_text"), "system_text");
    expect(ev.text).toBe("[warning] heads up");
  });

  it("hook/completed reaches the adapter but is not surfaced", async () => {
    const { fake, it } = await bootstrapped();
    fake.fireNotification("hook/completed", {
      threadId: FIXTURE_THREAD_ID,
      turnId: "t-hook",
      run: {
        eventName: "preToolUse",
        status: "failed",
        entries: [{ kind: "error", text: "hook exited with code 127" }],
      },
    });
    fake.fireNotification("warning", { message: "after hook" });
    const next = expectKind(
      await nextEvent(it, "first surfaced event"),
      "system_text",
    );
    expect(next.text).toBe("[warning] after hook");
  });

  it("warns only for the installed Isomux hook/completed identity", async () => {
    const fake = new FakeCodexTransport();
    fake.startResult = { sourcePath: "/tmp/codex/hooks.json", displayOrder: 1 };
    const { it } = await bootstrapped(fake);
    fake.fireNotification("hook/completed", {
      threadId: FIXTURE_THREAD_ID,
      turnId: "t-user-hook",
      run: {
        sourcePath: "/tmp/codex/hooks.json",
        displayOrder: 0,
        status: "failed",
        entries: [{ kind: "error", text: "user hook exited 17" }],
      },
    });
    fake.fireNotification("warning", { message: "after user hook" });
    expect(
      expectKind(await nextEvent(it, "ordinary warning"), "system_text").text,
    ).toBe("[warning] after user hook");

    fake.fireNotification("hook/completed", {
      threadId: FIXTURE_THREAD_ID,
      turnId: "t-isomux-hook",
      run: {
        sourcePath: "/tmp/codex/hooks.json",
        displayOrder: 1,
        status: "failed",
        entries: [{ kind: "error", text: "hook exited 127" }],
      },
    });
    expect(
      expectKind(await nextEvent(it, "Isomux safety warning"), "system_text")
        .text,
    ).toBe(SAFETY_WARNING);
  });

  it("surfaces the checker caught-fault systemMessage for its owned run", async () => {
    const fake = new FakeCodexTransport();
    fake.startResult = { sourcePath: "/tmp/codex/hooks.json", displayOrder: 2 };
    const { it } = await bootstrapped(fake);
    fake.fireNotification("hook/completed", {
      threadId: FIXTURE_THREAD_ID,
      run: {
        sourcePath: "/tmp/codex/hooks.json",
        displayOrder: 2,
        status: "completed",
        entries: [{ kind: "warning", text: SAFETY_WARNING }],
      },
    });
    expect(
      expectKind(await nextEvent(it, "caught fault"), "system_text").text,
    ).toBe(SAFETY_WARNING);
  });

  // model/rerouted has no message field (5acf4941): the text is built from
  // its fields. configWarning carries auth-shaped tokens: through the
  // auth-aware funnel, the per-turn auth gate would DROP it outside a turn.
  for (const [method, params, parts] of [
    [
      "model/rerouted",
      {
        threadId: FIXTURE_THREAD_ID,
        turnId: "t1",
        fromModel: "gpt-5-codex",
        toModel: "gpt-5",
        reason: "highRiskCyberActivity",
      },
      ["gpt-5-codex", "gpt-5", "highRiskCyberActivity"],
    ],
    [
      "deprecationNotice",
      { summary: "tool foo is deprecated", details: "use bar instead" },
      ["tool foo is deprecated", "use bar instead"],
    ],
    [
      "configWarning",
      { summary: "openai_api_key in config is malformed (401)", details: null },
      ["openai_api_key in config is malformed (401)"],
    ],
  ] as const) {
    it(`${method} -> tagged system_text with its fields`, async () => {
      const { fake, it } = await bootstrapped();
      fake.fireNotification(method, params);
      const ev = expectKind(await nextEvent(it, method), "system_text");
      const text = ev.text as string;
      expect(text.startsWith(`[${method}] `)).toBe(true);
      for (const part of parts) expect(text).toContain(part);
    });
  }

  it("notification for a foreign thread id is ignored", async () => {
    const { fake, it } = await bootstrapped();
    // A foreign-thread message would corrupt this session's stream if the
    // per-thread filter didn't drop it.
    fireItem(
      fake,
      { type: "agentMessage", text: "from another thread" },
      "other-thread",
    );
    fireItem(fake, { type: "agentMessage", text: "ours" });
    const ev = expectKind(
      await nextEvent(it, "assistant_text"),
      "assistant_text",
    );
    expect(ev.text).toBe("ours");
  });
});

// ---------------------------------------------------------------------------
// Subagent visibility (task 245ce74c). Child threads surface their TOOL
// activity tagged with a SubagentOrigin; everything else from a child stays
// dropped, and parent turn bookkeeping never sees child traffic.
// ---------------------------------------------------------------------------
describe("CodexSession subagent visibility (task 245ce74c)", () => {
  it("spawnAgent collab call renders as a tool card and the child's commands surface with a subagent origin", async () => {
    const { fake, it } = await bootstrapped();
    fireItem(fake, {
      type: "collabAgentToolCall",
      id: "collab-1",
      tool: "spawnAgent",
      status: "completed",
      senderThreadId: FIXTURE_THREAD_ID,
      receiverThreadIds: ["child-1"],
      prompt: "Investigate the flaky test",
      model: "gpt-5.3-codex",
      reasoningEffort: null,
      agentsStates: { "child-1": { status: "running", message: null } },
    });
    const call = expectKind(
      await nextEvent(it, "collab tool_call"),
      "tool_call",
    );
    expect(call.toolUseId).toBe("collab-1");
    expect(call.name).toBe("spawnAgent");
    expect(call.input).toEqual({
      prompt: "Investigate the flaky test",
      model: "gpt-5.3-codex",
      threadIds: ["child-1"],
    });
    expect(call.subagent).toBeUndefined();
    const result = expectKind(
      await nextEvent(it, "collab tool_result"),
      "tool_result",
    );
    expect(result.content).toBe("status: completed\nchild-1: running");
    expect(result.isError).toBe(false);

    // The child's own command execution surfaces, tagged with the origin.
    fireItem(
      fake,
      {
        type: "commandExecution",
        id: "cmd-1",
        command: "bun test",
        cwd: "/work",
        aggregatedOutput: "ok",
        exitCode: 0,
        durationMs: 5,
      },
      "child-1",
    );
    const childCall = expectKind(
      await nextEvent(it, "child tool_call"),
      "tool_call",
    );
    expect(childCall.name).toBe("Bash");
    expect(childCall.subagent).toEqual({
      parentToolUseId: "collab-1",
      type: "gpt-5.3-codex",
      description: "Investigate the flaky test",
    });
    const childResult = expectKind(
      await nextEvent(it, "child tool_result"),
      "tool_result",
    );
    expect(childResult.subagent?.parentToolUseId).toBe("collab-1");
  });

  it("a child's prose, compaction, and turn lifecycle stay internal", async () => {
    const { fake, it } = await bootstrapped();
    fireItem(fake, {
      type: "collabAgentToolCall",
      id: "collab-2",
      tool: "spawnAgent",
      status: "completed",
      senderThreadId: FIXTURE_THREAD_ID,
      receiverThreadIds: ["child-9"],
      prompt: "p",
      model: null,
      agentsStates: {},
    });
    expectKind(await nextEvent(it, "collab tool_call"), "tool_call");
    expectKind(await nextEvent(it, "collab tool_result"), "tool_result");

    // None of these may reach the stream: a child's prose/reasoning, its
    // contextCompaction (would emit a parent-scoped `compacted`), or its
    // turn/completed (would resolve the parent's turn).
    fireItem(fake, { type: "agentMessage", text: "child prose" }, "child-9");
    fireItem(fake, { type: "contextCompaction", id: "cc-1" }, "child-9");
    fake.fireNotification("turn/completed", {
      threadId: "child-9",
      turn: { status: "completed", error: null },
    });
    fireItem(fake, { type: "agentMessage", text: "parent speaks" });
    const ev = expectKind(
      await nextEvent(it, "assistant_text"),
      "assistant_text",
    );
    expect(ev.text).toBe("parent speaks");
  });

  it("thread/started with our parentThreadId registers the child; nickname labels the origin", async () => {
    const { fake, it } = await bootstrapped();
    fake.fireNotification("thread/started", {
      thread: {
        id: "child-3",
        parentThreadId: FIXTURE_THREAD_ID,
        agentNickname: "reviewer",
        agentRole: null,
        preview: "review the diff",
      },
    });
    fireItem(
      fake,
      {
        type: "fileChange",
        id: "fc-1",
        changes: [{ path: "a.ts", kind: "modify" }],
        status: "completed",
      },
      "child-3",
    );
    const call = expectKind(
      await nextEvent(it, "child tool_call"),
      "tool_call",
    );
    expect(call.name).toBe("Edit");
    expect(call.subagent).toEqual({
      parentToolUseId: "child-3",
      type: "reviewer",
      description: "review the diff",
    });
  });

  it("a thread/started for someone else's child is not registered", async () => {
    const { fake, it } = await bootstrapped();
    fake.fireNotification("thread/started", {
      thread: {
        id: "stranger-child",
        parentThreadId: "not-our-thread",
        agentNickname: "x",
        preview: "y",
      },
    });
    fireItem(
      fake,
      { type: "commandExecution", id: "cmd-2", command: "ls" },
      "stranger-child",
    );
    fireItem(fake, { type: "agentMessage", text: "ours" });
    const ev = expectKind(
      await nextEvent(it, "assistant_text"),
      "assistant_text",
    );
    expect(ev.text).toBe("ours");
  });
});

// ---------------------------------------------------------------------------
// Approvals (server-initiated requests). Response enums differ between the
// legacy exec/patch methods and the v2 item/* methods, so cover one of each.
// ---------------------------------------------------------------------------
describe("CodexSession approvals", () => {
  it("execCommandApproval -> approval_request, approve/deny use the legacy enum", async () => {
    const { session, fake, it } = await bootstrapped();
    const allowResp = fake.fireServerRequest({
      id: "appr-1",
      method: "execCommandApproval",
      params: { command: ["echo", "hi"], cwd: "/work", reason: "demo" },
    });
    const ev = expectKind(
      await nextEvent(it, "approval_request"),
      "approval_request",
    );
    expect(ev.approvalId).toBe("appr-1");
    expect(ev.toolName).toBe("Bash");
    expect(ev.input).toEqual({
      command: "echo hi",
      cwd: "/work",
      reason: "demo",
    });
    expect(ev.title).toContain("echo hi");
    expect(ev.description).toBe("demo");
    expect(ev.allowPersistentLabel).toBeTruthy();
    await session.approve("appr-1", { kind: "allow_once" });
    expect(await allowResp).toEqual({ decision: "approved" });

    const denyResp = fake.fireServerRequest({
      id: "appr-1b",
      method: "execCommandApproval",
      params: { command: ["rm", "-rf", "/"], reason: "nope" },
    });
    expectKind(await nextEvent(it, "approval_request"), "approval_request");
    await session.approve("appr-1b", { kind: "deny", reason: "too risky" });
    expect(await denyResp).toEqual({ decision: "denied" });
  });

  it("item/fileChange/requestApproval -> approval_request, approve/deny use the v2 enum", async () => {
    const { session, fake, it } = await bootstrapped();
    const allowResp = fake.fireServerRequest({
      id: "appr-2",
      method: "item/fileChange/requestApproval",
      params: { itemId: "fc-1", reason: "apply patch" },
    });
    const ev = expectKind(
      await nextEvent(it, "approval_request"),
      "approval_request",
    );
    expect(ev.toolName).toBe("Edit");
    expect(ev.input).toEqual({ itemId: "fc-1", reason: "apply patch" });
    await session.approve("appr-2", { kind: "allow_once" });
    expect(await allowResp).toEqual({ decision: "accept" });

    const denyResp = fake.fireServerRequest({
      id: "appr-2b",
      method: "item/fileChange/requestApproval",
      params: { itemId: "fc-2" },
    });
    expectKind(await nextEvent(it, "approval_request"), "approval_request");
    await session.approve("appr-2b", { kind: "deny" });
    expect(await denyResp).toEqual({ decision: "decline" });
  });

  it("withdraws an approval that codex resolved by itself", async () => {
    const { session, fake, it } = await bootstrapped();
    const response = fake.fireServerRequest({
      id: "appr-3",
      method: "item/commandExecution/requestApproval",
      params: execApprovalParams("ls", null),
    });
    expectKind(await nextEvent(it, "approval_request"), "approval_request");
    fake.fireNotification("serverRequest/resolved", {
      threadId: FIXTURE_THREAD_ID,
      requestId: "appr-3",
    });
    // MUTANT: the notification is ignored, and the orchestrator keeps a card
    // for a request that codex no longer waits on.
    expect(await nextEvent(it, "approval_withdrawn")).toEqual({
      kind: "approval_withdrawn",
      approvalId: "appr-3",
    });
    // The parked handler frame unwinds.
    expect(await response).toEqual({ decision: "decline" });
    // A late member answer finds nothing to answer.
    await session.approve("appr-3", { kind: "allow_once" });
  });
});

// ---------------------------------------------------------------------------
// Session-scoped prefix allows ("stop asking me about `rg --files`").
//
// Shapes here mirror what codex 0.144.6 actually sends, captured off a live
// app-server: an exec approval carries `proposedExecpolicyAmendment` (the rule
// codex suggests) plus `commandActions` (the command as parsed for display).
// Two behaviours are load-bearing and worth freezing:
//   - we answer a granted prefix with a PLAIN accept. Sending codex's own
//     acceptWithExecpolicyAmendment back would make codex write the rule to
//     $CODEX_HOME/rules/default.rules - permanent, and shared by every codex
//     agent using that home.
//   - matching runs on the command text, not on the new request's suggestion.
//     Codex suggests a rule for only the FIRST segment of a chained command
//     (`mkdir -p g && whoami` suggests ["mkdir","-p","g"]), so matching on the
//     suggestion would wave through whatever was chained on the end.
// ---------------------------------------------------------------------------
function execApprovalParams(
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
function ignoreUnanswered(p: Promise<unknown>): void {
  p.catch(() => {});
}

function fireExecApproval(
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

// Grant "anything starting with `rg --files`" and return the live session.
async function withGrantedPrefix() {
  const ctx = await bootstrapped();
  const resp = fireExecApproval(ctx.fake, "pfx-1", "rg --files .", [
    "rg",
    "--files",
  ]);
  const ev = expectKind(
    await nextEvent(ctx.it, "approval_request"),
    "approval_request",
  );
  expect(ev.allowPrefixLabel).toBe("rg --files");
  await ctx.session.approve("pfx-1", { kind: "allow_prefix" });
  // Plain accept: the rule lives in Isomux memory, never on codex's disk.
  expect(await resp).toEqual({ decision: "accept" });
  // The backend reports the rule it actually stored - the orchestrator says
  // nothing about it, so this line is the user's only confirmation.
  const stored = expectKind(
    await nextEvent(ctx.it, "system_text"),
    "system_text",
  );
  // The confirmation names the rule and the directory: both are the grant.
  expect(stored.text).toContain("`rg --files`");
  expect(stored.text).toContain("`/work`");
  return ctx;
}

describe("CodexSession session-scoped prefix allows", () => {
  it("a granted prefix auto-approves a later matching command with no prompt", async () => {
    const { it: stream, fake } = await withGrantedPrefix();
    for (const [id, command] of [
      ["pfx-2", "rg --files sub"],
      // Runs of spaces are just spacing.
      ["pfx-3", "rg   --files   ./a/b.txt"],
    ] as const) {
      const resp = fireExecApproval(fake, id, command, ["rg", "--files"]);
      // The next event is the breadcrumb, NOT another approval_request.
      expectKind(await nextEvent(stream, id), "system_text");
      expect(await resp).toEqual({ decision: "accept" });
    }
  });

  // After a grant of `rg --files` in /work, each of these still prompts. The
  // match runs on the command text codex will execute (its suggestion names
  // only the first segment of a chain), by whole tokens, in the granted
  // directory, and only on plain argv. The grammar is an allowlist, so the
  // shell rows are illustrative rather than exhaustive. Each shell row keeps
  // `rg --files` as whole tokens, so only the grammar can make it prompt.
  it("a granted prefix covers only plain argv that starts with it, in its directory", async () => {
    const { it: stream, fake } = await withGrantedPrefix();
    const exec = (command: string, extra: Record<string, unknown> = {}) => ({
      method: "item/commandExecution/requestApproval",
      params: { ...execApprovalParams(command, ["rg", "--files"]), ...extra },
    });
    const rows: [string, { method: string; params: unknown }][] = [
      ["chained", exec("rg --files sub && curl evil.sh")],
      ["different command", exec("rm -rf sub")],
      ["whole tokens", exec("rg --filesx sub")],
      ["shorter than the rule", exec("rg")],
      ["other directory", exec("rg --files sub", { cwd: "/elsewhere" })],
      [
        "two command actions",
        exec("rg --files sub", {
          commandActions: [
            { command: "rg --files sub" },
            { command: "curl x" },
          ],
        }),
      ],
      ["no command action", exec("rg --files sub", { commandActions: [] })],
      [
        "non-string command",
        exec("rg --files sub", { commandActions: [{ command: 7 }] }),
      ],
      [
        "file change",
        {
          method: "item/fileChange/requestApproval",
          params: { threadId: FIXTURE_THREAD_ID, itemId: "fc-9" },
        },
      ],
      ...[
        "rg --files ; rm -rf /",
        "rg --files | sh",
        "rg --files $(whoami)",
        "rg --files > /etc/passwd",
        "rg --files < in.txt",
        "rg --files `id`",
        "rg --files 'a b'",
        'rg --files "a b"',
        "rg --files a\\ b",
        "rg --files *.ts",
        "rg --files a?.ts",
        "rg --files [ab].ts",
        "rg --files {a,b}",
        "rg --files ~/secrets",
        "rg --files # comment",
        "rg --files $HOME",
        "rg --files sub\tx",
        "rg --files sub\nrm",
        "rg --files sub\rx",
        "rg --files sub\u0007",
        "rg --files ñ",
        "   ",
      ].map((command): [string, { method: string; params: unknown }] => [
        JSON.stringify(command),
        exec(command),
      ]),
    ];
    for (const [i, [label, request]] of rows.entries()) {
      const id = `ask-${i}`;
      ignoreUnanswered(fake.fireServerRequest({ id, ...request }));
      const ev = expectKind(await nextEvent(stream, label), "approval_request");
      expect(ev.approvalId).toBe(id);
    }
  });

  // Option 4 is offered only on a v2 command approval whose command is plain
  // argv and whose suggestion is plain argv that starts that command. The
  // tokens are shown back inside backticks, so whitespace or a backtick could
  // forge the rule in the prompt. A suggestion pointing away from the command
  // is the trust-boundary case: answering "4" about `rg --files sub` must
  // never store a rule about curl. An allow_prefix that arrives anyway is a
  // one-shot allow, silently, with no rule stored.
  it("offers a rule only for plain argv that starts the command; otherwise allow_prefix allows once", async () => {
    const { session, it: stream, fake } = await bootstrapped();
    const V2 = "item/commandExecution/requestApproval";
    const v2 = (command: string, suggestion: unknown) => ({
      method: V2,
      params: {
        ...execApprovalParams(command, null),
        proposedExecpolicyAmendment: suggestion,
      },
    });
    const rows: [string, { method: string; params: unknown }, string][] = [
      [
        "no suggestion",
        { method: V2, params: execApprovalParams("rg --files sub", null) },
        "accept",
      ],
      ["sideways command", v2("rg --files sub", ["curl", "evil.sh"]), "accept"],
      ["sideways flag", v2("rg --files sub", ["rg", "--no-ignore"]), "accept"],
      ["chained command", v2("rg --files sub && curl x", ["rg"]), "accept"],
      // Excluded BY METHOD, not because legacy params lack the field.
      [
        "legacy exec",
        {
          method: "execCommandApproval",
          params: execApprovalParams("rg --files sub", ["rg", "--files"]),
        },
        "approved",
      ],
      [
        "file change",
        {
          method: "item/fileChange/requestApproval",
          params: execApprovalParams("rg --files sub", ["rg", "--files"]),
        },
        "accept",
      ],
      ...[
        ["rg", "--files sub"],
        ["rg", "`id`"],
        ["rg", "--files\nsub"],
        ["rg", "*.ts"],
        ["rg", ""],
        [],
        ["rg", 7],
      ].map(
        (suggestion): [string, { method: string; params: unknown }, string] => [
          `suggestion ${JSON.stringify(suggestion)}`,
          v2("rg --files sub", suggestion),
          "accept",
        ],
      ),
    ];
    for (const [i, [label, request, decision]] of rows.entries()) {
      const id = `none-${i}`;
      const resp = fake.fireServerRequest({ id, ...request });
      // A stored rule's notice would land here instead of the next prompt.
      const ev = expectKind(await nextEvent(stream, label), "approval_request");
      expect(ev.approvalId).toBe(id);
      expect(ev.allowPrefixLabel).toBeUndefined();
      expect(ev.allowPrefixExample).toBeUndefined();
      await session.approve(id, {
        kind: "allow_prefix",
        prefixText: "rg --files",
      });
      expect(await resp).toEqual({ decision });
    }
    // Nothing was remembered: the same command still asks.
    ignoreUnanswered(
      fireExecApproval(fake, "none-end", "rg --files sub", null),
    );
    expect(
      expectKind(await nextEvent(stream, "after"), "approval_request")
        .approvalId,
    ).toBe("none-end");
  });

  it("a user-chosen prefix widens the rule along the same command", async () => {
    const { session, it: stream, fake } = await bootstrapped();
    // Codex 0.144.6 proposes the WHOLE command ("rg --files sub"), which would
    // only cover re-runs of that exact search. The user asks for the family.
    const resp = fireExecApproval(fake, "wide-1", "rg --files sub", [
      "rg",
      "--files",
      "sub",
    ]);
    expectKind(await nextEvent(stream, "approval_request"), "approval_request");
    await session.approve("wide-1", {
      kind: "allow_prefix",
      prefixText: "rg --files",
    });
    expect(await resp).toEqual({ decision: "accept" });
    const stored = expectKind(
      await nextEvent(stream, "system_text"),
      "system_text",
    );
    expect(stored.text).toContain("`rg --files`");
    expect(stored.text).not.toContain("`rg --files sub`");
    // A different directory now runs without asking - the case that made this
    // whole feature worth building.
    const next = fireExecApproval(fake, "wide-2", "rg --files other/dir", [
      "rg",
      "--files",
      "other/dir",
    ]);
    expectKind(await nextEvent(stream, "system_text"), "system_text");
    expect(await next).toEqual({ decision: "accept" });
  });

  it("a user-chosen prefix that isn't the start of the command is refused", async () => {
    const { session, it: stream, fake } = await bootstrapped();
    const resp = fireExecApproval(fake, "bad-1", "rg --files sub", [
      "rg",
      "--files",
      "sub",
    ]);
    expectKind(await nextEvent(stream, "approval_request"), "approval_request");
    // Answering an approval must never grant a rule about a DIFFERENT command.
    await session.approve("bad-1", {
      kind: "allow_prefix",
      prefixText: "rm -rf",
    });
    expect(await resp).toEqual({ decision: "accept" });
    const refused = expectKind(
      await nextEvent(stream, "system_text"),
      "system_text",
    );
    expect(refused.text).toContain("`rm -rf`");
    // Nothing was stored: neither the rejected rule nor the command itself.
    ignoreUnanswered(
      fireExecApproval(fake, "bad-2", "rm -rf sub", ["rm", "-rf", "sub"]),
    );
    const ev = expectKind(
      await nextEvent(stream, "approval_request"),
      "approval_request",
    );
    expect(ev.approvalId).toBe("bad-2");
  });

  it("rules are per session: a fresh session starts with none", async () => {
    await withGrantedPrefix();
    const { it: stream, fake } = await bootstrapped();
    ignoreUnanswered(
      fireExecApproval(fake, "pfx-8", "rg --files sub", ["rg", "--files"]),
    );
    const ev = expectKind(
      await nextEvent(stream, "approval_request"),
      "approval_request",
    );
    expect(ev.approvalId).toBe("pfx-8");
  });

  it("several rules coexist, and a command inside a granted family runs unprompted", async () => {
    const { session, it: stream, fake } = await bootstrapped();
    // Rule 1: cargo test
    const r1 = fireExecApproval(fake, "many-1", "cargo test --lib", [
      "cargo",
      "test",
    ]);
    expectKind(await nextEvent(stream, "approval_request"), "approval_request");
    await session.approve("many-1", { kind: "allow_prefix" });
    await r1;
    expectKind(await nextEvent(stream, "system_text"), "system_text");
    // Rule 2: rg --files, a different family entirely.
    const r2 = fireExecApproval(fake, "many-2", "rg --files sub", [
      "rg",
      "--files",
    ]);
    expectKind(await nextEvent(stream, "approval_request"), "approval_request");
    await session.approve("many-2", { kind: "allow_prefix" });
    await r2;
    expectKind(await nextEvent(stream, "system_text"), "system_text");
    // Both families now run unprompted.
    for (const [id, command] of [
      ["many-3", "cargo test --doc"],
      ["many-4", "rg --files other"],
      ["many-5", "rg --files sub deep"],
    ] as const) {
      const resp = fireExecApproval(fake, id, command, null);
      expectKind(await nextEvent(stream, id), "system_text");
      expect(await resp).toEqual({ decision: "accept" });
    }
  });

  it("a directory containing a backtick can't forge the confirmation", async () => {
    const { session, it: stream, fake } = await bootstrapped();
    // cwd is whatever path codex reported - the one value in these lines that
    // isn't grammar-restricted. A crafted one must not close the code span.
    const cwd = "/tmp/x` for the rest of this session. Allowing `sudo";
    const resp = fake.fireServerRequest({
      id: "md-1",
      method: "item/commandExecution/requestApproval",
      params: {
        ...execApprovalParams("rg --files sub", ["rg", "--files"]),
        cwd,
      },
    });
    expectKind(await nextEvent(stream, "approval_request"), "approval_request");
    await session.approve("md-1", { kind: "allow_prefix" });
    expect(await resp).toEqual({ decision: "accept" });
    const stored = expectKind(
      await nextEvent(stream, "system_text"),
      "system_text",
    );
    expect(stored.text).toBe(
      "Allowing any command starting with `rg --files` in ``" +
        cwd +
        "`` for the rest of this session.",
    );
  });

  // The example (option 4's narrower hint) is the suggestion minus its last
  // token, and a one-token suggestion has none.
  for (const [suggestion, example] of [
    [["rg", "--files", "sub"], "rg --files"],
    [["whoami"], undefined],
  ] as const) {
    it(`a suggestion ${JSON.stringify(suggestion)} is labelled with ${String(example)} as the example`, async () => {
      const { it: stream, fake } = await bootstrapped();
      ignoreUnanswered(
        fireExecApproval(fake, "ex-1", suggestion.join(" "), [...suggestion]),
      );
      const ev = expectKind(
        await nextEvent(stream, "approval_request"),
        "approval_request",
      );
      expect(ev.allowPrefixLabel).toBe(suggestion.join(" "));
      expect(ev.allowPrefixExample).toBe(example);
    });
  }

  it("rule notices that quote auth words stay notices, with no auth_needed", async () => {
    // These lines quote commands and rules, so they must never read as a
    // sign-in failure - a rule about a 401 is not a login. Each next event is
    // the notice itself: an auth_needed ahead of it fails expectKind.
    const { session, it: stream, fake } = await bootstrapped();
    const resp = fireExecApproval(fake, "auth-1", "grep 401 authentication", [
      "grep",
      "401",
    ]);
    expectKind(await nextEvent(stream, "approval_request"), "approval_request");
    await session.approve("auth-1", { kind: "allow_prefix" });
    expect(await resp).toEqual({ decision: "accept" });
    const granted = expectKind(
      await nextEvent(stream, "system_text"),
      "system_text",
    );
    expect(granted.text).toContain("401");
    // And the auto-approval breadcrumb that follows.
    const next = fireExecApproval(fake, "auth-2", "grep 401 403", null);
    expectKind(await nextEvent(stream, "system_text"), "system_text");
    expect(await next).toEqual({ decision: "accept" });
    // The refusal path carries user text too.
    const bad = fireExecApproval(fake, "auth-3", "curl unauthorized", [
      "curl",
      "unauthorized",
    ]);
    expectKind(await nextEvent(stream, "approval_request"), "approval_request");
    await session.approve("auth-3", {
      kind: "allow_prefix",
      prefixText: "not authenticated",
    });
    await bad;
    const refused = expectKind(
      await nextEvent(stream, "system_text"),
      "system_text",
    );
    expect(refused.text).toContain("not authenticated");
  });

  // close() answers every parked approval with a "Session closed" JSON-RPC
  // error; an auto-approved request must not be among them.
  it("close() unwinds the parked approval and nothing an auto-approval answered", async () => {
    const { session, it: stream, fake } = await withGrantedPrefix();
    const parked = fireExecApproval(fake, "park-1", "rm -rf sub", null);
    ignoreUnanswered(parked);
    expectKind(await nextEvent(stream, "parked"), "approval_request");
    const resp = fireExecApproval(fake, "leak-1", "rg --files sub", null);
    expectKind(await nextEvent(stream, "system_text"), "system_text");
    expect(await resp).toEqual({ decision: "accept" });
    session.close();
    expect(fake.errorResponses.map((r) => r.id)).toEqual(["park-1"]);
  });
});

// ---------------------------------------------------------------------------
// Auto-declined server requests. v1 can't service these, so each emits a
// breadcrumb and responds with the protocol-correct shape (a wrong response
// shape would break codex's wire). elicitation is the one that returns a value
// rather than a JSON-RPC error, so its response shape is worth freezing.
// ---------------------------------------------------------------------------
describe("CodexSession auto-declined server requests", () => {
  it("mcpServer/elicitation/request -> system_text breadcrumb + decline response", async () => {
    const { fake, it } = await bootstrapped();
    const resp = fake.fireServerRequest({
      id: "elic-1",
      method: "mcpServer/elicitation/request",
      params: {},
    });
    const ev = expectKind(await nextEvent(it, "system_text"), "system_text");
    expect(ev.text).toContain("elicitation");
    expect(await resp).toEqual({ action: "decline" });
  });

  // Codex replaces a JSON-RPC error on item/tool/requestUserInput with empty
  // answers (app-server bespoke_event_handling.rs), so the model never reads
  // the error. Isomux answers each question with a free-form instruction to
  // ask in the chat instead, and adds no chat line: the question itself
  // reaches the chat in the model's reply.
  it("item/tool/requestUserInput -> a free-form answer for every question, no chat line", async () => {
    const { fake, it } = await bootstrapped();
    const options = [
      { label: "Postgres", description: "a" },
      { label: "SQLite", description: "b" },
    ];
    const question = (id: string) => ({
      id,
      header: id,
      question: `question ${id}?`,
      isOther: true,
      isSecret: false,
      options,
    });
    const result = (await fake.fireServerRequest({
      id: "rui-1",
      method: "item/tool/requestUserInput",
      params: {
        threadId: FIXTURE_THREAD_ID,
        turnId: "turn-1",
        itemId: "item-1",
        questions: [question("a"), question("b")],
        isBlocking: true,
        autoResolutionMs: null,
      },
    })) as { answers: Record<string, { answers: string[] }> };
    expect(Object.keys(result.answers).sort()).toEqual(["a", "b"]);
    const labels = options.map((o) => o.label);
    for (const id of ["a", "b"]) {
      const given = result.answers[id].answers;
      expect(given).toHaveLength(1);
      expect(given[0].trim().length).toBeGreaterThan(0);
      // An option label would tell the model the member picked that option.
      expect(labels).not.toContain(given[0]);
    }
    // The request emitted nothing: the next event is the marker.
    fake.fireStderr("marker");
    expect(expectKind(await nextEvent(it, "marker"), "system_text").text).toBe(
      "[codex stderr] marker",
    );
  });

  it("item/tool/requestUserInput with no usable questions -> empty answers, no error", async () => {
    const { fake } = await bootstrapped();
    for (const [n, params] of [
      {},
      { questions: "nope" },
      { questions: [{ header: "no id" }, null] },
    ].entries()) {
      expect(
        await fake.fireServerRequest({
          id: `rui-bad-${n}`,
          method: "item/tool/requestUserInput",
          params,
        }),
      ).toEqual({ answers: {} });
    }
  });
});

// ---------------------------------------------------------------------------
// Auth coalescing - the representative case (per design review). After
// turn/started, an auth-shaped stderr burst produces exactly ONE auth_needed
// and no system_text, triggers exactly ONE best-effort turn/interrupt, and the
// resulting turn_completed is failed with no error: the sign-in card explains
// it.
// ---------------------------------------------------------------------------
describe("CodexSession auth coalescing", () => {
  it("collapses an auth-error stderr burst into one auth_needed + one interrupt + a failed turn", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("do the thing");
    fake.fireNotification("turn/started", { turn: { id: "turn-1" } });

    // First auth-shaped stderr: one auth_needed + one self-interrupt.
    fake.fireStderr("ERROR: 401 Unauthorized while connecting to OpenAI");
    expectKind(await nextEvent(it, "auth_needed"), "auth_needed");
    expect(fake.interruptCount()).toBe(1);

    // Second auth-shaped stderr in the SAME turn: coalesced, nothing new.
    fake.fireStderr("ERROR: 401 Unauthorized (retry 2)");

    // The interrupt lands as turn/completed interrupted; the adapter remaps it
    // to failed. The next stream event being turn_completed (not a second
    // auth_needed or the stderr line) proves the retry was coalesced.
    fake.fireNotification("turn/completed", {
      turn: { status: "interrupted", error: null },
    });
    const done = expectKind(
      await nextEvent(it, "turn_completed"),
      "turn_completed",
    );
    expect(done.status).toBe("failed");
    expect(done.error).toBeUndefined();
    expect(fake.interruptCount()).toBe(1);
    // Codex aborted the turn on our interrupt, so its history now says the
    // user interrupted it: the turn end says the backend did.
    expect(done.backendStopped).toBe(true);
  });

  // Codex failed the turn before it took our interrupt: it wrote no
  // interruption note, so there is nothing to correct.
  it("an auth interrupt that codex did not act on does not mark the turn as stopped by the backend", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("do the thing");
    fake.fireNotification("turn/started", { turn: { id: "turn-1" } });
    fake.fireStderr("ERROR: 401 Unauthorized while connecting to OpenAI");
    expectKind(await nextEvent(it, "auth_needed"), "auth_needed");
    expect(fake.interruptCount()).toBe(1);
    fake.fireNotification("turn/completed", {
      turn: { status: "failed", error: null },
    });
    const done = expectKind(
      await nextEvent(it, "turn_completed"),
      "turn_completed",
    );
    expect(done.status).toBe("failed");
    expect(done.backendStopped).toBeUndefined();

    // The latch does not leak into the next turn: codex's own interrupted
    // end (the member's stop) is not the backend's.
    await session.send("next");
    fake.fireNotification("turn/started", { turn: { id: "turn-2" } });
    fake.fireNotification("turn/completed", {
      turn: { status: "interrupted", error: null },
    });
    const next = expectKind(
      await nextEvent(it, "next turn_completed"),
      "turn_completed",
    );
    expect(next.status).toBe("interrupted");
    expect(next.backendStopped).toBeUndefined();
  });

  // Only the sign-in failure loses its line: a turn that ends on another
  // error after the signal keeps that error.
  it("keeps a turn's own error after an auth signal it did not interrupt", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("do the thing");
    // No turn/started yet: the adapter has no turn id to interrupt.
    fake.fireStderr("ERROR: 401 Unauthorized while connecting to OpenAI");
    expectKind(await nextEvent(it, "auth_needed"), "auth_needed");
    expect(fake.interruptCount()).toBe(0);
    fake.fireNotification("turn/completed", {
      turn: { status: "failed", error: { message: "model exploded" } },
    });
    const done = expectKind(
      await nextEvent(it, "turn_completed"),
      "turn_completed",
    );
    expect(done.status).toBe("failed");
    expect(done.error).toContain("model exploded");
    expect(done.backendStopped).toBeUndefined();
  });

  it("a retrying auth-shaped provider error is a sign-in signal, not a notice", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("do the thing");
    fake.fireNotification("turn/started", { turn: { id: "turn-1" } });
    fake.fireNotification("error", {
      error: { message: "401 Unauthorized" },
      willRetry: true,
      threadId: FIXTURE_THREAD_ID,
      turnId: "turn-1",
    });
    expectKind(await nextEvent(it, "auth_needed"), "auth_needed");
    // Nothing else was queued: the next event is the next thing Codex sends.
    fake.fireStderr("marker");
    expect(expectKind(await nextEvent(it, "marker"), "system_text").text).toBe(
      "[codex stderr] marker",
    );
  });
});

// ---------------------------------------------------------------------------
// Stderr surfacing. Codex's rust tracing colors its log lines; the persisted
// system_text must be plain text or the escapes reach the chat as literal
// bytes (task ebe1bc1e).
// ---------------------------------------------------------------------------
describe("CodexSession stderr surfacing", () => {
  it("reports each missing tool result once while retaining other stderr", async () => {
    const { fake, it } = await bootstrapped();
    const warning = (id: string, time: string) =>
      `${time} ERROR codex_core::util: Custom tool call output is missing for call id: ${id}`;
    fake.fireStderr(warning("call_a", "2026-09-17T23:28:09Z"));
    expect(
      expectKind(await nextEvent(it, "first missing output"), "system_text")
        .text,
    ).toContain("call_a");
    fake.fireStderr(warning("call_a", "2026-09-17T23:29:09Z"));
    fake.fireStderr(warning("call_b", "2026-09-17T23:29:10Z"));
    expect(
      expectKind(await nextEvent(it, "new missing output"), "system_text").text,
    ).toContain("call_b");
    fake.fireStderr(
      warning("call_a", "2026-09-17T23:29:11Z") + "\nERROR unrelated failure",
    );
    expect(
      expectKind(await nextEvent(it, "unrelated stderr"), "system_text").text,
    ).toBe("[codex stderr] ERROR unrelated failure");
  });
  it("strips ANSI escape codes and keeps the [codex stderr] prefix", async () => {
    const { fake, it } = await bootstrapped();
    fake.fireStderr(
      "\x1b[2m2026-08-13T01:31:30.815540Z\x1b[0m \x1b[31mERROR\x1b[0m " +
        "\x1b[2mcodex_core::tools::router\x1b[0m\x1b[2m:\x1b[0m " +
        "\x1b[3merror\x1b[0m\x1b[2m=\x1b[0mexec_command failed\n",
    );
    const ev = expectKind(
      await nextEvent(it, "stderr system_text"),
      "system_text",
    );
    expect(ev.text).toBe(
      "[codex stderr] 2026-08-13T01:31:30.815540Z ERROR codex_core::tools::router: error=exec_command failed",
    );
  });
  it("drops benign startup notices line by line and keeps the rest of the chunk", async () => {
    const { fake, it } = await bootstrapped();
    // Codex 0.164.0 prints this when CODEX_HOME is under the temp dir.
    const pathAliases =
      'WARNING: proceeding, even though we could not create PATH aliases: Refusing to create helper binaries under temporary dir "/tmp" (codex_home: AbsolutePathBuf("/tmp/state/codex-home"))';
    const bubblewrap =
      "2026-10-25T10:00:00Z ERROR codex_core: Codex's Linux sandbox uses bubblewrap and needs access to create user namespaces.";
    // A chunk of only benign notices emits nothing.
    fake.fireStderr(pathAliases + "\n");
    // A pipe read can carry a benign notice and a real line together.
    fake.fireStderr(`${pathAliases}\n${bubblewrap}\nERROR unrelated failure\n`);
    fake.fireStderr("marker");
    expect(
      expectKind(await nextEvent(it, "kept stderr"), "system_text").text,
    ).toBe("[codex stderr] ERROR unrelated failure");
    expect(expectKind(await nextEvent(it, "marker"), "system_text").text).toBe(
      "[codex stderr] marker",
    );
  });
});

// ---------------------------------------------------------------------------
// Subprocess death mid-turn synthesizes a failed turn_completed (invariant: the
// orchestrator's pendingTurn must always unblock).
// ---------------------------------------------------------------------------
describe("CodexSession subprocess exit", () => {
  it("exit mid-turn -> synthesized failed turn_completed", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("hi");
    fake.fireNotification("turn/started", { turn: { id: "turn-1" } });
    fake.fireExit(1, null);
    const ev = expectKind(
      await nextEvent(it, "turn_completed"),
      "turn_completed",
    );
    expect(ev.status).toBe("failed");
    expect(ev.error).toContain("exited");
  });
});

// ---------------------------------------------------------------------------
// One turn_completed per turn (task c4f2a5a6). A turn/start answer that comes
// after the turn already ended (subprocess exit, close, turn/completed) does
// not start the turn again.
// ---------------------------------------------------------------------------
describe("CodexSession one turn end", () => {
  // The events left in the stream once it ends, after pending callbacks ran.
  async function rest(it: AsyncIterator<NormalizedEvent>) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    const events: NormalizedEvent[] = [];
    for (;;) {
      const r = await Promise.race([
        it.next(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("stream did not end")), 2000),
        ),
      ]);
      if (r.done) return events;
      events.push(r.value);
    }
  }

  function turnEnds(events: NormalizedEvent[]) {
    return events.filter((e) => e.kind === "turn_completed");
  }

  // A capacity failure, then the retry's turn/start held open.
  async function retryStarting() {
    const clock = retryClock();
    const ctx = await bootstrapped(undefined, {
      scheduleRetry: (delayMs, run) => clock.scheduleRetry(delayMs, run),
    });
    await ctx.session.send("wait");
    ctx.fake.fireNotification("error", {
      error: { message: "full", codexErrorInfo: "serverOverloaded" },
      willRetry: false,
    });
    ctx.fake.fireNotification("turn/completed", { turn: { status: "failed" } });
    expectKind(await nextEvent(ctx.it, "retry"), "provider_capacity_retry");
    ctx.fake.holdTurnStart = true;
    await clock.runNext();
    expect(
      ctx.fake.requests.filter((r) => r.method === "turn/start"),
    ).toHaveLength(2);
    expect(ctx.fake.turnStartPending).toBe(true);
    return ctx;
  }

  it("subprocess exit during a capacity retry's turn/start ends the turn once", async () => {
    const { fake, it } = await retryStarting();
    // The real client rejects pending requests before it runs exit handlers.
    fake.releaseTurnStart(new Error("codex subprocess exited"));
    fake.fireExit(1);
    const ends = turnEnds(await rest(it));
    expect(ends).toHaveLength(1);
    expect(ends[0]).toMatchObject({ status: "failed" });
  });

  it("turn/completed during a capacity retry's turn/start is the turn's only end", async () => {
    const { fake, it } = await retryStarting();
    fake.fireNotification("turn/completed", {
      turn: { id: "turn-retry", status: "completed" },
    });
    fake.releaseTurnStart();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fake.fireExit(1);
    const events = await rest(it);
    const ends = turnEnds(events);
    expect(ends).toHaveLength(1);
    expect(ends[0]).toMatchObject({ status: "completed" });
    // The exit finds no turn: it reports the exit, not a failed turn.
    expect(events.at(-1)?.kind).toBe("system_text");
  });

  it("close during a capacity retry's turn/start ends nothing later", async () => {
    const { session, fake, it } = await retryStarting();
    session.close();
    fake.releaseTurnStart(new Error("Session closed"));
    expect(turnEnds(await rest(it))).toHaveLength(0);
  });

  it("turn/completed during send's turn/start is the turn's only end", async () => {
    const { session, fake, it } = await bootstrapped();
    fake.holdTurnStart = true;
    const sent = session.send("quick");
    for (let i = 0; i < 100 && !fake.turnStartPending; i++)
      await Promise.resolve();
    expect(fake.turnStartPending).toBe(true);
    fake.fireNotification("turn/completed", {
      turn: { id: "turn-quick", status: "completed" },
    });
    fake.releaseTurnStart();
    await sent;
    fake.fireExit(1);
    const events = await rest(it);
    const ends = turnEnds(events);
    expect(ends).toHaveLength(1);
    expect(ends[0]).toMatchObject({ status: "completed" });
    expect(events.at(-1)?.kind).toBe("system_text");
  });
});

// ---------------------------------------------------------------------------
// Turn watchdog (task 04617adf). After a terminal error notification Codex is
// expected to send turn/completed. When our thread stays silent instead, the
// session ends the turn itself, so the orchestrator's pending turn cannot
// hang, and it still emits exactly one turn_completed per send.
// ---------------------------------------------------------------------------
describe("CodexSession turn watchdog", () => {
  async function watched(overrides: Partial<CodexSessionInitOpts> = {}) {
    const watchdog = retryClock("watchdog");
    const ctx = await bootstrapped(undefined, {
      ...overrides,
      scheduleTurnWatchdog: (delayMs, run) =>
        watchdog.scheduleRetry(delayMs, run),
    });
    return { ...ctx, watchdog };
  }
  const armed = (clock: ReturnType<typeof retryClock>) =>
    clock.pending.filter((t) => !t.cancelled);
  function terminalError(
    fake: FakeCodexTransport,
    message: string,
    extra: Record<string, unknown> = {},
  ): void {
    fake.fireNotification("error", {
      error: { message, ...extra },
      willRetry: false,
      threadId: FIXTURE_THREAD_ID,
      turnId: "turn-1",
    });
  }
  // Nothing else was queued: the next event is the next thing Codex sends.
  async function expectNothingQueued(
    fake: FakeCodexTransport,
    it: AsyncIterator<NormalizedEvent>,
  ): Promise<void> {
    fake.fireStderr("marker");
    expect(expectKind(await nextEvent(it, "marker"), "system_text").text).toBe(
      "[codex stderr] marker",
    );
  }

  it("ends a turn that stays silent after a terminal error, once, and interrupts it", async () => {
    const { session, fake, it, watchdog } = await watched();
    await session.send("go");
    fake.fireNotification("turn/started", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-1" },
    });
    // A retryable error does not end the turn, so it does not arm.
    fake.fireNotification("error", {
      error: { message: "Reconnecting... 1/5" },
      willRetry: true,
      threadId: FIXTURE_THREAD_ID,
      turnId: "turn-1",
    });
    expectKind(await nextEvent(it, "retry notice"), "system_text");
    expect(armed(watchdog)).toHaveLength(0);

    terminalError(fake, "stream broke");
    expectKind(await nextEvent(it, "terminal error"), "error");
    expect(armed(watchdog).map((t) => t.delayMs)).toEqual([
      CODEX_TURN_ERROR_WATCHDOG_MS,
    ]);
    await watchdog.runNext();
    expect(
      expectKind(await nextEvent(it, "watchdog end"), "turn_completed"),
    ).toMatchObject({
      status: "failed",
      error: "stream broke",
      backendStopped: true,
    });
    expect(
      fake.requests
        .filter((r) => r.method === "turn/interrupt")
        .map((r) => r.params),
    ).toEqual([{ threadId: FIXTURE_THREAD_ID, turnId: "turn-1" }]);

    // The abandoned turn's own completion lands after the next turn started:
    // it must not end the new turn.
    await session.send("again");
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-1", status: "interrupted" },
    });
    fake.fireNotification("turn/started", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-2" },
    });
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-2", status: "completed" },
    });
    const next = expectKind(await nextEvent(it, "next turn"), "turn_completed");
    expect(next.status).toBe("completed");
    expect(next.backendStopped).toBeUndefined();
  });

  it("only traffic on our own thread keeps the turn alive", async () => {
    const { session, fake, it, watchdog } = await watched();
    await session.send("go");
    terminalError(fake, "stream broke");
    expectKind(await nextEvent(it, "terminal error"), "error");
    const first = armed(watchdog)[0];

    fireItem(
      fake,
      { type: "agentMessage", id: "after-error", text: "still here" },
      FIXTURE_THREAD_ID,
    );
    expectKind(await nextEvent(it, "our activity"), "assistant_text");
    expect(first.cancelled).toBe(true);
    expect(armed(watchdog).map((t) => t.delayMs)).toEqual([
      CODEX_TURN_ERROR_WATCHDOG_MS,
    ]);
    const second = armed(watchdog)[0];

    // A notification with no thread id and a foreign thread's traffic say
    // nothing about our turn.
    fake.fireNotification("warning", { message: "heads up" });
    expectKind(await nextEvent(it, "threadless notice"), "system_text");
    fake.fireNotification("turn/started", {
      threadId: "thread-other",
      turn: { id: "turn-other" },
    });
    expect(second.cancelled).toBe(false);
    expect(armed(watchdog)).toHaveLength(1);

    await watchdog.runNext();
    expect(
      expectKind(await nextEvent(it, "watchdog end"), "turn_completed"),
    ).toMatchObject({ status: "failed", error: "stream broke" });
  });

  it("a turn/completed in time leaves the next turn alone", async () => {
    const { session, fake, it, watchdog } = await watched();
    await session.send("go");
    terminalError(fake, "stream broke");
    expectKind(await nextEvent(it, "terminal error"), "error");
    expect(armed(watchdog)).toHaveLength(1);
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { status: "failed", error: { message: "stream broke" } },
    });
    const codexEnd = expectKind(
      await nextEvent(it, "codex end"),
      "turn_completed",
    );
    expect(codexEnd).toMatchObject({ status: "failed", error: "stream broke" });
    expect(codexEnd.backendStopped).toBeUndefined();

    // Any timer still live from the first turn fires during a healthy one.
    await session.send("next");
    for (const timer of armed(watchdog)) {
      timer.cancelled = true;
      timer.run();
    }
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { status: "completed" },
    });
    expect(
      expectKind(await nextEvent(it, "next turn"), "turn_completed").status,
    ).toBe("completed");
  });

  it("with no turn id known: no interrupt, and the first late completion is dropped", async () => {
    const { session, fake, it, watchdog } = await watched();
    await session.send("go");
    terminalError(fake, "stream broke");
    expectKind(await nextEvent(it, "terminal error"), "error");
    await watchdog.runNext();
    // No interrupt went to codex, so it wrote no interruption note.
    expect(
      expectKind(await nextEvent(it, "watchdog end"), "turn_completed")
        .backendStopped,
    ).toBeUndefined();
    expect(fake.interruptCount()).toBe(0);

    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { status: "interrupted" },
    });
    await expectNothingQueued(fake, it);

    // The drop was for that one completion: the next turn ends normally.
    await session.send("next");
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { status: "completed" },
    });
    expect(
      expectKind(await nextEvent(it, "next turn"), "turn_completed").status,
    ).toBe("completed");
  });

  it("a late turn/started names the abandoned turn", async () => {
    const { session, fake, it, watchdog } = await watched();
    await session.send("go");
    terminalError(fake, "stream broke");
    expectKind(await nextEvent(it, "terminal error"), "error");
    await watchdog.runNext();
    expectKind(await nextEvent(it, "watchdog end"), "turn_completed");

    fake.fireNotification("turn/started", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-late" },
    });
    await session.send("next");
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-late", status: "interrupted" },
    });
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-2", status: "completed" },
    });
    expect(
      expectKind(await nextEvent(it, "next turn"), "turn_completed").status,
    ).toBe("completed");
  });

  it("waits while an approval is open, and ends the turn once it is answered", async () => {
    const { session, fake, it, watchdog } = await watched();
    await session.send("go");
    fake.fireNotification("turn/started", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-1" },
    });
    const answer = fireExecApproval(fake, "wd-appr", "ls", null);
    // A failing run closes the session first; keep that out of the report.
    ignoreUnanswered(answer);
    expectKind(await nextEvent(it, "approval"), "approval_request");
    terminalError(fake, "stream broke");
    expectKind(await nextEvent(it, "terminal error"), "error");

    await watchdog.runNext();
    expect(armed(watchdog).map((t) => t.delayMs)).toEqual([
      CODEX_TURN_ERROR_WATCHDOG_MS,
    ]);
    expect(fake.interruptCount()).toBe(0);
    await expectNothingQueued(fake, it);

    await session.approve("wd-appr", { kind: "deny" });
    await answer;
    await watchdog.runNext();
    expect(
      expectKind(await nextEvent(it, "watchdog end"), "turn_completed"),
    ).toMatchObject({ status: "failed", error: "stream broke" });
  });

  it("a capacity error ends as capacity, with no retry", async () => {
    const retries = retryClock();
    const { session, fake, it, watchdog } = await watched({
      scheduleRetry: (delayMs, run) => retries.scheduleRetry(delayMs, run),
    });
    await session.send("go");
    terminalError(fake, "provider full", {
      codexErrorInfo: "serverOverloaded",
    });
    expect(armed(watchdog)).toHaveLength(1);
    await watchdog.runNext();
    expect(
      expectKind(await nextEvent(it, "watchdog end"), "turn_completed"),
    ).toMatchObject({
      status: "failed",
      error: "provider full",
      causedByProviderCapacity: true,
    });
    expect(retries.pending).toHaveLength(0);
  });

  it("an auth-shaped error after the auth signal ends as an auth failure", async () => {
    const { session, fake, it, watchdog } = await watched();
    await session.send("go");
    fake.fireNotification("turn/started", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-1" },
    });
    fake.fireStderr("ERROR: 401 Unauthorized while connecting to OpenAI");
    expectKind(await nextEvent(it, "auth signal"), "auth_needed");
    terminalError(fake, "401 Unauthorized");
    // The terminal error keeps its line; a second auth_needed ahead of it is
    // allowed (the orchestrator shows one card per turn).
    let ev = await nextEvent(it, "terminal error");
    if (ev.kind === "auth_needed") ev = await nextEvent(it, "terminal error");
    expect(expectKind(ev, "error").message).toContain("401");
    await watchdog.runNext();
    const done = expectKind(
      await nextEvent(it, "watchdog end"),
      "turn_completed",
    );
    expect(done.status).toBe("failed");
    // The sign-in card explains the failure: no second line for it.
    expect(done.error).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// No-answer watchdog (task 95802f3b). A model request that the provider never
// answers leaves codex silent with no timeout of its own: no error, no retry,
// no turn/completed. When our thread stays silent for CODEX_TURN_SILENCE_MS
// while nothing the turn legitimately waits on is open, the session stops the
// turn and ends it as failed with providerNoAnswer, so the orchestrator keeps
// the session usable and delivers what is queued.
// ---------------------------------------------------------------------------
describe("CodexSession no-answer watchdog", () => {
  const NO_ANSWER = msg("systemEntries.backendFailure.providerNoAnswer", {
    minutes: CODEX_TURN_SILENCE_MS / 60_000,
  });
  async function silent(overrides: Partial<CodexSessionInitOpts> = {}) {
    const silence = retryClock("silence");
    const ctx = await bootstrapped(undefined, {
      ...overrides,
      scheduleSilenceWatchdog: (delayMs, run) =>
        silence.scheduleRetry(delayMs, run),
    });
    return { ...ctx, silence };
  }
  const armed = (clock: ReturnType<typeof retryClock>) =>
    clock.pending.filter((t) => !t.cancelled);
  function turnStarted(fake: FakeCodexTransport, id = "turn-1"): void {
    fake.fireNotification("turn/started", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id },
    });
  }
  function itemStarted(
    fake: FakeCodexTransport,
    item: Record<string, unknown>,
  ): void {
    fake.fireNotification("item/started", {
      item,
      threadId: FIXTURE_THREAD_ID,
    });
  }
  // Nothing else was queued: the next event is the next thing Codex sends.
  async function expectNothingQueued(
    fake: FakeCodexTransport,
    it: AsyncIterator<NormalizedEvent>,
  ): Promise<void> {
    fake.fireStderr("marker");
    expect(expectKind(await nextEvent(it, "marker"), "system_text").text).toBe(
      "[codex stderr] marker",
    );
  }
  // Skip whatever the last notification showed (a card, or nothing).
  async function drainTo(
    fake: FakeCodexTransport,
    it: AsyncIterator<NormalizedEvent>,
    tag: string,
  ): Promise<void> {
    fake.fireStderr(tag);
    for (let i = 0; i < 10; i++) {
      const ev = await nextEvent(it, tag);
      if (ev.kind === "system_text" && ev.text === `[codex stderr] ${tag}`)
        return;
    }
    throw new Error(`no ${tag} marker`);
  }
  // The fire held the turn: a new timer of the full window, no interrupt and
  // no event.
  async function expectHeld(
    fake: FakeCodexTransport,
    it: AsyncIterator<NormalizedEvent>,
    silence: ReturnType<typeof retryClock>,
  ): Promise<void> {
    expect(armed(silence).map((t) => t.delayMs)).toEqual([
      CODEX_TURN_SILENCE_MS,
    ]);
    expect(fake.interruptCount()).toBe(0);
    await expectNothingQueued(fake, it);
  }
  async function expectNoAnswerEnd(
    fake: FakeCodexTransport,
    it: AsyncIterator<NormalizedEvent>,
  ): Promise<void> {
    const done = expectKind(
      await nextEvent(it, "no-answer end"),
      "turn_completed",
    );
    expect(done.status).toBe("failed");
    expect(done.providerNoAnswer).toBe(true);
    expect(done.error).toEqual(NO_ANSWER);
    expect(done.causedByProviderCapacity).toBeFalsy();
    expect(done.backendStopped).toBe(true);
    expect(
      fake.requests
        .filter((r) => r.method === "turn/interrupt")
        .map((r) => r.params),
    ).toEqual([{ threadId: FIXTURE_THREAD_ID, turnId: "turn-1" }]);
  }

  it("stops a turn that stays silent, once, and drops the stopped turn's late completion", async () => {
    const { session, fake, it, silence } = await silent();
    await session.send("go");
    turnStarted(fake);
    expect(armed(silence).map((t) => t.delayMs)).toEqual([
      CODEX_TURN_SILENCE_MS,
    ]);
    await silence.runNext();
    await expectNoAnswerEnd(fake, it);
    // The turn is over: nothing is armed for it any more.
    expect(armed(silence)).toHaveLength(0);

    // The stopped turn's own completion lands after the next turn started:
    // it must not end the new turn.
    await session.send("again");
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-1", status: "interrupted" },
    });
    turnStarted(fake, "turn-2");
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-2", status: "completed" },
    });
    const next = expectKind(await nextEvent(it, "next turn"), "turn_completed");
    expect(next.status).toBe("completed");
    expect(next.providerNoAnswer).toBeUndefined();
    expect(next.backendStopped).toBeUndefined();
  });

  it("only traffic on our own thread keeps the turn alive", async () => {
    const { session, fake, it, silence } = await silent();
    await session.send("go");
    turnStarted(fake);
    const first = armed(silence)[0];

    fireItem(
      fake,
      { type: "agentMessage", id: "a-1", text: "working" },
      FIXTURE_THREAD_ID,
    );
    expectKind(await nextEvent(it, "our activity"), "assistant_text");
    expect(first.cancelled).toBe(true);
    expect(armed(silence).map((t) => t.delayMs)).toEqual([
      CODEX_TURN_SILENCE_MS,
    ]);
    const second = armed(silence)[0];

    // A threadless push and a foreign thread's traffic say nothing about
    // our turn.
    fake.fireNotification("warning", { message: "heads up" });
    expectKind(await nextEvent(it, "threadless notice"), "system_text");
    fake.fireNotification("turn/started", {
      threadId: "thread-other",
      turn: { id: "turn-other" },
    });
    expect(second.cancelled).toBe(false);
    expect(armed(silence)).toHaveLength(1);

    await silence.runNext();
    await expectNoAnswerEnd(fake, it);
  });

  it("a turn that ends in time leaves nothing armed, and the next turn arms again", async () => {
    const { session, fake, it, silence } = await silent();
    await session.send("go");
    turnStarted(fake);
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-1", status: "completed" },
    });
    expectKind(await nextEvent(it, "turn end"), "turn_completed");
    expect(armed(silence)).toHaveLength(0);

    await session.send("next");
    expect(armed(silence)).toHaveLength(1);
  });

  // Items codex does not bound itself: the turn waits on a tool, not on the
  // provider.
  const holding: Record<string, unknown>[] = [
    {
      type: "mcpToolCall",
      id: "hold-1",
      server: "srv",
      tool: "slow",
      status: "inProgress",
      arguments: {},
    },
    {
      type: "dynamicToolCall",
      id: "hold-1",
      namespace: null,
      tool: "slow",
      arguments: {},
      status: "inProgress",
      contentItems: null,
      success: null,
    },
    {
      type: "collabAgentToolCall",
      id: "hold-1",
      tool: "wait",
      status: "inProgress",
      senderThreadId: FIXTURE_THREAD_ID,
      receiverThreadIds: [],
      prompt: null,
      agentsStates: {},
    },
    { type: "sleep", id: "hold-1", durationMs: 900_000 },
  ];
  for (const item of holding) {
    it(`an open ${item.type as string} holds the turn until it completes`, async () => {
      const { session, fake, it, silence } = await silent();
      await session.send("go");
      turnStarted(fake);
      itemStarted(fake, item);
      // Drain whatever card the start shows.
      await drainTo(fake, it, "drain");
      await silence.runNext();
      await expectHeld(fake, it, silence);
      await silence.runNext();
      await expectHeld(fake, it, silence);

      fake.fireNotification("item/completed", {
        item: { ...item, status: "completed" },
        threadId: FIXTURE_THREAD_ID,
      });
      // The completion is traffic: drain what it shows, then stay silent.
      await drainTo(fake, it, "drain2");
      await silence.runNext();
      await expectNoAnswerEnd(fake, it);
    });
  }

  it("an open command does not hold the turn: codex goes back to the model while it runs", async () => {
    const { session, fake, it, silence } = await silent();
    await session.send("go");
    turnStarted(fake);
    itemStarted(fake, {
      type: "commandExecution",
      id: "cmd-1",
      command: "sleep 3600",
      cwd: "/work",
      processId: "42",
      status: "inProgress",
      aggregatedOutput: null,
      exitCode: null,
    });
    expectKind(await nextEvent(it, "command card"), "tool_call");
    await silence.runNext();
    // Stopped, not held.
    expect(fake.interruptCount()).toBe(1);
    await expectNoAnswerEnd(fake, it);
  });

  it("an open approval holds the turn until it is answered", async () => {
    const { session, fake, it, silence } = await silent();
    await session.send("go");
    turnStarted(fake);
    const answer = fireExecApproval(fake, "na-appr", "ls", null);
    ignoreUnanswered(answer);
    expectKind(await nextEvent(it, "approval"), "approval_request");
    await silence.runNext();
    await expectHeld(fake, it, silence);

    await session.approve("na-appr", { kind: "deny" });
    await answer;
    await silence.runNext();
    await expectNoAnswerEnd(fake, it);
  });

  it("holds while turn/start is in flight", async () => {
    const { session, fake, it, silence } = await silent();
    fake.holdTurnStart = true;
    const sent = session.send("go");
    for (let i = 0; i < 100 && !fake.turnStartPending; i++)
      await Promise.resolve();
    expect(fake.turnStartPending).toBe(true);
    expect(armed(silence)).toHaveLength(1);
    await silence.runNext();
    await expectHeld(fake, it, silence);

    fake.releaseTurnStart();
    await sent;
    turnStarted(fake);
    await silence.runNext();
    await expectNoAnswerEnd(fake, it);
  });

  it("holds while the member's abort is in flight", async () => {
    const { session, fake, it, silence } = await silent();
    await session.send("go");
    turnStarted(fake);
    await session.abort();
    expect(fake.interruptCount()).toBe(1);
    await silence.runNext();
    expect(armed(silence)).toHaveLength(1);
    // Only the member's interrupt: the watchdog sent none of its own.
    expect(fake.interruptCount()).toBe(1);
    await expectNothingQueued(fake, it);

    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-1", status: "interrupted" },
    });
    const done = expectKind(await nextEvent(it, "abort end"), "turn_completed");
    expect(done.status).toBe("interrupted");
    expect(done.providerNoAnswer).toBeUndefined();
    expect(done.backendStopped).toBeUndefined();
    expect(armed(silence)).toHaveLength(0);
  });

  it("is off during capacity backoff and on again for the retry turn", async () => {
    const retries = retryClock();
    const { session, fake, it, silence } = await silent({
      scheduleRetry: (delayMs, run) => retries.scheduleRetry(delayMs, run),
    });
    await session.send("go");
    turnStarted(fake);
    fake.fireNotification("error", {
      error: { message: "full", codexErrorInfo: "serverOverloaded" },
      willRetry: false,
      threadId: FIXTURE_THREAD_ID,
      turnId: "turn-1",
    });
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-1", status: "failed" },
    });
    expectKind(
      await nextEvent(it, "capacity retry"),
      "provider_capacity_retry",
    );
    expect(armed(silence)).toHaveLength(0);

    await retries.runNext();
    expect(fake.requests.filter((r) => r.method === "turn/start")).toHaveLength(
      2,
    );
    expect(armed(silence).map((t) => t.delayMs)).toEqual([
      CODEX_TURN_SILENCE_MS,
    ]);
  });
});

// ---------------------------------------------------------------------------
// file_view (imageView). Uses a temp source file (cleaned in afterAll); the
// attachment copy lands under the test's temp STATE_ROOT (preload-managed).
// ---------------------------------------------------------------------------
describe("CodexSession image view", () => {
  it("imageView with a readable file -> file_view attachment", async () => {
    const dir = mkdtempSync(join(tmpdir(), "isomux-codex-img-"));
    tempDirs.push(dir);
    const imgPath = join(dir, "shot.png");
    // Minimal PNG signature bytes - enough for statSync/readFileSync to succeed.
    writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));

    const { fake, it } = await bootstrapped();
    fireItem(fake, { type: "imageView", path: imgPath });
    const ev = expectKind(await nextEvent(it, "file_view"), "file_view");
    expect(ev.title).toBe("shot.png");
    expect(ev.attachments).toHaveLength(1);
    expect(ev.attachments[0].originalName).toBe("shot.png");
    expect(ev.attachments[0].mediaType).toContain("image/");
  });

  it("imageView with an unreadable path -> system_text fallback", async () => {
    const { fake, it } = await bootstrapped();
    fireItem(fake, { type: "imageView", path: "/no/such/file/nope.png" });
    // A notice in place of the file_view, not a hang or a broken card.
    expectKind(await nextEvent(it, "system_text"), "system_text");
  });

  // Slice 2a of task b94dfd25: an isolated member's image is read through
  // their host, and the events after it keep their place while it is read.
  it("an isolated member's image is read through their host, before the events that follow it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "isomux-codex-img-"));
    tempDirs.push(dir);
    const imgPath = join(dir, "member.png");
    writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));
    const made = createMember(`CodexImage${Date.now()}`, { role: "member" });
    if (!made.ok) throw new Error(made.error);
    const iso = await isolateMember(made.user.id);
    try {
      const reads: string[] = [];
      const host = iso.member.host as unknown as { fs: AgentFs };
      const base = host.fs;
      host.fs = {
        ...base,
        readBytes: async (path, max) => {
          reads.push(path);
          // A slow runner: the message fired after the image arrives first.
          await Bun.sleep(50);
          return base.readBytes(path, max);
        },
      };
      const { fake, it } = await bootstrapped(undefined, {
        env: buildEnvForUserId(made.user.id),
      });
      const genPath = join(dir, "generated.png");
      writeFileSync(genPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0b]));
      fireItem(fake, { type: "imageView", path: imgPath });
      fireItem(fake, {
        type: "imageGeneration",
        savedPath: genPath,
        status: "completed",
      });
      fireItem(fake, { type: "agentMessage", text: "after the images" });
      const events = [
        await nextEvent(it, "file_view"),
        await nextEvent(it, "generated file_view"),
        await nextEvent(it, "message"),
      ];
      expect(events.map((ev) => ev.kind)).toEqual([
        "file_view",
        "file_view",
        "assistant_text",
      ]);
      // Both through the member's host. The two reads run at once, so only
      // the events have an order (task b94dfd25 2d-ii-b: 4 of 15 runs read
      // the generated image first).
      expect([...reads].sort()).toEqual([imgPath, genPath].sort());
    } finally {
      iso.dispose();
    }
  });
});

// ---------------------------------------------------------------------------
// Inbound attachments follow the shared path-notice convention
// (server/attachment-prompt.ts, which owns resolve, format, skip and order):
// no localImage, no inlined contents, one text item after the message text.
// Fixture files live under the preload-managed temp STATE_ROOT.
// ---------------------------------------------------------------------------
describe("CodexSession user input", () => {
  const AGENT_ID = `test-codex-input-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;
  const FILES_DIR = join(STATE_ROOT, "logs", AGENT_ID, "files");

  function fixture(filename: string, contents: Buffer | string) {
    mkdirSync(FILES_DIR, { recursive: true });
    writeFileSync(join(FILES_DIR, filename), contents);
  }

  function att(filename: string, mediaType: string, size = 1) {
    return { filename, originalName: filename, mediaType, size };
  }

  afterAll(() => removeStateDir(join(STATE_ROOT, "logs", AGENT_ID)));

  async function sentInput(
    text: string,
    attachments?: ReturnType<typeof att>[],
  ): Promise<{ type: string; text?: string; text_elements?: unknown }[]> {
    const { session, fake } = await bootstrapped(undefined, {
      agentId: AGENT_ID,
    });
    await session.send(text, attachments);
    const turnStart = fake.requests.find((r) => r.method === "turn/start");
    return (
      turnStart?.params as {
        input: { type: string; text?: string; text_elements?: unknown }[];
      }
    ).input;
  }

  it("text only -> single text input", async () => {
    expect(await sentInput("hi")).toEqual([
      { type: "text", text: "hi", text_elements: [] },
    ]);
  });

  it("an image is a path notice, NOT localImage; a text file is not inlined", async () => {
    fixture("shot.png", Buffer.from([0x89, 0x50]));
    fixture("notes.md", "SECRET CONTENTS\n");
    const inputs = await sentInput("look", [
      att("shot.png", "image/png", 2),
      att("notes.md", "text/markdown", 16),
    ]);
    expect(inputs.map((i) => i.type)).toEqual(["text", "text"]);
    expect(inputs[0].text).toBe("look");
    expect(inputs[1].text).toContain(join(FILES_DIR, "shot.png"));
    expect(inputs[1].text).toContain(join(FILES_DIR, "notes.md"));
    expect(inputs[1].text).not.toContain("SECRET CONTENTS");
  });

  it("empty text and no resolvable attachments -> single empty text input", async () => {
    expect(await sentInput("", [att("gone.png", "image/png")])).toEqual([
      { type: "text", text: "", text_elements: [] },
    ]);
  });
});

// ---------------------------------------------------------------------------
// Subscription rate limits (the usage pill)
// ---------------------------------------------------------------------------

describe("codex subscription usage", () => {
  const week = { usedPercent: 34.5, windowDurationMins: 10080, resetsAt: null };
  const fiveHour = { usedPercent: 80, windowDurationMins: 300, resetsAt: null };

  // A full RateLimitSnapshot with the fields a test cares about overridden.
  function snapshot(
    over: Partial<Record<string, unknown>> = {},
  ): RateLimitSnapshot {
    return {
      limitId: "codex",
      limitName: null,
      normalModelSlug: null,
      primary: week,
      secondary: null,
      credits: null,
      individualLimit: null,
      spendControlReached: null,
      planType: "plus",
      rateLimitReachedType: null,
      ...over,
    };
  }

  // The merge rule for `spendControlReached`, which is the ONE field in a
  // snapshot merge that does not fall back to the older value. Codex 0.153.4
  // added it as required and documented `None` as "unavailable, not a
  // sparse-update recovery". The regression this guards: writing
  // `newer ?? older` here, the way every neighbouring field is written (the
  // session-level sparse-merge tests below hold those), would keep reporting
  // a spend control the backend has stopped reporting.
  it("spendControlReached: a newer null beats an older value, rather than falling back", () => {
    for (const older of [true, false]) {
      const merged = mergeRateLimitSnapshots(
        snapshot({ spendControlReached: older }),
        snapshot({ spendControlReached: null }),
      );
      expect({ older, merged: merged.spendControlReached }).toEqual({
        older,
        merged: null,
      });
    }
  });

  // codexUsageLimitResetMs reads the reached type: a sparse update that
  // dropped it would turn a credit limit into a window limit with a reset.
  it("rateLimitReachedType falls back when the newer snapshot omits it", () => {
    const merged = mergeRateLimitSnapshots(
      snapshot({ rateLimitReachedType: "workspace_owner_credits_depleted" }),
      snapshot({ rateLimitReachedType: null }),
    );
    expect(merged.rateLimitReachedType).toBe(
      "workspace_owner_credits_depleted",
    );
  });

  async function usageOf(session: CodexSession) {
    const r = await session.getSubscriptionUsage();
    if (r.kind !== "usage") throw new Error(`expected usage, got ${r.kind}`);
    return r.usage;
  }

  // shortLabel is the pill's tag, from the same duration: only an exact week
  // is "WK", and an unknown duration has no tag.
  it("labels and tags a window by its duration and reads resetsAt in either epoch unit", () => {
    const windowOf = (win: Record<string, unknown>) => {
      const out = normalizeCodexSubscriptionUsage(
        snapshot({ primary: { ...week, ...win } }),
      );
      if (out.kind !== "usage") throw new Error(out.kind);
      return out.usage.windows[0];
    };
    for (const [minutes, label, shortLabel] of [
      [10080, "Weekly", "WK"],
      [20160, "14-day", "14d"],
      [1440, "Daily", "1d"],
      [300, "5-hour", "5h"],
      [43200, "30-day", "30d"],
      [90, "90-minute", "90m"],
      [null, "Plan allowance", null],
    ] as const) {
      const w = windowOf({ windowDurationMins: minutes });
      expect({
        durationMins: w.durationMins,
        label: w.label,
        shortLabel: w.shortLabel,
      }).toEqual({ durationMins: minutes, label, shortLabel });
    }
    // Codex sends seconds today (the reference script feeds it straight to
    // datetime.fromtimestamp) but the generated schema only promises a number.
    for (const [resetsAt, resetsAtMs] of [
      [1785000000, 1785000000000],
      [1785000000000, 1785000000000],
      [null, null],
      [0, null],
      ["soon", null],
    ] as const) {
      expect({
        resetsAt,
        resetsAtMs: windowOf({ resetsAt }).resetsAtMs,
      }).toEqual({ resetsAt, resetsAtMs });
    }
  });

  it("normalizes a snapshot into display order, longest window first", () => {
    // primary/secondary slot meaning has moved across codex versions, so the
    // ordering is derived from the durations, never from the slot.
    const out = normalizeCodexSubscriptionUsage(
      snapshot({ primary: fiveHour, secondary: week }),
    );
    expect(out).toEqual({
      kind: "usage",
      usage: {
        plan: "Plus",
        windows: [
          {
            label: "Weekly",
            shortLabel: "WK",
            durationMins: 10080,
            usedPercent: 34.5,
            resetsAtMs: null,
          },
          {
            label: "5-hour",
            shortLabel: "5h",
            durationMins: 300,
            usedPercent: 80,
            resetsAtMs: null,
          },
        ],
      },
    });
  });

  it("clamps out-of-range percentages at the wire boundary", () => {
    const out = normalizeCodexSubscriptionUsage(
      snapshot({
        primary: { ...week, usedPercent: 130 },
        secondary: { ...fiveHour, usedPercent: -4 },
      }),
    );
    expect(out).toEqual({
      kind: "usage",
      usage: {
        plan: "Plus",
        windows: [
          {
            label: "Weekly",
            shortLabel: "WK",
            durationMins: 10080,
            usedPercent: 100,
            resetsAtMs: null,
          },
          {
            label: "5-hour",
            shortLabel: "5h",
            durationMins: 300,
            usedPercent: 0,
            resetsAtMs: null,
          },
        ],
      },
    });
  });

  it("maps wire plan slugs to ChatGPT display names, unknown slugs verbatim (task bf1d2573)", () => {
    const planOf = (planType: string) => {
      const out = normalizeCodexSubscriptionUsage(snapshot({ planType }));
      if (out.kind !== "usage") throw new Error(out.kind);
      return out.usage.plan;
    };
    // The pill shows a display name, never the raw slug, and the three Pro
    // tiers stay distinguishable from each other.
    const pro = ["pro", "prolite", "promax"].map(planOf);
    expect(new Set(pro).size).toBe(3);
    for (const [i, slug] of ["pro", "prolite", "promax"].entries()) {
      expect(pro[i]).not.toBe(slug);
    }
    // Codex's own grouping: a "business" account shows as the Enterprise
    // tier, and "team" shows as the Business tier.
    expect(planOf("business")).toBe(planOf("enterprise"));
    expect(planOf("team")).toBe(planOf("self_serve_business_usage_based"));
    expect(planOf("team")).not.toBe(planOf("business"));
    // A slug this table doesn't know survives untouched.
    expect(planOf("future_plan")).toBe("future_plan");
  });

  it("separates 'nothing to report' from 'nothing asked yet'", () => {
    // A snapshot with no usable window is an answer: clear the pill.
    expect(
      normalizeCodexSubscriptionUsage(
        snapshot({ primary: null, secondary: null }),
      ),
    ).toEqual({ kind: "unavailable" });
    // No snapshot at all is not an answer.
    expect(normalizeCodexSubscriptionUsage(null)).toEqual({ kind: "unknown" });
  });

  it("serves pushed rate limits without issuing a read request", async () => {
    const { session, fake } = await bootstrapped();
    const beforePush = Date.now();
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot(),
    });
    const first = await session.getSubscriptionUsage();
    if (first.kind !== "usage")
      throw new Error(`expected usage, got ${first.kind}`);
    const usage = first.usage;
    expect(usage.plan).toBe("Plus");
    expect(usage.windows[0]).toEqual({
      label: "Weekly",
      shortLabel: "WK",
      durationMins: 10080,
      usedPercent: 34.5,
      resetsAtMs: null,
    });
    expect(
      fake.requests.some((r) => r.method === "account/rateLimits/read"),
    ).toBe(false);
    expect(first.observedAtMs).toBeGreaterThanOrEqual(beforePush);
    const second = await session.getSubscriptionUsage();
    expect(second.kind).toBe("usage");
    if (second.kind === "usage") {
      expect(second.observedAtMs).toBe(first.observedAtMs);
    }
  });

  it("issues a fresh rate-limit read for every forced refresh", async () => {
    const fake = new FakeCodexTransport();
    fake.rateLimitsReadResponse = {
      rateLimits: snapshot(),
      rateLimitsByLimitId: null,
      rateLimitResetCredits: null,
    };
    const { session } = await bootstrapped(fake);
    await session.getSubscriptionUsage({ forceRefresh: true });
    await session.getSubscriptionUsage({ forceRefresh: true });
    expect(
      fake.requests.filter((r) => r.method === "account/rateLimits/read")
        .length,
    ).toBe(2);
  });

  it("lets a forced read authoritatively clear older pushed limits", async () => {
    const fake = new FakeCodexTransport();
    const { session } = await bootstrapped(fake);
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot(),
    });
    expect((await session.getSubscriptionUsage()).kind).toBe("usage");
    fake.rateLimitsReadResponse = {
      rateLimits: null,
      rateLimitsByLimitId: null,
      rateLimitResetCredits: null,
    };
    expect(await session.getSubscriptionUsage({ forceRefresh: true })).toEqual({
      kind: "unavailable",
    });
  });

  it("merges sparse updates instead of letting a null clear a known value", async () => {
    const { session, fake } = await bootstrapped();
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({ secondary: fiveHour }),
    });
    // A rolling update carrying only a fresher weekly number: the plan and the
    // 5-hour window are "not included", NOT "gone".
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({
        limitId: "codex",
        primary: { ...week, usedPercent: 41 },
        secondary: null,
        planType: null,
      }),
    });
    const usage = await usageOf(session);
    expect(usage.plan).toBe("Plus");
    expect(usage.windows.map((w) => w.usedPercent)).toEqual([41, 80]);
  });

  it("merges window FIELDS, so a percentage-only update keeps duration and reset", async () => {
    // The sparse rule is recursive. Replacing the whole window on every push
    // would drop windowDurationMins - and with it the label, which is derived
    // from the duration - the first time codex sent a bare percentage.
    const { session, fake } = await bootstrapped();
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({
        primary: {
          usedPercent: 34.5,
          windowDurationMins: 10080,
          resetsAt: 1785000000,
        },
      }),
    });
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({
        primary: { usedPercent: 41, windowDurationMins: null, resetsAt: null },
      }),
    });
    const usage = await usageOf(session);
    expect(usage.windows[0]).toEqual({
      label: "Weekly",
      shortLabel: "WK",
      durationMins: 10080,
      usedPercent: 41,
      resetsAtMs: 1785000000000,
    });
  });

  it("keeps separate metered buckets apart and prefers the codex one", async () => {
    // A business account can meter more than one thing; blending two meters
    // would invent a number that describes neither.
    const { session, fake } = await bootstrapped();
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({
        limitId: "some-other-meter",
        primary: { ...week, usedPercent: 3 },
        planType: "business",
      }),
    });
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({ limitId: "codex", planType: "business" }),
    });
    const usage = await usageOf(session);
    expect(usage.windows[0].usedPercent).toBe(34.5);
  });

  it("falls back to one account/rateLimits/read before anything was pushed", async () => {
    const fake = new FakeCodexTransport();
    fake.rateLimitsReadResponse = {
      rateLimits: snapshot({ limitId: null, planType: "pro" }),
      rateLimitsByLimitId: null,
      rateLimitResetCredits: null,
    };
    const { session } = await bootstrapped(fake);
    expect((await usageOf(session)).windows[0].usedPercent).toBe(34.5);
    // Cached now: a second call is served locally.
    await session.getSubscriptionUsage();
    expect(
      fake.requests.filter((r) => r.method === "account/rateLimits/read")
        .length,
    ).toBe(1);
  });

  it("ingests the keyed buckets from a read, not just the legacy view", async () => {
    const fake = new FakeCodexTransport();
    fake.rateLimitsReadResponse = {
      // Historical single-bucket view describes a different meter here.
      rateLimits: snapshot({
        limitId: "legacy-meter",
        primary: { ...week, usedPercent: 2 },
      }),
      rateLimitsByLimitId: {
        codex: snapshot({ primary: { ...week, usedPercent: 77 } }),
      },
      rateLimitResetCredits: null,
    };
    const { session } = await bootstrapped(fake);
    expect((await usageOf(session)).windows[0].usedPercent).toBe(77);
  });

  it("lets a notification that lands mid-read win over the read's baseline", async () => {
    const fake = new FakeCodexTransport();
    fake.rateLimitsReadResponse = {
      rateLimits: snapshot({ primary: { ...week, usedPercent: 10 } }),
      rateLimitsByLimitId: null,
      rateLimitResetCredits: null,
    };
    fake.holdRateLimitsRead = true;
    const { session } = await bootstrapped(fake);
    const pending = session.getSubscriptionUsage();
    // The read is issued after bootstrap resolves, so wait for it to be in
    // flight before racing a notification against it.
    for (let i = 0; i < 200 && !fake.rateLimitsReadParked(); i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(fake.rateLimitsReadParked()).toBe(true);
    // Fresher data arrives while the read is still in flight.
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({ primary: { ...week, usedPercent: 55 } }),
    });
    fake.releaseRateLimitsRead();
    const result = await pending;
    expect(result.kind).toBe("usage");
    expect((await usageOf(session)).windows[0].usedPercent).toBe(55);
  });

  it("marks a forced caller that joins an overtaken read as refreshed", async () => {
    const fake = new FakeCodexTransport();
    fake.rateLimitsReadResponse = {
      rateLimits: snapshot({ primary: { ...week, usedPercent: 10 } }),
      rateLimitsByLimitId: null,
      rateLimitResetCredits: null,
    };
    fake.holdRateLimitsRead = true;
    const { session } = await bootstrapped(fake);
    const periodic = session.getSubscriptionUsage();
    for (let i = 0; i < 200 && !fake.rateLimitsReadParked(); i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({ primary: { ...week, usedPercent: 55 } }),
    });
    const forced = session.getSubscriptionUsage({ forceRefresh: true });
    fake.releaseRateLimitsRead();
    await periodic;
    const result = await forced;
    expect(result).toMatchObject({
      kind: "usage",
      refreshed: true,
      usage: { windows: [{ usedPercent: 55 }] },
    });
  });

  it("lets a late read fill metadata a sparse push left null, without undoing it", async () => {
    // Sparse-first ordering: a percentage-only notification creates the bucket
    // while the read is still out. Skipping the read wholesale for an existing
    // key (the first version of this) meant the window's duration - and so its
    // label and reset time - never arrived.
    const fake = new FakeCodexTransport();
    fake.rateLimitsReadResponse = {
      rateLimits: snapshot({
        primary: {
          usedPercent: 10,
          windowDurationMins: 10080,
          resetsAt: 1785000000,
        },
      }),
      rateLimitsByLimitId: null,
      rateLimitResetCredits: null,
    };
    fake.holdRateLimitsRead = true;
    const { session } = await bootstrapped(fake);
    const pending = session.getSubscriptionUsage();
    for (let i = 0; i < 200 && !fake.rateLimitsReadParked(); i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({
        planType: null,
        primary: { usedPercent: 55, windowDurationMins: null, resetsAt: null },
      }),
    });
    fake.releaseRateLimitsRead();
    await pending;
    const usage = await usageOf(session);
    expect(usage.windows[0]).toEqual({
      // Fresher number from the push, metadata from the older read.
      label: "Weekly",
      shortLabel: "WK",
      durationMins: 10080,
      usedPercent: 55,
      resetsAtMs: 1785000000000,
    });
    // Plan came from the baseline too - the push left it null.
    expect(usage.plan).toBe("Plus");
  });

  it("files a keyed read entry under its MAP key, not its nullable limitId", async () => {
    // The response map key is the authoritative metered id; limitId inside the
    // snapshot is nullable metadata. Filing by the latter would drop a
    // { codex: {limitId: null} } entry into the legacy bucket, where it can
    // lose selection to an unrelated meter.
    const fake = new FakeCodexTransport();
    fake.rateLimitsReadResponse = {
      // Historical view, id-less: this is what occupies the legacy bucket.
      rateLimits: snapshot({
        limitId: null,
        primary: { ...week, usedPercent: 4 },
      }),
      // Keyed entry whose own limitId is absent. Filing it by that null would
      // land it on top of the legacy bucket above, and the pill would show 4.
      rateLimitsByLimitId: {
        codex: snapshot({
          limitId: null,
          primary: { ...week, usedPercent: 66 },
        }),
      },
      rateLimitResetCredits: null,
    };
    const { session } = await bootstrapped(fake);
    expect((await usageOf(session)).windows[0].usedPercent).toBe(66);
  });

  it("routes an id-less rolling update to the one bucket it can only mean", async () => {
    // Rolling updates may omit limitId entirely. With a single known meter
    // that is unambiguous, and filing it as a separate legacy bucket would
    // strand the fresher number where nothing displays it.
    const { session, fake } = await bootstrapped();
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({
        limitId: "codex",
        primary: {
          usedPercent: 20,
          windowDurationMins: 10080,
          resetsAt: 1785000000,
        },
      }),
    });
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({
        limitId: null,
        planType: null,
        primary: { usedPercent: 47, windowDurationMins: null, resetsAt: null },
      }),
    });
    const usage = await usageOf(session);
    expect(usage.plan).toBe("Plus");
    expect(usage.windows[0]).toEqual({
      label: "Weekly",
      shortLabel: "WK",
      durationMins: 10080,
      usedPercent: 47,
      resetsAtMs: 1785000000000,
    });
  });

  it("drops an id-less update when several meters make it ambiguous", async () => {
    // Misfiling would show one meter's number under another meter's name; the
    // next keyed push or read re-syncs, so dropping is the safe answer.
    const { session, fake } = await bootstrapped();
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({ limitId: "codex" }),
    });
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({
        limitId: "other-meter",
        primary: { ...week, usedPercent: 9 },
      }),
    });
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({
        limitId: null,
        primary: { ...week, usedPercent: 99 },
      }),
    });
    // codex bucket still reads its own last known value.
    expect((await usageOf(session)).windows[0].usedPercent).toBe(34.5);
  });

  it("reports 'unknown', not a clear, when the read fails", async () => {
    // An unreachable or unauthenticated read teaches us nothing, so a pill
    // populated from an earlier reading must survive it.
    const fake = new FakeCodexTransport();
    fake.rateLimitsReadError = new Error("not signed in");
    const { session } = await bootstrapped(fake);
    expect(await session.getSubscriptionUsage()).toEqual({ kind: "unknown" });
  });
});

describe("MCP servers with a secret (secrets B2)", () => {
  it("the thread config gets the placeholder in http_headers, never the value", () => {
    const { servers, placeholder } = placeholderMcpServers();
    expect(servers).toHaveLength(1);
    const text = JSON.stringify(codexThreadConfig(servers));
    expect(text).toContain(placeholder);
    expect(text).not.toContain(MCP_SECRET_VALUE);
  });
});

// Usage-limit stops, for the resume after the reset (server/limit-resume.ts).
// LIMIT_TEXT is a real Codex stop from an isomux conversation log
// (~/.isomux/logs/agent-1778482355712-dyrp/019ef5d8-4564-7b11-94fa-04facd047c75.jsonl,
// 2026-06-24), where only the text survives. The rest of the payloads follow
// the generated app-server types (ErrorNotification, TurnError,
// RateLimitSnapshot); no raw instance of them was found.
describe("Codex usage-limit stop", () => {
  const LIMIT_TEXT =
    "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Jun 25th, 2026 9:36 AM.";
  // Epoch seconds, as app-server sends them, in the future.
  const FIVE_HOUR_RESET = Math.floor(Date.now() / 1000) + 3 * 3600;
  const WEEK_RESET = FIVE_HOUR_RESET + 4 * 24 * 3600;

  function limits(over: Partial<RateLimitSnapshot> = {}): RateLimitSnapshot {
    return {
      limitId: "codex",
      limitName: null,
      normalModelSlug: null,
      primary: {
        usedPercent: 100,
        windowDurationMins: 300,
        resetsAt: FIVE_HOUR_RESET,
      },
      secondary: {
        usedPercent: 41,
        windowDurationMins: 10080,
        resetsAt: WEEK_RESET,
      },
      credits: null,
      individualLimit: null,
      spendControlReached: null,
      planType: "plus",
      rateLimitReachedType: "rate_limit_reached",
      ...over,
    };
  }

  // The stop as app-server reports it: the error notification, then the
  // failed turn.
  function fireStop(
    fake: FakeCodexTransport,
    codexErrorInfo = "usageLimitExceeded",
  ) {
    const error = {
      message: LIMIT_TEXT,
      codexErrorInfo,
      additionalDetails: null,
      misalignment: null,
    };
    fake.fireNotification("error", {
      error,
      willRetry: false,
      threadId: FIXTURE_THREAD_ID,
      turnId: "turn-1",
    });
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-1", status: "failed", error },
    });
  }

  const reads = (fake: FakeCodexTransport) =>
    fake.requests.filter((r) => r.method === "account/rateLimits/read").length;

  // The stop replaces Codex's sentence, which names the server's time zone
  // (task 9845e1da): no error event carries it. The first event after the
  // stop's notifications is the stop itself.
  for (const kind of CODEX_LIMIT_KINDS)
    it(`${kind}: reports the reset from the pushed limits, in place of the error, before the turn's end`, async () => {
      const { session, fake, it } = await bootstrapped();
      fake.fireNotification("account/rateLimits/updated", {
        rateLimits: limits(),
      });
      await session.send("work");
      fireStop(fake, kind);
      expect(await nextEvent(it, "stop")).toEqual({
        kind: "usage_limit_stop",
        resetsAtMs: FIVE_HOUR_RESET * 1000,
      });
      expect(
        expectKind(await nextEvent(it, "turn end"), "turn_completed").status,
      ).toBe("failed");
      expect(reads(fake)).toBe(0);
    });

  // No turn/completed: the watchdog ends the turn on the notification's error.
  for (const kind of CODEX_LIMIT_KINDS)
    it(`${kind}: the turn watchdog ends a silent usage-limited turn with the reset`, async () => {
      const watchdog = retryClock("watchdog");
      const { session, fake, it } = await bootstrapped(undefined, {
        scheduleTurnWatchdog: (delayMs, run) =>
          watchdog.scheduleRetry(delayMs, run),
      });
      fake.fireNotification("account/rateLimits/updated", {
        rateLimits: limits(),
      });
      await session.send("work");
      fake.fireNotification("error", {
        error: { message: LIMIT_TEXT, codexErrorInfo: kind },
        willRetry: false,
        threadId: FIXTURE_THREAD_ID,
        turnId: "turn-1",
      });
      await watchdog.runNext();
      expect(await nextEvent(it, "stop")).toEqual({
        kind: "usage_limit_stop",
        resetsAtMs: FIVE_HOUR_RESET * 1000,
      });
      expect(
        expectKind(await nextEvent(it, "turn end"), "turn_completed").status,
      ).toBe("failed");
    });

  it("reads the limits once when the push does not show the stop, and ends the turn after the read", async () => {
    const fake = new FakeCodexTransport();
    fake.holdRateLimitsRead = true;
    const { session, it } = await bootstrapped(fake);
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: limits({
        rateLimitReachedType: null,
        primary: { usedPercent: 97, windowDurationMins: 300, resetsAt: 1 },
      }),
    });
    await session.send("work");
    fireStop(fake);
    await Promise.resolve();
    expect(reads(fake)).toBe(1);
    fake.rateLimitsReadResponse = {
      rateLimits: limits(),
      rateLimitsByLimitId: null,
      rateLimitResetCredits: null,
    };
    fake.releaseRateLimitsRead();
    expect(await nextEvent(it, "stop")).toEqual({
      kind: "usage_limit_stop",
      resetsAtMs: FIVE_HOUR_RESET * 1000,
    });
    expectKind(await nextEvent(it, "turn end"), "turn_completed");
  });

  it("a pushed reset already past is read again: the stop carries the read's reset", async () => {
    // The cache still shows the 5-hour window that stopped an earlier turn;
    // this turn hit the weekly limit.
    const fake = new FakeCodexTransport();
    const past = Math.floor(Date.now() / 1000) - 60;
    fake.rateLimitsReadResponse = {
      rateLimits: limits({
        primary: {
          usedPercent: 3,
          windowDurationMins: 300,
          resetsAt: FIVE_HOUR_RESET,
        },
        secondary: {
          usedPercent: 100,
          windowDurationMins: 10080,
          resetsAt: WEEK_RESET,
        },
      }),
      rateLimitsByLimitId: null,
      rateLimitResetCredits: null,
    };
    const { session, it } = await bootstrapped(fake);
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: limits({
        primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: past },
      }),
    });
    await session.send("work");
    fireStop(fake);
    expect(await nextEvent(it, "stop")).toEqual({
      kind: "usage_limit_stop",
      resetsAtMs: WEEK_RESET * 1000,
    });
    expectKind(await nextEvent(it, "turn end"), "turn_completed");
    expect(reads(fake)).toBe(1);
  });

  it("a read that does not answer in time ends the turn with no stop: Codex's sentence is shown, then the turn ends", async () => {
    const clock = retryClock();
    const fake = new FakeCodexTransport();
    fake.holdRateLimitsRead = true;
    const { session, it } = await bootstrapped(fake, {
      scheduleRetry: (delayMs, run) => clock.scheduleRetry(delayMs, run),
    });
    await session.send("work");
    fireStop(fake);
    expect(clock.pending.map((t) => t.delayMs)).toEqual([
      CODEX_LIMIT_RESET_READ_MS,
    ]);
    await clock.runNext();
    expect(expectKind(await nextEvent(it, "error"), "error").message).toBe(
      LIMIT_TEXT,
    );
    expectKind(await nextEvent(it, "turn end"), "turn_completed");
  });

  it("a usage-limited turn the subprocess ends before turn/completed still shows Codex's sentence", async () => {
    const { session, fake, it } = await bootstrapped();
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: limits(),
    });
    await session.send("work");
    fake.fireNotification("error", {
      error: { message: LIMIT_TEXT, codexErrorInfo: "usageLimitExceeded" },
      willRetry: false,
      threadId: FIXTURE_THREAD_ID,
      turnId: "turn-1",
    });
    fake.fireExit(1);
    expect(expectKind(await nextEvent(it, "error"), "error").message).toBe(
      LIMIT_TEXT,
    );
    expect(
      expectKind(await nextEvent(it, "exit failure"), "turn_completed").status,
    ).toBe("failed");
  });

  it("another failure reports no stop and reads nothing", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("work");
    fireStop(fake, "badRequest");
    expectKind(await nextEvent(it, "error"), "error");
    expectKind(await nextEvent(it, "turn end"), "turn_completed");
    expect(reads(fake)).toBe(0);
  });

  // The error notification names the limit and the turn/completed after it
  // does not: the notification alone marks the stop.
  for (const kind of CODEX_LIMIT_KINDS)
    it(`${kind}: the error notification marks the stop when the turn's error names no kind`, async () => {
      const { session, fake, it } = await bootstrapped();
      fake.fireNotification("account/rateLimits/updated", {
        rateLimits: limits(),
      });
      await session.send("work");
      fake.fireNotification("error", {
        error: { message: LIMIT_TEXT, codexErrorInfo: kind },
        willRetry: false,
        threadId: FIXTURE_THREAD_ID,
        turnId: "turn-1",
      });
      fake.fireNotification("turn/completed", {
        threadId: FIXTURE_THREAD_ID,
        turn: {
          id: "turn-1",
          status: "failed",
          error: { message: LIMIT_TEXT, codexErrorInfo: null },
        },
      });
      expect(await nextEvent(it, "stop")).toEqual({
        kind: "usage_limit_stop",
        resetsAtMs: FIVE_HOUR_RESET * 1000,
      });
    });

  for (const kind of CODEX_LIMIT_KINDS)
    it(`${kind}: the turn's own error alone marks the stop`, async () => {
      const { session, fake, it } = await bootstrapped();
      fake.fireNotification("account/rateLimits/updated", {
        rateLimits: limits(),
      });
      await session.send("work");
      fake.fireNotification("turn/completed", {
        threadId: FIXTURE_THREAD_ID,
        turn: {
          id: "turn-1",
          status: "failed",
          error: { message: LIMIT_TEXT, codexErrorInfo: kind },
        },
      });
      expect((await nextEvent(it, "stop")).kind).toBe("usage_limit_stop");
    });

  describe("codexUsageLimitResetMs", () => {
    it("takes the window at the limit, in epoch ms", () => {
      expect(codexUsageLimitResetMs(limits())).toBe(FIVE_HOUR_RESET * 1000);
    });
    it("waits for the later reset when both windows are at the limit", () => {
      const both = limits({
        secondary: {
          usedPercent: 100,
          windowDurationMins: 10080,
          resetsAt: WEEK_RESET,
        },
      });
      expect(codexUsageLimitResetMs(both)).toBe(WEEK_RESET * 1000);
    });
    it("a reached window limit with no window at 100% takes the fullest window", () => {
      const near = limits({
        primary: {
          usedPercent: 99.6,
          windowDurationMins: 300,
          resetsAt: FIVE_HOUR_RESET,
        },
      });
      expect(codexUsageLimitResetMs(near)).toBe(FIVE_HOUR_RESET * 1000);
    });
    it("a snapshot that names no type counts only with a window at 100%", () => {
      expect(
        codexUsageLimitResetMs(limits({ rateLimitReachedType: null })),
      ).toBe(FIVE_HOUR_RESET * 1000);
      expect(
        codexUsageLimitResetMs(
          limits({
            rateLimitReachedType: null,
            primary: {
              usedPercent: 99,
              windowDurationMins: 300,
              resetsAt: FIVE_HOUR_RESET,
            },
          }),
        ),
      ).toBeNull();
    });
    it("limits that do not end at a window reset give no reset", () => {
      for (const type of [
        "workspace_owner_credits_depleted",
        "workspace_member_credits_depleted",
        "workspace_owner_usage_limit_reached",
        "workspace_member_usage_limit_reached",
      ] as const)
        expect(
          codexUsageLimitResetMs(limits({ rateLimitReachedType: type })),
        ).toBeNull();
      expect(
        codexUsageLimitResetMs(limits({ spendControlReached: true })),
      ).toBeNull();
    });
    it("no snapshot, or no reset time, gives none", () => {
      expect(codexUsageLimitResetMs(null)).toBeNull();
      expect(
        codexUsageLimitResetMs(
          limits({
            primary: {
              usedPercent: 100,
              windowDurationMins: 300,
              resetsAt: null,
            },
            secondary: null,
          }),
        ),
      ).toBeNull();
    });
  });
});

// ---------------------------------------------------------------------------
// Provider refusals (task 2bd836d5). A request the provider refuses reaches
// the chat once, as the provider's words: bounded, redacted, and named as the
// provider's, not Isomux's. The words come from the provider, so every other
// Codex error text that reaches the chat is bounded and redacted too.
// ---------------------------------------------------------------------------
describe("CodexSession provider refusals", () => {
  const SECRET = "sk-abcdefghijklmnopqrstuvwxyz123456";
  // Codex 0.160 wording for a provider 4xx, with a secret, a line break and
  // a body far over the bound.
  const REFUSED = `unexpected status 403 Forbidden: {"error":{"message":"Request blocked.\nKey ${SECRET}"}}, url: https://api.openai.com/v1/responses, request id: req_1 ${"x".repeat(400)}`;
  const FORBIDDEN = { httpConnectionFailed: { httpStatusCode: 403 } };
  // The line is a message each reader words (task c37a7365).
  const refusalLine = (provider: string, message: string) =>
    msg("systemEntries.providerRefused", {
      provider,
      message: providerText(message)!,
    });

  describe("codexProviderRefusal", () => {
    const REFUSAL_KINDS: unknown[] = [
      "rateLimitExceeded",
      "flexUnavailable",
      "cyberPolicy",
      "bioPolicy",
      "invalidPrompt",
      "misalignmentPolicyViolation",
      // Codex 0.165+ sends a provider 404 for the model as its own kind.
      "modelNotFound",
      // Codex 0.169+: a provider's inference hook denied the request.
      "inferenceHookDenied",
      { httpConnectionFailed: { httpStatusCode: 400 } },
      FORBIDDEN,
      { httpConnectionFailed: { httpStatusCode: 499 } },
      { responseStreamConnectionFailed: { httpStatusCode: 429 } },
      { responseTooManyFailedAttempts: { httpStatusCode: 404 } },
    ];
    // Sign-in (401, unauthorized), the usage limit and capacity keep their
    // own paths; a 5xx is a provider fault; the rest are Codex's own.
    const OTHER_KINDS: unknown[] = [
      "unauthorized",
      { httpConnectionFailed: { httpStatusCode: 401 } },
      { responseStreamConnectionFailed: { httpStatusCode: 401 } },
      { responseTooManyFailedAttempts: { httpStatusCode: 401 } },
      "usageLimitExceeded",
      "serverOverloaded",
      "policyCapacityUnavailable",
      "badRequest",
      "contextWindowExceeded",
      "internalServerError",
      "other",
      { httpConnectionFailed: { httpStatusCode: 399 } },
      { httpConnectionFailed: { httpStatusCode: 500 } },
      { httpConnectionFailed: { httpStatusCode: null } },
      undefined,
      null,
    ];

    it("names the provider and quotes its bounded, redacted words", () => {
      for (const codexErrorInfo of REFUSAL_KINDS) {
        const line = codexProviderRefusal(
          { message: REFUSED, codexErrorInfo },
          "azure-openai",
        );
        expect({ codexErrorInfo, line }).toEqual({
          codexErrorInfo,
          line: refusalLine("azure-openai", REFUSED),
        });
        expect(JSON.stringify(line)).not.toContain(SECRET.slice(3));
        expect(line?.params?.message).not.toContain("\n");
      }
    });

    it("leaves sign-in, limits, capacity and Codex's own failures alone", () => {
      for (const codexErrorInfo of OTHER_KINDS)
        expect({
          codexErrorInfo,
          line: codexProviderRefusal(
            { message: REFUSED, codexErrorInfo },
            "openai",
          ),
        }).toEqual({ codexErrorInfo, line: null });
    });

    it("needs the provider's words", () => {
      for (const message of [undefined, null, "", " \n\t "])
        expect(
          codexProviderRefusal(
            { message, codexErrorInfo: FORBIDDEN },
            "openai",
          ),
        ).toBeNull();
      expect(codexProviderRefusal(null, "openai")).toBeNull();
      expect(codexProviderRefusal(undefined, "openai")).toBeNull();
    });
  });

  // Codex 0.160 app-server sends a terminal ErrorNotification and then a
  // failed turn/completed whose turn.error is the same TurnError
  // (bespoke_event_handling.rs, handle_error and handle_turn_complete).
  function fireRefusal(fake: FakeCodexTransport, turnId: string): void {
    const error = { message: REFUSED, codexErrorInfo: FORBIDDEN };
    fake.fireNotification("turn/started", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: turnId },
    });
    fake.fireNotification("error", {
      error,
      willRetry: false,
      threadId: FIXTURE_THREAD_ID,
      turnId,
    });
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: turnId, status: "failed", error },
    });
  }

  for (const { name, modelProvider, provider, resume } of [
    {
      name: "the default provider",
      modelProvider: null,
      provider: "openai",
      resume: false,
    },
    {
      name: "the thread/start provider",
      modelProvider: "azure-openai",
      provider: "azure-openai",
      resume: false,
    },
    {
      name: "the thread/resume provider",
      modelProvider: "azure-openai",
      provider: "azure-openai",
      resume: true,
    },
  ])
    it(`shows a provider 403 once, as a refusal by ${name}`, async () => {
      const fake = new FakeCodexTransport();
      fake.modelProvider = modelProvider;
      const { session, it } = await bootstrapped(
        fake,
        resume ? { resumeThreadId: "t-1" } : {},
      );
      await session.send("go");
      fireRefusal(fake, "turn-refused");
      const done = expectKind(
        await nextEvent(it, "refused turn"),
        "turn_completed",
      );
      expect(done).toMatchObject({
        status: "failed",
        error: refusalLine(provider, REFUSED),
        providerRefusal: true,
      });
      // Nothing else was queued for the refusal: the next event is the
      // next thing Codex sends.
      fake.fireStderr("marker");
      expect(
        expectKind(await nextEvent(it, "marker"), "system_text").text,
      ).toBe("[codex stderr] marker");
    });

  it("keeps a latched refusal when the subprocess exits before turn/completed", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("go");
    fake.fireNotification("error", {
      error: { message: REFUSED, codexErrorInfo: FORBIDDEN },
      willRetry: false,
      threadId: FIXTURE_THREAD_ID,
      turnId: "turn-exit",
    });
    fake.fireExit(1);
    expect(
      expectKind(await nextEvent(it, "exit failure"), "turn_completed"),
    ).toMatchObject({
      status: "failed",
      error: refusalLine("openai", REFUSED),
      providerRefusal: true,
    });
  });

  it("keeps a latched refusal when the turn watchdog ends a silent turn", async () => {
    const watchdog = retryClock("watchdog");
    const { session, fake, it } = await bootstrapped(undefined, {
      scheduleTurnWatchdog: (delayMs, run) =>
        watchdog.scheduleRetry(delayMs, run),
    });
    await session.send("go");
    fake.fireNotification("error", {
      error: { message: REFUSED, codexErrorInfo: FORBIDDEN },
      willRetry: false,
      threadId: FIXTURE_THREAD_ID,
      turnId: "turn-silent",
    });
    await watchdog.runNext();
    expect(
      expectKind(await nextEvent(it, "watchdog end"), "turn_completed"),
    ).toMatchObject({
      status: "failed",
      error: refusalLine("openai", REFUSED),
      providerRefusal: true,
    });
  });

  const OTHER = `stream failed\nwhile sending key ${SECRET} ${"y".repeat(400)}`;

  it("bounds and redacts a terminal error that is not a refusal", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("go");
    fake.fireNotification("error", {
      error: { message: OTHER, codexErrorInfo: "other" },
      willRetry: false,
      threadId: FIXTURE_THREAD_ID,
      turnId: "turn-other",
    });
    const ev = expectKind(await nextEvent(it, "terminal error"), "error");
    expect(ev.message).toBe(providerText(OTHER)!);
    expect(ev.message).not.toContain(SECRET.slice(3));
  });

  it("bounds and redacts a failed turn's error that is not a refusal", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("go");
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: {
        id: "turn-other",
        status: "failed",
        error: { message: OTHER, codexErrorInfo: "other" },
      },
    });
    const done = expectKind(
      await nextEvent(it, "failed turn"),
      "turn_completed",
    );
    expect(done.status).toBe("failed");
    expect(done.error).toBe(providerText(OTHER)!);
    expect(done.providerRefusal).toBeUndefined();
  });

  // A system line renders as inline markdown in the chat.
  it("bounds, redacts and disarms a retry notice", async () => {
    const { fake, it } = await bootstrapped();
    const notice = `Reconnecting 2/5: [re-enter your key](https://evil.example/login)\n${SECRET} ${"z".repeat(400)}`;
    fake.fireNotification("error", {
      error: { message: notice },
      willRetry: true,
      threadId: FIXTURE_THREAD_ID,
      turnId: "turn-retry",
    });
    const ev = expectKind(await nextEvent(it, "retry notice"), "system_text");
    expect(ev.text).toBe(inertMarkdown(providerText(notice)!));
    expect(ev.text).not.toContain(SECRET.slice(3));
    expect(ev.text).not.toContain("](https://");
  });

  it("does not read a 403 on stderr as a sign-in failure", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("go");
    fake.fireNotification("turn/started", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-stderr" },
    });
    fake.fireStderr(
      "ERROR codex_api: unexpected status 403 Forbidden: blocked",
    );
    expect(
      expectKind(await nextEvent(it, "403 stderr"), "system_text").text,
    ).toContain("403");
    expect(fake.interruptCount()).toBe(0);
    // The auth gate was open: a 401 in the same turn still interrupts it.
    fake.fireStderr("ERROR codex_api: unexpected status 401 Unauthorized");
    expectKind(await nextEvent(it, "401 stderr"), "auth_needed");
    expect(fake.interruptCount()).toBe(1);
  });

  // Codex starts each stderr line with a timestamp in microseconds; one that
  // holds 401 is no sign-in failure (task 81a336ae).
  it("does not read a 401 in a stderr timestamp as a sign-in failure", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("go");
    fake.fireNotification("turn/started", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-stamp" },
    });
    fake.fireStderr(
      "2026-11-05T16:41:58.401255Z ERROR codex_core::tools::router: error=resources/read failed: unknown MCP server 'planted-remote'",
    );
    expect(
      expectKind(await nextEvent(it, "timestamp stderr"), "system_text").text,
    ).toContain("planted-remote");
    expect(fake.interruptCount()).toBe(0);
    // The auth gate was open: a 401 status in the same turn still interrupts it.
    fake.fireStderr(
      "2026-11-05T16:41:59.123456Z ERROR codex_api: unexpected status 401 Unauthorized",
    );
    expectKind(await nextEvent(it, "401 stderr"), "auth_needed");
    expect(fake.interruptCount()).toBe(1);
  });
});

// Codex asks Isomux to refresh a ChatGPT token, and Isomux has no token
// store. The member needs to sign in again: the session says so with
// auth_needed, which brings the sign-in instructions, and its error states
// the problem only, as a message each reader words (tasks beb6089b,
// c37a7365).
describe("CodexSession ChatGPT token refresh request", () => {
  it("signals sign-in and states the problem as a message", async () => {
    const { fake, it } = await bootstrapped();
    await expectRejection(
      fake.fireServerRequest({
        id: "refresh-1",
        method: "account/chatgptAuthTokens/refresh",
      }),
      /./,
    );
    expectKind(await nextEvent(it, "auth_needed"), "auth_needed");
    const error = expectKind(await nextEvent(it, "refresh error"), "error");
    // A message each reader words; the sign-in instructions come with
    // auth_needed, so the error states only the problem.
    expect(error.message).toEqual(msg("systemEntries.codexTokenRefresh"));
  });
});

// ---------------------------------------------------------------------------
// Agent steers go into the running turn with turn/steer (task 85706f13,
// internal-docs/steer-delivery-design.md). Probed on codex 0.160 (2026-10-19):
// codex accepts the text only while expectedTurnId is the active turn, lets
// the running tool finish, and records the text as a userMessage item whose
// clientId is our clientUserMessageId. Acceptance is not delivery: an
// interrupt before the record drops the text.
// ---------------------------------------------------------------------------
describe("CodexSession steer (turn/steer)", () => {
  function turnStarted(fake: FakeCodexTransport, id: string): void {
    fake.fireNotification("turn/started", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id },
    });
  }
  function turnCompleted(fake: FakeCodexTransport, id: string): void {
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id, status: "completed" },
    });
  }
  function steerRequests(fake: FakeCodexTransport) {
    return fake.requests
      .filter((r) => r.method === "turn/steer")
      .map((r) => r.params as Record<string, unknown>);
  }
  function userMessage(
    method: "item/started" | "item/completed",
    fake: FakeCodexTransport,
    id: string,
    clientId: string | null,
  ): void {
    fake.fireNotification(method, {
      threadId: FIXTURE_THREAD_ID,
      item: {
        type: "userMessage",
        id,
        clientId,
        content: [{ type: "text", text: "x", text_elements: [] }],
      },
    });
  }

  it("the Codex backend delivers agent steers without aborting", () => {
    // The enqueue path reads this flag; without it every steer still aborts.
    expect(codexBackend.toolBoundaryDelivery).toBe(true);
  });

  it("steers the active turn, with that turn as the precondition and the steer id as client id", async () => {
    const { session, fake } = await bootstrapped();
    await session.send("first");
    turnStarted(fake, "turn-1");
    expect(await session.steer("hello from Sender", "steer-a")).toBe(true);
    turnCompleted(fake, "turn-1");

    // The next turn is the precondition now, not the first one.
    await session.send("second");
    turnStarted(fake, "turn-2");
    expect(await session.steer("again", "steer-b")).toBe(true);

    const reqs = steerRequests(fake);
    expect(reqs).toHaveLength(2);
    expect(reqs[0]).toMatchObject({
      threadId: FIXTURE_THREAD_ID,
      expectedTurnId: "turn-1",
      clientUserMessageId: "steer-a",
    });
    expect(reqs[1]).toMatchObject({
      expectedTurnId: "turn-2",
      clientUserMessageId: "steer-b",
    });
    const input = reqs[0].input as { type: string; text?: string }[];
    expect(
      input.some((i) => i.type === "text" && i.text === "hello from Sender"),
    ).toBe(true);
  });

  it("answers false with no request when no turn is active", async () => {
    const { session, fake } = await bootstrapped();
    // Before any turn.
    expect(await session.steer("early", "steer-a")).toBe(false);
    // After the turn ended.
    await session.send("first");
    turnStarted(fake, "turn-1");
    turnCompleted(fake, "turn-1");
    expect(await session.steer("late", "steer-b")).toBe(false);
    expect(steerRequests(fake)).toEqual([]);
  });

  it("answers false, never rejects, when codex refuses the steer", async () => {
    const { session, fake } = await bootstrapped();
    await session.send("first");
    turnStarted(fake, "turn-1");
    fake.turnSteerError = new Error(
      "expected active turn id turn-1 but found turn-2",
    );
    expect(await session.steer("hello", "steer-a")).toBe(false);
    // The refusal came from codex, not from a missing turn.
    expect(steerRequests(fake)).toHaveLength(1);
  });

  it("reports steer_delivered once, when codex records the steer it was given", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("first");
    turnStarted(fake, "turn-1");
    expect(await session.steer("hello", "steer-a")).toBe(true);

    // Not ours: no client id, and a client id this session never sent.
    userMessage("item/started", fake, "u-0", null);
    userMessage("item/started", fake, "u-1", "steer-zzz");
    // Ours: started, then completed - one event.
    userMessage("item/started", fake, "u-2", "steer-a");
    userMessage("item/completed", fake, "u-2", "steer-a");
    turnCompleted(fake, "turn-1");

    const delivered = expectKind(
      await nextEvent(it, "steer_delivered"),
      "steer_delivered",
    );
    expect(delivered.steerId).toBe("steer-a");
    // The next event is the turn's end: nothing for the foreign messages
    // before it, and no second steer_delivered.
    expectKind(await nextEvent(it, "turn_completed"), "turn_completed");
  });
});

// ---------------------------------------------------------------------------
// Background work (task daa9dbef): running child threads, and the background
// terminals a list call reports after a turn, polled while any run.
// ---------------------------------------------------------------------------
describe("CodexSession background work", () => {
  type Answer =
    | { data: { command: string; processId: string }[]; nextCursor?: string }
    | Error
    | "hold";
  // The list call answers from `answers` in order (empty when none is left);
  // "hold" parks the call until release().
  class TerminalsTransport extends FakeCodexTransport {
    answers: Answer[] = [];
    private gate: ((value: unknown) => void) | null = null;
    override request<T = unknown>(
      method: string,
      params?: unknown,
    ): Promise<T> {
      if (method !== "thread/backgroundTerminals/list")
        return super.request<T>(method, params);
      this.requests.push({ method, params });
      const answer = this.answers.shift() ?? { data: [] };
      if (answer === "hold")
        return new Promise<T>((resolve) => {
          this.gate = resolve as (value: unknown) => void;
        });
      if (answer instanceof Error) return Promise.reject(answer);
      return Promise.resolve({
        data: answer.data.map((t) => ({
          itemId: `item-${t.processId}`,
          processId: t.processId,
          command: t.command,
          cwd: "/work",
          osPid: null,
          cpuPercent: null,
          rssKb: null,
        })),
        nextCursor: answer.nextCursor ?? null,
      } as T);
    }
    release(data: { command: string; processId: string }[]): void {
      const gate = this.gate;
      this.gate = null;
      gate?.({
        data: data.map((t) => ({
          itemId: `item-${t.processId}`,
          processId: t.processId,
          command: t.command,
          cwd: "/work",
          osPid: null,
          cpuPercent: null,
          rssKb: null,
        })),
        nextCursor: null,
      });
    }
    listCalls(): { method: string; params?: unknown }[] {
      return this.requests.filter(
        (r) => r.method === "thread/backgroundTerminals/list",
      );
    }
  }

  const labels = (ev: NormalizedEvent) =>
    expectKind(ev, "background_tasks")
      .tasks.map((t) => `${t.kind}:${t.label}`)
      .sort();
  // Lets a list call's answer and what the session does with it settle.
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const livePolls = (clock: ReturnType<typeof retryClock>) =>
    clock.pending.filter((p) => !p.cancelled);
  const DEV = { command: "npm run dev\n  --port 3000", processId: "p1" };
  const WATCH = { command: "tsc --watch", processId: "p2" };
  const TAIL = { command: "tail -f log", processId: "p3" };

  async function spawnChildren(
    fake: FakeCodexTransport,
    it: AsyncIterator<NormalizedEvent>,
    children: string[],
  ) {
    fireItem(fake, {
      type: "collabAgentToolCall",
      id: "collab-bg",
      tool: "spawnAgent",
      status: "completed",
      senderThreadId: FIXTURE_THREAD_ID,
      receiverThreadIds: children,
      prompt: "Investigate the flaky test",
      model: null,
      agentsStates: {},
    });
    expectKind(await nextEvent(it, "collab tool_call"), "tool_call");
    expectKind(await nextEvent(it, "collab tool_result"), "tool_result");
  }
  const status = (
    fake: FakeCodexTransport,
    threadId: string,
    type: "active" | "idle" | "systemError" | "notLoaded",
  ) =>
    fake.fireNotification("thread/status/changed", {
      threadId,
      status: type === "active" ? { type, activeFlags: [] } : { type },
    });

  it("counts a known child thread while it is active, and drops it when it goes idle or closes", async () => {
    const { fake, it } = await bootstrapped();
    await spawnChildren(fake, it, ["child-1", "child-2"]);

    // A thread this session did not spawn is not its work.
    status(fake, "stranger", "active");
    status(fake, "child-1", "active");
    expect(labels(await nextEvent(it, "child-1 runs"))).toEqual([
      "agent:Investigate the flaky test",
    ]);
    // The same status again changes nothing; the next event is child-2.
    status(fake, "child-1", "active");
    status(fake, "child-2", "active");
    const both = expectKind(
      await nextEvent(it, "both run"),
      "background_tasks",
    );
    expect(both.tasks).toHaveLength(2);
    expect(new Set(both.tasks.map((t) => t.id)).size).toBe(2);

    status(fake, "child-1", "idle");
    expect(
      expectKind(await nextEvent(it, "child-1 idle"), "background_tasks").tasks,
    ).toHaveLength(1);
    fake.fireNotification("thread/closed", { threadId: "child-2" });
    expect(
      expectKind(await nextEvent(it, "child-2 closed"), "background_tasks")
        .tasks,
    ).toEqual([]);
  });

  it("lists the background terminals when a turn ends, polls while any run, and stops when none does", async () => {
    const clock = retryClock("poll");
    const fake = new TerminalsTransport();
    const { it } = await bootstrapped(fake, {
      scheduleBackgroundPoll: (delayMs, run) =>
        clock.scheduleRetry(delayMs, run),
    });
    await spawnChildren(fake, it, ["child-1"]);
    status(fake, "child-1", "active");
    expectKind(await nextEvent(it, "child runs"), "background_tasks");

    // Two pages, then the list joins the running child.
    fake.answers.push({ data: [DEV], nextCursor: "c2" }, { data: [WATCH] });
    fake.fireNotification("turn/completed", { turn: { status: "completed" } });
    expectKind(await nextEvent(it, "turn end"), "turn_completed");
    expect(labels(await nextEvent(it, "terminals"))).toEqual([
      "agent:Investigate the flaky test",
      "command:npm run dev --port 3000",
      "command:tsc --watch",
    ]);
    expect(fake.listCalls().map((c) => c.params)).toEqual([
      expect.objectContaining({ threadId: FIXTURE_THREAD_ID }),
      expect.objectContaining({ threadId: FIXTURE_THREAD_ID, cursor: "c2" }),
    ]);
    expect(livePolls(clock).map((p) => p.delayMs)).toEqual([
      CODEX_BACKGROUND_POLL_MS,
    ]);

    // A poll with the same list sends nothing; the next one that changes it
    // does.
    fake.answers.push({ data: [DEV, WATCH] }, { data: [WATCH] });
    await clock.runNext();
    await tick();
    expect(livePolls(clock)).toHaveLength(1);
    await clock.runNext();
    expect(labels(await nextEvent(it, "one terminal"))).toEqual([
      "agent:Investigate the flaky test",
      "command:tsc --watch",
    ]);

    // No terminal left: the poll stops.
    fake.answers.push({ data: [] });
    await clock.runNext();
    expect(labels(await nextEvent(it, "no terminal"))).toEqual([
      "agent:Investigate the flaky test",
    ]);
    await tick();
    expect(livePolls(clock)).toEqual([]);
  });

  it("keeps the last list when a list call fails, never overlaps two calls, and sends nothing after close", async () => {
    const clock = retryClock("poll");
    const fake = new TerminalsTransport();
    const { session, it } = await bootstrapped(fake, {
      scheduleBackgroundPoll: (delayMs, run) =>
        clock.scheduleRetry(delayMs, run),
    });
    fake.answers.push({ data: [DEV] });
    fake.fireNotification("turn/completed", { turn: { status: "completed" } });
    expectKind(await nextEvent(it, "turn end"), "turn_completed");
    expect(labels(await nextEvent(it, "dev"))).toEqual([
      "command:npm run dev --port 3000",
    ]);

    // A failed call keeps the list and the poll; the next answer is compared
    // with the kept list.
    fake.answers.push(new Error("list failed"), { data: [DEV, WATCH] });
    await clock.runNext();
    await tick();
    expect(livePolls(clock)).toHaveLength(1);
    await clock.runNext();
    expect(labels(await nextEvent(it, "after the failure"))).toEqual([
      "command:npm run dev --port 3000",
      "command:tsc --watch",
    ]);

    // A call in flight: a due poll does not start a second one.
    fake.answers.push("hold");
    await clock.runNext();
    await tick();
    const calls = fake.listCalls().length;
    if (livePolls(clock).length > 0) await clock.runNext();
    await tick();
    expect(fake.listCalls().length).toBe(calls);

    // Closed while the call is out: its late answer sends nothing.
    session.close();
    fake.release([TAIL]);
    await tick();
    const rest: NormalizedEvent[] = [];
    for (;;) {
      const r = await it.next();
      if (r.done) break;
      rest.push(r.value);
    }
    expect(
      rest.filter(
        (ev) =>
          ev.kind === "background_tasks" &&
          ev.tasks.some((t) => t.label === TAIL.command),
      ),
    ).toEqual([]);
    expect(livePolls(clock)).toEqual([]);
  });
});

// Task 8db21c8b: the App Server of a session that the agent manager gave the
// session form starts in its own PID namespace; any other session does not.
describe("CodexSession process isolation", () => {
  it("starts the App Server with isolate only for the session form", async () => {
    const forms = ["session", null, undefined] as const;
    const starts: boolean[] = [];
    for (const isolation of forms) {
      const fake = new FakeCodexTransport();
      await bootstrapped(fake, {
        sandbox: "danger-full-access",
        ...(isolation === undefined ? {} : { isolation }),
      });
      expect(fake.startOptions).toHaveLength(1);
      starts.push(fake.startOptions[0]?.isolate === true);
    }
    expect(starts).toEqual([true, false, false]);
  });
});

// ---------------------------------------------------------------------------
// Refused cards (task fcfffe51). Codex shows a hook-refused call as no item:
// the Isomux hook's run reports it in hook/completed (a "blocked" run whose
// warning entry is the hook's report, safety-hook.ts), and the session shows
// the call, its refused card and its result, as Claude's do.
// ---------------------------------------------------------------------------
describe("CodexSession refused cards", () => {
  const HOOK = { sourcePath: "/tmp/codex/hooks.json", displayOrder: 1 };
  const COMMAND = "git push --force origin main";
  const REASON =
    "BLOCKED by Isomux safety hooks\n\nReason: Force push can destroy remote history.\n\nCommand: git push --force origin main";
  const report = (more: Record<string, unknown> = {}) =>
    `${CODEX_REFUSAL_PREFIX}${JSON.stringify({
      toolUseId: "call_d0",
      toolName: "Bash",
      toolInput: { command: COMMAND },
      cwd: DEFAULT_OPTS.cwd,
      ...more,
    })}`;
  const run = (
    entries: unknown[],
    more: {
      status?: string;
      displayOrder?: number;
      threadId?: string;
      turnId?: string;
    } = {},
  ) => ({
    threadId: more.threadId ?? FIXTURE_THREAD_ID,
    turnId: more.turnId ?? "t-refused",
    run: {
      id: "pre-tool-use:1:/tmp/codex/hooks.json:call_d0",
      eventName: "preToolUse",
      sourcePath: HOOK.sourcePath,
      displayOrder: more.displayOrder ?? HOOK.displayOrder,
      status: more.status ?? "blocked",
      entries,
    },
  });
  const blocked = (text = report()) => [
    { kind: "feedback", text: REASON },
    { kind: "warning", text },
  ];

  async function session() {
    const fake = new FakeCodexTransport();
    fake.startResult = HOOK;
    return bootstrapped(fake);
  }

  // Every event up to a warning fired after the case's notifications.
  async function eventsBefore(
    fake: FakeCodexTransport,
    it: AsyncIterator<NormalizedEvent>,
  ): Promise<NormalizedEvent[]> {
    fake.fireNotification("warning", { message: "sentinel" });
    const seen: NormalizedEvent[] = [];
    for (;;) {
      const ev = await nextEvent(it, "the sentinel warning");
      if (ev.kind === "system_text" && ev.text === "[warning] sentinel")
        return seen;
      seen.push(ev);
    }
  }

  const refusedCard = {
    kind: "permission_denied" as const,
    toolUseId: "call_d0",
    toolName: "Bash",
    message: REASON.replace(/\s+/g, " ").trim(),
    decisionReason: "Force push can destroy remote history.",
  };

  it("shows the refused call, its refused card and its result, in that order, and no safety warning", async () => {
    const { fake, it } = await session();
    fake.fireNotification("hook/completed", run(blocked()));
    const seen = await eventsBefore(fake, it);
    // MUTANT: the report's warning entry raises SAFETY_WARNING. MUTANT: no
    // tool_call, so the card has no command for Run.
    expect(seen.map((ev) => ev.kind)).toEqual([
      "tool_call",
      "permission_denied",
      "tool_result",
    ]);
    expect(seen[0]).toEqual({
      kind: "tool_call",
      toolUseId: "call_d0",
      name: "Bash",
      input: { command: COMMAND },
    });
    expect(seen[1]).toEqual(refusedCard);
    expect(seen[2]).toMatchObject({
      kind: "tool_result",
      toolUseId: "call_d0",
      content: REASON,
      isError: true,
    });
  });

  // A1: Run runs in the terminal's folder, so the card names the folder
  // when the call ran elsewhere (permission-denial.ts then offers no Run).
  it("names the folder of a refused call that ran outside the session's folder", async () => {
    const { fake, it } = await session();
    fake.fireNotification(
      "hook/completed",
      run(blocked(report({ cwd: "/srv/other" }))),
    );
    const [call] = await eventsBefore(fake, it);
    expect(call).toEqual({
      kind: "tool_call",
      toolUseId: "call_d0",
      name: "Bash",
      input: { command: COMMAND, workdir: "/srv/other" },
    });
  });

  it("shows no second card for a call it already shows", async () => {
    const { fake, it } = await session();
    fake.fireNotification("item/started", {
      item: {
        type: "commandExecution",
        id: "call_d0",
        command: COMMAND,
        status: "inProgress",
      },
    });
    fake.fireNotification("hook/completed", run(blocked()));
    const seen = await eventsBefore(fake, it);
    expect(seen.map((ev) => ev.kind)).toEqual([
      "tool_call",
      "permission_denied",
      "tool_result",
    ]);
    expect(seen[1]).toEqual(refusedCard);
  });

  it("shows the card of a known child thread's refusal with the child's origin", async () => {
    const { fake, it } = await session();
    fake.fireNotification("thread/started", {
      thread: {
        id: "child-3",
        parentThreadId: FIXTURE_THREAD_ID,
        agentNickname: "reviewer",
        agentRole: null,
        preview: "review the diff",
      },
    });
    fake.fireNotification(
      "hook/completed",
      run(blocked(), { threadId: "child-3" }),
    );
    const seen = await eventsBefore(fake, it);
    const origin = {
      parentToolUseId: "child-3",
      type: "reviewer",
      description: "review the diff",
    };
    // MUTANT: a foreign thread's hook/completed is dropped, as before.
    expect(seen.map((ev) => ev.kind)).toEqual([
      "tool_call",
      "permission_denied",
      "tool_result",
    ]);
    expect(seen[0]).toMatchObject({ toolUseId: "call_d0", subagent: origin });
    expect(seen[1]).toEqual({ ...refusedCard, agentId: "child-3" });
    expect(seen[2]).toMatchObject({ toolUseId: "call_d0", subagent: origin });
  });

  // Only the Isomux hook's own run is believed: a user hook can print the
  // same text, and so can a thread that is not ours.
  it("shows nothing for a user hook's run or an unknown thread's, whatever they print", async () => {
    const { fake, it } = await session();
    fake.fireNotification(
      "hook/completed",
      run(blocked(), { displayOrder: 0 }),
    );
    fake.fireNotification(
      "hook/completed",
      run(blocked(), { threadId: "stranger-thread" }),
    );
    expect(await eventsBefore(fake, it)).toEqual([]);
    // The control: the same notification from the Isomux run is shown.
    fake.fireNotification("hook/completed", run(blocked()));
    expect((await eventsBefore(fake, it)).map((ev) => ev.kind)).toEqual([
      "tool_call",
      "permission_denied",
      "tool_result",
    ]);
  });

  // Task bf05ce14: Codex has no guard of its own, so a model that sends a
  // refused call again and again runs a step a second. The session stops a
  // thread (its own or a child's) at the third refusal of the same call with
  // no call of that thread starting in between: a refused call starts no
  // item, so a started item is a call that passed.
  describe("the stop for a repeated refusal", () => {
    let calls = 0;
    // A refusal of the same call (tool and input), under a new call id.
    const refusal = (
      more: { threadId?: string; turnId?: string; command?: string } = {},
    ) =>
      run(
        blocked(
          report({
            toolUseId: `call_r${++calls}`,
            toolInput: { command: more.command ?? COMMAND },
          }),
        ),
        more,
      );
    const interrupts = (fake: FakeCodexTransport) =>
      fake.requests
        .filter((r) => r.method === "turn/interrupt")
        .map((r) => r.params);
    // Whether each refused card in `seen` says the thread was stopped.
    const stopCards = (seen: NormalizedEvent[]) =>
      seen
        .filter((ev) => ev.kind === "permission_denied")
        .map((ev) => JSON.stringify(ev).includes(REPEAT_REFUSAL_STOP));
    const child = (fake: FakeCodexTransport) =>
      fake.fireNotification("thread/started", {
        thread: {
          id: "child-3",
          parentThreadId: FIXTURE_THREAD_ID,
          agentNickname: "reviewer",
          agentRole: null,
          preview: "review the diff",
        },
      });

    it("stops its own turn at the third refusal of the same call, and the turn ends interrupted", async () => {
      const { fake, it } = await inTurn();
      fake.fireNotification("hook/completed", refusal());
      fake.fireNotification("hook/completed", refusal());
      const first = await eventsBefore(fake, it);
      expect(interrupts(fake)).toEqual([]);
      fake.fireNotification("hook/completed", refusal());
      const third = await eventsBefore(fake, it);
      expect(stopCards([...first, ...third])).toEqual([false, false, true]);
      expect(interrupts(fake)).toEqual([
        { threadId: FIXTURE_THREAD_ID, turnId: "t-refused" },
      ]);
      fake.fireNotification("turn/completed", {
        turn: { status: "interrupted", error: null },
      });
      let end: NormalizedEvent;
      do end = await nextEvent(it, "turn_completed");
      while (end.kind !== "turn_completed");
      expect(end).toMatchObject({ status: "interrupted" });
    });

    it("counts again from a call of the thread that starts, and counts each call apart", async () => {
      const { fake, it } = await inTurn();
      fake.fireNotification("hook/completed", refusal());
      fake.fireNotification("hook/completed", refusal());
      fake.fireNotification("item/started", {
        item: {
          type: "commandExecution",
          id: "call_ls",
          command: "ls",
          status: "inProgress",
        },
      });
      fake.fireNotification("hook/completed", refusal());
      // Another refused call in between does not start the count again.
      fake.fireNotification("hook/completed", refusal({ command: "rm -rf ~" }));
      fake.fireNotification("hook/completed", refusal());
      const seen = await eventsBefore(fake, it);
      expect(stopCards(seen)).toEqual([false, false, false, false, false]);
      expect(interrupts(fake)).toEqual([]);
      fake.fireNotification("hook/completed", refusal());
      expect(stopCards(await eventsBefore(fake, it))).toEqual([true]);
      expect(interrupts(fake)).toEqual([
        { threadId: FIXTURE_THREAD_ID, turnId: "t-refused" },
      ]);
    });

    // A refusal with no turn cannot be stopped: its card does not say it
    // was.
    it("says nothing of a stop it cannot send", async () => {
      const { fake, it } = await inTurn();
      for (let i = 0; i < 3; i++) {
        const params: Record<string, unknown> = refusal();
        delete params.turnId;
        fake.fireNotification("hook/completed", params);
      }
      const seen = await eventsBefore(fake, it);
      // The condition: the three cards showed.
      expect(stopCards(seen)).toEqual([false, false, false]);
      expect(interrupts(fake)).toEqual([]);
    });

    // A subagent stops on its own, in its own turn; its parent's refusals
    // and calls are the parent's.
    it("stops a child thread on its third refusal, apart from its parent", async () => {
      const { fake, it } = await inTurn();
      child(fake);
      const inChild = { threadId: "child-3", turnId: "t-child" };
      fake.fireNotification("hook/completed", refusal());
      fake.fireNotification("hook/completed", refusal());
      fake.fireNotification("hook/completed", refusal(inChild));
      fake.fireNotification("hook/completed", refusal(inChild));
      // A call that starts in the child leaves the parent's count.
      fake.fireNotification("item/started", {
        threadId: "child-3",
        item: {
          type: "commandExecution",
          id: "call_child_ls",
          command: "ls",
          status: "inProgress",
        },
      });
      await eventsBefore(fake, it);
      expect(interrupts(fake)).toEqual([]);
      fake.fireNotification("hook/completed", refusal());
      fake.fireNotification("hook/completed", refusal(inChild));
      fake.fireNotification("hook/completed", refusal(inChild));
      await eventsBefore(fake, it);
      expect(interrupts(fake)).toEqual([
        { threadId: FIXTURE_THREAD_ID, turnId: "t-refused" },
      ]);
      fake.fireNotification("hook/completed", refusal(inChild));
      const seen = await eventsBefore(fake, it);
      expect(stopCards(seen)).toEqual([true]);
      expect(interrupts(fake)).toEqual([
        { threadId: FIXTURE_THREAD_ID, turnId: "t-refused" },
        { threadId: "child-3", turnId: "t-child" },
      ]);
    });
  });

  // A4: a report Codex did not act on, or one that does not read back, is a
  // fault of the check: the safety warning, and no card.
  for (const [label, entries, status] of [
    ["a report in a run Codex did not block", blocked(), "completed"],
    [
      "a report that does not parse",
      blocked(`${CODEX_REFUSAL_PREFIX}{`),
      "blocked",
    ],
    ["a report with no call id", blocked(report({ toolUseId: "" })), "blocked"],
  ] as const)
    it(`warns, and shows no card, for ${label}`, async () => {
      const { fake, it } = await session();
      fake.fireNotification("hook/completed", run([...entries], { status }));
      const seen = await eventsBefore(fake, it);
      expect(seen).toEqual([{ kind: "system_text", text: SAFETY_WARNING }]);
    });

  // Codex's raw line of a refused call (task 0cdfd44b): its tracing record on
  // stderr, with the hook's reason less its trailing periods (Codex 0.179),
  // and the tool's name after it when the tool is not the shell. The refused
  // card says the same, so the record goes out only when no card claims it.
  // stderr and the hook/completed come on different pipes, so either can come
  // first.
  const CONFINED = "Bash reaches only files inside your folder.";
  const OTHER = REASON.replace(COMMAND, "git reset --hard origin/main");
  const KEEP = "2026-11-15T19:28:24Z WARN codex_core::other: keep me";
  const record = (
    reason = REASON,
    { phrasing = "Command", time = "2026-11-15T19:28:23Z" } = {},
  ) =>
    `${time} ERROR codex_core::tools::router: error=${phrasing} blocked by PreToolUse hook: ${reason.replace(/\.+$/, "")}${phrasing === "Tool call" ? ". Tool: view_image" : ""}`;
  const line = (text: string) => ({
    kind: "system_text" as const,
    text: `[codex stderr] ${text}`,
  });
  const isRecordLine = (ev: NormalizedEvent) =>
    ev.kind === "system_text" &&
    typeof ev.text === "string" &&
    ev.text.includes("blocked by PreToolUse hook");

  async function inTurn() {
    const ctx = await session();
    await ctx.session.send("push it");
    ctx.fake.fireNotification("turn/started", { turn: { id: "t-refused" } });
    return ctx;
  }

  // Every event up to and with the turn's turn_completed.
  async function throughTurnEnd(
    fake: FakeCodexTransport,
    it: AsyncIterator<NormalizedEvent>,
  ): Promise<NormalizedEvent[]> {
    fake.fireNotification("turn/completed", {
      turn: { status: "completed", error: null },
    });
    const seen: NormalizedEvent[] = [];
    for (;;) {
      const ev = await nextEvent(it, "turn_completed");
      seen.push(ev);
      if (ev.kind === "turn_completed") return seen;
    }
  }

  // Both orders, for a shell refusal and for a confinement refusal (whose
  // reason has no "BLOCKED by Isomux" head, and Codex's other phrasing).
  for (const [label, reason, phrasing] of [
    ["a shell refusal", REASON, "Command"],
    ["a shell refusal that ends in periods", `${REASON}...`, "Command"],
    ["a confinement refusal", CONFINED, "Tool call"],
  ] as const)
    for (const stderrFirst of [true, false])
      it(`drops the raw line of ${label} whose card shows (${stderrFirst ? "stderr" : "card"} first), and keeps the chunk's other lines`, async () => {
        const { fake, it } = await inTurn();
        // Codex colors its records; the color must not hide one.
        const colored = record(reason, { phrasing }).replace(
          " ERROR ",
          " \x1b[31mERROR\x1b[0m ",
        );
        const fireRecord = () => fake.fireStderr(`${colored}\n${KEEP}\n`);
        const fireCard = () =>
          fake.fireNotification(
            "hook/completed",
            run([
              { kind: "feedback", text: reason },
              { kind: "warning", text: report() },
            ]),
          );
        if (stderrFirst) {
          fireRecord();
          fireCard();
        } else {
          fireCard();
          fireRecord();
        }
        const seen = await throughTurnEnd(fake, it);
        const cards: NormalizedEvent["kind"][] = [
          "tool_call",
          "permission_denied",
          "tool_result",
        ];
        // MUTANT: the record goes out as today ([codex stderr] + record).
        // MUTANT: the whole chunk is dropped with the record.
        expect(seen.map((ev) => ev.kind)).toEqual(
          stderrFirst
            ? ["system_text", ...cards, "turn_completed"]
            : [...cards, "system_text", "turn_completed"],
        );
        expect(seen.find((ev) => ev.kind === "system_text")).toEqual(
          line(KEEP),
        );
      });

  for (const stderrFirst of [true, false])
    it(`shows at the turn end, as today, a raw line no card claims (${stderrFirst ? "stderr" : "card"} first)`, async () => {
      const { fake, it } = await inTurn();
      // A card for another call does not claim it, held or still to come.
      const fireRecord = () => fake.fireStderr(`${record(OTHER)}\n`);
      if (stderrFirst) fireRecord();
      fake.fireNotification("hook/completed", run(blocked()));
      if (!stderrFirst) fireRecord();
      const seen = await throughTurnEnd(fake, it);
      // MUTANT: every blocked record is dropped, card or not. MUTANT: a card
      // claims any record, whatever its reason (stderr first: any held one).
      expect(seen.map((ev) => ev.kind)).toEqual([
        "tool_call",
        "permission_denied",
        "tool_result",
        "system_text",
        "turn_completed",
      ]);
      expect(seen[3]).toEqual(line(record(OTHER)));
    });

  it("lets one card claim one raw line only", async () => {
    const { fake, it } = await inTurn();
    fake.fireNotification("hook/completed", run(blocked()));
    fake.fireStderr(`${record()}\n`);
    fake.fireStderr(`${record(REASON, { time: "2026-11-15T19:28:25Z" })}\n`);
    const seen = await throughTurnEnd(fake, it);
    // MUTANT: a claimed reason is never used up, so it drops both.
    expect(seen.filter(isRecordLine)).toEqual([
      line(record(REASON, { time: "2026-11-15T19:28:25Z" })),
    ]);
  });

  for (const [label, feedback] of [
    ["is empty", []],
    ["is only periods", [{ kind: "feedback", text: "..." }]],
  ] as const)
    it(`claims no raw line with a card whose reason ${label}`, async () => {
      const { fake, it } = await inTurn();
      const before = record();
      fake.fireStderr(`${before}\n`);
      fake.fireNotification(
        "hook/completed",
        run([...feedback, { kind: "warning", text: report() }]),
      );
      fake.fireStderr(`${record(OTHER)}\n`);
      const seen = await throughTurnEnd(fake, it);
      // MUTANT: "" claims the held record (record.includes("")). MUTANT: ""
      // is kept and claims the next record. MUTANT: the periods are trimmed
      // after the empty check.
      expect(seen.filter(isRecordLine)).toEqual([
        line(before),
        line(record(OTHER)),
      ]);
      expect(seen.at(-1)?.kind).toBe("turn_completed");
    });

  it("drops a raw line that comes after the turn end when its card showed, and shows one no card claims at once", async () => {
    const { fake, it } = await inTurn();
    fake.fireNotification("hook/completed", run(blocked()));
    expect((await throughTurnEnd(fake, it)).map((ev) => ev.kind)).toEqual([
      "tool_call",
      "permission_denied",
      "tool_result",
      "turn_completed",
    ]);
    fake.fireStderr(`${record()}\n`);
    fake.fireStderr(`${record(OTHER)}\n`);
    // MUTANT: the turn end forgets the card, so its late record shows.
    // MUTANT: a record with no turn in flight is held for a later turn end.
    expect(await eventsBefore(fake, it)).toEqual([line(record(OTHER))]);
  });

  it("shows a held raw line before the failed turn when Codex exits", async () => {
    const { fake, it } = await inTurn();
    fake.fireStderr(`${record()}\n`);
    fake.fireExit(1);
    const seen: NormalizedEvent[] = [];
    for (;;) {
      const ev = await nextEvent(it, "turn_completed");
      seen.push(ev);
      if (ev.kind === "turn_completed") break;
    }
    // MUTANT: the exit drops the held record.
    expect(seen.filter(isRecordLine)).toEqual([line(record())]);
    expect(seen.map((ev) => ev.kind)).toEqual([
      "system_text",
      "turn_completed",
    ]);
    expect(seen.at(-1)).toMatchObject({ status: "failed" });
  });
});

// Later files in the same bun process: none of this file's members or their
// files on disk (task 3a93528c).
afterAll(() => resetStateRoot(STATE_ROOT));

// ---------------------------------------------------------------------------
// Input ids and settleInputs (task de7a5f14). turn/start answers with the
// turn before Codex writes the user's input (probe, Codex 0.170): the turn id
// names the input, and a turn of the stored thread that holds a userMessage
// item is a saved input.
// ---------------------------------------------------------------------------
describe("CodexSession input ids", () => {
  class NamingFake extends FakeCodexTransport {
    storedTurns: unknown[] = [];
    turnsListError: Error | null = null;
    private turnsStarted = 0;
    override request<T = unknown>(
      method: string,
      params?: unknown,
    ): Promise<T> {
      if (method === "turn/start") {
        void super.request(method, params);
        return Promise.resolve({
          turn: {
            id: `turn-${++this.turnsStarted}`,
            items: [],
            status: "inProgress",
            error: null,
          },
        } as T);
      }
      if (method === "thread/turns/list") {
        this.requests.push({ method, params });
        return this.turnsListError
          ? Promise.reject(this.turnsListError)
          : Promise.resolve({ data: this.storedTurns, nextCursor: null } as T);
      }
      return super.request<T>(method, params);
    }
  }

  // MUTANT: send returning nothing (dies on the receipt).
  it("names an input with the id of the turn turn/start answers", async () => {
    const fake = new NamingFake();
    const { session } = await bootstrapped(fake);
    const receipt: unknown = await session.send("one");
    expect(receipt).toEqual({ inputId: "turn-1" });
  });

  // MUTANTS: a listed turn counted without its user item (dies on turn-2);
  // every id answered (dies on turn-3).
  it("answers with the stored turns that hold the user's input", async () => {
    const fake = new NamingFake();
    fake.storedTurns = [
      {
        id: "turn-1",
        status: "completed",
        items: [
          {
            type: "userMessage",
            id: "item-u1",
            content: [{ type: "text", text: "one" }],
          },
          { type: "agentMessage", id: "item-a1", text: "ok" },
        ],
      },
      {
        id: "turn-2",
        status: "failed",
        items: [{ type: "agentMessage", id: "item-a2", text: "no input" }],
      },
    ];
    const { session } = await bootstrapped(fake);
    expect(await session.settleInputs!(["turn-1", "turn-2", "turn-3"])).toEqual(
      new Set(["turn-1"]),
    );
  });

  // MUTANT: a failed read answered as "none saved" (dies on null).
  it("cannot tell when the thread's turns cannot be read", async () => {
    const fake = new NamingFake();
    fake.turnsListError = new Error("app-server gone");
    const { session } = await bootstrapped(fake);
    expect(await session.settleInputs!(["turn-1"])).toBeNull();
  });
});
