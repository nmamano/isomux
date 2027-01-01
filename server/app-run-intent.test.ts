// The run intent at boot (task e921f24d): which apps had no unit before the
// boot passes wrote one, which of those start, and how a record from before
// AppRecord.shouldRun existed gets its first value.
//
// Pure: every dependency is a stand-in. The boot wiring and the restore onto
// an empty unit folder are in test-support/app-run-intent-boot.test.ts.

import { describe, expect, it } from "bun:test";
import {
  appsWithoutUnit,
  putBackMovedApps,
  seedRunIntent,
  startWantedApps,
  type PutBackMovedAppsDeps,
  type SeedRunIntentDeps,
  type StartWantedAppsDeps,
} from "./app-run-intent.ts";
import type { AppRuntime } from "./app-supervisor.ts";
import type { AppRecord, AppState } from "../shared/types.ts";

function rec(name: string, over: Partial<AppRecord> = {}): AppRecord {
  return {
    name,
    port: 21000,
    command: "bun run serve.ts",
    cwd: "/work",
    userId: "u-owner",
    username: "Owner",
    createdBy: "agent",
    createdAt: 1,
    dataDir: `/data/${name}`,
    hostLabel: name,
    ...over,
  } as AppRecord;
}

const runtime = (state: AppState): AppRuntime => ({ state, restartCount: 0 });

describe("appsWithoutUnit", () => {
  // MUTANTS: every app listed (dies on "has"); a throw read as no unit (dies
  // on "unreadable"); skip ignored (dies on "elsewhere").
  it("lists only the apps whose unit file is missing", () => {
    const units: Record<string, string | null> = {
      fresh: null,
      has: "[Service]\n",
      elsewhere: null,
    };
    const names = appsWithoutUnit({
      list: () => [
        rec("fresh"),
        rec("has"),
        rec("unreadable"),
        rec("elsewhere"),
      ],
      skip: (app) => app.name === "elsewhere",
      readUnitFile: (name) => {
        if (name === "unreadable") throw new Error("host gone");
        return units[name] ?? null;
      },
    });
    expect(names).toEqual(["fresh"]);
  });

  it("checks every app when no skip is given", () => {
    expect(
      appsWithoutUnit({
        list: () => [rec("a"), rec("b")],
        readUnitFile: () => null,
      }),
    ).toEqual(["a", "b"]);
  });
});

function startDeps(
  records: AppRecord[],
  over: Partial<StartWantedAppsDeps> = {},
): StartWantedAppsDeps & { installs: string[] } {
  const installs: string[] = [];
  const byName = new Map(records.map((r) => [r.name, r]));
  return {
    installs,
    locked: () => false,
    get: (name) => byName.get(name) ?? null,
    mayRun: () => true,
    install: (app) => {
      installs.push(app.name);
    },
    ...over,
  };
}

describe("startWantedApps", () => {
  // MUTANTS: install every listed app (dies: off, unset); `shouldRun !==
  // false` (dies: unset installed); archived not skipped (dies: shelved).
  it("installs only the listed apps whose record says shouldRun, and not archived ones", () => {
    const deps = startDeps([
      rec("on", { shouldRun: true }),
      rec("off", { shouldRun: false }),
      rec("unset"),
      rec("shelved", { shouldRun: true, archived: true }),
      rec("unlisted", { shouldRun: true }),
    ]);
    const report = startWantedApps(
      ["on", "off", "unset", "shelved", "gone"],
      deps,
    );
    expect(deps.installs).toEqual(["on"]);
    expect(report.started).toEqual(["on"]);
    expect(report.failed).toEqual([]);
  });

  // MUTANT: locked not read (dies: installs).
  it("starts nothing while the office is locked", () => {
    const deps = startDeps([rec("on", { shouldRun: true })], {
      locked: () => true,
    });
    const report = startWantedApps(["on"], deps);
    expect(deps.installs).toEqual([]);
    expect(report.started).toEqual([]);
  });

  // MUTANTS: mayRun not asked (dies: refused); a mayRun throw ends the pass
  // (dies: the throw escapes, or later not installed).
  it("skips an app that may not run, or whose check throws, and goes on", () => {
    const deps = startDeps(
      [
        rec("refused", { shouldRun: true }),
        rec("broken", { shouldRun: true }),
        rec("later", { shouldRun: true }),
      ],
      {
        mayRun: (app) => {
          if (app.name === "broken") throw new Error("folder rules failed");
          return app.name !== "refused";
        },
      },
    );
    const report = startWantedApps(["refused", "broken", "later"], deps);
    expect(deps.installs).toEqual(["later"]);
    expect(report.started).toEqual(["later"]);
    expect(report.skipped).toEqual(
      expect.arrayContaining(["refused", "broken"]),
    );
  });

  // MUTANT: no per-app catch (dies: the throw escapes); a failed install
  // reported as started (dies on started).
  it("reports a failed install and still installs the rest", () => {
    const tried: string[] = [];
    const deps = startDeps(
      [rec("bad", { shouldRun: true }), rec("good", { shouldRun: true })],
      {
        install: (app) => {
          tried.push(app.name);
          if (app.name === "bad") throw new Error("unit not written");
        },
      },
    );
    const report = startWantedApps(["bad", "good"], deps);
    expect(tried).toEqual(["bad", "good"]);
    expect(report.failed).toEqual(["bad"]);
    expect(report.started).toEqual(["good"]);
  });
});

