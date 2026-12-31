// The apps of this office over the live registry and supervisor: which app may
// run, the boot passes, the passes at a member's runner connect, app tokens,
// and the apps of a locked office. New code that starts, stops or repairs
// apps outside a request goes here, not in server/isomux-office.ts.
import { uptime } from "node:os";
import {
  createWidgetMetadataCache,
  type WidgetMetadata,
} from "./app-widget-metadata.ts";
import { setMemberAppMoveDeps } from "./member-app-move.ts";
import {
  memberRunnerSocketPath,
  onMemberConnected,
  onMemberRunnerBack,
} from "./member-hosts.ts";
import type { BootStep } from "./boot-timing.ts";
import { bumpAppRestartSeq, requestAppReload } from "./app-revision.ts";
import {
  appMayRun,
  appOwnerGone,
  appRunRefusal,
  appsMayRunFor,
} from "./app-may-run.ts";
import { AppSupervisorError, type AppSupervisor } from "./app-supervisor.ts";
import type { AppOsUserReach, AppRecord } from "../shared/types.ts";
import { getUserById } from "./users.ts";
import { appRegistry, appRegistrationGeneration } from "./app-registry.ts";
import { appHostDomain, appPublicUrl } from "./app-domain.ts";
import { appTokens } from "./app-tokens.ts";
import { reconcileAppTokens } from "./app-token-reconcile.ts";
import {
  isIsolated,
  isolationChanging,
  isolationStopping,
  isolationPrecheck,
  isolationRefusal,
  reconcileAppIsolation,
  setAppIsolated,
  type SetIsolatedResult,
} from "./app-isolation.ts";
import { officeIsolationHost } from "./app-isolation-host.ts";
import {
  createAppPublic,
  osUserReach,
  publicOwnerRefused,
  type AppPublic,
} from "./app-public.ts";
import { appRegistrationKey, closeStrangers } from "./app-lifecycle.ts";
import {
  reconcileAppLaunchers,
  restartFailedApps,
} from "./app-launcher-reconcile.ts";
import {
  failedAppsToRetry,
  startAppBootRetry,
  type AppBootRetrySeams,
} from "./app-boot-retry.ts";
import {
  appsWithoutUnit,
  putBackMovedApps,
  seedRunIntent,
  startWantedApps,
} from "./app-run-intent.ts";
import { reconcileAppUrls } from "./app-url-reconcile.ts";
import type { AppSecrets } from "./app-secrets.ts";
import { productionAppProxySecret } from "./app-proxy-secret.ts";
import { readMovedIn } from "./office-move-swap.ts";
import { officeLockedNow } from "./office-lock-gate.ts";
import { STATE_ROOT } from "./config.ts";
import {
  anyMemberOsUser,
  hasMemberOsUser,
  memberOsUserState,
} from "./member-os-users.ts";
import {
  keepStoppingMemberApps,
  lockedAppSupervisor,
} from "./locked-member-apps.ts";
import { restartAppsAfterLock, type LockdownApps } from "./lockdown.ts";
import { APP_MOVING, appMoving } from "./agent-host-work.ts";
import { lockdownApps as lockdownAppsOver } from "./lockdown-apps.ts";
import { defaultAppSupervisor } from "./app-supervisor-default.ts";
import {
  appSupervisor,
  appHostingUnsupported,
  messageLog,
} from "./office-managers.ts";
import { appSourceId } from "../shared/message-log.ts";
import type { MessageSourcesDeps } from "./messaging/sources.ts";

// osUserReach for the app of this name, unless it was registered again.
export function registeredAppReach(
  name: string,
  createdAt: number,
): AppOsUserReach | undefined {
  const app = appRegistry.get(name);
  return app?.createdAt === createdAt ? osUserReach(app.userId) : undefined;
}

// Every office verb that runs a new process for an app moves the widget's
// revision and asks its open widgets to reload (task d7ac4f73).
export function appProcessStarted(name: string): void {
  bumpAppRestartSeq(name);
  requestAppReload(name);
}

// Refuses while the app is part of a move to another host.
export function refuseMovingApp(app: AppRecord): void {
  if (appMoving(app))
    throw new AppSupervisorError("move_in_progress", APP_MOVING);
}

// Refuses to run app `name` while it is part of a move, or when it may not run
// (app-may-run.ts).
export function refuseAppThatMayNotRun(name: string): void {
  const app = appRegistry.get(name);
  if (!app) return;
  refuseMovingApp(app);
  const refusal = appRunRefusal(app);
  if (refusal) throw refusal;
}

