// Public apps (task 505d8d4f): the switch and the door of app-public.ts, with
// a record in memory and a sandbox the test controls. The relay's side of the
// door is in server/test-support/public-apps.test.ts, on a real office.

import { describe, expect, it } from "bun:test";
import {
  createAppPublic,
  DOOR_PROOF_MS,
  type AppPublicDeps,
  type SetPublicResult,
} from "./app-public.ts";
import { AppRegistryError } from "./app-registry.ts";
import type { SetIsolatedResult } from "./app-isolation.ts";
import type { AppRecord } from "../shared/types.ts";

const NAME = "hello";

function record(over: Record<string, unknown> = {}): AppRecord {
  return {
    name: NAME,
    hostLabel: NAME,
    hostGen: 1,
    port: 21000,
    command: "bun run serve.ts",
    cwd: "/site",
    dataDir: "/data/hello",
    userId: "u1",
    username: "Morgan",
    createdBy: "Morgan",
    createdAt: 7,
    ...over,
  } as AppRecord;
}

function rig(first: AppRecord | null = record()) {
  const w = {
    stored: first,
    now: 1_000,
    address: "https://hello.office.example" as string | null,
    running: true,
    changing: false,
    active: true as boolean | "throws",
    asked: 0,
    // Who owns the app does not let it be public.
    ownerRefused: false,
    // Set: the app runs as its owner's own OS user, and this answers its proof.
    proof: null as null | (() => Promise<boolean>),
    proofs: 0,
    // The switch's answer; null: it works.
    fails: null as string | null,
    writeFails: false,
    switches: [] as boolean[],
    strangersClosed: 0,
    // Runs inside a switch, before it changes the record.
    during: (_on: boolean): void | Promise<void> => {},
  };
  const deps: AppPublicDeps = {
    registry: {
      get: (name) => (w.stored?.name === name ? w.stored : null),
      update: (name, patch) => {
        if (w.stored?.name !== name) return null;
        if (w.writeFails)
          throw new AppRegistryError("persist_failed", "the disk is full");
        const next: AppRecord = { ...w.stored, ...patch } as AppRecord;
        if (patch.public === false) delete next.public;
        if (patch.isolated === false) delete next.isolated;
        return (w.stored = next);
      },
    },
    registrationKey: (app) => `${app.hostLabel} ${app.hostGen}`,
    publicUrl: () => w.address,
    running: () => w.running,
    isolationActive: () => {
      w.asked++;
      if (w.active === "throws") throw new Error("systemctl did not answer");
      return w.active;
    },
    ownerRefused: () => w.ownerRefused,
    proveIsolation: () => {
      if (w.proof === null) return null;
      w.proofs++;
      return w.proof();
    },
    changing: () => w.changing,
    switchIsolation: async (_name, on): Promise<SetIsolatedResult> => {
      w.switches.push(on);
      await w.during(on);
      if (w.fails !== null)
        return { ok: false, error: w.fails, restored: true };
      if (!w.stored)
        return { ok: false, error: "the app was deleted", restored: false };
      const { isolated: _was, ...rest } = w.stored;
      w.stored = on ? { ...rest, isolated: true } : rest;
      return { ok: true, app: w.stored };
    },
    closeStrangers: () => void w.strangersClosed++,
    now: () => w.now,
  };
  return { w, app: createAppPublic(deps) };
}

const PUBLIC = { public: true, isolated: true };
const allowed = () => true;
const codeOf = (result: SetPublicResult) => (result.ok ? "ok" : result.code);
const flags = (app: AppRecord | null) => ({
  public: app?.public === true,
  isolated: app?.isolated === true,
});

describe("the door", () => {
  const cases: [string, Record<string, unknown>, boolean | "throws", string][] =
    [
      ["public, in a proved sandbox", PUBLIC, true, "open"],
      ["public, the sandbox not proved", PUBLIC, false, "down"],
      ["public, the proof does not answer", PUBLIC, "throws", "down"],
      ["private", {}, true, "closed"],
      ["private, still in its sandbox", { isolated: true }, true, "closed"],
      ["public with no sandbox", { public: true }, true, "closed"],
      [
        "a damaged public value",
        { public: "yes", isolated: true },
        true,
        "closed",
      ],
      ["public: 1", { public: 1, isolated: true }, true, "closed"],
    ];
  for (const [name, over, active, want] of cases)
    it(`${name}: ${want}`, () => {
      const stored = record(over);
      const { w, app } = rig(stored);
      w.active = active;
      expect(app.door(stored)).toBe(want as never);
      // A closed door runs no systemctl: every signed-out request to every
      // private app asks it.
      expect(w.asked).toBe(want === "closed" ? 0 : 1);
    });

  it("trusts a proof for DOOR_PROOF_MS, per registration, and the record never", () => {
    const stored = record(PUBLIC);
    const { w, app } = rig(stored);
    expect(app.door(stored)).toBe("open");
    w.active = false;
    w.now += DOOR_PROOF_MS - 1;
    expect(app.door(stored)).toBe("open");
    expect(app.door(record({ isolated: true }))).toBe("closed");
    expect(app.door(record({ ...PUBLIC, hostGen: 2 }))).toBe("down");
    w.now += 2;
    expect(app.door(stored)).toBe("down");
  });
});

