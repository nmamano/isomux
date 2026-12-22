// What the Claude backend hands the SDK when it creates or resumes a session or
// runs a one-shot prompt.

import { describe, expect, it } from "bun:test";
import {
  EXPECTED,
  SECRET_VALUE,
  secretAgentEnvironment,
} from "../test-support/secret-env-fixture.ts";
import {
  MCP_SECRET_VALUE,
  placeholderMcpServers,
} from "../test-support/mcp-placeholder-fixture.ts";
import {
  createClaudeBackend,
  sessionOptsToV1,
  type SdkMcpRegistration,
} from "./claude";
import { msg } from "../../shared/i18n/log-message.ts";
import { FakeSdkClient } from "../test-support/fake-sdk-client.ts";
import { nextEvent } from "../test-support/claude-session-fixture.ts";

// Task 2bd836d5: the session names the provider its env selects, on both
// start paths. The line is a message each reader words (task c37a7365).
describe("createClaudeBackend - provider refusal", () => {
  for (const path of ["createSession", "resumeSession"] as const)
    it(`${path} words a 403 with the env's provider`, async () => {
      const fake = new FakeSdkClient();
      const backend = createClaudeBackend(fake);
      const opts = {
        agentId: "refusal-agent",
        modelFamily: "opus",
        env: { CLAUDE_CODE_USE_VERTEX: "1" },
        cwd: "/tmp",
        systemPrompt: "test",
        permissionMode: "default",
        effort: "high",
      };
      const session =
        path === "createSession"
          ? backend.createSession(opts)
          : backend.resumeSession("refusal-session", opts);
      const it = session.stream()[Symbol.asyncIterator]();
      fake.conversations.at(-1)!.emit({
        type: "assistant",
        error: "authentication_failed",
        message: {
          model: "<synthetic>",
          content: [
            {
              type: "text",
              text: "Failed to authenticate. API Error: 403 Request not allowed",
            },
          ],
        },
      });
      expect(await nextEvent(it)).toEqual({
        kind: "system_text",
        text: msg("systemEntries.providerRefused", {
          provider: "vertex",
          message: "403 Request not allowed",
        }),
      });
      session.close();
    });
});

// The cloud sonnet and haiku aliases resolve to models that take no effort
// and no auto mode; "Claude cloud defaults at the SDK boundary" below holds
// the auto downgrade, and claude-install-check.test.ts which families are
// limited. A limited family never downgrades bypassPermissions.
describe("createClaudeBackend - limited families on Bedrock and Vertex", () => {
  it("keeps bypassPermissions for a limited family, with no effort", () => {
    const fake = new FakeSdkClient();
    const backend = createClaudeBackend(fake);
    const opts = {
      agentId: "cloud-agent",
      modelFamily: "haiku",
      env: { CLAUDE_CODE_USE_BEDROCK: "1" },
      cwd: "/tmp",
      systemPrompt: "test",
      permissionMode: "bypassPermissions",
      effort: "high",
    };
    backend.createSession(opts).close();
    backend.resumeSession("cloud-session", opts).close();
    for (const call of [fake.createCalls[0].opts, fake.resumeCalls[0].opts]) {
      expect(call.effort).toBeUndefined();
      expect(call.permissionMode).toBe("bypassPermissions");
      expect(call.allowDangerouslySkipPermissions).toBe(true);
    }
  });
});

