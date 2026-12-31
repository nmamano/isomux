// The office move in this office (internal-docs/office-move-design.md): the
// state of one boot, both sides' wiring over the live managers, the boot steps
// after a move, and the boots of the MOVE-locked and swap-failed servers. New
// code that wires the move goes here; its routes' logic stays in
// server/office-move*.ts.
import { officeAuditStore, recordAudit } from "./audit-store.ts";
import type { AuditActor } from "../shared/audit.ts";
import { isClaudeCodeAuthenticated } from "./backends/claude-install-check.ts";
import { isCodexAuthenticated } from "./backends/codex/native-bin.ts";
import { buildOfficeEnv } from "./env-loader.ts";
import { restartOfficeProcess } from "./server-stop.ts";
import {
  loadServerConfig,
  loadAgentHistory,
  readSessionCwds,
} from "./persistence.ts";
import { currentBackupDir } from "./backup.ts";
import { getVersionInfo, PROJECT_ROOT } from "./version.ts";
import { resolveCwd } from "./cwd-utils.ts";
import { LOBBY_ROOM_ID } from "../shared/types.ts";
import { listUsers, getUserById } from "./users.ts";
import { homedir, userInfo } from "os";
import { join } from "path";
import { buildPublicOrigin } from "./auth.ts";
import { companyAllows } from "./company-sign-in/accounts.ts";
import { appRegistry } from "./app-registry.ts";
import { RECEPTIONIST_NAME } from "./welcome-opencode-model.ts";
import {
  createMoveIn,
  MOVE_IN_LIMITS,
  MOVE_IN_TIMING,
  type MoveIn,
  type MoveInDeps,
  type MoveInLimits,
  type MoveInTiming,
} from "./office-move-in.ts";
import {
  createOfficeMoveFrontDoor,
  MOVE_AUDIT_ACTOR,
  requestStopForMove,
  type OfficeMoveFrontDoor,
} from "./office-move-routes.ts";
import {
  createMovePreflightJobs,
  spawnPreflightExec,
  type MovePreflightJobs,
  type MovePreflightResult,
  type PreflightExec,
  type TurnInFlight,
} from "./office-move-preflight.ts";
import {
  listAgentUnits,
  officeRestartPolicy,
  restoreUnitsAfterMove,
  stopRecordedUnits,
  type AgentUnit,
  type UnitRunner,
} from "./office-move-units.ts";
import {
  cancelMoveOf,
  clearMoveCancelled,
  MOVE_SCRATCH_DIR,
  MOVE_STATE_FILE,
  readMoveCancelled,
  readMoveState,
  type MoveOfficeUnit,
} from "./office-move.ts";
import { startMoveLockedOffice } from "./move-locked-office.ts";
import {
  readMovedIn,
  writeMovedInReport,
  type MoveInReport,
} from "./office-move-swap.ts";
import { startSwapFailedOffice } from "./move-swap-failed-office.ts";
import { createMovePull, movePullForBoot } from "./move-pull-boot.ts";
import {
  MOVE_MEMBER_UNITS_FILE,
  readMemberUnitsRecord,
  restoreMemberUnits,
  type MoveMember,
  type MoveMembersCheck,
} from "./office-move-members.ts";
import {
  memberUnitRunner,
  moveMembersCheck,
  passwdEntry,
  productionMemberHomeSource,
} from "./office-move-member-wiring.ts";
import { createSystemdHost } from "./app-supervisor.ts";
import { officeUnitFromCgroup, unitPrefixFor } from "./office-units.ts";
import { AGENT_ROOT, AGENT_ROOT_IS_DEFAULT } from "./split/roots.ts";
import { allowMoveRedeemRequest } from "./ready-limiter.ts";
import {
  lockOfficeNow,
  officeLockedNow,
  closeOfficeSockets,
} from "./office-lock-gate.ts";
import { STATE_ROOT } from "./config.ts";
import {
  memberOsUserRecordsForMove,
  memberOsUsersForMove,
  memberOsUserState,
} from "./member-os-users.ts";
import { collectMoveOutsideFolders } from "./office-move-outside.ts";
import type { MoveOutsideFolders } from "../shared/office-move.ts";
import { listRemovedMembers } from "./removed-members.ts";
import { PORT } from "./office-front-door.ts";
import { stopAppsForLock } from "./lockdown.ts";
import { existsSync, readFileSync, rmSync, statfsSync } from "node:fs";
import { sweepMovedHomes } from "./office-move-members-in.ts";
import {
  agentManager,
  cronjobManager,
  appSupervisor,
} from "./office-managers.ts";
import { WELCOME_AGENT_NAMES } from "./office-onboarding.ts";
import {
  lockedOfficeApps,
  keepStoppingLockedMemberApps,
  lockdownApps,
} from "./office-apps.ts";

