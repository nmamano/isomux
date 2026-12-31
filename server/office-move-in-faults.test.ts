// The new office's side of an office move when something goes wrong in its
// last steps: the old office restarts after the copy, its answer to the lock
// is unclear, or this office cannot write its own files. The old office is
// the real one (test-support/office-move-in-harness.ts).
//
// A folder made read-only stands for a disk that refuses a write. A folder
// in the place of swap.json stands for a swap.json that can be neither
// written nor deleted.

import { afterEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MOVE_COPY_OUTDATED,
  type MoveOldOfficeLocked,
} from "../shared/office-move.ts";
import { mintMoveCode } from "./office-move.ts";
import { idleLimited, readCapped } from "./office-move-in-client.ts";
import { MOVE_IN_STATE_FILE, type MoveInAnswer } from "./office-move-in.ts";
import { MOVE_IN_DIR } from "./office-move-stage.ts";
import {
  cleanupMoveInHarness,
  finishAs,
  liveOf,
  moveInBed,
  newOffice,
  type NewOffice,
  oldOffice,
  type OldOffice,
  ORIGIN,
  OWNER,
  paths,
  stageOf,
  swapFileOf,
  TERMINAL,
  toConfirm,
  toEnd,
  waitFor,
  waitPhase,
  writeUsers,
} from "./test-support/office-move-in-harness.ts";

setDefaultTimeout(30_000);
afterEach(cleanupMoveInHarness);

const LOCK = "/api/move/lock";
const DONE = "/api/move/done";
const STATUS = "/api/move/status";
const BATCH = "/api/move/batch";
const MANIFEST = "/api/move/manifest";
const PREFLIGHT = "/api/move/preflight";
const PREFLIGHT_JOB = "/api/move/preflight/:id";
const REDEEM = "/api/move/redeem";

/** What happens to the requests of one path; `send` gives them to the old
 *  office. */
type Hook = (send: () => Promise<Response>) => Promise<Response>;

function pair(opts: Parameters<typeof oldOffice>[1] = {}) {
  moveInBed.dir = mkdtempSync(join(tmpdir(), "office-move-in-"));
  const o = oldOffice("old", opts);
  writeUsers(o.root, [{ id: "u-old", name: "Riley", role: "owner" }]);
  const hooks: Record<string, Hook | undefined> = {};
  /** A process of the new office; a second one reads the first one's disk. */
  const boot = () =>
    newOffice(o, {
      fetch: (url, init) => {
        const path = new URL(url).pathname.replace(
          /^(\/api\/move\/preflight\/).+/,
          "$1:id",
        );
        const send = () => o.fetch(url, init);
        return hooks[path]?.(send) ?? send();
      },
    });
  const n = boot();
  writeUsers(n.root, [{ id: OWNER.id, name: OWNER.name, role: "owner" }]);
  return { o, n, hooks, boot };
}

async function staged() {
  const p = pair();
  expect((await toEnd(p.o, p.n)).phase).toBe("staged");
  return p;
}

const readOnly = (dir: string) => chmodSync(dir, 0o500);
const writable = (dir: string) => chmodSync(dir, 0o700);

/** Holds the requests of a path until the cleanup, or `release`. */
function hold(hooks: Record<string, Hook | undefined>, path: string) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const held = { n: 0 };
  hooks[path] = async (send) => {
    held.n++;
    await gate;
    return send();
  };
  moveInBed.cleanups.push(() => release());
  return { held, release: () => release() };
}

const refusal = (status: number, code: string) =>
  new Response(JSON.stringify({ error: { code, message: "no" } }), { status });

/** The answer, in short. */
const said = (a: MoveInAnswer) =>
  a.ok ? a.status : [a.status, a.code as string];

/** The status, in short. */
function see(n: NewOffice) {
  const s = n.moveIn.status() as {
    phase: string;
    oldOfficeLocked?: MoveOldOfficeLocked;
    error?: { code: string };
    retryable?: boolean;
  };
  return {
    phase: s.phase,
    locked: s.oldOfficeLocked,
    code: s.error?.code ?? null,
    ...(s.phase === "failed" ? { retryable: s.retryable } : {}),
  };
}

