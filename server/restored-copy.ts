// A restored backup copy (task 1c450da4). Each backup copy holds
// <state root>/RESTORED-FROM-BACKUP (server/backup.ts); the live state root
// never does. A restore puts the copy in place with the marker, and the first
// boot of the restored root ends every sign-in, as a lockdown does: it moves
// the credential files aside (lockdown.ts quarantineCredentials) into
// <state root>/restored-<time>/, and then moves the marker there too. The
// marker's move is the commit: a boot that stops before it does the step
// again, and the files already moved stay moved.
//
// Imports nothing heavy and reads no module-level state, as lockdown.ts.

import { lstatSync, readFileSync, renameSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { newQuarantineDir, quarantineCredentials } from "./lockdown.ts";

/** The marker's file name, at the top of a copy's state root. */
export const RESTORED_MARKER_FILE = "RESTORED-FROM-BACKUP";
/** The prefix of the directory the first boot of a restored copy moves the
 *  credential files and the marker into. */
export const RESTORED_DIR_PREFIX = "restored-";

/** The JSON body of the marker of the copy `copyId`. */
export function restoredMarkerBody(input: {
  copyId: string;
  startedAt: number;
}): string {
  return `${JSON.stringify({ copyId: input.copyId, startedAt: input.startedAt })}\n`;
}

const COPY_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// The copy id the marker names. A person can write the marker, so only a
// UUID goes on: anything else (junk, an empty file, a link) is null.
function readCopyId(path: string): string | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!raw || typeof raw !== "object") return null;
    const id = (raw as Record<string, unknown>).copyId;
    return typeof id === "string" && COPY_ID.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** At boot, before the lock gate: when anything is at
 *  <stateRoot>/RESTORED-FROM-BACKUP, moves the credential files and then the
 *  marker into a new restored-<time>/ and returns it, with the copy id when
 *  the marker names one. No marker: null. A move that fails throws, and the
 *  marker stays: the next boot does the step again. */
export function endSignInsOfRestoredCopy(
  stateRoot: string,
  now: Date,
): { dir: string; moved: string[]; copyId: string | null } | null {
  const marker = join(stateRoot, RESTORED_MARKER_FILE);
  // lstat: anything at the name counts, a dangling link too.
  if (!lstatSync(marker, { throwIfNoEntry: false })) return null;
  const copyId = readCopyId(marker);
  const quarantined = quarantineCredentials(
    stateRoot,
    now,
    RESTORED_DIR_PREFIX,
  );
  const made = quarantined.dir === null;
  const dir =
    quarantined.dir ?? newQuarantineDir(stateRoot, now, RESTORED_DIR_PREFIX);
  try {
    renameSync(marker, join(dir, RESTORED_MARKER_FILE));
  } catch (err) {
    // An empty dir of this boot would stay at each boot that fails here.
    if (made)
      try {
        rmdirSync(dir);
      } catch {
        // The rename's error is the one to report.
      }
    throw err;
  }
  return { dir, moved: quarantined.moved, copyId };
}
