// The usage split rules (GitHub #109, task fd6aaeff): who started a turn, the
// office-call counter, and what a model call's tokens went to.
//
// Seam: the module's own API (server/usage-split.ts). The ledger write, the
// front door and the readers are tested at their boundaries:
// test-support/fork-usage.test.ts (persistence), test-support/
// usage-split-office.test.ts (office calls, turns, GET /api/usage).
// Zero LLM calls.

import { describe, expect, it } from "bun:test";
import {
  SplitTracker,
  officeCallKey,
  runOfficeCallKey,
  noteOfficeCall,
  putBackOfficeCalls,
  starterOfItems,
  takeOfficeCalls,
  type SplitDelta,
} from "./usage-split.ts";
import type { NormalizedEvent } from "./backends/types.ts";
import { rewriteOpenCodeOfficeCommands } from "./system-prompt.ts";
import { OPENCODE_TURN_HANDLE_PLACEHOLDER } from "./backends/opencode/office-proxy-shared.ts";
import type { QueuedMessage } from "../shared/types.ts";

// The office port the prompts teach (server/system-prompt.ts).
const PORT = process.env.PORT || "4000";
const SELF = "agent-self";
const OTHER = "agent-other";

let seq = 0;
function item(
  sender: QueuedMessage["sender"],
  extra: Partial<QueuedMessage> = {},
): QueuedMessage {
  return {
    id: `q${++seq}`,
    sender,
    text: "hello",
    queuedAt: 1,
    ...extra,
  };
}
const member: QueuedMessage["sender"] = { kind: "user", username: "mia" };
const agentFrom = (agentId: string): QueuedMessage["sender"] => ({
  kind: "agent",
  agentId,
  agentName: agentId,
  roomName: "Room",
});
const cron: QueuedMessage["sender"] = {
  kind: "cronjob",
  cronjobId: "c1",
  cronjobName: "Nightly",
};
const app: QueuedMessage["sender"] = { kind: "app", appName: "tracker" };
const webhook: QueuedMessage["sender"] = {
  kind: "webhook",
  webhookId: "w1",
  webhookName: "gh",
};
const messaging: QueuedMessage["sender"] = {
  kind: "messaging",
  app: "whatsapp",
  routeId: "r1",
  routeName: "Mom",
};

describe("starterOfItems", () => {
  const ONE: [string, QueuedMessage, string][] = [
    ["a member's message", item(member), "member"],
    [
      "a member's reply to an ask",
      item(member, { ask: {} as never }),
      "member",
    ],
    ["another agent's message", item(agentFrom(OTHER)), "agent"],
    [
      "a scheduled message",
      item(agentFrom(OTHER), { scheduledFor: 5 }),
      "schedule",
    ],
    [
      "a reminder the agent scheduled for itself",
      item(agentFrom(SELF), { scheduledFor: 5 }),
      "schedule",
    ],
    ["a schedule", item(cron), "schedule"],
    ["an app", item(app), "outside"],
    ["a webhook", item(webhook), "outside"],
    ["a messaging app", item(messaging), "outside"],
    [
      "the resume after a usage limit",
      item(agentFrom(SELF), { limitResume: true }),
      "office",
    ],
    [
      "the turn on the office sign-in",
      item(agentFrom(SELF), { fallbackContinue: true }),
      "office",
    ],
    [
      "the wake after a restart",
      item(agentFrom(SELF), { restartWake: true }),
      "office",
    ],
    ["a handoff brief", item(agentFrom(SELF), { handoff: true }), "office"],
    // The notice's sender is the member whose act it reports.
    ["an office notice", item(member, { notice: true }), "office"],
  ];
  for (const [name, one, starter] of ONE)
    it(`counts ${name} for ${starter}`, () => {
      expect(starterOfItems([one])).toBe(starter as never);
    });

  it("counts a batch with a member's message for the member", () => {
    expect(starterOfItems([item(agentFrom(OTHER)), item(member)])).toBe(
      "member",
    );
    expect(starterOfItems([item(webhook), item(cron), item(member)])).toBe(
      "member",
    );
  });

  it("counts any other batch for its first message's sender", () => {
    expect(starterOfItems([item(agentFrom(OTHER)), item(app)])).toBe("agent");
    expect(starterOfItems([item(webhook), item(agentFrom(OTHER))])).toBe(
      "outside",
    );
    // A notice names a member but is not a member's message.
    expect(
      starterOfItems([item(member, { notice: true }), item(agentFrom(OTHER))]),
    ).toBe("office");
  });
});

