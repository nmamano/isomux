// Inside the schedule manager while the host of a schedule's runs changes
// (server/cronjob-host-hold.ts, cronjob-manager.ts holdJobs,
// moveCronjobsToHost and setCronjobOwner; internal-docs/
// member-os-user-design.md 2.4): the awaits of one start, the slots of the
// clock, and what is saved. The whole change, through the routes and the
// verbs, is in schedule-host-change.test.ts.
//
// The rule: from the call of holdJobs no process starts for a held schedule
// until its release, and `ended` settles only when what ran has ended.
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import * as agentFolder from "../agent-folder.ts";
import { localAgentFs, type AgentFs } from "../agent-host.ts";
import { setHostWorkLimitsForTests } from "../agent-host-work.ts";
import { startScheduleCommand } from "../cron-agent-fire.ts";
import { createCronjobManager } from "../cronjob-manager.ts";
import { createMember, deleteUserById } from "../users.ts";
import {
  cronjobRunStreamId,
  type Cronjob,
  type LogEntry,
} from "../../shared/types.ts";
import { msg } from "../../shared/i18n/log-message.ts";
import { setMarkedProcessDepsForTests } from "../marked-process-end.ts";
import { setProcessSessionDepsForTests } from "../process-session-end.ts";
import {
  baseDeps,
  capture,
  fakeScheduler,
  FIXED_NOW,
  intervalInput,
  type AddCronjobInput,
  type CronDeps,
} from "./cronjob-manager-fixture.ts";
import { FakeBackend, type FakeBackendConfig } from "./fake-backend.ts";
import { makeFakeCronPersistence } from "./fake-cron-persistence.ts";
import { equipHost, Programs, until, type Run } from "./host-work-stand-ins.ts";
import { isolateMember, type IsolatedMember } from "./member-host-fixture.ts";

const TARGET = { kind: "agent", agentId: "agent-1700000000000-abcd" } as const;
const HOLD = "systemEntries.scheduleRun.hostMoving";

let iso: IsolatedMember;
// Her own OS user; Bob's agents run on the office's host.
let alice = "";
let bob = "";
let runs: Run[] = [];
let programs: Programs;
const undo: (() => void)[] = [];

function member(name: string): string {
  const made = createMember(`${name}${Date.now()}`, { role: "member" });
  if (!made.ok) throw new Error(made.error);
  undo.push(() => void deleteUserById(made.user.id));
  return made.user.id;
}

beforeEach(async () => {
  alice = member("HoldAlice");
  bob = member("HoldBob");
  iso = await isolateMember(alice);
  runs = [];
  programs = new Programs();
  programs.install();
  equipHost(iso.office.host, "office", { shells: [], runs, programs });
  equipHost(iso.member.host, "member", { shells: [], runs, programs });
});
afterEach(() => {
  setHostWorkLimitsForTests(null);
  setProcessSessionDepsForTests(null);
  setMarkedProcessDepsForTests(null);
  iso.dispose();
  for (const one of undo.splice(0).reverse()) one();
});

function folder(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "schedule-hold-")));
  undo.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A wait that the test ends.
function gate() {
  const open = Promise.withResolvers<void>();
  let entered = false;
  undo.push(() => open.resolve());
  return {
    wait: () => {
      entered = true;
      return open.promise;
    },
    entered: () => until(() => entered, "the wait began"),
    open: () => open.resolve(),
  };
}

