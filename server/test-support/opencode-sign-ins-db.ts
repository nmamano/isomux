// OpenCode databases with planted provider sign-ins, for the tests that no
// sign-in reaches a backup (task f0bebb2b). The tables are a cut of the
// schema of the pinned OpenCode; opencode-sign-ins.live.test.ts checks the
// real one.
import { expect } from "bun:test";
import { Database } from "bun:sqlite";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";

export const PLANTED = "PLANTED-SIGN-IN";
// Repeated over more than a page, so a value that SQLite splits over pages
// still shows the marker in each part.
export const plantedKey = (label: string): string =>
  `${PLANTED}-${label}.`.repeat(400);

const SCHEMA = `
  create table session (id text primary key, title text not null);
  create table message (id text primary key, session_id text not null references session(id) on delete cascade, data text not null);
  create table kv (key text primary key, value text not null);
  create table credential (id text primary key, label text not null, value text not null);
  create table account (id text primary key, email text not null, access_token text not null, refresh_token text not null);
  create table account_state (id integer primary key, active_account_id text references account(id) on delete set null);
  create table control_account (email text not null, url text not null, access_token text not null, primary key (email, url));
  create table env_secret (id text primary key, name text not null, value text not null);
  create table session_share (session_id text primary key references session(id) on delete cascade, secret text not null);
  create table machine (id text primary key, key text);
  create unique index machine_key_idx on machine (key);
`;

export interface SignInsDb {
  path: string;
  // Adds a message: only the -wal changes while the writer is open.
  say(text: string): void;
  close(): void;
}

// The database an OpenCode server has open: one conversation, a sign-in in
// each table, removed sign-ins in free pages of the .db, and the live ones
// only in the -wal. It stays open, as the server's, until close().
export function openSignInsDb(path: string): SignInsDb {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.exec(
    "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; PRAGMA secure_delete=OFF",
  );
  db.exec(SCHEMA);
  db.exec("insert into session values ('ses_1', 'A plan')");
  db.exec("insert into kv values ('migration.v1-v2', '1')");
  const say = (text: string) =>
    void db
      .query("insert into message values (?, 'ses_1', ?)")
      .run(crypto.randomUUID(), text);
  say("hello");
  const credential = db.query("insert into credential values (?, 'k', ?)");
  for (let i = 0; i < 20; i++)
    credential.run(`old-${i}`, plantedKey(`removed-${i}`));
  db.exec("delete from credential; PRAGMA wal_checkpoint(TRUNCATE)");
  credential.run("cred_1", plantedKey("credential"));
  db.query("insert into account values ('a', 'a@example.com', ?, ?)").run(
    plantedKey("access"),
    plantedKey("refresh"),
  );
  db.exec("insert into account_state values (1, 'a')");
  db.query("insert into control_account values ('a@example.com', 'u', ?)").run(
    plantedKey("control"),
  );
  db.query("insert into env_secret values ('e', 'NAME', ?)").run(
    plantedKey("env"),
  );
  db.query("insert into session_share values ('ses_1', ?)").run(
    plantedKey("share"),
  );
  db.query("insert into machine values ('m', ?)").run(plantedKey("machine"));
  // What the tests rely on: a removed sign-in is still in the .db, and the
  // live ones are in the -wal.
  expect([
    readFileSync(path).includes(`${PLANTED}-removed`),
    readFileSync(`${path}-wal`).includes(`${PLANTED}-credential`),
  ]).toEqual([true, true]);
  let open = true;
  return {
    path,
    say,
    close: () => {
      if (open) db.close();
      open = false;
    },
  };
}

// The same database after its server stopped: one file.
export function closedSignInsDb(path: string): string {
  openSignInsDb(path).close();
  expect(readFileSync(path).includes(`${PLANTED}-credential`)).toBe(true);
  return path;
}

/** What a cleaned database holds: the conversation, and the rows left in the
 *  sign-in tables, which stay as empty tables. */
export function contentOf(path: string) {
  const db = new Database(path, { readonly: true });
  try {
    const count = (table: string) =>
      (
        db.query(`select count(*) as n from "${table}"`).get() as {
          n: number;
        }
      ).n;
    return {
      sessions: (
        db.query("select title from session").all() as { title: string }[]
      ).map((row) => row.title),
      messages: (
        db.query("select data from message order by rowid").all() as {
          data: string;
        }[]
      ).map((row) => row.data),
      marks: count("kv"),
      signIns: [
        "credential",
        "account",
        "account_state",
        "control_account",
        "env_secret",
        "session_share",
        "machine",
      ].reduce((sum, table) => sum + count(table), 0),
    };
  } finally {
    db.close();
  }
}

export const conversation = (...messages: string[]) => ({
  sessions: ["A plan"],
  messages,
  marks: 1,
  signIns: 0,
});

/** The files under `dir` whose bytes hold a planted sign-in, unpacked when
 *  they are gzip files. */
export function plantedFiles(dir: string, at = ""): string[] {
  return readdirSync(join(dir, at), { withFileTypes: true }).flatMap(
    (entry) => {
      const rel = at ? `${at}/${entry.name}` : entry.name;
      if (entry.isDirectory()) return plantedFiles(dir, rel);
      if (!entry.isFile()) return [];
      const bytes = readFileSync(join(dir, rel));
      const plain = rel.endsWith(".gz") ? gunzipSync(bytes) : bytes;
      return plain.includes(PLANTED) ? [rel] : [];
    },
  );
}

/** The bytes of a live database, to compare before and after. An absent and
 *  an empty -wal are the same. */
export function liveBytes(path: string): string[] {
  return [path, `${path}-wal`].map((file) =>
    existsSync(file) && lstatSync(file).size > 0
      ? Bun.hash(readFileSync(file)).toString(36)
      : "",
  );
}
