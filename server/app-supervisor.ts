// The app supervisor - the ONE place isomux touches systemd. Unit generation,
// start/stop/enable, state reads, and journald logs for the apps the registry
// holds. See internal-docs/agent-apps-design.md section 2.
//
// The registry (server/app-registry.ts) owns names, ports and persistence and
// runs nothing; this module runs things and persists nothing. The only state it
// keeps is a short-lived cache of what systemd last said.
//
// THE ISOLATION RAIL is what shapes this module. systemd is MACHINE-GLOBAL:
// there is one user manager per box, and a unit name is a global identifier
// shared by every process that speaks to it. So an office running against a
// throwaway state root - a test, an isolated instance - could stop, restart or
// delete the units of the REAL office running on the same box. Two mechanisms
// keep that from being possible rather than merely unlikely:
//
//   1. ONE SEAM. Every systemctl invocation, every journalctl invocation and
//      every unit-file write or removal goes through `SupervisorHost`. Nothing
//      else in the tree shells out to systemd. A test injects a fake host and
//      is then structurally incapable of reaching the machine, rather than
//      being trusted not to.
//   2. THE UNIT NAMESPACE FOLLOWS THE STATE ROOT. `isomux-app-<name>.service`
//      is the production namespace and belongs to the office on the default
//      state root. Any other state root gets its own prefix (see
//      unitPrefixFor). That is not a testing affordance bolted on: two offices
//      on one box with different ISOMUX_HOMEs hold two different apps.json,
//      and sharing a unit namespace between them means one office's delete
//      stops the other office's app. The isolated-instance demo can therefore
//      boot the REAL server and still be unable to name a production unit.
//
// WHY THE COMMAND NEVER APPEARS IN ExecStart. An app's start command is stored
// verbatim as a free-form shell string ("bun run dev", "npm start && tail -f
// x"), because that is what an agent types. systemd does its OWN unquoting of
// ExecStart - C-style escapes, quote removal, and `%` specifier expansion - so
// interpolating that string would mean escaping it correctly through systemd's
// parser, and any mistake silently mangles the command instead of failing. So
// isomux writes the command, byte for byte, into a launcher script it owns, and
// ExecStart names only that script. There is no escaping to get wrong.
//
// The launcher lives beside the registry state, NOT in the app's own data
// directory: the app can write to its data directory, and a program that can
// rewrite its own launcher is a program that can change what isomux starts as
// it on the next boot. The app's token environment file sits beside it for the
// same reason (server/app-tokens.ts owns the token itself).
//
// THREE GENERATED FILES PER APP, and they are regenerated on different
// schedules, which is the detail to hold onto:
//   - the launcher and the unit are rewritten whenever the record changes,
//     because they are derived from it. A backup leaves the launcher out, so
//     boot also writes a missing or stale launcher again (ensureLauncher,
//     app-launcher-reconcile.ts), and so do Start and Restart. The unit is
//     not compared byte for byte: a missing unit is written by the token
//     pass, and each of its lines that can go stale (token, secrets, PATH,
//     URL) has its own boot check, which also decides whether to restart;
//   - the token file is written ONCE, at registration, and never regenerated,
//     because isomux keeps only the token's hash and could not reproduce its
//     contents. That is exactly why an update preserves an app's token instead
//     of rotating it on every edit.
// The unit also names a fourth file, the app's vault secrets in
// STATE_ROOT/secrets/apps/, which server/app-secrets.ts writes and this module
// never touches.

import { spawn, spawnSync } from "child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from "fs";
import { homedir } from "os";
import { dirname, join } from "path";
import { stableBunPath } from "./stable-bun-path.ts";
import { STATE_ROOT } from "./config.ts";
import { unitNameFor, unitPrefixFor } from "./office-units.ts";
import { AGENT_ROOT, AGENT_ROOT_IS_DEFAULT } from "./split/roots.ts";
import { atomicWriteFileSync } from "./persistence.ts";
import { appHostDomain, appPublicUrl } from "./app-domain.ts";
import { defaultMemoryMb, serverResources } from "./app-resources.ts";
import { appSecretsDir, appSecretsPath } from "./app-secrets.ts";
import { timeZoneForUserId } from "./env-loader.ts";
import { validTimeZone } from "../shared/time-zone.ts";
import type { AppMemoryLimitHit, AppRecord } from "../shared/types.ts";
import {
  APP_CALL_REFUSED,
  officeAppCallMs,
  officeAppCallTimedOut,
} from "./app-call-limit.ts";
import { isIsolated } from "./app-isolation.ts";
import {
  readyFilePath,
  renderSpec,
  SANDBOX_PROGRAMS,
  SANDBOX_REFUSED_EXIT,
  type SandboxProgram,
  type SandboxSpec,
} from "./app-sandbox/spec.ts";
import type { AppErrorCode, AppState } from "../shared/contract-shapes.ts";

// When an app counts as slow at its memory limit. At the limit the kernel
// mostly swaps and reads files again and again, and kills nothing, so the sign
// is the time the app waited for memory. That time also grows a little with
// each large file read, and with a memory shortage of the whole server, hence
// ten seconds and not one.
const APP_MEMORY_STALL_US = 10_000_000;
// The counters live as long as the process, so they survive a raised limit:
// the peak must also be near the limit the app has now.
const APP_MEMORY_PEAK_SHARE = 0.95;
const MIB = 1024 * 1024;
const CGROUP_ROOT = "/sys/fs/cgroup";
// The launcher holds agent-authored code, so it is not world-readable.
const APP_LAUNCHER_MODE = 0o600;
// The environment file holds the app's token in plaintext (see the token
// section below), so it gets the same treatment.
const APP_TOKEN_ENV_MODE = 0o600;
// Created for the directory that holds those two, when isomux creates it.
const APP_PRIVATE_DIR_MODE = 0o700;
// The variable an app reads its own isomux token out of.
const APP_TOKEN_ENV_VAR = "ISOMUX_APP_TOKEN";
// The variable an app reads its own public address out of. Injected ONLY when
// the office has one, so `if (process.env.ISOMUX_APP_URL)` is a truthful test
// of "am I reachable at a hostname" - an empty value would answer that
// question wrongly on every dev box.
const APP_URL_ENV_VAR = "ISOMUX_APP_URL";
const APP_HOST_ENV_VAR = "ISOMUX_APP_HOST";
const APP_LOOPBACK_HOST = "127.0.0.1";
const VITE_ALLOWED_HOST_ENV_VAR = "__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS";
// Only AUTOMATIC restarts wait; an explicit restart through the API does not.
const APP_RESTART_SEC = 2;
const APP_STOP_TIMEOUT_SEC = 10;
// How long the old process of a queued restart may still end.
const COMES_BACK_MS = (APP_STOP_TIMEOUT_SEC + 5) * 1000;

// When to stop trying. An app whose command is simply broken must come to REST
// in `failed`, where its state says so and the restart verb can pick it back
// up - not spin forever burning CPU and filling the journal.
//
// These are set explicitly rather than left to systemd's defaults, and that is
// a correction rather than a preference: the defaults (5 starts per 10 seconds)
// are borderline against RestartSec=2, so a permanently broken app was measured
// still looping past 15 restarts instead of giving up. Five attempts in a
// minute is unambiguous, while a healthy app that crashes once in a while never
// approaches it.
//
// After a boot of the machine the office starts a failed app again a few times
// (app-boot-retry.ts): the network may not have worked yet.
const APP_START_LIMIT_INTERVAL_SEC = 60;
const APP_START_LIMIT_BURST = 5;

// How long a systemd state read stays good. Reads are per-request and the Apps
// tab will poll, so the alternative is a subprocess per app per render. Short
// enough that a state change is visible on the next refresh, long enough that a
// burst of reads costs one `systemctl show`.
const APP_STATE_CACHE_MS = 1500;

export const APP_LOG_LINES_DEFAULT = 100;
export const APP_LOG_LINES_MAX = 1000;

// systemd user units inherit a minimal environment, so PATH is built rather
// than borrowed. This is the tail of it - the bit every Linux box has.
const SYSTEM_PATH = "/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin";

// A supervisor failure carries the same wire vocabulary as a registry failure,
// so the route handler maps one exhaustive table of codes to statuses. Distinct
// CLASS, though, not a subclass of AppRegistryError: "the registry refused" and
// "the machine refused" are different diagnoses and the handler treats them so.
export class AppSupervisorError extends Error {
  constructor(
    public readonly code: AppErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AppSupervisorError";
  }
}

const RUN_REFUSALS: ReadonlySet<AppErrorCode> = new Set<AppErrorCode>([
  "owner_gone",
  "owner_pack_no_apps",
  "folder_not_allowed",
]);

// `error` says that the app may not run (appRunRefusal in app-may-run.ts). From
// an install or a reinstall: its files are written, and it stays stopped.
export function isRunRefusal(error: unknown): boolean {
  return error instanceof AppSupervisorError && RUN_REFUSALS.has(error.code);
}

const failed = (what: string, detail: string): AppSupervisorError =>
  new AppSupervisorError(
    "supervisor_failed",
    `${what}: ${detail.trim() || "no error output"}`,
  );

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

// Everything that touches the machine. See the isolation rail in the header:
// this interface is the whole surface, so a fake here is a complete fake.
export interface SupervisorHost {
  // Where systemd reads user units from. Production: ~/.config/systemd/user.
  unitDir: string;
  // Where isomux keeps the generated launcher scripts.
  launcherDir: string;
  // `mode` is honoured where the host has a filesystem; the launcher and the
  // token environment file ask for 0600 because they hold agent-authored code
  // and a live credential.
  writeFile(path: string, contents: string, mode?: number): void;
  // Read a file isomux generated, or null when it is not there. Exists for ONE
  // caller: reading an app's token environment file back, which is how boot
  // reconciliation checks a stored hash against the plaintext the app is
  // actually being given. A missing file is null rather than a throw - an app
  // registered before tokens existed simply has none.
  readFile(path: string): string | null;
  // Idempotent: removing a path that is not there is a success, because
  // teardown must be able to finish a delete that already half-happened.
  removeFile(path: string): void;
  run(argv: string[]): RunResult;
  // Is `path` there, as the user the apps run as? For the app's PATH
  // (computeAppPath). Absent: existsSync, as the office user.
  exists?(path: string): boolean;
  // Does the user manager answer now? AppSupervisor.answers.
  answers?(): Promise<boolean>;
  // A file of the cgroup tree (an absolute path under /sys/fs/cgroup), or null
  // when it cannot be read. Read by the office for every app, a member's too:
  // the files are readable by all. Absent: no sign of a slow app.
  readCgroupFile?(path: string): string | null;
}

