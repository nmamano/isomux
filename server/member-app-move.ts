// A member's apps when their OS user changes
// (internal-docs/member-os-user-design.md, slice 3b): enable (go-on) and
// disable move each app the member owns from the host that ran it to the
// host that runs it now. The old host's teardown comes before the files
// move, so no app writes its data during the copy; the install on the new
// host comes after, with a new token (the old one is never read back from
// the member's home) and the secrets written again from the store. An app
// starts on the new host only when it ran before and may run now
// (app-may-run.ts). Its data moves with the
// member's other files (member-move.ts trees, member-move-out.ts sources).

import { join } from "node:path";
import { STATE_ROOT } from "./config.ts";
import { APP_STILL_STOPPING, AppSupervisorError } from "./app-supervisor.ts";
import type { AppSupervisorRouter } from "./app-supervisor-router.ts";
import { isIsolated } from "./app-isolation.ts";
import type { AppRecord } from "../shared/types.ts";

// The refusals of a start that are an answer: the app stays stopped until a
// person starts it (app-may-run.ts appRunRefusal).
const MAY_NOT_RUN: ReadonlySet<string> = new Set([
  "owner_gone",
  "owner_pack_no_apps",
  "folder_not_allowed",
]);

// The data folder of the office's apps (the production registry's,
// app-registry.ts).
export const OFFICE_APP_DATA_ROOT = join(STATE_ROOT, "apps", "data");

// How long a teardown on a member's host may wait for a slow stop, in
// steps (TEARDOWN_STOP_WAIT_MS each, then a pause).
const LEAVE_WAIT_MS = 15_000;
const LEAVE_PAUSE_MS = 1_000;

export interface LeftApp {
  name: string;
  // Ran (or was starting) before its teardown.
  running: boolean;
  // Its teardown was tried and failed, so its old process may still run.
  notStopped?: true;
  // Was public. It is private now, also when the move failed.
  madePrivate?: true;
}

// The apps that a move made private, for its result; null: none.
export function madePrivateLine(
  left: readonly Pick<LeftApp, "name" | "madePrivate">[],
): string | null {
  const names = left.filter((app) => app.madePrivate).map((app) => app.name);
  if (names.length === 0) return null;
  return names.length === 1
    ? `the app ${names[0]} was public and is private now`
    : `the apps ${names.join(", ")} were public and are private now`;
}

// A failure's reason, with the apps that are private now.
export function reasonWithPrivateApps(
  reason: string,
  left: readonly Pick<LeftApp, "name" | "madePrivate">[],
): string {
  const line = madePrivateLine(left);
  return line ? `${reason}; ${line}` : reason;
}

export interface MemberAppMoveDeps {
  apps: () => AppRecord[];
  supervisor: Pick<
    AppSupervisorRouter,
    | "states"
    | "teardown"
    | "install"
    | "installStopped"
    | "restart"
    | "forget"
    | "stop"
    | "canRun"
    | "ensureDataDir"
    | "ownerReady"
    | "ownerNeverOn"
    | "unitName"
  >;
  // Mint and deliver a new token (the old hash is replaced); never throws.
  provisionToken: (record: AppRecord) => boolean;
  revokeToken: (appName: string) => void;
  // The record says that nobody asked for the app to run: no boot starts it
  // (app-run-intent.ts).
  notWanted: (appName: string) => void;
  // Writes AppRecord.ranBeforeMove; null removes it.
  noteRan: (appName: string, ran: boolean | null) => void;
  // Starts the apps of `userId` that a move left down (office-apps.ts).
  putBack: (userId: string) => void;
  syncSecrets: () => void;
  // A move leaves no app public or in a sandbox. Every app that moves is
  // closed before the first teardown.
  sandbox: {
    // The app moves into or out of its sandbox: the move is refused.
    busy: (name: string) => boolean;
    // AppPublic.close.
    close: (name: string) => AppRecord | null;
    // After the proved teardown: the record says isolated: false.
    left: (name: string) => void;
  };
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  log?: (line: string) => void;
}

let moveDeps: MemberAppMoveDeps | null = null;

// Boot (office-apps.ts bootApps); null: a member has no apps to move (tests).
export function setMemberAppMoveDeps(next: MemberAppMoveDeps | null): void {
  moveDeps = next;
}

