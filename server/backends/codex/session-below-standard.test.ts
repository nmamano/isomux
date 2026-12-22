// A Codex session below Standard: what it may read, run and reach. The tests
// drive the real session or backend; the fake transport is in
// test-support/codex-session-fixture.ts.

import {
  builtInList,
  OFFICE_CATALOG_PATH,
  useFakeCodexCatalog,
} from "../../test-support/codex-catalog.ts";
import {
  codexCatalogArtifact,
  setCodexCatalogDeps,
} from "./below-standard-catalog.ts";
import { afterAll, describe, expect, it } from "bun:test";
import { CODEX_REFUSAL_PREFIX } from "./safety-hook.ts";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { basename, join } from "path";
import { STATE_ROOT } from "../../config.ts";
import type { CodexSessionInitOpts } from "./session.ts";
import {
  codexSandboxProbe,
  resetCodexSandboxProbeForTests,
} from "./sandbox-probe.ts";
import {
  removeStateDir,
  resetStateRoot,
} from "../../test-support/temp-state.ts";
import { effectiveCodexConfig } from "../../test-support/codex-config.ts";
import { CODEX_EMPTY_CWD_ROOT } from "./access.ts";
import { buildEnvForUserId } from "../../env-loader.ts";
import { createMember } from "../../users.ts";
import { isolateMember } from "../../test-support/member-host-fixture.ts";
import { setAgentShareResolver } from "../../member-share-files.ts";
import { chmodShare } from "../../split/share-mode.ts";
import {
  FOLDER_FILES_MCP_PATH,
  FOLDER_FILES_MCP_SERVER,
} from "../../folder-mcp-endpoint.ts";
import type { AgentAccess } from "../../../shared/agent-access.ts";
import {
  closeCodexSessions,
  expectKind,
  FakeCodexTransport,
  FEATURES_OFF,
  FIXTURE_THREAD_ID,
  nextEvent,
  retryClock,
  start,
} from "../../test-support/codex-session-fixture.ts";

afterAll(closeCodexSessions);

// ---------------------------------------------------------------------------
// Codex below Standard (task e77304b1), at chat and office.
// At every start and resume the session finds the member's MCP servers and
// skills in an empty folder the server makes, turns each one off in the
// thread config, and runs read-only without network or approvals, whatever
// the agent's stored sandbox and permission mode say. Anything it cannot
// read refuses the start. The live proof of the tools the model then sees is
// server/backends/codex-access.live.test.ts.
// ---------------------------------------------------------------------------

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

  // MUTANT: the card compares with the agent's own folder, where the thread
  // does not run, and names the empty folder as another one.
  it("a refused call in the thread's empty folder names no other folder", async () => {
    const HOOK = { sourcePath: "/tmp/codex/hooks.json", displayOrder: 1 };
    const fake = new FakeCodexTransport();
    fake.startResult = HOOK;
    const ctx = below("chat", {}, fake);
    expectKind(await nextEvent(ctx.it, "system_init"), "system_init");
    const report = {
      toolUseId: "call_b0",
      toolName: "Bash",
      toolInput: { command: "ls" },
      cwd: ctx.cwd,
    };
    fake.fireNotification("hook/completed", {
      threadId: FIXTURE_THREAD_ID,
      turnId: "turn-1",
      run: {
        ...HOOK,
        status: "blocked",
        entries: [
          { kind: "feedback", text: "BLOCKED" },
          {
            kind: "warning",
            text: `${CODEX_REFUSAL_PREFIX}${JSON.stringify(report)}`,
          },
        ],
      },
    });
    const call = expectKind(await nextEvent(ctx.it, "tool_call"), "tool_call");
    expect(call.input).toEqual({ command: "ls" });
  });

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

// Later files in the same bun process: none of this file's members or their
// files on disk (task 3a93528c).
afterAll(() => resetStateRoot(STATE_ROOT));
