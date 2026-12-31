// Model only: the supervisor of the apps, by the contract of server/app-supervisor.ts. One app has a unit, a process and a token file; the
// process has the kind of the unit that started it.
import { AppSupervisorError } from "../../../server/app-supervisor.ts";

type Unit = "none" | "plain" | "iso";
export const systemd = {
  unit: "none" as Unit,
  current: true, // the unit's command line is the one of this version
  process: "none" as Unit,
  token: null as string | null,
  failingStops: 0, // the next stops that systemd refuses
};
const refused = () => {
  throw new AppSupervisorError("supervisor_failed", "systemd said no");
};
const kindOf = (app: { isolated?: unknown }): Unit =>
  app.isolated !== undefined && app.isolated !== false ? "iso" : "plain";
const run = () => {
  if (systemd.unit === "none") refused();
  systemd.process = systemd.unit;
};
// A change of what systemd runs, for the ghosts of a model.
export const watcher = { ran: () => {}, ended: () => {} };
export const modelSupervisor = {
  unitName: (name: string) => name,
  install: (app: any) => {
    systemd.unit = kindOf(app);
    systemd.current = true;
    run();
    watcher.ran();
  },
  reinstall: (app: any) => {
    const ran = systemd.process !== "none";
    systemd.unit = kindOf(app);
    systemd.current = true;
    if (ran) run();
  },
  regenerate: (app: any) => {
    systemd.unit = kindOf(app);
    systemd.current = true;
  },
  regenerateFiles: (app: any) => {
    systemd.unit = kindOf(app);
  },
  teardown: (_name: string) => {
    if (systemd.failingStops > 0) {
      systemd.failingStops = systemd.failingStops - 1;
      refused();
    }
    systemd.unit = "none";
    systemd.process = "none";
    systemd.token = null;
    watcher.ended();
  },
  start: (_name: string) => {
    if (systemd.process === "none") {
      run();
      watcher.ran();
    }
  },
  stop: (_name: string) => {
    if (systemd.failingStops > 0) {
      systemd.failingStops = systemd.failingStops - 1;
      refused();
    }
    systemd.process = "none";
    watcher.ended();
  },
  restart: (_name: string) => {
    run();
    watcher.ran();
  },
  states: (names: readonly string[]) =>
    new Map(
      names.map((name) => [
        name,
        {
          state:
            systemd.process !== "none"
              ? "running"
              : systemd.unit === "none"
                ? "unknown"
                : "stopped",
          restartCount: 0,
        },
      ]),
    ),
  provablyNotRunning: (_name: string) => systemd.process === "none",
  unitIsolationCurrent: (app: any) =>
    systemd.unit === "none" ||
    (systemd.unit === kindOf(app) &&
      (systemd.current || systemd.unit === "plain")),
  isolationActive: (_name: string) => systemd.process === "iso",
  proveIsolation: (_name: string) => null,
  provisionToken: (_name: string, raw: string) => {
    systemd.token = raw;
  },
  readToken: (_name: string) => systemd.token,
  removeToken: (_name: string) => {
    systemd.token = null;
  },
  unitInjectsToken: (_name: string) => systemd.unit === "plain",
  unitInjectsSecrets: (_name: string) => true,
  unitPathHasRuntime: (_name: string) => true,
  unitLimitsCurrent: (_app: any) => true,
  ensureLauncher: (_app: any) => "ok",
  readUnitFile: (_name: string) =>
    systemd.unit === "none" ? null : systemd.unit,
  restoreUnitFile: (_name: string, _text: string) => {},
  reloadUnits: (_names: readonly string[]) => true,
  logs: () => [],
  ownerReady: (_userId: string | null) => true,
  ownerAppsRefusal: (_userId: string | null) => null,
  forget: (_userId: string) => {},
};
