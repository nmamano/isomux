// The conformance blocks of Messages.tla and Runs.tla against the server,
// part 1: the facts a module shows with its injected seams (fakes for the
// queue, the disk, the clock and the checks). Each fact is MEASURED on the
// real module and compared with the block, so a change of the code (a fix of
// a gap included) turns the test red until the model follows.
//
// Part 2 (conformance-office.test.ts) drives an office or an agent manager:
// KILLED_SENDER_PACK, RESUME_ORDER and the "target" path of
// RECHECK_AFTER_AWAIT.

import { afterEach, describe, expect, it } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
  Cronjob,
  CronjobRun,
  CronjobRunTrigger,
  ScheduledMessageEntry,
} from "../../shared/types.ts";
import type { EnqueueResult } from "../../server/internal-types.ts";
import {
  createScheduledMessageManager,
  type ScheduledDelivery,
  type ScheduledMessageManagerDeps,
} from "../../server/scheduled-messages.ts";
import { createCronjobManager } from "../../server/cronjob-manager.ts";
import * as cronPersistence from "../../server/cronjob-persistence.ts";
import { STATE_ROOT } from "../../server/config.ts";
import { noticeDue, unattended } from "../../server/cronjob-failure-notice.ts";
import type { AskRunResult } from "../../server/ask-command-runner.ts";
import { createMember, deleteUserById } from "../../server/users.ts";
import { msg, type LogText } from "../../shared/i18n/log-message.ts";
import { FakeBackend } from "../../server/test-support/fake-backend.ts";
import { makeFakeCronPersistence } from "../../server/test-support/fake-cron-persistence.ts";
import { isolateMember } from "../../server/test-support/member-host-fixture.ts";
import { normalizedSymbols } from "../sources.ts";
import { parseConformanceBlock, type TlaValue } from "../tla-literal.ts";

const REPO = join(import.meta.dir, "..", "..");

function block(spec: string): (name: string) => TlaValue {
  const defs = parseConformanceBlock(
    readFileSync(join(import.meta.dir, spec), "utf8"),
  );
  return (name) => {
    const value = defs.get(name);
    if (!value) throw new Error(`${name} is not in the block of ${spec}`);
    return value;
  };
}
const messagesDef = block("Messages.tla");
const runsDef = block("Runs.tla");

function str(v: TlaValue, name: string): string {
  if (v.kind !== "string") throw new Error(`${name} is not a string`);
  return v.value;
}
function num(v: TlaValue, name: string): number {
  if (v.kind !== "number") throw new Error(`${name} is not a number`);
  return v.value;
}
function items(v: TlaValue, name: string): TlaValue[] {
  if (v.kind !== "set") throw new Error(`${name} is not a set`);
  return v.items;
}
const numbers = (v: TlaValue, name: string): number[] =>
  items(v, name)
    .map((item, i) => num(item, `${name}[${i}]`))
    .sort((a, b) => a - b);
const strings = (v: TlaValue, name: string): string[] =>
  items(v, name)
    .map((item, i) => str(item, `${name}[${i}]`))
    .sort();
const sorted = (xs: Iterable<string>): string[] => [...xs].sort();

// --- Messages ---------------------------------------------------------------

const NOW = 1_000_000_000;
const HOUR = 60 * 60 * 1000;

