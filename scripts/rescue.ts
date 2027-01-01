// The rescue host command (task cdd7883d): see the office's state, lock it
// down and get it back when it is down or under attack. It reads the state
// root directly and needs no running office and no model.
//
//   bun run rescue status                       exit 0 healthy, 1 down, 2 locked
//   bun run rescue lockdown [--stop] [--reason <text>]
//   bun run rescue unlock
//   bun run rescue restart
//   bun run rescue export [dir]
//   bun run rescue rollback                     prints the steps on a checkout
//   bun run rescue report [file] [--note <text>]
//   bun run rescue agent [--cli claude|codex] [dir]   a coding agent on a fresh export
//
// Exit 64: wrong usage, or it is not clear which office is meant
// (stateRootRefusal, and a _step that changes the office without ISOMUX_HOME).
//
// Self-hosted user-unit installs run it as the office's own user, and it does
// every step itself. Root installs run the root-owned wrapper
// /usr/local/sbin/isomux-rescue (scripts/rescue-root.sh) instead: no code from
// the checkout runs as root, so the wrapper does the root steps (the root
// marker, systemctl, the kills, the journal) and runs this file as the service
// user only for the steps that write the state root:
//
//   _step state-marker --reason <text> --by <who>   write <state>/LOCKDOWN
//   _step remove-state-marker                       quarantine, then remove the marker
//   _step audit lockdown|unlock [--reason <text>]   only while the unit is down
//   _step lock-effects                              the lock's effects on the state and the apps (--stop)
//   _step quarantine                                the credentials only (a lock without --stop)
//   _step report <file>|- [--journal-stdin] [--release <tag>] [--previous <tag>]
//         [--update-result <text>] [--note <text>]
//
// Lockdown order: marker, stop, wait inactive, audit, kill leftovers, then
// with --stop the lock effects (quarantine, move, exports, apps stopped and
// disabled) and disable. Without --stop the user flow does the same and
// starts the office; the root wrapper moves only the credentials aside
// (quarantine) and starts the locked office, whose boot applies the rest,
// also to an isolated member's apps. A cut at any point leaves the office
// stopped or locked.

import {
  closeSync,
  constants,
  existsSync,
  openSync,
  readdirSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import {
  LOCK_MARKER_FILE,
  LOCKED_READY_BODY,
  ROOT_MARKER_DIR,
  quarantineCredentials,
  readLockState,
  type LockdownApps,
  unlockStateMarker,
  writeStateMarker,
} from "../server/lockdown.ts";
import { RESCUE_ACTOR, recordLockAudit } from "../server/lockdown-audit.ts";
import { lockdownApps } from "../server/lockdown-apps.ts";
import {
  applyLockEffects,
  type LockEffectsResult,
} from "../server/locked-office.ts";
import {
  MOVE_STATE_FILE,
  moveBootMode,
  readMoveState,
} from "../server/office-move.ts";
import {
  endMoveInForLockdown,
  moveInHalfSwapped,
} from "../server/office-move-in-lock.ts";
import { createAppRegistry } from "../server/app-registry.ts";
import { memberOsUserStateAt } from "../server/member-os-users.ts";
import {
  createAppSupervisor,
  createSystemdHost,
} from "../server/app-supervisor.ts";
import { prospectiveRealPath, resolveBackupDir } from "../server/backup.ts";
import { unitPrefixFor } from "../server/office-units.ts";
import { exportOffice } from "../server/office-export.ts";
import { buildIncidentReport } from "../server/office-report.ts";
import { readOwnChanges } from "../server/own-changes.ts";
import { CALVER_RELEASE_RE } from "../server/version.ts";
import {
  endLeftovers,
  findLeftovers,
  readProcesses,
  type ProcessInfo,
} from "../server/office-leftovers.ts";
import type { OwnChanges } from "../shared/types.ts";
import {
  newestStart,
  type StartError,
  type StartReport,
} from "./start-error.ts";

export { findLeftovers, type ProcessInfo };

/** File names a coding agent loads as instructions from a folder it reads,
 *  lower case. The agent folder's office/ holds none of them under its own
 *  name; scripts/rescue-root.sh keeps the same list. */
export const INSTRUCTION_FILE_NAMES = [
  "claude.md",
  "claude.local.md",
  "agents.md",
  "agents.override.md",
];

/** Renames every file under `dir` whose name is in INSTRUCTION_FILE_NAMES
 *  (any case) with a "_" prefix. Returns the new paths. */
export function renameInstructionFiles(dir: string): string[] {
  const renamed: string[] = [];
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (
        entry.isFile() &&
        INSTRUCTION_FILE_NAMES.includes(entry.name.toLowerCase())
      ) {
        let target = join(folder, `_${entry.name}`);
        while (existsSync(target))
          target = join(folder, `_${basename(target)}`);
        renameSync(path, target);
        renamed.push(target);
      }
    }
  };
  walk(dir);
  return renamed;
}

/** Whether an app of `owner` runs under the office's own user manager, as
 *  the office's app router decides it (server/app-supervisor-router.ts): no
 *  owner, or an owner with no OS user of their own in the member OS user
 *  record of `stateRoot` (server/member-os-users.ts). Unlike the router, a
 *  record that does not parse counts as the office's (fail closed for a
 *  lock: a stop of a unit the office's manager does not have does nothing). */