const READY = { phase: "staged", locked: true, code: null };

const pullAgain = async (n: NewOffice) => {
  expect(said(await n.moveIn.retryPull({ by: OWNER }))).toBe(202);
  await waitPhase(n.moveIn, [...TERMINAL, "confirm"], 15_000);
  return see(n);
};
const lockNow = async (n: NewOffice) => {
  const { preflightId } = n.moveIn.status() as { preflightId: string };
  return n.moveIn.lock({ preflightId, by: OWNER });
};
const cancelled = async (n: NewOffice) => {
  const a = await n.moveIn.cancel({ by: OWNER });
  return a.ok
    ? (a.body as { cancelled: boolean; oldOfficeLocked: MoveOldOfficeLocked })
    : said(a);
};
/** Past the confirm, with no live pass that still writes. */
const confirmed = async (o: OldOffice, n: NewOffice) => {
  await toConfirm(o, n);
  await n.moveIn.settled();
};

/** The copy and its state file are whole: a finish goes on to the swap. */
const finishes = async (o: OldOffice, n: NewOffice) => {
  const a = await finishAs(n);
  expect({
    answer: said(a),
    phase: n.moveIn.status().phase,
    old: o.state(),
    swapFile: existsSync(swapFileOf(n)),
    copy: existsSync(join(stageOf(n), ".isomux/agents.json")),
    restarts: n.restarts.n,
  }).toEqual({
    answer: 202,
    phase: "swapping",
    old: "moved",
    swapFile: true,
    copy: true,
    restarts: 1,
  });
};

/** A failure of this office: it gives the cause and blames no other. */
const expectOwnError = (message: string | undefined) => {
  expect(message).toMatch(/EACCES|EPERM/);
  expect(message).not.toMatch(/old office/i);
};

// ---- the old office restarts after the copy ----

describe("the old office restarted after the copy", () => {
  it("Finish offers the copy again, also after a restart here; the copy fetches what changed, and Finish then works", async () => {
    const { o, n, boot } = await staged();
    o.restart();
    // An app of the old office can write at its boot.
    writeFileSync(join(o.home, "docs/a.txt"), "alpha, changed");

    const outdated = { ...READY, code: MOVE_COPY_OUTDATED };
    expect(said(await finishAs(n))).toEqual([409, MOVE_COPY_OUTDATED]);
    expect(see(n)).toEqual(outdated);
    expect(said(await finishAs(n))).toEqual([409, MOVE_COPY_OUTDATED]);
    expect([o.state(), existsSync(swapFileOf(n))]).toEqual(["move", false]);

    const n2 = boot();
    n2.moveIn.recoverAtBoot();
    expect(see(n2)).toEqual(outdated);

    // A write that fails here leaves the offer.
    readOnly(n2.root);
    const refused = await n2.moveIn.retryPull({ by: OWNER });
    writable(n2.root);
    expect(said(refused)).toEqual([500, "state_write_failed"]);
    expect(see(n2)).toEqual(outdated);

    const from = o.log.length;
    expect(await pullAgain(n2)).toEqual(READY);
    const asked = o.log
      .slice(from)
      .filter((c) => c.path === BATCH)
      .flatMap((c) =>
        (JSON.parse(c.body!) as { items: { path: string }[] }).items.map(
          (i) => i.path,
        ),
      );
    expect(asked).toContain("docs/a.txt");
    expect(asked).not.toContain("files/f000.bin");
    expect(readFileSync(join(stageOf(n2), "docs/a.txt"), "utf8")).toBe(
      "alpha, changed",
    );
    await finishes(o, n2);
  });

  it("the same for an incomplete copy, and when the old office does not say its state", async () => {
    const { o, n, hooks } = pair();
    const secret = join(o.home, "docs/secret.txt");
    writeFileSync(secret, "no");
    chmodSync(secret, 0o000);
    expect((await toEnd(o, n)).phase).toBe("incomplete");
    o.restart();
    hooks[STATUS] = async () => new Response("Bad gateway", { status: 502 });
    expect(said(await finishAs(n, true))).toEqual([409, MOVE_COPY_OUTDATED]);
    expect(see(n)).toMatchObject({
      phase: "incomplete",
      code: MOVE_COPY_OUTDATED,
    });
    hooks[STATUS] = undefined;
    chmodSync(secret, 0o600);
    expect(await pullAgain(n)).toEqual(READY);
  });

  it("only that answer offers the copy again: a ready copy, a lost done and a not_locked keep the copy and refuse the pull", async () => {
    const { o, n, hooks } = await staged();
    const pull = async () => said(await n.moveIn.retryPull({ by: OWNER }));
    expect(await pull()).toEqual([409, "not_retryable"]);

    const failed = { ...READY, code: "done_failed" };
    const noStatus: Hook = async () => new Response("", { status: 502 });
    // The old office's state, then what it and the network say.
    const rows: [string, Hook, Hook | undefined][] = [
      ["move", async () => Promise.reject(new Error("closed")), undefined],
      ["move", async () => refusal(409, "not_locked"), undefined],
      ["move", async () => refusal(409, "not_locked"), noStatus],
      // The first done arrived and its answer was lost; the second gets the
      // old office's own not_locked.
      [
        "moved",
        async (send) => {
          await send();
          const again = await send();
          expect(await again.clone().json()).toMatchObject({
            error: { code: "not_locked" },
          });
          return again;
        },
        noStatus,
      ],
    ];
    for (const [old, done, status] of rows) {
      hooks[DONE] = done;
      hooks[STATUS] = status;
      expect(said(await finishAs(n))).toEqual([502, "done_failed"]);
      expect([o.state(), see(n)]).toEqual([old, failed]);
      expect(await pull()).toEqual([409, "not_retryable"]);
      expect(see(n)).toEqual(failed);
    }
    hooks[DONE] = hooks[STATUS] = undefined;
    await finishes(o, n);
  });

  it("the old office moved, whatever it said to done: Finish goes on with the copy it has", async () => {
    const { o, n, hooks } = await staged();
    hooks[DONE] = async (send) => {
      await send();
      return refusal(409, "manifest_not_served");
    };
    await finishes(o, n);
  });
});

