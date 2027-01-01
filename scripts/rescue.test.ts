// The rescue host command (task cdd7883d) on a user-unit install, where it
// does every step itself. The host is a fake: systemctl keeps a unit state
// and runs hooks at stop and start, the process table is a list, kills are
// recorded. The state root and the root-marker dir are temp dirs; the audit
// rows are read back from the real office.sqlite the command writes.

import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createAppRegistry } from "../server/app-registry.ts";
import {
  createAuditStore,
  OFFICE_DATABASE,
  openOfficeDatabase,
} from "../server/audit-store.ts";
import { RESCUE_ACTOR } from "../server/lockdown-audit.ts";
import {
  LOCK_MARKER_FILE,
  LOCKDOWN_APPS_FILE,
  LOCKDOWN_DISABLED_APPS_FILE,
  LOCKDOWN_DIR_PREFIX,
  QUARANTINED_FILES,
  ROOT_MARKER_FILE,
  lockMarkerBody,
  writeStateMarker,
} from "../server/lockdown.ts";
import { EXPORTS_SUBDIR } from "../server/office-export-jobs.ts";
import {
  filesUnder,
  writeCredentials,
} from "../server/test-support/credential-files.ts";
import { MEMBER_OS_USERS_FILE } from "../server/member-os-users.ts";
import {
  markMoveDone,
  markMoveLocked,
  mintMoveCode,
  MOVE_CANCELLED_FILE,
  MOVE_IN_DIR,
  MOVE_IN_STATE_FILE,
  MOVE_LOCK_MARKER,
  MOVE_STATE_FILE,
  moveBootMode,
  parseMoveCode,
  redeemMoveCode,
} from "../server/office-move.ts";
import {
  MOVE_IN_STAGE,
  MOVE_IN_SWAP_FILE,
} from "../server/office-move-stage.ts";
import {
  runMoveInSwapAtBoot,
  writeMoveInSwapFile,
} from "../server/office-move-swap.ts";
import { unitNameFor, unitPrefixFor } from "../server/office-units.ts";
import {
  INSTRUCTION_FILE_NAMES,
  agentBrief,
  loadRescueConfig,
  renameInstructionFiles,
  runRescue,
  type ProcessInfo,
  type RescueConfig,
  type RescueHost,
} from "./rescue.ts";

const NOW = new Date("2026-11-06T10:00:00.000Z");
const OFFICE_UID = 1001;
const AGENT_UID = 3000;
// The unit's main pid: every process the office started carries it in
// ISOMUX_OFFICE_PID (server/stop-reap.ts).
const OFFICE_PID = 4242;
const OUTSIDE_CGROUP = "0::/user.slice/user-1001.slice/session-3.scope\n";

let dir = "";
// A lock empties the owner exports in the backup folder, which
// ISOMUX_BACKUP_DIR fixes; an agent shell may inherit the live office's. Each
// bed pins it to its own temp dir (task 367596bc).
const savedBackupDir = process.env.ISOMUX_BACKUP_DIR;
afterEach(() => {
  if (savedBackupDir === undefined) delete process.env.ISOMUX_BACKUP_DIR;
  else process.env.ISOMUX_BACKUP_DIR = savedBackupDir;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

interface AppUnit {
  active: boolean;
  enabled: boolean;
}

interface Bed {
  config: RescueConfig;
  stateRoot: string;
  /** ISOMUX_BACKUP_DIR for this bed. */
  backupDir: string;
  /** The office's apps, by name: their units in the fake user manager. */
  apps: Record<string, AppUnit>;
  /** Every systemctl call about an app unit (never in `calls`). */
  appCalls: string[][];
  /** Calls about app-like units the office never installed. */
  strangerUnits: string[];
  host: RescueHost;
  unit: { active: boolean; enabled: boolean };
  /** Every systemctl call, flags included. */
  calls: string[][];
  /** The systemctl verbs in order, flags dropped. */
  verbs(): string[];
  killed: number[];
  out: { log: string[]; err: string[] };
  /** What the hooks saw at each stop and start. */
  seen: {
    stop: { marker: boolean; lockdownAudits: number }[];
    start: { marker: boolean; lockdownAudits: number }[];
  };
  run(argv: string[]): Promise<number>;
}

const VERBS = new Set([
  "stop",
  "start",
  "restart",
  "enable",
  "disable",
  "is-active",
  "is-enabled",
  "show",
  "reset-failed",
  "daemon-reload",
]);

function auditRows(
  stateRoot: string,
): { actor_kind: string; operation: string; record: string }[] {
  const path = join(stateRoot, "office.sqlite");
  if (!existsSync(path)) return [];
  const db = new Database(path, { readonly: true });
  try {
    const table = db
      .query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='audit'",
      )
      .get();
    if (!table) return [];
    return db
      .query(
        "SELECT actor_kind, operation, record FROM audit ORDER BY sequence",
      )
      .all() as { actor_kind: string; operation: string; record: string }[];
  } finally {
    db.close();
  }
}

function lockdownAudits(stateRoot: string): number {
  return auditRows(stateRoot).filter((r) => r.operation === "office.lockdown")
    .length;
}

function bed(
  opts: {
    active?: boolean;
    enabled?: boolean;
    selfCgroup?: string;
    processes?: ProcessInfo[];
    /** /readyz answers while the unit is active (default: per the marker). */
    readyz?: () => { status: number; body: string } | null;
    /** Runs at each start, before the unit is active. */
    onStart?: () => void;
    /** The state root's name in the home: ".isomux" is the default root. */
    stateName?: string;
    /** Registered apps and their units. */
    apps?: Record<string, AppUnit>;
    /** Apps whose unit refuses to disable. */
    refuseDisable?: string[];
    /** The owner (user id) of an app; the others have none. */
    owners?: Record<string, string>;
  } = {},
): Bed {
  dir = mkdtempSync(join(tmpdir(), "rescue-test-"));
  const stateRoot = join(dir, opts.stateName ?? "state");
  const etc = join(dir, "etc");
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(etc, { recursive: true });
  const backupDir = join(dir, "backup");
  process.env.ISOMUX_BACKUP_DIR = backupDir;
  // The units the office installed: its own rule for this state root.
  const apps: Record<string, AppUnit> = { ...(opts.apps ?? {}) };
  const prefix = unitPrefixFor(stateRoot, opts.stateName === ".isomux");
  const appOfUnit = new Map(
    Object.keys(apps).map((name) => [unitNameFor(prefix, name), name]),
  );
  if (Object.keys(apps).length > 0) {
    const registry = createAppRegistry({
      dir: join(stateRoot, "apps"),
      probePort: () => true,
    });
    for (const name of Object.keys(apps))
      registry.register({
        name,
        command: "true",
        cwd: dir,
        userId: opts.owners?.[name] ?? null,
        username: null,
        createdBy: "test",
      });
  }
  const appCalls: string[][] = [];
  const strangerUnits: string[] = [];
  // The fake user manager's answer about app units, as systemd 255 gives it.
  const appSystemctl = (
    args: string[],
  ): { code: number; stdout: string } | null => {
    const units = args.filter((a) => a.startsWith("isomux-app-"));
    if (units.length === 0) return null;
    appCalls.push([...args]);
    for (const u of units) if (!appOfUnit.has(u)) strangerUnits.push(u);
    const unit = (u: string) => {
      const name = appOfUnit.get(u);
      return name === undefined ? undefined : apps[name];
    };
    const verb = args.find((a) => VERBS.has(a)) ?? "";
    switch (verb) {
      case "show":
        return {
          code: 0,
          stdout: units
            .map((u) => {
              const a = unit(u);
              return `Id=${u}\nLoadState=${a ? "loaded" : "not-found"}\nActiveState=${a?.active ? "active" : "inactive"}\nSubState=x\nNRestarts=0\n`;
            })
            .join("\n"),
        };
      case "is-enabled": {
        const lines = units.map((u) => {
          const a = unit(u);
          return a ? (a.enabled ? "enabled" : "disabled") : "not-found";
        });
        return {
          code: lines.includes("enabled") ? 0 : 1,
          stdout: lines.map((l) => `${l}\n`).join(""),
        };
      }
      case "stop":
      case "start":
      case "enable":
      case "disable": {
        const a = unit(units[0]);
        if (!a) return { code: 1, stdout: "" };
        if (
          verb === "disable" &&
          (opts.refuseDisable ?? []).includes(appOfUnit.get(units[0]) ?? "")
        )
          return { code: 1, stdout: "" };
        if (verb === "stop" || verb === "start") a.active = verb === "start";
        else a.enabled = verb === "enable";
        return { code: 0, stdout: "" };
      }
      default:
        return { code: 0, stdout: "" };
    }
  };
  const unit = { active: opts.active ?? true, enabled: opts.enabled ?? true };
  const calls: string[][] = [];
  const killed: number[] = [];
  const out = { log: [] as string[], err: [] as string[] };
  const seen: Bed["seen"] = { stop: [], start: [] };
  let clock = +NOW;
  const markerNow = () => existsSync(join(stateRoot, LOCK_MARKER_FILE));
  const onStop = () => {
    seen.stop.push({
      marker: markerNow(),
      lockdownAudits: lockdownAudits(stateRoot),
    });
    // The server writes its sessions from memory as it shuts down.
    if (unit.active) writeFileSync(join(stateRoot, "sessions.json"), "flushed");
    unit.active = false;
  };
  const onStart = () => {
    opts.onStart?.();
    seen.start.push({
      marker: markerNow(),
      lockdownAudits: lockdownAudits(stateRoot),
    });
    unit.active = true;
  };
  // As the root wrapper starts it: ISOMUX_HOME names the state root.
  const config: RescueConfig = {
    stateRoot,
    envStateRoot: stateRoot,
    confStateRoot: null,
    serviceName: "isomux",
    serviceKind: "user",
    deploymentKind: "git",
    serviceUser: null,
    baseUrl: "http://127.0.0.1:4000",
    rootMarkerDir: etc,
    statusDir: null,
  };
  const host: RescueHost = {
    systemctl(args) {
      const forApp = appSystemctl(args);
      if (forApp) return forApp;
      calls.push([...args]);
      const verb = args.find((a) => VERBS.has(a)) ?? "";
      const now = args.includes("--now");
      switch (verb) {
        case "is-active":
          return unit.active
            ? { code: 0, stdout: "active\n" }
            : { code: 3, stdout: "inactive\n" };
        case "is-enabled":
          return unit.enabled
            ? { code: 0, stdout: "enabled\n" }
            : { code: 1, stdout: "disabled\n" };
        case "show": {
          const value = args.join(" ").includes("ExecMainPID")
            ? OFFICE_PID
            : unit.active
              ? OFFICE_PID
              : 0;
          const name = args.join(" ").includes("ExecMainPID")
            ? "ExecMainPID"
            : "MainPID";
          return {
            code: 0,
            stdout: args.includes("--value")
              ? `${value}\n`
              : `${name}=${value}\n`,
          };
        }
        case "stop":
          onStop();
          return { code: 0, stdout: "" };
        case "start":
          onStart();
          return { code: 0, stdout: "" };
        case "restart":
          if (unit.active) onStop();
          onStart();
          return { code: 0, stdout: "" };
        case "enable":
          unit.enabled = true;
          if (now) onStart();
          return { code: 0, stdout: "" };
        case "disable":
          unit.enabled = false;
          if (now) onStop();
          return { code: 0, stdout: "" };
        default:
          return { code: 0, stdout: "" };
      }
    },
    journal: () => "journal line\n",
    readyz: async () => {
      if (!unit.active) return null;
      if (opts.readyz) return opts.readyz();
      return markerNow()
        ? { status: 200, body: "locked\n" }
        : { status: 200, body: "ok\n" };
    },
    processes: () => opts.processes ?? [],
    kill: (pid) => {
      killed.push(pid);
    },
    selfPid: 500,
    selfCgroup: opts.selfCgroup ?? OUTSIDE_CGROUP,
    splitAgentUid: AGENT_UID,
    officeUid: OFFICE_UID,
    diskFree: () => 50e9,
    checkoutPosition: () => ({ branch: null, previousCommit: null }),
    readStdin: async () => "",
    now: () => new Date(clock),
    sleep: async (ms) => {
      clock += ms;
    },
    // The agent subcommand's host (slice 5); its tests replace these.
    home: dir,
    checkoutDir: dir,
    isTty: () => false,
    which: () => null,
    spawnCli: async () => 0,
    readBrief: () => "",
  };
  return {
    config,
    stateRoot,
    backupDir,
    apps,
    appCalls,
    strangerUnits,
    host,
    unit,
    calls,
    verbs: () =>
      calls
        .map((c) => c.find((a) => VERBS.has(a)) ?? "")
        .filter((v) => !["is-active", "is-enabled", "show"].includes(v)),
    killed,
    out,
    seen,
    run: (argv) =>
      runRescue(argv, config, host, {
        log: (line) => out.log.push(line),
        err: (line) => out.err.push(line),
      }),
  };
}

const NEW_ORIGIN = "https://new.example.com";

/** An office locked for its move ("move"), or one that moved to NEW_ORIGIN. */
function seedMove(stateRoot: string, state: "move" | "moved"): void {
  const { code } = mintMoveCode(stateRoot, {
    origin: "https://old.example.com",
    by: "Morgan",
    now: NOW,
  });
  const box = {
    release: "v2026.11.12",
    commit: "a".repeat(40),
    homePath: "/home/isomux",
    stateRoot: "/home/isomux/.isomux",
  };
  const paired = redeemMoveCode(stateRoot, {
    token: parseMoveCode(code)!.token,
    newBox: box,
    ours: box,
    now: NOW,
  });
  if (!paired.ok) throw new Error(JSON.stringify(paired));
  markMoveLocked(stateRoot, { preflightId: "pf-1", now: NOW });
  if (state === "moved")
    markMoveDone(stateRoot, {
      manifestId: "m-1",
      newOrigin: NEW_ORIGIN,
      now: NOW,
    });
}

function seedCredentials(stateRoot: string): void {
  writeCredentials(stateRoot, (name) => `before ${name}`);
}

/** Every credential file that ended in a lockdown dir, by name: content. */
function quarantined(stateRoot: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const d of readdirSync(stateRoot).filter((n) =>
    n.startsWith(LOCKDOWN_DIR_PREFIX),
  ))
    for (const name of filesUnder(join(stateRoot, d)))
      found[name] = readFileSync(join(stateRoot, d, name), "utf8");
  return found;
}

