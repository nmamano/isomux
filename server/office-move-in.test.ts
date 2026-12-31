// The new office's side of an office move (task 78733adf, slice 2b): the
// freshness check, and the whole move-in run against the REAL old office in
// the same process - the front door (redeem, preflight, lock, status) while
// it is paired, the MOVE-locked server's pull routes once it is locked - over
// an injected fetch, so the pull needs no port.
//
// The [R] conditions here: the new box checks free space (blocks and inodes)
// before the first batch; the lock is sent only on the owner's yes (lock());
// the copy is checked from the trailers; slice 2b ends at `staged` and never
// sends `done` (design round D1), so the old office stays in MOVE.

import { afterEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import {
  MOVE_STATE_FILE,
  parseMoveCode,
  type MoveBoxInfo,
} from "./office-move.ts";
import { compareMoveWalkOrder, walkMoveManifest } from "./office-move-pull.ts";
import {
  checkMoveInFresh,
  MOVE_IN_STATE_FILE,
  type MoveInBox,
  type MoveInDeps,
  type MoveInFreshInput,
  type MoveInMovedState,
  type MoveInStatfs,
  type MoveInStatus,
} from "./office-move-in.ts";
import {
  MOVE_IN_DIR,
  MOVE_IN_LEDGER,
  MOVE_IN_STAGE,
  readMoveLedger,
} from "./office-move-stage.ts";
import type {
  MoveOldOfficeLocked,
  MoveOutsideFolders,
} from "../shared/office-move.ts";
import {
  MOVE_IN_OUTSIDE_FILE,
  readMoveInOutside,
} from "./office-move-outside.ts";
import { type MoveInReport } from "./office-move-swap.ts";
import {
  ORIGIN,
  OWNER,
  FILE_MTIME,
  moveInBed,
  cleanupMoveInHarness,
  waitFor,
  TERMINAL,
  waitPhase,
  type OldOffice,
  rnd,
  bodyText,
  oldOffice,
  type NewOffice,
  ROOMY,
  harnessFolderFs,
  newOffice,
  SEEDED,
  stageOf,
  paths,
  errCode,
  toConfirm,
  toEnd,
  REQ_ORIGIN,
  writeUsers,
  swapFileOf,
  readSwap,
  finishAs,
  liveOf,
  liveReady,
} from "./test-support/office-move-in-harness.ts";

const STATE_ROOT_CODES = ["state_root_outside_home", "state_root_differs"];
// Each wait below ends in an assertion well before this: a broken move-in
// fails on what it got wrong, not on the runner's timeout.
setDefaultTimeout(30_000);

afterEach(cleanupMoveInHarness);

// ---- the tree compare ----

interface Seen {
  t: "f" | "d" | "l";
  mode?: number;
  sha?: string;
  mtime?: number;
  target?: string;
}

/** What the move must carry, read from a home or a stage. */
function tree(root: string, skip: (rel: string) => boolean): Map<string, Seen> {
  const out = new Map<string, Seen>();
  const visit = (rel: string) => {
    for (const name of readdirSync(rel ? join(root, rel) : root)) {
      const r = rel ? `${rel}/${name}` : name;
      if (skip(r)) continue;
      const abs = join(root, r);
      const st = lstatSync(abs);
      if (st.isSymbolicLink())
        out.set(r, { t: "l", target: readlinkSync(abs) });
      else if (st.isDirectory()) {
        out.set(r, { t: "d", mode: st.mode & 0o1777 });
        visit(r);
      } else if (r.endsWith(".sqlite")) out.set(r, { t: "f" });
      else
        out.set(r, {
          t: "f",
          mode: st.mode & 0o1777,
          sha: createHash("sha256").update(readFileSync(abs)).digest("hex"),
          mtime: st.mtimeMs,
        });
    }
  };
  visit("");
  return out;
}

// The old office's own move files are not part of the copy; nor is a cache,
// nor a SQLite side file (it moves inside its database's snapshot).
const oldSkip = (r: string) =>
  /\.sqlite-(wal|shm|journal)$/.test(r) ||
  r === ".cache" ||
  r.startsWith(".cache/") ||
  // Slice 3: bound to the old box, so it stays there.
  r === ".ssh/authorized_keys" ||
  (r.startsWith(".isomux/") &&
    r !== ".isomux/agents.json" &&
    r !== ".isomux/secrets" &&
    r !== ".isomux/secrets/office.json");

const rows = (path: string) => {
  const db = new Database(path, { readonly: true });
  try {
    return (db.query("SELECT count(*) AS n FROM t").get() as { n: number }).n;
  } finally {
    db.close();
  }
};

// ---- the tests ----

describe("checkMoveInFresh", () => {
  const base: MoveInFreshInput = {
    users: [{ role: "owner" }],
    agents: SEEDED.map((a) => ({ ...a })),
    seededAgents: SEEDED,
    apps: 0,
    tasks: 0,
  };
  const kinds = (r: ReturnType<typeof checkMoveInFresh>) =>
    r.fresh ? [] : r.reasons.map((x) => x.kind).sort();
  const countOf = (r: ReturnType<typeof checkMoveInFresh>, kind: string) =>
    r.fresh ? 0 : (r.reasons.find((x) => x.kind === kind)?.count ?? 0);

  it("a new office is fresh: the installer owner, the seeded agents or fewer, no apps, no tasks", () => {
    expect(checkMoveInFresh(base)).toEqual({ fresh: true });
    expect(checkMoveInFresh({ ...base, agents: base.agents.slice(1) })).toEqual(
      { fresh: true },
    );
  });

  it("names each rule that fails, with a count", () => {
    const madeAgent = checkMoveInFresh({
      ...base,
      agents: [...base.agents, { name: "Helper", roomId: "welcome" }],
    });
    // A seeded name in another room is an agent the owner made.
    const movedSeed = checkMoveInFresh({
      ...base,
      agents: [{ name: "Receptionist", roomId: "welcome" }],
    });
    const member = checkMoveInFresh({
      ...base,
      users: [{ role: "owner" }, { role: "member" }],
    });
    const noOwner = checkMoveInFresh({ ...base, users: [{ role: "member" }] });
    const apps = checkMoveInFresh({ ...base, apps: 2 });
    const tasks = checkMoveInFresh({ ...base, tasks: 3 });
    const all = checkMoveInFresh({
      users: [{ role: "owner" }, { role: "owner" }],
      agents: [{ name: "Helper", roomId: "r" }],
      seededAgents: SEEDED,
      apps: 1,
      tasks: 1,
    });
    expect({
      madeAgent: [kinds(madeAgent), countOf(madeAgent, "agents")],
      movedSeed: [kinds(movedSeed), countOf(movedSeed, "agents")],
      member: kinds(member),
      noOwner: kinds(noOwner),
      apps: [kinds(apps), countOf(apps, "apps")],
      tasks: [kinds(tasks), countOf(tasks, "tasks")],
      all: kinds(all),
    }).toEqual({
      madeAgent: [["agents"], 1],
      movedSeed: [["agents"], 1],
      member: ["users"],
      noOwner: ["users"],
      apps: [["apps"], 2],
      tasks: [["tasks"], 3],
      all: ["agents", "apps", "tasks", "users"],
    });
    expect(countOf(member, "users")).toBeGreaterThan(0);
  });

  it("gives counts, never names", () => {
    const r = checkMoveInFresh({
      ...base,
      agents: [{ name: "Secret Project Bot", roomId: "r" }],
    });
    expect(JSON.stringify(r)).not.toContain("Secret Project Bot");
  });
});

describe("the move-in, start to staged, against the real old office", () => {
  it("pairs, shows the old office's preflight, locks on the owner's yes, pulls, checks, and stops at staged: the old office stays locked and gets no done", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const n = newOffice(o);
    const code = o.mint();
    const parts = parseMoveCode(code)!;

    const started = await n.moveIn.start({ code, by: OWNER });
    expect(started).toMatchObject({ ok: true, status: 202 });
    const confirm = await waitPhase(n.moveIn, ["confirm", "failed"]);
    expect(confirm.phase).toBe("confirm");
    // The owner sees the old office's preflight on this box.
    const pf = (confirm as { preflight?: Record<string, unknown> }).preflight;
    expect(Array.isArray(pf?.turnsInFlight)).toBe(true);
    expect(typeof pf?.sizes).toBe("object");
    // Nothing locked before the owner's yes.
    expect(o.state()).toBe("paired");
    expect(paths(o, "/api/move/lock")).toBe(0);

    const redeem = o.log.find((c) => c.path === "/api/move/redeem")!;
    expect(JSON.parse(redeem.body!).newBox).toEqual(o.box);

    const locked = await n.moveIn.lock({
      preflightId: (confirm as { preflightId: string }).preflightId,
      by: OWNER,
    });
    expect(locked).toMatchObject({ ok: true, status: 202 });
    const end = await waitPhase(n.moveIn, [...TERMINAL], 15_000);
    expect({
      phase: end.phase,
      error: (end as { error?: unknown }).error,
    }).toEqual({
      phase: "staged",
      error: undefined,
    });

    // The copy: every entry of the old home in scope, as it was; setuid and
    // setgid dropped; nothing else in the stage.
    const want = tree(o.home, oldSkip);
    for (const [, s] of want) if (s.mode !== undefined) s.mode &= ~0o6000;
    const got = tree(stageOf(n), () => false);
    expect([...got.keys()].sort()).toEqual([...want.keys()].sort());
    expect(Object.fromEntries(got)).toEqual(Object.fromEntries(want));
    // The condition of the SQLite check: the snapshot is not the live size.
    const liveSize = lstatSync(join(o.home, "data/app.sqlite")).size;
    const stagedDb = join(stageOf(n), "data/app.sqlite");
    expect(lstatSync(stagedDb).size).not.toBe(liveSize);
    expect(rows(stagedDb)).toBe(rows(join(o.home, "data/app.sqlite")));

    // D1: no done in 2b; the old office stays in MOVE.
    expect(paths(o, "/api/move/done")).toBe(0);
    expect(o.state()).toBe("move");
    expect(n.audits).toEqual(["office.moveInStaged"]);

    // D6: every request goes to the old origin and refuses a redirect.
    expect(o.log.filter((c) => !c.url.startsWith(`${ORIGIN}/`))).toEqual([]);
    expect(
      o.log.filter((c) => c.redirect !== "error").map((c) => c.path),
    ).toEqual([]);
    // Free space was read on this home before the pull.
    expect(n.statfsPaths.length).toBeGreaterThan(0);
    expect(n.statfsPaths.every((p) => p.startsWith(n.home))).toBe(true);

    // D8: the status never carries the session, the key or the code.
    expect(o.sessions.length).toBe(1);
    for (const s of [confirm, n.moveIn.status()]) {
      const text = JSON.stringify(s);
      expect(text).not.toContain(parts.key);
      expect(text).not.toContain(parts.token);
      expect(text).not.toContain(o.sessions[0]);
    }
  });
});

