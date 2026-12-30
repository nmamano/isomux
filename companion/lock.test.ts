// One companion per account, and the hand-over at an update (task b9cbda78):
// the old companion names itself in the hand-over file before it starts the
// new one, and the new one waits for it instead of stopping as "already
// running". Real child processes stand in for the other companion.
import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  endedWithoutStop,
  HANDOVER_FILE,
  LOCK_FILE,
  releaseLock,
  STOPPED_FILE,
  takeLock,
  writeHandover,
} from "./lock";

const root = mkdtempSync(join(tmpdir(), "companion-lock-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const fresh = () => {
  const dir = join(root, String(++n));
  return dir;
};

const children: Bun.Subprocess[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) {
    child.kill();
    await child.exited;
  }
});
// A live process that is not this one: the other companion.
function other(): Bun.Subprocess {
  const child = Bun.spawn(["sleep", "30"], { stdin: "ignore" });
  children.push(child);
  return child;
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
// A pid with no process behind it.
async function deadPid(): Promise<number> {
  const child = Bun.spawn(["true"]);
  await child.exited;
  expect(alive(child.pid)).toBe(false);
  return child.pid;
}

test("no lock, or a lock of a process that is gone: this companion takes it", async () => {
  const empty = fresh();
  expect(await takeLock(empty)).toBe(true);
  expect(readFileSync(join(empty, LOCK_FILE), "utf8")).toBe(
    String(process.pid),
  );

  const stale = fresh();
  await takeLock(stale);
  writeFileSync(join(stale, LOCK_FILE), String(await deadPid()));
  expect(await takeLock(stale)).toBe(true);
  expect(readFileSync(join(stale, LOCK_FILE), "utf8")).toBe(
    String(process.pid),
  );
});

test("another live companion and no hand-over: this one does not start", async () => {
  const dir = fresh();
  await takeLock(dir);
  const running = other();
  writeFileSync(join(dir, LOCK_FILE), String(running.pid));
  expect(await takeLock(dir, { waitMs: 300 })).toBe(false);
  expect(readFileSync(join(dir, LOCK_FILE), "utf8")).toBe(String(running.pid));

  // An older companion holds only companion.pid, no OS lock: still running.
  const older = fresh();
  mkdirSync(older, { recursive: true });
  writeFileSync(join(older, LOCK_FILE), String(running.pid));
  expect(await takeLock(older, { waitMs: 300, busyMs: 300 })).toBe(false);
  expect(readFileSync(join(older, LOCK_FILE), "utf8")).toBe(
    String(running.pid),
  );
});

test("a fresh hand-over: the new companion waits for the old one to exit, then takes the lock", async () => {
  const dir = fresh();
  await takeLock(dir);
  const old = other();
  writeFileSync(join(dir, LOCK_FILE), String(old.pid));
  writeHandover(dir, old.pid);
  expect(readFileSync(join(dir, HANDOVER_FILE), "utf8").trim()).toBe(
    String(old.pid),
  );
  let settled: boolean | undefined;
  const taking = takeLock(dir, { waitMs: 5000 }).then((v) => (settled = v));
  // While the old companion runs, the new one waits.
  await Bun.sleep(300);
  expect(settled).toBeUndefined();
  expect(alive(old.pid)).toBe(true);
  old.kill();
  await old.exited;
  await taking;
  expect(settled).toBe(true);
  expect(readFileSync(join(dir, LOCK_FILE), "utf8")).toBe(String(process.pid));
  expect(existsSync(join(dir, HANDOVER_FILE))).toBe(false);
});

test("a hand-over whose companion does not exit in time: this one does not start", async () => {
  const dir = fresh();
  await takeLock(dir);
  const old = other();
  writeFileSync(join(dir, LOCK_FILE), String(old.pid));
  writeHandover(dir, old.pid);
  const started = performance.now();
  expect(await takeLock(dir, { waitMs: 300 })).toBe(false);
  expect(performance.now() - started).toBeGreaterThanOrEqual(250);
  expect(readFileSync(join(dir, LOCK_FILE), "utf8")).toBe(String(old.pid));
});

test("a stale hand-over, or one that names another process, does not let a second companion start", async () => {
  const dir = fresh();
  await takeLock(dir);
  const running = other();
  writeFileSync(join(dir, LOCK_FILE), String(running.pid));

  // Left from a failed update long ago: ignored, so no wait either.
  writeHandover(dir, running.pid);
  const written = statSync(join(dir, HANDOVER_FILE)).mtimeMs;
  const started = Date.now();
  expect(
    await takeLock(dir, {
      waitMs: 2000,
      staleMs: 60_000,
      now: () => written + 61_000,
    }),
  ).toBe(false);
  expect(Date.now() - started).toBeLessThan(1500);

  // A fresh hand-over of a process that is gone, while the lock holder runs.
  writeHandover(dir, await deadPid());
  expect(await takeLock(dir, { waitMs: 300 })).toBe(false);
  expect(readFileSync(join(dir, LOCK_FILE), "utf8")).toBe(String(running.pid));
  expect(alive(running.pid)).toBe(true);
});

// The lock is an OS file lock (formal/companion F2): a companion that holds
// it is running, whatever companion.pid says, and the OS frees it when the
// holder dies. A real process holds it here (test-fixtures/lock-holder.ts).
const holderScript = join(import.meta.dir, "test-fixtures", "lock-holder.ts");
type Holder = {
  child: Bun.Subprocess<"ignore", "pipe", "inherit">;
  took: boolean;
  pid: number;
};
// Starts a holder; the line it prints settles once its takeLock returned.
function startHolder(dir: string, flags: string[] = []) {
  const child = Bun.spawn([process.execPath, holderScript, dir, ...flags], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
  });
  children.push(child);
  const line = (async (): Promise<Holder> => {
    const decoder = new TextDecoder();
    let text = "";
    for await (const chunk of child.stdout) {
      text += decoder.decode(chunk, { stream: true });
      if (text.includes("\n")) break;
    }
    const out = JSON.parse(text.split("\n")[0] ?? "") as Omit<Holder, "child">;
    return { child, ...out };
  })();
  return line;
}