const proc = (
  pid: number,
  ppid: number,
  uid: number,
  officePid: number | null,
): ProcessInfo => ({
  pid,
  ppid,
  uid,
  env: officePid === null ? {} : { ISOMUX_OFFICE_PID: String(officePid) },
});

describe("lockdown", () => {
  test("marks, stops, audits, ends this office's leftovers only, moves the credentials aside after the stop's flush, and starts the office locked", async () => {
    const b = bed({
      processes: [
        // Escaped the unit's group (a tmux an agent started): a leftover.
        proc(600, 1, OFFICE_UID, OFFICE_PID),
        // An agent of the split agent user: a leftover too.
        proc(604, 1, AGENT_UID, OFFICE_PID),
        // Another office of the same user (a scratch office): not ours.
        proc(601, 1, OFFICE_UID, 9999),
        // Another user's process that carries the marker: not ours.
        proc(602, 1, 2000, OFFICE_PID),
        // The user's own shell, no marker.
        proc(603, 1, OFFICE_UID, null),
        // Rescue itself, run from a shell that escaped the office's group:
        // never itself or an ancestor.
        proc(300, 1, OFFICE_UID, OFFICE_PID),
        proc(400, 300, OFFICE_UID, OFFICE_PID),
        proc(500, 400, OFFICE_UID, OFFICE_PID),
      ],
    });
    seedCredentials(b.stateRoot);
    const code = await b.run(["lockdown", "--reason", "leaked PAT"]);
    if (code !== 0) console.error(b.out);

    const verbs = b.verbs();
    expect({
      code,
      // Stopped once, then started (locked) at the end.
      firstStop: verbs.indexOf("stop"),
      lastIsStart: ["start", "restart"].includes(verbs[verbs.length - 1]),
      unit: { ...b.unit },
      // The marker came first: a cut after the stop leaves a locked office.
      // The audit came while the unit was down: one writer on office.sqlite.
      atStop: b.seen.stop[0],
      atStart: b.seen.start[b.seen.start.length - 1],
      killed: [...new Set(b.killed)].sort(),
    }).toEqual({
      code: 0,
      firstStop: 0,
      lastIsStart: true,
      unit: { active: true, enabled: true },
      atStop: { marker: true, lockdownAudits: 0 },
      atStart: { marker: true, lockdownAudits: 1 },
      killed: [600, 604],
    });

    // The sessions the server flushed at its stop are the ones moved aside.
    for (const name of QUARANTINED_FILES)
      expect(existsSync(join(b.stateRoot, name))).toBe(false);
    expect(quarantined(b.stateRoot)).toEqual({
      "sessions.json": "flushed",
      "api-tokens.json": "before api-tokens.json",
      "invites.json": "before invites.json",
      "browser-connections.json": "before browser-connections.json",
      "computers.json": "before computers.json",
      "company-sign-in/client-secret": "before company-sign-in/client-secret",
      "company-sign-in/refresh-tokens.json":
        "before company-sign-in/refresh-tokens.json",
    });

    const marker = JSON.parse(
      readFileSync(join(b.stateRoot, LOCK_MARKER_FILE), "utf8"),
    );
    expect(marker).toMatchObject({ reason: "leaked PAT" });
    const audits = auditRows(b.stateRoot);
    expect(audits.map((r) => [r.actor_kind, r.operation])).toEqual([
      ["admin_cli", "office.lockdown"],
    ]);
    expect(audits[0].record).toContain("leaked PAT");
  });

  test("--stop leaves the unit stopped and disabled, still marked, audited and with the credentials moved", async () => {
    const b = bed();
    seedCredentials(b.stateRoot);
    const code = await b.run([
      "lockdown",
      "--stop",
      "--reason",
      "hole in HTTP",
    ]);
    expect({
      code,
      unit: { ...b.unit },
      starts: b.seen.start.length,
      marker: existsSync(join(b.stateRoot, LOCK_MARKER_FILE)),
      moved: Object.keys(quarantined(b.stateRoot)).sort(),
      audits: auditRows(b.stateRoot).map((r) => r.operation),
    }).toEqual({
      code: 0,
      unit: { active: false, enabled: false },
      starts: 0,
      marker: true,
      moved: [...QUARANTINED_FILES].sort(),
      audits: ["office.lockdown"],
    });
  });

  // `systemctl stop` ends every process in the unit's group, rescue too, so
  // run from an office terminal or agent shell it would die between the
  // stop and the quarantine.
  for (const [where, cgroup] of [
    [
      "the user unit itself",
      "0::/user.slice/user-1001.slice/user@1001.service/app.slice/isomux.service\n",
    ],
    [
      "a sub-group of the user unit",
      "0::/user.slice/user-1001.slice/user@1001.service/app.slice/isomux.service/agent-7.scope\n",
    ],
    ["the system unit", "0::/system.slice/isomux.service\n"],
  ] as const) {
    test(`refuses to run inside the office unit's group (${where}), before it marks or stops anything`, async () => {
      const b = bed({ selfCgroup: cgroup });
      seedCredentials(b.stateRoot);
      const code = await b.run(["lockdown", "--reason", "x"]);
      expect({
        refused: code !== 0,
        said: b.out.err.length > 0,
        verbs: b.verbs(),
        marker: existsSync(join(b.stateRoot, LOCK_MARKER_FILE)),
        unit: { ...b.unit },
      }).toEqual({
        refused: true,
        said: true,
        verbs: [],
        marker: false,
        unit: { active: true, enabled: true },
      });
    });
  }

  test("a group whose name only starts like the office unit's is outside it", async () => {
    const b = bed({
      selfCgroup:
        "0::/user.slice/user-1001.slice/user@1001.service/app.slice/isomux-rescue-1.scope\n",
    });
    const code = await b.run(["lockdown", "--reason", "x"]);
    expect({
      code,
      marker: existsSync(join(b.stateRoot, LOCK_MARKER_FILE)),
    }).toEqual({ code: 0, marker: true });
  });
});

