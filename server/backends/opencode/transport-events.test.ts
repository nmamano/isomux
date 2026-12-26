// How the transport reads a turn (2.1.4 wire contract, task e47be82a): the
// recorded /api/event frames of fixtures/v2 as normalized events, and the end of
// the turn.

import { afterEach, describe, expect, it } from "bun:test";
import {
  fixtureSession,
  fixtureTurn,
  fixtureTurns,
  loadFixture,
  type Frame,
} from "./fake-opencode-v2.ts";
import type { NormalizedEvent } from "../types.ts";
import { providerRefusal } from "../provider-text.ts";
import type { LogText } from "../../../shared/i18n/log-message.ts";
import {
  chunked,
  editedTurn,
  terminalIndex,
  withEmptyReasoning,
} from "../../test-support/opencode-turn-edits.ts";
import {
  setup,
  textOf,
  until,
  toolCalls,
  toolResults,
  kinds,
  approvals,
  english,
  closeTransports,
} from "./transport-fixture.ts";

afterEach(closeTransports);

// The turn's streamed parts, in the order they reached the chat.
const parts = (events: NormalizedEvent[]) =>
  events.filter((e) => e.kind === "thinking" || e.kind === "assistant_text");

describe("OpenCode 2 turn end (T1)", () => {
  it("ends the turn at its own terminal frame, not at a late one of the previous busy period", async () => {
    const h = setup({
      fake: {
        turns: [
          editedTurn("text-reasoning", (frames) => [
            // The interrupt of the previous busy period, late.
            {
              type: "session.execution.interrupted",
              created: frames[0].created! - 1,
              data: {
                sessionID: frames[0].data.sessionID,
                reason: "user",
              },
            },
            ...frames,
          ]),
        ],
      },
    });
    const { events, end } = await h.turn();
    // MUTANT: the first terminal frame of the session ends the turn.
    expect(end?.status).toBe("completed");
    expect(textOf(events)).toBe("ANSWER:EV text streaming check");
    expect(h.completions()).toHaveLength(1);
  });

  it("ends the turn when every frame, its end included, comes before the prompt answer", async () => {
    const recorded = fixtureTurn("text-reasoning");
    const h = setup({
      fake: {
        turns: [{ ...recorded, beforeAnswer: recorded.frames.length - 1 }],
      },
    });
    const events: NormalizedEvent[] = [];
    let answered = false;
    let textBeforeAnswer = false;
    await h.transport.send([{ type: "text", text: "go" }], (event) => {
      events.push(event);
      if (event.kind === "assistant_text" && !answered) textBeforeAnswer = true;
    });
    answered = true;
    const ended = () => events.filter((e) => e.kind === "turn_completed");
    await until(() => ended().length > 0);
    // The condition this case is about: the stream handled the turn's frames
    // while the prompt answer was still out.
    expect(textBeforeAnswer, "frames handled before the prompt answer").toBe(
      true,
    );
    // MUTANT: frames that come before the input id is known are dropped, and
    // the turn never ends.
    expect(ended()).toMatchObject([{ status: "completed" }]);
    expect(textOf(events)).toBe("ANSWER:EV text streaming check");
  });

  it("does not take session.idle or session.status as the end", async () => {
    const h = setup({
      fake: {
        turns: [
          editedTurn("text-reasoning", (frames) => {
            const delivered = frames.findIndex(
              (f) => f.type === "session.inbox.delivered",
            );
            const sessionID = frames[0].data.sessionID;
            return [
              ...frames.slice(0, delivered + 1),
              { type: "session.idle", data: { sessionID } },
              {
                type: "session.status",
                data: { sessionID, status: { type: "idle" } },
              },
              ...frames.slice(delivered + 1),
            ];
          }),
        ],
      },
    });
    const { events, end } = await h.turn();
    // MUTANT: an idle frame ends the turn before its answer.
    expect(textOf(events)).toBe("ANSWER:EV text streaming check");
    expect(end?.status).toBe("completed");
  });
});