// A scheduled-messages manager over a fake disk. `disk` is what a restart
// loads; `trace` records the queue hand-offs and the saves in order.
function messagesWorld(diskAtBoot: ScheduledMessageEntry[] = []) {
  const disk = { entries: diskAtBoot.map((e) => ({ ...e })) };
  const trace: string[] = [];
  const deliveries: ScheduledDelivery[] = [];
  const notices: string[] = [];
  // The disk as it was at each hand-off: what a crash right after it leaves.
  const diskAtEnqueue: ScheduledMessageEntry[][] = [];
  let failSaves = false;
  let result: EnqueueResult = { ok: true, queued: false, messageId: "q" };
  let now = NOW;
  const intervals: (() => void)[] = [];
  const deps: ScheduledMessageManagerDeps = {
    enqueue: (_receiverId, delivery) => {
      trace.push("enqueue");
      deliveries.push(delivery);
      diskAtEnqueue.push(disk.entries.map((e) => ({ ...e })));
      return result;
    },
    getAgentDisplay: (id) =>
      id === "s" || id === "r" ? { name: id, roomName: "Room" } : null,
    notifySender: (_s, text) => {
      notices.push(text);
    },
    recordSent: () => {},
    persistence: {
      load: () => disk.entries.map((e) => ({ ...e })),
      save: (entries) => {
        if (failSaves) {
          trace.push("saveFailed");
          throw new Error("disk full");
        }
        trace.push("save");
        disk.entries = entries.map((e) => ({ ...e }));
      },
    },
    clock: { now: () => now },
    scheduler: {
      setTimeout: (() => 0) as unknown as typeof setTimeout,
      clearTimeout: () => {},
      setInterval: ((fn: () => void) => {
        intervals.push(fn);
        return intervals.length;
      }) as unknown as typeof setInterval,
      clearInterval: () => {},
    },
  };
  const manager = createScheduledMessageManager(deps);
  manager.start();
  return {
    manager,
    disk,
    trace,
    deliveries,
    notices,
    diskAtEnqueue,
    tick: () => intervals[0](),
    setNow: (t: number) => {
      now = t;
    },
    failSaves: (on: boolean) => {
      failSaves = on;
    },
    answer: (r: EnqueueResult) => {
      result = r;
    },
  };
}

// s schedules one entry to r, due in an hour.
function scheduleOne(
  w: ReturnType<typeof messagesWorld>,
): ScheduledMessageEntry {
  const r = w.manager.schedule({
    senderAgentId: "s",
    receiverAgentId: "r",
    text: "later",
    deliverAt: NOW + HOUR,
  });
  if (!r.ok) throw new Error(`schedule failed: ${r.code}`);
  return r.entry;
}

