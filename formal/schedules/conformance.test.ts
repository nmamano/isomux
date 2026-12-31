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
  writeFileSync,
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
import { stopWaitsOver } from "../../server/test-support/cronjob-manager-fixture.ts";
import {
  bootProcess,
  jobInput,
  newClock,
  type BootOptions,
} from "../../server/test-support/cronjob-restart-fixture.ts";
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
// `delivered` stands for the receiver's durable queue store (production:
// queueKeyDelivered over message-queues.json).
function messagesWorld(
  diskAtBoot: ScheduledMessageEntry[] = [],
  delivered: (receiverId: string, key: string) => boolean = () => false,
) {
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
    delivered,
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
      setTimeout: stopWaitsOver(),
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

  // MsgCrash and MsgSave: the entry is on disk while it is handed over (a
  // crash then leaves it), and a failed removal save leaves it there too. A
  // manager booted from either disk hands it over again, under the key
  // scheduled:<entry id>, which the receiver's queue keeps (FIRE_DEDUPE_KEY);
  // a cancel of the reloaded entry, whose key is in the receiver's durable
  // queue, answers 404 (CANCEL_DELIVERED). MUTANT: no dedupeKey on the
  // delivery (dies on the key); cancel that does not ask `delivered` (dies on
  // the cancel answer); remove-before-enqueue (dies on the disk at the
  // hand-off).
  it("FIRE_DEDUPE_KEY and CANCEL_DELIVERED: a boot after a crash or a failed save hands the same entry over again under its key, and its cancel answers 404", () => {
    const keyOf = (d: ScheduledDelivery, entry: ScheduledMessageEntry) =>
      d.dedupeKey === `scheduled:${entry.id}` ? "entryId" : "none";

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
    afterFail.tick();

    // CancelHonest: the reloaded entry whose key the receiver's queue keeps.
    const queueKeys = new Set(
      v.deliveries.map((d) => `r|${d.dedupeKey ?? ""}`),
    );
    const reloaded = messagesWorld(v.disk.entries, (receiverId, key) =>
      queueKeys.has(`${receiverId}|${key}`),
    );
    const cancel = reloaded.manager.cancel("s", second.id);
    const cancelAnswer = cancel.ok
      ? "ok"
      : cancel.status === 404
        ? "notFound"
        : `refused ${cancel.status}`;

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
    expect(cancelAnswer).toBe(
      str(messagesDef("CANCEL_DELIVERED"), "CANCEL_DELIVERED"),
    );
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

// The real cron persistence's folder. A write fails while a directory stands
// where the atomic write puts its temp file.
const CRON_DIR = join(STATE_ROOT, "cronjobs");
function blockWrite(path: string): () => void {
  mkdirSync(`${path}.tmp`, { recursive: true });
  return () => rmSync(`${path}.tmp`, { recursive: true, force: true });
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
  const saveCronjobsOrThrow = persistence.saveCronjobsOrThrow;
  const appendRun = persistence.appendRun;
  persistence.saveCronjobs = (jobs: Cronjob[]) => {
    trace.push(`save:${jobs[0]?.nextFireAt ?? "-"}`);
    saveCronjobs(jobs);
  };
  persistence.saveCronjobsOrThrow = (jobs: Cronjob[]) => {
    trace.push(`save:${jobs[0]?.nextFireAt ?? "-"}`);
    saveCronjobsOrThrow(jobs);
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
      setTimeout: stopWaitsOver(),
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
  // The tests on the real persistence leave no job for the next boot.
  afterEach(() => rmSync(CRON_DIR, { recursive: true, force: true }));

  // RunCrash: the row is written before the job's next slot is saved, so a
  // crash between them leaves a row the boot check reads (BOOT_SLOT_CHECK).
  // MUTANT: the slot save before fire(job) in tick (dies on the order).
  it("TICK_ORDER: the run writes its row, then the tick saves the job's next slot", () => {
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

  // RunSave. A failed write of the job list at the tick: the run starts
  // with its row (slotAt), memory moves past the slot, and the next tick
  // saves the slot again. A failed write of the row starts nothing: the tick
  // keeps the slot and runs it at the next tick, and Run now throws (the
  // route answers 500, routes-cronjobs-rest.test.ts). A failed write is a
  // directory where the atomic write puts its temp file. MUTANT: appendRun
  // without its throw (dies: ROW_SAVE "bestEffort"); no retry of the slot
  // save (dies on diskSlot).
  it("ROW_SAVE: a failed row write starts nothing, and a failed slot write is saved again at the next tick", async () => {
    const w = runsWorld({ persistence: cronPersistence });
    const made = w.mgr.addCronjob(job());
    w.mgr.startCronjobScheduler();
    const slot = made.nextFireAt!;
    const onDisk = () =>
      cronPersistence.loadCronjobs().find((j) => j.id === made.id);
    const inMemory = () => w.mgr.listCronjobs().find((j) => j.id === made.id);
    const rows = () =>
      w.mgr.getRunsForCronjob(made.id).map((r) => [r.trigger, r.slotAt]);
    expect(onDisk()?.nextFireAt).toBe(slot);

    // The slot write fails at the tick: the run starts, the disk keeps the
    // slot until the next tick saves it.
    const unblockJobs = blockWrite(join(CRON_DIR, "cronjobs.json"));
    try {
      w.setNow(slot);
      w.tick();
    } finally {
      unblockJobs();
    }
    await settle();
    expect({
      rows: rows(),
      sessions: w.fake.createSessionCount,
      diskSlot: onDisk()?.nextFireAt,
    }).toEqual({ rows: [["scheduled", slot]], sessions: 1, diskSlot: slot });
    w.setNow(slot + 60_000);
    w.tick();
    expect({
      sessions: w.fake.createSessionCount,
      diskSlot: onDisk()?.nextFireAt,
    }).toEqual({ sessions: 1, diskSlot: slot + HOUR });

    // The row write fails at the next slot's tick and at Run now.
    const next = slot + HOUR;
    let runNowThrew = false;
    const unblockRuns = blockWrite(join(CRON_DIR, made.id, "runs.json"));
    try {
      w.setNow(next);
      w.tick();
      try {
        w.mgr.runCronjobNow(made.id, "Nil");
      } catch {
        runNowThrew = true;
      }
    } finally {
      unblockRuns();
    }
    await settle();
    const startedNothing =
      w.fake.createSessionCount === 1 && inMemory()?.nextFireAt === next;
    expect({
      sessions: w.fake.createSessionCount,
      memorySlot: inMemory()?.nextFireAt,
      runNowThrew,
    }).toEqual({ sessions: 1, memorySlot: next, runNowThrew: true });
    // The kept slot runs at the next tick.
    w.setNow(next + 60_000);
    w.tick();
    await settle();
    expect({ rows: rows(), sessions: w.fake.createSessionCount }).toEqual({
      rows: [
        ["scheduled", slot],
        ["scheduled", next],
      ],
      sessions: 2,
    });
    expect(startedNothing && runNowThrew ? "throws" : "bestEffort").toBe(
      str(runsDef("ROW_SAVE"), "ROW_SAVE"),
    );
    w.fake.sessions.forEach((s) => s.close());
  });

  // RunSave. The end of a run whose row write fails, and a notice that its
  // reader could not save (reportFailure answers false): each waits in memory
  // and a tick tries it again, so the notice goes out once. MUTANT: afterRunEnd
  // on the failed write, with no list of waiting ends (dies on END_SAVE); the
  // answer of reportFailure ignored (dies on NOTICE_SAVE).
  it("END_SAVE and NOTICE_SAVE: a tick saves a run's end again, and sends its notice again, until each works", async () => {
    let takes = false;
    let tries = 0;
    let taken = 0;
    const w = runsWorld({
      persistence: cronPersistence,
      resolveBackend: () =>
        new FakeBackend({
          session: {
            onSend: (_t, _a, s) =>
              s.completeTurn({ status: "failed", error: "boom" }),
          },
        }),
      reportFailure: () => {
        tries++;
        if (takes) taken++;
        return takes;
      },
    });
    const made = w.mgr.addCronjob(job());
    w.mgr.startCronjobScheduler();
    const slot = made.nextFireAt!;
    let now = slot;
    const tick = () => {
      w.setNow((now += 60_000));
      w.tick();
    };
    const status = () => w.mgr.getRunsForCronjob(made.id).at(-1)?.status;
    w.setNow(slot);
    w.tick();
    const unblock = blockWrite(join(CRON_DIR, made.id, "runs.json"));
    try {
      await settle();
      tick();
      // The enabling condition: the end did not reach the disk.
      expect({ status: status(), tries }).toEqual({
        status: "running",
        tries: 0,
      });
    } finally {
      unblock();
    }
    tick();
    const endSave = status() === "failed" && tries > 0 ? "retried" : "lost";
    const refused = tries;
    takes = true;
    tick();
    tick();
    const noticeSave =
      refused > 0 && tries === refused + 1 && taken === 1 ? "retried" : "lost";
    expect({ endSave, noticeSave }).toEqual({
      endSave: "retried",
      noticeSave: "retried",
    });
    expect(endSave).toBe(str(runsDef("END_SAVE"), "END_SAVE"));
    expect(noticeSave).toBe(str(runsDef("NOTICE_SAVE"), "NOTICE_SAVE"));
  });

  // RunCrash with the boot check. A crash after a run's row and before its
  // slot's save (a failed slot write leaves the same disk) leaves an overdue
  // nextFireAt whose row is on disk (slotAt). A manager booted from that disk
  // moves past the slot as the tick would and does not run it again; a
  // runs.json that does not parse counts as a row (a lost slot, never a
  // repeat). The control: a job with no runs.json runs its overdue slot once
  // (the catch-up). MUTANT: no boot check (dies: A runs again); a parse error
  // read as no row (dies on C).
  it("BOOT_SLOT_CHECK: a boot moves an overdue slot that has its row past it, and runs a slot with no row once", async () => {
    const w = runsWorld({ persistence: cronPersistence });
    const a = w.mgr.addCronjob(job({ name: "A" }));
    w.mgr.startCronjobScheduler();
    const slot = a.nextFireAt!;
    const unblockJobs = blockWrite(join(CRON_DIR, "cronjobs.json"));
    try {
      w.setNow(slot);
      w.tick();
    } finally {
      unblockJobs();
    }
    await settle();
    w.fake.sessions.forEach((s) => s.close());
    // The disk a crash between A's row and its slot save leaves.
    const aDisk = cronPersistence.loadCronjobs().find((j) => j.id === a.id)!;
    expect({
      rows: w.mgr.getRunsForCronjob(a.id).map((r) => r.slotAt),
      diskSlot: aDisk.nextFireAt,
    }).toEqual({ rows: [slot], diskSlot: slot });
    // C and D are A's twins with the same overdue slot: C's runs.json does
    // not parse, D has none. Written as addCronjob writes a job (a manager
    // here would save A's moved slot with them).
    const twin = (id: string, name: string) => ({ ...aDisk, id, name });
    const c = twin("c0c0c0c0", "C");
    const d = twin("d0d0d0d0", "D");
    cronPersistence.saveCronjobs([aDisk, c, d]);
    mkdirSync(join(CRON_DIR, c.id), { recursive: true });
    writeFileSync(join(CRON_DIR, c.id, "runs.json"), "[{ not json");

    const boot = runsWorld({ persistence: cronPersistence });
    const bootNow = slot + 60_000;
    boot.setNow(bootNow);
    boot.mgr.startCronjobScheduler();
    boot.tick();
    await settle();
    const jobOf = (id: string) =>
      boot.mgr.listCronjobs().find((j) => j.id === id);
    const measured = {
      aRows: boot.mgr.getRunsForCronjob(a.id).length,
      aNext: jobOf(a.id)?.nextFireAt,
      aLast: jobOf(a.id)?.lastFireAt,
      aNextOnDisk: cronPersistence.loadCronjobs().find((j) => j.id === a.id)
        ?.nextFireAt,
      cRows: boot.mgr.getRunsForCronjob(c.id).length,
      cNext: jobOf(c.id)?.nextFireAt,
      dRows: boot.mgr.getRunsForCronjob(d.id).map((r) => r.slotAt),
    };
    expect(measured).toEqual({
      aRows: 1,
      aNext: slot + HOUR,
      aLast: slot,
      aNextOnDisk: slot + HOUR,
      cRows: 0,
      cNext: slot + HOUR,
      dRows: [slot],
    });
    const again =
      measured.aRows > 1 || (measured.cNext ?? 0) <= bootNow
        ? "fireAgain"
        : "skipSlotWithRow";
    expect(again).toBe(str(runsDef("BOOT_SLOT_CHECK"), "BOOT_SLOT_CHECK"));
    boot.fake.sessions.forEach((s) => s.close());
  });

  // The boot check goes on past each overdue slot that has its row: a run
  // row for slot N and a skip row for N+1 (both with their slot save
  // failing, the run still going at N+1) leave nextFireAt at N; the boot
  // moves past both and runs neither again. MUTANT: only the first overdue
  // slot checked (oneSlotCheck; dies: N+1 runs again).
  it("BOOT_SLOT_CHECK: the boot moves past every overdue slot that has its row, a skip row included", async () => {
    const parked = new FakeBackend({ session: { onSend: () => {} } });
    const w = runsWorld({
      persistence: cronPersistence,
      resolveBackend: () => parked,
    });
    const a = w.mgr.addCronjob(job({ name: "A" }));
    w.mgr.startCronjobScheduler();
    const slot = a.nextFireAt!;
    const unblockJobs = blockWrite(join(CRON_DIR, "cronjobs.json"));
    try {
      w.setNow(slot);
      w.tick();
      w.setNow(slot + HOUR);
      w.tick();
    } finally {
      unblockJobs();
    }
    // The enabling condition: a run row for N, a skip row for N+1, and the
    // file still at N.
    expect({
      rows: w.mgr
        .getRunsForCronjob(a.id)
        .map((r) => [r.status === "skipped" ? "skip" : "run", r.slotAt]),
      diskSlot: cronPersistence.loadCronjobs().find((j) => j.id === a.id)
        ?.nextFireAt,
    }).toEqual({
      rows: [
        ["run", slot],
        ["skip", slot + HOUR],
      ],
      diskSlot: slot,
    });
    parked.sessions.forEach((s) => s.close());

    const boot = runsWorld({ persistence: cronPersistence });
    boot.setNow(slot + HOUR + 60_000);
    boot.mgr.startCronjobScheduler();
    boot.tick();
    await settle();
    expect({
      rows: boot.mgr.getRunsForCronjob(a.id).length,
      sessions: boot.fake.createSessionCount,
      next: boot.mgr.listCronjobs().find((j) => j.id === a.id)?.nextFireAt,
    }).toEqual({ rows: 2, sessions: 0, next: slot + 2 * HOUR });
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

  // RECHECK_AFTER_AWAIT, the two paths of an isolated member's job and the
  // office session that waits for an MCP server: the maker is demoted after
  // the limit check passed, before the start; the run is refused with the
  // limit's reason and starts nothing. MUTANT: no recheck in
  // startAfterChecks or fireCommandJob (dies: the site is not in the
  // measured set).
  it("RECHECK_AFTER_AWAIT: an isolated member's session and command, and an office session that waits, are refused after a demotion that came after their check", async () => {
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

    // An office session run that waits for an MCP server's first token.
    {
      let endWait = () => {};
      const wait = new Promise<void>((resolve) => (endWait = resolve));
      const w = runsWorld({ mcpStartWait: () => wait });
      const j = w.mgr.addCronjob(job());
      const run = w.mgr.runCronjobNow(j.id, "Nil")!;
      await settle();
      // The enabling condition: the check passed, and the run waits.
      expect([
        w.limits.checks,
        w.fake.createSessionCount,
        w.mgr.findRun(j.id, run.id)?.status,
      ]).toEqual([1, 0, "running"]);
      w.limits.ok = false;
      endWait();
      await waitFor(
        () =>
          w.fake.createSessionCount === 1 ||
          w.mgr.findRun(j.id, run.id)?.status !== "running",
        "session start or end",
      );
      await settle();
      const first = w.mgr.findRun(j.id, run.id);
      if (
        w.fake.createSessionCount === 0 &&
        first?.status === "failed" &&
        reasonKey(first) === limitKey
      )
        refused.push("officeSession");
      w.fake.sessions.forEach((s) => s.close());
    }

    const declared = strings(
      runsDef("RECHECK_AFTER_AWAIT"),
      "RECHECK_AFTER_AWAIT",
    ).filter((site) => site !== "target");
    expect(sorted(refused)).toEqual(declared);
  });

  // With nothing to wait for, the office paths are one synchronous step: the
  // check and the start happen inside the call that fires the run (RunOffice:
  // no gap). MUTANT: an await before startRunSession in fire() (dies: no
  // session yet).
  it("an office session run checks and starts within the fire call", () => {
    const w = runsWorld();
    const j = w.mgr.addCronjob(job());
    w.mgr.runCronjobNow(j.id, "Nil");
    expect([w.limits.checks, w.fake.createSessionCount]).toEqual([1, 1]);
    w.fake.sessions.forEach((s) => s.close());
  });

  // RunWait, the turn-on of Change: a job turned on takes the first slot
  // after now, so the slots that passed while it was off never run
  // (NoCatchUpAfterOn). MUTANT: turnOnKeepsSlot, the turn-on keeps the
  // stale slot unless a wait ends (dies: "keepSlot", a row at once).
  it("TURN_ON_NEXT: a job turned on takes the first slot after now and runs nothing at once", async () => {
    const w = runsWorld();
    const made = w.mgr.addCronjob(job());
    w.mgr.startCronjobScheduler();
    const stale = made.nextFireAt!;
    w.mgr.updateCronjob(made.id, { enabled: false });
    const onAt = stale + 2 * HOUR + 20 * 60_000;
    w.setNow(onAt);
    w.tick();
    // The enabling condition: the stored slot passed while the job was off.
    const before = w.mgr.listCronjobs().find((j) => j.id === made.id)!;
    expect([before.enabled, before.nextFireAt! < onAt]).toEqual([false, true]);
    w.mgr.updateCronjob(made.id, { enabled: true });
    w.tick();
    await settle();
    const next = w.mgr.listCronjobs().find((j) => j.id === made.id)!.nextFireAt;
    const rows = w.mgr.getRunsForCronjob(made.id).map((r) => r.slotAt);
    const measured =
      rows.length === 0 && next !== null && next > onAt
        ? "afterNow"
        : rows.length === 1 && rows[0] === stale
          ? "keepSlot"
          : `other: next ${next}, rows ${rows.join(",")}`;
    expect(measured).toBe(str(runsDef("TURN_ON_NEXT"), "TURN_ON_NEXT"));
    w.fake.sessions.forEach((s) => s.close());
  });

  // The runs that a restart cuts, on the real run files, with one manager per
  // server process. `cuts` restarts in a row, each while the run is at work;
  // `starts` counts the sessions, commands and sends of every process.
  // Returns what the last boot made of the run.
  async function cutRun(over: Partial<AddCronjobInput>, cuts: number) {
    const clock = newClock();
    let starts = 0;
    const never = new Promise<never>(() => {});
    const opts: BootOptions = {
      over: {
        runCommand: () => {
          starts++;
          return Promise.resolve({ done: never });
        },
        deliverToAgent: () => {
          starts++;
          return never;
        },
      },
    };
    let p = await bootProcess(clock, opts);
    const made = p.mgr.addCronjob(jobInput(over));
    const run = await p.fire(made.id);
    const count = () => (starts += p.fake.sessions.length);
    for (let i = 0; i < cuts; i++) {
      // The enabling condition: the stop finds the run at work.
      expect(p.run(made.id, run.id).status).toBe("running");
      await p.stop();
      count();
      p = await bootProcess(clock, opts);
      await p.advance(15_000);
    }
    count();
    p.crash();
    return { starts, status: p.run(made.id, run.id).status };
  }

  // RunGoOn, RunCutCommand and RunCutTarget: a session run goes on after the
  // first cut and not after the second; a command and a send never start
  // again. MUTANTS: goOnUnmarked, commandGoesOn (planCutRun).
  it("CUT_SESSION_RUN and CUT_OTHER_RUN: a cut session run goes on once, and a cut command or send ends failed", async () => {
    const once = await cutRun({}, 1);
    const twice = await cutRun({}, 2);
    const measured =
      once.starts === 2 && once.status === "running"
        ? twice.starts === 2 && twice.status === "failed"
          ? "goesOnOnce"
          : "goesOnAgain"
        : once.status;
    expect(measured).toBe(str(runsDef("CUT_SESSION_RUN"), "CUT_SESSION_RUN"));
    const target = {
      kind: "agent",
      agentId: "agent-1700000000000-abcd",
    } as const;
    for (const over of [{ target, command: "./check.sh" }, { target }]) {
      const cut = await cutRun(over, 1);
      expect(cut).toEqual({
        starts: 1,
        status: str(runsDef("CUT_OTHER_RUN"), "CUT_OTHER_RUN") as "failed",
      });
    }
  });

  // The stop of RunGoOn: the engine dies half a second before the server knows
  // that it stops. MUTANT: stopEndsRuns (endsForReal gives true at once).
  it("STOP_END: an end that a stop of the server can have caused waits until the stop shows", async () => {
    const p = await bootProcess(newClock());
    const made = p.mgr.addCronjob(jobInput());
    const run = await p.fire(made.id);
    await p.stopAfterDeaths();
    // The enabling condition: the engine is gone.
    expect(p.fake.sessions).toHaveLength(1);
    const measured =
      p.run(made.id, run.id).status === "running" ? "waits" : "ends";
    expect(measured).toBe(str(runsDef("STOP_END"), "STOP_END"));
  });

  // The stop of RunSave: a run ended, the disk refused its row, and no tick
  // came before the stop. MUTANT: stopDropsEnds (serverStops saves no end).
  it("STOP_HOOK: the stop hook saves the ends that wait for the disk", async () => {
    const p = await bootProcess(newClock());
    const made = p.mgr.addCronjob(jobInput());
    const run = await p.fire(made.id);
    const unblock = blockWrite(join(CRON_DIR, made.id, "runs.json"));
    try {
      p.fake.lastSession!.completeTurn({ text: "done" });
      await settle();
      // The enabling condition: the end did not reach the disk.
      expect(p.run(made.id, run.id).status).toBe("running");
    } finally {
      unblock();
    }
    await p.stop();
    const measured =
      p.run(made.id, run.id).status === "completed" ? "savesEnds" : "loses";
    expect(measured).toBe(str(runsDef("STOP_HOOK"), "STOP_HOOK"));
  });
});
