// Container-only adapter. The private supervisor socket belongs to the
// container entrypoint, so restarting the office does not stop its apps.
// Environment descriptors retain the reconciliation interface used by the
// systemd adapter; these descriptors are metadata, not installed systemd units.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stableBunPath } from "./stable-bun-path.ts";
import { STATE_ROOT } from "./config.ts";
import { appHostDomain, appPublicUrl } from "./app-domain.ts";
import {
  AppSupervisorError,
  appHostEnvDirective,
  appUrlEnvDirective,
  computeAppPath,
  programAnswers,
  type AppRuntime,
  type AppSupervisor,
} from "./app-supervisor.ts";
import {
  APP_CALL_REFUSED,
  officeAppCallMs,
  officeAppCallTimedOut,
} from "./app-call-limit.ts";
import { isIsolated } from "./app-isolation.ts";
import type { AppRecord } from "../shared/types.ts";

const client = fileURLToPath(
  new URL("../deploy/container/supervisor.py", import.meta.url),
);

export function createContainerAppSupervisor(
  socketPath = join(STATE_ROOT, "container-runtime", "control.sock"),
  domain: () => string | null = appHostDomain,
  // The app as the registry has it: an isolated one is never started here.
  record: (appName: string) => AppRecord | null = () => null,
): AppSupervisor {
  function rpc<T>(op: string, args: Record<string, unknown> = {}): T {
    const timeout = officeAppCallMs(20_000);
    if (timeout === 0)
      throw new AppSupervisorError("supervisor_failed", APP_CALL_REFUSED);
    const reply = spawnSync("python3", [client, "client", socketPath], {
      input: JSON.stringify({ op, ...args }),
      encoding: "utf8",
      timeout,
      killSignal: "SIGKILL",
      maxBuffer: 2 * 1024 * 1024,
    });
    if (
      reply.error &&
      (reply.error as NodeJS.ErrnoException).code === "ETIMEDOUT"
    )
      officeAppCallTimedOut(timeout);
    // Never include stderr, command text, or token-bearing requests in errors.
    if (reply.error || reply.status !== 0)
      throw new AppSupervisorError(
        "supervisor_failed",
        "Container supervisor is unavailable",
      );
    let result: { ok: boolean; value?: T; error?: string; fatal?: boolean };
    try {
      result = JSON.parse(reply.stdout) as typeof result;
    } catch {
      throw new AppSupervisorError(
        "supervisor_failed",
        "Invalid supervisor response",
      );
    }
    // A fatal reply is fixed supervisor text; the container stops after it.
    if (!result.ok && result.fatal)
      throw new AppSupervisorError(
        "supervisor_failed",
        `Container supervisor stopped: ${result.error}`,
      );
    if (!result.ok)
      throw new AppSupervisorError(
        "supervisor_failed",
        result.error || "Container supervisor refused the operation",
      );
    return result.value as T;
  }
  // A container cannot nest the sandbox.
  function refuseIsolated(app: AppRecord | null): void {
    if (app && isIsolated(app))
      throw new AppSupervisorError(
        "supervisor_failed",
        "this app runs only in a sandbox, and an office in a container has none",
      );
  }
  function definition(app: AppRecord) {
    refuseIsolated(app);
    const url = appPublicUrl(app.hostLabel, domain());
    const env: Record<string, string> = {
      PORT: String(app.port),
      ISOMUX_APP_NAME: app.name,
      ISOMUX_APP_DATA_DIR: app.dataDir,
      PATH: computeAppPath(app.cwd, dirname(stableBunPath())),
    };
    const descriptor = ["# Container app environment descriptor", "[Service]"];
    if (url !== null) {
      env.ISOMUX_APP_URL = url;
      env.ISOMUX_APP_HOST = "127.0.0.1";
      env.__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS = new URL(url).hostname;
      descriptor.push(
        appUrlEnvDirective(url),
        appHostEnvDirective("127.0.0.1"),
      );
    }
    return {
      name: app.name,
      command: app.command,
      cwd: app.cwd,
      // Without it supervisor.py uses its own default. It has no CPU limit.
      ...(app.memoryMb !== undefined ? { memoryMb: app.memoryMb } : {}),
      env,
      descriptor: descriptor.join("\n") + "\n",
    };
  }
  return {
    unitName: (name) => `container-app-${name}`,
    install: (app) => rpc("install", { definition: definition(app) }),
    provisionToken: (name, token) => rpc("token.write", { name, token }),
    readToken: (name) => rpc("token.read", { name }),
    removeToken: (name) => rpc("token.remove", { name }),
    unitInjectsToken: (name) => rpc("exists", { name }),
    // The worker reads STATE_ROOT/secrets/apps/<app>.env at each launch, so
    // an app that exists reads its secrets file.
    unitInjectsSecrets: (name) => rpc("exists", { name }),
    // The worker's PATH is computed at each launch.
    unitPathHasRuntime: () => true,
    // supervisor.py reads the stated limit, or its own default, at each launch.
    unitLimitsCurrent: () => true,
    // No launcher file: the worker reads the app's definition (in
    // definitions.json, which the backup keeps) at each launch.
    ensureLauncher: () => "ok",
    readUnitFile: (name) => rpc("descriptor.read", { name }),
    // The supervisor holds the descriptor: there is nothing to reload.
    restoreUnitFile: (name, descriptor) =>
      rpc("descriptor.restore", { name, descriptor }),
    reloadUnits: () => {
      rpc("ping");
      return false;
    },
    regenerate: (app) => rpc("regenerate", { definition: definition(app) }),
    // The definition is all there is to write; reloadUnits does nothing here.
    regenerateFiles: (app) =>
      rpc("regenerate", { definition: definition(app) }),
    reinstall: (app) => rpc("reinstall", { definition: definition(app) }),
    teardown: (name) => rpc("delete", { name }),
    start: (name) => {
      refuseIsolated(record(name));
      rpc("start", { name });
    },
    stop: (name, { queue } = {}) =>
      rpc("stop", { name, ...(queue ? { queue } : {}) }),
    restart: (name, { queue } = {}) => {
      refuseIsolated(record(name));
      rpc("restart", { name, ...(queue ? { queue } : {}) });
    },
    answers: () =>
      programAnswers(
        ["python3", client, "client", socketPath],
        JSON.stringify({ op: "ping" }),
      ),
    states: (names) =>
      new Map(
        Object.entries(rpc<Record<string, AppRuntime>>("states", { names })),
      ),
    // The container supervisor launches every app process itself and reports
    // stopped or failed only when none is live; an app it has no record of
    // has no process either.
    provablyNotRunning: (name) => {
      try {
        const runtime = rpc<Record<string, AppRuntime>>("states", {
          names: [name],
        })[name];
        if (runtime?.state === "stopped" || runtime?.state === "failed") {
          return true;
        }
        return !rpc<boolean>("exists", { name });
      } catch {
        return false;
      }
    },
    // No sandbox in a container: an isolated app is refused before any write.
    unitIsolationCurrent: (app) => !isIsolated(app),
    isolationActive: () => false,
    logs: (name, lines) => rpc("logs", { name, lines }),
  };
}
