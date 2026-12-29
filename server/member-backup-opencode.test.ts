// The OpenCode databases of a member with their own OS user, in the backup
// (task f0bebb2b). Their runner cleans each database of its provider sign-ins
// as them, and sends the cleaned file. The properties:
// - a copy of their space holds each conversation and no sign-in, and the
//   clean leaves nothing in their space;
// - the office takes a database only as cleaned with its own list of tables,
//   and never more bytes than its limit;
// - a database that their runner cannot clean is left out on its own: the
//   rest of their space is copied, and the last cleaned version is kept;
// - a carry takes no database that was not cleaned.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import type { AgentHost } from "./agent-host.ts";
import {
  copyMemberSpace,
  MEMBER_MANIFEST,
  MEMBER_SPACE,
  MEMBERS_DIR,
  readMemberManifest,
  readMemberMarker,
  type MemberCopyContext,
  type MemberManifestLine,
  type PreviousMemberTree,
} from "./member-backup.ts";
import {
  listSpace,
  sendSpaceFiles,
  type SendDeps,
  type SpaceFileHeader,
  type SpaceFilesInput,
} from "./member-backup-send.ts";
import {
  cleanOpenCodeDatabase,
  openCodeCleanMaxBytes,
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

let top = "";
beforeAll(() => {
  top = mkdtempSync(join(tmpdir(), "member-backup-opencode-"));
});
afterAll(() => rmSync(top, { recursive: true, force: true }));
const writers: SignInsDb[] = [];
afterEach(() => {
  for (const db of writers.splice(0)) db.close();
});

let serial = 0;
const fresh = (name: string) => {
  const dir = join(top, `${name}-${++serial}`);
  mkdirSync(dir);
  return dir;
};

const DATA = "opencode/profiles/p1/data/opencode";
const V2 = `${DATA}/opencode-v2.db`;
const V1 = `${DATA}/opencode.db`;
const NOTES = "apps/data/app1/notes.md";

// Their space: a database a server has open, and an ordinary file.
function makeSpace(): { space: string; db: SignInsDb } {
  const space = fresh("space");
  mkdirSync(dirname(join(space, NOTES)), { recursive: true });
  writeFileSync(join(space, NOTES), "NOTES");
  const db = openSignInsDb(join(space, V2));
  writers.push(db);
  return { space, db };
}

// Their runner's side, in process, over the real space.
// `beforeSend` runs between the listing and the files.
function runner(space: string, sendDeps?: SendDeps, beforeSend?: () => void) {
  const asked: string[] = [];
  const host = {
    agentRoot: () => space,
    runEntryOut: (name: string, input: unknown) =>
      (async function* () {
        const out: Buffer[] = [];
        const write = (chunk: Uint8Array) => void out.push(Buffer.from(chunk));
        if (name === "backup-list")
          await listSpace(input as { agentRoot: string }, write);
        else {
          const files = input as SpaceFilesInput;
          asked.push(...files.files.map((file) => file.p));
          beforeSend?.();
          await sendSpaceFiles(files, write, sendDeps);
        }
        yield* out;
      })(),
  } as unknown as AgentHost;
  return { host, asked };
}

let copies = 0;
async function backUp(
  host: AgentHost | null,
  previous: PreviousMemberTree | null = null,
  over: Partial<MemberCopyContext> = {},
) {
  const partial = fresh("copy");
  const result = await copyMemberSpace(
    { userId: "alice", osUser: { name: "isomux-alice", uid: 4711 }, host },
    {
      partial,
      startedAt: 1000 + serial,
      previous,
      fits: () => true,
      checkSpace: () => {},
      log: () => {},
      ...over,
    },
  );
  const dir = join(partial, MEMBERS_DIR, "alice");
  const marker = readMemberMarker(dir)!;
  return {
    result,
    dir,
    marker,
    file: (rel: string) => join(dir, MEMBER_SPACE, rel),
    lines: () => readMemberManifest(dir),
    asPrevious: (): PreviousMemberTree => ({
      copyName: `copy-${++copies}`,
      dir,
      marker,
    }),
  };
}
const ino = (path: string) => lstatSync(path).ino;
const failingClean = async () => {
  throw new Error("test: cannot clean");
};

describe("a member's OpenCode databases", () => {
  it("are in the copy with every conversation and no sign-in, and their space stays as it is", async () => {
    const { space } = makeSpace();
    closedSignInsDb(join(space, V1));
    // What a killed clean left there.
    for (const end of ["", ".tmp"])
      closedSignInsDb(join(space, `${V2}.backup.tmp${end}`));
    const live = [V2, V1].map((rel) => join(space, rel));
    const before = live.map(liveBytes);
    const sizes = [V2, `${V2}-wal`, V1].reduce(
      (sum, rel) => sum + statSync(join(space, rel)).size,
      0,
    );
    let counted = 0;
    const copy = await backUp(runner(space).host, null, {
      fits: (bytes) => {
        counted = bytes;
        return true;
      },
    });

    expect(copy.result.state).toBe("copied");
    expect(plantedFiles(copy.dir)).toEqual([]);
    expect([V2, V1].map((rel) => contentOf(copy.file(rel)))).toEqual([
      conversation("hello"),
      conversation("hello"),
    ]);
    const lines = (await copy.lines()).filter((line) => line.k === "f");
    expect(lines.map((line) => line.p).sort()).toEqual([NOTES, V2, V1]);
    expect(
      lines
        .filter((line) => line.p !== NOTES)
        .map((line) => [
          line.clean,
          typeof line.src,
          line.c,
          line.s === statSync(copy.file(line.p)).size,
        ]),
    ).toEqual([
      [openCodeCleanRule(), "string", undefined, true],
      [openCodeCleanRule(), "string", undefined, true],
    ]);
    expect(copy.result.openCodeSkipped ?? []).toEqual([]);
    expect(counted).toBeGreaterThanOrEqual(sizes);
    expect(live.map(liveBytes)).toEqual(before);
    expect(
      readdirSync(join(space, DATA)).filter((name) => name.includes(".tmp")),
    ).toEqual([]);
  }, 30_000);

  it("are asked for again only when the .db or the -wal changed", async () => {
    const { space, db } = makeSpace();
    const first = await backUp(runner(space).host);
    // What a killed clean left: no clean of this run removes it.
    const stale = ["", ".tmp"].map((end) =>
      closedSignInsDb(join(space, `${V2}.backup.tmp${end}`)),
    );
    const again = runner(space);
    const second = await backUp(again.host, first.asPrevious());
    expect([again.asked, ino(second.file(V2)), stale.map(existsSync)]).toEqual([
      [],
      ino(first.file(V2)),
      [false, false],
    ]);
    db.say("more");
    const changed = runner(space);
    const third = await backUp(changed.host, second.asPrevious());
    expect([changed.asked, contentOf(third.file(V2))]).toEqual([
      [V2],
      conversation("hello", "more"),
    ]);
    expect(contentOf(first.file(V2))).toEqual(conversation("hello"));
  }, 30_000);

  it("written during the clean are clean but not taken for unchanged", async () => {
    const { space, db } = makeSpace();
    const during = runner(space, {
      cleanDatabase: async (source, target) => {
        await cleanOpenCodeDatabase(source, target);
        db.say("during");
      },
    });
    const first = await backUp(during.host);
    const line = (await first.lines()).find((l) => l.p === V2)!;
    expect([line.clean, line.src]).toEqual([openCodeCleanRule(), undefined]);
    // A carry keeps it: it is clean.
    const carried = await backUp(null, first.asPrevious());
    expect([carried.marker.state, ino(carried.file(V2))]).toEqual([
      "carried",
      ino(first.file(V2)),
    ]);
    const next = runner(space);
    await backUp(next.host, carried.asPrevious());
    expect(next.asked).toEqual([V2]);
  }, 30_000);
});

describe("a database their runner cannot clean", () => {
  // Each one leaves out that database and nothing else. The first is any
  // fault; the second a database that grew after the listing to more than
  // the office takes, which only the listing tells; the third a disk with no
  // room for the two work files.
  const cases: [string, (space: string, db: SignInsDb) => AgentHost][] = [
    [
      "the clean fails",
      (space) => runner(space, { cleanDatabase: failingClean }).host,
    ],
    [
      "it grew over the limit",
      (space, db) => {
        const size = (rel: string) => statSync(join(space, rel)).size;
        const limit = openCodeCleanMaxBytes(size(V2), size(`${V2}-wal`));
        return runner(
          space,
          {
            cleanDatabase: async (_source, target) => {
              writeFileSync(target, "");
              // Sparse: no bytes on the disk.
              truncateSync(target, limit + 1);
            },
          },
          () => db.say("x".repeat(100_000)),
        ).host;
      },
    ],
    [
      "their disk is full",
      (space) => runner(space, { availableBytes: () => 1024 }).host,
    ],
  ];
  for (const [label, hostOf] of cases)
    it(`is left out alone, and its last cleaned version is kept: ${label}`, async () => {
      const { space, db } = makeSpace();
      const first = await backUp(runner(space).host);
      db.say("more");
      writeFileSync(join(space, NOTES), "NOTES 2");
      const outcome = async (previous: PreviousMemberTree | null) => {
        const copy = await backUp(hostOf(space, db), previous);
        return {
          copy,
          seen: {
            state: copy.result.state,
            notes: readFileSync(copy.file(NOTES), "utf8"),
            left: copy.marker.leftOut,
            skipped: copy.result.openCodeSkipped,
            planted: plantedFiles(copy.dir),
          },
        };
      };
      const expected = {
        state: "copied" as const,
        notes: "NOTES 2",
        left: { counts: { "not-cleaned": 1 }, names: [V2] },
        skipped: [V2],
        planted: [],
      };
      const alone = await outcome(null);
      expect(alone.seen).toEqual(expected);
      expect(existsSync(alone.copy.file(V2))).toBe(false);
      const after = await outcome(first.asPrevious());
      expect(after.seen).toEqual(expected);
      expect(ino(after.copy.file(V2))).toBe(ino(first.file(V2)));
      expect(
        readdirSync(join(space, DATA)).filter((name) => name.includes(".tmp")),
      ).toEqual([]);
      // The kept version is clean, but the live file moved on.
      const next = runner(space);
      const last = await backUp(next.host, after.copy.asPrevious());
      expect([
        next.asked,
        contentOf(last.file(V2)).messages.slice(0, 2),
      ]).toEqual([[V2], ["hello", "more"]]);
    }, 30_000);
});

// A copy that an older release made, or one with another list of tables.
describe("a previous copy whose database was not cleaned with this list", () => {
  for (const [label, clean] of [
    ["not cleaned", undefined],
    ["another list", "another-list"],
  ] as const)
    it(`gives no file, also when the clean fails or nothing changed: ${label}`, async () => {
      const { space } = makeSpace();
      const first = await backUp(runner(space).host);
      copyFileSync(
        closedSignInsDb(join(fresh("raw"), "raw.db")),
        first.file(V2),
      );
      const st = lstatSync(first.file(V2), { bigint: true });
      const lines = (await first.lines()).map((line) =>
        line.p === V2
          ? { ...line, s: Number(st.size), m: String(st.mtimeNs), clean }
          : line,
      );
      writeFileSync(
        join(first.dir, MEMBER_MANIFEST),
        gzipSync(lines.map((l) => `${JSON.stringify(l)}\n`).join("")),
      );
      // The enabling condition: that copy holds the sign-ins.
      expect(plantedFiles(first.dir)).toEqual([`${MEMBER_SPACE}/${V2}`]);

      const failed = await backUp(
        runner(space, { cleanDatabase: failingClean }).host,
        first.asPrevious(),
      );
      expect([
        failed.result.state,
        existsSync(failed.file(V2)),
        plantedFiles(failed.dir),
      ]).toEqual(["copied", false, []]);
      const next = runner(space);
      const second = await backUp(next.host, first.asPrevious());
      expect([
        next.asked,
        plantedFiles(second.dir),
        contentOf(second.file(V2)),
      ]).toEqual([[V2], [], conversation("hello")]);
    }, 30_000);
});

describe("a backup folder that refuses hard links", () => {
  // EPERM: the filesystem has none. EMLINK: this one file has too many.
  for (const code of ["EPERM", "EMLINK"])
    it(`gets each kept file as a copy that still counts as unchanged (${code})`, async () => {
      const { space, db } = makeSpace();
      const link = () => {
        throw Object.assign(new Error(`${code}: test`), { code });
      };
      const seen = async (
        host: AgentHost | null,
        previous: PreviousMemberTree,
      ) => {
        const copy = await backUp(host, previous, { link });
        return {
          copy,
          seen: {
            state: copy.result.state,
            notes: readFileSync(copy.file(NOTES), "utf8"),
            content: contentOf(copy.file(V2)),
            own:
              ino(copy.file(V2)) !== ino(join(previous.dir, MEMBER_SPACE, V2)),
            mode: statSync(copy.file(V2)).mode & 0o777,
            planted: plantedFiles(copy.dir),
            skipped: copy.result.openCodeSkipped,
            // Every byte of it is new on the backup disk.
            allNew: copy.result.newBytes === copy.result.bytes,
          },
        };
      };
      const expected = {
        state: "copied" as "copied" | "carried",
        notes: "NOTES",
        content: conversation("hello"),
        own: true,
        mode: 0o600,
        planted: [],
        skipped: undefined as string[] | undefined,
        allNew: true,
      };
      const first = await backUp(runner(space).host);

      const unchanged = runner(space);
      const second = await seen(unchanged.host, first.asPrevious());
      expect(second.seen).toEqual(expected);
      expect(unchanged.asked).toEqual([]);
      // A copy of a copy: its times still say unchanged.
      const again = runner(space);
      const third = await seen(again.host, second.copy.asPrevious());
      expect(third.seen).toEqual(expected);
      expect(again.asked).toEqual([]);

      const carried = await seen(null, third.copy.asPrevious());
      expect(carried.seen).toEqual({ ...expected, state: "carried" });

      db.say("more");
      const failed = await seen(
        runner(space, { cleanDatabase: failingClean }).host,
        carried.copy.asPrevious(),
      );
      expect(failed.seen).toEqual({ ...expected, skipped: [V2] });
    }, 30_000);
});

describe("records of a database that their runner made up", () => {
  const listed = (p: string, k: "d" | "f", size = 0) => ({
    p,
    k,
    mode: 0o700,
    size,
    mtimeNs: "1000000000",
    ctimeNs: "1000000000",
    ino: String(p.length),
  });
  const line = (value: unknown) => Buffer.from(`${JSON.stringify(value)}\n`);
  const record = (header: object, bytes = "") => {
    const json = Buffer.from(JSON.stringify(header));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(json.length, 0);
    return Buffer.concat([length, json, Buffer.from(bytes)]);
  };
  // Folders up to the file, the file with four bytes, and the given records.
  const answering = (rel: string, records: Buffer[]) => {
    const parts = rel.split("/");
    const listing = [
      ...parts
        .slice(1)
        .map((_, i) => line(listed(parts.slice(0, i + 1).join("/"), "d"))),
      line(listed(rel, "f", 4)),
      line({ end: true }),
    ];
    return {
      agentRoot: () => "/s",
      runEntryOut: (name: string) =>
        (async function* () {
          yield* name === "backup-list"
            ? listing
            : [...records, Buffer.alloc(4)];
        })(),
    } as unknown as AgentHost;
  };
  const cleaned = (rule = openCodeCleanRule()) => ({
    cleaned: { rule, src: "s" },
  });

  it("are taken when they say cleaned, also after waits and with another size than listed", async () => {
    const copy = await backUp(
      answering(V2, [
        record({ i: 0, size: 0, wait: true }),
        record({ i: 0, size: 0, wait: true }),
        record({ i: 0, size: 5, ...cleaned() }, "CLEAN"),
      ]),
    );
    expect([copy.result.reason, copy.result.state]).toEqual([
      undefined,
      "copied",
    ]);
    expect(readFileSync(copy.file(V2), "utf8")).toBe("CLEAN");
  });

  const cases: [string, string, () => Buffer[]][] = [
    ["the raw file", V2, () => [record({ i: 0, size: 4 }, "RAWS")]],
    [
      "a file cleaned with another list of tables",
      V2,
      () => [record({ i: 0, size: 4, ...cleaned("other") }, "RAWS")],
    ],
    [
      "more bytes than the limit",
      V2,
      () => [
        record({ i: 0, size: openCodeCleanMaxBytes(4, 0) + 1, ...cleaned() }),
      ],
    ],
    ["a wait and no file", V2, () => [record({ i: 0, size: 0, wait: true })]],
    [
      "a wait for a file that is no database",
      NOTES,
      () => [
        record({ i: 0, size: 0, wait: true }),
        record({ i: 0, size: 4 }, "TEXT"),
      ],
    ],
    [
      "another size for a file that is no database",
      NOTES,
      () => [record({ i: 0, size: 5, ...cleaned() }, "CLEAN")],
    ],
  ];
  for (const [label, rel, records] of cases)
    it(`end their part with no tree of this run for ${label}`, async () => {
      const copy = await backUp(answering(rel, records()));
      expect([
        copy.result.state,
        copy.result.files,
        existsSync(join(copy.dir, MEMBER_SPACE)),
      ]).toEqual(["skipped", 0, false]);
      expect(copy.result.reason).toBeTruthy();
    });
});

describe("the runner's records", () => {
  // The office ends a stream that says nothing for a minute.
  it("say wait while a clean runs, then hold the cleaned file", async () => {
    const { space } = makeSpace();
    const st = statSync(join(space, V2), { bigint: true });
    const waited = Promise.withResolvers<void>();
    const out: Buffer[] = [];
    await sendSpaceFiles(
      {
        agentRoot: space,
        files: [
          {
            i: 0,
            p: V2,
            ino: String(st.ino),
            size: Number(st.size),
            mtimeNs: String(st.mtimeNs),
            ctimeNs: String(st.ctimeNs),
            maxBytes: openCodeCleanMaxBytes(Number(st.size), 0),
          },
        ],
      },
      (chunk) => {
        out.push(Buffer.from(chunk));
        if (Buffer.from(chunk).includes('"wait":true')) waited.resolve();
      },
      {
        waitMs: 1,
        // Ends only after a wait was sent.
        cleanDatabase: async (_source, target) => {
          await waited.promise;
          writeFileSync(target, "CLEAN");
        },
      },
    );
    const all = Buffer.concat(out);
    const headers: SpaceFileHeader[] = [];
    let last = "";
    for (let at = 0; ;) {
      const length = all.readUInt32BE(at);
      at += 4;
      if (length === 0) break;
      const header = JSON.parse(
        all.subarray(at, at + length).toString(),
      ) as SpaceFileHeader;
      at += length;
      last = all.subarray(at, at + header.size).toString();
      at += header.size;
      headers.push(header);
    }
    expect(headers.slice(0, -1).every((h) => h.wait && h.size === 0)).toBe(
      true,
    );
    expect([headers.at(-1), last]).toEqual([
      {
        i: 0,
        size: 5,
        cleaned: { rule: openCodeCleanRule(), src: expect.any(String) },
      },
      "CLEAN",
    ]);
  });
});

describe("a tree that is carried", () => {
  // A copy of an older release: raw databases, and the temp file of a start.
  it("loses each database that was not cleaned with this list, names it, and keeps the rest", async () => {
    const { space } = makeSpace();
    const first = await backUp(runner(space).host);
    const older = `${DATA}/opencode.db`;
    const otherList = ".local/share/opencode/opencode.db";
    const temp = `${V2}.tmp`;
    const raw = closedSignInsDb(join(fresh("raw"), "raw.db"));
    const lines = await first.lines();
    for (const folder of [".local", ".local/share", ".local/share/opencode"]) {
      mkdirSync(first.file(folder), { recursive: true });
      lines.push({ p: folder, k: "d", o: 0o700 });
    }
    const size = statSync(raw).size;
    const plant = (p: string, over: Partial<MemberManifestLine>) => {
      copyFileSync(raw, first.file(p));
      lines.push({ p, k: "f", s: size, m: "1", o: 0o600, ...over });
    };
    plant(older, { c: "1" });
    plant(temp, { c: "1" });
    plant(otherList, { clean: "another-list", src: "s" });
    // The raw file of an older release had its -wal beside it.
    writeFileSync(first.file(`${older}-wal`), PLANTED);
    lines.push({
      p: `${older}-wal`,
      k: "f",
      s: PLANTED.length,
      m: "1",
      c: "1",
      o: 0o600,
    });
    writeFileSync(
      join(first.dir, MEMBER_MANIFEST),
      gzipSync(lines.map((l) => `${JSON.stringify(l)}\n`).join("")),
    );
    expect(plantedFiles(first.dir)).toHaveLength(4);

    // Twice: a carried tree is carried again.
    let previous = first.asPrevious();
    for (const round of [1, 2]) {
      const carried = await backUp(null, previous);
      const kept = (await carried.lines())
        .filter((l) => l.k === "f")
        .map((l) => l.p)
        .sort();
      expect({
        round,
        state: carried.result.state,
        planted: plantedFiles(carried.dir),
        kept,
        content: contentOf(carried.file(V2)),
      }).toEqual({
        round,
        state: "carried",
        planted: [],
        kept: [NOTES, V2],
        content: conversation("hello"),
      });
      if (round === 1)
        expect(carried.result.openCodeSkipped?.toSorted()).toEqual([
          otherList,
          older,
        ]);
      previous = carried.asPrevious();
    }
  }, 30_000);
});
