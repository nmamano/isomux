// Boot reconciliation for app launchers: every app's launcher script matches
// its record - once, at startup, and for an isolated member's apps when their
// runner connects.
//
// WHY THIS EXISTS. A backup leaves out apps/units (each app's launcher and
// token, backup-exclusions.ts "app-runtime-credentials"). The units live
// outside the state root, so after a restore on the same box each unit still
// names a launcher that is gone, and every start runs /bin/sh on a missing
// file. The launcher is derived from the record, so boot writes it again.
//
// FIX FIRST, START LAST. reconcileAppLaunchers runs before the token pass, so
// the token pass's restart of a running app with a new token runs a launcher
// that exists. It writes only the launcher (no unit write, no daemon-reload)
// and restarts nothing. It keeps the apps whose launcher was missing and that
// systemd had given up on (failed): they failed because they had nothing to
// run. restartFailedApps starts them after the token, URL and secrets passes,
// so they start with their secrets file and their token.
//
// WHAT IS NOT RESTARTED. A running app with a missing launcher: its shell
// already read the script. A stale launcher (other bytes, for example a new
// release's header): a crash-looping app must not be restarted for it.
//
// ADVISORY, like the other boot passes: every failure is per-app and logged,
// and nothing here throws into the boot path, except a registry that cannot
// be read.

import type { AppRecord } from "../shared/types.ts";
import type { AppRuntime, LauncherCheck } from "./app-supervisor.ts";

export interface AppLauncherReconcileDeps {
  // The live app records. Throwing (a corrupt registry) aborts the pass.
  list(): AppRecord[];
  // An app not to check now (its owner's own OS user is not ready).
  skip?(app: AppRecord): boolean;
  ensureLauncher(app: AppRecord): LauncherCheck;
  states(appNames: readonly string[]): Map<string, AppRuntime>;
}

export interface AppLauncherReconcileReport {
  checked: number;
  // Launchers this pass wrote again (missing or stale).
  written: string[];
  // Of those, the apps whose launcher was missing and that were failed
  // before the pass: restartFailedApps starts them after the other passes.
  toRestart: string[];
  // Apps whose launcher could not be checked or written.
  failed: string[];
}

export function reconcileAppLaunchers(
  deps: AppLauncherReconcileDeps,
): AppLauncherReconcileReport {
  const report: AppLauncherReconcileReport = {
    checked: 0,
    written: [],
    toRestart: [],
    failed: [],
  };
  const all = deps.list();
  const apps = deps.skip ? all.filter((app) => !deps.skip!(app)) : all;
  report.checked = apps.length;
  const missing: string[] = [];
  for (const app of apps) {
    try {
      const found = deps.ensureLauncher(app);
      if (found === "ok") continue;
      report.written.push(app.name);
      if (found === "missing") missing.push(app.name);
    } catch (err) {
      report.failed.push(app.name);
      console.error(
        `[app-launchers] the launcher of the app "${app.name}" could not be written:`,
        err,
      );
    }
  }
  if (missing.length === 0) return report;
  // One question to systemd. A read that fails keeps nothing: "systemd could
  // not be asked" is not "it failed".
  let states: Map<string, AppRuntime>;
  try {
    states = deps.states(missing);
  } catch (err) {
    console.error(
      "[app-launchers] systemd could not be asked which apps failed; none is started:",
      err,
    );
    return report;
  }
  for (const name of missing)
    if (states.get(name)?.state === "failed") report.toRestart.push(name);
  return report;
}

export interface AppLauncherRestartDeps {
  // While the office is locked, nothing starts.
  locked(): boolean;
  // true only when the app may run now; false or a failure skips it.
  mayRun(appName: string): boolean;
  restart(appName: string): void;
}

export interface AppLauncherRestartReport {
  restarted: string[];
  // Not started: the office is locked, or the app may not run.
  skipped: string[];
  failed: string[];
}

// Also for the retries after a boot of the machine (app-boot-retry.ts).
export function restartFailedApps(
  names: readonly string[],
  deps: AppLauncherRestartDeps,
): AppLauncherRestartReport {
  const report: AppLauncherRestartReport = {
    restarted: [],
    skipped: [],
    failed: [],
  };
  if (deps.locked()) {
    report.skipped.push(...names);
    return report;
  }
  for (const name of names) {
    let mayRun = false;
    try {
      mayRun = deps.mayRun(name);
    } catch (err) {
      console.error(
        `[apps] could not check whether the app "${name}" may run:`,
        err,
      );
    }
    if (mayRun !== true) {
      report.skipped.push(name);
      continue;
    }
    try {
      deps.restart(name);
      report.restarted.push(name);
    } catch (err) {
      report.failed.push(name);
      console.error(`[apps] the app "${name}" could not be started:`, err);
    }
  }
  return report;
}