// A lock with --stop starts no locked office, so the host command does the
// lock's effects itself, and every lock disables the app units so a reboot
// does not start them (task 367596bc).
describe("lockdown: the lock's effects at the host", () => {
  function effectsBed(opts: Parameters<typeof bed>[0] = {}) {
    const b = bed({
      apps: {
        board: { active: true, enabled: true },
        idle: { active: false, enabled: true },
        off: { active: false, enabled: false },
      },
      ...opts,
    });
    seedCredentials(b.stateRoot);
    seedMove(b.stateRoot, "move");
    mkdirSync(join(b.backupDir, EXPORTS_SUBDIR), { recursive: true });
    writeFileSync(
      join(b.backupDir, EXPORTS_SUBDIR, "office-export.zip"),
      "zip",
    );
    return b;
  }

  const record = (stateRoot: string, file: string): string[] | null =>
    existsSync(join(stateRoot, file))
      ? (
          JSON.parse(readFileSync(join(stateRoot, file), "utf8")) as string[]
        ).sort()
      : null;

  const effects = (b: Bed) => ({
    apps: b.apps,
    strangerUnits: b.strangerUnits,
    stopped: record(b.stateRoot, LOCKDOWN_APPS_FILE),
    disabled: record(b.stateRoot, LOCKDOWN_DISABLED_APPS_FILE),
    move: [MOVE_STATE_FILE, MOVE_LOCK_MARKER].filter((f) =>
      existsSync(join(b.stateRoot, f)),
    ),
    exports: readdirSync(join(b.backupDir, EXPORTS_SUBDIR)),
    moved: Object.keys(quarantined(b.stateRoot)).sort(),
  });

  const done = {
    apps: {
      board: { active: false, enabled: false },
      idle: { active: false, enabled: false },
      off: { active: false, enabled: false },
    },
    strangerUnits: [],
    stopped: ["board"],
    disabled: ["board", "idle"],
    move: [],
    exports: [],
    moved: [...QUARANTINED_FILES].sort(),
  };

  // The default state root's units are isomux-app-<name>.service; any other
  // root's carry a digest of its path. The command must name the office's.
  for (const [args, stateName] of [
    [["lockdown", "--stop", "--reason", "x"], "state"],
    [["lockdown", "--reason", "x"], ".isomux"],
  ] as const) {
    test(`${args.slice(0, -2).join(" ")} (state root ${stateName}) stops the office's apps and disables their units, enabled ones only, ends the office move and empties the owner exports`, async () => {
      const b = effectsBed({ stateName });
      const code = await b.run([...args]);
      if (code !== 0) console.error(b.out);
      expect({ code, ...effects(b) }).toEqual({ code: 0, ...done });
      if (stateName === ".isomux")
        expect(
          b.appCalls.some((c) => c.includes("isomux-app-board.service")),
        ).toBe(true);
    });
  }

  test("an app unit that does not disable is named, and the lock still stops and disables the office", async () => {
    const b = effectsBed({ refuseDisable: ["board"] });
    const code = await b.run(["lockdown", "--stop", "--reason", "x"]);
    const said = [...b.out.log, ...b.out.err];
    expect({
      code,
      unit: { ...b.unit },
      board: b.apps.board,
      idle: b.apps.idle,
      named: said.some((l) => l.includes("board")),
      idleNamed: said.some((l) => l.includes("idle")),
    }).toEqual({
      code: 0,
      unit: { active: false, enabled: false },
      board: { active: false, enabled: true },
      idle: { active: false, enabled: false },
      named: true,
      idleNamed: false,
    });
  });

  test("an app registry that does not read is said, and the lock still revokes, stops and disables the office", async () => {
    const b = bed();
    seedCredentials(b.stateRoot);
    mkdirSync(join(b.stateRoot, "apps"), { recursive: true });
    writeFileSync(join(b.stateRoot, "apps", "apps.json"), "{");
    const code = await b.run(["lockdown", "--stop", "--reason", "x"]);
    expect({
      code,
      unit: { ...b.unit },
      moved: Object.keys(quarantined(b.stateRoot)).sort(),
      // Which apps run is not known: the lock must say so, not stay quiet.
      said: b.out.err.length > 0,
    }).toEqual({
      code: 0,
      unit: { active: false, enabled: false },
      moved: [...QUARANTINED_FILES].sort(),
      said: true,
    });
  });

  test("the root step lock-effects does the same effects with no unit change, names an app it could not disable, and exits 0", async () => {
    const b = effectsBed({ active: false, refuseDisable: ["idle"] });
    const code = await b.run(["_step", "lock-effects"]);
    const said = [...b.out.log, ...b.out.err];
    expect({
      code,
      ...effects(b),
      named: said.some((l) => l.includes("idle")),
      verbs: b.verbs(),
    }).toEqual({
      code: 0,
      ...done,
      apps: { ...done.apps, idle: { active: false, enabled: true } },
      // A disable that throws can still have worked, so its name stays.
      disabled: ["board", "idle"],
      named: true,
      verbs: [],
    });
  });

  // An isolated member's app is a unit of their own user manager, never of
  // the office's: the lock stops it through their runner (a locked boot) or
  // their manager (root, lockdown --stop). The host step must not stop,
  // disable or record it on the office's manager, where the first normal
  // boot would re-enable it (task 367596bc part 2).
  // New unit objects for each bed: the bed changes them in place.
  const owned = () => ({
    apps: {
      board: { active: true, enabled: true },
      plain: { active: true, enabled: true },
      iso: { active: true, enabled: true },
    },
    owners: { plain: "u-plain", iso: "u-iso" },
  });

  test("the root step lock-effects leaves out the apps of a member with an OS user of their own, and still stops, disables and records the office's, also those of a member without one", async () => {
    const b = effectsBed(owned());
    writeFileSync(
      join(b.stateRoot, MEMBER_OS_USERS_FILE),
      JSON.stringify({ "u-iso": { name: "mem-iso", uid: 60001 } }),
    );
    const isoUnit = unitNameFor(unitPrefixFor(b.stateRoot, false), "iso");
    const code = await b.run(["_step", "lock-effects"]);
    if (code !== 0) console.error(b.out);
    const e = effects(b);
    expect({
      code,
      apps: e.apps,
      stopped: e.stopped,
      disabled: e.disabled,
      isoCalls: b.appCalls.filter((c) => c.includes(isoUnit)),
    }).toEqual({
      code: 0,
      apps: {
        board: { active: false, enabled: false },
        plain: { active: false, enabled: false },
        iso: { active: true, enabled: true },
      },
      stopped: ["board", "plain"],
      disabled: ["board", "plain"],
      isoCalls: [],
    });
  });

  // Fail closed: a record that does not parse may hide an owner with no OS
  // user, whose app is a unit of the office's manager. Acting on it costs at
  // worst a call on a unit the office's manager does not have.
  test("a member OS user record that does not parse: the root step lock-effects treats every app as the office's", async () => {
    const b = effectsBed(owned());
    writeFileSync(join(b.stateRoot, MEMBER_OS_USERS_FILE), "{");
    const code = await b.run(["_step", "lock-effects"]);
    if (code !== 0) console.error(b.out);
    const e = effects(b);
    expect({
      code,
      apps: e.apps,
      stopped: e.stopped,
      disabled: e.disabled,
    }).toEqual({
      code: 0,
      apps: {
        board: { active: false, enabled: false },
        plain: { active: false, enabled: false },
        iso: { active: false, enabled: false },
      },
      stopped: ["board", "iso", "plain"],
      disabled: ["board", "iso", "plain"],
    });
  });
});

describe("unlock", () => {
  test("removes the marker, audits, and restarts a running locked office", async () => {
    const b = bed();
    writeStateMarker(b.stateRoot, { reason: "x", by: "host", now: NOW });
    const code = await b.run(["unlock"]);
    expect({
      code,
      marker: existsSync(join(b.stateRoot, LOCK_MARKER_FILE)),
      // The office came back after the marker went: it boots unlocked.
      atStart: b.seen.start.map((s) => s.marker),
      unit: { ...b.unit },
      audits: auditRows(b.stateRoot).map((r) => [r.actor_kind, r.operation]),
    }).toEqual({
      code: 0,
      marker: false,
      atStart: [false],
      unit: { active: true, enabled: true },
      audits: [["admin_cli", "office.unlock"]],
    });
  });

  test("enables and starts again an office that lockdown --stop disabled", async () => {
    const b = bed({ active: false, enabled: false });
    writeStateMarker(b.stateRoot, { reason: "x", by: "host", now: NOW });
    const code = await b.run(["unlock"]);
    expect({
      code,
      marker: existsSync(join(b.stateRoot, LOCK_MARKER_FILE)),
      atStart: b.seen.start.map((s) => s.marker),
      unit: { ...b.unit },
    }).toEqual({
      code: 0,
      marker: false,
      atStart: [false],
      unit: { active: true, enabled: true },
    });
  });
});

// After the unlock, an office that moved shows only the move page, and the
// operator reads why. "moved, cancelled" is a crash in the cancel by code: its
// record wins, also over a lock and an unlock.
describe("lockdown and unlock while the office moves", () => {
  const cases = [
    { name: "moved", boot: "move", origin: true, file: false },
    { name: "unreadable", boot: "move", origin: false, file: true },
    { name: "moved, cancelled", boot: "normal", origin: false, file: false },
    { name: "move", boot: "normal", origin: false, file: false },
  ] as const;

  function moveBed(name: (typeof cases)[number]["name"]) {
    const boots: string[] = [];
    const b = bed({
      onStart: () =>
        boots.push(
          moveBootMode(b.stateRoot, { rootMarkerDir: b.config.rootMarkerDir }),
        ),
    });
    seedMove(b.stateRoot, name === "move" ? "move" : "moved");
    if (name === "unreadable")
      writeFileSync(join(b.stateRoot, MOVE_STATE_FILE), "{not json");
    if (name === "moved, cancelled")
      writeFileSync(
        join(b.stateRoot, MOVE_CANCELLED_FILE),
        JSON.stringify({ at: NOW.toISOString() }),
      );
    // What the operator reads names the new office, or the file to delete.
    const said = () => {
      const lines = [...b.out.log, ...b.out.err];
      b.out.log.length = 0;
      b.out.err.length = 0;
      return {
        origin: lines.some((l) => l.includes(NEW_ORIGIN)),
        file: lines.some((l) => l.includes(join(b.stateRoot, MOVE_STATE_FILE))),
      };
    };
    return { b, boots, said };
  }

  for (const c of cases) {
    const says = c.origin
      ? "where the office is"
      : c.file
        ? "which file to delete"
        : "nothing of a move";
    test(`${c.name}: after the unlock the office boots "${c.boot}", and unlock says ${says}`, async () => {
      const { b, boots, said } = moveBed(c.name);
      expect(await b.run(["lockdown", "--reason", "x"])).toBe(0);
      said();
      const code = await b.run(["unlock"]);
      expect({ code, boots, ...said() }).toEqual({
        code: 0,
        boots: ["lockdown", c.boot],
        origin: c.origin,
        file: c.file,
      });
    });

    // The root wrapper's flow: its steps print to the operator's terminal.
    test(`${c.name}: the root steps leave the same boot, and say ${says}`, async () => {
      const { b, said } = moveBed(c.name);
      writeStateMarker(b.stateRoot, { reason: "x", by: "host", now: NOW });
      expect(await b.run(["_step", "lock-effects"])).toBe(0);
      said();
      const code = await b.run(["_step", "remove-state-marker"]);
      expect({
        code,
        ...said(),
        boot: moveBootMode(b.stateRoot, {
          rootMarkerDir: b.config.rootMarkerDir,
        }),
      }).toEqual({ code: 0, origin: c.origin, file: c.file, boot: c.boot });
    });
  }
});

