// The office's AppSupervisor when members can have their own OS user
// (internal-docs/member-os-user-design.md, slice 3b): each call goes to the
// supervisor of the host that runs the app's owner. An office app (or one
// whose owner has no OS user) goes to the office's supervisor; an isolated
// member's app goes to a supervisor whose host is that member's runner
// (member-app-host.ts), and never to the office's. The interface is the
// same, so no caller changes.
//
// A member whose runner is not ready: every call throws member_os_user
// (409), states() answers unknown, provablyNotRunning() is false. A member whose
// OS user was never set up on this machine has nothing that runs here: their
// apps are "stopped", a stop and a teardown succeed, and every other call
// throws member_os_user. A member
// with no systemd user manager (the container shape): every call throws
// apps_not_supported (501), from their own check, except the delete, which
// asks again and, with no manager running, removes the app's files on their
// host through the runner.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  AppSupervisorError,
  createAppSupervisor,
  UNKNOWN_RUNTIME,
  type AppJobOptions,
  type AppRuntime,
  type AppSupervisor,
} from "./app-supervisor.ts";
import {
  createMemberAppHost,
  memberLauncherDir,
  type MemberAppHost,
  type SyncCall,
} from "./member-app-host.ts";
import { appSecretsPath, type AppSecretsFile } from "./app-secrets.ts";
import { readyFilePath, type SandboxProgram } from "./app-sandbox/spec.ts";
import { proveMemberApp } from "./member-app-proof.ts";
import { memberSandboxRunner } from "./member-runtime.ts";
import type { AgentHost } from "./agent-host.ts";
import type { AppRecord } from "../shared/types.ts";

// Where the app of an owner runs, now.
export type AppOwnerTarget =
  | { kind: "office" }
  | { kind: "not_ready" }
  // Their OS user was never set up on this machine (memberNeverOnHere,
  // member-hosts.ts), so none of their apps ever ran here.
  | { kind: "never_on" }
  | {
      kind: "member";
      // Changes whenever the member's runner connects again: a supervisor
      // made for another key never gets a call.
      key: object;
      uid: number;
      socketPath: string;
      home: string;
      agentRoot: string;
      // The member's runtime bin folder (memberRuntimeBinDir), for their
      // apps' PATH.
      runtimeBinDir: string;
    };

export interface AppSupervisorRouterDeps {
  office: AppSupervisor;
  // The uid that runs an office app (the port check, app-port-owner.ts).
  officeAppUid: () => number | null;
  // The owner of each named app that exists (one registry read).
  owners: (appNames: readonly string[]) => Map<string, string | null>;
  // False while no member has an OS user: every call goes to the office's
  // supervisor without a registry read.
  anyIsolated: () => boolean;
  target: (userId: string) => AppOwnerTarget;
  memberName: (userId: string) => string;
  // Why the app may not run now (app-may-run.ts), or null. Every start, restart,
  // install and reinstall asks it.
  startRefusal: (appName: string) => Error | null;
  // The member's host, for calls that do not block (hostFor).
  agentHost?: (userId: string) => AgentHost;
  // The sandbox of a member's app (app-isolation-host.ts officeIsolation): the
  // app as the registry has it, why it may not run in one now, and the system
  // programs. Absent: every sandboxed app of a member is refused.
  isolation?: {
    record(appName: string): AppRecord | null;
    refusal(app: AppRecord): string | null;
    program(name: SandboxProgram): string | null;
  };
  // Tests: build the member's host and supervisor.
  memberSupervisor?: (
    userId: string,
    target: Extract<AppOwnerTarget, { kind: "member" }>,
  ) => { host: MemberAppHost; supervisor: AppSupervisor };
  // Tests: the transport of the member's host, with production's host and
  // supervisor around it.
  memberHostCall?: (
    userId: string,
    target: Extract<AppOwnerTarget, { kind: "member" }>,
  ) => SyncCall;
  log?: (line: string) => void;
}