// ---- an unclear answer to the lock ----

describe("the old office took the lock, and its answer is unclear", () => {
  const rows: [string, Hook][] = [
    [
      "a proxy's 502",
      async (send) => {
        await send();
        return new Response("Bad gateway", { status: 502 });
      },
    ],
    [
      "no answer",
      async (send) => {
        await send();
        throw new Error("socket closed");
      },
    ],
    [
      "the locked page, to a request that a proxy sent twice",
      async (send) => {
        await send();
        const again = await send();
        expect(again.status).toBe(503);
        return again;
      },
    ],
    [
      "not_paired, which the running office says when it is locked already",
      async (send) => {
        await send();
        return refusal(409, "not_paired");
      },
    ],
    [
      "a code this release does not know",
      async (send) => {
        await send();
        return refusal(409, "some_later_code");
      },
    ],
  ];
  for (const [name, hook] of rows)
    it(`${name}: the status says maybe, and Try again finds the lock and copies`, async () => {
      const { o, n, hooks } = pair();
      await confirmed(o, n);
      hooks[LOCK] = hook;
      expect((await lockNow(n)).ok).toBe(false);
      expect([o.state(), see(n)]).toEqual([
        "move",
        {
          phase: "failed",
          locked: "maybe",
          code: "lock_unknown",
          retryable: true,
        },
      ]);
      expect(await pullAgain(n)).toEqual(READY);
    });

  it("the cancel says maybe, with a message, also after a restart here", async () => {
    const { o, n, hooks, boot } = pair();
    await confirmed(o, n);
    hooks[LOCK] = rows[0][1];
    await lockNow(n);
    const n2 = boot();
    n2.moveIn.recoverAtBoot();
    expect(await cancelled(n2)).toEqual({
      cancelled: true,
      oldOfficeLocked: "maybe",
      message: expect.any(String),
    } as never);
    expect(o.state()).toBe("move");
  });
});