export function readCgroupFile(path: string): string | null {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return null;
  }
}

export function createSystemdHost(): SupervisorHost {
  const configHome =
    process.env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config");
  return {
    unitDir: join(configHome, "systemd", "user"),
    launcherDir: join(STATE_ROOT, "apps", "units"),
    writeFile(path, contents, mode) {
      // A private file asks for a private directory. The file mode is what
      // actually protects the contents; the directory mode keeps a listing of
      // which apps exist and where their secrets live from being world-
      // readable too. Only applies to a directory isomux CREATES - one that is
      // already there keeps whatever mode it has.
      mkdirSync(dirname(path), {
        recursive: true,
        ...(mode !== undefined ? { mode: APP_PRIVATE_DIR_MODE } : {}),
      });
      // The mode is applied to the temp file BEFORE it is published, so the
      // launcher is never briefly world-readable at the ambient umask.
      atomicWriteFileSync(path, contents, mode);
    },
    readFile(path) {
      try {
        return readFileSync(path, "utf-8");
      } catch {
        return null;
      }
    },
    removeFile(path) {
      rmSync(path, { force: true });
    },
    readCgroupFile,
    run(argv) {
      // NEVER through a shell: every argument here is a unit name or a flag,
      // and a shell would put an app name (agent-chosen) in front of a parser.
      const timeout = officeAppCallMs(SYSTEMCTL_LIMIT_MS);
      if (timeout === 0)
        return { code: 127, stdout: "", stderr: APP_CALL_REFUSED };
      const r = spawnSync(argv[0], argv.slice(1), {
        encoding: "utf-8",
        timeout,
        // A program that ignores SIGTERM would hold the server past the limit.
        killSignal: "SIGKILL",
      });
      if (r.error) {
        if ((r.error as NodeJS.ErrnoException).code === "ETIMEDOUT")
          officeAppCallTimedOut(timeout);
        // ENOENT (no systemctl at all) and a timeout land here. Reported as a
        // non-zero run rather than thrown, so one failure shape reaches callers.
        return { code: 127, stdout: "", stderr: r.error.message };
      }
      return {
        code: r.status ?? 1,
        stdout: r.stdout ?? "",
        stderr: r.stderr ?? "",
      };
    },
    answers: () =>
      programAnswers(["systemctl", "--user", "show", "--property=Version"]),
  };
}

// Does the program exit 0 within ANSWERS_LIMIT_MS? Holds nobody, and does not
// wait for the end of one that it killed.
export function programAnswers(argv: string[], input = ""): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(argv[0], argv.slice(1), {
      stdio: ["pipe", "ignore", "ignore"],
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve(false);
    }, ANSWERS_LIMIT_MS);
    const end = (answer: boolean) => {
      clearTimeout(timer);
      resolve(answer);
    };
    child.once("error", () => end(false));
    child.once("exit", (code) => end(code === 0));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

// The unit names live in office-units.ts, so the safety policy can use them.
export { unitNameFor, unitPrefixFor } from "./office-units.ts";

// Interpolating a value into a unit file, and systemd's rules are NOT uniform
// across directives - which is the sort of thing only a real systemd finds out.
//
// What every directive shares: `%` starts a specifier, so a literal one has to
// be doubled, and a newline ends the directive, so there is no way to express
// one and it is refused rather than silently truncating the unit.
//
// What they do NOT share is quoting. `Environment=` and `ExecStart=` are
// parsed with shell-like quoting, so a value with a space must be quoted.
// `WorkingDirectory=` is not: it takes the rest of the line as a literal path,
// and quoting it makes systemd read the leading `"` as part of the path and
// refuse the whole unit with "path is not absolute". Hence two helpers rather
// than one - the single-helper version passed its golden-file test and was
// rejected by systemd on the first real start.
function unitSafe(raw: string, what: string): string {
  // A newline ends the directive and a NUL truncates the value at the C-string
  // boundary. Neither has an escape that means what the caller wanted, so both
  // are refused rather than silently producing a different unit.
  if (/[\r\n\0]/.test(raw)) {
    throw new AppSupervisorError(
      "supervisor_failed",
      `${what} contains a line break or NUL, which cannot be expressed in a systemd unit file`,
    );
  }
  return raw.replace(/%/g, "%%");
}

// For a directive that is NOT quote-parsed: a bare path, spaces and all.
const unitPathValue = (raw: string, what: string): string =>
  unitSafe(raw, what);

// For a directive that IS quote-parsed (Environment, ExecStart): quoted, so a
// space cannot split the value, with the quote and backslash escaped.
function unitQuoted(raw: string, what: string): string {
  const escaped = unitSafe(raw, what)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"');
  return `"${escaped}"`;
}

// The PATH entries of a unit's last `Environment="PATH=..."` line (systemd
// takes the last), in the quoted form renderUnit writes (unitQuoted, undone
// in reverse), or [] when it has none.
function unitPathEntries(unit: string): string[] {
  const prefix = 'Environment="PATH=';
  let entries: string[] = [];
  for (const raw of unit.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith(prefix) || !line.endsWith('"')) continue;
    const value = line
      .slice(prefix.length, -1)
      .replace(/\\(.)/g, "$1")
      .replace(/%%/g, "%");
    entries = value.split(":");
  }
  return entries;
}

// PATH for the app's unit. systemd hands a user unit a minimal environment, so
// `bun run dev` - by far the likeliest command an agent registers - would not
// even resolve `bun` without this.
//
// Two sources, in the order a developer's shell would find them:
//   - every node_modules/.bin from the app's own directory upward, nearest
//     first, which is how `vite` or `next` resolve without a package-manager
//     wrapper (the trick portless landed on for the same problem); `exists`
//     looks as the user the app runs as (a member's home is private);
//   - the runtime's bin folder: for an office app, the directory of the Bun
//     path isomux was started by (stableBunPath), which is where `bun` lives
//     on a box that installed it the normal way (~/.bun/bin); for an isolated
//     member's app, their share runtime (memberRuntimeBinDir), because their
//     OS user cannot search the office user's home.
//
// Computed whenever the unit is written - at registration, and again on an
// update that changes the command or the working directory - and baked into the
// unit. So a node_modules that appears later is not picked up until something
// rewrites the unit. Recomputing on every start would need a unit rewrite per
// start; the trade is documented rather than chased.
export function computeAppPath(
  cwd: string,
  runtimeBinDir: string,
  exists: (path: string) => boolean = existsSync,
): string {
  const dirs: string[] = [];
  let dir = cwd;
  for (;;) {
    const bin = join(dir, "node_modules", ".bin");
    if (exists(bin)) dirs.push(bin);
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  if (runtimeBinDir) dirs.push(runtimeBinDir);
  return [...dirs, SYSTEM_PATH].join(":");
}

// The launcher script: isomux's own file, holding the agent's command verbatim.
// No `exec` in front of it - `exec a && b` would change what a compound command
// means, and the shell's own exit status is already the app's.
export function renderLauncher(app: AppRecord): string {
  return [
    "#!/bin/sh",
    `# Generated by Isomux for the app "${app.name}". Do not edit: this file is`,
    "# rewritten when the app is registered and removed when it is deleted.",
    "# Below is the start command exactly as it was registered.",
    "",
    app.command,
    "",
  ].join("\n");
}

// The app's token, as systemd's EnvironmentFile format: bare `KEY=value` lines,
// no quoting, no `export`. The value is base64url by construction (asserted at
// mint time), so it needs none of systemd's quoting rules - which is the point,
// since a value systemd unquoted differently from what isomux hashed would be a
// token that silently never works.
function renderTokenEnv(raw: string): string {
  return `${APP_TOKEN_ENV_VAR}=${raw}\n`;
}

// Read a token back out of that file. Tolerant of what a person might have done
// to it by hand (blank lines, other variables, a trailing newline or not) and
// strict about what it returns: the first well-formed token line, or null -
// never a partial or empty value dressed up as a token.
function parseTokenEnv(contents: string | null): string | null {
  if (!contents) return null;
  for (const line of contents.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith(`${APP_TOKEN_ENV_VAR}=`)) continue;
    const value = trimmed.slice(APP_TOKEN_ENV_VAR.length + 1);
    return value.length > 0 ? value : null;
  }
  return null;
}

// The one place the token directive's text lives, so the renderer and the check
// that an installed unit carries it cannot drift apart.
const tokenEnvDirective = (tokenEnvPath: string): string =>
  `EnvironmentFile=-${unitPathValue(tokenEnvPath, "the app's token file path")}`;

// The app's secrets file (task c7007f8b), by reference, optional like the
// token file. server/app-secrets.ts writes the file; the unit only names it.
const secretsEnvDirective = (secretsEnvPath: string): string =>
  `EnvironmentFile=-${unitPathValue(secretsEnvPath, "the app's secrets file path")}`;

// The one place the URL directive's text lives, for the same reason as the
// token's: the renderer writes it and boot reconciliation compares against it,
// and a second literal would let the two disagree about what "already correct"
// means.
export const appUrlEnvDirective = (url: string): string =>
  `Environment=${unitQuoted(`${APP_URL_ENV_VAR}=${url}`, "the app's public URL")}`;

export const appHostForUrl = (appUrl: string | null): string | null =>
  appUrl === null ? null : APP_LOOPBACK_HOST;

export const appHostEnvDirective = (host: string): string =>
  `Environment=${unitQuoted(`${APP_HOST_ENV_VAR}=${host}`, "the app's bind host")}`;

// What an INSTALLED unit says about one app environment assignment. Three
// answers, kept apart on purpose:
//   - no unit at all             -> { unit: false }
//   - a unit with no assignment  -> { unit: true, assignment: null }
//   - a unit that assigns it     -> { unit: true, assignment: "<the line>" }
//
// The third case returns the LINE, not a parsed value, and the caller compares
// it against the expected directive. That is what keeps "absent" and "present
// but empty" from collapsing into each other: an empty assignment is visible
// to the app, so it can never compare equal to "no assignment" and is rewritten
// like any other wrong value.
//
// LAST assignment wins, which is systemd's own rule for a variable set twice.
// The recognizer is deliberately broader than what this renderer emits - a
// hand-written unquoted or multi-assignment line still counts - because the
// safe direction here is to notice an assignment and rewrite the unit
// canonically, never to miss one and leave a wrong value live.
type InstalledAppEnvAssignment =
  { unit: false } | { unit: true; assignment: string | null };

