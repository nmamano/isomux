// The turns of a Codex session: start, end, errors, steers and stderr. The
// tests drive the real session or backend; the fake transport is in
// test-support/codex-session-fixture.ts.

import { afterAll, describe, expect, it } from "bun:test";
import { msg } from "../../../shared/i18n/log-message.ts";
import { expectRejection } from "../../test-support/expect-rejection.ts";
import { CodexSession } from "./session.ts";
import { codexBackend } from "./adapter.ts";
import type { NormalizedEvent } from "../types.ts";
import { SAFETY_WARNING } from "./safety-hook.ts";
import {
  bootstrapped,
  closeCodexSessions,
  expectKind,
  FakeCodexTransport,
  fireItem,
  FIXTURE_THREAD_ID,
  nextEvent,
  retryClock,
} from "../../test-support/codex-session-fixture.ts";

afterAll(closeCodexSessions);

// ---------------------------------------------------------------------------
// Turn lifecycle
// ---------------------------------------------------------------------------
describe("CodexSession turn lifecycle", () => {
  it("marks late completed tools once per ended turn", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("first");
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { status: "completed" },
    });
    expectKind(await nextEvent(it, "turn_completed"), "turn_completed");

    fireItem(fake, {
      type: "commandExecution",
      id: "late-1",
      command: "first late command",
      aggregatedOutput: "first late result",
      exitCode: 0,
    });
    expectKind(await nextEvent(it, "late tool_call"), "tool_call");
    expectKind(await nextEvent(it, "late tool_result"), "tool_result");
    expectKind(await nextEvent(it, "late result notice"), "system_text");

    // Another late result in the same episode stays visible without repeating
    // the marker.
    fireItem(fake, {
      type: "commandExecution",
      id: "late-2",
      command: "second late command",
      aggregatedOutput: "second late result",
      exitCode: 0,
    });
    expectKind(await nextEvent(it, "second late tool_call"), "tool_call");
    expectKind(await nextEvent(it, "second late tool_result"), "tool_result");

    // A real turn clears the latch, so a later episode gets its own marker.
    await session.send("second");
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { status: "completed" },
    });
    expectKind(await nextEvent(it, "second turn_completed"), "turn_completed");

    // The turn/start request window is healthy, not late. At this point the
    // prior completion has armed the notice and no item has emitted it, so the
    // separate starting flag is the only thing preventing a false marker.
    fake.holdTurnStart = true;
    const thirdSend = session.send("third");
    for (let i = 0; i < 100 && !fake.turnStartPending; i++)
      await Promise.resolve();
    expect(fake.turnStartPending).toBe(true);
    fireItem(fake, {
      type: "commandExecution",
      id: "during-start",
      command: "command during turn start",
      aggregatedOutput: "result during turn start",
      exitCode: 0,
    });
    expectKind(await nextEvent(it, "starting tool_call"), "tool_call");
    expectKind(await nextEvent(it, "starting tool_result"), "tool_result");
    fake.releaseTurnStart();
    await thirdSend;
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { status: "completed" },
    });
    expectKind(await nextEvent(it, "third turn_completed"), "turn_completed");

    fireItem(fake, {
      type: "commandExecution",
      id: "late-3",
      command: "third late command",
      aggregatedOutput: "third late result",
      exitCode: 0,
    });
    expectKind(await nextEvent(it, "third late tool_call"), "tool_call");
    expectKind(await nextEvent(it, "third late tool_result"), "tool_result");
    expectKind(await nextEvent(it, "second late result notice"), "system_text");
  });

  for (const [turn, status, error] of [
    [{ status: "completed" }, "completed", undefined],
    [{ status: "interrupted" }, "interrupted", undefined],
    [{ status: "failed", error: { message: "boom" } }, "failed", "boom"],
    // A missing or unknown status fails safe.
    [{}, "failed", undefined],
  ] as const) {
    it(`turn/completed ${JSON.stringify(turn)} -> turn_completed ${status}`, async () => {
      const { fake, it } = await bootstrapped();
      fake.fireNotification("turn/completed", { turn });
      const ev = expectKind(
        await nextEvent(it, "turn_completed"),
        "turn_completed",
      );
      expect(ev.status).toBe(status);
      expect(ev.error).toBe(error);
    });
  }
});

