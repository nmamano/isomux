// A schedule run that a restart of the office cuts (task 585d8ddc), driven
// through the manager on the real run files, with one manager per server
// process (cronjob-restart-fixture.ts). The properties:
// - the cut run goes on after the boot in its own session, once, whichever
//   comes first: the death of its engine or the office's stop signal;
// - it holds its slot from the boot, so no slot starts a second run;
// - it gets the time it had left, and what may stop a start is asked again
//   right before it goes on;
// - a command, and a send to an agent, never run again;
// - a run that cannot go on says why, and one notice goes out for a schedule,
//   however many of its runs one restart cut;
// - a follow-up, and a row of an older version, end as before, in silence.
// The rules alone: ../cronjob-restart.test.ts.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { AskRunResult } from "../ask-command-runner.ts";
import * as cronPersistence from "../cronjob-persistence.ts";
import { _testResetTokens, getRunTokenRaw } from "../identity/tokens.ts";
import { forgetMemberOsUser, recordMemberOsUser } from "../member-os-users.ts";
import { setFolderOwnersForTest } from "../office-folder-rule.ts";
import type { ScheduleFallback } from "../provider-fallback.ts";
import { RESTART_WAKE_TEXT } from "../restart-wake.ts";
import { createMember, deleteUserById } from "../users.ts";
import {
  runsInFolder,
  type Cronjob,
  type CronjobRun,
} from "../../shared/types.ts";
import type { MessageKey } from "../../shared/i18n/translate.ts";
import type { CronDeps } from "./cronjob-manager-fixture.ts";
import {
  bootProcess,
  clearSchedules,
  editRows,
  HOUR,
  jobInput,
  LINK,
  MINUTE,
  newClock,
  SECOND,
  type BootOptions,
  type Clock,
  type Process,
} from "./cronjob-restart-fixture.ts";
import type { FakeSession } from "./fake-backend.ts";
import { isolateMember } from "./member-host-fixture.ts";
import { settle } from "./settle.ts";

const AGENT = "agent-1700000000000-abcd";
const TARGET = { kind: "agent", agentId: AGENT } as const;
// The boot, the agents' restore and the first batch of go-ons are over.
const GONE_ON = 15 * SECOND;

let clock: Clock;
const scratch: string[] = [];
beforeEach(() => {
  clearSchedules();
  clock = newClock();
});
afterEach(() => {
  _testResetTokens();
  clearSchedules();
  for (const dir of scratch.splice(0))
    rmSync(dir, { recursive: true, force: true });
});
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "cron-restart-"));
  scratch.push(dir);
  return dir;
};
const boot = (opts?: BootOptions) => bootProcess(clock, opts);

// The catalog keys of a run's reason, the outer one first.
const reasonKeys = (run: CronjobRun): string[] =>
  [
    ...JSON.stringify(run.errorReasonMessage ?? []).matchAll(
      /"key":"systemEntries\.scheduleRun\.([\w.]+)"/g,
    ),
  ].map((m) => m[1]);
const key = (name: string) => `systemEntries.scheduleRun.${name}` as MessageKey;

const entries = (p: Process, run: CronjobRun) =>
  p.mgr.getRunTranscript(run.cronjobId, run.id).entries;
const errorLines = (p: Process, run: CronjobRun) =>
  entries(p, run).filter((e) => e.kind === "error");

// A schedule whose run is at work in its session when the test cuts it.
async function runAtWork(
  p: Process,
  over: Parameters<typeof jobInput>[0] = {},
) {
  const job = p.mgr.addCronjob(jobInput(over));
  const run = await p.fire(job.id);
  const session = p.fake.lastSession!;
  session.push({ kind: "assistant_text", text: "half of it is done" });
  await settle();
  // The enabling condition of every case that cuts it.
  expect(p.run(job.id, run.id)).toMatchObject({
    status: "running",
    rootSessionId: session.sessionId,
  });
  return { job, run, session };
}

