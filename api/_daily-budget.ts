// One spending ceiling per UTC day for all callers together, in memory, per
// server process: a restart starts the day's count at 0. A caller holds the
// most a call can cost before it makes the call, so calls that run at the same
// time cannot pass the ceiling together.

export type DailyBudget = {
  /**
   * Hold an amount of today's budget. Null when it does not fit. The returned
   * function replaces the hold with the real cost; only its first call counts,
   * and a cost that is not a number of 0 or more keeps the hold.
   */
  reserve(usd: number): ((actualUsd: number) => void) | null;
  /** Seconds until the next UTC day, when the count starts at 0 again. */
  secondsUntilReset(): number;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** The limit is read at each call. */
export function createDailyBudget(limit: { usdPerDay: number }): DailyBudget {
  let day = 0;
  // Settled costs plus the holds of the calls in flight.
  let spent = 0;

  function today(): number {
    const now = Math.floor(Date.now() / DAY_MS);
    if (now !== day) {
      day = now;
      spent = 0;
    }
    return day;
  }

  return {
    reserve(usd) {
      const heldOn = today();
      if (spent + usd > limit.usdPerDay) return null;
      spent += usd;
      let settled = false;
      return (actualUsd) => {
        if (settled) return;
        settled = true;
        if (!Number.isFinite(actualUsd) || actualUsd < 0) return;
        // The cost belongs to the day the call started.
        if (today() === heldOn) spent += actualUsd - usd;
      };
    },
    secondsUntilReset: () => Math.ceil((DAY_MS - (Date.now() % DAY_MS)) / 1000),
  };
}
