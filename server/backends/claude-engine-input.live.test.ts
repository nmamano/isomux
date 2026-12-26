// Whose turn a result of the Claude CLI ends, live tier (ISOMUX_TEST_LIVE=1),
// task ed291ac9. The CLI works on inputs of its own (a notice that background
// work ended). The office must not take the end of such a turn for the answer
// to a message it sent (turn_completed.engineInput). translate.ts reads that
// from two result fields that an SDK upgrade can change; claude.test.ts pins
// the reading, this checks the real CLI:
//   - a resume after a cut turn with background work: the CLI ends the cut
//     turn first, with no model call, then answers the message;
//   - a message sent while the CLI runs a turn of its own: that turn's end is
//     the CLI's, and the message gets a turn after it;
//   - a message the CLI takes into its own turn between two tool calls: that
//     one end is the message's, and no other follows.
//
// No model is called: the API base URL is a local server that scripts each
// reply. The session runs in a temporary home with a fake key.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createClaudeBackend, realV1SdkClient } from "./claude.ts";
import type { NormalizedEvent } from "./types.ts";
import { LIVE } from "../test-support/live-gate.ts";

type Block =
  | { type: "text"; text: string }
  | { type: "tool_use"; name: string; input: Record<string, unknown> };
interface Reply {
  block: Block;
  delayMs?: number;
}

let root: string;
let server: ReturnType<typeof Bun.serve> | undefined;
// How the API answers a turn's request, by the newest message in it (a
// message of the member or a tool result, or the CLI's notice).
let script: (newest: string) => Reply;
let ids = 0;

function stream(block: Block): Response {
  const id = ++ids;
  const start =
    block.type === "text"
      ? { type: "text", text: "" }
      : { type: "tool_use", id: `toolu_${id}`, name: block.name, input: {} };
  const delta =
    block.type === "text"
      ? { type: "text_delta", text: block.text }
      : { type: "input_json_delta", partial_json: JSON.stringify(block.input) };
  const events = [
    {
      type: "message_start",
      message: {
        id: `msg_${id}`,
        type: "message",
        role: "assistant",
        model: "claude-haiku-4-5",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1000, output_tokens: 1 },
      },
    },
    { type: "content_block_start", index: 0, content_block: start },
    { type: "content_block_delta", index: 0, delta },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: {
        stop_reason: block.type === "text" ? "end_turn" : "tool_use",
        stop_sequence: null,
      },
      usage: { output_tokens: 10 },
    },
    { type: "message_stop" },
  ];
  return new Response(
    events
      .map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

beforeAll(() => {
  if (!LIVE) return;
  root = mkdtempSync(join(tmpdir(), "claude-engine-input-live-"));
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 120,
    async fetch(req) {
      const body = (await req.json().catch(() => ({}))) as {
        tools?: unknown[];
        messages?: { role?: string }[];
      };
      // Not a turn of the agent: the CLI's own title request.
      if (!body.tools?.length) return stream({ type: "text", text: "title" });
      const newest = body.messages?.filter((m) => m.role !== "system").at(-1);
      const reply = script(JSON.stringify(newest ?? ""));
      if (reply.delayMs) await Bun.sleep(reply.delayMs);
      return stream(reply.block);
    },
  });
});

afterAll(() => {
  server?.stop(true);
  if (root) rmSync(root, { recursive: true, force: true });
});

const NOTICE = "<task-notification>";
const text = (t: string): Block => ({ type: "text", text: t });
const bash = (command: string, background = false): Block => ({
  type: "tool_use",
  name: "Bash",
  input: {
    command,
    description: "scripted",
    ...(background ? { run_in_background: true } : {}),
  },
});