test("a holder between its lock and its pid write: a second start does not run", async () => {
  // companion.pid not written yet.
  const absent = fresh();
  const first = await startHolder(absent, ["--pid", "0"]);
  expect(first.took).toBe(true);
  expect(existsSync(join(absent, LOCK_FILE))).toBe(false);
  const started = performance.now();
  expect(await takeLock(absent, { busyMs: 300 })).toBe(false);
  // It waited for the busy limit: the holder may have been about to exit.
  expect(performance.now() - started).toBeGreaterThanOrEqual(250);
  expect(alive(first.pid)).toBe(true);

  // companion.pid still names a companion that is gone.
  const stale = fresh();
  const gone = await deadPid();
  const second = await startHolder(stale, ["--pid", String(gone)]);
  expect(second.took).toBe(true);
  expect(await takeLock(stale, { busyMs: 300 })).toBe(false);
  expect(readFileSync(join(stale, LOCK_FILE), "utf8")).toBe(String(gone));
  expect(alive(second.pid)).toBe(true);
});

test("a holder that lets go during the busy wait: this start runs once it is free", async () => {
  const dir = fresh();
  const first = await startHolder(dir, ["--pid", "0", "--exit-after", "400"]);
  expect(first.took).toBe(true);
  const started = performance.now();
  expect(await takeLock(dir, { busyMs: 5000 })).toBe(true);
  // Not before the holder let go.
  expect(performance.now() - started).toBeGreaterThanOrEqual(250);
  expect(await first.child.exited).toBe(0);
  expect(readFileSync(join(dir, LOCK_FILE), "utf8")).toBe(String(process.pid));
});

// A child of the holder never keeps the lock: Bun opens the file
// close-on-exec, and Bun.spawn passes a child no descriptor beyond stdio
// either (a probe with O_CLOEXEC cleared found none), so no test here can
// see an inherited lock.
test("a holder killed with SIGKILL: the next start runs at once", async () => {
  const dir = fresh();
  const first = await startHolder(dir);
  expect(first.took).toBe(true);
  expect(readFileSync(join(dir, LOCK_FILE), "utf8")).toBe(String(first.pid));
  first.child.kill("SIGKILL");
  await first.child.exited;
  const started = Date.now();
  expect(await takeLock(dir, { busyMs: 3000 })).toBe(true);
  expect(Date.now() - started).toBeLessThan(1000);
  expect(readFileSync(join(dir, LOCK_FILE), "utf8")).toBe(String(process.pid));
});

test("releaseLock: another start runs at once, and this process no longer holds it", async () => {
  const dir = fresh();
  expect(await takeLock(dir)).toBe(true);
  releaseLock(dir);
  expect(existsSync(join(dir, LOCK_FILE))).toBe(false);
  const next = await startHolder(dir, ["--busy-ms", "300"]);
  expect(next.took).toBe(true);
  expect(readFileSync(join(dir, LOCK_FILE), "utf8")).toBe(String(next.pid));
  expect(await takeLock(dir, { busyMs: 300 })).toBe(false);
});

