// The run token of a schedule run, from its start to each way it ends, and the
// follow-up turns and edits that resume a run.

import * as cronPersistence from "../cronjob-persistence.ts";
import { describe, it, expect, afterEach } from "bun:test";
import {
  FakeBackend,
  type FakeBackendConfig,
  type FakeSession,
} from "./fake-backend.ts";
import { failedEditText } from "../../shared/failed-edit.ts";
import { makeFakeCronPersistence } from "./fake-cron-persistence.ts";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { hostFor } from "../member-hosts.ts";
import { claudeEnvFilePath } from "../backends/claude/engine-env.ts";
import { claudeProjectDir } from "../cwd-utils.ts";
import {
  resolveToken,
  getRunTokenRaw,
  _testResetTokens,
} from "../identity/tokens.ts";
import { STATE_ROOT } from "../config.ts";
import { cronjobRunStreamId, type CronjobRun } from "../../shared/types.ts";
import { createCronjobManager } from "../cronjob-manager.ts";
import {
  baseDeps,
  fakeScheduler,
  intervalInput,
  waitFor,
  type CronDeps,
  type CronEvent,
} from "./cronjob-manager-fixture.ts";
import { settle } from "./settle.ts";

// Phase 2.1 (ADDITIVE) - RUN-scope token wired into the primary Claude/Codex
// lifecycle. OpenCode is excluded because its process is shared across runs.
// For the supported backends, every terminal path revokes the token.
describe("CronjobManager RUN token lifecycle (Phase 2.1)", () => {
  afterEach(() => _testResetTokens());

  it("fire() injects a RUN bearer into the run env and resolves it to a cron-run identity; finalize revokes it", async () => {
    // No auto-complete: keep the run live so we can inspect the token before it
    // is revoked at finalize.
    const fake = new FakeBackend();
    const mgr = createCronjobManager(baseDeps({ resolveBackend: () => fake }));
    const job = mgr.addCronjob(intervalInput("RunTokenJob"));
    const run = mgr.runCronjobNow(job.id, "Nil");
    expect(run).not.toBeNull();
    // Let the async run reach createSession (+ send, which does not complete).
    await waitFor(() => fake.sessions.length > 0, "session created");

    const sess = fake.lastSession;
    const raw = sess?.opts.env?.ISOMUX_AGENT_TOKEN;
    expect(typeof raw).toBe("string");

    // Resolves (while the run is live) to a RUN-scope identity bound to {job,run}.
    const id = resolveToken(raw as string)!;
    expect(id.scope).toBe("cron-run");
    expect(id.cronjobId).toBe(job.id);
    expect(id.runId).toBe(run!.id);
    expect([...id.capabilities].sort()).toEqual([
      "agent:send-as-cron",
      "self:affordance",
      "task:read",
      "task:write",
    ]);

    // Redaction: the run token must not ride in the run's system prompt.
    expect(sess?.opts.systemPrompt ?? "").not.toContain(raw as string);

    // End the run -> endRun revokes the token.
    sess?.completeTurn({ text: "done" });
    await waitFor(
      () => mgr.findRun(job.id, run!.id)?.status === "completed",
      "run finalized",
    );
    expect(resolveToken(raw as string)).toBeNull();

    fake.sessions.forEach((s) => s.close());
  });

  it("createSession failure revokes the run token (no leak on the failed-run path)", async () => {
    const throwing = new FakeBackend();
    // Force the failed-run path: fire() must revoke the token it minted before
    // createSession threw (this path never holds a run slot or reaches endRun).
    let minted: string | undefined;
    throwing.createSession = (opts) => {
      minted = opts.env?.ISOMUX_AGENT_TOKEN;
      throw new Error("boom (createSession)");
    };
    const mgr = createCronjobManager(
      baseDeps({ resolveBackend: () => throwing }),
    );
    const job = mgr.addCronjob(intervalInput("FailJob"));
    const run = mgr.runCronjobNow(job.id, "Nil")!;
    await waitFor(
      () => mgr.findRun(job.id, run.id)?.status === "failed",
      "run failed",
    );
    // A token was minted and handed to createSession, and it is dead now.
    expect(typeof minted).toBe("string");
    expect(resolveToken(minted!)).toBeNull();
  });
});

