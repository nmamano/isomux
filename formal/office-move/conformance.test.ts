// The conformance block of OfficeMove.tla against the server. Each value is
// compared with what the real code does: the state file of the old office, its
// MOVE-locked server, the move-in of the new office and the swap at boot. A
// state, a phase or an order of writes that changes in the code fails here
// until the spec decides about it.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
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
import { moveLockedResponse } from "../../server/move-locked-office.ts";
import type { MoveInState } from "../../server/office-move-in.ts";
import { runMoveInSwapAtBoot } from "../../server/office-move-swap.ts";
import {
  cancelMove,
  cancelMoveByCode,
  killMoveForLockdown,
  markMoveDone,
  markMoveLocked,
  mintMoveCode,
  MOVE_CANCELLED_FILE,
  MOVE_IN_DIR,
  MOVE_IN_STATE_FILE,
  MOVE_SESSION_TTL_MS,
  moveBootMode,
  parseMoveCode,
  readMoveCancelled,
  readMoveState,
  redeemMoveCode,
  type MoveState,
} from "../../server/office-move.ts";
import {
  cleanupMoveInHarness,
  finishAs,
  moveInBed,
  newOffice,
  oldOffice,
  ORIGIN,
  OWNER,
  swapFileOf,
  toEnd,
  writeUsers,
  type NewOffice,
  type OldOffice,
} from "../../server/test-support/office-move-in-harness.ts";
import {
  afterBlock,
  parseConformanceBlock,
  stringMap,
  stringSet,
  strings,
  type TlaValue,
} from "../tla-literal.ts";

const REPO = join(import.meta.dir, "../..");
const SPEC = readFileSync(join(import.meta.dir, "OfficeMove.tla"), "utf8");
const DEFS = parseConformanceBlock(SPEC);

function def(name: string): TlaValue {
  const value = DEFS.get(name);
  if (!value) throw new Error(`${name} is not in the conformance block`);
  return value;
}
const setOf = (name: string) => stringSet(def(name), name);
const mapOf = (name: string) => stringMap(def(name), name);
const seqOf = (name: string) => strings(def(name), name);

type OldState = "none" | MoveState["state"];
type Phase = MoveInState["phase"];
// Records, so that a state or a phase added to the code fails the type check.
const STATES = Object.keys({
  none: 1,
  code: 1,
  paired: 1,
  move: 1,
  moved: 1,
} satisfies Record<OldState, 1>).sort() as OldState[];
const PHASES = Object.keys({
  preflight: 1,
  confirm: 1,
  locking: 1,
  waiting: 1,
  manifest: 1,
  pulling: 1,
  checking: 1,
  staged: 1,
  incomplete: 1,
  finishing: 1,
  swapping: 1,
  failed: 1,
} satisfies Record<Phase, 1>).sort() as Phase[];

const T0 = new Date("2026-12-01T12:00:00Z");
const NO_ROOT_MARKER = { rootMarkerDir: "/nonexistent" };

beforeEach(() => {
  moveInBed.dir = mkdtempSync(join(tmpdir(), "formal-office-move-"));
});
afterEach(cleanupMoveInHarness);

/** A state root in `state`, made by the real steps, with its move code. */
function rootIn(state: OldState): { root: string; code: string } {
  const root = mkdtempSync(join(moveInBed.dir, `${state}-`));
  if (state === "none") return { root, code: "" };
  const { code } = mintMoveCode(root, {
    origin: ORIGIN,
    by: "Morgan",
    now: T0,
  });
  if (state === "code") return { root, code };
  const box = { release: null, commit: "c", homePath: "/h", stateRoot: "/h/s" };
  const paired = redeemMoveCode(root, {
    token: parseMoveCode(code)!.token,
    newBox: box,
    ours: box,
    now: T0,
  });
  if (!paired.ok) throw new Error(`redeem: ${paired.error}`);
  if (state === "paired") return { root, code };
  markMoveLocked(root, { preflightId: "p", now: T0 });
  if (state === "moved")
    markMoveDone(root, { manifestId: "m", newOrigin: ORIGIN, now: T0 });
  return { root, code };
}

