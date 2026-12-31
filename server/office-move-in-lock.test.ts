// A lock of the new office while a move into it runs (task 471fe723; design:
// internal-docs/office-move-design.md "Cancel and lockdown"). One rule: the
// lock ends the move, but a copy whose swap.json is written waits, without
// its sign-ins, and goes in at the first boot after the unlock.
//
// The first part works on a scratch home with the old office's stage in it.
// The second part locks an office whose move-in runs: the old office there is
// the real one (test-support/office-move-in-harness.ts).

import { afterEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { Database } from "bun:sqlite";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { applyLockEffects } from "./locked-office.ts";
import {
  LOCK_MARKER_FILE,
  lockMarkerBody,
  QUARANTINED_FILES,
  ROOT_MARKER_FILE,
  unlockStateMarker,
  writeStateMarker,
} from "./lockdown.ts";
import {
  MOVE_IN_DIR,
  MOVE_IN_STATE_FILE,
  moveBootMode,
} from "./office-move.ts";
import {
  endMoveInForLockdown,
  removeEndedMoveIn,
} from "./office-move-in-lock.ts";
import { writeMoveInOutside } from "./office-move-outside.ts";
import {
  MOVE_IN_ASIDE,
  MOVE_IN_FROM_STAGE,
  MOVE_IN_STAGE,
  MOVE_IN_SWAP_FILE,
} from "./office-move-stage.ts";
import {
  readMovedIn,
  runMoveInSwapAtBoot,
  writeMoveInSwapFile,
  type MoveInSwapInputs,
} from "./office-move-swap.ts";
import { writeCredentials } from "./test-support/credential-files.ts";
import {
  cleanupMoveInHarness,
  finishAs,
  moveInBed,
  newOffice,
  type NewOffice,
  oldOffice,
  OWNER,
  stageOf,
  swapFileOf,
  toConfirm,
  toEnd,
  waitFor,
  writeUsers,
} from "./test-support/office-move-in-harness.ts";

setDefaultTimeout(30_000);

const NOW = new Date("2026-12-31T10:00:00Z");
const NO_APPS = {
  list: () => [],
  isActive: () => false,
  stop() {},
  start() {},
};

let base = "";
afterEach(async () => {
  if (base) rmSync(base, { recursive: true, force: true });
  base = "";
  await cleanupMoveInHarness();
});

interface Bed {
  dir: string;
  home: string;
  root: string;
  etc: string;
  moveIn: string;
  stage: string;
  aside: string;
}

function put(root: string, rel: string, data: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), data);
}

function sqliteDb(path: string, value: string): void {
  const db = new Database(path);
  db.run("CREATE TABLE t (v TEXT)");
  db.run("INSERT INTO t (v) VALUES (?)", [value]);
  db.close();
}

function dbValue(path: string): string {
  const db = new Database(path, { readonly: true });
  try {
    return (db.query("SELECT v FROM t").get() as { v: string }).v;
  } finally {
    db.close();
  }
}

/** Every entry under `root`: a file's bytes, a link, a folder. */
function snap(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rel of readdirSync(root, { recursive: true }) as string[]) {
    const st = lstatSync(join(root, rel));
    out[rel] = st.isFile()
      ? readFileSync(join(root, rel)).toString("base64")
      : st.isDirectory()
        ? "dir"
        : "link";
  }
  return out;
}

/** A fresh office that began a move into it, with the old office's stage. The
 *  stage holds every sign-in file, also those that a move leaves out. */