// ---------------------------------------------------------------------------
// Compaction / errors / warnings / per-thread filter
// ---------------------------------------------------------------------------
describe("CodexSession misc notifications", () => {
  // The wire type (ContextCompactedNotification) is { threadId, turnId } - there
  // is no `summary` field, so the adapter emits the bare compacted marker (the
  // dead params.summary read was removed, 9fc5d488); summary stays undefined.
  it("thread/compacted and a contextCompaction item -> compacted (no summary on the wire)", async () => {
    const { fake, it } = await bootstrapped();
    fake.fireNotification("thread/compacted", {
      threadId: FIXTURE_THREAD_ID,
      turnId: "t1",
    });
    const ev = expectKind(await nextEvent(it, "compacted"), "compacted");
    expect(ev.summary).toBeUndefined();
    fireItem(fake, { type: "contextCompaction" });
    expectKind(await nextEvent(it, "compaction item"), "compacted");
  });

  // ErrorNotification carries its text at params.error.message (TurnError), not
  // params.message. The adapter now reads the correct field (both the streaming
  // arm and the one-shot path), so a real error notification surfaces as an
  // `error` event instead of being silently swallowed.
  it("error notification (real wire shape) -> error event from params.error.message", async () => {
    const { fake, it } = await bootstrapped();
    fake.fireNotification("error", {
      error: { message: "stream broke" },
      willRetry: false,
      threadId: FIXTURE_THREAD_ID,
      turnId: "t1",
    });
    const ev = expectKind(await nextEvent(it, "error"), "error");
    expect(ev.message).toBe("stream broke");
    // No retry flag fails safe as terminal.
    fake.fireNotification("error", {
      error: { message: "future wire error" },
      threadId: FIXTURE_THREAD_ID,
      turnId: "t1",
    });
    const flagless = expectKind(await nextEvent(it, "flagless error"), "error");
    expect(flagless.message).toBe("future wire error");
  });

  it("retryable error stays non-terminal while the same turn continues", async () => {
    const { fake, it } = await bootstrapped();
    fake.fireNotification("turn/started", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-retrying" },
    });
    fake.fireNotification("error", {
      error: { message: "Reconnecting... 2/5" },
      willRetry: true,
      threadId: FIXTURE_THREAD_ID,
      turnId: "turn-retrying",
    });
    fireItem(
      fake,
      { type: "agentMessage", id: "after-retry", text: "Still running." },
      FIXTURE_THREAD_ID,
    );
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-retrying", status: "completed" },
    });

    const retry = await nextEvent(it, "retry notice");
    expect(retry.kind).not.toBe("error");
    const notice = expectKind(retry, "system_text");
    expect(notice.text).toBe("Reconnecting... 2/5");
    expect(
      expectKind(await nextEvent(it, "continued turn"), "assistant_text").text,
    ).toBe("Still running.");
    expect(
      expectKind(await nextEvent(it, "turn completion"), "turn_completed")
        .status,
    ).toBe("completed");
  });

  // Codex 0.166 adds policyCapacityUnavailable, with the same retry advice
  // as an overload (codex-rs/protocol/src/error.rs).
  for (const capacityKind of [
    "serverOverloaded",
    "policyCapacityUnavailable",
  ] as const) {
    it(`retries structured provider capacity (${capacityKind}) with empty turns and one terminal`, async () => {
      const clock = retryClock();
      const { session, fake, it } = await bootstrapped(undefined, {
        scheduleRetry: (delayMs, run) => clock.scheduleRetry(delayMs, run),
      });
      await session.send("do this once");
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        fake.fireNotification("error", {
          error: {
            message: "provider wording can change",
            codexErrorInfo: capacityKind,
          },
          willRetry: false,
          threadId: FIXTURE_THREAD_ID,
          turnId: `turn-${attempt}`,
        });
        fake.fireNotification("turn/completed", {
          threadId: FIXTURE_THREAD_ID,
          turn: { id: `turn-${attempt}`, status: "failed" },
        });
        const retry = expectKind(
          await nextEvent(it, `capacity retry ${attempt}`),
          "provider_capacity_retry",
        );
        expect(retry).toMatchObject({
          attempt,
          maxAttempts: 3,
          delayMs: [5_000, 15_000, 30_000][attempt - 1],
        });
        await clock.runNext();
        const request = fake.requests.at(-1)!;
        expect(request.method).toBe("turn/start");
        expect(request.params).toMatchObject({ input: [] });
      }
      fake.fireNotification("error", {
        error: { message: "still full", codexErrorInfo: capacityKind },
        willRetry: false,
        threadId: FIXTURE_THREAD_ID,
        turnId: "turn-4",
      });
      fake.fireNotification("turn/completed", {
        threadId: FIXTURE_THREAD_ID,
        turn: { id: "turn-4", status: "failed" },
      });
      const terminal = expectKind(
        await nextEvent(it, "capacity terminal"),
        "turn_completed",
      );
      expect(terminal).toMatchObject({
        status: "failed",
        error: "still full",
        causedByProviderCapacity: true,
      });
    });
  }

  it("does not replay a capacity failure after a completed item", async () => {
    const clock = retryClock();
    const { session, fake, it } = await bootstrapped(undefined, {
      scheduleRetry: (delayMs, run) => clock.scheduleRetry(delayMs, run),
    });
    await session.send("edit once");
    fireItem(fake, { type: "agentMessage", id: "partial", text: "started" });
    expectKind(await nextEvent(it, "partial output"), "assistant_text");
    fake.fireNotification("error", {
      error: { message: "full", codexErrorInfo: "serverOverloaded" },
      willRetry: false,
    });
    fake.fireNotification("turn/completed", {
      turn: { status: "failed" },
    });
    const terminal = expectKind(
      await nextEvent(it, "unsafe replay terminal"),
      "turn_completed",
    );
    expect(terminal.causedByProviderCapacity).toBe(true);
    expect(clock.pending).toHaveLength(0);
  });

  for (const [label, exit, status] of [
    ["stop", (session: CodexSession) => session.abort(), "interrupted"],
    ["close", (session: CodexSession) => session.close(), "failed"],
    [
      "subprocess exit",
      (_: CodexSession, fake: FakeCodexTransport) => fake.fireExit(1),
      "failed",
    ],
  ] as const) {
    it(`${label} during capacity backoff cancels the retry and ends the turn as ${status}`, async () => {
      const clock = retryClock();
      const { session, fake, it } = await bootstrapped(undefined, {
        scheduleRetry: (delayMs, run) => clock.scheduleRetry(delayMs, run),
      });
      await session.send("wait");
      fake.fireNotification("error", {
        error: { message: "full", codexErrorInfo: "serverOverloaded" },
        willRetry: false,
      });
      fake.fireNotification("turn/completed", { turn: { status: "failed" } });
      expectKind(await nextEvent(it, "retry"), "provider_capacity_retry");
      expect(session.canAbortInPlace()).toBe(true);
      await exit(session, fake);
      const end = expectKind(await nextEvent(it, label), "turn_completed");
      expect(end.status).toBe(status);
      expect(end.engineDied ?? false).toBe(label === "subprocess exit");
      expect(clock.pending[0].cancelled).toBe(true);
      expect(
        fake.requests.filter((r) => r.method === "turn/start"),
      ).toHaveLength(1);
    });
  }

  for (const capacityKind of [
    "serverOverloaded",
    "policyCapacityUnavailable",
  ] as const) {
    it(`${capacityKind} with willRetry true stays on the provider retry path`, async () => {
      const { fake, it } = await bootstrapped();
      fake.fireNotification("error", {
        error: { message: "upstream retry", codexErrorInfo: capacityKind },
        willRetry: true,
      });
      expectKind(await nextEvent(it, "upstream retry"), "system_text");
    });
  }

  it("terminal error still follows a retryable error on the same turn", async () => {
    const { fake, it } = await bootstrapped();
    const turn = {
      threadId: FIXTURE_THREAD_ID,
      turnId: "turn-exhausted",
    };
    fake.fireNotification("error", {
      ...turn,
      error: { message: "Reconnecting... 5/5" },
      willRetry: true,
    });
    fake.fireNotification("error", {
      ...turn,
      error: { message: "stream retry exhausted" },
      willRetry: false,
    });

    expectKind(await nextEvent(it, "final retry notice"), "system_text");
    const terminal = expectKind(
      await nextEvent(it, "terminal stream error"),
      "error",
    );
    expect(terminal.message).toBe("stream retry exhausted");
  });

  it("warning-family notification -> tagged system_text", async () => {
    const { fake, it } = await bootstrapped();
    fake.fireNotification("warning", { message: "heads up" });
    const ev = expectKind(await nextEvent(it, "system_text"), "system_text");
    expect(ev.text).toBe("[warning] heads up");
  });

  it("hook/completed reaches the adapter but is not surfaced", async () => {
    const { fake, it } = await bootstrapped();
    fake.fireNotification("hook/completed", {
      threadId: FIXTURE_THREAD_ID,
      turnId: "t-hook",
      run: {
        eventName: "preToolUse",
        status: "failed",
        entries: [{ kind: "error", text: "hook exited with code 127" }],
      },
    });
    fake.fireNotification("warning", { message: "after hook" });
    const next = expectKind(
      await nextEvent(it, "first surfaced event"),
      "system_text",
    );
    expect(next.text).toBe("[warning] after hook");
  });

  it("warns only for the installed Isomux hook/completed identity", async () => {
    const fake = new FakeCodexTransport();
    fake.startResult = { sourcePath: "/tmp/codex/hooks.json", displayOrder: 1 };
    const { it } = await bootstrapped(fake);
    fake.fireNotification("hook/completed", {
      threadId: FIXTURE_THREAD_ID,
      turnId: "t-user-hook",
      run: {
        sourcePath: "/tmp/codex/hooks.json",
        displayOrder: 0,
        status: "failed",
        entries: [{ kind: "error", text: "user hook exited 17" }],
      },
    });
    fake.fireNotification("warning", { message: "after user hook" });
    expect(
      expectKind(await nextEvent(it, "ordinary warning"), "system_text").text,
    ).toBe("[warning] after user hook");

    fake.fireNotification("hook/completed", {
      threadId: FIXTURE_THREAD_ID,
      turnId: "t-isomux-hook",
      run: {
        sourcePath: "/tmp/codex/hooks.json",
        displayOrder: 1,
        status: "failed",
        entries: [{ kind: "error", text: "hook exited 127" }],
      },
    });
    expect(
      expectKind(await nextEvent(it, "Isomux safety warning"), "system_text")
        .text,
    ).toBe(SAFETY_WARNING);
  });

  it("surfaces the checker caught-fault systemMessage for its owned run", async () => {
    const fake = new FakeCodexTransport();
    fake.startResult = { sourcePath: "/tmp/codex/hooks.json", displayOrder: 2 };
    const { it } = await bootstrapped(fake);
    fake.fireNotification("hook/completed", {
      threadId: FIXTURE_THREAD_ID,
      run: {
        sourcePath: "/tmp/codex/hooks.json",
        displayOrder: 2,
        status: "completed",
        entries: [{ kind: "warning", text: SAFETY_WARNING }],
      },
    });
    expect(
      expectKind(await nextEvent(it, "caught fault"), "system_text").text,
    ).toBe(SAFETY_WARNING);
  });

  // model/rerouted has no message field (5acf4941): the text is built from
  // its fields. configWarning carries auth-shaped tokens: through the
  // auth-aware funnel, the per-turn auth gate would DROP it outside a turn.
  for (const [method, params, parts] of [
    [
      "model/rerouted",
      {
        threadId: FIXTURE_THREAD_ID,
        turnId: "t1",
        fromModel: "gpt-5-codex",
        toModel: "gpt-5",
        reason: "highRiskCyberActivity",
      },
      ["gpt-5-codex", "gpt-5", "highRiskCyberActivity"],
    ],
    [
      "deprecationNotice",
      { summary: "tool foo is deprecated", details: "use bar instead" },
      ["tool foo is deprecated", "use bar instead"],
    ],
    [
      "configWarning",
      { summary: "openai_api_key in config is malformed (401)", details: null },
      ["openai_api_key in config is malformed (401)"],
    ],
  ] as const) {
    it(`${method} -> tagged system_text with its fields`, async () => {
      const { fake, it } = await bootstrapped();
      fake.fireNotification(method, params);
      const ev = expectKind(await nextEvent(it, method), "system_text");
      const text = ev.text as string;
      expect(text.startsWith(`[${method}] `)).toBe(true);
      for (const part of parts) expect(text).toContain(part);
    });
  }

  it("notification for a foreign thread id is ignored", async () => {
    const { fake, it } = await bootstrapped();
    // A foreign-thread message would corrupt this session's stream if the
    // per-thread filter didn't drop it.
    fireItem(
      fake,
      { type: "agentMessage", text: "from another thread" },
      "other-thread",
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
// Auth coalescing - the representative case (per design review). After
// turn/started, an auth-shaped stderr burst produces exactly ONE auth_needed
// and no system_text, triggers exactly ONE best-effort turn/interrupt, and the
// resulting turn_completed is failed with no error: the sign-in card explains
// it.
// ---------------------------------------------------------------------------
describe("CodexSession auth coalescing", () => {
  it("collapses an auth-error stderr burst into one auth_needed + one interrupt + a failed turn", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("do the thing");
    fake.fireNotification("turn/started", { turn: { id: "turn-1" } });

    // First auth-shaped stderr: one auth_needed + one self-interrupt.
    fake.fireStderr("ERROR: 401 Unauthorized while connecting to OpenAI");
    expectKind(await nextEvent(it, "auth_needed"), "auth_needed");
    expect(fake.interruptCount()).toBe(1);

    // Second auth-shaped stderr in the SAME turn: coalesced, nothing new.
    fake.fireStderr("ERROR: 401 Unauthorized (retry 2)");

    // The interrupt lands as turn/completed interrupted; the adapter remaps it
    // to failed. The next stream event being turn_completed (not a second
    // auth_needed or the stderr line) proves the retry was coalesced.
    fake.fireNotification("turn/completed", {
      turn: { status: "interrupted", error: null },
    });
    const done = expectKind(
      await nextEvent(it, "turn_completed"),
      "turn_completed",
    );
    expect(done.status).toBe("failed");
    expect(done.error).toBeUndefined();
    expect(fake.interruptCount()).toBe(1);
    // Codex aborted the turn on our interrupt, so its history now says the
    // user interrupted it: the turn end says the backend did.
    expect(done.backendStopped).toBe(true);
  });

  // Codex failed the turn before it took our interrupt: it wrote no
  // interruption note, so there is nothing to correct.
  it("an auth interrupt that codex did not act on does not mark the turn as stopped by the backend", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("do the thing");
    fake.fireNotification("turn/started", { turn: { id: "turn-1" } });
    fake.fireStderr("ERROR: 401 Unauthorized while connecting to OpenAI");
    expectKind(await nextEvent(it, "auth_needed"), "auth_needed");
    expect(fake.interruptCount()).toBe(1);
    fake.fireNotification("turn/completed", {
      turn: { status: "failed", error: null },
    });
    const done = expectKind(
      await nextEvent(it, "turn_completed"),
      "turn_completed",
    );
    expect(done.status).toBe("failed");
    expect(done.backendStopped).toBeUndefined();

    // The latch does not leak into the next turn: codex's own interrupted
    // end (the member's stop) is not the backend's.
    await session.send("next");
    fake.fireNotification("turn/started", { turn: { id: "turn-2" } });
    fake.fireNotification("turn/completed", {
      turn: { status: "interrupted", error: null },
    });
    const next = expectKind(
      await nextEvent(it, "next turn_completed"),
      "turn_completed",
    );
    expect(next.status).toBe("interrupted");
    expect(next.backendStopped).toBeUndefined();
  });

  // Only the sign-in failure loses its line: a turn that ends on another
  // error after the signal keeps that error.
  it("keeps a turn's own error after an auth signal it did not interrupt", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("do the thing");
    // No turn/started yet: the adapter has no turn id to interrupt.
    fake.fireStderr("ERROR: 401 Unauthorized while connecting to OpenAI");
    expectKind(await nextEvent(it, "auth_needed"), "auth_needed");
    expect(fake.interruptCount()).toBe(0);
    fake.fireNotification("turn/completed", {
      turn: { status: "failed", error: { message: "model exploded" } },
    });
    const done = expectKind(
      await nextEvent(it, "turn_completed"),
      "turn_completed",
    );
    expect(done.status).toBe("failed");
    expect(done.error).toContain("model exploded");
    expect(done.backendStopped).toBeUndefined();
  });

  it("a retrying auth-shaped provider error is a sign-in signal, not a notice", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("do the thing");
    fake.fireNotification("turn/started", { turn: { id: "turn-1" } });
    fake.fireNotification("error", {
      error: { message: "401 Unauthorized" },
      willRetry: true,
      threadId: FIXTURE_THREAD_ID,
      turnId: "turn-1",
    });
    expectKind(await nextEvent(it, "auth_needed"), "auth_needed");
    // Nothing else was queued: the next event is the next thing Codex sends.
    fake.fireStderr("marker");
    expect(expectKind(await nextEvent(it, "marker"), "system_text").text).toBe(
      "[codex stderr] marker",
    );
  });
});

