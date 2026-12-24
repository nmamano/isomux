// What app-isolation.ts asks of this server, answered for real: the programs,
// the folders of the office, and the live probe. The office sets it at boot
// (setIsolationHost); before that, and in a process that never does, every
// isolated app is refused.

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentHost } from "./agent-host.ts";
import { isolationPrecheck, type IsolationHost } from "./app-isolation.ts";
import type { OwnerPlace } from "./app-supervisor-router.ts";
import { appRegistry } from "./app-registry.ts";
import type { SandboxProgram } from "./app-sandbox/spec.ts";
import { STATE_ROOT } from "./config.ts";
import { resolveCwd } from "./cwd-utils.ts";
import { runWithManager, type ManagerAnswer } from "./member-app-proof.ts";
import { hasMemberOsUser, memberOsUserState } from "./member-os-users.ts";
import { errMessage } from "../shared/errors.ts";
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
function probeArgv(command: readonly string[]): string[] {
  const unit = `isomux-app-sandbox.${randomBytes(6).toString("hex")}`;
  return [
    ...["systemd-run", "--user", "--quiet", "--wait", "--pipe", "--collect"],
    `--unit=${unit}`,
    ...[
      "WorkingDirectory=/",
      "KillMode=mixed",
      "MemoryMax=512M",
      "MemorySwapMax=0",
      "TasksMax=512",
      "RuntimeMaxSec=40",
    ].flatMap((line) => ["-p", line]),
    // The spec is the last argument.
    ...[...command.slice(0, -1), "--probe", command.at(-1)!],
  ];
}

function runInOffice(argv: string[]): Promise<ManagerAnswer | null> {
  const child = spawn(argv[0], argv.slice(1), {
    stdio: ["ignore", "pipe", "pipe"],
    timeout: PROBE_LIMIT_MS,
  });
  return new Promise((done, fail) => {
    const said = { stdout: "", stderr: "" };
    child.stdout.on("data", (data: Buffer) => (said.stdout += data.toString()));
    child.stderr.on("data", (data: Buffer) => (said.stderr += data.toString()));
    child.on("error", fail);
    child.on("close", (code) => done({ code, ...said }));
  });
}

async function runProbe(
  command: readonly string[],
  member: { host: AgentHost; uid: number } | null,
): Promise<string | null> {
  const argv = probeArgv(command);
  const answer = member
    ? await runWithManager(member.host, member.uid, argv, PROBE_LIMIT_MS)
    : await runInOffice(argv);
  if (answer?.code === 0) return null;
  const lastLine = (text: string) => text.trim().split("\n").at(-1);
  return (
    lastLine(answer?.stdout ?? "") ||
    lastLine(answer?.stderr ?? "") ||
    "the test of the sandbox did not run"
  );
}

// Resolves paths as one OS user. null: that user's host cannot answer now.
export interface PathHost {
  realPaths(paths: readonly string[]): (string | null)[] | null;
}

export interface FolderPaths {
  // On the app's own host: the app, and the agents and apps of each member who
  // runs as the same OS user.
  own: readonly string[];
  // On the office's host.
  office: readonly string[];
}

// One call for each of the two hosts. A path of any other member, and one
// that did not resolve, answers null, so it is judged by its name. No other
// member's runner is asked: it could hang, and the check blocks the office.
export function folderResolver(
  paths: FolderPaths,
  hosts: { own: PathHost; office: PathHost },
): (path: string) => string | null {
  const real = new Map<string, string | null>();
  for (const side of ["own", "office"] as const) {
    const asked = paths[side];
    const answers = asked.length > 0 ? hosts[side].realPaths(asked) : [];
    asked.forEach((path, i) =>
      // The first answer stands where both hosts were asked for one path.
      real.set(path, real.get(path) ?? answers?.[i] ?? null),
    );
  }
  return (path) => real.get(path) ?? null;
}

const OFFICE_PATHS: PathHost = { realPaths: (paths) => paths.map(realPath) };