function theirApps(
  deps: MemberAppMoveDeps,
  userId: string | null,
): AppRecord[] {
  return deps.apps().filter((app) => app.userId === userId);
}

// The go-on trees of the member's app data (member-move.ts): the office's
// folders, whatever host the member has now.
export function memberAppDataTrees(
  userId: string,
): { src: string; destParts: string[] }[] {
  if (!moveDeps) return [];
  return theirApps(moveDeps, userId).map((app) => ({
    src: join(OFFICE_APP_DATA_ROOT, app.name),
    destParts: ["apps", "data", app.name],
  }));
}

// The move-back sources of the member's app data (member-move-out.ts).
export function memberAppDataSources(
  userId: string,
  agentRoot: string,
): { path: string; destRoot: string }[] {
  if (!moveDeps) return [];
  return theirApps(moveDeps, userId).map((app) => ({
    path: join(agentRoot, "apps", "data", app.name),
    destRoot: join(OFFICE_APP_DATA_ROOT, app.name),
  }));
}

interface ClosedApp {
  name: string;
  madePrivate: true;
}

const wasClosed = (
  closed: readonly ClosedApp[],
  name: string,
): { madePrivate?: true } =>
  closed.some((one) => one.name === name) ? { madePrivate: true } : {};

const cannotStop = (name: string, error: unknown) =>
  new Error(`cannot stop the app ${name}: ${(error as Error).message}`, {
    cause: error,
  });

function refuseBusy(deps: MemberAppMoveDeps, name: string): void {
  if (deps.sandbox.busy(name))
    throw new Error("it moves into or out of its sandbox; try again");
}

// Close each public app of `apps`, after a check that none is busy. The apps
// closed so far are in `closed`, also after a throw.
function makePrivate(
  deps: MemberAppMoveDeps,
  apps: readonly AppRecord[],
  closed: ClosedApp[],
  failure: (name: string, error: unknown) => Error,
): void {
  for (const step of [
    (name: string) => refuseBusy(deps, name),
    (name: string) => {
      if (deps.sandbox.close(name) !== null)
        closed.push({ name, madePrivate: true });
    },
  ])
    for (const { name } of apps)
      try {
        step(name);
      } catch (error) {
        throw failure(name, error);
      }
}

const errorLine = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

// Writes back what each record said before the move. appsLeave leaves out a
// record whose note is not the one it wrote: a person stopped or archived that
// app since.
function restoreNotes(
  deps: MemberAppMoveDeps,
  notes: ReadonlyMap<string, boolean | null>,
): void {
  const log = deps.log ?? ((line: string) => console.error(line));
  for (const [name, before] of notes)
    try {
      deps.noteRan(name, before);
    } catch (error) {
      log(
        `[apps] the record of "${name}" still says that a move stopped it: ${errorLine(error)}`,
      );
    }
}