function bed(kind: "move" | "copy" = "move", rootRel = ".isomux"): Bed {
  if (!base) base = mkdtempSync(join(tmpdir(), "move-in-lock-"));
  const dir = join(base, "o");
  rmSync(dir, { recursive: true, force: true });
  const home = join(dir, "home");
  const root = join(home, rootRel);
  const etc = join(dir, "etc");
  const moveIn = join(home, MOVE_IN_DIR);
  const stage = join(moveIn, MOVE_IN_STAGE);
  mkdirSync(etc, { recursive: true });

  put(root, "users.json", JSON.stringify({ "u-new": user("u-new", "Morgan") }));
  put(root, "office-id", "aaaaaaaaaaaa\n");
  put(root, "sessions.json", "fresh sessions.json");
  put(root, "office-config.json", JSON.stringify({ name: "Fresh office" }));
  put(root, "memory.md", "fresh memory");
  sqliteDb(join(root, "office.sqlite"), "fresh");
  put(root, MOVE_IN_STATE_FILE, stateOf("staged"));

  const old = join(stage, rootRel);
  put(old, "users.json", JSON.stringify({ "u-old": user("u-old", "Riley") }));
  put(old, "office-config.json", JSON.stringify({ name: "Old office" }));
  put(old, "memory.md", "old memory");
  sqliteDb(join(old, "office.sqlite"), "old");
  if (kind === "move") {
    writeCredentials(old, (name) => `old ${name}`);
    put(old, "secrets/office.json", "old secrets");
    // A project's own file with the name of a sign-in file.
    put(stage, "docs/api-tokens.json", "a project's file");
  }
  return {
    dir,
    home,
    root,
    etc,
    moveIn,
    stage,
    aside: join(moveIn, MOVE_IN_ASIDE),
  };
}

const user = (id: string, name: string) => ({
  id,
  name,
  role: "owner",
  createdAt: 1,
});

const stateOf = (phase: string) =>
  JSON.stringify({
    phase,
    oldOrigin: "https://old.example.com",
    session: "the-session",
    key: "the-key",
  });

/** swap.json as finish writes it. */
function pendSwap(b: Bed, kind: "move" | "copy" = "move"): void {
  const inputs: MoveInSwapInputs = {
    version: 1,
    home: b.home,
    stateRoot: b.root,
    codeDir: null,
    backupDir: null,
    newOfficeUnit: null,
    oldOfficeUnit: null,
    ownerId: "u-new",
    units: [],
    report: {
      oldOrigin: "https://old.example.com",
      office: {
        release: "v2026.12.30",
        commit: "a".repeat(40),
        homePath: b.home,
        stateRoot: b.root,
      },
      finishedAt: NOW.getTime() - 60_000,
      by: { kind: "member", id: "u-new", name: "Morgan" },
      excluded: [],
      secretCount: 0,
      missing: [],
    },
    ...(kind === "copy"
      ? {
          copy: {
            setup: {
              version: 1,
              madeBy: null,
              secrets: [],
              variables: [],
              mcpServers: [],
              providers: [],
              bots: [],
              mail: false,
              companySignIn: false,
              pagerWebhooks: [],
              apiTokens: [],
              browsers: [],
              computers: [],
              cut: [],
            },
          },
        }
      : {}),
  };
  writeMoveInSwapFile(b.home, { inputs, ops: null });
}

const swap = (b: Bed, onStep?: (step: string) => void) =>
  runMoveInSwapAtBoot({
    home: b.home,
    stateRoot: b.root,
    rootMarkerDir: b.etc,
    now: () => NOW,
    onStep,
  });
const mark = (b: Bed) =>
  writeStateMarker(b.root, { reason: "a test", by: "host", now: NOW });
const effects = (b: { root: string; home: string }) =>
  applyLockEffects({
    stateRoot: b.root,
    home: b.home,
    apps: NO_APPS,
    exportBaseDir: null,
    now: NOW,
  });
const signInsIn = (root: string) =>
  QUARANTINED_FILES.filter((name) => existsSync(join(root, name)));
const swapFile = (b: Bed) => join(b.moveIn, MOVE_IN_SWAP_FILE);

// ---- the swap and the lock marker ----

