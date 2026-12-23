// What people who are not signed in may use of a public app's relay
// (app-public.ts). These come on top of the relays' own limits, so members
// always have places left. There is no limit per visitor: behind an
// undeclared proxy every visitor has the proxy's address.

import { errMessage } from "../shared/errors.ts";

export const STRANGER_HTTP_PER_APP = 32;
export const STRANGER_HTTP_TOTAL = 128;
export const STRANGER_WS_PER_APP = 16;
export const STRANGER_WS_TOTAL = 32;
export const STRANGER_REQUESTS_PER_SECOND = 200;
export const STRANGER_BODY_MAX_BYTES = 25 * 1024 * 1024;

export type StrangerPool = "http" | "ws";

export interface StrangerPlace {
  release(): void;
}

const LIMITS: Record<StrangerPool, { perApp: number; total: number }> = {
  http: { perApp: STRANGER_HTTP_PER_APP, total: STRANGER_HTTP_TOTAL },
  ws: { perApp: STRANGER_WS_PER_APP, total: STRANGER_WS_TOTAL },
};
// Places taken per app; an app with none has no entry.
const taken: Record<StrangerPool, Map<string, number>> = {
  http: new Map(),
  ws: new Map(),
};

function total(pool: StrangerPool): number {
  let sum = 0;
  for (const count of taken[pool].values()) sum += count;
  return sum;
}

// `key`: the app's registration. Null when the app's or the whole pool is
// full.
export function takeStrangerPlace(
  pool: StrangerPool,
  key: string,
): StrangerPlace | null {
  const apps = taken[pool];
  const forApp = apps.get(key) ?? 0;
  if (forApp >= LIMITS[pool].perApp || total(pool) >= LIMITS[pool].total)
    return null;
  apps.set(key, forApp + 1);
  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      const left = (apps.get(key) ?? 1) - 1;
      if (left <= 0) apps.delete(key);
      else apps.set(key, left);
    },
  };
}

const RATE_WINDOW_MS = 1_000;
// One window for all apps, so an app that is gone leaves nothing behind.
let windowStart = 0;
const requests = new Map<string, number>();

// Counts one new request of a stranger; false past the rate.
export function countStrangerRequest(key: string, now: number): boolean {
  if (now < windowStart || now - windowStart >= RATE_WINDOW_MS) {
    windowStart = now;
    requests.clear();
  }
  const count = requests.get(key) ?? 0;
  if (count >= STRANGER_REQUESTS_PER_SECOND) return false;
  requests.set(key, count + 1);
  return true;
}

const FAILURE_LINE_EVERY_MS = 60_000;
const FAILURE_LINE_MAX = 300;
// When each app's last line was written.
const failureLines = new Map<string, number>();

// A relay's failure in the office's log. A stranger can repeat one as often as
// the rate allows, and the system journal drops the office's own lines past
// its limit: so theirs is one short line, at most one a minute for each app.
export function logRelayFailure(
  who: { key: string; stranger: boolean },
  text: string,
  error?: unknown,
): void {
  if (!who.stranger) {
    if (error === undefined) console.error(text);
    else console.error(text, error);
    return;
  }
  const now = Date.now();
  for (const [key, at] of failureLines)
    if (now < at || now - at >= FAILURE_LINE_EVERY_MS) failureLines.delete(key);
  if (failureLines.has(who.key)) return;
  failureLines.set(who.key, now);
  const line = error === undefined ? text : `${text} ${errMessage(error)}`;
  console.error(line.replace(/\s+/g, " ").slice(0, FAILURE_LINE_MAX));
}

// The body of a stranger's request with its size held to `max`. `refused`:
// its Content-Length is already too large. `tooLarge` runs when a body with
// no honest length goes past `max`; the stream then errors.
export function limitedBody(
  req: Request,
  max: number,
  tooLarge: () => void,
): { refused: true } | { refused: false; body: ReadableStream | null } {
  if (Number(req.headers.get("content-length") ?? 0) > max)
    return { refused: true };
  if (req.body === null) return { refused: false, body: null };
  const reader = (req.body as ReadableStream<Uint8Array>).getReader();
  let size = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      size += value.byteLength;
      if (size > max) {
        tooLarge();
        reader.cancel("request body too large").catch(() => {});
        throw new Error("request body too large");
      }
      controller.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return { refused: false, body };
}

export function _testStrangersInFlight(pool: StrangerPool): {
  total: number;
  apps: number;
} {
  return { total: total(pool), apps: taken[pool].size };
}

export function _testResetStrangerLimits(): void {
  taken.http.clear();
  taken.ws.clear();
  requests.clear();
  windowStart = 0;
  failureLines.clear();
}