export interface MoveSeams {
  /** The office user's home. Production: homedir(). A test office whose
   *  state root is a temp folder passes the folder that holds it. */
  home?: string;
  runUnits?: UnitRunner;
  exec?: PreflightExec;
  requestStop?: (units: AgentUnit[]) => void;
  cgroupText?: string;
  aptHistoryPath?: string;
  /** The new office's side (slice 2b): the requests to the old office, the
   *  free-space read, shorter waits. */
  moveIn?: {
    fetch?: MoveInDeps["fetch"];
    statfs?: MoveInDeps["statfs"];
    timing?: Partial<MoveInTiming>;
    limits?: Partial<MoveInLimits>;
    /** Slice 2c-1: the restart after finish. */
    requestRestart?: () => void;
  };
}

// The move routes the new box calls (task 78733adf). Built at the first
// /api/move/ request, over the seams buildExecutorDeps recorded.
let officeMoveSeams: MoveSeams = {};
let officeMoveFrontDoor: OfficeMoveFrontDoor | null = null;
let officeMovePreflights: MovePreflightJobs | null = null;
/** Slice 4: an ended pairing stops the live pass's streams and deletes the
 *  move scratch, also when this process never served a move request. */
export function endOfficeMovePull(): void {
  officeMoveFrontDoor?.endPull();
  rmSync(join(STATE_ROOT, MOVE_SCRATCH_DIR), { recursive: true, force: true });
}
/** A lock ends a move into this office, when one was ever used here. */
export function endOfficeMoveInForLock(): void {
  officeMoveIn?.endForLock();
}
/** The cancel of a pairing: its preflights go, then the live pass. */
export function clearOfficeMovePairing(): void {
  officeMovePreflights?.clear();
  endOfficeMovePull();
}
/** This member may give the office away no more: the move that they began
 *  ends. Returns whether there was one. Throws only when the move is still
 *  open. */
