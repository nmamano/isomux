// One Codex process at a time may write a thread: Codex refuses thread/resume
// ("already has an active writer") while another process has the thread open.
// A closed App Server still holds its thread until the process has ended, so
// a resume waits here for that end.

// How long a resume waits at most. A closed App Server is killed well before
// this (CODEX_KILL_GRACE_MS), so only a process that no signal ends reaches
// it, and the resume is then asked anyway.
export const THREAD_FREE_WAIT_MS = 10_000;

let waitMs = THREAD_FREE_WAIT_MS;

// Tests shorten the wait; null restores the default.
export function setThreadFreeWaitMsForTests(ms: number | null): void {
  waitMs = ms ?? THREAD_FREE_WAIT_MS;
}

// Thread id to its holds. Each settles once it is out of the map.
const holds = new Map<string, Set<Promise<void>>>();

/** The process that just started or forked `threadId` holds it until it ends. */
export function holdThread(
  threadId: string,
  processEnded: Promise<void>,
): void {
  const held = holds.get(threadId) ?? new Set();
  holds.set(threadId, held);
  const release = () => {
    held.delete(hold);
    if (held.size === 0) holds.delete(threadId);
  };
  const hold: Promise<void> = processEnded.then(release, release);
  held.add(hold);
}

/**
 * Waits until no process of this office holds `threadId`, or the wait ran
 * out, and takes it for the caller's process in the same step: of two
 * waiters, one goes on and the other waits for it. With no `processEnded`
 * (a stand-in with no process) it waits and takes nothing. `stop` ends the
 * wait at once, and the caller then holds nothing. Never rejects.
 */
export async function takeThread(
  threadId: string,
  processEnded: Promise<void> | undefined,
  stop: Promise<void>,
): Promise<void> {
  let cut: "timed_out" | "stopped" | void = undefined;
  if (holds.has(threadId)) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const end = Promise.race([
      stop.then(() => "stopped" as const),
      new Promise<"timed_out">((resolve) => {
        timer = setTimeout(() => resolve("timed_out"), waitMs);
      }),
    ]);
    // Looks again after each end: another waiter can take the thread first.
    for (;;) {
      const held = holds.get(threadId);
      if (!held || cut) break;
      cut = await Promise.race([end, ...held]);
    }
    clearTimeout(timer);
  }
  if (cut !== "stopped" && processEnded) holdThread(threadId, processEnded);
}
