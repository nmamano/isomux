// The poll loop: one per connected bot.
//
// Telegram's getUpdates is a long poll. Its offset is the first update to
// return, so the loop asks from the last update it consumed plus one: an
// offset at or below a consumed id gets that update back at once. It hands
// whatever arrives to the inbound path, and writes the next offset only once
// the hand-off returned, so a crash redelivers rather than loses (the seen
// ring suppresses the duplicate). A member has one offset file, whichever bot
// is connected, so a loop that is no longer theirs must not write it.
//
// The loop is one explicit state, not a set of flags:
//   idle    - created, not started
//   polling - a getUpdates request is open, its batch is handed over, or the
//             next request is scheduled
//   backoff - waiting a decided time before the next poll
//   dead    - ended by itself: the token was refused, or another process
//             polls this bot
//   stopped - the office stops: a batch in hand still writes its offset
//   retired - another loop took over, or the member disconnected the bot: a
//             batch in hand writes no offset
// The last three are final: no status, no timer and no poll after them.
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
  // A status change the office shows. connected: a poll answered. connecting:
  // the second failed poll in a row; a batch that could not be handed over is
  // no failed poll, since Telegram answered.
  onStatus?(state: "connected" | "connecting" | "dead", reason?: string): void;
  // A line for the log, never for a member.
  onError?(error: unknown): void;
}

export interface TelegramPollLoop {
  start(): void;
  // The office stops: the position of a batch in hand is still written.
  stop(): void;
  // Another loop took over, or the member disconnected the bot: this loop
  // writes no position, reports no status and polls no more.
  retire(): void;
  // Waits for the cycle in hand: its poll, and the hand-over of its batch.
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
  | { kind: "dead"; reason: string }
  | { kind: "stopped" }
  | { kind: "retired" };

export function createTelegramPollLoop(
  deps: TelegramPollDeps,
): TelegramPollLoop {
  const { clock } = deps;
  let state: PollState = { kind: "idle" };
  let controller: AbortController | null = null;
  let timer: unknown = null;
  let running: Promise<void> | null = null;
  // Failed polls in a row. A hand-over that fails is none: Telegram answered.
  let failedPolls = 0;

  // The state after an await: the loop may have ended since the cycle set it
  // to "polling".
  const phase = (): PollState["kind"] => state.kind;

  function fail(reason: string): void {
    state = { kind: "dead", reason };
    deps.onStatus?.("dead", reason);
  }

  function schedule(ms: number, failures: number): void {
    state = { kind: "backoff", until: clock.now() + ms, failures };
    timer = clock.setTimeout(() => {
      timer = null;
      running = cycle();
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
    if (state.kind !== "polling" && state.kind !== "backoff") return;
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
      if (phase() !== "polling") return;
      deps.onError?.(error);
      const failure = classify(error);
      if (failure.kind === "token_refused" || failure.kind === "conflict") {
        fail(failure.kind);
        return;
      }
      const next = failures + 1;
      failedPolls++;
      if (next === TELEGRAM_MAX_FAILURES) deps.onStatus?.("dead", "crash_loop");
      // One failed poll is common. A crash loop keeps its status.
      else if (failedPolls === 2 && next < TELEGRAM_MAX_FAILURES)
        deps.onStatus?.("connecting");
      const wait =
        failure.kind === "rate_limited" && failure.retryAfter
          ? Math.min(TELEGRAM_BACKOFF_MAX_MS, failure.retryAfter * 1_000)
          : backoffMs(next);
      schedule(wait, next);
      return;
    }
    if (phase() !== "polling") return;
    // Telegram answers again, also when the hand-over below fails.
    if (failedPolls >= 2 && failures < TELEGRAM_MAX_FAILURES)
      deps.onStatus?.("connected");
    failedPolls = 0;

    try {
      await deps.deliver(updates);
      if (updates.length > 0 && phase() !== "retired") {
        let next = offset;
        for (const update of updates)
          if (update.update_id >= next) next = update.update_id + 1;
        deps.writeOffset(next);
      }
    } catch (error) {
      // The hand-off failed (a store write). The offset must not move:
      // Telegram would never offer this update again, and the message would
      // be gone. An offset that cannot be written asks for the batch again,
      // and the seen ring drops the repeats.
      deps.onError?.(error);
      if (phase() !== "polling") return;
      const next = failures + 1;
      if (next === TELEGRAM_MAX_FAILURES) deps.onStatus?.("dead", "crash_loop");
      schedule(backoffMs(next), next);
      return;
    }

    if (phase() !== "polling") return;
    deps.onStatus?.("connected");
    state = { kind: "polling", failures: 0 };
    // A long poll that returned immediately (an empty answer) still yields to
    // the event loop, so a stop can be seen.
    timer = clock.setTimeout(() => {
      timer = null;
      running = cycle();
    }, 0);
  }

  function end(kind: "stopped" | "retired"): void {
    // A retired loop stays retired when the office stops.
    if (state.kind === "retired") return;
    state = { kind };
    if (timer !== null) {
      clock.clearTimeout(timer);
      timer = null;
    }
    controller?.abort();
    controller = null;
  }

  return {
    start() {
      if (state.kind !== "idle") return;
      state = { kind: "polling", failures: 0 };
      controller = new AbortController();
      running = cycle();
    },
    stop: () => end("stopped"),
    retire: () => end("retired"),
    async settled() {
      await running?.catch(() => {});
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