// An app that runs as its owner's own OS user (task b7fb422c): the owner's
// runner proves the sandbox, and a runner that hangs must not hold the office.
describe("the door of an app with a runner of its own", () => {
  function held() {
    let settle!: (ok: boolean) => void;
    let fail!: (error: Error) => void;
    const answer = new Promise<boolean>(
      (ok, no) => ([settle, fail] = [ok, no]),
    );
    return { answer, settle, fail };
  }

  it("is down until a proof is in, asks for one at a time, and trusts it for DOOR_PROOF_MS", async () => {
    const stored = record(PUBLIC);
    const { w, app } = rig(stored);
    const first = held();
    w.proof = () => first.answer;
    expect(app.door(stored)).toBe("down");
    const waits = [app.prove(stored), app.prove(stored), app.prove(stored)];
    expect(waits.every((wait) => wait !== null)).toBe(true);
    expect([w.proofs, app.door(stored)]).toEqual([1, "down"]);
    // A slow answer is as good as a quick one: it counts from its arrival.
    w.now += DOOR_PROOF_MS + 1;
    first.settle(true);
    await Promise.all(waits);
    w.now += DOOR_PROOF_MS - 1;
    expect([app.door(stored), app.prove(stored)]).toEqual(["open", null]);
    w.now += 2;
    expect(app.door(stored)).toBe("down");
    expect(app.prove(stored)).not.toBeNull();
    // The call that blocks the office thread is never made.
    expect([w.proofs, w.asked]).toEqual([2, 0]);
  });

  for (const [what, end] of [
    ["says no", (p: ReturnType<typeof held>) => p.settle(false)],
    ["fails", (p: ReturnType<typeof held>) => p.fail(new Error("gone"))],
  ] as const)
    it(`a proof that ${what} holds the door down, and is not asked again at once`, async () => {
      const stored = record(PUBLIC);
      const { w, app } = rig(stored);
      const proof = held();
      w.proof = () => proof.answer;
      const wait = app.prove(stored);
      end(proof);
      await wait;
      expect([app.door(stored), app.prove(stored), w.proofs]).toEqual([
        "down",
        null,
        1,
      ]);
      w.now += DOOR_PROOF_MS + 1;
      w.proof = async () => true;
      await app.prove(stored);
      expect(app.door(stored)).toBe("open");
    });

  it("asks no runner for an app whose door is closed, nor for an office app", async () => {
    const { w, app } = rig(record(PUBLIC));
    w.proof = async () => true;
    for (const over of [{}, { isolated: true }, { public: true }])
      expect(app.prove(record(over))).toBeNull();
    w.ownerRefused = true;
    expect(app.prove(record(PUBLIC))).toBeNull();
    w.ownerRefused = false;
    w.writeFails = true;
    await app.unpublish(NAME);
    expect(app.prove(w.stored!)).toBeNull();
    expect(w.proofs).toBe(0);
    const office = rig(record(PUBLIC));
    expect(office.app.prove(office.w.stored!)).toBeNull();
    expect(office.app.door(office.w.stored!)).toBe("open");
  });

  // The proof is of the app before it left its sandbox and came back.
  it("an answer that comes after the app was made private does not open it later", async () => {
    const { w, app } = rig(record(PUBLIC));
    const old = held();
    w.proof = () => old.answer;
    const wait = app.prove(w.stored!);
    expect(codeOf(await app.unpublish(NAME))).toBe("ok");
    w.proof = async () => true;
    // Not the old call's answer: that one has not ended.
    expect(codeOf(await app.publish(NAME, 7, allowed))).toBe("ok");
    expect([w.proofs, app.door(w.stored!)]).toEqual([2, "open"]);
    w.now += DOOR_PROOF_MS + 1;
    old.settle(true);
    await wait;
    expect(app.door(w.stored!)).toBe("down");
  });

  it("publish waits for the proof, and for a no it takes the app out again", async () => {
    const { w, app } = rig();
    w.proof = async () => false;
    expect(codeOf(await app.publish(NAME, 7, allowed))).toBe("sandbox_failed");
    expect(w.switches).toEqual([true, false]);
    expect(flags(w.stored)).toEqual({ public: false, isolated: false });
    w.now += DOOR_PROOF_MS + 1;
    w.proof = async () => true;
    expect(codeOf(await app.publish(NAME, 7, allowed))).toBe("ok");
    expect([app.door(w.stored!), w.asked]).toEqual(["open", 0]);
  });

  // MUTANT: publish reads the app again before the proof and not after it.
  it("a change while publish waits for the proof wins", async () => {
    for (const [change, code] of [
      ["registered again", "app_changed"],
      ["made private", "made_private"],
      ["the owner may not", "stays_private"],
    ] as const) {
      const { w, app } = rig();
      const proof = held();
      w.proof = () => proof.answer;
      const publish = app.publish(NAME, 7, allowed);
      for (let i = 0; i < 100 && w.proofs === 0; i++) await Bun.sleep(0);
      expect(w.proofs).toBe(1);
      if (change === "registered again") w.stored = record({ hostGen: 2 });
      if (change === "made private")
        expect((await app.unpublish(NAME)).ok).toBe(true);
      if (change === "the owner may not") w.ownerRefused = true;
      proof.settle(true);
      expect([change, codeOf(await publish)]).toEqual([change, code]);
      expect([change, flags(w.stored)]).toEqual([
        change,
        { public: false, isolated: false },
      ]);
    }
  });
});

