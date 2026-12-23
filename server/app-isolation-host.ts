// What app-isolation.ts asks of this server, answered for real: the programs,
// the folders of the office, and the live probe. The office sets it at boot
// (setIsolationHost); before that, and in a process that never does, every
// isolated app is refused.

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isolationPrecheck, type IsolationHost } from "./app-isolation.ts";
import { appRegistry } from "./app-registry.ts";
import type { SandboxProgram } from "./app-sandbox/spec.ts";
import { STATE_ROOT } from "./config.ts";
import { resolveCwd } from "./cwd-utils.ts";
import type { AppRecord } from "../shared/types.ts";

// System folders only, never PATH: these programs build the walls.
const PROGRAM_DIRS = ["/usr/bin", "/usr/sbin", "/bin", "/sbin"];
const PROBE_LIMIT_MS = 45_000;

function program(name: SandboxProgram): string | null {
  for (const dir of PROGRAM_DIRS) {
    const path = join(dir, name);
    if (existsSync(path)) return path;
  }
  return null;
}

function realPath(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

// Asked at each start and unit write, so one answer per installed file.
let version: { of: string; text: string | null } | null = null;
function bwrapVersion(): string | null {
  const path = program("bwrap");
  if (path === null) return null;
  const { mtimeMs, ino } = statSync(path);
  const of = `${path} ${ino} ${mtimeMs}`;
  if (version?.of !== of) {
    const said = spawnSync(path, ["--version"], {
      encoding: "utf8",
      timeout: 5000,
    });
    version = {
      of,
      text: /(\d+\.\d+\S*)/.exec(said.stdout ?? "")?.[1] ?? null,
    };
  }
  return version.text;
}

// The runner's own test, in a unit like the app's: what it prints is the
// refusal. The dot keeps the unit's name apart from every app's.
function runProbe(command: readonly string[]): Promise<string | null> {
  const [bun, runner, spec] = command;
  const unit = `isomux-app-sandbox.${randomBytes(6).toString("hex")}`;
  const child = spawn(
    "systemd-run",
    [
      ...["--user", "--quiet", "--wait", "--pipe", "--collect"],
      `--unit=${unit}`,
      ...[
        "WorkingDirectory=/",
        "KillMode=mixed",
        "MemoryMax=512M",
        "MemorySwapMax=0",
        "TasksMax=512",
        "RuntimeMaxSec=40",
      ].flatMap((line) => ["-p", line]),
      ...[bun, runner, "--probe", spec],
    ],
    { stdio: ["ignore", "pipe", "pipe"], timeout: PROBE_LIMIT_MS },
  );
  return new Promise((done, fail) => {
    let said = "";
    let trouble = "";
    child.stdout.on("data", (data: Buffer) => (said += data.toString()));
    child.stderr.on("data", (data: Buffer) => (trouble += data.toString()));
    child.on("error", fail);
    child.on("close", (code) => {
      if (code === 0) return done(null);
      done(
        said.trim().split("\n").at(-1) ||
          trouble.trim().split("\n").at(-1) ||
          "the test of the sandbox did not run",
      );
    });
  });
}

export function createIsolationHost(deps: {
  platform: NodeJS.Platform;
  ownerHasOsUser: (userId: string) => boolean;
  agentCwds: () => string[];
  // The runner's command line for an app (AppSupervisor.sandboxCommand).
  sandboxCommand: (app: AppRecord) => readonly string[];
}): IsolationHost {
  return {
    platform: deps.platform,
    inContainer: process.env.ISOMUX_APP_SUPERVISOR === "container",
    ownerHasOsUser: (userId) => userId !== null && deps.ownerHasOsUser(userId),
    program,
    bwrapVersion,
    realPath,
    office: (app) => ({
      home: realPath(homedir()) ?? homedir(),
      stateRoot: realPath(STATE_ROOT) ?? STATE_ROOT,
      agentFolders: [
        ...new Set(
          deps.agentCwds().map((cwd) => {
            const path = resolveCwd(cwd);
            return realPath(path) ?? path;
          }),
        ),
      ],
      apps: appRegistry.list().filter((other) => other.name !== app.name),
    }),
    probe: (app) => runProbe(deps.sandboxCommand(app)),
  };
}

let officeHost: IsolationHost | null = null;
export function setIsolationHost(host: IsolationHost): void {
  officeHost = host;
}

export const officeIsolationHost = (): IsolationHost | null => officeHost;

// AppSupervisorOptions.isolation of the office's own supervisor.
export const officeIsolation = {
  record: (name: string): AppRecord | null => appRegistry.get(name),
  refusal: (app: AppRecord): string | null =>
    officeHost
      ? isolationPrecheck(app, officeHost)
      : "the office has not started yet",
  program,
};