describe("Messages conformance", () => {
  // MUTANT: removeAndPersistBestEffort before deps.enqueue in tick (dies on
  // the order).
  it("FIRE_ORDER: the tick hands the entry to the queue, then saves the list without it", () => {
    const w = messagesWorld();
    const entry = scheduleOne(w);
    w.trace.length = 0;
    w.setNow(entry.deliverAt);
    w.tick();
    // The enabling condition: the entry went out and is off the disk.
    expect(w.deliveries).toHaveLength(1);
    expect(w.disk.entries.map((e) => e.id)).toEqual([]);
    const order =
      w.trace.indexOf("enqueue") < w.trace.indexOf("save")
        ? "enqueueThenRemove"
        : "removeThenEnqueue";
    expect(order).toBe(str(messagesDef("FIRE_ORDER"), "FIRE_ORDER"));
  });

  // Gaps refireAfterCrash and refireAfterFailedSave: the entry is on disk
  // while it is handed over (a crash then leaves it), and a failed removal
  // save leaves it there too. A manager booted from either disk hands it over
  // again, and the hand-off carries nothing that lets the queue see the
  // copy (FIRE_DEDUPE_KEY). MUTANT: the entry id as the delivery's
  // clientMessageId (dies on the key); remove-before-enqueue (dies on the
  // disk at the hand-off).
  it("FIRE_DEDUPE_KEY: a boot after a crash or a failed save hands the same entry over again, with no key", () => {
    const keyOf = (d: ScheduledDelivery, entry: ScheduledMessageEntry) =>
      JSON.stringify(d).includes(entry.id) || "clientMessageId" in d
        ? "entryId"
        : "none";

    // A crash right after the hand-off.
    const w = messagesWorld();
    const entry = scheduleOne(w);
    w.setNow(entry.deliverAt);
    w.tick();
    const crashDisk = w.diskAtEnqueue[0];
    expect(crashDisk.map((e) => e.id)).toEqual([entry.id]);
    const afterCrash = messagesWorld(crashDisk);
    afterCrash.setNow(entry.deliverAt + 1);
    afterCrash.tick();

    // A failed removal save, then a restart.
    const v = messagesWorld();
    const second = scheduleOne(v);
    v.setNow(second.deliverAt);
    v.failSaves(true);
    v.tick();
    // The enabling condition: the save failed and the tick went on.
    expect(v.trace.slice(-2)).toEqual(["enqueue", "saveFailed"]);
    expect(v.disk.entries.map((e) => e.id)).toEqual([second.id]);
    const afterFail = messagesWorld(v.disk.entries);
    afterFail.setNow(second.deliverAt + 1);
    // CancelHonest: the reloaded entry, already handed over, cancels ok.
    const cancelled = messagesWorld(v.disk.entries);
    expect(cancelled.manager.cancel("s", second.id)).toEqual({ ok: true });
    afterFail.tick();

    expect({
      afterCrash: afterCrash.deliveries.length,
      afterFail: afterFail.deliveries.length,
    }).toEqual({ afterCrash: 1, afterFail: 1 });
    expect(afterCrash.deliveries[0]).toEqual(w.deliveries[0]);
    const keys = new Set([
      keyOf(w.deliveries[0], entry),
      keyOf(v.deliveries[0], second),
    ]);
    expect([...keys]).toEqual([
      str(messagesDef("FIRE_DEDUPE_KEY"), "FIRE_DEDUPE_KEY"),
    ]);
  });

  // Every status the queue's enqueue answers with, read from its source (a
  // new refusal status changes this domain), and what the tick does with
  // each at the entry's deliverAt: a drop (off the list, with a notice) or a
  // retry (kept, no notice). MUTANT: a 500 handled like the 404 (dies: 500
  // in the drops).
  it("DROP_STATUSES and RETRY_STATUSES: what the tick does with each refusal the queue gives", () => {
    const statusesIn = (path: string, symbol: string) => {
      const text = normalizedSymbols(
        path,
        readFileSync(join(REPO, path), "utf8"),
      ).get(symbol);
      if (!text) throw new Error(`${symbol} is not in ${path}`);
      return [...text.matchAll(/status\s*:\s*(\d{3})/g)].map((m) =>
        Number(m[1]),
      );
    };
    const domain = new Set([
      ...statusesIn(
        "server/message-queue.ts",
        "createMessageQueue.enqueueMessage",
      ),
      ...statusesIn(
        "server/agent-manager.ts",
        "createAgentManager.enqueueCapRefusal",
      ),
    ]);
    // The enabling condition: the scan found the refusals.
    expect(domain.size).toBeGreaterThanOrEqual(4);

    const drops: number[] = [];
    const retries: number[] = [];
    for (const status of domain) {
      const w = messagesWorld();
      const entry = scheduleOne(w);
      w.answer({ ok: false, status, error: `refused ${status}` });
      w.setNow(entry.deliverAt);
      w.tick();
      const kept = w.disk.entries.some((e) => e.id === entry.id);
      if (!kept && w.notices.length === 1) drops.push(status);
      else if (kept && w.notices.length === 0) retries.push(status);
      else throw new Error(`status ${status}: neither a drop nor a retry`);
      // A retry is tried again at the next tick.
      if (kept) {
        w.setNow(entry.deliverAt + 1);
        w.tick();
        expect(w.deliveries).toHaveLength(2);
      }
    }
    expect({
      drops: drops.sort((a, b) => a - b),
      retries: retries.sort((a, b) => a - b),
    }).toEqual({
      drops: numbers(messagesDef("DROP_STATUSES"), "DROP_STATUSES"),
      retries: numbers(messagesDef("RETRY_STATUSES"), "RETRY_STATUSES"),
    });
  });
});

// --- Runs -------------------------------------------------------------------

type CronDeps = Parameters<typeof createCronjobManager>[0];
type AddCronjobInput = Parameters<
  ReturnType<typeof createCronjobManager>["addCronjob"]
>[0];