// Stops each app among `which` whose owner's pack has no apps write, whose
// folder is inside the office state, or whose folder the rules could not
// check (a policy core failure, logged). At boot for every app: an app unit
// is enabled, so a reboot starts it again.
export function stopAppsThatMayNotRun(
  which: (app: AppRecord) => boolean,
): void {
  let apps: ReturnType<typeof appRegistry.list>;
  try {
    apps = appRegistry.list();
  } catch (err) {
    console.error("[ceiling] the app registry could not be read:", err);
    return;
  }
  for (const app of apps) {
    if (!which(app)) continue;
    const mayRun = appMayRun(app);
    if (mayRun === true) continue;
    // Fails closed: no rule allows the app to run. No folder path in the log.
    if (mayRun !== false)
      console.error(
        `[ceiling] the folder rules made no choice for the app ${app.name} (${mayRun.failure}), so it stops.`,
      );
    try {
      appSupervisor.stop(app.name);
    } catch (err) {
      // A stop of an app with no unit fails, and nothing runs.
      if (appSupervisor.provablyNotRunning(app.name)) continue;
      console.error(`[ceiling] the app ${app.name} did not stop:`, err);
    }
  }
}

// Each app's title and icons, for its short-link page and its manifest
// (task ac70b38c): one cache, so both read the same entry.
const widgetMetadataCache = createWidgetMetadataCache();
export function appWidgetMetadata(app: AppRecord): Promise<WidgetMetadata> {
  return widgetMetadataCache.get(
    {
      app,
      host: new URL(appPublicUrl(app.hostLabel, appHostDomain())!).host,
      apps: appRegistry.list(),
      supervisor: appSupervisor,
      proxySecret: () => productionAppProxySecret(app),
    },
    appRegistrationGeneration(app),
  );
}

// The apps of an isolated member whose runner is not connected wait: the
// reconcile passes skip them, with one line per member, and run for them at
// their runner's connect (reconcileMemberApps).
export function appOwnerReachable(app: AppRecord): boolean {
  if (appSupervisor.ownerReady(app.userId)) return true;
  if (app.userId && !appsWaitLogged.has(app.userId)) {
    appsWaitLogged.add(app.userId);
    console.log(
      `[apps] the apps of ${getUserById(app.userId)?.name ?? app.userId} wait for their runner to connect`,
    );
  }
  return false;
}
const appsWaitLogged = new Set<string>();

// What the boot passes work on: not an app whose move out of its sandbox waits
// for its stop.
function appSettled(app: AppRecord): boolean {
  return appOwnerReachable(app) && !isolationStopping(app.name);
}
let stopMemberAppReconcile: (() => void) | null = null;
// reconcileMemberApps with the office's secrets, from bootApps.
let passMemberApps: ((userId: string) => void) | null = null;

// A member's runner connected: their apps get the boot passes now. The
// starts come last, after their tokens, URLs and secrets. Nothing while the
// process is locked (the lockdown route's gap before the stop): no app
// starts, and the unlock still finds the names it needs.
function reconcileMemberApps(userId: string, appSecrets: AppSecrets): void {
  if (officeLockedNow()) return;
  if (appHostingUnsupported() !== null) return;
  appsWaitLogged.delete(userId);
  appSupervisor.forget(userId);
  // An app that is part of a move is the move's to stop and to start.
  const theirs = (app: AppRecord) => app.userId === userId && !appMoving(app);
  if (!appRegistry.list().some(theirs)) return;
  // First, so no pass finds an app running that may not run.
  stopAppsThatMayNotRun(theirs);
  const noUnit = appsWithoutUnitAtBoot(theirs);
  // Before the pass that stops an app that may not run in a sandbox now.
  moveOutPrivateApps(theirs);
  const settled = (app: AppRecord) =>
    theirs(app) && !isolationStopping(app.name);
  reconcileAppIsolationAtBoot(settled);
  const failedApps = reconcileAppLaunchersAtBoot(settled);
  reconcileAppTokensAtBoot(settled);
  reconcileAppUrlsAtBoot(settled);
  appSecrets.syncNow({ boot: true });
  restartAppsWithLostLaunchers(failedApps);
  putBackAppsAfterMove(settled);
  startWantedAppsAtBoot(noUnit);
  startAppsAfterLock((name) => {
    const app = appRegistry.get(name);
    return !!app && theirs(app);
  });
  seedAppRunIntent(settled);
}