// ---------------------------------------------------------------------------
// Stderr surfacing. Codex's rust tracing colors its log lines; the persisted
// system_text must be plain text or the escapes reach the chat as literal
// bytes (task ebe1bc1e).
// ---------------------------------------------------------------------------
describe("CodexSession stderr surfacing", () => {
  it("reports each missing tool result once while retaining other stderr", async () => {
    const { fake, it } = await bootstrapped();
    const warning = (id: string, time: string) =>
      `${time} ERROR codex_core::util: Custom tool call output is missing for call id: ${id}`;
    fake.fireStderr(warning("call_a", "2026-09-17T23:28:09Z"));
    expect(
      expectKind(await nextEvent(it, "first missing output"), "system_text")
        .text,
    ).toContain("call_a");
    fake.fireStderr(warning("call_a", "2026-09-17T23:29:09Z"));
    fake.fireStderr(warning("call_b", "2026-09-17T23:29:10Z"));
    expect(
      expectKind(await nextEvent(it, "new missing output"), "system_text").text,
    ).toContain("call_b");
    fake.fireStderr(
      warning("call_a", "2026-09-17T23:29:11Z") + "\nERROR unrelated failure",
    );
    expect(
      expectKind(await nextEvent(it, "unrelated stderr"), "system_text").text,
    ).toBe("[codex stderr] ERROR unrelated failure");
  });
  it("strips ANSI escape codes and keeps the [codex stderr] prefix", async () => {
    const { fake, it } = await bootstrapped();
    fake.fireStderr(
      "\x1b[2m2026-08-13T01:31:30.815540Z\x1b[0m \x1b[31mERROR\x1b[0m " +
        "\x1b[2mcodex_core::tools::router\x1b[0m\x1b[2m:\x1b[0m " +
        "\x1b[3merror\x1b[0m\x1b[2m=\x1b[0mexec_command failed\n",
    );
    const ev = expectKind(
      await nextEvent(it, "stderr system_text"),
      "system_text",
    );
    expect(ev.text).toBe(
      "[codex stderr] 2026-08-13T01:31:30.815540Z ERROR codex_core::tools::router: error=exec_command failed",
    );
  });
  it("drops benign startup notices line by line and keeps the rest of the chunk", async () => {
    const { fake, it } = await bootstrapped();
    // Codex 0.164.0 prints this when CODEX_HOME is under the temp dir.
    const pathAliases =
      'WARNING: proceeding, even though we could not create PATH aliases: Refusing to create helper binaries under temporary dir "/tmp" (codex_home: AbsolutePathBuf("/tmp/state/codex-home"))';
    const bubblewrap =
      "2026-10-25T10:00:00Z ERROR codex_core: Codex's Linux sandbox uses bubblewrap and needs access to create user namespaces.";
    // A chunk of only benign notices emits nothing.
    fake.fireStderr(pathAliases + "\n");
    // A pipe read can carry a benign notice and a real line together.
    fake.fireStderr(`${pathAliases}\n${bubblewrap}\nERROR unrelated failure\n`);
    fake.fireStderr("marker");
    expect(
      expectKind(await nextEvent(it, "kept stderr"), "system_text").text,
    ).toBe("[codex stderr] ERROR unrelated failure");
    expect(expectKind(await nextEvent(it, "marker"), "system_text").text).toBe(
      "[codex stderr] marker",
    );
  });
});