const settle = () => new Promise((r) => setTimeout(r, 25));
const scratch: string[] = [];
const members: { dispose: () => void; id: string }[] = [];
afterEach(() => {
  for (const m of members.splice(0)) {
    m.dispose();
    deleteUserById(m.id);
  }
  for (const dir of scratch.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function folder(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "formal-schedules-")));
  scratch.push(dir);
  return dir;
}

// A refusal of the maker's limits, as office-managers.ts gives one.
const REFUSED: LogText = msg("systemEntries.scheduleRun.limit.unchecked", {
  agent: "maker",
});

// A cron manager whose checks read `limits.ok`. `trace` records the saves
// of the job list (with the job's next slot) and the row writes, in order.
function runsWorld(over: Partial<CronDeps> = {}) {
  // demoteAfterCheck: the maker is demoted right after a check answered.
  const limits = { ok: true, checks: 0, rechecks: 0, demoteAfterCheck: false };
  const check = () => {
    limits.checks++;
    const answer = limits.ok ? null : REFUSED;
    if (limits.demoteAfterCheck) limits.ok = false;
    return answer;
  };
  const fake = new FakeBackend({
    session: { onSend: (_t, _a, s) => s.completeTurn({ text: "done" }) },
  });
  const commands: string[] = [];
  const { persistence: given, ...rest } = over;
  const persistence = given ? { ...given } : makeFakeCronPersistence();
  const trace: string[] = [];
  const saveCronjobs = persistence.saveCronjobs;
  const appendRun = persistence.appendRun;
  persistence.saveCronjobs = (jobs: Cronjob[]) => {
    trace.push(`save:${jobs[0]?.nextFireAt ?? "-"}`);
    saveCronjobs(jobs);
  };
  persistence.appendRun = (jobId: string, run: CronjobRun) => {
    trace.push(`row:${run.trigger}`);
    appendRun(jobId, run);
  };
  let now = 10_000_000;
  const intervals: (() => void)[] = [];
  const mgr = createCronjobManager({
    resolveBackend: () => fake,
    resolveEnv: () => ({}),
    resolveEnvironmentKey: () => "test-environment",
    resolveEnvironmentRevision: () => "test-revision",
    resolveUser: () => undefined,
    persistence,
    clock: { now: () => now },
    scheduler: {
      setTimeout: (() => 0) as unknown as typeof setTimeout,
      clearTimeout: () => {},
      setInterval: ((fn: () => void) => {
        intervals.push(fn);
        return intervals.length;
      }) as unknown as typeof setInterval,
      clearInterval: () => {},
    },
    renderMemoryForPrompt: () => null,
    limitRefusal: check,
    memberLimitCheck: async () => {
      const refusal = check();
      return refusal === null
        ? {
            refusal: null,
            // The recheck reads the maker's limits as they are now.
            recheck: () => {
              limits.rechecks++;
              return limits.ok ? null : REFUSED;
            },
          }
        : { refusal };
    },
    prepareSkillFolder: async () => true,
    runCommand: (job) => {
      commands.push(job.command ?? "");
      return Promise.resolve({
        done: Promise.resolve({
          exitCode: 0,
          signal: null,
          timedOut: false,
          durationMs: 1,
          output: "",
        } as AskRunResult),
      });
    },
    deliverToAgent: async () => ({
      ok: true,
      messageId: "m-1",
      agentName: "Pat",
    }),
    ...rest,
  });
  return {
    mgr,
    fake,
    limits,
    commands,
    trace,
    tick: () => intervals[0](),
    setNow: (t: number) => {
      now = t;
    },
  };
}

function job(over: Partial<AddCronjobInput> = {}): AddCronjobInput {
  return {
    name: "Job",
    schedule: { type: "interval", minutes: 60 },
    prompt: "do the thing",
    cwd: folder(),
    agentType: "claude",
    modelFamily: "opus",
    effort: "medium",
    permissionMode: "bypassPermissions",
    username: "Nil",
    ...over,
  };
}