export interface AppSupervisorRouter extends AppSupervisor {
  // The app's files and its unit, with no start. `atBoot`: whether the unit is
  // enabled, so a reboot of the server starts the app. Default: unless a person
  // stopped or archived it.
  installStopped(app: AppRecord, atBoot?: boolean): void;
  // Enables the app's unit on its own host when it is not enabled. Throws when
  // that cannot be read or done.
  ensureEnabled(app: AppRecord): void;
  // Disables the app's unit on its own host when it is enabled: a reboot of the
  // server does not start the app. Throws when that cannot be read or done.
  ensureDisabled(app: AppRecord): void;
  // The uid whose listening socket the relay accepts for the app, or null
  // when there is none to accept (the relay refuses).
  appUid(appName: string): number | null;
  // isolationActive with no call that blocks, for an app that runs as its
  // owner's own OS user (member-app-proof.ts). null: an office app.
  proveIsolation(appName: string): Promise<boolean> | null;
  // The OS user that runs the apps of `userId`, for the folder check of a
  // sandboxed app; null for the office's. Throws member_os_user when it is not
  // ready.
  ownerPlace(userId: string | null): OwnerPlace | null;
  // Drop the member's supervisor (enable, disable, a host change).
  forget(userId: string): void;
  // False when the apps of `userId` cannot be reached now: their own OS
  // user's runner is not ready.
  ownerReady(userId: string | null): boolean;
  // The OS user of `userId` was never set up on this machine: no app of theirs
  // ever ran here. ownerReady is false for them too.
  ownerNeverOn(userId: string | null): boolean;
  // Can the host of `userId`'s apps run apps: true for the office, the
  // member's held user manager answer for a member. Throws member_os_user
  // when their host is not ready.
  canRun(userId: string | null): boolean;
  // Why `userId` cannot get a new app now (register asks it before any
  // write), or null.
  ownerAppsRefusal(userId: string | null): {
    code: "member_os_user" | "apps_not_supported";
    message: string;
  } | null;
  // The secrets file of a member's app, through their host; null for an
  // office app (app-secrets.ts writes it). Throws member_os_user when their
  // host is not ready.
  secretsFile(app: AppRecord): AppSecretsFile | null;
  // The data folder of a member's app (app-registry.ts MemberAppData), as
  // the member. Throw member_os_user when their host is not ready.
  makeDataDir(userId: string, path: string): void;
  // The app's data folder exists on the host that runs it (a move carries
  // only files, not an empty folder).
  ensureDataDir(app: AppRecord): void;
  retireDataDir(userId: string, root: string, name: string, at: number): void;
}

export interface OwnerPlace {
  uid: number;
  home: string;
  agentRoot: string;
  // MemberAppHost.realPaths.
  realPaths(paths: readonly string[]): (string | null)[];
}

const RETIRE_TRIES = 100;

const STOPPED_RUNTIME: AppRuntime = { state: "stopped", restartCount: 0 };

type Route =
  | { kind: "office"; supervisor: AppSupervisor }
  | {
      kind: "member";
      userId: string;
      host: MemberAppHost;
      supervisor: AppSupervisor;
    };

function defaultMemberSupervisor(
  userId: string,
  target: Extract<AppOwnerTarget, { kind: "member" }>,
  memberName: string,
  isolation: AppSupervisorRouterDeps["isolation"],
  call: SyncCall | undefined,
): { host: MemberAppHost; supervisor: AppSupervisor } {
  const host = createMemberAppHost({
    userId,
    memberName,
    uid: target.uid,
    socketPath: target.socketPath,
    home: target.home,
    agentRoot: target.agentRoot,
    ...(call ? { call } : {}),
  });
  // Asked once, at the first sandboxed unit: a supervisor lives as long as the
  // connection to the member's runner.
  let folders: { home: string; stateRoot: string } | null = null;
  const real = () => {
    if (folders) return folders;
    const asked = [target.home, target.agentRoot];
    const [home, stateRoot] = host.realPaths(asked);
    return (folders = {
      home: home ?? target.home,
      stateRoot: stateRoot ?? target.agentRoot,
    });
  };
  const supervisor = createAppSupervisor({
    host,
    secretsDir: host.secretsDir,
    runtimeBinDir: target.runtimeBinDir,
    noBlock: true,
    ownsSecretsFile: true,
    isolation: {
      record: (name) => isolation?.record(name) ?? null,
      refusal: (app) =>
        isolation ? isolation.refusal(app) : "this server has no sandbox",
      program: (name) => isolation?.program(name) ?? null,
      place: {
        runner: memberSandboxRunner(target.runtimeBinDir),
        get home() {
          return real().home;
        },
        get stateRoot() {
          return real().stateRoot;
        },
        realPath: (path) => host.realPaths([path])[0],
      },
    },
  });
  return { host, supervisor };
}