describe("an app whose owner may not make it public", () => {
  it("has a closed door, also when its record says public and the sandbox is proved", () => {
    const { w, app } = rig(record(PUBLIC));
    expect(app.door(w.stored!)).toBe("open");
    w.ownerRefused = true;
    expect(app.door(w.stored!)).toBe("closed");
  });

  it("is refused before the switch, also with a record that says public", async () => {
    for (const over of [{}, PUBLIC]) {
      const { w, app } = rig(record(over));
      w.ownerRefused = true;
      expect(app.refusal(w.stored!)?.code).toBe("stays_private");
      expect(codeOf(await app.publish(NAME, 7, allowed))).toBe("stays_private");
      expect(w.switches).toEqual([]);
    }
  });

  it("is refused when that became true during the switch, and leaves the sandbox", async () => {
    const { w, app } = rig();
    w.during = (on) => void (w.ownerRefused ||= on);
    expect(codeOf(await app.publish(NAME, 7, allowed))).toBe("stays_private");
    expect(w.switches).toEqual([true, false]);
    expect(flags(w.stored)).toEqual({ public: false, isolated: false });
  });

  it("can still be made private", async () => {
    const { w, app } = rig(record(PUBLIC));
    w.ownerRefused = true;
    expect(codeOf(await app.unpublish(NAME))).toBe("ok");
    expect(flags(w.stored)).toEqual({ public: false, isolated: false });
  });
});

// A move to another OS user (member-app-move.ts) closes the app first.
describe("close and busy", () => {
  it("close shuts the door in the same turn and leaves the app in its sandbox", () => {
    const { w, app } = rig(record(PUBLIC));
    expect(app.door(w.stored!)).toBe("open");
    expect(flags(app.close(NAME))).toEqual({ public: false, isolated: true });
    expect(flags(w.stored)).toEqual({ public: false, isolated: true });
    expect([app.door(record(PUBLIC)), w.strangersClosed]).toEqual([
      "closed",
      1,
    ]);
    expect(w.switches).toEqual([]);
    // Not public: nothing to tell.
    expect([app.close(NAME), app.close("other")]).toEqual([null, null]);
  });

  it("close throws when the record cannot be written, with the door shut", () => {
    const { w, app } = rig(record(PUBLIC));
    w.writeFails = true;
    expect(() => app.close(NAME)).toThrow();
    expect(flags(w.stored).public).toBe(true);
    expect([app.door(w.stored!), w.strangersClosed]).toEqual(["closed", 1]);
  });

  // MUTANT: busy is only the switch. The wait for the proof comes after it.
  it("busy holds from the start of a publish to its end, whatever the end", async () => {
    for (const ok of [true, false]) {
      const { w, app } = rig();
      const seen: boolean[] = [];
      w.during = () => void seen.push(app.busy(NAME), app.busy("other"));
      w.proof = async () => {
        seen.push(app.busy(NAME));
        return ok;
      };
      expect(app.busy(NAME)).toBe(false);
      expect((await app.publish(NAME, 7, allowed)).ok).toBe(ok);
      expect(seen.slice(0, 3)).toEqual([true, false, true]);
      expect(app.busy(NAME)).toBe(false);
    }
    const { w, app } = rig();
    w.changing = true;
    expect(app.busy(NAME)).toBe(true);
  });
});

