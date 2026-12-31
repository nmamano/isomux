// Isolated apps: a public app runs in a sandbox (server/app-sandbox/), away
// from the office's files, sign-ins and agents. This module decides whether an
// app can be isolated, switches it, and proves that a running app is.
//
// The record says what an app must be. What runs is systemd's answer, so the
// proof (isolationActive) never reads the record.

import { holds, staticFolderRefusal } from "./app-sandbox/folder.ts";
import { SANDBOX_PROGRAMS, type SandboxProgram } from "./app-sandbox/spec.ts";
import type { AppRecord } from "../shared/types.ts";
import { errMessage } from "../shared/errors.ts";
import type { AppRegistry } from "./app-registry.ts";
import type { AppSupervisor } from "./app-supervisor.ts";
import type { AppTokenStore } from "./app-tokens.ts";

// Any stored value but absent and false counts: a damaged record must not open
// the walls.
export function isIsolated(app: { isolated?: unknown }): boolean {
  return app.isolated !== undefined && app.isolated !== false;
}

// What of the office an app's folder must stay apart from.
export interface OfficeFolders {
  // Of the OS user that runs the app: the office's, or its owner's own.
  home: string;
  // The office's state, or the owner's agent space.
  stateRoot: string;
  // The app's owner has their own OS user.
  ownOsUser?: true;
  // The registered agents' folders, as real paths.
  agentFolders: readonly string[];
  // Every other app.
  apps: readonly { name: string; cwd: string; dataDir: string }[];
}

export function folderRefusal(
  app: Pick<AppRecord, "name" | "cwd" | "dataDir">,
  office: OfficeFolders,
  realPath: (path: string) => string | null,
): string | null {
  const cwd = realPath(app.cwd);
  // An enable moves no code folder, so this is what the owner meets first.
  if (office.ownOsUser && !holds(office.home, cwd ?? app.cwd))
    return `the app's folder ${app.cwd} must be in the home of its owner's OS user, ${office.home}. Move the folder there, then set it as the app's folder: PATCH /api/apps/${app.name} with cwd`;
  const refusal = staticFolderRefusal({
    cwd: cwd ?? app.cwd,
    realCwd: cwd,
    home: office.home,
    stateRoot: office.stateRoot,
  });
  if (refusal !== null || cwd === null) return refusal;
  // A folder that is not there now is judged by its name.
  const real = (path: string) => realPath(path) ?? path;
  const within = (path: string) => path !== cwd && holds(cwd, path);
  for (const folder of office.agentFolders)
    if (within(real(folder)))
      return "the app's folder holds the folder of an agent";
  for (const other of office.apps)
    if (other.name !== app.name && within(real(other.cwd)))
      return `the app's folder holds the folder of the app "${other.name}"`;
  for (const { dataDir } of [app, ...office.apps]) {
    const data = real(dataDir);
    if (holds(cwd, data) || holds(data, cwd))
      return "the app's folder and an app's data folder must be apart";
  }
  return null;
}

export interface IsolationHost {
  platform: NodeJS.Platform;
  // The office runs its apps through the container supervisor.
  inContainer: boolean;
  // The absolute path of a system program, or null.
  program(name: SandboxProgram): string | null;
  bwrapVersion(): string | null;
  // `realPath`: the real path of each folder it names, asked of the host of the
  // app and of the office (app-isolation-host.ts folderResolver).
  office(app: AppRecord): OfficeFolders & {
    realPath: (path: string) => string | null;
    // The app's own host cannot answer now.
    notReady?: string;
  };
  // Build the whole sandbox once and attack it from inside: null, or why not.
  probe(app: AppRecord): Promise<string | null>;
}

// The Debian package of each program.
const PACKAGES: Record<SandboxProgram, string> = {
  bwrap: "bubblewrap",
  slirp4netns: "slirp4netns",
  nsenter: "util-linux",
  unshare: "util-linux",
  ip: "iproute2",
  nft: "nftables",
};
// --disable-userns came with it.
const MIN_BWRAP = [0, 8];

