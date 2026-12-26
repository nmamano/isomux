// Collects what happens in a call and sends it to the server log (task
// cfa90da8), with no words of anyone (CALL_EVENTS). No failure in here reaches
// the member or the call.

import {
  MAX_CALL_REPORT_EVENTS,
  MAX_CALL_REPORT_SECONDS,
  type CallEvent,
  type CallReportEvent,
} from "../../shared/voice.ts";

export const REPORT_EVERY_MS = 5_000;
// After the end a failed post is tried again this often: a call often ends
// because the connection is gone for a moment.
const TRIES_AFTER_END = 6;

export interface CallReporterDeps {
  now(): number;
  // At most MAX_CALL_REPORT_EVENTS. last: the call is over, and the page can be
  // going away.
  post(events: CallReportEvent[], last: boolean): Promise<void>;
}

export interface CallReporter {
  note(event: CallEvent): void;
  tick(): void;
  // The call is over: what is left goes now.
  close(): void;
}

export function callReporter(deps: CallReporterDeps): CallReporter {
  const startedAt = deps.now();
  let waiting: CallReportEvent[] = [];
  let postedAt = startedAt;
  let state: "idle" | "posting" | "closed" = "idle";

  // True when the server took them, or never will.
  async function post(events: CallReportEvent[], last: boolean) {
    try {
      await deps.post(events, last);
      return true;
    } catch {
      return false;
    }
  }

  async function postLast(events: CallReportEvent[], tries = TRIES_AFTER_END) {
    if ((await post(events, true)) || tries === 0) return;
    setTimeout(() => void postLast(events, tries - 1), REPORT_EVERY_MS);
  }

  return {
    note(event) {
      if (state === "closed") return;
      const seconds = Math.round((deps.now() - startedAt) / 100) / 10;
      waiting.push({
        ...event,
        at: Math.min(seconds, MAX_CALL_REPORT_SECONDS),
      });
    },
    tick() {
      const now = deps.now();
      if (
        state !== "idle" ||
        waiting.length === 0 ||
        now - postedAt < REPORT_EVERY_MS
      )
        return;
      postedAt = now;
      state = "posting";
      const events = waiting.splice(0, MAX_CALL_REPORT_EVENTS);
      void post(events, false).then((taken) => {
        if (state === "closed") {
          if (!taken) void postLast(events);
          return;
        }
        state = "idle";
        if (!taken) waiting = [...events, ...waiting];
      });
    },
    close() {
      if (state === "closed") return;
      state = "closed";
      while (waiting.length > 0)
        void postLast(waiting.splice(0, MAX_CALL_REPORT_EVENTS));
    },
  };
}
