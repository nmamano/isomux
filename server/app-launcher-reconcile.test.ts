// The launcher boot pass (task 0f82b4eb): a restore from backup leaves out
// apps/units, so every app's launcher is gone while its unit, outside the
// state root, still names it. The pass writes each launcher again from the
// record before the token pass can restart anything, and it keeps the apps
// that systemd gave up on for a start after the other passes.
//
// Pure: fake deps, no systemd, no files.

import { describe, expect, it } from "bun:test";
import {
  reconcileAppLaunchers,
  restartFailedApps,
  type AppLauncherReconcileDeps,
  type AppLauncherRestartDeps,
} from "./app-launcher-reconcile.ts";
import { createContainerAppSupervisor } from "./container-app-supervisor.ts";
import type { AppRuntime, LauncherCheck } from "./app-supervisor.ts";
import type { AppState } from "../shared/contract-shapes.ts";
import type { AppRecord } from "../shared/types.ts";

const record = (name: string): AppRecord => ({
  name,
  hostLabel: name,
  hostGen: 1,
  port: 21000,
  command: "bun run serve.ts",
  cwd: "/srv/x",
  dataDir: `/state/apps/data/${name}`,
  userId: "u1",
  username: "Alice",
  createdBy: "AppBot",
  createdAt: 1,
});

interface Fixture {
  launcher: LauncherCheck | "throws";
  state: AppState;
}

function launcherDeps(apps: Record<string, Fixture>) {
  const ensured: string[] = [];
  const statesAsked: string[][] = [];
  const deps: AppLauncherReconcileDeps = {
    list: () => Object.keys(apps).map(record),
    ensureLauncher: (app) => {
      ensured.push(app.name);
      const found = apps[app.name].launcher;
      if (found === "throws") throw new Error("disk full");
      return found;
    },
    states: (names) => {
      statesAsked.push([...names]);
      return new Map<string, AppRuntime>(
        names.map((n) => [n, { state: apps[n].state, restartCount: 0 }]),
      );
    },
  };
  return { deps, ensured, statesAsked };
}

describe("reconcileAppLaunchers", () => {
  // MUTANTS: keep every written app (dies on toRestart: lostRunning,
  // staleFailed); keep a missing app in any state but running (lostStopped);
  // skip the write for a stale launcher (written).
  it("writes each missing or stale launcher, and keeps for a start only the failed apps whose launcher was missing", () => {
    const { deps, statesAsked } = launcherDeps({
      lostFailed: { launcher: "missing", state: "failed" },
      lostRunning: { launcher: "missing", state: "running" },
      lostStarting: { launcher: "missing", state: "starting" },
      lostStopped: { launcher: "missing", state: "stopped" },
      staleFailed: { launcher: "stale", state: "failed" },
      fine: { launcher: "ok", state: "failed" },
    });
    const report = reconcileAppLaunchers(deps);
    expect(report.checked).toBe(6);
    expect([...report.written].sort()).toEqual([
      "lostFailed",
      "lostRunning",
      "lostStarting",
      "lostStopped",
      "staleFailed",
    ]);
    expect(report.toRestart).toEqual(["lostFailed"]);
    expect(report.failed).toEqual([]);
    // One question to systemd, whatever the number of apps.
    expect(statesAsked.length).toBe(1);
  });

  // MUTANT: rethrow the first ensureLauncher failure (dies: the pass throws
  // and the later apps are never written).
  it("goes on after an app whose launcher cannot be written, and does not keep it", () => {
    const { deps, ensured } = launcherDeps({
      broken: { launcher: "throws", state: "failed" },
      lost: { launcher: "missing", state: "failed" },
    });
    const report = reconcileAppLaunchers(deps);
    expect(ensured).toEqual(["broken", "lost"]);
    expect(report.failed).toEqual(["broken"]);
    expect(report.written).toEqual(["lost"]);
    expect(report.toRestart).toEqual(["lost"]);
  });

  // "systemd could not be asked" is not "it was failed": nothing is kept,
  // and the launchers are still written.
  it("writes the launchers and keeps nothing when the states cannot be read", () => {
    const { deps } = launcherDeps({
      lost: { launcher: "missing", state: "failed" },
    });
    deps.states = () => {
      throw new Error("bus down");
    };
    const report = reconcileAppLaunchers(deps);
    expect(report.written).toEqual(["lost"]);
    expect(report.toRestart).toEqual([]);
  });

  // An isolated member's apps wait for their runner: their host cannot be
  // read now.
  it("does not touch an app it is told to skip", () => {
    const { deps, ensured } = launcherDeps({
      waiting: { launcher: "missing", state: "failed" },
      lost: { launcher: "missing", state: "failed" },
    });
    deps.skip = (app) => app.name === "waiting";
    const report = reconcileAppLaunchers(deps);
    expect(ensured).toEqual(["lost"]);
    expect(report.checked).toBe(1);
    expect(report.toRestart).toEqual(["lost"]);
  });
});

function restartDeps(over: Partial<AppLauncherRestartDeps> = {}): {
  deps: AppLauncherRestartDeps;
  restarted: string[];
  asked: string[];
} {
  const restarted: string[] = [];
  const asked: string[] = [];
  const deps: AppLauncherRestartDeps = {
    locked: () => false,
    mayRun: (name) => {
      asked.push(name);
      return true;
    },
    restart: (name) => void restarted.push(name),
    ...over,
  };
  return { deps, restarted, asked };
}

describe("restartFailedApps", () => {
  // MUTANTS: ignore mayRun (dies on banned); treat a mayRun throw as true
  // (unsure); stop at the first restart failure (dies: after not restarted).
  it("starts each app that may run, skips the others, and goes on after a failed restart", () => {
    const { deps, restarted } = restartDeps({
      mayRun: (name) => {
        if (name === "unsure") throw new Error("policy core down");
        return name !== "banned";
      },
      restart: (name) => {
        if (name === "broken") throw new Error("systemd said no");
        restarted.push(name);
      },
    });
    const report = restartFailedApps(
      ["before", "banned", "unsure", "broken", "after"],
      deps,
    );
    expect(restarted).toEqual(["before", "after"]);
    expect(report.restarted).toEqual(["before", "after"]);
    expect([...report.skipped].sort()).toEqual(["banned", "unsure"]);
    expect(report.failed).toEqual(["broken"]);
  });

  // MUTANT: drop the lock check (dies: a restart while locked).
  it("starts nothing while the office is locked", () => {
    const { deps, restarted } = restartDeps({ locked: () => true });
    const report = restartFailedApps(["a", "b"], deps);
    expect(restarted).toEqual([]);
    expect(report.restarted).toEqual([]);
    expect([...report.skipped].sort()).toEqual(["a", "b"]);
  });
});

// A container app has no launcher file: the container's worker reads the
// app's definition (definitions.json, in the backup) at each launch. The
// answer must come with no call to the container, or a Start on a container
// office would fail whenever its supervisor is slow or down.
describe("the container supervisor's launcher", () => {
  it("is always ok, and asks the container nothing", () => {
    const supervisor = createContainerAppSupervisor(
      "/nonexistent/isomux-test/control.sock",
      () => null,
    );
    expect(supervisor.ensureLauncher(record("hello"))).toBe("ok");
  });
});
