// A file or folder that is there and cannot be read: chmod takes the read
// bit, and keeps the write bit (and a folder's x bit), so appends, renames
// and reads of the files inside still work. Throws when the read works all
// the same (root ignores the mode bits): a test must not pass on that.
import { chmodSync, readFileSync, readdirSync, statSync } from "fs";

// Returns the undo, which may run twice.
export function makeUnreadable(path: string): () => void {
  const stat = statSync(path);
  const mode = stat.mode & 0o777;
  chmodSync(path, stat.isDirectory() ? 0o300 : 0o200);
  let failed = false;
  try {
    if (stat.isDirectory()) readdirSync(path);
    else readFileSync(path);
  } catch {
    failed = true;
  }
  const undo = () => chmodSync(path, mode);
  if (!failed) {
    undo();
    throw new Error(`${path} can still be read: run this test without root`);
  }
  return undo;
}

export function whileUnreadable<T>(path: string, step: () => T): T {
  const undo = makeUnreadable(path);
  try {
    return step();
  } finally {
    undo();
  }
}

// What a call did: its value, or that it threw.
export function outcome<T>(call: () => T): { value: T } | "throws" {
  try {
    return { value: call() };
  } catch {
    return "throws";
  }
}