it("a refusal of the old office itself goes back to confirm, not locked; the owner may lock again", async () => {
  const { o, n, hooks } = pair();
  await confirmed(o, n);
  const answers: [number, string][] = [
    [400, "invalid_request"],
    [413, "body_too_large"],
    [409, "preflight_stale"],
    [409, "no_service_manager"],
    [409, "member_os_users"],
    [409, "turns_changed"],
    [409, "folders_changed"],
    [500, "lock_failed"],
    [409, "copy_only"],
    [401, "move_session_invalid"],
  ];
  for (const [status, code] of answers) {
    hooks[LOCK] = async () => refusal(status, code);
    expect(said(await lockNow(n))).toEqual([status, code]);
    expect([code, see(n)]).toEqual([
      code,
      { phase: "confirm", locked: false, code: null },
    ]);
  }
  hooks[LOCK] = undefined;
  expect((await lockNow(n)).ok).toBe(true);
  await waitPhase(n.moveIn, [...TERMINAL]);
  expect(see(n)).toEqual(READY);
});

it("a refusal after an unclear lock leaves the first one open: still maybe", async () => {
  const { o, n, hooks } = pair();
  await confirmed(o, n);
  const maybe = { phase: "confirm", locked: "maybe" as const, code: null };
  // The first lock is still on its way.
  hooks[LOCK] = async () => new Response("Bad gateway", { status: 502 });
  await lockNow(n);
  expect(await pullAgain(n)).toEqual(maybe);
  await n.moveIn.settled();
  hooks[LOCK] = async () => refusal(409, "turns_changed");
  await lockNow(n);
  expect(see(n)).toEqual(maybe);
  hooks[LOCK] = undefined;
  expect((await lockNow(n)).ok).toBe(true);
  await waitPhase(n.moveIn, [...TERMINAL]);
  expect(see(n)).toEqual(READY);
});

it("Try again after a failure before any lock never says locked", async () => {
  const { o, n, hooks } = pair();
  hooks[PREFLIGHT] = async () => new Response("", { status: 502 });
  await n.moveIn.start({ code: o.mint(), by: OWNER });
  expect(see(n)).toMatchObject({ phase: "failed", locked: false });
  hooks[PREFLIGHT] = undefined;
  const h = hold(hooks, STATUS);
  await n.moveIn.retryPull({ by: OWNER });
  await waitFor(() => h.held.n > 0);
  expect(see(n)).toEqual({ phase: "waiting", locked: false, code: null });
  h.release();
  expect((await waitPhase(n.moveIn, ["confirm", "failed"])).phase).toBe(
    "confirm",
  );
});

// ---- this office cannot write its state ----

const WRITE_FAILED = {
  phase: "failed",
  code: "state_write_failed",
  retryable: true,
};