// Task 0e1af477: the apps that a failed move left down. The boot and the
// connect of a member's runner are in test-support/member-apps-office.test.ts.
function putBackDeps(
  records: AppRecord[],
  over: Partial<PutBackMovedAppsDeps> = {},
) {
  const calls: string[] = [];
  const deps: PutBackMovedAppsDeps = {
    list: () => records,
    locked: () => false,
    mayRun: () => true,
    installStopped: (app) => void calls.push(`installStopped:${app.name}`),
    restart: (app) => void calls.push(`restart:${app.name}`),
    stop: (app) => void calls.push(`stop:${app.name}`),
    done: (name) => void calls.push(`done:${name}`),
    ...over,
  };
  const of = (name: string) =>
    calls.filter((c) => c.endsWith(`:${name}`)).map((c) => c.split(":")[0]!);
  return { deps, calls, of };
}

describe("putBackMovedApps", () => {
  const MOVED = { shouldRun: true, ranBeforeMove: true } as const;

  // MUTANTS: every app with the field restarted (dies on rested: it had ended
  // by itself); an app without it touched (dies on other); a restart with no
  // files first, or the field removed before the restart (dies on ran's
  // order); an absent run intent read as "do not run" (dies on unseeded);
  // archived or shouldRun: false not read (dies on shelved, off). An app that
  // does not start may still have its old process (task 53b98a7d): no stop of
  // it, or a stop before its unit is there (dies on rested's order).
  it("restarts what ran before the move, writes the rest stopped, and then the record is done", () => {
    const w = putBackDeps(
      [
        rec("ran", MOVED),
        rec("rested", { ...MOVED, ranBeforeMove: false }),
        rec("unseeded", { ranBeforeMove: true }),
        rec("other", { shouldRun: true }),
        rec("shelved", { ...MOVED, archived: true }),
        rec("off", { ...MOVED, shouldRun: false }),
        rec("elsewhere", MOVED),
      ],
      { skip: (app) => app.name === "elsewhere" },
    );
    const report = putBackMovedApps(w.deps);
    expect(w.of("ran")).toEqual(["installStopped", "restart", "done"]);
    expect(w.of("unseeded")).toEqual(["installStopped", "restart", "done"]);
    expect(w.of("rested")).toEqual(["installStopped", "stop", "done"]);
    expect([w.of("other"), w.of("elsewhere")]).toEqual([[], []]);
    expect(w.calls).not.toContain("restart:shelved");
    expect(w.calls).not.toContain("restart:off");
    expect(report.started).toEqual(["ran", "unseeded"]);
    expect(report.stopped).toContain("rested");
    expect(report.failed).toEqual([]);
  });

  // MUTANTS: mayRun not asked (dies on barred); "no" and "not checked" read
  // alike (dies on barred's done, or on unsure's).
  it("an app that may not run is done, stopped; one that could not be checked waits", () => {
    const w = putBackDeps([rec("barred", MOVED), rec("unsure", MOVED)], {
      mayRun: (app) => (app.name === "barred" ? false : null),
    });
    const report = putBackMovedApps(w.deps);
    expect(w.of("barred")).toEqual(["installStopped", "stop", "done"]);
    expect(w.calls).not.toContain("stop:unsure");
    expect(w.calls).not.toContain("restart:unsure");
    expect(w.calls).not.toContain("done:unsure");
    expect([report.started, report.stopped]).toEqual([[], ["barred"]]);
  });

  // MUTANT: no catch per app (dies: the throw escapes); the record done after
  // a throw (dies on done: nothing would put the app back later), also after a
  // stop that failed (dies on nostop).
  it("an app that cannot be put back waits, and the others go on", () => {
    const w = putBackDeps([
      rec("nofiles", MOVED),
      rec("nostart", MOVED),
      rec("nowrite", MOVED),
      rec("nostop", { ...MOVED, shouldRun: false, ranBeforeMove: false }),
      rec("good", MOVED),
    ]);
    const failing =
      (verb: "installStopped" | "restart" | "stop", name: string) =>
      (app: AppRecord) => {
        w.calls.push(`${verb}:${app.name}`);
        if (app.name === name) throw new Error(`${verb} failed`);
      };
    const report = putBackMovedApps({
      ...w.deps,
      installStopped: failing("installStopped", "nofiles"),
      restart: failing("restart", "nostart"),
      stop: failing("stop", "nostop"),
      done: (name) => {
        w.calls.push(`done:${name}`);
        if (name === "nowrite") throw new Error("disk full");
      },
    });
    expect(w.of("nofiles")).toEqual(["installStopped"]);
    expect(w.of("nostart")).toEqual(["installStopped", "restart"]);
    expect(w.of("nostop")).toEqual(["installStopped", "stop"]);
    expect(w.of("good")).toEqual(["installStopped", "restart", "done"]);
    expect(report.started).toContain("good");
    expect(report.failed).toEqual(
      expect.arrayContaining(["nofiles", "nostart", "nostop"]),
    );
  });

  // MUTANT: locked not read (dies: calls).
  it("does nothing while the office is locked", () => {
    const w = putBackDeps(
      [rec("ran", MOVED), rec("rested", { ...MOVED, ranBeforeMove: false })],
      { locked: () => true },
    );
    expect(putBackMovedApps(w.deps).started).toEqual([]);
    expect(w.calls).toEqual([]);
  });
});