describe("a run that a restart cut", () => {
  it("goes on once in its own session when the agents are back, and no slot starts a second run", async () => {
    const before = await boot();
    const { job, run, session } = await runAtWork(before);
    await before.stop();
    // The stop is no end: the row waits for the boot.
    expect(before.run(job.id, run.id).status).toBe("running");
    expect(errorLines(before, run)).toEqual([]);

    // Down across the next slot.
    clock.t += 90 * MINUTE;
    const agents = Promise.withResolvers<void>();
    const after = await boot({ agentsReady: agents.promise });
    // What the row says at the moment the session opens: a crash from here on
    // is the second cut.
    const turnAtOpen: unknown[] = [];
    const resume = after.fake.resumeSession.bind(after.fake);
    after.fake.resumeSession = (id, opts) => {
      turnAtOpen.push(after.run(job.id, run.id).turn);
      return resume(id, opts);
    };
    await after.advance(2 * MINUTE);
    // The overdue slot found the run in flight, and a message is refused.
    expect(after.runs(job.id).map((r) => r.status)).toEqual([
      "running",
      "skipped",
    ]);
    expect(
      await after.mgr.sendRunMessage(job.id, run.id, "hello", "Nil"),
    ).toMatchObject({ ok: false, code: "run_busy" });
    expect(after.fake.sessions).toEqual([]);

    agents.resolve();
    await settle();
    await after.advance(GONE_ON);
    expect([
      after.fake.createSessionCount,
      after.fake.resumeSessionCount,
      after.fake.lastSession?.sessionId,
    ]).toEqual([0, 1, session.sessionId]);
    expect(turnAtOpen).toEqual(["continued"]);
    expect(after.fake.lastSession!.sent.map((s) => s.text)).toEqual([
      RESTART_WAKE_TEXT,
    ]);

    after.fake.lastSession!.completeTurn({ text: "all of it is done" });
    await settle();
    await after.advance(5 * MINUTE);
    const done = after.run(job.id, run.id);
    expect(done).toMatchObject({
      status: "completed",
      startedAt: run.startedAt,
      rootSessionId: session.sessionId,
      previewText: "all of it is done",
    });
    expect(after.runs(job.id)).toHaveLength(2);
    expect(after.fake.sessions).toHaveLength(1);
    expect(after.notices).toEqual([]);
    // One conversation: the work before the cut, a line for the restart, the
    // work after it.
    expect(
      entries(after, run).map((e) =>
        e.kind === "text"
          ? e.content
          : JSON.stringify(e.message ?? "").includes(key("continued"))
            ? "continued"
            : e.kind,
      ),
    ).toEqual(["half of it is done", "continued", "all of it is done"]);
  });

  // The engine gets the same signal as the office and can die first.
  const deaths: [string, (s: FakeSession) => void][] = [
    [
      "its process is ended by the signal",
      (s) =>
        s.failStream(
          new Error("Claude Code process terminated by signal SIGTERM"),
        ),
    ],
    [
      "its turn fails with the signal's exit code",
      (s) =>
        s.completeTurn({
          status: "failed",
          error: "Claude Code process exited with code 143",
        }),
    ],
    [
      "its turn is interrupted with no reason",
      (s) => s.completeTurn({ status: "interrupted" }),
    ],
    [
      "it reports an error during the execution",
      (s) =>
        s.completeTurn({
          status: "failed",
          error: "Agent stopped: error_during_execution. ",
        }),
    ],
    [
      "it reports an error event",
      (s) => s.push({ kind: "error", message: "process exited with code 143" }),
    ],
    ["its stream ends", (s) => s.endStream()],
    ["its stream breaks", (s) => s.failStream(new Error("fetch failed"))],
  ];
  for (const [name, die] of deaths)
    it(`goes on also when the engine dies before the stop shows: ${name}`, async () => {
      const before = await boot();
      const { job, run, session } = await runAtWork(before);
      await before.stopAfterDeaths(() => die(session));
      expect(before.run(job.id, run.id).status).toBe("running");
      expect(errorLines(before, run)).toEqual([]);
      const after = await boot();
      await after.advance(GONE_ON);
      expect(after.fake.lastSession?.sessionId).toBe(session.sessionId);
    });

  it("goes on when the send of its prompt breaks as the office stops", async () => {
    const before = await boot({ backend: { session: { manualSend: true } } });
    const { job, run, session } = await runAtWork(before);
    await before.stopAfterDeaths(() => session.failSends(new Error("EPIPE")));
    expect(before.run(job.id, run.id).status).toBe("running");
    expect(errorLines(before, run)).toEqual([]);
  });

  it("ends no follow-up when its send breaks as the office stops", async () => {
    const before = await boot({ backend: { session: { manualSend: true } } });
    const { job, run, session } = await runAtWork(before);
    session.completeTurn({ text: "done" });
    await settle();
    expect(before.run(job.id, run.id).status).toBe("completed");
    await before.mgr.sendRunMessage(job.id, run.id, "and this?", "Nil");
    const followUp = before.fake.lastSession!;
    expect(followUp).not.toBe(session);
    await before.stopAfterDeaths(() => followUp.failSends(new Error("EPIPE")));
    expect(before.run(job.id, run.id).status).toBe("running");
    expect(errorLines(before, run)).toEqual([]);
  });

  it("a death with no stop ends the run a moment later, with the engine's words", async () => {
    const p = await boot();
    const { job, run, session } = await runAtWork(p);
    session.failStream(new Error("Claude Code process exited with code 137"));
    await settle();
    expect(p.run(job.id, run.id).status).toBe("running");
    await p.advance(2 * SECOND);
    const ended = p.run(job.id, run.id);
    expect(ended.status).toBe("failed");
    expect(ended.errorReason).toContain("137");
    expect(errorLines(p, run)).toHaveLength(1);
    expect(p.notices).toHaveLength(1);
  });

  it("an engine's own error ends the run at once", async () => {
    const p = await boot();
    const { job, run, session } = await runAtWork(p);
    session.completeTurn({ status: "failed", error: "model not found" });
    await settle();
    expect(p.run(job.id, run.id)).toMatchObject({
      status: "failed",
      errorReason: "model not found",
    });
  });

  it("is still the schedule's own run after it went on: a due slot is skipped, and a failure is told", async () => {
    const before = await boot();
    const { job, run } = await runAtWork(before, {
      schedule: { type: "interval", minutes: 5 },
    });
    await before.stop();
    const after = await boot();
    await after.advance(GONE_ON);
    expect(after.fake.resumeSessionCount).toBe(1);
    await after.advance(6 * MINUTE);
    expect(after.runs(job.id).map((r) => r.status)).toEqual([
      "running",
      "skipped",
    ]);
    after.fake.lastSession!.completeTurn({
      status: "failed",
      error: "model not found",
    });
    await settle();
    expect(after.run(job.id, run.id).status).toBe("failed");
    expect(after.notices.map((n) => n.jobId)).toEqual([job.id]);
  });

  it("a session that does not open ends the run failed, and its token is gone", async () => {
    const before = await boot();
    const { job, run } = await runAtWork(before);
    await before.stop();
    const after = await boot();
    let token: string | null = null;
    after.fake.resumeSession = () => {
      token = getRunTokenRaw(job.id, run.id);
      throw new Error("spawn failed");
    };
    await after.advance(GONE_ON);
    const ended = after.run(job.id, run.id);
    expect([ended.status, ...reasonKeys(ended)]).toEqual([
      "failed",
      "goOnRefused",
      "resumeFailed",
    ]);
    // The enabling condition: the session would have had one.
    expect(token).not.toBeNull();
    expect(getRunTokenRaw(job.id, run.id)).toBeNull();
    expect(after.notices).toHaveLength(1);
  });

  it("cut again after it went on, it ends failed and tells it", async () => {
    const first = await boot();
    const { job, run } = await runAtWork(first);
    await first.stop();
    const second = await boot();
    await second.advance(GONE_ON);
    expect(second.fake.resumeSessionCount).toBe(1);
    // A clean stop too.
    await second.stop();
    const third = await boot();
    await third.advance(GONE_ON);
    const ended = third.run(job.id, run.id);
    expect([ended.status, ...reasonKeys(ended)]).toEqual([
      "failed",
      "cutTwice",
    ]);
    expect(third.fake.sessions).toEqual([]);
    expect(third.notices.map((n) => n.jobId)).toEqual([job.id]);
  });

  it("still goes on after two stops with no go-on between them, with the time it had at the first", async () => {
    const first = await boot();
    const { job, run } = await runAtWork(first);
    await first.advance(20 * MINUTE);
    await first.stop();
    clock.t += 5 * HOUR;
    const second = await boot();
    await second.advance(3 * SECOND);
    expect(second.fake.sessions).toEqual([]);
    await second.stop();
    clock.t += 5 * HOUR;
    const third = await boot();
    await third.advance(GONE_ON);
    expect(third.fake.resumeSessionCount).toBe(1);
    // 20 of its 30 minutes were gone. The time down does not count.
    await third.advance(9 * MINUTE);
    expect(third.run(job.id, run.id).status).toBe("running");
    await third.advance(MINUTE);
    expect(third.run(job.id, run.id).status).toBe("timed_out");
  });

  it("after a crash, its time counts to the last entry of its log", async () => {
    const before = await boot();
    const { job, run, session } = await runAtWork(before);
    await before.advance(12 * MINUTE);
    session.push({ kind: "assistant_text", text: "more" });
    await settle();
    await before.advance(5 * MINUTE);
    before.crash();
    clock.t += HOUR;
    const after = await boot();
    await after.advance(GONE_ON);
    await after.advance(17 * MINUTE);
    expect(after.run(job.id, run.id).status).toBe("running");
    await after.advance(MINUTE);
    expect(after.run(job.id, run.id).status).toBe("timed_out");
  });

  it("goes on for Run now and a webhook too, three at a time", async () => {
    const before = await boot();
    const job = before.mgr.addCronjob(jobInput());
    before.mgr.runCronjobNow(job.id, "Nil");
    for (let i = 0; i < 3; i++)
      before.mgr.runCronjobFromWebhook(job.id, LINK, "block");
    await settle();
    expect(before.fake.sessions).toHaveLength(4);
    await before.stop();
    const after = await boot();
    await after.advance(GONE_ON);
    expect(after.fake.resumeSessionCount).toBe(3);
    await after.advance(20 * SECOND);
    expect(after.fake.resumeSessionCount).toBe(4);
  });

  it("goes on also when the restore of the agents fails", async () => {
    const before = await boot();
    await runAtWork(before);
    await before.stop();
    const restore = Promise.reject(new Error("agents.json is broken"));
    restore.catch(() => {});
    const after = await boot({ agentsReady: restore });
    await after.advance(GONE_ON);
    expect(after.fake.resumeSessionCount).toBe(1);
  });

  it("a mark that cannot be saved starts nothing", async () => {
    const before = await boot();
    const { job, run } = await runAtWork(before);
    await before.stop();
    let full = false;
    const after = await boot({
      over: {
        persistence: {
          ...cronPersistence,
          updateRunOrThrow: (...args) => {
            if (full) throw new Error("ENOSPC");
            return cronPersistence.updateRunOrThrow(...args);
          },
        },
      },
    });
    full = true;
    await after.advance(GONE_ON);
    expect(after.fake.sessions).toEqual([]);
    full = false;
    await after.advance(2 * MINUTE);
    expect([after.run(job.id, run.id).status, after.notices.length]).toEqual([
      "failed",
      1,
    ]);
    expect(after.fake.sessions).toEqual([]);
  });

  it("an edit of a later message that never reached the engine keeps the whole conversation", async () => {
    const before = await boot();
    const { job, run, session } = await runAtWork(before);
    await before.stop();
    const after = await boot({
      backend: {
        session: { onSend: (_t, _a, s) => s.completeTurn({ text: "done" }) },
        // The engine has the prompt and the go-on, and not "hello".
        sessionMessages: [
          { role: "user", text: "do the thing", uuid: "m1" },
          { role: "assistant", text: "half of it is done", uuid: "m2" },
          {
            role: "user",
            text: `[2027-01-15 08:00 PST] ${RESTART_WAKE_TEXT}`,
            uuid: "m3",
          },
          { role: "assistant", text: "done", uuid: "m4" },
        ],
        forkResult: {
          kind: "fork",
          sessionId: "forked",
          forkedFromSessionId: session.sessionId,
        },
      },
    });
    await after.advance(GONE_ON);
    expect(after.run(job.id, run.id).status).toBe("completed");
    expect(
      await after.mgr.sendRunMessage(job.id, run.id, "hello", "Nil"),
    ).toMatchObject({ ok: true });
    await settle();
    const sent = entries(after, run).find((e) => e.kind === "user_message")!;
    await after.mgr.editRunMessage(job.id, run.id, sent.id, "hi", "Nil");
    expect([after.fake.forkCount, after.fake.lastForkTarget]).toEqual([
      1,
      null,
    ]);
  });
});

