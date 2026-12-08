// The poll loop: one per connected bot.
//
// Telegram's getUpdates is a long poll. Its offset is the first update to
// return, so the loop asks from the last update it consumed plus one: an
// offset at or below a consumed id gets that update back at once. It hands
// whatever arrives to the inbound path, and writes the next offset only once
// the hand-off returned, so a crash redelivers rather than loses (the seen
// ring suppresses the duplicate).
//
// The loop is one explicit state, not a set of flags:
//   idle    - created, not started, or stopped
//   polling - a getUpdates request is open, or the next one is scheduled
//   backoff - waiting a decided time before the next poll
//   dead    - stopped for good: the token was refused, or another process
//             polls this bot
//
// A 409 is not retried left and right on purpose: two pollers split one
// update stream, so retrying steals other updates instead of recovering.

import type { TelegramApiError } from "./api.ts";
import type { TelegramUpdate } from "./api.ts";

export interface TelegramClock {
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface TelegramPollDeps {
  clock: TelegramClock;
  // Fetches one batch: the API long poll, which itself waits `seconds`.
  poll(
    offset: number,
    seconds: number,
    signal: AbortSignal,
  ): Promise<TelegramUpdate[]>;
  // Consumes a batch. Must complete before the offset moves.
  deliver(updates: readonly TelegramUpdate[]): void | Promise<void>;
  // The update id to ask from next: the last consumed one plus one.
  readOffset(): number;
  writeOffset(offset: number): void;
  // A status change the office shows; connected on the first successful poll.
  onStatus?(state: "connected" | "dead", reason?: string): void;
  // A line for the log, never for a member.
  onError?(error: unknown): void;
}

export interface TelegramPollLoop {
  start(): void;
  stop(): void;
  // The loop stopped by itself; wait for the pending poll to settle.
  settled(): Promise<void>;
}

export const TELEGRAM_POLL_SECONDS = 25;
export const TELEGRAM_BACKOFF_MIN_MS = 1_000;
export const TELEGRAM_BACKOFF_MAX_MS = 60_000;
// After fifteen failures in a row the status says crash_loop, and the loop
// keeps polling at the longest backoff: the bot comes back by itself when
// the network or Telegram does, as a Discord bot does.
export const TELEGRAM_MAX_FAILURES = 15;

type PollState =
  | { kind: "idle" }
  // failures counts consecutive failed cycles: the backoff grows with them,
  // and a long run reports crash_loop. Success resets it.
  | { kind: "polling"; failures: number }
  | { kind: "backoff"; until: number; failures: number }
  | { kind: "dead"; reason: string };

export function createTelegramPollLoop(
  deps: TelegramPollDeps,
): TelegramPollLoop {
  const { clock } = deps;
  let state: PollState = { kind: "idle" };
  let controller: AbortController | null = null;
  let timer: unknown = null;
  let running: Promise<void> | null = null;
  // stop() and fail() both end the loop; a completed await must see it even
  // when the state was narrowed to "polling" at the start of the cycle.
  let stopped = false;

  function fail(reason: string): void {
    if (state.kind === "dead") return;
    stopped = true;
    state = { kind: "dead", reason };
    deps.onStatus?.("dead", reason);
  }

  function schedule(ms: number, failures: number): void {
    state = { kind: "backoff", until: clock.now() + ms, failures };
    timer = clock.setTimeout(() => {
      timer = null;
      void cycle();
    }, ms);
  }

  function backoffMs(failures: number): number {
    const base = Math.min(
      TELEGRAM_BACKOFF_MAX_MS,
      TELEGRAM_BACKOFF_MIN_MS * 2 ** Math.min(failures, 6),
    );
    return base;
  }

  async function cycle(): Promise<void> {
    if (state.kind === "dead" || state.kind === "idle") return;
    if (!controller) controller = new AbortController();
    const failures = state.kind === "backoff" ? state.failures : 0;
    state = { kind: "polling", failures };
    const offset = deps.readOffset();
    let updates: TelegramUpdate[];
    try {
      updates = await deps.poll(
        offset,
        TELEGRAM_POLL_SECONDS,
        controller.signal,
      );
    } catch (error) {
      if (stopped) return;
      deps.onError?.(error);
      const failure = classify(error);
      if (failure.kind === "token_refused" || failure.kind === "conflict") {
        fail(failure.kind);
        return;
      }
      const next = failures + 1;
      if (next === TELEGRAM_MAX_FAILURES) deps.onStatus?.("dead", "crash_loop");
      const wait =
        failure.kind === "rate_limited" && failure.retryAfter
          ? Math.min(TELEGRAM_BACKOFF_MAX_MS, failure.retryAfter * 1_000)
          : backoffMs(next);
      schedule(wait, next);
      return;
    }
    if (stopped) return;

    try {
      await deps.deliver(updates);
    } catch (error) {
      // The hand-off failed (a store write). The offset must not move:
      // Telegram would never offer this update again, and the message would
      // be gone.
      deps.onError?.(error);
      const next = failures + 1;
      if (next === TELEGRAM_MAX_FAILURES) deps.onStatus?.("dead", "crash_loop");
      schedule(backoffMs(next), next);
      return;
    }

    if (updates.length > 0) {
      let next = offset;
      for (const update of updates)
        if (update.update_id >= next) next = update.update_id + 1;
      deps.writeOffset(next);
    }
    deps.onStatus?.("connected");
    if (stopped) return;
    state = { kind: "polling", failures: 0 };
    // A long poll that returned immediately (an empty answer) still yields to
    // the event loop, so a stop can be seen.
    timer = clock.setTimeout(() => {
      timer = null;
      void cycle();
    }, 0);
  }

  return {
    start() {
      if (state.kind !== "idle") return;
      state = { kind: "polling", failures: 0 };
      controller = new AbortController();
      running = cycle();
    },
    stop() {
      stopped = true;
      state = { kind: "idle" };
      if (timer !== null) {
        clock.clearTimeout(timer);
        timer = null;
      }
      controller?.abort();
      controller = null;
    },
    async settled() {
      if (running) await running.catch(() => {});
      running = null;
    },
  };
}

interface PollFailure {
  kind: "token_refused" | "conflict" | "rate_limited" | "retryable";
  retryAfter?: number;
}

// The API client already sorted a refusal into a kind; this maps it to what
// the loop does about it.
function classify(error: unknown): PollFailure {
  const kind = (error as TelegramApiError | undefined)?.kind;
  if (kind === "unauthorized") return { kind: "token_refused" };
  if (kind === "conflict") return { kind: "conflict" };
  if (kind === "rate_limited")
    return {
      kind: "rate_limited",
      retryAfter: (error as TelegramApiError).retryAfterSeconds,
    };
  return { kind: "retryable" };
}