const osUserName = (userId: string | null): string | null => {
  const state = memberOsUserState(userId);
  return state.kind === "isolated" ? state.osUser.name : null;
};

// The folders of the app's own host, and the office's, with their real paths.
function foldersFor(
  app: AppRecord,
  agents: readonly { cwd: string; userId: string | null }[],
  ownerPlace: (userId: string | null) => OwnerPlace | null,
): ReturnType<IsolationHost["office"]> {
  const apps = appRegistry.list().filter((other) => other.name !== app.name);
  let place: OwnerPlace | null = null;
  let notReady: string | undefined;
  try {
    place = ownerPlace(app.userId);
  } catch (error) {
    notReady = errMessage(error);
  }
  const home = place?.home ?? homedir();
  const stateRoot = place?.agentRoot ?? STATE_ROOT;
  const owner = place && osUserName(app.userId);
  // Members can share an OS user, so it is the user and not the member that
  // decides which host has a folder.
  const sideOf = (userId: string | null): "own" | "office" | null => {
    if (place && osUserName(userId) === owner) return "own";
    return hasMemberOsUser(userId) ? null : "office";
  };
  const paths = { own: [] as string[], office: [] as string[] };
  const add = (side: "own" | "office" | null, ...more: string[]) => {
    if (side) paths[side].push(...more);
  };
  add(place ? "own" : "office", home, stateRoot, app.cwd, app.dataDir);
  const agentFolders = agents.map(({ cwd, userId }) => {
    const side = sideOf(userId);
    const folder =
      side === "own" && /^~(\/|$)/.test(cwd)
        ? join(home, cwd.slice(1))
        : resolveCwd(cwd);
    add(side, folder);
    return folder;
  });
  for (const other of apps) add(sideOf(other.userId), other.cwd, other.dataDir);
  let resolve: (path: string) => string | null = () => null;
  if (!notReady)
    try {
      resolve = folderResolver(paths, {
        own: { realPaths: (asked) => place!.realPaths(asked) },
        office: OFFICE_PATHS,
      });
    } catch (error) {
      notReady = errMessage(error);
    }
  return {
    home: resolve(home) ?? home,
    stateRoot: resolve(stateRoot) ?? stateRoot,
    ...(place ? { ownOsUser: true as const } : {}),
    agentFolders: [...new Set(agentFolders)],
    apps,
    realPath: resolve,
    ...(notReady === undefined ? {} : { notReady }),
  };
}

export function createIsolationHost(deps: {
  platform: NodeJS.Platform;
  agents: () => { cwd: string; userId: string | null }[];
  // AppSupervisorRouter.ownerPlace.
  ownerPlace: (userId: string | null) => OwnerPlace | null;
  // The member's host, for calls that do not block (hostFor).
  agentHost: (userId: string) => AgentHost;
  // The runner's command line for an app (AppSupervisor.sandboxCommand).
  sandboxCommand: (app: AppRecord) => readonly string[];
}): IsolationHost {
  return {
    platform: deps.platform,
    inContainer: process.env.ISOMUX_APP_SUPERVISOR === "container",
    program,
    bwrapVersion,
    office: (app) => foldersFor(app, deps.agents(), deps.ownerPlace),
    probe: (app) => {
      const place = deps.ownerPlace(app.userId);
      const member = place && {
        host: deps.agentHost(app.userId!),
        uid: place.uid,
      };
      return runProbe(deps.sandboxCommand(app), member);
    },
  };
}

let officeHost: IsolationHost | null = null;
export function setIsolationHost(host: IsolationHost): void {
  officeHost = host;
}

export const officeIsolationHost = (): IsolationHost | null => officeHost;

// AppSupervisorOptions.isolation of the office's own supervisor, and of the
// supervisors of members with their own OS user (app-supervisor-router.ts).
export const officeIsolation = {
  record: (name: string): AppRecord | null => appRegistry.get(name),
  refusal: (app: AppRecord): string | null =>
    officeHost
      ? isolationPrecheck(app, officeHost)
      : "the office has not started yet",
  program,
};
