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