function bwrapTooOld(version: string | null): boolean {
  const parts = /^(\d+)\.(\d+)/
    .exec(version ?? "")
    ?.slice(1)
    .map(Number);
  if (!parts) return true;
  return parts[0] !== MIN_BWRAP[0]
    ? parts[0] < MIN_BWRAP[0]
    : parts[1] < MIN_BWRAP[1];
}

// The checks that take no time, for every start, restart and unit write.
export function isolationPrecheck(
  app: AppRecord,
  host: IsolationHost,
): string | null {
  if (host.platform !== "linux") return "this needs a Linux server";
  if (host.inContainer)
    return "this office runs in a container, where an app cannot have a sandbox of its own";
  for (const name of SANDBOX_PROGRAMS)
    if (host.program(name) === null) {
      const needed = PACKAGES[name];
      return `the program ${name} is not installed on this server. Install it with: apt-get install ${needed}`;
    }
  if (bwrapTooOld(host.bwrapVersion()))
    return `bubblewrap ${MIN_BWRAP.join(".")} or newer is needed on this server`;
  const office = host.office(app);
  return office.notReady ?? folderRefusal(app, office, office.realPath);
}

// The full answer, for the switch: the precheck, then the live probe.
export async function isolationRefusal(
  app: AppRecord,
  host: IsolationHost,
): Promise<string | null> {
  const refusal = isolationPrecheck(app, host);
  if (refusal !== null) return refusal;
  try {
    return await host.probe(app);
  } catch (error) {
    return `the sandbox could not be tested on this server: ${errMessage(error)}`;
  }
}

export interface SetIsolatedDeps {
  registry: Pick<AppRegistry, "get" | "update">;
  tokens: Pick<AppTokenStore, "mint" | "revoke">;
  supervisor: Pick<
    AppSupervisor,
    | "stop"
    | "start"
    | "regenerate"
    | "states"
    | "provablyNotRunning"
    | "provisionToken"
    | "removeToken"
    | "isolationActive"
  >;
  refusal(app: AppRecord): Promise<string | null>;
  // Throws when the app may not run now. A switch waits, and in that time the
  // app's owner can be removed or lose the right to run apps.
  refuseStart(name: string): void;
  sleep(ms: number): Promise<void>;
  now(): number;
}

export type SetIsolatedResult =
  | { ok: true; app: AppRecord }
  // `restored`: the app is again as it was before the call.
  | { ok: false; error: string; restored: boolean };

// How long a switched app must run, proved isolated, with no restart.
export const ISOLATION_WATCH_MS = 10_000;

// On:  stop, record, revoke the token and delete its file, unit, start, watch.
// Off: stop, record, unit, token, start.
// A crash between two steps leaves a stopped or an isolated app, never a plain
// one whose record says isolated. A stopped app stays stopped.
export async function setAppIsolated(
  deps: SetIsolatedDeps,
  name: string,
  on: boolean,
): Promise<SetIsolatedResult> {
  if (changing.has(name))
    return {
      ok: false,
      error: "the app is already changing; try again in a minute",
      restored: true,
    };
  changing.add(name);
  try {
    return await switchApp(deps, name, on);
  } finally {
    changing.delete(name);
  }
}

const changing = new Set<string>();
const stopping = new Set<string>();
// How long a started app may take to prove its walls, and how often to ask.
const ISOLATION_READY_MS = 30_000;
const ISOLATION_ASK_MS = 500;
// How long a queued stop may take: more than the unit's own limit
// (APP_STOP_TIMEOUT_SEC in app-supervisor.ts).
const ISOLATION_STOP_MS = 20_000;

