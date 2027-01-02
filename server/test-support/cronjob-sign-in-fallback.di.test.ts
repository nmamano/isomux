// A member's schedules follow the fallback to the office sign-in (task
// a65eea34). Seam: a schedule manager on fake engines, wired as the office
// wires it to a real agent manager with its fallback state
// (provider-fallback-fixture.ts), on one clock and the real run store. The
// tests read the account in each session's env, the runs and the job's next
// slot. The properties:
// - the run that a member's limit stops stays failed, and the next slot runs
//   on the office sign-in until the member's limit resets, then on hers;
// - agents and schedules start one another's fallback, per model family;
// - a schedule waits only for a limit that would stop its next run;
// - no slot runs twice, and none runs under a wait, also across a restart;
// - a run keeps its sign-in for follow-ups and edits, and the member usage
//   cap counts it on the office sign-in.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { join } from "node:path";
import type { Cronjob, CronjobRun } from "../../shared/types.ts";
import {
  formatShortZonedTime,
  formatZonedTime,
} from "../../shared/time-zone.ts";
import { localAgentHost, setOfficeAgentHost } from "../agent-host.ts";
import { STATE_ROOT } from "../config.ts";
import type { FailureNotice } from "../cronjob-failure-notice.ts";
import { createCronjobManager } from "../cronjob-manager.ts";
import * as cronPersistence from "../cronjob-persistence.ts";
import {
  buildEnvForUserId,
  environmentSourceKeyForUserId,
  environmentSourceRevisionForUserId,
} from "../env-loader.ts";
import { _testResetTokens } from "../identity/tokens.ts";
import {
  createMemberUsageCap,
  setMemberUsageCapForTests,
} from "../member-usage-cap.ts";
import type { OfficeAuth, OfficeLoginSync } from "../office-login-sync.ts";
import { WEEK_MS } from "../office-usage.ts";
import {
  keyFingerprint,
  OPENCODE_FALLBACK_RETRY_MS,
  OPENCODE_KEY_RETRY_MS,
} from "../provider-fallback.ts";
import type { OutageFailure } from "../opencode-outages.ts";
import { effectiveProviderDirectory } from "../provider-folders.ts";
import { getUserByName } from "../users.ts";
import { writeManagedUserEnv } from "../user-env.ts";
import {
  fakeScheduler,
  type AddCronjobInput,
  type CronDeps,
  type CronEvent,
} from "./cronjob-manager-fixture.ts";
import {
  FakeBackend,
  type FakeBackendConfig,
  type FakeSession,
} from "./fake-backend.ts";
import { isolateMember } from "./member-host-fixture.ts";
import {
  accountOf,
  aliceId,
  cleanUpMember,
  continuesTo,
  endTurn,
  HOUR,
  makeHarness,
  MEMBER_KEY,
  memberDir,
  memberTurn,
  OFFICE_KEY,
  officeDir,
  personal,
  setUpMember,
  spawn,
  stopTurn,
  waitUntil,
  type Engine,
  type Harness,
} from "./provider-fallback-fixture.ts";
import { settle } from "./settle.ts";
import { resetStateRoot } from "./temp-state.ts";

const MINUTE = 60_000;
const LINK = {
  webhookId: "wh_0123456789abcdef",
  webhookName: "pr-review",
  deliveryRowId: "d_00000001",
};

const fakes: FakeBackend[] = [];
beforeEach(setUpMember);
afterEach(() => {
  for (const f of fakes.splice(0)) f.sessions.forEach((s) => s.close());
  _testResetTokens();
  cleanUpMember();
});
afterAll(() => resetStateRoot(STATE_ROOT));

type Schedules = ReturnType<typeof schedules>;

// The office's schedule manager beside the agent manager `h`, started as a
// boot starts it. A second one on the same `h` is a restart: it reads the
// jobs, the runs and the fallback state that the first one left.
function schedules(h: Harness, over: Partial<CronDeps> = {}) {
  const cfg: FakeBackendConfig = { newSessionId: () => crypto.randomUUID() };
  const fake = new FakeBackend(cfg);
  fakes.push(fake);
  // The env of each check that a stored session can resume.
  const checkedEnvs: ({ [key: string]: string | undefined } | undefined)[] = [];
  const check = fake.checkSessionResumable.bind(fake);
  fake.checkSessionResumable = (sessionId, opts) => {
    checkedEnvs.push(opts.env);
    return check(sessionId, opts);
  };
  const sched = fakeScheduler();
  const notices: FailureNotice[] = [];
  const events: CronEvent[] = [];
  const mgr = createCronjobManager({
    resolveBackend: () => fake,
    resolveEnv: buildEnvForUserId,
    resolveEnvironmentKey: environmentSourceKeyForUserId,
    resolveEnvironmentRevision: environmentSourceRevisionForUserId,
    resolveUser: getUserByName,
    resolveOpenCodeLaunch: (userId) => ({
      env: h.mgr.buildOpenCodeLaunchEnvironmentForUserId(userId),
      environmentRevision: h.mgr.openCodeEnvironmentRevisionForUserId(userId),
    }),
    signInFallback: h.mgr.scheduleFallback,
    persistence: cronPersistence,
    clock: { now: () => h.office.clock.now() },
    scheduler: sched.scheduler,
    renderMemoryForPrompt: () => null,
    reportFailure: (_job, notice) => {
      notices.push(notice);
    },
    eventSink: (e) => events.push(structuredClone(e)),
    ...over,
  });
  mgr.startCronjobScheduler();
  const job = (id: string): Cronjob =>
    mgr.listCronjobs().find((j) => j.id === id)!;
  const runs = (id: string): CronjobRun[] => mgr.getRunsForCronjob(id);
  // The last session of a run: a follow-up starts another one.
  const sessionOf = (runId: string): FakeSession | undefined =>
    fake.sessions.findLast((s) => s.opts.agentId.endsWith(runId));
  const tick = () => sched.intervals[0]!.fn();
  return {
    mgr,
    fake,
    cfg,
    checkedEnvs,
    notices,
    events,
    job,
    runs,
    sessionOf,
    tick,
    add: (over: Partial<AddCronjobInput> = {}) =>
      mgr.addCronjob({
        name: "Nightly",
        schedule: { type: "interval", minutes: 60 },
        prompt: "do the thing",
        cwd: STATE_ROOT,
        agentType: "claude",
        effort: "medium",
        permissionMode: "bypassPermissions",
        username: "Alice",
        userId: aliceId(),
        ...over,
      }).id,
    async tickAt(at: number) {
      await h.office.clock.advance(at - h.office.clock.now());
      tick();
    },
  };
}

