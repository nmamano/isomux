// One companion per account, and the hand-over of an update: the old
// companion writes HANDOVER_FILE with its pid before it starts the new one,
// and the new one waits for that pid to exit instead of stopping with
// "already running" (internal-docs/computer-use.md).
import {
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export const LOCK_FILE = "companion.pid";
export const HANDOVER_FILE = "companion.updating";
// How long a new companion waits for the one it replaces to exit.
export const HANDOVER_WAIT_MS = 30_000;
// A hand-over file older than this is left from a failed update: ignored.
export const HANDOVER_STALE_MS = 60_000;

// Whether a process with this pid runs. EPERM: it runs as someone else.
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readPid(path: string): number | undefined {
  try {
    const pid = Number(readFileSync(path, "utf8").trim());
    return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

// Writes the hand-over file of this process before it starts its successor.
export function writeHandover(dir: string, pid: number): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, HANDOVER_FILE), String(pid));
}

// Takes the lock in `dir`. False when another live companion holds it and no
// fresh hand-over names that companion, or when the companion named in the
// hand-over does not exit within waitMs.
export async function takeLock(
  dir: string,
  options: { waitMs?: number; staleMs?: number; now?: () => number } = {},
): Promise<boolean> {
  const waitMs = options.waitMs ?? HANDOVER_WAIT_MS;
  const staleMs = options.staleMs ?? HANDOVER_STALE_MS;
  const now = options.now ?? Date.now;
  mkdirSync(dir, { recursive: true });
  const lockPath = join(dir, LOCK_FILE);
  const handoverPath = join(dir, HANDOVER_FILE);
  const holder = readPid(lockPath);
  // A hand-over counts only when it is fresh and names the lock holder: a
  // hand-over of another process must not let a second companion start.
  let fresh = false;
  try {
    fresh = now() - statSync(handoverPath).mtimeMs <= staleMs;
  } catch {
    // no hand-over
  }
  if (
    fresh &&
    holder !== undefined &&
    holder !== process.pid &&
    readPid(handoverPath) === holder
  ) {
    const until = Date.now() + waitMs;
    while (alive(holder) && Date.now() < until) await Bun.sleep(100);
    if (alive(holder)) return false;
    rmSync(handoverPath, { force: true });
  }
  const current = readPid(lockPath);
  if (current !== undefined && current !== process.pid && alive(current))
    return false;
  writeFileSync(lockPath, String(process.pid));
  return true;
}