describe("office call counter", () => {
  it("keys an agent by its id and a schedule run by its job and run", () => {
    expect(officeCallKey({ scope: "agent", agentId: "a1" })).toBe("a1");
    const run = officeCallKey({
      scope: "cron-run",
      cronjobId: "job1",
      runId: "run1",
    });
    expect(run).toBe(runOfficeCallKey("job1", "run1"));
    // Two jobs can name the same run id.
    expect(run).not.toBe(runOfficeCallKey("job2", "run1"));
    expect(run).not.toBe("run1");
    expect(officeCallKey({ scope: "cron-run", cronjobId: "job1" })).toBeNull();
    expect(officeCallKey({ scope: "user" })).toBeNull();
    expect(officeCallKey({ scope: "app" })).toBeNull();
  });

  it("counts every call and the messages among them, per key, until a take", () => {
    const k = `counter-${++seq}`;
    const other = `counter-${++seq}`;
    noteOfficeCall(k, "agents.discovery");
    noteOfficeCall(k, "agents.sendMessage");
    noteOfficeCall(k, "tasks.list");
    noteOfficeCall(other, "agents.sendMessage");
    expect(takeOfficeCalls(k)).toEqual({
      officeCalls: 3,
      agentMessageCalls: 1,
    });
    expect(takeOfficeCalls(k)).toEqual({
      officeCalls: 0,
      agentMessageCalls: 0,
    });
    expect(takeOfficeCalls(other)).toEqual({
      officeCalls: 1,
      agentMessageCalls: 1,
    });
  });

  it("adds a count given back to the calls made since", () => {
    const k = `counter-${++seq}`;
    noteOfficeCall(k, "agents.sendMessage");
    const taken = takeOfficeCalls(k);
    noteOfficeCall(k, "agents.discovery");
    putBackOfficeCalls(k, taken);
    expect(takeOfficeCalls(k)).toEqual({
      officeCalls: 2,
      agentMessageCalls: 1,
    });
  });
});

// --- SplitTracker ---------------------------------------------------------

const AUTH = '-H "Authorization: Bearer $ISOMUX_AGENT_TOKEN"';
let tool = 0;
function officeCall(): Extract<NormalizedEvent, { kind: "tool_call" }> {
  return {
    kind: "tool_call",
    toolUseId: `t${++tool}`,
    name: "Bash",
    input: { command: `curl -s localhost:4000/agents ${AUTH}` },
  };
}
function messageCall(
  text = "the review is done",
): Extract<NormalizedEvent, { kind: "tool_call" }> {
  return {
    kind: "tool_call",
    toolUseId: `t${++tool}`,
    name: "Bash",
    input: {
      command: `curl -s -X POST localhost:4000/api/agents/${OTHER}/messages ${AUTH} -H "Content-Type: application/json" -d '{"text":"${text}"}'`,
    },
  };
}
function workCall(
  command = "bun test server/usage-split.test.ts",
): Extract<NormalizedEvent, { kind: "tool_call" }> {
  return {
    kind: "tool_call",
    toolUseId: `t${++tool}`,
    name: "Bash",
    input: { command },
  };
}
const result = (
  call: { toolUseId: string },
  content: string,
  subagent?: { parentToolUseId: string },
): NormalizedEvent => ({
  kind: "tool_result",
  toolUseId: call.toolUseId,
  content,
  ...(subagent ? { subagent } : {}),
});
const model = (
  inputTokens: number,
  outputTokens: number,
  callId?: string,
): NormalizedEvent => ({
  kind: "model_call",
  inputTokens,
  outputTokens,
  ...(callId ? { callId } : {}),
});
// What a block weighs in an output split: its text, or its tool input as JSON.
const weight = (ev: Extract<NormalizedEvent, { kind: "tool_call" }>) =>
  JSON.stringify(ev.input).length;