describe("publish", () => {
  it("moves the app into its sandbox first, and opens the door after", async () => {
    const { w, app } = rig();
    const seen: unknown[] = [];
    w.during = () => {
      seen.push(flags(w.stored), app.door(w.stored!));
    };
    const result = await app.publish(NAME, 7, allowed);
    expect(codeOf(result)).toBe("ok");
    expect(seen).toEqual([{ public: false, isolated: false }, "closed"]);
    expect(w.switches).toEqual([true]);
    expect(flags(w.stored)).toEqual({ public: true, isolated: true });
    expect(result.ok && flags(result.app)).toEqual({
      public: true,
      isolated: true,
    });
    expect(app.door(w.stored!)).toBe("open");
    // Again: nothing to do.
    expect(codeOf(await app.publish(NAME, 7, allowed))).toBe("ok");
    expect(w.switches).toEqual([true]);
  });

  const refused: [string, (w: ReturnType<typeof rig>["w"]) => void, unknown][] =
    [
      ["no such app", (w) => (w.stored = null), null],
      [
        "another registration of the name",
        (w) => (w.stored = record({ createdAt: 8 })),
        "app_changed",
      ],
      [
        "an office with no public address",
        (w) => (w.address = null),
        "no_public_address",
      ],
      // The watch of the switch needs a process.
      ["a stopped app", (w) => (w.running = false), "app_not_running"],
      ["a switch that runs", (w) => (w.changing = true), "app_changing"],
    ];
  for (const [name, change, code] of refused)
    it(`refuses ${name} before it touches the app`, async () => {
      const { w, app } = rig();
      change(w);
      const before = w.stored;
      const result = await app.publish(NAME, 7, allowed);
      expect({ ok: result.ok, code: codeOf(result) }).toEqual({
        ok: false,
        code: code as never,
      });
      expect(w.switches).toEqual([]);
      expect(w.stored).toBe(before);
    });

  it("a sandbox that refuses the app leaves it private, with the reason", async () => {
    const { w, app } = rig();
    w.fails = "bubblewrap is not installed";
    const result = await app.publish(NAME, 7, allowed);
    expect(codeOf(result)).toBe("sandbox_failed");
    expect(!result.ok && result.error).toContain("bubblewrap is not installed");
    expect(flags(w.stored)).toEqual({ public: false, isolated: false });
  });

  // The switch answers ok at once for an app that is already isolated, so its
  // ok is no proof.
  it("an app in its sandbox with no proof stays private", async () => {
    const { w, app } = rig(record({ isolated: true }));
    w.active = false;
    expect(codeOf(await app.publish(NAME, 7, allowed))).toBe("sandbox_failed");
    expect(flags(w.stored).public).toBe(false);
  });

  it("a name registered again during the switch is not opened", async () => {
    const { w, app } = rig();
    // The same createdAt: only the registration tells them apart.
    w.during = () => void (w.stored = record({ hostGen: 2 }));
    expect(codeOf(await app.publish(NAME, 7, allowed))).toBe("app_changed");
    expect(flags(w.stored).public).toBe(false);
  });

  it("a failed write takes the app out of its sandbox again", async () => {
    const { w, app } = rig();
    w.during = (on) => void (w.writeFails = on);
    expect(codeOf(await app.publish(NAME, 7, allowed))).toBe("persist_failed");
    expect(w.switches).toEqual([true, false]);
    expect(flags(w.stored)).toEqual({ public: false, isolated: false });
  });

  // The caller is asked again after the wait: an owner can lose the right
  // while the app moves.
  for (const wasIsolated of [false, true])
    it(`a caller who lost the right during the switch opens nothing, ${wasIsolated ? "and an app that was in its sandbox stays there" : "and the app moves out again"}`, async () => {
      const { w, app } = rig(record(wasIsolated ? { isolated: true } : {}));
      let may = true;
      w.during = (on) => void (may &&= !on);
      const result = await app.publish(NAME, 7, () => may);
      expect(result.ok).toBe(false);
      expect(w.switches).toEqual(wasIsolated ? [true] : [true, false]);
      expect(flags(w.stored)).toEqual({ public: false, isolated: wasIsolated });
      expect(app.door(w.stored!)).toBe("closed");
    });

  it("an unpublish during the switch wins, and publish moves the app out itself", async () => {
    const { w, app } = rig();
    let off: SetPublicResult | null = null;
    w.during = async (on) => {
      if (!on) return;
      w.changing = true;
      off = await app.unpublish(NAME);
      w.changing = false;
    };
    expect(codeOf(await app.publish(NAME, 7, allowed))).toBe("made_private");
    // The caller of the unpublish got what it asked for.
    expect(off as SetPublicResult | null).toMatchObject({ ok: true });
    expect(w.switches).toEqual([true, false]);
    expect(flags(w.stored)).toEqual({ public: false, isolated: false });
    // The next publish is not held by the old unpublish.
    w.during = () => {};
    expect(codeOf(await app.publish(NAME, 7, allowed))).toBe("ok");
    expect(app.door(w.stored!)).toBe("open");
  });
});