export function cancelOfficeMoveOf(userId: string, actor: AuditActor): boolean {
  // Also when the move could not end: what runs for it now stops.
  const stop = () => {
    try {
      clearOfficeMovePairing();
    } catch (err) {
      console.error("[move] could not clear an ended pairing:", err);
    }
  };
  try {
    const name = getUserById(userId)?.name;
    if (!cancelMoveOf(STATE_ROOT, userId, new Date(), name)) return false;
  } catch (err) {
    stop();
    throw err;
  }
  stop();
  try {
    recordAudit({
      actor,
      operation: "office.cancelMove",
      targets: ["office"],
      fields: [],
    });
  } catch (err) {
    console.error("[move] could not write the audit row:", err);
  }
  return true;
}
/** Per boot: the harness boots several offices in one process. */
export function resetOfficeMove(seams: MoveSeams): void {
  officeMoveSeams = seams;
  officeMoveFrontDoor = null;
  officeMovePreflights = null;
  officeMoveIn = null;
}
export function currentOfficeMove(): OfficeMoveFrontDoor {
  officeMoveFrontDoor ??= buildOfficeMoveFrontDoor(officeMoveSeams);
  return officeMoveFrontDoor;
}
// The new office's side of a move (slice 2b), built at the first use.
let officeMoveIn: MoveIn | null = null;
export function currentMoveIn(): MoveIn {
  officeMoveIn ??= buildMoveIn(officeMoveSeams);
  return officeMoveIn;
}
function buildMoveIn(seams: MoveSeams): MoveIn {
  const version = getVersionInfo();
  const home = seams.home ?? homedir();
  return createMoveIn({
    stateRoot: STATE_ROOT,
    home,
    fetch: seams.moveIn?.fetch ?? ((url, init) => fetch(url, init)),
    ours: () => ({
      release: version.release,
      commit: version.commit,
      homePath: home,
      stateRoot: STATE_ROOT,
    }),
    freshness: () => {
      // The seed's first front room (the welcome agents) and the lobby.
      const firstRoom = agentManager
        .getRooms()
        .find((r) => r.id !== LOBBY_ROOM_ID)?.id;
      const tasks = (
        officeAuditStore()
          .db.query("SELECT count(*) AS n FROM tasks")
          .get() as { n: number }
      ).n;
      return {
        users: [...listUsers(), ...listRemovedMembers().map((m) => m.user)].map(
          (u) => ({ role: u.role }),
        ),
        agents: [
          ...agentManager
            .getAllAgents()
            .map((a) => ({ name: a.name, roomId: a.roomId ?? null })),
          ...agentManager
            .getKilledAgentSummaries()
            .map((k) => ({ name: k.name, roomId: k.lastRoomId })),
        ],
        seededAgents: [
          ...(firstRoom
            ? WELCOME_AGENT_NAMES.map((name) => ({ name, roomId: firstRoom }))
            : []),
          { name: RECEPTIONIST_NAME, roomId: LOBBY_ROOM_ID },
        ],
        apps: appRegistry.list().length,
        tasks,
      };
    },
    statfs: seams.moveIn?.statfs ?? ((path) => statfsSync(path)),
    audit: (operation, actor) =>
      recordAudit({
        actor,
        operation,
        targets: ["office"],
        fields: [],
      }),
    box: () => {
      let backupDir: string | null = null;
      try {
        backupDir = currentBackupDir();
      } catch {
        // No backup folder: nothing of it to delete at the swap.
      }
      const pub = buildPublicOrigin();
      const cfg = loadServerConfig();
      const external = cfg.externalAccess ?? cfg.publicOrigin !== null;
      return {
        loopbackOnly: cfg.networkBind === "loopback" || !external,
        codeDir: PROJECT_ROOT,
        backupDir,
        officeUnit: officeOwnUnit(seams),
        restartPolicy:
          officeRestartPolicy(moveCgroupText(seams), moveUnitRunner(seams))
            ?.restart ?? null,
        publicOrigin: pub.source === "config" ? pub.origin : null,
      };
    },
    // After the 202 is out.
    requestRestart:
      seams.moveIn?.requestRestart ??
      (() => void setTimeout(restartOfficeProcess, 200)),
    now: () => new Date(),
    timing: { ...MOVE_IN_TIMING, ...seams.moveIn?.timing },
    limits: { ...MOVE_IN_LIMITS, ...seams.moveIn?.limits },
  });
}
export function moveUnitRunner(seams: MoveSeams): UnitRunner {
  return seams.runUnits ?? ((argv) => createSystemdHost().run(argv));
}

export function moveCgroupText(seams: MoveSeams): string {
  if (seams.cgroupText !== undefined) return seams.cgroupText;
  try {
    return readFileSync("/proc/self/cgroup", "utf8");
  } catch {
    return "";
  }
}

/** This office's own user unit and its file (slice 2c-1): the new office's
 *  swap keeps it, and sets the old office's aside. null for a system unit
 *  or none. */
function officeOwnUnit(seams: MoveSeams): MoveOfficeUnit | null {
  const run = moveUnitRunner(seams);
  const policy = officeRestartPolicy(moveCgroupText(seams), run);
  if (!policy || policy.manager !== "user") return null;
  const r = run([
    "systemctl",
    "--user",
    "show",
    "--property=FragmentPath",
    "--value",
    policy.unit,
  ]);
  const fragmentPath = r.code === 0 ? r.stdout.trim() : "";
  return { name: policy.unit, fragmentPath: fragmentPath || null };
}