const engineJob = (engine: Engine) => ({
  agentType: engine,
  ...(engine === "claude" ? { modelFamily: "opus" } : {}),
});

// The run of the job's next slot, in flight, with the account it runs on.
async function nextRun(c: Schedules, id: string, engine: Engine | "opencode") {
  const slotAt = c.job(id).nextFireAt!;
  const before = c.runs(id).length;
  await c.tickAt(slotAt + 1);
  expect(c.runs(id)).toHaveLength(before + 1);
  const run = c.runs(id).at(-1)!;
  expect(run).toMatchObject({ trigger: "scheduled", slotAt });
  return live(c, run, engine);
}
async function live(
  c: Schedules,
  run: CronjobRun,
  engine: Engine | "opencode",
) {
  await waitUntil(
    () => c.sessionOf(run.id)?.sent.length === 1,
    "the run's prompt sent",
  );
  const session = c.sessionOf(run.id)!;
  return {
    id: run.id,
    session,
    account: accountOf(session, engine),
    firedAt: run.startedAt,
  };
}
async function ended(c: Schedules, jobId: string, runId: string) {
  await waitUntil(
    () => c.mgr.findRun(jobId, runId)?.status !== "running",
    "the run ended",
  );
  await settle();
  return c.mgr.findRun(jobId, runId)!;
}
async function limit(
  c: Schedules,
  jobId: string,
  run: { id: string; session: FakeSession },
  engine: Engine,
  resetsAtMs: number,
  family?: "opus" | "sonnet",
) {
  stopTurn(run.session, engine, { resetsAtMs, ...(family ? { family } : {}) });
  const row = await ended(c, jobId, run.id);
  expect(row.status).toBe("failed");
  return row;
}
async function finish(
  c: Schedules,
  jobId: string,
  run: { id: string; session: FakeSession },
) {
  run.session.completeTurn({ text: "done" });
  expect((await ended(c, jobId, run.id)).status).toBe("completed");
}

// The first slot at or after `at` of an hourly job whose last run started at
// `firedAt`.
const slotFrom = (firedAt: number, at: number) =>
  firedAt + Math.ceil((at - firedAt) / HOUR) * HOUR;

// A job whose first run Alice's own limit stopped: it resets 5.5 hours after
// the run started.
async function stoppedByOwnLimit(
  c: Schedules,
  engine: Engine = "claude",
  over: Partial<AddCronjobInput> = {},
) {
  const id = c.add({ ...engineJob(engine), ...over });
  const run = await nextRun(c, id, engine);
  expect(run.account).toBe(memberDir(engine));
  const resetsAt = run.firedAt + 5.5 * HOUR;
  await limit(c, id, run, engine, resetsAt);
  return { id, run, resetsAt };
}

// The lines of a notice after the one with the run's own reason, which can
// name a reset too.
const facts = (body: string) => body.split("\n").slice(1).join("\n");
function namesTime(notice: FailureNotice, at: number): boolean[] {
  return [
    facts(notice.agentBody).includes(formatZonedTime(at, null)),
    facts(notice.memberBody).includes(formatShortZonedTime(at, null)),
  ];
}

describe("a schedule whose member reached their own limit", () => {
  for (const engine of ["claude", "codex"] as const)
    it(`${engine}: the stopped run stays failed, the next slots run on the office sign-in, and on hers after the reset`, async () => {
      const h = makeHarness();
      const c = schedules(h);
      const { id, run: first, resetsAt } = await stoppedByOwnLimit(c, engine);
      expect(c.mgr.findRun(id, first.id)?.officeFallback).toBeUndefined();
      expect(c.job(id).nextFireAt).toBe(first.firedAt + HOUR);

      for (let slot = 0; slot < 2; slot++) {
        const next = await nextRun(c, id, engine);
        expect(next.account).toBe(officeDir(engine));
        expect(next.session.isResume).toBe(false);
        expect(c.mgr.findRun(id, next.id)?.officeFallback).toBe(true);
        await finish(c, id, next);
      }
      expect(c.mgr.findRun(id, first.id)?.status).toBe("failed");

      // The slots until the reset, none of them held or repeated.
      while (c.job(id).nextFireAt! < resetsAt)
        await finish(c, id, await nextRun(c, id, engine));
      const back = await nextRun(c, id, engine);
      expect(back.firedAt).toBeLessThan(resetsAt + HOUR);
      expect(back.account).toBe(memberDir(engine));
      expect(c.mgr.findRun(id, back.id)?.officeFallback).toBeUndefined();
      const slots = c.runs(id).map((r) => r.slotAt);
      expect(new Set(slots).size).toBe(slots.length);
    });

  it("Run now and a webhook run use the office sign-in too", async () => {
    const h = makeHarness();
    const c = schedules(h);
    const { id } = await stoppedByOwnLimit(c);
    const manual = await live(c, c.mgr.runCronjobNow(id, "Alice")!, "claude");
    const hook = await live(
      c,
      c.mgr.runCronjobFromWebhook(id, LINK, "data")!,
      "claude",
    );
    expect([manual.account, hook.account]).toEqual([
      officeDir("claude"),
      officeDir("claude"),
    ]);
  });

  it("the failure notice names a reset only when the next run waits for it", async () => {
    const h = makeHarness();
    const c = schedules(h);
    const { resetsAt } = await stoppedByOwnLimit(c);
    expect(c.notices).toHaveLength(1);
    const covered = c.notices[0]!;
    expect(namesTime(covered, resetsAt)).toEqual([false, false]);

    // The same stop with the switch off: the next run waits.
    h.office.store.setEnabled(false);
    const other = c.add(engineJob("claude"));
    const run = await nextRun(c, other, "claude");
    const reset = run.firedAt + 5.5 * HOUR;
    await limit(c, other, run, "claude", reset);
    const waits = c.notices.at(-1)!;
    expect(namesTime(waits, reset)).toEqual([true, true]);
    // Each says one thing more than an ordinary failure's notice: that the
    // next runs go on, or when.
    const plain = c.add(engineJob("claude"));
    const failed = await nextRun(c, plain, "claude");
    failed.session.completeTurn({ status: "failed", error: "boom" });
    await ended(c, plain, failed.id);
    const count = (n: FailureNotice) =>
      [n.agentBody, n.memberBody].map((body) => body.split("\n").length);
    const ordinary = count(c.notices.at(-1)!);
    expect(count(covered)).toEqual(ordinary.map((n) => n + 1));
    expect(count(waits)).toEqual(ordinary.map((n) => n + 1));
  });
});

