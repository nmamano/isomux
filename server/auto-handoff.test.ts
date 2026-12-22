// The pure parts of the automatic handoff: the trigger and OpenCode's
// compaction point. The state machine, the brief capture and the limit the
// member's lines name are covered in test-support/auto-handoff.test.ts.
// captureLastReply's walk is here; the handoffs that call it are in
// test-support/carried-reply.test.ts.

import { describe, it, expect } from "bun:test";
import { autoHandoffTrigger, captureLastReply } from "./auto-handoff.ts";
import { NO_UPDATE } from "../shared/no-update.ts";
import type { LogEntry } from "../shared/types.ts";
import { openCodeAutoCompactTokens } from "./backends/opencode/adapter.ts";

describe("autoHandoffTrigger", () => {
  const M = 1_000_000;
  const K200 = 200_000;
  // [case, window and compaction point, the agent's own token value, trigger]
  it.each([
    [
      "is 85% of a window under 294k",
      { maxTokens: K200 },
      undefined,
      { tokens: 170_000, measure: "percent" },
    ],
    [
      "is 250k tokens on a larger window",
      { maxTokens: M },
      undefined,
      { tokens: 250_000, measure: "tokens" },
    ],
    // The compaction guard: compactAt less a margin of 5 points of the
    // window or 40k, whichever is larger, capped at half of compactAt.
    // 40k: Claude on a 200k window compacts at about 167k.
    [
      "moves 40k ahead of the compaction point on a 200k window",
      { maxTokens: K200, compactAtTokens: 167_000 },
      undefined,
      { tokens: 127_000, measure: "compaction" },
    ],
    // 40k: OpenCode on a 128k window with a 32k output limit.
    [
      "moves 40k ahead of the compaction point on a 128k window",
      { maxTokens: 128_000, compactAtTokens: 96_000 },
      undefined,
      { tokens: 56_000, measure: "compaction" },
    ],
    // 5 points of a 1M window (50k) is larger than 40k.
    [
      "moves 5 points of a large window ahead of the compaction point",
      { maxTokens: M, compactAtTokens: 280_000 },
      undefined,
      { tokens: 230_000, measure: "compaction" },
    ],
    // 40k is more than half of 32k: the cap keeps the trigger above zero.
    [
      "caps the margin at half the compaction point on a small window",
      { maxTokens: 64_000, compactAtTokens: 32_000 },
      undefined,
      { tokens: 16_000, measure: "compaction" },
    ],
    // The cap applies to 5 points too: 50k is more than half of 60k.
    [
      "caps 5 points of a large window at half the compaction point",
      { maxTokens: M, compactAtTokens: 60_000 },
      undefined,
      { tokens: 30_000, measure: "compaction" },
    ],
    // Strict comparisons: on a tie the earlier limit is reported, in the
    // order tokens, then percent, then compaction.
    [
      "reports tokens when the compaction guard ties the default",
      { maxTokens: M, compactAtTokens: 300_000 },
      undefined,
      { tokens: 250_000, measure: "tokens" },
    ],
    // 900k less 5 points (50k) is 850k, 85% of 1M.
    [
      "reports percent when the compaction guard ties 85%",
      { maxTokens: M, compactAtTokens: 900_000 },
      900_000,
      { tokens: 850_000, measure: "percent" },
    ],
    [
      "reports tokens when the agent's own value ties 85%",
      { maxTokens: K200 },
      170_000,
      { tokens: 170_000, measure: "tokens" },
    ],
    [
      "takes the agent's own value below the default",
      { maxTokens: M },
      150_000,
      { tokens: 150_000, measure: "tokens" },
    ],
    [
      "takes the agent's own value above the default, still under 85%",
      { maxTokens: M },
      700_000,
      { tokens: 700_000, measure: "tokens" },
    ],
    [
      "keeps 85% when the agent's own value is past it",
      { maxTokens: K200 },
      300_000,
      { tokens: 170_000, measure: "percent" },
    ],
    [
      "keeps the compaction guard when the agent's own value is past it",
      { maxTokens: M, compactAtTokens: 400_000 },
      450_000,
      { tokens: 350_000, measure: "compaction" },
    ],
  ] as const)("%s", (_case, snap, own, expected) => {
    expect(autoHandoffTrigger(snap, own)).toEqual({
      ...expected,
      maxTokens: snap.maxTokens,
    });
  });
});