// Follow-up #11 - RUN token on RESUMED cron turns. Phase 2.1 wired the RUN
// token only into the primary fire() lifecycle; resumed follow-up turns
// (sendRunMessage / editRunMessage) resume through buildRunSessionOptions, which
// now mints + injects a fresh RUN token and revokes it on every terminal path
// (the caller's resume-failure catch before install, endRun after). These
// tests drive a REAL resume: the claude resume-precheck is satisfied by pointing
// CLAUDE_CONFIG_DIR at a temp dir (via the injected resolveEnv) and touching the
// leaf session file, mirroring fork-usage.test.ts's seedClaudeSession.
describe("CronjobManager RUN token lifecycle on RESUMED turns (Follow-up #11)", () => {
  afterEach(() => _testResetTokens());

  const CLAUDE_CFG = join(STATE_ROOT, "cron-resume-claude-home");

  // Touch the existence-only leaf session file the claude resume precheck checks.
  function seedLeafSession(cwd: string, sessionId: string): void {
    const dir = claudeProjectDir(cwd, { CLAUDE_CONFIG_DIR: CLAUDE_CFG });
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${sessionId}.jsonl`), "");
  }

  // Run the primary turn to completion (so it finalizes + revokes and the run is
  // resumable), then seed the leaf session file. fake.session.onSend decides
  // which turns auto-complete.
  async function primaryRunThenLeaf(
    fake: FakeBackend,
    over: Partial<CronDeps> = {},
  ) {
    const mgr = createCronjobManager(
      baseDeps({
        resolveBackend: () => fake,
        resolveEnv: () => ({ CLAUDE_CONFIG_DIR: CLAUDE_CFG }),
        ...over,
      }),
    );
    const job = mgr.addCronjob(intervalInput("ResumeJob"));
    const run = mgr.runCronjobNow(job.id, "Nil");
    expect(run).not.toBeNull();
    await waitFor(
      () => mgr.findRun(job.id, run!.id)?.status === "completed",
      "primary run finalized",
    );
    const finalized = mgr.findRun(job.id, run!.id)!;
    const leaf = finalized.currentSessionId ?? finalized.rootSessionId;
    seedLeafSession(STATE_ROOT, leaf);
    return { mgr, job, run: run! };
  }

  it("accounts OpenCode turn costs once through cron resume and retains only the last key", async () => {
    let usageId = "A";
    let cost = 2;
    const tokens = {
      inputTokens: 10,
      outputTokens: 1,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
    };
    const fake = new FakeBackend({
      session: {
        onSend: (_t, _a, session) => {
          session.push({ kind: "assistant_text", text: "reply" });
          session.push({
            kind: "turn_completed",
            status: "completed",
            usage: tokens,
            cost,
            costMode: "turn",
            usageId,
          });
        },
      },
    });
    // The run is a Claude one: its transcript holds no cost-state (no base).
    const resumeSession = fake.resumeSession.bind(fake);
    fake.resumeSession = (sessionId, opts) => {
      opts.onRestoredCost?.(0);
      return resumeSession(sessionId, opts);
    };
    const { mgr, job, run } = await primaryRunThenLeaf(fake, {
      persistence: {
        ...makeFakeCronPersistence(),
        loadRunSessionsMap: cronPersistence.loadRunSessionsMap,
        accumulateRunSessionUsage: cronPersistence.accumulateRunSessionUsage,
        rollRunSessionUsageOnResume:
          cronPersistence.rollRunSessionUsageOnResume,
        setRunRestoredResumeCost: cronPersistence.setRunRestoredResumeCost,
      },
    });
    const sid =
      mgr.findRun(job.id, run.id)!.currentSessionId ?? run.rootSessionId;
    const stored = () =>
      cronPersistence.loadRunSessionsMap(job.id, run.id)[sid];
    const total = () => ({
      input:
        (stored().usage?.inputTokens ?? 0) +
        (stored().priorRunsUsage?.inputTokens ?? 0),
      cost:
        (stored().usage?.costUSD ?? 0) +
        (stored().priorRunsUsage?.costUSD ?? 0),
    });
    const resume = async () => {
      await mgr.sendRunMessage(job.id, run.id, "next", "Nil");
      await waitFor(
        () => mgr.findRun(job.id, run.id)?.status === "completed",
        "usage turn finalized",
      );
    };
    try {
      expect(total()).toEqual({ input: 10, cost: 2 });
      await resume();
      expect(total()).toEqual({ input: 10, cost: 2 });
      usageId = "B";
      cost = 3;
      await resume();
      expect(total()).toEqual({ input: 20, cost: 5 });
      usageId = "A";
      cost = 2;
      await resume();
      expect(total()).toEqual({ input: 30, cost: 7 });
      expect(stored().lastAccountedUsageId).toBe("A");
      await resume();
      expect(total()).toEqual({ input: 30, cost: 7 });
      // Within one process bucket, turn costs add.
      cronPersistence.accumulateRunSessionUsage(
        job.id,
        run.id,
        sid,
        tokens,
        17,
        { costMode: "turn", usageId: "C" },
      );
      cronPersistence.accumulateRunSessionUsage(
        job.id,
        run.id,
        sid,
        tokens,
        19,
        { costMode: "turn", usageId: "D" },
      );
      expect(stored().usage?.costUSD).toBe(36);
    } finally {
      fake.sessions.forEach((session) => session.close());
    }
  });

  // Task a68f2849: onRestoredCost runs inside resumeSession, as in the local
  // Claude backend. MUTANTS: the roll reads the transcript (run 2 counts 2);
  // not wired (run 2 counts 0.5); null refines to 0 (run 3 counts 2.5).
  it("counts a resumed Claude run's cost once: from the cost its backend restores, else from the last report", async () => {
    const costs = [1.5, 2, 2.5];
    const restores: (number | null)[] = [];
    const fake = new FakeBackend({
      session: {
        onSend: (_t, _a, s) =>
          s.completeTurn({
            text: "reply",
            usage: {
              inputTokens: 1,
              outputTokens: 1,
              cacheReadInputTokens: 0,
              cacheCreationInputTokens: 0,
            },
            cost: costs.shift() ?? 0,
          }),
      },
    });
    const resumeSession = fake.resumeSession.bind(fake);
    fake.resumeSession = (sessionId, opts) => {
      if (restores.length > 0) opts.onRestoredCost?.(restores.shift()!);
      return resumeSession(sessionId, opts);
    };
    const { mgr, job, run } = await primaryRunThenLeaf(fake, {
      persistence: {
        ...makeFakeCronPersistence(),
        loadRunSessionsMap: cronPersistence.loadRunSessionsMap,
        accumulateRunSessionUsage: cronPersistence.accumulateRunSessionUsage,
        rollRunSessionUsageOnResume:
          cronPersistence.rollRunSessionUsageOnResume,
        setRunRestoredResumeCost: cronPersistence.setRunRestoredResumeCost,
      },
    });
    const sid =
      mgr.findRun(job.id, run.id)!.currentSessionId ?? run.rootSessionId;
    const stored = () =>
      cronPersistence.loadRunSessionsMap(job.id, run.id)[sid];
    const lifetimeCost = () =>
      (stored().usage?.costUSD ?? 0) + (stored().priorRunsUsage?.costUSD ?? 0);
    const resume = async (restored: number | null) => {
      restores.push(restored);
      await mgr.sendRunMessage(job.id, run.id, "next", "Nil");
      await waitFor(
        () => mgr.findRun(job.id, run.id)?.status === "completed",
        "resumed turn finalized",
      );
    };
    try {
      expect(lifetimeCost()).toBe(1.5);
      // A row the run's env leads to, which the roll must not read.
      writeFileSync(
        join(
          claudeProjectDir(STATE_ROOT, { CLAUDE_CONFIG_DIR: CLAUDE_CFG }),
          `${sid}.jsonl`,
        ),
        JSON.stringify({
          type: "cost-state",
          sessionId: sid,
          totalCostUSD: 0,
        }) + "\n",
      );
      // Run 1 was killed: the CLI restores 1.25, below its last report (1.5).
      await resume(1.25); // reports 1.25 + 0.75
      expect(stored().usage?.costUSD).toBe(0.75);
      expect(lifetimeCost()).toBe(2.25);
      // Not readable on the host: the base is run 2's last report (2).
      await resume(null); // reports 2 + 0.5
      expect(stored().usage?.costUSD).toBe(0.5);
      expect(lifetimeCost()).toBe(2.75);
    } finally {
      fake.sessions.forEach((session) => session.close());
    }
  });

  // Task 99f1d1ec (formal/usage F4): onRestoredCost runs inside
  // resumeSession, as in the local Claude backend. A refine that cannot be
  // saved stops the resume; the next resume on a working disk counts the
  // run from the restored cost.
  // MUTANT: the refine logs and goes on (the resume starts and run 2 counts
  // 0 of its 1).
  it("stops a resumed Claude run whose refine cannot be saved", async () => {
    const fake = new FakeBackend({
      session: {
        onSend: (_t, _a, s) =>
          s.completeTurn({
            text: "reply",
            usage: {
              inputTokens: 1,
              outputTokens: 1,
              cacheReadInputTokens: 0,
              cacheCreationInputTokens: 0,
            },
            cost: 1,
          }),
      },
    });
    let file = "";
    let failSave = true;
    let refines = 0;
    let minted: string | undefined;
    const resumeSession = fake.resumeSession.bind(fake);
    fake.resumeSession = (sessionId, opts) => {
      if (opts.onRestoredCost) {
        refines++;
        minted = opts.env?.ISOMUX_AGENT_TOKEN;
        // A directory at the temp path: the refine's save fails.
        if (failSave) mkdirSync(file + ".tmp", { recursive: true });
        try {
          opts.onRestoredCost(0);
        } finally {
          if (failSave) rmSync(file + ".tmp", { recursive: true });
        }
      }
      return resumeSession(sessionId, opts);
    };
    const { mgr, job, run } = await primaryRunThenLeaf(fake, {
      persistence: {
        ...makeFakeCronPersistence(),
        loadRunSessionsMap: cronPersistence.loadRunSessionsMap,
        accumulateRunSessionUsage: cronPersistence.accumulateRunSessionUsage,
        rollRunSessionUsageOnResume:
          cronPersistence.rollRunSessionUsageOnResume,
        setRunRestoredResumeCost: cronPersistence.setRunRestoredResumeCost,
      },
    });
    const sid =
      mgr.findRun(job.id, run.id)!.currentSessionId ?? run.rootSessionId;
    file = join(STATE_ROOT, "cronjobs", job.id, run.id, "sessions.json");
    const stored = () =>
      cronPersistence.loadRunSessionsMap(job.id, run.id)[sid];
    try {
      // Run 1 reported 1 and was killed before a cost-state: the CLI
      // restores 0.
      const sessionsBefore = fake.resumeSessionCount;
      expect(
        await mgr.sendRunMessage(job.id, run.id, "next", "Nil"),
      ).toMatchObject({ ok: false, code: "resume_failed" });
      expect(refines).toBe(1);
      expect(fake.resumeSessionCount).toBe(sessionsBefore);
      expect(typeof minted).toBe("string");
      expect(resolveToken(minted!)).toBeNull();
      // The roll saved (base 1); the refine saved nothing.
      expect(stored().resumeCostBaseUSD).toBe(1);

      failSave = false;
      expect(
        await mgr.sendRunMessage(job.id, run.id, "again", "Nil"),
      ).toMatchObject({ ok: true });
      await waitFor(
        () => mgr.findRun(job.id, run.id)?.status === "completed",
        "resumed turn finalized",
      );
      expect(refines).toBe(2);
      // Run 2 reports 0 + 1.
      expect(stored().usage?.costUSD).toBe(1);
      expect(stored().priorRunsUsage?.costUSD).toBe(1);
    } finally {
      fake.sessions.forEach((session) => session.close());
    }
  });

  it("a resumed turn injects a fresh RUN bearer resolving to {cron-run, job, run}; finalize revokes it", async () => {
    let sends = 0;
    const fake = new FakeBackend({
      session: {
        // Primary turn (send #1) completes; the resumed turn (send #2) stays
        // live so we can inspect its token before finalize revokes it.
        onSend: (_t, _a, s) => {
          if (++sends === 1) s.completeTurn({ text: "done" });
        },
      },
    });
    const { mgr, job, run } = await primaryRunThenLeaf(fake);

    await mgr.sendRunMessage(job.id, run.id, "follow up", "Nil");
    await waitFor(
      () => getRunTokenRaw(job.id, run.id) !== null,
      "resumed run active",
    );

    const resumed = fake.lastSession!;
    expect(resumed.isResume).toBe(true);
    const raw = resumed.opts.env?.ISOMUX_AGENT_TOKEN;
    expect(typeof raw).toBe("string");
    const id = resolveToken(raw as string)!;
    expect(id.scope).toBe("cron-run");
    expect(id.cronjobId).toBe(job.id);
    expect(id.runId).toBe(run.id);
    expect([...id.capabilities].sort()).toEqual([
      "agent:send-as-cron",
      "self:affordance",
      "task:read",
      "task:write",
    ]);
    // Redaction: the run token must not ride in the resumed run's system prompt.
    expect(resumed.opts.systemPrompt ?? "").not.toContain(raw as string);

    // Once active is installed, endRun owns the revoke.
    resumed.completeTurn({ text: "done2" });
    await waitFor(
      () => getRunTokenRaw(job.id, run.id) === null,
      "resumed token revoked at finalize",
    );
    expect(resolveToken(raw as string)).toBeNull();
    fake.sessions.forEach((s) => s.close());
  });

  // Task 2abdc171: a Claude run's session env file (engine-env.ts) holds the
  // variable keys its commands got, under the run's stream id, so it must
  // not outlive the run: a removed key would stay on disk in every old run's
  // file. The fake backend skips the spawn step, so the test writes the file
  // where the step writes it: the agent root of the run's host, keyed by the
  // agentId the session got.
  // MUTANTS: releaseSession does not remove it; claudeEnvOwner not set at
  // the fire site, or in installResumedActive.
  // Task ed291ac9: the resumed process first ends the cut turn (an input of
  // its own), then answers. MUTANT: the marked end ends the run and closes
  // its session (dies on the status, and then on the reply).
  it("a resumed turn does not end at the engine's own end of the cut turn, but at its reply", async () => {
    const fake = new FakeBackend({
      session: {
        onSend: (_t, _a, s) => {
          if (!s.isResume) return s.completeTurn({ text: "primary" });
          s.push({
            kind: "turn_completed",
            status: "completed",
            engineInput: true,
          });
        },
      },
    });
    const { mgr, job, run } = await primaryRunThenLeaf(fake);
    const row = () => mgr.findRun(job.id, run.id)!;
    try {
      await mgr.sendRunMessage(job.id, run.id, "next", "Nil");
      const resumed = fake.lastSession!;
      expect(resumed.isResume).toBe(true);
      await waitFor(() => resumed.sent.length === 1, "follow-up sent");
      await settle();
      expect(row().status).toBe("running");
      expect(resumed.closed).toBe(false);

      resumed.completeTurn({ text: "the reply" });
      await waitFor(() => row().status === "completed", "run ended");
      expect(resumed.closed).toBe(true);
      expect(row().previewText).toBe("the reply");
    } finally {
      fake.sessions.forEach((session) => session.close());
    }
  });

  it("a Claude run's env file goes when the run ends, and again after a resumed turn", async () => {
    const written: string[] = [];
    const writeAtSpawn = (agentId: string | undefined) => {
      const host = hostFor(null);
      const file = claudeEnvFilePath(host.agentRoot(), agentId!);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "export ANTHROPIC_API_KEY='k'\n", { mode: 0o600 });
      written.push(file);
    };
    let sends = 0;
    const fake = new FakeBackend({
      session: {
        onSend: (_t, _a, s) => {
          writeAtSpawn(s.opts.agentId);
          if (++sends === 1) s.completeTurn({ text: "done" });
        },
      },
    });
    const { mgr, job, run } = await primaryRunThenLeaf(fake);
    // The run's session got the run's stream id, and the file is gone.
    expect(written).toHaveLength(1);
    expect(fake.sessions[0].opts.agentId).toBe(cronjobRunStreamId(run.id));
    await waitFor(() => !existsSync(written[0]), "primary run's file removed");

    await mgr.sendRunMessage(job.id, run.id, "follow up", "Nil");
    await waitFor(() => written.length === 2, "resumed turn spawned");
    expect(written[1]).toBe(written[0]);
    expect(existsSync(written[1])).toBe(true);
    fake.lastSession!.completeTurn({ text: "done2" });
    await waitFor(() => !existsSync(written[1]), "resumed run's file removed");
    fake.sessions.forEach((s) => s.close());
  });

  it("a post-mint, pre-install failure (install-time emit throws) revokes the token - no leak", async () => {
    // resumeSession SUCCEEDS (token minted + injected), but installResumedActive
    // throws AFTER it sets the run slot (its cronjob_run_updated emit throws). Without
    // the guard the token would outlive the run with no terminal owner (finalize
    // never runs). The shared abortResumedRunToken path must revoke + clean up.
    let sends = 0;
    const fake = new FakeBackend({
      session: {
        onSend: (_t, _a, s) => {
          if (++sends === 1) s.completeTurn({ text: "primary done" });
        },
      },
    });
    // Arm a throwing sink: after the primary finalizes ("completed"), the next
    // "running" cronjob_run_updated is the resume's installResumedActive emit.
    let armed = false;
    const sink = (e: CronEvent) => {
      if (
        armed &&
        e.type === "cronjob_run_updated" &&
        e.run.status === "running"
      )
        throw new Error("boom (install-time emit)");
    };
    const mgr = createCronjobManager(
      baseDeps({
        resolveBackend: () => fake,
        resolveEnv: () => ({ CLAUDE_CONFIG_DIR: CLAUDE_CFG }),
        eventSink: sink,
      }),
    );
    const job = mgr.addCronjob(intervalInput("ResumeLeakJob"));
    const run = mgr.runCronjobNow(job.id, "Nil")!;
    await waitFor(
      () => mgr.findRun(job.id, run.id)?.status === "completed",
      "primary finalized",
    );
    const finalized = mgr.findRun(job.id, run.id)!;
    seedLeafSession(
      STATE_ROOT,
      finalized.currentSessionId ?? finalized.rootSessionId,
    );
    expect(getRunTokenRaw(job.id, run.id)).toBeNull(); // primary token revoked
    const ended = JSON.parse(JSON.stringify(finalized)) as CronjobRun;

    armed = true;
    const sessionsBefore = fake.sessions.length;
    const result = await mgr.sendRunMessage(job.id, run.id, "follow up", "Nil");
    expect(result).toMatchObject({ ok: false, code: "resume_failed" });
    // The resumed turn's token was minted then revoked by the post-mint guard -
    // not leaked - and its session was closed.
    const resumed = fake.sessions[sessionsBefore];
    const minted = resumed?.opts.env?.ISOMUX_AGENT_TOKEN;
    expect(typeof minted).toBe("string");
    expect(resolveToken(minted!)).toBeNull();
    expect(resumed.closed).toBe(true);
    // The reopen was written before its emit threw (task abc438ee): the row
    // is back as it ended, not "running" with no turn behind it, so the
    // member's next follow-up starts.
    const after = mgr.findRun(job.id, run.id)!;
    expect([after.status, after.endedAt, after.errorReason]).toEqual([
      ended.status,
      ended.endedAt,
      ended.errorReason,
    ]);
    armed = false;
    expect(
      await mgr.sendRunMessage(job.id, run.id, "again", "Nil"),
    ).toMatchObject({ ok: true });
    fake.sessions.forEach((s) => s.close());
  });

  // Task eb9002b4: a follow-up stopped before the backend recorded it, and
  // the edited text kept on every failed run edit.
  describe("run edits after Stop", () => {
    const FORK = "cron-fork-1";

    async function stoppedFollowUp(
      backendUsers: string[],
      // What the session does with send #3 (the edited follow-up) and later.
      onLaterSend?: (s: FakeSession, send: number) => void,
      over: Partial<CronDeps> = {},
    ) {
      let sends = 0;
      // FakeBackend keeps its config by reference: the transcript and fork
      // result are filled in once the run's session ids exist.
      const cfg: FakeBackendConfig = {
        session: {
          // Primary turn completes; the follow-up (send #2) is stopped;
          // anything later stays live.
          onSend: (_t, _a, s) => {
            sends++;
            if (sends === 1) s.completeTurn({ text: "done" });
            if (sends === 2) s.completeTurn({ status: "interrupted" });
            if (sends >= 3) onLaterSend?.(s, sends);
          },
        },
      };
      const fake = new FakeBackend(cfg);
      // Real run persistence: the edit reads the run log from disk.
      const { mgr, job, run } = await primaryRunThenLeaf(fake, {
        persistence: cronPersistence,
        ...over,
      });
      const leaf = () => {
        const r = mgr.findRun(job.id, run.id)!;
        return r.currentSessionId ?? r.rootSessionId;
      };
      await mgr.sendRunMessage(job.id, run.id, "follow up", "Nil");
      await waitFor(
        () => sends === 2 && mgr.findRun(job.id, run.id)?.status !== "running",
        "follow-up stopped",
      );
      // The backend transcript: the job prompt (absent from the run log),
      // then whatever the test says the backend recorded.
      cfg.sessionMessages = ["do the thing", ...backendUsers].flatMap(
        (text, i) => [
          { uuid: `u-${i}`, role: "user" as const, text },
          { uuid: `a-${i}`, role: "assistant" as const, text: "done" },
        ],
      );
      cfg.forkResult = {
        kind: "fork",
        sessionId: FORK,
        forkedFromSessionId: leaf(),
      };
      const followId = mgr
        .getRunTranscript(job.id, run.id)
        .entries.find(
          (e) => e.kind === "user_message" && e.content === "follow up",
        )!.id;
      return { fake, mgr, job, run, followId };
    }

    const failedEdits = (
      mgr: ReturnType<typeof createCronjobManager>,
      jobId: string,
      runId: string,
    ) =>
      mgr
        .getRunTranscript(jobId, runId)
        .entries.filter((e) => e.kind === "error")
        .map((e) => failedEditText(e.metadata))
        // The stopped follow-up leaves its own error entry, with no edit.
        .filter((text) => text !== null);

    it("branches with the whole history when the follow-up never reached the backend", async () => {
      const { fake, mgr, job, run, followId } = await stoppedFollowUp([]);
      await mgr.editRunMessage(job.id, run.id, followId, "follow up, fixed");
      expect(failedEdits(mgr, job.id, run.id)).toEqual([]);
      expect(fake.forkCount).toBe(1);
      expect(fake.lastForkTarget).toBeNull();
      expect(fake.lastSession!.sent.at(-1)?.text).toContain("follow up, fixed");
      fake.sessions.forEach((s) => s.close());
    });

    it("revokes the token and keeps the text when the fork's resume throws", async () => {
      const { fake, mgr, job, run, followId } = await stoppedFollowUp([]);
      let minted: string | undefined;
      fake.resumeSession = (_sessionId, opts) => {
        minted = opts.env?.ISOMUX_AGENT_TOKEN;
        throw new Error("boom (fork resume)");
      };
      await mgr.editRunMessage(job.id, run.id, followId, "kept after resume");
      expect(fake.forkCount).toBe(1);
      expect(typeof minted).toBe("string");
      expect(resolveToken(minted!)).toBeNull();
      expect(failedEdits(mgr, job.id, run.id)).toEqual(["kept after resume"]);
      fake.sessions.forEach((s) => s.close());
    });

    it("keeps refusing, with the text, when other user text follows the prompt", async () => {
      const { fake, mgr, job, run, followId } = await stoppedFollowUp([
        "follow up (wrapped)",
      ]);
      await mgr.editRunMessage(job.id, run.id, followId, "kept text");
      expect(fake.forkCount).toBe(0);
      expect(failedEdits(mgr, job.id, run.id)).toEqual(["kept text"]);
      fake.sessions.forEach((s) => s.close());
    });

    it("keeps the text on the error of an edited turn whose send is rejected", async () => {
      const { fake, mgr, job, run, followId } = await stoppedFollowUp(
        [],
        () => {
          throw new Error("send refused");
        },
      );
      // The test's own send failure, found by its injected message.
      const sendErrors = () =>
        mgr
          .getRunTranscript(job.id, run.id)
          .entries.filter(
            (e) => e.kind === "error" && e.content.includes("send refused"),
          );
      await mgr.editRunMessage(job.id, run.id, followId, "kept after send");
      // Wait for the error itself, then assert its mark, so a missing mark
      // fails on the metadata rather than as a wait timeout.
      await waitFor(() => sendErrors().length > 0, "send error written");
      expect(sendErrors().map((e) => failedEditText(e.metadata))).toEqual([
        "kept after send",
      ]);
      fake.sessions.forEach((s) => s.close());
    });

    it("keeps the text on the errors of an edited turn that fails in the event stream", async () => {
      const { fake, mgr, job, run, followId } = await stoppedFollowUp(
        [],
        (s) => {
          s.push({ kind: "error", message: "provider exploded" });
          s.completeTurn({ status: "failed", error: "provider exploded" });
        },
      );
      const ended = () => mgr.findRun(job.id, run.id)?.status !== "running";
      await mgr.editRunMessage(job.id, run.id, followId, "kept after stream");
      await waitFor(ended, "edited turn ended");
      const errorsAfter = (content: string) => {
        const entries = mgr.getRunTranscript(job.id, run.id).entries;
        const from = entries.findIndex(
          (e) => e.kind === "user_message" && e.content === content,
        );
        return entries
          .slice(from)
          .filter((e) => e.kind === "error")
          .map((e) => failedEditText(e.metadata));
      };
      const edited = errorsAfter("kept after stream");
      expect(edited.length).toBeGreaterThan(0);
      for (const text of edited) expect(text).toBe("kept after stream");
      // The mark ends with the edited turn: a later follow-up's failure is
      // not an edit failure.
      seedLeafSession(STATE_ROOT, FORK);
      await mgr.sendRunMessage(job.id, run.id, "later", "Nil");
      await waitFor(
        () => ended() && errorsAfter("later").length > 0,
        "later turn ended",
      );
      for (const text of errorsAfter("later")) expect(text).toBeNull();
      fake.sessions.forEach((s) => s.close());
    });

    it("keeps the text when the run is busy", async () => {
      const { fake, mgr, job, run, followId } = await stoppedFollowUp([]);
      await mgr.sendRunMessage(job.id, run.id, "third", "Nil");
      await waitFor(
        () => mgr.findRun(job.id, run.id)?.status === "running",
        "run busy",
      );
      await mgr.editRunMessage(job.id, run.id, followId, "kept while busy");
      expect(failedEdits(mgr, job.id, run.id)).toEqual(["kept while busy"]);
      fake.sessions.forEach((s) => s.close());
    });

    // The turn is over, but the disk refused its end (task 1a0756f5): the
    // row still says running, so a turn resumed on it would have no state to
    // go back to. MUTANT: no busy check on a waiting end (dies on the counts).
    it("a run whose end waits for the disk is busy for a send and an edit, with no engine session, until a tick saves it", async () => {
      const sched = fakeScheduler();
      let jobId = "";
      let ended: FakeSession | null = null;
      const tmp = () => join(STATE_ROOT, "cronjobs", jobId, "runs.json.tmp");
      const { fake, mgr, job, run, followId } = await stoppedFollowUp(
        [],
        (s, send) => {
          if (send !== 3) return;
          // A directory in the place of the temp file: each write fails.
          mkdirSync(tmp(), { recursive: true });
          s.completeTurn({ text: "third done" });
          ended = s;
        },
        { scheduler: sched.scheduler },
      );
      jobId = job.id;
      mgr.startCronjobScheduler();
      try {
        await mgr.sendRunMessage(job.id, run.id, "third", "Nil");
        await waitFor(() => ended?.closed === true, "third turn over");
        const engine = () => [fake.resumeSessionCount, fake.forkCount];
        const before = engine();
        const sent = await mgr.sendRunMessage(job.id, run.id, "4th", "Nil");
        expect(sent).toMatchObject({ ok: false, code: "run_busy" });
        await mgr.editRunMessage(job.id, run.id, followId, "kept while waits");
        expect(engine()).toEqual(before);
        expect(failedEdits(mgr, job.id, run.id)).toEqual(["kept while waits"]);
      } finally {
        rmSync(tmp(), { recursive: true, force: true });
      }
      expect(mgr.findRun(job.id, run.id)?.status).toBe("running");
      sched.intervals[0].fn();
      expect(mgr.findRun(job.id, run.id)?.status).toBe("completed");
      const sent = await mgr.sendRunMessage(job.id, run.id, "4th", "Nil");
      expect(sent.ok).toBe(true);
      fake.sessions.forEach((s) => s.close());
    });
  });
});

it("a finalized Claude run resumes with its launch root after an account change", async () => {
  let root = join(STATE_ROOT, "cron-old-root");
  const fake = new FakeBackend({
    session: {
      onSend: (_text, _attachments, session) =>
        session.completeTurn({ text: "ok" }),
    },
  });
  const persistence = makeFakeCronPersistence();
  const mgr = createCronjobManager(
    baseDeps({
      resolveBackend: () => fake,
      resolveEnv: () => ({ CLAUDE_CONFIG_DIR: root }),
      persistence,
    }),
  );
  const job = mgr.addCronjob(intervalInput("Pinned cron"));
  const run = mgr.runCronjobNow(job.id, "Nil")!;
  for (
    let i = 0;
    i < 200 && mgr.findRun(job.id, run.id)?.status !== "completed";
    i++
  )
    await Bun.sleep(5);
  expect(mgr.findRun(job.id, run.id)?.status).toBe("completed");
  const sid = fake.sessions[0].sessionId;
  const oldRoot = root;
  expect(persistence.getRunSessionClaudeConfigDir(job.id, run.id, sid)).toBe(
    oldRoot,
  );
  root = join(STATE_ROOT, "cron-new-root");
  await mgr.sendRunMessage(job.id, run.id, "resume", "Nil");
  expect(fake.sessions.at(-1)?.isResume).toBe(true);
  expect(fake.sessions.at(-1)?.opts.env?.CLAUDE_CONFIG_DIR).toBe(oldRoot);
  expect(persistence.getRunSessionClaudeConfigDir(job.id, run.id, sid)).toBe(
    oldRoot,
  );
  for (
    let i = 0;
    i < 200 && mgr.findRun(job.id, run.id)?.status !== "completed";
    i++
  )
    await Bun.sleep(5);
  expect(mgr.findRun(job.id, run.id)?.status).toBe("completed");
});