// ---------------------------------------------------------------------------
// Subprocess death mid-turn synthesizes a failed turn_completed (invariant: the
// orchestrator's pendingTurn must always unblock).
// ---------------------------------------------------------------------------
describe("CodexSession subprocess exit", () => {
  it("exit mid-turn -> synthesized failed turn_completed", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("hi");
    fake.fireNotification("turn/started", { turn: { id: "turn-1" } });
    fake.fireExit(1, null);
    const ev = expectKind(
      await nextEvent(it, "turn_completed"),
      "turn_completed",
    );
    expect(ev.status).toBe("failed");
    expect(ev.error).toContain("exited");
    expect(ev.engineDied).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// One turn_completed per turn (task c4f2a5a6). A turn/start answer that comes
// after the turn already ended (subprocess exit, close, turn/completed) does
// not start the turn again.
// ---------------------------------------------------------------------------
describe("CodexSession one turn end", () => {
  // The events left in the stream once it ends, after pending callbacks ran.
  async function rest(it: AsyncIterator<NormalizedEvent>) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    const events: NormalizedEvent[] = [];
    for (;;) {
      const r = await Promise.race([
        it.next(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("stream did not end")), 2000),
        ),
      ]);
      if (r.done) return events;
      events.push(r.value);
    }
  }

  function turnEnds(events: NormalizedEvent[]) {
    return events.filter((e) => e.kind === "turn_completed");
  }

  // A capacity failure, then the retry's turn/start held open.
  async function retryStarting() {
    const clock = retryClock();
    const ctx = await bootstrapped(undefined, {
      scheduleRetry: (delayMs, run) => clock.scheduleRetry(delayMs, run),
    });
    await ctx.session.send("wait");
    ctx.fake.fireNotification("error", {
      error: { message: "full", codexErrorInfo: "serverOverloaded" },
      willRetry: false,
    });
    ctx.fake.fireNotification("turn/completed", { turn: { status: "failed" } });
    expectKind(await nextEvent(ctx.it, "retry"), "provider_capacity_retry");
    ctx.fake.holdTurnStart = true;
    await clock.runNext();
    expect(
      ctx.fake.requests.filter((r) => r.method === "turn/start"),
    ).toHaveLength(2);
    expect(ctx.fake.turnStartPending).toBe(true);
    return ctx;
  }

  it("subprocess exit during a capacity retry's turn/start ends the turn once", async () => {
    const { fake, it } = await retryStarting();
    // The real client rejects pending requests before it runs exit handlers.
    fake.releaseTurnStart(new Error("codex subprocess exited"));
    fake.fireExit(1);
    const ends = turnEnds(await rest(it));
    expect(ends).toHaveLength(1);
    expect(ends[0]).toMatchObject({ status: "failed" });
  });

  it("turn/completed during a capacity retry's turn/start is the turn's only end", async () => {
    const { fake, it } = await retryStarting();
    fake.fireNotification("turn/completed", {
      turn: { id: "turn-retry", status: "completed" },
    });
    fake.releaseTurnStart();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fake.fireExit(1);
    const events = await rest(it);
    const ends = turnEnds(events);
    expect(ends).toHaveLength(1);
    expect(ends[0]).toMatchObject({ status: "completed" });
    // The exit finds no turn: it reports the exit, not a failed turn.
    expect(events.at(-1)?.kind).toBe("system_text");
  });

  it("close during a capacity retry's turn/start ends nothing later", async () => {
    const { session, fake, it } = await retryStarting();
    session.close();
    fake.releaseTurnStart(new Error("Session closed"));
    expect(turnEnds(await rest(it))).toHaveLength(0);
  });

  it("turn/completed during send's turn/start is the turn's only end", async () => {
    const { session, fake, it } = await bootstrapped();
    fake.holdTurnStart = true;
    const sent = session.send("quick");
    for (let i = 0; i < 100 && !fake.turnStartPending; i++)
      await Promise.resolve();
    expect(fake.turnStartPending).toBe(true);
    fake.fireNotification("turn/completed", {
      turn: { id: "turn-quick", status: "completed" },
    });
    fake.releaseTurnStart();
    await sent;
    fake.fireExit(1);
    const events = await rest(it);
    const ends = turnEnds(events);
    expect(ends).toHaveLength(1);
    expect(ends[0]).toMatchObject({ status: "completed" });
    expect(events.at(-1)?.kind).toBe("system_text");
  });
});

