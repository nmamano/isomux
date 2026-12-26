// One companion per account, and the hand-over of an update: the old
// companion writes HANDOVER_FILE with its pid before it starts the new one,
// and the new one waits for that pid to exit instead of stopping with
// "already running" (internal-docs/computer-use.md).
//
// The lock is an OS file lock on OS_LOCK_FILE, held for the companion's life:
// taking it is one atomic step, and the OS frees it when its holder dies, so
// no lock of a dead process is left to break (two starts that broke the same
// stale lock would both run: formal/companion F2). LOCK_FILE names the
// holder, for the hand-over and for an older companion, which locked with
// LOCK_FILE only.
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { removeOrEmpty } from "./files";

export const LOCK_FILE = "companion.pid";
// Held with an OS file lock for the companion's life; never deleted
// (a new holder would lock a new file while the old one still holds the
// deleted one).
export const OS_LOCK_FILE = "companion.lock";
export const HANDOVER_FILE = "companion.updating";
// Names a companion that stopped on purpose but could not free LOCK_FILE.
export const STOPPED_FILE = "companion.stopped";
// How long a new companion waits for the one it replaces to exit.
export const HANDOVER_WAIT_MS = 30_000;
// A hand-over file older than this is left from a failed update: ignored.
export const HANDOVER_STALE_MS = 60_000;
// How long a start waits for a lock that is held while LOCK_FILE names no
// running companion: the holder is between its lock and its pid write, or it
// just died and the OS has not freed the lock yet (Windows documents a lag).
export const LOCK_BUSY_MS = 3_000;

// Whether a process with this pid runs. EPERM: it runs as someone else.
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

// The pid a file names, or undefined; "unreadable" for a file that is there
// and cannot be read.
function pidIn(path: string): number | "unreadable" | undefined {
  try {
    const pid = Number(readFileSync(path, "utf8").trim());
    return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? undefined
      : "unreadable";
  }
}

function readPid(path: string): number | undefined {
  const pid = pidIn(path);
  return pid === "unreadable" ? undefined : pid;
}

// Takes the OS lock on a file: its release, or undefined when another holder
// has it. Any failure counts as held (fail closed).
type OsLock = (path: string) => (() => void) | undefined;

// flock on the Mac and on Linux (tests and development). flock is not
// variadic; open and fcntl are, and Apple arm64 passes variadic arguments on
// the stack, so they are not called through bun:ffi. The descriptor is
// close-on-exec, so no child process keeps the lock after the companion
// dies: Bun's openat adds O_CLOEXEC on every POSIX target, macOS included
// (src/sys/lib.rs at Bun 1.4.4, 38afee6c8), and a probe on Linux read
// FD_CLOEXEC set and no inherited descriptor in a child.
function posixLock(library: string): OsLock {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- bun:ffi only where it runs
  const { dlopen, FFIType } = require("bun:ffi") as typeof import("bun:ffi");
  const { flock } = dlopen(library, {
    flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  }).symbols;
  const LOCK_EX = 2;
  const LOCK_NB = 4;
  return (path) => {
    let fd: number;
    try {
      fd = openSync(path, "a");
    } catch {
      return undefined;
    }
    if (flock(fd, LOCK_EX | LOCK_NB) === 0) return () => closeSync(fd);
    closeSync(fd);
    return undefined;
  };
}

// LockFileEx on Windows, on a handle that shares read, write and delete, so a
// virus scanner that opens the file does not read as a running companion.
function windowsLock(): OsLock {
  const { dlopen, FFIType, ptr } =
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- bun:ffi only where it runs
    require("bun:ffi") as typeof import("bun:ffi");
  const kernel32 = dlopen("kernel32.dll", {
    CreateFileW: {
      args: [
        FFIType.ptr,
        FFIType.u32,
        FFIType.u32,
        FFIType.ptr,
        FFIType.u32,
        FFIType.u32,
        FFIType.ptr,
      ],
      returns: FFIType.i64,
    },
    LockFileEx: {
      args: [
        FFIType.i64,
        FFIType.u32,
        FFIType.u32,
        FFIType.u32,
        FFIType.u32,
        FFIType.ptr,
      ],
      returns: FFIType.i32,
    },
    CloseHandle: { args: [FFIType.i64], returns: FFIType.i32 },
  }).symbols;
  const GENERIC_READ_WRITE = 0x80000000 | 0x40000000;
  const SHARE_ALL = 0x1 | 0x2 | 0x4;
  const OPEN_ALWAYS = 4;
  const FILE_ATTRIBUTE_NORMAL = 0x80;
  const LOCKFILE_FAIL_IMMEDIATELY = 0x1;
  const LOCKFILE_EXCLUSIVE_LOCK = 0x2;
  const INVALID_HANDLE_VALUE = -1n;
  return (path) => {
    // UTF-16LE with a NUL end: a user name in LOCALAPPDATA may be non-ASCII.
    const wide = Buffer.from(`${path}\0`, "utf16le");
    // No security attributes: the handle is not inherited by a child.
    const handle = BigInt(
      kernel32.CreateFileW(
        ptr(wide),
        GENERIC_READ_WRITE,
        SHARE_ALL,
        null,
        OPEN_ALWAYS,
        FILE_ATTRIBUTE_NORMAL,
        null,
      ),
    );
    if (handle === INVALID_HANDLE_VALUE) return undefined;
    // A zeroed OVERLAPPED (offset 0), alive as long as the lock.
    const overlapped = new Uint8Array(32);
    const locked = kernel32.LockFileEx(
      handle,
      LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY,
      0,
      1,
      0,
      ptr(overlapped),
    );
    if (locked !== 0) {
      return () => {
        void overlapped;
        kernel32.CloseHandle(handle);
      };
    }
    kernel32.CloseHandle(handle);
    return undefined;
  };
}