function parseUnitEnvAssignment(
  contents: string | null,
  variable: string,
): InstalledAppEnvAssignment {
  if (contents === null) return { unit: false };
  let assignment: string | null = null;
  for (const line of contents.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("Environment=")) continue;
    const rest = trimmed.slice("Environment=".length);
    // A bare start, or one after whitespace or an opening quote: the three
    // places systemd can begin an assignment on this line.
    if (!new RegExp(`(^|[\\s"])${variable}=`).test(rest)) continue;
    assignment = trimmed;
  }
  return { unit: true, assignment };
}

export const parseUnitAppUrl = (
  contents: string | null,
): InstalledAppEnvAssignment =>
  parseUnitEnvAssignment(contents, APP_URL_ENV_VAR);

export const parseUnitAppHost = (
  contents: string | null,
): InstalledAppEnvAssignment =>
  parseUnitEnvAssignment(contents, APP_HOST_ENV_VAR);

interface UnitRenderOpts {
  launcherPath: string;
  path: string;
  unitName: string;
  // Where the app's token env file lives. Referenced by PATH, never by value:
  // a unit file is not private (0664 at the usual umask, measured) and
  // `systemctl show` prints every `Environment=` value straight back, while an
  // EnvironmentFile shows only as its path. So the secret stays in a 0600 file
  // isomux owns, and the unit says where to find it.
  tokenEnvPath: string;
  // Where the app's secrets file lives (STATE_ROOT/secrets/apps/<app>.env).
  // By path, for the token file's reason.
  secretsEnvPath: string;
  // The app's public address, or null when this office has no app hostnames.
  // Required rather than optional so no call site can forget it: an app whose
  // unit silently lost its URL would keep serving and stop knowing its own
  // address, which is invisible from the outside.
  appUrl: string | null;
  // The TZ the app's owner's agents get (timeZoneForUserId); absent or null:
  // no TZ line (task 2f7ee072).
  timeZone?: string | null;
  // Set for an isolated app: the unit starts the sandbox runner with this spec
  // (app-sandbox/spec.ts), in "/", with no EnvironmentFile and tighter limits.
  sandbox?: { bun: string; runner: readonly string[]; spec: SandboxSpec };
}

const memoryLimitMb = (app: AppRecord): number =>
  app.memoryMb ?? defaultMemoryMb(serverResources());

// The unit's limits. No stated CPU: no line, so no limit, but half of the
// server for an isolated app, which strangers may use. No stated memory: a
// limit that follows the server, so one runaway app cannot take it all.
function limitDirectives(app: AppRecord): string[] {
  const cpus =
    app.cpus ?? (isIsolated(app) ? serverResources().cpus / 2 : undefined);
  return [
    `MemoryMax=${memoryLimitMb(app)}M`,
    // A whole percent: 0.07 * 100 is 7.000000000000001, which systemd refuses.
    ...(cpus === undefined
      ? []
      : [`CPUQuota=${Math.max(1, Math.round(cpus * 100))}%`]),
  ];
}

// More limits of an isolated app: a flood from strangers must not take the
// server down. MemorySwapMax: an app at its memory limit ends, and does not
// swap, which would slow the server and the runner's checks. LimitCORE is 1 and
// not 0: with 0 the kernel still hands a crash to the core program, which runs
// as root outside the sandbox. A refusal of the runner does not restart.
const SANDBOX_DIRECTIVES = [
  "MemorySwapMax=0",
  "TasksMax=512",
  "CPUWeight=20",
  "OOMScoreAdjust=900",
  "LimitNOFILE=16384",
  "LimitFSIZE=2G",
  "LimitCORE=1",
  // The runner passes the stop on to the app (app-sandbox/run.ts).
  "KillMode=mixed",
  `RestartPreventExitStatus=${SANDBOX_REFUSED_EXIT}`,
];

