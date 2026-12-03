// The deferred work of POST /auth/email-link (task 3be8a01f part 3): one
// serialized in-process queue, so the lookup, the mint and the send run after
// the answer and the answer time does not depend on a match. Each job catches
// its own errors. The server stop drops pending jobs and ends the chain, so a
// job never runs against the next boot's state; the queue then takes jobs
// again (the next boot in the same process).

export const MAX_PENDING_JOBS = 500;

// A job gets stillCurrent: false once the server stopped after the job
// started, so it mints and sends nothing into the next boot's state.
type Job = (stillCurrent: () => boolean) => Promise<void>;

let pending: Job[] = [];
let running = false;
// Bumped by each stop: a drain of an older generation ends at its next step
// and touches nothing.
let generation = 0;
let hold: Promise<void> | null = null;
let idleWaiters: (() => void)[] = [];

function notifyIdle(): void {
  if (running || pending.length) return;
  const waiters = idleWaiters;
  idleWaiters = [];
  for (const w of waiters) w();
}

async function drain(gen: number): Promise<void> {
  try {
    while (gen === generation) {
      if (hold) {
        await hold;
        continue;
      }
      const job = pending.shift();
      if (!job) break;
      try {
        await job(() => gen === generation);
      } catch {
        // The address or the member stay out of the log: a stranger typed it.
        console.error("[mail] an email sign-in job failed");
      }
    }
  } finally {
    if (gen === generation) {
      running = false;
      notifyIdle();
    }
  }
}

// Adds a job; false (dropped) at MAX_PENDING_JOBS. The job starts after the
// current task, so a Response returned in the same turn goes first.
export function enqueueEmailSignIn(job: Job): boolean {
  if (pending.length >= MAX_PENDING_JOBS) return false;
  pending.push(job);
  if (!running) {
    running = true;
    const gen = generation;
    setTimeout(() => void drain(gen), 0);
  }
  return true;
}

// Drops the pending jobs and ends the chain (stopServer, harness stop). A job
// already running sees stillCurrent() turn false and stops before its mint or
// its send.
export function stopEmailSignInQueue(): void {
  generation++;
  pending = [];
  running = false;
  notifyIdle();
}

// Resolves when no job is pending or running.
export function _testEmailSignInIdle(): Promise<void> {
  if (!running && !pending.length) return Promise.resolve();
  return new Promise((resolve) => idleWaiters.push(resolve));
}

// Holds the queue: jobs wait until the returned release is called.
export function _testHoldEmailSignInQueue(): () => void {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  hold = held;
  return () => {
    if (hold === held) hold = null;
    release();
  };
}