function manager(
  over: Partial<CronDeps> = {},
  backend: FakeBackendConfig = {},
) {
  const fake = new FakeBackend({
    ...backend,
    session: {
      // A turn whose text says STAY goes on.
      onSend: (text, _attachments, s) => {
        if (!text.includes("STAY")) s.completeTurn({ text: "ok" });
      },
      ...backend.session,
    },
  });
  undo.push(() => fake.sessions.forEach((s) => s.close()));
  const clock = { at: FIXED_NOW };
  const { scheduler, intervals } = fakeScheduler();
  const { events, sink } = capture();
  const mgr = createCronjobManager(
    baseDeps({
      resolveBackend: () => fake,
      clock: { now: () => clock.at },
      scheduler,
      eventSink: sink,
      prepareSkillFolder: async () => true,
      runCommand: startScheduleCommand({ buildEnvForUserId: () => ({}) }),
      deliverToAgent: async () => ({
        ok: true,
        messageId: "m-1",
        agentName: "Pat",
      }),
      ...over,
    }),
  );
  const add = (name: string, more: Partial<AddCronjobInput> = {}): Cronjob =>
    mgr.addCronjob({
      ...intervalInput(name),
      cwd: folder(),
      username: "Alice",
      userId: alice,
      ...more,
    });
  const now = (job: Cronjob) =>
    mgr.listCronjobs().find((one) => one.id === job.id)!;
  const rows = (job: Cronjob) => mgr.getRunsForCronjob(job.id);
  return {
    mgr,
    fake,
    clock,
    events,
    add,
    now,
    rows,
    // The scheduler runs from here; the clock moves to `job`'s next slot.
    ticks: () => {
      mgr.startCronjobScheduler();
      return {
        tick: () => intervals[0].fn(),
        due: (job: Cronjob) => {
          const slot = now(job).nextFireAt!;
          clock.at = slot + 1;
          return slot;
        },
      };
    },
    finished: async (job: Cronjob) => {
      const run = mgr.runCronjobNow(job.id, "Alice")!;
      await until(
        () => mgr.findRun(job.id, run.id)?.status === "completed",
        "the run completed",
      );
      return run;
    },
    sessionsOf: (runId: string) =>
      fake.sessions.filter((s) => s.opts.agentId === cronjobRunStreamId(runId)),
    endedAs: async (job: Cronjob, runId: string) => {
      await until(
        () => mgr.findRun(job.id, runId)?.status !== "running",
        "the run ended",
      );
      const row = mgr.findRun(job.id, runId)!;
      return [
        row.status,
        (row.errorReasonMessage as { key?: string }[] | undefined)?.[0]?.key,
      ];
    },
  };
}
type Manager = ReturnType<typeof manager>;

// Whether `ended` settled, without waiting for it.
function watched(ended: Promise<void>) {
  const state = { settled: false };
  const done = () => {
    state.settled = true;
  };
  ended.then(done, done);
  return state;
}

describe("a held schedule", () => {
  it("keeps its due slot, and one run takes it after the release; one that only messages an agent fires", async () => {
    const m = manager();
    const held = m.add("Held");
    const message = m.add("Message", { target: TARGET });
    const { tick, due } = m.ticks();
    const hold = m.mgr.holdJobs((job) => job.userId === alice);
    await hold.ended;
    const slot = due(held);
    tick();
    await until(() => m.rows(message).length === 1, "the message went");
    tick();
    expect([m.rows(held), m.now(held).nextFireAt]).toEqual([[], slot]);
    hold.release();
    tick();
    tick();
    expect(m.rows(held).map((r) => [r.trigger, r.slotAt])).toEqual([
      ["scheduled", slot],
    ]);
    await until(() => m.fake.createSessionCount === 1, "the late run started");
  });

  it("stays held until the release when it gets another owner, and when its work does not end", async () => {
    setHostWorkLimitsForTests({ forceAfterMs: 10, failAfterMs: 80 });
    const m = manager({}, { session: { processOutlivesStream: true } });
    const stuck = m.add("Stuck", { prompt: "STAY" });
    const moved = m.add("Moved");
    const first = m.mgr.runCronjobNow(stuck.id, "Alice")!;
    await until(() => m.sessionsOf(first.id).length === 1, "it runs");
    const hold = m.mgr.holdJobs((job) => job.userId === alice);
    await expect(hold.ended).rejects.toThrow("did not end");
    m.mgr.setCronjobOwner(moved.id, bob, "Bob");
    for (const job of [stuck, moved]) {
      const run = m.mgr.runCronjobNow(job.id, "Alice")!;
      expect([job.name, ...(await m.endedAs(job, run.id))]).toEqual([
        job.name,
        "failed",
        HOLD,
      ]);
    }
    expect(m.fake.createSessionCount).toBe(1);
    hold.release();
    for (const job of [stuck, moved]) {
      const run = m.mgr.runCronjobNow(job.id, "Alice")!;
      await until(
        () => m.sessionsOf(run.id).length === 1,
        `${job.name} starts again`,
      );
    }
    m.fake.sessions.forEach((s) => s.endProcess());
  });
});