describe("createClaudeBackend.createSession/resumeSession - SDK option shape", () => {
  // Regression guard for task e6a0387a: the assembled system prompt must reach
  // the SDK as the typed `systemPrompt` option (preset + append, which travels
  // over the child's stdin), and must NEVER be routed through executableArgs/
  // extraArgs - both are rendered onto the child's argv, where the full prompt
  // leaks to `ps` / `systemctl status` / /proc/<pid>/cmdline.
  const createOpts = {
    agentId: "agent-x",
    cwd: "/tmp",
    systemPrompt: "THE ASSEMBLED PROMPT",
    modelFamily: "haiku",
    effort: "high",
    permissionMode: "default",
  };

  function assertTypedShape(opts: FakeSdkClient["createCalls"][0]["opts"]) {
    // snapshot: false (task 70ecad52): without it the SDK records the prompt
    // at a session's first request and every later resume sends that record,
    // so edited instructions and memory never reach a resumed agent.
    expect(opts.systemPrompt).toEqual({
      type: "preset",
      preset: "claude_code",
      append: "THE ASSEMBLED PROMPT",
      snapshot: false,
    });
    expect(opts.effort).toBe("high");
    expect(opts.allowDangerouslySkipPermissions).toBeUndefined();
    // Task 8660cc96: SendMessage and ListAgents reach Claude sessions outside
    // the office, never an office agent, so a model that picks them fails to
    // message its peer. The set is exact: a change to it is a conscious edit.
    expect([...(opts.disallowedTools ?? [])].sort()).toEqual([
      "AskUserQuestion",
      "ListAgents",
      "SendMessage",
    ]);
    // Nor in the Options query() receives.
    for (const bag of [opts, sessionOptsToV1(opts)]) {
      expect(bag).not.toHaveProperty("executableArgs");
      expect(bag).not.toHaveProperty("extraArgs");
    }
    // The prompt may appear nowhere else in the option bag (e.g. a future
    // argv-shaped field) - only inside the typed systemPrompt option.
    const { systemPrompt, ...rest } = opts;
    void systemPrompt;
    const restJson = JSON.stringify(rest, (_k, v) =>
      typeof v === "function" ? undefined : v,
    );
    expect(restJson).not.toContain("THE ASSEMBLED PROMPT");
  }

  it("createSession builds typed systemPrompt/effort, no argv-bound fields", () => {
    const fake = new FakeSdkClient();
    const backend = createClaudeBackend(fake);
    backend.createSession(createOpts);
    expect(fake.createCalls).toHaveLength(1);
    assertTypedShape(fake.createCalls[0].opts);
  });

  it("resumeSession builds the same typed shape", () => {
    const fake = new FakeSdkClient();
    const backend = createClaudeBackend(fake);
    backend.resumeSession("s-42", createOpts);
    expect(fake.resumeCalls).toHaveLength(1);
    expect(fake.resumeCalls[0].sessionId).toBe("s-42");
    // A resumed agent keeps its approval prompts.
    expect(fake.resumeCalls[0].opts.canUseTool).toBeInstanceOf(Function);
    assertTypedShape(fake.resumeCalls[0].opts);
  });

  // Task b1d7ef93: the member skill folder reaches Claude as an additional
  // directory. Claude reads <dir>/.claude/skills and .claude/commands of an
  // additional directory through its "project" setting source, so the
  // session must keep that source.
  it("hands the member skill folder to Claude as an additional directory, on create and resume, with the project setting source kept", () => {
    const fake = new FakeSdkClient();
    const backend = createClaudeBackend(fake);
    const skillFolder = "/state/member-skills/0a0b0c0d/claude/1234abcd";
    backend.createSession({ ...createOpts, skillFolder });
    backend.resumeSession("s-43", { ...createOpts, skillFolder });
    backend.createSession(createOpts);
    const [created, resumed, plain] = [
      fake.createCalls[0].opts,
      fake.resumeCalls[0].opts,
      fake.createCalls[1].opts,
    ].map((opts) => sessionOptsToV1(opts));
    for (const opts of [created, resumed]) {
      expect(opts.additionalDirectories).toEqual([skillFolder]);
      // Unset is the SDK default, which includes "project".
      if (opts.settingSources !== undefined)
        expect(opts.settingSources).toContain("project");
    }
    expect(plain.additionalDirectories ?? []).toEqual([]);
  });

  it("opts bypass mode into the SDK and keeps dangerous commands denied by hooks", async () => {
    const fake = new FakeSdkClient();
    const backend = createClaudeBackend(fake);
    backend.createSession({
      ...createOpts,
      permissionMode: "bypassPermissions",
    });
    const sdkOpts = fake.createCalls[0].opts;
    expect(sdkOpts.allowDangerouslySkipPermissions).toBe(true);
    const bashMatcher = sdkOpts.hooks?.PreToolUse?.find(
      (matcher) => matcher.matcher === "Bash",
    );
    expect(bashMatcher?.hooks).toHaveLength(1);
    const hook = bashMatcher!.hooks[0];
    const output = await hook(
      {
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command: "rm -rf /" },
        cwd: "/tmp",
      } as Parameters<typeof hook>[0],
      undefined,
      { signal: new AbortController().signal },
    );
    expect(output).toMatchObject({
      hookSpecificOutput: { permissionDecision: "deny" },
    });
  });

  it("the safety hooks refuse the login in the session's CODEX_HOME", async () => {
    // task be7f9436: a custom-named home is matched by the path the session
    // env names, so the env must reach the hooks.
    const codexHome = "/tmp/t-be7f9436-claude/my-codex";
    const readDecision = async (
      env: Record<string, string>,
      takeToolBoundaryMessage?: () => null,
    ) => {
      const fake = new FakeSdkClient();
      createClaudeBackend(fake).createSession({
        ...createOpts,
        env,
        ...(takeToolBoundaryMessage ? { takeToolBoundaryMessage } : {}),
      });
      const hook = fake.createCalls[0].opts.hooks!.PreToolUse!.find(
        (matcher) => matcher.matcher === "Read",
      )!.hooks[0];
      const output = await hook(
        {
          hook_event_name: "PreToolUse",
          tool_name: "Read",
          tool_input: { file_path: `${codexHome}/auth.json` },
          cwd: "/tmp",
        } as Parameters<typeof hook>[0],
        undefined,
        { signal: new AbortController().signal },
      );
      return (
        (output as { hookSpecificOutput?: { permissionDecision?: string } })
          .hookSpecificOutput?.permissionDecision ?? "allow"
      );
    };
    // Both hook shapes buildSdkOpts builds: with and without the tool-boundary
    // callback the orchestrator passes.
    for (const take of [undefined, () => null]) {
      expect(await readDecision({ CODEX_HOME: codexHome }, take)).toBe("deny");
      expect(await readDecision({}, take)).toBe("allow");
    }
  });
});