const stateOf = (root: string, now = T0): OldState =>
  readMoveState(root, now).current?.state ?? "none";

/** The states in which `step` leaves the state `to`. */
function takes(
  step: (at: { root: string; code: string }) => unknown,
  to: OldState,
): OldState[] {
  return STATES.filter((from) => {
    const at = rootIn(from);
    expect(stateOf(at.root)).toBe(from);
    const before = readMoveState(at.root, T0).current;
    try {
      step(at);
    } catch {
      return false;
    }
    const after = readMoveState(at.root, T0).current;
    return (
      (after?.state ?? "none") === to &&
      JSON.stringify(after) !== JSON.stringify(before)
    );
  });
}

describe("the old office", () => {
  it("has the states of the spec", () => {
    expect(STATES).toEqual(setOf("OLD_STATES") as OldState[]);
  });

  it("a restart serves the move page in the states of the spec", () => {
    const modes = STATES.filter(
      (s) => moveBootMode(rootIn(s).root, NO_ROOT_MARKER) === "move",
    );
    expect(modes).toEqual(setOf("MOVE_BOOT_STATES") as OldState[]);
  });

  it("the states that end by themselves", () => {
    const late = new Date(T0.getTime() + 2 * MOVE_SESSION_TTL_MS);
    const ended = STATES.filter(
      (s) => s !== "none" && stateOf(rootIn(s).root, late) === "none",
    );
    expect(ended).toEqual(setOf("EXPIRING_STATES") as OldState[]);
  });

  it("each step takes effect only in the states of the spec", () => {
    expect({
      mint: takes(
        ({ root }) =>
          mintMoveCode(root, { origin: ORIGIN, by: "Morgan", now: T0 }),
        "code",
      ),
      lock: takes(
        ({ root }) => markMoveLocked(root, { preflightId: "p", now: T0 }),
        "move",
      ),
      done: takes(
        ({ root }) =>
          markMoveDone(root, { manifestId: "n", newOrigin: ORIGIN, now: T0 }),
        "moved",
      ),
      ownerCancel: takes(({ root }) => cancelMove(root, T0), "none"),
      codeCancel: takes(
        ({ root, code }) => cancelMoveByCode(root, code, T0),
        "none",
      ),
    }).toEqual({
      mint: setOf("MINT_STATES") as OldState[],
      lock: setOf("LOCK_STATES") as OldState[],
      done: setOf("DONE_STATES") as OldState[],
      ownerCancel: setOf("OWNER_CANCEL_STATES") as OldState[],
      codeCancel: setOf("CODE_CANCEL_STATES") as OldState[],
    });
  });

  it("the cancel page asks for confirmMoved in the states of the spec", async () => {
    const asks: OldState[] = [];
    for (const s of setOf("CODE_CANCEL_STATES") as OldState[]) {
      const { root, code } = rootIn(s);
      const post = (body: object) =>
        moveLockedResponse(
          new Request(`${ORIGIN}/api/move/cancel`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
          { stateRoot: root, requestStop: () => {}, now: () => T0 },
        );
      if ((await post({ code })).status !== 200) {
        asks.push(s);
        expect(stateOf(root)).toBe(s);
        expect((await post({ code, confirmMoved: true })).status).toBe(200);
      }
      expect(stateOf(root)).toBe("none");
    }
    expect(asks).toEqual(setOf("CONFIRM_STATES") as OldState[]);
  });

  it("a lockdown ends the states of the spec", () => {
    const ends: OldState[] = [];
    for (const s of STATES.filter((s) => s !== "none")) {
      const { root } = rootIn(s);
      killMoveForLockdown(root);
      const left = readMoveState(root, T0).current;
      if (!left) {
        ends.push(s);
        continue;
      }
      // What stays has no key and no session (NoWorkingCode), and the unlock's
      // boot is locked for the move.
      expect(left).toMatchObject({ state: s, key: "", sessionHash: "" });
      expect(moveBootMode(root, NO_ROOT_MARKER)).toBe("move");
    }
    expect(ends).toEqual(setOf("LOCKDOWN_ENDS") as OldState[]);
  });

  it("the cancel by code writes its record before it deletes the state", () => {
    expect(seqOf("CANCEL_STEPS")).toEqual(["record", "state"]);
    const { root, code } = rootIn("move");
    // A record that cannot be written: the state must still be there.
    mkdirSync(join(root, MOVE_CANCELLED_FILE));
    expect(() => cancelMoveByCode(root, code, T0)).toThrow();
    expect(stateOf(root)).toBe("move");
    rmSync(join(root, MOVE_CANCELLED_FILE), { recursive: true });
    expect(cancelMoveByCode(root, code, T0)).toBe(true);
    expect(readMoveCancelled(root)).not.toBe(null);
    expect(stateOf(root)).toBe("none");
  });
});

// ---- the new office ----

function pair(wrap?: (o: OldOffice) => OldOffice["fetch"]) {
  const o = oldOffice();
  writeUsers(o.root, [{ id: "u-old", name: "Riley", role: "owner" }]);
  const n = newOffice(o, wrap ? { fetch: wrap(o) } : {});
  writeUsers(n.root, [{ id: OWNER.id, name: OWNER.name, role: "owner" }]);
  return { o, n };
}

const diskPhase = (n: NewOffice): string | null => {
  const file = join(n.root, MOVE_IN_STATE_FILE);
  return existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as { phase: string }).phase
    : null;
};