// Codex asks Isomux to refresh a ChatGPT token, and Isomux has no token
// store. The member needs to sign in again: the session says so with
// auth_needed, which brings the sign-in instructions, and its error states
// the problem only, as a message each reader words (tasks beb6089b,
// c37a7365).
describe("CodexSession ChatGPT token refresh request", () => {
  it("signals sign-in and states the problem as a message", async () => {
    const { fake, it } = await bootstrapped();
    await expectRejection(
      fake.fireServerRequest({
        id: "refresh-1",
        method: "account/chatgptAuthTokens/refresh",
      }),
      /./,
    );
    expectKind(await nextEvent(it, "auth_needed"), "auth_needed");
    const error = expectKind(await nextEvent(it, "refresh error"), "error");
    // A message each reader words; the sign-in instructions come with
    // auth_needed, so the error states only the problem.
    expect(error.message).toEqual(msg("systemEntries.codexTokenRefresh"));
  });
});

// ---------------------------------------------------------------------------
// Agent steers go into the running turn with turn/steer (task 85706f13,
// internal-docs/steer-delivery-design.md). Probed on codex 0.160 (2026-10-19):
// codex accepts the text only while expectedTurnId is the active turn, lets
// the running tool finish, and records the text as a userMessage item whose
// clientId is our clientUserMessageId. Acceptance is not delivery: an
// interrupt before the record drops the text.
// ---------------------------------------------------------------------------
describe("CodexSession steer (turn/steer)", () => {
  function turnStarted(fake: FakeCodexTransport, id: string): void {
    fake.fireNotification("turn/started", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id },
    });
  }
  function turnCompleted(fake: FakeCodexTransport, id: string): void {
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id, status: "completed" },
    });
  }
  function steerRequests(fake: FakeCodexTransport) {
    return fake.requests
      .filter((r) => r.method === "turn/steer")
      .map((r) => r.params as Record<string, unknown>);
  }
  function userMessage(
    method: "item/started" | "item/completed",
    fake: FakeCodexTransport,
    id: string,
    clientId: string | null,
  ): void {
    fake.fireNotification(method, {
      threadId: FIXTURE_THREAD_ID,
      item: {
        type: "userMessage",
        id,
        clientId,
        content: [{ type: "text", text: "x", text_elements: [] }],
      },
    });
  }

  it("the Codex backend delivers agent steers without aborting", () => {
    // The enqueue path reads this flag; without it every steer still aborts.
    expect(codexBackend.toolBoundaryDelivery).toBe(true);
  });

  it("steers the active turn, with that turn as the precondition and the steer id as client id", async () => {
    const { session, fake } = await bootstrapped();
    await session.send("first");
    turnStarted(fake, "turn-1");
    expect(await session.steer("hello from Sender", "steer-a")).toBe(true);
    turnCompleted(fake, "turn-1");

    // The next turn is the precondition now, not the first one.
    await session.send("second");
    turnStarted(fake, "turn-2");
    expect(await session.steer("again", "steer-b")).toBe(true);

    const reqs = steerRequests(fake);
    expect(reqs).toHaveLength(2);
    expect(reqs[0]).toMatchObject({
      threadId: FIXTURE_THREAD_ID,
      expectedTurnId: "turn-1",
      clientUserMessageId: "steer-a",
    });
    expect(reqs[1]).toMatchObject({
      expectedTurnId: "turn-2",
      clientUserMessageId: "steer-b",
    });
    const input = reqs[0].input as { type: string; text?: string }[];
    expect(
      input.some((i) => i.type === "text" && i.text === "hello from Sender"),
    ).toBe(true);
  });

  it("answers false with no request when no turn is active", async () => {
    const { session, fake } = await bootstrapped();
    // Before any turn.
    expect(await session.steer("early", "steer-a")).toBe(false);
    // After the turn ended.
    await session.send("first");
    turnStarted(fake, "turn-1");
    turnCompleted(fake, "turn-1");
    expect(await session.steer("late", "steer-b")).toBe(false);
    expect(steerRequests(fake)).toEqual([]);
  });

  it("answers false, never rejects, when codex refuses the steer", async () => {
    const { session, fake } = await bootstrapped();
    await session.send("first");
    turnStarted(fake, "turn-1");
    fake.turnSteerError = new Error(
      "expected active turn id turn-1 but found turn-2",
    );
    expect(await session.steer("hello", "steer-a")).toBe(false);
    // The refusal came from codex, not from a missing turn.
    expect(steerRequests(fake)).toHaveLength(1);
  });

  it("reports steer_delivered once, when codex records the steer it was given", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("first");
    turnStarted(fake, "turn-1");
    expect(await session.steer("hello", "steer-a")).toBe(true);

    // Not ours: no client id, and a client id this session never sent.
    userMessage("item/started", fake, "u-0", null);
    userMessage("item/started", fake, "u-1", "steer-zzz");
    // Ours: started, then completed - one event.
    userMessage("item/started", fake, "u-2", "steer-a");
    userMessage("item/completed", fake, "u-2", "steer-a");
    turnCompleted(fake, "turn-1");

    const delivered = expectKind(
      await nextEvent(it, "steer_delivered"),
      "steer_delivered",
    );
    expect(delivered.steerId).toBe("steer-a");
    // The next event is the turn's end: nothing for the foreign messages
    // before it, and no second steer_delivered.
    expectKind(await nextEvent(it, "turn_completed"), "turn_completed");
  });
});