describe("a write of this office fails before the copy", () => {
  // The request of the start whose answer finds the disk refusing.
  for (const [name, path, start] of [
    ["the preflight's start", PREFLIGHT, [500, "state_write_failed"]],
    ["the preflight's result", PREFLIGHT_JOB, 202],
  ] as const)
    it(`at ${name}: the pairing stays, and Try again reaches confirm`, async () => {
      const { o, n, hooks } = pair();
      hooks[path] = async (send) => {
        const res = await send();
        const b = (await res.clone().json()) as { state?: string };
        if (path === PREFLIGHT || b.state === "ready") readOnly(n.root);
        return res;
      };
      const a = await n.moveIn.start({ code: o.mint(), by: OWNER });
      expect(said(a)).toEqual(start as never);
      await waitPhase(n.moveIn, ["failed", "confirm"]);
      writable(n.root);
      hooks[path] = undefined;
      expect(see(n)).toEqual({ ...WRITE_FAILED, locked: false });
      expectOwnError(
        (n.moveIn.status() as { error?: { message: string } }).error?.message,
      );
      expect(await pullAgain(n)).toMatchObject({
        phase: "confirm",
        locked: false,
      });
    });

  it("at the start of a copy of an office: the pairing stays, and Try again asks for the copy", async () => {
    const { o, n, hooks } = pair();
    hooks[REDEEM] = async (send) => {
      const res = await send();
      readOnly(n.root);
      return res;
    };
    const { code } = mintMoveCode(o.root, {
      origin: ORIGIN,
      by: "Morgan",
      kind: "copy",
      now: new Date(),
    });
    const a = await n.moveIn.start({ code, by: OWNER });
    writable(n.root);
    expect(said(a)).toEqual([500, "state_write_failed"]);
    expect(see(n)).toEqual({ ...WRITE_FAILED, locked: false });
    expect(paths(o, MANIFEST)).toBe(0);
    expect(said(await n.moveIn.retryPull({ by: OWNER }))).toBe(202);
    await n.moveIn.settled();
    expect(paths(o, MANIFEST)).toBe(1);
  });

  it("at the lock: nothing is sent, and the owner may lock again", async () => {
    const { o, n } = pair();
    await confirmed(o, n);
    readOnly(n.root);
    const a = await lockNow(n);
    writable(n.root);
    expect(said(a)).toEqual([500, "state_write_failed"]);
    expect(see(n)).toEqual({ phase: "confirm", locked: false, code: null });
    expect([o.state(), paths(o, LOCK)]).toEqual(["paired", 0]);
    expect((await lockNow(n)).ok).toBe(true);
    await waitPhase(n.moveIn, [...TERMINAL]);
    expect(see(n)).toEqual(READY);
  });

  it("at the way back from a refused lock: confirm, not locked", async () => {
    const { o, n, hooks } = pair();
    await confirmed(o, n);
    hooks[LOCK] = async () => {
      readOnly(n.root);
      return refusal(409, "turns_changed");
    };
    const a = await lockNow(n);
    writable(n.root);
    hooks[LOCK] = undefined;
    expect(said(a)).toEqual([409, "turns_changed"]);
    expect(see(n)).toEqual({ phase: "confirm", locked: false, code: null });
    expect((await lockNow(n)).ok).toBe(true);
    await waitPhase(n.moveIn, [...TERMINAL]);
    expect(see(n)).toEqual(READY);
  });

  it("during the live pass: the pass still ends, so the card never waits for one that is over", async () => {
    const { o, n, hooks } = pair({ live: true });
    hooks[MANIFEST] = async (send) => {
      const res = await send();
      readOnly(n.root);
      return res;
    };
    await confirmed(o, n);
    writable(n.root);
    expect(n.moveIn.status().phase).toBe("confirm");
    expect(liveOf(n)?.phase).toBe("ready");
  });
});

describe("a write of this office fails after the lock", () => {
  it("just after the old office said yes: the status says locked, not maybe", async () => {
    const { o, n, hooks } = pair();
    await confirmed(o, n);
    hooks[LOCK] = async (send) => {
      const res = await send();
      readOnly(n.root);
      return res;
    };
    await lockNow(n);
    await n.moveIn.settled();
    writable(n.root);
    expect([o.state(), see(n)]).toEqual([
      "move",
      { ...WRITE_FAILED, locked: true },
    ]);
    // The old office can still walk for the copy that this failure ended.
    const until = Date.now() + 10_000;
    let last = await pullAgain(n);
    while (last.code === "manifest_running" && Date.now() < until) {
      await Bun.sleep(20);
      last = await pullAgain(n);
    }
    expect(last).toEqual(READY);
  });

  it("when Try again learns that the old office is locked: the same", async () => {
    const { o, n, hooks } = pair();
    await confirmed(o, n);
    hooks[LOCK] = async (send) => {
      await send();
      throw new Error("socket closed");
    };
    await lockNow(n);
    expect(see(n).locked).toBe("maybe");
    hooks[STATUS] = async (send) => {
      const res = await send();
      readOnly(n.root);
      return res;
    };
    await n.moveIn.retryPull({ by: OWNER });
    await n.moveIn.settled();
    writable(n.root);
    expect(see(n)).toEqual({ ...WRITE_FAILED, locked: true });
  });

  it("during the copy: it ends in a failure that Try again can leave, also when that write fails too", async () => {
    const { o, n, hooks } = pair();
    await confirmed(o, n);
    const h = hold(hooks, BATCH);
    await lockNow(n);
    await waitFor(() => h.held.n > 0);
    expect(n.moveIn.status().phase).toBe("pulling");
    readOnly(n.root);
    h.release();
    await n.moveIn.settled();
    expect(see(n)).toEqual({ ...WRITE_FAILED, locked: true });
    // Still refused: Try again says so and stays possible.
    expect(said(await n.moveIn.retryPull({ by: OWNER }))).toEqual([
      500,
      "state_write_failed",
    ]);
    expect(see(n)).toEqual({ ...WRITE_FAILED, locked: true });
    writable(n.root);
    expect(await pullAgain(n)).toEqual(READY);
  });

  it("at the recovery of a boot: no phase stays that has no job", async () => {
    const { o, n, hooks, boot } = pair();
    await confirmed(o, n);
    const h = hold(hooks, BATCH);
    await lockNow(n);
    await waitFor(() => h.held.n > 0);
    readOnly(n.root);
    const n2 = boot();
    n2.moveIn.recoverAtBoot();
    expect(see(n2)).toEqual({
      phase: "failed",
      locked: true,
      code: "interrupted",
      retryable: true,
    });
    writable(n.root);
  });
});