// Starts the apps a lock stopped (restartAppsAfterLock) whose owner is
// `reachable`; the others wait for a later call.
export function startAppsAfterLock(reachable: (name: string) => boolean): void {
  try {
    const apps = lockdownApps(appSupervisor);
    const started = restartAppsAfterLock(
      STATE_ROOT,
      {
        ...apps,
        // An enable that failed waits for the next boot, and a person can stop
        // or archive the app before it.
        enable: (name) => {
          const app = appRegistry.get(name);
          if (app?.shouldRun !== false && app?.archived !== true)
            apps.enable?.(name);
        },
      },
      (name) => {
        const app = appRegistry.get(name);
        if (!app) return appsMayRunFor(undefined);
        // A person stopped it after the lock.
        if (app.shouldRun === false) return false;
        // A failure keeps the app waiting; false would drop it for good.
        const mayRun = appMayRun(app);
        return typeof mayRun === "boolean" ? mayRun : "unknown";
      },
      reachable,
    );
    if (started.length > 0)
      console.log(
        `[lockdown] started the apps the lock stopped: ${started.join(", ")}`,
      );
  } catch (err) {
    console.error("[lockdown] could not start the apps the lock stopped:", err);
  }
}

const NOT_STARTED = "the office has not started yet";

// Why an isolated app could not run with this record, or null. Null for a
// plain app.
export function isolatedAppRefusal(app: AppRecord): string | null {
  if (!isIsolated(app)) return null;
  const host = officeIsolationHost();
  return host ? isolationPrecheck(app, host) : NOT_STARTED;
}

// Moves an app into its sandbox, or out of it. Only the switch of public apps
// (publicApps) calls it.
export async function switchAppIsolation(
  name: string,
  on: boolean,
): Promise<SetIsolatedResult> {
  const result = await setAppIsolated(
    {
      registry: appRegistry,
      tokens: appTokens,
      supervisor: appSupervisor,
      refusal: async (app) => {
        const host = officeIsolationHost();
        return host ? await isolationRefusal(app, host) : NOT_STARTED;
      },
      refuseStart: refuseAppThatMayNotRun,
      sleep: (ms) => Bun.sleep(ms),
      now: () => Date.now(),
    },
    name,
    on,
  );
  appProcessStarted(name);
  return result;
}

// Apps that anyone can open without signing in: the switch, and the door that
// the app hosts ask.
const makePublicApps = () =>
  createAppPublic({
    registry: appRegistry,
    registrationKey: appRegistrationKey,
    publicUrl: (app) => appPublicUrl(app.hostLabel, appHostDomain()),
    running: (name) =>
      appSupervisor.states([name]).get(name)?.state === "running",
    isolationActive: (name) => appSupervisor.isolationActive(name),
    proveIsolation: (app) => appSupervisor.proveIsolation(app.name),
    ownerRefused: (app) => publicOwnerRefused(app.userId),
    changing: isolationChanging,
    switchIsolation: switchAppIsolation,
    closeStrangers,
    now: () => Date.now(),
  });
export let publicApps = makePublicApps();

// The next office of a test process has its own apps under the same names.
export function _testResetPublicApps(): void {
  publicApps = makePublicApps();
}

// The switch as the routes run it. `published`: an app became public, so an
// ask for it may be done.
export function publicAppsRoutes(
  published: () => void,
): Pick<AppPublic, "publish" | "unpublish"> {
  return {
    publish: async (name, createdAt, stillAllowed) => {
      const result = await publicApps.publish(name, createdAt, stillAllowed);
      if (result.ok) published();
      return result;
    },
    unpublish: (name, closed) => publicApps.unpublish(name, closed),
  };
}

// Why the app could not be made public now, by the checks that take no time.
export function appPublicRefusal(
  app: AppRecord,
): { code: string; message: string } | null {
  const refused = publicApps.refusal(app);
  if (refused)
    return { code: refused.code ?? "not_found", message: refused.error };
  const noSandbox = isolatedAppRefusal({ ...app, isolated: true });
  return noSandbox === null
    ? null
    : { code: "sandbox_failed", message: noSandbox };
}

// An owner became a member: their public apps become private when they have an
// OS user of their own (publicOwnerRefused). Strangers are cut off in this
// turn. The move out of the sandbox goes on after it; a runner that is not
// ready leaves it to moveOutPrivateApps. Never throws.
export function unpublishAppsOfFormerOwner(
  userId: string,
  announce: (app: AppRecord) => void,
): void {
  if (!publicOwnerRefused(userId)) return;
  for (const name of publicAppsOf(userId))
    void publicApps
      .unpublish(name, announce)
      .then((result) => {
        if (!result.ok)
          console.error(`[app-public] "${name}": ${result.error}`);
        const app = appRegistry.get(name);
        if (app) announce(app);
      })
      .catch((err: unknown) =>
        console.error(`[app-public] "${name}" could not be unpublished:`, err),
      );
}