async function switchApp(
  deps: SetIsolatedDeps,
  name: string,
  on: boolean,
): Promise<SetIsolatedResult> {
  const { supervisor } = deps;
  const known = deps.registry.get(name);
  const untouched = (error: string): SetIsolatedResult => ({
    ok: false,
    error,
    restored: true,
  });
  if (!known) return untouched("there is no app of that name");
  if (on) {
    const refusal = await deps.refusal(known);
    if (refusal !== null) return untouched(refusal);
  }
  const before = deps.registry.get(name);
  if (!before) return untouched("the app was deleted");
  if (isIsolated(before) === on) return { ok: true, app: before };
  const state = supervisor.states([name]).get(name)?.state;
  const ran = state === "running" || state === "starting";
  // What the switch may have changed, also when the step then failed.
  const touched = { token: false, unit: false };

  // Every change below is made to an app that provably does not run. null: it
  // is stopped now, and the switch goes on in the same turn.
  function stop(): Promise<void> | null {
    try {
      supervisor.stop(name);
    } catch (error) {
      if (supervisor.provablyNotRunning(name)) return null;
      throw new Error(errMessage(error), { cause: error });
    }
    return supervisor.provablyNotRunning(name) ? null : stopped();
  }
  // On the host of a member with their own OS user, a stop is only queued.
  async function stopped(): Promise<void> {
    const end = deps.now() + ISOLATION_STOP_MS;
    stopping.add(name);
    try {
      do {
        if (deps.now() >= end) throw new Error("the app did not stop");
        await deps.sleep(ISOLATION_ASK_MS);
      } while (!supervisor.provablyNotRunning(name));
    } finally {
      stopping.delete(name);
    }
  }
  function write(isolated: boolean): AppRecord {
    const app = deps.registry.update(name, { isolated });
    if (!app) throw new Error("the app was deleted");
    return app;
  }
  function dropToken(): void {
    touched.token = true;
    deps.tokens.revoke(name);
    supervisor.removeToken(name);
  }
  function giveToken(app: AppRecord): void {
    touched.token = true;
    supervisor.provisionToken(name, deps.tokens.mint(name, app.userId));
  }
  function writeUnit(app: AppRecord): void {
    touched.unit = true;
    supervisor.regenerate(app);
  }
  // No await between the check and the start.
  function start(): void {
    deps.refuseStart(name);
    supervisor.start(name);
  }

  try {
    const queued = stop();
    if (queued) await queued;
    const app = write(on);
    if (on) dropToken();
    writeUnit(app);
    if (!on) giveToken(app);
    if (ran) {
      start();
      if (on) await watch(deps, name);
    }
    return { ok: true, app: deps.registry.get(name) ?? app };
  } catch (error) {
    const reason = errMessage(error);
    try {
      const now = deps.registry.get(name);
      if (!now) return { ok: false, error: reason, restored: false };
      const flipped = isIsolated(now) === on;
      if (flipped || touched.token || touched.unit) {
        const queued = stop();
        if (queued) await queued;
        const app = flipped ? write(!on) : now;
        if (!on && touched.token) dropToken();
        if (touched.unit) writeUnit(app);
        if (on && touched.token) giveToken(app);
      }
      if (ran && supervisor.provablyNotRunning(name)) start();
      return { ok: false, error: reason, restored: true };
    } catch (undo) {
      return {
        ok: false,
        error: `${reason}. The app could not be put back as it was: ${errMessage(undo)}`,
        restored: false,
      };
    }
  }
}

// The walls are proved, and the app then runs for the whole watch with no
// restart. Throws otherwise.
async function watch(deps: SetIsolatedDeps, name: string): Promise<void> {
  const failed = () =>
    new Error(
      "the app did not keep running in its sandbox; its log says why. In a sandbox it cannot write to its own folder or use programs from the home folder",
    );
  const started = deps.now();
  let proved: number | null = null;
  for (;;) {
    await deps.sleep(ISOLATION_ASK_MS);
    const runtime = deps.supervisor.states([name]).get(name);
    if (
      !runtime ||
      runtime.restartCount > 0 ||
      runtime.state === "stopped" ||
      runtime.state === "failed"
    )
      throw failed();
    if (deps.supervisor.isolationActive(name)) {
      proved ??= deps.now();
      if (deps.now() - proved >= ISOLATION_WATCH_MS) return;
    } else if (proved !== null || deps.now() - started > ISOLATION_READY_MS) {
      throw failed();
    }
  }
}