// ---- finish and cancel ----

describe("a write of this office fails during Finish", () => {
  it("before done: nothing is sent, the copy stays ready, and Finish works later", async () => {
    const { o, n } = await staged();
    readOnly(n.root);
    const a = await finishAs(n);
    expect(said(a)).toEqual([500, "state_write_failed"]);
    expectOwnError((a as { message?: string }).message);
    expect(see(n)).toEqual(READY);
    expect([o.state(), paths(o, DONE)]).toEqual(["move", 0]);
    writable(n.root);
    await finishes(o, n);
  });

  it("no answer to done: the ready copy, and Finish works later", async () => {
    const { o, n, hooks } = await staged();
    hooks[DONE] = async () => {
      readOnly(n.root);
      throw new Error("socket closed");
    };
    expect(said(await finishAs(n))).toEqual([502, "done_failed"]);
    writable(n.root);
    expect(see(n)).toEqual({ ...READY, code: "done_failed" });
    hooks[DONE] = undefined;
    await finishes(o, n);
  });

  it("after done: the ready copy without swap.json and no restart; Finish again goes on to the swap", async () => {
    const { o, n, hooks } = await staged();
    hooks[DONE] = async (send) => {
      const res = await send();
      expect(res.status).toBe(200);
      readOnly(n.root);
      return res;
    };
    const a = await finishAs(n);
    writable(n.root);
    hooks[DONE] = undefined;
    expect(said(a)).toEqual([500, "state_write_failed"]);
    expect(see(n)).toEqual({ ...READY, code: "state_write_failed" });
    expect([o.state(), existsSync(swapFileOf(n)), n.restarts.n]).toEqual([
      "moved",
      false,
      0,
    ]);
    await finishes(o, n);
  });

  it("swap.json can be neither written nor deleted after done: the ready copy, and no step goes on until it can be", async () => {
    const { o, n, hooks } = await staged();
    hooks[DONE] = async (send) => {
      const res = await send();
      mkdirSync(swapFileOf(n));
      return res;
    };
    expect(said(await finishAs(n))).toEqual([500, "state_write_failed"]);
    hooks[DONE] = undefined;
    const back = { ...READY, code: "state_write_failed" };
    expect([o.state(), existsSync(swapFileOf(n)), see(n)]).toEqual([
      "moved",
      true,
      back,
    ]);
    const done = paths(o, DONE);
    expect({
      cancel: await cancelled(n),
      pull: said(await n.moveIn.retryPull({ by: OWNER })),
      finish: said(await finishAs(n)),
    }).toEqual({
      cancel: [500, "state_write_failed"],
      pull: [409, "not_retryable"],
      finish: [500, "state_write_failed"],
    });
    // The refused cancel left the state file: without it, a boot would swap.
    expect(existsSync(join(n.root, MOVE_IN_STATE_FILE))).toBe(true);
    // Finish refused before it asked the old office.
    expect(paths(o, DONE)).toBe(done);
    expect([see(n), n.restarts.n]).toEqual([back, 0]);
    expect(existsSync(join(stageOf(n), ".isomux/agents.json"))).toBe(true);
    rmSync(swapFileOf(n), { recursive: true });
    await finishes(o, n);
  });

  it("a boot that finds a cut Finish and cannot write: the ready copy, and Finish works", async () => {
    const { o, n, hooks, boot } = await staged();
    let sent = false;
    // This process ends here.
    hooks[DONE] = async (send) => {
      await send();
      sent = true;
      return new Promise<Response>(() => {});
    };
    void finishAs(n);
    await waitFor(() => sent);
    hooks[DONE] = undefined;
    readOnly(n.root);
    const n2 = boot();
    n2.moveIn.recoverAtBoot();
    writable(n.root);
    expect(see(n2)).toEqual(READY);
    await finishes(o, n2);
  });
});