function buildOfficeMoveFrontDoor(seams: MoveSeams): OfficeMoveFrontDoor {
  const runUnits: UnitRunner =
    seams.runUnits ?? ((argv) => createSystemdHost().run(argv));
  const cgroupText = (): string => {
    if (seams.cgroupText !== undefined) return seams.cgroupText;
    try {
      return readFileSync("/proc/self/cgroup", "utf8");
    } catch {
      return "";
    }
  };
  const home = seams.home ?? homedir();
  const listUnits = (): AgentUnit[] =>
    listAgentUnits(runUnits, {
      home,
      appPrefix: unitPrefixFor(AGENT_ROOT, AGENT_ROOT_IS_DEFAULT),
      officeUnit: officeUnitFromCgroup(cgroupText()),
      uid: process.getuid?.() ?? -1,
    });
  const restartPolicy = () => officeRestartPolicy(cgroupText(), runUnits);
  const turnsInFlight = (): TurnInFlight[] =>
    agentManager
      .getManifest()
      .filter((a) => a.inFlightTurn)
      .map((a) => ({
        agentId: a.id,
        name: a.name,
        roomName: a.roomName ?? null,
      }));
  // The host names the old office answers on: its public origin and the
  // origin the code carries. Loopback names would match every local URL.
  const hosts = (): string[] => {
    const names = new Set<string>();
    const add = (origin: string | undefined) => {
      try {
        if (origin) names.add(new URL(origin).hostname);
      } catch {
        // Not an origin.
      }
    };
    add(buildPublicOrigin().origin);
    add(readMoveState(STATE_ROOT, new Date()).current?.origin);
    return [...names].filter(
      (h) => h !== "localhost" && !/^127\./.test(h) && h !== "[::1]",
    );
  };
  let backupDir: string | null = null;
  try {
    backupDir = currentBackupDir();
  } catch {
    // No backup folder: nothing of it to leave out.
  }
  // Slice 5b: the folders outside the home that the office's records name.
  const outsideFolders = (): MoveOutsideFolders => {
    const paths: string[] = [];
    const add = (p: string | null | undefined) => {
      if (typeof p === "string" && p) paths.push(resolveCwd(p));
    };
    const agents = agentManager.getAllAgents();
    const history = loadAgentHistory();
    for (const a of agents) add(a.cwd);
    for (const h of Object.values(history)) add(h.cwd);
    // A history-only agent by its last name; a strict read: a session the
    // office cannot read fails the check, with the agent's name.
    const named = new Map(agents.map((a) => [a.id, a.name]));
    for (const [id, h] of Object.entries(history))
      if (!named.has(id)) named.set(id, h.name || id);
    for (const cwd of readSessionCwds(
      [...named].map(([id, name]) => ({ id, name })),
    ))
      add(cwd);
    for (const room of agentManager.getRooms()) add(room.cwd);
    for (const app of appRegistry.list()) {
      add(app.cwd);
      add(app.dataDir);
    }
    for (const job of cronjobManager.listCronjobs()) add(job.cwd);
    return collectMoveOutsideFolders({
      paths,
      home,
      stateRoot: STATE_ROOT,
      codeDir: PROJECT_ROOT,
      backupDir,
      uid: process.getuid?.() ?? -1,
    });
  };
  // Slice 5c-1: the members with their own OS user, checked through their
  // runners. The live pass walks the ready ones of the last check (the
  // preflight runs before it, and again after it).
  let lastReadyMembers: MoveMember[] = [];
  const moveMembers = async (): Promise<MoveMembersCheck> => {
    const check = await moveMembersCheck({
      stateRoot: STATE_ROOT,
      officeHome: home,
      appPrefix: unitPrefixFor(AGENT_ROOT, AGENT_ROOT_IS_DEFAULT),
      nameOf: (id) => getUserById(id)?.name ?? null,
    });
    lastReadyMembers = "broken" in check ? [] : check.ready;
    return check;
  };
  const preflight = createMovePreflightJobs({
    home,
    hosts,
    apps: () =>
      appRegistry.list().map((a) => ({ name: a.name, folder: a.cwd })),
    turnsInFlight,
    listUnits,
    restartPolicy,
    memberOsUsers: moveMemberOsUsers,
    moveMembers,
    outsideFolders,
    exec: seams.exec ?? spawnPreflightExec,
    osUser: userInfo().username,
    aptHistoryPath: seams.aptHistoryPath ?? "/var/log/apt/history.log",
    now: () => Date.now(),
  });
  officeMovePreflights = preflight;
  const version = getVersionInfo();
  return createOfficeMoveFrontDoor({
    // Slice 4: the live pass, while paired.
    pull: createMovePull({
      stateRoot: STATE_ROOT,
      home,
      codeDir: PROJECT_ROOT,
      backupDir,
      outside: () => outsideFolders().move,
      members: () => lastReadyMembers,
      memberSource: productionMemberHomeSource,
      officeSignIns: () => {
        const env = buildOfficeEnv();
        return [
          ...(isClaudeCodeAuthenticated(env) ? ["claude"] : []),
          ...(isCodexAuthenticated(env) ? ["codex"] : []),
        ];
      },
      now: () => new Date(),
    }),
    stateRoot: STATE_ROOT,
    paused: (id) =>
      getUserById(id)?.role !== "owner" || !companyAllows(id, "move-code"),
    ours: () => ({
      release: version.release,
      commit: version.commit,
      homePath: home,
      stateRoot: STATE_ROOT,
      officeUnit: officeOwnUnit(seams),
    }),
    preflight,
    turnsInFlight,
    restartPolicy: () => restartPolicy()?.restart ?? null,
    memberOsUsers: moveMemberOsUsers,
    moveMembers,
    stopMemberUnits: (member, units) =>
      stopRecordedUnits(memberUnitRunner(member), units),
    outsideFolders,
    listUnits,
    lockProcess: () => {
      lockOfficeNow();
      closeOfficeSockets();
    },
    audit: ({ operation, actor }) =>
      recordAudit({ actor, operation, targets: ["office"], fields: [] }),
    requestStop:
      seams.requestStop ??
      ((units) =>
        requestStopForMove({
          stopApps: () =>
            stopAppsForLock(STATE_ROOT, lockdownApps(appSupervisor)),
          stopUnits: () => stopRecordedUnits(runUnits, units),
        })),
    allow: (source) => allowMoveRedeemRequest(source.client, Date.now()),
    now: () => new Date(),
  });
}