export function createAppSupervisorRouter(
  deps: AppSupervisorRouterDeps,
): AppSupervisorRouter {
  const log = deps.log ?? ((line: string) => console.error(line));
  const members = new Map<
    string,
    { key: object; host: MemberAppHost; supervisor: AppSupervisor }
  >();

  const notReady = (userId: string) =>
    new AppSupervisorError(
      "member_os_user",
      `${deps.memberName(userId)}'s own OS user is not ready`,
    );
  const unsupported = (userId: string) =>
    new AppSupervisorError(
      "apps_not_supported",
      `${deps.memberName(userId)}'s own OS user has no systemd user manager, so their agents cannot run apps`,
    );

  function routeOwner(userId: string | null | undefined): Route {
    if (!userId) return { kind: "office", supervisor: deps.office };
    const target = deps.target(userId);
    if (target.kind === "office") {
      members.delete(userId);
      return { kind: "office", supervisor: deps.office };
    }
    if (target.kind !== "member") {
      members.delete(userId);
      throw notReady(userId);
    }
    let entry = members.get(userId);
    if (!entry || entry.key !== target.key) {
      const made = deps.memberSupervisor
        ? deps.memberSupervisor(userId, target)
        : defaultMemberSupervisor(
            userId,
            target,
            deps.memberName(userId),
            deps.isolation,
            deps.memberHostCall?.(userId, target),
          );
      entry = { key: target.key, ...made };
      members.set(userId, entry);
    }
    return {
      kind: "member",
      userId,
      host: entry.host,
      supervisor: entry.supervisor,
    };
  }

  const neverOn = (userId: string | null | undefined): boolean =>
    !!userId && deps.anyIsolated() && deps.target(userId).kind === "never_on";
  const appNeverOn = (appName: string): boolean =>
    deps.anyIsolated() && neverOn(deps.owners([appName]).get(appName));

  const routeName = (appName: string): Route =>
    deps.anyIsolated()
      ? routeOwner(deps.owners([appName]).get(appName))
      : { kind: "office", supervisor: deps.office };

  // The supervisor for a call that runs or changes the app: a member host
  // with no user manager refuses it (its held answer is enough here).
  function supervisorFor(route: Route): AppSupervisor {
    if (route.kind === "member" && !route.host.userManager(false))
      throw unsupported(route.userId);
    return route.supervisor;
  }
  const byName = (appName: string) => supervisorFor(routeName(appName));

  // On the app's own host: the enable of the router leaves out a member's app.
  function installStopped(
    app: AppRecord,
    atBoot = app.shouldRun !== false && app.archived !== true,
  ): void {
    const supervisor = supervisorFor(routeOwner(app.userId));
    supervisor.regenerate(app);
    if (atBoot) supervisor.enable?.(app.name);
    else disableUnit(supervisor, app.name);
  }
  // As a stop, nothing to do for an owner whose OS user was never set up here.
  function ensureDisabled(app: AppRecord): void {
    if (neverOn(app.userId)) return;
    disableUnit(supervisorFor(routeOwner(app.userId)), app.name);
  }
  // The read comes first: each disable reloads systemd.
  function disableUnit(supervisor: AppSupervisor, appName: string): void {
    if (!supervisor.enabledApps || !supervisor.disable) return;
    if (supervisor.enabledApps([appName]).length > 0)
      supervisor.disable(appName);
  }
  // As installStopped. The read comes first: each enable reloads systemd.
  function ensureEnabled(app: AppRecord): void {
    const supervisor = supervisorFor(routeOwner(app.userId));
    if (!supervisor.enabledApps || !supervisor.enable) return;
    if (supervisor.enabledApps([app.name]).length === 0)
      supervisor.enable(app.name);
  }
  // An app that may not run is installed stopped, and the refusal is thrown.
  function installAs(verb: "install" | "reinstall", app: AppRecord): void {
    const refusal = deps.startRefusal(app.name);
    if (!refusal) return supervisorFor(routeOwner(app.userId))[verb](app);
    installStopped(app);
    throw refusal;
  }
  function startAs(
    verb: "start" | "restart",
    appName: string,
    options?: AppJobOptions,
  ): void {
    const refusal = deps.startRefusal(appName);
    if (refusal) throw refusal;
    byName(appName)[verb](appName, options);
  }

  // An app the office's own supervisor runs: no owner, or an owner with no
  // OS user of their own.
  const officeApp = (appName: string): boolean => {
    if (!deps.anyIsolated()) return true;
    const owner = deps.owners([appName]).get(appName);
    return !owner || deps.target(owner).kind === "office";
  };
  // The lock's enabled bit (lockdown.ts disableAppsForLock), only where the
  // office's supervisor has it. A lock never disables an isolated member's
  // units: every locked boot stops her apps through her runner
  // (locked-member-apps.ts), and a unit left disabled by an enable that
  // fails at the unlock would never start again. So her apps are never
  // listed as enabled, and enable and disable do nothing for them
  // (ensureEnabled and ensureDisabled reach them).
  const office = deps.office;
  const enabledBit =
    office.enabledApps && office.enable && office.disable
      ? {
          enabledApps: (appNames: readonly string[]) =>
            office.enabledApps!(appNames.filter(officeApp)),
          enable: (appName: string) => {
            if (officeApp(appName)) office.enable!(appName);
          },
          disable: (appName: string) => {
            if (officeApp(appName)) office.disable!(appName);
          },
        }
      : {};

  return {
    ...enabledBit,
    unitName: (appName) => deps.office.unitName(appName),
    install: (app: AppRecord) => installAs("install", app),
    installStopped,
    ensureEnabled,
    ensureDisabled,
    provisionToken: (appName, raw) =>
      byName(appName).provisionToken(appName, raw),
    readToken: (appName) => byName(appName).readToken(appName),
    removeToken: (appName) => byName(appName).removeToken(appName),
    unitInjectsToken: (appName) => byName(appName).unitInjectsToken(appName),
    unitInjectsSecrets: (appName) =>
      byName(appName).unitInjectsSecrets(appName),
    unitPathHasRuntime: (appName) =>
      byName(appName).unitPathHasRuntime(appName),
    unitLimitsCurrent: (app) =>
      supervisorFor(routeOwner(app.userId)).unitLimitsCurrent(app),
    ensureLauncher: (app) =>
      supervisorFor(routeOwner(app.userId)).ensureLauncher(app),
    readUnitFile: (appName) => byName(appName).readUnitFile(appName),
    restoreUnitFile: (appName, contents, options) =>
      byName(appName).restoreUnitFile(appName, contents, options),
    // Each manager checks only its own apps' units.
    reloadUnits: (appNames) => {
      const owners = deps.anyIsolated()
        ? deps.owners(appNames)
        : new Map<string, string | null>();
      let reloaded = deps.office.reloadUnits(appNames.filter(officeApp));
      for (const [userId, entry] of members) {
        try {
          if (entry.host.userManager(false))
            reloaded =
              entry.supervisor.reloadUnits(
                appNames.filter((name) => owners.get(name) === userId),
              ) || reloaded;
        } catch {
          log(
            `[apps] the app units of ${deps.memberName(userId)} could not be reloaded`,
          );
        }
      }
      return reloaded;
    },
    regenerate: (app) => supervisorFor(routeOwner(app.userId)).regenerate(app),
    regenerateFiles: (app) =>
      supervisorFor(routeOwner(app.userId)).regenerateFiles(app),
    reinstall: (app) => installAs("reinstall", app),
    // A member's app: what a failed move left on the office's host goes
    // first (each step is idempotent), then the member's host. A member
    // host with no user manager, asked now and proved by their runtime
    // folder, runs nothing: its files go through the runner, so an enabled
    // unit cannot start the app when a manager comes up later. A manager
    // whose bus fails is not that proof: refused, nothing removed.
    teardown: (appName) => {
      if (appNeverOn(appName)) return deps.office.teardown(appName);
      const route = routeName(appName);
      if (route.kind === "office") return deps.office.teardown(appName);
      deps.office.teardown(appName);
      if (route.host.userManager(true))
        return route.supervisor.teardown(appName);
      if (!route.host.managerFolderAbsent())
        throw new AppSupervisorError(
          "supervisor_failed",
          `${deps.memberName(route.userId)}'s systemd user manager did not answer; try again`,
        );
      if (!route.supervisor.removeFiles)
        throw new AppSupervisorError(
          "supervisor_failed",
          "the app's files could not be removed",
        );
      route.supervisor.removeFiles(appName);
    },
    start: (appName) => startAs("start", appName),
    stop: (appName, options) => {
      if (!appNeverOn(appName)) byName(appName).stop(appName, options);
    },
    restart: (appName, options) => startAs("restart", appName, options),
    // Of the office's own apps: a member's runner has its own connect.
    answers: async () => (await deps.office.answers?.()) ?? true,
    states: (appNames) => {
      if (!deps.anyIsolated()) return deps.office.states(appNames);
      const owners = deps.owners(appNames);
      const groups = new Map<string, string[]>();
      const office: string[] = [];
      for (const name of appNames) {
        const owner = owners.get(name);
        if (!owner) {
          office.push(name);
          continue;
        }
        const list = groups.get(owner) ?? [];
        list.push(name);
        groups.set(owner, list);
      }
      const result = new Map<string, AppRuntime>();
      const put = (read: Map<string, AppRuntime>) => {
        for (const [name, runtime] of read) result.set(name, runtime);
      };
      for (const [owner, names] of groups) {
        if (neverOn(owner)) {
          for (const name of names) result.set(name, STOPPED_RUNTIME);
          continue;
        }
        let route: Route;
        try {
          route = routeOwner(owner);
        } catch {
          for (const name of names) result.set(name, UNKNOWN_RUNTIME);
          continue;
        }
        if (route.kind === "office") {
          office.push(...names);
          continue;
        }
        try {
          if (!route.host.userManager(false)) {
            const startError = unsupported(owner).message;
            for (const name of names)
              result.set(name, { ...UNKNOWN_RUNTIME, startError });
            continue;
          }
          put(route.supervisor.states(names));
        } catch {
          for (const name of names) result.set(name, UNKNOWN_RUNTIME);
        }
      }
      if (office.length > 0) put(deps.office.states(office));
      // The caller's order.
      return new Map(
        appNames.map((n) => [n, result.get(n) ?? UNKNOWN_RUNTIME]),
      );
    },
    provablyNotRunning: (appName) => {
      try {
        if (appNeverOn(appName)) return deps.office.provablyNotRunning(appName);
        const route = routeName(appName);
        if (route.kind === "office")
          return deps.office.provablyNotRunning(appName);
        if (!deps.office.provablyNotRunning(appName)) return false;
        if (!route.host.userManager(true))
          return route.host.managerFolderAbsent();
        return route.supervisor.provablyNotRunning(appName);
      } catch {
        return false;
      }
    },
    unitIsolationCurrent: (app) =>
      supervisorFor(routeOwner(app.userId)).unitIsolationCurrent(app),
    sandboxCommand: (app) => {
      const { supervisor } = routeOwner(app.userId);
      if (!supervisor.sandboxCommand)
        throw new AppSupervisorError(
          "supervisor_failed",
          "apps cannot run in a sandbox here",
        );
      return supervisor.sandboxCommand(app);
    },
    isolationActive: (appName) => {
      try {
        return byName(appName).isolationActive(appName);
      } catch {
        return false;
      }
    },
    logs: (appName, lines) => byName(appName).logs(appName, lines),
    appUid: (appName) => {
      try {
        const route = routeName(appName);
        return route.kind === "office" ? deps.officeAppUid() : route.host.uid;
      } catch {
        return null;
      }
    },
    proveIsolation: (appName) => {
      if (!deps.anyIsolated()) return null;
      const owner = deps.owners([appName]).get(appName);
      if (!owner) return null;
      const target = deps.target(owner);
      if (target.kind === "office") return null;
      if (target.kind !== "member" || !deps.agentHost)
        return Promise.resolve(false);
      const launcher = join(
        memberLauncherDir(target.agentRoot),
        `${appName}.sh`,
      );
      return proveMemberApp({
        host: deps.agentHost(owner),
        uid: target.uid,
        unit: deps.office.unitName(appName),
        readyFile: readyFilePath(launcher),
      });
    },
    ownerPlace: (userId) => {
      if (!userId || !deps.anyIsolated()) return null;
      const target = deps.target(userId);
      if (target.kind === "office") return null;
      const route = routeOwner(userId);
      if (target.kind !== "member" || route.kind === "office")
        throw notReady(userId);
      const { host } = route;
      return {
        uid: target.uid,
        home: target.home,
        agentRoot: target.agentRoot,
        realPaths: (paths) => host.realPaths(paths),
      };
    },
    forget: (userId) => {
      members.delete(userId);
    },
    canRun: (userId) => {
      const route = routeOwner(userId);
      return route.kind === "office" || route.host.userManager(false);
    },
    ownerAppsRefusal: (userId) => {
      if (!userId || !deps.anyIsolated()) return null;
      try {
        const route = routeOwner(userId);
        supervisorFor(route);
        return null;
      } catch (error) {
        if (
          error instanceof AppSupervisorError &&
          (error.code === "member_os_user" ||
            error.code === "apps_not_supported")
        )
          return { code: error.code, message: error.message };
        throw error;
      }
    },
    ownerReady: (userId) => {
      if (!userId || !deps.anyIsolated()) return true;
      const { kind } = deps.target(userId);
      return kind === "office" || kind === "member";
    },
    ownerNeverOn: neverOn,
    ensureDataDir: (app) => {
      const route = routeOwner(app.userId);
      if (route.kind === "office") mkdirSync(app.dataDir, { recursive: true });
      else route.host.mkdir(app.dataDir);
    },
    makeDataDir: (userId, path) => {
      const route = routeOwner(userId);
      if (route.kind === "office")
        throw new AppSupervisorError(
          "supervisor_failed",
          "the app's owner has no OS user of their own",
        );
      route.host.mkdir(path);
    },
    // archiveDataDir's rule (app-registry.ts) through the member's host: a
    // folder that is not there has nothing to set aside, and the name walks
    // until the rename finds a free one.
    retireDataDir: (userId, root, name, at) => {
      const route = routeOwner(userId);
      if (route.kind === "office")
        throw new AppSupervisorError(
          "supervisor_failed",
          "the app's owner has no OS user of their own",
        );
      const retired = join(root, ".retired");
      route.host.mkdir(retired);
      for (let n = 1; n <= RETIRE_TRIES; n++) {
        const to = join(
          retired,
          n === 1 ? `${name}-${at}` : `${name}-${at}-${n}`,
        );
        try {
          route.host.rename(join(root, name), to);
          return;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === "ENOENT") return;
          if (code !== "EEXIST") throw error;
        }
      }
      throw new AppSupervisorError(
        "supervisor_failed",
        `no free name to set the data of ${name} aside`,
      );
    },
    secretsFile: (app) => {
      if (!deps.anyIsolated()) return null;
      const route = routeOwner(app.userId);
      if (route.kind === "office") return null;
      const path = appSecretsPath(route.host.secretsDir, app.name);
      return {
        read: () => route.host.readFile(path),
        write: (text) => route.host.writeFile(path, text, 0o600),
      };
    },
  };
}
