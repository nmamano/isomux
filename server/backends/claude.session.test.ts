import { afterAll, describe, expect, it, spyOn } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { claudeToolsForStop } from "../../shared/agent-access.ts";
import { STATE_ROOT } from "../config.ts";
import { claudeProjectDir } from "../cwd-utils.ts";
import { expectRejection } from "../test-support/expect-rejection.ts";
import {
  EXPECTED,
  SECRET_VALUE,
  secretAgentEnvironment,
} from "../test-support/secret-env-fixture.ts";
import {
  MCP_SECRET_VALUE,
  placeholderMcpServers,
} from "../test-support/mcp-placeholder-fixture.ts";
import type {
  SDKResultMessage,
  SDKUserMessage,
  SessionMessage,
  CanUseTool,
  PermissionResult,
  PermissionUpdate,
} from "@anthropic-ai/claude-agent-sdk";
import {
  ClaudeSession,
  createClaudeBackend,
  oneShotQueryOptions,
  oneShotResultText,
  sessionOptsToV1,
  type SdkConversation,
  type SdkMcpRegistration,
} from "./claude";
import type { CommandRow, NormalizedEvent, SessionPluginReload } from "./types";
import { msg } from "../../shared/i18n/log-message.ts";
import { FAMILY_TO_MODEL } from "../../shared/types.ts";
import { removeStateDir } from "../test-support/temp-state.ts";
import { OneShotUsageLimitError } from "./one-shot-errors.ts";
import {
  FakeSdkClient,
  type FakeSdkConversation,
} from "../test-support/fake-sdk-client.ts";

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function minimalSdkOpts() {
  return {
    model: "claude-opus-4-8",
    pathToClaudeCodeExecutable: "/bin/echo",
    cwd: "/tmp",
    permissionMode: "default" as const,
  };
}

function makeSession(
  fake: FakeSdkClient,
  resumeSessionId?: string,
): {
  session: ClaudeSession;
  conv: FakeSdkConversation;
  canUseTool: CanUseTool;
} {
  const session = new ClaudeSession(
    "test-agent",
    fake,
    minimalSdkOpts(),
    resumeSessionId,
  );
  const conv = fake.conversations.at(-1)!;
  const opts = resumeSessionId
    ? fake.resumeCalls.at(-1)!.opts
    : fake.createCalls.at(-1)!.opts;
  const canUseTool = opts.canUseTool!;
  return { session, conv, canUseTool };
}

function nextEvent<T extends { kind: string }>(
  it: AsyncIterator<T>,
): Promise<T | undefined> {
  return it.next().then((r) => (r.done ? undefined : r.value));
}

function fakeCallOpts(
  toolUseID: string,
  extras: {
    suggestions?: PermissionUpdate[];
    title?: string;
    description?: string;
    decisionReason?: string;
    // Not in the public CanUseTool type: sdk.mjs copies it from the control
    // request (SDK 0.3.322), e.g. "safetyCheck" or "rule".
    decisionReasonType?: string;
    matchedAskRule?: Parameters<CanUseTool>[2]["matchedAskRule"];
    signal?: AbortSignal;
  } = {},
): Parameters<CanUseTool>[2] {
  const opts: Parameters<CanUseTool>[2] = {
    toolUseID,
    // Required since SDK 0.3.219: the control_request envelope's request_id.
    // Derived from toolUseID so the fixture stays deterministic and each
    // approval in a test gets a distinct value.
    requestId: `req-${toolUseID}`,
    signal: extras.signal ?? new AbortController().signal,
    suggestions: extras.suggestions,
    title: extras.title,
    description: extras.description,
    decisionReason: extras.decisionReason,
    matchedAskRule: extras.matchedAskRule,
  };
  return extras.decisionReasonType === undefined
    ? opts
    : Object.assign(opts, { decisionReasonType: extras.decisionReasonType });
}

// ---------------------------------------------------------------------------
// ClaudeSession - stream pumping
// ---------------------------------------------------------------------------