describe("the swap of a locked office", () => {
  it("does not run and changes nothing while a state marker or a root marker of this office is there, and runs after the unlock", () => {
    for (const locks of ["state", "root"] as const) {
      const b = bed();
      pendSwap(b);
      const marker =
        locks === "state" ? mark(b) : join(b.etc, ROOT_MARKER_FILE);
      if (locks === "root")
        writeFileSync(
          marker,
          lockMarkerBody(b.root, { reason: "x", by: "host", now: NOW }),
        );
      const before = snap(b.dir);
      expect({ locks, kind: swap(b).kind }).toEqual({ locks, kind: "none" });
      expect(snap(b.dir)).toEqual(before);
      rmSync(marker);
      expect({ locks, kind: swap(b).kind }).toEqual({ locks, kind: "swapped" });
      expect(dbValue(join(b.root, "office.sqlite"))).toBe("old");
    }
  });

  it("a root marker of another office does not hold it", () => {
    const b = bed();
    pendSwap(b);
    writeFileSync(
      join(b.etc, ROOT_MARKER_FILE),
      lockMarkerBody(join(b.dir, "other"), { reason: "x", by: "h", now: NOW }),
    );
    expect(swap(b).kind).toBe("swapped");
  });

  it("a swap.json that does not parse shows the locked page, not the failed swap", () => {
    const b = bed();
    writeFileSync(swapFile(b), "{not json");
    expect(swap(b).kind).toBe("failed");
    mark(b);
    expect(swap(b).kind).toBe("none");
  });

  for (const kind of ["move", "copy"] as const)
    it(`a marker that comes during the swap of a ${kind} stays, and the office boots locked`, () => {
      const steps: string[] = [];
      const first = bed(kind);
      pendSwap(first, kind);
      expect(swap(first, (s) => steps.push(s)).kind).toBe("swapped");
      expect(steps[0]).toBe("plan");
      for (const at of steps) {
        const b = bed(kind);
        pendSwap(b, kind);
        const r = swap(b, (s) => {
          if (s === at) mark(b);
        });
        expect({
          at,
          kind: r.kind,
          boot: moveBootMode(b.root, { rootMarkerDir: b.etc }),
        }).toEqual({ at, kind: "swapped", boot: "lockdown" });
      }
    });
});

// ---- what the lock does on the disk ----