function seedDeps(
  records: AppRecord[],
  states: Record<string, AppState>,
  over: Partial<SeedRunIntentDeps> = {},
): SeedRunIntentDeps & { set: Map<string, boolean> } {
  const set = new Map<string, boolean>();
  return {
    set,
    list: () => records,
    locked: () => false,
    states: (names) =>
      new Map(
        names
          .filter((n) => states[n] !== undefined)
          .map((n) => [n, runtime(states[n]!)]),
      ),
    setShouldRun: (name, value) => {
      set.set(name, value);
    },
    ...over,
  };
}

describe("seedRunIntent", () => {
  // MUTANTS: stopped -> true (dies: stopped); unknown -> false (dies: unknown
  // set); failed -> false (dies: failed); archived not read (dies: shelved
  // true); an app missing from the map read as stopped (dies: missing set).
  it("seeds each record with no value from its runtime state", () => {
    const deps = seedDeps(
      [
        rec("running"),
        rec("starting"),
        rec("failed"),
        rec("stopped"),
        rec("unknown"),
        rec("missing"),
        rec("shelved", { archived: true }),
      ],
      {
        running: "running",
        starting: "starting",
        failed: "failed",
        stopped: "stopped",
        unknown: "unknown",
        shelved: "failed",
      },
    );
    const report = seedRunIntent(deps);
    expect(Object.fromEntries(deps.set)).toEqual({
      running: true,
      starting: true,
      failed: true,
      stopped: false,
      shelved: false,
    });
    expect([...report.seeded].sort()).toEqual(
      ["failed", "running", "shelved", "starting", "stopped"].sort(),
    );
  });

  // MUTANT: every record seeded (dies: was-on, was-off overwritten).
  it("leaves a record that already has a value, and a skipped app", () => {
    const deps = seedDeps(
      [
        rec("was-on", { shouldRun: true }),
        rec("was-off", { shouldRun: false }),
        rec("elsewhere"),
      ],
      { "was-on": "stopped", "was-off": "running", elsewhere: "running" },
      { skip: (app) => app.name === "elsewhere" },
    );
    const report = seedRunIntent(deps);
    expect(deps.set.size).toBe(0);
    expect(report.seeded).toEqual([]);
  });

  // MUTANT: locked not read (dies: set).
  it("seeds nothing while the office is locked", () => {
    const deps = seedDeps([rec("a")], { a: "running" }, { locked: () => true });
    seedRunIntent(deps);
    expect(deps.set.size).toBe(0);
  });

  // MUTANT: no catch around the state read (dies: the throw escapes).
  it("seeds nothing when the states cannot be read", () => {
    const deps = seedDeps(
      [rec("a")],
      {},
      {
        states: () => {
          throw new Error("systemd not answering");
        },
      },
    );
    expect(seedRunIntent(deps).seeded).toEqual([]);
    expect(deps.set.size).toBe(0);
  });

  // MUTANT: no per-app catch (dies: the throw escapes, or b not set).
  it("goes on past a write that fails, and does not report it", () => {
    const tried: string[] = [];
    const deps = seedDeps(
      [rec("a"), rec("b")],
      { a: "running", b: "stopped" },
      {
        setShouldRun: (name) => {
          tried.push(name);
          if (name === "a") throw new Error("disk full");
        },
      },
    );
    const report = seedRunIntent(deps);
    expect(tried).toEqual(["a", "b"]);
    expect(report.seeded).toEqual(["b"]);
  });
});
