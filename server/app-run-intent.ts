// An app's run intent (AppRecord.shouldRun) at boot (task e921f24d).
//
// An app's unit lives outside the state root, in the systemd user folder of
// the OS user that runs it, so a backup has no unit. On the same box the
// units survive a restore. On a new box they do not: the boot token pass
// writes each unit again, not enabled and not started, and without a record
// of intent every app would come back stopped. The record keeps whether a
// member or agent last asked the app to run, and the boot starts those apps
// when it found no unit for them.
//
// The trigger is narrow on purpose: an app is started only when its record
// says it should run AND it had no unit before the boot passes wrote one. On
// the same box the units are there, so nothing starts that a member did not
// start. A unit deleted by hand is the same case as a new box.
//
// The container supervisor keeps its own start intent (definitions.json,
// which the backup keeps): its apps have a unit after a restore, so the
// start pass never finds one without.
//
// ADVISORY, like the other boot passes: every failure is per app and logged.

import type { AppRecord } from "../shared/types.ts";
import type { AppRuntime } from "./app-supervisor.ts";

export interface AppsWithoutUnitDeps {
  list(): AppRecord[];
  // An app not to check now (its owner's host is not ready).
  skip?(app: AppRecord): boolean;
  // The app's unit file, or null when there is none. A throw counts as
  // "has a unit".
  readUnitFile(appName: string): string | null;
}

// Before the boot passes write any unit: the apps with no unit file that no
// move took down.
export function appsWithoutUnit(deps: AppsWithoutUnitDeps): string[] {
  const names: string[] = [];
  for (const app of deps.list()) {
    if (deps.skip?.(app)) continue;
    // A move took it down: putBackMovedApps knows whether it ran.
    if (app.ranBeforeMove !== undefined) continue;
    let unit: string | null;
    try {
      unit = deps.readUnitFile(app.name);
    } catch (err) {
      // Not proof that the unit is missing, so the app is not started.
      console.error(
        `[apps] boot: the unit of the app "${app.name}" could not be read:`,
        err,
      );
      continue;
    }
    if (unit === null) names.push(app.name);
  }
  return names;
}

export interface StartWantedAppsDeps {
  // While the office is locked, nothing starts.
  locked(): boolean;
  get(appName: string): AppRecord | null;
  // true only when the app may run now; false or a throw skips it.
  mayRun(app: AppRecord): boolean;
  // Write, enable and start the app on its host.
  install(app: AppRecord): void;
}

export interface StartWantedAppsReport {
  started: string[];
  // Not started: the office is locked, or the app may not run.
  skipped: string[];
  failed: string[];
}

// After the launcher, token, URL and secrets passes: install each app in
// `names` whose record says shouldRun and is not archived.
export function startWantedApps(
  names: readonly string[],
  deps: StartWantedAppsDeps,
): StartWantedAppsReport {
  const report: StartWantedAppsReport = {
    started: [],
    skipped: [],
    failed: [],
  };
  if (names.length === 0) return report;
  if (deps.locked()) {
    report.skipped.push(...names);
    return report;
  }
  for (const name of names) {
    const app = deps.get(name);
    // An archived app does not run whatever its record says: archive clears
    // shouldRun, and this covers a record from before that.
    if (!app || app.shouldRun !== true || app.archived === true) continue;
    let mayRun = false;
    try {
      mayRun = deps.mayRun(app);
    } catch (err) {
      console.error(
        `[apps] boot: could not check whether the app "${name}" may run:`,
        err,
      );
    }
    if (mayRun !== true) {
      report.skipped.push(name);
      continue;
    }
    try {
      deps.install(app);
      report.started.push(name);
    } catch (err) {
      report.failed.push(name);
      console.error(
        `[apps] boot: the app "${name}" could not be started:`,
        err,
      );
    }
  }
  return report;
}