describe("unpublish", () => {
  it("closes the door and every stranger before the app leaves its sandbox", async () => {
    const { w, app } = rig(record(PUBLIC));
    expect(app.door(w.stored!)).toBe("open");
    const seen: unknown[] = [];
    w.during = () => {
      seen.push(flags(w.stored), app.door(w.stored!), w.strangersClosed);
    };
    const told: unknown[] = [];
    const result = await app.unpublish(NAME, (closed) =>
      told.push(flags(closed), [...w.switches]),
    );
    expect(codeOf(result)).toBe("ok");
    expect(told).toEqual([{ public: false, isolated: true }, []]);
    expect(seen).toEqual([{ public: false, isolated: true }, "closed", 1]);
    expect(w.switches).toEqual([false]);
    expect(flags(w.stored)).toEqual({ public: false, isolated: false });
  });

  // A full disk must not hold the door open.
  it("a failed write still closes the door, until a publish that is written", async () => {
    const { w, app } = rig(record(PUBLIC));
    expect(app.door(w.stored!)).toBe("open");
    w.writeFails = true;
    expect(codeOf(await app.unpublish(NAME))).toBe("persist_failed");
    // The enabling condition: the record still says public.
    expect(flags(w.stored)).toEqual({ public: true, isolated: true });
    expect(app.door(w.stored!)).toBe("closed");
    expect(w.strangersClosed).toBe(1);
    // A publish that is not written opens nothing.
    expect(codeOf(await app.publish(NAME, 7, allowed))).toBe("persist_failed");
    expect(app.door(w.stored!)).toBe("closed");
    w.writeFails = false;
    expect(codeOf(await app.publish(NAME, 7, allowed))).toBe("ok");
    expect(flags(w.stored)).toEqual({ public: true, isolated: true });
    expect(app.door(w.stored!)).toBe("open");
  });

  it("an app that cannot leave its sandbox is private, says so, and can try again", async () => {
    const { w, app } = rig(record(PUBLIC));
    w.fails = "the app did not stop";
    const result = await app.unpublish(NAME);
    expect(codeOf(result)).toBe("sandbox_failed");
    expect(!result.ok && result.error).toContain("the app did not stop");
    expect(flags(w.stored)).toEqual({ public: false, isolated: true });
    w.fails = null;
    expect(codeOf(await app.unpublish(NAME))).toBe("ok");
    expect(w.switches).toEqual([false, false]);
    expect(flags(w.stored)).toEqual({ public: false, isolated: false });
  });

  it("a plain app needs no switch, and an unknown one is unknown", async () => {
    const { w, app } = rig();
    expect(codeOf(await app.unpublish(NAME))).toBe("ok");
    expect(w.switches).toEqual([]);
    expect(await app.unpublish("other")).toMatchObject({
      ok: false,
      code: null,
    });
  });

  // An owner's own OS user, a container, a stopped app: none may hold it.
  it("works with no address and no running process", async () => {
    const { w, app } = rig(record(PUBLIC));
    w.address = null;
    w.running = false;
    w.active = "throws";
    expect(codeOf(await app.unpublish(NAME))).toBe("ok");
    expect(flags(w.stored)).toEqual({ public: false, isolated: false });
  });
});
