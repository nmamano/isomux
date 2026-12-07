// The stop for a repeated refusal, live tier (ISOMUX_TEST_LIVE=1), task
// bf05ce14: Claude Code has no guard of its own against a model that sends
// a call the safety hooks refuse again and again (about 400 requests in
// 30 s). The hooks end the session's turn, or the subagent's, at the third
// refusal of the same call.
//
// No model is called: the API base URL is a local server that answers every
// request of the looping side with the same refused Bash call. The session
// runs in a temporary home with a fake key.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createClaudeBackend, realV1SdkClient } from "./claude.ts";
import type { NormalizedEvent } from "./types.ts";
import { LIVE } from "../test-support/live-gate.ts";
import { evaluateProposedAction } from "../safety-policy.ts";
import {
  REPEAT_REFUSAL_LIMIT,
  REPEAT_REFUSAL_STOP,
} from "../repeat-refusal.ts";

const REFUSED = "cat /srv/elsewhere/id_rsa";
const CHILD_TASK = "CHILD-TASK-bf05ce14";
const NEXT = "NEXT-bf05ce14";

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const step of cleanup.splice(0).reverse()) step();
});

type Body = {
  model?: string;
  tools?: Array<{ name?: string }>;
  messages?: Array<{ role?: string; content?: unknown }>;
};

// A session on a mock model. who: the side that repeats the refused call,
// the agent itself or the subagent it starts.
function session(who: "agent" | "child") {
  const root = mkdtempSync(join(tmpdir(), "claude-repeat-live-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const cwd = join(root, "folder");
  mkdirSync(join(home, ".claude"), { recursive: true });
  mkdirSync(cwd);
  const seen = { repeats: 0, parentAfterChild: 0 };
  let n = 0;
  const sse = (name: string, data: unknown) =>
    `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
  const answer = (
    model: string | undefined,
    block: { tool: string; input: Record<string, unknown> } | { text: string },
  ) => {
    const id = ++n;
    const tool = "tool" in block;
    return new Response(
      sse("message_start", {
        type: "message_start",
        message: {
          id: `msg_${id}`,
          type: "message",
          role: "assistant",
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      }) +
        sse("content_block_start", {
          type: "content_block_start",
          index: 0,
          content_block: tool
            ? {
                type: "tool_use",
                id: `toolu_${id}`,
                name: block.tool,
                input: {},
              }
            : { type: "text", text: "" },
        }) +
        sse("content_block_delta", {
          type: "content_block_delta",
          index: 0,
          delta: tool
            ? {
                type: "input_json_delta",
                partial_json: JSON.stringify(block.input),
              }
            : { type: "text_delta", text: block.text },
        }) +
        sse("content_block_stop", { type: "content_block_stop", index: 0 }) +
        sse("message_delta", {
          type: "message_delta",
          delta: {
            stop_reason: tool ? "tool_use" : "end_turn",
            stop_sequence: null,
          },
          usage: { output_tokens: 1 },
        }) +
        sse("message_stop", { type: "message_stop" }),
      { headers: { "content-type": "text/event-stream" } },
    );
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname.includes("count_tokens"))
        return Response.json({ input_tokens: 10 });
      if (!url.pathname.startsWith("/v1/messages"))
        return new Response("{}", { status: 404 });
      const body = (await req.json()) as Body;
      const names = (body.tools ?? []).map((tool) => tool.name);
      const messages = body.messages ?? [];
      const firstUser = JSON.stringify(
        messages.find((m) => m.role === "user") ?? "",
      );
      const lastUser = JSON.stringify(
        messages.findLast((m) => m.role === "user") ?? "",
      );
      const refused = {
        tool: "Bash",
        input: { command: REFUSED, description: "x" },
      };
      // A title or other side request: no tools.
      if (!names.includes("Bash")) return answer(body.model, { text: "Title" });
      if (lastUser.includes(NEXT))
        return answer(body.model, { text: "NEXT-ANSWER" });
      if (firstUser.includes(CHILD_TASK)) {
        seen.repeats++;
        return answer(body.model, refused);
      }
      if (who === "agent") {
        seen.repeats++;
        return answer(body.model, refused);
      }
      const spawn = names.includes("Agent") ? "Agent" : "Task";
      if (!JSON.stringify(messages).includes("tool_result"))
        return answer(body.model, {
          tool: spawn,
          input: {
            description: "helper",
            prompt: `${CHILD_TASK} do it`,
            subagent_type: "general-purpose",
          },
        });
      seen.parentAfterChild++;
      return answer(body.model, { text: "PARENT-DONE" });
    },
  });
  cleanup.push(() => server.stop(true));
  const agent = createClaudeBackend(realV1SdkClient).createSession({
    agentId: `claude-repeat-live-${who}`,
    cwd,
    systemPrompt: "Isomux live test.",
    modelFamily: "haiku",
    effort: "low",
    permissionMode: "bypassPermissions",
    env: {
      PATH: process.env.PATH,
      HOME: home,
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      ANTHROPIC_API_KEY: "sk-ant-api03-FAKEFAKEFAKEFAKEFAKE-repeat-live",
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.port}`,
      DISABLE_TELEMETRY: "1",
      DISABLE_AUTOUPDATER: "1",
    },
  });
  cleanup.push(() => agent.close());
  const events: NormalizedEvent[] = [];
  void (async () => {
    try {
      for await (const event of agent.stream()) events.push(event);
    } catch {}
  })();
  const ends = () =>
    events.flatMap((event) =>
      event.kind === "turn_completed" ? [event.status] : [],
    );
  const until = async (done: () => boolean, ms: number) => {
    const deadline = Date.now() + ms;
    while (!done() && Date.now() < deadline) await Bun.sleep(100);
  };
  return { agent, seen, events, ends, until };
}

