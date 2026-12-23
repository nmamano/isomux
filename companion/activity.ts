// What agents do on this computer: who uses which app now (for the tray),
// and the activity log file (the member's record of every action).
import { appendFileSync, renameSync, statSync } from "node:fs";

// An agent counts as using an app for this long after its last action.
export const ACTIVE_MS = 120_000;

export interface Activity {
  // An allowed action of this agent in this app (CoreDeps.used).
  used(agent: { id: string; name: string }, app: string): void;
  // The agent that used an app last, when that was in the last ACTIVE_MS:
  // one at a time has the computer (hold.ts).
  current(): { agent: string; app: string }[];
}

export function createActivity(now: () => number = Date.now): Activity {
  let last: { agent: string; app: string; at: number } | undefined;
  return {
    used(agent, app) {
      last = { agent: agent.name, app, at: now() };
    },
    current() {
      return last && now() - last.at <= ACTIVE_MS
        ? [{ agent: last.agent, app: last.app }]
        : [];
    },
  };
}

export const ACTIVITY_LOG_MAX_BYTES = 1_000_000;

// The older file of the log at path.
export const oldLogPath = (path: string) =>
  path.replace(/(\.log)?$/, ".old.log");

// Appends one line per call to path. When the file passes maxBytes it is
// renamed to <name>.old.log (replacing the older one) and a new file starts.
export function activityLog(
  path: string,
  maxBytes: number = ACTIVITY_LOG_MAX_BYTES,
): (line: string) => void {
  const old = oldLogPath(path);
  let size: number | undefined;
  return (line) => {
    try {
      if (size === undefined) {
        try {
          size = statSync(path).size;
        } catch {
          size = 0;
        }
      }
      if (size >= maxBytes) {
        renameSync(path, old);
        size = 0;
      }
      const text = line + "\n";
      appendFileSync(path, text);
      size += Buffer.byteLength(text);
    } catch {
      // The log is a record for the member; a write it cannot make does not
      // stop the companion.
      size = undefined;
    }
  };
}