test("an update with two waiting starts: the new companion runs after the old one exits, and only one does", async () => {
  const dir = fresh();
  const old = await startHolder(dir, ["--handover", "--exit-after", "600"]);
  expect(old.took).toBe(true);
  expect(readFileSync(join(dir, HANDOVER_FILE), "utf8").trim()).toBe(
    String(old.pid),
  );
  // The other start (Windows: the old watchdog's restart) waits on the same
  // hand-over.
  const other = startHolder(dir, ["--wait-ms", "5000", "--busy-ms", "3000"]);
  const started = performance.now();
  const here = await takeLock(dir, { waitMs: 5000, busyMs: 3000 });
  expect(performance.now() - started).toBeGreaterThanOrEqual(300);
  expect(await old.child.exited).toBe(0);
  const there = (await other).took;
  expect([here, there].filter(Boolean)).toHaveLength(1);
  expect(readFileSync(join(dir, LOCK_FILE), "utf8")).toBe(
    String(here ? process.pid : (await other).pid),
  );
});

test("many starts at the same moment: exactly one runs", async () => {
  const dir = fresh();
  mkdirSync(dir, { recursive: true });
  const go = join(dir, "go");
  const starts = Array.from({ length: 6 }, () =>
    startHolder(dir, ["--go", go, "--busy-ms", "2000"]),
  );
  // Every process at the barrier first.
  while (readdirSync(dir).filter((f) => f.endsWith(".ready")).length < 6)
    await Bun.sleep(10);
  writeFileSync(go, "");
  const results = await Promise.all(starts);
  const runs = results.filter((r) => r.took);
  expect(runs).toHaveLength(1);
  expect(readFileSync(join(dir, LOCK_FILE), "utf8")).toBe(String(runs[0]?.pid));
});

// The next start's view of the last run (task d6bc1f48): every stop on
// purpose removes LOCK_FILE, so a LOCK_FILE left with a pid that does not run
// means the last run ended with no stop (a kill, a crash of the watchdog with
// its child, a power loss). Windows' scheduled task starts the companion
// again only then, and the next start logs it.
test("endedWithoutStop: a companion killed while it held the lock, and nothing else", async () => {
  // Never ran here, or stopped on purpose (releaseLock).
  const never = fresh();
  expect(endedWithoutStop(never)).toBe(false);
  const stopped = fresh();
  expect(await takeLock(stopped)).toBe(true);
  releaseLock(stopped);
  expect(endedWithoutStop(stopped)).toBe(false);

  // Runs now.
  const dir = fresh();
  const holder = await startHolder(dir);
  expect(holder.took).toBe(true);
  expect(endedWithoutStop(dir)).toBe(false);

  // Killed: its pid is left in LOCK_FILE.
  holder.child.kill("SIGKILL");
  await holder.child.exited;
  expect(readFileSync(join(dir, LOCK_FILE), "utf8")).toBe(String(holder.pid));
  expect(endedWithoutStop(dir)).toBe(true);
  // Reading does not change it: the scheduled task asks every few minutes.
  expect(endedWithoutStop(dir)).toBe(true);
  expect(readFileSync(join(dir, LOCK_FILE), "utf8")).toBe(String(holder.pid));
});

test("endedWithoutStop: an update's hand-over counts as a stop while it is fresh, and only for the pid it names", async () => {
  const dir = fresh();
  // The old companion of an update: it names itself, then exits.
  const old = await startHolder(dir, ["--handover", "--exit-after", "0"]);
  expect(old.took).toBe(true);
  expect(await old.child.exited).toBe(0);
  expect(readFileSync(join(dir, LOCK_FILE), "utf8")).toBe(String(old.pid));
  expect(readFileSync(join(dir, HANDOVER_FILE), "utf8").trim()).toBe(
    String(old.pid),
  );
  const written = statSync(join(dir, HANDOVER_FILE)).mtimeMs;
  // The new version is starting: not a run to start again.
  expect(
    endedWithoutStop(dir, { staleMs: 60_000, now: () => written + 59_000 }),
  ).toBe(false);
  // The new version never started (a failed update): start it again.
  expect(
    endedWithoutStop(dir, { staleMs: 60_000, now: () => written + 61_000 }),
  ).toBe(true);

  // A fresh hand-over of another process does not cover this one.
  writeHandover(dir, await deadPid());
  expect(endedWithoutStop(dir)).toBe(true);
});

// Task 047761b1: a stop on purpose that cannot free LOCK_FILE (a virus scanner
// holds it) names itself in STOPPED_FILE, or Windows' scheduled task would
// start the companion again after the member's Stop.
const root0 = process.getuid?.() === 0;

