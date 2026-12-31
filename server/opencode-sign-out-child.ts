// The child process of opencode-removed-profiles.ts: deletes the sign-ins in one
// OpenCode profile and keeps its conversations. A process of its own, with a
// time limit: the profile is agent space, and a trigger in the database runs
// with the delete. Argument: the profile folder. Exit 0: all are gone. Exit 1:
// one line on stderr for each file that failed; the others are done.
import { Database } from "bun:sqlite";
import { lstatSync, readdirSync, realpathSync, unlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { errMessage } from "../shared/errors.ts";
import { BACKEND_CREDENTIAL_PATHS } from "./backend-credential-paths.ts";
import {
  isOpenCodeDatabase,
  OPENCODE_SIGN_IN_TABLES,
} from "./opencode-backup-clean.ts";

// No server runs here now, so a lock is the exception. Short: the removal of
// the member waits.
const BUSY_TIMEOUT_MS = 500;

// A file that holds only sign-ins. The server record stays: a stop finds a
// server that still runs by it.
const isSignInFile = (path: string) =>
  BACKEND_CREDENTIAL_PATHS.some(
    (entry) =>
      entry.backup !== "clean" &&
      entry.id !== "opencode-server-record" &&
      entry.pattern.test(path),
  );

// In place, since the file also holds the conversations. Free pages can keep
// a sign-in that OpenCode replaced or deleted before; that is accepted, as
// the profile goes at the delete for good. A VACUUM would need as much free
// disk as the file.
function deleteSignIns(path: string): void {
  if (!lstatSync(path).isFile()) throw new Error("it is not a regular file");
  const db = new Database(path, { readwrite: true, create: false });
  try {
    db.exec(
      `PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}; PRAGMA secure_delete = ON; PRAGMA foreign_keys = OFF`,
    );
    const exists = db.query(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
    );
    db.transaction(() => {
      for (const table of OPENCODE_SIGN_IN_TABLES)
        if (exists.get(table)) db.exec(`DELETE FROM "${table}"`);
    }).immediate();
    // The -wal holds the pages from before. A checkpoint that another reader
    // blocks does not throw.
    const result = db.query("PRAGMA wal_checkpoint(TRUNCATE)").get() as {
      busy: number;
    } | null;
    if (result?.busy)
      throw new Error("another process reads it, so its -wal stays");
  } finally {
    db.close();
  }
}

// The files of a folder inside the profile, never through a link.
function filesIn(profileDir: string, ...parts: string[]): string[] {
  const dir = join(profileDir, ...parts);
  let real: string;
  try {
    real = realpathSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  if (real !== join(realpathSync(profileDir), ...parts))
    throw new Error("a link leads out of the profile");
  return readdirSync(dir).map((name) => join(dir, name));
}

const profileDir = process.argv[2];
if (!profileDir) {
  console.error("a profile folder is required");
  process.exit(1);
}
let failed = false;
function step(what: string, run: () => void): void {
  try {
    run();
  } catch (error) {
    failed = true;
    console.error(`${what}: ${errMessage(error)}`);
  }
}
for (const parts of [[], ["data", "opencode"]])
  step(parts.join("/") || "the profile", () => {
    for (const path of filesIn(profileDir, ...parts))
      if (isSignInFile(path)) step(basename(path), () => unlinkSync(path));
      else if (isOpenCodeDatabase(path))
        step(basename(path), () => deleteSignIns(path));
  });
if (failed) process.exit(1);