describe("a slot that is due when the member's own limit stops a run", () => {
  it("still gets its run, on the office sign-in", async () => {
    const h = makeHarness();
    const c = schedules(h);
    const id = c.add(engineJob("claude"));
    const run = await nextRun(c, id, "claude");
    const due = c.job(id).nextFireAt!;
    // The run ends after the slot is due and before the tick that takes it.
    await h.office.clock.advance(due + 1 - h.office.clock.now());
    await limit(c, id, run, "claude", run.firedAt + 5.5 * HOUR);
    expect(c.runs(id)).toHaveLength(1);
    c.tick();
    expect(c.runs(id)).toHaveLength(2);
    const next = c.runs(id).at(-1)!;
    expect(next.slotAt).toBe(due);
    expect((await live(c, next, "claude")).account).toBe(officeDir("claude"));
  });
});

describe("one fallback for a member's agents and schedules", () => {
  for (const engine of ["claude", "codex"] as const) {
    it(`${engine}: a limit that an agent met first covers the member's schedule`, async () => {
      const h = makeHarness();
      const c = schedules(h);
      const id = c.add(engineJob(engine));
      const agent = await spawn(h, engine);
      const turn = await memberTurn(h, agent.id, "work", engine);
      stopTurn(turn, engine, {
        resetsAtMs: h.office.clock.now() + 5 * HOUR,
      });
      await waitUntil(() => continuesTo(h, agent.id) === 1, "agent continued");
      expect((await nextRun(c, id, engine)).account).toBe(officeDir(engine));
    });

    it(`${engine}: a limit that a schedule met first covers the member's agent, whose sign-in shows it at once`, async () => {
      const h = makeHarness();
      const c = schedules(h);
      const agent = await spawn(h, engine);
      const turn = await memberTurn(h, agent.id, "before", engine);
      await endTurn(h, agent.id, turn);
      expect(await h.mgr.demoteToLazy(agent.id)).toBe(true);
      expect(h.mgr.getAgent(agent.id)?.signIn).toBe("individual");

      await stoppedByOwnLimit(c, engine);
      expect(h.mgr.getAgent(agent.id)?.signIn).toBe("office");
      expect(h.signIns.at(-1)).toEqual({ agentId: agent.id, signIn: "office" });
      const next = await memberTurn(h, agent.id, "after", engine);
      expect(accountOf(next, engine)).toBe(officeDir(engine));
    });
  }

  // Both stops come from runs on her own sign-in, live together. The opus
  // weekly limit lasts longer than the limit of all models.
  for (const order of [
    ["opus", "sonnet"],
    ["sonnet", "opus"],
  ] as const)
    it(`a limit of one model family and one of all models both count, the ${order[0]} schedule's stop first`, async () => {
      const h = makeHarness();
      const c = schedules(h);
      const ids = {
        opus: c.add({ modelFamily: "opus" }),
        sonnet: c.add({ modelFamily: "sonnet" }),
      };
      const opus = await nextRun(c, ids.opus, "claude");
      const sonnet = await live(c, c.runs(ids.sonnet).at(-1)!, "claude");
      const stops = {
        opus: () =>
          limit(
            c,
            ids.opus,
            opus,
            "claude",
            opus.firedAt + 50.5 * HOUR,
            "opus",
          ),
        sonnet: () =>
          limit(c, ids.sonnet, sonnet, "claude", sonnet.firedAt + 1.5 * HOUR),
      };
      for (const family of order) await stops[family]();

      const accounts = async () => {
        const o = await nextRun(c, ids.opus, "claude");
        const s = await live(c, c.runs(ids.sonnet).at(-1)!, "claude");
        await finish(c, ids.opus, o);
        await finish(c, ids.sonnet, s);
        return { opus: o.account, sonnet: s.account };
      };
      expect(await accounts()).toEqual({
        opus: officeDir("claude"),
        sonnet: officeDir("claude"),
      });
      expect(await accounts()).toEqual({
        opus: officeDir("claude"),
        sonnet: memberDir("claude"),
      });
    });

  it("a limit of one model family leaves a schedule on another family on the member's sign-in", async () => {
    const h = makeHarness();
    const c = schedules(h);
    const sonnet = c.add({ modelFamily: "sonnet" });
    const opus = c.add({ modelFamily: "opus" });
    const run = await nextRun(c, opus, "claude");
    await finish(c, sonnet, await live(c, c.runs(sonnet).at(-1)!, "claude"));
    await limit(c, opus, run, "claude", run.firedAt + 50 * HOUR, "opus");
    expect((await nextRun(c, opus, "claude")).account).toBe(
      officeDir("claude"),
    );
    expect((await live(c, c.runs(sonnet).at(-1)!, "claude")).account).toBe(
      memberDir("claude"),
    );
  });
});