describe("before the redeem", () => {
  it("refuses an office that is not fresh: 409 office_not_fresh with the reasons, and no request to the old office", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const n = newOffice(o);
    n.fresh.apps = 1;
    const a = await n.moveIn.start({ code: o.mint(), by: OWNER });
    expect({ ok: a.ok, status: a.status, code: errCode(a) }).toEqual({
      ok: false,
      status: 409,
      code: "office_not_fresh",
    });
    expect(JSON.stringify(a)).toContain("apps");
    expect(o.log).toEqual([]);
    expect(o.state()).toBe("code");
    expect(n.moveIn.status().phase).toBe("none");
  });

  it("refuses a code that does not parse with 400 and no request", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const n = newOffice(o);
    const a = await n.moveIn.start({ code: "not a move code", by: OWNER });
    expect({ ok: a.ok, status: a.status, code: errCode(a) }).toEqual({
      ok: false,
      status: 400,
      code: "move_code_malformed",
    });
    expect(o.log).toEqual([]);
  });

  it("refuses when this office's own state root is a link or outside its home, with no request", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const link = join(o.home, ".isomux-link");
    symlinkSync(o.root, link);
    const outside = join(moveInBed.dir, "outside-state");
    mkdirSync(outside);
    const results = [];
    for (const stateRoot of [link, outside]) {
      const n = newOffice(o, {
        name: `new-${results.length}`,
        ours: () => ({ ...o.box, stateRoot }),
      });
      const a = await n.moveIn.start({ code: o.mint(), by: OWNER });
      results.push({
        ok: a.ok,
        status: a.status,
        known: STATE_ROOT_CODES.includes(errCode(a) ?? ""),
      });
    }
    expect(results).toEqual([
      { ok: false, status: 409, known: true },
      { ok: false, status: 409, known: true },
    ]);
    expect(o.log).toEqual([]);
  });

  it("passes the old office's refusal through with both boxes, and the code stays usable", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    // This box runs an older release than the old office.
    const n = newOffice(o, {
      ours: () => ({ ...o.box, release: "v2026.1.1", commit: "b".repeat(40) }),
    });
    const a = await n.moveIn.start({ code: o.mint(), by: OWNER });
    expect({ ok: a.ok, status: a.status, code: errCode(a) }).toEqual({
      ok: false,
      status: 409,
      code: "release_older",
    });
    const extra = (a as { extra?: Record<string, unknown> }).extra;
    expect(extra?.ours).toEqual(o.box);
    expect(o.state()).toBe("code");
    expect(n.moveIn.status().phase).toBe("none");
  });

  // D11: an old office that does not check the state root (or names none)
  // is refused by this box after the pair; nothing goes on from there.
  it("refuses a redeem answer with no state root, or another one, and starts no preflight", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const results = [];
    const variants = [
      (b: MoveBoxInfo) =>
        Object.fromEntries(
          Object.entries(b).filter(([k]) => k !== "stateRoot"),
        ),
      (b: MoveBoxInfo) => ({ ...b, stateRoot: join(b.homePath, ".other") }),
      // Slice 2c-1: no officeUnit key (an older release).
      (b: MoveBoxInfo) =>
        Object.fromEntries(
          Object.entries(b).filter(([k]) => k !== "officeUnit"),
        ),
      // The swap moves the paths the old office's unit names: a name or a
      // file that leaves the unit folders is refused.
      (b: MoveBoxInfo) => ({
        ...b,
        officeUnit: { name: "..", fragmentPath: null },
      }),
      (b: MoveBoxInfo) => ({
        ...b,
        officeUnit: { name: ".", fragmentPath: null },
      }),
      (b: MoveBoxInfo) => ({
        ...b,
        officeUnit: {
          name: "isomux.service",
          fragmentPath: `${b.homePath}/.config/systemd/user/../../../../victim`,
        },
      }),
      (b: MoveBoxInfo) => ({
        ...b,
        officeUnit: {
          name: "isomux.service",
          fragmentPath: ".config/systemd/user/isomux.service",
        },
      }),
    ];
    for (const office of variants) {
      // One old office each: the first one stays paired.
      const o = oldOffice(`old-${results.length}`);
      const n = newOffice(o, {
        name: `new-${results.length}`,
        fetch: async (url, init) => {
          const res = await o.fetch(url, init);
          if (!url.endsWith("/api/move/redeem") || res.status !== 200)
            return res;
          const body = (await res.json()) as { office: MoveBoxInfo };
          return Response.json({ ...body, office: office(body.office) });
        },
      });
      const before = paths(o, "/api/move/preflight");
      const a = await n.moveIn.start({ code: o.mint(), by: OWNER });
      await n.moveIn.settled();
      results.push({
        ok: a.ok,
        preflights: paths(o, "/api/move/preflight") - before,
        phase: ["none", "failed"].includes(n.moveIn.status().phase),
      });
    }
    expect(results).toEqual(
      variants.map(() => ({ ok: false, preflights: 0, phase: true })),
    );
  });

  it("slice 2c-1: refuses a start when the office unit does not restart by itself, before the redeem", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const n = newOffice(o, { box: { restartPolicy: "on-failure" } });
    const a = await n.moveIn.start({ code: o.mint(), by: OWNER });
    expect([a.ok, errCode(a)]).toEqual([false, "restart_policy"]);
    expect(o.log.length).toBe(0);
    expect(o.state()).not.toBe("paired");
  });

  it("D9: two starts at the same time: one 202, one 409 move_in_running, one redeem", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const n = newOffice(o, {
      fetch: async (url, init) => {
        await Bun.sleep(20);
        return o.fetch(url, init);
      },
    });
    const code = o.mint();
    const [a, b] = await Promise.all([
      n.moveIn.start({ code, by: OWNER }),
      n.moveIn.start({ code, by: OWNER }),
    ]);
    expect(
      [
        { status: a.status, code: errCode(a) },
        { status: b.status, code: errCode(b) },
      ].sort((x, y) => x.status - y.status),
    ).toEqual([
      { status: 202, code: null },
      { status: 409, code: "move_in_running" },
    ]);
    expect(paths(o, "/api/move/redeem")).toBe(1);
  });

  it("D6: a redeem that never answers fails within the request limit", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const n = newOffice(o, {
      timing: { requestMs: 200 },
      fetch: (_url, init) =>
        new Promise((_, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    });
    const t0 = performance.now();
    const a = await Promise.race([
      n.moveIn.start({ code: o.mint(), by: OWNER }),
      Bun.sleep(3_000).then(() => "hung" as const),
    ]);
    expect(a === "hung" ? "hung" : a.ok).toBe(false);
    expect(performance.now() - t0).toBeLessThan(3_000);
  });

  it("D6: a JSON answer over the cap is not read: the move-in fails before confirm", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const n = newOffice(o, {
      limits: { jsonMaxBytes: 64 * 1024 },
      fetch: async (url, init) => {
        const res = await o.fetch(url, init);
        if (!/\/api\/move\/preflight\/[^/]+$/.test(new URL(url).pathname))
          return res;
        const body = (await res.json()) as Record<string, unknown>;
        return Response.json({ ...body, pad: "x".repeat(200 * 1024) });
      },
    });
    const a = await n.moveIn.start({ code: o.mint(), by: OWNER });
    const s = a.ok
      ? await waitPhase(n.moveIn, ["confirm", "failed"])
      : n.moveIn.status();
    expect(s.phase === "confirm").toBe(false);
    expect(o.state()).toBe("paired");
  });
});

describe("the lock", () => {
  it("checks freshness again: an app made since the start refuses, and nothing is sent", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const n = newOffice(o);
    const preflightId = await toConfirm(o, n);
    n.fresh.apps = 1;
    const a = await n.moveIn.lock({ preflightId, by: OWNER });
    expect({ status: a.status, code: errCode(a) }).toEqual({
      status: 409,
      code: "office_not_fresh",
    });
    expect(paths(o, "/api/move/lock")).toBe(0);
    expect(o.state()).toBe("paired");
  });

  it("passes the old office's turns_changed through, and the old office stays paired", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const n = newOffice(o);
    const preflightId = await toConfirm(o, n);
    o.turns.push({ agentId: "a1", name: "Builder", roomName: "Lab" });
    const a = await n.moveIn.lock({ preflightId, by: OWNER });
    expect({ status: a.status, code: errCode(a) }).toEqual({
      status: 409,
      code: "turns_changed",
    });
    expect(o.state()).toBe("paired");
    expect(n.moveIn.status().phase).toBe("confirm");
  });

  it("the pull again is refused before the lock, and never sends one", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const n = newOffice(o);
    await toConfirm(o, n);
    const a = await n.moveIn.retryPull({ by: OWNER });
    expect(a.ok).toBe(false);
    expect(a.status).toBe(409);
    await n.moveIn.settled();
    expect(paths(o, "/api/move/lock")).toBe(0);
    expect(o.state()).toBe("paired");
  });
});

// D5: blocks and inodes, before the first batch.
describe("the free-space check", () => {
  async function manifestSummary(o: OldOffice) {
    const tmp = join(moveInBed.dir, "summary.ndjson");
    const s = await walkMoveManifest(o.scope, tmp);
    rmSync(tmp);
    return s;
  }

  it("counts whole blocks: enough bytes but too few blocks fails no_space before any batch; the retry with room gives staged", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const n = newOffice(o);
    const sum = await manifestSummary(o);
    const bsize = 64 * 1024 * 1024;
    const bytesNeed = sum.totalBytes + Math.max(sum.totalBytes * 0.1, 2 ** 30);
    // Enough for the byte sum and its margin, short of one block per file.
    n.statfs.value = {
      bavail: Math.ceil(bytesNeed / bsize) + 2,
      bsize,
      ffree: 1e9,
    };
    const end = await toEnd(o, n);
    expect({
      phase: end.phase,
      code: (end as { error?: { code: string } }).error?.code,
      retryable: (end as { retryable?: boolean }).retryable,
    }).toEqual({ phase: "failed", code: "no_space", retryable: true });
    expect(paths(o, "/api/move/batch")).toBe(0);
    expect(o.state()).toBe("move");

    n.statfs.value = { ...ROOMY };
    const again = await n.moveIn.retryPull({ by: OWNER });
    expect(again.ok).toBe(true);
    const s = await waitPhase(n.moveIn, [...TERMINAL], 15_000);
    expect(s.phase).toBe("staged");
  });

  it("counts inodes: free inodes equal to the entries fails no_space before any batch", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const n = newOffice(o);
    const sum = await manifestSummary(o);
    n.statfs.value = { ...ROOMY, ffree: sum.entries };
    const end = await toEnd(o, n);
    expect({
      phase: end.phase,
      code: (end as { error?: { code: string } }).error?.code,
    }).toEqual({ phase: "failed", code: "no_space" });
    expect(paths(o, "/api/move/batch")).toBe(0);
  });
});

/** A fetch that changes the answers of the batch route. */
function batchFetch(
  o: OldOffice,
  change: (res: Response, nth: number) => Response | Promise<Response>,
): MoveInDeps["fetch"] {
  let nth = 0;
  return async (url, init) => {
    const res = await o.fetch(url, init);
    if (new URL(url).pathname !== "/api/move/batch" || res.status !== 200)
      return res;
    return change(res, nth++);
  };
}

/** The first half of a body, then `end` (close, error or stall). The
 *  whole body is read first, so the cut always falls inside it. */
async function cut(
  res: Response,
  end: "close" | "error" | "stall",
): Promise<Response> {
  const all = new Uint8Array(await res.arrayBuffer());
  const half = all.subarray(0, Math.floor(all.length / 2));
  let sent = false;
  const body = new ReadableStream<Uint8Array>({
    async pull(c) {
      if (!sent) {
        sent = true;
        c.enqueue(half);
        return;
      }
      if (end === "close") c.close();
      else if (end === "error") c.error(new Error("connection reset"));
      else await new Promise(() => {});
    },
  });
  return new Response(body, { status: res.status, headers: res.headers });
}

describe("a batch that fails", () => {
  for (const end of ["close", "error", "stall"] as const)
    it(`runs again when its stream ends early (${end}), and the copy is whole`, async () => {
      moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
      const o = oldOffice();
      const cuts = { n: 0 };
      const n = newOffice(o, {
        // Only the stall waits for the limit.
        ...(end === "stall" ? { timing: { idleMs: 1_000 } } : {}),
        fetch: batchFetch(o, (res, nth) => {
          if (nth > 1) return res;
          cuts.n++;
          return cut(res, end);
        }),
      });
      const s = await toEnd(o, n);
      expect(cuts.n).toBe(2);
      expect(s.phase).toBe("staged");
      const want = tree(o.home, oldSkip);
      for (const [, v] of want) if (v.mode !== undefined) v.mode &= ~0o6000;
      expect(Object.fromEntries(tree(stageOf(n), () => false))).toEqual(
        Object.fromEntries(want),
      );
    });

  it("fails the pull (retryable) when one batch fails every attempt; no done, the old office stays locked", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const n = newOffice(o, {
      fetch: batchFetch(o, (res) => cut(res, "close")),
    });
    const s = await toEnd(o, n);
    expect({
      phase: s.phase,
      retryable: (s as { retryable?: boolean }).retryable,
    }).toEqual({ phase: "failed", retryable: true });
    expect(paths(o, "/api/move/done")).toBe(0);
    expect(o.state()).toBe("move");
  });

  // D6: a request past its time limit is aborted, not left open next to its
  // retry (each one holds a connection to the old office).
  it("a batch whose answer never starts is aborted at the request limit, and runs again", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const hung: AbortSignal[] = [];
    const n = newOffice(o, {
      timing: { requestMs: 300 },
      fetch: (url, init) => {
        if (new URL(url).pathname === "/api/move/batch" && hung.length === 0) {
          const signal = init.signal;
          if (!signal) throw new Error("a request with no signal");
          hung.push(signal);
          return new Promise((_, reject) =>
            signal.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError")),
            ),
          );
        }
        return o.fetch(url, init);
      },
    });
    const s = await toEnd(o, n);
    expect({
      phase: s.phase,
      held: hung.length,
      aborted: hung[0]?.aborted,
    }).toEqual({
      phase: "staged",
      held: 1,
      aborted: true,
    });
  });

  it("a fetch that throws ends in failed, never an unhandled error", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const n = newOffice(o, {
      fetch: (url, init) => {
        if (new URL(url).pathname === "/api/move/batch")
          throw new Error("boom");
        return o.fetch(url, init);
      },
    });
    const s = await toEnd(o, n);
    expect(s.phase).toBe("failed");
  });
});