// Where each start waits when the hold comes.
const AGAIN: LogEntry = {
  id: "entry-again",
  agentId: "any",
  timestamp: 1,
  kind: "user_message",
  content: "again",
};
interface Waiting {
  // Starts it, up to the wait, and answers how its refusal reads.
  begin: (
    m: Manager,
    wait: () => Promise<void>,
  ) => Promise<{ job: Cronjob; refused: () => Promise<unknown> }>;
  expected: unknown;
}
const waitAtTheFolder = (wait: () => Promise<void>) => {
  const spy = spyOn(agentFolder, "agentCwdProblem").mockImplementation(
    async () => {
      await wait();
      return null;
    },
  );
  undo.push(() => spy.mockRestore());
};
const edit = (at: "getSessionMessages" | "forkSessionBeforeMessage") =>
  ({
    begin: async (m, wait) => {
      const job = m.add("Edited");
      const run = await m.finished(job);
      const real = m.fake[at].bind(m.fake) as (...args: never[]) => unknown;
      m.fake[at] = (async (...args: never[]) => {
        await wait();
        return real(...args);
      }) as never;
      const editing = m.mgr.editRunMessage(job.id, run.id, AGAIN.id, "fixed");
      return {
        job,
        refused: async () => {
          await editing;
          return m.mgr.findRun(job.id, run.id)!.status;
        },
      };
    },
    // As it was: the edit started no turn.
    expected: "completed",
  }) satisfies Waiting;
const WAITING: Record<string, Waiting> = {
  "a session": {
    begin: async (m, wait) => {
      waitAtTheFolder(wait);
      const job = m.add("Session");
      const run = m.mgr.runCronjobNow(job.id, "Alice")!;
      return { job, refused: () => m.endedAs(job, run.id) };
    },
    expected: ["failed", HOLD],
  },
  "a command": {
    begin: async (m, wait) => {
      waitAtTheFolder(wait);
      const job = m.add("Command", { target: TARGET, command: "make check" });
      const run = m.mgr.runCronjobNow(job.id, "Alice")!;
      return { job, refused: () => m.endedAs(job, run.id) };
    },
    expected: ["failed", HOLD],
  },
  "a follow-up": {
    begin: async (m, wait) => {
      const job = m.add("Followed up");
      const run = await m.finished(job);
      waitAtTheFolder(wait);
      const sent = m.mgr.sendRunMessage(job.id, run.id, "again", "Alice");
      return { job, refused: async () => (await sent).ok };
    },
    expected: false,
  },
  "an edit that reads the conversation": edit("getSessionMessages"),
  "an edit that forks it": edit("forkSessionBeforeMessage"),
};