const SANDBOX_RUNNER = join(import.meta.dir, "app-sandbox", "run.ts");
// The two commands of a sandboxed unit: the office's runner, and the bundle of a
// member's runtime with its verb (memberSandboxRunner).
const SANDBOX_EXEC =
  /^ExecStart="[^"]*" "(?:[^"]*\/app-sandbox\/run\.ts"|[^"]*\/runner\.js" "app-sandbox") "/;
const execStartOf = (unit: string): string | undefined =>
  unit.split("\n").findLast((line) => line.trim().startsWith("ExecStart="));
const isSandboxUnit = (unit: string): boolean =>
  SANDBOX_EXEC.test(execStartOf(unit) ?? "");

const isLimitLine = (line: string): boolean =>
  /^(MemoryMax|CPUQuota)=/.test(line);

// Where an app's stop hook notes that its last stop was at its memory limit:
// the limit in MB, beside the launcher.
const memoryMarkerFor = (launcherPath: string): string =>
  launcherPath.replace(/\.sh$/, ".oom");

// Runs after each stop of the app, in its cgroup, whose counters are then still
// there. systemd's own answer is not enough: it gave "signal" for an
// out-of-memory kill (measured, systemd 255). `oom` counts this limit and
// `oom_kill` counts kills from any cause, so a kill at this limit has both.
// It prints nothing: journald names the unit of a line only while the process
// that wrote it still runs, so a line of this short hook can be missing from
// the app's log (measured). logs() adds the line instead.
const MEMORY_STOP_HOOK = [
  "PATH=/usr/bin:/bin",
  `d="${CGROUP_ROOT}$(sed -n s/^0:://p /proc/self/cgroup)"`,
  'if grep -qs "^oom [1-9]" "$d/memory.events" && grep -qs "^oom_kill [1-9]" "$d/memory.events"',
  `then echo $(($(cat "$d/memory.max") / ${MIB})) > "$1"`,
  'else rm -f "$1"',
  "fi",
].join("; ");

// For an Exec line: systemd replaces $NAME itself, so a literal $ is doubled.
const unitExecArg = (raw: string, what: string): string =>
  unitQuoted(raw, what).replace(/\$/g, "$$$$");

export function renderUnit(app: AppRecord, opts: UnitRenderOpts): string {
  const base = opts.unitName.replace(/\.service$/, "");
  // No URL, no line at all - not an empty one. See APP_URL_ENV_VAR.
  const appUrlLine =
    opts.appUrl === null ? "" : `\n${appUrlEnvDirective(opts.appUrl)}`;
  const appHost = appHostForUrl(opts.appUrl);
  const appHostLine =
    appHost === null ? "" : `\n${appHostEnvDirective(appHost)}`;
  // Vite gives this variable one additional allowed-host slot, not a list.
  // Spend it on the public app hostname; comma-joining a tailnet hostname too
  // would silently make one bogus entry. Other servers ignore this variable.
  const viteAllowedHostLine =
    opts.appUrl === null
      ? ""
      : `\nEnvironment=${unitQuoted(
          `${VITE_ALLOWED_HOST_ENV_VAR}=${new URL(opts.appUrl).hostname}`,
          "the app's Vite allowed host",
        )}`;
  // The owner's zone (task 2f7ee072); none: the server's.
  const timeZoneLine = opts.timeZone
    ? `\nEnvironment=${unitQuoted(`TZ=${opts.timeZone}`, "the app's time zone")}`
    : "";
  return `# Generated by Isomux. Do not edit: this file is rewritten when the app
# is registered and removed when it is deleted.
[Unit]
Description=Isomux app ${app.name}
After=network.target
# Give up after ${APP_START_LIMIT_BURST} restarts in ${APP_START_LIMIT_INTERVAL_SEC}s: a broken command should come
# to rest in the failed state, where it says so and the restart verb can pick
# it back up, rather than loop forever. Set explicitly because systemd's
# defaults are borderline against RestartSec=${APP_RESTART_SEC} and were measured NOT tripping.
StartLimitIntervalSec=${APP_START_LIMIT_INTERVAL_SEC}
StartLimitBurst=${APP_START_LIMIT_BURST}

[Service]
Type=simple
WorkingDirectory=${opts.sandbox ? "/" : unitPathValue(app.cwd, "the app's working directory")}
Environment=${unitQuoted(`PORT=${app.port}`, "the app's port")}
Environment=${unitQuoted(`ISOMUX_APP_NAME=${app.name}`, "the app's name")}
Environment=${unitQuoted(`ISOMUX_APP_DATA_DIR=${app.dataDir}`, "the app's data directory")}
Environment=${unitQuoted(`PATH=${opts.path}`, "the app's PATH")}${appUrlLine}${appHostLine}${viteAllowedHostLine}${timeZoneLine}
${opts.sandbox ? sandboxExec(opts.sandbox) : plainExec(opts)}
# Notes a stop at the memory limit. The "-" matters: without it a hook that
# fails makes a clean exit a failure, and the app starts again.
ExecStopPost=-/bin/sh -c ${unitExecArg(MEMORY_STOP_HOOK, "the app's stop hook")} sh ${unitExecArg(memoryMarkerFor(opts.launcherPath), "the app's memory marker path")}
Restart=on-failure
RestartSec=${APP_RESTART_SEC}
TimeoutStopSec=${APP_STOP_TIMEOUT_SEC}
${[...limitDirectives(app), ...(opts.sandbox ? SANDBOX_DIRECTIVES : [])].join("\n")}
SyslogIdentifier=${base}

[Install]
WantedBy=default.target
`;
}

const sandboxArgs = (
  sandbox: NonNullable<UnitRenderOpts["sandbox"]>,
): string[] => [sandbox.bun, ...sandbox.runner, renderSpec(sandbox.spec)];

// An isolated app: the sandbox runner. No EnvironmentFile: systemd would put
// the app's secrets into the runner, outside the sandbox.
function sandboxExec(sandbox: NonNullable<UnitRenderOpts["sandbox"]>): string {
  const args = sandboxArgs(sandbox);
  return `# This app runs in a sandbox (server/app-sandbox/run.ts) and has no token.
ExecStart=${args.map((arg) => unitExecArg(arg, "the app's sandbox")).join(" ")}`;
}

function plainExec(opts: UnitRenderOpts): string {
  return `# The app's isomux token, by reference. The leading "-" makes the file optional:
# an app that has no token (one registered before tokens existed, or one whose
# token could not be provisioned) starts normally without ISOMUX_APP_TOKEN set,
# rather than refusing to start over a credential it may never need.
# Unquoted, like WorkingDirectory and NOT like Environment: measured on systemd
# 255, a quoted path here is read with the quotes as part of the filename and -
# because of that same leading "-" - fails SILENTLY, leaving the app running
# with no token and nothing said about it.
# The vault secrets the app may read come first (server/app-secrets.ts writes
# that file), so the token file, read later, wins a name the two share.
${secretsEnvDirective(opts.secretsEnvPath)}
${tokenEnvDirective(opts.tokenEnvPath)}
ExecStart=/bin/sh ${unitQuoted(opts.launcherPath, "the app's launcher path")}`;
}

// What ensureLauncher found: the launcher matched its record, or it was
// missing, or its bytes differed (both written again).
export type LauncherCheck = "ok" | "missing" | "stale";

export interface AppRuntime {
  state: AppState;
  restartCount: number;
  // Why the last install or start attempt failed, when one did. IN MEMORY ONLY
  // and deliberately so: it is a fact about an attempt this process made, not a
  // property of the app, and a persisted one would outlive its own truth.
  //
  // It exists because `state` alone is not enough for the API's main consumer.
  // An agent cannot read the server log, and an INSTALL failure (a unit that
  // could not be written, a daemon-reload that refused) happens before journald
  // has a single line to show - so without this the reason for a dead app is
  // invisible from the outside. After a restart the field is gone and `state`
  // still reads failed or unknown, which is truthful; the next start attempt
  // regenerates it. The apps routes add to it, for a failed app, the process
  // outside the app that holds its port (routes/handlers/apps.ts runtimesOf);
  // the supervisor never writes that part.
  startError?: string;
  // The app reached its memory limit (shared/types.ts).
  memoryLimitHit?: AppMemoryLimitHit;
}

export const UNKNOWN_RUNTIME: AppRuntime = {
  state: "unknown",
  restartCount: 0,
};

// Parse `systemctl show <unit>... --property=...`. Units come back as blocks
// separated by a blank line, and the properties inside a block arrive in an
// ARBITRARY order (measured: NRestarts before Id), so a block is read into a
// map and identified by its own Id - never by position.
function parseShowBlocks(stdout: string): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  for (const block of stdout.split(/\n\s*\n/)) {
    const props = new Map<string, string>();
    for (const line of block.split("\n")) {
      const eq = line.indexOf("=");
      if (eq > 0) props.set(line.slice(0, eq), line.slice(eq + 1));
    }
    const id = props.get("Id");
    if (!id) continue;
    out.set(id, props);
  }
  return out;
}

const runtimeFrom = (props: Map<string, string>): AppRuntime => ({
  state: stateFrom(props.get("LoadState"), props.get("ActiveState")),
  restartCount: Number.parseInt(props.get("NRestarts") ?? "", 10) || 0,
});

export function parseSystemctlShow(stdout: string): Map<string, AppRuntime> {
  const out = new Map<string, AppRuntime>();
  for (const [id, props] of parseShowBlocks(stdout))
    out.set(id, runtimeFrom(props));
  return out;
}

// A whole number above zero, or null. A member's app can write its own marker.
function positiveInteger(text: string | null | undefined): number | null {
  const trimmed = text?.trim() ?? "";
  if (!/^[1-9]\d*$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? value : null;
}

// Is the app in this cgroup slow at its memory limit? See the constants above.
function slowAtMemoryLimit(
  controlGroup: string | undefined,
  read: (path: string) => string | null,
): AppMemoryLimitHit | null {
  // A member controls what their systemctl answers: nothing outside the tree.
  if (!controlGroup?.startsWith("/") || controlGroup.split("/").includes(".."))
    return null;
  const file = (name: string) => read(`${CGROUP_ROOT}${controlGroup}/${name}`);
  // First, and alone for a healthy app: one read per app.
  if (!/^max [1-9]/m.test(file("memory.events") ?? "")) return null;
  const limit = positiveInteger(file("memory.max"));
  const peak = positiveInteger(file("memory.peak"));
  if (limit === null || peak === null || peak < limit * APP_MEMORY_PEAK_SHARE)
    return null;
  const stalled = positiveInteger(
    /^some .*\btotal=(\d+)$/m.exec(file("memory.pressure") ?? "")?.[1],
  );
  if (stalled === null || stalled < APP_MEMORY_STALL_US) return null;
  return {
    limitMb: Math.floor(limit / MIB),
    stopped: false,
    stalledSeconds: Math.floor(stalled / 1_000_000),
  };
}

// Is this systemd answer PROOF that nothing is running? Deliberately separate
// from the wire mapping above, and deliberately a whitelist.
//
// The wire mapping is lossy in ways that are fine for a status badge and unsafe
// for a permanent decision: it folds a missing block, an unparseable one and an
// unrecognised state all into `unknown`, and it calls `deactivating` stopped.
// Reading any of those as "nothing is running" is how a delete frees a name and
// port whose process is still alive - `deactivating` in particular means the
// stop is still IN PROGRESS.
//
// So only two answers count, and both require systemd to have said something
// explicit: the unit is not there at all, or it is loaded and definitely at
// rest.
function isProvablyNotRunning(props: Map<string, string> | undefined): boolean {
  if (!props) return false; // no block for this unit: not an answer
  const load = props.get("LoadState");
  if (load === "not-found") return true;
  if (load !== "loaded") return false; // missing, masked, error, anything else
  const active = props.get("ActiveState");
  return active === "inactive" || active === "failed";
}

// systemd's vocabulary mapped to the wire's. `not-found` is the load-bearing
// one: a registered app with no unit file is NOT "stopped" - nothing is
// arranged to run it at all - and calling that `unknown` keeps the difference
// visible instead of implying isomux is holding it stopped on purpose.
function stateFrom(
  loadState: string | undefined,
  activeState: string | undefined,
): AppState {
  if (loadState !== "loaded") return "unknown";
  switch (activeState) {
    case "active":
      return "running";
    case "activating":
    case "reloading":
      return "starting";
    case "failed":
      return "failed";
    case "inactive":
    case "deactivating":
      return "stopped";
    default:
      return "unknown";
  }
}

// `queue`: only queue the job, and do not wait for the old process to end. A
// later stop or teardown takes the place of a queued restart. An app with a
// queued restart reads "starting" while its old process ends.
export interface AppJobOptions {
  queue?: boolean;
}

export const ANSWERS_LIMIT_MS = 5_000;
const SYSTEMCTL_LIMIT_MS = 30_000;

export interface AppSupervisor {
  // The unit name an app maps to. Exposed because the logs route and the tests
  // both need to name a unit without rebuilding the prefix rule.
  unitName(appName: string): string;
  // Write the unit + launcher, load them, and start the app. Throws when the
  // unit could not be INSTALLED; an app whose process fails to start is not an
  // error here - it is a state the caller can read.
  install(app: AppRecord): void;
  // Write an app's token into the environment file its unit reads, replacing
  // any earlier one. Called at registration (and by boot reconciliation)
  // immediately after the hash is persisted, so the pair is written together;
  // throws if the file could not be written, which is the caller's signal to
  // revoke the hash rather than leave one behind with no plaintext.
  //
  // A RUNNING app does not see a new token until it restarts - a process's
  // environment is fixed at exec. Nothing here restarts anything.
  provisionToken(appName: string, raw: string): void;
  // The token currently in an app's environment file, or null. The integrity
  // half of reconciliation: a hash means nothing without the plaintext the app
  // is actually being handed.
  readToken(appName: string): string | null;
  // Remove an app's token file. Best effort and idempotent - used when
  // provisioning half-happened, so that what is left behind is an app with no
  // token rather than one holding a plaintext nothing recognises.
  removeToken(appName: string): void;
  // Does the app's INSTALLED unit actually reference its token file? The third
  // fact reconciliation needs, and the one neither the hash nor the plaintext
  // can answer: a unit written before app tokens existed - or one whose write
  // failed after the token was provisioned - injects nothing, and a healthy
  // hash-plus-file pair sitting behind it would otherwise look like a working
  // token forever.
  unitInjectsToken(appName: string): boolean;
  // Does the app's installed unit read its secrets file? Boot sync
  // regenerates a unit written before app secrets existed.
  unitInjectsSecrets(appName: string): boolean;
  // Does the app's installed unit PATH hold the runtime's bin folder as one
  // entry? True when there is no unit. Boot sync regenerates a unit written
  // with another runtime folder.
  unitPathHasRuntime(appName: string): boolean;
  // Does the app's installed unit hold the limits its record renders now?
  // True when there is no unit. Boot sync regenerates a unit with others.
  unitLimitsCurrent(app: AppRecord): boolean;
  // Compare the app's launcher with the one its record renders, and write it
  // again when it is missing or differs. Only the launcher: no unit write, no
  // daemon-reload, no activation (systemd reads the launcher at each start).
  // Returns what it found before the write.
  ensureLauncher(app: AppRecord): LauncherCheck;
  // The app's INSTALLED unit file, verbatim, or null when there is none. Boot
  // URL reconciliation (server/app-url-reconcile.ts) is the only caller: it
  // reads the bytes to decide whether the unit still declares the right
  // address, and keeps them so a restart it could not complete can be undone.
  readUnitFile(appName: string): string | null;
  // Put previously-read bytes back and tell systemd. The rollback half of the
  // same pass, and NOT a general unit writer: the only legal argument is
  // something readUnitFile returned for this same app, because anything else
  // would be a unit isomux cannot regenerate from the record.
  // `reload: false`: only the file, for a caller that then calls reloadUnits once.
  restoreUnitFile(
    appName: string,
    contents: string,
    options?: { reload?: boolean },
  ): void;
  // Make systemd re-read its unit files. No activation, no file writes: the
  // one thing an on-disk unit cannot tell you is whether the long-lived user
  // manager ever loaded it, and a unit written by a previous isomux run whose
  // daemon-reload failed is invisible to systemd until somebody asks for one.
  // `appNames`: the apps of this supervisor's manager. Reloads only when one
  // of their units needs it (NeedDaemonReload) or that cannot be read; true
  // when it reloaded.
  reloadUnits(appNames: readonly string[]): boolean;
  // Converge an app's generated files on its record - launcher, unit,
  // daemon-reload - and DO NOTHING ELSE. No enable, no start, no restart.
  // Reinstall's file half without its activation half, for a caller that must not
  // change what is running, or that starts the app itself.
  regenerate(app: AppRecord): void;
  // regenerate without its daemon-reload, for a caller that writes many apps
  // and then calls reloadUnits once.
  regenerateFiles(app: AppRecord): void;
  // Regenerate an app's launcher and unit from a CHANGED record while
  // preserving prior activation intent: what was running is restarted into the
  // new command, what was at rest stays at rest, and what had no unit at all is
  // installed. Throws when the generated files could not be converged on the
  // record, or when the prior activation intent could not be established - see
  // the implementation for why the second one is not a silent no-op.
  reinstall(app: AppRecord): void;
  // Stop the app and remove everything isomux generated for it. Throws if the
  // app is still running afterwards, so a caller can safely treat a return as
  // "this app is gone".
  teardown(appName: string): void;
  // Remove the app's generated files and nothing else: no systemctl call.
  // Only for a host that provably has no user manager to ask (an isolated
  // member's, app-supervisor-router.ts): the unit, its enable link, the
  // launcher, the token and the secrets file it owns.
  removeFiles?(appName: string): void;
  start(appName: string): void;
  stop(appName: string, options?: AppJobOptions): void;
  restart(appName: string, options?: AppJobOptions): void;
  // Runtime state for a set of apps, in ONE systemctl call, cached briefly.
  states(appNames: readonly string[]): Map<string, AppRuntime>;
  // Does systemd (or the container's supervisor) answer now? Async, so a hang
  // holds nobody, and it ends in ANSWERS_LIMIT_MS. Absent: it always does (tests).
  answers?(): Promise<boolean>;
  // Does the supervisor, asked now and not from a cache, PROVE that nothing
  // runs for this app? The check delete relies on, for a caller that refuses
  // rather than throws: a query that fails is false, never a throw.
  provablyNotRunning(appName: string): boolean;
  // Is the app's installed unit of the kind its record asks for, sandboxed or
  // plain? True when there is no unit.
  unitIsolationCurrent(app: AppRecord): boolean;
  // Proof that the process running now is sandboxed with its walls up: systemd
  // says active, and its InvocationID is the one the runner wrote to the ready
  // file. Never read from the unit text, which can be newer than the process.
  // Any doubt is false.
  isolationActive(appName: string): boolean;
  // The command line of an isolated app's runner: Bun, the runner, the spec
  // last.
  // Throws the reason when the app cannot be isolated now.
  sandboxCommand?(app: AppRecord): readonly string[];
  logs(appName: string, lines: number): string[];
  // The uid whose listening socket the relays accept for the app
  // (app-port-owner.ts), or null to refuse. The office's router
  // (app-supervisor-router.ts) has it; a supervisor without it is not
  // checked (tests).
  appUid?(appName: string): number | null;
  // The named apps whose unit is "enabled" (systemd starts it at a reboot of
  // the server), in one call; and the enabled bit of one unit, without a start
  // or a stop. `stop` leaves the bit: a lock, a move and an isolation switch
  // stop an app that comes back. A person's stop clears it (keepAppOff in
  // server/office-apps.ts), and so does a lock or a move of the office
  // (disableAppsForLock in server/lockdown.ts, task 367596bc). Only the systemd
  // supervisor has them: a container's apps stop with the container.
  enabledApps?(appNames: readonly string[]): string[];
  enable?(appName: string): void;
  disable?(appName: string): void;
}

// Where a sandbox runs: the OS user of its app.
export interface SandboxPlace {
  // What stands between Bun and the spec (memberSandboxRunner).
  runner: readonly string[];
  home: string;
  // The owner's agent space: the app's folder must be apart from it.
  stateRoot: string;
  // As that OS user; null: not there.
  realPath(path: string): string | null;
}

interface AppSupervisorOptions {
  // Sandboxed apps (app-isolation.ts). `record`: the app as the registry has
  // it. `refusal`: why it cannot be sandboxed now, or null. For an isolated
  // app every unit write, start and restart throws with that reason, and no
  // plain unit is ever rendered. Absent: every isolated app is refused.
  isolation?: {
    record(appName: string): AppRecord | null;
    refusal(app: AppRecord): string | null;
    // The absolute path of a system program, for the spec; null refuses too.
    program(name: SandboxProgram): string | null;
    // Where the sandbox runs. Absent: as the office's OS user.
    place?: SandboxPlace;
  };
  host?: SupervisorHost;
  unitPrefix?: string;
  // The runtime's bin folder in the app's PATH. Default: the folder of the
  // Bun running isomux; a member's supervisor passes their share runtime.
  runtimeBinDir?: string;
  now?: () => number;
  cacheMs?: number;
  // The office's app-host domain, read whenever a unit is written. A function
  // rather than a value because the production supervisor is built at import
  // time and the domain is frozen later, in bootPrelude - and it defaults to
  // the real one, which THROWS before that freeze, rather than to null: a
  // default that answered "no domain" would turn app URLs off silently on a
  // deployment that has them.
  appHostDomain?: () => string | null;
  // Where the app secrets files live. Default STATE_ROOT/secrets/apps.
  secretsDir?: string;
  // An isolated member's host (member-app-host.ts): start, stop and restart
  // only queue the job (--no-block), so no call waits for an app's stop
  // timeout, and teardown waits at most TEARDOWN_STOP_WAIT_MS for the stop.
  noBlock?: boolean;
  // Teardown also removes the app's secrets file. The office's secrets
  // folder is swept by app-secrets.ts; a member's is not.
  ownsSecretsFile?: boolean;
  // Tests: the wait between two reads of a stopping unit.
  sleep?: (ms: number) => void;
}

// How long a no-block teardown waits for a stopping app before it refuses
// (the caller tries again), and how often it asks systemd meanwhile.
export const TEARDOWN_STOP_WAIT_MS = 2_000;
// The refusal of a no-block teardown whose app is still stopping.
export const APP_STILL_STOPPING =
  "the app is still stopping; try again in a few seconds";
const TEARDOWN_STOP_POLL_MS = 200;

const sleepSync = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

const realOrNull = (path: string): string | null => {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
};
// The office's own OS user.
const OFFICE_PLACE: SandboxPlace = {
  runner: [SANDBOX_RUNNER],
  get home() {
    return realOrNull(homedir()) ?? homedir();
  },
  get stateRoot() {
    return realOrNull(STATE_ROOT) ?? STATE_ROOT;
  },
  realPath: realOrNull,
};

// What `systemctl show` is asked for the proof of a sandbox (isolationActive,
// member-app-proof.ts), and the run it names: the unit's invocation while it is
// active, else null. The proof holds when the ready file has the same one.
export const ISOLATION_PROOF_PROPERTIES =
  "--property=Id,ActiveState,InvocationID";
export function activeInvocation(shown: string, unit: string): string | null {
  const props = parseShowBlocks(shown).get(unit);
  const id = props?.get("InvocationID") ?? "";
  return props?.get("ActiveState") === "active" && /^[0-9a-f]{32}$/.test(id)
    ? id
    : null;
}

export function createAppSupervisor(
  options: AppSupervisorOptions = {},
): AppSupervisor {
  const host = options.host ?? createSystemdHost();
  const prefix =
    options.unitPrefix ?? unitPrefixFor(AGENT_ROOT, AGENT_ROOT_IS_DEFAULT);
  const runtimeBinDir = options.runtimeBinDir ?? dirname(stableBunPath());
  const now = options.now ?? (() => Date.now());
  const cacheMs = options.cacheMs ?? APP_STATE_CACHE_MS;
  const hostDomain = options.appHostDomain ?? appHostDomain;

  const unitName = (appName: string) => unitNameFor(prefix, appName);
  const unitPath = (appName: string) => join(host.unitDir, unitName(appName));
  const launcherPath = (appName: string) =>
    join(host.launcherDir, `${appName}.sh`);
  // Beside the launcher, NOT in the app's own data directory: the data
  // directory is the one place the app itself writes, and a program that can
  // rewrite the file holding its own credential can hand isomux a token of its
  // choosing. (It is also in the backup set, and a live secret in a backup
  // tarball is a different problem.)
  const tokenEnvPath = (appName: string) =>
    join(host.launcherDir, `${appName}.env`);

  const memoryMarkerPath = (appName: string) =>
    memoryMarkerFor(launcherPath(appName));

  const secretsDir = options.secretsDir ?? appSecretsDir(STATE_ROOT);
  const secretsEnvPath = (appName: string) =>
    appSecretsPath(secretsDir, appName);

  const cache = new Map<string, AppRuntime>();
  let cachedAt = 0;
  const invalidate = () => {
    cache.clear();
    cachedAt = 0;
  };

  // Last failed install/start per app. Survives the state cache (which is a
  // 1.5-second read cache) and not a process restart - see AppRuntime.
  const startErrors = new Map<string, string>();
  // Record and rethrow: the caller still gets the error, and a later read can
  // still say why. Every throwing path in install/start/restart goes through
  // this, so there is one place the field is written.
  const remember = <T>(appName: string, act: () => T): T => {
    try {
      const value = act();
      startErrors.delete(appName);
      return value;
    } catch (err) {
      if (err instanceof AppSupervisorError)
        startErrors.set(appName, err.message);
      invalidate();
      throw err;
    }
  };

  // Run one step of an install or teardown, turning ANY failure into an
  // AppSupervisorError tagged with the stage it happened in.
  //
  // This is what keeps the 201-after-commit contract honest. A raw filesystem
  // error - an unwritable unit directory, a full disk - would otherwise escape
  // as a plain Error, be missed by the recorder and by the register handler's
  // catch, and surface as a 500 for an app that HAD already been registered:
  // exactly the retry trap (retry -> name_taken) the contract exists to
  // prevent, and with no startError to explain it either.
  const stage = <T>(what: string, act: () => T): T => {
    try {
      return act();
    } catch (err) {
      if (err instanceof AppSupervisorError) throw err;
      throw failed(what, err instanceof Error ? err.message : String(err));
    }
  };

  // A systemctl call whose failure is the caller's problem.
  const must = (argv: string[], what: string): RunResult => {
    const r = host.run(argv);
    if (r.code !== 0) throw failed(what, r.stderr || r.stdout);
    return r;
  };
  // A systemctl call whose failure is tolerable - teardown's stop/disable on a
  // unit that was never installed, and reset-failed on a unit that never
  // failed. The end-state check at the bottom of teardown is what actually
  // decides whether the delete worked.
  const tolerate = (argv: string[]): RunResult => host.run(argv);

  const systemctl = (...args: string[]) => ["systemctl", "--user", ...args];
  // start, stop and restart: on a no-block host they only queue the job.
  const noBlock = options.noBlock === true;
  const job = (
    verb: "start" | "stop" | "restart",
    unit: string,
    queue = false,
  ) =>
    noBlock || queue
      ? systemctl(verb, "--no-block", unit)
      : systemctl(verb, unit);
  // Apps whose start is queued behind the end of their old process, with the
  // time that this can still be so. systemd says "deactivating" for them as for
  // an app that stops for good.
  const comesBack = new Map<string, number>();
  const noteComesBack = (appName: string, queued: boolean) => {
    if (queued) comesBack.set(appName, now() + COMES_BACK_MS);
    else comesBack.delete(appName);
  };
  const isComingBack = (appName: string, props: Map<string, string>) =>
    props.get("ActiveState") === "deactivating" &&
    now() < (comesBack.get(appName) ?? 0);
  const sleep = options.sleep ?? sleepSync;

  // systemd's way of saying the unit is not there. Matched narrowly and only
  // where absence is genuinely fine (tearing down an install that never got as
  // far as writing a unit); anything else is a real failure.
  const isMissingUnit = (r: RunResult): boolean =>
    /(does not exist|not loaded|no such file|not found)/i.test(
      `${r.stderr} ${r.stdout}`,
    );

  // Clear a spent start-limit before trying to start. WITHOUT THIS THE
  // RECOVERY VERBS DO NOT RECOVER ANYTHING, which is the whole reason they
  // exist: once an app has burned its StartLimitBurst, systemd refuses every
  // subsequent start with "start request repeated too quickly" until the
  // counter is reset - measured, and it is exactly the state a crash-looping
  // app comes to rest in. Tolerated, because a unit that never failed answers
  // non-zero and that is not an error here.
  const clearStartLimit = (appName: string): void => {
    const r = host.run(systemctl("reset-failed", unitName(appName)));
    // NOT must(): measured on systemd 255, reset-failed exits 1 with "not
    // loaded" for a unit that is merely stopped, and a stopped app is exactly
    // what `start` is for - so a strict check here would break the normal path
    // before it ever tried to start anything. Anything OTHER than not-loaded
    // does propagate, because proceeding with the rate-limit counter still set
    // would report a start that systemd is about to refuse.
    if (r.code !== 0 && !isMissingUnit(r)) {
      throw failed(
        "the app's failed state could not be cleared",
        r.stderr || r.stdout,
      );
    }
  };

  // Ask systemd, uncached, about one app's unit. The block for the unit, or
  // undefined when systemd answered nothing for it.
  const showUnit = (
    appName: string,
  ): { r: RunResult; props: Map<string, string> | undefined } => {
    const r = host.run(
      systemctl(
        "show",
        unitName(appName),
        "--property=Id,LoadState,ActiveState,SubState,NRestarts",
      ),
    );
    const props =
      r.code === 0
        ? parseShowBlocks(r.stdout).get(unitName(appName))
        : undefined;
    return { r, props };
  };

  // PROVE the app is not running, or throw. The query itself failing is a
  // throw, not an `unknown`: teardown's caller frees the app's name and port on
  // the strength of this, and "systemd did not answer" is not the same fact as
  // "systemd says nothing is running". A SUCCESSFUL not-found is safe - that is
  // what a removed unit looks like.
  const assertNotRunning = (
    appName: string,
    what: string,
    detail: string,
  ): void => {
    const { r, props } = showUnit(appName);
    if (r.code !== 0) {
      throw failed(
        `${what}, and systemd could not be asked whether it is still running`,
        r.stderr || r.stdout,
      );
    }
    if (!isProvablyNotRunning(props)) {
      // Says what systemd actually answered rather than a mapped state, since
      // the whole point here is that the mapping loses the distinctions.
      const said = props
        ? `LoadState=${props.get("LoadState") ?? "?"} ActiveState=${props.get("ActiveState") ?? "?"}`
        : "no answer for this unit";
      throw failed(what, `systemd said ${said}; ${detail}`);
    }
  };

  // Put the generated files on disk for `app`, in the order install has always
  // used them: the launcher first, because a unit whose ExecStart names a
  // script that does not exist yet would fail on a daemon-reload that raced us.
  // Shared by install and reinstall so the two can never generate differently -
  // an app updated by PATCH gets byte-identical files to one registered with
  // the same values, including a PATH recomputed from its (possibly new) cwd.
  // As the user the apps run as: a member's app folder is private to them.
  const binExists = host.exists
    ? (path: string) => host.exists!(path)
    : existsSync;
  // The spec of an isolated app. Throws the reason when it may not run now, so
  // no caller can end up with a plain unit for it.
  const sandboxFor = (
    app: AppRecord,
  ): NonNullable<UnitRenderOpts["sandbox"]> => {
    refuseUnlessSandboxed(app);
    const place = options.isolation?.place ?? OFFICE_PLACE;
    // The runner refuses a folder that is not there.
    const real = (path: string): string => place.realPath(path) ?? path;
    const bun = join(runtimeBinDir, "bun");
    const launcher = launcherPath(app.name);
    return {
      bun,
      runner: place.runner,
      spec: {
        name: app.name,
        port: app.port,
        cwd: real(app.cwd),
        dataDir: app.dataDir,
        launcher,
        secretsFile: secretsEnvPath(app.name),
        readyFile: readyFilePath(launcher),
        home: place.home,
        stateRoot: place.stateRoot,
        bun,
        programs: Object.fromEntries(
          SANDBOX_PROGRAMS.map((name) => [name, sandboxProgram(name)]),
        ) as SandboxSpec["programs"],
        memoryMb: memoryLimitMb(app),
      },
    };
  };
  const sandboxProgram = (name: SandboxProgram): string => {
    const path = options.isolation?.program(name) ?? null;
    if (path === null)
      throw cannotIsolate(`the program ${name} is not installed`);
    return path;
  };
  const cannotIsolate = (reason: string): AppSupervisorError =>
    new AppSupervisorError(
      "supervisor_failed",
      `this app runs only in a sandbox, and that is not possible now: ${reason}`,
    );
  function refuseUnlessSandboxed(app: AppRecord): void {
    if (!options.isolation)
      throw cannotIsolate("this server has no sandbox for it");
    const reason = options.isolation.refusal(app);
    if (reason !== null) throw cannotIsolate(reason);
  }
  // The record of an app that must be isolated, or null.
  const isolatedRecord = (appName: string): AppRecord | null => {
    const app = options.isolation?.record(appName) ?? null;
    return app && isIsolated(app) ? app : null;
  };
  // Before a start: an isolated app starts only from a sandboxed unit.
  const refuseUnsafeStart = (appName: string): void => {
    const app = isolatedRecord(appName);
    if (!app) return;
    refuseUnlessSandboxed(app);
    if (!isSandboxUnit(host.readFile(unitPath(appName)) ?? ""))
      throw cannotIsolate(
        "its unit is not a sandboxed one; restart the office",
      );
  };

  const writeGeneratedFiles = (app: AppRecord): void => {
    const unit = unitName(app.name);
    // First: a refused app gets no file at all.
    const sandbox = isIsolated(app) ? sandboxFor(app) : undefined;
    stage("the app's launcher script could not be written", () =>
      host.writeFile(
        launcherPath(app.name),
        renderLauncher(app),
        APP_LAUNCHER_MODE,
      ),
    );
    stage("the app's unit file could not be written", () =>
      host.writeFile(
        unitPath(app.name),
        renderUnit(app, {
          launcherPath: launcherPath(app.name),
          path: computeAppPath(app.cwd, runtimeBinDir, binExists),
          unitName: unit,
          tokenEnvPath: tokenEnvPath(app.name),
          secretsEnvPath: secretsEnvPath(app.name),
          // Read here, at every write, rather than captured once: install,
          // reinstall and regenerate then cannot produce units that disagree
          // about the app's address.
          appUrl: appPublicUrl(app.hostLabel, hostDomain()),
          // Only a zone name: a TZ variable can hold any text.
          timeZone: validTimeZone(timeZoneForUserId(app.userId)),
          ...(sandbox ? { sandbox } : {}),
        }),
      ),
    );
  };

  // Write the files and tell systemd about them, without touching activation.
  // Shared by regenerate and reinstall so the two can never diverge on what
  // "the files agree with the record" means.
  const convergeFiles = (app: AppRecord, what: string): void => {
    writeGeneratedFiles(app);
    must(systemctl("daemon-reload"), what);
  };

  // What systemd says about a unit RIGHT NOW, captured rather than thrown.
  //
  // reinstall needs this before it writes anything, and needs it as an answer
  // it can hold onto rather than as control flow: the files must converge on
  // the record whether or not the read succeeded, so the failure cannot be
  // allowed to short-circuit the write. Returns the raw properties, never the
  // mapped AppState - the mapping folds "no unit at all", "unparseable" and
  // "unrecognised" together into `unknown`, and reinstall's whole branch
  // decision turns on telling those apart.
  const readUnitProps = (
    appName: string,
  ): { props: Map<string, string> } | { error: string } => {
    const unit = unitName(appName);
    const r = host.run(
      systemctl(
        "show",
        unit,
        "--property=Id,LoadState,ActiveState,SubState,NRestarts",
      ),
    );
    if (r.code !== 0)
      return { error: r.stderr || r.stdout || "no error output" };
    const props = parseShowBlocks(r.stdout).get(unit);
    // A successful `show` with no block for this exact unit is not an answer
    // about the unit - real systemd always emits one, so this is a systemctl
    // that answered about something else or output we cannot parse. Reading it
    // as "nothing is running" would silently leave a running app on its old
    // command.
    if (!props) return { error: `systemd gave no answer for ${unit}` };
    return { props };
  };

  // The sign that an app reached its memory limit, or null. Never throws: a
  // read that fails costs the sign, not the app's state.
  const memoryLimitHit = (
    appName: string,
    props: Map<string, string>,
    runtime: AppRuntime,
  ): AppMemoryLimitHit | null => {
    try {
      // systemd counts restarts from the last start somebody asked for, so
      // with none the marker is from before it.
      if (runtime.restartCount > 0 || runtime.state === "failed") {
        const limitMb = positiveInteger(
          host.readFile(memoryMarkerPath(appName)),
        );
        if (limitMb !== null) return { limitMb, stopped: true };
      }
      return host.readCgroupFile
        ? slowAtMemoryLimit(props.get("ControlGroup"), (path) =>
            host.readCgroupFile!(path),
          )
        : null;
    } catch {
      return null;
    }
  };

  const readStates = (appNames: readonly string[]): Map<string, AppRuntime> => {
    const result = new Map<string, AppRuntime>();
    if (appNames.length === 0) return result;
    const units = appNames.map(unitName);
    const r = host.run(
      systemctl(
        "show",
        ...units,
        "--property=Id,LoadState,ActiveState,SubState,NRestarts,ControlGroup",
      ),
    );
    // A failed read is reported as `unknown`, never as `stopped`: "I could not
    // ask systemd" and "systemd says it is not running" are different facts,
    // and only one of them should look like a deliberate state on the Apps tab.
    const byUnit =
      r.code === 0
        ? parseShowBlocks(r.stdout)
        : new Map<string, Map<string, string>>();
    for (const appName of appNames) {
      const props = byUnit.get(unitName(appName));
      const runtime = props ? runtimeFrom(props) : UNKNOWN_RUNTIME;
      if (props && isComingBack(appName, props)) runtime.state = "starting";
      const hit = props ? memoryLimitHit(appName, props, runtime) : null;
      const startError = startErrors.get(appName);
      result.set(appName, {
        ...runtime,
        ...(startError ? { startError } : {}),
        ...(hit ? { memoryLimitHit: hit } : {}),
      });
    }
    return result;
  };

  return {
    unitName,

    provisionToken(appName, raw) {
      // Refused rather than written: a value carrying a line break would put a
      // second variable in the file, and one carrying a `#` or leading space
      // would come back through systemd's parser as something other than what
      // isomux hashed. The mint side already guarantees base64url; this is the
      // check that says so at the point where it matters.
      if (!/^[A-Za-z0-9_-]+$/.test(raw)) {
        throw new AppSupervisorError(
          "supervisor_failed",
          "the app's token contains characters that cannot be written to an environment file",
        );
      }
      stage("the app's token file could not be written", () =>
        host.writeFile(
          tokenEnvPath(appName),
          renderTokenEnv(raw),
          APP_TOKEN_ENV_MODE,
        ),
      );
    },

    readToken(appName) {
      return parseTokenEnv(host.readFile(tokenEnvPath(appName)));
    },

    removeToken(appName) {
      host.removeFile(tokenEnvPath(appName));
    },

    ensureLauncher(app) {
      const wanted = renderLauncher(app);
      const current = host.readFile(launcherPath(app.name));
      if (current === wanted) return "ok";
      stage("the app's launcher script could not be written", () =>
        host.writeFile(launcherPath(app.name), wanted, APP_LAUNCHER_MODE),
      );
      return current === null ? "missing" : "stale";
    },

    unitPathHasRuntime(appName) {
      const unit = host.readFile(unitPath(appName));
      if (!unit) return true;
      return unitPathEntries(unit).includes(runtimeBinDir);
    },

    unitLimitsCurrent(app) {
      const unit = host.readFile(unitPath(app.name));
      if (!unit) return true;
      const installed = unit.split("\n").filter(isLimitLine);
      return installed.join("\n") === limitDirectives(app).join("\n");
    },

    // The exact line, as unitInjectsToken checks its own.
    unitInjectsSecrets(appName) {
      const unit = host.readFile(unitPath(appName));
      if (!unit) return false;
      // The runner reads the file itself.
      if (isolatedRecord(appName)) return true;
      const wanted = secretsEnvDirective(secretsEnvPath(appName));
      return unit.split("\n").some((line) => line.trim() === wanted);
    },

    unitInjectsToken(appName) {
      const unit = host.readFile(unitPath(appName));
      if (!unit) return false;
      // It has none, and must have none.
      if (isolatedRecord(appName)) return true;
      // Line by line, and EXACT - not `includes`. A substring search says yes
      // to a commented-out `# EnvironmentFile=-...` and to a directive whose
      // path merely starts with this one (`...hello.env.backup`), and both of
      // those are units that inject nothing. Only leading and trailing
      // whitespace is forgiven, which is the one thing systemd itself ignores.
      const wanted = tokenEnvDirective(tokenEnvPath(appName));
      return unit.split("\n").some((line) => line.trim() === wanted);
    },

    readUnitFile(appName) {
      return host.readFile(unitPath(appName));
    },

    restoreUnitFile(appName, contents, { reload = true } = {}) {
      const isolated = isolatedRecord(appName);
      if (isolated) {
        refuseUnlessSandboxed(isolated);
        if (!isSandboxUnit(contents))
          throw cannotIsolate("the earlier unit is not a sandboxed one");
      }
      stage("the app's previous unit file could not be restored", () =>
        host.writeFile(unitPath(appName), contents),
      );
      if (reload)
        must(
          systemctl("daemon-reload"),
          "systemd could not reload the app's restored unit",
        );
      // systemd is holding different bytes than it was a moment ago.
      invalidate();
    },

    reloadUnits(appNames) {
      if (appNames.length === 0) return false;
      // A unit that is loaded and changed on disk says yes; one that is not
      // loaded is read from disk at its next show or start. An answer that
      // cannot be read reloads, as before this check.
      const units = appNames.map(unitName);
      const show = host.run(
        systemctl("show", "--property=NeedDaemonReload", "--value", ...units),
      );
      const values = show.stdout.split("\n").filter((line) => line !== "");
      const fresh =
        show.code === 0 &&
        values.length === units.length &&
        values.every((value) => value === "no");
      if (fresh) return false;
      try {
        must(
          systemctl("daemon-reload"),
          "systemd could not reload the app units",
        );
      } finally {
        // systemd's view of every app just changed; a cached read predates it.
        invalidate();
      }
      return true;
    },

    regenerate(app) {
      try {
        convergeFiles(app, "systemd could not load the app's regenerated unit");
      } finally {
        // The unit changed under a possibly-running app, so any cached read of
        // its state is from before that.
        invalidate();
      }
    },

    regenerateFiles(app) {
      writeGeneratedFiles(app);
    },

    install(app) {
      const unit = unitName(app.name);
      remember(app.name, () => {
        writeGeneratedFiles(app);
        invalidate();
        must(systemctl("daemon-reload"), "systemd could not load the new unit");
        // enable, then start - deliberately NOT `enable --now`. Splitting them
        // is diagnostics, not control flow: the route answers 201 either way
        // (the registration has already committed), and this is what lets the
        // recorded reason say WHICH step refused.
        must(
          systemctl("enable", unit),
          "systemd could not enable the app's unit",
        );
        const started = host.run(job("start", unit));
        invalidate();
        if (started.code !== 0) {
          throw failed(
            "the app's unit could not be started",
            started.stderr || started.stdout,
          );
        }
      });
    },

    // The app's record changed; make the machine agree with it again.
    //
    // TWO THINGS HAVE TO BE TRUE AT ONCE, and the order below is what makes
    // them both true:
    //
    //   1. THE GENERATED FILES ALWAYS CONVERGE ON THE RECORD. The registry is
    //      the source of truth, so a unit still holding a command the record no
    //      longer has is the one outcome that must not survive this call - a
    //      later `start` would silently run the OLD command. So the write
    //      happens unconditionally, even when the state read before it failed.
    //   2. ACTIVATION INTENT IS PRESERVED, NEVER INVENTED. What was running is
    //      restarted into the new command; what the user stopped stays stopped;
    //      what has come to rest in `failed` stays there until somebody asks
    //      for it. Silently starting something that was deliberately not
    //      running is the surprising branch, and PATCH is not the verb for it.
    //
    // WHY THE STATE IS READ FIRST. After the unit is written and reloaded, an
    // app that never had a unit at all reads `loaded` + `inactive` - exactly
    // what a deliberately stopped app reads. The distinction is destroyed by
    // the very write this method has to make, so it has to be captured before.
    //
    // AND WHY "I COULD NOT TELL" IS AN ERROR RATHER THAN A NO-OP. Doing
    // nothing is a legitimate outcome here (a stopped app), so an unreadable
    // state falling into that branch would be indistinguishable from success:
    // the caller would be told its running app was updated while the app went
    // on serving the old command. It throws instead, which reaches the API as
    // `startError` on an otherwise truthful 200, and the restart verb is the
    // cure.
    reinstall(app) {
      remember(app.name, () => {
        try {
          const before = readUnitProps(app.name);
          // Convergence first, whatever the read said. The token file is NOT
          // among the regenerated files: isomux holds only its hash, so there
          // is nothing to rewrite it from, and leaving it alone is what makes
          // an update preserve the app's token instead of quietly rotating it.
          convergeFiles(app, "systemd could not load the app's updated unit");
          // Only now the retained read failure: a daemon-reload that refused
          // supersedes it, because then the files did NOT converge and that is
          // the more serious fact.
          if ("error" in before) {
            throw failed(
              "the app's files were updated but systemd could not be asked whether it was running, so it was not restarted; restart it to pick up the change",
              before.error,
            );
          }
          const unit = unitName(app.name);
          const load = before.props.get("LoadState");
          const active = before.props.get("ActiveState");
          if (load === "not-found") {
            // No unit before this call: the app was registered and never
            // installed, which is the case where a bad command left an app
            // stranded. Bringing it up is the whole point of fixing it.
            must(
              systemctl("enable", unit),
              "systemd could not enable the app's unit",
            );
            clearStartLimit(app.name);
            must(
              job("start", unit),
              "the app's updated unit could not be started",
            );
          } else if (
            load === "loaded" &&
            (active === "active" ||
              active === "activating" ||
              active === "reloading")
          ) {
            clearStartLimit(app.name);
            must(
              job("restart", unit),
              "the app could not be restarted into its updated command",
            );
            noteComesBack(app.name, noBlock);
          } else if (
            load === "loaded" &&
            (active === "inactive" ||
              active === "deactivating" ||
              active === "failed")
          ) {
            // At rest on purpose. The new files are in place and the next
            // start - whenever somebody asks for one - uses them.
          } else {
            // Masked, errored, or an answer we do not recognise. Not
            // classifiable as running or at rest, so it is reported rather
            // than guessed at.
            throw failed(
              "the app's files were updated but its previous state could not be established, so it was not restarted; restart it to pick up the change",
              `systemd said LoadState=${load ?? "?"} ActiveState=${active ?? "?"}`,
            );
          }
        } finally {
          // In a finally, and not only on the way out clean: every step above
          // can change systemd and then throw, so a cached state from before
          // the call is stale on the failure paths too - and the failure paths
          // are exactly the ones whose 200 response has to tell the truth.
          invalidate();
        }
      });
    },

    // Returning from here licenses the caller to drop the app's record and free
    // its name and port for the next app, so every step is written to make "I
    // could not tell" an error
    // rather than a pass. The distinction that matters throughout: a query that
    // SUCCEEDS and reports nothing running is proof; a query that FAILS is not
    // evidence of anything, and must never be read as one.
    teardown(appName) {
      const unit = unitName(appName);
      try {
        // 1. Stop. A failure is survivable only if we can then PROVE the app
        //    is not running - after an install that never wrote a unit, stop
        //    legitimately fails and there is nothing to stop.
        const stopped = host.run(job("stop", unit));
        comesBack.delete(appName);
        if (stopped.code !== 0) {
          assertNotRunning(
            appName,
            "the app could not be stopped",
            stopped.stderr || stopped.stdout,
          );
        } else if (noBlock) {
          // The stop is only queued: nothing below runs until systemd says
          // the app is at rest. A slow stop is a refusal, and the caller
          // tries again; no file is removed under a stopping app.
          const end = now() + TEARDOWN_STOP_WAIT_MS;
          for (;;) {
            const { r, props } = showUnit(appName);
            if (r.code === 0 && isProvablyNotRunning(props)) break;
            if (now() >= end)
              throw new AppSupervisorError(
                "supervisor_failed",
                APP_STILL_STOPPING,
              );
            sleep(TEARDOWN_STOP_POLL_MS);
          }
        }
        // 2. Disable. Only the narrow "there is no such unit" case is
        //    tolerated. Any other failure leaves an enabled symlink behind, and
        //    deleting the unit file under it gives systemd a dangling wants/
        //    entry to complain about on every reload from then on.
        const disabled = host.run(systemctl("disable", unit));
        if (disabled.code !== 0 && !isMissingUnit(disabled)) {
          throw failed(
            "the app's unit could not be disabled",
            disabled.stderr || disabled.stdout,
          );
        }
        // 3. Only now, with the app known not to be running, remove what
        //    isomux generated.
        stage("the app's generated files could not be removed", () => {
          host.removeFile(unitPath(appName));
          host.removeFile(launcherPath(appName));
          // The token's plaintext goes with them. Its hash is revoked by the
          // delete handler; removing the file here is what makes the pair
          // disappear together even if that revoke is retried.
          host.removeFile(tokenEnvPath(appName));
          host.removeFile(memoryMarkerPath(appName));
          host.removeFile(readyFilePath(launcherPath(appName)));
          if (options.ownsSecretsFile) host.removeFile(secretsEnvPath(appName));
        });
        must(
          systemctl("daemon-reload"),
          "systemd could not unload the app's unit",
        );
        // A unit that came to rest in `failed` stays listed until its state is
        // reset, so without this the app lingers in `systemctl --user
        // list-units` after its files are gone - the exact thing the delete is
        // supposed to have finished. A unit that never failed answers non-zero
        // here, which is why it is tolerated.
        tolerate(systemctl("reset-failed", unit));
        // 4. The promise, restated after everything: a SUCCESSFUL query saying
        //    not-found or not-running. `unknown` from a failed query does not
        //    reach this - assertNotRunning refuses to read it that way.
        assertNotRunning(
          appName,
          "the app is still running after its unit was removed",
          "the app was NOT deleted",
        );
        // Only on the way out clean: the app is gone, so its remembered
        // failure has nothing left to describe. Clear it before the reusable
        // name can describe a replacement registration.
        startErrors.delete(appName);
      } finally {
        // On every exit, including the throwing ones: systemd may well have
        // changed before the step that failed, so a cached read from before is
        // stale either way.
        invalidate();
      }
    },

    removeFiles(appName) {
      comesBack.delete(appName);
      try {
        stage("the app's generated files could not be removed", () => {
          host.removeFile(unitPath(appName));
          host.removeFile(
            join(host.unitDir, "default.target.wants", unitName(appName)),
          );
          host.removeFile(launcherPath(appName));
          host.removeFile(tokenEnvPath(appName));
          host.removeFile(memoryMarkerPath(appName));
          if (options.ownsSecretsFile) host.removeFile(secretsEnvPath(appName));
        });
        startErrors.delete(appName);
      } finally {
        invalidate();
      }
    },

    start(appName) {
      remember(appName, () => {
        refuseUnsafeStart(appName);
        try {
          clearStartLimit(appName);
          must(job("start", unitName(appName)), "the app could not be started");
          noteComesBack(appName, noBlock);
        } finally {
          // In a finally, not after the call: systemctl can change state and
          // still exit non-zero, so a cached read is stale on the failure path
          // exactly as much as on the success path.
          invalidate();
        }
      });
    },

    // NOT wrapped in remember: a stop is something somebody asked for, so it
    // neither produces a start error nor clears one. An app that failed and was
    // then stopped on purpose should still be able to say why it failed.
    // Done also when systemd says that it has no such unit and that nothing
    // runs: a move took the unit away, or the install never wrote one.
    stop(appName, { queue } = {}) {
      try {
        const r = host.run(job("stop", unitName(appName), queue));
        if (r.code !== 0) {
          const { props } = showUnit(appName);
          if (
            props?.get("LoadState") !== "not-found" ||
            !["inactive", "failed"].includes(props.get("ActiveState") ?? "")
          )
            throw failed("the app could not be stopped", r.stderr || r.stdout);
        }
        comesBack.delete(appName);
      } finally {
        invalidate();
      }
    },

    restart(appName, { queue = false } = {}) {
      remember(appName, () => {
        refuseUnsafeStart(appName);
        try {
          clearStartLimit(appName);
          must(
            job("restart", unitName(appName), queue),
            "the app could not be restarted",
          );
          noteComesBack(appName, noBlock || queue);
        } finally {
          invalidate();
        }
      });
    },

    states(appNames) {
      const fresh = now() - cachedAt < cacheMs;
      if (fresh && appNames.every((n) => cache.has(n))) {
        const hit = new Map<string, AppRuntime>();
        for (const n of appNames) hit.set(n, cache.get(n)!);
        return hit;
      }
      const read = readStates(appNames);
      // Replaces rather than merges: entries read at different moments are not
      // one snapshot, and the cache is meant to be one.
      cache.clear();
      for (const [n, runtime] of read) cache.set(n, runtime);
      cachedAt = now();
      return read;
    },

    ...(host.answers ? { answers: () => host.answers!() } : {}),

    provablyNotRunning(appName) {
      return isProvablyNotRunning(showUnit(appName).props);
    },

    unitIsolationCurrent(app) {
      const unit = host.readFile(unitPath(app.name));
      if (!unit) return true;
      if (!isIsolated(app)) return !isSandboxUnit(unit);
      if (!isSandboxUnit(unit)) return false;
      // The whole line: an update can change what the runner must be told.
      try {
        return (
          execStartOf(unit) === sandboxExec(sandboxFor(app)).split("\n")[1]
        );
      } catch {
        // Refused now: the caller stops the app for that reason.
        return true;
      }
    },

    sandboxCommand(app) {
      return sandboxArgs(sandboxFor(app));
    },

    isolationActive(appName) {
      const r = host.run(
        systemctl("show", unitName(appName), ISOLATION_PROOF_PROPERTIES),
      );
      if (r.code !== 0) return false;
      const id = activeInvocation(r.stdout, unitName(appName));
      if (id === null) return false;
      const ready = host.readFile(readyFilePath(launcherPath(appName)));
      return ready?.trim() === id;
    },

    logs(appName, lines) {
      const n = Math.max(1, Math.min(APP_LOG_LINES_MAX, Math.trunc(lines)));
      const r = host.run([
        "journalctl",
        "--user",
        "-u",
        unitName(appName),
        "-n",
        String(n),
        "--no-pager",
        "--output=short-iso",
      ]);
      if (r.code !== 0) {
        throw failed("the app's logs could not be read", r.stderr || r.stdout);
      }
      const out = r.stdout.split("\n");
      while (out.length > 0 && out[out.length - 1] === "") out.pop();
      let hit: AppRuntime["memoryLimitHit"];
      try {
        if (host.readCgroupFile)
          hit = readStates([appName]).get(appName)?.memoryLimitHit;
      } catch {
        // A member's host throws when their runner stops answering. The lines
        // are already here, so they are returned without the sign.
      }
      if (hit)
        out.push(
          (hit.stopped
            ? `Isomux: this app's last stop was at its memory limit of ${hit.limitMb} MB.`
            : `Isomux: since it started, this app waited ${hit.stalledSeconds} s for memory at its limit of ${hit.limitMb} MB, which makes it slow.`) +
            ` To raise the limit: PATCH /api/apps/${appName} with memoryMb.`,
        );
      return out;
    },

    // is-enabled prints one line per unit and exits 0 when any is enabled,
    // so the exit code says nothing per unit: read the lines. Only "enabled"
    // starts at boot here ("static" and "indirect" have no install of ours).
    // An answer without one line per unit (no bus) throws.
    enabledApps(appNames) {
      if (appNames.length === 0) return [];
      const r = host.run(
        systemctl("is-enabled", ...appNames.map((n) => unitName(n))),
      );
      const lines = r.stdout.split("\n").filter((l) => l.trim() !== "");
      if (lines.length !== appNames.length)
        throw failed(
          "the apps' enabled state could not be read",
          r.stderr || r.stdout,
        );
      return appNames.filter((_, i) => lines[i].trim() === "enabled");
    },

    enable(appName) {
      must(
        systemctl("enable", unitName(appName)),
        "the app could not be enabled",
      );
    },

    disable(appName) {
      must(
        systemctl("disable", unitName(appName)),
        "the app could not be disabled",
      );
    },
  };
}