// Backend-native memory off (task 3f6ff5e0) and vendor telemetry off: what
// isomux HANDS the SDK on every launch path. A top-level `autoMemoryEnabled`
// is not an SDK Option and would be dropped silently, so the assertion is on
// the nested settings object. A member's own DISABLE_TELEMETRY in the env is
// handed on as given: the settings, not the env, turn telemetry off. Whether
// the SDK honours the settings is the live probe's claim, not this test's.
describe("Claude launch telemetry settings", () => {
  for (const env of [undefined, { DISABLE_TELEMETRY: "", KEEP_ME: "yes" }]) {
    it(`disables vendor telemetry on create, resume and one-shot (${env ? "explicit" : "inherited"} env)`, async () => {
      const fake = new FakeSdkClient();
      const backend = createClaudeBackend(fake);
      const opts = {
        agentId: "telemetry-test",
        effort: "low",
        cwd: "/tmp",
        systemPrompt: "sys",
        modelFamily: "haiku",
        permissionMode: "default",
        env,
      };
      backend.createSession(opts);
      backend.resumeSession("telemetry-session", opts);
      await backend.oneShotPrompt("hello", opts);
      for (const call of [
        fake.createCalls[0].opts,
        fake.resumeCalls[0].opts,
        fake.oneShotCalls[0],
      ]) {
        expect(call.settings).toMatchObject({
          autoMemoryEnabled: false,
          env: { DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1" },
        });
        expect(call.env).toMatchObject(env ?? {});
      }
    });
  }
});

// The owner's Isomux label (task 11b5ef0c): the env each launch path hands the
// SDK. The SDK writes CLAUDE_CODE_ENTRYPOINT=sdk-ts only when the env has no
// value, so this env is the whole effect. The CLI turns the claude.ai Artifact
// tool on for any label that is not sdk-*, wherever the label comes from, so
// every launch carries CLAUDE_CODE_ARTIFACT=0 with the switch on or off (task
// a7b44e26). A value already in the env wins for each variable; an empty value
// counts as none, as in the CLI.
describe("Claude Isomux label", () => {
  const LABEL = "CLAUDE_CODE_ENTRYPOINT";
  const ARTIFACT = "CLAUDE_CODE_ARTIFACT";
  const opts = (env?: Record<string, string>) => ({
    agentId: "label-test",
    effort: "low",
    cwd: "/tmp",
    systemPrompt: "sys",
    modelFamily: "haiku",
    permissionMode: "default",
    env,
  });
  // The env of a create, a resume and a one-shot, in that order.
  async function launches(
    labelOn: () => boolean,
    env?: Record<string, string>,
  ): Promise<(Record<string, string | undefined> | undefined)[]> {
    const fake = new FakeSdkClient();
    const backend = createClaudeBackend(fake, { isomuxLabel: labelOn });
    backend.createSession(opts(env));
    backend.resumeSession("label-session", opts(env));
    await backend.oneShotPrompt("hello", opts(env));
    return [
      fake.createCalls[0].opts.env,
      fake.resumeCalls[0].opts.env,
      fake.oneShotCalls[0].env,
    ];
  }
  // Runs `body` with the office host's base env set to `base`.
  async function withBase(
    base: Record<string, string>,
    body: () => Promise<void>,
  ): Promise<void> {
    const { officeAgentHost, setOfficeAgentHost } =
      await import("../agent-host.ts");
    const host = officeAgentHost();
    setOfficeAgentHost({ ...host, baseEnv: () => base });
    try {
      await body();
    } finally {
      setOfficeAgentHost(host);
    }
  }

  it("labels every launch and turns the Artifact tool off when the env has neither value", async () => {
    const envs: Record<string, string>[] = [
      { KEEP_ME: "yes" },
      { KEEP_ME: "yes", [LABEL]: "", [ARTIFACT]: "" },
    ];
    for (const env of envs) {
      const given = { ...env };
      for (const sent of await launches(() => true, env))
        expect(sent).toEqual({
          KEEP_ME: "yes",
          [LABEL]: "isomux",
          [ARTIFACT]: "0",
        });
      // The caller's env object is not written to.
      expect(env).toEqual(given);
    }
  });

  it("turns the Artifact tool off under a label the env already has, with the switch on or off", async () => {
    // A member's or the office's own label (this office sets
    // CLAUDE_CODE_ENTRYPOINT=isomux per member): kept, and the Artifact tool
    // still goes off.
    for (const on of [true, false]) {
      const env = { KEEP_ME: "yes", [LABEL]: "isomux" };
      const given = { ...env };
      for (const sent of await launches(() => on, env))
        expect(sent).toEqual({
          KEEP_ME: "yes",
          [LABEL]: "isomux",
          [ARTIFACT]: "0",
        });
      expect(env).toEqual(given);
    }
  });

  it("keeps a member's own Artifact choice, with the switch on or off", async () => {
    for (const sent of await launches(() => true, { [ARTIFACT]: "1" }))
      expect(sent).toEqual({ [LABEL]: "isomux", [ARTIFACT]: "1" });
    for (const sent of await launches(() => false, { [ARTIFACT]: "1" }))
      expect(sent).toEqual({ [ARTIFACT]: "1" });
    for (const sent of await launches(() => false, {
      [LABEL]: "mine",
      [ARTIFACT]: "1",
    }))
      expect(sent).toEqual({ [LABEL]: "mine", [ARTIFACT]: "1" });
  });

  it("adds no label while the switch is off, and still turns the Artifact tool off", async () => {
    const envs: Record<string, string>[] = [
      { KEEP_ME: "yes" },
      { KEEP_ME: "yes", [ARTIFACT]: "" },
    ];
    for (const env of envs)
      for (const sent of await launches(() => false, env))
        expect(sent).toEqual({ KEEP_ME: "yes", [ARTIFACT]: "0" });
  });

  it("puts the values on a copy of the server's whole environment for an env-less caller, with the switch on or off", async () => {
    // Options.env replaces the child's environment: the values go on a copy
    // of the inherited one, never on their own.
    const base = { PATH: "/srv/bin", HOME: "/srv" };
    await withBase(base, async () => {
      for (const sent of await launches(() => true))
        expect(sent).toEqual({
          PATH: "/srv/bin",
          HOME: "/srv",
          [LABEL]: "isomux",
          [ARTIFACT]: "0",
        });
      for (const sent of await launches(() => false))
        expect(sent).toEqual({
          PATH: "/srv/bin",
          HOME: "/srv",
          [ARTIFACT]: "0",
        });
    });
    expect(base).toEqual({ PATH: "/srv/bin", HOME: "/srv" });
    // The server's own label wins, and the Artifact tool still goes off.
    await withBase({ PATH: "/srv/bin", [LABEL]: "cli" }, async () => {
      for (const on of [true, false])
        for (const sent of await launches(() => on))
          expect(sent).toEqual({
            PATH: "/srv/bin",
            [LABEL]: "cli",
            [ARTIFACT]: "0",
          });
    });
  });

  it("reads the switch at each launch, so a change reaches the next one", async () => {
    let on = true;
    const fake = new FakeSdkClient();
    const backend = createClaudeBackend(fake, { isomuxLabel: () => on });
    const env = { KEEP_ME: "yes" };
    backend.createSession(opts(env));
    on = false;
    backend.createSession(opts(env));
    backend.resumeSession("label-session", opts(env));
    await backend.oneShotPrompt("hello", opts(env));
    on = true;
    backend.resumeSession("label-session", opts(env));
    await backend.oneShotPrompt("hello", opts(env));
    const label = (e?: Record<string, string | undefined>) => e?.[LABEL];
    expect([
      label(fake.createCalls[0].opts.env),
      label(fake.createCalls[1].opts.env),
      label(fake.resumeCalls[0].opts.env),
      label(fake.oneShotCalls[0].env),
      label(fake.resumeCalls[1].opts.env),
      label(fake.oneShotCalls[1].env),
    ]).toEqual(["isomux", undefined, undefined, undefined, "isomux", "isomux"]);
  });

  it("follows the saved office setting by default", async () => {
    const { saveClaudeIsomuxLabel } = await import("../persistence.ts");
    const fake = new FakeSdkClient();
    const backend = createClaudeBackend(fake);
    const env = { KEEP_ME: "yes" };
    try {
      backend.createSession(opts(env));
      saveClaudeIsomuxLabel(true);
      backend.createSession(opts(env));
      saveClaudeIsomuxLabel(false);
      backend.createSession(opts(env));
    } finally {
      saveClaudeIsomuxLabel(false);
    }
    expect(fake.createCalls.map((c) => c.opts.env?.[LABEL])).toEqual([
      undefined,
      "isomux",
      undefined,
    ]);
  });
});

// ---------------------------------------------------------------------------
// Tool-boundary delivery (tasks 0a248523, 7529b23b)
// ---------------------------------------------------------------------------

describe("tool-boundary delivery hook", () => {
  // The PostToolBatch hook the session hands the SDK for this callback.
  const run = (take: () => string | null, agentId?: string) => {
    const fake = new FakeSdkClient();
    createClaudeBackend(fake).createSession({
      agentId: "a",
      cwd: "/tmp",
      systemPrompt: "",
      modelFamily: "opus",
      effort: "high",
      permissionMode: "default",
      takeToolBoundaryMessage: take,
    });
    const hook = fake.createCalls[0].opts.hooks!.PostToolBatch![0].hooks[0];
    return hook(
      {
        hook_event_name: "PostToolBatch",
        session_id: "s-1",
        transcript_path: "/tmp/t.jsonl",
        cwd: "/tmp",
        tool_calls: [],
        ...(agentId ? { agent_id: agentId } : {}),
      } as unknown as Parameters<typeof hook>[0],
      undefined,
      { signal: new AbortController().signal },
    );
  };

  it("hands a main-thread batch the callback's text as additional context", async () => {
    expect(await run(() => "a message")).toEqual({
      hookSpecificOutput: {
        hookEventName: "PostToolBatch",
        additionalContext: "a message",
      },
    });
  });

  it("delivers nothing to a subagent batch and does not ask the callback", async () => {
    let asked = 0;
    const out = await run(() => {
      asked++;
      return "a message";
    }, "sub-1");
    expect(out).toEqual({});
    expect(asked).toBe(0);
  });

  it("delivers nothing when the callback has nothing or throws", async () => {
    expect(await run(() => null)).toEqual({});
    expect(
      await run(() => {
        throw new Error("boom");
      }),
    ).toEqual({});
  });

  it("is registered only when the orchestrator passes a callback", () => {
    const fake = new FakeSdkClient();
    const backend = createClaudeBackend(fake);
    expect(backend.toolBoundaryDelivery).toBe(true);
    const base = {
      agentId: "a",
      cwd: "/tmp",
      systemPrompt: "",
      modelFamily: "opus",
      effort: "high",
      permissionMode: "default",
    };
    backend.createSession(base);
    backend.createSession({ ...base, takeToolBoundaryMessage: () => null });
    expect(fake.createCalls[0].opts.hooks?.PostToolBatch).toBeUndefined();
    expect(fake.createCalls[1].opts.hooks?.PostToolBatch).toHaveLength(1);
    // The safety hooks stay in place next to it: the same tools, each with
    // its hook. (Each session builds its own callbacks, so compare the shape.)
    const shape = (i: number) =>
      fake.createCalls[i].opts.hooks?.PreToolUse?.map((m) => [
        m.matcher,
        m.hooks.length,
      ]);
    expect(shape(0)?.length).toBeGreaterThan(0);
    expect(shape(1)).toEqual(shape(0));
  });
});

describe("Claude cloud defaults at the SDK boundary", () => {
  // A region the defaults pin, one where the CLI's own sonnet is current
  // (Vertex) and one where it is 4.5, a limited family (Bedrock in no geo);
  // the region table is claude-cloud-defaults.test.ts's.
  for (const [env, pin, limited] of [
    [
      { CLAUDE_CODE_USE_BEDROCK: "1", AWS_REGION: "eu-west-1" },
      "eu.anthropic.claude-sonnet-5-5",
      false,
    ],
    [
      { CLAUDE_CODE_USE_VERTEX: "1", CLOUD_ML_REGION: "us-east5" },
      undefined,
      false,
    ],
    [
      { CLAUDE_CODE_USE_BEDROCK: "1", AWS_REGION: "sa-east-1" },
      undefined,
      true,
    ],
  ] as [Record<string, string>, string | undefined, boolean][]) {
    it(`uses the same defaults for create, resume and titles in ${JSON.stringify(env)}`, async () => {
      const fake = new FakeSdkClient();
      const backend = createClaudeBackend(fake);
      const opts = {
        agentId: "cloud-defaults",
        cwd: "/tmp",
        systemPrompt: "test",
        modelFamily: "sonnet",
        permissionMode: "auto",
        effort: "high",
        env,
      };
      const created = backend.createSession(opts);
      const resumed = backend.resumeSession("cloud-defaults-session", opts);
      await backend.oneShotPrompt("Topic", opts);
      for (const call of [
        fake.createCalls[0].opts,
        fake.resumeCalls[0].opts,
        fake.oneShotCalls[0],
      ]) {
        expect(call.model).toBe("sonnet");
        expect(call.env?.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe(pin);
        expect(call.env).toMatchObject(env);
      }
      for (const call of [fake.createCalls[0].opts, fake.resumeCalls[0].opts]) {
        expect(call.effort).toBe(limited ? undefined : "high");
        expect(call.permissionMode).toBe(limited ? "default" : "auto");
      }
      created.close();
      resumed.close();
    });
  }

  it("uses the agent host base environment when the caller has no env", async () => {
    const { officeAgentHost, setOfficeAgentHost } =
      await import("../agent-host.ts");
    const previous = officeAgentHost();
    const env = {
      CLAUDE_CODE_USE_BEDROCK: "1",
      AWS_REGION: "us-west-2",
      RUNNER_ONLY: "kept",
    };
    setOfficeAgentHost({ ...previous, kind: "runner", baseEnv: () => env });
    try {
      const fake = new FakeSdkClient();
      const backend = createClaudeBackend(fake);
      const opts = {
        agentId: "runner-defaults",
        cwd: "/tmp",
        systemPrompt: "test",
        modelFamily: "sonnet",
        permissionMode: "auto",
        effort: "high",
      };
      const created = backend.createSession(opts);
      const resumed = backend.resumeSession("runner-defaults-session", opts);
      await backend.oneShotPrompt("Topic", opts);
      for (const call of [
        fake.createCalls[0].opts,
        fake.resumeCalls[0].opts,
        fake.oneShotCalls[0],
      ]) {
        expect(call.model).toBe("sonnet");
        expect(call.env).toEqual({
          ...env,
          ANTHROPIC_DEFAULT_OPUS_MODEL: "us.anthropic.claude-opus-5-6",
          ANTHROPIC_DEFAULT_SONNET_MODEL: "us.anthropic.claude-sonnet-5-6",
          ANTHROPIC_DEFAULT_HAIKU_MODEL: "us.anthropic.claude-haiku-5-5",
          CLAUDE_CODE_ARTIFACT: "0",
        });
      }
      expect(env).not.toHaveProperty("ANTHROPIC_DEFAULT_SONNET_MODEL");
      created.close();
      resumed.close();
    } finally {
      setOfficeAgentHost(previous);
    }
  });
});

// Remote MCP servers (integrations A2) reach the SDK client as their own
// argument, for setMcpServers. Never in the Options: the SDK puts its
// mcpServers option on the CLI's argv, headers included.
describe("ClaudeBackend remote MCP servers", () => {
  const value = "fake-claude-mcp-value-0000";
  const opts = {
    agentId: "agent-mcp",
    cwd: "/tmp",
    systemPrompt: "sys",
    modelFamily: "haiku",
    effort: "high",
    permissionMode: "default",
    mcpServers: [
      {
        name: "isomux-docs",
        url: "https://docs.example.com/mcp",
        headers: { Authorization: `Bearer ${value}` },
      },
    ],
  };
  const expected: SdkMcpRegistration = {
    agentId: "agent-mcp",
    servers: {
      "isomux-docs": {
        type: "http",
        url: "https://docs.example.com/mcp",
        headers: { Authorization: `Bearer ${value}` },
      },
    },
  };

  it("hands them over on create and on resume, never inside the Options", () => {
    const fake = new FakeSdkClient();
    const backend = createClaudeBackend(fake);
    backend.createSession(opts);
    backend.resumeSession("s-1", opts);
    expect(fake.createCalls[0].mcp).toEqual(expected);
    expect(fake.resumeCalls[0].mcp).toEqual(expected);
    for (const sdkOpts of [
      fake.createCalls[0].opts,
      fake.resumeCalls[0].opts,
    ]) {
      expect(sdkOpts).not.toHaveProperty("mcpServers");
      expect(sdkOpts).not.toHaveProperty("extraArgs");
      const v1 = sessionOptsToV1(sdkOpts, "s-1");
      expect(v1.mcpServers).toBeUndefined();
      expect(JSON.stringify(v1)).not.toContain(value);
      expect(JSON.stringify(v1.env ?? {})).not.toContain(value);
    }
  });
});

describe("an agent with secrets in scope (secrets design, section 2.3)", () => {
  it("the Claude process gets the placeholders and the proxy and CA variables, never the value", () => {
    const fake = new FakeSdkClient();
    const backend = createClaudeBackend(fake);
    const env = secretAgentEnvironment();
    const session = backend.createSession({
      agentId: "secret-agent",
      modelFamily: "sonnet",
      env,
      cwd: "/tmp",
      systemPrompt: "test",
      permissionMode: "default",
      effort: "high",
    });
    const sent = sessionOptsToV1(fake.createCalls[0].opts).env as Record<
      string,
      string | undefined
    >;
    for (const [name, value] of Object.entries(EXPECTED))
      expect(sent[name], name).toBe(value);
    expect(JSON.stringify(sent)).not.toContain(SECRET_VALUE);
    session.close();
  });
});

describe("MCP servers with a secret (secrets B2)", () => {
  it("setMcpServers gets the placeholder in the header, never the value", () => {
    const { servers, placeholder } = placeholderMcpServers();
    expect(servers).toHaveLength(1);
    const fake = new FakeSdkClient();
    const backend = createClaudeBackend(fake);
    const session = backend.createSession({
      agentId: "mcp-agent",
      cwd: "/tmp",
      systemPrompt: "sys",
      modelFamily: "haiku",
      effort: "high",
      permissionMode: "default",
      mcpServers: servers,
    });
    const text = JSON.stringify(fake.createCalls[0].mcp);
    session.close();
    expect(text).toContain(placeholder);
    expect(text).not.toContain(MCP_SECRET_VALUE);
  });
});

// Task 8db21c8b: the session's PID namespace form, decided by the agent
// manager, reaches the SDK client as isolate (withAgentSpawn wraps the CLI).
describe("process isolation", () => {
  const opts = {
    agentId: "agent-iso",
    cwd: "/tmp",
    systemPrompt: "sys",
    modelFamily: "haiku",
    effort: "high",
    permissionMode: "default",
  };

  it("asks for the wrap on create, resume and one-shot only with the session form", async () => {
    const fake = new FakeSdkClient();
    const backend = createClaudeBackend(fake);
    backend.createSession({ ...opts, isolation: "session" });
    backend.resumeSession("s-iso", { ...opts, isolation: "session" });
    await backend.oneShotPrompt("Topic", {
      modelFamily: "haiku",
      systemPrompt: "sys",
      isolation: "session",
    });
    backend.createSession(opts);
    backend.createSession({ ...opts, isolation: null });
    backend.resumeSession("s-plain", opts);
    await backend.oneShotPrompt("Topic", { modelFamily: "haiku" });
    expect([
      fake.createCalls.map((call) => call.opts.isolate === true),
      fake.resumeCalls.map((call) => call.opts.isolate === true),
      fake.oneShotCalls.map((call) => call.isolate === true),
    ]).toEqual([
      [true, false, false],
      [true, false],
      [true, false],
    ]);
  });
});
