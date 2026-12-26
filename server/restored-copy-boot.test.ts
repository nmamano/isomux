// Task 1c450da4: the first boot of a restored state root ends its sign-ins
// before the lock gate, and a step that fails stops the boot. Booted the way
// the unit boots it: the real entry, a temp state root (see
// locked-office.test.ts). A lock marker makes the boot cheap: the locked
// office starts nothing but its page.

import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";
import {
  LOCK_MARKER_FILE,
  LOCKED_READY_BODY,
  LOCKDOWN_DIR_PREFIX,
  QUARANTINED_FILES,
} from "./lockdown.ts";
import {
  filesUnder,
  writeCredentials,
} from "./test-support/credential-files.ts";
import { RESTORED_DIR_PREFIX, RESTORED_MARKER_FILE } from "./restored-copy.ts";
import { exclusiveTestPort } from "./test-support/test-port.ts";

const REPO = join(import.meta.dir, "..");
const ENTRY = join(import.meta.dir, "isomux-office.ts");
const BUDGET_MS = 20_000;

let office: Subprocess | null = null;
let dir = "";

afterEach(async () => {
  if (office) {
    office.kill("SIGKILL");
    await office.exited;
  }
  office = null;
  if (dir) {
    Bun.spawnSync(["chmod", "-R", "u+rwX", dir]);
    rmSync(dir, { recursive: true, force: true });
  }
  dir = "";
});

// A locked state root that is also a restored copy.
function lockedRestoredRoot(): string {
  dir = mkdtempSync(join(tmpdir(), "restored-boot-"));
  const stateRoot = join(dir, "home", ".isomux");
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(join(dir, "tmp"));
  writeFileSync(
    join(stateRoot, LOCK_MARKER_FILE),
    JSON.stringify({
      since: new Date().toISOString(),
      reason: "test",
      by: "host",
      stateRoot,
    }),
  );
  writeFileSync(join(stateRoot, RESTORED_MARKER_FILE), "");
  return stateRoot;
}

// Boots the entry and waits until /readyz answers or the process exits.
async function boot(
  stateRoot: string,
): Promise<{ ready: string | null; exitCode: number | null; output: string }> {
  const port = exclusiveTestPort();
  office = Bun.spawn([process.execPath, ENTRY], {
    cwd: REPO,
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: join(dir, "home"),
      ISOMUX_HOME: stateRoot,
      ISOMUX_BACKUP_DIR: join(dir, "backups"),
      XDG_CONFIG_HOME: join(dir, "home", ".config"),
      TMPDIR: join(dir, "tmp"),
      PORT: String(port),
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  let output = "";
  const collect = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) output += decoder.decode(chunk);
  };
  void collect(office.stdout as ReadableStream<Uint8Array>);
  void collect(office.stderr as ReadableStream<Uint8Array>);
  const deadline = performance.now() + BUDGET_MS;
  while (performance.now() < deadline && office.exitCode === null) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/readyz`);
      return { ready: await res.text(), exitCode: null, output };
    } catch {
      await Bun.sleep(50);
    }
  }
  if (office.exitCode !== null) await office.exited;
  return { ready: null, exitCode: office.exitCode, output };
}

test("a locked restored copy ends its sign-ins at boot, before the lock's own move", async () => {
  const stateRoot = lockedRestoredRoot();
  writeCredentials(stateRoot, (name) => `${name} body`);

  const result = await boot(stateRoot);
  if (result.ready !== LOCKED_READY_BODY)
    console.error(result.output.slice(-3000));
  expect(result.ready).toBe(LOCKED_READY_BODY);

  // The restored step ran first and took every file and its marker; the
  // lock's move then found nothing to move.
  const restored = readdirSync(stateRoot).filter((n) =>
    n.startsWith(RESTORED_DIR_PREFIX),
  );
  expect(restored).toHaveLength(1);
  expect(filesUnder(join(stateRoot, restored[0]))).toEqual(
    [...QUARANTINED_FILES, RESTORED_MARKER_FILE].sort(),
  );
  expect(
    readFileSync(join(stateRoot, restored[0], "sessions.json"), "utf8"),
  ).toBe("sessions.json body");
  expect(existsSync(join(stateRoot, RESTORED_MARKER_FILE))).toBe(false);
  expect(
    readdirSync(stateRoot).filter((n) => n.startsWith(LOCKDOWN_DIR_PREFIX)),
  ).toEqual([]);
  // Still locked.
  expect(existsSync(join(stateRoot, LOCK_MARKER_FILE))).toBe(true);
}, 30_000);

test("a restored copy whose sign-ins cannot be ended does not boot: no page answers, and the marker stays for the next boot", async () => {
  const stateRoot = lockedRestoredRoot();
  // A folder at sessions.json that may not be moved (moving a folder to
  // another parent needs write access to it). The lock's own move fails on
  // it too, and the locked office answers anyway (locked-office.ts), so an
  // answer here means the boot went on past the failed step.
  const blocked = join(stateRoot, "sessions.json");
  mkdirSync(blocked);
  chmodSync(blocked, 0o555);

  const result = await boot(stateRoot);
  expect(result.ready).toBeNull();
  expect(result.exitCode).not.toBeNull();
  expect(result.exitCode).not.toBe(0);
  expect(existsSync(join(stateRoot, RESTORED_MARKER_FILE))).toBe(true);
  expect(existsSync(blocked)).toBe(true);
}, 30_000);