describe("a file the old office cannot read", () => {
  it("gives incomplete with its path, is asked once more and no third time, and sends no done", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    mkdirSync(join(o.home, "secret"));
    writeFileSync(join(o.home, "secret/locked.txt"), "no");
    chmodSync(join(o.home, "secret/locked.txt"), 0o000);
    const n = newOffice(o);
    const s = await toEnd(o, n);
    expect(s.phase).toBe("incomplete");
    const result = (s as { result?: { missing: { path: string }[] } }).result;
    expect(result?.missing.map((m) => m.path)).toContain("secret/locked.txt");
    const asked = o.log.filter(
      (c) =>
        c.path === "/api/move/batch" && c.body?.includes("secret/locked.txt"),
    ).length;
    expect(asked).toBe(2);
    expect(paths(o, "/api/move/done")).toBe(0);
    expect(o.state()).toBe("move");
  });
});

/** A fetch that changes one file of the old office while it is copied:
 *  `before` runs before the k-th batch that asks for `path` (from 1) goes
 *  out, `during` while its bytes are on the way (LIVE_BYTES: far more than
 *  what the stream holds ahead of the reader). */
function onAsk(
  o: OldOffice,
  path: string,
  at: { before?: (k: number) => void; during?: (k: number) => void },
) {
  const asks: { state: string | null; whole: boolean }[] = [];
  const fetch: MoveInDeps["fetch"] = async (url, init) => {
    if (new URL(url).pathname !== "/api/move/batch") return o.fetch(url, init);
    const item = (
      JSON.parse(bodyText(init.body)!) as {
        items: { path: string; length?: number }[];
      }
    ).items.find((i) => i.path === path);
    if (!item) return o.fetch(url, init);
    const k = asks.push({
      state: o.state(),
      whole: item.length === undefined,
    });
    at.before?.(k);
    const res = await o.fetch(url, init);
    if (!at.during || !res.body) return res;
    const reader = res.body.getReader();
    let got = 0;
    let changed = false;
    return new Response(
      new ReadableStream<Uint8Array>({
        async pull(c) {
          const r = await reader.read();
          if (r.done) return c.close();
          got += r.value.byteLength;
          if (!changed && got > LIVE_BYTES / 8) {
            changed = true;
            at.during!(k);
          }
          c.enqueue(r.value);
        },
        cancel: () => reader.cancel(),
      }),
      { status: res.status, headers: res.headers },
    );
  };
  return { fetch, asks };
}
const LIVE_BYTES = 8 * 1024 * 1024;
// One batch holds such a file whole.
const LIVE_LIMITS = { batchBytes: 2 * LIVE_BYTES };

/** A new version of a file: other bytes and another mtime. */
function rewrite(file: string, version: number, size = LIVE_BYTES): void {
  writeFileSync(file, Buffer.alloc(size, version));
  const at = new Date(FILE_MTIME.getTime() + version * 1_000);
  utimesSync(file, at, at);
}

const resultOf = (s: MoveInStatus) => {
  const r = (
    s as { result?: { missing: { path: string }[]; changed: string[] } }
  ).result;
  return {
    phase: s.phase as string,
    missing: r?.missing.map((m) => m.path) ?? null,
    changed: r?.changed ?? null,
  };
};
const WHOLE: ReturnType<typeof resultOf> = {
  phase: "staged",
  missing: [],
  changed: [],
};

// Task d1716e79: something else still writes in the old home after the lock
// (a cron job, a shell). The final pass fetches such a file once more; when
// it changes again, the owner decides, as for a missing file.
describe("a file that changes during the copy", () => {
  it("changed while it was read, then not: fetched once more, staged as it is now, and nothing to tell the owner", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const file = join(o.home, "docs/live.bin");
    rewrite(file, 1);
    const w = onAsk(o, "docs/live.bin", {
      during: (k) => k === 1 && rewrite(file, 2),
    });
    const n = newOffice(o, { fetch: w.fetch, limits: LIVE_LIMITS });
    const s = await toEnd(o, n);
    expect(resultOf(s)).toEqual(WHOLE);
    expect(w.asks.length).toBe(2);
    expectStageIsOldHome(o, n);
  });

  it("changed at both reads: no third read; incomplete and named; finish needs the owner's yes, and the report keeps the name", async () => {
    let asks: unknown[] = [];
    const { o, n, s } = await stagedPair(
      { limits: LIVE_LIMITS },
      undefined,
      (old) => {
        const file = join(old.home, "docs/live.bin");
        rewrite(file, 1);
        const w = onAsk(old, "docs/live.bin", {
          during: (k) => rewrite(file, k + 1),
        });
        asks = w.asks;
        return w.fetch;
      },
    );
    expect(resultOf(s)).toEqual({
      phase: "incomplete",
      missing: [],
      changed: ["docs/live.bin"],
    });
    expect((s as { result?: { complete: boolean } }).result?.complete).toBe(
      false,
    );
    expect(asks.length).toBe(2);
    expect(n.audits).not.toContain("office.moveInStaged");

    const refused = await finishAs(n);
    expect(refused).toMatchObject({
      ok: false,
      status: 409,
      code: "copy_incomplete",
      extra: { missing: 0, changed: 1 },
    });
    expect(paths(o, "/api/move/done")).toBe(0);
    expect((await finishAs(n, true)).ok).toBe(true);
    const { missing, changed } = readSwap(n).inputs.report;
    expect({ missing, changed }).toEqual({
      missing: [],
      changed: ["docs/live.bin"],
    });
  });

  it("a write between two ranges of a big file, which no range sees: the file is fetched whole, in the size it has now", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const file = join(o.home, "big.bin");
    const w = onAsk(o, "big.bin", {
      before: (k) => k === 3 && rewrite(file, 9, 60_000),
    });
    const n = newOffice(o, { fetch: w.fetch, limits: { concurrency: 1 } });
    const s = await toEnd(o, n);
    // The condition: the change came between two ranges.
    expect(w.asks.slice(0, 4).map((a) => a.whole)).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect(resultOf(s)).toEqual(WHOLE);
    expect(w.asks.filter((a) => a.whole).length).toBe(1);
    expectStageIsOldHome(o, n);
  });

  for (const c of [
    {
      name: "a log that grows before each batch",
      before: (file: string) => appendFileSync(file, "one more line\n"),
      end: WHOLE,
    },
    {
      name: "a file that is gone and comes back",
      before: (file: string, k: number) =>
        k === 1 ? rmSync(file) : rewrite(file, k, 10),
      end: WHOLE,
    },
    {
      name: "a file that a link replaces",
      before: (file: string, k: number) => {
        if (k > 1) return;
        rmSync(file);
        symlinkSync("a.txt", file);
      },
      end: { phase: "incomplete", missing: ["docs/x.txt"], changed: [] },
    },
    {
      name: "a file that becomes a SQLite database",
      before: (file: string, k: number) => {
        if (k > 1) return;
        const db = new Database(file);
        db.run("CREATE TABLE t (id INTEGER PRIMARY KEY)");
        db.run("INSERT INTO t VALUES (1), (2)");
        db.close(true);
      },
      end: WHOLE,
      path: "docs/late.sqlite",
    },
  ])
    it(`after the manifest, ${c.name} never stops the move: one more fetch, then ${c.end.phase}`, async () => {
      moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
      const o = oldOffice();
      const path = c.path ?? "docs/x.txt";
      const file = join(o.home, path);
      writeFileSync(file, "");
      const w = onAsk(o, path, { before: (k) => c.before(file, k) });
      const n = newOffice(o, { fetch: w.fetch });
      const s = await toEnd(o, n);
      expect(resultOf(s)).toEqual(c.end);
      expect(w.asks.length).toBe(2);
      if (c.path) expect(rows(join(stageOf(n), path))).toBe(2);
      if (c.end === WHOLE) expectStageIsOldHome(o, n);
    });

  it("the live pass leaves it to the lock's pass: no second fetch, and the pass is not stopped", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice("old", { live: true });
    const w = onAsk(o, "docs/a.txt", {
      before: (k) =>
        k === 1 && appendFileSync(join(o.home, "docs/a.txt"), " and more"),
    });
    const n = newOffice(o, { fetch: w.fetch });
    await toConfirm(o, n);
    const preflightId = await liveReady(n);
    expect(w.asks.map((a) => a.state)).toEqual(["paired"]);
    expect((await n.moveIn.lock({ preflightId, by: OWNER })).ok).toBe(true);
    const s = await waitPhase(n.moveIn, [...TERMINAL], 15_000);
    expect(resultOf(s)).toEqual(WHOLE);
    expect(w.asks.map((a) => a.state)).toEqual(["paired", "move"]);
    expectStageIsOldHome(o, n);
  });
});

/** A fetch whose requests to `path` wait until released. */
function holding(o: OldOffice, path: string) {
  let release: (() => void) | null = null;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const held = { n: 0 };
  const fetch: MoveInDeps["fetch"] = async (url, init) => {
    if (new URL(url).pathname === path) {
      held.n++;
      await gate;
      throw new Error("the process is gone");
    }
    return o.fetch(url, init);
  };
  return { fetch, held, release: () => release!() };
}

// The pull job lives in the process. A restart is a second office on a copy
// of the first one's state file, while the first stays held (a dead process
// writes nothing more).
describe("a restart of the new office", () => {
  it("mid-pull gives failed (interrupted, retryable); the pull again wipes the stage and ends staged", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const h = holding(o, "/api/move/batch");
    const n1 = newOffice(o, { fetch: h.fetch });
    // Released before n1.settled() runs (the cleanups run in reverse).
    moveInBed.cleanups.push(h.release);
    const preflightId = await toConfirm(o, n1);
    expect((await n1.moveIn.lock({ preflightId, by: OWNER })).ok).toBe(true);
    await waitFor(() => h.held.n > 0);
    expect(n1.moveIn.status().phase).toBe("pulling");

    const n2Home = join(moveInBed.dir, "new2", "home");
    mkdirSync(join(n2Home, ".isomux"), { recursive: true });
    copyFileSync(
      join(n1.root, MOVE_IN_STATE_FILE),
      join(n2Home, ".isomux", MOVE_IN_STATE_FILE),
    );
    const junk = join(n2Home, MOVE_IN_DIR, MOVE_IN_STAGE, "junk.txt");
    mkdirSync(join(junk, ".."), { recursive: true });
    writeFileSync(junk, "left over");
    const n2 = newOffice(o, { name: "new2" });
    n2.moveIn.recoverAtBoot();
    const s = n2.moveIn.status();
    expect({
      phase: s.phase,
      code: (s as { error?: { code: string } }).error?.code,
      retryable: (s as { retryable?: boolean }).retryable,
    }).toEqual({ phase: "failed", code: "interrupted", retryable: true });

    expect((await n2.moveIn.retryPull({ by: OWNER })).ok).toBe(true);
    const end = await waitPhase(n2.moveIn, [...TERMINAL], 15_000);
    expect(end.phase).toBe("staged");
    expect(existsSync(junk)).toBe(false);
    expect(o.state()).toBe("move");
  });

  it("while the lock was in flight: the pull again finds the old office still paired and goes back to confirm, sending no lock", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const h = holding(o, "/api/move/lock");
    const n1 = newOffice(o, { fetch: h.fetch });
    moveInBed.cleanups.push(h.release);
    const preflightId = await toConfirm(o, n1);
    void n1.moveIn.lock({ preflightId, by: OWNER });
    await waitFor(() => h.held.n > 0);
    expect(n1.moveIn.status().phase).toBe("locking");

    const n2Home = join(moveInBed.dir, "new2", "home");
    mkdirSync(join(n2Home, ".isomux"), { recursive: true });
    copyFileSync(
      join(n1.root, MOVE_IN_STATE_FILE),
      join(n2Home, ".isomux", MOVE_IN_STATE_FILE),
    );
    const n2 = newOffice(o, { name: "new2" });
    n2.moveIn.recoverAtBoot();
    // The lock may still arrive, also while the old office says "paired".
    expect(n2.moveIn.status()).toMatchObject({
      phase: "failed",
      oldOfficeLocked: "maybe",
    });
    await n2.moveIn.retryPull({ by: OWNER });
    const s = await waitPhase(n2.moveIn, ["confirm", "staged", "failed"]);
    expect(s).toMatchObject({ phase: "confirm", oldOfficeLocked: "maybe" });
    expect(o.state()).toBe("paired");
  });
});