export function officeAppOwner(
  stateRoot: string,
): (owner: string | null | undefined) => boolean {
  const stateOf = memberOsUserStateAt(stateRoot);
  return (owner) => stateOf(owner).kind !== "isolated";
}

/** The office's apps as a lock stops and disables them, read from
 *  `stateRoot` (never the module STATE_ROOT): its app registry, and the
 *  systemd supervisor with the unit prefix of that root, whose systemctl
 *  calls go through `host`. An isolated member's apps are left out: they are
 *  units of their own user manager, which root stops at lockdown --stop
 *  (scripts/rescue-root.sh), and a locked boot through their runner. */
export function hostLockdownApps(
  stateRoot: string,
  home: string,
  host: Pick<RescueHost, "systemctl">,
): LockdownApps {
  const root = resolve(stateRoot);
  const registry = createAppRegistry({ dir: join(root, "apps") });
  const supervisor = createAppSupervisor({
    unitPrefix: unitPrefixFor(root, root === join(home, ".isomux")),
    host: {
      ...createSystemdHost(),
      // The supervisor runs systemctl only, for the calls a lock makes.
      run: (argv) => {
        if (argv[0] !== "systemctl")
          return { code: 127, stdout: "", stderr: `not run: ${argv[0]}` };
        return { ...host.systemctl(argv.slice(1)), stderr: "" };
      },
    },
  });
  const officeApp = officeAppOwner(root);
  return lockdownApps(supervisor, {
    list: () => registry.list().filter((app) => officeApp(app.userId)),
  });
}

/** The backup folder of the office at `stateRoot`, as server/backup.ts
 *  resolves it: ISOMUX_BACKUP_DIR, the office's setting, or the folder next
 *  to the state root. */
export function backupDirOf(stateRoot: string): string {
  let setting: string | null = null;
  try {
    const config = JSON.parse(
      readFileSync(join(stateRoot, "office-config.json"), "utf8"),
    ) as { backupDir?: unknown };
    if (typeof config.backupDir === "string" && isAbsolute(config.backupDir))
      setting = config.backupDir;
  } catch {
    // No setting: the default folder.
  }
  return resolveBackupDir(
    process.env.ISOMUX_BACKUP_DIR || undefined,
    setting,
    stateRoot,
  ).dir;
}

/** The brief with RESCUE_COMMAND replaced by `prefix`, taken literally. */
export function agentBrief(template: string, prefix: string): string {
  return template.replaceAll("RESCUE_COMMAND", () => prefix);
}

const UPDATE_CONF = "/etc/isomux/update.conf";
const AGENT_CLIS = ["claude", "codex"];
const AGENT_PROMPT = "Read report.md and tell me what is wrong.";
const AGENT_NOTICE =
  "The agent sends what it reads to its model provider. If that provider may be part of the problem, use the other rescue commands instead.";
const agentClosing = (folder: string) =>
  `${folder} holds a copy of the office's content: delete it when you are done.`;
const STOP_TIMEOUT_MS = 60_000;
const READY_TIMEOUT_MS = 90_000;
const REPORT_JOURNAL_LINES = 200;
// Enough to hold a whole start, also of a crash loop.
const START_JOURNAL_LINES = 1000;

export interface RescueConfig {
  stateRoot: string;
  /** The folder ISOMUX_HOME names, absolute; null when unset or blank. */
  envStateRoot: string | null;
  /** STATE_ROOT and the conf file that sets it; null when none does. */
  confStateRoot: { path: string; file: string } | null;
  serviceName: string;
  serviceKind: "system" | "user";
  deploymentKind: "git" | "container";
  serviceUser: string | null;
  baseUrl: string;
  rootMarkerDir: string;
  /** The updater's status dir (installed-release, outcome), when known. */
  statusDir: string | null;
  /** REPO_URL: where the updates come from. */
  repoUrl?: string | null;
}

