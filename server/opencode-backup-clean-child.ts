// The child process of opencode-backup-clean.ts: one step, then it ends.
// Arguments: strip | rebuild, the source and the target. The runner bundle
// starts it as `runner.js opencode-clean ...` (agent-runner/member-main.ts).
import { Database } from "bun:sqlite";
import { OPENCODE_SIGN_IN_TABLES } from "./opencode-backup-clean.ts";

// The strip step's target holds the sign-ins until their rows are deleted.
process.umask(0o077);

// Read-only: VACUUM INTO needs no write, and a read-only connection never
// checkpoints the -wal into the live database.
function vacuumInto(source: string, target: string): void {
  const db = new Database(source, { readonly: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.query("VACUUM INTO ?").run(target);
  } finally {
    db.close();
  }
}

function strip(source: string, target: string): void {
  vacuumInto(source, target);
  const db = new Database(target, { readwrite: true, create: false });
  try {
    // No journal: it would hold the deleted rows in a file of its own.
    db.exec(
      "PRAGMA journal_mode = OFF; PRAGMA secure_delete = ON; PRAGMA foreign_keys = OFF",
    );
    const exists = db.query(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
    );
    for (const table of OPENCODE_SIGN_IN_TABLES)
      if (exists.get(table)) db.exec(`DELETE FROM "${table}"`);
  } finally {
    db.close();
  }
}

function rebuild(source: string, target: string): void {
  vacuumInto(source, target);
  const db = new Database(target, { readonly: true });
  try {
    const rows = db.query("PRAGMA integrity_check").all() as {
      integrity_check: string;
    }[];
    if (rows.length !== 1 || rows[0].integrity_check !== "ok")
      throw new Error("the cleaned database failed its integrity check");
  } finally {
    db.close();
  }
}

try {
  const [step, source, target] = process.argv.slice(2);
  if (!source || !target) throw new Error("a source and a target are required");
  if (step === "strip") strip(source, target);
  else if (step === "rebuild") rebuild(source, target);
  else throw new Error("the step is strip or rebuild");
} catch (error) {
  // The message only: Bun's own report of an uncaught error is long.
  console.error((error as Error).message);
  process.exit(1);
}