export interface PutBackMovedAppsDeps {
  list(): AppRecord[];
  skip?(app: AppRecord): boolean;
  // While the office is locked, nothing is put back.
  locked(): boolean;
  // null: it could not be checked, so the app waits for a later pass.
  mayRun(app: AppRecord): boolean | null;
  // The app's files and its unit, with no start (app-supervisor-router.ts).
  installStopped(app: AppRecord): void;
  restart(app: AppRecord): void;
  // Of an app that does not start: a stop that its host did not take can have
  // left its old process.
  stop(app: AppRecord): void;
  // The app is back: its record loses ranBeforeMove.
  done(appName: string): void;
}

export interface PutBackMovedAppsReport {
  started: string[];
  stopped: string[];
  failed: string[];
}

// The apps that a move to another OS user left down, because their host did not
// answer (AppRecord.ranBeforeMove): one that ran runs again, and one that did
// not gets its files and stays stopped. A restart, not a start: a stop can
// still be queued, and a start would only take it back, so the old process
// would go on with a token that no longer counts.
export function putBackMovedApps(
  deps: PutBackMovedAppsDeps,
): PutBackMovedAppsReport {
  const report: PutBackMovedAppsReport = {
    started: [],
    stopped: [],
    failed: [],
  };
  if (deps.locked()) return report;
  for (const app of deps.list()) {
    const { name } = app;
    if (app.ranBeforeMove === undefined || deps.skip?.(app)) continue;
    try {
      const wanted =
        app.ranBeforeMove && app.shouldRun !== false && app.archived !== true;
      const mayRun = wanted ? deps.mayRun(app) : false;
      if (mayRun === null)
        throw new Error("the folder rules made no choice for it");
      deps.installStopped(app);
      if (mayRun) deps.restart(app);
      else deps.stop(app);
      deps.done(name);
      (mayRun ? report.started : report.stopped).push(name);
    } catch (err) {
      report.failed.push(name);
      console.error(
        `[apps] the app "${name}" could not be put back after a move:`,
        err,
      );
    }
  }
  return report;
}

export interface SeedRunIntentDeps {
  list(): AppRecord[];
  skip?(app: AppRecord): boolean;
  // While the office is locked, nothing is seeded.
  locked(): boolean;
  states(appNames: readonly string[]): Map<string, AppRuntime>;
  setShouldRun(appName: string, value: boolean): void;
}

export interface SeedRunIntentReport {
  seeded: string[];
}

// Records with no run intent (written before it existed) get one from the
// app's runtime state: running, starting or failed is true (failed: it was
// asked to run and crashed), stopped is false, and an archived app is false
// whatever its state. An unknown state (no unit, or systemd did not answer)
// writes nothing, and a later boot tries again.
//
// It runs after the apps a lock stopped are started again, so they read as
// running. One window remains: on the first boot after a box reboot, an
// enabled unit whose start job has not run yet (the user manager is still
// coming up) reads stopped and seeds false. Each record is seeded once, so
// this is accepted.
export function seedRunIntent(deps: SeedRunIntentDeps): SeedRunIntentReport {
  const report: SeedRunIntentReport = { seeded: [] };
  if (deps.locked()) return report;
  const apps = deps.list().filter(
    (app) =>
      app.shouldRun === undefined &&
      // Stopped by a move, not by a person.
      app.ranBeforeMove === undefined &&
      !deps.skip?.(app),
  );
  if (apps.length === 0) return report;
  let states: Map<string, AppRuntime>;
  try {
    states = deps.states(apps.map((app) => app.name));
  } catch (err) {
    console.error(
      "[apps] boot: systemd could not be asked which apps run; their run intent waits for a later boot:",
      err,
    );
    return report;
  }
  for (const app of apps) {
    const state = states.get(app.name)?.state ?? "unknown";
    let value: boolean;
    if (app.archived === true) value = false;
    else if (state === "running" || state === "starting" || state === "failed")
      value = true;
    else if (state === "stopped") value = false;
    else continue;
    try {
      deps.setShouldRun(app.name, value);
      report.seeded.push(app.name);
    } catch (err) {
      console.error(
        `[apps] boot: the run intent of the app "${app.name}" was not written:`,
        err,
      );
    }
  }
  return report;
}