describe("a schedule waits for the reset, as without the fallback", () => {
  const cases: { why: string; set: (h: Harness) => void; own: boolean }[] = [
    {
      why: "the switch is off",
      set: (h) => h.office.store.setEnabled(false),
      own: true,
    },
    {
      why: "the office has no sign-in",
      set: (h) => {
        h.office.accounts.claude = null;
      },
      own: true,
    },
    {
      why: "the member has no sign-in of their own",
      set: () => {
        personal.claude = false;
      },
      own: false,
    },
  ];
  for (const { why, set, own } of cases)
    it(why, async () => {
      const h = makeHarness();
      set(h);
      const c = schedules(h);
      const id = c.add(engineJob("claude"));
      const run = await nextRun(c, id, "claude");
      expect(run.account === memberDir("claude")).toBe(own);
      const resetsAt = run.firedAt + 5.5 * HOUR;
      await limit(c, id, run, "claude", resetsAt);
      const waitSlot = slotFrom(run.firedAt, resetsAt);
      expect(c.job(id).nextFireAt).toBe(waitSlot);
      for (let hour = 1; hour <= 5; hour++)
        await c.tickAt(run.firedAt + hour * HOUR + 1);
      expect(c.runs(id)).toHaveLength(1);
      expect(c.job(id).nextFireAt).toBe(waitSlot);
      const after = await nextRun(c, id, "claude");
      expect(after.account).toBe(run.account);
      expect(c.mgr.findRun(id, after.id)?.officeFallback).toBeUndefined();
    });
});

describe("a wait follows the fallback", () => {
  // Each way ends the wait at the next tick, for the first slot after it.
  const ways: {
    how: string;
    before: (h: Harness) => void;
    change: (h: Harness) => void;
    account: () => string;
  }[] = [
    {
      how: "the owner turns the switch on",
      before: (h) => h.office.store.setEnabled(false),
      change: (h) => h.office.store.setEnabled(true),
      account: () => officeDir("claude"),
    },
    {
      how: "the office signs in",
      before: (h) => {
        h.office.accounts.claude = null;
      },
      change: (h) => {
        h.office.accounts.claude = { dir: officeDir("claude") };
      },
      account: () => officeDir("claude"),
    },
    {
      how: "the member signs in with another account and the switch goes on",
      before: (h) => h.office.store.setEnabled(false),
      change: (h) => {
        h.office.store.accountChanged(aliceId(), "claude");
        h.office.store.setEnabled(true);
      },
      account: () => memberDir("claude"),
    },
  ];
  for (const { how, before, change, account } of ways)
    it(`ends when ${how}`, async () => {
      const h = makeHarness();
      before(h);
      const c = schedules(h);
      const { id, run, resetsAt } = await stoppedByOwnLimit(c);
      expect(c.job(id).nextFireAt).toBe(slotFrom(run.firedAt, resetsAt));

      // After a slot that passed under the wait: it is not caught up.
      await c.tickAt(run.firedAt + 1.5 * HOUR);
      change(h);
      const updates = () =>
        c.events.filter((e) => e.type === "cronjob_updated").length;
      const sent = updates();
      await c.tickAt(run.firedAt + 1.5 * HOUR + MINUTE);
      expect(c.runs(id)).toHaveLength(1);
      expect(c.job(id).nextFireAt).toBe(run.firedAt + 2 * HOUR);
      expect(updates()).toBe(sent + 1);
      await c.tickAt(run.firedAt + 1.5 * HOUR + 2 * MINUTE);
      expect(updates()).toBe(sent + 1);
      expect((await nextRun(c, id, "claude")).account).toBe(account());
    });

  it("comes back when the owner turns the switch off, also for a slot that is due", async () => {
    const h = makeHarness();
    const c = schedules(h);
    const { id, run, resetsAt } = await stoppedByOwnLimit(c);
    expect(c.job(id).nextFireAt).toBe(run.firedAt + HOUR);
    h.office.store.setEnabled(false);
    // The first tick after the change finds the slot due.
    await c.tickAt(run.firedAt + HOUR + 1);
    expect(c.runs(id)).toHaveLength(1);
    expect(c.job(id).nextFireAt).toBe(slotFrom(run.firedAt, resetsAt));
    const after = await nextRun(c, id, "claude");
    expect(after.firedAt).toBeGreaterThanOrEqual(resetsAt);
    expect(after.account).toBe(memberDir("claude"));
  });
});

