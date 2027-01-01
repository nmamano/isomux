// Wake after a server restart (task 96976e2e): the pure parts.
//
// While the office runs, agent-manager records in ~/.isomux/turns-in-flight.json
// each agent with a turn in flight: written at the turn's start, removed a
// short delay after it ends, never while the server stops. At boot each
// recorded agent gets one self-sent message to continue, a few at a time. The
// record of a turn that such a wake started carries `restartWake`, and the
// next boot does not wake it again, so a turn that crashes the server cannot
// make a restart loop. After a clean stop (stop-mark.ts) it does: the boot
// then forgets the wakes of the runs before (forgetWoken). The state machine
// lives in handoff-and-wake.ts; this module holds the timing, the words and
// the boot plan.
//
// An agent with no turn in flight, whose background work the server's end
// ended, gets a wake too (task 222b47f7), after those of the cut turns and at
// the same pace. Its record is in agents.json, beside the list of that work
// (PersistedAgent.backgroundWakeOwed).
//
// The member reads one line for a restart (task 51c187f4): the queue's
// "restarted during the turn" line, or for a background wake the line that
// names the ended work. The backend deaths the stop causes write
// no chat line (stop-holds.ts), and the wake's own
// restart sentence and interruption marker are left out; the agent still gets
// the whole notice.
//
// The record also tells each agent's next wake whether to warn of commands that
// may have run in part (task f02ae966): for any entry, also one that gets no
// wake, and for all agents when the record is not complete. The boot moves that
// to agents.json (ManagedAgent.cutWork) before it writes the record again.

/** One agent's entry in turns-in-flight.json. */
export interface TurnInFlightRecord {
  since: number;
  restartWake?: true;
}

/** The agent-facing message. The flush sends it as it is, with no prefix. */
export const RESTART_WAKE_TEXT =
  "[Isomux: the server restarted during your turn. Continue where you stopped.]";

/** The same for a wake whose agent had only background work. The wake notice
 * before it names the work. */
export const RESTART_BACKGROUND_WAKE_TEXT =
  "[Isomux: the server restart ended your background work. Start it again if you still need it.]";

// Wakes go out this many at a time.
export const RESTART_WAKE_BATCH = 3;
// The first batch waits this long after boot, so agent restore is done.
export const RESTART_WAKE_BOOT_DELAY_MS = 10_000;
// The wait between two batches.
export const RESTART_WAKE_INTERVAL_MS = 20_000;
// A turn's record is removed this long after the turn ends (afterStopShows),
// so a turn end that the server's own stop causes (every backend dies at
// once) is not mistaken for a real one before the stop signal is seen.
export const RESTART_WAKE_CLEAR_DELAY_MS = 1_000;
// A due wake, or a due resume after a usage limit (limit-resume.ts), that
// must wait (a member's picker is open, a conversation change runs) stays
// owed and is tried again after this long.
export const CONTINUE_RETRY_MS = 5_000;

// After a crash, no background wake when a restart wake started a turn of the
// agent less than this long before the boot. The woken agent can start the
// work again that took the server down, after its turn's own mark is gone. Too
// long costs one idle agent that waits for its next message; too short is a
// crash loop with nobody there, and a build can run for a long time before it
// does harm.
export const RESTART_WAKE_AGAIN_MS = 60 * 60_000;

let clearDelayMs = RESTART_WAKE_CLEAR_DELAY_MS;

// Tests on the real clock shorten the wait; null restores the default.
export function setClearDelayForTests(ms: number | null): void {
  clearDelayMs = ms ?? RESTART_WAKE_CLEAR_DELAY_MS;
}

/**
 * Runs `fn` once a server stop that ended a backend must have shown. `fn`
 * asks serverStopping() itself. Returns the cancel, which holds until `fn`
 * runs.
 *
 * The clock wait alone does not show it. The backends' deaths can keep the
 * event loop busy past the wait while the stop signal waits for its handler,
 * and the loop then runs the due timers first. So `fn` runs two loop turns
 * after the timer. Bun promises no such order. Measured in Bun 1.5.0 over 100
 * stops of a busy loop: the timer ran before the signal's handler in 77, the
 * first setImmediate after it in none. The second turn is spare.
 * server-stop.test.ts pins the order in a real process.
 */
