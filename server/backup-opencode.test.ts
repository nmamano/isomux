// The OpenCode databases in the office's backup (task f0bebb2b). OpenCode
// keeps the provider sign-ins in the database that holds the conversations.
// The properties:
// - a copy holds each conversation and no sign-in, in no file and no form:
//   live rows, removed rows in free pages, the -wal, a leftover temp file;
// - the live files are only read;
// - an unchanged database is a hard link to a file that was cleaned with the
//   list of tables of this release, and to no other;
// - a database that cannot be cleaned is never copied as it is: the copy gets
//   the last cleaned file, or none, and the backup says so and goes on.
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { AgentHost } from "./agent-host.ts";
import {
  BackupSpaceRefusal,
  backupStatusForTest,
  runBackupOnceForTest,
  setBackupMemberSources,
  type BackupDeps,
} from "./backup.ts";
import { listSpace, sendSpaceFiles } from "./member-backup-send.ts";
import {
  cleanOpenCodeDatabase,
  openCodeCleanRule,
} from "./opencode-backup-clean.ts";
import {
  closedSignInsDb,
  contentOf,
  conversation,
  liveBytes,
  openSignInsDb,
  PLANTED,
  plantedFiles,
  type SignInsDb,
} from "./test-support/opencode-sign-ins-db.ts";

const roots: string[] = [];
const writers: SignInsDb[] = [];
afterEach(() => {
  setBackupMemberSources(null);
  for (const db of writers.splice(0)) db.close();
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

const BASE = Date.UTC(2026, 11, 13, 12);
const DATA = "opencode/profiles/p1/data/opencode";
const V2 = `${DATA}/opencode-v2.db`;

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "backup-opencode-"));
  roots.push(root);
  const state = path.join(root, ".isomux");
  const backupDir = path.join(root, "backups");
  fs.mkdirSync(state);
  fs.writeFileSync(path.join(state, "state.txt"), "state");
  let t = BASE;
  const now = () => (t += 1000);
  const config = {
    backupDir,
    stateRootParent: root,
    stateRootName: ".isomux",
    retention: 7,
    minHeadroomBytes: 10,
  };
  return {
    state,
    live: (rel: string) => path.join(state, rel),
    run: (extra: Partial<BackupDeps> = {}) =>
      runBackupOnceForTest(config, {
        now,
        availableBytes: () => 1e12,
        diskBytes: () => 0,
        ...extra,
      }),
    copy: (name: string) => path.join(backupDir, name),
    file: (name: string, rel: string) =>
      path.join(backupDir, name, ".isomux", rel),
    skipped: (name: string) =>
      (
        JSON.parse(
          fs.readFileSync(path.join(backupDir, name, "backup.json"), "utf8"),
        ) as { openCodeSkipped?: string[] }
      ).openCodeSkipped,
    status: () => backupStatusForTest(config, t + 60_000),
  };
}
type Fixture = ReturnType<typeof fixture>;

function openDb(f: Fixture, rel = V2): SignInsDb {
  const db = openSignInsDb(f.live(rel));
  writers.push(db);
  return db;
}

interface Line {
  p: string;
  k: string;
  s?: number;
  m?: string;
  c?: string;
  clean?: string;
  src?: string;
  from?: string;
}
function manifest(f: Fixture, name: string): Line[] {
  return gunzipSync(
    fs.readFileSync(path.join(f.copy(name), "manifest.jsonl.gz")),
  )
    .toString()
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Line);
}
const lineOf = (f: Fixture, name: string, rel = V2) =>
  manifest(f, name).find((line) => line.p === rel);
function editLine(f: Fixture, name: string, edit: (line: Line) => Line): void {
  fs.writeFileSync(
    path.join(f.copy(name), "manifest.jsonl.gz"),
    gzipSync(
      manifest(f, name)
        .map((line) => `${JSON.stringify(line.p === V2 ? edit(line) : line)}\n`)
        .join(""),
    ),
  );
}