// One CLI process on the conversation in `home`.
function open(home: string, resume?: string) {
  const cwd = join(home, "folder");
  mkdirSync(join(home, ".claude"), { recursive: true });
  mkdirSync(cwd, { recursive: true });
  const backend = createClaudeBackend(realV1SdkClient);
  const opts = {
    agentId: "engine-input-live",
    cwd,
    systemPrompt: "Reply OK.",
    modelFamily: "haiku",
    effort: "low",
    permissionMode: "bypassPermissions",
    env: {
      PATH: process.env.PATH,
      HOME: home,
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      ANTHROPIC_API_KEY: "sk-ant-api03-FAKEFAKEFAKEFAKE-engine-input-live",
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${server!.port}`,
      DISABLE_TELEMETRY: "1",
      DISABLE_AUTOUPDATER: "1",
    },
  } as Parameters<typeof backend.createSession>[0];
  const session = resume
    ? backend.resumeSession(resume, opts)
    : backend.createSession(opts);
  const events: NormalizedEvent[] = [];
  const done = (async () => {
    try {
      for await (const ev of session.stream()) events.push(ev);
    } catch {}
  })();
  return {
    session,
    events,
    async until(pred: () => boolean, label: string) {
      const deadline = Date.now() + 30_000;
      while (!pred()) {
        if (Date.now() > deadline)
          throw new Error(
            `timed out: ${label}; events: ${JSON.stringify(events).slice(0, 3000)}`,
          );
        await Bun.sleep(10);
      }
    },
    async close() {
      session.close();
      await done;
    },
  };
}
type Open = ReturnType<typeof open>;

// The turn ends and the replies, in order: "cli" is an end of the CLI's own
// input, "ours" one that answers a send.
const story = (events: NormalizedEvent[]) =>
  events.flatMap((ev) =>
    ev.kind === "assistant_text"
      ? [ev.text]
      : ev.kind === "turn_completed"
        ? [
            ev.status !== "completed"
              ? ev.status
              : ev.engineInput
                ? "cli"
                : "ours",
          ]
        : [],
  );
const calls = (o: Open, command: string) =>
  o.events.filter(
    (ev) =>
      ev.kind === "tool_call" && JSON.stringify(ev.input).includes(command),
  ).length;
const ends = (o: Open) =>
  o.events.filter((ev) => ev.kind === "turn_completed").length;

describe.skipIf(!LIVE)("whose turn a Claude CLI result ends, live", () => {
  test("a resume after a cut turn with background work: the CLI's end comes first, then the reply's", async () => {
    const home = join(root, "cut");
    // Two calls: work in the background, then one in the foreground that the
    // close cuts.
    script = (newest) =>
      newest.includes("hello one")
        ? { block: text("REPLY-OK") }
        : newest.includes("START-WORK")
          ? { block: bash("sleep 31", true) }
          : { block: bash("sleep 32") };
    const first = open(home);
    let sessionId: string | undefined;
    try {
      await first.session.send("START-WORK");
      await first.until(
        () => calls(first, "sleep 32") === 1,
        "the second tool call runs",
      );
      // The CLI has written the call to its transcript.
      await Bun.sleep(1000);
      for (const ev of first.events)
        if (ev.kind === "system_init" && ev.sessionId) sessionId = ev.sessionId;
      expect(story(first.events)).toEqual([]);
    } finally {
      await first.close();
    }
    expect(sessionId).toBeDefined();

    const resumed = open(home, sessionId);
    try {
      await resumed.session.send("hello one");
      await resumed.until(() => ends(resumed) === 2, "both ends");
      expect(story(resumed.events)).toEqual(["cli", "REPLY-OK", "ours"]);
    } finally {
      await resumed.close();
    }
  }, 90_000);

  test("a message sent while the CLI runs a turn of its own: that turn's end is the CLI's", async () => {
    let ownTurn = false;
    script = (newest) => {
      if (newest.includes("hello two")) return { block: text("REPLY-OK") };
      if (newest.includes(NOTICE)) {
        ownTurn = true;
        return { block: text("WORK-ENDED"), delayMs: 2000 };
      }
      return newest.includes("START-WORK")
        ? { block: bash("sleep 2", true) }
        : { block: text("STARTED") };
    };
    const o = open(join(root, "race"));
    try {
      await o.session.send("START-WORK");
      await o.until(() => ownTurn, "the CLI's own turn asks the model");
      expect(story(o.events)).toEqual(["STARTED", "ours"]);
      await o.session.send("hello two");
      await o.until(() => ends(o) === 3, "both ends");
      expect(story(o.events).slice(2)).toEqual([
        "WORK-ENDED",
        "cli",
        "REPLY-OK",
        "ours",
      ]);
    } finally {
      await o.close();
    }
  }, 90_000);

  test("a message the CLI takes into its own turn: that turn's end is the message's, and no other comes", async () => {
    script = (newest) => {
      if (newest.includes("hello two")) return { block: text("REPLY-OK") };
      if (newest.includes(NOTICE)) return { block: bash("sleep 3") };
      return newest.includes("START-WORK")
        ? { block: bash("sleep 2", true) }
        : { block: text("STARTED") };
    };
    const o = open(join(root, "fold"));
    try {
      await o.session.send("START-WORK");
      await o.until(
        () => calls(o, "sleep 3") === 1,
        "the CLI's own turn runs a tool",
      );
      await o.session.send("hello two");
      await o.until(() => ends(o) === 2, "the end");
      await Bun.sleep(1500);
      expect(story(o.events)).toEqual(["STARTED", "ours", "REPLY-OK", "ours"]);
    } finally {
      await o.close();
    }
  }, 90_000);
});