function tracker(context?: SplitDelta["context"]): SplitTracker {
  return new SplitTracker(context, { receiverId: SELF, ports: ["4000"] });
}
function play(t: SplitTracker, events: NormalizedEvent[]): SplitDelta {
  for (const ev of events) t.observe(ev);
  return t.take();
}
// A rounded token estimate: within one token of `exact`.
function near(actual: number, exact: number): void {
  expect(Math.abs(actual - exact)).toBeLessThanOrEqual(1);
}

describe("SplitTracker output", () => {
  it("counts a call whose tool calls all reach the office in full, text included", () => {
    const call = officeCall();
    const d = play(tracker(), [
      { kind: "assistant_text", text: "Let me look up the reviewer." },
      call,
      model(2_000, 300),
      result(call, "[]"),
    ]);
    expect(d.office.out).toBe(300);
    expect(d.agentMessages.out).toBe(0);
  });

  it("counts a call that only messages another agent for office and messages", () => {
    const call = messageCall();
    const d = play(tracker(), [call, model(2_000, 200), result(call, "{}")]);
    expect(d.office.out).toBe(200);
    expect(d.agentMessages.out).toBe(200);
  });

  it("counts a call with no tool call as work", () => {
    const d = play(tracker(), [
      { kind: "assistant_text", text: "Done: the tests pass." },
      model(2_000, 50),
    ]);
    expect(d.office.out).toBe(0);
    expect(d.agentMessages.out).toBe(0);
  });

  it("splits a mixed call by the size of its text and tool inputs, thinking left out", () => {
    const text = "x".repeat(100);
    const office = officeCall();
    const message = messageCall();
    const work = workCall(`grep -rn "accumulate" server ${"y".repeat(300)}`);
    const d = play(tracker(), [
      // Thinking may be streamed, summarized or empty: it never weighs.
      { kind: "thinking", text: "z".repeat(50_000) },
      { kind: "assistant_text", text },
      office,
      message,
      work,
      model(2_000, 1_000),
    ]);
    const all = text.length + weight(office) + weight(message) + weight(work);
    near(d.office.out, (1_000 * (weight(office) + weight(message))) / all);
    near(d.agentMessages.out, (1_000 * weight(message)) / all);
  });

  it("takes one model call sent as several messages once, at its last report", () => {
    const office = officeCall();
    const work = workCall("ls -la /tmp/build-output-folder");
    const d = play(tracker(), [
      office,
      model(2_000, 3, "msg_1"),
      work,
      model(2_000, 400, "msg_1"),
      result(office, "[]"),
      result(work, "ok"),
      { kind: "assistant_text", text: "Both done." },
      model(2_100, 10, "msg_2"),
    ]);
    // msg_1 is one call with an office and a work tool call; msg_2 has none.
    near(
      d.office.out,
      (400 * weight(office)) / (weight(office) + weight(work)),
    );
  });

  it("leaves a subagent's office calls out of the agent's own calls", () => {
    const task: Extract<NormalizedEvent, { kind: "tool_call" }> = {
      kind: "tool_call",
      toolUseId: `t${++tool}`,
      name: "Agent",
      input: { prompt: "find the reviewer" },
    };
    const sub = {
      ...officeCall(),
      subagent: { parentToolUseId: task.toolUseId },
    };
    const d = play(tracker(), [
      task,
      sub,
      result(sub, "r".repeat(40_000), { parentToolUseId: task.toolUseId }),
      model(2_000, 100),
      result(task, "found it"),
      model(1_000_000, 10),
    ]);
    expect(d.office.out).toBe(0);
    expect(d.office.in).toBe(0);
  });
});

