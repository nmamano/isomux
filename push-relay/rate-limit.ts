// A token bucket for each key, in memory. It holds one time for each key: when
// the bucket is full again. Each request moves that time later by one interval,
// and a request is refused while that would leave the bucket below empty.

export interface RateLimit {
  /** Counts one. 0 when it is allowed, else the whole seconds to wait. */
  take(key: string): number;
  /** How many keys it holds. A full bucket is as good as none. */
  size(): number;
}

/** At maxKeys, the least recently used key goes. */
export function createRateLimit(options: {
  burst: number;
  perMinute: number;
  maxKeys: number;
  now: () => number;
}): RateLimit {
  const interval = 60_000 / options.perMinute;
  const window = options.burst * interval;
  // In the order of last use.
  const fullAt = new Map<string, number>();

  function dropOld(now: number): void {
    for (const [key, at] of fullAt) {
      if (at > now && fullAt.size <= options.maxKeys) return;
      fullAt.delete(key);
    }
  }

  return {
    take(key) {
      const now = options.now();
      // A clock that went back must not lock a key out for longer.
      const at = Math.min(fullAt.get(key) ?? now, now + window);
      const next = Math.max(at, now) + interval;
      const wait = next - now - window;
      fullAt.delete(key);
      fullAt.set(key, wait > 0 ? at : next);
      dropOld(now);
      return wait > 0 ? Math.ceil(wait / 1000) : 0;
    },
    size: () => fullAt.size,
  };
}
