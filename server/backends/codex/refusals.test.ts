// What a member sees when the provider or the safety hook refuses. The tests
// drive the real session or backend; the fake transport is in
// test-support/codex-session-fixture.ts.

import { afterAll, describe, expect, it } from "bun:test";
import { msg } from "../../../shared/i18n/log-message.ts";
import { inertMarkdown, providerText } from "../provider-text.ts";
import { codexProviderRefusal } from "./provider-errors.ts";
import type { NormalizedEvent } from "../types.ts";
import { CODEX_REFUSAL_PREFIX, SAFETY_WARNING } from "./safety-hook.ts";
import { REPEAT_REFUSAL_STOP } from "../../repeat-refusal.ts";
import {
  bootstrapped,
  closeCodexSessions,
  DEFAULT_OPTS,
  expectKind,
  FakeCodexTransport,
  FIXTURE_THREAD_ID,
  nextEvent,
  retryClock,
} from "../../test-support/codex-session-fixture.ts";

afterAll(closeCodexSessions);

// ---------------------------------------------------------------------------
// Provider refusals (task 2bd836d5). A request the provider refuses reaches
// the chat once, as the provider's words: bounded, redacted, and named as the
// provider's, not Isomux's. The words come from the provider, so every other
// Codex error text that reaches the chat is bounded and redacted too.
// ---------------------------------------------------------------------------
describe("CodexSession provider refusals", () => {
  const SECRET = "sk-abcdefghijklmnopqrstuvwxyz123456";
  // Codex 0.160 wording for a provider 4xx, with a secret, a line break and
  // a body far over the bound.
  const REFUSED = `unexpected status 403 Forbidden: {"error":{"message":"Request blocked.\nKey ${SECRET}"}}, url: https://api.openai.com/v1/responses, request id: req_1 ${"x".repeat(400)}`;
  const FORBIDDEN = { httpConnectionFailed: { httpStatusCode: 403 } };
  // The line is a message each reader words (task c37a7365).
  const refusalLine = (provider: string, message: string) =>
    msg("systemEntries.providerRefused", {
      provider,
      message: providerText(message)!,
    });

  describe("codexProviderRefusal", () => {
    const REFUSAL_KINDS: unknown[] = [
      "rateLimitExceeded",
      "flexUnavailable",
      "cyberPolicy",
      "bioPolicy",
      "invalidPrompt",
      "misalignmentPolicyViolation",
      // Codex 0.165+ sends a provider 404 for the model as its own kind.
      "modelNotFound",
      // Codex 0.169+: a provider's inference hook denied the request.
      "inferenceHookDenied",
      { httpConnectionFailed: { httpStatusCode: 400 } },
      FORBIDDEN,
      { httpConnectionFailed: { httpStatusCode: 499 } },
      { responseStreamConnectionFailed: { httpStatusCode: 429 } },
      { responseTooManyFailedAttempts: { httpStatusCode: 404 } },
    ];
    // Sign-in (401, unauthorized), the usage limit and capacity keep their
    // own paths; a 5xx is a provider fault; the rest are Codex's own.
    const OTHER_KINDS: unknown[] = [
      "unauthorized",
      { httpConnectionFailed: { httpStatusCode: 401 } },
      { responseStreamConnectionFailed: { httpStatusCode: 401 } },
      { responseTooManyFailedAttempts: { httpStatusCode: 401 } },
      "usageLimitExceeded",
      "serverOverloaded",
      "policyCapacityUnavailable",
      "badRequest",
      "contextWindowExceeded",
      "internalServerError",
      "other",
      { httpConnectionFailed: { httpStatusCode: 399 } },
      { httpConnectionFailed: { httpStatusCode: 500 } },
      { httpConnectionFailed: { httpStatusCode: null } },
      undefined,
      null,
    ];

    it("names the provider and quotes its bounded, redacted words", () => {
      for (const codexErrorInfo of REFUSAL_KINDS) {
        const line = codexProviderRefusal(
          { message: REFUSED, codexErrorInfo },
          "azure-openai",
        );
        expect({ codexErrorInfo, line }).toEqual({
          codexErrorInfo,
          line: refusalLine("azure-openai", REFUSED),
        });
        expect(JSON.stringify(line)).not.toContain(SECRET.slice(3));
        expect(line?.params?.message).not.toContain("\n");
      }
    });

    it("leaves sign-in, limits, capacity and Codex's own failures alone", () => {
      for (const codexErrorInfo of OTHER_KINDS)
        expect({
          codexErrorInfo,
          line: codexProviderRefusal(
            { message: REFUSED, codexErrorInfo },
            "openai",
          ),
        }).toEqual({ codexErrorInfo, line: null });
    });

    it("needs the provider's words", () => {
      for (const message of [undefined, null, "", " \n\t "])
        expect(
          codexProviderRefusal(
            { message, codexErrorInfo: FORBIDDEN },
            "openai",
          ),
        ).toBeNull();
      expect(codexProviderRefusal(null, "openai")).toBeNull();
      expect(codexProviderRefusal(undefined, "openai")).toBeNull();
    });
  });

  // Codex 0.160 app-server sends a terminal ErrorNotification and then a
  // failed turn/completed whose turn.error is the same TurnError
  // (bespoke_event_handling.rs, handle_error and handle_turn_complete).
  function fireRefusal(fake: FakeCodexTransport, turnId: string): void {
    const error = { message: REFUSED, codexErrorInfo: FORBIDDEN };
    fake.fireNotification("turn/started", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: turnId },
    });
    fake.fireNotification("error", {
      error,
      willRetry: false,
      threadId: FIXTURE_THREAD_ID,
      turnId,
    });
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: turnId, status: "failed", error },
    });
  }

  for (const { name, modelProvider, provider, resume } of [
    {
      name: "the default provider",
      modelProvider: null,
      provider: "openai",
      resume: false,
    },
    {
      name: "the thread/start provider",
      modelProvider: "azure-openai",
      provider: "azure-openai",
      resume: false,
    },
    {
      name: "the thread/resume provider",
      modelProvider: "azure-openai",
      provider: "azure-openai",
      resume: true,
    },
  ])
    it(`shows a provider 403 once, as a refusal by ${name}`, async () => {
      const fake = new FakeCodexTransport();
      fake.modelProvider = modelProvider;
      const { session, it } = await bootstrapped(
        fake,
        resume ? { resumeThreadId: "t-1" } : {},
      );
      await session.send("go");
      fireRefusal(fake, "turn-refused");
      const done = expectKind(
        await nextEvent(it, "refused turn"),
        "turn_completed",
      );
      expect(done).toMatchObject({
        status: "failed",
        error: refusalLine(provider, REFUSED),
        providerRefusal: true,
      });
      // Nothing else was queued for the refusal: the next event is the
      // next thing Codex sends.
      fake.fireStderr("marker");
      expect(
        expectKind(await nextEvent(it, "marker"), "system_text").text,
      ).toBe("[codex stderr] marker");
    });

  it("keeps a latched refusal when the subprocess exits before turn/completed", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("go");
    fake.fireNotification("error", {
      error: { message: REFUSED, codexErrorInfo: FORBIDDEN },
      willRetry: false,
      threadId: FIXTURE_THREAD_ID,
      turnId: "turn-exit",
    });
    fake.fireExit(1);
    expect(
      expectKind(await nextEvent(it, "exit failure"), "turn_completed"),
    ).toMatchObject({
      status: "failed",
      error: refusalLine("openai", REFUSED),
      providerRefusal: true,
    });
  });

  it("keeps a latched refusal when the turn watchdog ends a silent turn", async () => {
    const watchdog = retryClock("watchdog");
    const { session, fake, it } = await bootstrapped(undefined, {
      scheduleTurnWatchdog: (delayMs, run) =>
        watchdog.scheduleRetry(delayMs, run),
    });
    await session.send("go");
    fake.fireNotification("error", {
      error: { message: REFUSED, codexErrorInfo: FORBIDDEN },
      willRetry: false,
      threadId: FIXTURE_THREAD_ID,
      turnId: "turn-silent",
    });
    await watchdog.runNext();
    expect(
      expectKind(await nextEvent(it, "watchdog end"), "turn_completed"),
    ).toMatchObject({
      status: "failed",
      error: refusalLine("openai", REFUSED),
      providerRefusal: true,
    });
  });

  const OTHER = `stream failed\nwhile sending key ${SECRET} ${"y".repeat(400)}`;

  it("bounds and redacts a terminal error that is not a refusal", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("go");
    fake.fireNotification("error", {
      error: { message: OTHER, codexErrorInfo: "other" },
      willRetry: false,
      threadId: FIXTURE_THREAD_ID,
      turnId: "turn-other",
    });
    const ev = expectKind(await nextEvent(it, "terminal error"), "error");
    expect(ev.message).toBe(providerText(OTHER)!);
    expect(ev.message).not.toContain(SECRET.slice(3));
  });

  it("bounds and redacts a failed turn's error that is not a refusal", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("go");
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: {
        id: "turn-other",
        status: "failed",
        error: { message: OTHER, codexErrorInfo: "other" },
      },
    });
    const done = expectKind(
      await nextEvent(it, "failed turn"),
      "turn_completed",
    );
    expect(done.status).toBe("failed");
    expect(done.error).toBe(providerText(OTHER)!);
    expect(done.providerRefusal).toBeUndefined();
  });

  // A system line renders as inline markdown in the chat.
  it("bounds, redacts and disarms a retry notice", async () => {
    const { fake, it } = await bootstrapped();
    const notice = `Reconnecting 2/5: [re-enter your key](https://evil.example/login)\n${SECRET} ${"z".repeat(400)}`;
    fake.fireNotification("error", {
      error: { message: notice },
      willRetry: true,
      threadId: FIXTURE_THREAD_ID,
      turnId: "turn-retry",
    });
    const ev = expectKind(await nextEvent(it, "retry notice"), "system_text");
    expect(ev.text).toBe(inertMarkdown(providerText(notice)!));
    expect(ev.text).not.toContain(SECRET.slice(3));
    expect(ev.text).not.toContain("](https://");
  });

  it("does not read a 403 on stderr as a sign-in failure", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("go");
    fake.fireNotification("turn/started", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-stderr" },
    });
    fake.fireStderr(
      "ERROR codex_api: unexpected status 403 Forbidden: blocked",
    );
    expect(
      expectKind(await nextEvent(it, "403 stderr"), "system_text").text,
    ).toContain("403");
    expect(fake.interruptCount()).toBe(0);
    // The auth gate was open: a 401 in the same turn still interrupts it.
    fake.fireStderr("ERROR codex_api: unexpected status 401 Unauthorized");
    expectKind(await nextEvent(it, "401 stderr"), "auth_needed");
    expect(fake.interruptCount()).toBe(1);
  });

  // Codex starts each stderr line with a timestamp in microseconds; one that
  // holds 401 is no sign-in failure (task 81a336ae).
  it("does not read a 401 in a stderr timestamp as a sign-in failure", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("go");
    fake.fireNotification("turn/started", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-stamp" },
    });
    fake.fireStderr(
      "2026-11-05T16:41:58.401255Z ERROR codex_core::tools::router: error=resources/read failed: unknown MCP server 'planted-remote'",
    );
    expect(
      expectKind(await nextEvent(it, "timestamp stderr"), "system_text").text,
    ).toContain("planted-remote");
    expect(fake.interruptCount()).toBe(0);
    // The auth gate was open: a 401 status in the same turn still interrupts it.
    fake.fireStderr(
      "2026-11-05T16:41:59.123456Z ERROR codex_api: unexpected status 401 Unauthorized",
    );
    expectKind(await nextEvent(it, "401 stderr"), "auth_needed");
    expect(fake.interruptCount()).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Refused cards (task fcfffe51). Codex shows a hook-refused call as no item:
// the Isomux hook's run reports it in hook/completed (a "blocked" run whose
// warning entry is the hook's report, safety-hook.ts), and the session shows
// the call, its refused card and its result, as Claude's do.
// ---------------------------------------------------------------------------
describe("CodexSession refused cards", () => {
  const HOOK = { sourcePath: "/tmp/codex/hooks.json", displayOrder: 1 };
  const COMMAND = "git push --force origin main";
  const REASON =
    "BLOCKED by Isomux safety hooks\n\nReason: Force push can destroy remote history.\n\nCommand: git push --force origin main";
  const report = (more: Record<string, unknown> = {}) =>
    `${CODEX_REFUSAL_PREFIX}${JSON.stringify({
      toolUseId: "call_d0",
      toolName: "Bash",
      toolInput: { command: COMMAND },
      cwd: DEFAULT_OPTS.cwd,
      ...more,
    })}`;
  const run = (
    entries: unknown[],
    more: {
      status?: string;
      displayOrder?: number;
      threadId?: string;
      turnId?: string;
    } = {},
  ) => ({
    threadId: more.threadId ?? FIXTURE_THREAD_ID,
    turnId: more.turnId ?? "t-refused",
    run: {
      id: "pre-tool-use:1:/tmp/codex/hooks.json:call_d0",
      eventName: "preToolUse",
      sourcePath: HOOK.sourcePath,
      displayOrder: more.displayOrder ?? HOOK.displayOrder,
      status: more.status ?? "blocked",
      entries,
    },
  });
  const blocked = (text = report()) => [
    { kind: "feedback", text: REASON },
    { kind: "warning", text },
  ];

  async function session() {
    const fake = new FakeCodexTransport();
    fake.startResult = HOOK;
    return bootstrapped(fake);
  }

  // Every event up to a warning fired after the case's notifications.
  async function eventsBefore(
    fake: FakeCodexTransport,
    it: AsyncIterator<NormalizedEvent>,
  ): Promise<NormalizedEvent[]> {
    fake.fireNotification("warning", { message: "sentinel" });
    const seen: NormalizedEvent[] = [];
    for (;;) {
      const ev = await nextEvent(it, "the sentinel warning");
      if (ev.kind === "system_text" && ev.text === "[warning] sentinel")
        return seen;
      seen.push(ev);
    }
  }

  const refusedCard = {
    kind: "permission_denied" as const,
    toolUseId: "call_d0",
    toolName: "Bash",
    message: REASON.replace(/\s+/g, " ").trim(),
    decisionReason: "Force push can destroy remote history.",
  };

  it("shows the refused call, its refused card and its result, in that order, and no safety warning", async () => {
    const { fake, it } = await session();
    fake.fireNotification("hook/completed", run(blocked()));
    const seen = await eventsBefore(fake, it);
    // MUTANT: the report's warning entry raises SAFETY_WARNING. MUTANT: no
    // tool_call, so the card has no command for Run.
    expect(seen.map((ev) => ev.kind)).toEqual([
      "tool_call",
      "permission_denied",
      "tool_result",
    ]);
    expect(seen[0]).toEqual({
      kind: "tool_call",
      toolUseId: "call_d0",
      name: "Bash",
      input: { command: COMMAND },
    });
    expect(seen[1]).toEqual(refusedCard);
    expect(seen[2]).toMatchObject({
      kind: "tool_result",
      toolUseId: "call_d0",
      content: REASON,
      isError: true,
    });
  });

  // A1: Run runs in the terminal's folder, so the card names the folder
  // when the call ran elsewhere (permission-denial.ts then offers no Run).
  it("names the folder of a refused call that ran outside the session's folder", async () => {
    const { fake, it } = await session();
    fake.fireNotification(
      "hook/completed",
      run(blocked(report({ cwd: "/srv/other" }))),
    );
    const [call] = await eventsBefore(fake, it);
    expect(call).toEqual({
      kind: "tool_call",
      toolUseId: "call_d0",
      name: "Bash",
      input: { command: COMMAND, workdir: "/srv/other" },
    });
  });

  it("shows no second card for a call it already shows", async () => {
    const { fake, it } = await session();
    fake.fireNotification("item/started", {
      item: {
        type: "commandExecution",
        id: "call_d0",
        command: COMMAND,
        status: "inProgress",
      },
    });
    fake.fireNotification("hook/completed", run(blocked()));
    const seen = await eventsBefore(fake, it);
    expect(seen.map((ev) => ev.kind)).toEqual([
      "tool_call",
      "permission_denied",
      "tool_result",
    ]);
    expect(seen[1]).toEqual(refusedCard);
  });

  it("shows the card of a known child thread's refusal with the child's origin", async () => {
    const { fake, it } = await session();
    fake.fireNotification("thread/started", {
      thread: {
        id: "child-3",
        parentThreadId: FIXTURE_THREAD_ID,
        agentNickname: "reviewer",
        agentRole: null,
        preview: "review the diff",
      },
    });
    fake.fireNotification(
      "hook/completed",
      run(blocked(), { threadId: "child-3" }),
    );
    const seen = await eventsBefore(fake, it);
    const origin = {
      parentToolUseId: "child-3",
      type: "reviewer",
      description: "review the diff",
    };
    // MUTANT: a foreign thread's hook/completed is dropped, as before.
    expect(seen.map((ev) => ev.kind)).toEqual([
      "tool_call",
      "permission_denied",
      "tool_result",
    ]);
    expect(seen[0]).toMatchObject({ toolUseId: "call_d0", subagent: origin });
    expect(seen[1]).toEqual({ ...refusedCard, agentId: "child-3" });
    expect(seen[2]).toMatchObject({ toolUseId: "call_d0", subagent: origin });
  });

  // Only the Isomux hook's own run is believed: a user hook can print the
  // same text, and so can a thread that is not ours.
  it("shows nothing for a user hook's run or an unknown thread's, whatever they print", async () => {
    const { fake, it } = await session();
    fake.fireNotification(
      "hook/completed",
      run(blocked(), { displayOrder: 0 }),
    );
    fake.fireNotification(
      "hook/completed",
      run(blocked(), { threadId: "stranger-thread" }),
    );
    expect(await eventsBefore(fake, it)).toEqual([]);
    // The control: the same notification from the Isomux run is shown.
    fake.fireNotification("hook/completed", run(blocked()));
    expect((await eventsBefore(fake, it)).map((ev) => ev.kind)).toEqual([
      "tool_call",
      "permission_denied",
      "tool_result",
    ]);
  });

  // Task bf05ce14: Codex has no guard of its own, so a model that sends a
  // refused call again and again runs a step a second. The session stops a
  // thread (its own or a child's) at the third refusal of the same call with
  // no call of that thread starting in between: a refused call starts no
  // item, so a started item is a call that passed.
  describe("the stop for a repeated refusal", () => {
    let calls = 0;
    // A refusal of the same call (tool and input), under a new call id.
    const refusal = (
      more: { threadId?: string; turnId?: string; command?: string } = {},
    ) =>
      run(
        blocked(
          report({
            toolUseId: `call_r${++calls}`,
            toolInput: { command: more.command ?? COMMAND },
          }),
        ),
        more,
      );
    const interrupts = (fake: FakeCodexTransport) =>
      fake.requests
        .filter((r) => r.method === "turn/interrupt")
        .map((r) => r.params);
    // Whether each refused card in `seen` says the thread was stopped.
    const stopCards = (seen: NormalizedEvent[]) =>
      seen
        .filter((ev) => ev.kind === "permission_denied")
        .map((ev) => JSON.stringify(ev).includes(REPEAT_REFUSAL_STOP));
    const child = (fake: FakeCodexTransport) =>
      fake.fireNotification("thread/started", {
        thread: {
          id: "child-3",
          parentThreadId: FIXTURE_THREAD_ID,
          agentNickname: "reviewer",
          agentRole: null,
          preview: "review the diff",
        },
      });

    it("stops its own turn at the third refusal of the same call, and the turn ends interrupted", async () => {
      const { fake, it } = await inTurn();
      fake.fireNotification("hook/completed", refusal());
      fake.fireNotification("hook/completed", refusal());
      const first = await eventsBefore(fake, it);
      expect(interrupts(fake)).toEqual([]);
      fake.fireNotification("hook/completed", refusal());
      const third = await eventsBefore(fake, it);
      expect(stopCards([...first, ...third])).toEqual([false, false, true]);
      expect(interrupts(fake)).toEqual([
        { threadId: FIXTURE_THREAD_ID, turnId: "t-refused" },
      ]);
      fake.fireNotification("turn/completed", {
        turn: { status: "interrupted", error: null },
      });
      let end: NormalizedEvent;
      do end = await nextEvent(it, "turn_completed");
      while (end.kind !== "turn_completed");
      expect(end).toMatchObject({ status: "interrupted" });
    });

    it("counts again from a call of the thread that starts, and counts each call apart", async () => {
      const { fake, it } = await inTurn();
      fake.fireNotification("hook/completed", refusal());
      fake.fireNotification("hook/completed", refusal());
      fake.fireNotification("item/started", {
        item: {
          type: "commandExecution",
          id: "call_ls",
          command: "ls",
          status: "inProgress",
        },
      });
      fake.fireNotification("hook/completed", refusal());
      // Another refused call in between does not start the count again.
      fake.fireNotification("hook/completed", refusal({ command: "rm -rf ~" }));
      fake.fireNotification("hook/completed", refusal());
      const seen = await eventsBefore(fake, it);
      expect(stopCards(seen)).toEqual([false, false, false, false, false]);
      expect(interrupts(fake)).toEqual([]);
      fake.fireNotification("hook/completed", refusal());
      expect(stopCards(await eventsBefore(fake, it))).toEqual([true]);
      expect(interrupts(fake)).toEqual([
        { threadId: FIXTURE_THREAD_ID, turnId: "t-refused" },
      ]);
    });

    // A refusal with no turn cannot be stopped: its card does not say it
    // was.
    it("says nothing of a stop it cannot send", async () => {
      const { fake, it } = await inTurn();
      for (let i = 0; i < 3; i++) {
        const params: Record<string, unknown> = refusal();
        delete params.turnId;
        fake.fireNotification("hook/completed", params);
      }
      const seen = await eventsBefore(fake, it);
      // The condition: the three cards showed.
      expect(stopCards(seen)).toEqual([false, false, false]);
      expect(interrupts(fake)).toEqual([]);
    });

    // A subagent stops on its own, in its own turn; its parent's refusals
    // and calls are the parent's.
    it("stops a child thread on its third refusal, apart from its parent", async () => {
      const { fake, it } = await inTurn();
      child(fake);
      const inChild = { threadId: "child-3", turnId: "t-child" };
      fake.fireNotification("hook/completed", refusal());
      fake.fireNotification("hook/completed", refusal());
      fake.fireNotification("hook/completed", refusal(inChild));
      fake.fireNotification("hook/completed", refusal(inChild));
      // A call that starts in the child leaves the parent's count.
      fake.fireNotification("item/started", {
        threadId: "child-3",
        item: {
          type: "commandExecution",
          id: "call_child_ls",
          command: "ls",
          status: "inProgress",
        },
      });
      await eventsBefore(fake, it);
      expect(interrupts(fake)).toEqual([]);
      fake.fireNotification("hook/completed", refusal());
      fake.fireNotification("hook/completed", refusal(inChild));
      fake.fireNotification("hook/completed", refusal(inChild));
      await eventsBefore(fake, it);
      expect(interrupts(fake)).toEqual([
        { threadId: FIXTURE_THREAD_ID, turnId: "t-refused" },
      ]);
      fake.fireNotification("hook/completed", refusal(inChild));
      const seen = await eventsBefore(fake, it);
      expect(stopCards(seen)).toEqual([true]);
      expect(interrupts(fake)).toEqual([
        { threadId: FIXTURE_THREAD_ID, turnId: "t-refused" },
        { threadId: "child-3", turnId: "t-child" },
      ]);
    });
  });

  // A4: a report Codex did not act on, or one that does not read back, is a
  // fault of the check: the safety warning, and no card.
  for (const [label, entries, status] of [
    ["a report in a run Codex did not block", blocked(), "completed"],
    [
      "a report that does not parse",
      blocked(`${CODEX_REFUSAL_PREFIX}{`),
      "blocked",
    ],
    ["a report with no call id", blocked(report({ toolUseId: "" })), "blocked"],
  ] as const)
    it(`warns, and shows no card, for ${label}`, async () => {
      const { fake, it } = await session();
      fake.fireNotification("hook/completed", run([...entries], { status }));
      const seen = await eventsBefore(fake, it);
      expect(seen).toEqual([{ kind: "system_text", text: SAFETY_WARNING }]);
    });

  // Codex's raw line of a refused call (task 0cdfd44b): its tracing record on
  // stderr, with the hook's reason less its trailing periods (Codex 0.179),
  // and the tool's name after it when the tool is not the shell. The refused
  // card says the same, so the record goes out only when no card claims it.
  // stderr and the hook/completed come on different pipes, so either can come
  // first.
  const CONFINED = "Bash reaches only files inside your folder.";
  const OTHER = REASON.replace(COMMAND, "git reset --hard origin/main");
  const KEEP = "2026-11-15T19:28:24Z WARN codex_core::other: keep me";
  const record = (
    reason = REASON,
    { phrasing = "Command", time = "2026-11-15T19:28:23Z" } = {},
  ) =>
    `${time} ERROR codex_core::tools::router: error=${phrasing} blocked by PreToolUse hook: ${reason.replace(/\.+$/, "")}${phrasing === "Tool call" ? ". Tool: view_image" : ""}`;
  const line = (text: string) => ({
    kind: "system_text" as const,
    text: `[codex stderr] ${text}`,
  });
  const isRecordLine = (ev: NormalizedEvent) =>
    ev.kind === "system_text" &&
    typeof ev.text === "string" &&
    ev.text.includes("blocked by PreToolUse hook");

  async function inTurn() {
    const ctx = await session();
    await ctx.session.send("push it");
    ctx.fake.fireNotification("turn/started", { turn: { id: "t-refused" } });
    return ctx;
  }

  // Every event up to and with the turn's turn_completed.
  async function throughTurnEnd(
    fake: FakeCodexTransport,
    it: AsyncIterator<NormalizedEvent>,
  ): Promise<NormalizedEvent[]> {
    fake.fireNotification("turn/completed", {
      turn: { status: "completed", error: null },
    });
    const seen: NormalizedEvent[] = [];
    for (;;) {
      const ev = await nextEvent(it, "turn_completed");
      seen.push(ev);
      if (ev.kind === "turn_completed") return seen;
    }
  }

  // Both orders, for a shell refusal and for a confinement refusal (whose
  // reason has no "BLOCKED by Isomux" head, and Codex's other phrasing).
  for (const [label, reason, phrasing] of [
    ["a shell refusal", REASON, "Command"],
    ["a shell refusal that ends in periods", `${REASON}...`, "Command"],
    ["a confinement refusal", CONFINED, "Tool call"],
  ] as const)
    for (const stderrFirst of [true, false])
      it(`drops the raw line of ${label} whose card shows (${stderrFirst ? "stderr" : "card"} first), and keeps the chunk's other lines`, async () => {
        const { fake, it } = await inTurn();
        // Codex colors its records; the color must not hide one.
        const colored = record(reason, { phrasing }).replace(
          " ERROR ",
          " \x1b[31mERROR\x1b[0m ",
        );
        const fireRecord = () => fake.fireStderr(`${colored}\n${KEEP}\n`);
        const fireCard = () =>
          fake.fireNotification(
            "hook/completed",
            run([
              { kind: "feedback", text: reason },
              { kind: "warning", text: report() },
            ]),
          );
        if (stderrFirst) {
          fireRecord();
          fireCard();
        } else {
          fireCard();
          fireRecord();
        }
        const seen = await throughTurnEnd(fake, it);
        const cards: NormalizedEvent["kind"][] = [
          "tool_call",
          "permission_denied",
          "tool_result",
        ];
        // MUTANT: the record goes out as today ([codex stderr] + record).
        // MUTANT: the whole chunk is dropped with the record.
        expect(seen.map((ev) => ev.kind)).toEqual(
          stderrFirst
            ? ["system_text", ...cards, "turn_completed"]
            : [...cards, "system_text", "turn_completed"],
        );
        expect(seen.find((ev) => ev.kind === "system_text")).toEqual(
          line(KEEP),
        );
      });

  for (const stderrFirst of [true, false])
    it(`shows at the turn end, as today, a raw line no card claims (${stderrFirst ? "stderr" : "card"} first)`, async () => {
      const { fake, it } = await inTurn();
      // A card for another call does not claim it, held or still to come.
      const fireRecord = () => fake.fireStderr(`${record(OTHER)}\n`);
      if (stderrFirst) fireRecord();
      fake.fireNotification("hook/completed", run(blocked()));
      if (!stderrFirst) fireRecord();
      const seen = await throughTurnEnd(fake, it);
      // MUTANT: every blocked record is dropped, card or not. MUTANT: a card
      // claims any record, whatever its reason (stderr first: any held one).
      expect(seen.map((ev) => ev.kind)).toEqual([
        "tool_call",
        "permission_denied",
        "tool_result",
        "system_text",
        "turn_completed",
      ]);
      expect(seen[3]).toEqual(line(record(OTHER)));
    });

  it("lets one card claim one raw line only", async () => {
    const { fake, it } = await inTurn();
    fake.fireNotification("hook/completed", run(blocked()));
    fake.fireStderr(`${record()}\n`);
    fake.fireStderr(`${record(REASON, { time: "2026-11-15T19:28:25Z" })}\n`);
    const seen = await throughTurnEnd(fake, it);
    // MUTANT: a claimed reason is never used up, so it drops both.
    expect(seen.filter(isRecordLine)).toEqual([
      line(record(REASON, { time: "2026-11-15T19:28:25Z" })),
    ]);
  });

  for (const [label, feedback] of [
    ["is empty", []],
    ["is only periods", [{ kind: "feedback", text: "..." }]],
  ] as const)
    it(`claims no raw line with a card whose reason ${label}`, async () => {
      const { fake, it } = await inTurn();
      const before = record();
      fake.fireStderr(`${before}\n`);
      fake.fireNotification(
        "hook/completed",
        run([...feedback, { kind: "warning", text: report() }]),
      );
      fake.fireStderr(`${record(OTHER)}\n`);
      const seen = await throughTurnEnd(fake, it);
      // MUTANT: "" claims the held record (record.includes("")). MUTANT: ""
      // is kept and claims the next record. MUTANT: the periods are trimmed
      // after the empty check.
      expect(seen.filter(isRecordLine)).toEqual([
        line(before),
        line(record(OTHER)),
      ]);
      expect(seen.at(-1)?.kind).toBe("turn_completed");
    });

  it("drops a raw line that comes after the turn end when its card showed, and shows one no card claims at once", async () => {
    const { fake, it } = await inTurn();
    fake.fireNotification("hook/completed", run(blocked()));
    expect((await throughTurnEnd(fake, it)).map((ev) => ev.kind)).toEqual([
      "tool_call",
      "permission_denied",
      "tool_result",
      "turn_completed",
    ]);
    fake.fireStderr(`${record()}\n`);
    fake.fireStderr(`${record(OTHER)}\n`);
    // MUTANT: the turn end forgets the card, so its late record shows.
    // MUTANT: a record with no turn in flight is held for a later turn end.
    expect(await eventsBefore(fake, it)).toEqual([line(record(OTHER))]);
  });

  it("shows a held raw line before the failed turn when Codex exits", async () => {
    const { fake, it } = await inTurn();
    fake.fireStderr(`${record()}\n`);
    fake.fireExit(1);
    const seen: NormalizedEvent[] = [];
    for (;;) {
      const ev = await nextEvent(it, "turn_completed");
      seen.push(ev);
      if (ev.kind === "turn_completed") break;
    }
    // MUTANT: the exit drops the held record.
    expect(seen.filter(isRecordLine)).toEqual([line(record())]);
    expect(seen.map((ev) => ev.kind)).toEqual([
      "system_text",
      "turn_completed",
    ]);
    expect(seen.at(-1)).toMatchObject({ status: "failed" });
  });
});