// Tear down every app of `userId` on the host that runs it now. A slow
// stop on a member's host is tried again for up to LEAVE_WAIT_MS. When one
// cannot be torn down, it and the apps already down go back up and this
// throws: the move does not start while an app may still run.
// Before the first teardown each record says whether its app ran
// (AppRecord.ranBeforeMove). It stays there until the app is installed again,
// so a host that stops answering here gets its apps back when it answers.
// An app whose state is unknown gets no note, and is not put back when its
// teardown fails.
// The apps of an owner whose OS user was never set up on this machine did not
// run here: whether they ran before is what their records ask for.
// `names`: only those apps of `userId` (an agent's host move).
// No app stays public or in a sandbox: the new host has not proved one, and its
// owner may not be allowed a public app. All are private before the first
// teardown, so no stranger uses one app while another stops; each leaves its
// sandbox after its own teardown is proved.
export async function appsLeave(
  userId: string | null,
  names?: readonly string[],
): Promise<LeftApp[]> {
  const deps = moveDeps;
  if (!deps) return [];
  const apps = theirApps(deps, userId).filter(
    (app) => !names || names.includes(app.name),
  );
  if (apps.length === 0) return [];
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const now = deps.now ?? (() => Date.now());
  let states: Map<string, { state: string }>;
  try {
    states = deps.supervisor.states(apps.map((app) => app.name));
  } catch {
    states = new Map();
  }
  const closed: ClosedApp[] = [];
  const stopped = (name: string, error: unknown) =>
    new Error(reasonWithPrivateApps(cannotStop(name, error).message, closed), {
      cause: error,
    });
  makePrivate(deps, apps, closed, stopped);
  const neverOn = deps.supervisor.ownerNeverOn(userId);
  // What the move wrote, by app: what the record said before.
  const notes = new Map<string, boolean | null>();
  const ran = new Map<string, boolean>();
  for (const app of apps) {
    const state = states.get(app.name)?.state ?? "unknown";
    const before = app.ranBeforeMove ?? null;
    if (!neverOn && state === "unknown" && before === null) continue;
    // `before`: an earlier move failed, and the app is not back yet.
    const value =
      before ??
      (neverOn
        ? app.shouldRun === true && app.archived !== true
        : state === "running" || state === "starting");
    try {
      deps.noteRan(app.name, value);
    } catch (error) {
      restoreNotes(deps, notes);
      throw stopped(app.name, error);
    }
    notes.set(app.name, before);
    ran.set(app.name, value);
  }
  const left: LeftApp[] = [];
  for (const app of apps) {
    const end = now() + LEAVE_WAIT_MS;
    let tried = false;
    try {
      for (;;) {
        // Again: a publish can start while another app stops slowly.
        refuseBusy(deps, app.name);
        tried = true;
        try {
          deps.supervisor.teardown(app.name);
          break;
        } catch (error) {
          const slow =
            error instanceof AppSupervisorError &&
            error.message === APP_STILL_STOPPING;
          if (!slow || now() >= end) throw error;
          await sleep(LEAVE_PAUSE_MS);
        }
      }
      left.push({
        name: app.name,
        running: ran.get(app.name) === true,
        ...wasClosed(closed, app.name),
      });
      notes.delete(app.name);
      if (isIsolated(app)) deps.sandbox.left(app.name);
    } catch (error) {
      const back = [...left];
      if (tried) {
        const known = notes.delete(app.name);
        // A busy app is the publish's to stop and to start.
        if (known && !deps.sandbox.busy(app.name))
          back.push({
            name: app.name,
            running: ran.get(app.name) === true,
            notStopped: true,
          });
      }
      // The apps that the move did not reach go on as before.
      for (const { name, ranBeforeMove } of theirApps(deps, userId))
        if (ranBeforeMove !== ran.get(name)) notes.delete(name);
      restoreNotes(deps, notes);
      appsArrive(userId, back);
      throw stopped(app.name, error);
    }
  }
  return left;
}

// An app that may still run on its owner's host, and its unit there.
export interface AppMayRun {
  name: string;
  unit: string;
}

export type GivenUpApps =
  | { left: LeftApp[] }
  | {
      mayRun: AppMayRun[];
      reason: string;
      // The apps that were public and are private now (madePrivateLine).
      madePrivate: string | null;
    };

// A disable that keeps the files (task 0b07e33e): the office may forget the
// member's OS user only when each of their apps is stopped, because it then
// reads them as its own, with no unit. The member's runner stops them; when it
// cannot, `mayRun` names all of them for the root command, whose next call has
// them in `stopped`. `left`: they are stopped office apps now, with no token,
// and nothing is installed (their data stays in the member's home). An owner
// whose OS user was never set up on this machine has nothing to stop. Never
// throws.
export async function appsGiveUp(
  userId: string,
  stopped: readonly string[],
): Promise<GivenUpApps> {
  const deps = moveDeps;
  if (!deps) return { left: [] };
  const apps = theirApps(deps, userId);
  if (apps.length === 0) return { left: [] };
  const closed: ClosedApp[] = [];
  const mayRun = (reason: string): GivenUpApps => ({
    mayRun: apps.map(({ name }) => ({
      name,
      unit: deps.supervisor.unitName(name),
    })),
    reason,
    madePrivate: madePrivateLine(closed),
  });
  const ready = deps.supervisor.ownerReady(userId);
  const down =
    deps.supervisor.ownerNeverOn(userId) ||
    apps.every((app) => stopped.includes(app.name));
  if (!down && !ready)
    return mayRun(
      `the member's runner is not connected, so the office cannot stop ${apps.length === 1 ? "the app" : "the apps"} ${apps.map((app) => app.name).join(", ")}`,
    );
  try {
    makePrivate(deps, apps, closed, cannotStop);
    if (down) {
      for (const app of apps) {
        // The runner may have started it again since, also for the office when
        // the runner came back (appsPutBack). When it cannot stop it,
        // root stops it again, after the record is gone.
        if (ready)
          try {
            deps.supervisor.teardown(app.name);
          } catch {}
        if (isIsolated(app)) deps.sandbox.left(app.name);
      }
    } else await appsLeave(userId);
    for (const { name } of apps) {
      deps.revokeToken(name);
      deps.notWanted(name);
    }
  } catch (error) {
    return mayRun((error as Error).message);
  }
  return {
    left: apps.map(({ name }) => ({
      name,
      running: false,
      ...wasClosed(closed, name),
    })),
  };
}

