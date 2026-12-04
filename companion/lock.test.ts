// One companion per account, and the hand-over at an update (task b9cbda78):
// the old companion names itself in the hand-over file before it starts the
// new one, and the new one waits for it instead of stopping as "already
// running". Real child processes stand in for the other companion.
import { afterAll, afterEach, expect, test } from "bun:test";
import {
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
  HANDOVER_FILE,
  LOCK_FILE,
  releaseLock,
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
  const started = Date.now();
  expect(await takeLock(dir, { waitMs: 300 })).toBe(false);
  expect(Date.now() - started).toBeGreaterThanOrEqual(250);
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
  const started = Date.now();
  expect(await takeLock(absent, { busyMs: 300 })).toBe(false);
  // It waited for the busy limit: the holder may have been about to exit.
  expect(Date.now() - started).toBeGreaterThanOrEqual(250);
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
  const started = Date.now();
  expect(await takeLock(dir, { busyMs: 5000 })).toBe(true);
  // Not before the holder let go.
  expect(Date.now() - started).toBeGreaterThanOrEqual(250);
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
  const started = Date.now();
  const here = await takeLock(dir, { waitMs: 5000, busyMs: 3000 });
  expect(Date.now() - started).toBeGreaterThanOrEqual(300);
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
