// Test helper: a backup copy of the test office's state root, and the
// runbook's restore from it (internal-docs/backup-restore.md).

import { expect } from "bun:test";
import { mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { OFFICE_DATABASE } from "../audit-store.ts";
import { runBackupOnceForTest } from "../backup.ts";
import { STATE_ROOT } from "../config.ts";

export interface BackupCopy {
  // The state root in the copy.
  root: string;
  remove(): void;
}

// A real backup run of the live office.
export async function backupCopy(): Promise<BackupCopy> {
  const backupDir = mkdtempSync(join(tmpdir(), "restored-backups-"));
  const name = await runBackupOnceForTest(
    {
      backupDir,
      stateRootParent: dirname(STATE_ROOT),
      stateRootName: basename(STATE_ROOT),
      retention: 7,
      minHeadroomBytes: 10,
    },
    { now: () => Date.now(), availableBytes: () => 1e12, diskBytes: () => 0 },
  );
  return {
    root: join(backupDir, name, basename(STATE_ROOT)),
    remove: () => rmSync(backupDir, { recursive: true, force: true }),
  };
}

// The runbook's restore, with the office stopped: the state root's entries
// replaced by the copy's. The office database stays: this process holds it
// open, and no sign-in lives in it.
export function restoreFromCopy(copy: string): void {
  const keep = new Set(["", "-wal", "-shm"].map((e) => OFFICE_DATABASE + e));
  for (const name of readdirSync(STATE_ROOT))
    if (!keep.has(name))
      rmSync(join(STATE_ROOT, name), { recursive: true, force: true });
  const unpacked = mkdtempSync(join(tmpdir(), "restored-unpack-"));
  try {
    const cp = Bun.spawnSync(["cp", "-a", copy, unpacked], { stderr: "pipe" });
    expect(cp.stderr.toString()).toBe("");
    expect(cp.exitCode).toBe(0);
    const root = join(unpacked, basename(copy));
    for (const name of readdirSync(root))
      if (!keep.has(name)) renameSync(join(root, name), join(STATE_ROOT, name));
  } finally {
    rmSync(unpacked, { recursive: true, force: true });
  }
}