/** The members with their own OS user, for the move's preflight and lock
 *  (slice 3), read from the disk now. */
function moveMemberOsUsers(): MovePreflightResult["memberOsUsers"] {
  return memberOsUsersForMove(
    STATE_ROOT,
    (id) => getUserById(id)?.name ?? null,
  );
}

/** The first normal boot after a move ended without moving (task 78733adf):
 *  a cancel by code, or a lockdown that won and was unlocked. Audits the
 *  cancel and puts the agent-made units back. The apps come back through the
 *  lock's apps record (restartAppsAfterLock). */
export function finishMoveAtBoot(): void {
  const seams = officeMoveSeams;
  const cancelled = readMoveCancelled(STATE_ROOT);
  if (cancelled) {
    rmSync(join(STATE_ROOT, MOVE_STATE_FILE), { force: true });
    recordAudit({
      actor: { ...MOVE_AUDIT_ACTOR, name: "Move code" },
      operation: "office.cancelMove",
      targets: ["office"],
      fields: [],
    });
    clearMoveCancelled(STATE_ROOT);
  }
  if (readMoveState(STATE_ROOT, new Date()).current?.state === "move") return;
  sweepMovedHomesAtBoot();
  const runUnits: UnitRunner =
    seams.runUnits ?? ((argv) => createSystemdHost().run(argv));
  // The first boot after a move-in (slice 2c-1): the unit files came with
  // the old office's home, so systemd reads them before the restore.
  const movedIn = readMovedIn(STATE_ROOT);
  if (movedIn && movedIn.report.units === null) {
    const r = runUnits(["systemctl", "--user", "daemon-reload"]);
    if (r.code !== 0)
      console.error(
        `[move-in] systemctl daemon-reload failed: ${r.stderr.trim() || `exit ${r.code}`}`,
      );
  }
  const { restored, failed } = restoreUnitsAfterMove(STATE_ROOT, runUnits);
  if (movedIn) finishMoveInAtBoot(movedIn.report, { restored, failed });
  if (restored.length > 0)
    console.log(
      `[move] put back the units the move stopped: ${restored.join(", ")}`,
    );
  for (const f of failed)
    console.error(`[move] could not put back the unit ${f.name}: ${f.reason}`);
}

/** Slice 5c-2: the moved home of a member who is no longer movedIn goes (a
 *  crash between her go-on's record write and the delete). Not while the
 *  record cannot be read: then no one counts as movedIn. */
function sweepMovedHomesAtBoot(): void {
  try {
    const read = memberOsUserRecordsForMove(STATE_ROOT, () => null);
    if ("broken" in read) return;
    const movedIn = new Set(
      read.members.filter((m) => m.movedIn).map((m) => m.userId),
    );
    const removed = sweepMovedHomes(STATE_ROOT, (id) => movedIn.has(id));
    if (removed.length > 0)
      console.log(
        `[move-in] removed the moved homes that were placed already: ${removed.join(", ")}`,
      );
  } catch (err) {
    console.error("[move-in] could not check the moved homes:", err);
  }
}

/** Slice 5c-1: a member's units that a move stopped come back at her
 *  runner's first connect after a normal boot (a cancel, a lockdown that
 *  won and was unlocked). Not for a member who came with a move: the
 *  enable command's go-on places her home, then restores her units
 *  (slice 5c-2). */
