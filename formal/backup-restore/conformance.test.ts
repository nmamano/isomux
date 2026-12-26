// The conformance block of BackupRestore.tla against the server.
//
// The model's verdicts rest on its store classes: a credential kind that is
// "inBackup" comes back with a restore, one that is "excluded" does not, and
// the lock set is what a lockdown ends. These tests drive the real code: a
// real backup run over a scratch state root that holds every path the block
// names, and the real lockdown quarantine over the same files. When the code
// moves a file between classes (sessions.json into BACKUP_EXCLUSIONS, say),
// a test here fails until the block, and so the model, moves it too.
//
// The "memory" class (agent tokens, pairing codes) has no file to drive; the
// manifest (sources.json) pins those stores.

import { afterEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { runBackupOnceForTest } from "../../server/backup.ts";
import {
  QUARANTINED_FILES,
  quarantineCredentials,
} from "../../server/lockdown.ts";
import {
  endSignInsOfRestoredCopy,
  RESTORED_MARKER_FILE,
} from "../../server/restored-copy.ts";
import { parseConformanceBlock, stringMap, stringSet } from "../tla-literal.ts";

const SPEC = readFileSync(join(import.meta.dir, "BackupRestore.tla"), "utf8");
const DEFS = parseConformanceBlock(SPEC);

function def(name: string) {
  const value = DEFS.get(name);
  if (!value) throw new Error(`${name} is not in the conformance block`);
  return value;
}

const KIND_STORE = stringMap(def("KIND_STORE"), "KIND_STORE");
const KIND_FILE = stringMap(def("KIND_FILE"), "KIND_FILE");
const IN_BACKUP = stringSet(def("IN_BACKUP_FILES"), "IN_BACKUP_FILES");
const EXCLUDED = stringSet(def("EXCLUDED_PATHS"), "EXCLUDED_PATHS");
const LOCK_FILES = stringSet(def("LOCK_FILES"), "LOCK_FILES");

// Every file a lock could meet. The server's own list is part of it, so a file
// that only the server's list names is there to be moved, and shows.
const LOCK_ROOT = [
  ...new Set([...IN_BACKUP, ...EXCLUDED, ...QUARANTINED_FILES]),
];
const KEPT = LOCK_ROOT.filter((file) => !LOCK_FILES.includes(file));

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

// A scratch parent with a state root named as production's, holding one
// small file at each given path.
function stateRootWith(paths: string[]) {
  const parent = mkdtempSync(join(tmpdir(), "formal-backup-restore-"));
  roots.push(parent);
  const state = join(parent, ".isomux");
  for (const rel of paths) {
    const file = join(state, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "{}");
  }
  return { parent, state };
}

describe("the block itself", () => {
  // The model reads a kind's class from KIND_STORE and a copy's content from
  // the file lists; a kind whose class and file disagree would be modelled
  // one way and tested another.
  it("puts each kind's file in the list of its class", () => {
    expect(Object.keys(KIND_FILE).sort()).toEqual(
      Object.keys(KIND_STORE).sort(),
    );
    for (const [kind, store] of Object.entries(KIND_STORE)) {
      const file = KIND_FILE[kind];
      if (store === "inBackup")
        expect([kind, IN_BACKUP.includes(file)]).toEqual([kind, true]);
      else if (store === "excluded")
        expect([kind, EXCLUDED.includes(file)]).toEqual([kind, true]);
      else {
        expect([kind, store]).toEqual([kind, "memory"]);
        expect([kind, file]).toEqual([kind, ""]);
      }
    }
  });

  // So the real backup below shows what a copy does with each locked file.
  it("puts each locked file in one of the two lists", () => {
    const listed = [...IN_BACKUP, ...EXCLUDED];
    expect(LOCK_FILES.filter((file) => !listed.includes(file))).toEqual([]);
  });
});

describe("a real backup", () => {
  // One run over a root holding both lists: the in-backup files present in
  // the copy show the run copied the root, so an excluded path that is
  // absent was left out, not missed.
  it("copies every in-backup file and leaves out every excluded path", async () => {
    const { parent, state } = stateRootWith([...IN_BACKUP, ...EXCLUDED]);
    for (const rel of [...IN_BACKUP, ...EXCLUDED])
      expect(existsSync(join(state, rel))).toBe(true);
    const backupDir = join(parent, "backups");
    let t = Date.UTC(2026, 11, 6, 12);
    const name = await runBackupOnceForTest(
      {
        backupDir,
        backupDirFromEnv: false,
        stateRootParent: parent,
        stateRootName: ".isomux",
        retention: 7,
        minHeadroomBytes: 10,
      },
      {
        now: () => (t += 1000),
        availableBytes: () => 1e12,
        diskBytes: () => 0,
      },
    );
    const copy = join(backupDir, name, ".isomux");
    const copied = (rel: string) => existsSync(join(copy, rel));
    expect(IN_BACKUP.filter((rel) => !copied(rel))).toEqual([]);
    expect(EXCLUDED.filter(copied)).toEqual([]);
  });
});

describe("a lockdown", () => {
  // The members' records and the secret store are in the root too: the
  // lockdown must move exactly the lock set.
  it("moves aside exactly the lock set", () => {
    const { state } = stateRootWith(LOCK_ROOT);
    const { dir, moved } = quarantineCredentials(state, new Date());
    expect(dir).not.toBeNull();
    expect([...moved].sort()).toEqual(LOCK_FILES);
    for (const file of LOCK_FILES) {
      expect(existsSync(join(state, file))).toBe(false);
      expect(existsSync(join(dir!, file))).toBe(true);
    }
    for (const file of KEPT) expect(existsSync(join(state, file))).toBe(true);
  });
});

describe("the first boot of a restored copy", () => {
  // RestoredBootKinds is the lock set: the boot must move exactly it.
  it("moves aside exactly the lock set", () => {
    const { state } = stateRootWith(LOCK_ROOT);
    writeFileSync(join(state, RESTORED_MARKER_FILE), "");
    const result = endSignInsOfRestoredCopy(state, new Date());
    expect(result).not.toBeNull();
    expect([...result!.moved].sort()).toEqual(LOCK_FILES);
    for (const file of LOCK_FILES) {
      expect(existsSync(join(state, file))).toBe(false);
      expect(existsSync(join(result!.dir, file))).toBe(true);
    }
    for (const file of KEPT) expect(existsSync(join(state, file))).toBe(true);
  });
});