describe("a start that waits when the hold comes", () => {
  for (const [name, { begin, expected }] of Object.entries(WAITING))
    it(`${name}: the hold waits for it, and it starts nothing`, async () => {
      const m = manager(
        {
          persistence: {
            ...makeFakeCronPersistence(),
            loadRunLogWithAncestors: () => [AGAIN],
          },
        },
        {
          sessionMessages: [
            { uuid: "u-1", role: "user", text: "do the thing" },
            { uuid: "a-1", role: "assistant", text: "ok" },
            { uuid: "u-2", role: "user", text: "again" },
          ],
          forkResult: {
            kind: "fork",
            sessionId: "fork-1",
            forkedFromSessionId: "fake-session-1",
          },
        },
      );
      const at = gate();
      const { job, refused } = await begin(m, at.wait);
      await at.entered();
      const engines = m.fake.sessions.length;
      const hold = m.mgr.holdJobs((one) => one.userId === alice);
      const state = watched(hold.ended);
      await Bun.sleep(30);
      expect(state.settled).toBe(false);
      at.open();
      await hold.ended;
      expect([name, await refused()]).toEqual([name, expected]);
      expect([m.fake.sessions.length, runs.length]).toEqual([engines, 0]);
      // An edit that was not at its fork yet does not fork.
      if (name === "an edit that reads the conversation")
        expect(m.fake.forkCount).toBe(0);
      hold.release();
      const next = m.mgr.runCronjobNow(job.id, "Alice")!;
      await until(
        () => m.sessionsOf(next.id).length === 1 || runs.length === 1,
        "a new run starts after the release",
      );
    });
});

describe("what the hold waits for", () => {
  // His host is the office's: an isolated owner's deleted runs take no edit.
  it("an edit that reads the conversation of a run of a deleted schedule", async () => {
    const m = manager({
      persistence: {
        ...makeFakeCronPersistence(),
        loadRunLogWithAncestors: () => [AGAIN],
      },
    });
    const job = m.add("Deleted", { userId: bob, username: "Bob" });
    const run = await m.finished(job);
    expect(m.mgr.deleteCronjob(job.id)).toBe(true);
    const at = gate();
    m.fake.getSessionMessages = (async () => {
      await at.wait();
      return [];
    }) as never;
    const editing = m.mgr.editRunMessage(job.id, run.id, AGAIN.id, "fixed");
    await at.entered();
    const hold = m.mgr.holdJobs((one) => one.userId === bob);
    const state = watched(hold.ended);
    await Bun.sleep(30);
    expect(state.settled).toBe(false);
    at.open();
    await hold.ended;
    await editing;
    expect(m.sessionsOf(run.id)).toHaveLength(1);
    hold.release();
  });

  it("the programs that a finished run left; it fails with the name of one that goes on", async () => {
    const m = manager();
    const job = m.add("Left");
    const run = await m.finished(job);
    const roots = programs.leaveMarked(
      "member",
      "roots-job",
      cronjobRunStreamId(run.id),
      "all",
    );
    const hold = m.mgr.holdJobs((one) => one.userId === alice);
    await expect(hold.ended).rejects.toThrow("roots-job");
    hold.release();
    programs.end(roots);
    const again = m.mgr.holdJobs((one) => one.userId === alice);
    await again.ended;
    again.release();
  });

  // The OpenCode adapter counts a closed session as ended while its server
  // still stops the turn.
  it("the stop of a running turn, asked before the session closes, also when the close is forced", async () => {
    setHostWorkLimitsForTests({ forceAfterMs: 60 });
    const m = manager({}, { session: { abortInPlace: true } });
    const job = m.add("OpenCode", {
      userId: undefined,
      username: "Nil",
      agentType: "opencode",
      modelFamily: undefined,
      effort: undefined,
      permissionMode: undefined,
      prompt: "STAY",
    });
    const run = m.mgr.runCronjobNow(job.id, "Nil")!;
    await until(() => m.sessionsOf(run.id)[0]?.sent.length === 1, "it runs");
    const [session] = m.sessionsOf(run.id);
    const at = gate();
    let closedFirst: boolean | null = null;
    session.abort = () => {
      closedFirst ??= session.closed;
      return at.wait();
    };
    const hold = m.mgr.holdJobs((one) => one.id === job.id);
    const state = watched(hold.ended);
    await at.entered();
    await until(() => session.closed, "the close was forced");
    await Bun.sleep(30);
    expect([closedFirst, state.settled]).toEqual([false, false]);
    at.open();
    await hold.ended;
    expect(await m.endedAs(job, run.id)).toEqual(["failed", HOLD]);
    hold.release();
  });

  it("a file or a diff that a run shows, read on its host", async () => {
    for (const what of ["file", "diff"]) {
      const m = manager();
      const job = m.add(`Shows a ${what}`, { prompt: "STAY" });
      writeFileSync(join(job.cwd, "plot.txt"), "plot");
      const run = m.mgr.runCronjobNow(job.id, "Alice")!;
      await until(() => m.sessionsOf(run.id).length === 1, "it runs");
      const at = gate();
      const host = iso.member.host as {
        fs: AgentFs;
        isomuxDiff: (...args: never[]) => Promise<unknown>;
      };
      const { isomuxDiff } = host;
      host.fs = new Proxy(localAgentFs, {
        get: (target, key) => {
          const real = Reflect.get(target, key) as unknown;
          return typeof real === "function"
            ? async (...args: unknown[]) => {
                await at.wait();
                return (real as (...a: unknown[]) => unknown)(...args);
              }
            : real;
        },
      });
      host.isomuxDiff = async (...args) => {
        await at.wait();
        return isomuxDiff(...args);
      };
      const shown =
        what === "file"
          ? m.mgr.emitCronjobRunReadFile(job.id, run.id, "plot.txt")
          : m.mgr.emitCronjobRunDiff(job.id, run.id);
      shown.catch(() => {});
      await at.entered();
      const hold = m.mgr.holdJobs((one) => one.userId === alice);
      const state = watched(hold.ended);
      await until(() => m.sessionsOf(run.id)[0].closed, "its session ended");
      await Bun.sleep(30);
      expect([what, state.settled]).toEqual([what, false]);
      at.open();
      await hold.ended;
      hold.release();
      host.fs = localAgentFs;
      host.isomuxDiff = isomuxDiff;
    }
  });
});

