// What a schedule run writes for a person: its log lines and its failure reason,
// stored in English and worded for each reader.

import { describe, it, expect, afterEach } from "bun:test";
import { FakeBackend, type FakeSessionConfig } from "./fake-backend.ts";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import type { NormalizedEvent } from "../backends/types.ts";
import {
  createMember,
  deleteUserById,
  getUserById,
  updateUserById,
} from "../users.ts";
import { tmpdir } from "os";
import {
  translatorFor,
  type MessageKey,
  type ParamsFor,
} from "../../shared/i18n/translate.ts";
import { localizeLogParts, msg } from "../../shared/i18n/log-message.ts";
import { LocalizedError } from "../localized-error.ts";
import { expectWorded, expectWordedText } from "./worded.ts";
import type { SupportedLanguageCode } from "../../shared/languages.ts";
import type { CronjobRun, LogEntry } from "../../shared/types.ts";
import { createCronjobManager } from "../cronjob-manager.ts";
import {
  type AddCronjobInput,
  capture,
  baseDeps,
  intervalInput,
  waitFor,
  fakeScheduler,
  type CronDeps,
  FIXED_NOW,
} from "./cronjob-manager-fixture.ts";

// What a schedule run writes for a person is stored in English and carries a
// message each reader words in their own language (task c37a7365; before it,
// the typist's or the schedule owner's language, task beb6089b). The API
// answer stays English (ruling 2).
describe("CronjobManager run text in each reader's language", () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  });

  let made = 0;
  function member(language: SupportedLanguageCode | null) {
    const r = createMember(`Cron I18n ${process.pid} ${++made}`, {
      role: "member",
    });
    if (!r.ok) throw new Error(r.error);
    cleanups.push(() => deleteUserById(r.user.id));
    const u = updateUserById(r.user.id, { language });
    if (!u.ok) throw new Error(u.error);
    return { id: r.user.id, name: r.user.name };
  }

  // Two typists, one line: the same English text and message, which a
  // Spanish reader reads in Spanish.
  function expectSameWordedLine(
    first: LogEntry | undefined,
    second: LogEntry | undefined,
    path: string,
  ) {
    expect(first).toBeDefined();
    const { content, message } = first!;
    expect(content).toContain(path);
    expect(second?.content).toBe(content);
    expect(second?.message).toEqual(message);
    expect(localizeLogParts(translatorFor("en"), message)).toBe(content);
    const spanish = localizeLogParts(translatorFor("es"), message);
    expect(spanish).toContain(path);
    expect(spanish).not.toBe(content);
  }

  // A completed run in its own cwd, ready for a follow-up or an edit.
  async function completedRun(over: Partial<AddCronjobInput> = {}) {
    const root = mkdtempSync(join(tmpdir(), "isomux-cron-i18n-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const cwd = join(root, "work");
    mkdirSync(cwd);
    const fake = new FakeBackend({
      session: { onSend: (_t, _a, s) => s.completeTurn({ text: "done" }) },
    });
    const { events, sink } = capture();
    const mgr = createCronjobManager(
      baseDeps({ resolveBackend: () => fake, eventSink: sink }),
    );
    const job = mgr.addCronjob({ ...intervalInput("I18nRun"), cwd, ...over });
    const run = mgr.runCronjobNow(job.id, "Nil")!;
    await waitFor(
      () => mgr.findRun(job.id, run.id)?.status === "completed",
      "run completed",
    );
    const errors = () =>
      events.flatMap((event) =>
        event.type === "log_entry" && event.entry.kind === "error"
          ? [event.entry]
          : [],
      );
    const leaf = () => {
      const r = mgr.findRun(job.id, run.id)!;
      return r.currentSessionId ?? r.rootSessionId;
    };
    return { fake, mgr, job, run, cwd, errors, events, leaf };
  }

  // A run log has no sign-in card and no /clear (task 1492e688): a signed-out
  // or rejected run gets the run hint of its engine.
  const runHintCases: Array<{
    engine: string;
    job: Partial<AddCronjobInput>;
    expectHint: (entry: LogEntry | undefined) => void;
  }> = [
    {
      engine: "Claude",
      job: {},
      expectHint: (entry) =>
        expectWorded(entry, "systemEntries.scheduleRun.signIn", {
          provider: "Claude",
        }),
    },
    {
      engine: "Codex",
      job: {
        agentType: "codex",
        modelFamily: "gpt-test-cron",
        effort: "high",
        permissionMode: "never",
        codexSandbox: "read-only",
      },
      expectHint: (entry) =>
        expectWorded(entry, "systemEntries.scheduleRun.signIn", {
          provider: "Codex",
        }),
    },
    {
      engine: "OpenCode",
      job: { agentType: "opencode", modelFamily: "gate/gate-model" },
      expectHint: (entry) =>
        expectWorded(entry, "systemEntries.scheduleRun.signInOpenCode"),
    },
  ];
  for (const { engine, job: over, expectHint } of runHintCases) {
    it(`stores the ${engine} run's sign-in hint in English, worded for each reader`, async () => {
      const owner = member("es");
      const fake = new FakeBackend({
        session: {
          onSend: (_t, _a, s) =>
            s.pushAll([
              { kind: "auth_needed" },
              { kind: "turn_completed", status: "failed" },
            ]),
        },
      });
      const { events, sink } = capture();
      const mgr = createCronjobManager(
        baseDeps({ resolveBackend: () => fake, eventSink: sink }),
      );
      const job = mgr.addCronjob({
        ...intervalInput(`I18nHint ${engine}`),
        username: owner.name,
        userId: owner.id,
        ...over,
      });
      const run = mgr.runCronjobNow(job.id, owner.name)!;
      try {
        await waitFor(
          () => mgr.findRun(job.id, run.id)?.status !== "running",
          "run ended",
        );
        expect(mgr.findRun(job.id, run.id)?.status).toBe("failed");
        const entries = events.flatMap((event) =>
          event.type === "log_entry" ? [event.entry] : [],
        );
        const last = entries.at(-1);
        // The ENABLING CONDITION: the owner reads Spanish, so an owner-worded
        // hint would put Spanish in the stored text.
        expect(getUserById(owner.id)?.language).toBe("es");
        expectHint(last);
        expect(entries.filter((e) => e.content === last?.content)).toHaveLength(
          1,
        );
      } finally {
        fake.sessions.forEach((session) => session.close());
      }
    });
  }

  // The run's own lines that agent-manager also writes - a denied tool call,
  // a compaction, a stream failure - are the same messages, not English
  // literals every reader sees.
  it("stores a denied tool call, a compaction and a stream error as messages", async () => {
    const fake = new FakeBackend({
      session: {
        onSend: (_t, _a, s) => {
          s.pushAll([
            {
              kind: "permission_denied",
              toolUseId: "tool-1",
              toolName: "Bash",
              message: "not allowed here",
            },
            { kind: "compacted", summary: "kept the plan" },
          ]);
          s.failStream(new Error("ECONNRESET"));
        },
      },
    });
    const { events, sink } = capture();
    const mgr = createCronjobManager(
      baseDeps({ resolveBackend: () => fake, eventSink: sink }),
    );
    const job = mgr.addCronjob(intervalInput("I18nRunLines"));
    const run = mgr.runCronjobNow(job.id, "Nil")!;
    try {
      await waitFor(
        () => mgr.findRun(job.id, run.id)?.status === "failed",
        "run failed",
      );
      const entries = events.flatMap((event) =>
        event.type === "log_entry" ? [event.entry] : [],
      );
      const english = translatorFor("en").t;
      const find = (text: string) => entries.find((e) => e.content === text);
      const denied = english("systemEntries.toolCallDeniedWithReason", {
        tool: "Bash",
        reason: "not allowed here",
      });
      const compacted = english("systemEntries.contextCompacted", {
        summary: "kept the plan",
      });
      const streamError = english("systemEntries.streamError", {
        error: "ECONNRESET",
      });
      // The ENABLING CONDITION: the run wrote all three lines, in English.
      expect(entries.map((e) => e.content)).toEqual(
        expect.arrayContaining([denied, compacted, streamError]),
      );
      expectWorded(find(denied), "systemEntries.toolCallDeniedWithReason", {
        tool: "Bash",
        reason: "not allowed here",
      });
      expectWorded(find(compacted), "systemEntries.contextCompacted", {
        summary: "kept the plan",
      });
      expectWorded(find(streamError), "systemEntries.streamError", {
        error: "ECONNRESET",
      });
    } finally {
      fake.sessions.forEach((session) => session.close());
    }
  });

  // Task 62a7fe97: a background agent's report rides on its settle
  // breadcrumb, so a cron run transcript keeps it as the agent chat does.
  it("keeps a background agent's report on its settle breadcrumb", async () => {
    const REPORT = "## Verdict\n\nFine.";
    const fake = new FakeBackend({
      session: {
        onSend: (_t, _a, s) => {
          s.pushAll([
            {
              kind: "task_lifecycle",
              phase: "completed",
              taskId: "a1",
              label: "agent settled",
              report: REPORT,
            },
            {
              kind: "task_lifecycle",
              phase: "completed",
              taskId: "b1",
              label: "command settled",
            },
            { kind: "turn_completed", status: "completed" },
          ]);
        },
      },
    });
    const { events, sink } = capture();
    const mgr = createCronjobManager(
      baseDeps({ resolveBackend: () => fake, eventSink: sink }),
    );
    const job = mgr.addCronjob(intervalInput("TaskReport"));
    const run = mgr.runCronjobNow(job.id, "Nil")!;
    try {
      await waitFor(
        () => mgr.findRun(job.id, run.id)?.status === "completed",
        "run completed",
      );
      const taskEvents = events.flatMap((event) =>
        event.type === "log_entry" && event.entry.metadata?.taskEvent
          ? [event.entry.metadata.taskEvent]
          : [],
      );
      expect(taskEvents).toEqual([
        { taskId: "a1", phase: "completed", report: REPORT },
        { taskId: "b1", phase: "completed" },
      ]);
    } finally {
      fake.sessions.forEach((session) => session.close());
    }
  });

  it("stores a follow-up's missing cwd once for every typist, and answers the API in English", async () => {
    const { mgr, job, run, cwd, errors } = await completedRun();
    rmSync(cwd, { recursive: true });
    const english = await mgr.sendRunMessage(
      job.id,
      run.id,
      "again",
      member(null).name,
    );
    const spanish = await mgr.sendRunMessage(
      job.id,
      run.id,
      "again",
      member("es").name,
    );
    expect(english.ok).toBe(false);
    expect(spanish.ok).toBe(false);
    if (english.ok || spanish.ok) return;
    const [englishEntry, spanishEntry] = errors();
    expectSameWordedLine(englishEntry, spanishEntry, cwd);
    // The API answer is the English entry, whoever typed.
    expect(english.message).toBe(englishEntry.content);
    expect(spanish.message).toBe(englishEntry.content);
  });

  it("stores an edit's missing cwd once for every typist", async () => {
    const { mgr, job, run, cwd, errors } = await completedRun();
    rmSync(cwd, { recursive: true });
    await mgr.editRunMessage(
      job.id,
      run.id,
      "any-entry",
      "x",
      member(null).name,
    );
    await mgr.editRunMessage(
      job.id,
      run.id,
      "any-entry",
      "x",
      member("es").name,
    );
    const [englishEntry, spanishEntry] = errors();
    expectSameWordedLine(englishEntry, spanishEntry, cwd);
  });

  // The backend's sentence states the whole problem; a prefix in front of it
  // would say "cannot" twice.
  it("shows the backend's resume problem as it is, on a follow-up and on an edit", async () => {
    const PROBLEM = "The stored fake session is missing.";
    const { fake, mgr, job, run, errors, leaf } = await completedRun();
    fake.setSessionResumableError(leaf(), PROBLEM);
    const typist = member(null).name;
    await mgr.sendRunMessage(job.id, run.id, "again", typist);
    await mgr.editRunMessage(job.id, run.id, "any-entry", "x", typist);
    expect(errors().map((e) => e.content)).toEqual([PROBLEM, PROBLEM]);
  });
});