// A lock from inside the office (POST /api/office/lockdown) writes the state
// marker and stops the office; a unit with Restart=on-failure, or no unit,
// leaves it stopped, so no locked boot moves the credentials aside. Unlock
// does it (task b1a56ba0): nothing mints a credential while the office is
// locked, so every credential file present at the unlock predates the lock.
describe("unlock moves aside the credentials a lock left", () => {
  const inRoot = (stateRoot: string) =>
    QUARANTINED_FILES.filter((n) => existsSync(join(stateRoot, n)));
  const unlockAudits = (stateRoot: string) =>
    auditRows(stateRoot).filter((r) => r.operation === "office.unlock").length;
  // The quarantine's directory name for NOW is taken by a dangling link:
  // existsSync says free, mkdir fails with EEXIST. The command's clock is
  // the host's, which is NOW until the first sleep.
  function breakQuarantine(stateRoot: string): string {
    const stamp = NOW.toISOString().replace(/[:.]/g, "-");
    const link = join(stateRoot, `${LOCKDOWN_DIR_PREFIX}${stamp}`);
    symlinkSync(join(dir, "nowhere"), link);
    return link;
  }

  test("a lock that no locked boot followed: the credentials are moved aside before the office starts, and the marker is gone", async () => {
    const atStart: string[][] = [];
    const b = bed({
      active: false,
      onStart: () => atStart.push(inRoot(b.stateRoot)),
    });
    seedCredentials(b.stateRoot);
    writeStateMarker(b.stateRoot, {
      reason: "suspected stolen session",
      by: "Ann",
      now: NOW,
    });
    const code = await b.run(["unlock"]);
    expect({
      code,
      atStart,
      marker: existsSync(join(b.stateRoot, LOCK_MARKER_FILE)),
      inRoot: inRoot(b.stateRoot),
      quarantined: quarantined(b.stateRoot),
      unit: { ...b.unit },
    }).toEqual({
      code: 0,
      atStart: [[]],
      marker: false,
      inRoot: [],
      quarantined: Object.fromEntries(
        QUARANTINED_FILES.map((n) => [n, `before ${n}`]),
      ),
      unit: { active: true, enabled: true },
    });
  });

  test("on an office with no lock marker, unlock moves nothing", async () => {
    const b = bed({ active: false });
    seedCredentials(b.stateRoot);
    const code = await b.run(["unlock"]);
    expect({
      code,
      // The condition of this test: unlock ran to the start.
      started: b.seen.start.length,
      inRoot: inRoot(b.stateRoot),
      dirs: readdirSync(b.stateRoot).filter((n) =>
        n.startsWith(LOCKDOWN_DIR_PREFIX),
      ),
    }).toEqual({
      code: 0,
      started: 1,
      inRoot: [...QUARANTINED_FILES],
      dirs: [],
    });
  });

  test("a quarantine that fails keeps the marker: no unlock audit, no start, exit non-zero", async () => {
    const b = bed({ active: false, enabled: false });
    seedCredentials(b.stateRoot);
    writeStateMarker(b.stateRoot, { reason: "x", by: "Ann", now: NOW });
    breakQuarantine(b.stateRoot);
    const code = await b.run(["unlock"]);
    expect({
      failed: code !== 0,
      // The owner reads why, not a stack trace.
      told: b.out.err.length > 0,
      marker: existsSync(join(b.stateRoot, LOCK_MARKER_FILE)),
      inRoot: inRoot(b.stateRoot),
      verbs: b.verbs(),
      unlockAudits: unlockAudits(b.stateRoot),
      unit: { ...b.unit },
    }).toEqual({
      failed: true,
      told: true,
      marker: true,
      inRoot: [...QUARANTINED_FILES],
      verbs: [],
      unlockAudits: 0,
      unit: { active: false, enabled: false },
    });
  });

  test("a root marker refuses the unlock before anything moves", async () => {
    const b = bed({ active: false });
    seedCredentials(b.stateRoot);
    writeStateMarker(b.stateRoot, { reason: "x", by: "Ann", now: NOW });
    writeFileSync(
      join(b.config.rootMarkerDir, ROOT_MARKER_FILE),
      lockMarkerBody(b.stateRoot, { reason: "x", by: "host", now: NOW }),
    );
    const code = await b.run(["unlock"]);
    expect({
      code,
      // The condition of this test: the root marker refused it.
      refused: b.out.err.some((l) =>
        l.includes(join(b.config.rootMarkerDir, ROOT_MARKER_FILE)),
      ),
      marker: existsSync(join(b.stateRoot, LOCK_MARKER_FILE)),
      inRoot: inRoot(b.stateRoot),
      verbs: b.verbs(),
    }).toEqual({
      code: 1,
      refused: true,
      marker: true,
      inRoot: [...QUARANTINED_FILES],
      verbs: [],
    });
  });

  // The root wrapper's unlock (both flows) calls this step before it starts
  // the office, so the wrapper itself needs no change.
  test("the root step remove-state-marker: no marker moves nothing; a failed quarantine keeps the marker and exits non-zero; then it moves the credentials and removes the marker", async () => {
    const b = bed({ active: false });
    seedCredentials(b.stateRoot);
    const noMarker = await b.run(["_step", "remove-state-marker"]);
    const afterNoMarker = inRoot(b.stateRoot);

    writeStateMarker(b.stateRoot, { reason: "x", by: "Ann", now: NOW });
    const link = breakQuarantine(b.stateRoot);
    const broken = await b.run(["_step", "remove-state-marker"]);
    const afterBroken = {
      marker: existsSync(join(b.stateRoot, LOCK_MARKER_FILE)),
      inRoot: inRoot(b.stateRoot),
    };

    rmSync(link);
    const fixed = await b.run(["_step", "remove-state-marker"]);
    expect({
      noMarker,
      afterNoMarker,
      brokenFailed: broken !== 0,
      afterBroken,
      fixed,
      marker: existsSync(join(b.stateRoot, LOCK_MARKER_FILE)),
      inRoot: inRoot(b.stateRoot),
      quarantined: quarantined(b.stateRoot),
      // A step never touches the unit: the wrapper starts it.
      verbs: b.verbs(),
    }).toEqual({
      noMarker: 0,
      afterNoMarker: [...QUARANTINED_FILES],
      brokenFailed: true,
      afterBroken: { marker: true, inRoot: [...QUARANTINED_FILES] },
      fixed: 0,
      marker: false,
      inRoot: [],
      quarantined: Object.fromEntries(
        QUARANTINED_FILES.map((n) => [n, `before ${n}`]),
      ),
      verbs: [],
    });
  });
});