describe("a run that a restart cut before its session started", () => {
  // The wait for the first token of an MCP server after a boot.
  const waiting = () => {
    const gate = Promise.withResolvers<void>();
    return { gate, over: { mcpStartWait: () => gate.promise } };
  };

  it("begins from the start in the same row, with the prompt of its fire", async () => {
    const before = await boot({ over: waiting().over });
    const job = before.mgr.addCronjob(jobInput());
    const run = before.mgr.runCronjobFromWebhook(job.id, LINK, "the block")!;
    await settle();
    expect(before.fake.sessions).toEqual([]);
    before.mgr.updateCronjob(job.id, { prompt: "another thing" });
    await before.stop();

    const after = await boot();
    await after.advance(GONE_ON);
    expect([
      after.fake.createSessionCount,
      after.fake.resumeSessionCount,
    ]).toEqual([1, 0]);
    const session = after.fake.lastSession!;
    expect(session.sent.map((s) => s.text)).toEqual([
      "do the thing\n\nthe block",
    ]);
    session.completeTurn({ text: "done" });
    await settle();
    expect(after.runs(job.id)).toMatchObject([
      {
        id: run.id,
        status: "completed",
        rootSessionId: session.sessionId,
        currentSessionId: session.sessionId,
      },
    ]);
  });

  it("begins also when a check broke as the office stopped", async () => {
    const { gate, over } = waiting();
    const before = await boot({ over });
    const job = before.mgr.addCronjob(jobInput());
    const run = before.mgr.runCronjobNow(job.id, "Nil")!;
    await settle();
    await before.stopAfterDeaths(() =>
      gate.reject(new Error("the runner closed the connection")),
    );
    expect(before.run(job.id, run.id).status).toBe("running");
    const after = await boot();
    await after.advance(GONE_ON);
    expect(after.fake.createSessionCount).toBe(1);
  });

  // The engine gave its session, and the disk refused it for the row.
  const fullForRows: CronDeps["persistence"] = {
    ...cronPersistence,
    updateRun: () => null,
  };

  it("does not begin again when it worked in a session that its row does not name", async () => {
    const before = await boot({ over: { persistence: fullForRows } });
    const job = before.mgr.addCronjob(jobInput());
    const run = await before.fire(job.id);
    before.fake.lastSession!.push({ kind: "assistant_text", text: "half" });
    await settle();
    expect(before.run(job.id, run.id).rootSessionId).toStartWith("pending-");
    before.crash();
    const after = await boot();
    await after.advance(GONE_ON);
    const ended = after.run(job.id, run.id);
    expect([ended.status, ...reasonKeys(ended)]).toEqual([
      "failed",
      "goOnRefused",
      "resumeNoInit",
    ]);
    expect(after.fake.sessions).toEqual([]);
    expect(after.notices).toHaveLength(1);
  });

  it("a stop writes that session on the row, and the run goes on in it", async () => {
    const before = await boot({ over: { persistence: fullForRows } });
    const job = before.mgr.addCronjob(jobInput());
    await before.fire(job.id);
    const { sessionId } = before.fake.lastSession!;
    await before.stop();
    const after = await boot();
    await after.advance(GONE_ON);
    expect([
      after.fake.resumeSessionCount,
      after.fake.lastSession?.sessionId,
    ]).toEqual([1, sessionId]);
  });
});