// At boot and at a runner's connect: an app in a sandbox that is private and
// may not be public leaves the sandbox, in this turn. One that fails is logged
// and does not stop the others.
export function moveOutPrivateApps(only: (app: AppRecord) => boolean): void {
  let stuck: AppRecord[] = [];
  try {
    stuck = appRegistry
      .list()
      .filter(
        (app) =>
          isIsolated(app) &&
          app.public !== true &&
          publicOwnerRefused(app.userId) &&
          only(app),
      );
  } catch (err) {
    console.error("[app-public] could not read the apps:", err);
  }
  for (const { name } of stuck)
    void switchAppIsolation(name, false)
      .then((result) => {
        if (!result.ok)
          console.error(
            `[app-public] "${name}" could not leave its sandbox: ${result.error}`,
          );
      })
      .catch((err: unknown) =>
        console.error(
          `[app-public] "${name}" could not leave its sandbox:`,
          err,
        ),
      );
}

// The names of a member's public apps.
export function publicAppsOf(userId: string): string[] {
  try {
    return appRegistry
      .list()
      .filter((app) => app.public === true && app.userId === userId)
      .map((app) => app.name);
  } catch (err) {
    console.error("[app-public] could not read the apps:", err);
    return [];
  }
}

// Not while the app moves into or out of its sandbox: the owner decides which
// host runs it. moveApps logs the refusal, and the app stays.
export function updateAppOwner(
  name: string,
  owner: { userId: string; username: string },
): void {
  if (publicApps.busy(name))
    throw new Error("the app moves into or out of its sandbox");
  appRegistry.update(name, { owner });
  settleAppSources();
}

// Ends the sources of the message log whose app is gone or has another owner
// now: at the boot, after a delete and after an owner change. ADVISORY.
export function settleAppSources(): void {
  try {
    messageLog.settleAppSources(
      appRegistry
        .list()
        .flatMap((app) =>
          app.userId ? [{ userId: app.userId, source: appSourceId(app) }] : [],
        ),
    );
  } catch (err) {
    console.error("[apps] the message sources were not settled:", err);
  }
}

// The apps as GET /api/messages/sources reads them (MessageSourcesDeps.apps).
export const reportingApps: Pick<
  MessageSourcesDeps["apps"],
  "owned" | "services"
> = {
  owned: (userId) =>
    appRegistry
      .list()
      .filter((app) => app.userId === userId && app.archived !== true),
  services(names) {
    const found = new Map<string, "stopped" | "down">();
    let states: ReturnType<typeof appSupervisor.states> | null = null;
    try {
      states = appSupervisor.states(names);
    } catch {
      // A member's runner that does not answer: no app is called down.
    }
    for (const name of names) {
      const { shouldRun } = appRegistry.get(name) ?? {};
      const state = states?.get(name)?.state;
      if (shouldRun === false) found.set(name, "stopped");
      else if (shouldRun && (state === "stopped" || state === "failed"))
        found.set(name, "down");
    }
    return found;
  },
};

// Each app's unit is of the kind its record asks for, sandboxed or plain
// (app-isolation.ts). ADVISORY: never throws.
function reconcileAppIsolationAtBoot(
  only: (app: AppRecord) => boolean = appSettled,
): void {
  try {
    const report = reconcileAppIsolation({
      list: () => appRegistry.list(),
      skip: (app) => !only(app),
      refusal: isolatedAppRefusal,
      mayRun: (app) => appMayRun(app) === true,
      tokens: appTokens,
      supervisor: appSupervisor,
    });
    if (report.fixed.length + report.failed.length > 0)
      console.log(
        `[app-isolation] boot: ${report.fixed.length} app(s) brought in line, ${report.failed.length} failed`,
      );
  } catch (err) {
    console.error("[app-isolation] boot reconciliation failed:", err);
  }
}

// Writes every app's launcher and unit again from its record.
function regenerateAppsAfterMoveIn(): void {
  for (const app of appRegistry.list().filter(appOwnerReachable)) {
    try {
      appSupervisor.regenerate(app);
    } catch (err) {
      console.error(
        `[move-in] could not write the unit of the app ${app.name} again:`,
        err,
      );
    }
  }
}