// A run's failure reason, like its run-log lines, is stored in English
// (errorReason, for agents, the API and older rows) and carries a message
// each reader words in their own language (errorReasonMessage, task
// ef6b1c31). A backend's own text stays a plain string with no message.
describe("CronjobManager run failure reason in each reader's language", () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  });

  type Ran = {
    mgr: ReturnType<typeof createCronjobManager>;
    run: CronjobRun;
    entries: LogEntry[];
    fake: FakeBackend;
    sched: ReturnType<typeof fakeScheduler>;
  };

  // Fire one run now and wait until it leaves "running".
  async function endedRun(
    session: FakeSessionConfig,
    over: { job?: Partial<AddCronjobInput>; deps?: Partial<CronDeps> } = {},
  ): Promise<Ran> {
    const fake = new FakeBackend({ session });
    const sched = fakeScheduler();
    const { events, sink } = capture();
    const mgr = createCronjobManager(
      baseDeps({
        resolveBackend: () => fake,
        eventSink: sink,
        scheduler: sched.scheduler,
        ...over.deps,
      }),
    );
    cleanups.push(() => fake.sessions.forEach((s) => s.close()));
    const job = mgr.addCronjob({ ...intervalInput("ReasonRun"), ...over.job });
    const started = mgr.runCronjobNow(job.id, "Nil")!;
    await waitFor(
      () => mgr.findRun(job.id, started.id)?.status !== "running",
      "run ended",
    );
    const entries = events.flatMap((e) =>
      e.type === "log_entry" ? [e.entry] : [],
    );
    return { mgr, run: mgr.findRun(job.id, started.id)!, entries, fake, sched };
  }

  function expectReason<K extends MessageKey>(
    run: CronjobRun | null | undefined,
    key: K,
    ...params: ParamsFor<K>
  ): void {
    expect(run).toBeDefined();
    expectWordedText(
      run!.errorReason ?? undefined,
      run!.errorReasonMessage,
      key,
      ...params,
    );
  }

  // The run-log line that says the same thing as the reason.
  function expectLogLine<K extends MessageKey>(
    entries: LogEntry[],
    key: K,
    ...params: ParamsFor<K>
  ): void {
    const english = translatorFor("en").t(key, ...params);
    expectWorded(
      entries.find((e) => e.content === english),
      key,
      ...params,
    );
  }

  const OWN = msg("systemEntries.streamError", { error: "own words" });

  // The catalog keys of a run's log lines.
  const logKeys = (entries: LogEntry[]): string[] =>
    entries.flatMap((e) =>
      (e.message ?? []).flatMap((part) =>
        typeof part === "string" ? [] : [part.key],
      ),
    );

  // The fake models Claude here: no abort in place, and abort() rejects as
  // ClaudeSession.abort() does. The run closes the session instead, so the
  // log holds the reason and no stream error from a refused abort.
  it("a permission request and a question fail the run with a worded reason and log line", async () => {
    const asked = await endedRun({
      onSend: (_t, _a, s) =>
        s.push({
          kind: "approval_request",
          approvalId: "permission-1",
          toolName: "Bash",
          input: {},
        }),
    });
    expect(asked.run.status).toBe("failed");
    expectReason(asked.run, "systemEntries.scheduleRun.permissionRequested");
    expectLogLine(
      asked.entries,
      "systemEntries.scheduleRun.permissionRequested",
    );
    expect(asked.fake.lastSession?.abortCount).toBe(0);
    expect(asked.fake.lastSession?.closed).toBe(true);
    expect(logKeys(asked.entries)).not.toContain("systemEntries.streamError");

    const question = await endedRun({
      onSend: (_t, _a, s) =>
        s.push({
          kind: "input_request",
          inputType: "question",
          requestId: "question-1",
        }),
    });
    expect(question.run.status).toBe("failed");
    expectReason(question.run, "systemEntries.scheduleRun.questionRequested");
    expectLogLine(
      question.entries,
      "systemEntries.scheduleRun.questionRequested",
    );
    expect(question.fake.lastSession?.abortCount).toBe(0);
    expect(question.fake.lastSession?.closed).toBe(true);
    expect(logKeys(question.entries)).not.toContain(
      "systemEntries.streamError",
    );
  });

  it("a turn that stops without an error says how it stopped, in the reason and the log line", async () => {
    for (const [status, key] of [
      ["interrupted", "systemEntries.scheduleRun.interrupted"],
      ["failed", "systemEntries.scheduleRun.failed"],
    ] as const) {
      const { run, entries } = await endedRun({
        onSend: (_t, _a, s) => s.push({ kind: "turn_completed", status }),
      });
      expect(run.status).toBe("failed");
      expectReason(run, key);
      expectLogLine(entries, key);
    }
  });

  it("a turn error or an error event in Isomux's words keeps its message as the reason; a backend's text stays plain", async () => {
    const turn = await endedRun({
      onSend: (_t, _a, s) =>
        s.push({ kind: "turn_completed", status: "failed", error: OWN }),
    });
    expectReason(turn.run, "systemEntries.streamError", { error: "own words" });

    const event = await endedRun({
      onSend: (_t, _a, s) => s.push({ kind: "error", message: OWN }),
    });
    expectReason(event.run, "systemEntries.streamError", {
      error: "own words",
    });

    const backend = await endedRun({
      onSend: (_t, _a, s) =>
        s.push({ kind: "error", message: "provider overloaded" }),
    });
    expect(backend.run.status).toBe("failed");
    expect(backend.run.errorReason).toBe("provider overloaded");
    expect(backend.run.errorReasonMessage).toBeUndefined();
  });

  it("a stream that ends early or throws fails the run with a worded reason", async () => {
    const ended = await endedRun({
      onSend: (_t, _a, s) => s.endStream(),
    });
    expect(ended.run.status).toBe("failed");
    expectReason(ended.run, "systemEntries.scheduleRun.streamEnded");

    const thrown = await endedRun({
      onSend: (_t, _a, s) => s.failStream(new Error("ECONNRESET")),
    });
    expect(thrown.run.status).toBe("failed");
    expectReason(thrown.run, "systemEntries.streamError", {
      error: "ECONNRESET",
    });
  });

  it("a prompt send that fails logs a worded line; the reason is the error's own text, worded only when it is Isomux's", async () => {
    const raw = await endedRun({
      onSend: () => {
        throw new Error("ECONNREFUSED");
      },
    });
    expect(raw.run.status).toBe("failed");
    expect(raw.run.errorReason).toBe("ECONNREFUSED");
    expect(raw.run.errorReasonMessage).toBeUndefined();
    expectLogLine(raw.entries, "systemEntries.scheduleRun.sendFailed", {
      error: "ECONNREFUSED",
    });

    const own = await endedRun({
      onSend: () => {
        throw new LocalizedError(OWN);
      },
    });
    expectReason(own.run, "systemEntries.streamError", { error: "own words" });
  });

  it("an env that cannot be built or a session that cannot start fails the run with a worded reason", async () => {
    const env = await endedRun(
      {},
      {
        deps: {
          resolveEnv: () => {
            throw new Error("bad env file");
          },
        },
      },
    );
    expect(env.run.status).toBe("failed");
    expectReason(env.run, "systemEntries.scheduleRun.envFailed", {
      error: "bad env file",
    });

    const throwing = new FakeBackend();
    throwing.createSession = () => {
      throw new Error("spawn failed");
    };
    const session = await endedRun(
      {},
      { deps: { resolveBackend: () => throwing } },
    );
    expect(session.run.status).toBe("failed");
    expectReason(session.run, "systemEntries.scheduleRun.sessionFailed", {
      error: "spawn failed",
    });
  });

  it("a cwd that is missing or is a file fails the run at its start with a worded reason, and the preview stays English", async () => {
    const root = mkdtempSync(join(tmpdir(), "isomux-cron-reason-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const missing = join(root, "gone");
    const file = join(root, "file");
    writeFileSync(file, "x");

    const gone = await endedRun({}, { job: { cwd: missing } });
    expect(gone.run.status).toBe("failed");
    expect(gone.fake.createSessionCount).toBe(0);
    expectReason(gone.run, "systemEntries.scheduleRun.startCwd.missing", {
      path: missing,
    });
    expect(gone.run.previewText).toBe(gone.run.errorReason!);

    const notDir = await endedRun({}, { job: { cwd: file } });
    expectReason(
      notDir.run,
      "systemEntries.scheduleRun.startCwd.notDirectory",
      { path: file },
    );
  });

  it("the hard timeout ends the run with a worded reason and log line", async () => {
    const fake = new FakeBackend();
    const sched = fakeScheduler();
    const { events, sink } = capture();
    const mgr = createCronjobManager(
      baseDeps({
        resolveBackend: () => fake,
        eventSink: sink,
        scheduler: sched.scheduler,
      }),
    );
    cleanups.push(() => fake.sessions.forEach((s) => s.close()));
    const job = mgr.addCronjob(intervalInput("ReasonTimeout"));
    const run = mgr.runCronjobNow(job.id, "Nil")!;
    await waitFor(() => fake.sessions.length === 1, "session live");
    const timeout = sched.timeouts.find((t) => t.ms === 30 * 60 * 1000);
    // The ENABLING CONDITION: the run armed a 30-minute timer and is live.
    expect(timeout).toBeDefined();
    expect(mgr.findRun(job.id, run.id)?.status).toBe("running");
    timeout!.fn();

    const ended = mgr.findRun(job.id, run.id);
    expect(ended?.status).toBe("timed_out");
    expectReason(ended, "systemEntries.scheduleRun.timedOut", { minutes: 30 });
    expectLogLine(
      events.flatMap((e) => (e.type === "log_entry" ? [e.entry] : [])),
      "systemEntries.scheduleRun.timedOut",
      { minutes: 30 },
    );
  });

  // The turn of a run can wait for the shared OpenCode server behind other
  // agents' turns (task 20832b49). That wait has the run's limit for itself,
  // and the turn then gets its full time.
  for (const turn of ["a run", "a follow-up in a run"] as const) {
    async function waiting(waitedMs: number) {
      const fake = new FakeBackend({
        session: { reportsSend: true },
        storedSessionState: "durable",
      });
      const sched = fakeScheduler();
      const mgr = createCronjobManager(
        baseDeps({ resolveBackend: () => fake, scheduler: sched.scheduler }),
      );
      cleanups.push(() => fake.sessions.forEach((s) => s.close()));
      const job = mgr.addCronjob(intervalInput(`Waits ${turn}`));
      const run = mgr.runCronjobNow(job.id, "Nil")!;
      const status = () => mgr.findRun(job.id, run.id)?.status;
      await waitFor(() => fake.lastSession?.sent.length === 1, "sent");
      if (turn === "a follow-up in a run") {
        fake.lastSession!.completeTurn({ text: "done" });
        await waitFor(() => status() === "completed", "first turn done");
        sched.timeouts.length = 0;
        void mgr.sendRunMessage(job.id, run.id, "next", "Nil");
        await waitFor(() => fake.sessions.length === 2, "resumed");
        await waitFor(() => fake.lastSession!.sent.length === 1, "sent");
      }
      const limit = sched.timeouts.find((t) => t.ms === 30 * 60_000)!;
      expect(limit).toBeDefined();
      expect(status()).toBe("running");
      sched.timeouts.length = 0;
      fake.lastSession!.serverWaitState = { waiting: waitedMs === 0, waitedMs };
      limit.fn();
      return { mgr, job, run, sched, status };
    }

    it(`${turn} that only waited for the OpenCode server ends with that reason`, async () => {
      const { mgr, job, run, status } = await waiting(0);
      expect(status()).not.toBe("running");
      expectReason(
        mgr.findRun(job.id, run.id),
        "systemEntries.scheduleRun.waitedForServer",
        { minutes: 30 },
      );
    });

    it(`${turn} gets back the time it waited for the OpenCode server, once`, async () => {
      const { mgr, job, run, sched, status } = await waiting(20 * 60_000);
      expect(status()).toBe("running");
      expect(sched.timeouts.map((t) => t.ms)).toEqual([20 * 60_000]);
      sched.timeouts[0].fn();
      expect(status()).toBe("timed_out");
      expectReason(
        mgr.findRun(job.id, run.id),
        "systemEntries.scheduleRun.timedOut",
        { minutes: 30 },
      );
      expect(sched.timeouts).toHaveLength(1);
    });
  }

  it("a scheduled fire skipped for a run in flight, and a run its schedule's deletion ends, carry worded reasons", async () => {
    let t = FIXED_NOW;
    const sched = fakeScheduler();
    const fake = new FakeBackend();
    const mgr = createCronjobManager(
      baseDeps({
        resolveBackend: () => fake,
        clock: { now: () => t },
        scheduler: sched.scheduler,
      }),
    );
    cleanups.push(() => fake.sessions.forEach((s) => s.close()));
    const job = mgr.addCronjob(intervalInput("ReasonSkip"));
    mgr.startCronjobScheduler();
    const tick = sched.intervals[0].fn;
    t = job.nextFireAt! + 1;
    tick();
    t = mgr.listCronjobs()[0].nextFireAt! + 1;
    tick();
    const runs = mgr.getRunsForCronjob(job.id);
    const skipped = runs.find((r) => r.status === "skipped");
    const live = runs.find((r) => r.status === "running");
    expect(live).toBeDefined();
    expectReason(skipped, "systemEntries.scheduleRun.skippedInFlight");

    mgr.deleteCronjob(job.id);
    expectReason(
      mgr.findRun(job.id, live!.id),
      "systemEntries.scheduleRun.jobDeleted",
    );
  });

  it("a follow-up clears the worded reason while it runs, and a plain reason after it carries no message", async () => {
    let sends = 0;
    const fake = new FakeBackend({
      session: {
        manualSend: true,
        onSend: (_t, _a, s) => {
          if (++sends === 1)
            s.push({ kind: "turn_completed", status: "interrupted" });
        },
      },
    });
    const mgr = createCronjobManager(baseDeps({ resolveBackend: () => fake }));
    cleanups.push(() => fake.sessions.forEach((s) => s.close()));
    const job = mgr.addCronjob(intervalInput("ReasonFollowUp"));
    const run = mgr.runCronjobNow(job.id, "Nil")!;
    await waitFor(
      () => mgr.findRun(job.id, run.id)?.status === "failed",
      "first turn failed",
    );
    // The ENABLING CONDITION: the run carries a worded reason to clear.
    expectReason(
      mgr.findRun(job.id, run.id),
      "systemEntries.scheduleRun.interrupted",
    );

    const sent = await mgr.sendRunMessage(job.id, run.id, "again", "Nil");
    expect(sent.ok).toBe(true);
    await waitFor(() => sends === 2, "follow-up sent");
    const running = mgr.findRun(job.id, run.id)!;
    expect(running.status).toBe("running");
    expect(running.errorReason).toBeNull();
    expect(running.errorReasonMessage).toBeUndefined();

    fake.lastSession!.failSends(new Error("ECONNREFUSED"));
    await waitFor(
      () => mgr.findRun(job.id, run.id)?.status === "failed",
      "follow-up failed",
    );
    const ended = mgr.findRun(job.id, run.id)!;
    expect(ended.errorReason).toBe("ECONNREFUSED");
    expect(ended.errorReasonMessage).toBeUndefined();
  });
});

