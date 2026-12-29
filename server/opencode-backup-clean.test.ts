// The clean step of the backup on its own (opencode-backup-clean.ts, task
// f0bebb2b): its files after a fault, and what counts as an OpenCode
// database, as changed and as clean. What a cleaned file holds is tested
// where it lands: backup-opencode.test.ts and member-backup-opencode.test.ts.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cleanOpenCodeDatabase,
  isOpenCodeDatabase,
  isOpenCodeDatabaseSideFile,
  OPENCODE_SIGN_IN_TABLES,
  openCodeCleanRule,
  openCodeDatabaseSignature,
  type FileStamp,
} from "./opencode-backup-clean.ts";
import {
  closedSignInsDb,
  contentOf,
  conversation,
  PLANTED,
} from "./test-support/opencode-sign-ins-db.ts";

let top = "";
beforeAll(() => {
  top = mkdtempSync(join(tmpdir(), "opencode-clean-"));
});
afterAll(() => rmSync(top, { recursive: true, force: true }));

describe("cleanOpenCodeDatabase", () => {
  it("replaces the leftover of a killed clean, and leaves only the target, for the owner alone", async () => {
    const source = closedSignInsDb(join(top, "a", "opencode-v2.db"));
    const out = join(top, "a-out");
    mkdirSync(out);
    const target = join(out, "opencode-v2.db");
    writeFileSync(`${target}.tmp`, `half a file ${PLANTED}`);
    const umask = process.umask(0o002);
    try {
      await cleanOpenCodeDatabase(source, target);
    } finally {
      process.umask(umask);
    }
    const files = readdirSync(out);
    const db = new Database(target, { readonly: true });
    const free = db.query("PRAGMA freelist_count").get();
    db.close();
    expect({
      files,
      mode: statSync(target).mode & 0o777,
      free,
      content: contentOf(target),
    }).toEqual({
      files: ["opencode-v2.db"],
      mode: 0o600,
      // Rebuilt after the rows went: the pages that held them are gone.
      free: { freelist_count: 0 },
      content: conversation("hello"),
    });
  }, 20_000);

  it("throws and leaves no file for a source it cannot read as a database", async () => {
    const source = join(top, "garbage.db");
    writeFileSync(source, `not a database ${PLANTED}`.repeat(500));
    const out = join(top, "b-out");
    mkdirSync(out);
    const message = await cleanOpenCodeDatabase(
      source,
      join(out, "opencode.db"),
    ).then(
      () => "cleaned",
      (error: unknown) => String(error),
    );
    // SQLite's own reason, so a clean that fails for another cause (its
    // child is missing) does not pass here.
    expect(message).toContain("not a database");
    expect(message).not.toContain(PLANTED);
    expect(readdirSync(out)).toEqual([]);
  }, 20_000);
});

describe("an OpenCode database", () => {
  const at = "opencode/profiles/p1/data/opencode";
  it("is told from its side files and from every other file", () => {
    const kinds = [
      `${at}/opencode.db`,
      `/home/x/.isomux/${at}/opencode-v2.db`,
      ".local/share/opencode/opencode.db",
      `${at}/opencode-v2.db-wal`,
      `${at}/opencode-v2.db-shm`,
      `${at}/opencode.db-journal`,
      `${at}/opencode-v2.db.ready`,
      `${at}/auth.json`,
      "projects/app/opencode.db",
    ].map((path) =>
      isOpenCodeDatabase(path)
        ? "database"
        : isOpenCodeDatabaseSideFile(path)
          ? "side"
          : "other",
    );
    expect(kinds).toEqual([
      ...Array(3).fill("database"),
      ...Array(3).fill("side"),
      ...Array(3).fill("other"),
    ]);
  });

  it("has another signature after any change of the .db or the -wal, and an empty -wal counts as none", () => {
    const db: FileStamp = { size: 10, mtimeNs: "20", ctimeNs: "30" };
    const wal: FileStamp = { size: 11, mtimeNs: "21", ctimeNs: "31" };
    const none = openCodeDatabaseSignature(db, null);
    expect(openCodeDatabaseSignature(db, { ...wal, size: 0 })).toBe(none);
    const all = [
      none,
      openCodeDatabaseSignature(db, wal),
      ...(["size", "mtimeNs", "ctimeNs"] as const).flatMap((field) => {
        const value = field === "size" ? 99 : "99";
        return [
          openCodeDatabaseSignature({ ...db, [field]: value }, wal),
          openCodeDatabaseSignature(db, { ...wal, [field]: value }),
        ];
      }),
    ];
    expect(new Set(all).size).toBe(8);
  });

  it("has a rule that changes with the list of sign-in tables", () => {
    const rule = openCodeCleanRule();
    expect(openCodeCleanRule(OPENCODE_SIGN_IN_TABLES)).toBe(rule);
    expect(
      openCodeCleanRule([...OPENCODE_SIGN_IN_TABLES, "new_table"]),
    ).not.toBe(rule);
  });
});