describe("OpenCode 2 event translation", () => {
  // Task 3cb130ad: 2.1.4 sends a delta every few tokens (one GLM turn of
  // 2026-10-25 had 343 reasoning deltas), and each one was a chat row.
  it("shows each part once and whole, however many deltas stream it, with the reasoning's duration", async () => {
    const frames = withEmptyReasoning(
      chunked(fixtureTurn("text-reasoning").frames),
    );
    expect(
      frames.filter((f) => f.type === "session.text.delta").length,
      "the answer streams in many deltas",
    ).toBeGreaterThan(5);
    expect(
      frames.filter((f) => f.type === "session.reasoning.delta").length,
      "the reasoning streams in many deltas",
    ).toBeGreaterThan(2);
    const h = setup({
      fake: { turns: [{ ...fixtureTurn("text-reasoning"), frames }] },
    });
    const { events } = await h.turn();
    // MUTANT: a delta is an entry. MUTANT: an empty reasoning part is a
    // "Thinking" row with a timer.
    // reasoning.started at ...539, reasoning.ended at ...564.
    expect(parts(events)).toEqual([
      { kind: "thinking", text: "gate-reasoning", durationMs: 25 },
      { kind: "assistant_text", text: "ANSWER:EV text streaming check" },
    ]);
  });

  it("takes the whole part from the ended frame when the deltas missed some of it", async () => {
    const h = setup({
      fake: {
        turns: [
          editedTurn("text-reasoning", (frames) =>
            frames.flatMap((frame) =>
              frame.type === "session.text.delta"
                ? [{ ...frame, data: { ...frame.data, delta: "ANSWER:" } }]
                : frame.type === "session.reasoning.delta"
                  ? []
                  : [frame],
            ),
          ),
        ],
      },
    });
    const { events } = await h.turn();
    // MUTANT: the ended frame's text is dropped, sent whole a second time, or
    // sent as its own entry after the deltas' one.
    expect(parts(events)).toEqual([
      { kind: "thinking", text: "gate-reasoning", durationMs: 25 },
      { kind: "assistant_text", text: "ANSWER:EV text streaming check" },
    ]);
  });

  // A stop, or a failure, before the part's ended frame keeps what the model
  // wrote, as one entry before the turn's end.
  for (const [where, cut, open] of [
    [
      "its reasoning",
      (frames: Frame[]) =>
        frames.findIndex((f) => f.type === "session.reasoning.delta") + 2,
      [{ kind: "thinking", text: "gate-r" }],
    ],
    [
      "its answer",
      (frames: Frame[]) =>
        frames.findIndex((f) => f.type === "session.text.delta") + 4,
      [
        { kind: "thinking", text: "gate-reasoning", durationMs: 25 },
        { kind: "assistant_text", text: "ANSWER:EV te" },
      ],
    ],
  ] as const)
    for (const [end, frame, status] of [
      ["stopped", { reason: "user" }, "interrupted"],
      ["failed", { error: { message: "boom" } }, "failed"],
    ] as const)
      it(`keeps the open part once when the turn is ${end} in the middle of ${where}`, async () => {
        const turn = editedTurn("text-reasoning", (frames) => {
          const chunks = chunked(frames);
          const session = chunks.find(
            (f) => f.type === "session.inbox.enqueued",
          )!.data.sessionID;
          const at = cut(chunks);
          return [
            ...chunks.slice(0, at),
            {
              type:
                end === "stopped"
                  ? "session.execution.interrupted"
                  : "session.execution.failed",
              created: chunks[at - 1].created! + 1,
              data: { sessionID: session, ...frame },
            },
          ];
        });
        expect(
          turn.frames.some(
            (f) =>
              f.type === "session.text.ended" ||
              (where === "its reasoning" &&
                f.type === "session.reasoning.ended"),
          ),
          "the open part has no ended frame",
        ).toBe(false);
        const h = setup({ fake: { turns: [turn] } });
        const { events, end: completion } = await h.turn();
        expect(completion?.status).toBe(status);
        // MUTANT: an open part is dropped at the end, or each delta is an
        // entry.
        expect(parts(events)).toEqual([...open]);
        const order = events.map((e) => e.kind);
        expect(order.lastIndexOf(open.at(-1)!.kind)).toBeLessThan(
          order.indexOf("turn_completed"),
        );
      });

  it("pairs a tool call and its result, with the run's duration, and leaves exit 0 a success", async () => {
    const h = setup({
      fake: { turns: [fixtureTurn("shell-allow")] },
      transport: { agent: "isomux-interactive-bypass" },
    });
    const { events, end } = await h.turn();
    const [call] = toolCalls(events);
    expect(toolCalls(events)).toHaveLength(1);
    expect(call).toMatchObject({
      name: "shell",
      input: { command: "printf allowed > ev-allow.txt" },
    });
    // tool.called at ...111, tool.success at ...264.
    expect(toolResults(events)).toEqual([
      {
        kind: "tool_result",
        toolUseId: call.toolUseId,
        content: "(no output)",
        durationMs: 153,
      },
    ]);
    expect(textOf(events)).toBe("RECOVERED_AFTER_TOOL");
    expect(end?.status).toBe("completed");
  });

  it("marks a shell command that exits non-zero as an error result (T3)", async () => {
    const h = setup({
      fake: { turns: [fixtureTurn("tool-fail")] },
      transport: { agent: "isomux-interactive-bypass" },
    });
    const { events, end } = await h.turn();
    const [result] = toolResults(events);
    expect(toolResults(events)).toHaveLength(1);
    // MUTANT: session.tool.success read as a success whatever its exit.
    expect(result?.isError).toBe(true);
    expect(result?.content).toContain("failed-before-exit");
    expect(result?.content).toContain("Exited with code 7");
    expect(end?.status).toBe("completed");
  });

  it("gives a provider call id that repeats across turns a new tool id, and ignores another session's tools (T6)", async () => {
    // fixed-ids: two sessions in one stream, and three turns that all call
    // call_gate_001.
    const recorded = loadFixture("fixed-ids");
    const turns = fixtureTurns(recorded);
    const session = fixtureSession(recorded);
    const h = setup({
      fake: {
        turns: [
          { frames: turns[0], session },
          { frames: turns[1], session },
        ],
      },
      transport: { agent: "isomux-interactive-bypass" },
    });
    const first = await h.turn();
    const second = await h.turn();
    // MUTANT: frames of the other session in the stream reach this turn.
    expect(toolCalls(first.events)).toHaveLength(1);
    expect(toolResults(first.events)).toHaveLength(1);
    expect(toolCalls(second.events)).toHaveLength(1);
    expect(toolResults(second.events)).toHaveLength(1);
    expect(toolResults(first.events)[0].toolUseId).toBe(
      toolCalls(first.events)[0].toolUseId,
    );
    expect(toolResults(second.events)[0].toolUseId).toBe(
      toolCalls(second.events)[0].toolUseId,
    );
    // MUTANT: the provider's call id as the tool id.
    expect(toolCalls(second.events)[0].toolUseId).not.toBe(
      toolCalls(first.events)[0].toolUseId,
    );
  });

  it("bills each step and compaction once, and reports each answer step's context", async () => {
    const h = setup({
      fake: {
        turns: [
          editedTurn("shell-allow", (frames) => {
            const end = terminalIndex(frames);
            const failed = loadFixture("compaction").find(
              (f) => f.type === "session.compaction.failed",
            )!;
            return [
              ...frames.slice(0, end),
              ...["msg_compact_1", "msg_compact_2", "msg_compact_2"].map(
                (inputID) => ({
                  ...failed,
                  data: {
                    ...failed.data,
                    inputID,
                    sessionID: frames[end].data.sessionID,
                    cost: 0.5,
                  },
                }),
              ),
              frames[end],
            ];
          }),
        ],
      },
      transport: { agent: "isomux-interactive-bypass" },
    });
    const { end } = await h.turn();
    // Two steps of 9/4/3/2/0 and two failed compactions of 18/8/6/4/0, the
    // second one sent twice. MUTANT: one key for every compaction, so the
    // second replaces the first.
    expect(end).toMatchObject({
      status: "completed",
      usage: {
        inputTokens: 54,
        outputTokens: 24,
        cacheReadInputTokens: 12,
        cacheCreationInputTokens: 0,
      },
      cost: 1,
      costMode: "turn",
      usageId: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    // The context of each answer step: 9 + 4 + 3 + 2 + 0. A compaction is
    // no answer step.
    expect(h.contexts.map((c) => c.totalTokens)).toEqual([18, 18]);
  });

  it("shows a failed compaction and lets the turn finish (T4)", async () => {
    const h = setup({
      fake: {
        turns: [
          editedTurn("text-reasoning", (frames) => {
            const end = terminalIndex(frames);
            const compaction = loadFixture("compaction").filter((f) =>
              f.type.startsWith("session.compaction."),
            );
            return [
              ...frames.slice(0, end),
              ...compaction.map((f) => ({
                ...f,
                data: { ...f.data, sessionID: frames[end].data.sessionID },
              })),
              frames[end],
            ];
          }),
        ],
      },
    });
    const { events, end } = await h.turn();
    // MUTANT: compaction.failed fails the turn, or is not shown.
    expect(end?.status).toBe("completed");
    expect(kinds(events, "system_text")).toHaveLength(1);
    // MUTANT: a failed compaction also shows as a done one.
    expect(kinds(events, "compacted")).toHaveLength(0);
    // The summary the compaction wrote is OpenCode's, not an answer.
    expect(textOf(events)).toBe("ANSWER:EV text streaming check");
  });

  it("shows a compaction of the agent's context once, and none of a subagent's", async () => {
    const ended = loadFixture("compaction-ok").find(
      (f) => f.type === "session.compaction.ended",
    )!;
    const own = setup({
      fake: {
        turns: [
          editedTurn("text-reasoning", (frames) => {
            const end = terminalIndex(frames);
            return [
              ...frames.slice(0, end),
              {
                ...ended,
                data: { ...ended.data, sessionID: frames[end].data.sessionID },
              },
              frames[end],
            ];
          }),
        ],
      },
    });
    const first = await own.turn();
    expect(first.end?.status).toBe("completed");
    // MUTANT: session.compaction.ended emits nothing (today's code).
    expect(kinds(first.events, "compacted")).toEqual([{ kind: "compacted" }]);
    // The summary OpenCode wrote is not an answer, and no notice is shown.
    expect(textOf(first.events)).toBe("ANSWER:EV text streaming check");
    expect(kinds(first.events, "system_text")).toHaveLength(0);

    const recorded = loadFixture("probe-subagent-permission");
    const child = recorded.find(
      (f) => f.type === "session.created" && f.data.parentID,
    )!.data.sessionID as string;
    const sub = setup({
      fake: {
        turns: [
          editedTurn("probe-subagent-permission", (frames) => {
            const at = frames.findIndex(
              (f) => f.type === "session.created" && f.data.parentID,
            );
            return [
              ...frames.slice(0, at + 1),
              { ...ended, data: { ...ended.data, sessionID: child } },
              ...frames.slice(at + 1),
            ];
          }),
        ],
      },
    });
    const second = await sub.turn([{ type: "text", text: "go" }], (event) => {
      if (event.kind === "approval_request")
        void sub.transport.approve(event.approvalId, { kind: "allow_once" });
    });
    // The subagent's session was adopted: its request reached the member.
    expect(approvals(second.events)).toHaveLength(1);
    expect(second.end?.status).toBe("completed");
    // MUTANT: a subagent's compaction shows as the agent's.
    expect(kinds(second.events, "compacted")).toHaveLength(0);
  });

  it("shows OpenCode's question as an input request and ends as stopped when the member stops it", async () => {
    const h = setup({ fake: { turns: [fixtureTurn("probe-question-form")] } });
    const done = h.turn([{ type: "text", text: "go" }], (event) => {
      if (event.kind === "input_request") void h.transport.abort();
    });
    const { events, end } = await done;
    expect(kinds(events, "input_request")).toEqual([
      {
        kind: "input_request",
        inputType: "question",
        requestId: "frm_1729753080012gS3us7JPQ5J8Q",
      },
    ]);
    expect(h.fake.interrupts()).toBe(1);
    expect(end?.status).toBe("interrupted");
  });

  it("stops a running tool with an error result and ends as stopped (T5)", async () => {
    const h = setup({
      fake: {
        turns: [
          fixtureTurn("probe-interrupt-tool", 0, {
            interruptBefore: (frame) => frame.type === "session.tool.failed",
          }),
        ],
      },
      transport: { agent: "isomux-interactive-bypass" },
    });
    const { events, end } = await h.turn(
      [{ type: "text", text: "go" }],
      (event) => {
        if (event.kind === "tool_call") void h.transport.abort();
      },
    );
    expect(h.fake.calls("POST", /\/interrupt$/)).toHaveLength(1);
    // Abort is /interrupt with no resume.
    expect(
      h.fake.calls("POST", /\/interrupt$/)[0].body ?? {},
    ).not.toMatchObject({
      resume: true,
    });
    const results = toolResults(events);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      toolUseId: toolCalls(events)[0].toolUseId,
      isError: true,
    });
    expect(end?.status).toBe("interrupted");
  });

  it("shows the provider's retries with their number of ten, then its refusal", async () => {
    const h = setup({ fake: { turns: [fixtureTurn("probe-retry-429")] } });
    const { events, end } = await h.turn();
    const retries = kinds(events, "system_text").map((e) =>
      english((e as { text: LogText }).text),
    );
    // attempt 2..11 in the frames: retries 1..10 of 10.
    expect(retries).toHaveLength(10);
    for (const [i, line] of retries.entries())
      expect(line).toMatch(new RegExp(`\\b${i + 1}\\b.*\\b10\\b`));
    expect(retries[0]).toContain("probe rate limited");
    expect(end?.status).toBe("failed");
    expect(english(end!.error!)).toContain(
      english(providerRefusal("provider", "probe rate limited")),
    );
  });
});