// OpenCode 2's rule, the same in 2.4.4 and 2.6.6 (core/src/session/
// compaction.ts, calculateCeiling and inputWindow): the window less 15%, and
// less 16,000 at least when the window is 32,000 or more.
describe("OpenCode compaction point", () => {
  it.each([
    ["Claude's window of 2.6.6", { context: 432_000 }, 367_200],
    ["a 200k window", { context: 200_000 }, 170_000],
    // MUTANT: 15% alone (85,000).
    ["16k less, where 15% is smaller", { context: 100_000 }, 84_000],
    ["16k less, from a 32k window", { context: 32_000 }, 16_000],
    // MUTANT: 16k less at every size.
    ["15% less, under a 32k window", { context: 31_999 }, 27_200],
    [
      "an input limit under the context limit",
      { context: 400_000, input: 272_000 },
      231_200,
    ],
    // MUTANT: the input limit wins whenever it is set.
    [
      "an input limit over the context limit",
      { context: 200_000, input: 272_000 },
      170_000,
    ],
  ] as const)("is %s", (_name, limits, point) => {
    expect(openCodeAutoCompactTokens(limits)).toBe(point);
  });
});

// The reply a handoff carries (task d45313eb): the trailing text entries of
// the latest turn after its last tool step. Ids are the entry ids; a tool
// step pairs a tool_call (metadata.toolId) with its results
// (metadata.toolUseId), as the orchestrator writes them.
describe("captureLastReply", () => {
  let n = 0;
  const e = (
    kind: LogEntry["kind"],
    content: string,
    metadata?: Record<string, unknown>,
    id = `e${++n}`,
  ): LogEntry => ({ id, agentId: "a", timestamp: n, kind, content, metadata });
  const user = (text = "work") => e("user_message", text);
  const text = (t: string) => e("text", t);
  const call = (tool: string) =>
    e("tool_call", "Bash", { toolId: tool, input: {} });
  const result = (tool: string) => e("tool_result", "ok", { toolUseId: tool });

  it.each([
    [
      "joins the replies after the last tool step, in order",
      [
        user(),
        text("EARLY"),
        call("t1"),
        result("t1"),
        text("A"),
        e("thinking", "hm"),
        text("B"),
      ],
      false,
      "A\n\nB",
    ],
    [
      "passes over system lines and a NO_UPDATE reply",
      [user(), text("A"), text(NO_UPDATE), e("system", "a line")],
      false,
      "A",
    ],
    [
      "takes nothing from a turn that ended in an error",
      [user(), text("A"), e("error", "boom")],
      false,
      null,
    ],
    [
      "takes nothing from a turn that is only NO_UPDATE",
      [user(), text("A"), user("next"), text(NO_UPDATE)],
      false,
      null,
    ],
    [
      "never takes a carried entry again: a fresh chat with no reply has nothing",
      [
        e("system", "OLD-REPLY", { carriedReply: true }),
        e("system", "Handed off."),
      ],
      false,
      null,
    ],
    [
      "an idle agent whose turn ended on a tool step has nothing",
      [user(), text("A"), call("t1"), result("t1")],
      false,
      null,
    ],
    [
      "a busy agent: the running tool call is passed over",
      [user(), text("A"), call("t1")],
      true,
      "A",
    ],
    [
      "a busy agent: a finished tool step at the end is passed over",
      [user(), text("A"), call("t1"), result("t1")],
      true,
      "A",
    ],
    [
      "a busy agent: only one tool step is passed over",
      [user(), text("A"), call("t0"), result("t0"), call("t1")],
      true,
      null,
    ],
    [
      "a busy agent with text after its last tool step takes that text",
      [user(), text("A"), call("t1"), result("t1"), text("B")],
      true,
      "B",
    ],
    ["an empty chat has nothing", [], false, null],
  ] as const)("%s", (_case, entries, skipRunningTool, expected) => {
    expect(captureLastReply([...entries], { skipRunningTool })).toBe(expected);
  });

  it("passes over the /handoff echo it is given, and stops at any other member message", () => {
    const entries = [
      user(),
      call("t1"),
      result("t1"),
      text("A"),
      e("user_message", "/handoff", undefined, "echo"),
      e("system", "waiting"),
      text("B"),
    ];
    expect(
      captureLastReply(entries, {
        skipRunningTool: false,
        skipEntryId: "echo",
      }),
    ).toBe("A\n\nB");
    expect(captureLastReply(entries, { skipRunningTool: false })).toBe("B");
  });
});
