// What agents do on this computer: who uses which app now (for the tray),
// and the activity log file (the member's record of every action).
import { appendFileSync, renameSync, statSync } from "node:fs";

// An agent counts as using an app for this long after its last action.
export const ACTIVE_MS = 120_000;

export interface Activity {
  // An allowed action of this agent in this app (CoreDeps.used).
  used(agent: { id: string; name: string }, app: string): void;
  // One entry per agent active in the last ACTIVE_MS, its last app.
  current(): { agent: string; app: string }[];
}

export function createActivity(now: () => number = Date.now): Activity {
  const last = new Map<string, { agent: string; app: string; at: number }>();
  return {
    used(agent, app) {
      // Deleted first, so the map keeps agents in the order they last acted.
      last.delete(agent.id);
      last.set(agent.id, { agent: agent.name, app, at: now() });
    },
    current() {
      const t = now();
      const active: { agent: string; app: string }[] = [];
      for (const [id, entry] of last) {
        if (t - entry.at > ACTIVE_MS) last.delete(id);
        else active.push({ agent: entry.agent, app: entry.app });
      }
      return active;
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