test.skipIf(root0)(
  "endedWithoutStop: a stop recorded for the pid in companion.pid counts, one of another run does not",
  async () => {
    const dir = fresh();
    mkdirSync(dir, { recursive: true });
    const gone = await deadPid();
    writeFileSync(join(dir, LOCK_FILE), String(gone));
    const stopped = join(dir, STOPPED_FILE);
    expect(endedWithoutStop(dir)).toBe(true);

    writeFileSync(stopped, String(gone));
    expect(endedWithoutStop(dir)).toBe(false);
    // It cannot be read now: a stop, and the task asks again in minutes.
    chmodSync(stopped, 0o000);
    expect(endedWithoutStop(dir)).toBe(false);
    chmodSync(stopped, 0o600);

    // Left from an earlier run, or emptied by takeLock.
    writeFileSync(stopped, String(gone + 1));
    expect(endedWithoutStop(dir)).toBe(true);
    writeFileSync(stopped, "");
    expect(endedWithoutStop(dir)).toBe(true);
  },
);

test("takeLock clears the stop record of an earlier run, and starts also when it cannot", async () => {
  const dir = fresh();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, STOPPED_FILE), "12345");
  expect(await takeLock(dir)).toBe(true);
  expect(existsSync(join(dir, STOPPED_FILE))).toBe(false);

  // A non-empty folder: it can be neither removed nor emptied.
  const stuck = fresh();
  mkdirSync(join(stuck, STOPPED_FILE, "held"), { recursive: true });
  const sleep = spyOn(Bun, "sleepSync").mockImplementation(() => {});
  try {
    expect(await takeLock(stuck)).toBe(true);
  } finally {
    sleep.mockRestore();
  }
  expect(readFileSync(join(stuck, LOCK_FILE), "utf8")).toBe(
    String(process.pid),
  );
});

// What releaseLock does when companion.pid resists. `pid` is the file's mode
// and `folder` its folder's: 0500 lets no file in it be removed or made. With
// `record`, STOPPED_FILE is there already, empty and writable.
test.skipIf(root0).each([
  {
    name: "it cannot be read but can be removed: removed",
    pid: 0o000,
    folder: 0o700,
    record: false,
    left: null,
    recorded: null,
    logs: false,
  },
  {
    name: "it can only be emptied: emptied",
    pid: 0o600,
    folder: 0o500,
    record: false,
    left: "",
    recorded: null,
    logs: false,
  },
  {
    name: "it can be neither removed nor emptied: the stop is recorded",
    pid: 0o400,
    folder: 0o500,
    record: true,
    left: String(process.pid),
    recorded: String(process.pid),
    logs: true,
  },
  {
    name: "it cannot be read either: the stop is recorded",
    pid: 0o000,
    folder: 0o500,
    record: true,
    left: String(process.pid),
    recorded: String(process.pid),
    logs: true,
  },
  {
    name: "the stop cannot be recorded either: logged",
    pid: 0o400,
    folder: 0o500,
    record: false,
    left: String(process.pid),
    recorded: null,
    logs: true,
  },
])(
  "releaseLock never fails and frees the OS lock. companion.pid: $name",
  async (row) => {
    const dir = fresh();
    expect(await takeLock(dir)).toBe(true);
    const pidFile = join(dir, LOCK_FILE);
    const stopped = join(dir, STOPPED_FILE);
    if (row.record) writeFileSync(stopped, "");
    chmodSync(pidFile, row.pid);
    chmodSync(dir, row.folder);
    const sleep = spyOn(Bun, "sleepSync").mockImplementation(() => {});
    const logged: string[] = [];
    try {
      releaseLock(dir, (line) => logged.push(line));
    } finally {
      sleep.mockRestore();
      chmodSync(dir, 0o700);
      if (existsSync(pidFile)) chmodSync(pidFile, 0o600);
    }
    const text = (path: string) =>
      existsSync(path) ? readFileSync(path, "utf8").trim() : null;
    expect(text(pidFile)).toBe(row.left);
    expect(text(stopped)).toBe(row.recorded);
    expect(logged.length > 0).toBe(row.logs);

    rmSync(pidFile, { force: true });
    const next = await startHolder(dir, ["--busy-ms", "300"]);
    expect(next.took).toBe(true);
  },
);

test("releaseLock leaves a companion.pid that names another process", async () => {
  const dir = fresh();
  expect(await takeLock(dir)).toBe(true);
  writeFileSync(join(dir, LOCK_FILE), String(other().pid));
  const before = readFileSync(join(dir, LOCK_FILE), "utf8");
  releaseLock(dir);
  expect(readFileSync(join(dir, LOCK_FILE), "utf8")).toBe(before);
  expect(existsSync(join(dir, STOPPED_FILE))).toBe(false);
});
