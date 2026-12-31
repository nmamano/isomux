// The relay's log: fixed texts and a push service's error code. Never an
// address, a phone's token, an IP address or a service's own message.

export type Log = (line: string) => void;

const REPEAT_MS = 60_000;

/** The same line at most once a minute. */
export function createLog(deps: { now: () => number; write: Log }): Log {
  const written = new Map<string, number>();
  return (line) => {
    const now = deps.now();
    const last = written.get(line);
    if (last !== undefined && now >= last && now - last < REPEAT_MS) return;
    written.set(line, now);
    deps.write(line);
  };
}

/** A service's error code as it may stand in the log, else "unknown". */
export function errorCode(value: unknown): string {
  return typeof value === "string" && /^[A-Za-z_]{1,40}$/.test(value)
    ? value
    : "unknown";
}