// Loaded once per process. Null: no OS lock here, and the lock falls back to
// LOCK_FILE alone, as before the OS lock (a wrong library path or symbol must
// not stop every start).
let osLock: OsLock | null | undefined;
function loadOsLock(log: (line: string) => void): OsLock | null {
  if (osLock !== undefined) return osLock;
  try {
    if (process.platform === "win32") osLock = windowsLock();
    else if (process.platform === "darwin")
      osLock = posixLock("/usr/lib/libSystem.B.dylib");
    else if (process.platform === "linux") osLock = posixLock("libc.so.6");
    else throw new Error(`no OS file lock on ${process.platform}`);
  } catch (error) {
    log(
      `Could not load the OS file lock, so only ${LOCK_FILE} is checked: ${(error as Error).message}`,
    );
    osLock = null;
  }
  return osLock;
}

// The releases of the OS locks this process holds, by OS_LOCK_FILE path.
const held = new Map<string, () => void>();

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
  options: {
    waitMs?: number;
    staleMs?: number;
    busyMs?: number;
    now?: () => number;
    log?: (line: string) => void;
  } = {},
): Promise<boolean> {
  const waitMs = options.waitMs ?? HANDOVER_WAIT_MS;
  const staleMs = options.staleMs ?? HANDOVER_STALE_MS;
  const busyMs = options.busyMs ?? LOCK_BUSY_MS;
  const now = options.now ?? Date.now;
  const log = options.log ?? ((line: string) => console.error(line));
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
  // A live companion other than this one named in LOCK_FILE.
  const named = () => {
    const pid = readPid(lockPath);
    return pid !== undefined && pid !== process.pid && alive(pid);
  };
  const osPath = join(dir, OS_LOCK_FILE);
  let tookOs = false;
  const lock = held.has(osPath) ? null : loadOsLock(log);
  if (lock) {
    const until = Date.now() + busyMs;
    for (;;) {
      const release = lock(osPath);
      if (release) {
        held.set(osPath, release);
        tookOs = true;
        break;
      }
      if (named()) return false;
      if (Date.now() >= until) {
        log(
          `${OS_LOCK_FILE} stayed locked for ${busyMs / 1000} s with no running companion in ${LOCK_FILE}.`,
        );
        return false;
      }
      await Bun.sleep(100);
    }
  }
  // An older companion locks with LOCK_FILE only, and holds no OS lock.
  if (named()) {
    if (tookOs) releaseOs(osPath);
    return false;
  }
  writeFileSync(lockPath, String(process.pid));
  try {
    removeOrEmpty(join(dir, STOPPED_FILE));
  } catch {
    // It names an earlier run, so it says nothing about this one.
  }
  return true;
}

function releaseOs(osPath: string): void {
  const release = held.get(osPath);
  held.delete(osPath);
  release?.();
}

// True when the last companion in `dir` ended with no stop on purpose: every
// such stop removes LOCK_FILE or names itself in STOPPED_FILE (releaseLock),
// so LOCK_FILE names a pid that does not run, STOPPED_FILE does not name it,
// and no fresh hand-over names that pid (an update keeps LOCK_FILE for its
// successor). A STOPPED_FILE that cannot be read counts as a stop: the
// scheduled task asks again in some minutes.
export function endedWithoutStop(
  dir: string,
  options: { staleMs?: number; now?: () => number } = {},
): boolean {
  const staleMs = options.staleMs ?? HANDOVER_STALE_MS;
  const now = options.now ?? Date.now;
  const holder = readPid(join(dir, LOCK_FILE));
  if (holder === undefined || alive(holder)) return false;
  const stopped = pidIn(join(dir, STOPPED_FILE));
  if (stopped === holder || stopped === "unreadable") return false;
  const handoverPath = join(dir, HANDOVER_FILE);
  try {
    if (
      now() - statSync(handoverPath).mtimeMs <= staleMs &&
      readPid(handoverPath) === holder
    )
      return false;
  } catch {
    // no hand-over
  }
  return true;
}

// Frees the lock in `dir`; a file that resists stops nothing. LOCK_FILE goes
// first, and only when it does not name another process: freed first, the OS
// lock could pass to a new companion that writes its pid before this removal
// deletes it. A LOCK_FILE that stays would read as a run that ended with no
// stop, so STOPPED_FILE then names this process.
export function releaseLock(
  dir: string,
  log: (line: string) => void = (line) => console.error(line),
): void {
  const lockPath = join(dir, LOCK_FILE);
  const pid = pidIn(lockPath);
  let failed: unknown;
  if (pid === process.pid || pid === "unreadable") {
    try {
      removeOrEmpty(lockPath);
    } catch (error) {
      failed = error;
      try {
        writeFileSync(join(dir, STOPPED_FILE), String(process.pid));
      } catch (recordError) {
        failed = recordError;
      }
    }
  }
  try {
    releaseOs(join(dir, OS_LOCK_FILE));
  } catch (error) {
    failed ??= error;
  }
  if (failed) log(`Could not free ${LOCK_FILE}: ${(failed as Error).message}`);
}
