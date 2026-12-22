// The token usage of a Codex session. The tests drive the real session or
// backend; the fake transport is in test-support/codex-session-fixture.ts.

import { afterAll, describe, expect, it } from "bun:test";
import type { NormalizedEvent } from "../types.ts";
import {
  bootstrapped,
  closeCodexSessions,
  expectKind,
  FakeCodexTransport,
  FIXTURE_THREAD_ID,
  nextEvent,
  retryClock,
} from "../../test-support/codex-session-fixture.ts";

afterAll(closeCodexSessions);

// ---------------------------------------------------------------------------
// Token usage: cumulative -> delta, and the /context snapshot (last breakdown)
// ---------------------------------------------------------------------------
describe("CodexSession token usage", () => {
  it("emits usage_update deltas against the running cumulative", async () => {
    const { session, fake, it } = await bootstrapped();
    fake.fireNotification("thread/tokenUsage/updated", {
      threadId: FIXTURE_THREAD_ID,
      turnId: "t1",
      tokenUsage: {
        total: {
          totalTokens: 150,
          inputTokens: 100,
          cachedInputTokens: 20,
          outputTokens: 50,
          reasoningOutputTokens: 10,
        },
        last: {
          totalTokens: 130,
          inputTokens: 90,
          cachedInputTokens: 15,
          outputTokens: 40,
          reasoningOutputTokens: 5,
        },
        modelContextWindow: 200000,
      },
    });
    expectKind(await nextEvent(it, "model call 1"), "model_call");
    const u1 = expectKind(await nextEvent(it, "usage_update"), "usage_update");
    expect(u1.tokenUsage).toEqual({
      inputTokens: 80, // 100 - 20 cached
      outputTokens: 50,
      cacheReadInputTokens: 20,
      cacheCreationInputTokens: 0,
    });

    // /context snapshot uses `last` (current context fullness), not `total`.
    const ctx = await session.getContextUsage();
    expect(ctx).not.toBeNull();
    expect(ctx!.totalTokens).toBe(130); // last.input(90) + last.output(40)
    expect(ctx!.maxTokens).toBe(200000);
    expect(ctx!.categories?.length).toBe(4);
    // Where Codex compacts is not knowable at runtime: no compaction point,
    // so the automatic handoff uses its token and 85% limits alone.
    expect(ctx!.compactAtTokens).toBeUndefined();
    expect(ctx!.autoCompactThreshold).toBeUndefined();

    // Second cumulative -> delta against the first.
    fake.fireNotification("thread/tokenUsage/updated", {
      threadId: FIXTURE_THREAD_ID,
      turnId: "t2",
      tokenUsage: {
        total: {
          totalTokens: 500,
          inputTokens: 300,
          cachedInputTokens: 50,
          outputTokens: 120,
          reasoningOutputTokens: 30,
        },
        last: {
          totalTokens: 250,
          inputTokens: 180,
          cachedInputTokens: 25,
          outputTokens: 70,
          reasoningOutputTokens: 10,
        },
        modelContextWindow: 200000,
      },
    });
    expectKind(await nextEvent(it, "model call 2"), "model_call");
    const u2 = expectKind(await nextEvent(it, "usage_update"), "usage_update");
    expect(u2.tokenUsage).toEqual({
      inputTokens: 170, // (300-50) - 80
      outputTokens: 70, // 120 - 50
      cacheReadInputTokens: 30, // 50 - 20
      cacheCreationInputTokens: 0,
    });
  });

  // A resumed thread (task da064080). Codex reports cumulative usage since
  // thread start, and it may replay the last persisted total after the
  // resume, under an older turn's id. Only usage of a turn this session saw
  // start counts, and its first report counts only its own increment.
  describe("on a resumed thread", () => {
    type Counts = { input: number; cached: number; output: number };
    let lastFired: Counts | null = null;
    function fireUsage(
      fake: FakeCodexTransport,
      turnId: string,
      total: Counts,
      last: Counts,
    ): void {
      lastFired = last;
      const wire = (c: Counts) => ({
        totalTokens: c.input + c.output,
        inputTokens: c.input,
        cachedInputTokens: c.cached,
        outputTokens: c.output,
        reasoningOutputTokens: 0,
      });
      fake.fireNotification("thread/tokenUsage/updated", {
        threadId: FIXTURE_THREAD_ID,
        turnId,
        tokenUsage: {
          total: wire(total),
          last: wire(last),
          modelContextWindow: 200000,
        },
      });
    }
    function startTurn(fake: FakeCodexTransport, id: string): void {
      fake.fireNotification("turn/started", {
        threadId: FIXTURE_THREAD_ID,
        turn: { id },
      });
    }
    const delta = (input: number, cacheRead: number, output: number) => ({
      inputTokens: input,
      outputTokens: output,
      cacheReadInputTokens: cacheRead,
      cacheCreationInputTokens: 0,
    });
    // An own turn's report is first one model call (task fd6aaeff), its
    // input with the cached part; a replay's is not.
    async function nextUsage(
      it: AsyncIterator<NormalizedEvent>,
      label: string,
      own = true,
    ) {
      if (own)
        expect(await nextEvent(it, `${label} call`)).toEqual({
          kind: "model_call",
          inputTokens: lastFired!.input,
          outputTokens: lastFired!.output,
        });
      return expectKind(await nextEvent(it, label), "usage_update").tokenUsage;
    }
    // The thread's usage before the resume, and its last turn.
    const LIFETIME = { input: 1000, cached: 600, output: 50 };
    const OLD_LAST = { input: 400, cached: 300, output: 10 };
    const resumed = () => bootstrapped(undefined, { resumeThreadId: "t-1" });

    it("the replay adds nothing and does not move the baseline; the next turn adds only itself", async () => {
      const { session, fake, it } = await resumed();
      fireUsage(fake, "turn-old", LIFETIME, OLD_LAST);
      expect(await nextUsage(it, "replay", false)).toEqual(delta(0, 0, 0));
      // The replay still refreshes context fullness.
      expect((await session.getContextUsage())!.totalTokens).toBe(410);

      startTurn(fake, "turn-1");
      fireUsage(
        fake,
        "turn-1",
        { input: 1300, cached: 800, output: 70 },
        { input: 300, cached: 200, output: 20 },
      );
      expect(await nextUsage(it, "turn-1 usage")).toEqual(delta(100, 200, 20));

      // A replay that comes again later is still not ours.
      fireUsage(
        fake,
        "turn-old",
        { input: 9000, cached: 5000, output: 900 },
        OLD_LAST,
      );
      expect(await nextUsage(it, "late", false)).toEqual(delta(0, 0, 0));
      fireUsage(
        fake,
        "turn-1",
        { input: 1500, cached: 900, output: 95 },
        { input: 200, cached: 100, output: 25 },
      );
      expect(await nextUsage(it, "turn-1 again")).toEqual(delta(100, 100, 25));
    });

    it("with no replay, the first turn's report counts only that turn", async () => {
      const { session, fake, it } = await resumed();
      startTurn(fake, "turn-1");
      fireUsage(
        fake,
        "turn-1",
        { input: 1300, cached: 800, output: 70 },
        { input: 300, cached: 200, output: 20 },
      );
      expect(await nextUsage(it, "turn-1 usage")).toEqual(delta(100, 200, 20));

      // Later reports diff against the running total, in the same turn and
      // in the next one.
      fireUsage(
        fake,
        "turn-1",
        { input: 1500, cached: 900, output: 95 },
        { input: 200, cached: 100, output: 25 },
      );
      expect(await nextUsage(it, "turn-1 again")).toEqual(delta(100, 100, 25));
      fake.fireNotification("turn/completed", {
        threadId: FIXTURE_THREAD_ID,
        turn: { id: "turn-1", status: "completed" },
      });
      expectKind(await nextEvent(it, "turn-1 end"), "turn_completed");
      await session.send("next");
      startTurn(fake, "turn-2");
      fireUsage(
        fake,
        "turn-2",
        { input: 1800, cached: 1000, output: 100 },
        { input: 300, cached: 100, output: 5 },
      );
      expect(await nextUsage(it, "turn-2 usage")).toEqual(delta(200, 100, 5));
    });

    // MUTANT: turn/started adds the id only after it names the abandoned
    // turn, so the tokens of that turn are not counted.
    it("a turn the watchdog ended still counts when its start comes late", async () => {
      const watchdog = retryClock("watchdog");
      const { session, fake, it } = await bootstrapped(undefined, {
        resumeThreadId: "t-1",
        scheduleTurnWatchdog: (delayMs, run) =>
          watchdog.scheduleRetry(delayMs, run),
      });
      await session.send("go");
      fake.fireNotification("error", {
        error: { message: "stream broke" },
        willRetry: false,
        threadId: FIXTURE_THREAD_ID,
        turnId: "turn-late",
      });
      expectKind(await nextEvent(it, "terminal error"), "error");
      await watchdog.runNext();
      expectKind(await nextEvent(it, "watchdog end"), "turn_completed");

      startTurn(fake, "turn-late");
      fireUsage(
        fake,
        "turn-late",
        { input: 1300, cached: 800, output: 70 },
        { input: 300, cached: 200, output: 20 },
      );
      expect(await nextUsage(it, "late usage")).toEqual(delta(100, 200, 20));
    });
  });
});
