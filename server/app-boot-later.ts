// The app work that a boot left, after the port is open (office-apps.ts
// finishAppBoot). The boot gives its app passes one limit
// (app-call-limit.ts); when it cuts them, the same passes run again here.
//
// A pass is synchronous, so it runs only after an async question had an answer,
// and under a limit of its own. The first one waits a few seconds: GET /readyz
// must be able to answer an updater first.

import { errMessage } from "../shared/errors.ts";

export interface LaterAppPassDeps {
  // Does the host of the office's apps answer? Async, and it ends by itself.
  answers(): Promise<boolean>;
  // It does: the office calls are open again.
  open(): void;
  // One pass. `cut`: work is left. `progress`: it finished some of its work.
  pass(): { cut: boolean; progress: boolean };
  // Runs `run` once after `ms`. The answer cancels it.
  after(ms: number, run: () => void): () => void;
  log(line: string): void;
}

export interface LaterAppPassTiming {
  // From the start of the listener to the first question.
  firstMs: number;
  // Between two questions with no answer, and between two passes that got on.
  askMs: number;
  // After a pass that was cut with no progress: one wait each, the last one
  // again and again.
  stuckMs: readonly number[];
}

export const LATER_APP_PASS_TIMING: LaterAppPassTiming = {
  firstMs: 5_000,
  askMs: 10_000,
  stuckMs: [30_000, 60_000, 5 * 60_000],
};

// Asks and passes until a pass is not cut. The answer ends it.
export function startLaterAppPass(
  deps: LaterAppPassDeps,
  timing: LaterAppPassTiming = LATER_APP_PASS_TIMING,
): () => void {
  let ended = false;
  let stuck = 0;
  let cancel = () => {};
  const wait = (ms: number) => {
    cancel = deps.after(ms, () => void ask());
  };
  // The wait before the next question, or null when nothing is left.
  const pass = (): number | null => {
    let result = { cut: true, progress: false };
    try {
      result = deps.pass();
    } catch (err) {
      deps.log(`[apps] the later pass failed: ${errMessage(err)}`);
    }
    if (!result.cut) return null;
    if (result.progress) {
      stuck = 0;
      return timing.askMs;
    }
    const ms = timing.stuckMs[Math.min(stuck++, timing.stuckMs.length - 1)];
    deps.log(
      `[apps] the later pass finished no work; the next one is in ${ms / 1000} s`,
    );
    return ms;
  };
  async function ask(): Promise<void> {
    let answers = false;
    try {
      answers = await deps.answers();
    } catch {
      // No answer.
    }
    if (ended) return;
    if (answers) deps.open();
    const ms = answers ? pass() : timing.askMs;
    if (ms !== null && !ended) wait(ms);
  }
  wait(timing.firstMs);
  return () => {
    ended = true;
    cancel();
  };
}