export function afterStopShows(
  clock: {
    setTimeout(fn: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  },
  fn: () => void,
): () => void {
  let cancelTurns: (() => void) | undefined;
  const timer = clock.setTimeout(() => {
    cancelTurns = afterStopTurns(fn);
  }, clearDelayMs);
  return () => {
    clock.clearTimeout(timer);
    cancelTurns?.();
  };
}

/**
 * The two loop turns of afterStopShows alone, for a caller that waited for
 * something else (a file check) after it: the stop signal can be waiting for
 * its handler again. Returns the cancel.
 */
export function afterStopTurns(fn: () => void): () => void {
  let turn = setImmediate(() => {
    turn = setImmediate(fn);
  });
  return () => clearImmediate(turn);
}

/**
 * The records with no mark of a wake, for a boot after a clean stop. A
 * malformed one stays as it is.
 */
export function forgetWoken(
  records: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(records).map(([agentId, raw]) => {
      if (typeof raw !== "object" || raw === null || !("restartWake" in raw))
        return [agentId, raw];
      const { restartWake: _, ...record } = raw;
      return [agentId, record];
    }),
  );
}

export type RestartWakeDropReason =
  "malformed" | "agent gone" | "already woken" | "no conversation";

export interface RestartWakePlan {
  /** Agents to wake, oldest `since` first. */
  wake: string[];
  /** Entries that get no wake. */
  drop: { agentId: string; reason: RestartWakeDropReason }[];
}

/** The boot plan for the entries read from turns-in-flight.json. */
export function planRestartWakes(
  records: Record<string, unknown>,
  opts: {
    exists: (agentId: string) => boolean;
    resumable: (agentId: string) => boolean;
  },
): RestartWakePlan {
  const wake: { agentId: string; since: number }[] = [];
  const drop: RestartWakePlan["drop"] = [];
  for (const [agentId, raw] of Object.entries(records)) {
    const since = (raw as { since?: unknown } | null)?.since;
    if (
      typeof raw !== "object" ||
      typeof since !== "number" ||
      !Number.isFinite(since)
    )
      drop.push({ agentId, reason: "malformed" });
    else if (!opts.exists(agentId))
      drop.push({ agentId, reason: "agent gone" });
    else if ((raw as TurnInFlightRecord).restartWake === true)
      drop.push({ agentId, reason: "already woken" });
    else if (!opts.resumable(agentId))
      drop.push({ agentId, reason: "no conversation" });
    else wake.push({ agentId, since });
  }
  wake.sort((a, b) => a.since - b.since);
  return { wake: wake.map((w) => w.agentId), drop };
}

/** An agent whose background work the server's end ended. */
export interface BackgroundWakeCandidate {
  agentId: string;
  /** When its oldest ended work started. */
  since: number;
  /** ManagedAgent.restartWokenAt of the run before. */
  wokenAt?: number;
  /** Why it gets no wake now, else null. */
  heldBy: "no conversation" | "limit resume" | "failed" | "signed out" | null;
}

export interface BackgroundWakePlan {
  /** Agents to wake, oldest `since` first. */
  wake: string[];
  drop: {
    agentId: string;
    reason:
      | NonNullable<BackgroundWakeCandidate["heldBy"]>
      | "turn in flight"
      | "woken lately";
  }[];
}

/**
 * The boot plan for the background wakes. `inFlight`: the agents with a valid
 * entry in turns-in-flight.json. That entry decides alone, so an agent gets
 * one wake, and none when a wake's own turn was cut.
 */
export function planBackgroundWakes(
  candidates: readonly BackgroundWakeCandidate[],
  opts: { inFlight: ReadonlySet<string>; now: number },
): BackgroundWakePlan {
  const wake: BackgroundWakeCandidate[] = [];
  const drop: BackgroundWakePlan["drop"] = [];
  for (const c of candidates) {
    const { agentId } = c;
    if (opts.inFlight.has(agentId))
      drop.push({ agentId, reason: "turn in flight" });
    else if (c.heldBy) drop.push({ agentId, reason: c.heldBy });
    else if (
      c.wokenAt !== undefined &&
      opts.now - c.wokenAt < RESTART_WAKE_AGAIN_MS
    )
      drop.push({ agentId, reason: "woken lately" });
    else wake.push(c);
  }
  wake.sort((a, b) => a.since - b.since);
  return { wake: wake.map((c) => c.agentId), drop };
}

/** How long after boot the wake at position `index` of the plan goes out. */
export function restartWakeDelayMs(index: number): number {
  return (
    RESTART_WAKE_BOOT_DELAY_MS +
    Math.floor(index / RESTART_WAKE_BATCH) * RESTART_WAKE_INTERVAL_MS
  );
}
