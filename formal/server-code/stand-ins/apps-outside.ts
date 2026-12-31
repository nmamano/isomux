// Model only: what server/office-apps.ts imports and no model of the apps has: the widget, the lock, the members' own OS users, a moved office
// and the launcher files. The live test of the sandbox and the wait of the watch are the model's.
import { homedir } from "./os.ts";

export const createWidgetMetadataCache = (): any => null;
export const setMemberAppMoveDeps = (_deps: unknown) => {};
export const onMemberConnected = (_run: (userId: string) => void) => () => {};
export const onMemberRunnerBack = (_run: (userId: string) => void) => () => {};
export const memberRunnerSocketPath = (): any => null;
export const readMovedIn = (_root: string): any => null;
export const officeLockedNow = () => false;
export const keepStoppingMemberApps = (_deps: unknown) => {};
export const lockedAppSupervisor = (_deps: unknown): any => null;
export const restartAppsAfterLock = (..._args: unknown[]): string[] => [];
export const lockdownApps = (..._args: unknown[]): any => null;
export const moveLockApps = (..._args: unknown[]): any => null;
export const defaultAppSupervisor = (_platform: unknown): any => null;
export const reconcileAppLaunchers = (_deps: unknown): any => ({
  written: [],
  failed: [],
  toRestart: [],
});
export const restartFailedApps = (..._args: unknown[]): any => ({
  restarted: [],
  skipped: [],
  failed: [],
});
export const reconcileAppUrls = (_deps: unknown): any => ({
  converged: [],
  restarted: [],
  failed: [],
});

export const sandboxTest = { probe: async (): Promise<string | null> => null };
const host: any = {
  platform: "linux",
  inContainer: false,
  program: (name: string) => `/usr/bin/${name}`,
  bwrapVersion: () => "0.9.0",
  office: () => ({
    home: homedir(),
    stateRoot: "/office-state",
    agentFolders: [],
    apps: [],
    realPath: (path: string) => path,
  }),
  probe: () => sandboxTest.probe(),
};
export const officeIsolationHost = () => host;

export const sleeper = { wakes: [] as (() => void)[] };
export const sleep = (_ms: number) =>
  new Promise<void>((wake) => {
    sleeper.wakes = [...sleeper.wakes, wake];
  });