describe("what is asked again right before a cut run goes on", () => {
  // Each change comes while the go-on waits in its last step. `reason`: the
  // key in the row, after goOnRefused when the go-on refused it.
  interface Change {
    name: string;
    over?: (state: { refused: boolean }) => Partial<CronDeps>;
    job?: Parameters<typeof jobInput>[0];
    change: (p: Process, job: Cronjob, state: { refused: boolean }) => void;
    reason: string[];
    notices: number;
  }
  const folder = () => tempDir();
  const limited = (until: number): ScheduleFallback => ({
    signIn: () => ({ kind: "office", entry: { until } }) as never,
    officeDir: () => null,
    stopped: () => "other",
  });
  const changes: Change[] = [
    {
      name: "the maker reaches less",
      over: (state) => ({
        limitRefusal: () =>
          state.refused ? "the maker reaches less now" : null,
      }),
      change: (_p, _job, state) => (state.refused = true),
      reason: ["goOnRefused"],
      notices: 1,
    },
    {
      name: "company sign-in pauses the member",
      job: { userId: "u-anna" },
      over: (state) => ({ memberPaused: () => state.refused }),
      change: (_p, _job, state) => (state.refused = true),
      reason: ["goOnRefused", "ownerPaused"],
      notices: 1,
    },
    {
      name: "the folder is gone",
      change: (_p, job) => rmSync(job.cwd, { recursive: true, force: true }),
      reason: ["goOnRefused", "startCwd.missing"],
      notices: 1,
    },
    {
      name: "the schedule is edited, then its usage limit is reached",
      change: (p, job) => {
        p.mgr.updateCronjob(job.id, { name: "Every night" });
        const edited = p.mgr.listCronjobs().find((j) => j.id === job.id)!;
        edited.limitWaitUntil = clock.t + HOUR;
      },
      reason: ["goOnRefused"],
      notices: 1,
    },
    {
      name: "the member's own sign-in is at its limit, and the run is on it",
      over: (state) => ({
        signInFallback: {
          ...limited(0),
          signIn: () =>
            state.refused
              ? limited(clock.t + HOUR).signIn(null, "claude", "opus")
              : { kind: "own" },
        },
      }),
      change: (_p, _job, state) => (state.refused = true),
      reason: ["goOnRefused"],
      notices: 1,
    },
    {
      name: "the schedule's host changed",
      change: (_p, job) => {
        job.hostChanges = 1;
      },
      reason: ["goOnRefused", "oldHost"],
      notices: 1,
    },
    {
      name: "the schedule is deleted",
      change: (p, job) => void p.mgr.deleteCronjob(job.id),
      reason: ["jobDeleted"],
      notices: 0,
    },
    {
      name: "a pack turns the schedule off",
      change: (p, job) => void p.mgr.turnOffCronjob(job.id, "off now"),
      reason: [],
      notices: 1,
    },
  ];

  async function cutAndHeld(c: Pick<Change, "over" | "job">) {
    const state = { refused: false };
    const before = await boot({ over: c.over?.(state) });
    const { job, run } = await runAtWork(before, { cwd: folder(), ...c.job });
    await before.stop();
    const gate = Promise.withResolvers<void>();
    let asked = 0;
    const after = await boot({
      over: {
        ...c.over?.(state),
        mcpStartWait: () => {
          asked++;
          return gate.promise;
        },
      },
    });
    await after.advance(GONE_ON);
    // The enabling condition: the go-on is in its wait.
    expect([asked, after.fake.sessions.length]).toEqual([1, 0]);
    const live = after.mgr.listCronjobs().find((j) => j.id === job.id)!;
    return { after, job: live, run, state, gate };
  }

  for (const c of changes)
    it(`${c.name}: nothing goes on, and the run is failed`, async () => {
      const { after, job, run, state, gate } = await cutAndHeld(c);
      c.change(after, job, state);
      gate.resolve();
      await settle();
      await after.advance(2 * SECOND);
      const ended = after.run(job.id, run.id);
      expect(ended.status).toBe("failed");
      expect(reasonKeys(ended).slice(0, c.reason.length)).toEqual(c.reason);
      expect(after.fake.sessions).toEqual([]);
      expect(after.notices).toHaveLength(c.notices);
    });

  it("a change of the schedule's host before the go-on begins refuses it too", async () => {
    const before = await boot();
    const { job, run } = await runAtWork(before);
    await before.stop();
    const after = await boot();
    after.mgr.listCronjobs().find((j) => j.id === job.id)!.hostChanges = 1;
    await after.advance(GONE_ON);
    const ended = after.run(job.id, run.id);
    expect([ended.status, ...reasonKeys(ended)]).toEqual([
      "failed",
      "goOnRefused",
      "oldHost",
    ]);
    expect(after.fake.sessions).toEqual([]);
  });

  // The run's folder is one of the first owner's former OS user
  // (office-folder-rule.ts). The schedule left that folder and has a new
  // owner, whose run may not go on there, unless a person chose the folder
  // for the schedule again.
  for (const started of [true, false])
    for (const [name, at, back] of [
      ["a new owner while the run works", "live", false],
      ["a new owner while the go-on waits", "waits", false],
      ["a new owner, and the folder chosen again", "live", true],
      ["the same owner", "never", false],
      // In its session a run goes on for the owner of now; from the start it
      // is for the owner of when the wait began.
      ["the first owner again while the go-on waits", "returns", started],
    ] as const)
      it(`the folder rule, ${name} (${started ? "in its session" : "from the start"}): ${at === "never" || back ? "goes on" : "nothing goes on"}`, async () => {
        const uid = 64_123;
        const people = ["CutAlice", "CutCarol"].map((who) => {
          const made = createMember(
            `${who}${crypto.randomUUID().slice(0, 8)}`,
            {
              role: "member",
            },
          );
          if (!made.ok) throw new Error(made.error);
          return made.user;
        });
        const [alice, carol] = people;
        const [hers, fine] = [folder(), folder()];
        try {
          setFolderOwnersForTest((path) => ({
            uids: path === hers ? [0, uid] : [0],
            complete: true,
          }));
          recordMemberOsUser(alice.id, { name: "os-alice", uid });
          forgetMemberOsUser(alice.id);
          const passOn = (p: Process, jobId: string) => {
            p.mgr.updateCronjob(jobId, { cwd: fine });
            const passed = p.mgr.setCronjobOwner(jobId, carol.id, carol.name)!;
            // The folder of now fits, so the owner change ends no run and
            // counts as no host change: only the folder rule can refuse.
            expect([passed.userId, passed.cwd, passed.hostChanges]).toEqual([
              carol.id,
              fine,
              undefined,
            ]);
            if (back && at === "live")
              p.mgr.updateCronjob(jobId, { cwd: hers });
          };

          const never = new Promise<void>(() => {});
          const before = await boot(
            started ? {} : { over: { mcpStartWait: () => never } },
          );
          const job = before.mgr.addCronjob(
            jobInput({ cwd: hers, userId: alice.id, username: alice.name }),
          );
          const run = await before.fire(job.id);
          expect(before.fake.sessions).toHaveLength(started ? 1 : 0);
          if (at === "live" || at === "returns") passOn(before, job.id);
          expect(before.run(job.id, run.id).status).toBe("running");
          await before.stop();

          const gate = Promise.withResolvers<void>();
          let asked = 0;
          const after = await boot({
            over: {
              mcpStartWait: () => {
                asked++;
                return gate.promise;
              },
            },
          });
          await after.advance(GONE_ON);
          expect([asked, after.fake.sessions.length]).toEqual([1, 0]);
          if (at === "waits") passOn(after, job.id);
          if (at === "returns")
            after.mgr.setCronjobOwner(job.id, alice.id, alice.name);
          gate.resolve();
          await settle();
          await after.advance(2 * SECOND);

          const row = after.run(job.id, run.id);
          const goesOn = at === "never" || back;
          expect({
            folders: after.fake.sessions.map((s) => s.opts.cwd),
            status: row.status,
            reason: reasonKeys(row),
          }).toEqual(
            goesOn
              ? { folders: [hers], status: "running", reason: [] }
              : {
                  folders: [],
                  status: "failed",
                  reason: ["goOnRefused", "oldHost"],
                },
          );
        } finally {
          setFolderOwnersForTest(null);
          for (const { id } of people) deleteUserById(id);
        }
      });

  it("with no change it goes on", async () => {
    for (const c of changes.filter(({ over }) => over)) {
      const { after, gate } = await cutAndHeld(c);
      gate.resolve();
      await after.advance(2 * SECOND);
      expect([c.name, after.fake.resumeSessionCount]).toEqual([c.name, 1]);
      clearSchedules();
    }
  });

  it("a conversation that does not resume ends the run failed", async () => {
    const before = await boot();
    const { job, run } = await runAtWork(before);
    await before.stop();
    const after = await boot({
      backend: { sessionResumableError: "the conversation is gone" },
    });
    await after.advance(GONE_ON);
    const ended = after.run(job.id, run.id);
    expect([ended.status, reasonKeys(ended)[0]]).toEqual([
      "failed",
      "goOnRefused",
    ]);
    expect(ended.errorReason).toContain("the conversation is gone");
    expect([after.fake.sessions.length, after.notices.length]).toEqual([0, 1]);
  });

  it("a run on the office sign-in goes on while the member's own is at its limit", async () => {
    const over = { signInFallback: limited(clock.t + 10 * HOUR) };
    const before = await boot({ over });
    const { job, run } = await runAtWork(before);
    expect(before.run(job.id, run.id).officeFallback).toBe(true);
    await before.stop();
    const after = await boot({ over });
    await after.advance(GONE_ON);
    expect(after.fake.resumeSessionCount).toBe(1);
  });

  // An edit of the schedule while its run was at work: the session keeps what
  // it started with, so the limits judge that, not the edited schedule. A job
  // that only messages an agent runs in no folder, and a pack allows it.
  it("the limits judge what the run runs with, not a later edit of the schedule", async () => {
    const before = await boot();
    const cwd = tempDir();
    const { job } = await runAtWork(before, { cwd });
    before.mgr.updateCronjob(job.id, {
      cwd: tempDir(),
      modelFamily: "sonnet",
      target: TARGET,
    });
    await before.stop();
    const judged: Cronjob[] = [];
    const after = await boot({
      over: {
        limitRefusal: (one) => {
          judged.push(structuredClone(one));
          return null;
        },
      },
    });
    await after.advance(GONE_ON);
    expect(after.fake.lastSession?.opts).toMatchObject({
      cwd,
      modelFamily: "opus",
    });
    expect(judged.length).toBeGreaterThan(0);
    for (const one of judged)
      expect([runsInFolder(one), one.cwd, one.modelFamily, one.id]).toEqual([
        true,
        cwd,
        "opus",
        job.id,
      ]);
  });
});