/** A fetch whose requests to `method path` wait until released, then go
 *  through. */
function gated(o: OldOffice, method: string, path: string) {
  let release: (() => void) | null = null;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const held = { n: 0 };
  const fetch: MoveInDeps["fetch"] = async (url, init) => {
    if (new URL(url).pathname === path && (init.method ?? "GET") === method) {
      held.n++;
      await gate;
    }
    return o.fetch(url, init);
  };
  return { fetch, held, release: () => release!() };
}

describe("the cancel", () => {
  // A cancel while the redeem or the preflight request is in flight: the
  // request that comes back after it must not bring the move-in back.
  it("during the redeem: nothing comes back after it, no preflight starts", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const g = gated(o, "POST", "/api/move/redeem");
    const n = newOffice(o, { fetch: g.fetch });
    moveInBed.cleanups.push(g.release);
    const started = n.moveIn.start({ code: o.mint(), by: OWNER });
    await waitFor(() => g.held.n > 0);
    expect((await n.moveIn.cancel({ by: OWNER })).ok).toBe(true);
    g.release();
    const a = await started;
    await n.moveIn.settled();
    expect({
      ok: a.ok,
      phase: n.moveIn.status().phase,
      file: existsSync(join(n.root, MOVE_IN_STATE_FILE)),
      preflights: paths(o, "/api/move/preflight"),
    }).toEqual({ ok: false, phase: "none", file: false, preflights: 0 });
  });

  it("during the preflight again: the move-in stays cancelled", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const n0 = newOffice(o);
    await toConfirm(o, n0);
    await n0.moveIn.settled();
    // The same state file, read by an office whose preflight start waits.
    const g = gated(o, "POST", "/api/move/preflight");
    const n = newOffice(o, { fetch: g.fetch });
    moveInBed.cleanups.push(g.release);
    expect(n.moveIn.status().phase).toBe("confirm");
    const again = n.moveIn.rerunPreflight({ by: OWNER });
    await waitFor(() => g.held.n > 0);
    expect((await n.moveIn.cancel({ by: OWNER })).ok).toBe(true);
    g.release();
    await again;
    await n.moveIn.settled();
    expect({
      phase: n.moveIn.status().phase,
      file: existsSync(join(n.root, MOVE_IN_STATE_FILE)),
    }).toEqual({ phase: "none", file: false });
  });

  it("before the lock: the state file goes, the status is none, the old office is not locked", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const n = newOffice(o);
    await toConfirm(o, n);
    const a = await n.moveIn.cancel({ by: OWNER });
    expect(a.ok).toBe(true);
    expect(n.moveIn.status().phase).toBe("none");
    expect(existsSync(join(n.root, MOVE_IN_STATE_FILE))).toBe(false);
    expect(o.state()).toBe("paired");
  });

  it("after staged: the stage goes too", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const n = newOffice(o);
    expect((await toEnd(o, n)).phase).toBe("staged");
    expect(existsSync(stageOf(n))).toBe(true);
    const a = await n.moveIn.cancel({ by: OWNER });
    expect(a.ok).toBe(true);
    expect(existsSync(stageOf(n))).toBe(false);
    expect(existsSync(join(n.root, MOVE_IN_STATE_FILE))).toBe(false);
    expect(n.moveIn.status().phase).toBe("none");
  });
});

// ---- slice 2c-1: finish ----

const NEW_ORIGIN = "https://new.example.com";

const phaseOnDisk = (n: NewOffice) =>
  (
    JSON.parse(readFileSync(join(n.root, MOVE_IN_STATE_FILE), "utf8")) as {
      phase: string;
    }
  ).phase;
const doneBodies = (o: OldOffice) =>
  o.log
    .filter((c) => c.path === "/api/move/done")
    .map(
      (c) =>
        JSON.parse(c.body ?? "null") as {
          manifestId: string;
          newOrigin: string;
        },
    );

/** An old office and a new office with their users, at staged. */
async function stagedPair(
  over: Parameters<typeof newOffice>[1] = {},
  oldUsers: { id: string; name: string; role: string }[] = [
    { id: "u-old", name: "Riley", role: "owner" },
  ],
  /** Wraps the old office's fetch (the new office's view of it). */
  wrap?: (o: OldOffice) => MoveInDeps["fetch"],
) {
  moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
  const o = oldOffice();
  writeUsers(o.root, oldUsers);
  const n = newOffice(o, wrap ? { ...over, fetch: wrap(o) } : over);
  writeUsers(n.root, [{ id: OWNER.id, name: OWNER.name, role: "owner" }]);
  const s = await toEnd(o, n);
  return { o, n, s };
}

describe("finish (slice 2c-1)", () => {
  it("staged: done with the public origin, swap.json with the inputs and no ops, phase swapping, then one restart; 202", async () => {
    const atRestart: { seen: { swap: boolean; phase: string } | null } = {
      seen: null,
    };
    const { o, n, s } = await stagedPair({
      box: { publicOrigin: NEW_ORIGIN },
      onRestart: () => {
        atRestart.seen = {
          swap: existsSync(swapFileOf(n)),
          phase: phaseOnDisk(n),
        };
      },
    });
    expect(s.phase).toBe("staged");
    const a = await finishAs(n);
    expect(a.ok && a.status).toBe(202);
    expect(o.state()).toBe("moved");
    expect(doneBodies(o).map((b) => b.newOrigin)).toEqual([NEW_ORIGIN]);
    const sw = readSwap(n);
    // B1: finish stores the inputs only; the swap boot computes the ops.
    expect(sw.ops).toBeNull();
    expect(sw.inputs.ownerId).toBe(OWNER.id);
    expect(sw.inputs.home).toBe(n.home);
    expect(sw.inputs.stateRoot).toBe(n.root);
    expect(sw.inputs.report.oldOrigin).toBe(ORIGIN);
    expect(sw.inputs.report.missing).toEqual([]);
    expect(n.moveIn.status().phase).toBe("swapping");
    // The restart comes last: swap.json and the phase are on disk by then.
    expect(n.restarts.n).toBe(1);
    expect(atRestart.seen).toEqual({ swap: true, phase: "swapping" });
    // Nothing moved yet: the stage is still there.
    expect(existsSync(join(stageOf(n), ".isomux/agents.json"))).toBe(true);
  });

  it("with no public origin, sends the origin of the owner's request", async () => {
    const { o, n } = await stagedPair();
    expect((await finishAs(n)).ok).toBe(true);
    expect(doneBodies(o).map((b) => b.newOrigin)).toEqual([REQ_ORIGIN]);
    // How the office listens is kept for a failed swap's page: absent reads
    // as loopback.
    expect(readSwap(n).inputs.loopbackOnly).toBe(true);
  });

  it("keeps an office that listens on all interfaces as such for a failed swap's page", async () => {
    const { n } = await stagedPair({ box: { loopbackOnly: false } });
    expect((await finishAs(n)).ok).toBe(true);
    expect(readSwap(n).inputs.loopbackOnly).toBe(false);
  });

  for (const c of [
    {
      // The unit changed after the start checked it.
      label: "an office unit that is not Restart=always: 409 restart_policy",
      code: "restart_policy",
      setup: (n: NewOffice, box: Partial<MoveInBox>) => {
        void n;
        box.restartPolicy = "on-failure";
      },
    },
    {
      label: "an office that is no longer fresh: 409 office_not_fresh",
      code: "office_not_fresh",
      setup: (n: NewOffice) => {
        n.fresh.apps = 1;
      },
    },
  ]) {
    it(`refuses before done: ${c.label}; no swap.json, no restart, still staged`, async () => {
      const box: Partial<MoveInBox> = {};
      const { o, n } = await stagedPair({ box });
      c.setup(n, box);
      const a = await finishAs(n);
      expect([a.ok, a.ok ? null : a.status, errCode(a)]).toEqual([
        false,
        409,
        c.code,
      ]);
      expect(paths(o, "/api/move/done")).toBe(0);
      expect(o.state()).toBe("move");
      expect(existsSync(swapFileOf(n))).toBe(false);
      expect(n.restarts.n).toBe(0);
      expect(n.moveIn.status().phase).toBe("staged");
    });
  }

  it("refuses before done: an old office user with the fresh owner's id: 409 account_clash", async () => {
    const { o, n } = await stagedPair({}, [
      { id: OWNER.id, name: "Riley", role: "owner" },
    ]);
    const a = await finishAs(n);
    expect([a.ok, errCode(a)]).toEqual([false, "account_clash"]);
    expect(paths(o, "/api/move/done")).toBe(0);
    expect(existsSync(swapFileOf(n))).toBe(false);
    expect(n.restarts.n).toBe(0);
    expect(n.moveIn.status().phase).toBe("staged");
  });

  it("refuses a phase before staged (confirm) and sends nothing", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const n = newOffice(o);
    await toConfirm(o, n);
    const a = await finishAs(n);
    expect([a.ok, a.ok ? null : a.status]).toEqual([false, 409]);
    expect(paths(o, "/api/move/done")).toBe(0);
    expect(o.state()).toBe("paired");
  });

  it("incomplete: refused without acceptMissing (409 copy_incomplete); with it, done and the missing paths in the report", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    writeUsers(o.root, [{ id: "u-old", name: "Riley", role: "owner" }]);
    mkdirSync(join(o.home, "secret"));
    writeFileSync(join(o.home, "secret/locked.txt"), "no");
    chmodSync(join(o.home, "secret/locked.txt"), 0o000);
    const n = newOffice(o);
    writeUsers(n.root, [{ id: OWNER.id, name: OWNER.name, role: "owner" }]);
    expect((await toEnd(o, n)).phase).toBe("incomplete");

    const refused = await finishAs(n, false);
    expect([
      refused.ok,
      refused.ok ? null : refused.status,
      errCode(refused),
    ]).toEqual([false, 409, "copy_incomplete"]);
    expect(paths(o, "/api/move/done")).toBe(0);
    expect(n.moveIn.status().phase).toBe("incomplete");

    const a = await finishAs(n, true);
    expect(a.ok && a.status).toBe(202);
    expect(o.state()).toBe("moved");
    expect(readSwap(n).inputs.report.missing.map((m) => m.path)).toContain(
      "secret/locked.txt",
    );
    expect(n.restarts.n).toBe(1);
  });

  it("done's answer is lost after the old office took it: status says moved, so it goes on", async () => {
    const { o, n } = await stagedPair(
      {},
      undefined,
      (o) => async (url, init) => {
        const res = await o.fetch(url, init);
        if (new URL(url).pathname === "/api/move/done")
          throw new TypeError("fetch failed");
        return res;
      },
    );
    const a = await finishAs(n);
    expect(a.ok && a.status).toBe(202);
    expect(o.state()).toBe("moved");
    expect(paths(o, "/api/move/status")).toBeGreaterThan(0);
    expect(readSwap(n).ops).toBeNull();
    expect(n.restarts.n).toBe(1);
  });

  it("done lost before the old office got it (status move): back to staged with done_failed, nothing written; finish again works", async () => {
    const refuseDone = { on: true };
    const { o, n } = await stagedPair(
      {},
      undefined,
      (o) => async (url, init) => {
        // The request never reached the old office.
        if (refuseDone.on && new URL(url).pathname === "/api/move/done")
          throw new TypeError("fetch failed");
        return o.fetch(url, init);
      },
    );
    const a = await finishAs(n);
    expect(a.ok).toBe(false);
    expect(o.state()).toBe("move");
    const s = n.moveIn.status();
    expect(s.phase).toBe("staged");
    expect((s as { error?: { code: string } }).error?.code).toBe("done_failed");
    expect(existsSync(swapFileOf(n))).toBe(false);
    expect(n.restarts.n).toBe(0);
    // The stage is kept (never the pull again).
    expect(existsSync(join(stageOf(n), ".isomux/agents.json"))).toBe(true);

    refuseDone.on = false;
    const again = await finishAs(n);
    expect(again.ok && again.status).toBe(202);
    expect(o.state()).toBe("moved");
    expect(n.restarts.n).toBe(1);
  });

  it("the old office no longer knows the move (cancelled): failed, not retryable, no swap", async () => {
    const { n } = await stagedPair({}, undefined, (o) => async (url, init) => {
      if (new URL(url).pathname === "/api/move/done") {
        // The old office's owner cancelled by code just before.
        rmSync(join(o.root, MOVE_STATE_FILE), { force: true });
        throw new TypeError("fetch failed");
      }
      return o.fetch(url, init);
    });
    const a = await finishAs(n);
    expect(a.ok).toBe(false);
    const s = n.moveIn.status();
    expect([s.phase, (s as { retryable?: boolean }).retryable]).toEqual([
      "failed",
      false,
    ]);
    expect(existsSync(swapFileOf(n))).toBe(false);
    expect(n.restarts.n).toBe(0);
  });

  it("a cancel while finish runs never leaves a done old office without its copy", async () => {
    const { o, n } = await stagedPair();
    // finish stops at its first await (the dry run); the cancel comes then.
    const f = finishAs(n);
    const c = await n.moveIn.cancel({ by: OWNER });
    const a = await f;
    // Either the cancel won (nothing sent to the old office) or the finish
    // did (the cancel refused); never both.
    expect(c.ok && a.ok).toBe(false);
    if (o.state() === "moved") {
      expect(existsSync(join(stageOf(n), ".isomux/agents.json"))).toBe(true);
      expect(existsSync(swapFileOf(n))).toBe(true);
    } else {
      expect(paths(o, "/api/move/done")).toBe(0);
      expect(existsSync(swapFileOf(n))).toBe(false);
    }
  });

  it("a restart while done was in flight: the boot goes back to staged with the stage, and finish again asks the old office (done 409, status moved) and goes on", async () => {
    let release: (() => void) | null = null;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const held = { n: 0 };
    const { o, n: n1 } = await stagedPair(
      {},
      undefined,
      (o) => async (url, init) => {
        const res = await o.fetch(url, init);
        if (new URL(url).pathname === "/api/move/done") {
          held.n++;
          await gate;
          throw new Error("the process is gone");
        }
        return res;
      },
    );
    moveInBed.cleanups.push(() => release!());
    void finishAs(n1);
    await waitFor(() => held.n > 0);
    expect(phaseOnDisk(n1)).toBe("finishing");
    expect(o.state()).toBe("moved");

    // The second process: a copy of the first one's disk.
    const n2Home = join(moveInBed.dir, "new2", "home");
    mkdirSync(n2Home, { recursive: true });
    cpSync(join(n1.home, ".isomux"), join(n2Home, ".isomux"), {
      recursive: true,
    });
    cpSync(join(n1.home, MOVE_IN_DIR), join(n2Home, MOVE_IN_DIR), {
      recursive: true,
    });
    const n2 = newOffice(o, { name: "new2" });
    n2.moveIn.recoverAtBoot();
    expect(n2.moveIn.status().phase).toBe("staged");
    expect(existsSync(join(stageOf(n2), ".isomux/agents.json"))).toBe(true);

    const a = await finishAs(n2);
    expect(a.ok && a.status).toBe(202);
    // The second done found the old office moved already.
    expect(o.log.filter((c) => c.path === "/api/move/done").length).toBe(2);
    expect(existsSync(swapFileOf(n2))).toBe(true);
    expect(n2.restarts.n).toBe(1);
  });
});