// Task 7c6d2a39: a turn the usage limit refused. The Claude and Codex
// adapters drop the engine's limit sentence and send usage_limit_stop with
// the reset time instead (agent chats write their own line from it). A run
// that a refusal ended is failed, and its reason and its one error line are
// that same usage-limit line.
describe("CronjobManager: a run the usage limit refused", () => {
  const STOPPED = "systemEntries.usageLimit.stopped";
  const RESET = FIXED_NOW + 5 * 60 * 60 * 1000;
  const notice = (resetsAtMs: number) => [
    {
      key: STOPPED,
      params: {
        at: { time: resetsAtMs, shape: "weekdayDateTime" },
        relative: { relative: resetsAtMs },
      },
    } as const,
  ];
  const hasNotice = (entry: { message?: unknown }) =>
    Array.isArray(entry.message) &&
    entry.message.some(
      (p) => typeof p === "object" && p !== null && p.key === STOPPED,
    );

  async function refusedRun(turn: NormalizedEvent[]) {
    const fake = new FakeBackend({
      session: { onSend: (_t, _a, s) => s.pushAll(turn) },
    });
    const { events, sink } = capture();
    const mgr = createCronjobManager(
      baseDeps({ resolveBackend: () => fake, eventSink: sink }),
    );
    const job = mgr.addCronjob(intervalInput("LimitRefused"));
    const run = mgr.runCronjobNow(job.id, "Nil")!;
    try {
      await waitFor(
        () => mgr.findRun(job.id, run.id)?.status !== "running",
        "run ended",
      );
    } finally {
      fake.sessions.forEach((session) => session.close());
    }
    return {
      ended: mgr.findRun(job.id, run.id)!,
      // The run's log lines, as the run writes them.
      errors: events.flatMap((event) =>
        event.type === "log_entry" && event.entry.kind === "error"
          ? [event.entry]
          : [],
      ),
    };
  }

  // The engine reports the turn: Claude ends a refused turn as a success
  // (the CLI's result is subtype success), Codex as failed with its own
  // sentence, which the usage-limit line replaces.
  for (const [engine, end] of [
    ["Claude", { kind: "turn_completed", status: "completed" }],
    [
      "Codex",
      {
        kind: "turn_completed",
        status: "failed",
        error: "You've hit your usage limit. Try again at 4:00 PM.",
      },
    ],
  ] as const) {
    it(`${engine}: the run fails, with the usage-limit line as its reason and its one error line`, async () => {
      const { ended, errors } = await refusedRun([
        { kind: "usage_limit_stop", resetsAtMs: RESET },
        end,
      ]);
      expect(ended.status).toBe("failed");
      expect(ended.errorReasonMessage).toEqual(notice(RESET));
      // A length, not toEqual on the messages: toEqual skips an undefined
      // item, and a plain error line has no message.
      expect(errors).toHaveLength(1);
      expect(errors[0]!.message).toEqual(notice(RESET));
      // The reason a reader without the message gets is the logged line.
      expect(ended.errorReason).toBe(errors[0]!.content);
    });
  }

  // A stop with no reset time (OpenCode's refusals) has no usage-limit line:
  // the turn's own error stays the reason and the one error line.
  it("a stop with no reset time keeps the turn's own error", async () => {
    const OWN = "provider says no";
    const { ended, errors } = await refusedRun([
      { kind: "usage_limit_stop", freeLimit: { keyless: false } },
      { kind: "turn_completed", status: "failed", error: OWN },
    ]);
    expect(ended.status).toBe("failed");
    expect(ended.errorReason).toBe(OWN);
    expect(errors.map((e) => e.content)).toEqual([OWN]);
    expect(errors.filter(hasNotice)).toEqual([]);
  });
});