describe("the office sign-in at its limit too", () => {
  // The office run of the second slot stops as well.
  async function bothStopped(
    c: Schedules,
    officeReset: (firedAt: number) => number,
  ) {
    const { id, resetsAt: own } = await stoppedByOwnLimit(c);
    const run = await nextRun(c, id, "claude");
    expect(run.account).toBe(officeDir("claude"));
    const office = officeReset(run.firedAt);
    await limit(c, id, run, "claude", office);
    return { id, run, own, office };
  }

  for (const { first, hours, account } of [
    { first: "office", hours: 2.5, account: () => officeDir("claude") },
    { first: "member", hours: 20.5, account: () => memberDir("claude") },
  ])
    it(`waits for the earlier reset: the ${first}'s`, async () => {
      const h = makeHarness();
      const c = schedules(h);
      const { id, run, own, office } = await bothStopped(
        c,
        (firedAt) => firedAt + hours * HOUR,
      );
      const earlier = first === "office" ? office : own;
      expect(earlier).toBe(Math.min(own, office));
      expect(c.job(id).nextFireAt).toBe(slotFrom(run.firedAt, earlier));
      await c.tickAt(run.firedAt + HOUR + 1);
      expect(c.runs(id)).toHaveLength(2);
      expect((await nextRun(c, id, "claude")).account).toBe(account());
    });

  it("a second stop's notice names the earlier reset", async () => {
    const h = makeHarness();
    const c = schedules(h);
    const id = c.add(engineJob("claude"));
    // Five more failures bring the next notice: the last one is the office's
    // stop.
    const stopped = await nextRun(c, id, "claude");
    const own = stopped.firedAt + 9.5 * HOUR;
    await limit(c, id, stopped, "claude", own);
    for (let i = 0; i < 4; i++) {
      const run = await nextRun(c, id, "claude");
      run.session.completeTurn({ status: "failed", error: "boom" });
      await ended(c, id, run.id);
    }
    const last = await nextRun(c, id, "claude");
    expect(last.account).toBe(officeDir("claude"));
    const office = last.firedAt + 20.5 * HOUR;
    await limit(c, id, last, "claude", office);
    expect(c.notices).toHaveLength(2);
    expect(namesTime(c.notices[1]!, own)).toEqual([true, true]);
    expect(namesTime(c.notices[1]!, office)).toEqual([false, false]);
  });

  it("the office's limit holds no run on the member's own sign-in, when the switch goes off during the office run", async () => {
    const h = makeHarness();
    const c = schedules(h);
    const { id, resetsAt: own } = await stoppedByOwnLimit(c);
    const run = await nextRun(c, id, "claude");
    expect(run.account).toBe(officeDir("claude"));
    h.office.store.setEnabled(false);
    await limit(c, id, run, "claude", run.firedAt + 20.5 * HOUR);
    await c.tickAt(run.firedAt + MINUTE);
    expect(c.job(id).nextFireAt).toBe(slotFrom(run.firedAt, own));
    expect((await nextRun(c, id, "claude")).account).toBe(memberDir("claude"));
  });

  for (const [what, change] of [
    ["model", { modelFamily: "sonnet" }],
    ["schedule", { schedule: { type: "interval", minutes: 30 } }],
  ] as const)
    it(`a change of the ${what} ends the wait for the office`, async () => {
      const h = makeHarness();
      const c = schedules(h);
      const { id, run } = await bothStopped(c, (at) => at + 3.5 * HOUR);
      const held = c.job(id).nextFireAt!;
      c.mgr.updateCronjob(id, change);
      await c.tickAt(run.firedAt + MINUTE);
      expect(c.job(id).nextFireAt!).toBeLessThan(held);
      expect(c.job(id).nextFireAt!).toBeLessThanOrEqual(run.firedAt + HOUR);
      expect((await nextRun(c, id, "claude")).account).toBe(
        officeDir("claude"),
      );
    });

  // The member's agent met their limit, so the job has no wait of its own.
  async function onlyOfficeStopped(
    c: Schedules,
    h: Harness,
    over: { during?: (id: string) => void; family?: "opus" } = {},
  ) {
    const id = c.add(engineJob("claude"));
    h.office.store.start(aliceId(), "claude", {
      until: h.office.clock.now() + 9 * HOUR,
    });
    const run = await nextRun(c, id, "claude");
    expect(run.account).toBe(officeDir("claude"));
    over.during?.(id);
    await limit(c, id, run, "claude", run.firedAt + 3.5 * HOUR, over.family);
    return { id, run };
  }

  it("a change of the model ends the job's only wait", async () => {
    const h = makeHarness();
    const c = schedules(h);
    const { id, run } = await onlyOfficeStopped(c, h);
    expect(c.job(id).limitWaitUntil).toBeUndefined();
    expect(c.job(id).nextFireAt).toBe(run.firedAt + 4 * HOUR);
    c.mgr.updateCronjob(id, { modelFamily: "sonnet" });
    await c.tickAt(run.firedAt + MINUTE);
    expect(c.job(id).nextFireAt).toBe(run.firedAt + HOUR);
  });

  it("a limit of one model family does not hold a job that left that family during the run", async () => {
    const h = makeHarness();
    const c = schedules(h);
    const { id, run } = await onlyOfficeStopped(c, h, {
      during: (id) => c.mgr.updateCronjob(id, { modelFamily: "sonnet" }),
      family: "opus",
    });
    await c.tickAt(run.firedAt + MINUTE);
    expect(c.job(id).nextFireAt).toBe(run.firedAt + HOUR);
  });

  it("a limit of the office's Claude does not hold a job that moved to Codex during the run", async () => {
    const h = makeHarness();
    const c = schedules(h);
    const { id, run } = await onlyOfficeStopped(c, h, {
      during: (id) => {
        // Her Codex sign-in is at its limit too, so the job stays on the
        // office's.
        h.office.store.start(aliceId(), "codex", {
          until: h.office.clock.now() + 9 * HOUR,
        });
        c.mgr.updateCronjob(id, { agentType: "codex" });
      },
    });
    await c.tickAt(run.firedAt + MINUTE);
    expect(c.job(id).nextFireAt).toBe(run.firedAt + HOUR);
    expect((await nextRun(c, id, "codex")).account).toBe(officeDir("codex"));
  });

  it("a change of the engine ends the wait for the office", async () => {
    const h = makeHarness();
    const c = schedules(h);
    const { id, run } = await bothStopped(c, (at) => at + 3.5 * HOUR);
    // Her Codex sign-in is at its limit too: only the office's Claude wait
    // could hold the job.
    h.office.store.start(aliceId(), "codex", { until: run.firedAt + 9 * HOUR });
    c.mgr.updateCronjob(id, { agentType: "codex" });
    await c.tickAt(run.firedAt + MINUTE);
    expect(c.job(id).nextFireAt).toBe(run.firedAt + HOUR);
    expect((await nextRun(c, id, "codex")).account).toBe(officeDir("codex"));
  });
});

describe("across a restart", () => {
  it("the fallback and each wait go on", async () => {
    const h = makeHarness();
    const c = schedules(h);
    const { id, run } = await stoppedByOwnLimit(c);
    const covered = schedules(h);
    expect(covered.job(id).nextFireAt).toBe(run.firedAt + HOUR);
    const office = await nextRun(covered, id, "claude");
    expect(office.account).toBe(officeDir("claude"));
    await limit(covered, id, office, "claude", office.firedAt + 2.5 * HOUR);
    const held = slotFrom(office.firedAt, office.firedAt + 2.5 * HOUR);
    expect(covered.job(id).nextFireAt).toBe(held);

    const again = schedules(h);
    expect(again.job(id).nextFireAt).toBe(held);
    await again.tickAt(office.firedAt + HOUR + 1);
    expect(again.runs(id)).toHaveLength(2);
    expect((await nextRun(again, id, "claude")).account).toBe(
      officeDir("claude"),
    );
  });

  for (const switchOn of [true, false])
    it(`a slot that passed while the server was down ${switchOn ? "runs once, on the office sign-in" : "waits for the reset when the switch went off"}`, async () => {
      const h = makeHarness();
      const { id, run, resetsAt } = await stoppedByOwnLimit(schedules(h));
      h.office.store.setEnabled(switchOn);
      await h.office.clock.advance(1.5 * HOUR);
      const c = schedules(h);
      c.tick();
      if (!switchOn) {
        expect(c.runs(id)).toHaveLength(1);
        expect(c.job(id).nextFireAt).toBe(slotFrom(run.firedAt, resetsAt));
        return;
      }
      expect(c.runs(id)).toHaveLength(2);
      const caught = await live(c, c.runs(id).at(-1)!, "claude");
      expect(caught.account).toBe(officeDir("claude"));
      await finish(c, id, caught);
      c.tick();
      expect(c.runs(id)).toHaveLength(2);
    });
});