// True while setAppIsolated works on the app: a start, stop, restart, change,
// move or delete is refused.
export function isolationChanging(name: string): boolean {
  return changing.has(name);
}

// True while a switch waits for a queued stop. A start or restart would take the
// place of that stop, so every pass that can start an app leaves this one out:
// the switch writes its unit and token and starts it.
export function isolationStopping(name: string): boolean {
  return stopping.has(name);
}

export interface IsolationReconcileDeps {
  list(): AppRecord[];
  skip?(app: AppRecord): boolean;
  // Why an isolated app may not run now (isolationPrecheck), or null.
  refusal(app: AppRecord): string | null;
  // The app may run now (app-may-run.ts).
  mayRun(app: AppRecord): boolean;
  tokens: Pick<AppTokenStore, "names" | "revoke">;
  supervisor: Pick<
    AppSupervisor,
    | "unitIsolationCurrent"
    | "readToken"
    | "removeToken"
    | "stop"
    | "restart"
    | "regenerateFiles"
    | "reloadUnits"
    | "states"
  >;
}

// Boot, before every other app pass: an app whose unit and record disagree is
// stopped, gets the unit of its record, and starts again when it ran and its
// owner may run apps. An isolated app that has no sandbox now is stopped and
// stays so. A second boot changes nothing.
export function reconcileAppIsolation(deps: IsolationReconcileDeps): {
  fixed: string[];
  failed: string[];
} {
  const { supervisor, tokens } = deps;
  const report = { fixed: [] as string[], failed: [] as string[] };
  const withHash = new Set(tokens.names());
  const written: { app: AppRecord; wanted: boolean }[] = [];
  const failed = (name: string, error: unknown) => {
    if (!report.failed.includes(name)) report.failed.push(name);
    console.error(
      `[app-isolation] "${name}" could not be brought in line:`,
      error,
    );
  };
  for (const app of deps.list()) {
    if (deps.skip?.(app)) continue;
    const { name } = app;
    const isolated = isIsolated(app);
    const dropToken = () => {
      if (!isolated) return;
      if (withHash.has(name)) tokens.revoke(name);
      if (supervisor.readToken(name) !== null) supervisor.removeToken(name);
    };
    try {
      const refusal = isolated ? deps.refusal(app) : null;
      if (refusal !== null) {
        report.failed.push(name);
        supervisor.stop(name);
        dropToken();
        console.error(`[app-isolation] "${name}" stays stopped: ${refusal}`);
        continue;
      }
      if (supervisor.unitIsolationCurrent(app)) {
        dropToken();
        continue;
      }
      const state = supervisor.states([name]).get(name)?.state;
      supervisor.stop(name);
      dropToken();
      supervisor.regenerateFiles(app);
      // shouldRun: a switch that a crash cut short had stopped the app.
      const wanted =
        state === "running" || state === "starting" || app.shouldRun === true;
      written.push({ app, wanted });
    } catch (error) {
      failed(name, error);
    }
  }
  if (written.length === 0) return report;
  // One reload for all of them, before any starts: an update can change the unit
  // of every sandboxed app.
  try {
    supervisor.reloadUnits(written.map(({ app }) => app.name));
  } catch (error) {
    for (const { app } of written) failed(app.name, error);
    return report;
  }
  for (const { app, wanted } of written)
    try {
      // A restart: a start would only take back a stop that is still queued,
      // and the old process would go on.
      if (wanted && deps.mayRun(app)) supervisor.restart(app.name);
      report.fixed.push(app.name);
    } catch (error) {
      failed(app.name, error);
    }
  return report;
}
