// What a copy of the office takes from the state root of a backup copy (task
// 63490736). Paths are relative to that state root, with "/". The backup left
// the credentials out already (backup-exclusions.ts); this predicate leaves
// them out a second time, with what a backup does hold and a copy must not:
// the sign-in files (QUARANTINED_FILES, with those a lock or a restore set
// aside), the files bound to the old office's address, the office id, the
// setup key and the restore marker.
//
// An OpenCode database is in the copy: the backup wrote it without its
// sign-ins (backup "clean"). Its side files and temp files are not.

import { BACKUP_EXCLUSIONS } from "./backup-exclusions.ts";
import { OPENCODE_DATABASE_SIDE_FILE } from "./backend-credential-paths.ts";
import { LOCKDOWN_DIR_PREFIX, QUARANTINED_FILES } from "./lockdown.ts";
import { COPY_UNITS } from "./office-copy-units.ts";
import { COPY_SETUP_FILE } from "./office-copy-pause.ts";
import {
  createRuledScope,
  globsRule,
  MOVE_OWN_FILES,
  ORIGIN_BOUND,
  stateFileRule,
  type MoveScope,
  type UnitRule,
} from "./office-move-scope.ts";
import { RESTORED_DIR_PREFIX, RESTORED_MARKER_FILE } from "./restored-copy.ts";

const OFFICE_ID_FILE = "office-id";
const SETUP_KEY_FILE = "setup-key";

// The globs of an exclusion, relative to the state root.
const ROOT = "ROOT";
const globsOf = (entry: (typeof BACKUP_EXCLUSIONS)[number]) =>
  entry.archivePatterns(ROOT).map((pattern) => pattern.slice(ROOT.length + 1));

// The sign-in files, and the files bound to an office's address.
const SIGN_IN_RULES: UnitRule[] = [
  ...new Set([...ORIGIN_BOUND.map((b) => b.name), ...QUARANTINED_FILES]),
].map((name) => ({ unit: name, test: stateFileRule(name) }));

const moveFileRules = (): UnitRule[] =>
  MOVE_OWN_FILES.map((name) => ({
    unit: "office-move",
    test: stateFileRule(name),
  }));

const exclusionRules = (keep: (id: string) => boolean): UnitRule[] =>
  BACKUP_EXCLUSIONS.filter((e) => keep(e.id)).flatMap((e) => {
    const test = globsRule(globsOf(e));
    return test ? [{ unit: e.id, test }] : [];
  });

const COPY_LEAVES_OUT: UnitRule[] = [
  ...exclusionRules(() => true),
  ...SIGN_IN_RULES,
  ...moveFileRules(),
  // What a lock or a restore set aside: sign-ins of before.
  ...[LOCKDOWN_DIR_PREFIX, RESTORED_DIR_PREFIX].map((prefix) => ({
    unit: "set-aside",
    test: new RegExp(`^${prefix}[^/]*(?:/.*)?$`),
  })),
  ...[
    OFFICE_ID_FILE,
    SETUP_KEY_FILE,
    RESTORED_MARKER_FILE,
    // Of an office that was a copy itself: its own list.
    COPY_SETUP_FILE,
  ].map((name) => ({ unit: name, test: stateFileRule(name) })),
  { unit: "opencode-database", test: OPENCODE_DATABASE_SIDE_FILE },
];

/** The scope for walkMoveManifest and the batches, over the state root of a
 *  backup copy (absolute). What it leaves out is counted by unit. */
export function createCopyScope(copyStateRoot: string): MoveScope {
  return createRuledScope(copyStateRoot, COPY_LEAVES_OUT);
}

const KEPT_FRESH: UnitRule[] = [
  ...exclusionRules((id) => COPY_UNITS[id]?.keepFresh === true),
  ...SIGN_IN_RULES,
  ...moveFileRules(),
  { unit: OFFICE_ID_FILE, test: stateFileRule(OFFICE_ID_FILE) },
];

/** Whether the new office keeps its own file at `rel` (relative to its state
 *  root) when a copy goes in: what a person entered in the new office
 *  (COPY_UNITS keepFresh), its sign-ins and the files bound to its address,
 *  its office id, and the files of the move itself. */
export function copyKeepsFresh(rel: string): boolean {
  return KEPT_FRESH.some((rule) => rule.test.test(rel));
}