// One-time-per-boot launcher pass (server/app-launcher-reconcile.ts): every
// app's launcher is written again when it is missing or differs from its
// record, before the token pass can restart an app onto it. Returns the
// apps that failed because their launcher was missing;
// restartAppsWithLostLaunchers starts them after the other passes.
// ADVISORY: never throws.
function reconcileAppLaunchersAtBoot(
  only: (app: AppRecord) => boolean = appSettled,
): string[] {
  try {
    const report = reconcileAppLaunchers({
      list: () => appRegistry.list(),
      skip: (app) => !only(app),
      ensureLauncher: (record) => appSupervisor.ensureLauncher(record),
      states: (names) => appSupervisor.states(names),
    });
    if (report.written.length + report.failed.length > 0)
      console.log(
        `[app-launchers] boot: ${report.written.length} launcher(s) written, ${report.failed.length} failed`,
      );
    return report.toRestart;
  } catch (err) {
    console.error("[app-launchers] boot reconciliation failed:", err);
    return [];
  }
}

// The second half of the launcher pass, after the token, URL and secrets
// passes: the apps that failed with no launcher start again, unless the
// office is locked or the app may not run.
function restartAppsWithLostLaunchers(names: readonly string[]): void {
  startFailedApps(names, "[app-launchers] boot");
}

function startFailedApps(names: readonly string[], when: string): void {
  if (names.length === 0) return;
  const report = restartFailedApps(names, {
    locked: () => officeLockedNow(),
    mayRun: (name) => {
      const app = appRegistry.get(name);
      return !!app && !appOwnerGone(app.userId) && appMayRun(app) === true;
    },
    restart: (name) => {
      appSupervisor.restart(name);
      appProcessStarted(name);
    },
  });
  console.log(
    `${when}: ${report.restarted.length} app(s) restarted, ${report.skipped.length} skipped, ${report.failed.length} failed`,
  );
}

// Before any boot pass writes a unit: the apps with no unit on their host,
// as after a restore onto a new box (server/app-run-intent.ts). ADVISORY.
function appsWithoutUnitAtBoot(
  only: (app: AppRecord) => boolean = appSettled,
): string[] {
  try {
    return appsWithoutUnit({
      list: () => appRegistry.list(),
      skip: (app) => !only(app),
      readUnitFile: (name) => appSupervisor.readUnitFile(name),
    });
  } catch (err) {
    console.error("[apps] boot: the app units could not be listed:", err);
    return [];
  }
}

// The apps that a move left down (putBackMovedApps, server/app-run-intent.ts).
// Before the start of the apps with no unit. ADVISORY: never throws.
function putBackAppsAfterMove(
  only: (app: AppRecord) => boolean = appSettled,
): void {
  try {
    const report = putBackMovedApps({
      list: () => appRegistry.list(),
      skip: (app) => !only(app),
      locked: () => officeLockedNow(),
      mayRun: (app) => {
        const mayRun = appMayRun(app);
        return typeof mayRun === "boolean" ? mayRun : null;
      },
      installStopped: (app) => {
        appSupervisor.ensureDataDir(app);
        appSupervisor.installStopped(app);
      },
      restart: (app) => {
        appSupervisor.restart(app.name);
        appProcessStarted(app.name);
      },
      done: (name) => void appRegistry.update(name, { ranBeforeMove: null }),
    });
    if (
      report.started.length + report.stopped.length + report.failed.length >
      0
    )
      console.log(
        `[apps] after a move: ${report.started.length} app(s) started, ${report.stopped.length} left stopped, ${report.failed.length} failed`,
      );
  } catch (err) {
    console.error("[apps] the apps a move left down could not be read:", err);
  }
}

// When a member's runner is back, and at the end of a move: an app that a move
// left down gets the whole pass now, with its token and secrets. A return or a
// connect while a move runs leaves the apps of the move to its end.
function putBackAppsOf(userId: string): void {
  const down = appRegistry
    .list()
    .some(
      (app) =>
        app.userId === userId &&
        app.ranBeforeMove !== undefined &&
        !appMoving(app),
    );
  if (down && appSupervisor.ownerReady(userId)) passMemberApps?.(userId);
}

// After the launcher, token, URL and secrets passes: the apps that had no
// unit and whose record says they should run are installed (written,
// enabled, started), unless the office is locked or the app may not run.
function startWantedAppsAtBoot(names: readonly string[]): void {
  if (names.length === 0) return;
  const report = startWantedApps(names, {
    locked: () => officeLockedNow(),
    get: (name) => appRegistry.get(name),
    mayRun: (app) => !appOwnerGone(app.userId) && appMayRun(app) === true,
    install: (app) => {
      appSupervisor.install(app);
      appProcessStarted(app.name);
    },
  });
  if (report.started.length + report.failed.length > 0)
    console.log(
      `[apps] boot: ${report.started.length} app(s) with no unit started, ${report.skipped.length} skipped, ${report.failed.length} failed`,
    );
}