describe("a turn into an old run stays on the run's sign-in", () => {
  const dirs = {
    office: officeDir,
    member: memberDir,
  };
  for (const engine of ["claude", "codex"] as const)
    for (const ranOn of ["office", "member"] as const)
      it(`${engine}: a follow-up and an edit of a run on the ${ranOn} sign-in, while new runs use the other`, async () => {
        const h = makeHarness();
        const c = schedules(h);
        const id = c.add(engineJob(engine));
        const until = h.office.clock.now() + 3.5 * HOUR;
        const start = () => h.office.store.start(aliceId(), engine, { until });
        if (ranOn === "office") start();
        const run = await nextRun(c, id, engine);
        expect(run.account).toBe(dirs[ranOn](engine));
        await finish(c, id, run);
        if (ranOn === "office")
          await h.office.clock.advance(until - h.office.clock.now());
        else start();
        // The enabling condition: a new run is on the other sign-in.
        const now = await live(c, c.mgr.runCronjobNow(id, "Alice")!, engine);
        expect(now.account).toBe(
          dirs[ranOn === "office" ? "member" : "office"](engine),
        );

        const sent = await c.mgr.sendRunMessage(id, run.id, "more", "Alice");
        expect(sent.ok).toBe(true);
        const follow = c.sessionOf(run.id)!;
        expect(follow.isResume).toBe(true);
        expect(accountOf(follow, engine)).toBe(dirs[ranOn](engine));
        await finish(c, id, { id: run.id, session: follow });

        const fork = crypto.randomUUID();
        c.cfg.sessionMessages = [
          { uuid: "u-0", role: "user", text: "do the thing" },
          { uuid: "a-0", role: "assistant", text: "done" },
        ];
        c.cfg.forkResult = {
          kind: "fork",
          sessionId: fork,
          forkedFromSessionId: follow.sessionId,
        };
        const entry = c.mgr
          .getRunTranscript(id, run.id)
          .entries.find((e) => e.kind === "user_message")!;
        await c.mgr.editRunMessage(id, run.id, entry.id, "edited", "Alice");
        const edited = c.sessionOf(run.id)!;
        expect(edited.sessionId).toBe(fork);
        expect(accountOf(edited, engine)).toBe(dirs[ranOn](engine));

        // Each check that the conversation is there read the same folder.
        expect(c.checkedEnvs).toHaveLength(2);
        for (const env of c.checkedEnvs)
          expect(
            env?.[engine === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME"],
          ).toBe(dirs[ranOn](engine));
      });

  // Claude Code reads another .claude.json with the variable set, and the MCP
  // servers of `claude mcp add` are missing (task d1da64f7).
  it("claude: a run and a follow-up in ~/.claude have no variable, on her own environment and on the office sign-in", async () => {
    const home = join(STATE_ROOT, "cron-default-home");
    const before = {
      HOME: process.env.HOME,
      CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
    };
    process.env.HOME = home;
    delete process.env.CLAUDE_CONFIG_DIR;
    setOfficeAgentHost({ ...localAgentHost, home: () => home });
    try {
      const h = makeHarness();
      h.office.accounts.claude = { dir: join(home, ".claude") };
      const c = schedules(h);
      const seen: unknown[] = [];
      for (const own of [false, true]) {
        // With her own sign-in, its limit puts the run on the office's.
        personal.claude = own;
        if (own)
          h.office.store.start(aliceId(), "claude", {
            until: h.office.clock.now() + 9 * HOUR,
          });
        const id = c.add(engineJob("claude"));
        const run = await nextRun(c, id, "claude");
        await finish(c, id, run);
        expect(
          (await c.mgr.sendRunMessage(id, run.id, "more", "Alice")).ok,
        ).toBe(true);
        const follow = c.sessionOf(run.id)!;
        seen.push({
          fallback: c.mgr.findRun(id, run.id)?.officeFallback === true,
          run: run.account ?? "none",
          followUp: [follow.isResume, accountOf(follow) ?? "none"],
        });
        await finish(c, id, { id: run.id, session: follow });
      }
      expect(seen).toEqual([
        { fallback: false, run: "none", followUp: [true, "none"] },
        { fallback: true, run: "none", followUp: [true, "none"] },
      ]);
    } finally {
      setOfficeAgentHost(localAgentHost);
      for (const [name, value] of Object.entries(before))
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
  });

  for (const engine of ["claude", "codex"] as const) {
    it(`${engine}: a limit that stops a follow-up on the member's sign-in starts the fallback`, async () => {
      const h = makeHarness();
      const c = schedules(h);
      const id = c.add(engineJob(engine));
      const run = await nextRun(c, id, engine);
      await finish(c, id, run);
      expect((await c.mgr.sendRunMessage(id, run.id, "more", "Alice")).ok).toBe(
        true,
      );
      const follow = c.sessionOf(run.id)!;
      await limit(
        c,
        id,
        { id: run.id, session: follow },
        engine,
        run.firedAt + 5.5 * HOUR,
      );
      expect(c.job(id).nextFireAt).toBe(run.firedAt + HOUR);
      expect((await nextRun(c, id, engine)).account).toBe(officeDir(engine));
    });

    it(`${engine}: a limit that stops a follow-up on the office sign-in, after the member's reset, holds nothing`, async () => {
      const h = makeHarness();
      const c = schedules(h);
      const id = c.add(engineJob(engine));
      const until = h.office.clock.now() + 1.5 * HOUR;
      h.office.store.start(aliceId(), engine, { until });
      const run = await nextRun(c, id, engine);
      expect(run.account).toBe(officeDir(engine));
      await finish(c, id, run);
      await h.office.clock.advance(until - h.office.clock.now());
      expect((await c.mgr.sendRunMessage(id, run.id, "more", "Alice")).ok).toBe(
        true,
      );
      await limit(
        c,
        id,
        { id: run.id, session: c.sessionOf(run.id)! },
        engine,
        run.firedAt + 9 * HOUR,
      );
      expect(h.office.store.entry(aliceId(), engine)).toBeNull();
      expect(c.job(id).nextFireAt).toBe(run.firedAt + HOUR);
      expect((await nextRun(c, id, engine)).account).toBe(memberDir(engine));
    });
  }
});

describe("the member usage cap", () => {
  it("counts and refuses a run and a follow-up on the office sign-in, not those on the member's own", async () => {
    const reads: string[] = [];
    let used = 1;
    setMemberUsageCapForTests(
      createMemberUsageCap({
        reader: {
          async read(provider) {
            reads.push(provider);
            return {
              kind: "weekly",
              usedPercent: used,
              resetsAtMs: Date.now() + WEEK_MS / 2,
              observedAtMs: Date.now(),
            };
          },
          invalidate() {},
          close() {},
        },
        officeDir: (provider) => officeDir(provider),
        load: () => true,
        save: () => {},
        loadShare: () => 80,
        saveShare: () => {},
      }),
    );
    const h = makeHarness();
    const c = schedules(h);
    const { id } = await stoppedByOwnLimit(c);
    expect(reads).toEqual([]);

    const admitted = await nextRun(c, id, "claude");
    expect(admitted.account).toBe(officeDir("claude"));
    expect(reads).toEqual(["claude"]);
    await finish(c, id, admitted);

    used = 99;
    await c.tickAt(c.job(id).nextFireAt! + 1);
    const refused = await ended(c, id, c.runs(id).at(-1)!.id);
    expect(refused.status).toBe("failed");
    expect(JSON.stringify(refused.errorReasonMessage)).toContain(
      "systemEntries.usageCap.pace",
    );
    expect(accountOf(c.sessionOf(refused.id))).toBe(officeDir("claude"));
    expect(c.sessionOf(refused.id)!.sent).toEqual([]);

    expect(
      await c.mgr.sendRunMessage(id, admitted.id, "more", "Alice"),
    ).toMatchObject({ ok: false, code: "usage_cap" });
  });
});

// OpenCode names no reset with a refusal: the member's key is tried again
// after an hour. Its sessions sign in with a key, on one server per member.
describe("OpenCode", () => {
  const refuse = (
    s: FakeSession,
    resetsAtMs?: number,
    keyCannotPay?: "refused" | "hidden",
  ) => {
    s.push({
      kind: "usage_limit_stop",
      ...(resetsAtMs !== undefined ? { resetsAtMs } : {}),
      ...(keyCannotPay ? { keyCannotPay } : {}),
    });
    s.push({
      kind: "turn_completed",
      status: "failed",
      error: "Quota exceeded for this plan.",
      ...(keyCannotPay
        ? { outage: { reason: "key_cannot_pay", freeModels: ["f"] } }
        : {}),
    });
  };

  it("a refusal with no reset starts the fallback, and the run keeps the engine's error", async () => {
    writeManagedUserEnv(aliceId(), { OPENCODE_API_KEY: MEMBER_KEY });
    const h = makeHarness();
    const c = schedules(h);
    const id = c.add({
      agentType: "opencode",
      schedule: { type: "interval", minutes: 20 },
    });
    const run = await nextRun(c, id, "opencode");
    expect(run.account).toBe(MEMBER_KEY);
    refuse(run.session);
    const row = await ended(c, id, run.id);
    expect([row.status, row.errorReason]).toEqual([
      "failed",
      "Quota exceeded for this plan.",
    ]);
    expect(
      c.mgr
        .getRunTranscript(id, run.id)
        .entries.filter((e) => e.kind === "error")
        .map((e) => e.content),
    ).toEqual(["Quota exceeded for this plan."]);

    const office = await nextRun(c, id, "opencode");
    expect(office.account).toBe(OFFICE_KEY);
    // The office key refuses too, and names its reset. The hour of the
    // member's key is a guess, not a reset to wait for.
    const reset = office.firedAt + 5 * HOUR;
    refuse(office.session, reset);
    await ended(c, id, office.id);
    expect(c.job(id).nextFireAt!).toBeGreaterThanOrEqual(reset);

    // After the hour her own key is tried again.
    await c.tickAt(run.firedAt + OPENCODE_FALLBACK_RETRY_MS + 1);
    expect(c.runs(id)).toHaveLength(2);
    expect(c.job(id).nextFireAt!).toBeLessThanOrEqual(
      h.office.clock.now() + 20 * MINUTE,
    );
    expect((await nextRun(c, id, "opencode")).account).toBe(MEMBER_KEY);
  });

  // Task b353f52a: her key has no plan or no balance. It is tried again after
  // a day.
  describe("a key that cannot pay", () => {
    beforeEach(() =>
      writeManagedUserEnv(aliceId(), { OPENCODE_API_KEY: MEMBER_KEY }),
    );
    const every = (minutes: number) => ({
      agentType: "opencode" as const,
      schedule: { type: "interval" as const, minutes },
    });
    // The lines of the last notice, and those of an ordinary failure's.
    const lineCount = (n: FailureNotice) =>
      [n.agentBody, n.memberBody].map((body) => body.split("\n").length);
    async function ordinaryNotice(c: Schedules) {
      const id = c.add(every(20));
      const run = await nextRun(c, id, "opencode");
      run.session.completeTurn({ status: "failed", error: "boom" });
      await ended(c, id, run.id);
      return lineCount(c.notices.at(-1)!);
    }

    for (const how of ["refused", "hidden"] as const)
      it(`${how}: the run stays failed, and the next ones use the office key for a day`, async () => {
        const h = makeHarness();
        const c = schedules(h);
        const id = c.add(every(10 * 60));
        const run = await nextRun(c, id, "opencode");
        expect(run.account).toBe(MEMBER_KEY);
        refuse(run.session, undefined, how);
        expect((await ended(c, id, run.id)).status).toBe("failed");
        expect(c.notices).toHaveLength(1);
        const notice = lineCount(c.notices[0]!);

        for (let slot = 0; slot < 2; slot++) {
          const office = await nextRun(c, id, "opencode");
          expect(office.account).toBe(OFFICE_KEY);
          await finish(c, id, office);
        }
        expect(c.mgr.findRun(id, run.id)?.status).toBe("failed");
        const back = await nextRun(c, id, "opencode");
        expect(back.firedAt).toBeGreaterThan(
          run.firedAt + OPENCODE_KEY_RETRY_MS,
        );
        expect(back.account).toBe(MEMBER_KEY);

        // The notice says one thing more than an ordinary failure's: that
        // the next runs use the office sign-in.
        const ordinary = await ordinaryNotice(c);
        expect(notice).toEqual(ordinary.map((n) => n + 1));
      });

    it("the office key too: the notice promises nothing about it, no slot is held, and only now the shared card hears of it", async () => {
      const h = makeHarness();
      const heard: OutageFailure[] = [];
      const c = schedules(h, {
        openCodeOutages: {
          failed: (failure) => {
            heard.push(failure);
            return false;
          },
          works: () => {},
        },
      });
      const first = c.add(every(10 * 60));
      const own = await nextRun(c, first, "opencode");
      refuse(own.session, undefined, "refused");
      await ended(c, first, own.id);
      const entry = h.office.store.entry(aliceId(), "opencode");
      expect(entry).not.toBeNull();
      // The next runs go to the office key: nothing is down.
      expect(heard).toEqual([]);

      const id = c.add(every(20));
      const office = await nextRun(c, id, "opencode");
      expect(office.account).toBe(OFFICE_KEY);
      const slot = c.job(id).nextFireAt;
      const noticed = c.notices.length;
      refuse(office.session, undefined, "refused");
      expect((await ended(c, id, office.id)).status).toBe("failed");
      expect(c.notices).toHaveLength(noticed + 1);
      const notice = lineCount(c.notices.at(-1)!);
      expect(c.job(id).nextFireAt).toBe(slot);
      expect(h.office.store.entry(aliceId(), "opencode")).toEqual(entry);
      expect(notice).toEqual(await ordinaryNotice(c));
      expect(heard).toEqual([
        {
          reason: "key_cannot_pay",
          freeModels: ["f"],
          userId: aliceId(),
          item: { kind: "schedule", id },
          model: c.job(id).modelFamily,
          key: keyFingerprint(OFFICE_KEY),
        },
      ]);
    });

    it("a new key of hers is used from the next run", async () => {
      const h = makeHarness();
      const c = schedules(h);
      const id = c.add(every(20));
      const run = await nextRun(c, id, "opencode");
      refuse(run.session, undefined, "refused");
      await ended(c, id, run.id);
      const office = await nextRun(c, id, "opencode");
      expect(office.account).toBe(OFFICE_KEY);
      await finish(c, id, office);

      writeManagedUserEnv(aliceId(), { OPENCODE_API_KEY: "new-member-key" });
      const next = await nextRun(c, id, "opencode");
      expect(next.account).toBe("new-member-key");
    });
  });
});

// A member with their own OS user never gets the office's folder: their
// office sign-in is a folder in their own space, which Isomux keeps signed in
// (server/office-login-sync.ts).
describe("a member with their own OS user", () => {
  const AUTH: OfficeAuth = {
    tokens: async () => ({
      accessToken: "office-codex-access",
      chatgptAccountId: "acct-office",
      chatgptPlanType: "plus",
    }),
    refresh: async () => {
      throw new Error("not used");
    },
  };
  for (const engine of ["claude", "codex"] as const)
    it(`${engine}: the next run and a follow-up into it use her member office folder, each after its sign-in is ready`, async () => {
      const iso = await isolateMember(aliceId());
      try {
        // Each preparation, with the number of schedule sessions before it.
        const prepared: { engine: Engine; sessions: number }[] = [];
        const made: { c?: Schedules } = {};
        const note = async (e: Engine) => {
          prepared.push({
            engine: e,
            sessions: made.c?.fake.sessions.length ?? 0,
          });
        };
        const sync: OfficeLoginSync = {
          syncClaude: () => note("claude"),
          prepareCodex: () => note("codex"),
          codexOfficeAuth: () => AUTH,
          start: () => {},
          close: () => {},
        };
        const h = makeHarness(undefined, [], { officeLoginSync: sync });
        const c = (made.c = schedules(h, { officeLoginSync: sync }));
        const folder =
          engine === "claude"
            ? join(iso.home, ".claude")
            : join(iso.member.host.agentRoot(), "codex-home");
        const read = (s: FakeSession) => ({
          dir: effectiveProviderDirectory(engine, s.opts.env ?? {}),
          login: s.opts.officeAuth === AUTH,
          prepared: prepared.some(
            (p) =>
              p.engine === engine && p.sessions === c.fake.sessions.indexOf(s),
          ),
        });
        const own = { dir: memberDir(engine), login: false, prepared: false };
        const office = {
          dir: folder,
          login: engine === "codex",
          prepared: true,
        };

        const id = c.add({ ...engineJob(engine), cwd: iso.home });
        const first = await nextRun(c, id, engine);
        expect(read(first.session)).toEqual(own);
        const resetsAt = first.firedAt + 1.5 * HOUR;
        await limit(c, id, first, engine, resetsAt);

        const run = await nextRun(c, id, engine);
        expect(read(run.session)).toEqual(office);
        // A new office token reaches a live Claude run of hers.
        expect(c.mgr.officeClaudeMembers()).toEqual(
          engine === "claude" ? [aliceId()] : [],
        );
        await finish(c, id, run);

        // Her limit reset: new runs are on her own sign-in, and a follow-up
        // stays where the run's conversation is.
        const back = await nextRun(c, id, engine);
        expect(read(back.session)).toEqual(own);
        expect(
          (await c.mgr.sendRunMessage(id, run.id, "more", "Alice")).ok,
        ).toBe(true);
        expect(read(c.sessionOf(run.id)!)).toEqual(office);
        expect(
          c.fake.sessions.flatMap((s) => Object.values(s.opts.env ?? {})),
        ).not.toContain(officeDir(engine));
      } finally {
        iso.dispose();
      }
    });
});