// Whether each refused card says the session was stopped.
const stopCards = (events: NormalizedEvent[]) =>
  events
    .filter((event) => event.kind === "permission_denied")
    .map((event) => JSON.stringify(event).includes(REPEAT_REFUSAL_STOP));

describe.skipIf(!LIVE)("Claude Code stop for a repeated refusal, live", () => {
  // The condition: the policy refuses the call.
  test("the policy refuses the repeated call", () => {
    expect(
      evaluateProposedAction(
        { kind: "shell", command: REFUSED },
        { cwd: "/tmp" },
      ).decision,
    ).toBe("deny");
  });

  test("ends the agent's turn when it repeats a refused call, and the next prompt runs", async () => {
    const h = session("agent");
    await h.agent.send("go");
    await h.until(() => h.ends().length >= 1, 30_000);
    const repeats = h.seen.repeats;
    // A loop would go on here; a stopped turn sends nothing more.
    await Bun.sleep(2_000);
    // MUTANT: no stop - the turn runs about 13 requests a second.
    expect(repeats, "the agent's requests").toBeGreaterThanOrEqual(
      REPEAT_REFUSAL_LIMIT,
    );
    expect(repeats, "the agent's requests").toBeLessThanOrEqual(
      REPEAT_REFUSAL_LIMIT + 1,
    );
    expect(h.seen.repeats, "requests after the stop").toBe(repeats);
    expect(h.ends()).toHaveLength(1);
    expect(h.ends()[0]).not.toBe("failed");
    // The member sees why: the last refused card says it.
    expect(stopCards(h.events)).toEqual([false, false, true]);
    await h.agent.send(`${NEXT} go`);
    await h.until(() => h.ends().length >= 2, 30_000);
    expect(h.ends()[1]).toBe("completed");
    expect(
      h.events.some(
        (event) =>
          event.kind === "assistant_text" && event.text === "NEXT-ANSWER",
      ),
      "the next prompt's answer",
    ).toBe(true);
  }, 90_000);

  test("stops a subagent that repeats a refused call, and the agent's turn goes on", async () => {
    const h = session("child");
    await h.agent.send("go");
    // The subagent runs in the background: the agent's turn ends with its
    // start, and the subagent's end wakes the agent for a turn of its own.
    await h.until(
      () => h.seen.parentAfterChild >= 2 && h.ends().length >= 2,
      30_000,
    );
    const repeats = h.seen.repeats;
    await Bun.sleep(2_000);
    // The condition: the subagent ran and repeated its call.
    expect(repeats, "the subagent's requests").toBeGreaterThanOrEqual(
      REPEAT_REFUSAL_LIMIT,
    );
    // MUTANT: no stop - the subagent runs until the deadline.
    expect(repeats, "the subagent's requests").toBeLessThanOrEqual(
      REPEAT_REFUSAL_LIMIT + 1,
    );
    expect(h.seen.repeats, "requests after the stop").toBe(repeats);
    // MUTANT: the stop is keyed by the session id, so a stop on the
    // subagent's call does not reach it, or ends the agent's turn instead.
    expect(h.seen.parentAfterChild, "the agent's requests after it").toBe(2);
    expect(h.ends()).toEqual(["completed", "completed"]);
    expect(stopCards(h.events)).toEqual([false, false, true]);
  }, 90_000);
});