describe("moved (slice 2c-1)", () => {
  function movedOffice() {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const n = newOffice(o);
    const report: MoveInReport = {
      oldOrigin: ORIGIN,
      office: o.box,
      finishedAt: 1,
      by: OWNER,
      excluded: [{ unit: "ssh", entries: 2, bytes: 10 }],
      secretCount: 1,
      missing: [],
      swappedAt: 2,
      ownerRenamedTo: null,
      oldOfficeUnitSetAside: null,
      aside: { entries: ["notes.txt"], bytes: 5 },
      units: null,
      audited: false,
    };
    // As the swap boot leaves it.
    const moved: MoveInMovedState = {
      phase: "moved",
      oldOrigin: ORIGIN,
      office: o.box,
      report,
    };
    writeFileSync(join(n.root, MOVE_IN_STATE_FILE), JSON.stringify(moved));
    mkdirSync(join(n.home, MOVE_IN_DIR, "aside"), { recursive: true });
    writeFileSync(join(n.home, MOVE_IN_DIR, "aside/notes.txt"), "fresh");
    return { o, n, report };
  }

  it("the status after a restart is the report, with no session or key", () => {
    const { n, report } = movedOffice();
    n.moveIn.recoverAtBoot();
    const s = n.moveIn.status();
    expect(s.phase).toBe("moved");
    expect((s as { report?: MoveInReport }).report).toEqual(report);
    expect(JSON.stringify(s)).not.toMatch(/session|"key"/i);
  });

  it("the delete removes the report and the move-in folder (the fresh office set aside)", async () => {
    const { n } = movedOffice();
    n.moveIn.recoverAtBoot();
    expect(n.moveIn.status().phase).toBe("moved");
    expect((await n.moveIn.cancel({ by: OWNER })).ok).toBe(true);
    expect(n.moveIn.status().phase).toBe("none");
    expect(existsSync(join(n.root, MOVE_IN_STATE_FILE))).toBe(false);
    expect(existsSync(join(n.home, MOVE_IN_DIR))).toBe(false);
  });

  it("slice 2c-2: the status names the aside folder, the folder the delete removes; the delete answers the old office not locked", async () => {
    const { n } = movedOffice();
    n.moveIn.recoverAtBoot();
    const s = n.moveIn.status();
    const asidePath = (s as { asidePath?: string }).asidePath ?? "";
    expect(asidePath).toBe(join(n.home, MOVE_IN_DIR, "aside"));
    expect(readFileSync(join(asidePath, "notes.txt"), "utf8")).toBe("fresh");
    const a = await n.moveIn.cancel({ by: OWNER });
    expect(a.ok && a.body).toEqual({ cancelled: true, oldOfficeLocked: false });
    expect(existsSync(asidePath)).toBe(false);
  });

  it("refuses finish and a new start", async () => {
    const { o, n } = movedOffice();
    n.moveIn.recoverAtBoot();
    expect((await finishAs(n)).ok).toBe(false);
    expect((await n.moveIn.start({ code: o.mint(), by: OWNER })).ok).toBe(
      false,
    );
    expect(o.log.length).toBe(0);
  });
});

// ---- slice 2c-2: what the Settings pane reads ----

describe("the status for the Settings pane (slice 2c-2)", () => {
  it("phase none carries the start's own refusal as the blocker, and null on an office that can take a move", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const outside = join(moveInBed.dir, "outside-state");
    mkdirSync(outside);
    const variants: [
      string,
      (n: NewOffice) => void,
      Parameters<typeof newOffice>[1],
    ][] = [
      ["notFresh", (n) => void (n.fresh.apps = 2), {}],
      ["restart", () => {}, { box: { restartPolicy: "on-failure" } }],
      ["noUnit", () => {}, { box: { restartPolicy: null } }],
      [
        "stateRoot",
        () => {},
        { ours: () => ({ ...o.box, stateRoot: outside }) },
      ],
    ];
    const seen: Record<string, unknown> = {};
    for (const [name, spoil, over] of variants) {
      const n = newOffice(o, { name, ...over });
      spoil(n);
      const s = n.moveIn.status();
      const blocker = (s as { blocker?: { code: string; extra?: unknown } })
        .blocker;
      const a = await n.moveIn.start({ code: o.mint(), by: OWNER });
      seen[name] = {
        phase: s.phase,
        same: blocker?.code === errCode(a) && !a.ok,
        extra:
          JSON.stringify(blocker?.extra ?? null) ===
          JSON.stringify((a as { extra?: unknown }).extra ?? null),
      };
    }
    const same = { phase: "none", same: true, extra: true };
    expect(seen).toEqual({
      notFresh: same,
      restart: same,
      noUnit: same,
      stateRoot: same,
    });
    // The not-fresh blocker names its reasons with counts.
    const n = newOffice(o, { name: "counts" });
    n.fresh.apps = 2;
    expect(
      (n.moveIn.status() as { blocker?: { extra?: unknown } }).blocker?.extra,
    ).toEqual({ reasons: [{ kind: "apps", count: 2 }] });
    // None of the GETs reached the old office.
    expect(o.log.length).toBe(0);

    const ready = newOffice(o, { name: "ready" });
    expect(ready.moveIn.status()).toEqual({ phase: "none", blocker: null });
  });

  it("oldOfficeLocked says what the cancel would say: not before the lock, maybe while it is in flight, yes after it and on a failure after it", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const locked = (s: MoveInStatus) =>
      (s as { oldOfficeLocked?: MoveOldOfficeLocked }).oldOfficeLocked;
    const cancelSays = async (n: NewOffice) => {
      const a = await n.moveIn.cancel({ by: OWNER });
      return a.ok
        ? (a.body as { oldOfficeLocked?: MoveOldOfficeLocked }).oldOfficeLocked
        : a;
    };

    // Before the lock.
    const n1 = newOffice(o, { name: "n1" });
    await toConfirm(o, n1);
    const atConfirm = locked(n1.moveIn.status());
    const cancelAtConfirm = await cancelSays(n1);

    // A failure after the lock (the restart cut the pull), from a second
    // old office: the first stays paired with n1.
    const o2 = oldOffice("old2");
    const h = holding(o2, "/api/move/batch");
    const n2 = newOffice(o2, { name: "n2", fetch: h.fetch });
    moveInBed.cleanups.push(h.release);
    const preflightId = await toConfirm(o2, n2);
    expect((await n2.moveIn.lock({ preflightId, by: OWNER })).ok).toBe(true);
    await waitFor(() => h.held.n > 0);
    const atPulling = locked(n2.moveIn.status());
    const n3Home = join(moveInBed.dir, "n3", "home");
    mkdirSync(join(n3Home, ".isomux"), { recursive: true });
    copyFileSync(
      join(n2.root, MOVE_IN_STATE_FILE),
      join(n3Home, ".isomux", MOVE_IN_STATE_FILE),
    );
    const n3 = newOffice(o2, { name: "n3" });
    n3.moveIn.recoverAtBoot();
    const failed = n3.moveIn.status();
    expect(failed.phase).toBe("failed");
    const atFailed = locked(failed);
    const cancelAtFailed = await cancelSays(n3);

    // The lock in flight: no lockedAt yet, but it may have arrived.
    const o4 = oldOffice("old4");
    const h4 = holding(o4, "/api/move/lock");
    const n4 = newOffice(o4, { name: "n4", fetch: h4.fetch });
    moveInBed.cleanups.push(h4.release);
    const pf4 = await toConfirm(o4, n4);
    void n4.moveIn.lock({ preflightId: pf4, by: OWNER });
    await waitFor(() => h4.held.n > 0);
    const s4 = n4.moveIn.status();
    expect(s4.phase).toBe("locking");
    expect((s4 as { lockedAt?: number | null }).lockedAt ?? null).toBe(null);
    const atLocking = locked(s4);

    expect({
      atConfirm,
      cancelAtConfirm,
      atLocking,
      atPulling,
      atFailed,
      cancelAtFailed,
    }).toEqual({
      atConfirm: false,
      cancelAtConfirm: false,
      atLocking: "maybe",
      atPulling: true,
      atFailed: true,
      cancelAtFailed: true,
    });
  });

  it("oldOfficeLocked on a staged copy matches the cancel", async () => {
    const { n } = await stagedPair();
    const s = n.moveIn.status();
    expect(s.phase).toBe("staged");
    const atStaged = (s as { oldOfficeLocked?: boolean }).oldOfficeLocked;
    const a = await n.moveIn.cancel({ by: OWNER });
    expect({
      atStaged,
      cancel: a.ok && (a.body as { oldOfficeLocked?: boolean }).oldOfficeLocked,
    }).toEqual({ atStaged: true, cancel: true });
  });
});

// ---- slice 4: the live pass ----
//
// The new office copies the old one while it still runs (state "paired"),
// then the lock's pass fetches only what changed. [R] the keep decision
// compares the final manifest with the values the earlier pass recorded,
// never a stat taken at read time; every SQLite file and every sign-in or
// secret file is fetched again; the running office never takes a snapshot.

async function waitLive(n: NewOffice, phases: string[], ms = 10_000) {
  await waitFor(() => phases.includes(liveOf(n)?.phase ?? ""), ms);
  return liveOf(n);
}

/** The paths the old office was asked for in batches, in a state. */
const asked = (o: OldOffice, state: string, from = 0) =>
  o.log
    .slice(from)
    .filter((c) => c.path === "/api/move/batch" && c.state === state)
    .flatMap((c) =>
      (JSON.parse(c.body!) as { items: { path: string }[] }).items.map(
        (i) => i.path,
      ),
    );

/** A fetch that can hold or fail chosen requests to the old office. `k`
 *  counts the earlier requests with the same path in the same old state. */