describe("an isolated member's run that a restart cut", () => {
  for (const late of [null, "the maker reaches less now"])
    it(`holds its slot while its checks go through their host, then ${late ? "ends failed when the last check refuses" : "goes on"}`, async () => {
      const made = createMember(`CutAlice${Date.now()}`, { role: "member" });
      if (!made.ok) throw new Error(made.error);
      const userId = made.user.id;
      const iso = await isolateMember(userId);
      try {
        const gate = Promise.withResolvers<void>();
        let held = false;
        let checks = 0;
        const over: Partial<CronDeps> = {
          memberLimitCheck: async () => {
            checks++;
            if (held) await gate.promise;
            return { refusal: null, recheck: () => (held ? late : null) };
          },
          prepareSkillFolder: async () => true,
        };
        const before = await boot({ over });
        const { job, run, session } = await runAtWork(before, {
          userId,
          username: made.user.name,
          cwd: tempDir(),
        });
        await before.stop();
        held = true;
        checks = 0;
        const after = await boot({ over });
        await after.advance(GONE_ON);
        expect([checks, after.fake.sessions.length]).toEqual([1, 0]);
        expect(
          await after.mgr.sendRunMessage(job.id, run.id, "hello", "Alice"),
        ).toMatchObject({ ok: false, code: "run_busy" });
        gate.resolve();
        await settle();
        await after.advance(2 * SECOND);
        if (late) {
          expect(after.fake.sessions).toEqual([]);
          const ended = after.run(job.id, run.id);
          expect([ended.status, reasonKeys(ended)[0]]).toEqual([
            "failed",
            "goOnRefused",
          ]);
          return;
        }
        expect(after.fake.lastSession?.sessionId).toBe(session.sessionId);
        after.fake.lastSession!.completeTurn({ text: "done" });
        await settle();
        expect(after.run(job.id, run.id).status).toBe("completed");
      } finally {
        iso.dispose();
        deleteUserById(userId);
      }
    });
});