export function restoreMemberUnitsAtConnect(userId: string): void {
  try {
    if (!existsSync(join(STATE_ROOT, MOVE_MEMBER_UNITS_FILE))) return;
    if (!readMemberUnitsRecord(STATE_ROOT).some((r) => r.userId === userId))
      return;
    if (officeLockedNow()) return;
    if (readMoveState(STATE_ROOT, new Date()).current?.state === "move") return;
    const state = memberOsUserState(userId);
    if (state.kind !== "isolated" || state.movedIn) return;
    const home = passwdEntry(state.osUser.name);
    if (!home || home.uid !== state.osUser.uid) return;
    const result = restoreMemberUnits(
      STATE_ROOT,
      userId,
      memberUnitRunner({
        osUser: state.osUser.name,
        uid: state.osUser.uid,
        home: home.home,
      }),
    );
    if (!result) return;
    if (result.restored.length > 0)
      console.log(
        `[move] put back the units of ${userId} the move stopped: ${result.restored.join(", ")}`,
      );
    for (const f of result.failed)
      console.error(
        `[move] could not put back the unit ${f.name} of ${userId}: ${f.reason}`,
      );
  } catch (err) {
    console.error(`[move] could not put back the units of ${userId}:`, err);
  }
}

/** The first normal boot after a move-in: the report gets the units the
 *  boot put back, and the audit row is written once. */
function finishMoveInAtBoot(
  report: MoveInReport,
  units: { restored: string[]; failed: { name: string; reason: string }[] },
): void {
  const next: MoveInReport = { ...report, units: report.units ?? units };
  if (!next.audited) {
    try {
      recordAudit({
        actor: report.by,
        operation: "office.moveInSwapped",
        targets: ["office"],
        fields: [],
      });
      next.audited = true;
    } catch (err) {
      console.error("[move-in] could not write the audit row:", err);
    }
  }
  if (next.units === report.units && next.audited === report.audited) return;
  writeMovedInReport(STATE_ROOT, next);
  // The move-in read the state at its build.
  currentMoveIn().recoverAtBoot();
}

// The swap-failed server binds as this office did when the owner finished
// (swap.json), never by the state root: it may hold the old office's
// settings by then.
export function startSwapFailedOfficeFromBoot(failure: {
  step: string;
  message: string;
  loopbackOnly: boolean;
}): void {
  startSwapFailedOffice({
    failure: { step: failure.step, message: failure.message },
    port: PORT,
    ...(failure.loopbackOnly ? { hostname: "127.0.0.1" } : {}),
    // After the answer is out; the swap resumes at the next boot.
    requestRestart: () => void setTimeout(restartOfficeProcess, 200),
    now: () => new Date(),
  });
}

// The MOVE-locked server binds where the locked office would.
export async function startMoveLockedOfficeFromBoot(): Promise<void> {
  const cfg = loadServerConfig();
  const external = cfg.externalAccess ?? cfg.publicOrigin !== null;
  const loopback = cfg.networkBind === "loopback" || !external;
  const now = () => new Date();
  await startMoveLockedOffice({
    stateRoot: STATE_ROOT,
    ...movePullForBoot({
      stateRoot: STATE_ROOT,
      home: homedir(),
      codeDir: PROJECT_ROOT,
      backupDir: currentBackupDir(),
      memberSource: productionMemberHomeSource,
      now,
    }),
    port: PORT,
    ...(loopback ? { hostname: "127.0.0.1" } : {}),
    apps: lockedOfficeApps(),
    runUnits: (argv) => createSystemdHost().run(argv),
    // Restart=always starts the office again, now in a normal boot.
    requestStop: restartOfficeProcess,
    now,
  });
  keepStoppingLockedMemberApps();
  stopMemberUnitsAgain(now());
}

/** Slice 5c-1: the MOVE-locked boot stops the members' recorded units again
 *  through their runners (a safety net, as for the office's units). A
 *  runner that does not answer is logged. */
function stopMemberUnitsAgain(now: Date): void {
  try {
    const current = readMoveState(STATE_ROOT, now).current;
    if (!current || (current.state !== "move" && current.state !== "moved"))
      return;
    const members = current.members ?? [];
    for (const record of readMemberUnitsRecord(STATE_ROOT)) {
      const member = members.find((m) => m.userId === record.userId);
      if (member && record.units.length > 0)
        stopRecordedUnits(memberUnitRunner(member), record.units);
    }
  } catch (err) {
    console.error("[move] could not stop the members' units again:", err);
  }
}