describe("ClaudeSession stream", () => {
  it("yields translated events as the conversation emits SDK messages", async () => {
    const fake = new FakeSdkClient();
    const { session, conv } = makeSession(fake);
    const it = session.stream()[Symbol.asyncIterator]();

    conv.emit({
      type: "system",
      subtype: "init",
      session_id: "s-1",
      slash_commands: ["help"],
      model: "claude-opus-4-8",
    });
    expect(await nextEvent(it)).toEqual({
      kind: "system_init",
      sessionId: "s-1",
      slashCommands: ["help"],
      model: "claude-opus-4-8",
    });

    conv.emit({
      type: "assistant",
      message: { content: [{ type: "text", text: "hello" }] },
    });
    expect(await nextEvent(it)).toEqual({
      kind: "assistant_text",
      text: "hello",
    });

    conv.emit({
      type: "result",
      subtype: "success",
      usage: {
        input_tokens: 1,
        output_tokens: 2,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
      total_cost_usd: 0.01,
    });
    expect(await nextEvent(it)).toMatchObject({
      kind: "turn_completed",
      status: "completed",
      cost: 0.01,
    });
  });

  // Regression pin for the TaskBreadcrumbTracker wiring in feedSDKMessages
  // (task b4cafa53 option C). The tracker itself is covered in
  // task-breadcrumbs.test.ts; this asserts the SESSION actually feeds it and
  // interleaves its task_lifecycle events at the right stream positions -
  // removing/reordering the observe() loop would leave the tracker tests
  // green while the feature silently disappears.
  it("interleaves task_lifecycle breadcrumbs for background tasks, none for foreground subagents", async () => {
    const fake = new FakeSdkClient();
    const { session, conv } = makeSession(fake);
    const it = session.stream()[Symbol.asyncIterator]();

    // Background Bash launch: tool_call translates first, then the later
    // task_started message becomes the breadcrumb.
    conv.emit({
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_bg",
            name: "Bash",
            input: { command: "sleep 60", run_in_background: true },
          },
        ],
      },
    });
    expect(await nextEvent(it)).toMatchObject({
      kind: "tool_call",
      toolUseId: "toolu_bg",
    });
    conv.emit({
      type: "system",
      subtype: "task_started",
      task_id: "b1",
      tool_use_id: "toolu_bg",
      description: "Sleep in background",
      task_type: "local_bash",
    });
    const started = (await nextEvent(it)) as { label: string };
    expect(started).toMatchObject({
      kind: "task_lifecycle",
      phase: "started",
      taskId: "b1",
    });
    expect(started.label).toContain("Sleep in background");

    // Foreground subagent: same SDK message pair, but no breadcrumbs - the
    // next observable event must be the settle of the BACKGROUND task.
    conv.emit({
      type: "system",
      subtype: "task_started",
      task_id: "a1",
      tool_use_id: "toolu_fg",
      description: "Explore the codebase",
      task_type: "local_agent",
      subagent_type: "general-purpose",
    });
    conv.emit({
      type: "system",
      subtype: "task_notification",
      task_id: "a1",
      tool_use_id: "toolu_fg",
      status: "completed",
      output_file: "",
      summary: "Explore the codebase",
    });
    conv.emit({
      type: "system",
      subtype: "task_notification",
      task_id: "b1",
      tool_use_id: "toolu_bg",
      status: "completed",
      output_file: "/tmp/b1.output",
      summary:
        'Background command "Sleep in background" completed (exit code 0)',
    });
    expect(await nextEvent(it)).toEqual({
      kind: "task_lifecycle",
      phase: "completed",
      taskId: "b1",
      label: 'Background command "Sleep in background" completed (exit code 0)',
    });

    conv.finish();
    const final = await it.next();
    expect(final.done).toBe(true);
    session.close();
  });

  for (const [message, events] of [
    ["transport boom", [{ kind: "error", message: "transport boom" }]],
    [
      "401 Unauthorized",
      [{ kind: "auth_needed" }, { kind: "error", message: "401 Unauthorized" }],
    ],
  ] as const) {
    it(`emits ${events.map((e) => e.kind).join(" + ")} when the conversation throws mid-stream`, async () => {
      const fake = new FakeSdkClient();
      const { session, conv } = makeSession(fake);
      const it = session.stream()[Symbol.asyncIterator]();
      conv.throwNext(new Error(message));
      for (const event of events) expect(await nextEvent(it)).toEqual(event);
      expect((await it.next()).done).toBe(true);
    });
  }

  it("swallows mid-stream throw when the session was closed", async () => {
    const fake = new FakeSdkClient();
    const { session, conv } = makeSession(fake);
    const it = session.stream()[Symbol.asyncIterator]();
    // close BEFORE the throw - feedSDKMessages sees this.closed=true and
    // refrains from enqueueing an error event.
    session.close();
    conv.throwNext(new Error("closing race"));
    const done = await it.next();
    expect(done.done).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// ClaudeSession - send
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// ClaudeSession - background work (task daa9dbef)
// ---------------------------------------------------------------------------

// The SDK's background_tasks_changed is a level with REPLACE semantics. The
// session turns each changed level into one background_tasks event: ambient
// tasks dropped, a kind per task type, a one-line label.
describe("ClaudeSession background work", () => {
  const level = (
    tasks: {
      task_id: string;
      task_type: string;
      description: string;
      ambient?: boolean;
    }[],
  ) => ({
    type: "system",
    subtype: "background_tasks_changed",
    tasks,
    uuid: "u",
    session_id: "s",
  });
  const RUNNING = [
    { task_id: "b1", task_type: "local_bash", description: "npm run\n  dev" },
    { task_id: "a1", task_type: "local_agent", description: "Review the diff" },
    {
      task_id: "t1",
      task_type: "in_process_teammate",
      description: "Teammate",
    },
    { task_id: "r1", task_type: "remote_agent", description: "Remote" },
    { task_id: "w1", task_type: "local_workflow", description: "Ship it" },
    { task_id: "x1", task_type: "mcp_task", description: "" },
    {
      task_id: "m1",
      task_type: "monitor_mcp",
      description: "Watch",
      ambient: true,
    },
  ];

  it("sends each changed level once, without ambient tasks, with a kind per task type", async () => {
    const fake = new FakeSdkClient();
    const { session, conv } = makeSession(fake);
    const it = session.stream()[Symbol.asyncIterator]();

    conv.emit(level(RUNNING));
    const first = (await nextEvent(it)) as {
      kind: string;
      tasks: { id: string; kind: string; label: string }[];
    };
    expect(first.kind).toBe("background_tasks");
    expect(first.tasks.map((t) => [t.id, t.kind, t.label])).toEqual([
      ["b1", "command", "npm run dev"],
      ["a1", "agent", "Review the diff"],
      ["t1", "agent", "Teammate"],
      ["r1", "agent", "Remote"],
      ["w1", "workflow", "Ship it"],
      // No description: the task id names it.
      ["x1", "command", "x1"],
    ]);

    // The same level again (an ambient task only changed): no event. The
    // next event is the empty level.
    conv.emit(level(RUNNING.filter((t) => t.task_id !== "m1")));
    conv.emit(level([]));
    expect(await nextEvent(it)).toEqual({
      kind: "background_tasks",
      tasks: [],
    });

    conv.finish();
    expect((await it.next()).done).toBe(true);
    session.close();
  });

  it("starts each session empty: a new session sends the level an earlier one already sent", async () => {
    const fake = new FakeSdkClient();
    const one = [{ task_id: "b1", task_type: "local_bash", description: "x" }];
    for (let i = 0; i < 2; i++) {
      const { session, conv } = makeSession(fake);
      const it = session.stream()[Symbol.asyncIterator]();
      conv.emit(level(one));
      expect(await nextEvent(it)).toMatchObject({
        kind: "background_tasks",
        tasks: [{ id: "b1" }],
      });
      conv.finish();
      expect((await it.next()).done).toBe(true);
      session.close();
    }
  });
});

describe("ClaudeSession send", () => {
  // Attachments follow the shared path-notice convention
  // (server/attachment-prompt.ts owns the line format, skip and order): one
  // notice block after the text, never inlined; the SDK rejects empty content.
  const FILES_DIR = join(STATE_ROOT, "logs", "test-agent", "files");
  const att = (filename: string, mediaType: string) => ({
    filename,
    originalName: filename,
    mediaType,
    size: 1,
  });
  afterAll(() => removeStateDir(join(STATE_ROOT, "logs", "test-agent")));

  it("sends text alone as a user message, and text with attachments as one notice block after it", async () => {
    mkdirSync(FILES_DIR, { recursive: true });
    writeFileSync(join(FILES_DIR, "shot.png"), Buffer.from([0x89, 0x50]));
    writeFileSync(join(FILES_DIR, "notes.md"), "SECRET CONTENTS\n");
    const fake = new FakeSdkClient();
    const { session, conv } = makeSession(fake);
    await session.send("hello");
    await session.send("see attached", [
      att("shot.png", "image/png"),
      att("missing.txt", "text/plain"),
      att("notes.md", "text/markdown"),
    ]);
    await session.send("", [att("missing.txt", "text/plain")]);
    await session.send("", [att("shot.png", "image/png")]);
    expect((conv.sends[0] as SDKUserMessage).message.content).toBe("hello");
    const blocks = conv.sends.slice(1).map(
      (sent) =>
        (sent as SDKUserMessage).message.content as {
          type: string;
          text: string;
        }[],
    );
    expect(blocks[0].map((b) => b.type)).toEqual(["text", "text"]);
    expect(blocks[0][0].text).toBe("see attached");
    const lines = blocks[0][1].text.split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain(join(FILES_DIR, "shot.png"));
    expect(lines[1]).toContain(join(FILES_DIR, "notes.md"));
    expect(blocks[0][1].text).not.toContain("SECRET CONTENTS");
    expect(blocks[1]).toEqual([{ type: "text", text: "" }]);
    expect(blocks[2]).toHaveLength(1);
    expect(blocks[2][0].text).toContain(join(FILES_DIR, "shot.png"));
  });

  // Task de7a5f14: the CLI keeps a streamed message's uuid on its transcript
  // line (probe, Claude 2.1.322), and drops a second message with a uuid it
  // has. MUTANTS: no uuid on the message (dies on the receipt); one id for
  // the session (dies on the inequality); the attachment path without it.
  it("names each input: the receipt is the uuid of the message the CLI gets, new per send", async () => {
    const fake = new FakeSdkClient();
    const { session, conv } = makeSession(fake);
    const receipts: unknown[] = [
      await session.send("hello"),
      await session.send("again"),
      await session.send("", [att("missing.txt", "text/plain")]),
    ];
    const uuids = conv.sends.map((sent) => (sent as SDKUserMessage).uuid);
    expect(uuids).toHaveLength(3);
    for (const [i, uuid] of uuids.entries()) {
      expect(typeof uuid).toBe("string");
      expect(receipts[i]).toEqual({ inputId: uuid });
    }
    expect(new Set(uuids).size).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// ClaudeSession - canUseTool / approve roundtrip
// ---------------------------------------------------------------------------

describe("ClaudeSession approval flow", () => {
  function bypassSession(fake: FakeSdkClient) {
    const session = new ClaudeSession("test-agent", fake, {
      ...minimalSdkOpts(),
      permissionMode: "bypassPermissions",
    });
    return {
      session,
      conv: fake.conversations.at(-1)!,
      canUseTool: fake.createCalls.at(-1)!.opts.canUseTool!,
      stream: session.stream()[Symbol.asyncIterator](),
    };
  }

  it("bypass allows a CLI safety-check ask with no chat event, recorded in the server log", async () => {
    const fake = new FakeSdkClient();
    const { conv, canUseTool, stream } = bypassSession(fake);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const input = { command: "API_TOKEN=very-secret-value printf ok" };
      expect(
        await canUseTool(
          "Bash",
          input,
          fakeCallOpts("bypass-1", {
            decisionReason: "shell parse\nAPI_KEY=reason-secret differs",
            decisionReasonType: "safetyCheck",
          }),
        ),
      ).toEqual({
        behavior: "allow",
        updatedInput: { command: "API_TOKEN=very-secret-value printf ok" },
      });
      // Nothing reached the chat: the next event is the one emitted after.
      conv.emit({
        type: "assistant",
        message: { content: [{ type: "text", text: "after" }] },
      });
      expect(await nextEvent(stream)).toEqual({
        kind: "assistant_text",
        text: "after",
      });
      // One server-log line: agent, tool, reason and command, no secret,
      // no line break from the reason.
      expect(warn).toHaveBeenCalledTimes(1);
      const line = warn.mock.calls[0].map(String).join(" ");
      expect(line).toContain("test-agent");
      expect(line).toContain("Bash");
      expect(line).toContain("shell parse");
      expect(line).toContain("printf ok");
      expect(line).not.toContain("very-secret-value");
      expect(line).not.toContain("reason-secret");
      expect(line).not.toContain("\n");
      // An ask with no reason text leaves the reason out.
      await canUseTool(
        "Bash",
        { command: "echo two" },
        fakeCallOpts("bypass-2", { decisionReasonType: "safetyCheck" }),
      );
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn.mock.calls[1].map(String).join(" ")).not.toContain(
        "undefined",
      );
    } finally {
      warn.mockRestore();
    }
  });

  // A permissions.ask rule from the member's or the project's settings is
  // their own request for a prompt, so bypass does not answer it.
  for (const [name, extras] of [
    ["a plain ask rule", { decisionReasonType: "rule" }],
    [
      "an ask rule on top of a safety check",
      {
        decisionReason: "shell parse differs",
        decisionReasonType: "safetyCheck",
        matchedAskRule: { source: "projectSettings", toolName: "Bash" },
      },
    ],
  ] as const) {
    it(`bypass still asks the member for ${name}`, async () => {
      const fake = new FakeSdkClient();
      const { session, canUseTool, stream } = bypassSession(fake);
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        let settled = false;
        const result = canUseTool(
          "Bash",
          { command: "echo hi" },
          fakeCallOpts("rule-1", extras),
        ).then((r) => {
          settled = true;
          return r;
        });
        // A decision that settles before any event fails here at once,
        // naming it, instead of waiting for an event that never comes.
        expect(
          await Promise.race([
            nextEvent(stream),
            result.then((r) => ({ kind: `settled ${r?.behavior}` })),
          ]),
        ).toMatchObject({
          kind: "approval_request",
          approvalId: "rule-1",
          toolName: "Bash",
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(settled).toBe(false);
        expect(warn).not.toHaveBeenCalled();
        await session.approve("rule-1", { kind: "deny" });
        expect((await result)?.behavior).toBe("deny");
      } finally {
        warn.mockRestore();
      }
    });
  }

  it("canUseTool emits approval_request and parks until approve()", async () => {
    const fake = new FakeSdkClient();
    const { session, canUseTool } = makeSession(fake);
    const it = session.stream()[Symbol.asyncIterator]();

    const decision = canUseTool(
      "Bash",
      { cmd: "ls" },
      fakeCallOpts("u1", { title: "Bash ls", description: "list dir" }),
    );

    const ev = await nextEvent(it);
    expect(ev).toEqual({
      kind: "approval_request",
      approvalId: "u1",
      toolName: "Bash",
      input: { cmd: "ls" },
      title: "Bash ls",
      description: "list dir",
      allowPersistentLabel: expect.any(String),
    });

    await session.approve("u1", { kind: "allow_once" });
    const result = await decision;
    expect(result).toEqual({ behavior: "allow", updatedInput: { cmd: "ls" } });
  });

  it("approval_request defaults title/description when not provided", async () => {
    const fake = new FakeSdkClient();
    const { session, canUseTool } = makeSession(fake);
    const it = session.stream()[Symbol.asyncIterator]();

    void canUseTool(
      "Read",
      { path: "/x" },
      fakeCallOpts("u2", { decisionReason: "outside allow list" }),
    );
    const ev = (await nextEvent(it)) as { title: string; description: string };
    expect(ev.title).toContain("Read");
    expect(ev.description).toBe("outside allow list");
  });

  it("allow_persistent scopes suggested permissions to the session", async () => {
    const fake = new FakeSdkClient();
    const { session, canUseTool } = makeSession(fake);
    const it = session.stream()[Symbol.asyncIterator]();

    const suggestions: PermissionUpdate[] = [
      {
        type: "addRules",
        rules: [{ toolName: "Bash", ruleContent: "ls" }],
        behavior: "allow",
        destination: "userSettings",
      },
    ];
    const decision = canUseTool(
      "Bash",
      { cmd: "ls" },
      fakeCallOpts("u3", { suggestions }),
    );
    await nextEvent(it);
    await session.approve("u3", { kind: "allow_persistent" });
    const result = (await decision) as Extract<
      PermissionResult,
      { behavior: "allow" }
    >;
    expect(result.behavior).toBe("allow");
    expect(result.updatedInput).toEqual({ cmd: "ls" });
    expect(result.updatedPermissions).toEqual([
      {
        type: "addRules",
        rules: [{ toolName: "Bash", ruleContent: "ls" }],
        behavior: "allow",
        destination: "session",
      },
    ]);
  });

  it("deny resolves the SDK promise with behavior:deny and reason", async () => {
    const fake = new FakeSdkClient();
    const { session, canUseTool } = makeSession(fake);
    const it = session.stream()[Symbol.asyncIterator]();
    const decision = canUseTool("Bash", { cmd: "rm" }, fakeCallOpts("u5"));
    await nextEvent(it);
    await session.approve("u5", { kind: "deny", reason: "too risky" });
    const result = await decision;
    expect(result).toEqual({ behavior: "deny", message: "too risky" });
    // A second answer finds nothing to answer and does not throw.
    await session.approve("u5", { kind: "allow_once" });
    // Without a reason, the deny still carries a message.
    const unexplained = canUseTool("X", {}, fakeCallOpts("u6"));
    await nextEvent(it);
    await session.approve("u6", { kind: "deny" });
    const denied = (await unexplained) as { behavior: string; message: string };
    expect(denied.behavior).toBe("deny");
    expect(denied.message.length).toBeGreaterThan(0);
  });

  it("aborting the SDK signal denies the approval", async () => {
    const fake = new FakeSdkClient();
    const { session, canUseTool } = makeSession(fake);
    const it = session.stream()[Symbol.asyncIterator]();
    const ctrl = new AbortController();
    const decision = canUseTool(
      "X",
      {},
      fakeCallOpts("u7", { signal: ctrl.signal }),
    );
    await nextEvent(it);
    ctrl.abort();
    const result = await decision;
    expect(result).toEqual({
      behavior: "deny",
      message: "Request aborted.",
    });
    // End the stream, so a missing withdrawal fails the assertion below
    // instead of waiting for an event that never comes.
    session.close();
    const rest: unknown[] = [];
    for (;;) {
      const next = await it.next();
      if (next.done) break;
      rest.push(next.value);
    }
    // MUTANT: no withdrawal, so the orchestrator keeps a card for a request
    // that no answer can reach.
    expect(rest).toEqual([{ kind: "approval_withdrawn", approvalId: "u7" }]);
  });

  it("withdraws nothing when close() ends a pending approval", async () => {
    const fake = new FakeSdkClient();
    const { session, canUseTool } = makeSession(fake);
    const it = session.stream()[Symbol.asyncIterator]();
    const ctrl = new AbortController();
    void canUseTool("X", {}, fakeCallOpts("u8", { signal: ctrl.signal }));
    await nextEvent(it);
    session.close();
    // The SDK's cleanup aborts every request signal after close().
    ctrl.abort();
    const rest: unknown[] = [];
    for (;;) {
      const next = await it.next();
      if (next.done) break;
      rest.push(next.value);
    }
    expect(rest).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// ClaudeSession - close
// ---------------------------------------------------------------------------

describe("ClaudeSession close", () => {
  it("denies pending approvals and closes the conversation", async () => {
    const fake = new FakeSdkClient();
    const { session, conv, canUseTool } = makeSession(fake);
    const it = session.stream()[Symbol.asyncIterator]();
    const decision = canUseTool("X", {}, fakeCallOpts("u-pending"));
    await nextEvent(it);
    session.close();
    expect(await decision).toMatchObject({ behavior: "deny" });
    expect(conv.closeCount).toBe(1);
  });

  it("unblocks a parked stream() iterator", async () => {
    const fake = new FakeSdkClient();
    const { session } = makeSession(fake);
    const it = session.stream()[Symbol.asyncIterator]();
    // it.next() parks because buffer is empty and nothing was emitted.
    const next = it.next();
    session.close();
    const final = await next;
    expect(final.done).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// ClaudeSession - abort / canAbortInPlace
// ---------------------------------------------------------------------------

describe("ClaudeSession abort", () => {
  // The orchestrator's hot-abort dispatch gates on canAbortInPlace().
  it("cannot abort in place: canAbortInPlace() is false and abort() rejects", async () => {
    const fake = new FakeSdkClient();
    const { session } = makeSession(fake);
    expect(session.canAbortInPlace()).toBe(false);
    await expectRejection(session.abort(), /unsupported/);
  });
});

// ---------------------------------------------------------------------------
// ClaudeSession - context usage
// ---------------------------------------------------------------------------

describe("ClaudeSession getContextUsage", () => {
  it("delegates to conversation.getContextUsage", async () => {
    const fake = new FakeSdkClient();
    const { session, conv } = makeSession(fake);
    conv.contextUsage = {
      model: "m",
      totalTokens: 100,
      maxTokens: 200000,
      percentage: 0.05,
    };
    expect(await session.getContextUsage()).toEqual({
      model: "m",
      totalTokens: 100,
      maxTokens: 200000,
      percentage: 0.05,
    });
  });
});

describe("ClaudeSession plugin reload and command list", () => {
  it("reloads through the session's conversation", async () => {
    const fake = new FakeSdkClient();
    const { session, conv } = makeSession(fake);
    const reload: SessionPluginReload = {
      plugins: [{ name: "p", path: "/plugins/p", source: "p@m" }],
      commands: [{ name: "p:s", description: "skill" }],
      toolsChanged: true,
      errorCount: 1,
    };
    let calls = 0;
    (conv as SdkConversation).reloadPlugins = async () => {
      calls++;
      return reload;
    };
    expect(await session.reloadPlugins()).toEqual(reload);
    expect(calls).toBe(1);
  });

  it("lists commands through the session's conversation", async () => {
    const fake = new FakeSdkClient();
    const { session, conv } = makeSession(fake);
    const rows: CommandRow[] = [
      { name: "docx", description: "Docs", aliases: ["anthropic-skills:docx"] },
    ];
    (conv as SdkConversation).listCommands = async () => rows;
    expect(await session.listCommands()).toEqual(rows);
  });
});

// ---------------------------------------------------------------------------
// createClaudeBackend - module-level backend functions
// ---------------------------------------------------------------------------

// Task 5d8e6cd4: the backend answers with the transcript's own fact, so a
// session its process never saved is dropped instead of resumed into "No
// conversation found" (the cases are cwd-utils.test.ts's).
describe("createClaudeBackend.inspectStoredSession", () => {
  it("reads the transcript under the session's config dir", () => {
    const root = mkdtempSync(join(tmpdir(), "isomux-claude-backend-inspect-"));
    try {
      const cwd = "/work/agent";
      const id = "00000000-aaaa-4bbb-8ccc-000000000002";
      const dir = claudeProjectDir(cwd, { CLAUDE_CONFIG_DIR: root });
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${id}.jsonl`);
      const backend = createClaudeBackend(new FakeSdkClient());
      const inspect = () =>
        backend.inspectStoredSession(id, {
          cwd,
          env: { CLAUDE_CONFIG_DIR: root },
        });
      writeFileSync(file, JSON.stringify({ type: "session-owner" }) + "\n");
      expect(inspect()).toBe("empty");
      writeFileSync(file, JSON.stringify({ type: "user", uuid: "u-1" }) + "\n");
      expect(inspect()).toBe("durable");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("createClaudeBackend.listModels", () => {
  it("lists the same effort levels for every family, haiku included", async () => {
    const backend = createClaudeBackend(new FakeSdkClient());
    const models = await backend.listModels({ cwd: "/tmp" });
    const efforts = (id: string) =>
      models
        .find((model) => model.id === id)
        ?.supportedEfforts.map((option) => option.level);
    expect(efforts("sonnet")).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    for (const family of ["opus", "fable", "haiku"])
      expect(efforts(family)).toEqual(efforts("sonnet"));
  });
});

describe("createClaudeBackend.forkSessionBeforeMessage", () => {
  // forkSessionBeforeMessage walks the transcript by sdkClient.getSessionMessages
  // and decides between a real fork (predecessor uuid) and a fresh session
  // when the target is the first user message.

  function withMessages(
    fake: FakeSdkClient,
    messages: Array<{ uuid: string; type: string }>,
  ) {
    fake.sessionMessagesResult = messages as unknown as SessionMessage[];
  }

  it("returns fresh when target is the first user message", async () => {
    const fake = new FakeSdkClient();
    withMessages(fake, [
      { uuid: "u-target", type: "user" },
      { uuid: "a-1", type: "assistant" },
    ]);
    const backend = createClaudeBackend(fake);
    const result = await backend.forkSessionBeforeMessage("s-1", "u-target");
    expect(result).toEqual({ kind: "fresh" });
    expect(fake.forkCalls).toHaveLength(0);
  });

  it("forks at the predecessor message when target is mid-conversation", async () => {
    const fake = new FakeSdkClient();
    withMessages(fake, [
      { uuid: "u-0", type: "user" },
      { uuid: "a-0", type: "assistant" },
      { uuid: "u-target", type: "user" },
    ]);
    fake.forkResult = { sessionId: "forked-99" };
    const backend = createClaudeBackend(fake);
    const result = await backend.forkSessionBeforeMessage("s-1", "u-target", {
      cwd: "/work/agent",
      modelFamily: "opus",
      permissionMode: "default",
    });
    expect(fake.forkCalls).toMatchObject([
      {
        sessionId: "s-1",
        opts: {
          upToMessageId: "a-0",
          dir: "/work/agent",
          sessionStore: {
            load: expect.any(Function),
            append: expect.any(Function),
          },
        },
      },
    ]);
    expect(result).toEqual({
      kind: "fork",
      sessionId: "forked-99",
      forkedFromSessionId: "s-1",
    });
  });

  it("copies the whole transcript for a null target", async () => {
    // null: the edited message never reached the transcript (Stop before
    // send), so the branch keeps everything.
    const fake = new FakeSdkClient();
    withMessages(fake, [
      { uuid: "u-0", type: "user" },
      { uuid: "a-0", type: "assistant" },
    ]);
    fake.forkResult = { sessionId: "forked-all" };
    const backend = createClaudeBackend(fake);
    const result = await backend.forkSessionBeforeMessage("s-1", null);
    expect(fake.forkCalls).toHaveLength(1);
    expect(fake.forkCalls[0].sessionId).toBe("s-1");
    expect(fake.forkCalls[0].opts).not.toHaveProperty("upToMessageId");
    expect(result).toEqual({
      kind: "fork",
      sessionId: "forked-all",
      forkedFromSessionId: "s-1",
    });
  });

  it("returns fresh for a null target on an empty transcript", async () => {
    const fake = new FakeSdkClient();
    withMessages(fake, []);
    const backend = createClaudeBackend(fake);
    expect(await backend.forkSessionBeforeMessage("s-1", null)).toEqual({
      kind: "fresh",
    });
    expect(fake.forkCalls).toHaveLength(0);
  });

  it("throws when target message is not in the transcript", async () => {
    const fake = new FakeSdkClient();
    withMessages(fake, [{ uuid: "u-0", type: "user" }]);
    const backend = createClaudeBackend(fake);
    await expectRejection(
      backend.forkSessionBeforeMessage("s-1", "u-missing"),
      /not found/,
    );
  });
});

describe("createClaudeBackend.getSessionMessages", () => {
  // Edit matching reads this text: text blocks join without a separator,
  // other blocks and a text block with no text are skipped.
  it("normalizes user/assistant/system messages and skips other types", async () => {
    const fake = new FakeSdkClient();
    fake.sessionMessagesResult = [
      { uuid: "u-1", type: "user", message: { content: "hi" } },
      {
        uuid: "a-1",
        type: "assistant",
        message: {
          content: [
            { type: "text", text: "hel" },
            { type: "tool_use", id: "x", name: "R", input: {} },
            { type: "text" },
            { type: "text", text: "lo" },
          ],
        },
      },
      { uuid: "s-1", type: "system", message: { content: "init" } },
      { uuid: "u-2", type: "user", message: { content: null } },
      { uuid: "r-1", type: "result", message: { content: "n/a" } },
    ] as unknown as SessionMessage[];
    const backend = createClaudeBackend(fake);
    const out = await backend.getSessionMessages("s-1", "/tmp");
    expect(out).toEqual([
      { uuid: "u-1", role: "user", text: "hi" },
      { uuid: "a-1", role: "assistant", text: "hello" },
      { uuid: "s-1", role: "system", text: "init" },
      { uuid: "u-2", role: "user", text: "" },
    ]);
  });
});

describe("createClaudeBackend.oneShotPrompt", () => {
  it("resolves modelFamily before delegating to sdkClient.oneShotPrompt", async () => {
    const fake = new FakeSdkClient();
    fake.oneShotResult = "topic-A";
    const backend = createClaudeBackend(fake);
    const result = await backend.oneShotPrompt("Summarize", {
      modelFamily: "haiku",
      cwd: "/tmp",
      systemPrompt: "sys",
      env: { FOO: "bar" },
    });
    expect(result).toBe("topic-A");
    expect(fake.oneShotCalls).toHaveLength(1);
    const call = fake.oneShotCalls[0];
    expect(call.prompt).toBe("Summarize");
    expect(call.systemPrompt).toBe("sys");
    expect(call.env).toEqual({ FOO: "bar", CLAUDE_CODE_ARTIFACT: "0" });
    // First party: the family resolves to its concrete model id.
    expect(call.model).toBe(FAMILY_TO_MODEL.haiku);
    expect(call.pathToClaudeCodeExecutable.length).toBeGreaterThan(0);
  });

  // Task c52bd005: with no strict MCP config the CLI loads the member's
  // claude.ai connectors as full tool schemas (tools: [] also removes
  // ToolSearch), about 36k input tokens on each topic or summary call.
  it("builds a one-shot query with no MCP servers, tools or setting sources", async () => {
    const fake = new FakeSdkClient();
    const backend = createClaudeBackend(fake);
    const env = { FOO: "bar" };
    await backend.oneShotPrompt("Summarize", {
      modelFamily: "haiku",
      systemPrompt: "sys",
      env,
    });
    const { prompt, ...call } = fake.oneShotCalls[0];
    expect(prompt).toBe("Summarize");
    expect(call.settings).toBeDefined();
    const options = oneShotQueryOptions(call);
    expect(options.strictMcpConfig).toBe(true);
    expect(options.mcpServers).toBeUndefined();
    expect(options.tools).toEqual([]);
    expect(options.settingSources).toEqual([]);
    expect(options).toMatchObject({
      model: call.model,
      pathToClaudeCodeExecutable: call.pathToClaudeCodeExecutable,
      systemPrompt: "sys",
      settings: call.settings,
      env,
      thinking: { type: "disabled" },
      cwd: "/tmp",
    });
  });
});

// Task b9de1554: a turn that ends on an API error (a usage limit, a
// sign-out) is a "success" result with is_error true whose text is the
// provider's notice. A one-shot must fail on it, or the notice is stored as
// the topic or the conversation summary.
describe("oneShotResultText", () => {
  function result(fields: Record<string, unknown>): SDKResultMessage {
    // RESULT: the limit turn's result message (the limit fixtures below).
    return { ...RESULT, ...fields } as unknown as SDKResultMessage;
  }
  function thrownMessage(run: () => unknown): string {
    try {
      run();
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
    throw new Error("expected a throw");
  }

  it("returns the text of a result that is not an error", () => {
    const text = "  Fix the session list topic \n";
    expect(oneShotResultText(result({ is_error: false, result: text }))).toBe(
      text,
    );
  });

  // The callers' sign-in check reads the thrown message, so the provider's
  // notice must be in it.
  it("throws on an is_error result, with the provider's notice in the message", () => {
    for (const notice of [LIMIT_TEXT, "Not logged in · Please run /login"]) {
      expect(
        thrownMessage(() =>
          oneShotResultText(result({ is_error: true, result: notice })),
        ),
      ).toContain(notice);
    }
  });

  it("throws on an is_error result with no text, and says why", () => {
    expect(
      thrownMessage(() =>
        oneShotResultText(result({ is_error: true, result: "" })),
      ),
    ).toMatch(/success|is_error/);
  });

  it("throws on an error subtype, naming it", () => {
    expect(
      thrownMessage(() =>
        oneShotResultText(
          result({
            subtype: "error_during_execution",
            is_error: true,
            errors: [],
            result: undefined,
          }),
        ),
      ),
    ).toContain("error_during_execution");
  });

  it("throws when the stream ended without a result", () => {
    expect(() => oneShotResultText(null)).toThrow();
  });

  // Task a034e4cc: the topic tells a usage limit from other failures by the
  // error class, never by the text. Only the limit notices are usage limits.
  it("throws OneShotUsageLimitError for a usage-limit notice, a plain error for others", () => {
    const thrown = (fields: Record<string, unknown>): unknown => {
      try {
        oneShotResultText(result(fields));
      } catch (err) {
        return err;
      }
      throw new Error("expected a throw");
    };
    const limits = [
      LIMIT_TEXT,
      "You've hit your weekly limit · resets Nov 9, 4pm (Europe/Berlin)",
      "You've reached your usage limit · resets 3pm (Europe/Berlin)",
      "You're out of extra usage · resets 3pm (Europe/Berlin)",
      "Your org is out of usage · ask your admin",
      "Claude AI usage limit reached|1762700000",
    ];
    for (const notice of limits) {
      const err = thrown({ is_error: true, result: notice });
      expect([notice, err instanceof OneShotUsageLimitError]).toEqual([
        notice,
        true,
      ]);
      expect((err as Error).message).toContain(notice);
    }
    const others: Record<string, unknown>[] = [
      { is_error: true, result: "Not logged in · Please run /login" },
      { is_error: true, result: "API Error: 500 Internal server error" },
      // No usage on the plan at all: not a limit that resets.
      { is_error: true, result: "Your seat type doesn't include usage" },
      { is_error: true, result: "" },
      {
        subtype: "error_during_execution",
        is_error: true,
        errors: [],
        result: undefined,
      },
    ];
    for (const fields of others) {
      const err = thrown(fields);
      expect([fields.result, err instanceof Error]).toEqual([
        fields.result,
        true,
      ]);
      expect([fields.result, err instanceof OneShotUsageLimitError]).toEqual([
        fields.result,
        false,
      ]);
    }
  });
});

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

// ---------------------------------------------------------------------------
// ClaudeSession - native plan mode (permissionMode "plan")
// ---------------------------------------------------------------------------

describe("ClaudeSession plan mode", () => {
  const PLAN = "# Plan\n\n1. Write hello.txt";
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("asks for ExitPlanMode under bypassPermissions instead of allowing it", async () => {
    const fake = new FakeSdkClient();
    // The member turned plan mode on (/plan).
    const session = new ClaudeSession(
      "test-agent",
      fake,
      { ...minimalSdkOpts(), permissionMode: "bypassPermissions" },
      undefined,
      undefined,
      true,
    );
    const canUseTool = fake.createCalls[0].opts.canUseTool!;
    const it = session.stream()[Symbol.asyncIterator]();
    let settled = false;
    const result = canUseTool(
      "ExitPlanMode",
      { plan: PLAN },
      fakeCallOpts("exit-1"),
    ).then((r) => {
      settled = true;
      return r;
    });
    // The plan reaches the chat just before its approval request.
    expect(await nextEvent(it)).toEqual({ kind: "assistant_text", text: PLAN });
    expect(await nextEvent(it)).toMatchObject({
      kind: "approval_request",
      approvalId: "exit-1",
      toolName: "ExitPlanMode",
    });
    await tick();
    expect(settled).toBe(false);
    await session.approve("exit-1", { kind: "deny" });
    expect((await result)?.behavior).toBe("deny");
  });

  it("planMode enters plan mode after launch, and the first send waits for it", async () => {
    const fake = new FakeSdkClient();
    let release!: () => void;
    fake.nextPermissionModeResult = new Promise<void>((r) => (release = r));
    const session = new ClaudeSession(
      "test-agent",
      fake,
      minimalSdkOpts(),
      undefined,
      undefined,
      true,
    );
    const conv = fake.conversations[0];
    // The launch keeps the configured mode, so an approved plan returns to it.
    expect(fake.createCalls[0].opts.permissionMode).toBe("default");
    expect(conv.permissionModeCalls).toEqual(["plan"]);
    const sent = session.send("go");
    await tick();
    expect(conv.sends).toEqual([]);
    release();
    await sent;
    expect(
      conv.sends.map((m) => (m as SDKUserMessage).message.content),
    ).toEqual(["go"]);
  });

  it("a refused start-in-plan request reports plan mode off", async () => {
    const fake = new FakeSdkClient();
    fake.nextPermissionModeResult = Promise.reject(new Error("no plan mode"));
    const session = new ClaudeSession(
      "test-agent",
      fake,
      minimalSdkOpts(),
      undefined,
      undefined,
      true,
    );
    const it = session.stream()[Symbol.asyncIterator]();
    expect(await nextEvent(it)).toEqual({
      kind: "system_text",
      text: "no plan mode",
    });
    expect(await nextEvent(it)).toEqual({ kind: "plan_mode", on: false });
  });

  // Drains the stream until the conversation finishes.
  async function streamKinds(session: ClaudeSession): Promise<string[]> {
    const it = session.stream()[Symbol.asyncIterator]();
    const kinds: string[] = [];
    for (;;) {
      const ev = await nextEvent(it);
      if (!ev) return kinds;
      kinds.push(ev.kind === "plan_mode" ? `plan_mode:${ev.on}` : ev.kind);
    }
  }

  it("a plan the model entered under bypassPermissions keeps the bypass allow", async () => {
    const fake = new FakeSdkClient();
    const session = new ClaudeSession("test-agent", fake, {
      ...minimalSdkOpts(),
      permissionMode: "bypassPermissions",
    });
    const conv = fake.conversations[0];
    const canUseTool = fake.createCalls[0].opts.canUseTool!;
    const kinds = streamKinds(session);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      // EnterPlanMode: the CLI reports plan with no /plan from the member.
      conv.emit({ type: "system", subtype: "status", permissionMode: "plan" });
      await tick();
      let result: Awaited<ReturnType<CanUseTool>> | null = null;
      void canUseTool(
        "ExitPlanMode",
        { plan: PLAN },
        fakeCallOpts("exit-model"),
      ).then((r) => (result = r));
      await tick();
      // Settled with no member answer: nothing waits for an approval.
      expect(result).toMatchObject({ behavior: "allow" });
      conv.emit({
        type: "system",
        subtype: "status",
        permissionMode: "bypassPermissions",
      });
      conv.finish();
      // The bypass allow goes to the server log, not the chat.
      expect(await kinds).toEqual([]);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("reports the plan state the CLI announces, once per change", async () => {
    const fake = new FakeSdkClient();
    const { session, conv } = makeSession(fake);
    await session.setPlanMode(true);
    const it = session.stream()[Symbol.asyncIterator]();
    const modes: boolean[] = [];
    const drain = (async () => {
      for (;;) {
        const ev = await nextEvent(it);
        if (!ev) return;
        if (ev.kind === "plan_mode") modes.push(ev.on);
      }
    })();
    for (const [subtype, permissionMode] of [
      ["init", "default"],
      ["status", "plan"],
      ["init", "plan"],
      // Approving ExitPlanMode: the CLI returns to the mode before plan.
      ["status", "default"],
      // Later the model enters plan mode itself: not the member's plan.
      ["status", "plan"],
    ])
      conv.emit({ type: "system", subtype, permissionMode, session_id: "s" });
    conv.finish();
    await drain;
    expect(modes).toEqual([true, false]);
  });

  it("setPlanMode enters plan mode and leaves it to the configured mode", async () => {
    const fake = new FakeSdkClient();
    const session = new ClaudeSession("test-agent", fake, {
      ...minimalSdkOpts(),
      permissionMode: "acceptEdits",
    });
    await session.setPlanMode(true);
    await session.setPlanMode(false);
    expect(fake.conversations[0].permissionModeCalls).toEqual([
      "plan",
      "acceptEdits",
    ]);
  });

  it("the backend passes planMode to the session", () => {
    const fake = new FakeSdkClient();
    const backend = createClaudeBackend(fake);
    expect(backend.planMode).toBe(true);
    const opts = {
      agentId: "agent-plan",
      cwd: "/tmp",
      systemPrompt: "sys",
      modelFamily: "opus",
      effort: "high",
      permissionMode: "default",
    };
    backend.createSession({ ...opts, planMode: true });
    backend.resumeSession("s-1", { ...opts, planMode: true });
    backend.createSession(opts);
    expect(fake.conversations.map((c) => c.permissionModeCalls)).toEqual([
      ["plan"],
      ["plan"],
      [],
    ]);
  });
});

// Usage-limit stops on Claude, for the resume after the reset
// (server/limit-resume.ts). Driven through ClaudeSession, so the test also
// pins where the stop event lands in the session's stream.
//
// Fixture sources:
// - LIMIT_TEXT is a real limit message from an isomux conversation log
//   (~/.isomux/logs/agent-1774982211503-c244/3c59f1e7-f0c7-436a-bbb2-abe0a1e71515.jsonl,
//   2026-07-11). isomux logs keep only its text; error "rate_limit" and
//   model "<synthetic>" are how the CLI bundled with SDK 0.3.293 sends it
//   (SDKAssistantMessage.error).
// - rateLimitEvent() is a real rate_limit_event, captured 2026-10-18 from a
//   one-shot SDK query on the office account. Its status was "allowed"; the
//   tests set the status they need, and only the status.

const LIMIT_TEXT =
  "You've hit your limit · resets Jul 11, 5pm (America/Los_Angeles)";
const RESETS_AT = 1792361400;

function rateLimitEvent(
  status: "allowed" | "rejected",
  resetsAt = RESETS_AT,
  rateLimitType = "five_hour",
) {
  return {
    type: "rate_limit_event",
    rate_limit_info: {
      status,
      resetsAt,
      rateLimitType,
      overageStatus: "rejected",
      overageDisabledReason: "out_of_credits",
      isUsingOverage: false,
      unifiedWindows: {
        five_hour: { utilization: 0.14, resetsAt: 1792361400 },
        seven_day: { utilization: 0.11, resetsAt: 1792886400 },
      },
    },
    uuid: "979fd73c-dfee-4123-a6b2-051644707b6a",
    session_id: "s-1",
  };
}

function limitMessage(parentToolUseId: string | null = null) {
  return {
    type: "assistant",
    message: {
      model: "<synthetic>",
      role: "assistant",
      content: [{ type: "text", text: LIMIT_TEXT }],
    },
    parent_tool_use_id: parentToolUseId,
    error: "rate_limit",
    uuid: "u-limit",
    session_id: "s-1",
  };
}

const RESULT = {
  type: "result",
  subtype: "success",
  is_error: true,
  result: LIMIT_TEXT,
  usage: {
    input_tokens: 0,
    output_tokens: 0,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
  },
  total_cost_usd: 0,
};

function makeLimitSession() {
  const { session, conv } = makeSession(new FakeSdkClient());
  const events = session.stream()[Symbol.asyncIterator]();
  // The events up to and including the next turn_completed. Every case ends
  // its turn, so a stream that ends first fails here: an absence check cannot
  // pass on an early end.
  async function turn(msgs: unknown[]): Promise<NormalizedEvent[]> {
    for (const m of msgs) conv.emit(m);
    const out: NormalizedEvent[] = [];
    for (;;) {
      const r = await events.next();
      if (r.done)
        throw new Error(`stream ended before turn_completed: ${kindsOf(out)}`);
      out.push(r.value);
      if (r.value.kind === "turn_completed") return out;
    }
  }
  return { turn, close: () => session.close() };
}

const kindsOf = (evs: NormalizedEvent[]) => evs.map((e) => e.kind).join(", ");

const kinds = (evs: NormalizedEvent[]) => evs.map((e) => e.kind);
const stops = (evs: NormalizedEvent[]) =>
  evs.filter((e) => e.kind === "usage_limit_stop");
// The CLI's limit sentence as the chat would get it.
const limitTexts = (evs: NormalizedEvent[]) =>
  evs.filter((e) => e.kind === "system_text" && e.text === LIMIT_TEXT);

describe("Claude usage-limit stop", () => {
  it("a rejected limit and the limit message report the reset, ahead of the turn's end", async () => {
    const s = makeLimitSession();
    try {
      const evs = await s.turn([
        rateLimitEvent("rejected"),
        limitMessage(),
        RESULT,
      ]);
      expect(stops(evs)).toEqual([
        { kind: "usage_limit_stop", resetsAtMs: RESETS_AT * 1000 },
      ]);
      // The stop replaces the CLI's sentence, which names the server's time
      // zone (task 9845e1da): Isomux words the reset for each reader. The
      // stop comes right before the turn ends.
      expect(limitTexts(evs)).toEqual([]);
      expect(kinds(evs).slice(-2)).toEqual([
        "usage_limit_stop",
        "turn_completed",
      ]);
    } finally {
      s.close();
    }
  });

  // Task 2008c993: a weekly limit of one model family stops only that
  // family's sessions, so the office fallback covers only them.
  it("names the model family of a weekly limit that only one family reached", async () => {
    for (const [type, family] of [
      ["seven_day_opus", "opus"],
      ["seven_day_sonnet", "sonnet"],
      ["seven_day", undefined],
      ["five_hour", undefined],
    ] as const) {
      const s = makeLimitSession();
      try {
        const evs = await s.turn([
          rateLimitEvent("rejected", RESETS_AT, type),
          limitMessage(),
          RESULT,
        ]);
        const seen = stops(evs).map((e) => {
          const stop = e as { resetsAtMs?: number; family?: string };
          return [type, stop.resetsAtMs, stop.family];
        });
        expect(seen).toStrictEqual([[type, RESETS_AT * 1000, family]]);
      } finally {
        s.close();
      }
    }
  });

  it("does not depend on the order of the event and the message", async () => {
    const s = makeLimitSession();
    try {
      const evs = await s.turn([
        limitMessage(),
        rateLimitEvent("rejected"),
        RESULT,
      ]);
      expect(stops(evs)).toHaveLength(1);
    } finally {
      s.close();
    }
  });

  it("an error rate_limit with the limit allowed is not a usage limit (a plain 429)", async () => {
    const s = makeLimitSession();
    try {
      const evs = await s.turn([
        rateLimitEvent("allowed"),
        limitMessage(),
        RESULT,
      ]);
      expect(stops(evs)).toEqual([]);
      // No stop: the CLI's sentence is the only word on it, in its place.
      expect(limitTexts(evs)).toHaveLength(1);
      expect(kinds(evs).slice(-2)).toEqual(["system_text", "turn_completed"]);
    } finally {
      s.close();
    }
  });

  it("a rejected limit with no limit message did not stop the turn", async () => {
    const s = makeLimitSession();
    try {
      const evs = await s.turn([rateLimitEvent("rejected"), RESULT]);
      expect(stops(evs)).toEqual([]);
    } finally {
      s.close();
    }
  });

  it("a subagent's limit message alone is not the main thread's stop", async () => {
    const s = makeLimitSession();
    try {
      const evs = await s.turn([
        rateLimitEvent("rejected"),
        limitMessage("toolu_parent"),
        RESULT,
      ]);
      expect(stops(evs)).toEqual([]);
      expect(limitTexts(evs)).toHaveLength(1);
    } finally {
      s.close();
    }
  });

  it("an unknown reset time reports no stop", async () => {
    const s = makeLimitSession();
    try {
      const event = rateLimitEvent("rejected") as {
        rate_limit_info: Record<string, unknown>;
      };
      delete event.rate_limit_info.resetsAt;
      const evs = await s.turn([event, limitMessage(), RESULT]);
      expect(stops(evs)).toEqual([]);
      expect(limitTexts(evs)).toHaveLength(1);
    } finally {
      s.close();
    }
  });

  // The sentence waits for the result to learn whether a stop replaces it.
  // A stream that ends with no result still shows it, ahead of the error.
  it("a held limit sentence still reaches the chat when the stream throws before the result", async () => {
    const { session, conv } = makeSession(new FakeSdkClient());
    const it = session.stream()[Symbol.asyncIterator]();
    try {
      conv.emit(rateLimitEvent("rejected"));
      conv.emit(limitMessage());
      conv.throwNext(new Error("transport boom"));
      expect(await nextEvent(it)).toEqual({
        kind: "system_text",
        text: LIMIT_TEXT,
      });
      expect(await nextEvent(it)).toEqual({
        kind: "error",
        message: "transport boom",
      });
      expect((await it.next()).done).toBe(true);
    } finally {
      session.close();
    }
  });

  it("a held limit sentence still reaches the chat when the stream ends before the result", async () => {
    const { session, conv } = makeSession(new FakeSdkClient());
    const it = session.stream()[Symbol.asyncIterator]();
    try {
      conv.emit(rateLimitEvent("rejected"));
      conv.emit(limitMessage());
      conv.finish();
      expect(await nextEvent(it)).toEqual({
        kind: "system_text",
        text: LIMIT_TEXT,
      });
      expect((await it.next()).done).toBe(true);
    } finally {
      session.close();
    }
  });

  it("keeps the session's latest info: a later stop with no new event reports it again, and only that turn", async () => {
    const s = makeLimitSession();
    try {
      await s.turn([rateLimitEvent("rejected"), limitMessage(), RESULT]);
      // The CLI emits rate_limit_event only when the info changes.
      expect(stops(await s.turn([limitMessage(), RESULT]))).toEqual([
        { kind: "usage_limit_stop", resetsAtMs: RESETS_AT * 1000 },
      ]);
      // A turn with no limit message reports nothing.
      expect(
        stops(
          await s.turn([
            {
              type: "assistant",
              message: { content: [{ type: "text", text: "ok" }] },
            },
            RESULT,
          ]),
        ),
      ).toEqual([]);
    } finally {
      s.close();
    }
  });
});

// ---------------------------------------------------------------------------
// The access slider (task e77304b1): a session below Standard
// ---------------------------------------------------------------------------

describe("createClaudeBackend - a session below Standard", () => {
  const STOPS_BELOW = ["chat", "office", "folder", "web"] as const;
  const isomuxServer = {
    name: "isomux",
    url: "http://127.0.0.1:4000/mcp",
    headers: { Authorization: "Bearer agent-token" },
  };
  const base = {
    agentId: "access-agent",
    cwd: "/tmp",
    systemPrompt: "prompt",
    modelFamily: "haiku",
    effort: "high",
    permissionMode: "bypassPermissions",
    skillFolder: "/state/member-skills/0a0b0c0d/claude/1234abcd",
  };

  it("has the stop's exact built-in tools, no setting source, strict MCP and no skill folder, on create and resume", () => {
    for (const access of STOPS_BELOW) {
      const fake = new FakeSdkClient();
      const backend = createClaudeBackend(fake);
      const mcpServers = access === "chat" ? [] : [isomuxServer];
      backend.createSession({ ...base, access, mcpServers });
      backend.resumeSession("s-1", { ...base, access, mcpServers });
      for (const call of [fake.createCalls[0], fake.resumeCalls[0]]) {
        const opts = sessionOptsToV1(call.opts);
        expect({
          access,
          tools: [
            ...((opts.tools as string[] | undefined) ?? ["unset"]),
          ].sort(),
          settingSources: opts.settingSources,
          strictMcpConfig: opts.strictMcpConfig,
          additionalDirectories: opts.additionalDirectories ?? [],
          mcp: Object.keys(call.mcp?.servers ?? {}),
        }).toEqual({
          access,
          tools: [...claudeToolsForStop(access)!].sort(),
          settingSources: [],
          strictMcpConfig: true,
          additionalDirectories: [],
          mcp: access === "chat" ? [] : ["isomux"],
        });
      }
    }
    // Standard is the engine default: no tool list, the skill folder kept.
    for (const access of ["standard", "privileged", undefined] as const) {
      const fake = new FakeSdkClient();
      createClaudeBackend(fake).createSession({ ...base, access });
      const opts = sessionOptsToV1(fake.createCalls[0].opts);
      expect({
        access,
        tools: opts.tools,
        dirs: opts.additionalDirectories,
      }).toEqual({ access, tools: undefined, dirs: [base.skillFolder] });
    }
  });
});

describe("ClaudeSession send - attachments below Standard", () => {
  const AGENT = "access-attach-agent";
  const FILES_DIR = join(STATE_ROOT, "logs", AGENT, "files");
  const folders: string[] = [];
  afterAll(() => {
    removeStateDir(join(STATE_ROOT, "logs", AGENT));
    for (const dir of folders) rmSync(dir, { recursive: true, force: true });
  });
  const att = (filename: string, mediaType: string) => ({
    filename,
    originalName: filename,
    mediaType,
    size: 2,
  });
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  function fixtures() {
    mkdirSync(FILES_DIR, { recursive: true });
    writeFileSync(join(FILES_DIR, "shot.png"), PNG);
    writeFileSync(join(FILES_DIR, "notes.md"), "NOTES BODY\n");
  }
  function folder(): string {
    const dir = mkdtempSync(join(tmpdir(), "access-attach-"));
    folders.push(dir);
    return dir;
  }
  function sessionAt(
    access: "chat" | "office" | "folder" | "web",
    cwd: string,
  ) {
    const fake = new FakeSdkClient();
    const session = createClaudeBackend(fake).createSession({
      agentId: AGENT,
      cwd,
      systemPrompt: "prompt",
      modelFamily: "haiku",
      effort: "high",
      permissionMode: "bypassPermissions",
      access,
      mcpServers: [],
    });
    return { session, conv: fake.conversations.at(-1)! };
  }
  type Block = {
    type: string;
    text?: string;
    source?: { type: string; media_type: string; data: string };
  };
  const blocksOf = (sent: string | SDKUserMessage): Block[] =>
    typeof sent === "string"
      ? [{ type: "text", text: sent }]
      : (sent.message.content as Block[]);

  it("at chat and office an image goes inline, and no server path or other file reaches the model", async () => {
    fixtures();
    for (const access of ["chat", "office"] as const) {
      const { session, conv } = sessionAt(access, folder());
      await session.send("look", [
        att("shot.png", "image/png"),
        att("notes.md", "text/markdown"),
      ]);
      const blocks = blocksOf(conv.sends[0]);
      const images = blocks.filter((b) => b.type === "image");
      expect({ access, images: images.map((b) => b.source) }).toEqual({
        access,
        images: [
          {
            type: "base64",
            media_type: "image/png",
            data: PNG.toString("base64"),
          },
        ],
      });
      const text = JSON.stringify(blocks);
      expect(text).not.toContain(FILES_DIR);
      expect(text).not.toContain("notes.md");
      expect(text).not.toContain("NOTES BODY");
      session.close();
    }
  });

  it("at folder and web each file is copied into the folder's attachments directory, and the notice points at the copy", async () => {
    fixtures();
    for (const access of ["folder", "web"] as const) {
      const cwd = folder();
      const { session, conv } = sessionAt(access, cwd);
      await session.send("see", [
        att("shot.png", "image/png"),
        att("notes.md", "text/markdown"),
      ]);
      const copyDir = join(cwd, "attachments");
      expect(readFileSync(join(copyDir, "notes.md"), "utf8")).toBe(
        "NOTES BODY\n",
      );
      expect(readFileSync(join(copyDir, "shot.png"))).toEqual(PNG);
      const text = JSON.stringify(blocksOf(conv.sends[0]));
      expect(text).toContain(join(copyDir, "notes.md"));
      expect(text).toContain(join(copyDir, "shot.png"));
      expect(text).not.toContain(FILES_DIR);
      session.close();
    }
  });

  it("never writes through a symlinked attachments directory", async () => {
    fixtures();
    const cwd = folder();
    const outside = folder();
    symlinkSync(outside, join(cwd, "attachments"));
    const { session, conv } = sessionAt("folder", cwd);
    await session
      .send("see", [att("notes.md", "text/markdown")])
      .catch(() => {});
    expect(readdirSync(outside)).toEqual([]);
    const text = JSON.stringify(conv.sends.map(blocksOf));
    expect(text).not.toContain(join(cwd, "attachments", "notes.md"));
    expect(text).not.toContain(FILES_DIR);
    session.close();
  });
});

// The PreToolUse hooks of a session below Standard, as Claude runs them: every
// hook whose matcher takes the tool, and a deny from any of them wins. The
// hook is the second layer under the `tools` list, so it must hold alone.
describe("createClaudeBackend - the hooks of a session below Standard", () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  // folder/: the agent's folder, with a file, a sub folder, a link to a
  // folder outside and a link to a file outside. outside/: a secret.
  function layout() {
    const root = mkdtempSync(join(tmpdir(), "access-hooks-"));
    dirs.push(root);
    const folder = join(root, "folder");
    const outside = join(root, "outside");
    mkdirSync(join(folder, "sub"), { recursive: true });
    mkdirSync(outside);
    writeFileSync(join(folder, "notes.md"), "notes\n");
    writeFileSync(join(outside, "secret.txt"), "secret\n");
    symlinkSync(outside, join(folder, "linked-dir"));
    symlinkSync(join(outside, "secret.txt"), join(folder, "linked-file"));
    return { folder, outside };
  }

  async function decide(
    access: "chat" | "office" | "folder" | "web",
    folder: string,
    toolName: string,
    toolInput: Record<string, unknown>,
  ): Promise<"allow" | "deny"> {
    const fake = new FakeSdkClient();
    createClaudeBackend(fake).createSession({
      agentId: "access-hooks-agent",
      cwd: folder,
      systemPrompt: "prompt",
      modelFamily: "haiku",
      effort: "high",
      permissionMode: "bypassPermissions",
      access,
      mcpServers: [],
    });
    const matchers = fake.createCalls[0].opts.hooks?.PreToolUse ?? [];
    const taking = matchers.filter(
      (m) =>
        m.matcher === undefined ||
        new RegExp(`^(?:${m.matcher})$`).test(toolName),
    );
    let decision: "allow" | "deny" = "allow";
    for (const matcher of taking) {
      for (const hook of matcher.hooks) {
        const output = await hook(
          {
            hook_event_name: "PreToolUse",
            tool_name: toolName,
            tool_input: toolInput,
            cwd: folder,
          } as Parameters<typeof hook>[0],
          undefined,
          { signal: new AbortController().signal },
        );
        if (
          (output as { hookSpecificOutput?: { permissionDecision?: string } })
            .hookSpecificOutput?.permissionDecision === "deny"
        )
          decision = "deny";
      }
    }
    return decision;
  }

  it("keeps reads and writes inside the folder at folder and web", async () => {
    const { folder, outside } = layout();
    const cases: Array<
      [string, string, Record<string, unknown>, "allow" | "deny"]
    > = [
      [
        "read a file inside",
        "Read",
        { file_path: join(folder, "notes.md") },
        "allow",
      ],
      ["read by a relative path", "Read", { file_path: "notes.md" }, "allow"],
      [
        "read a file outside",
        "Read",
        { file_path: join(outside, "secret.txt") },
        "deny",
      ],
      [
        "read up and out",
        "Read",
        { file_path: join(folder, "..", "outside", "secret.txt") },
        "deny",
      ],
      [
        "read through a linked file",
        "Read",
        { file_path: join(folder, "linked-file") },
        "deny",
      ],
      [
        "read through a linked folder",
        "Read",
        { file_path: join(folder, "linked-dir", "secret.txt") },
        "deny",
      ],
      ["grep the folder", "Grep", { pattern: "x" }, "allow"],
      ["grep outside", "Grep", { pattern: "x", path: outside }, "deny"],
      [
        "grep a linked folder",
        "Grep",
        { pattern: "x", path: join(folder, "linked-dir") },
        "deny",
      ],
      ["glob the folder", "Glob", { pattern: "**/*.md" }, "allow"],
      ["glob outside by path", "Glob", { pattern: "*", path: outside }, "deny"],
      ["glob up and out", "Glob", { pattern: "../outside/*" }, "deny"],
      [
        "glob an absolute pattern outside",
        "Glob",
        { pattern: `${outside}/*` },
        "deny",
      ],
      [
        "glob up and out through a brace",
        "Glob",
        { pattern: "{..,sub}/outside/*" },
        "deny",
      ],
      [
        "glob an absolute brace",
        "Glob",
        { pattern: `{${outside},sub}/*` },
        "deny",
      ],
      [
        "glob an absolute second alternative",
        "Glob",
        { pattern: `{sub,${outside}}/*` },
        "deny",
      ],
      [
        "glob a brace inside the folder",
        "Glob",
        { pattern: "{sub,docs}/*.md" },
        "allow",
      ],
      // The tools expand a leading ~ to the home folder.
      ["read under home", "Read", { file_path: "~/secret.txt" }, "deny"],
      ["grep home", "Grep", { pattern: "x", path: "~" }, "deny"],
      ["glob home by pattern", "Glob", { pattern: "~/*" }, "deny"],
      ["glob home in a brace", "Glob", { pattern: "{~,sub}/*" }, "deny"],
      [
        "write under home",
        "Write",
        { file_path: "~/x.md", content: "x" },
        "deny",
      ],
      [
        "write a new file inside",
        "Write",
        { file_path: join(folder, "sub", "new.md"), content: "x" },
        "allow",
      ],
      [
        "edit a file inside",
        "Edit",
        {
          file_path: join(folder, "notes.md"),
          old_string: "notes",
          new_string: "n",
        },
        "allow",
      ],
      [
        "write outside",
        "Write",
        { file_path: join(outside, "x.md"), content: "x" },
        "deny",
      ],
      [
        "write up and out",
        "Write",
        { file_path: "../outside/x.md", content: "x" },
        "deny",
      ],
      [
        "write through a linked folder",
        "Write",
        { file_path: join(folder, "linked-dir", "x.md"), content: "x" },
        "deny",
      ],
      [
        "write onto a linked file",
        "Write",
        { file_path: join(folder, "linked-file"), content: "x" },
        "deny",
      ],
      [
        "edit through a linked file",
        "Edit",
        {
          file_path: join(folder, "linked-file"),
          old_string: "s",
          new_string: "t",
        },
        "deny",
      ],
    ];
    for (const name of [
      ".claude/settings.json",
      "sub/.claude/settings.local.json",
      ".codex/config.toml",
      ".opencode/x.json",
      "sub/.git/config",
      ".vscode/settings.json",
      ".mcp.json",
      "sub/opencode.json",
      "CLAUDE.md",
      "sub/CLAUDE.local.md",
      "AGENTS.md",
      "sub/.envrc",
    ])
      cases.push([
        `write ${name}`,
        "Write",
        { file_path: join(folder, name), content: "x" },
        "deny",
      ]);
    for (const access of ["folder", "web"] as const) {
      for (const [label, tool, input, expected] of cases) {
        expect({
          access,
          label,
          decision: await decide(access, folder, tool, input),
        }).toEqual({
          access,
          label,
          decision: expected,
        });
      }
    }
  });

  it("denies every file read and write at chat and office", async () => {
    const { folder } = layout();
    for (const access of ["chat", "office"] as const) {
      for (const [tool, input] of [
        ["Read", { file_path: join(folder, "notes.md") }],
        ["Grep", { pattern: "x" }],
        ["Glob", { pattern: "*" }],
        ["Write", { file_path: join(folder, "new.md"), content: "x" }],
        [
          "Edit",
          {
            file_path: join(folder, "notes.md"),
            old_string: "n",
            new_string: "m",
          },
        ],
      ] as const) {
        expect({
          access,
          tool,
          decision: await decide(access, folder, tool, input),
        }).toEqual({
          access,
          tool,
          decision: "deny",
        });
      }
    }
  });

  it("denies every tool off the stop's list, and only web has the web tools", async () => {
    const { folder } = layout();
    const offEverywhere = [
      ["Bash", { command: "ls" }],
      ["TodoWrite", { todos: [] }],
      [
        "Task",
        { prompt: "x", description: "x", subagent_type: "general-purpose" },
      ],
      ["Agent", { prompt: "x", description: "x" }],
      [
        "NotebookEdit",
        { notebook_path: join(folder, "n.ipynb"), new_source: "x" },
      ],
      ["NotebookRead", { notebook_path: join(folder, "n.ipynb") }],
      ["KillShell", { shell_id: "1" }],
      ["Skill", { skill: "x" }],
      ["mcp__other__send", {}],
      ["mcp__isomux-office__x", {}],
    ] as const;
    for (const access of ["chat", "office", "folder", "web"] as const) {
      for (const [tool, input] of offEverywhere) {
        expect({
          access,
          tool,
          decision: await decide(access, folder, tool, input),
        }).toEqual({
          access,
          tool,
          decision: "deny",
        });
      }
      for (const tool of ["WebFetch", "WebSearch"]) {
        const input =
          tool === "WebFetch"
            ? { url: "https://example.com", prompt: "x" }
            : { query: "x" };
        expect({
          access,
          tool,
          decision: await decide(access, folder, tool, input),
        }).toEqual({
          access,
          tool,
          decision: access === "web" ? "allow" : "deny",
        });
      }
      // The office tools are on every stop that has the office server.
      expect(await decide(access, folder, "mcp__isomux__list_tasks", {})).toBe(
        access === "chat" ? "deny" : "allow",
      );
    }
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
