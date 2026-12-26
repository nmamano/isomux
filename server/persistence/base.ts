// Where the persisted state lies, and how a state file is written.
import { basename, join, dirname } from "path";
import { STATE_ROOT } from "../config.ts";
import { mkdirSync, chmodSync, writeFileSync, renameSync } from "fs";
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

// Atomic file write: write to a sibling .tmp file then rename. Renames are
// atomic on the same filesystem, so a concurrent reader (notably the backup
// tarball) sees either the previous contents or the new contents, never a
// half-written file. JSONL appends are line-tolerant and skip this.
// `mode`, when given, is applied to the TEMP file before the rename, so the
// file is never readable at the ambient umask even for the instant between
// creation and publication. It is chmod'd explicitly rather than passed to
// writeFileSync because that option only takes effect when the file is
// CREATED - a stale .tmp left by an interrupted write would otherwise keep its
// old, laxer permissions.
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
  writeFileSync(tmp, data, mode !== undefined ? { mode } : undefined);
  if (mode !== undefined) chmodSync(tmp, mode);
  renameSync(tmp, path);
}

// Rename a state file that cannot be read or parsed aside with a timestamp
// suffix, so a later save can never clobber data a human might still want to
// inspect; the caller then starts empty. If the rename fails (e.g.
// permissions), the file is left alone: saves may still overwrite it in this
// degraded state, but nothing is written over it at load time. Never throws.
export function quarantineCorruptFile(path: string, err: unknown): void {
  const name = basename(path);
  console.error(`Corrupt ${name}; quarantining:`, errMessage(err));
  try {
    renameSync(path, `${path}.corrupt-${Date.now()}`);
  } catch (renameErr) {
    console.error(`Failed to quarantine ${name}:`, errMessage(renameErr));
  }
}