describe("SplitTracker input (estimate)", () => {
  it("counts the office text in context at a quarter token per character, per call, at most the call's input", () => {
    const t = tracker();
    const call = officeCall();
    const reply = "r".repeat(40_000);
    // The reply is in the context of the second call, not the first.
    const first = play(t, [
      call,
      model(5_000, 10),
      result(call, reply),
      model(1_000_000, 10),
    ]);
    expect(first.office.in).toBeGreaterThanOrEqual(10_000);
    expect(first.office.in).toBeLessThanOrEqual(10_060);
    expect(first.agentMessages.in).toBe(0);

    // The same context, read again by one more call: counted again.
    const again = play(t, [model(1_000_000, 10)]);
    expect(again.office.in).toBeGreaterThanOrEqual(10_000);
    expect(again.office.in).toBeLessThanOrEqual(10_060);

    // A call's estimate never passes its own input.
    expect(play(t, [model(100, 10)]).office.in).toBe(100);

    // A compaction drops the office text from the context.
    expect(
      play(t, [{ kind: "compacted" }, model(1_000_000, 10)]).office.in,
    ).toBe(0);
  });

  it("counts messages from other agents and message calls as messages, a part of office", () => {
    const t = tracker();
    t.noteIncoming(item(agentFrom(OTHER), { text: "m".repeat(8_000) }));
    const first = play(t, [model(1_000_000, 10)]);
    expect(first.agentMessages.in).toBeGreaterThanOrEqual(2_000);
    expect(first.agentMessages.in).toBeLessThanOrEqual(2_100);
    expect(first.office.in).toBeGreaterThanOrEqual(first.agentMessages.in);

    // Not messages between agents: the agent's own reminder and turns, a
    // handoff brief, a member, an office notice, a schedule, an app.
    for (const quiet of [
      item(agentFrom(SELF), { text: "s".repeat(8_000), scheduledFor: 5 }),
      item(agentFrom(SELF), { text: "s".repeat(8_000), limitResume: true }),
      item(agentFrom(SELF), { text: "s".repeat(8_000), restartWake: true }),
      item(agentFrom(OTHER), { text: "s".repeat(8_000), handoff: true }),
      item(member, { text: "s".repeat(8_000) }),
      item(member, { text: "s".repeat(8_000), notice: true }),
      item(cron, { text: "s".repeat(8_000) }),
      item(app, { text: "s".repeat(8_000) }),
    ])
      t.noteIncoming(quiet);
    const second = play(t, [model(1_000_000, 10)]);
    expect(second.agentMessages.in).toBe(first.agentMessages.in);

    // Another agent's scheduled message is a message between agents.
    t.noteIncoming(
      item(agentFrom(OTHER), { text: "m".repeat(8_000), scheduledFor: 5 }),
    );
    const third = play(t, [model(1_000_000, 10)]);
    expect(third.agentMessages.in).toBeGreaterThanOrEqual(
      first.agentMessages.in + 2_000,
    );

    // A message call and its reply are message text.
    const call = messageCall("q".repeat(4_000));
    const fourth = play(t, [
      call,
      model(5_000, 10),
      result(call, "{}"),
      model(1_000_000, 10),
    ]);
    expect(fourth.agentMessages.in).toBeGreaterThanOrEqual(
      third.agentMessages.in + 1_000,
    );
    expect(fourth.office.in).toBeGreaterThanOrEqual(fourth.agentMessages.in);
  });

  it("carries the context in each delta, so a new tracker counts on from it", () => {
    const t = tracker();
    const call = officeCall();
    t.noteIncoming(item(agentFrom(OTHER), { text: "m".repeat(4_000) }));
    const d = play(t, [
      call,
      model(5_000, 10),
      result(call, "r".repeat(20_000)),
    ]);
    expect(d.context.officeChars).toBeGreaterThanOrEqual(24_000);
    expect(d.context.messageChars).toBeGreaterThanOrEqual(4_000);

    // After a restart the tracker starts from the stored context.
    const next = play(tracker(d.context), [model(1_000_000, 10)]);
    const same = play(t, [model(1_000_000, 10)]);
    expect(next.office.in).toBe(same.office.in);
    expect(next.agentMessages.in).toBe(same.agentMessages.in);
    expect(next.office.in).toBeGreaterThanOrEqual(6_000);
  });
});

describe("SplitTracker take and put back", () => {
  it("starts a new delta at each take, and adds a delta given back", () => {
    const t = tracker();
    const call = officeCall();
    const d = play(t, [
      call,
      model(2_000, 300),
      result(call, "r".repeat(4_000)),
    ]);
    expect(d.office.out).toBe(300);
    const empty = t.take();
    expect(empty.office).toEqual({ in: 0, out: 0 });
    expect(empty.agentMessages).toEqual({ in: 0, out: 0 });
    // The context is the conversation's, not the delta's: a take keeps it.
    expect(empty.context).toEqual(d.context);

    t.putBack(d);
    const second = messageCall();
    t.observe(second);
    t.observe(model(2_000, 50));
    const back = t.take();
    expect(back.office.out).toBe(350);
    expect(back.agentMessages.out).toBe(50);
    expect(back.office.in).toBeGreaterThanOrEqual(d.office.in + 1_000);
  });
});