// ---------------------------------------------------------------------------
// Input ids and settleInputs (task de7a5f14). turn/start answers with the
// turn before Codex writes the user's input (probe, Codex 0.170): the turn id
// names the input, and a turn of the stored thread that holds a userMessage
// item is a saved input.
// ---------------------------------------------------------------------------
describe("CodexSession input ids", () => {
  class NamingFake extends FakeCodexTransport {
    storedTurns: unknown[] = [];
    turnsListError: Error | null = null;
    private turnsStarted = 0;
    override request<T = unknown>(
      method: string,
      params?: unknown,
    ): Promise<T> {
      if (method === "turn/start") {
        void super.request(method, params);
        return Promise.resolve({
          turn: {
            id: `turn-${++this.turnsStarted}`,
            items: [],
            status: "inProgress",
            error: null,
          },
        } as T);
      }
      if (method === "thread/turns/list") {
        this.requests.push({ method, params });
        return this.turnsListError
          ? Promise.reject(this.turnsListError)
          : Promise.resolve({ data: this.storedTurns, nextCursor: null } as T);
      }
      return super.request<T>(method, params);
    }
  }

  // MUTANT: send returning nothing (dies on the receipt).
  it("names an input with the id of the turn turn/start answers", async () => {
    const fake = new NamingFake();
    const { session } = await bootstrapped(fake);
    const receipt: unknown = await session.send("one");
    expect(receipt).toEqual({ inputId: "turn-1" });
  });

  // MUTANTS: a listed turn counted without its user item (dies on turn-2);
  // every id answered (dies on turn-3).
  it("answers with the stored turns that hold the user's input", async () => {
    const fake = new NamingFake();
    fake.storedTurns = [
      {
        id: "turn-1",
        status: "completed",
        items: [
          {
            type: "userMessage",
            id: "item-u1",
            content: [{ type: "text", text: "one" }],
          },
          { type: "agentMessage", id: "item-a1", text: "ok" },
        ],
      },
      {
        id: "turn-2",
        status: "failed",
        items: [{ type: "agentMessage", id: "item-a2", text: "no input" }],
      },
    ];
    const { session } = await bootstrapped(fake);
    expect(await session.settleInputs!(["turn-1", "turn-2", "turn-3"])).toEqual(
      new Set(["turn-1"]),
    );
  });

  // MUTANT: a failed read answered as "none saved" (dies on null).
  it("cannot tell when the thread's turns cannot be read", async () => {
    const fake = new NamingFake();
    fake.turnsListError = new Error("app-server gone");
    const { session } = await bootstrapped(fake);
    expect(await session.settleInputs!(["turn-1"])).toBeNull();
  });

  // Every Send now on Codex waits for this answer, and Codex takes longer to
  // list more turns, so the newest turn must not cost the whole thread.
  // MUTANTS: the thread read from its oldest turn (dies on `served`); a read
  // that stops at the first page, or at the first turn found (both die on
  // turn-1).
  it("reads a long thread only as far back as the turns it is asked about", async () => {
    const total = 250;
    class LongThread extends NamingFake {
      served = 0;
      override request<T = unknown>(
        method: string,
        params?: unknown,
      ): Promise<T> {
        if (method !== "thread/turns/list")
          return super.request<T>(method, params);
        const { cursor, limit, sortDirection } = params as {
          cursor: string | null;
          limit: number;
          sortDirection: "asc" | "desc";
        };
        const from = Number(cursor ?? 0);
        const to = Math.min(from + limit, total);
        const data = Array.from({ length: to - from }, (_, i) => {
          const n = sortDirection === "desc" ? total - from - i : from + i + 1;
          // The newest turn was stopped before Codex wrote its input.
          const items = n === total ? [] : [{ type: "userMessage" }];
          return { id: `turn-${n}`, items };
        });
        this.served += data.length;
        return Promise.resolve({
          data,
          nextCursor: to < total ? String(to) : null,
        } as T);
      }
    }
    const fake = new LongThread();
    const { session } = await bootstrapped(fake);

    expect(await session.settleInputs!(["turn-250"])).toEqual(new Set());
    expect(await session.settleInputs!(["turn-249"])).toEqual(
      new Set(["turn-249"]),
    );
    expect(fake.served).toBeLessThan(total / 5);

    expect(
      await session.settleInputs!(["turn-250", "turn-249", "turn-1"]),
    ).toEqual(new Set(["turn-249", "turn-1"]));
    // A turn that Codex never stored: the whole thread is read, then "no".
    expect(await session.settleInputs!(["turn-999"])).toEqual(new Set());
  });
});
