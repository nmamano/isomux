// The companion's small state files (office.json, companion.pid) and the
// LaunchAgent plist.
import { rmSync, truncateSync } from "node:fs";

const TRIES = 5;
const WAIT_MS = 200;

// Removes the file; an absent one is no error. Something can hold it for a
// moment (a virus scanner on Windows), so it tries again. A file that still
// cannot be removed is emptied: these files, empty, read as absent. Throws
// when that fails too. Synchronous, as the end of the shutdown that uses it
// (shutdown.ts).
export function removeOrEmpty(path: string): void {
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    try {
      rmSync(path, { force: true });
      return;
    } catch {
      if (attempt < TRIES) Bun.sleepSync(WAIT_MS);
    }
  }
  try {
    truncateSync(path);
  } catch (error) {
    // Gone since the last try.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