// An engine's command can leave a program that no end of the session reaches.
describe("a schedule that is stopped", () => {
  const STOPS: Record<string, (m: Manager, job: Cronjob) => boolean> = {
    deleted: (m, job) => m.mgr.deleteCronjob(job.id),
    "turned off": (m, job) =>
      m.mgr.turnOffCronjob(job.id, msg("systemEntries.scheduleRun.oldHost")),
  };
  for (const [name, stop] of Object.entries(STOPS))
    it(`${name}: what its live run left ends, and not what an earlier run left or what comes later`, async () => {
      setHostWorkLimitsForTests({ forceAfterMs: 20 });
      const m = manager({}, { session: { processOutlivesStream: true } });
      const job = m.add("Stopped");
      const earlier = await m.finished(job);
      m.sessionsOf(earlier.id)[0].endProcess();
      m.mgr.updateCronjob(job.id, { prompt: "STAY" });
      const live = m.mgr.runCronjobNow(job.id, "Alice")!;
      await until(() => m.sessionsOf(live.id).length === 1, "it runs");
      const leave = (what: string, runId: string) =>
        programs.leaveMarked("member", what, cronjobRunStreamId(runId), "TERM");
      leave("of the earlier run", earlier.id);
      leave("of the live run", live.id);

      expect(stop(m, job)).toBe(true);
      const [session] = m.sessionsOf(live.id);
      await until(() => session.closed, "the session is asked to end");
      // The clock of the marker step counts in 1/100 s.
      await Bun.sleep(40);
      leave("of a later turn", live.id);
      // It waits for the end of the session.
      expect(programs.left("member")).toHaveLength(3);
      session.endProcess();
      await until(() => programs.left("member").length < 3, "a program ended");
      await Bun.sleep(40);
      expect(programs.left("member")).toEqual([
        "of the earlier run",
        "of a later turn",
      ]);
    }, 20_000);

  it("is never without its owner on disk, and its row counts only once it is out of the list", async () => {
    const store = makeFakeCronPersistence();
    const ownersAtSave: unknown[] = [];
    const m = manager({
      persistence: {
        ...store,
        saveCronjobs: (next) => {
          store.saveCronjobs(next);
          if (next.length === 0)
            ownersAtSave.push(Object.values(store.loadCronjobHistory())[0]);
        },
      },
    });
    const job = m.add("Deleted", { createdByAgentId: "agent-1" });
    m.mgr.deleteCronjob(job.id);
    const owner = {
      userId: alice,
      createdByAgentId: "agent-1",
      createdAt: job.createdAt,
    };
    expect(ownersAtSave).toEqual([
      { lastName: "Deleted", ownerIsolated: true, owner },
    ]);

    // The office stopped between the two writes, and the schedule got a new
    // owner since.
    const his = m.add("His", { userId: bob, username: "Bob" });
    const run = await m.finished(his);
    store.saveCronjobHistory({
      ...store.loadCronjobHistory(),
      [his.id]: { lastName: "His", owner },
    } as ReturnType<typeof store.loadCronjobHistory>);
    programs.leaveMarked("member", "his-job", cronjobRunStreamId(run.id));
    const hold = m.mgr.holdJobs((one) => one.userId === alice);
    await hold.ended;
    expect(programs.left("member")).toEqual(["his-job"]);
    hold.release();
  });
});

