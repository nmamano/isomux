// One companion per account, and the hand-over at an update (task b9cbda78):
// the old companion names itself in the hand-over file before it starts the
// new one, and the new one waits for it instead of stopping as "already
// running". Real child processes stand in for the other companion.
import { afterAll, afterEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HANDOVER_FILE, LOCK_FILE, takeLock, writeHandover } from "./lock";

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
