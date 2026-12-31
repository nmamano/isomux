// How a Codex session starts: the thread, the pins, the sandbox and plan mode.
// The tests drive the real session or backend; the fake transport is in
// test-support/codex-session-fixture.ts.

import {
  MCP_SECRET_VALUE,
  placeholderMcpServers,
} from "../../test-support/mcp-placeholder-fixture.ts";
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { msg } from "../../../shared/i18n/log-message.ts";
import { BackendNotConfiguredError } from "../../internal-types.ts";
import {
  captureConsole,
  linesOf,
  restoreConsole,
} from "../../test-support/console-lines.ts";
import { codexThreadConfig } from "./thread-config.ts";
import type { CodexSessionInitOpts } from "./session.ts";
import type { BackendSession, NormalizedEvent } from "../types.ts";
import {
  codexSandboxProbe,
  resetCodexSandboxProbeForTests,
} from "./sandbox-probe.ts";
import {
  bootstrapped,
  closeCodexSessions,
  expectKind,
  FakeCodexTransport,
  fireItem,
  FIXTURE_THREAD_ID,
  nextEvent,
  retryClock,
  start,
  tempDirs,
} from "../../test-support/codex-session-fixture.ts";

afterAll(closeCodexSessions);
afterEach(restoreConsole);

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
      expect(await resume(fake)).toEqual([
        "thread/resume",
        "thread/inject_items",
      ]);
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
      const lines = captureConsole();
      expect(await resume(fake)).toEqual(["thread/resume"]);
      // A failed check sends the same requests: only its line tells.
      expect(linesOf(lines, "[codex] agent-codex-7")).toEqual([]);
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
      expect(await resume(fake, { env: { CODEX_HOME: home } })).toEqual([
        "thread/resume",
        "thread/inject_items",
      ]);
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
        const lines = captureConsole();
        expect(
          await resume(fake, {
            env: { CODEX_HOME: join(tmpdir(), "no-codex-home-d6550a09") },
          }),
        ).toEqual(methods);
        expect(linesOf(lines, "[codex] agent-codex-7")).toEqual([
          expect.any(String),
        ]);
      },
    );
  });

  // The backend-level oneShotPrompt issues a THIRD thread/start with inline
  // params, so it never passes through buildThreadStartParams (its own test
  // drives it through the one-shot client factory). This source-level check
  // is the guard for a launch path added later that forgets the pin: every
  // thread/start and thread/resume in this folder's server code must carry
  // it, whichever file it is in. The miss that this test exists for happened
  // once already.
  it("every thread/start and thread/resume the server sends carries the memories pin", () => {
    // hook-live-probe.ts is a hand-run probe: its threads belong to no agent.
    const sources = readdirSync(import.meta.dir)
      .filter(
        (f) =>
          f.endsWith(".ts") &&
          !f.endsWith(".test.ts") &&
          f !== "hook-live-probe.ts",
      )
      // Without comment lines: one that names a carrier is not the pin.
      .map((f) =>
        readFileSync(join(import.meta.dir, f), "utf8").replace(
          /^\s*\/\/.*\n/gm,
          "",
        ),
      );
    // The text from `start` to the end of that declaration, in the one file
    // that has it.
    const declaration = (start: string, end: string): string => {
      const found = sources.filter((src) => src.includes(start));
      expect({ start, files: found.length }).toEqual({ start, files: 1 });
      const from = found[0].indexOf(start);
      return found[0].slice(from, found[0].indexOf(end, from));
    };
    // buildThreadStartParams is the indirect carrier: one call site passes
    // its return value rather than an inline object.
    expect(declaration("private buildThreadStartParams(", "\n  }\n")).toContain(
      "codexThreadConfig(",
    );
    // codexThreadConfig spreads the pins (and adds the MCP servers).
    expect(
      declaration("export function codexThreadConfig(", "\n}\n"),
    ).toContain("...CODEX_THREAD_CONFIG_OVERRIDES");
    const sites = sources.flatMap((src) =>
      [...src.matchAll(/"thread\/(?:start|resume)"/g)].map((site) => ({
        src,
        index: site.index,
      })),
    );
    expect(sites.length).toBeGreaterThanOrEqual(3);
    for (const { src, index } of sites) {
      // Look a little before the method string (to catch the params variable
      // assignment) and through the params object that follows it.
      const window = src.slice(Math.max(0, index - 300), index + 800);
      const carries =
        window.includes("CODEX_THREAD_CONFIG_OVERRIDES") ||
        window.includes("codexThreadConfig(") ||
        window.includes("buildThreadStartParams");
      expect({
        site: src.slice(Math.max(0, index - 20), index + 60),
        carries,
      }).toMatchObject({ carries: true });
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
// Who answers the approval requests (task d95ae0f4)
// ---------------------------------------------------------------------------
// Codex 0.180 gives them to a second model by default, and a resumed thread
// keeps the reviewer it was stored with. So Isomux names the member, unless
// config.toml chose another reviewer.
describe("CodexSession approvals reviewer", () => {
  const read = (config: unknown) => ({ config, origins: {}, layers: null });
  const MEMBER = { approvalsReviewer: "user" };
  const cases: [string, unknown, { approvalsReviewer?: string }][] = [
    [
      "config.toml says nothing (null)",
      read({ approvals_reviewer: null }),
      MEMBER,
    ],
    ["config.toml says nothing (no key)", read({}), MEMBER],
    // MUTANT: any string counts as "Codex knows it already", and a thread
    // stored with auto_review keeps it over the member's "user".
    ["config.toml says user", read({ approvals_reviewer: "user" }), MEMBER],
    [
      "config.toml says auto_review",
      read({ approvals_reviewer: "auto_review" }),
      {},
    ],
    ["the read fails", new Error("config/read: unknown method"), MEMBER],
    ["the answer has no config", {}, MEMBER],
    ["the answer is null", null, MEMBER],
    ["the reviewer is no string", read({ approvals_reviewer: 3 }), MEMBER],
  ];

  // The requests up to the thread's own, and the reviewer it was sent.
  async function started(
    configReadResult: unknown,
    permissionMode: string,
    resume: boolean,
  ) {
    const fake = new FakeCodexTransport();
    fake.configReadResult = configReadResult;
    await bootstrapped(fake, {
      cwd: "/srv/member-repo",
      permissionMode,
      ...(resume ? { resumeThreadId: FIXTURE_THREAD_ID } : {}),
    });
    const params = fake.requests.at(-1)!.params as Record<string, unknown>;
    return {
      methods: fake.requests.map((r) => r.method),
      read: fake.requests.find((r) => r.method === "config/read")?.params,
      approvalPolicy: params.approvalPolicy,
      reviewer:
        "approvalsReviewer" in params
          ? { approvalsReviewer: params.approvalsReviewer }
          : {},
    };
  }

  for (const resume of [false, true]) {
    const method = resume ? "thread/resume" : "thread/start";
    it.each(cases)(`${method}: %s`, async (_label, answer, reviewer) => {
      expect(await started(answer, "on-request", resume)).toEqual({
        methods: ["config/read", method],
        read: { cwd: "/srv/member-repo", includeLayers: false },
        approvalPolicy: "on-request",
        reviewer,
      });
    });

    it(`${method}: untrusted names the member too`, async () => {
      expect(await started(read({}), "untrusted", resume)).toMatchObject({
        methods: ["config/read", method],
        approvalPolicy: "untrusted",
        reviewer: MEMBER,
      });
    });

    // Nothing asks for approval, so the start does not wait for a read.
    it(`${method}: never asks and names nobody`, async () => {
      expect(await started(read({}), "never", resume)).toEqual({
        methods: [method],
        read: undefined,
        approvalPolicy: "never",
        reviewer: {},
      });
    });
  }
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
    const lines = captureConsole();
    const { session } = await bootstrapped(fake, {
      agentId: "agent-codex-8",
      skillFolder,
    });
    expect(fake.requests.map((r) => r.method)).toContain("thread/start");
    // The bootstrap's request settles before the first log check.
    await Promise.resolve();
    const own = () => linesOf(lines, "[codex] agent-codex-8");
    expect(own()).toEqual([expect.any(String)]);
    await (session as BackendSession).reloadSkills!();
    await (session as BackendSession).reloadSkills!();
    expect(extraRoots(fake)).toHaveLength(3);
    expect(own()).toEqual([expect.any(String)]);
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
      expect(
        fake.requests.find((r) => r.method === method)?.params,
      ).toMatchObject({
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

describe("MCP servers with a secret (secrets B2)", () => {
  it("the thread config gets the placeholder in http_headers, never the value", () => {
    const { servers, placeholder } = placeholderMcpServers();
    expect(servers).toHaveLength(1);
    const text = JSON.stringify(codexThreadConfig(servers));
    expect(text).toContain(placeholder);
    expect(text).not.toContain(MCP_SECRET_VALUE);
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