interface Match {
  path: string;
  state: string | null;
  k: number;
  body: string | null;
}
function liveGate(o: OldOffice) {
  const counts = new Map<string, number>();
  const holds: {
    match: (m: Match) => boolean;
    abortDelayMs: number;
    used: boolean;
    reach: () => void;
    resolve: () => void;
  }[] = [];
  let failing: ((m: Match) => boolean) | null = null;
  const fetch: MoveInDeps["fetch"] = async (url, init) => {
    const path = new URL(url).pathname;
    const state = o.state();
    const key = `${path} ${state}`;
    const k = counts.get(key) ?? 0;
    counts.set(key, k + 1);
    const m: Match = { path, state, k, body: bodyText(init.body) };
    if (failing?.(m)) return new Response("broken", { status: 500 });
    const h = holds.find((x) => !x.used && x.match(m));
    if (h) {
      h.used = true;
      h.reach();
      await new Promise<void>((resolve, reject) => {
        h.resolve = resolve;
        // A batch that takes a while to end after the abort.
        init.signal?.addEventListener(
          "abort",
          () =>
            setTimeout(
              () => reject(new DOMException("aborted", "AbortError")),
              h.abortDelayMs,
            ),
          { once: true },
        );
      });
    }
    return o.fetch(url, init);
  };
  return {
    fetch,
    count: (path: string, state: string) => counts.get(`${path} ${state}`) ?? 0,
    hold(match: (m: Match) => boolean, abortDelayMs = 0) {
      let reach!: () => void;
      const hit = new Promise<boolean>((r) => (reach = () => r(true)));
      // A bounded wait: a pass that never asks fails on this, well before
      // the runner's timeout.
      const reached = Promise.race([
        hit,
        Bun.sleep(10_000).then(() => false),
      ]).then((ok) => {
        if (!ok) throw new Error("the held request never came");
      });
      // Not every test waits for it.
      reached.catch(() => {});
      const h = {
        match,
        abortDelayMs,
        used: false,
        reach,
        resolve: () => {},
      };
      holds.push(h);
      moveInBed.cleanups.push(() => h.resolve());
      return { reached, release: () => h.resolve() };
    },
    fail(match: ((m: Match) => boolean) | null) {
      failing = match;
    },
  };
}

const liveBatch = (k: number) => (m: Match) =>
  m.path === "/api/move/batch" && m.state === "paired" && m.k === k;

// What the final pass must fetch although nothing changed: the sign-ins and
// secrets that move, and the SQLite database.
const ALWAYS = [
  ".claude/.credentials.json",
  ".ssh/id_ed25519",
  ".config/gh/hosts.yml",
  ".isomux/secrets/office.json",
  "data/app.sqlite",
];

function expectStageIsOldHome(o: OldOffice, n: NewOffice): void {
  const want = tree(o.home, oldSkip);
  for (const [, s] of want) if (s.mode !== undefined) s.mode &= ~0o6000;
  const got = tree(stageOf(n), () => false);
  expect([...got.keys()].sort()).toEqual([...want.keys()].sort());
  expect(Object.fromEntries(got)).toEqual(Object.fromEntries(want));
}

const LATER = new Date(FILE_MTIME.getTime() + 5_000);

describe("the live pass (slice 4)", () => {
  it("copies while the old office runs, then the lock's pass fetches only what changed, the SQLite file and the sign-ins; the stage is the old home at the lock", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice("old", { live: true });
    const g = liveGate(o);
    // The first live batch ends last.
    const first = g.hold(liveBatch(0));
    const n = newOffice(o, { fetch: g.fetch });
    await toConfirm(o, n);
    await first.reached;
    await waitFor(() => g.count("/api/move/batch", "paired") >= 5);
    first.release();
    const preflightId = await liveReady(n);
    expect(o.state()).toBe("paired");
    const live = asked(o, "paired");
    expect(live).toContain("docs/a.txt");
    expect(live).toContain("files/f003.bin");
    // The running office is never asked for a SQLite file.
    expect(live).not.toContain("data/app.sqlite");

    // The ledger is in manifest order, although its first batch ended last.
    const rows: string[] = [];
    for await (const r of readMoveLedger(
      join(n.home, MOVE_IN_DIR, MOVE_IN_LEDGER),
    ))
      rows.push(r.p);
    expect(rows).toContain("docs/a.txt");
    expect(
      rows.filter((p, i) => i > 0 && compareMoveWalkOrder(rows[i - 1], p) >= 0),
    ).toEqual([]);

    // Changes on the old box between the passes.
    writeFileSync(join(o.home, "docs/a.txt"), "alpha+");
    utimesSync(join(o.home, "docs/a.txt"), FILE_MTIME, FILE_MTIME);
    const f1 = join(o.home, "files/f001.bin");
    writeFileSync(f1, rnd(lstatSync(f1).size, 500));
    utimesSync(f1, LATER, LATER);
    rmSync(join(o.home, "files/f002.bin"));
    writeFileSync(join(o.home, "new.txt"), "new");
    utimesSync(join(o.home, "new.txt"), FILE_MTIME, FILE_MTIME);

    const mark = o.log.length;
    expect((await n.moveIn.lock({ preflightId, by: OWNER })).ok).toBe(true);
    const end = await waitPhase(n.moveIn, [...TERMINAL], 15_000);
    expect(end.phase).toBe("staged");
    const final = new Set(asked(o, "move", mark));
    const want = ["docs/a.txt", "files/f001.bin", "new.txt", ...ALWAYS];
    expect(want.filter((p) => !final.has(p))).toEqual([]);
    expect(
      [
        "files/f000.bin",
        "files/f003.bin",
        "big.bin",
        "docs/sub/deep/n.txt",
      ].filter((p) => final.has(p)),
    ).toEqual([]);
    expectStageIsOldHome(o, n);
    expect(existsSync(join(stageOf(n), "files/f002.bin"))).toBe(false);
  });

  it("an old office without the live routes (404): live is unsupported and the lock copies everything", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice();
    const n = newOffice(o);
    const preflightId = await toConfirm(o, n);
    expect((await waitLive(n, ["unsupported"]))?.phase).toBe("unsupported");
    expect(asked(o, "paired")).toEqual([]);
    expect((await n.moveIn.lock({ preflightId, by: OWNER })).ok).toBe(true);
    expect((await waitPhase(n.moveIn, [...TERMINAL], 15_000)).phase).toBe(
      "staged",
    );
    expect(asked(o, "move")).toContain("files/f003.bin");
    expectStageIsOldHome(o, n);
  });

  it("the lock during the live pass stops it, keeps what came whole, and ends staged", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice("old", { live: true });
    const g = liveGate(o);
    // One batch at a time: when the tenth is asked, nine are written, the
    // seven ranges of big.bin among them, so every file asked came whole.
    const tenth = g.hold(liveBatch(9));
    const n = newOffice(o, { fetch: g.fetch, limits: { concurrency: 1 } });
    const preflightId = await toConfirm(o, n);
    await tenth.reached;
    const copied = asked(o, "paired").filter((p) => !ALWAYS.includes(p));
    // The condition: a file the live pass copied in ranges came whole.
    expect(copied).toContain("big.bin");
    const mark = o.log.length;
    expect((await n.moveIn.lock({ preflightId, by: OWNER })).ok).toBe(true);
    expect((await waitPhase(n.moveIn, [...TERMINAL], 15_000)).phase).toBe(
      "staged",
    );
    const final = new Set(asked(o, "move", mark));
    expect(copied.filter((p) => final.has(p))).toEqual([]);
    expect(ALWAYS.filter((p) => !final.has(p))).toEqual([]);
    expectStageIsOldHome(o, n);
  });

  it("C4: while the lock waits for the live pass to end, every other verb is refused, and the lock then goes on", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice("old", { live: true });
    const g = liveGate(o);
    const held = g.hold(liveBatch(0), 400);
    const n = newOffice(o, { fetch: g.fetch, limits: { concurrency: 1 } });
    const preflightId = await toConfirm(o, n);
    await held.reached;
    const locking = n.moveIn.lock({ preflightId, by: OWNER });
    await Bun.sleep(60);
    // The condition: the lock still waits (no lock sent yet).
    expect(paths(o, "/api/move/lock")).toBe(0);
    const others = await Promise.all([
      n.moveIn.rerunPreflight({ by: OWNER }),
      n.moveIn.copyLive({ by: OWNER }),
      n.moveIn.lock({ preflightId, by: OWNER }),
      n.moveIn.retryPull({ by: OWNER }),
      n.moveIn.finish({
        acceptMissing: false,
        by: OWNER,
        requestOrigin: "https://new.example.com",
      }),
    ]);
    expect(
      others.map((a) => [a.ok, (a as { status?: number }).status]),
    ).toEqual(Array(5).fill([false, 409]));
    expect((await locking).ok).toBe(true);
    expect((await waitPhase(n.moveIn, [...TERMINAL], 15_000)).phase).toBe(
      "staged",
    );
    expect(paths(o, "/api/move/lock")).toBe(1);
  });

  it("C4: a cancel while the lock waits for the live pass ends both: the lock answers cancelled, nothing is locked, nothing is left", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice("old", { live: true });
    const g = liveGate(o);
    const held = g.hold(liveBatch(0), 400);
    const n = newOffice(o, { fetch: g.fetch, limits: { concurrency: 1 } });
    const preflightId = await toConfirm(o, n);
    await held.reached;
    const locking = n.moveIn.lock({ preflightId, by: OWNER });
    await Bun.sleep(60);
    expect((await n.moveIn.cancel({ by: OWNER })).ok).toBe(true);
    const answer = await locking;
    expect([answer.ok, errCode(answer)]).toEqual([false, "cancelled"]);
    await n.moveIn.settled();
    await Bun.sleep(500);
    expect(paths(o, "/api/move/lock")).toBe(0);
    expect(o.state()).toBe("paired");
    expect(n.moveIn.status().phase).toBe("none");
    expect(leftovers(n)).toEqual([]);
  });

  it("C5: a cancel during the live pass leaves no stage and no ledger, also when a batch ends after it", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice("old", { live: true });
    const g = liveGate(o);
    const held = g.hold(liveBatch(1), 300);
    const n = newOffice(o, { fetch: g.fetch, limits: { concurrency: 1 } });
    await toConfirm(o, n);
    await held.reached;
    // The condition: a batch came whole before the cancel.
    expect(asked(o, "paired").length).toBeGreaterThan(0);
    expect((await n.moveIn.cancel({ by: OWNER })).ok).toBe(true);
    await n.moveIn.settled();
    await Bun.sleep(600);
    expect(n.moveIn.status().phase).toBe("none");
    expect(leftovers(n)).toEqual([]);
  });

  it("C6: a preflight again that ends after the live pass changed keeps the live pass's phase", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice("old", { live: true });
    const g = liveGate(o);
    const held = g.hold(liveBatch(0));
    const n = newOffice(o, { fetch: g.fetch });
    await toConfirm(o, n);
    await held.reached;
    const releasePreflight = o.holdPreflight();
    moveInBed.cleanups.push(releasePreflight);
    expect((await n.moveIn.rerunPreflight({ by: OWNER })).ok).toBe(true);
    held.release();
    await waitLive(n, ["ready"]);
    // The condition: the preflight again was still running then.
    expect(n.moveIn.status().phase).toBe("preflight");
    releasePreflight();
    await waitPhase(n.moveIn, ["confirm", "failed"]);
    expect([n.moveIn.status().phase, liveOf(n)?.phase]).toEqual([
      "confirm",
      "ready",
    ]);
  });

  it("an old-stage file swapped for a link between the passes is fetched again; the link's target is never read or written", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice("old", { live: true });
    const n = newOffice(o);
    await toConfirm(o, n);
    const preflightId = await liveReady(n);
    const outside = join(moveInBed.dir, "outside.txt");
    writeFileSync(outside, "OUTSIDE");
    const staged = join(stageOf(n), "docs/a.txt");
    // The condition: the live pass copied it.
    expect(readFileSync(staged, "utf8")).toBe("alpha");
    rmSync(staged);
    symlinkSync(outside, staged);
    const mark = o.log.length;
    expect((await n.moveIn.lock({ preflightId, by: OWNER })).ok).toBe(true);
    expect((await waitPhase(n.moveIn, [...TERMINAL], 15_000)).phase).toBe(
      "staged",
    );
    expect(asked(o, "move", mark)).toContain("docs/a.txt");
    expect(readFileSync(outside, "utf8")).toBe("OUTSIDE");
    expectStageIsOldHome(o, n);
  });

  it("the pull again after a failed final pass keeps what the passes copied", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice("old", { live: true });
    const g = liveGate(o);
    const n = newOffice(o, { fetch: g.fetch });
    await toConfirm(o, n);
    const preflightId = await liveReady(n);
    g.fail(
      (m) =>
        m.path === "/api/move/batch" &&
        m.state === "move" &&
        (m.body ?? "").includes(".claude/.credentials.json"),
    );
    expect((await n.moveIn.lock({ preflightId, by: OWNER })).ok).toBe(true);
    const failed = await waitPhase(n.moveIn, [...TERMINAL], 15_000);
    expect([
      failed.phase,
      (failed as { retryable?: boolean }).retryable,
    ]).toEqual(["failed", true]);
    g.fail(null);
    const mark = o.log.length;
    expect((await n.moveIn.retryPull({ by: OWNER })).ok).toBe(true);
    expect((await waitPhase(n.moveIn, [...TERMINAL], 15_000)).phase).toBe(
      "staged",
    );
    const again = new Set(asked(o, "move", mark));
    expect(again.has(".claude/.credentials.json")).toBe(true);
    expect(
      ["files/f000.bin", "files/f003.bin", "big.bin"].filter((p) =>
        again.has(p),
      ),
    ).toEqual([]);
    expectStageIsOldHome(o, n);
  });

  it("a final pass that fails before its walk ends still keeps what the live pass copied: the pull again fetches none of it", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice("old", { live: true });
    const g = liveGate(o);
    // One batch at a time, and docs/a.txt grows past one batch below: the
    // final pass flushes the sign-ins' batch at docs/ and waits for a slot
    // for docs/a.txt, so it sees that batch fail before it reaches files/.
    // Deterministic, where three slots race.
    const n = newOffice(o, { fetch: g.fetch, limits: { concurrency: 1 } });
    await toConfirm(o, n);
    const preflightId = await liveReady(n);
    const copied = asked(o, "paired").filter((p) => !ALWAYS.includes(p));
    // The condition: the live pass copied files after the failing batch's
    // place in the walk.
    expect(
      ["files/f000.bin", "files/f029.bin"].filter((p) => !copied.includes(p)),
    ).toEqual([]);
    writeFileSync(join(o.home, "docs/a.txt"), "x".repeat(20 * 1024));
    g.fail(
      (m) =>
        m.path === "/api/move/batch" &&
        m.state === "move" &&
        (m.body ?? "").includes(".claude/.credentials.json"),
    );
    expect((await n.moveIn.lock({ preflightId, by: OWNER })).ok).toBe(true);
    const failed = await waitPhase(n.moveIn, [...TERMINAL], 15_000);
    expect([
      failed.phase,
      (failed as { error?: { code: string } }).error?.code,
    ]).toEqual(["failed", "batch_failed"]);
    g.fail(null);
    const mark = o.log.length;
    expect((await n.moveIn.retryPull({ by: OWNER })).ok).toBe(true);
    expect((await waitPhase(n.moveIn, [...TERMINAL], 15_000)).phase).toBe(
      "staged",
    );
    const again = new Set(asked(o, "move", mark));
    expect(again.has(".claude/.credentials.json")).toBe(true);
    expect(
      copied.filter((p) => p.startsWith("files/") && again.has(p)),
    ).toEqual([]);
    expectStageIsOldHome(o, n);
  });

  it("a live pass the lock stops keeps what the earlier live pass copied: the final pass fetches none of it", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice("old", { live: true });
    const g = liveGate(o);
    const n = newOffice(o, { fetch: g.fetch, limits: { concurrency: 1 } });
    await toConfirm(o, n);
    await liveReady(n);
    const copied = asked(o, "paired").filter((p) => !ALWAYS.includes(p));
    // docs/a.txt grows past one batch: Copy again flushes its first batch
    // there (the sign-ins), and with one slot the walk waits at docs/,
    // before files/, while that batch is held.
    writeFileSync(join(o.home, "docs/a.txt"), "x".repeat(20 * 1024));
    const first = g.hold(liveBatch(g.count("/api/move/batch", "paired")), 20);
    const mark0 = o.log.length;
    expect((await n.moveIn.copyLive({ by: OWNER })).ok).toBe(true);
    await first.reached;
    const preflightId = (n.moveIn.status() as { preflightId: string })
      .preflightId;
    // The condition: the held pass is still on its first batch.
    expect(liveOf(n)?.phase).toBe("copying");
    expect(asked(o, "paired", mark0)).toEqual([]);
    const mark = o.log.length;
    expect((await n.moveIn.lock({ preflightId, by: OWNER })).ok).toBe(true);
    expect((await waitPhase(n.moveIn, [...TERMINAL], 15_000)).phase).toBe(
      "staged",
    );
    const final = new Set(asked(o, "move", mark));
    expect(final.has("docs/a.txt")).toBe(true);
    expect(
      copied.filter((p) => p.startsWith("files/") && final.has(p)),
    ).toEqual([]);
    expectStageIsOldHome(o, n);
  });

  it("Copy again runs the live pass again on what changed; a second one while it runs is refused", async () => {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const o = oldOffice("old", { live: true });
    const n = newOffice(o);
    await toConfirm(o, n);
    await liveReady(n);
    writeFileSync(join(o.home, "docs/a.txt"), "alpha 2");
    const mark = o.log.length;
    const [one, two] = await Promise.all([
      n.moveIn.copyLive({ by: OWNER }),
      n.moveIn.copyLive({ by: OWNER }),
    ]);
    expect([one.ok, two.ok, (two as { status?: number }).status]).toEqual([
      true,
      false,
      409,
    ]);
    await waitFor(() => o.log.length > mark && liveOf(n)?.phase !== "ready");
    await liveReady(n);
    const again = asked(o, "paired", mark);
    expect(again).toContain("docs/a.txt");
    expect(again).not.toContain("files/f003.bin");
    expect(again).not.toContain("data/app.sqlite");
  });
});