// Records written before the run intent existed get one from the app's
// state. After startAppsAfterLock, so an app a lock stopped reads running.
// ADVISORY.
export function seedAppRunIntent(
  only: (app: AppRecord) => boolean = appSettled,
): void {
  try {
    const report = seedRunIntent({
      list: () => appRegistry.list(),
      skip: (app) => !only(app),
      locked: () => officeLockedNow(),
      states: (names) => appSupervisor.states(names),
      setShouldRun: (name, value) => {
        appRegistry.update(name, { shouldRun: value });
      },
    });
    if (report.seeded.length > 0)
      console.log(
        `[apps] boot: run intent recorded for ${report.seeded.length} app(s)`,
      );
  } catch (err) {
    console.error("[apps] boot: the run intent could not be recorded:", err);
  }
}

// One-time-per-boot convergence of app tokens (server/app-token-reconcile.ts):
// every registered app ends up with a token whose hash and environment file
// agree, and hashes for apps that no longer exist are dropped. Nothing is
// started, stopped or restarted - a running app picks its token up on its next
// restart.
//
// ADVISORY: a failure here must never stop the office from booting, so the
// whole pass is caught. It is also the reason an app registered before tokens
// existed converges without anyone doing anything by hand.
// `only`: the apps to check (an isolated member's, at their runner's
// connect); the others stay live.
function reconcileAppTokensAtBoot(
  only: (app: AppRecord) => boolean = appSettled,
): void {
  try {
    const report = reconcileAppTokens({
      list: () => appRegistry.list(),
      skip: (app) => !only(app),
      tokens: appTokens,
      readToken: (name) => appSupervisor.readToken(name),
      removeToken: (name) => appSupervisor.removeToken(name),
      reloadUnits: (names) => appSupervisor.reloadUnits(names),
      unitInjectsToken: (name) => appSupervisor.unitInjectsToken(name),
      provisionToken: (name, raw) => appSupervisor.provisionToken(name, raw),
      regenerate: (record) => appSupervisor.regenerate(record),
      states: (names) => appSupervisor.states(names),
      restart: (name) => appSupervisor.restart(name),
    });
    const touched =
      report.provisioned.length + report.rewired.length + report.pruned.length;
    if (touched > 0) {
      console.log(
        `[app-tokens] boot: provisioned ${report.provisioned.length}, rewired ${report.rewired.length}, restarted ${report.restarted.length}, restart failed ${report.restartFailed.length}, pruned ${report.pruned.length}`,
      );
    }
  } catch (err) {
    console.error("[app-tokens] boot reconciliation failed:", err);
  }
}

// One-time-per-boot convergence of app URLs (server/app-url-reconcile.ts):
// every app's unit declares the address the office would give it today, and
// apps that were running are restarted once onto it. Runs AFTER the token pass,
// which may write a unit for an app that had none - a unit that pass creates is
// already current, so this one has nothing to do for it.
//
// ADVISORY, for the same reason as the token pass: a failure here must never
// stop the office from booting.
function reconcileAppUrlsAtBoot(
  only: (app: AppRecord) => boolean = appSettled,
): void {
  try {
    const report = reconcileAppUrls({
      list: () => appRegistry.list().filter(only),
      expectedUrl: (app) => appPublicUrl(app.hostLabel, appHostDomain()),
      readUnitFile: (name) => appSupervisor.readUnitFile(name),
      restoreUnitFile: (name, contents) =>
        appSupervisor.restoreUnitFile(name, contents),
      regenerate: (record) => appSupervisor.regenerate(record),
      states: (names) => appSupervisor.states(names),
      restart: (name) => appSupervisor.restart(name),
    });
    if (report.converged.length + report.failed.length > 0) {
      console.log(
        `[app-urls] boot: ${report.converged.length} unit(s) updated, ${report.restarted.length} restarted, ${report.failed.length} failed`,
      );
    }
  } catch (err) {
    console.error("[app-urls] boot reconciliation failed:", err);
  }
}

