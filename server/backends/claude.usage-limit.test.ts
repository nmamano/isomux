// A usage limit: the result of a one-shot prompt, and the stop in a session.

import { describe, expect, it } from "bun:test";
import type { SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { oneShotResultText } from "./claude";
import type { NormalizedEvent } from "./types";
import { OneShotUsageLimitError } from "./one-shot-errors.ts";
import { FakeSdkClient } from "../test-support/fake-sdk-client.ts";
import {
  makeSession,
  nextEvent,
} from "../test-support/claude-session-fixture.ts";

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