describe("the lock of an office with a move into it", () => {
  it("in any phase before swap.json, deletes the session and the key, then the copy, inside and outside the home; a second lock finds nothing", () => {
    for (const text of [
      ...["confirm", "pulling", "staged", "finishing", "failed"].map(stateOf),
      "{not json",
    ]) {
      const b = bed();
      put(b.root, MOVE_IN_STATE_FILE, text);
      // A write that was cut leaves the session here too.
      put(b.root, `${MOVE_IN_STATE_FILE}.tmp`, text);
      mkdirSync(join(b.stage, "ro"));
      chmodSync(join(b.stage, "ro"), 0o500);
      const outside = join(b.dir, "srv", "data");
      put(outside, `${MOVE_IN_DIR}/${MOVE_IN_STAGE}/a.txt`, "old data");
      writeMoveInOutside(b.home, {
        staged: [outside],
        created: [join(b.dir, "srv"), outside],
      });

      expect(endMoveInForLockdown({ stateRoot: b.root, home: b.home })).toBe(
        "ended",
      );
      expect({
        text,
        state: readdirSync(b.root).filter((n) =>
          n.startsWith(MOVE_IN_STATE_FILE),
        ),
        // The big removal is the last step of the lock, on its own.
        copy: existsSync(b.stage),
      }).toEqual({ text, state: [], copy: true });

      removeEndedMoveIn({ stateRoot: b.root, home: b.home });
      expect({
        text,
        copy: existsSync(b.moveIn),
        outside: existsSync(join(b.dir, "srv")),
        memory: readFileSync(join(b.root, "memory.md"), "utf8"),
      }).toEqual({ text, copy: false, outside: false, memory: "fresh memory" });

      expect(endMoveInForLockdown({ stateRoot: b.root, home: b.home })).toBe(
        "none",
      );
      removeEndedMoveIn({ stateRoot: b.root, home: b.home });
      expect(existsSync(b.moveIn)).toBe(false);
    }
  });

  it("keeps the report of a move that ended, and the fresh office set aside", () => {
    const b = bed();
    pendSwap(b);
    expect(swap(b).kind).toBe("swapped");
    const moved = readMovedIn(b.root);
    expect(moved).not.toBeNull();
    const aside = snap(b.aside);
    put(b.root, `${MOVE_IN_STATE_FILE}.tmp`, stateOf("swapping"));

    endMoveInForLockdown({ stateRoot: b.root, home: b.home });
    removeEndedMoveIn({ stateRoot: b.root, home: b.home });
    expect(readMovedIn(b.root)).toEqual(moved);
    expect(snap(b.aside)).toEqual(aside);
    expect(existsSync(join(b.root, `${MOVE_IN_STATE_FILE}.tmp`))).toBe(false);
  });

  it("with swap.json, in every state of it, the copy waits: only its sign-ins leave it, and a second lock changes nothing", () => {
    for (const text of ["pending", "half done", "unreadable"] as const) {
      // A state root deeper in the home.
      const b = bed("move", "srv/office");
      pendSwap(b);
      if (text === "half done")
        writeFileSync(
          swapFile(b),
          JSON.stringify({
            ...JSON.parse(readFileSync(swapFile(b), "utf8")),
            ops: [],
          }),
        );
      if (text === "unreadable") writeFileSync(swapFile(b), "{not json");
      const pending = readFileSync(swapFile(b), "utf8");
      const old = join(b.stage, "srv/office");
      expect(signInsIn(old)).toEqual([...QUARANTINED_FILES]);
      const files = (root: string) =>
        Object.fromEntries(
          Object.entries(snap(root)).filter(([, v]) => v !== "dir"),
        );
      const kept = files(b.stage);
      for (const name of QUARANTINED_FILES) delete kept[`srv/office/${name}`];

      for (const lock of [1, 2]) {
        const result = endMoveInForLockdown({
          stateRoot: b.root,
          home: b.home,
        });
        removeEndedMoveIn({ stateRoot: b.root, home: b.home });
        const out = join(b.aside, MOVE_IN_FROM_STAGE, "srv/office");
        expect({
          text,
          lock,
          result,
          state: existsSync(join(b.root, MOVE_IN_STATE_FILE)),
          swapFile: readFileSync(swapFile(b), "utf8"),
          copy: files(b.stage),
          setAside: signInsIn(out).map((n) =>
            readFileSync(join(out, n), "utf8"),
          ),
        }).toEqual({
          text,
          lock,
          result: "waits",
          state: false,
          swapFile: pending,
          copy: kept,
          setAside: QUARANTINED_FILES.map((n) => `old ${n}`),
        });
      }
    }
  });

  it("takes a sign-in file that is a link out of the copy, also one that leads nowhere until the swap", () => {
    const b = bed();
    pendSwap(b);
    const tokens = join(b.stage, ".isomux/api-tokens.json");
    rmSync(tokens);
    put(b.stage, "keys/tokens.json", "old tokens");
    symlinkSync(join(b.home, "keys/tokens.json"), tokens);
    // The condition of this test.
    expect(existsSync(tokens)).toBe(false);

    mark(b);
    effects(b);
    unlockStateMarker(b.root, NOW);
    expect(swap(b).kind).toBe("swapped");
    expect(existsSync(join(b.home, "keys/tokens.json"))).toBe(true);
    expect(signInsIn(b.root)).toEqual([]);
  });

  it("throws when a sign-in cannot leave the copy, so that an unlock can refuse", () => {
    const b = bed();
    pendSwap(b);
    writeFileSync(b.aside, "a file in the way");
    expect(() =>
      endMoveInForLockdown({ stateRoot: b.root, home: b.home }),
    ).toThrow();
  });
});

// ---- the lock at any point of the swap ----