// The app passes of startServer, before the listener. startServer skips them
// when app hosting is off.
export async function bootApps({
  step,
  appSecrets,
}: {
  step: BootStep;
  appSecrets: AppSecrets;
}): Promise<void> {
  // The apps that may not run: a box reboot starts their enabled units, and a
  // crash can come between a pack save and its stops. First, so no pass below
  // finds one running. An isolated member's apps get this at their runner's
  // connect (reconcileMemberApps).
  step("stopAppsThatMayNotRun", () => stopAppsThatMayNotRun(appOwnerReachable));
  // Before any pass below writes a unit: the apps with none (a restore onto a
  // new box). The ones meant to run start at the end.
  const noUnit = step("appsWithoutUnitAtBoot", appsWithoutUnitAtBoot);
  // Before anything can start an app: one that must run in a sandbox and does
  // not is stopped here.
  step("moveOutPrivateApps", () => moveOutPrivateApps(appOwnerReachable));
  step("reconcileAppIsolationAtBoot", () => reconcileAppIsolationAtBoot());
  // The first boot after a move-in (slice 2c-1): the app units came with
  // the old office's home and name its machine (the app's address, PATH).
  if (step("readMovedIn", () => readMovedIn(STATE_ROOT))?.report.units === null)
    step("regenerateAppsAfterMoveIn", regenerateAppsAfterMoveIn);
  // A restore from backup has no launchers (backup-exclusions.ts): they
  // are written before the token pass restarts anything.
  const failedApps = step("reconcileAppLaunchersAtBoot", () =>
    reconcileAppLaunchersAtBoot(),
  );
  step("reconcileAppTokensAtBoot", () => reconcileAppTokensAtBoot());
  // Then their addresses, on the units the pass above may just have written.
  step("reconcileAppUrlsAtBoot", () => reconcileAppUrlsAtBoot());
  // Then their vault secrets: a lost file is written again, and a unit
  // written before app secrets existed gets its line.
  await step("appSecrets.sync", () => appSecrets.sync({ boot: true }));
  // Last: the apps that failed with no launcher start with their token,
  // address and secrets in place.
  step("restartAppsWithLostLaunchers", () =>
    restartAppsWithLostLaunchers(failedApps),
  );
  // Then the apps that a move left down.
  step("putBackAppsAfterMove", () => putBackAppsAfterMove());
  // Then the apps that had no unit and were meant to run.
  step("startWantedAppsAtBoot", () => startWantedAppsAtBoot(noUnit));
  // A member's apps move with their OS user (member-app-move.ts).
  step("setMemberAppMoveDeps", () =>
    setMemberAppMoveDeps({
      apps: () => appRegistry.list(),
      supervisor: appSupervisor,
      provisionToken: provisionAppToken,
      revokeToken: (name) => appTokens.revoke(name),
      notWanted: (name) => void appRegistry.update(name, { shouldRun: false }),
      noteRan: (name, ran) =>
        void appRegistry.update(name, { ranBeforeMove: ran }),
      putBack: putBackAppsOf,
      syncSecrets: () => appSecrets.syncNow(),
      sandbox: {
        busy: (name) => publicApps.busy(name),
        close: (name) => publicApps.close(name),
        left: (name) => void appRegistry.update(name, { isolated: false }),
      },
    }),
  );
  // One pair of listeners per server, also when a test boots several.
  step("onMemberConnected(reconcileMemberApps)", () => {
    stopMemberAppReconcile?.();
    passMemberApps = (userId) => reconcileMemberApps(userId, appSecrets);
    // The passes above did the apps of the members who are connected now.
    const connects = onMemberConnected(passMemberApps, { laterOnly: true });
    const returns = onMemberRunnerBack((userId) => {
      // As at a connect: the 60 s wait after a call that failed ends, and the
      // start errors held for the member's apps go with it.
      appSupervisor.forget(userId);
      putBackAppsOf(userId);
    });
    stopMemberAppReconcile = () => {
      connects();
      returns();
    };
  });
}

// Task f9b2ea68, server/app-boot-retry.ts. At the start of the office, when
// app hosting is on.
let cancelAppBootRetry: (() => void) | null = null;
export function retryAppsAfterMachineBoot(
  seams: AppBootRetrySeams = machineClock,
): void {
  stopAppBootRetry();
  cancelAppBootRetry = startAppBootRetry({
    ...seams,
    retry: () =>
      startFailedApps(
        failedAppsToRetry({
          list: () => appRegistry.list(),
          skip: (app) =>
            !appSettled(app) || appMoving(app) || isolationChanging(app.name),
          states: (names) => appSupervisor.states(names),
        }),
        "[apps] after a boot of the machine",
      ),
  });
}

export function stopAppBootRetry(): void {
  cancelAppBootRetry?.();
  cancelAppBootRetry = null;
}

const machineClock: AppBootRetrySeams = {
  uptimeMs: () => uptime() * 1000,
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    timer.unref();
    return () => clearTimeout(timer);
  },
};

