// The Claude backend with no running session: stored transcripts, the model list
// and one-shot prompts.

import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { claudeProjectDir } from "../cwd-utils.ts";
import { expectRejection } from "../test-support/expect-rejection.ts";
import type { SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import { createClaudeBackend, oneShotQueryOptions } from "./claude";
import { FAMILY_TO_MODEL } from "../../shared/types.ts";
import { FakeSdkClient } from "../test-support/fake-sdk-client.ts";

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
