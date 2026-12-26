// Codex thread items as chat events: text, tool cards, subagents and images,
// and the input items of a turn. The tests drive the real session or backend;
// the fake transport is in test-support/codex-session-fixture.ts.

import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { STATE_ROOT } from "../../config.ts";
import type { NormalizedEvent } from "../types.ts";
import {
  removeStateDir,
  resetStateRoot,
} from "../../test-support/temp-state.ts";
import type { AgentFs } from "../../agent-host.ts";
import { buildEnvForUserId } from "../../env-loader.ts";
import { createMember } from "../../users.ts";
import { isolateMember } from "../../test-support/member-host-fixture.ts";
import {
  bootstrapped,
  closeCodexSessions,
  expectKind,
  FakeCodexTransport,
  fireExecApproval,
  fireItem,
  FIXTURE_THREAD_ID,
  ignoreUnanswered,
  nextEvent,
  retryClock,
  tempDirs,
} from "../../test-support/codex-session-fixture.ts";

afterAll(closeCodexSessions);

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

  // MUTANT: a late thread/started replaces the spawn's card and prompt.
  it("a thread/started after the spawn's card keeps the card's origin", async () => {
    const { fake, it } = await bootstrapped();
    fireItem(fake, {
      type: "collabAgentToolCall",
      id: "collab-3",
      tool: "spawnAgent",
      status: "completed",
      senderThreadId: FIXTURE_THREAD_ID,
      receiverThreadIds: ["child-4"],
      prompt: "Investigate the flaky test",
      model: "gpt-5.3-codex",
      agentsStates: {},
    });
    expectKind(await nextEvent(it, "collab tool_call"), "tool_call");
    expectKind(await nextEvent(it, "collab tool_result"), "tool_result");
    fake.fireNotification("thread/started", {
      thread: {
        id: "child-4",
        parentThreadId: FIXTURE_THREAD_ID,
        agentNickname: "reviewer",
        preview: "other text",
      },
    });
    fireItem(
      fake,
      { type: "commandExecution", id: "cmd-4", command: "ls" },
      "child-4",
    );
    const call = expectKind(
      await nextEvent(it, "child tool_call"),
      "tool_call",
    );
    expect(call.subagent).toEqual({
      parentToolUseId: "collab-3",
      type: "gpt-5.3-codex",
      description: "Investigate the flaky test",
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
// file_view (imageView). Uses a temp source file (cleaned in afterAll); the
// attachment copy lands under the test's temp STATE_ROOT (preload-managed).
// ---------------------------------------------------------------------------
describe("CodexSession image view", () => {
  // Task d94ab16e: an image the agent opens for itself is a step, a call and
  // its result, like a file it reads. Only a generated image is a file_view.
  it("imageView -> a Read call and its result, which has the image or says that Isomux could not show it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "isomux-codex-img-"));
    tempDirs.push(dir);
    const imgPath = join(dir, "shot.png");
    // Minimal PNG signature bytes - enough for statSync/readFileSync to succeed.
    writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));
    const missing = join(dir, "nope.png");

    const { fake, it } = await bootstrapped();
    for (const [id, path] of [
      ["view-1", imgPath],
      ["view-2", missing],
    ]) {
      fireItem(fake, { type: "imageView", id, path });
      const call = expectKind(await nextEvent(it, `${id} call`), "tool_call");
      expect(call).toMatchObject({
        toolUseId: id,
        name: "Read",
        input: { file_path: path },
      });
      const result = expectKind(
        await nextEvent(it, `${id} result`),
        "tool_result",
      );
      expect(result.toolUseId).toBe(id);
      // The model saw the image either way.
      expect(result.isError ?? false).toBe(false);
      const names = (result.attachments ?? []).map((att) => [
        att.originalName,
        att.mediaType,
      ]);
      if (path === imgPath) {
        expect(names).toEqual([["shot.png", "image/png"]]);
      } else {
        expect(names).toHaveLength(0);
        expect(result.content).not.toBe("");
      }
    }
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
      // Registers the child whose status fires below; it shows no event.
      fireItem(fake, {
        type: "subAgentActivity",
        id: "act-1",
        agentThreadId: "child-img",
      });
      const genPath = join(dir, "generated.png");
      writeFileSync(genPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0b]));
      fireItem(fake, { type: "imageView", id: "view-1", path: imgPath });
      fireItem(fake, {
        type: "imageGeneration",
        savedPath: genPath,
        status: "completed",
      });
      fireItem(fake, { type: "agentMessage", text: "after the images" });
      // MUTANTS: the background work, the approvals or the token usage send
      // past the queue, and their events come before the images.
      fake.fireNotification("thread/status/changed", {
        threadId: "child-img",
        status: { type: "active" },
      });
      ignoreUnanswered(fireExecApproval(fake, "img-appr", "ls", null));
      const tokens = {
        totalTokens: 12,
        inputTokens: 10,
        cachedInputTokens: 0,
        outputTokens: 2,
        reasoningOutputTokens: 0,
      };
      fake.fireNotification("thread/tokenUsage/updated", {
        threadId: FIXTURE_THREAD_ID,
        turnId: "turn-1",
        tokenUsage: { total: tokens, last: tokens, modelContextWindow: 1000 },
      });
      const kinds = [
        "tool_call",
        "tool_result",
        "file_view",
        "assistant_text",
        "background_tasks",
        "approval_request",
        "model_call",
        "usage_update",
      ] as const;
      const seen: NormalizedEvent[] = [];
      while (seen.at(-1)?.kind !== "usage_update")
        seen.push(await nextEvent(it, "usage_update"));
      expect(seen.map((ev) => ev.kind)).toEqual([...kinds]);
      // Each image is on its own event: the viewed one on the step's result.
      expect(
        [seen[1], seen[2]].map((ev) =>
          (ev as { attachments?: { originalName: string }[] }).attachments?.map(
            (att) => att.originalName,
          ),
        ),
      ).toEqual([["member.png"], ["generated.png"]]);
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

// Later files in the same bun process: none of this file's members or their
// files on disk (task 3a93528c).
afterAll(() => resetStateRoot(STATE_ROOT));
