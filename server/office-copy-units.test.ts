// Every credential store that a copy of the office leaves out has an answer
// in COPY_UNITS (task 63490736): a store with none would be missing in the new
// office, and nobody would hear of it.

import { expect, it } from "bun:test";
import { BACKEND_CREDENTIAL_PATHS } from "./backend-credential-paths.ts";
import { BACKUP_EXCLUSIONS } from "./backup-exclusions.ts";
import { QUARANTINED_FILES } from "./lockdown.ts";
import { COPY_UNITS } from "./office-copy-units.ts";

it("has one answer for each credential store and no other, and a reason where the page asks for nothing", () => {
  const ids = new Set<string>([
    ...BACKUP_EXCLUSIONS.map((e) => e.id),
    ...BACKEND_CREDENTIAL_PATHS.map((e) => e.id),
    ...QUARANTINED_FILES,
  ]);
  expect(Object.keys(COPY_UNITS).sort()).toEqual([...ids].sort());
  expect(
    Object.entries(COPY_UNITS)
      .filter(([, unit]) => unit.row === null && !unit.why)
      .map(([id]) => id),
  ).toEqual([]);
});