describe("a swap that a lock found, after the unlock", () => {
  for (const kind of ["move", "copy"] as const)
    it(`puts the old office in place with no sign-in, wherever the lock cut it (${kind})`, () => {
      const steps: string[] = [];
      const first = bed(kind);
      pendSwap(first, kind);
      expect(swap(first, (s) => steps.push(s)).kind).toBe("swapped");
      if (kind === "move")
        // The condition: without a lock a sign-in of the old office goes live.
        expect(signInsIn(first.root)).toContain("api-tokens.json");
      expect(steps).toContain("in .isomux/office.sqlite");
      const CUT = new Error("cut");
      for (const at of steps) {
        const b = bed(kind);
        pendSwap(b, kind);
        expect(() =>
          swap(b, (s) => {
            if (s === at) throw CUT;
          }),
        ).toThrow(CUT);

        mark(b);
        effects(b);
        // Another locked boot.
        expect(swap(b).kind).toBe("none");
        effects(b);
        unlockStateMarker(b.root, NOW);
        const r = swap(b);
        if (r.kind !== "swapped")
          throw new Error(`cut at ${at}: ${JSON.stringify(r)}`);

        const text = (rel: string) => readFileSync(join(b.home, rel), "utf8");
        expect({
          at,
          signIns: signInsIn(b.root),
          database: dbValue(join(b.root, "office.sqlite")),
          memory: text(".isomux/memory.md"),
          users: Object.keys(JSON.parse(text(".isomux/users.json"))).sort(),
          id: text(".isomux/office-id"),
          swapFile: existsSync(swapFile(b)),
          moved: readMovedIn(b.root) !== null,
          locked: existsSync(join(b.root, LOCK_MARKER_FILE)),
          ...(kind === "move"
            ? {
                secrets: text(".isomux/secrets/office.json"),
                project: text("docs/api-tokens.json"),
              }
            : {}),
        }).toEqual({
          at,
          signIns: [],
          database: "old",
          memory: "old memory",
          users: ["u-new", "u-old"],
          id: "aaaaaaaaaaaa\n",
          swapFile: false,
          moved: true,
          locked: false,
          ...(kind === "move"
            ? { secrets: "old secrets", project: "a project's file" }
            : {}),
        });
      }
    });
});

// ---- the lock while the move-in runs in this process ----

const DONE = "/api/move/done";
const STATUS = "/api/move/status";
const BATCH = "/api/move/batch";
const PREFLIGHT_JOB = "/api/move/preflight/:id";

type Hook = (send: () => Promise<Response>) => Promise<Response>;

function pair(opts: Parameters<typeof oldOffice>[1] = {}) {
  moveInBed.dir = mkdtempSync(join(tmpdir(), "move-in-lock-"));
  const o = oldOffice("old", opts);
  writeUsers(o.root, [{ id: "u-old", name: "Riley", role: "owner" }]);
  const hooks: Record<string, Hook | undefined> = {};
  const n = newOffice(o, {
    fetch: (url, init) => {
      const path = new URL(url).pathname.replace(
        /^(\/api\/move\/preflight\/).+/,
        "$1:id",
      );
      const send = () => o.fetch(url, init);
      return hooks[path]?.(send) ?? send();
    },
  });
  writeUsers(n.root, [{ id: OWNER.id, name: OWNER.name, role: "owner" }]);
  return { o, n, hooks };
}

async function staged() {
  const p = pair();
  expect((await toEnd(p.o, p.n)).phase).toBe("staged");
  return p;
}

const stateFile = (n: NewOffice) => join(n.root, MOVE_IN_STATE_FILE);
const left = (n: NewOffice) => ({
  state: existsSync(stateFile(n)),
  swapFile: existsSync(swapFileOf(n)),
  copy: existsSync(join(n.home, MOVE_IN_DIR)),
});
const NOTHING = { state: false, swapFile: false, copy: false };

