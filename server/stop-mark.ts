// Whether the server's last run ended by a stop signal (task 60278d44): an
// update, a restart by a person or an agent, Ctrl-C. After a crash, a kill or
// a power loss a woken agent may be what took the server down, so the guards
// of restart-wake.ts count. After a clean stop they do not.
//
// <state root>/clean-stop.json is false while the server runs. The stop hook
// sets it, and the boot that reads the wake records takes it back. A boot that
// ends before that read leaves it: the records are still those of the run it
// speaks of. So do the boots of a locked office and of a move.
//
// Nobody has to stand behind a stop signal: a woken agent can restart the
// office itself, or its build makes systemd stop the unit (OOMPolicy=stop).
// So only CLEAN_STOPS_MAX clean stops count within RESTART_WAKE_AGAIN_MS, and
// such a loop ends. The next one is taken as a crash.

import { existsSync, readFileSync, rmSync } from "fs";
import { join } from "path";
import { errMessage } from "../shared/errors.ts";
import { atomicWriteFileSync, ISOMUX_DIR } from "./persistence/base.ts";
import { RESTART_WAKE_AGAIN_MS } from "./restart-wake.ts";
import { runAtServerStop } from "./server-stop.ts";

/** This many clean stops count within RESTART_WAKE_AGAIN_MS. */
export const CLEAN_STOPS_MAX = 3;

/** On disk: <state root>/clean-stop.json. */
export interface StopMarkRecord {
  /** The last run ended by a stop signal, and no boot has read it yet. */
  clean: boolean;
  /** When a boot counted a clean stop, epoch ms. */
  stops: number[];
}

export interface StopMark {
  /** The boot's one read: whether the last run's end counts as a clean stop.
   *  Arms write(). */
  take: (now: number) => boolean;
  /** The stop hook. Writes before it returns, since a second signal ends the
   *  process at once. Nothing until take() ran. */
  write: () => void;
}

/** What a boot at `now` makes of the file's parsed content. */
export function readStopMark(
  raw: unknown,
  now: number,
): { counts: boolean; next: StopMarkRecord } {
  const { clean, stops } = (raw ?? {}) as { clean?: unknown; stops?: unknown };
  // The distance, so that a clock that went back does not free the limit.
  const listed = Array.isArray(stops);
  const recent = (listed ? stops : []).filter(
    (at): at is number =>
      Number.isFinite(at) && Math.abs(now - at) < RESTART_WAKE_AGAIN_MS,
  );
  const counts = clean === true && listed && recent.length < CLEAN_STOPS_MAX;
  return {
    counts,
    next: { clean: false, stops: counts ? [...recent, now] : recent },
  };
}

export function createStopMark(file: string): StopMark {
  // Null until take() ran.
  let stops: number[] | null = null;
  const save = (record: StopMarkRecord) =>
    atomicWriteFileSync(file, JSON.stringify(record));
  return {
    take(now) {
      let raw: unknown;
      try {
        if (existsSync(file)) raw = JSON.parse(readFileSync(file, "utf-8"));
      } catch (err) {
        console.error("[stop-mark] could not read it:", errMessage(err));
        raw = {};
      }
      const { counts, next } = readStopMark(raw, now);
      stops = next.stops;
      if (raw === undefined) return false;
      try {
        save(next);
      } catch (err) {
        console.error("[stop-mark] could not clear it:", errMessage(err));
        // Left as it is, it would vouch for a later crash too. A full disk
        // still lets it be removed.
        try {
          rmSync(file, { force: true });
        } catch {
          // Told above.
        }
        return false;
      }
      return counts;
    },
    write() {
      if (stops) save({ clean: true, stops });
    },
  };
}

export const officeStopMark = createStopMark(
  join(ISOMUX_DIR, "clean-stop.json"),
);
runAtServerStop(async () => officeStopMark.write());