describe("a new owner", () => {
  it("on another host, with no move: off in the owner's home, live runs end, and a start under way starts nothing", async () => {
    const at = gate();
    let first = true;
    const m = manager({
      // The second start waits in its checks.
      memberLimitCheck: async () => {
        if (!first) await at.wait();
        first = false;
        return { refusal: null, recheck: () => null };
      },
    });
    const live = m.add("Live", { prompt: "STAY" });
    const starting = m.add("Starting");
    const message = m.add("Message", { target: TARGET });
    const running = m.mgr.runCronjobNow(live.id, "Alice")!;
    await until(() => m.sessionsOf(running.id).length === 1, "it runs");
    const preparing = m.mgr.runCronjobNow(starting.id, "Alice")!;
    await at.entered();
    for (const job of [live, starting, message])
      m.mgr.setCronjobOwner(job.id, bob, "Bob");
    expect(
      [live, starting, message].map((job) => {
        const { userId, username, cwd, enabled, hostChanges } = m.now(job);
        return [userId, username, cwd, enabled, hostChanges];
      }),
    ).toEqual([
      [bob, "Bob", homedir(), false, 1],
      [bob, "Bob", homedir(), false, 1],
      [bob, "Bob", homedir(), true, 1],
    ]);
    await until(() => m.sessionsOf(running.id)[0].closed, "the live run ends");
    expect((await m.endedAs(live, running.id))[0]).toBe("failed");
    at.open();
    expect((await m.endedAs(starting, preparing.id))[0]).toBe("failed");
    await Bun.sleep(30);
    expect(m.sessionsOf(preparing.id)).toEqual([]);
  });

  it("on another host also ends what a finished command left running, and on the same host leaves it", async () => {
    setHostWorkLimitsForTests({ forceAfterMs: 20 });
    const m = manager();
    const command = { target: TARGET, command: "nohup server &" };
    const hers = m.add("Hers", command);
    const his = m.add("His", { ...command, userId: bob, username: "Bob" });
    for (const [at, job] of [hers, his].entries()) {
      const run = m.mgr.runCronjobNow(job.id, job.username!)!;
      await until(() => runs.length === at + 1, "the command runs");
      programs.leave(runs[at].leader, `left-by-${job.name}`);
      runs[at].finish(0);
      await m.endedAs(job, run.id);
    }
    m.mgr.setCronjobOwner(his.id, member("HoldCarol"), "Carol");
    m.mgr.setCronjobOwner(hers.id, bob, "Bob");
    await until(() => programs.left("member").length === 0, "hers ended");
    expect(programs.left("office")).toEqual(["left-by-His"]);
  });

  it("on another host also ends what the engine's commands of a finished run left, and on the same host leaves it", async () => {
    const m = manager();
    const hers = m.add("Hers");
    const his = m.add("His", { userId: bob, username: "Bob" });
    for (const [job, where] of [
      [hers, "member"],
      [his, "office"],
    ] as const) {
      const run = await m.finished(job);
      programs.leaveMarked(
        where,
        `left-by-${job.name}`,
        cronjobRunStreamId(run.id),
      );
    }
    m.mgr.setCronjobOwner(his.id, member("HoldCarol"), "Carol");
    m.mgr.setCronjobOwner(hers.id, bob, "Bob");
    await until(() => programs.left("member").length === 0, "hers ended");
    expect(programs.left("office")).toEqual(["left-by-His"]);
  });

  it("on the same host, or a rename, changes nothing else, and a live run goes on", async () => {
    const carol = member("HoldCarol");
    const m = manager();
    const job = m.add("His", { userId: bob, username: "Bob", prompt: "STAY" });
    const run = m.mgr.runCronjobNow(job.id, "Bob")!;
    const before = structuredClone(m.now(job));
    m.mgr.setCronjobOwner(job.id, bob, "Robert");
    expect(m.now(job)).toEqual({ ...before, username: "Robert" });
    m.mgr.setCronjobOwner(job.id, carol, "Carol");
    expect(m.now(job)).toEqual({ ...before, userId: carol, username: "Carol" });
    expect(m.mgr.findRun(job.id, run.id)?.status).toBe("running");
  });

  it("of a move: the owner, the folder and the switch-off are saved together, and each viewer hears one change", () => {
    const saved: Cronjob[][] = [];
    const store = makeFakeCronPersistence();
    const save = (next: Cronjob[]) => void saved.push(structuredClone(next));
    const m = manager({
      persistence: {
        ...store,
        saveCronjobs: save,
        saveCronjobsOrThrow: save,
      },
    });
    const fits = m.add("Fits");
    const not = m.add("Does not fit");
    // Its folder is not the one that was judged.
    const edited = m.add("Edited");
    const unjudged = m.add("Not judged");
    const stays = m.add("Not in the move");
    const all = [fits, not, edited, unjudged, stays];
    const before = structuredClone(all.map(m.now));
    saved.length = 0;
    m.events.length = 0;
    const { moved, turnedOff } = m.mgr.moveCronjobsToHost({
      ids: [fits, not, edited, unjudged].map((job) => job.id),
      to: { id: bob, name: "Bob" },
      folder: "/srv/agent",
      judged: [
        { id: fits.id, cwd: fits.cwd, fits: true },
        { id: not.id, cwd: not.cwd, fits: false },
        { id: edited.id, cwd: "/srv/before", fits: true },
      ],
    });
    const his = { userId: bob, username: "Bob", hostChanges: 1 };
    const off = { ...his, cwd: "/srv/agent", enabled: false };
    const after = [
      { ...before[0], ...his },
      { ...before[1], ...off },
      { ...before[2], ...off },
      { ...before[3], ...off },
      before[4],
    ];
    expect(all.map(m.now)).toEqual(after);
    // No saved state is half way.
    expect(saved.length).toBeGreaterThan(0);
    for (const state of saved) expect(state).toEqual(after);
    const names = (jobs: Cronjob[]) => jobs.map((job) => job.name).sort();
    expect([names(moved), names(turnedOff)]).toEqual([
      ["Does not fit", "Edited", "Fits", "Not judged"],
      ["Does not fit", "Edited", "Not judged"],
    ]);
    expect(
      m.events
        .flatMap((e) =>
          e.type === "cronjob_updated" ? [[e.cronjob, e.previous]] : [],
        )
        .sort((a, b) => a[0]!.name.localeCompare(b[0]!.name)),
    ).toEqual(
      after
        .slice(0, 4)
        .map((job, i) => [job, before[i]])
        .sort((a, b) => a[0].name.localeCompare(b[0].name)),
    );
  });
});
