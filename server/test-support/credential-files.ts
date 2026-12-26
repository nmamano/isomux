// The credential files that a lock or a restored copy moves aside
// (QUARANTINED_FILES), for the tests of each. Some are in a folder.

import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { QUARANTINED_FILES } from "../lockdown.ts";

export function writeCredentials(
  stateRoot: string,
  textOf: (name: string) => string,
): void {
  for (const name of QUARANTINED_FILES) {
    mkdirSync(dirname(join(stateRoot, name)), { recursive: true });
    writeFileSync(join(stateRoot, name), textOf(name));
  }
}

// Every file below a directory, as a sorted path from it.
export function filesUnder(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name).slice(root.length + 1))
    .sort();
}