const doneCode = async (
  o: OldOffice,
  session: string,
  manifestId: string,
): Promise<string> => {
  const r = await o.fetch(`${ORIGIN}/api/move/done`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${session}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ manifestId, newOrigin: "https://new.example.com" }),
  });
  const b = (await r.json()) as { error?: { code: string } };
  return b.error?.code ?? "ok";
};

describe("the new office", () => {
  it("`done` answers with the codes of the spec", async () => {
    const { o, n } = pair();
    expect((await toEnd(o, n)).phase).toBe("staged");
    const s = JSON.parse(
      readFileSync(join(n.root, MOVE_IN_STATE_FILE), "utf8"),
    ) as { session: string; manifestId: string };
    const unserved = await doneCode(o, s.session, "another-manifest");
    const gone = await doneCode(o, "wrong-session", s.manifestId);
    expect(await doneCode(o, s.session, s.manifestId)).toBe("ok");
    const refused = await doneCode(o, s.session, s.manifestId);
    expect({ unserved, refused, gone }).toEqual(
      mapOf("DONE_ANSWERS") as Record<"unserved" | "refused" | "gone", string>,
    );
  });

  it("a boot and a cancel treat each phase as the spec says", async () => {
    const { o, n } = pair();
    expect((await toEnd(o, n)).phase).toBe("staged");
    const staged = JSON.parse(
      readFileSync(join(n.root, MOVE_IN_STATE_FILE), "utf8"),
    ) as object;
    const inPhase = (phase: Phase, name: string) => {
      const root = join(moveInBed.dir, name, "home", ".isomux");
      mkdirSync(root, { recursive: true });
      writeFileSync(
        join(root, MOVE_IN_STATE_FILE),
        JSON.stringify({
          ...staged,
          phase,
          from: "staged",
          error: { code: "x", message: "x" },
          retryable: true,
        }),
      );
      return newOffice(o, { name });
    };
    const boots: Record<string, string | null> = {};
    const noCancel: Phase[] = [];
    for (const phase of PHASES) {
      const booted = inPhase(phase, `boot-${phase}`);
      booted.moveIn.recoverAtBoot();
      boots[phase] = diskPhase(booted);
      const there = inPhase(phase, `cancel-${phase}`);
      if (!(await there.moveIn.cancel({ by: OWNER })).ok) noCancel.push(phase);
      expect([phase, diskPhase(there)]).toEqual([
        phase,
        noCancel.includes(phase) ? phase : null,
      ]);
    }
    expect(boots).toEqual(mapOf("BOOT_PHASES"));
    expect(noCancel).toEqual(setOf("NO_CANCEL_PHASES") as Phase[]);
  });

  it("finish writes in the order of the spec", async () => {
    const seen: string[] = [];
    const at: { n: NewOffice | null } = { n: null };
    const { o, n } = pair((o) => async (url, init) => {
      if (!url.endsWith("/api/move/done")) return o.fetch(url, init);
      if (diskPhase(at.n!) === "finishing" && !existsSync(swapFileOf(at.n!)))
        seen.push("finishing");
      const res = await o.fetch(url, init);
      if (o.state() === "moved") seen.push("done");
      // swap.json cannot be written: a `swapping` on the disk now would have
      // been written before it.
      mkdirSync(join(swapFileOf(at.n!), "in-the-way"), { recursive: true });
      return res;
    });
    at.n = n;
    expect((await toEnd(o, n)).phase).toBe("staged");
    expect((await finishAs(n)).ok).toBe(false);
    expect(diskPhase(n)).not.toBe("swapping");
    seen.push("swapfile");
    // The way is free, after a restart.
    rmSync(swapFileOf(n), { recursive: true });
    const again = newOffice(o, {});
    again.moveIn.recoverAtBoot();
    expect((await finishAs(again)).ok).toBe(true);
    expect(existsSync(swapFileOf(again))).toBe(true);
    if (diskPhase(again) === "swapping") seen.push("swapping");
    expect(seen).toEqual(seqOf("FINISH_STEPS"));
  });

  it("the swap ends in the order of the spec, and a boot cut before the last step does it", async () => {
    const { o, n } = pair();
    expect((await toEnd(o, n)).phase).toBe("staged");
    expect((await finishAs(n)).ok).toBe(true);
    // The harness's old home has a read-only folder; a rename needs write.
    chmodSync(join(n.home, MOVE_IN_DIR, "stage/ro"), 0o700);
    const steps: string[] = [];
    const swap = (cut: boolean) =>
      runMoveInSwapAtBoot({
        home: n.home,
        stateRoot: n.root,
        ...NO_ROOT_MARKER,
        now: () => T0,
        onStep: (step) => {
          if (cut && step === seqOf("SWAP_END").at(-1)) throw new Error("cut");
          steps.push(step);
        },
      });
    expect(() => swap(true)).toThrow("cut");
    expect(diskPhase(n)).toBe("moved");
    expect(existsSync(swapFileOf(n))).toBe(true);
    expect(swap(false).kind).toBe("swapped");
    expect(steps.slice(-2)).toEqual(seqOf("SWAP_END"));
    expect(existsSync(swapFileOf(n))).toBe(false);
  });
});

describe("the spec", () => {
  it("reads every value of its conformance block", () => {
    const rest = afterBlock(SPEC);
    const unused = [...DEFS.keys()].filter(
      (name) => !new RegExp(`\\b${name}\\b`).test(rest),
    );
    expect(unused).toEqual([]);
  });

  it("each `code:` line names code that is there", () => {
    const lines = [...SPEC.matchAll(/^\\\* code: (.+)$/gm)].map((m) => m[1]);
    expect(lines.length).toBeGreaterThan(10);
    const missing: string[] = [];
    for (const line of lines)
      for (const part of line.replace(/\s*\(.*$/, "").split("; ")) {
        const [path, ...names] = part.split(/,? /).filter(Boolean);
        const text = existsSync(join(REPO, path))
          ? readFileSync(join(REPO, path), "utf8")
          : "";
        for (const name of names)
          // A declaration, or a verb of an API object.
          if (
            !new RegExp(
              `(function|const) ${name}\\b|^\\s+(async )?${name}\\(`,
              "m",
            ).test(text)
          )
            missing.push(`${path} ${name}`);
      }
    expect(missing).toEqual([]);
  });
});