// The token and its environment file, written together. A failure to write
// the file takes the hash back, so an app either has a usable token or has
// none - never a hash whose plaintext was lost, which is unrepairable (isomux
// cannot reproduce a token it does not keep). Never throws.
export function provisionAppToken(record: AppRecord): boolean {
  // It must have none (app-isolation.ts).
  if (isIsolated(record)) return false;
  let minted: string;
  try {
    minted = appTokens.mint(record.name, record.userId);
  } catch (err) {
    console.error(`[apps] "${record.name}" got no token:`, err);
    return false;
  }
  try {
    appSupervisor.provisionToken(record.name, minted);
    return true;
  } catch (err) {
    console.error(
      `[apps] "${record.name}" token could not be delivered, revoking it:`,
      err,
    );
    try {
      appTokens.revoke(record.name);
    } catch (revokeErr) {
      console.error(
        `[apps] "${record.name}" token could not be revoked either:`,
        revokeErr,
      );
    }
    return false;
  }
}

// What an app with no unit on its host needs beside its unit: its data folder,
// token and secrets file. False, and nothing written, when it has a unit. An
// OS user switched off with the files kept leaves such apps (appsGiveUp,
// member-app-move.ts).
function prepareAppWithNoUnit(
  app: AppRecord,
  syncSecrets: () => void,
): boolean {
  if (appSupervisor.readUnitFile(app.name) !== null) return false;
  appSupervisor.ensureDataDir(app);
  ensureAppToken(app.name);
  syncSecrets();
  return true;
}

// Before a Start or Restart runs app `name`: refuses one that may not run, and
// writes what its host lacks. The boot passes write a unit that is not
// enabled, and no data folder.
export function prepareAppStart(name: string, syncSecrets: () => void): void {
  refuseAppThatMayNotRun(name);
  const app = appRegistry.get(name);
  if (!app) return;
  if (prepareAppWithNoUnit(app, syncSecrets))
    // The record can still say stopped: the verb writes it after the start.
    return appSupervisor.installStopped(app, true);
  appSupervisor.ensureLauncher(app);
  ensureAppToken(name);
  // The app can start without these two.
  for (const [what, step] of [
    ["may have no data folder", () => appSupervisor.ensureDataDir(app)],
    ["may not start at a reboot", () => appSupervisor.ensureEnabled(app)],
  ] as const)
    try {
      step();
    } catch (err) {
      console.error(`[apps] "${name}" ${what}:`, err);
    }
}

// After a person stopped or archived app `name`: a reboot of the server does
// not start it. Never throws: the app did stop.
export function keepAppOff(name: string): void {
  try {
    const app = appRegistry.get(name);
    if (app) appSupervisor.ensureDisabled(app);
  } catch (err) {
    console.error(`[apps] "${name}" may start again at a reboot:`, err);
  }
}

// After an edit of its record: the app's host gets the new files, and an app
// that ran runs again. An app with no unit starts only when it was asked to
// run: its first install failed.
export function reinstallEditedApp(
  app: AppRecord,
  syncSecrets: () => void,
): void {
  refuseMovingApp(app);
  if (prepareAppWithNoUnit(app, syncSecrets) && app.shouldRun === false)
    return appSupervisor.installStopped(app);
  appSupervisor.reinstall(app);
  appProcessStarted(app.name);
}

// Before a start or restart: an app whose host holds no token that matches
// its hash (a move whose install failed after the mint, a lost file) gets a
// new one first, so the process starts with a token that verifies. A host
// that cannot be read throws, as the start would.
function ensureAppToken(name: string): void {
  const record = appRegistry.get(name);
  if (!record) return;
  const current = appSupervisor.readToken(name);
  if (current !== null && appTokens.matches(name, current)) return;
  provisionAppToken(record);
}

// The apps of a locked office: the office's own through its supervisor, an
// isolated member's through their runner (locked-member-apps.ts).
let lockedApps: LockdownApps | null = null;
export function lockedOfficeApps(): LockdownApps {
  lockedApps ??= lockdownApps(
    lockedAppSupervisor({
      office: defaultAppSupervisor(process.platform),
      owners: (names) => {
        const wanted = new Set(names);
        return new Map(
          appRegistry
            .list()
            .filter((app) => wanted.has(app.name))
            .map((app) => [app.name, app.userId]),
        );
      },
      anyIsolated: anyMemberOsUser,
      memberState: memberOsUserState,
      socketPath: memberRunnerSocketPath,
    }),
  );
  return lockedApps;
}

// A member's runner that did not answer at the locked boot is asked again
// until their apps are stopped.
export function keepStoppingLockedMemberApps(): void {
  if (!anyMemberOsUser()) return;
  keepStoppingMemberApps({
    apps: lockedOfficeApps(),
    isMemberApp: (name) => hasMemberOsUser(appRegistry.get(name)?.userId),
  });
}

export function lockdownApps(supervisor: AppSupervisor): LockdownApps {
  return lockdownAppsOver(supervisor, appRegistry);
}