// A move INTO the locked office (task 471fe723). What the lock does to it at
// each phase: server/office-move-in-lock.test.ts. Here: what the command does,
// and when.
describe("lockdown and unlock with a move into this office", () => {
  const swapFile = () => join(dir, MOVE_IN_DIR, MOVE_IN_SWAP_FILE);
  const stateFile = (b: Bed) => join(b.stateRoot, MOVE_IN_STATE_FILE);
  const stageRoot = () => join(dir, MOVE_IN_DIR, MOVE_IN_STAGE, "state");

  /** The old office answered done, and the restart did not come yet. */
  function swapWaits(b: Bed): void {
    const owner = (id: string, name: string) =>
      JSON.stringify({ [id]: { id, name, role: "owner", createdAt: 1 } });
    writeFileSync(join(b.stateRoot, "users.json"), owner("u-new", "Morgan"));
    writeFileSync(join(b.stateRoot, "office-id"), "aaaaaaaaaaaa");
    writeFileSync(
      stateFile(b),
      JSON.stringify({ phase: "swapping", session: "s", key: "k" }),
    );
    writeCredentials(stageRoot(), (name) => `old ${name}`);
    writeFileSync(join(stageRoot(), "users.json"), owner("u-old", "Riley"));
    writeMoveInSwapFile(dir, {
      inputs: {
        version: 1,
        home: dir,
        stateRoot: b.stateRoot,
        codeDir: null,
        backupDir: null,
        newOfficeUnit: null,
        oldOfficeUnit: null,
        ownerId: "u-new",
        units: [],
        report: {
          oldOrigin: "https://old.example.com",
          office: {
            release: "v2026.12.30",
            commit: "a".repeat(40),
            homePath: dir,
            stateRoot: b.stateRoot,
          },
          finishedAt: +NOW,
          by: { kind: "member", id: "u-new", name: "Morgan" },
          excluded: [],
          secretCount: 0,
          missing: [],
        },
      },
      ops: null,
    });
  }

  /** Each boot runs the swap, as the office does; `kinds` holds the ends. */
  function swapBed(opts: Parameters<typeof bed>[0] = {}) {
    const kinds: string[] = [];
    const b: Bed = bed({
      ...opts,
      onStart: () =>
        kinds.push(
          runMoveInSwapAtBoot({
            home: dir,
            stateRoot: b.stateRoot,
            rootMarkerDir: b.config.rootMarkerDir,
            now: () => NOW,
          }).kind,
        ),
    });
    swapWaits(b);
    return { b, kinds };
  }

  const live = (b: Bed) => ({
    // Of the old office: this bed's server writes its own sessions.json at a
    // stop.
    signIns: QUARANTINED_FILES.filter(
      (n) =>
        existsSync(join(b.stateRoot, n)) &&
        readFileSync(join(b.stateRoot, n), "utf8") === `old ${n}`,
    ),
    users: Object.keys(
      JSON.parse(readFileSync(join(b.stateRoot, "users.json"), "utf8")),
    ).sort(),
  });
  const WHOLE = { signIns: [], users: ["u-new", "u-old"] };

  for (const args of [[], ["--stop"]])
    test(`lockdown ${args.join("")}, then unlock: the copy goes in at the boot after the unlock, with no sign-in of the old office`, async () => {
      const { b, kinds } = swapBed();
      expect(await b.run(["lockdown", ...args, "--reason", "x"])).toBe(0);
      expect({
        kinds: [...kinds],
        session: existsSync(stateFile(b)),
        swapFile: existsSync(swapFile()),
        inCopy: QUARANTINED_FILES.filter((n) =>
          existsSync(join(stageRoot(), n)),
        ),
        // The home is still the fresh office's: the row is written.
        audits: lockdownAudits(b.stateRoot),
      }).toEqual({
        kinds: args.length > 0 ? [] : ["none"],
        session: false,
        swapFile: true,
        inCopy: [],
        audits: 1,
      });
      kinds.length = 0;
      expect(await b.run(["unlock"])).toBe(0);
      expect({ kinds, ...live(b) }).toEqual({ kinds: ["swapped"], ...WHOLE });
    });

  test("a lock whose effects did not run: the unlock ends the move first, in the full flow and in the root step", async () => {
    for (const flow of [["unlock"], ["_step", "remove-state-marker"]]) {
      const { b } = swapBed({ active: false });
      writeStateMarker(b.stateRoot, { reason: "x", by: "Ann", now: NOW });
      const code = await b.run(flow);
      if (flow[0] === "_step") b.host.systemctl(["start", "isomux"]);
      expect({ flow, code, ...live(b) }).toEqual({ flow, code: 0, ...WHOLE });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a move that cannot be ended keeps the lock: no start, exit non-zero", async () => {
    for (const flow of [["unlock"], ["_step", "remove-state-marker"]]) {
      const b = bed({ active: false });
      // A folder in the place of the state file: it cannot be deleted.
      mkdirSync(join(stateFile(b), "x"), { recursive: true });
      writeStateMarker(b.stateRoot, { reason: "x", by: "Ann", now: NOW });
      const code = await b.run(flow);
      expect({
        flow,
        failed: code !== 0,
        told: b.out.err.length > 0,
        marker: existsSync(join(b.stateRoot, LOCK_MARKER_FILE)),
        verbs: b.verbs(),
      }).toEqual({ flow, failed: true, told: true, marker: true, verbs: [] });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("on an office with no lock marker, unlock leaves the move alone", async () => {
    const b = bed({ active: false });
    swapWaits(b);
    const session = readFileSync(stateFile(b), "utf8");
    expect(await b.run(["unlock"])).toBe(0);
    expect({
      started: b.seen.start.length,
      session: readFileSync(stateFile(b), "utf8"),
      inCopy: QUARANTINED_FILES.filter((n) => existsSync(join(stageRoot(), n))),
    }).toEqual({ started: 1, session, inCopy: [...QUARANTINED_FILES] });
  });

  // A swap that stopped after it put the old office.sqlite in place leaves
  // the fresh office's -wal beside it. SQLite puts that -wal into the
  // database at the next write: the old office's rows would be gone.
  test("on a half-swapped home, the lock and the unlock never open the office's database, and still exit 0", async () => {
    const database = (root: string) => join(root, OFFICE_DATABASE);
    for (const swapText of ["ops stored", "unreadable"])
      for (const there of ["old, with the fresh -wal", "none"])
        for (const flows of [
          [["lockdown", "--stop", "--reason", "x"], ["unlock"]],
          [
            ["_step", "audit", "lockdown", "--reason", "x"],
            ["_step", "audit", "unlock"],
          ],
        ]) {
          // The unit is down: the bed reads the audit rows at each stop.
          const b = bed({ active: false });
          swapWaits(b);
          const text = JSON.parse(readFileSync(swapFile(), "utf8"));
          writeFileSync(
            swapFile(),
            swapText === "unreadable"
              ? "{not json"
              : JSON.stringify({ ...text, ops: [] }),
          );
          if (there !== "none") {
            const old = openOfficeDatabase(database(b.stateRoot));
            old.exec("PRAGMA wal_checkpoint(TRUNCATE)");
            old.close(true);
            const fresh = openOfficeDatabase(database(dir));
            createAuditStore(fresh).append({
              operation: "office.lockdown",
              actor: RESCUE_ACTOR,
              targets: ["office"],
              fields: [],
              time: 1,
            });
            copyFileSync(
              `${database(dir)}-wal`,
              `${database(b.stateRoot)}-wal`,
            );
            fresh.close(true);
          }
          const files = () =>
            Object.fromEntries(
              ["", "-wal"].map((end) => {
                const p = `${database(b.stateRoot)}${end}`;
                return [
                  end,
                  existsSync(p) ? readFileSync(p).toString("base64") : null,
                ];
              }),
            );
          const before = files();
          // The condition of the -wal case.
          expect((before["-wal"] ?? "").length > 0).toBe(there !== "none");
          const codes: number[] = [];
          for (const argv of flows) codes.push(await b.run(argv));
          const at = { swapText, there, flow: flows[0][0] };
          expect({
            ...at,
            codes,
            same: Bun.deepEquals(files(), before),
          }).toEqual({ ...at, codes: [0, 0], same: true });
          rmSync(dir, { recursive: true, force: true });
        }
  });
});

describe("status", () => {
  // Exit 0 healthy, 1 down, 2 locked; locked wins over down.
  type StatusCase = [
    string,
    Parameters<typeof bed>[0] & { locked?: boolean },
    number,
  ];
  const cases: StatusCase[] = [
    ["a serving office", { active: true }, 0],
    ["a stopped office", { active: false }, 1],
    [
      "a running office whose /readyz does not answer",
      { active: true, readyz: () => null },
      1,
    ],
    ["a locked office", { active: true, locked: true }, 2],
    [
      "an office stopped by lockdown --stop",
      { active: false, enabled: false, locked: true },
      2,
    ],
  ];
  for (const [name, { locked, ...setup }, expected] of cases) {
    test(`${name} exits ${expected}`, async () => {
      const b = bed(setup);
      if (locked)
        writeStateMarker(b.stateRoot, { reason: "x", by: "host", now: NOW });
      expect(await b.run(["status"])).toBe(expected);
      // status changes nothing.
      expect(b.verbs()).toEqual([]);
    });
  }
});

describe("restart", () => {
  test("restarts the unit and succeeds once /readyz answers", async () => {
    const b = bed();
    const code = await b.run(["restart"]);
    expect({ code, verbs: b.verbs(), unit: { ...b.unit } }).toEqual({
      code: 0,
      verbs: ["restart"],
      unit: { active: true, enabled: true },
    });
  });

  test("fails when /readyz never answers after the restart", async () => {
    const b = bed({ readyz: () => null });
    expect(await b.run(["restart"])).not.toBe(0);
  });
});

// The export's content has its own tests (server/office-export.test.ts);
// these check the command: where it writes, what it prints, its exit codes.
describe("export", () => {
  test("writes to the dir given and prints it; with the office up or down, no unit change", async () => {
    const b = bed({ active: false });
    mkdirSync(join(b.stateRoot, "memory"));
    writeFileSync(join(b.stateRoot, "memory", "office.md"), "kept-memory-line");
    const out = join(dir, "given");
    const code = await b.run(["export", out]);
    expect({
      code,
      readme: existsSync(join(out, "README.md")),
      memory: existsSync(join(out, "memory", "office.md"))
        ? readFileSync(join(out, "memory", "office.md"), "utf8")
        : null,
      printed: b.out.log.some((line) => line.includes(out)),
      verbs: b.verbs(),
    }).toEqual({
      code: 0,
      readme: true,
      memory: "kept-memory-line",
      printed: true,
      verbs: [],
    });
  });

  test("without a dir it writes next to the state root, never inside it", async () => {
    const b = bed();
    const before = readdirSync(dir);
    expect(await b.run(["export"])).toBe(0);
    const made = readdirSync(dir).filter((n) => !before.includes(n));
    expect(made).toHaveLength(1);
    expect(made[0].startsWith("state-export-")).toBe(true);
    expect(existsSync(join(dir, made[0], "README.md"))).toBe(true);
    expect(b.out.log.some((line) => line.includes(join(dir, made[0])))).toBe(
      true,
    );
  });

  test("exits 1 and leaves the dir alone when it has content", async () => {
    const b = bed();
    const out = join(dir, "busy");
    mkdirSync(out);
    writeFileSync(join(out, "keep.txt"), "mine");
    const code = await b.run(["export", out]);
    expect({
      code,
      left: readdirSync(out),
      said: b.out.err.length > 0,
    }).toEqual({ code: 1, left: ["keep.txt"], said: true });
  });
});

describe("loadRescueConfig", () => {
  const CONF = "/etc/isomux/update.conf";
  test("a root install reads the updater's config, never sourced, and tolerates keys it does not know", () => {
    const conf = [
      "# Written by the isomux installer",
      "REPO_DIR=/home/isomux/isomux",
      "REPO_URL=https://github.com/nmamano/isomux.git",
      "SERVICE_NAME=isomux",
      "SERVICE_KIND=system",
      "SERVICE_USER=isomux",
      "STATE_ROOT=/home/isomux/.isomux",
      "STATUS_DIR=/var/lib/isomux-update",
      "BUN=/usr/local/bin/bun",
      "BASE_URL=http://127.0.0.1:4000",
      "A_KEY_FROM_A_NEWER_UPDATER=$(touch /tmp/x)",
      "",
    ].join("\n");
    const config = loadRescueConfig(
      {},
      (path) => (path === CONF ? conf : null),
      "/root",
    );
    expect(config).toEqual({
      stateRoot: "/home/isomux/.isomux",
      envStateRoot: null,
      confStateRoot: { path: "/home/isomux/.isomux", file: CONF },
      serviceName: "isomux",
      serviceKind: "system",
      deploymentKind: "git",
      serviceUser: "isomux",
      baseUrl: "http://127.0.0.1:4000",
      rootMarkerDir: "/etc/isomux",
      statusDir: "/var/lib/isomux-update",
      repoUrl: "https://github.com/nmamano/isomux.git",
    });
  });

  test("a container install names the container unit", () => {
    const conf = [
      "DEPLOYMENT_KIND=container",
      "SERVICE_KIND=system",
      "SERVICE_NAME=isomux-container",
      "REPO_URL=https://github.com/nmamano/isomux.git",
      "STATUS_DIR=/var/lib/isomux-update",
      "BASE_URL=http://127.0.0.1:10000",
    ].join("\n");
    const config = loadRescueConfig(
      {},
      (path) => (path === CONF ? conf : null),
      "/root",
    );
    expect(config).toMatchObject({
      confStateRoot: null,
      serviceName: "isomux-container",
      serviceKind: "system",
      deploymentKind: "container",
      baseUrl: "http://127.0.0.1:10000",
    });
  });

  test("without the updater's config: ISOMUX_HOME or ~/.isomux, the user unit, port 4000", () => {
    const none = () => null;
    expect(
      loadRescueConfig({ ISOMUX_HOME: "/srv/office" }, none, "/home/ann"),
    ).toEqual({
      stateRoot: "/srv/office",
      envStateRoot: "/srv/office",
      confStateRoot: null,
      serviceName: "isomux",
      serviceKind: "user",
      deploymentKind: "git",
      serviceUser: null,
      baseUrl: "http://127.0.0.1:4000",
      rootMarkerDir: "/etc/isomux",
      statusDir: null,
      repoUrl: null,
    });
    expect(loadRescueConfig({}, none, "/home/ann").stateRoot).toBe(
      "/home/ann/.isomux",
    );
  });

  // The folder that is compared is the folder that is used.
  const homes: [string, string, string | null][] = [
    ["empty", "", null],
    ["blank", "  ", null],
    ["with spaces around it", " /srv/office ", "/srv/office"],
    ["relative", "some/office", resolve("some/office")],
  ];
  for (const [name, value, folder] of homes) {
    test(`ISOMUX_HOME ${name}: read as the office reads it`, () => {
      const { stateRoot, envStateRoot } = loadRescueConfig(
        { ISOMUX_HOME: value },
        () => null,
        "/home/ann",
      );
      expect({ stateRoot, envStateRoot }).toEqual({
        stateRoot: folder ?? "/home/ann/.isomux",
        envStateRoot: folder,
      });
    });
  }

  test("ISOMUX_HOME and a conf with STATE_ROOT: both are kept, with the conf file that was read, and the conf's folder is the state root", () => {
    const { stateRoot, envStateRoot, confStateRoot } = loadRescueConfig(
      { ISOMUX_HOME: "/srv/other", ISOMUX_RESCUE_CONF: "/srv/rescue.conf" },
      (path) =>
        path === "/srv/rescue.conf" ? "STATE_ROOT=/srv/office\n" : null,
      "/home/ann",
    );
    expect({ stateRoot, envStateRoot, confStateRoot }).toEqual({
      stateRoot: "/srv/office",
      envStateRoot: "/srv/other",
      confStateRoot: { path: "/srv/office", file: "/srv/rescue.conf" },
    });
  });

  // The conf an office container has (deploy/install.sh, client-update.conf).
  test("inside an office container: the conf names no state root, so ISOMUX_HOME does", () => {
    const { stateRoot, envStateRoot, confStateRoot } = loadRescueConfig(
      { ISOMUX_HOME: "/var/data/home/.isomux" },
      (path) =>
        path === CONF
          ? "DEPLOYMENT_KIND=container\nSERVICE_KIND=system\nREPO_URL=https://example.com/isomux.git\n"
          : null,
      "/var/data/home",
    );
    expect({ stateRoot, envStateRoot, confStateRoot }).toEqual({
      stateRoot: "/var/data/home/.isomux",
      envStateRoot: "/var/data/home/.isomux",
      confStateRoot: null,
    });
  });
});

// ISOMUX_HOME and the conf can name two offices. On 2026-12-31 a step meant
// for a scratch folder took the conf's folder without a word and moved the
// credentials of a live office aside (task b97f0b22).
describe("which office", () => {
  const CONF = "/etc/isomux/update.conf";
  const REFUSED = 64;

  /** Keeps every file under the test's folder; the function it returns names
   *  the files that are new, gone or different since. */
  const watchFiles = () => {
    const read = () =>
      new Map(
        filesUnder(dir).map((f) => [f, readFileSync(join(dir, f), "latin1")]),
      );
    const before = read();
    return () => {
      const after = read();
      return [...new Set([...before.keys(), ...after.keys()])].filter(
        (f) => before.get(f) !== after.get(f),
      );
    };
  };

  /** A bed that counts what a command reads or starts on the host. */
  function officeBed(setup: { locked?: boolean } = {}) {
    const b = bed();
    seedCredentials(b.stateRoot);
    if (setup.locked)
      writeStateMarker(b.stateRoot, { reason: "x", by: "host", now: NOW });
    b.config.confStateRoot = { path: b.stateRoot, file: CONF };
    const touched: string[] = [];
    const { systemctl, journal, readyz, processes } = b.host;
    b.host.systemctl = (args) => {
      touched.push("systemctl");
      return systemctl(args);
    };
    b.host.journal = (lines) => {
      touched.push("journal");
      return journal(lines);
    };
    b.host.readyz = (url) => {
      touched.push("readyz");
      return readyz(url);
    };
    b.host.processes = () => {
      touched.push("processes");
      return processes();
    };
    b.host.isTty = () => true;
    b.host.which = (name) => `/fake/bin/${name}`;
    b.host.spawnCli = async () => {
      touched.push("cli");
      return 0;
    };
    return { b, touched };
  }

  interface Case {
    argv: string[];
    /** The exit code when it runs (default 0). */
    code?: number;
    locked?: boolean;
  }
  // The steps of the root wrapper that change the state.
  const CHANGING_STEPS: Case[] = [
    { argv: ["_step", "state-marker", "--reason", "x"] },
    { argv: ["_step", "remove-state-marker"], locked: true },
    { argv: ["_step", "audit", "lockdown"] },
    { argv: ["_step", "lock-effects"] },
    { argv: ["_step", "quarantine"] },
  ];
  const COMMANDS: Case[] = [
    { argv: ["status"] },
    { argv: ["lockdown"] },
    { argv: ["lockdown", "--stop"] },
    { argv: ["unlock"], locked: true },
    { argv: ["restart"] },
    { argv: ["export"] },
    { argv: ["rollback"], code: 1 },
    { argv: ["report"] },
    { argv: ["agent"] },
    { argv: ["_step", "export"] },
    { argv: ["_step", "report", "-"] },
  ];

  for (const { argv, code = 0, locked } of [...COMMANDS, ...CHANGING_STEPS]) {
    const step = CHANGING_STEPS.some((s) => s.argv === argv);
    test(`${argv.join(" ")}: refused when ISOMUX_HOME and the conf name two folders, with both and their sources, before it touches anything; else it runs`, async () => {
      const { b, touched } = officeBed({ locked });
      const other = join(dir, "other");
      b.config.envStateRoot = other;
      const changed = watchFiles();
      const refused = await b.run(argv);
      const said = b.out.err.join("\n");
      expect({
        code: refused,
        missing: [other, b.stateRoot, CONF, "ISOMUX_HOME", "STATE_ROOT"].filter(
          (name) => !said.includes(name),
        ),
        log: b.out.log,
        touched,
        changed: changed(),
      }).toEqual({
        code: REFUSED,
        missing: [],
        log: [],
        touched: [],
        changed: [],
      });
      // The wrapper sets ISOMUX_HOME for a step; a person does not.
      b.config.envStateRoot = step ? b.stateRoot : null;
      expect(await b.run(argv)).toBe(code);
    });
  }

  for (const argv of [[], ["help"], ["--help"], ["no-such-command"]]) {
    test(`"${argv.join(" ")}" prints the usage also when the two folders differ`, async () => {
      const { b } = officeBed();
      const code = await b.run(argv);
      const usage = [...b.out.err];
      expect(usage.length).toBeGreaterThan(1);
      b.out.err.length = 0;
      b.config.envStateRoot = join(dir, "other");
      expect({ code: await b.run(argv), err: b.out.err }).toEqual({
        code,
        err: usage,
      });
    });
  }

  // `link` is a link to the test's folder: link/state is the state root.
  type Paths = (at: { root: string; link: string; dir: string }) => {
    env: string;
    conf: string;
  };
  const pairs: [string, Paths, "runs" | "refused"][] = [
    ["the same path", ({ root }) => ({ env: root, conf: root }), "runs"],
    [
      "a slash at the end of the conf's path",
      ({ root }) => ({ env: root, conf: `${root}/` }),
      "runs",
    ],
    [
      "ISOMUX_HOME through a link",
      ({ root, link }) => ({ env: join(link, "state"), conf: root }),
      "runs",
    ],
    [
      "the conf's path through a link",
      ({ root, link }) => ({ env: root, conf: join(link, "state") }),
      "runs",
    ],
    [
      "one folder that does not exist, once through a link",
      ({ dir: at, link }) => ({
        env: join(link, "a", "new"),
        conf: join(at, "a", "new"),
      }),
      "runs",
    ],
    [
      "two folders that do not exist, in one folder",
      ({ dir: at, link }) => ({
        env: join(link, "new-1"),
        conf: join(at, "new-2"),
      }),
      "refused",
    ],
    [
      "a folder inside the other",
      ({ root }) => ({ env: join(root, "state"), conf: root }),
      "refused",
    ],
  ];
  for (const [name, paths, expected] of pairs) {
    test(`${name}: ${expected}`, async () => {
      const { b } = officeBed();
      const link = join(dir, "link");
      symlinkSync(dir, link);
      const { env, conf } = paths({ root: b.stateRoot, link, dir });
      b.config.envStateRoot = env;
      b.config.confStateRoot = { path: conf, file: CONF };
      b.config.stateRoot = conf;
      expect(await b.run(["status"])).toBe(expected === "runs" ? 0 : REFUSED);
    });
  }

  // Only the root wrapper runs the steps, and it always names the folder.
  for (const { argv, locked } of CHANGING_STEPS)
    for (const conf of [true, false])
      test(`${argv.join(" ")} without ISOMUX_HOME, ${conf ? "with" : "without"} a conf: refused, and nothing changes`, async () => {
        const { b, touched } = officeBed({ locked });
        b.config.envStateRoot = null;
        if (!conf) b.config.confStateRoot = null;
        const changed = watchFiles();
        expect({
          code: await b.run(argv),
          named: b.out.err.join("\n").includes("ISOMUX_HOME"),
          touched,
          changed: changed(),
        }).toEqual({ code: REFUSED, named: true, touched: [], changed: [] });
      });

  // The incident, with the real script. The conf is a scratch file, PATH has
  // no systemctl, and no variable of this shell is passed on.
  test("the script itself: _step lock-effects with ISOMUX_HOME on another folder than the conf leaves both offices as they were", () => {
    dir = mkdtempSync(join(tmpdir(), "rescue-test-"));
    const live = join(dir, "live");
    const scratch = join(dir, "scratch");
    for (const root of [live, scratch]) {
      mkdirSync(root);
      seedCredentials(root);
    }
    const conf = join(dir, "update.conf");
    writeFileSync(conf, `SERVICE_KIND=system\nSTATE_ROOT=${live}\n`);
    mkdirSync(join(dir, "bin"));
    const changed = watchFiles();
    const run = Bun.spawnSync(
      [
        process.execPath,
        join(import.meta.dir, "rescue.ts"),
        "_step",
        "lock-effects",
      ],
      {
        cwd: dir,
        env: {
          PATH: join(dir, "bin"),
          HOME: dir,
          ISOMUX_HOME: scratch,
          ISOMUX_RESCUE_CONF: conf,
          ISOMUX_RESCUE_ROOT_MARKER_DIR: join(dir, "etc"),
          ISOMUX_BACKUP_DIR: join(dir, "backup"),
          // Else bun writes its compile cache into HOME.
          BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const said = run.stderr.toString();
    expect({
      code: run.exitCode,
      missing: [live, scratch, conf].filter((name) => !said.includes(name)),
      changed: changed(),
    }).toEqual({ code: REFUSED, missing: [], changed: [] });
  });
});

// The release root passes, checked here too: it is printed as it comes.
describe("status --release", () => {
  test("prints the release root passed, and ignores one that is not a release tag", async () => {
    const b = bed();
    expect(
      await b.run(["status", "--no-journal", "--release", "v2026.11.6"]),
    ).toBe(0);
    expect(b.out.log.some((l) => l.includes("v2026.11.6"))).toBe(true);
    const bad = bed();
    const forged = "v2026.11.6-forged$(id)";
    expect(await bad.run(["status", "--no-journal", "--release", forged])).toBe(
      0,
    );
    expect(bad.out.log.some((l) => l.includes("forged"))).toBe(false);
  });
});

// Why the office does not start (scripts/start-error.ts, whose own test has
// the forms of the journal), and the owner's own changes to the code.
describe("status of an office whose code was changed", () => {
  const FAULT = "error: Unexpected end of file";
  const PLACE = "/srv/office/server/app.ts:185:2";
  const start = (says: string[], exit: string | null) => {
    const system = { _PID: "1", INVOCATION_ID: "a".repeat(32) };
    return [
      { ...system, MESSAGE_ID: "39f53479d3a045ac8e11786248231fbf" },
      ...says.map((MESSAGE) => ({
        MESSAGE,
        _PID: "77",
        _SYSTEMD_INVOCATION_ID: "a".repeat(32),
      })),
      ...(exit === null
        ? []
        : [
            {
              ...system,
              MESSAGE_ID: "98e322203f7a4ed290d09fe03c09fe15",
              EXIT_CODE: "exited",
              EXIT_STATUS: exit,
            },
          ]),
    ]
      .map((l, i) =>
        JSON.stringify({
          MESSAGE: "systemd line",
          __REALTIME_TIMESTAMP: String((+NOW + i) * 1000),
          ...l,
        }),
      )
      .join("\n");
  };
  const broken = [FAULT, `    at ${PLACE}`, "", "Bun v1.5.0 (Linux x64)"];
  // The lines that status prints for a journal that root pipes in.
  async function said(active: boolean, journal: string): Promise<string[]> {
    const b = bed({ active });
    b.host.readStdin = async () => journal;
    const code = await b.run(["status", "--no-journal", "--journal-stdin"]);
    expect(code).toBe(active ? 0 : 1);
    return b.out.log;
  }

  test("an office that is down names the error of its newest start and the place", async () => {
    const out = (await said(false, start(broken, "1"))).join("\n");
    expect(out).toContain(FAULT);
    expect(out).toContain(PLACE);
  });

  test("an office that is down with no clear error says one line about it; with no journal, none", async () => {
    const none = await said(false, "");
    const unclear = await said(false, start(["Error: only logged"], "1"));
    expect(unclear.join("\n")).not.toContain("only logged");
    expect(unclear.filter((l) => l.trim()).length).toBe(
      none.filter((l) => l.trim()).length + 1,
    );
  });

  test("an office that runs and does not answer yet: one line says so", async () => {
    const lines = async (journal: string) => {
      const b = bed({ active: true, readyz: () => null });
      b.host.readStdin = async () => journal;
      expect(await b.run(["status", "--no-journal", "--journal-stdin"])).toBe(
        1,
      );
      return b.out.log;
    };
    const none = await lines("");
    const starting = await lines(start(["Isomux starts"], null));
    expect(starting.slice(0, none.length)).toEqual(none);
    expect(starting).toHaveLength(none.length + 1);
  });

  // A power cut ends a start with no line about it.
  test("an office that is stopped is not said to be starting", async () => {
    expect(await said(false, start(["Isomux starts"], null))).toEqual(
      await said(false, ""),
    );
  });

  test("an install of a user's own service reads the journal itself, and shows the error above the log", async () => {
    const show = async (active: boolean) => {
      const b = bed({ active });
      b.host.journal = (_lines, format) =>
        format === "json"
          ? start(broken, active ? null : "1")
          : "journal line\n";
      await b.run(["status"]);
      return b.out.log.join("\n");
    };
    const down = await show(false);
    expect(down).toContain(PLACE);
    expect(down.indexOf(FAULT)).toBeGreaterThan(-1);
    expect(down.indexOf(FAULT)).toBeLessThan(down.indexOf("journal line"));
    const up = await show(true);
    expect(up).toContain("journal line");
    expect(up).not.toContain(FAULT);
  });

  test("an office that answers says nothing about its start", async () => {
    expect(await said(true, start(broken, null))).toEqual(await said(true, ""));
  });

  test("the version line tells the own commits and the open files", async () => {
    const b = bed();
    const repo = join(dir, "checkout");
    const git = (...args: string[]) => {
      const r = Bun.spawnSync(
        ["git", "-c", "user.name=T", "-c", "user.email=t@example.com", ...args],
        { cwd: repo },
      );
      if (r.exitCode !== 0) throw new Error(r.stderr.toString());
    };
    mkdirSync(repo);
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "release");
    git("tag", "v2026.9.8");
    b.host.checkoutDir = repo;
    const version = async () => {
      b.out.log.length = 0;
      await b.run(["status", "--no-journal", "--release", "v2026.9.8"]);
      return b.out.log.filter((l) => l.startsWith("Version"));
    };
    const clean = await version();
    expect(clean).toHaveLength(1);
    for (let i = 0; i < 11; i++)
      git("commit", "-q", "--allow-empty", "-m", `own ${i}`);
    for (let i = 0; i < 14; i++) writeFileSync(join(repo, `new-${i}`), "");
    const [line] = await version();
    expect(line).toContain("v2026.9.8");
    expect(line).toMatch(/\b11\b.*\b14\b/);
  });
});

describe("rollback", () => {
  const COMMIT = "0123456789abcdef0123456789abcdef01234567";

  test("a user-unit checkout gets the manual steps back to the commit before HEAD's last move, with the UI build and the way back to its branch, and nothing runs", async () => {
    const b = bed();
    b.host.checkoutPosition = () => ({
      branch: "main",
      previousCommit: COMMIT,
    });
    const code = await b.run(["rollback"]);
    const said = [...b.out.log, ...b.out.err].join("\n");
    expect({
      code,
      commit: said.includes(`git checkout ${COMMIT}`),
      install: said.includes("bun install"),
      build: said.includes("bun run build:ui"),
      back: said.includes("git checkout main"),
      verbs: b.verbs(),
      unit: { ...b.unit },
    }).toEqual({
      code: 1,
      commit: true,
      install: true,
      build: true,
      back: true,
      verbs: [],
      unit: { active: true, enabled: true },
    });
    // The build comes after the install, and both after the checkout.
    const at = (s: string) => said.indexOf(s);
    expect(at(`git checkout ${COMMIT}`)).toBeLessThan(at("bun install"));
    expect(at("bun install")).toBeLessThan(at("bun run build:ui"));
  });

  test("a checkout with no earlier position still gets the steps, and no invented commit", async () => {
    const b = bed();
    b.host.checkoutPosition = () => ({ branch: null, previousCommit: null });
    const code = await b.run(["rollback"]);
    const said = [...b.out.log, ...b.out.err].join("\n");
    expect({
      code,
      build: said.includes("bun run build:ui"),
      hash: /\b[0-9a-f]{40}\b/.test(said),
      verbs: b.verbs(),
    }).toEqual({ code: 1, build: true, hash: false, verbs: [] });
  });

  for (const [kind, set] of [
    ["a root install", (c: RescueConfig) => (c.serviceKind = "system")],
    [
      "a container install",
      (c: RescueConfig) => (c.deploymentKind = "container"),
    ],
  ] as const) {
    test(`${kind} is sent to the root command, and nothing runs`, async () => {
      const b = bed();
      set(b.config);
      b.host.checkoutPosition = () => ({
        branch: "main",
        previousCommit: COMMIT,
      });
      const code = await b.run(["rollback"]);
      const said = [...b.out.log, ...b.out.err].join("\n");
      expect({
        code,
        root: said.includes("isomux-rescue rollback"),
        manual: said.includes(COMMIT),
        verbs: b.verbs(),
      }).toEqual({ code: 1, root: true, manual: false, verbs: [] });
    });
  }
});

describe("report", () => {
  test("writes the file given, 0600, with the journal and the note, and prints its path; no unit change", async () => {
    const b = bed();
    const file = join(dir, "incident.md");
    const code = await b.run(["report", file, "--note", "tried-a-restart"]);
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    expect({
      code,
      mode: existsSync(file) ? statSync(file).mode & 0o777 : null,
      journal: text.includes("journal line"),
      note: text.includes("tried-a-restart"),
      printed: b.out.log.some((l) => l.includes(file)),
      verbs: b.verbs(),
    }).toEqual({
      code: 0,
      mode: 0o600,
      journal: true,
      note: true,
      printed: true,
      verbs: [],
    });
  });

  test("without a file it writes next to the state root", async () => {
    const b = bed();
    const before = readdirSync(dir);
    expect(await b.run(["report"])).toBe(0);
    const made = readdirSync(dir).filter((n) => !before.includes(n));
    expect(made).toHaveLength(1);
    expect(made[0]).toContain("incident");
    expect(readdirSync(b.stateRoot).some((n) => n.includes("incident"))).toBe(
      false,
    );
  });

  test("refuses a file that exists and leaves it as it was", async () => {
    const b = bed();
    const file = join(dir, "mine.md");
    writeFileSync(file, "my own notes");
    expect(await b.run(["report", file])).toBe(1);
    expect(readFileSync(file, "utf8")).toBe("my own notes");
  });

  // A dangling link to elsewhere is an existing name too: following it would
  // write where the link points.
  test("refuses a link at the file's name", async () => {
    const b = bed();
    const file = join(dir, "link.md");
    const target = join(dir, "elsewhere.md");
    symlinkSync(target, file);
    expect(await b.run(["report", file])).toBe(1);
    expect(existsSync(target)).toBe(false);
  });

  test("refuses a file inside the state root", async () => {
    const b = bed();
    const file = join(b.stateRoot, "incident.md");
    expect(await b.run(["report", file])).toBe(1);
    expect(existsSync(file)).toBe(false);
  });

  // The root wrapper's step: root read the journal and the updater's files,
  // which the service user cannot, and passes them in.
  test("the root step takes the journal from stdin and the releases and update result root passed", async () => {
    const b = bed();
    b.host.readStdin = async () => "piped-journal-line\n";
    const file = join(dir, "step.md");
    const code = await b.run([
      "_step",
      "report",
      file,
      "--journal-stdin",
      "--release",
      "v2026.11.6",
      "--previous",
      "v2026.11.5",
      "--update-result",
      "update-result-text",
    ]);
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    expect({
      code,
      piped: text.includes("piped-journal-line"),
      ownJournal: text.includes("journal line"),
      release: text.includes("v2026.11.6"),
      previous: text.includes("v2026.11.5"),
      result: text.includes("update-result-text"),
    }).toEqual({
      code: 0,
      piped: true,
      ownJournal: false,
      release: true,
      previous: true,
      result: true,
    });
  });

  test("the root step with - writes the report to stdout and no file", async () => {
    const b = bed();
    b.host.readStdin = async () => "piped-journal-line\n";
    const before = readdirSync(dir);
    const code = await b.run(["_step", "report", "-", "--journal-stdin"]);
    expect({
      code,
      out: b.out.log.join("\n").includes("piped-journal-line"),
      made: readdirSync(dir).filter((n) => !before.includes(n)),
    }).toEqual({ code: 0, out: true, made: [] });
  });

  test("a release root passed that is not a release tag is not written", async () => {
    const b = bed();
    const file = join(dir, "forged.md");
    expect(
      await b.run([
        "_step",
        "report",
        file,
        "--release",
        "v2026.11.6-forged",
        "--previous",
        "forged-prev",
      ]),
    ).toBe(0);
    expect(readFileSync(file, "utf8").includes("forged")).toBe(false);
  });
});

// The agent subcommand on a checkout (slice 5): a new folder with office/
// (the export), report.md and the brief as AGENTS.md and CLAUDE.md, then the
// coding agent's CLI started there. The CLI is a fake that records what it
// was given and what the folder held when it started.
describe("agent", () => {
  const BRIEF =
    "# brief\nRun RESCUE_COMMAND status, then RESCUE_COMMAND lockdown.\n";
  const PROMPT_NAMES = "report.md";

  interface Start {
    argv: string[];
    cwd: string;
    /** Relative paths under the folder, at the start. */
    files: string[];
    /** Lines printed before the start. */
    printedBefore: number;
  }

  function agentBed(
    opts: {
      tty?: boolean;
      clis?: string[];
      cliExit?: number;
    } = {},
  ) {
    const b = bed();
    const starts: Start[] = [];
    const lookups: string[] = [];
    const clis = opts.clis ?? ["claude", "codex"];
    b.host.isTty = () => opts.tty ?? true;
    b.host.which = (name) => {
      lookups.push(name);
      return clis.includes(name) ? `/fake/bin/${name}` : null;
    };
    b.host.readBrief = () => BRIEF;
    b.host.checkoutDir = "/srv/office-checkout";
    b.host.spawnCli = async (argv, cwd) => {
      starts.push({
        argv: [...argv],
        cwd,
        files: existsSync(cwd)
          ? (readdirSync(cwd, { recursive: true }) as string[]).sort()
          : [],
        printedBefore: b.out.log.length + b.out.err.length,
      });
      return opts.cliExit ?? 0;
    };
    // Content the export copies, with instruction files in it.
    mkdirSync(join(b.stateRoot, "memory"), { recursive: true });
    writeFileSync(join(b.stateRoot, "memory", "office.md"), "kept-memory-line");
    mkdirSync(join(b.stateRoot, "skills", "s1"), { recursive: true });
    writeFileSync(join(b.stateRoot, "skills", "s1", "CLAUDE.md"), "injected-1");
    mkdirSync(join(b.stateRoot, "member-skills", "m1", "deep"), {
      recursive: true,
    });
    writeFileSync(
      join(b.stateRoot, "member-skills", "m1", "deep", "Agents.MD"),
      "injected-2",
    );
    return { b, starts, lookups };
  }

  const isInstructionName = (path: string) =>
    INSTRUCTION_FILE_NAMES.includes(path.split("/").pop()!.toLowerCase());

  test("fills a new folder, 0700, with the export, the report and the brief, then starts the CLI there with one opening prompt and returns its exit code", async () => {
    const { b, starts } = agentBed({ cliExit: 7 });
    const folder = join(dir, "given-folder");
    const code = await b.run(["agent", folder]);
    if (code !== 7) console.error(b.out);
    const prefix = "cd /srv/office-checkout && bun run rescue";
    const start = starts[0];
    const read = (rel: string) =>
      existsSync(join(folder, rel))
        ? readFileSync(join(folder, rel), "utf8")
        : null;
    const mode = (rel: string) =>
      existsSync(join(folder, rel))
        ? statSync(join(folder, rel)).mode & 0o777
        : null;
    expect({
      code,
      starts: starts.length,
      cwd: start?.cwd,
      cli: start?.argv[0],
      // One opening prompt, and it sends the agent to the report.
      args: start?.argv.length,
      prompt: start?.argv[1]?.includes(PROMPT_NAMES),
      // Everything was in place when the CLI started.
      atStart: {
        readme: start?.files.includes(join("office", "README.md")),
        memory: start?.files.includes(join("office", "memory", "office.md")),
        report: start?.files.includes("report.md"),
        agents: start?.files.includes("AGENTS.md"),
        claude: start?.files.includes("CLAUDE.md"),
      },
      folderMode: mode(""),
      fileModes: [mode("report.md"), mode("AGENTS.md"), mode("CLAUDE.md")],
      agentsMd: read("AGENTS.md"),
      claudeMd: read("CLAUDE.md"),
      reportHasJournal: read("report.md")?.includes("journal line"),
      memory: read(join("office", "memory", "office.md")),
      // The closing line names the folder to delete.
      closing: b.out.log
        .slice(start?.printedBefore ?? 0)
        .concat(b.out.err)
        .some((l) => l.includes(folder)),
      verbs: b.verbs(),
    }).toEqual({
      code: 7,
      starts: 1,
      cwd: folder,
      cli: "/fake/bin/claude",
      args: 2,
      prompt: true,
      atStart: {
        readme: true,
        memory: true,
        report: true,
        agents: true,
        claude: true,
      },
      folderMode: 0o700,
      fileModes: [0o600, 0o600, 0o600],
      agentsMd: agentBrief(BRIEF, prefix),
      claudeMd: agentBrief(BRIEF, prefix),
      reportHasJournal: true,
      memory: "kept-memory-line",
      closing: true,
      verbs: [],
    });
  });

  // Claude Code loads a nested CLAUDE.md as instructions when it reads files
  // in that folder, so member-written text would steer the agent.
  test("office/ holds no instruction file under its own name when the CLI starts; the content stays, renamed", async () => {
    const { b, starts } = agentBed();
    const folder = join(dir, "renamed");
    expect(await b.run(["agent", folder])).toBe(0);
    const office = join(folder, "office");
    const all = (readdirSync(office, { recursive: true }) as string[]).sort();
    const renamed = all.filter((p) => {
      const name = p.split("/").pop()!;
      return name.startsWith("_") && isInstructionName(name.slice(1));
    });
    expect({
      seededFound:
        starts[0].files.filter((p) => p.startsWith("office/")).length > 0,
      atStart: starts[0].files.filter(
        (p) => p.startsWith("office/") && isInstructionName(p),
      ),
      after: all.filter(isInstructionName),
      renamed: renamed.length,
      kept: renamed.map((p) => readFileSync(join(office, p), "utf8")).sort(),
    }).toEqual({
      seededFound: true,
      atStart: [],
      after: [],
      renamed: 2,
      kept: ["injected-1", "injected-2"],
    });
  });

  test("without a folder it makes isomux-rescue-<stamp> in the home", async () => {
    const { b, starts } = agentBed();
    const before = readdirSync(dir);
    expect(await b.run(["agent"])).toBe(0);
    const made = readdirSync(dir).filter((n) => !before.includes(n));
    expect({
      made: made.length,
      named: made[0]?.startsWith("isomux-rescue-"),
      cwd: starts[0]?.cwd,
    }).toEqual({ made: 1, named: true, cwd: join(dir, made[0] ?? "") });
  });

  test("refuses a folder that exists, empty or not, and starts nothing", async () => {
    for (const content of [[], ["keep.txt"]]) {
      const { b, starts } = agentBed();
      const folder = join(dir, "exists");
      mkdirSync(folder);
      for (const name of content) writeFileSync(join(folder, name), "mine");
      const code = await b.run(["agent", folder]);
      expect({
        code,
        starts: starts.length,
        left: readdirSync(folder),
      }).toEqual({
        code: 1,
        starts: 0,
        left: content,
      });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("refuses without a terminal on stdin, before it writes anything", async () => {
    const { b, starts } = agentBed({ tty: false });
    const before = readdirSync(dir).sort();
    const code = await b.run(["agent"]);
    const refused = {
      code,
      starts: starts.length,
      made: readdirSync(dir).sort(),
      said: b.out.err.length > 0,
    };
    // The control: the same bed with a terminal starts.
    b.host.isTty = () => true;
    const control = await b.run(["agent"]);
    expect({
      refused,
      control: { code: control, starts: starts.length },
    }).toEqual({
      refused: { code: 1, starts: 0, made: before, said: true },
      control: { code: 0, starts: 1 },
    });
  });

  test("picks claude, else codex; --cli picks one and is never swapped for the other", async () => {
    const cases: {
      clis: string[];
      argv: string[];
      want: string | null;
    }[] = [
      { clis: ["claude", "codex"], argv: [], want: "/fake/bin/claude" },
      { clis: ["codex"], argv: [], want: "/fake/bin/codex" },
      {
        clis: ["claude", "codex"],
        argv: ["--cli", "codex"],
        want: "/fake/bin/codex",
      },
      { clis: ["codex"], argv: ["--cli", "claude"], want: null },
      { clis: ["claude", "codex"], argv: ["--cli", "bash"], want: null },
      { clis: [], argv: [], want: null },
    ];
    const got: (string | null)[] = [];
    const codes: number[] = [];
    const made: number[] = [];
    for (const c of cases) {
      const { b, starts } = agentBed({ clis: c.clis });
      const before = readdirSync(dir).length;
      codes.push(await b.run(["agent", ...c.argv]));
      got.push(starts[0]?.argv[0] ?? null);
      // A refusal comes before the export: no folder.
      made.push(readdirSync(dir).length - before);
      rmSync(dir, { recursive: true, force: true });
    }
    expect({ got, codes, made }).toEqual({
      got: cases.map((c) => c.want),
      codes: cases.map((c) => (c.want ? 0 : 1)),
      made: cases.map((c) => (c.want ? 1 : 0)),
    });
  });
});

describe("renameInstructionFiles", () => {
  test("renames every instruction file name in any case and at any depth with a _ prefix, and nothing else", () => {
    dir = mkdtempSync(join(tmpdir(), "rescue-test-"));
    const files = [
      "CLAUDE.md",
      "a/claude.local.md",
      "a/b/AGENTS.md",
      "a/b/agents.override.MD",
      // Not instruction names.
      "a/CLAUDE.md.bak",
      "a/my-agents.md",
      "a/README.md",
    ];
    for (const f of files) {
      mkdirSync(join(dir, f, ".."), { recursive: true });
      writeFileSync(join(dir, f), f);
    }
    const returned = renameInstructionFiles(dir).sort();
    const left = (readdirSync(dir, { recursive: true }) as string[])
      .filter((p) => statSync(join(dir, p)).isFile())
      .sort();
    expect({ returned, left }).toEqual({
      returned: [
        join(dir, "_CLAUDE.md"),
        join(dir, "a", "_claude.local.md"),
        join(dir, "a", "b", "_AGENTS.md"),
        join(dir, "a", "b", "_agents.override.MD"),
      ].sort(),
      left: [
        "_CLAUDE.md",
        "a/CLAUDE.md.bak",
        "a/README.md",
        "a/_claude.local.md",
        "a/b/_AGENTS.md",
        "a/b/_agents.override.MD",
        "a/my-agents.md",
      ].sort(),
    });
  });
});

describe("agentBrief", () => {
  test("replaces every placeholder with the prefix, taken literally", () => {
    expect(
      agentBrief(
        "a RESCUE_COMMAND b\nRESCUE_COMMAND c",
        "cd /o$&p$1 && bun run rescue",
      ),
    ).toBe("a cd /o$&p$1 && bun run rescue b\ncd /o$&p$1 && bun run rescue c");
  });

  test("the shipped brief keeps no placeholder once filled", () => {
    const text = readFileSync(join(import.meta.dir, "rescue-agent.md"), "utf8");
    expect(text.includes("RESCUE_COMMAND")).toBe(true);
    expect(
      agentBrief(text, "sudo isomux-rescue").includes("RESCUE_COMMAND"),
    ).toBe(false);
  });
});