// Install the apps that left on the host that runs `userId`'s apps now. One
// that ran starts, unless its record lost the note since: a person stopped it.
// Never throws: an app that cannot be installed stays stopped, with a log
// line, and keeps its note for putBackMovedApps (app-run-intent.ts); its next
// start provisions a token (ensureAppToken). A refusal to run is final: that
// app loses its note.
// `userId` null: the apps of an agent with no manager (a legacy agent's
// host move), which run on the office's host.
export function appsArrive(
  userId: string | null,
  left: readonly LeftApp[],
): void {
  const deps = moveDeps;
  if (!deps || left.length === 0) return;
  const log = deps.log ?? ((line: string) => console.error(line));
  if (userId !== null) deps.supervisor.forget(userId);
  const byName = new Map(theirApps(deps, userId).map((a) => [a.name, a]));
  const records = left
    .map((entry) => ({ entry, record: byName.get(entry.name) }))
    .filter(
      (item): item is { entry: LeftApp; record: AppRecord } => !!item.record,
    );
  let canRun: boolean;
  try {
    canRun = deps.supervisor.canRun(userId);
  } catch (error) {
    for (const { record } of records)
      log(`[apps] "${record.name}" stays stopped: ${(error as Error).message}`);
    return;
  }
  if (!canRun) {
    // The container shape: the member's OS user has no systemd user manager.
    for (const { record } of records) {
      try {
        deps.revokeToken(record.name);
      } catch {}
      log(
        `[apps] "${record.name}" stopped: its owner's own OS user cannot run apps (no systemd user manager)`,
      );
    }
    return;
  }
  for (const { record } of records) deps.provisionToken(record);
  // The secrets files before the first start.
  deps.syncSecrets();
  for (const { entry, record } of records) {
    const runs = entry.running && record.ranBeforeMove === true;
    let settled = true;
    try {
      deps.supervisor.ensureDataDir(record);
      if (runs && !entry.notStopped) deps.supervisor.install(record);
      else {
        // One that runs is enabled as before, whatever its record says.
        if (runs) deps.supervisor.installStopped(record, true);
        else deps.supervisor.installStopped(record);
        // A restart ends an old process that still runs with the old token.
        if (runs) deps.supervisor.restart(record.name);
        // Its person's stop can have failed too.
        else if (entry.notStopped)
          deps.supervisor.stop(record.name, { queue: true });
      }
    } catch (error) {
      settled =
        error instanceof AppSupervisorError && MAY_NOT_RUN.has(error.code);
      log(
        `[apps] "${record.name}" does not run on its owner's host: ${errorLine(error)}`,
      );
    }
    if (settled && record.ranBeforeMove !== undefined)
      restoreNotes(deps, new Map([[record.name, null]]));
  }
}

// The end of a switch or of an agent's move, after its marks are gone: the
// apps of `userId` that a move left down (putBackMovedApps) run again when their
// host answers. A return of the runner that the office hears during the move
// starts nothing. The apps can wait since an earlier move, and this one can end
// before it stops an app, so appsArrive does not know them. When the host does
// not answer now, its return does this. Never throws.
export function appsPutBack(userId: string | null): void {
  if (!moveDeps || userId === null) return;
  try {
    moveDeps.putBack(userId);
  } catch (error) {
    (moveDeps.log ?? ((line: string) => console.error(line)))(
      `[apps] the apps of ${userId} were not put back: ${errorLine(error)}`,
    );
  }
}
