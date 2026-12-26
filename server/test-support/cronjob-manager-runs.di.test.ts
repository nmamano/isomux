// The engine of a schedule, what a run gives its session, how a run starts and
// ends, and the run's prompt.

import { describe, it, expect } from "bun:test";
import { FakeBackend } from "./fake-backend.ts";
import { makeFakeCronPersistence } from "./fake-cron-persistence.ts";
import type { NormalizedEvent } from "../backends/types.ts";
import { getRunTokenRaw } from "../identity/tokens.ts";
import { translatorFor } from "../../shared/i18n/translate.ts";
import { msg } from "../../shared/i18n/log-message.ts";
import {
  CODEX_MODELS,
  MODEL_FAMILIES,
  cronjobRunStreamId,
  type AgentBackendType,
} from "../../shared/types.ts";
import { createCronjobManager } from "../cronjob-manager.ts";
import {
  capture,
  baseDeps,
  intervalInput,
  waitFor,
  type CronEvent,
} from "./cronjob-manager-fixture.ts";

describe("CronjobManager DI (disk-free seam)", () => {
  it("redacts scheduled-run entries before buffering, persistence and events", async () => {
    const secret = "sk-proj-" + "R".repeat(24);
    const safe = "sk-proj-...REDACTED";
    const written: unknown[] = [];
    const fake = new FakeBackend({
      session: {
        autoSystemInit: false,
        onSend: (_text, _attachments, session) =>
          session.completeTurn({ text: secret }),
      },
    });
    const { events, sink } = capture();
    const mgr = createCronjobManager(
      baseDeps({
        resolveBackend: () => fake,
        eventSink: sink,
        persistence: {
          ...makeFakeCronPersistence(),
          appendRunLog: (_job, _run, _session, entry) => {
            written.push(entry);
            return true;
          },
        },
      }),
    );
    const job = mgr.addCronjob({
      ...intervalInput("Redaction"),
      prompt: secret,
    });
    const run = mgr.runCronjobNow(job.id, "Nil")!;
    try {
      const deadline = Date.now() + 2000;
      while (
        mgr.findRun(job.id, run.id)?.status === "running" &&
        Date.now() < deadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(JSON.stringify(written)).toContain(safe);
      expect(JSON.stringify(written)).not.toContain(secret);
      const streamed = events.filter((event) => event.type === "log_entry");
      expect(JSON.stringify(streamed)).toContain(safe);
      expect(JSON.stringify(streamed)).not.toContain(secret);
    } finally {
      fake.sessions.forEach((session) => session.close());
    }
  });

  // Task d94ab16e: Codex sends a picture it generates as a file_view event.
  it("a picture the engine generates is a file-view entry of the run", async () => {
    const generated = {
      filename: "generated-hash.png",
      originalName: "generated.png",
      mediaType: "image/png",
      size: 10,
    };
    const fake = new FakeBackend({
      session: {
        onSend: (_text, _attachments, session) => {
          session.push({
            kind: "file_view",
            title: "A red kite",
            attachments: [generated],
          });
          session.completeTurn({ text: "done" });
        },
      },
    });
    const { events, sink } = capture();
    const mgr = createCronjobManager(
      baseDeps({ resolveBackend: () => fake, eventSink: sink }),
    );
    const job = mgr.addCronjob(intervalInput("Generates"));
    const run = mgr.runCronjobNow(job.id, "Nil")!;
    try {
      await waitFor(
        () => mgr.findRun(job.id, run.id)?.status === "completed",
        "run completed",
      );
      const shown = events
        .flatMap((event) => (event.type === "log_entry" ? [event.entry] : []))
        .filter((entry) => entry.kind === "file-view");
      expect(shown.map((entry) => [entry.content, entry.attachments])).toEqual([
        ["A red kite", [generated]],
      ]);
    } finally {
      fake.sessions.forEach((session) => session.close());
    }
  });

  it("switches a Claude cronjob to Codex under the new engine", () => {
    const mgr = createCronjobManager(baseDeps());
    const job = mgr.addCronjob(intervalInput("SwitchToCodex"));

    const updated = mgr.updateCronjob(job.id, { agentType: "codex" });

    expect(updated).toMatchObject({
      agentType: "codex",
      modelFamily: CODEX_MODELS[0].value,
      effort: "high",
      permissionMode: "never",
    });
  });

  it("switches a Codex cronjob to Claude atomically and removes its sandbox", () => {
    const mgr = createCronjobManager(baseDeps());
    const job = mgr.addCronjob({
      ...intervalInput("SwitchToClaude"),
      agentType: "codex",
      modelFamily: "gpt-test-cron",
      effort: "high",
      permissionMode: "never",
      codexSandbox: "read-only",
    });

    const updated = mgr.updateCronjob(job.id, { agentType: "claude" });

    expect(updated).toMatchObject({
      agentType: "claude",
      modelFamily: MODEL_FAMILIES[0].family,
      effort: "high",
      permissionMode: "bypassPermissions",
    });
    expect(updated?.codexSandbox).toBeUndefined();
  });

  it("does not persist a Codex sandbox on an OpenCode cronjob", () => {
    const mgr = createCronjobManager(baseDeps());
    const job = mgr.addCronjob({
      ...intervalInput("OpenCodeSandbox"),
      agentType: "opencode",
      modelFamily: "provider/model",
      permissionMode: "bypassPermissions",
    });

    const updated = mgr.updateCronjob(job.id, {
      codexSandbox: "danger-full-access",
    });

    expect(updated?.agentType).toBe("opencode");
    expect(updated?.codexSandbox).toBeUndefined();
  });

  it("ignores an unknown engine instead of persisting it", () => {
    const mgr = createCronjobManager(baseDeps());
    const job = mgr.addCronjob(intervalInput("InvalidEngine"));

    const updated = mgr.updateCronjob(job.id, {
      agentType: "gpt" as AgentBackendType,
    });

    expect(updated?.agentType).toBe("claude");
    expect(
      mgr.listCronjobs().find((item) => item.id === job.id)?.agentType,
    ).toBe("claude");
  });

  it("keeps a fired run on its snapshotted engine after the cronjob switches", () => {
    const mgr = createCronjobManager(baseDeps());
    const job = mgr.addCronjob(intervalInput("SnapshotEngine"));
    const run = mgr.runCronjobNow(job.id, "Nil");

    mgr.updateCronjob(job.id, {
      agentType: "codex",
      modelFamily: "gpt-test-cron",
      effort: "high",
      permissionMode: "never",
    });

    const storedRun = mgr
      .getRunsForCronjob(job.id)
      .find((item) => item.id === run?.id);
    expect(storedRun?.agentTypeSnapshot).toBe("claude");
    expect(storedRun?.modelFamilySnapshot).toBe(MODEL_FAMILIES[0].family);
  });
});

describe("CronjobManager DI (temp-state isolated)", () => {
  it("selects the Codex backend and passes its run options through unchanged", async () => {
    const claude = new FakeBackend();
    const codex = new FakeBackend({
      session: { onSend: (_t, _a, s) => s.completeTurn({ text: "done" }) },
    });
    const selected: string[] = [];
    const mgr = createCronjobManager(
      baseDeps({
        resolveBackend: (agentType) => {
          selected.push(agentType);
          return agentType === "codex" ? codex : claude;
        },
      }),
    );
    const job = mgr.addCronjob({
      ...intervalInput("CodexRunJob"),
      agentType: "codex",
      modelFamily: "gpt-test-cron",
      effort: "high",
      permissionMode: "never",
      codexSandbox: "read-only",
    });

    mgr.runCronjobNow(job.id, "Nil");
    await waitFor(() => codex.createSessionCount > 0, "session created");

    expect(selected).toContain("codex");
    expect(claude.createSessionCount).toBe(0);
    expect(codex.createSessionCount).toBe(1);
    expect(codex.lastSession?.opts).toMatchObject({
      modelFamily: "gpt-test-cron",
      effort: "high",
      permissionMode: "never",
      sandbox: "read-only",
    });
    codex.sessions.forEach((s) => s.close());
  });

  it("gives a run its member's remote MCP servers", async () => {
    const fake = new FakeBackend({
      session: { onSend: (_t, _a, s) => s.completeTurn({ text: "done" }) },
    });
    const servers = [
      { name: "isomux-docs", url: "https://docs.example.com/mcp", headers: {} },
    ];
    const asked: (string | null | undefined)[] = [];
    const mgr = createCronjobManager(
      baseDeps({
        resolveBackend: () => fake,
        resolveUser: (() => ({ id: "u-nil" })) as never,
        resolveMcpServers: (userId) => {
          asked.push(userId);
          return servers;
        },
      }),
    );
    const job = mgr.addCronjob(intervalInput("McpRunJob"));
    mgr.runCronjobNow(job.id, "Nil");
    await waitFor(() => fake.sessions.length > 0, "session created");
    expect(fake.lastSession?.opts.mcpServers).toEqual(servers);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((id) => id === job.userId)).toBe(true);
  });

  it("gives a Claude or Codex run its member's skill folder for its engine", async () => {
    for (const agentType of ["claude", "codex"] as const) {
      const fake = new FakeBackend({
        session: { onSend: (_t, _a, s) => s.completeTurn({ text: "done" }) },
      });
      const mgr = createCronjobManager(
        baseDeps({
          resolveBackend: () => fake,
          resolveSkillFolder: (engine, userId) =>
            `/folders/${engine}/${userId}`,
        }),
      );
      const job = mgr.addCronjob({
        ...intervalInput(`SkillFolder${agentType}`),
        agentType,
      });
      mgr.runCronjobNow(job.id, "Nil");
      await waitFor(() => fake.sessions.length > 0, "session created");
      expect([agentType, fake.lastSession?.opts.skillFolder]).toEqual([
        agentType,
        `/folders/${agentType}/${job.userId}`,
      ]);
      fake.sessions.forEach((session) => session.close());
    }
  });

  it("runs OpenCode with its unattended profile and no office bearer", async () => {
    const fake = new FakeBackend({
      session: { onSend: (_t, _a, s) => s.completeTurn({ text: "done" }) },
    });
    const mgr = createCronjobManager(
      baseDeps({
        resolveBackend: () => fake,
        resolveEnv: () => ({ PROVIDER_KEY: "test-provider" }),
        resolveEnvironmentKey: () => "office-profile",
        resolveEnvironmentRevision: () => "office-revision",
      }),
    );
    const job = mgr.addCronjob({
      ...intervalInput("OpenCodeRunJob"),
      agentType: "opencode",
      modelFamily: "gate/gate-model",
    });
    const run = mgr.runCronjobNow(job.id, "Nil")!;
    await waitFor(
      () => mgr.findRun(job.id, run.id)?.status !== "running",
      "run ended",
    );

    expect(fake.lastSession?.opts).toMatchObject({
      modelFamily: "gate/gate-model",
      permissionMode: "bypassPermissions",
      environmentKey: "office-profile",
      environmentRevision: "office-revision",
    });
    expect(fake.lastSession?.opts.env?.ISOMUX_AGENT_TOKEN).toBeUndefined();
    expect(getRunTokenRaw(job.id, run.id)).toBeNull();
    const prompt = fake.lastSession?.opts.systemPrompt ?? "";
    for (const forbidden of [
      "ISOMUX_AGENT_TOKEN",
      "/agents",
      "/api/tasks",
      "/messages",
      "/read-file",
      "/diff",
    ]) {
      expect(prompt).not.toContain(forbidden);
    }
    const claudePrompt = mgr.buildCronjobSystemPrompt(
      mgr.addCronjob(intervalInput("ClaudePromptJob")),
    );
    for (const required of [
      "ISOMUX_AGENT_TOKEN",
      "/agents",
      "/api/tasks",
      "/messages",
      "/read-file",
      "/diff",
    ]) {
      expect(claudePrompt).toContain(required);
    }
    expect(mgr.findRun(job.id, run.id)?.status).toBe("completed");
    fake.sessions.forEach((session) => session.close());
  });

  it("denies permission before aborting and fails unattended OpenCode runs", async () => {
    const order: string[] = [];
    const fake = new FakeBackend({
      session: {
        // OpenCode stops a turn in place.
        abortInPlace: true,
        onSend: (_text, _attachments, session) => {
          session.approve = async (id, decision) => {
            order.push(`deny:${id}:${decision.kind}`);
          };
          session.abort = async () => {
            order.push("abort");
          };
          session.push({
            kind: "approval_request",
            approvalId: "permission-1",
            toolName: "bash",
            input: {},
          });
        },
      },
    });
    const mgr = createCronjobManager(baseDeps({ resolveBackend: () => fake }));
    const job = mgr.addCronjob({
      ...intervalInput("PermissionFailure"),
      agentType: "opencode",
      modelFamily: "gate/gate-model",
    });
    const run = mgr.runCronjobNow(job.id, "Nil")!;
    await waitFor(
      () => mgr.findRun(job.id, run.id)?.status !== "running",
      "run ended",
    );

    expect(order).toEqual(["deny:permission-1:deny", "abort"]);
    expect(mgr.findRun(job.id, run.id)).toMatchObject({
      status: "failed",
      errorReason: expect.stringMatching(/\S/),
    });
    fake.sessions.forEach((session) => session.close());
  });

  // The adapter says when a run needs sign-in (auth_needed); the run's
  // terminal event only decides when the hint is written. The fake still calls
  // "401" auth-shaped, so the control case fails if cron sniffs the text again.
  // Task 604d052b: after auth_needed the hint is the fix. The provider's words
  // (a CLI's "run <command> to sign in") are neither a run line nor the run's
  // reason; a line Isomux wrote itself still is both.
  const claudeRunHint = translatorFor("en").t(
    "systemEntries.scheduleRun.signIn",
    { provider: "Claude" },
  );
  const PROVIDER_TEXT = "401 unauthorized";
  const ISOMUX_ERROR = msg("systemEntries.codexTokenRefresh");
  const isomuxErrorText = translatorFor("en").t(
    "systemEntries.codexTokenRefresh",
  );
  const authCases: Array<{
    name: string;
    events: NormalizedEvent[];
    hinted: boolean;
    // The run's error lines, in English.
    errorLines: string[];
    reason: string;
  }> = [
    {
      name: "a provider error after auth_needed",
      events: [
        { kind: "auth_needed" },
        { kind: "error", message: PROVIDER_TEXT },
      ],
      hinted: true,
      errorLines: [],
      reason: claudeRunHint,
    },
    {
      name: "a provider failed turn after auth_needed",
      events: [
        { kind: "auth_needed" },
        { kind: "turn_completed", status: "failed", error: PROVIDER_TEXT },
      ],
      hinted: true,
      errorLines: [],
      reason: claudeRunHint,
    },
    {
      name: "a failed turn with no error after auth_needed",
      events: [
        { kind: "auth_needed" },
        { kind: "turn_completed", status: "failed" },
      ],
      hinted: true,
      errorLines: [],
      reason: claudeRunHint,
    },
    {
      name: "an Isomux error after auth_needed",
      events: [
        { kind: "auth_needed" },
        { kind: "error", message: ISOMUX_ERROR },
      ],
      hinted: true,
      errorLines: [isomuxErrorText],
      reason: isomuxErrorText,
    },
    {
      name: "an Isomux failed turn after auth_needed",
      events: [
        { kind: "auth_needed" },
        { kind: "turn_completed", status: "failed", error: ISOMUX_ERROR },
      ],
      hinted: true,
      errorLines: [isomuxErrorText],
      reason: isomuxErrorText,
    },
    // The control: without auth_needed the provider's words are the line and
    // the reason, so the cases above that find none are not blind.
    {
      name: "an auth-shaped error with no auth_needed",
      events: [{ kind: "error", message: PROVIDER_TEXT }],
      hinted: false,
      errorLines: [PROVIDER_TEXT],
      reason: PROVIDER_TEXT,
    },
  ];
  for (const { name, events, hinted, errorLines, reason } of authCases) {
    it(`${hinted ? "writes" : "does not write"} the login hint for ${name}`, async () => {
      const fake = new FakeBackend({
        isAuthError: (text) => text.includes("401"),
        loginInstructions: { kind: "login", text: "chat walkthrough" },
        session: {
          onSend: (_text, _attachments, session) => session.pushAll(events),
        },
      });
      expect(fake.detectAuthError(PROVIDER_TEXT)).toBe(true);
      const emitted: CronEvent[] = [];
      const statusAtHint: Array<string | undefined> = [];
      const mgr = createCronjobManager(
        baseDeps({
          resolveBackend: () => fake,
          eventSink: (event) => {
            emitted.push(event);
            if (
              event.type === "log_entry" &&
              event.entry.content === claudeRunHint
            )
              statusAtHint.push(mgr.findRun(job.id, run.id)?.status);
          },
        }),
      );
      const job = mgr.addCronjob(intervalInput(`AuthHint ${name}`));
      const run = mgr.runCronjobNow(job.id, "Nil")!;
      try {
        const deadline = Date.now() + 2000;
        while (
          mgr.findRun(job.id, run.id)?.status === "running" &&
          Date.now() < deadline
        ) {
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        const ended = mgr.findRun(job.id, run.id);
        expect(ended?.status).toBe("failed");
        const entries = emitted.flatMap((event) =>
          event.type === "log_entry" ? [event.entry] : [],
        );
        // Written once, as the run's last entry, before the run finalizes.
        expect(statusAtHint).toEqual(hinted ? ["running"] : []);
        if (hinted)
          expect(entries.at(-1)).toMatchObject({
            kind: "system",
            content: claudeRunHint,
          });
        expect(
          entries.filter((e) => e.kind === "error").map((e) => e.content),
        ).toEqual(errorLines);
        expect(ended?.errorReason).toBe(reason);
        // The provider's words reach neither the run log nor the run record
        // unless they are the error line and reason above.
        const shown = JSON.stringify([entries, ended]).includes(PROVIDER_TEXT);
        expect(shown).toBe(errorLines.includes(PROVIDER_TEXT));
      } finally {
        fake.sessions.forEach((session) => session.close());
      }
    });
  }

  it("aborts and explains an interactive question request", async () => {
    const fake = new FakeBackend({
      session: {
        abortInPlace: true,
        onSend: (_text, _attachments, session) =>
          session.push({
            kind: "input_request",
            inputType: "question",
            requestId: "question-1",
          }),
      },
    });
    const mgr = createCronjobManager(baseDeps({ resolveBackend: () => fake }));
    const job = mgr.addCronjob({
      ...intervalInput("QuestionFailure"),
      agentType: "opencode",
      modelFamily: "gate/gate-model",
    });
    const run = mgr.runCronjobNow(job.id, "Nil")!;
    await waitFor(
      () => mgr.findRun(job.id, run.id)?.status !== "running",
      "run ended",
    );

    expect(fake.lastSession?.abortCount).toBe(1);
    expect(mgr.findRun(job.id, run.id)).toMatchObject({
      status: "failed",
      errorReason: expect.stringMatching(/\S/),
    });
    fake.sessions.forEach((session) => session.close());
  });

  it("resumes OpenCode in the stored environment without minting a run bearer", async () => {
    let sends = 0;
    const fake = new FakeBackend({
      session: {
        onSend: (_text, _attachments, session) => {
          sends++;
          session.completeTurn({ text: `done-${sends}` });
        },
      },
    });
    const mgr = createCronjobManager(
      baseDeps({
        resolveBackend: () => fake,
        resolveEnvironmentKey: () => "resume-environment",
        resolveEnvironmentRevision: () => "resume-revision",
      }),
    );
    const job = mgr.addCronjob({
      ...intervalInput("OpenCodeResume"),
      agentType: "opencode",
      modelFamily: "gate/gate-model",
    });
    const run = mgr.runCronjobNow(job.id, "Nil")!;
    for (let index = 0; index < 100; index++) {
      if (mgr.findRun(job.id, run.id)?.status === "completed") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await mgr.sendRunMessage(job.id, run.id, "follow up", "Nil");
    for (let index = 0; index < 100; index++) {
      if (fake.resumeSessionCount === 1) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    expect(fake.lastSession?.isResume).toBe(true);
    expect(fake.lastSession?.opts).toMatchObject({
      modelFamily: "gate/gate-model",
      permissionMode: "bypassPermissions",
      environmentKey: "resume-environment",
      environmentRevision: "resume-revision",
    });
    expect(fake.lastSession?.opts.env?.ISOMUX_AGENT_TOKEN).toBeUndefined();
    expect(getRunTokenRaw(job.id, run.id)).toBeNull();
    fake.sessions.forEach((session) => session.close());
  });

  // The test above is the control: the same OpenCode run resumes while its
  // job exists. Here the only change is the delete.
  it("refuses to resume a run of a deleted OpenCode cronjob and logs the refusal", async () => {
    const { events, sink } = capture();
    const fake = new FakeBackend({
      session: {
        onSend: (_text, _attachments, session) =>
          session.completeTurn({ text: "done" }),
      },
    });
    const mgr = createCronjobManager(
      baseDeps({ resolveBackend: () => fake, eventSink: sink }),
    );
    const job = mgr.addCronjob({
      ...intervalInput("DeletedOpenCode"),
      agentType: "opencode",
      modelFamily: "gate/gate-model",
    });
    const run = mgr.runCronjobNow(job.id, "Nil")!;
    for (let index = 0; index < 100; index++) {
      if (mgr.findRun(job.id, run.id)?.status === "completed") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(mgr.findRun(job.id, run.id)?.status).toBe("completed");
    expect(mgr.deleteCronjob(job.id)).toBe(true);
    const result = await mgr.sendRunMessage(job.id, run.id, "follow up", "Nil");

    // The precheck refuses (409 run_not_resumable), not the resume attempt
    // (500 resume_failed), and the run transcript gets exactly that refusal.
    expect(fake.resumeSessionCount).toBe(0);
    expect(result).toMatchObject({ ok: false, code: "run_not_resumable" });
    const message = result.ok ? "" : result.message;
    expect(message.length).toBeGreaterThan(0);
    const runErrors = events.flatMap((event) =>
      event.type === "log_entry" &&
      event.entry.kind === "error" &&
      event.entry.agentId === cronjobRunStreamId(run.id)
        ? [event.entry.content]
        : [],
    );
    expect(runErrors).toEqual([message]);
    fake.sessions.forEach((session) => session.close());
  });
});

describe("buildCronjobSystemPrompt - memory injection (DI seam)", () => {
  it("appends the office memory section via the injected seam; none by default", () => {
    const withMem = createCronjobManager(
      baseDeps({
        renderMemoryForPrompt: () => "Office-wide:\n- Nil, 2026-06-28: use Bun",
      }),
    );
    const job = withMem.addCronjob(intervalInput("MemCron"));
    const prompt = withMem.buildCronjobSystemPrompt(job);
    expect(prompt).toContain("## Memory (shared notes, not policy)");
    expect(prompt).toContain("Office-wide:\n- Nil, 2026-06-28: use Bun");

    // Default seam (baseDeps -> null) injects no Memory section.
    const noMem = createCronjobManager(baseDeps());
    const job2 = noMem.addCronjob(intervalInput("NoMemCron"));
    expect(noMem.buildCronjobSystemPrompt(job2)).not.toContain(
      "## Memory (shared notes, not policy)",
    );
  });

  // A job with a room hands its run the room's id, so the run can filter the
  // board to it (?roomId=) (task 033fcb89).
  it("a job with a room names its roomId in the run prompt", () => {
    const mgr = createCronjobManager(baseDeps());
    const roomId = "room-7f3a9c";
    const job = mgr.addCronjob({ ...intervalInput("RoomCron"), roomId });
    expect(mgr.buildCronjobSystemPrompt(job)).toContain(roomId);
  });
});
