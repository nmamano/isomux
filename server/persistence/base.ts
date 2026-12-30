// Where the persisted state lies, and how a state file is written.
import { basename, join, dirname } from "path";
import { STATE_ROOT } from "../config.ts";
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  writeFileSync,
} from "fs";
import { errMessage } from "../../shared/errors.ts";
import type { SafeId } from "../safe-id.ts";

export const ISOMUX_DIR = STATE_ROOT;
export const LOGS_DIR = join(ISOMUX_DIR, "logs");

export function agentLogDir(agentId: SafeId): string {
  return join(LOGS_DIR, agentId);
}

// Importing this module is side-effect-free: state directories are created
// lazily by atomicWriteFileSync (and by the per-agent log/file writers in
// transcripts.ts and uploads.ts) rather than at module load, so tests and other
// runtimes can import the persistence API without touching the filesystem.

// Writes `data` to `path` and syncs it to the disk. For the temp file of a
// write-then-rename: without the sync, a power cut or a hard stop can keep the
// rename and lose the data, and the file then has its right size and holds
// only zero bytes. Throws when the sync fails, so the caller never renames
// over a good file. `mode`, when given, is set before the first byte: the mode
// of open() counts only for a file it creates, and a stale temp file keeps its
// own.
export function writeSyncedFileSync(
  path: string,
  data: string | Buffer,
  mode?: number,
): void {
  const fd = openSync(path, "w", mode);
  try {
    if (mode !== undefined) fchmodSync(fd, mode);
    writeFileSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

// Atomic file write: write to a sibling .tmp file then rename. Renames are
// atomic on the same filesystem, so a concurrent reader (notably the backup
// tarball) and a boot after a power cut see either the previous contents or
// the new contents, never a half-written or an empty file. The folder is not
// synced: a power cut can bring back the previous contents. JSONL appends are
// line-tolerant and skip this. `mode`: see writeSyncedFileSync.
export function atomicWriteFileSync(
  path: string,
  data: string | Buffer,
  mode?: number,
) {
  // Ensure the target directory exists. This is the single choke point for
  // every top-level state-file write (agents/tasks/office config, users,
  // invites/sessions, cronjob config), so creating dirname here is what lets
  // this module import side-effect-free while still guaranteeing the directory
  // exists on the first write. Recursive mkdir is a no-op once it exists.
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + ".tmp";
  writeSyncedFileSync(tmp, data, mode);
  renameSync(tmp, path);
}

// Rename a state file that cannot be read or parsed aside with a timestamp
// suffix, so a later save can never clobber data a human might still want to
// inspect; the caller then starts empty. If the rename fails (e.g.
// permissions), the file is left alone: saves may still overwrite it in this
// degraded state, but nothing is written over it at load time. Never throws.
// Returns the path it now has, or null when the rename failed.
export function quarantineCorruptFile(
  path: string,
  err: unknown,
): string | null {
  const name = basename(path);
  console.error(`Corrupt ${name}; quarantining:`, errMessage(err));
  const aside = `${path}.corrupt-${Date.now()}`;
  try {
    renameSync(path, aside);
    return aside;
  } catch (renameErr) {
    console.error(`Failed to quarantine ${name}:`, errMessage(renameErr));
    return null;
  }
}