describe("a cancel that cannot delete", () => {
  it("the state file: refused, the running copy goes on to its end, and a later cancel works", async () => {
    const { o, n, hooks } = pair();
    await confirmed(o, n);
    const h = hold(hooks, BATCH);
    await lockNow(n);
    await waitFor(() => h.held.n > 0);
    readOnly(n.root);
    const refused = await cancelled(n);
    writable(n.root);
    expect(refused).toEqual([500, "state_write_failed"]);
    expect(n.moveIn.status().phase).toBe("pulling");
    h.release();
    await waitPhase(n.moveIn, [...TERMINAL]);
    expect(see(n)).toEqual(READY);
    expect(await cancelled(n)).toMatchObject({
      cancelled: true,
      oldOfficeLocked: true,
    });
    expect(existsSync(join(n.home, MOVE_IN_DIR))).toBe(false);
  });

  it("the copy: cancelled, and the answer still says that the old office is locked", async () => {
    const { n } = await staged();
    readOnly(n.home);
    const answer = await cancelled(n);
    writable(n.home);
    expect(answer).toMatchObject({ cancelled: true, oldOfficeLocked: true });
    expect(n.moveIn.status().phase).toBe("none");
    expect(existsSync(join(n.root, MOVE_IN_STATE_FILE))).toBe(false);
  });
});

it("a cancel while Try again asks the old office: the late answer brings nothing back", async () => {
  const { o, n, hooks } = pair();
  await confirmed(o, n);
  hooks[LOCK] = async (send) => {
    await send();
    throw new Error("socket closed");
  };
  await lockNow(n);
  // This answer comes although the cancel ended its request.
  const h = hold(hooks, STATUS);
  await n.moveIn.retryPull({ by: OWNER });
  await waitFor(() => h.held.n > 0);
  const cancel = cancelled(n);
  h.release();
  expect(await cancel).toMatchObject({ oldOfficeLocked: "maybe" });
  await n.moveIn.settled();
  expect(n.moveIn.status().phase).toBe("none");
  expect(existsSync(join(n.root, MOVE_IN_STATE_FILE))).toBe(false);
});

it("an answer or a stream that is cut names the old office", async () => {
  const cut = () =>
    new ReadableStream<Uint8Array>({
      pull: (c) => c.error(new Error("socket closed")),
    });
  const unreachable = { code: "old_office_unreachable" };
  await expect(readCapped(new Response(cut()), 100)).rejects.toMatchObject(
    unreachable,
  );
  const stream = idleLimited(cut(), 1_000, new AbortController().signal);
  await expect(stream.next()).rejects.toMatchObject(unreachable);
});

it("a pass that cannot write its copy names this office, not the old one", async () => {
  const { o, n, hooks } = pair({ live: true });
  hooks[MANIFEST] = async (send) => {
    const res = await send();
    readOnly(n.home);
    return res;
  };
  await confirmed(o, n);
  const live = liveOf(n);
  expect(live?.phase).toBe("failed");
  expectOwnError(live?.error?.message);
  await lockNow(n);
  await n.moveIn.settled();
  writable(n.home);
  expect(see(n)).toMatchObject({ phase: "failed", retryable: true });
  expectOwnError(
    (n.moveIn.status() as { error?: { message: string } }).error?.message,
  );
});