/** What a cancelled move-in must not leave in its folder. */
function leftovers(n: NewOffice): string[] {
  const folder = join(n.home, MOVE_IN_DIR);
  if (!existsSync(folder)) return [];
  return readdirSync(folder).filter(
    (name) => name.startsWith("stage") || name.startsWith("ledger"),
  );
}

// ---- slice 5b: folders outside the home ----

// Both offices share one disk here, so the new office puts NEWBOX in front of
// every outside path (MoveInDeps.outsideRoot): the old office's folder P
// lands at NEWBOX + P. The status and the report keep the old office's paths.
describe("slice 5b: folders outside the home", () => {
  const LEFT = [{ path: "/srv/theirs", reason: "owner" as const }];

  interface Bed {
    o: OldOffice;
    n: NewOffice;
    holder: { value: MoveOutsideFolders };
    /** The old office's folders, and where each lands on the new office. */
    p: string;
    q: string;
    newbox: string;
    at: (oldPath: string) => string;
  }

  function outsideBed(
    over: Parameters<typeof newOffice>[1] = {},
    opts: { live?: boolean; withQ?: boolean } = {},
  ): Bed {
    moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
    const p = join(moveInBed.dir, "old-out", "p");
    const q = join(moveInBed.dir, "old-out", "q");
    for (const f of [p, q]) {
      mkdirSync(join(f, "sub"), { recursive: true });
      writeFileSync(join(f, "a.txt"), `a of ${f}`);
      writeFileSync(join(f, "sub", "b.txt"), "b");
      symlinkSync("a.txt", join(f, "ln"));
    }
    chmodSync(p, 0o750);
    const holder = {
      value: {
        move: [
          { path: p, mode: 0o750 },
          ...(opts.withQ ? [{ path: q, mode: 0o755 }] : []),
        ],
        left: LEFT,
      },
    };
    const o = oldOffice("old", { outside: holder, live: opts.live });
    const newbox = join(moveInBed.dir, "newbox");
    mkdirSync(newbox);
    const n = newOffice(o, { outsideRoot: newbox, ...over });
    return { o, n, holder, p, q, newbox, at: (x) => join(newbox, x) };
  }

  const failure = (s: MoveInStatus) => ({
    phase: s.phase,
    code: (s as { error?: { code: string } }).error?.code ?? null,
    retryable: (s as { retryable?: boolean }).retryable ?? null,
  });

  /** A fetch that runs `fn` once, after the old office answered the lock
   *  (after both offices' checks at the lock, before the new office's pass). */
  function atLock(b: () => Bed, fn: () => void): MoveInDeps["fetch"] {
    let done = false;
    return async (url, init) => {
      const res = await b().o.fetch(url, init);
      if (!done && new URL(url).pathname === "/api/move/lock") {
        done = true;
        fn();
      }
      return res;
    };
  }

  const stageIn = (folder: string) => join(folder, MOVE_IN_DIR, MOVE_IN_STAGE);

  it("confirm shows where each folder lands; the pull stages it inside the folder with its files and links, and records it; finish hands the swap the local paths and the report the old ones", async () => {
    const b = outsideBed();
    writeUsers(b.o.root, [{ id: "u-old", name: "Riley", role: "owner" }]);
    writeUsers(b.n.root, [{ id: OWNER.id, name: OWNER.name, role: "owner" }]);
    const preflightId = await toConfirm(b.o, b.n);
    const checks = ((b.n.moveIn.status() as { outsideChecks?: unknown[] })
      .outsideChecks ?? []) as {
      path: string;
      ok: boolean;
      create?: string[];
    }[];
    expect(checks.map((c) => [c.path, c.ok])).toEqual([[b.p, true]]);
    expect(checks[0].create?.at(-1)).toBe(b.at(b.p));
    // A check reads only.
    expect(existsSync(b.at(b.p))).toBe(false);

    expect((await b.n.moveIn.lock({ preflightId, by: OWNER })).ok).toBe(true);
    const end = await waitPhase(b.n.moveIn, [...TERMINAL], 15_000);
    expect(end.phase).toBe("staged");
    const stage = stageIn(b.at(b.p));
    expect(readFileSync(join(stage, "a.txt"), "utf8")).toBe(`a of ${b.p}`);
    expect(readFileSync(join(stage, "sub", "b.txt"), "utf8")).toBe("b");
    expect(readlinkSync(join(stage, "ln"))).toBe("a.txt");
    // The folder holds the stage only until the swap.
    expect(readdirSync(b.at(b.p))).toEqual([MOVE_IN_DIR]);
    const rec = readMoveInOutside(b.n.home);
    expect(rec.staged).toEqual([b.at(b.p)]);
    expect(rec.created).toContain(b.at(b.p));
    expect(rec.created.every((c) => c.startsWith(`${b.newbox}/`))).toBe(true);

    const a = await finishAs(b.n);
    expect(a.ok).toBe(true);
    const sw = readSwap(b.n);
    expect(sw.inputs.outside).toEqual([
      { path: b.at(b.p), mode: 0o750, mtime: statSync(b.p).mtimeMs },
    ]);
    expect(sw.inputs.report.outsideMoved).toEqual([b.p]);
    expect(sw.inputs.report.outsideLeft).toEqual(LEFT);
  });

  it("a file of a folder that changes at both reads is named with its path on the old office", async () => {
    let w: ReturnType<typeof onAsk> | null = null;
    const b = outsideBed({
      limits: LIVE_LIMITS,
      fetch: (url, init) => w!.fetch(url, init),
    });
    const file = join(b.p, "live.bin");
    rewrite(file, 1);
    w = onAsk(b.o, "live.bin", { during: (k) => rewrite(file, k + 1) });
    const s = await toEnd(b.o, b.n);
    expect(resultOf(s)).toEqual({
      phase: "incomplete",
      missing: [],
      changed: [file],
    });
    expect(w.asks.length).toBe(2);
  });

  it("the lock refuses a folder that cannot land (409 outside_folders_blocked with the checks) and sends no lock; once it can, the lock goes", async () => {
    const b = outsideBed();
    mkdirSync(b.at(b.p), { recursive: true });
    writeFileSync(join(b.at(b.p), "someone.txt"), "here before the move");
    const preflightId = await toConfirm(b.o, b.n);
    const checks = ((b.n.moveIn.status() as { outsideChecks?: unknown[] })
      .outsideChecks ?? []) as { path: string; ok: boolean; reason?: string }[];
    expect(checks.map((c) => [c.path, c.ok, c.reason])).toEqual([
      [b.p, false, "not_empty"],
    ]);
    const refused = await b.n.moveIn.lock({ preflightId, by: OWNER });
    expect([
      refused.ok,
      refused.ok ? 0 : refused.status,
      errCode(refused),
    ]).toEqual([false, 409, "outside_folders_blocked"]);
    expect(paths(b.o, "/api/move/lock")).toBe(0);
    expect(b.o.state()).toBe("paired");
    expect(b.n.moveIn.status().phase).toBe("confirm");

    rmSync(join(b.at(b.p), "someone.txt"));
    expect((await b.n.moveIn.lock({ preflightId, by: OWNER })).ok).toBe(true);
    expect((await waitPhase(b.n.moveIn, [...TERMINAL], 15_000)).phase).toBe(
      "staged",
    );
  });

  it("the lock refuses a folder another user owns on this box, read through the folder fs", async () => {
    const real = harnessFolderFs();
    let target = "";
    const b = outsideBed({
      folderFs: {
        ...real,
        lstat: (p) => {
          const st = real.lstat(p);
          return st && p === target
            ? {
                isDirectory: () => st.isDirectory(),
                isSymbolicLink: () => st.isSymbolicLink(),
                uid: process.getuid!() + 1,
                gid: st.gid,
                mode: st.mode,
              }
            : st;
        },
      },
    });
    target = b.at(b.p);
    mkdirSync(target, { recursive: true });
    const preflightId = await toConfirm(b.o, b.n);
    const refused = await b.n.moveIn.lock({ preflightId, by: OWNER });
    expect(errCode(refused)).toBe("outside_folders_blocked");
    expect(JSON.stringify(refused)).toContain("owner");
    expect(paths(b.o, "/api/move/lock")).toBe(0);
  });

  it("a pass checks again before it writes: a folder blocked after the lock fails the pass (retryable) with nothing written in it; the pull again then stages it", async () => {
    let bed: Bed | null = null;
    const b = outsideBed({
      fetch: atLock(
        () => bed!,
        () => {
          mkdirSync(bed!.at(bed!.p), { recursive: true });
          writeFileSync(
            join(bed!.at(bed!.p), "late.txt"),
            "came after the check",
          );
        },
      ),
    });
    bed = b;
    const end = await toEnd(b.o, b.n);
    expect(failure(end)).toEqual({
      phase: "failed",
      code: "outside_folders_blocked",
      retryable: true,
    });
    expect(readdirSync(b.at(b.p))).toEqual(["late.txt"]);
    rmSync(join(b.at(b.p), "late.txt"));
    expect((await b.n.moveIn.retryPull({ by: OWNER })).ok).toBe(true);
    expect((await waitPhase(b.n.moveIn, [...TERMINAL], 15_000)).phase).toBe(
      "staged",
    );
    expect(existsSync(join(stageIn(b.at(b.p)), "a.txt"))).toBe(true);
  });

  it("slice 5b-2: a pass failed with outside_folders_blocked: the status carries the checks of the folders the lock kept, checked again at each request", async () => {
    let bed: Bed | null = null;
    const b = outsideBed({
      fetch: atLock(
        () => bed!,
        () => {
          mkdirSync(bed!.at(bed!.p), { recursive: true });
          writeFileSync(join(bed!.at(bed!.p), "late.txt"), "late");
        },
      ),
    });
    bed = b;
    const end = await toEnd(b.o, b.n);
    expect(failure(end)).toEqual({
      phase: "failed",
      code: "outside_folders_blocked",
      retryable: true,
    });
    const checks = () =>
      (
        (b.n.moveIn.status() as { outsideChecks?: unknown[] }).outsideChecks as
          { path: string; ok: boolean; reason?: string }[] | undefined
      )?.map((c) => [c.path, c.ok, c.reason ?? null]) ?? null;
    expect(checks()).toEqual([[b.p, false, "not_empty"]]);
    // The owner empties the folder: the next request says it can land.
    rmSync(join(b.at(b.p), "late.txt"));
    expect(b.n.moveIn.status().phase).toBe("failed");
    expect(checks()).toEqual([[b.p, true, null]]);
  });

  it("C4: a manifest that lists folders other than the ones checked fails the pass (outside_folders_changed, retryable) and stages none of them", async () => {
    let bed: Bed | null = null;
    const b = outsideBed({
      fetch: atLock(
        () => bed!,
        () => {
          bed!.holder.value = {
            ...bed!.holder.value,
            move: [...bed!.holder.value.move, { path: bed!.q, mode: 0o755 }],
          };
        },
      ),
    });
    bed = b;
    const end = await toEnd(b.o, b.n);
    expect(failure(end)).toEqual({
      phase: "failed",
      code: "outside_folders_changed",
      retryable: true,
    });
    // Slice 5b-2: only an outside_folders_blocked failure carries checks.
    expect(
      (b.n.moveIn.status() as { outsideChecks?: unknown[] }).outsideChecks,
    ).toBeUndefined();
    expect(existsSync(b.at(b.q))).toBe(false);
    expect(existsSync(stageIn(b.at(b.p)))).toBe(false);
  });

  it("C5: a folder the live pass staged that the final list drops loses its stage, and the folder this box made goes", async () => {
    const b = outsideBed({}, { live: true, withQ: true });
    await toConfirm(b.o, b.n);
    await liveReady(b.n);
    expect(existsSync(join(stageIn(b.at(b.q)), "a.txt"))).toBe(true);
    // The records drop q before the owner's yes; the owner checks again.
    b.holder.value = { ...b.holder.value, move: [{ path: b.p, mode: 0o750 }] };
    const before = (b.n.moveIn.status() as { preflightId: string }).preflightId;
    expect((await b.n.moveIn.rerunPreflight({ by: OWNER })).ok).toBe(true);
    await waitFor(() => {
      const s = b.n.moveIn.status() as { phase: string; preflightId?: string };
      return (
        s.phase === "confirm" && !!s.preflightId && s.preflightId !== before
      );
    });
    const s = b.n.moveIn.status() as { phase: string; preflightId: string };
    expect(s.preflightId).not.toBe(before);
    expect(
      (await b.n.moveIn.lock({ preflightId: s.preflightId, by: OWNER })).ok,
    ).toBe(true);
    expect((await waitPhase(b.n.moveIn, [...TERMINAL], 15_000)).phase).toBe(
      "staged",
    );
    expect(existsSync(b.at(b.q))).toBe(false);
    expect(existsSync(join(stageIn(b.at(b.p)), "a.txt"))).toBe(true);
    expect(readMoveInOutside(b.n.home).staged).toEqual([b.at(b.p)]);
  });

  it("a live pass stopped in the home's batches leaves each folder's copy and ledger as the last pass wrote them: the final pass keeps the folder's files", async () => {
    let g: ReturnType<typeof liveGate> | null = null;
    const b = outsideBed({ fetch: (u, i) => g!.fetch(u, i) }, { live: true });
    g = liveGate(b.o);
    await toConfirm(b.o, b.n);
    await liveReady(b.n);
    // The condition: the first live pass copied the folder.
    expect(existsSync(join(stageIn(b.at(b.p)), "a.txt"))).toBe(true);
    // A change in the home, so the next live pass has a home batch to stop
    // in.
    writeFileSync(join(b.o.home, "docs/a.txt"), "alpha, changed");
    utimesSync(join(b.o.home, "docs/a.txt"), new Date(), new Date());
    const home = g.hold(
      (m) =>
        m.path === "/api/move/batch" &&
        m.state === "paired" &&
        !(m.body ?? "").includes('"outside"'),
    );
    expect((await b.n.moveIn.copyLive({ by: OWNER })).ok).toBe(true);
    await home.reached;
    const s = b.n.moveIn.status() as { preflightId: string };
    const mark = b.o.log.length;
    expect(
      (await b.n.moveIn.lock({ preflightId: s.preflightId, by: OWNER })).ok,
    ).toBe(true);
    expect((await waitPhase(b.n.moveIn, [...TERMINAL], 15_000)).phase).toBe(
      "staged",
    );
    const folderAsks = b.o.log
      .slice(mark)
      .filter(
        (c) =>
          c.path === "/api/move/batch" &&
          c.state === "move" &&
          (c.body ?? "").includes('"outside"'),
      )
      .flatMap((c) =>
        (JSON.parse(c.body!) as { items: { path: string }[] }).items.map(
          (i) => i.path,
        ),
      );
    expect(folderAsks).toEqual([]);
    expect(readFileSync(join(stageIn(b.at(b.p)), "a.txt"), "utf8")).toBe(
      `a of ${b.p}`,
    );
  });

  it("the cancel removes each folder's stage and the folders this box made, and keeps a folder that was there", async () => {
    const b = outsideBed({}, { withQ: true });
    // q was on this box before the move (empty); p is made by the move.
    mkdirSync(b.at(b.q), { recursive: true });
    expect((await toEnd(b.o, b.n)).phase).toBe("staged");
    expect(existsSync(stageIn(b.at(b.p)))).toBe(true);
    expect(existsSync(stageIn(b.at(b.q)))).toBe(true);
    expect((await b.n.moveIn.cancel({ by: OWNER })).ok).toBe(true);
    expect(existsSync(b.at(b.p))).toBe(false);
    expect(readdirSync(b.at(b.q))).toEqual([]);
    expect(existsSync(join(b.n.home, MOVE_IN_DIR, MOVE_IN_OUTSIDE_FILE))).toBe(
      false,
    );
  });

  it("a file in a folder that the old office cannot read is missing with its absolute path", async () => {
    const b = outsideBed();
    writeFileSync(join(b.p, "locked.txt"), "no");
    chmodSync(join(b.p, "locked.txt"), 0o000);
    const s = await toEnd(b.o, b.n);
    expect(s.phase).toBe("incomplete");
    const result = (s as { result?: { missing: { path: string }[] } }).result;
    expect(result?.missing.map((m) => m.path)).toContain(
      join(b.p, "locked.txt"),
    );
  });

  it("checks free space per device: one statfs per device, the home's first; a folder's device short of room fails no_space before any batch, with the home's device roomy", async () => {
    const tight: MoveInStatfs = { bavail: 1000, bsize: 4096, ffree: 1e9 };
    let room = tight;
    let newbox = "";
    const b = outsideBed({
      deviceOf: (p) => (newbox && p.startsWith(`${newbox}/`) ? 2 : 1),
      statfsOf: (p) => (newbox && p.startsWith(`${newbox}/`) ? room : ROOMY),
    });
    newbox = b.newbox;
    const end = await toEnd(b.o, b.n);
    expect(failure(end)).toMatchObject({ phase: "failed", code: "no_space" });
    expect(paths(b.o, "/api/move/batch")).toBe(0);
    expect(b.n.statfsPaths.length).toBe(2);
    expect(b.n.statfsPaths[0]).toBe(b.n.home);
    expect(b.n.statfsPaths[1].startsWith(`${b.newbox}/`)).toBe(true);
    // The condition: with room on the folder's device, the same pull stages.
    room = ROOMY;
    expect((await b.n.moveIn.retryPull({ by: OWNER })).ok).toBe(true);
    expect((await waitPhase(b.n.moveIn, [...TERMINAL], 15_000)).phase).toBe(
      "staged",
    );
  });

  it("on one device, the folders' bytes count with the home's: room for the home alone fails no_space", async () => {
    const big = 4 * 1024 * 1024;
    let bavail = 1e9;
    const b = outsideBed({
      deviceOf: () => 1,
      statfsOf: () => ({ bavail, bsize: 4096, ffree: 1e9 }),
    });
    writeFileSync(join(b.p, "big.bin"), Buffer.alloc(big, 7));
    const tmp = join(moveInBed.dir, "summary.ndjson");
    const home = await walkMoveManifest(b.o.scope, tmp);
    rmSync(tmp);
    // Room for the home with its margin and a block per entry, and 50 blocks
    // more: the folder's 1024 blocks do not fit.
    bavail =
      Math.ceil(
        (home.totalBytes + Math.max(home.totalBytes * 0.1, 2 ** 30)) / 4096,
      ) +
      home.entries +
      50;
    const end = await toEnd(b.o, b.n);
    expect(failure(end)).toMatchObject({ phase: "failed", code: "no_space" });
    expect(b.n.statfsPaths.length).toBe(1);
    // The condition: the same room with the big file gone stages. The room
    // was sized from the first walk, so the home must not have grown since.
    rmSync(join(b.p, "big.bin"));
    const again = await walkMoveManifest(b.o.scope, tmp);
    rmSync(tmp);
    expect([again.entries, again.totalBytes]).toEqual([
      home.entries,
      home.totalBytes,
    ]);
    expect((await b.n.moveIn.retryPull({ by: OWNER })).ok).toBe(true);
    expect((await waitPhase(b.n.moveIn, [...TERMINAL], 15_000)).phase).toBe(
      "staged",
    );
  });
});