async function isolated(): Promise<string> {
  const made = createMember(`SchedFormal${Date.now()}`, { role: "member" });
  if (!made.ok) throw new Error(made.error);
  const iso = await isolateMember(made.user.id);
  members.push({ dispose: () => iso.dispose(), id: made.user.id });
  return made.user.id;
}

async function waitFor(pred: () => boolean, label: string) {
  for (let i = 0; i < 400; i++) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`waitFor timed out: ${label}`);
}

describe("Runs conformance", () => {
  // Gap lostFireOnCrash. MUTANT: fire(job) before saveCronjobs in tick
  // (dies on the order).
  it("TICK_ORDER: the tick saves the job's next slot, then the run writes its row", () => {
    const w = runsWorld();
    const made = w.mgr.addCronjob(job());
    w.mgr.startCronjobScheduler();
    const slot = made.nextFireAt!;
    w.trace.length = 0;
    w.setNow(slot);
    w.tick();
    const moved = w.trace.findIndex(
      (t) => t.startsWith("save:") && Number(t.slice(5)) > slot,
    );
    const row = w.trace.indexOf("row:scheduled");
    // The enabling condition: the slot moved and the run has its row.
    expect([moved >= 0, row >= 0]).toEqual([true, true]);
    expect(moved < row ? "saveThenRow" : "rowThenSave").toBe(
      str(runsDef("TICK_ORDER"), "TICK_ORDER"),
    );
    w.fake.sessions.forEach((s) => s.close());
  });

  // Gaps refireAfterFailedJobSave and lostRowOnFailedSave: the save of the
  // job list and the save of a row are best-effort (cronjob-persistence.ts
  // catches and logs), and the run goes on. A failed write is a directory
  // where the atomic write puts its temp file. MUTANT: saveCronjobs or
  // saveRuns without its catch (dies: the tick or the fire throws).
  it("a failed save of the next slot or of the row does not stop the run", async () => {
    const dir = join(STATE_ROOT, "cronjobs");
    const blockWrite = (path: string) => {
      mkdirSync(`${path}.tmp`, { recursive: true });
      return () => rmSync(`${path}.tmp`, { recursive: true, force: true });
    };
    const w = runsWorld({ persistence: cronPersistence });
    const made = w.mgr.addCronjob(job());
    w.mgr.startCronjobScheduler();
    const slot = made.nextFireAt!;
    const onDisk = () =>
      cronPersistence.loadCronjobs().find((j) => j.id === made.id);
    expect(onDisk()?.nextFireAt).toBe(slot);

    // The job save fails at the tick: the run fires, the disk keeps the
    // slot it fired (a restart fires it again).
    const unblockJobs = blockWrite(join(dir, "cronjobs.json"));
    try {
      w.setNow(slot);
      w.tick();
    } finally {
      unblockJobs();
    }
    expect({
      rows: w.mgr.getRunsForCronjob(made.id).map((r) => r.trigger),
      sessions: w.fake.createSessionCount,
      diskSlot: onDisk()?.nextFireAt,
    }).toEqual({ rows: ["scheduled"], sessions: 1, diskSlot: slot });

    // The row save fails at Run now: the session starts with no row.
    const unblockRuns = blockWrite(join(dir, made.id, "runs.json"));
    let run: CronjobRun | null;
    try {
      run = w.mgr.runCronjobNow(made.id, "Nil");
    } finally {
      unblockRuns();
    }
    await settle();
    expect({
      sessions: w.fake.createSessionCount,
      row: w.mgr.getRunsForCronjob(made.id).some((r) => r.id === run?.id),
    }).toEqual({ sessions: 2, row: false });
    w.fake.sessions.forEach((s) => s.close());
  });

  // MUTANT: NOTICE_EVERY = 3 in cronjob-failure-notice.ts (dies on the list).
  it("NOTICE_EVERY: a notice is due at the first failure in a row, then after every NOTICE_EVERY more", () => {
    const every = num(runsDef("NOTICE_EVERY"), "NOTICE_EVERY");
    const streaks = Array.from({ length: 4 * every + 3 }, (_, k) => k);
    expect(streaks.filter((k) => noticeDue(k))).toEqual(
      streaks.filter((k) => k >= 1 && (k - 1) % every === 0),
    );
  });

  it("UNATTENDED: the triggers whose failures count in a streak", () => {
    // Every trigger: a new one is a type error here.
    const all: Record<CronjobRunTrigger, true> = {
      scheduled: true,
      manual: true,
      webhook: true,
    };
    const triggers = Object.keys(all) as CronjobRunTrigger[];
    expect(sorted(triggers.filter((t) => unattended(t)))).toEqual(
      strings(runsDef("UNATTENDED"), "UNATTENDED"),
    );
  });

  // RECHECK_AFTER_AWAIT, the two paths of an isolated member's job: the
  // maker is demoted right after the limit check passed, before the awaits
  // of the start; the run is refused with the limit's reason and starts
  // nothing. MUTANT: no recheck in startMemberRun or fireCommandJob (dies:
  // the site is not in the measured set).
  it("RECHECK_AFTER_AWAIT: an isolated member's session and command are refused after a demotion that came after their check", async () => {
    const userId = await isolated();
    const refused: string[] = [];
    const reasonKey = (run: CronjobRun | null | undefined) =>
      (run?.errorReasonMessage?.[0] as { key?: string } | undefined)?.key;
    const limitKey = "systemEntries.scheduleRun.limit.unchecked";

    // A session run.
    {
      const w = runsWorld();
      w.limits.demoteAfterCheck = true;
      const state = w.limits;
      const j = w.mgr.addCronjob(job({ userId, username: "Alice" }));
      const run = w.mgr.runCronjobNow(j.id, "Alice")!;
      await waitFor(
        () =>
          w.fake.createSessionCount === 1 ||
          w.mgr.findRun(j.id, run.id)?.status !== "running",
        "session start or end",
      );
      await settle();
      // The enabling condition: the first check passed, and the maker is
      // demoted now.
      expect([state.checks, state.ok]).toEqual([1, false]);
      const first = w.mgr.findRun(j.id, run.id);
      if (
        w.fake.createSessionCount === 0 &&
        first?.status === "failed" &&
        reasonKey(first) === limitKey
      )
        refused.push("memberSession");
      w.fake.sessions.forEach((s) => s.close());
    }

    // A command run.
    {
      const w = runsWorld();
      w.limits.demoteAfterCheck = true;
      const state = w.limits;
      const j = w.mgr.addCronjob(
        job({
          userId,
          username: "Alice",
          target: { kind: "agent", agentId: "agent-1700000000000-abcd" },
          command: "true",
        }),
      );
      const run = w.mgr.runCronjobNow(j.id, "Alice")!;
      await waitFor(
        () => w.mgr.findRun(j.id, run.id)?.status !== "running",
        "command run end",
      );
      expect([state.checks, state.ok]).toEqual([1, false]);
      const first = w.mgr.findRun(j.id, run.id);
      if (
        w.commands.length === 0 &&
        first?.status === "failed" &&
        reasonKey(first) === limitKey
      )
        refused.push("memberCommand");
    }

    const declared = strings(
      runsDef("RECHECK_AFTER_AWAIT"),
      "RECHECK_AFTER_AWAIT",
    ).filter((site) => site !== "target");
    expect(sorted(refused)).toEqual(declared);
  });

  // The office paths are one synchronous step: the check and the start
  // happen inside the call that fires the run (RunOffice: no gap). MUTANT:
  // an await before startRunSession in fire() (dies: no session yet).
  it("an office session run checks and starts within the fire call", () => {
    const w = runsWorld();
    const j = w.mgr.addCronjob(job());
    w.mgr.runCronjobNow(j.id, "Nil");
    expect([w.limits.checks, w.fake.createSessionCount]).toEqual([1, 1]);
    w.fake.sessions.forEach((s) => s.close());
  });
});