describe("the lock while the move-in runs", () => {
  it("before done: Finish refuses, the old office never gets a done and stays open to a cancel, and nothing is restarted", async () => {
    const { o, n } = await staged();
    const before = readFileSync(stateFile(n), "utf8");
    // Finish is in its dry run.
    const finish = finishAs(n);
    n.moveIn.endForLock();
    expect((await finish).ok).toBe(false);
    expect({
      done: o.log.filter((c) => c.path === DONE).length,
      old: o.state(),
      swapFile: existsSync(swapFileOf(n)),
      state: readFileSync(stateFile(n), "utf8"),
      restarts: n.restarts.n,
    }).toEqual({
      done: 0,
      old: "move",
      swapFile: false,
      state: before,
      restarts: 0,
    });
    effects(n);
    expect(left(n)).toEqual(NOTHING);
  });

  for (const answer of ["done answers", "the answer of done is lost"] as const)
    it(`after done, when ${answer}: the copy of the MOVED office waits, with no session on the disk`, async () => {
      const { o, n, hooks } = await staged();
      let before = "";
      hooks[DONE] = async (send) => {
        const res = await send();
        before = readFileSync(stateFile(n), "utf8");
        n.moveIn.endForLock();
        if (answer === "done answers") return res;
        throw new TypeError("connection lost");
      };
      await finishAs(n);
      expect({
        old: o.state(),
        swapFile: existsSync(swapFileOf(n)),
        // No write of the state file after the lock.
        state: readFileSync(stateFile(n), "utf8") === before,
      }).toEqual({ old: "moved", swapFile: true, state: true });

      effects(n);
      expect(left(n)).toEqual({ state: false, swapFile: true, copy: true });
      expect(
        readFileSync(join(stageOf(n), ".isomux/agents.json"), "utf8"),
      ).toBe('{"agents":[]}\n');
    });

  it("when the copy is gone before done answers, whatever it answers: no swap.json over an empty copy, and no state file", async () => {
    const rows: [string, "moved" | "move", Hook][] = [
      ["answers", "moved", (send) => send()],
      [
        "is lost",
        "moved",
        async (send) => {
          await send();
          throw new TypeError("connection lost");
        },
      ],
      [
        "never arrives",
        "move",
        async () => {
          throw new TypeError("connection refused");
        },
      ],
    ];
    for (const [name, old, hook] of rows) {
      const { o, n, hooks } = await staged();
      hooks[DONE] = async (send) => {
        const res = hook(send);
        await res.catch(() => {});
        n.moveIn.endForLock();
        effects(n);
        return res;
      };
      const asked = { n: 0 };
      hooks[STATUS] = (send) => {
        asked.n++;
        return send();
      };
      await finishAs(n);
      expect({ name, old: o.state(), asked: asked.n, ...left(n) }).toEqual({
        name,
        old,
        asked: name === "answers" ? 0 : 1,
        ...NOTHING,
      });
      await cleanupMoveInHarness();
    }
  });

  for (const [name, live, path] of [
    ["the preflight", false, PREFLIGHT_JOB],
    ["the live pass", true, BATCH],
    ["the final copy", false, BATCH],
  ] as const)
    it(`during ${name}: the job ends, asks the old office nothing more, and writes nothing back`, async () => {
      const { o, n, hooks } = pair({ live });
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      moveInBed.cleanups.push(() => release());
      const held = { n: 0 };
      const holdPath = () => {
        hooks[path] = async (send) => {
          held.n++;
          await gate;
          return send();
        };
      };
      if (name === "the final copy") {
        const preflightId = await toConfirm(o, n);
        await n.moveIn.settled();
        holdPath();
        expect((await n.moveIn.lock({ preflightId, by: OWNER })).ok).toBe(true);
      } else {
        holdPath();
        expect((await n.moveIn.start({ code: o.mint(), by: OWNER })).ok).toBe(
          true,
        );
      }
      await waitFor(() => held.n > 0);
      expect(held.n).toBeGreaterThan(0);

      n.moveIn.endForLock();
      effects(n);
      const asked = { held: held.n, log: o.log.length };
      release();
      await n.moveIn.settled();
      expect({ name, ...left(n) }).toEqual({ name, ...NOTHING });
      expect({ name, held: held.n }).toEqual({ name, held: asked.held });
      // Only the held requests themselves went on.
      expect(o.log.length - asked.log).toBeLessThanOrEqual(asked.held);
    });
});
