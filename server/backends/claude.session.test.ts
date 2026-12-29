// The running ClaudeSession: its stream, send, approvals, close, abort and plan
// mode. Shared helpers: ../test-support/claude-session-fixture.ts.

import { afterAll, describe, expect, it, spyOn } from "bun:test";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { STATE_ROOT } from "../config.ts";
import { expectRejection } from "../test-support/expect-rejection.ts";
import type {
  SDKUserMessage,
  CanUseTool,
  PermissionResult,
  PermissionUpdate,
} from "@anthropic-ai/claude-agent-sdk";
import {
  ClaudeSession,
  createClaudeBackend,
  type SdkConversation,
} from "./claude";
import type { CommandRow, SessionPluginReload } from "./types";
import { removeStateDir } from "../test-support/temp-state.ts";
import { FakeSdkClient } from "../test-support/fake-sdk-client.ts";
import {
  minimalSdkOpts,
  makeSession,
  nextEvent,
  fakeCallOpts,
} from "../test-support/claude-session-fixture.ts";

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

// ---------------------------------------------------------------------------
// ClaudeSession - send
// ---------------------------------------------------------------------------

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

  // Task 48109646. MUTANT: the uuid returned for a message nobody pushed.
  it("names no input when the conversation closed before the push", async () => {
    const fake = new FakeSdkClient();
    const { session, conv } = makeSession(fake);
    conv.send = async () => false;
    expect(await session.send("late")).toEqual({ taken: false });
  });

  // Task 41084243: the CLI exits while the send waits for the MCP servers, and
  // the message then goes into the input of a dead process. The office asks
  // the conversation about the id. MUTANTS: the end not read (the send reads
  // as taken); the answer without the id.
  it("says a message was not taken when the CLI ended while the send waited, and still names it", async () => {
    const fake = new FakeSdkClient();
    const { session, conv } = makeSession(fake);
    const wait = Promise.withResolvers<void>();
    const push = conv.send.bind(conv);
    conv.send = async (msg) => {
      await wait.promise;
      return push(msg);
    };
    const sent = session.send("hello");
    conv.finish();
    const events = session.stream()[Symbol.asyncIterator]();
    expect((await events.next()).done).toBe(true);
    wait.resolve();
    const receipt = await sent;
    const { uuid } = conv.sends[0] as SDKUserMessage;
    expect(typeof uuid).toBe("string");
    expect(receipt).toEqual({ taken: false, inputId: uuid });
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