// KEY=VALUE lines, never sourced: a value is text, whatever it holds.
function parseConf(text: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of text.split("\n")) {
    const match = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (match) values.set(match[1], match[2].replace(/^(["'])(.*)\1$/, "$2"));
  }
  return values;
}

/** /etc/isomux/update.conf when present (`readFile` returns null when not),
 *  else ISOMUX_HOME or ~/.isomux, the user unit "isomux" and port 4000. */
export function loadRescueConfig(
  env: Record<string, string | undefined>,
  readFile: (path: string) => string | null,
  home: string,
): RescueConfig {
  const file = env.ISOMUX_RESCUE_CONF || UPDATE_CONF;
  const text = readFile(file);
  const conf = text === null ? null : parseConf(text);
  const get = (key: string) => conf?.get(key) || null;
  // Read as the office reads it (resolveStateRoot in server/config.ts).
  const envHome = env.ISOMUX_HOME?.trim();
  const envStateRoot = envHome ? resolve(envHome) : null;
  const confRoot = get("STATE_ROOT");
  return {
    stateRoot: confRoot ?? envStateRoot ?? join(home, ".isomux"),
    envStateRoot,
    confStateRoot: confRoot === null ? null : { path: confRoot, file },
    serviceName: get("SERVICE_NAME") ?? "isomux",
    serviceKind: conf
      ? get("SERVICE_KIND") === "user"
        ? "user"
        : "system"
      : "user",
    deploymentKind:
      get("DEPLOYMENT_KIND") === "container" ? "container" : "git",
    serviceUser: get("SERVICE_USER"),
    baseUrl: get("BASE_URL") ?? "http://127.0.0.1:4000",
    rootMarkerDir: env.ISOMUX_RESCUE_ROOT_MARKER_DIR || ROOT_MARKER_DIR,
    statusDir: get("STATUS_DIR"),
    repoUrl: get("REPO_URL"),
  };
}

/** What rescue does to the host. Tests pass a fake. */
export interface RescueHost {
  systemctl(args: string[]): { code: number; stdout: string };
  /** The unit's last log lines; "json": one JSON object per line. */
  journal(lines: number, format?: "json"): string;
  readyz(baseUrl: string): Promise<{ status: number; body: string } | null>;
  processes(): ProcessInfo[];
  kill(pid: number, signal: "SIGTERM" | "SIGKILL"): void;
  selfPid: number;
  /** The text of /proc/self/cgroup. */
  selfCgroup: string;
  /** The uid of the split agent user, when split.json names one. */
  splitAgentUid: number | null;
  /** The uid that runs the office (the service user, or this user). */
  officeUid: number;
  diskFree(path: string): number | null;
  /** The checkout's branch and the commit HEAD was on before its last move
   *  (git reflog HEAD@{1}), for the manual rollback steps. */
  checkoutPosition(): { branch: string | null; previousCommit: string | null };
  /** All of stdin: the journal the root wrapper pipes to the report step. */
  readStdin(): Promise<string>;
  now(): Date;
  sleep(ms: number): Promise<void>;
  /** This user's home: the agent folder's default parent. */
  home: string;
  /** The checkout this file runs from, for the commands in the agent brief. */
  checkoutDir: string;
  /** Whether stdin is a terminal. */
  isTty(): boolean;
  /** The path of a command on this user's PATH, or null. */
  which(name: string): string | null;
  /** Runs an interactive command in `cwd` on this terminal; its exit code. */
  spawnCli(argv: string[], cwd: string): Promise<number>;
  /** The text of scripts/rescue-agent.md. */
  readBrief(): string;
}

export interface RescueOutput {
  log(line: string): void;
  err(line: string): void;
}

// " with 11 own commits and 14 files not committed"
function ownChangesText({ commits, files }: OwnChanges): string {
  const parts = [
    ...(commits ? [`${commits} own commit${commits === 1 ? "" : "s"}`] : []),
    ...(files ? [`${files} file${files === 1 ? "" : "s"} not committed`] : []),
  ];
  return ` with ${parts.join(" and ")}`;
}

// What status says about the newest start of an office that is down.
function startLines(start: StartReport): [string, string][] {
  const when = (at: number) => new Date(at).toISOString();
  const text = ({ at, error, where }: StartError) =>
    `${error}${where ? ` (${where})` : ""}, ${when(at)}`;
  switch (start.kind) {
    case "failed":
      return [
        [
          "Start error",
          start.cause
            ? text(start.cause)
            : `not clear from the log; the last start failed at ${when(start.at)}`,
        ],
      ];
    case "running":
      return [
        ["Start", "running now, but the office does not answer yet"],
        ...(start.before
          ? [["Start before", text(start.before)] as [string, string]]
          : []),
      ];
    case "stopped":
    case "none":
      return [];
  }
}

/** Whether this process runs inside the office unit's own cgroup, where
 *  stopping the unit would end it mid-lockdown. */
export function insideOfficeUnit(
  cgroupText: string,
  serviceName: string,
): boolean {
  const unit = `${serviceName}.service`;
  return cgroupText
    .split("\n")
    .some((line) =>
      line.split(":").slice(2).join(":").split("/").includes(unit),
    );
}

interface Args {
  positional: string[];
  stop: boolean;
  noJournal: boolean;
  reason: string;
  by: string;
  note: string;
  /** Root passes the releases and the updater's result: the service user
   *  cannot read the updater's folder. */
  release: string | null;
  previous: string | null;
  updateResult: string | null;
  journalStdin: boolean;
  cli: string | null;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    positional: [],
    stop: false,
    noJournal: false,
    reason: "",
    by: "host",
    note: "",
    release: null,
    previous: null,
    updateResult: null,
    journalStdin: false,
    cli: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--stop") args.stop = true;
    else if (a === "--no-journal") args.noJournal = true;
    else if (a === "--reason" && i + 1 < argv.length) args.reason = argv[++i];
    else if (a === "--by" && i + 1 < argv.length) args.by = argv[++i];
    else if (a === "--note" && i + 1 < argv.length) args.note = argv[++i];
    else if (a === "--release" && i + 1 < argv.length) args.release = argv[++i];
    else if (a === "--previous" && i + 1 < argv.length)
      args.previous = argv[++i];
    else if (a === "--update-result" && i + 1 < argv.length)
      args.updateResult = argv[++i];
    else if (a === "--journal-stdin") args.journalStdin = true;
    else if (a === "--cli" && i + 1 < argv.length) args.cli = argv[++i];
    else args.positional.push(a);
  }
  return args;
}

const USAGE = [
  "usage: bun run rescue <command>",
  "  status                             the office's state; exit 0 healthy, 1 down, 2 locked",
  "  lockdown [--stop] [--reason <text>] lock the office and revoke every sign-in and token",
  "  unlock                             remove the lock and start the office",
  "  restart                            restart the office and wait until it answers",
  "  export [dir]                       write a readable copy of the office's content to dir",
  "  rollback                           print the steps back to the version this checkout ran before",
  "  report [file] [--note <text>]      write an incident report for Isomux support",
  "  agent [--cli claude|codex] [dir]   start a coding agent on a fresh export and incident report",
];

/** Why no command may run: ISOMUX_HOME and the conf name different folders,
 *  so a command would act on another office than the caller named. Null when
 *  they agree or only one is set. */
function stateRootRefusal(config: RescueConfig): string | null {
  const { envStateRoot, confStateRoot } = config;
  if (envStateRoot === null || confStateRoot === null) return null;
  const { path, file } = confStateRoot;
  if (prospectiveRealPath(envStateRoot) === prospectiveRealPath(resolve(path)))
    return null;
  return `Nothing was done: ISOMUX_HOME is ${envStateRoot}, but STATE_ROOT in ${file} is ${path}. To act on the office at ${path}, unset ISOMUX_HOME.`;
}

/** Runs one subcommand. Returns the exit code. */
export async function runRescue(
  argv: string[],
  config: RescueConfig,
  host: RescueHost,
  out: RescueOutput,
): Promise<number> {
  const args = parseArgs(argv);
  const [command, ...rest] = args.positional;
  const r = new Rescue(config, host, out);
  const commands = new Map<string, () => number | Promise<number>>([
    ["status", () => r.status(args)],
    ["lockdown", () => r.lockdown(args)],
    ["unlock", () => r.unlock()],
    ["restart", () => r.restart()],
    ["export", () => r.export(rest[0] ?? null)],
    ["rollback", () => r.rollback()],
    ["report", () => r.report(rest[0] ?? null, args)],
    ["agent", () => r.agent(rest[0] ?? null, args)],
    [
      "_step",
      () => {
        // The root wrapper names the dir it made for the service user.
        if (rest[0] === "export") return r.export(rest[1] ?? null);
        if (rest[0] === "report") return r.report(rest[1] ?? null, args);
        return r.step(rest, args);
      },
    ],
  ]);
  const run = commands.get(command ?? "");
  if (run === undefined) {
    for (const line of USAGE) out.err(line);
    return command === undefined || command === "help" ? 0 : 64;
  }
  const refusal = stateRootRefusal(config);
  if (refusal !== null) {
    out.err(refusal);
    return 64;
  }
  return await run();
}

class Rescue {
  constructor(
    private config: RescueConfig,
    private host: RescueHost,
    private out: RescueOutput,
  ) {}

  private svc(...args: string[]): { code: number; stdout: string } {
    return this.host.systemctl(
      this.config.serviceKind === "user" ? ["--user", ...args] : args,
    );
  }

  private unitState(): string {
    return (
      this.svc("is-active", this.config.serviceName).stdout.trim() || "unknown"
    );
  }

  private unitEnabled(): boolean {
    return this.svc("is-enabled", this.config.serviceName).code === 0;
  }

  // ExecMainPID keeps the last main pid after the stop.
  private officePid(): number {
    const value = this.svc(
      "show",
      "-p",
      "ExecMainPID",
      "--value",
      this.config.serviceName,
    ).stdout.trim();
    const pid = Number(value.replace(/^ExecMainPID=/, ""));
    return Number.isSafeInteger(pid) ? pid : 0;
  }

  private async waitInactive(): Promise<boolean> {
    const deadline = +this.host.now() + STOP_TIMEOUT_MS;
    for (;;) {
      const state = this.unitState();
      if (state !== "active" && state !== "deactivating") return true;
      if (+this.host.now() >= deadline) return false;
      await this.host.sleep(500);
    }
  }

  private async waitReady(): Promise<{ status: number; body: string } | null> {
    const deadline = +this.host.now() + READY_TIMEOUT_MS;
    for (;;) {
      const ready = await this.host.readyz(this.config.baseUrl);
      if (ready?.status === 200) return ready;
      if (+this.host.now() >= deadline) return null;
      await this.host.sleep(1_000);
    }
  }

  // The full flows stop and start the unit themselves: a user unit only. A
  // root install runs the root wrapper; a container runs it on the host.
  private refuseFullFlow(): boolean {
    if (this.config.deploymentKind === "container") {
      this.out.err(
        "This office runs in a container: run isomux-rescue as root on the host.",
      );
      return true;
    }
    if (this.config.serviceKind === "system") {
      this.out.err(
        "This office runs as a system service: run sudo isomux-rescue instead.",
      );
      return true;
    }
    if (insideOfficeUnit(this.host.selfCgroup, this.config.serviceName)) {
      this.out.err(
        "This shell runs inside the office, and stopping the office would end it. Run it from a login shell on the office's machine.",
      );
      return true;
    }
    return false;
  }

  private async killLeftovers(): Promise<number[]> {
    const uids = [this.host.officeUid];
    if (this.host.splitAgentUid !== null) uids.push(this.host.splitAgentUid);
    return await endLeftovers({
      officePid: this.officePid(),
      uids,
      selfPid: this.host.selfPid,
      processes: () => this.host.processes(),
      kill: (pid, signal) => this.host.kill(pid, signal),
      sleep: (ms) => this.host.sleep(ms),
    });
  }

  async lockdown(args: Args): Promise<number> {
    if (this.refuseFullFlow()) return 1;
    const { stateRoot, serviceName } = this.config;
    const reason = args.reason;
    writeStateMarker(stateRoot, { reason, by: args.by, now: this.host.now() });
    this.out.log("Locked: the office will not start unlocked.");
    this.svc("stop", serviceName);
    if (!(await this.waitInactive())) {
      this.out.err(
        `The office did not stop within ${STOP_TIMEOUT_MS / 1000} s. It stays locked; run lockdown again.`,
      );
      return 1;
    }
    this.audit("lockdown", reason);
    const killed = await this.killLeftovers();
    if (killed.length > 0)
      this.out.log(`Ended ${killed.length} office process(es) left running.`);
    const effects = this.lockEffects();
    if (effects.revoked)
      this.out.log(
        "Revoked every sign-in, API token, invite, browser extension pairing and computer pairing.",
      );
    if (args.stop) {
      this.svc("disable", serviceName);
      this.out.log("The office is stopped and stays stopped after a reboot.");
    } else {
      this.svc("start", serviceName);
      const ready = await this.waitReady();
      this.out.log(
        ready
          ? "The office is up and shows only a locked page."
          : "The office did not answer yet. It stays locked; check it with: bun run rescue status",
      );
    }
    this.out.log(
      "Provider keys and connection tokens are kept but unused while locked. Rotate them at the provider if they may have leaked.",
    );
    this.out.log("To unlock: bun run rescue unlock");
    return 0;
  }

  async unlock(): Promise<number> {
    if (this.refuseFullFlow()) return 1;
    const { stateRoot, serviceName, rootMarkerDir } = this.config;
    const stateMarker = join(stateRoot, LOCK_MARKER_FILE);
    const others = readLockState(stateRoot, rootMarkerDir).markers.filter(
      (m) => m.path !== stateMarker,
    );
    if (others.length > 0) {
      this.out.err(
        `${others[0].path} locks this office, and only root can remove it: run sudo isomux-rescue unlock.`,
      );
      return 1;
    }
    if (!this.unlockState()) return 1;
    this.audit("unlock", "");
    if (!this.unitEnabled()) this.svc("enable", "--now", serviceName);
    else if (this.unitState() === "active") this.svc("restart", serviceName);
    else this.svc("start", serviceName);
    const ready = await this.waitReady();
    this.out.log(
      ready
        ? "Unlocked: the office is up."
        : "Unlocked, but the office did not answer yet: check it with bun run rescue status.",
    );
    this.out.log(
      "Every sign-in was revoked by the lock. Owners sign in again with the owner sign-in recovery (isomux.com/docs/access-and-invites).",
    );
    return ready ? 0 : 1;
  }

  // The audit row of the lock or the unlock. None on a half-swapped home:
  // opening its database can destroy the old office's rows.
  private audit(kind: "lockdown" | "unlock", reason: string): void {
    if (moveInHalfSwapped(this.host.home)) {
      this.out.log(
        "Not written to the audit log: a move into this office stopped halfway.",
      );
      return;
    }
    recordLockAudit(this.config.stateRoot, kind, {
      actor: RESCUE_ACTOR,
      reason,
      now: this.host.now(),
    });
  }

  // Ends a move into this office and moves the credentials aside, again for a
  // lock whose effects did not run, then removes the state marker
  // (unlockStateMarker). A failure keeps the marker: the office stays locked.
  private unlockState(): boolean {
    const { stateRoot } = this.config;
    try {
      if (existsSync(join(stateRoot, LOCK_MARKER_FILE)))
        endMoveInForLockdown({ stateRoot, home: this.host.home });
      unlockStateMarker(stateRoot, this.host.now());
    } catch (err) {
      this.out.err(
        `Could not revoke the sign-ins from before the lock, so the office stays locked: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
    this.sayMoved();
    return true;
  }

  // After the unlock, an office that moved shows only the move page
  // (killMoveForLockdown): say why, and how it starts here again.
  private sayMoved(): void {
    const { stateRoot, rootMarkerDir } = this.config;
    try {
      if (moveBootMode(stateRoot, { rootMarkerDir }) !== "move") return;
      const { current } = readMoveState(stateRoot, this.host.now());
      if (current?.state === "moved")
        this.out.log(
          `This office moved to ${current.newOrigin}. To start it here too, enter the move code on the page it shows.`,
        );
      else if (!current)
        this.out.log(
          `Isomux cannot read whether this office moved, so the office stays closed. If it moved, leave it closed, or it runs on both machines. If it did not move, delete ${join(stateRoot, MOVE_STATE_FILE)} and restart the office.`,
        );
    } catch (err) {
      this.out.err(
        `Could not check whether this office moved: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async restart(): Promise<number> {
    this.svc("restart", this.config.serviceName);
    const ready = await this.waitReady();
    if (!ready) {
      this.out.err(
        `The office did not answer within ${READY_TIMEOUT_MS / 1000} s. See: bun run rescue status`,
      );
      return 1;
    }
    this.out.log(
      ready.body.trim() === LOCKED_READY_BODY.trim()
        ? "The office is up and locked."
        : "The office is up.",
    );
    return 0;
  }

  async status(args: Args, out: RescueOutput = this.out): Promise<number> {
    const { stateRoot, serviceName, rootMarkerDir, statusDir } = this.config;
    const unit = this.unitState();
    const enabled = this.unitEnabled();
    const ready =
      unit === "active" ? await this.host.readyz(this.config.baseUrl) : null;
    const lock = readLockState(stateRoot, rootMarkerDir);
    const lockedBody =
      ready?.status === 200 && ready.body.trim() === LOCKED_READY_BODY.trim();
    const say = (label: string, value: string) =>
      out.log(`${label.padEnd(14)} ${value}`);
    say("Service", `${serviceName}: ${unit}${enabled ? "" : ", disabled"}`);
    say(
      "Ready check",
      ready
        ? `HTTP ${ready.status} ${JSON.stringify(ready.body.trim())}`
        : "no answer",
    );
    if (lock.locked)
      for (const m of lock.markers)
        say(
          "Locked",
          m.marker
            ? `by ${m.marker.by} since ${m.marker.since}${m.marker.reason ? `: ${m.marker.reason}` : ""} (${m.path})`
            : `${m.path} (unreadable: it still locks)`,
        );
    else say("Locked", "no");
    // Root passes the release: the service user cannot read its folder.
    const version =
      args.release !== null && CALVER_RELEASE_RE.test(args.release)
        ? args.release
        : statusDir
          ? readText(join(statusDir, "installed-release"))
          : null;
    const own = await readOwnChanges(
      this.host.checkoutDir,
      this.config.repoUrl ?? null,
    );
    say(
      "Version",
      (version ?? own?.release ?? "unknown") + (own ? ownChangesText(own) : ""),
    );
    const outcome = readText("/var/lib/isomux-update-public/outcome.json");
    if (outcome) say("Last update", outcome.replace(/\s+/g, " "));
    const free = this.host.diskFree(stateRoot);
    if (free !== null) say("Disk free", `${(free / 1e9).toFixed(1)} GB`);
    say("Last backup", newestBackup(stateRoot) ?? "none found");
    if (unit !== "active") {
      const uids = [this.host.officeUid];
      if (this.host.splitAgentUid !== null) uids.push(this.host.splitAgentUid);
      const officePid = this.officePid();
      const left =
        officePid > 0
          ? findLeftovers(this.host.processes(), {
              officePid,
              uids,
              selfPid: this.host.selfPid,
            })
          : [];
      say("Left running", left.length ? left.join(" ") : "none");
    }
    const down = unit !== "active" || ready?.status !== 200;
    if (args.journalStdin || !args.noJournal) {
      const text = args.journalStdin
        ? await this.host.readStdin()
        : down
          ? this.host.journal(START_JOURNAL_LINES, "json")
          : "";
      const start = newestStart(text);
      // A power cut ends a start with no line about it.
      const cut = start.kind === "running" && unit !== "active";
      if (down && !cut)
        for (const [label, value] of startLines(start)) say(label, value);
    }
    if (!args.noJournal) {
      out.log("");
      out.log("Last 50 log lines:");
      for (const line of this.host.journal(50).trimEnd().split("\n"))
        out.log(line);
    }
    if (lock.locked || lockedBody) return 2;
    return down ? 1 : 0;
  }

  /** Writes the export to dir, or to the default dir next to the state
   *  root. Exit 0 written, 1 refused or failed. */
  async export(dir: string | null): Promise<number> {
    const { stateRoot } = this.config;
    const now = this.host.now();
    const stamp = stampOf(now);
    const outDir = resolve(
      dir ??
        join(
          dirname(stateRoot),
          `${basename(stateRoot).replace(/^\./, "")}-export-${stamp}`,
        ),
    );
    let summary;
    try {
      summary = await exportOffice({ stateRoot, outDir, now });
    } catch (error) {
      this.out.err(`Export failed: ${(error as Error).message}`);
      return 1;
    }
    this.out.log(`Exported the office to ${summary.outDir}`);
    this.out.log(
      `${summary.rooms} rooms, ${summary.agents} agents, ${summary.sessions} conversations, ${summary.tasks} tasks, ${summary.files} files, ${Math.ceil(summary.bytes / (1024 * 1024))} MiB.`,
    );
    if (summary.skipped.length)
      this.out.log(
        `${summary.skipped.length} items could not be read; README.md lists them.`,
      );
    this.out.log("It holds every conversation in the office: keep it private.");
    return 0;
  }

  /** Fills a new folder with office/ (the export), report.md and the brief
   *  as AGENTS.md and CLAUDE.md, then starts the CLI there. */
  async agent(dir: string | null, args: Args): Promise<number> {
    // Every refusal comes before the first write.
    if (!this.host.isTty()) {
      this.out.err("agent needs a terminal: run it in an interactive shell.");
      return 1;
    }
    if (args.cli !== null && !AGENT_CLIS.includes(args.cli)) {
      this.out.err(`--cli takes ${AGENT_CLIS.join(" or ")}.`);
      return 1;
    }
    let cliPath: string | null = null;
    for (const name of args.cli === null ? AGENT_CLIS : [args.cli]) {
      cliPath = this.host.which(name);
      if (cliPath !== null) break;
    }
    if (cliPath === null) {
      this.out.err(
        `${args.cli ?? AGENT_CLIS.join(" or ")} is not installed for this user: install it, sign in, and run agent again.`,
      );
      return 1;
    }
    const folder = resolve(
      dir ?? join(this.host.home, `isomux-rescue-${stampOf(this.host.now())}`),
    );
    try {
      mkdirSync(folder, { mode: 0o700 });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      this.out.err(
        code === "EEXIST"
          ? `${folder} exists: name a folder that does not exist yet.`
          : `Could not make ${folder} (${code ?? "error"}).`,
      );
      return 1;
    }
    const quiet: RescueOutput = { log: () => {}, err: (l) => this.out.err(l) };
    const sub = new Rescue(this.config, this.host, quiet);
    if (
      (await sub.export(join(folder, "office"))) !== 0 ||
      (await sub.report(join(folder, "report.md"), args)) !== 0
    ) {
      this.out.err(`Could not fill ${folder}.`);
      rmSync(folder, { recursive: true, force: true });
      return 1;
    }
    renameInstructionFiles(join(folder, "office"));
    const brief = agentBrief(
      this.host.readBrief(),
      `cd ${shellQuote(this.host.checkoutDir)} && bun run rescue`,
    );
    for (const name of ["AGENTS.md", "CLAUDE.md"])
      writeFileSync(join(folder, name), brief, { mode: 0o600, flag: "wx" });
    this.out.log(AGENT_NOTICE);
    const code = await this.host.spawnCli([cliPath, AGENT_PROMPT], folder);
    this.out.log(agentClosing(folder));
    return code;
  }

  // A root or container install goes back through the updater, which only
  // root runs. A checkout follows main, not release tags, and can hold the
  // owner's own work: a git step made for them could lose it, so they get
  // the steps instead.
  rollback(): number {
    if (this.config.deploymentKind === "container") {
      this.out.err(
        "This office runs in a container: run isomux-rescue rollback as root on the host.",
      );
      return 1;
    }
    if (this.config.serviceKind === "system") {
      this.out.err(
        "This office runs as a system service: run sudo isomux-rescue rollback instead.",
      );
      return 1;
    }
    const { branch, previousCommit } = this.host.checkoutPosition();
    const unit = this.config.serviceName;
    const target = previousCommit ?? "<commit>";
    this.out.log(
      previousCommit
        ? `This checkout was on ${previousCommit} before its last pull, checkout or commit. To run that version again, from the checkout:`
        : "Git has no record of an earlier commit for this checkout. Pick one with git log, then, from the checkout:",
    );
    for (const step of [
      `systemctl --user stop ${unit}`,
      `git checkout ${target}`,
      "bun install",
      "bun run build:ui",
      `systemctl --user start ${unit}`,
    ])
      this.out.log(`  ${step}`);
    this.out.log(
      `To return, do the same with git checkout ${branch ?? "<your branch>"}. The office's data stays as the newer version left it.`,
    );
    return 1;
  }

  /** Writes the incident report to file, or to stdout for "-". Exit 0
   *  written, 1 refused. */
  async report(file: string | null, args: Args): Promise<number> {
    const { stateRoot, statusDir } = this.config;
    const now = this.host.now();
    const release = (value: string | null) =>
      value !== null && CALVER_RELEASE_RE.test(value) ? value : null;
    let outPath: string | null = null;
    if (file !== "-") {
      outPath = resolve(
        file ??
          join(
            dirname(stateRoot),
            `${basename(stateRoot).replace(/^\./, "")}-incident-${stampOf(now)}.md`,
          ),
      );
      const root = realOrSelf(stateRoot);
      const real = join(realOrSelf(dirname(outPath)), basename(outPath));
      if (real === root || real.startsWith(root + sep)) {
        this.out.err(
          `${outPath} is inside the office's state folder: pick a file outside it.`,
        );
        return 1;
      }
    }
    const status: string[] = [];
    await this.status(
      // The report reads stdin itself, and holds the log.
      { ...args, noJournal: true, journalStdin: false },
      { log: (line) => status.push(line), err: (line) => status.push(line) },
    );
    const journal = args.journalStdin
      ? await this.host.readStdin()
      : this.host.journal(REPORT_JOURNAL_LINES);
    const text = buildIncidentReport({
      stateRoot,
      now,
      statusLines: status,
      journal: journal.trim() ? journal : null,
      release:
        release(args.release) ??
        release(
          statusDir ? readText(join(statusDir, "installed-release")) : null,
        ),
      previousRelease:
        release(args.previous) ??
        release(
          statusDir ? readText(join(statusDir, "previous-release")) : null,
        ),
      updateResult: args.updateResult,
      note: args.note,
    });
    if (outPath === null) {
      this.out.log(text);
      return 0;
    }
    let fd: number;
    try {
      // A new file only: never one that exists, never through a link.
      fd = openSync(
        outPath,
        constants.O_WRONLY |
          constants.O_CREAT |
          constants.O_EXCL |
          constants.O_NOFOLLOW,
        0o600,
      );
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      this.out.err(
        code === "EEXIST"
          ? `${outPath} exists: name a file that does not exist yet.`
          : `Could not write ${outPath} (${code ?? "error"}).`,
      );
      return 1;
    }
    try {
      writeSync(fd, text);
    } finally {
      closeSync(fd);
    }
    this.out.log(`Wrote the incident report to ${outPath}`);
    this.out.log(
      "Read it before you send it: it holds log lines from the office.",
    );
    return 0;
  }

  // What a lock does to the state and the apps (applyLockEffects), here
  // because a lock with --stop starts no locked office to do it (task
  // 367596bc). Names the apps it could not stop or disable.
  private lockEffects(): LockEffectsResult {
    const { stateRoot } = this.config;
    const result = applyLockEffects({
      stateRoot,
      home: this.host.home,
      apps: hostLockdownApps(stateRoot, this.host.home, this.host),
      exportBaseDir: backupDirOf(stateRoot),
      now: this.host.now(),
    });
    if (result.appsUnknown)
      this.out.err(
        "Could not check the office's apps: they may still run, or start again after a reboot.",
      );
    if (result.appsLeft.length > 0)
      this.out.err(
        `These apps may still run, or start again after a reboot: ${result.appsLeft.join(", ")}`,
      );
    return result;
  }

  // The root wrapper's steps, run as the service user.
  step(rest: string[], args: Args): number {
    // The wrapper always names the state folder: without it, the step came
    // from somewhere else, and may be meant for another office.
    if (this.config.envStateRoot === null) {
      this.out.err(
        "Nothing was done: ISOMUX_HOME is not set. This step is only for isomux-rescue, which sets it.",
      );
      return 64;
    }
    const { stateRoot } = this.config;
    const now = this.host.now();
    switch (rest[0]) {
      case "state-marker":
        writeStateMarker(stateRoot, { reason: args.reason, by: args.by, now });
        return 0;
      case "remove-state-marker":
        return this.unlockState() ? 0 : 1;
      case "audit":
        if (rest[1] !== "lockdown" && rest[1] !== "unlock") break;
        this.audit(rest[1], args.reason);
        return 0;
      case "lock-effects":
        this.lockEffects();
        return 0;
      case "quarantine": {
        const moved = quarantineCredentials(stateRoot, now);
        if (moved.dir) this.out.log(moved.dir);
        return 0;
      }
    }
    this.out.err(`unknown step: ${rest.join(" ")}`);
    return 64;
  }
}

/** `text` as one shell word: as is when it is plain, else single-quoted. */
function shellQuote(text: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(text)
    ? text
    : `'${text.replaceAll("'", "'\\''")}'`;
}

// 20261106-100000, for default file names.
function stampOf(now: Date): string {
  return now.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
}

function realOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8").trim() || null;
  } catch {
    return null;
  }
}

// The newest backup in the office's backup folder.
function newestBackup(stateRoot: string): string | null {
  const dir = backupDirOf(stateRoot);
  try {
    const files = readdirSync(dir).filter((f) =>
      /^isomux-.*\.tar\.gz$/.test(f),
    );
    if (files.length === 0) return null;
    const newest = files
      .map((f) => ({ f, t: statSync(join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t)[0];
    return `${join(dir, newest.f)} (${new Date(newest.t).toISOString()})`;
  } catch {
    return null;
  }
}

function splitAgentUid(stateRoot: string): number | null {
  try {
    const raw = JSON.parse(
      readFileSync(join(stateRoot, "split.json"), "utf8"),
    ) as { agentUid?: unknown };
    return typeof raw.agentUid === "number" ? raw.agentUid : null;
  } catch {
    return null;
  }
}

function productionHost(config: RescueConfig): RescueHost {
  const run = (cmd: string[]) => {
    const r = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" });
    return { code: r.exitCode ?? 1, stdout: r.stdout.toString() };
  };
  return {
    systemctl: (args) => run(["systemctl", ...args]),
    journal: (lines, format) =>
      run([
        "journalctl",
        ...(config.serviceKind === "user" ? ["--user"] : []),
        "-u",
        config.serviceName,
        "-n",
        String(lines),
        "--no-pager",
        ...(format ? ["-o", format] : []),
      ]).stdout,
    readyz: async (baseUrl) => {
      try {
        const res = await fetch(`${baseUrl}/readyz`, {
          signal: AbortSignal.timeout(5_000),
        });
        return { status: res.status, body: await res.text() };
      } catch {
        return null;
      }
    },
    processes: readProcesses,
    kill: (pid, signal) => process.kill(pid, signal),
    selfPid: process.pid,
    selfCgroup: readText("/proc/self/cgroup") ?? "",
    splitAgentUid: splitAgentUid(config.stateRoot),
    officeUid: process.getuid?.() ?? -1,
    diskFree: (path) => {
      try {
        const s = statfsSync(path);
        return s.bavail * s.bsize;
      } catch {
        return null;
      }
    },
    checkoutPosition: () => {
      const git = (...args: string[]) => {
        const r = Bun.spawnSync(["git", ...args], {
          stdout: "pipe",
          stderr: "ignore",
        });
        return r.exitCode === 0 ? r.stdout.toString().trim() || null : null;
      };
      const previous = git("rev-parse", "-q", "--verify", "HEAD@{1}");
      return {
        branch: git("symbolic-ref", "-q", "--short", "HEAD"),
        previousCommit:
          previous && /^[0-9a-f]{40}$/.test(previous) ? previous : null,
      };
    },
    readStdin: () => Bun.stdin.text(),
    now: () => new Date(),
    sleep: (ms) => Bun.sleep(ms),
    home: homedir(),
    checkoutDir: resolve(import.meta.dir, ".."),
    isTty: () => process.stdin.isTTY === true,
    which: (name) => Bun.which(name),
    spawnCli: async (argv, cwd) =>
      await Bun.spawn(argv, {
        cwd,
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      }).exited,
    readBrief: () =>
      readFileSync(join(import.meta.dir, "rescue-agent.md"), "utf8"),
  };
}

if (import.meta.main) {
  // No code from the checkout runs as root: the service user can edit it.
  if (process.getuid?.() === 0) {
    console.error(
      "rescue does not run as root. On a root install run isomux-rescue; otherwise run it as the office's user.",
    );
    process.exit(1);
  }
  const config = loadRescueConfig(
    process.env,
    (path) => (existsSync(path) ? readFileSync(path, "utf8") : null),
    homedir(),
  );
  const code = await runRescue(
    process.argv.slice(2),
    config,
    productionHost(config),
    {
      log: (line) => console.log(line),
      err: (line) => console.error(line),
    },
  );
  process.exit(code);
}