// Changes the build checks brought (task fd6aaeff hand-off, A-D).
describe("SplitTracker per engine", () => {
  it("gives the calls an engine reports no output for (Claude) a part of the turn's output, by visible size", () => {
    const message = messageCall();
    const office = officeCall();
    const work = workCall("ls -la /tmp/build-output-folder");
    const text = "x".repeat(50);
    const call = (callId: string): NormalizedEvent => ({
      kind: "model_call",
      callId,
      inputTokens: 2_000,
    });
    const d = play(tracker(), [
      message,
      call("m0"),
      result(message, "{}"),
      office,
      call("m1"),
      result(office, "[]"),
      work,
      call("m2"),
      result(work, "ok"),
      { kind: "assistant_text", text },
      call("m3"),
      {
        kind: "turn_completed",
        status: "completed",
        usage: {
          inputTokens: 10,
          outputTokens: 900,
          cacheReadInputTokens: 7_990,
          cacheCreationInputTokens: 0,
        },
      },
    ]);
    const all = weight(message) + weight(office) + weight(work) + text.length;
    near(d.office.out, (900 * (weight(message) + weight(office))) / all);
    near(d.agentMessages.out, (900 * weight(message)) / all);
  });

  it("leaves a reply that came before its own call's report (Codex) out of that call's input", () => {
    const t = tracker();
    const call = officeCall();
    const reply = "r".repeat(40_000);
    // Codex reports a call after its tools ran.
    const own = play(t, [call, result(call, reply), model(1_000_000, 50)]);
    expect(own.office.out).toBe(50);
    expect(own.office.in).toBeLessThan(100);
    const next = play(t, [model(1_000_000, 10)]);
    expect(next.office.in).toBeGreaterThanOrEqual(10_000);
  });

  it("reads an OpenCode agent's office call through the authority socket, and no other socket or host", () => {
    const shell = (command: string): NormalizedEvent => ({
      kind: "tool_call",
      toolUseId: `t${++tool}`,
      name: "shell",
      input: { command },
    });
    // The command as the OpenCode prompt teaches it, with a turn handle.
    const taught = (command: string) =>
      rewriteOpenCodeOfficeCommands(command).replace(
        OPENCODE_TURN_HANDLE_PLACEHOLDER,
        "h-123",
      );
    const list = taught(`curl -s localhost:${PORT}/agents ${AUTH}`);
    const send = taught(
      `curl -s -X POST localhost:${PORT}/api/agents/${OTHER}/messages ${AUTH} -H "Content-Type: application/json" -d '{"text":"hi"}'`,
    );
    expect(list).toContain("--unix-socket");
    const office = play(tracker(), [shell(list), model(2_000, 100)]);
    expect(office.office.out).toBe(100);
    expect(office.agentMessages.out).toBe(0);
    const message = play(tracker(), [shell(send), model(2_000, 100)]);
    expect(message.agentMessages.out).toBe(100);

    // Another socket, or the office's name without the socket, is not the
    // office.
    for (const other of [
      list.replace("/authority/authority.sock", "/other/authority.sock"),
      list.replace(/--unix-socket \S+ /, ""),
    ]) {
      expect(other).not.toBe(list);
      expect(
        play(tracker(), [shell(other), model(2_000, 100)]).office.out,
      ).toBe(0);
    }
  });

  it("counts the office's MCP tools as office calls, send_message as a message, and not the files server", () => {
    const mcp = (name: string): NormalizedEvent => ({
      kind: "tool_call",
      toolUseId: `t${++tool}`,
      name,
      input: { agentId: OTHER, text: "hi" },
    });
    const out = (name: string) =>
      play(tracker(), [mcp(name), model(2_000, 100)]);
    expect(out("mcp__isomux__list_tasks").office.out).toBe(100);
    expect(out("mcp__isomux__list_tasks").agentMessages.out).toBe(0);
    expect(out("mcp__isomux__send_message").agentMessages.out).toBe(100);
    expect(out("isomux_list_tasks").office.out).toBe(100);
    expect(out("isomux_send_message").agentMessages.out).toBe(100);
    expect(out("isomux_files_read").office.out).toBe(0);
  });
});