describe("a command run", () => {
  const result = (over: Partial<AskRunResult> = {}): AskRunResult => ({
    exitCode: 0,
    signal: null,
    timedOut: false,
    durationMs: 1200,
    output: "",
    ...over,
  });
  // Commands that end when the test says, and the messages to the target.
  function commands() {
    const running: PromiseWithResolvers<AskRunResult>[] = [];
    const sent: string[] = [];
    const over: Partial<CronDeps> = {
      runCommand: () => {
        const done = Promise.withResolvers<AskRunResult>();
        running.push(done);
        return Promise.resolve({ done: done.promise });
      },
      deliverToAgent: (_job, text) => {
        sent.push(text);
        return Promise.resolve({
          ok: true,
          messageId: "m-1",
          agentName: "Pat",
        });
      },
    };
    return { running, sent, over };
  }
  const commandInput = { target: TARGET, command: "./check.sh" };

  const kills: [string, Partial<AskRunResult>][] = [
    ["the signal ends it", { exitCode: null, signal: "SIGTERM" }],
    ["its shell gives the signal's code", { exitCode: 143 }],
    ["it cleans up and exits 1", { exitCode: 1, output: "stopped" }],
  ];
  for (const order of ["stop", "stopAfterDeaths"] as const)
    for (const [name, end] of kills)
      it(`that a stop kills never starts again, and says so (${order}: ${name})`, async () => {
        const a = commands();
        const before = await boot({ over: a.over });
        const job = before.mgr.addCronjob(jobInput(commandInput));
        const run = await before.fire(job.id);
        expect(a.running).toHaveLength(1);
        await before[order](() => a.running[0].resolve(result(end)));
        expect([before.run(job.id, run.id).status, a.sent]).toEqual([
          "running",
          [],
        ]);
        const b = commands();
        const after = await boot({ over: b.over });
        await after.advance(GONE_ON);
        const ended = after.run(job.id, run.id);
        expect([ended.status, ...reasonKeys(ended)]).toEqual([
          "failed",
          "commandCut",
        ]);
        expect([b.running.length, b.sent]).toEqual([0, []]);
        expect(after.notices.map((n) => n.jobId)).toEqual([job.id]);
      });

  it("that fails with no stop messages its agent a moment later", async () => {
    const c = commands();
    const p = await boot({ over: c.over });
    const job = p.mgr.addCronjob(jobInput(commandInput));
    const run = await p.fire(job.id);
    c.running[0].resolve(result({ exitCode: 1, output: "red" }));
    await settle();
    expect(c.sent).toEqual([]);
    await p.advance(2 * SECOND);
    expect(c.sent).toHaveLength(1);
    expect(p.run(job.id, run.id).status).toBe("completed");
  });

  it("that a member stopped is told at once", async () => {
    const c = commands();
    const p = await boot({ over: c.over });
    const job = p.mgr.addCronjob(jobInput(commandInput));
    const run = await p.fire(job.id);
    p.mgr.turnOffCronjob(job.id, "off now");
    c.running[0].resolve(result({ exitCode: null, signal: "SIGTERM" }));
    await settle();
    expect(c.sent).toHaveLength(1);
    expect(p.run(job.id, run.id)).toMatchObject({
      status: "failed",
      errorReason: "off now",
    });
  });
});