const ino = (file: string) => fs.lstatSync(file).ino;
const failingClean = async () => {
  throw new Error("test: cannot clean");
};
// A run with its warnings kept quiet, and what they said.
async function warned<T>(run: () => Promise<T>): Promise<[T, string]> {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const value = await run();
    return [
      value,
      warn.mock.calls.map((call) => call.map(String).join(" ")).join("\n"),
    ];
  } finally {
    warn.mockRestore();
  }
}

describe("a copy of the OpenCode databases", () => {
  it("holds every conversation and no sign-in, and the live files stay as they are", async () => {
    const f = fixture();
    // A server has it open; the others are the files of a stopped one.
    openDb(f);
    const stopped = [
      `${DATA}/opencode.db`,
      ".local/share/opencode/opencode.db",
      `move-members/u-mia/home/.isomux-agent/${V2}`,
    ];
    for (const rel of stopped) closedSignInsDb(f.live(rel));
    // The copy a killed start left (start-server.ts), and a -wal whose
    // database is gone.
    closedSignInsDb(f.live(`${V2}.tmp`));
    fs.copyFileSync(f.live(`${V2}-wal`), f.live(`${DATA}/opencode-old.db-wal`));
    fs.writeFileSync(f.live(`${V2}.ready`), "");
    const all = [V2, ...stopped];
    const before = all.map((rel) => liveBytes(f.live(rel)));

    const name = await f.run();

    expect(plantedFiles(f.copy(name))).toEqual([]);
    expect(all.map((rel) => contentOf(f.file(name, rel)))).toEqual(
      all.map(() => conversation("hello")),
    );
    // Read-only opens of the copies above may leave side files: the manifest
    // is what the run wrote.
    expect(
      manifest(f, name)
        .map((line) => line.p)
        .filter((p) => p.startsWith(`${DATA}/`))
        .sort(),
    ).toEqual([`${DATA}/opencode-v2.db`, `${V2}.ready`, `${DATA}/opencode.db`]);
    expect(fs.statSync(f.file(name, V2)).mode & 0o777).toBe(0o600);
    expect(all.map((rel) => liveBytes(f.live(rel)))).toEqual(before);
    expect(f.skipped(name)).toBeUndefined();
  }, 30_000);

  it("is the previous copy's file while nothing changed, and a new one after a change that only the -wal has", async () => {
    const f = fixture();
    const db = openDb(f);
    const first = await f.run();
    const second = await f.run();
    expect(ino(f.file(second, V2))).toBe(ino(f.file(first, V2)));

    const stamp = fs.statSync(f.live(V2)).mtimeMs;
    const older = Bun.hash(fs.readFileSync(f.file(first, V2)));
    db.say("more");
    // The enabling condition: the .db itself did not change.
    expect(fs.statSync(f.live(V2)).mtimeMs).toBe(stamp);
    const third = await f.run();
    expect(plantedFiles(f.copy(third))).toEqual([]);
    expect(Bun.hash(fs.readFileSync(f.file(first, V2)))).toBe(older);
    expect(contentOf(f.file(third, V2))).toEqual(conversation("hello", "more"));
  }, 30_000);

  // An older release's copy has the raw file, with the m and c it links by.
  // A copy made with a shorter list of tables can hold a sign-in too.
  for (const [label, edit] of [
    [
      "an older release",
      (f: Fixture, line: Line): Line => {
        const st = fs.statSync(f.live(V2), { bigint: true });
        return {
          p: line.p,
          k: "f",
          s: Number(st.size),
          m: String(st.mtimeNs),
          c: String(st.ctimeNs),
        };
      },
    ],
    [
      "another list of sign-in tables",
      (f: Fixture, line: Line): Line => ({
        ...line,
        s: fs.statSync(f.live(V2)).size,
        clean: openCodeCleanRule(["credential"]),
      }),
    ],
  ] as const)
    it(`never takes the file of a copy made by ${label}`, async () => {
      const f = fixture();
      closedSignInsDb(f.live(V2));
      const first = await f.run();
      const old = f.file(first, V2);
      const { atime, mtime } = fs.statSync(f.live(V2));
      fs.copyFileSync(f.live(V2), old);
      fs.utimesSync(old, atime, mtime);
      editLine(f, first, (line) => edit(f, line));
      // The enabling condition: that copy holds the sign-ins.
      expect(plantedFiles(f.copy(first))).toEqual([`.isomux/${V2}`]);

      // Not when the clean fails...
      const [failed] = await warned(() =>
        f.run({ cleanDatabase: failingClean }),
      );
      expect([
        fs.existsSync(f.file(failed, V2)),
        f.skipped(failed),
        plantedFiles(f.copy(failed)),
      ]).toEqual([false, [V2], []]);
      fs.rmSync(f.copy(failed), { recursive: true });
      // ...and not when the live file is what it was.
      const next = await f.run();
      expect(plantedFiles(f.copy(next))).toEqual([]);
      expect(contentOf(f.file(next, V2))).toEqual(conversation("hello"));
    }, 30_000);

  it("of a database written during its clean is clean but not taken for unchanged", async () => {
    const f = fixture();
    const db = openDb(f);
    const first = await f.run({
      cleanDatabase: async (source, target) => {
        await cleanOpenCodeDatabase(source, target);
        db.say("during");
      },
    });
    const line = lineOf(f, first)!;
    expect([line.clean, line.src, line.c]).toEqual([
      openCodeCleanRule(),
      undefined,
      undefined,
    ]);
    expect(contentOf(f.file(first, V2))).toEqual(conversation("hello"));
    // It is still the last cleaned version when the next clean fails.
    const [second] = await warned(() => f.run({ cleanDatabase: failingClean }));
    expect(ino(f.file(second, V2))).toBe(ino(f.file(first, V2)));
    const third = await f.run();
    expect(contentOf(f.file(third, V2))).toEqual(
      conversation("hello", "during"),
    );
    expect(lineOf(f, third)!.src).toBeString();
  }, 30_000);

  it("counts a database, its -wal and the work file in the free space it asks for", async () => {
    const f = fixture();
    const required = async () => {
      const refusal = await f.run({ availableBytes: () => 0 }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(refusal).toBeInstanceOf(BackupSpaceRefusal);
      return (refusal as BackupSpaceRefusal).required;
    };
    const without = await required();
    openDb(f);
    const live = [V2, `${V2}-wal`].reduce(
      (sum, rel) => sum + fs.statSync(f.live(rel)).size,
      0,
    );
    expect(await required()).toBeGreaterThanOrEqual(without + 2 * live);
  });
});

describe("a database that cannot be cleaned", () => {
  it("is left out and named, and the rest of the copy is made", async () => {
    const f = fixture();
    const broken = `opencode/profiles/p2/data/opencode/opencode.db`;
    closedSignInsDb(f.live(V2));
    fs.mkdirSync(path.dirname(f.live(broken)), { recursive: true });
    fs.writeFileSync(f.live(broken), `not a database ${PLANTED}`.repeat(500));
    const [name, warnings] = await warned(() => f.run());
    expect({
      planted: plantedFiles(f.copy(name)),
      broken: fs.existsSync(f.file(name, broken)),
      other: contentOf(f.file(name, V2)),
      state: fs.readFileSync(f.file(name, "state.txt"), "utf8"),
      skipped: f.skipped(name),
      status: f.status().openCodeSkipped,
    }).toEqual({
      planted: [],
      broken: false,
      other: conversation("hello"),
      state: "state",
      skipped: [broken],
      status: [broken],
    });
    expect(warnings).toContain(broken);
  }, 30_000);

  it("keeps its last cleaned version through any number of failed runs, and is cleaned again after them", async () => {
    const f = fixture();
    const db = openDb(f);
    const first = await f.run();
    db.say("more");
    const failed: string[] = [];
    for (let i = 0; i < 2; i++) {
      const [name, warnings] = await warned(() =>
        f.run({ cleanDatabase: failingClean }),
      );
      // The log names the database and the copy its version is from.
      expect([warnings.includes(V2), warnings.includes(first)]).toEqual([
        true,
        true,
      ]);
      // That copy is the one that was cleaned, not the last one that kept it.
      expect(lineOf(f, name)!.from).toBe(first);
      failed.push(name);
    }
    expect(
      failed.map((name) => [ino(f.file(name, V2)), f.skipped(name)]),
    ).toEqual(failed.map(() => [ino(f.file(first, V2)), [V2]]));
    const last = await f.run();
    expect([contentOf(f.file(last, V2)), f.skipped(last)]).toEqual([
      conversation("hello", "more"),
      undefined,
    ]);
    expect(f.status().openCodeSkipped).toBeUndefined();
  }, 30_000);

  it("that is gone since the plan is skipped as any other file, not reported", async () => {
    const f = fixture();
    const db = openDb(f);
    await f.run();
    // Changed, so the plan has a clean to do and not a link.
    db.say("more");
    db.close();
    const [name] = await warned(() =>
      f.run({ afterPlan: () => fs.rmSync(f.live(V2)) }),
    );
    expect([fs.existsSync(f.file(name, V2)), f.skipped(name)]).toEqual([
      false,
      undefined,
    ]);
  }, 30_000);
});

describe("a backup folder that refuses hard links", () => {
  // EPERM: the filesystem has none, and the run stops asking. EMLINK: this
  // one file has too many.
  for (const code of ["EPERM", "EMLINK"])
    it(`cleans an unchanged database again, and copies the last cleaned version when that fails (${code})`, async () => {
      const f = fixture();
      const db = openDb(f);
      let refused = 0;
      const link = () => {
        refused++;
        throw Object.assign(new Error(`${code}: test`), { code });
      };
      const first = await f.run();
      const [second] = await warned(() => f.run({ link }));
      // The enabling condition: a link was tried.
      expect(refused).toBeGreaterThan(0);
      expect(plantedFiles(f.copy(second))).toEqual([]);
      expect(contentOf(f.file(second, V2))).toEqual(conversation("hello"));
      expect(ino(f.file(second, V2))).not.toBe(ino(f.file(first, V2)));

      db.say("more");
      const [third] = await warned(() =>
        f.run({ link, cleanDatabase: failingClean }),
      );
      expect(plantedFiles(f.copy(third))).toEqual([]);
      expect([
        contentOf(f.file(third, V2)),
        f.skipped(third),
        lineOf(f, third)!.clean,
      ]).toEqual([conversation("hello"), [V2], openCodeCleanRule()]);
    }, 30_000);
});

describe("a member with their own OS user", () => {
  it("has a database that their runner could not clean named in the marker and the status, by its path in the copy", async () => {
    const f = fixture();
    const space = path.join(path.dirname(f.state), "space");
    closedSignInsDb(path.join(space, V2));
    fs.writeFileSync(path.join(space, "notes.md"), "NOTES");
    const host = {
      agentRoot: () => space,
      runEntryOut: (name: string, input: never) =>
        (async function* () {
          const out: Uint8Array[] = [];
          const write = (chunk: Uint8Array) => void out.push(chunk.slice());
          if (name === "backup-list") await listSpace(input, write);
          else
            await sendSpaceFiles(input, write, {
              cleanDatabase: failingClean,
            });
          yield* out;
        })(),
    } as unknown as AgentHost;
    setBackupMemberSources({
      list: () => [
        { userId: "alice", osUser: { name: "isomux-alice", uid: 5000 }, host },
      ],
      name: (userId) => userId,
    });
    const [name] = await warned(() => f.run());
    const named = [`members/alice/space/${V2}`];
    expect({
      planted: plantedFiles(f.copy(name)),
      notes: fs.readFileSync(
        path.join(f.copy(name), "members/alice/space/notes.md"),
        "utf8",
      ),
      skipped: f.skipped(name),
      status: f.status().openCodeSkipped,
      members: f.status().membersSkipped,
    }).toEqual({
      planted: [],
      notes: "NOTES",
      skipped: named,
      status: named,
      members: undefined,
    });
  }, 30_000);
});
