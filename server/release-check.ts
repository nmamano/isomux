// The gate in front of every release check: the hourly timer and the Refresh
// button on the Updates page share it (server/update-checker.ts).
//
// GitHub allows an address 60 anonymous calls an hour. A check normally costs
// 2 or 3 and at most MAX_CHECK_CALLS, and the hourly check needs its share, so
// manual checks may spend MANUAL_CALLS an hour. The last check's cost is
// counted before a manual check starts, so they stay at MANUAL_CALLS unless
// a check costs more than the one before it. Other programs on the machine
// share the 60, so GitHub can still refuse.

export type ReleaseFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type ReleaseCheckResult =
  | { ok: true; checkedAt: number }
  | { ok: false; code: "check_failed" }
  | { ok: false; code: "check_limit"; retryAt: number };

/** What the route gets: "check_off" is an office that runs no release checks. */
export type ReleaseCheckNow =
  ReleaseCheckResult | { ok: false; code: "check_off" };

const HOUR = 60 * 60 * 1000;
const MANUAL_CALLS = 30;
// The untagged image: releases/latest, 20 list pages, 2 compares.
const MAX_CHECK_CALLS = 23;
// GitHub lets a cache serve releases/latest for 60 s, so a sooner check can
// get the same copy.
const FRESH_MS = 60 * 1000;

// When GitHub's own limit resets, epoch ms; null when the response is not a
// used-up limit.
function limitReset(res: Response): number | null {
  if (res.status !== 403 && res.status !== 429) return null;
  if (res.headers.get("x-ratelimit-remaining") !== "0") return null;
  const reset = Number(res.headers.get("x-ratelimit-reset"));
  return Number.isFinite(reset) && reset > 0 ? reset * 1000 : null;
}

export class ReleaseChecks<T> {
  private readonly fetchImpl: ReleaseFetch;
  private readonly now: () => number;
  // One check at a time: a call during a check joins it.
  private running: Promise<ReleaseCheckResult> | null = null;
  private last: { checkedAt: number; calls: number } | null = null;
  // Start times of the GitHub calls that manual checks made, oldest first.
  private manualCalls: number[] = [];

  constructor(
    // One check: every GitHub call goes through `fetchImpl`. Null: the check
    // did not finish, and the previous status stays.
    private readonly run: (fetchImpl: ReleaseFetch) => Promise<T | null>,
    // Called once per completed check.
    private readonly publish: (next: T, checkedAt: number) => void,
    opts: { fetchImpl?: ReleaseFetch; now?: () => number } = {},
  ) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  scheduled(): Promise<ReleaseCheckResult> {
    return this.running ?? this.start(false);
  }

  async manual(): Promise<ReleaseCheckResult> {
    if (this.running) return this.running;
    const now = this.now();
    if (this.last && now - this.last.checkedAt < FRESH_MS) {
      return { ok: true, checkedAt: this.last.checkedAt };
    }
    this.manualCalls = this.manualCalls.filter((at) => now - at < HOUR);
    const cost = Math.min(this.last?.calls ?? MAX_CHECK_CALLS, MAX_CHECK_CALLS);
    const over = this.manualCalls.length + cost - MANUAL_CALLS;
    if (over > 0) {
      return {
        ok: false,
        code: "check_limit",
        retryAt: this.manualCalls[over - 1] + HOUR,
      };
    }
    return this.start(true);
  }

  private start(manual: boolean): Promise<ReleaseCheckResult> {
    const running = this.check(manual).finally(() => {
      this.running = null;
    });
    this.running = running;
    return running;
  }

  // Never rejects: the timer does not wait for the result.
  private async check(manual: boolean): Promise<ReleaseCheckResult> {
    let calls = 0;
    let retryAt: number | null = null;
    try {
      const next = await this.run(async (input, init) => {
        calls++;
        if (manual) this.manualCalls.push(this.now());
        const res = await this.fetchImpl(input, init);
        retryAt = limitReset(res) ?? retryAt;
        return res;
      });
      if (next !== null) {
        const checkedAt = this.now();
        this.publish(next, checkedAt);
        this.last = { checkedAt, calls };
        return { ok: true, checkedAt };
      }
    } catch (err) {
      console.error("[release-check] the check failed:", err);
    }
    return retryAt === null
      ? { ok: false, code: "check_failed" }
      : { ok: false, code: "check_limit", retryAt };
  }
}