describe("a send to an agent that a restart cut", () => {
  it("is not sent again, and says that the agent may or may not have it", async () => {
    const before = await boot({
      over: { deliverToAgent: () => new Promise(() => {}) },
    });
    const job = before.mgr.addCronjob(jobInput({ target: TARGET }));
    const run = await before.fire(job.id);
    await before.stop();
    let sends = 0;
    const after = await boot({
      over: {
        deliverToAgent: async () => {
          sends++;
          return { ok: true, messageId: "m-1", agentName: "Pat" };
        },
      },
    });
    await after.advance(GONE_ON);
    const ended = after.run(job.id, run.id);
    expect([ended.status, ...reasonKeys(ended), sends]).toEqual([
      "failed",
      "deliveryCut",
      0,
    ]);
    expect(after.notices).toHaveLength(1);
  });
});

describe("who is told after a restart", () => {
  it("one notice for a schedule, however many of its runs were cut, once its maker is back", async () => {
    const over: Partial<CronDeps> = {
      runCommand: () => Promise.resolve({ done: new Promise(() => {}) }),
    };
    const before = await boot({ over });
    const job = before.mgr.addCronjob(
      jobInput({ target: TARGET, command: "./check.sh" }),
    );
    // Past the sixth failure in a row, where a second notice is due.
    for (let i = 0; i < 7; i++)
      before.mgr.runCronjobFromWebhook(job.id, LINK, "block");
    await settle();
    await before.stop();

    const agents = Promise.withResolvers<void>();
    const after = await boot({ over, agentsReady: agents.promise });
    // Past two ticks, which send what waits.
    await after.advance(2 * MINUTE);
    expect(after.runs(job.id).map((r) => r.status)).toEqual(
      Array(7).fill("failed"),
    );
    expect(after.notices).toEqual([]);
    agents.resolve();
    await after.advance(2 * MINUTE);
    expect(after.notices.map((n) => n.jobId)).toEqual([job.id]);
  });

  it("nobody for a follow-up: the run is failed, and does not go on", async () => {
    let sends = 0;
    const before = await boot({
      backend: {
        session: {
          onSend: (_t, _a, s) => {
            if (++sends === 1) s.completeTurn({ text: "done" });
          },
        },
      },
    });
    const job = before.mgr.addCronjob(jobInput());
    const run = await before.fire(job.id);
    expect(before.run(job.id, run.id).status).toBe("completed");
    await before.mgr.sendRunMessage(job.id, run.id, "and this?", "Nil");
    await settle();
    expect([sends, before.run(job.id, run.id).status]).toEqual([2, "running"]);
    await before.stop();
    const after = await boot();
    await after.advance(GONE_ON);
    const ended = after.run(job.id, run.id);
    expect([ended.status, ...reasonKeys(ended)]).toEqual([
      "failed",
      "serverRestarted",
    ]);
    expect([after.fake.sessions.length, after.notices.length]).toEqual([0, 0]);
  });

  // Rows of the version before this one, and of a copied office
  // (office-copy-pause.ts).
  it("nobody for rows that do not say what their turn is", async () => {
    const over: Partial<CronDeps> = {
      runCommand: () => Promise.resolve({ done: new Promise(() => {}) }),
      deliverToAgent: () => new Promise(() => {}),
    };
    const before = await boot({ over });
    const jobs = [
      jobInput(),
      jobInput({ target: TARGET }),
      jobInput({ target: TARGET, command: "./check.sh" }),
    ].map((input) => before.mgr.addCronjob(input));
    for (const job of jobs)
      before.mgr.runCronjobFromWebhook(job.id, LINK, "block");
    await settle();
    await before.stop();
    for (const job of jobs) {
      editRows(job.id, (row) => {
        delete row.turn;
      });
      // An earlier failure that was told: the cut row does not tell it again.
      const [row] = cronPersistence.loadRuns(job.id);
      cronPersistence.saveRuns(job.id, [
        { ...row, id: "earlier", status: "failed", endedAt: clock.t },
        row,
      ]);
    }
    const after = await boot({ over });
    await after.advance(GONE_ON);
    for (const job of jobs) {
      const [, row] = after.runs(job.id);
      expect([row.status, ...reasonKeys(row)]).toEqual([
        "failed",
        "serverRestarted",
      ]);
    }
    expect([after.fake.sessions.length, after.notices.length]).toEqual([0, 0]);
  });
});

describe("a run that ended while the disk was full", () => {
  it("is saved by the stop, so the boot does not go on with it", async () => {
    let full = false;
    const before = await boot({
      over: {
        persistence: {
          ...cronPersistence,
          updateRunOrThrow: (...args) => {
            if (full) throw new Error("ENOSPC");
            return cronPersistence.updateRunOrThrow(...args);
          },
        },
      },
    });
    const { job, run, session } = await runAtWork(before);
    full = true;
    session.completeTurn({ text: "done" });
    await settle();
    // The enabling condition: it ended, and its row does not say so.
    expect(before.run(job.id, run.id).status).toBe("running");
    full = false;
    await before.stop();
    const after = await boot();
    await after.advance(GONE_ON);
    expect(after.run(job.id, run.id).status).toBe("completed");
    expect(after.fake.sessions).toEqual([]);
  });
});
