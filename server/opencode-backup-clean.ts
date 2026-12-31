// A copy of an OpenCode database without its provider sign-ins, for the
// backup (task f0bebb2b). OpenCode keeps the sign-ins in tables of the
// database that also holds the conversations, so the backup cannot leave the
// file out: it writes a new one, and never the raw file. The live database is
// only read.
//
// Two steps, each in its own process (opencode-backup-clean-child.ts):
//   strip    VACUUM INTO <target>.tmp from a read-only connection, then
//            delete the rows of OPENCODE_SIGN_IN_TABLES there, with
//            secure_delete on;
//   rebuild  VACUUM INTO <target> from that file, and an integrity check.
// A deleted row can stay in free pages, and a page buffer can hold what the
// process read before. The process that writes the target never read a sign-in.
//
// The office starts the child by its file. The runner bundle has no such
// file: it starts itself with its "opencode-clean" part (member-main.ts), so
// entries/backup-files.ts passes that command.

import { chmodSync, lstatSync, rmSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { OPENCODE_DATABASE_FILE } from "./backend-credential-paths.ts";

export const OPENCODE_SIGN_IN_TABLES: readonly string[] = [
  "credential",
  "account_state",
  "account",
  "control_account",
  "env_secret",
  // Its secret changes or removes a shared conversation.
  "session_share",
  "machine",
];

/** The rule a cleaned file was made with: a hash of the table list, so a
 *  file made with another list never counts as clean. */
export function openCodeCleanRule(
  tables: readonly string[] = OPENCODE_SIGN_IN_TABLES,
): string {
  return new Bun.CryptoHasher("sha256")
    .update(JSON.stringify(tables))
    .digest("hex")
    .slice(0, 16);
}

/** `path` is an OpenCode database file (the .db itself). */
export function isOpenCodeDatabase(path: string): boolean {
  return OPENCODE_DATABASE_FILE.test(path) && path.endsWith(".db");
}

/** `path` is a -wal, -shm or -journal file of an OpenCode database. A copy
 *  never holds one. */
export function isOpenCodeDatabaseSideFile(path: string): boolean {
  return OPENCODE_DATABASE_FILE.test(path) && !path.endsWith(".db");
}

export interface FileStamp {
  size: number;
  mtimeNs: string;
  ctimeNs: string;
}

/** What the live files were, to tell in the next run that they did not
 *  change. An absent and an empty -wal are the same. */
export function openCodeDatabaseSignature(
  db: FileStamp,
  wal: FileStamp | null,
): string {
  const part = (file: FileStamp) =>
    `${file.size}:${file.mtimeNs}:${file.ctimeNs}`;
  return `${part(db)} ${wal && wal.size > 0 ? part(wal) : "-"}`;
}

function stamp(path: string): FileStamp | null {
  const st = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return st?.isFile()
    ? {
        size: Number(st.size),
        mtimeNs: String(st.mtimeNs),
        ctimeNs: String(st.ctimeNs),
      }
    : null;
}

/** The stamps of a live database, or null when it is gone. */
export function stampOpenCodeDatabase(
  path: string,
): { db: FileStamp; wal: FileStamp | null } | null {
  const db = stamp(path);
  return db && { db, wal: stamp(`${path}-wal`) };
}

/** The most bytes a cleaned file may have. Wide: an agent can add to the
 *  database between the listing and the clean. */
export function openCodeCleanMaxBytes(
  dbBytes: number,
  walBytes: number,
): number {
  return 2 * (dbBytes + walBytes) + 64 * 1024 * 1024;
}

// One step's time limit: 60 s, plus 1 s per 10 MB, as an office move's
// snapshot has (move-pull-boot.ts).
function stepLimitMs(source: string): number {
  let bytes = 0;
  for (const path of [source, `${source}-wal`])
    bytes += statSync(path, { throwIfNoEntry: false })?.size ?? 0;
  return 60_000 + Math.ceil(bytes / (10 * 1024 * 1024)) * 1000;
}

/** Runs a child to its end. Rejects with its stderr when it fails, and kills
 *  it at the limit. */
export async function runStep(argv: string[], limitMs: number): Promise<void> {
  const child = Bun.spawn(argv, {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, limitMs);
  try {
    const [code, error] = await Promise.all([
      child.exited,
      new Response(child.stderr).text(),
    ]);
    if (timedOut) throw new Error(`it took over ${limitMs / 1000} s`);
    if (code !== 0)
      throw new Error(error.trim().slice(0, 500) || `exit code ${code}`);
  } finally {
    clearTimeout(timer);
  }
}

/** The files a clean to `target` can leave when it is killed. */
export function removeCleanFiles(target: string): void {
  for (const path of [target, `${target}.tmp`]) rmSync(path, { force: true });
}

/** Writes the cleaned `source` to `target`, a new file with mode 0600. A
 *  fault throws and leaves neither `target` nor `<target>.tmp`. */
export type CleanOpenCodeDatabase = (
  source: string,
  target: string,
) => Promise<void>;

/** `command` starts the child; it gets the step, the source and the target. */
export async function cleanOpenCodeDatabase(
  source: string,
  target: string,
  command: string[] = [
    process.execPath,
    fileURLToPath(new URL("./opencode-backup-clean-child.ts", import.meta.url)),
  ],
): Promise<void> {
  const raw = `${target}.tmp`;
  removeCleanFiles(target);
  try {
    await runStep([...command, "strip", source, raw], stepLimitMs(source));
    await runStep([...command, "rebuild", raw, target], stepLimitMs(raw));
    chmodSync(target, 0o600);
    rmSync(raw, { force: true });
  } catch (error) {
    removeCleanFiles(target);
    throw error;
  }
}
