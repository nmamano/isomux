// A manager change between hosts (internal-docs/member-os-user-design.md
// 2.4, task abdb452b): the agent and its files move from the OS user its
// old manager's agents run as to the new manager's. office->member,
// member->office and member->member (through the office). The steps reuse
// the file moves of enable and disable (member-move.ts, member-move-out.ts)
// for this one agent's sessions and the data of the apps it made.
// A change on the office's host comes here too when the agent, or an app or a
// schedule it made, may not keep its folder there (office-folder-rule.ts):
// the same hold, folders and records, but no file moves and its apps run on.

import { join } from "node:path";
import type { AgentHost } from "./agent-host.ts";
import { agentMoveRunning, setAgentMovePhase } from "./agent-host-work.ts";
import { agentCwdProblem, agentHome } from "./agent-folder.ts";
import {
  appsArrive,
  appsLeave,
  appsPutBack,
  madePrivateLine,
  reasonWithPrivateApps,
  OFFICE_APP_DATA_ROOT,
  type LeftApp,
} from "./member-app-move.ts";
import type { JudgedApp } from "./app-owner-move.ts";
import type { AccessMoveDown, CeilingClamp } from "./member-ceiling.ts";
import {
  hostAnswers,
  hostFor,
  memberHostConnected,
  memberIsMoving,
  memberShareOf,
} from "./member-hosts.ts";
import {
  applyMemberMovePins,
  planAgentMoveIn,
  planAgentMoveInFromOut,
  stageMemberMove,
  type MemberMoveAgent,
  type MemberMovePlan,
  type PinChange,
  type StagedMove,
} from "./member-move.ts";
import type { MoveLeft } from "./member-move-left.ts";
import {
  planAgentMoveOut,
  transferMemberFilesOut,
  type MemberMoveOutPlan,
  type MoveOutResult,
} from "./member-move-out.ts";
import { hasMemberOsUser, memberOsUserState } from "./member-os-users.ts";
import {
  officeFolderVerdict,
  takenVerdict,
  type OfficeFolderVerdict,
} from "./office-folder-rule.ts";
import { removeMemberShareFiles } from "./member-share-files.ts";
import { claimMemberMoves, releaseMemberMoves } from "./member-user-admin.ts";
import { getUserById } from "./users.ts";
import type { CwdProblem } from "./cwd-utils.ts";
import {
  grantAt,
  type AgentAccess,
  type AgentAccessGrant,
} from "../shared/agent-access.ts";
import type { AgentInfo, AppRecord, Cronjob } from "../shared/types.ts";
import {
  FOLDER_RULES_UNCHECKED,
  type FolderFailure,
} from "./policy/folders.ts";

// What the setManager write of a host move does around the fields: pins
// before them (to the office) or after them (to a member), so a stop in
// between never gives an office-user agent a pin into a member's home. The
// beforeManagerChange guard lets exactly this agent, from and to, through
// for this one write.
export interface AgentHostChange {
  from: string | null;
  to: string;
  beforeFields: () => void;
  afterFields: () => void;
  // The folder the agent gets, when the move changed it (the notice names
  // the old one).
  cwd: { from: string; to: string } | null;
  // The agent as the move judged it. setManager throws before the first
  // write when the live agent has another folder or engine.
  judged: { cwd: string; agentType: AgentInfo["agentType"] };
  // The apps that stay with the old manager (the folder rule), for the
  // notice.
  appsStayed: string[];
}

// A schedule's folder as the move judged it by the new host's rule.
export interface JudgedSchedule {
  id: string;
  cwd: string;
  fits: boolean;
}

export interface JudgedSchedules {
  judged: readonly JudgedSchedule[];
  // The agent's folder under its new manager: it passed the rule, and a
  // schedule whose folder did not gets it.
  folder: string;
}

// What the agent manager and the office give the move (set at startup).
export interface AgentHostMoveWiring {
  getAgent: (agentId: string) => AgentInfo | undefined;
  // The ceiling clamp for the new manager (memberCeiling.clampFor); pure.
  clampFor: (agent: AgentInfo, toUserId: string) => CeilingClamp;
  setAccess: (agentId: string, grant: AgentAccessGrant) => Promise<unknown>;
  // Moves the agent down for the clamp; throws when it cannot.
  moveAccessDown: (
    agentId: string,
    grant: AgentAccessGrant,
  ) => Promise<AccessMoveDown>;
  // The per-agent hold: the queue, the turn, and everything that runs for
  // the agent on its host. Resolves once all of it has ended; rejects when
  // something does not end.
  holdAgent: (agentId: string) => Promise<void>;
  releaseAgent: (agentId: string) => void;
  setManager: (
    agentId: string,
    toUserId: string,
    manager: string,
    changedBy: string,
    hostChange: AgentHostChange,
  ) => Promise<AgentInfo | null>;
  // The apps the agent made that `fromUserId` owns (the ones a manager
  // change moves).
  agentApps: (agentId: string, fromUserId: string | null) => AppRecord[];
  // The schedules the agent made that `fromUserId` owns (the ones a manager
  // change moves).
  agentSchedules: (agentId: string, fromUserId: string | null) => Cronjob[];
  // The office part of a manager change after the agent's own: the apps,
  // schedules and webhooks to the new manager. Of the apps, only `apps`
  // move; any other app the agent made stays with the old manager. Every
  // schedule moves, by the folders the move judged.
  transferMade: (
    agentId: string,
    fromUserId: string | null,
    toUserId: string,
    apps: readonly JudgedApp[],
    schedules: JudgedSchedules,
  ) => void;
  // The chat line of a failed move, with its reason (the request may have
  // been cut, so the chat tells it too).
  systemLine: (agentId: string, text: string) => void;
  // The chat line of a move that left conversations of the agent behind.
  leftLine?: (agentId: string, left: MoveLeft[]) => void;
  // The agent's Skill menu and skill folder, for its new host.
  refreshSkills?: (agentId: string) => void;
}

// The file and host steps; real functions by default, stand-ins in tests.
export interface AgentHostMoveDeps {
  hasOsUser: (userId: string | null) => boolean;
  // The connected host of a member who has an OS user, or undefined.
  memberHost: (userId: string) => AgentHost | undefined;
  // The go-on/disable busy set (member-user-admin.ts): false when one of
  // them is busy, and then nothing is claimed.
  // `involved`: the old and the new manager whose agents run on the
  // office's host. They are not claimed, but no go-on of theirs may run.
  claimMembers: (userIds: string[], involved: string[]) => boolean;
  releaseMembers: (userIds: string[], involved: string[]) => void;
  planIn: (
    agent: MemberMoveAgent,
    fromUserId: string | null,
    toUserId: string,
    appTrees: { src: string; destParts: string[] }[],
  ) => MemberMovePlan;
  planInFromOut: (
    agent: MemberMoveAgent,
    out: MoveOutResult,
    toUserId: string,
  ) => MemberMovePlan;
  stageIn: (plan: MemberMovePlan, host: AgentHost) => Promise<StagedMove>;
  planOut: (
    agent: MemberMoveAgent,
    fromUserId: string,
    host: AgentHost,
    appNames: string[],
  ) => MemberMoveOutPlan;
  transferOut: (
    plan: MemberMoveOutPlan,
    host: AgentHost,
  ) => Promise<MoveOutResult>;
  applyPins: (pins: PinChange[]) => void;
  appsLeave: (userId: string | null, names: string[]) => Promise<LeftApp[]>;
  appsArrive: (userId: string | null, left: readonly LeftApp[]) => void;
  // After the release, for the old and the new manager: the apps that a move
  // left down and that a return of their runner during the move could not
  // start. Never throws.
  appsPutBack: (userId: string | null) => void;
  cwdProblem: (
    cwd: string,
    userId: string | null,
  ) => Promise<CwdProblem | null>;
  // The folder rule of the office user (office-folder-rule.ts).
  officeFolder: (cwd: string, userId: string | null) => OfficeFolderVerdict;
  agentHome: (userId: string | null) => string;
  removeShareFiles: (userId: string, agentId: string) => void;
  refreshSkills: (agentId: string) => void;
  log: (line: string) => void;
}

export type AgentHostMoveResult =
  | { ok: true; agent: AgentInfo }
  | {
      ok: false;
      status: 404 | 409 | 500;
      code:
        | "agent_not_found"
        | "unknown_member"
        | "cannot_move_down"
        | "member_os_user"
        | "move_in_progress"
        | "host_move_failed"
        // The folder rules made no choice for the ceiling (status 500).
        | FolderFailure["failure"];
      reason: string;
    };

export type AgentHostMoveRefusal = Extract<AgentHostMoveResult, { ok: false }>;

// What a manager change answers (transferAgentManager): the agent, null for
// a killed or unknown agent, a refusal of the ceiling or of an unknown
// member, or a host move's refusal or failure.
export type ManagerTransferResult =
  | AgentInfo
  | null
  | "unknown_member"
  | "cannot_move_down"
  | AgentHostMoveRefusal;

export function isHostMoveRefusal(
  value: unknown,
): value is AgentHostMoveRefusal {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { ok?: unknown }).ok === false
  );
}

let wiring: AgentHostMoveWiring | null = null;

export function setAgentHostMoveWiring(next: AgentHostMoveWiring | null): void {
  wiring = next;
}

// The connected runner host of a member whose record is ready (not
// moving, not unfinished, not malformed).
function readyMemberHost(userId: string): AgentHost | undefined {
  const state = memberOsUserState(userId);
  if (state.kind !== "isolated" || state.unfinished) return undefined;
  if (memberIsMoving(userId) || !memberHostConnected(userId)) return undefined;
  return hostFor(userId);
}

const DEFAULT_DEPS: AgentHostMoveDeps = {
  hasOsUser: hasMemberOsUser,
  memberHost: readyMemberHost,
  claimMembers: claimMemberMoves,
  releaseMembers: releaseMemberMoves,
  planIn: planAgentMoveIn,
  planInFromOut: planAgentMoveInFromOut,
  stageIn: stageMemberMove,
  planOut: planAgentMoveOut,
  transferOut: transferMemberFilesOut,
  applyPins: applyMemberMovePins,
  appsLeave: (userId, names) => appsLeave(userId, names),
  appsArrive,
  appsPutBack,
  cwdProblem: agentCwdProblem,
  officeFolder: officeFolderVerdict,
  agentHome,
  removeShareFiles: (userId, agentId) => {
    const share = memberShareOf(userId);
    if (share) removeMemberShareFiles(share, agentId);
  },
  refreshSkills: (agentId) => wiring?.refreshSkills?.(agentId),
  log: (line) => console.log(line),
};
let deps = DEFAULT_DEPS;

// Tests: replace some dependencies; null restores the defaults.
export function setAgentHostMoveDeps(
  over: Partial<AgentHostMoveDeps> | null,
): void {
  deps = over ? { ...DEFAULT_DEPS, ...over } : DEFAULT_DEPS;
}

// True while a host move of the agent runs: its folder, engine, access and
// a kill are refused (409 move_in_progress).
export function agentHostMoving(agentId: string): boolean {
  return agentMoveRunning(agentId);
}

// The agents whose manager changes on one host now. Not a move's phase
// (agent-host-work.ts): it refuses another manager change and nothing else.
const managerChanges = new Set<string>();

export function managerChangeRunning(agentId: string): boolean {
  return managerChanges.has(agentId);
}

// Runs `work`, a manager change of the agent on one host, from its first
// step until what the agent made has passed. The caller asks
// managerChangeRunning in the same synchronous step.
export async function withManagerChange<T>(
  agentId: string,
  work: () => Promise<T>,
): Promise<T> {
  managerChanges.add(agentId);
  try {
    return await work();
  } finally {
    managerChanges.delete(agentId);
  }
}

function refused(
  status: 404 | 409,
  code: Exclude<AgentHostMoveRefusal["code"], "host_move_failed">,
  reason: string,
): AgentHostMoveResult {
  return { ok: false, status, code, reason };
}

// Whether the agents of `toUserId` may use `cwd`: their host can enter it,
// and on the office's host it passes the rule of the office user
// (office-folder-rule.ts). A move to a member needs only the enter: write
// sharing between members is fine. `oneHost`: the agent worked on the office's
// host before too, so a folder that it cannot read is no reason.
async function folderFits(
  cwd: string,
  toUserId: string,
  oneHost: boolean,
): Promise<boolean> {
  try {
    if (oneHost) return takenVerdict(deps.officeFolder(cwd, toUserId)) === null;
    if (await deps.cwdProblem(cwd, toUserId)) return false;
    if (deps.hasOsUser(toUserId)) return true;
    return deps.officeFolder(cwd, toUserId) === "fits";
  } catch {
    return false;
  }
}

// Move `agentId` to `toUserId`, whose agents run on another host, or on the
// office's host too when a folder may not stay.
// The agent goes over at or below the new manager's agent ceiling of that
// moment; a move that fails gives back only what its own move down took.
export async function moveAgentHost(
  agentId: string,
  toUserId: string,
  changedBy: string,
): Promise<AgentHostMoveResult> {
  const w = wiring;
  if (!w) throw new Error("the agent host move is not wired");
  const agent = w.getAgent(agentId);
  if (!agent) return refused(404, "agent_not_found", "Agent not found");
  if (agentHostMoving(agentId))
    return refused(
      409,
      "move_in_progress",
      `${agent.name} is getting a new manager. Try again when that has ended.`,
    );
  const to = getUserById(toUserId);
  if (!to) return refused(404, "unknown_member", "No member has this id");
  const from = agent.userId ?? null;
  // Pure, before anything is held; judged again after the files moved.
  const clamp = w.clampFor(agent, toUserId);
  if (clamp.kind === "unknown")
    return {
      ok: false,
      status: 500,
      code: clamp.failure,
      reason: FOLDER_RULES_UNCHECKED,
    };
  if (clamp.kind === "cannot")
    return refused(409, "cannot_move_down", cannotMoveDown(agent));
  const fromIsolated = !!from && deps.hasOsUser(from);
  const toIsolated = deps.hasOsUser(toUserId);
  const fromHost = from && fromIsolated ? deps.memberHost(from) : undefined;
  const toHost = toIsolated ? deps.memberHost(toUserId) : undefined;
  const osUserNotReady = (manager: string | null | undefined) =>
    refused(
      409,
      "member_os_user",
      `${agent.name} cannot move: the OS user of ${manager ?? "its manager"} is not ready.`,
    );
  if ((fromIsolated && !fromHost) || (toIsolated && !toHost))
    return osUserNotReady(fromIsolated && !fromHost ? agent.manager : to.name);
  const claimed = [
    ...(from && fromIsolated ? [from] : []),
    ...(toIsolated ? [toUserId] : []),
  ];
  const involved = [
    ...(from && !fromIsolated ? [from] : []),
    ...(toIsolated ? [] : [toUserId]),
  ];
  if (!deps.claimMembers(claimed, involved))
    return refused(
      409,
      "move_in_progress",
      "The files of the old or the new manager are moving. Try again later.",
    );
  // Before the first await below: the folders are judged with nothing new
  // starting for the agent.
  setAgentMovePhase(agentId, "moving");
  try {
    // A runner that stopped since it connected: refused before a turn ends.
    const [fromAnswers, toAnswers] = await Promise.all(
      [fromHost, toHost].map(
        async (host) => !host || (await hostAnswers(host)),
      ),
    );
    if (!fromAnswers || !toAnswers)
      return osUserNotReady(!fromAnswers ? agent.manager : to.name);
    return await move(w, {
      agent,
      from,
      to: { id: to.id, name: to.name },
      changedBy,
      fromHost,
      toHost,
    });
  } finally {
    // Whatever happened: the agent starts its work again, on the host of the
    // manager it has now. releaseAgent delivers the queue, which waits for
    // the end of the move.
    setAgentMovePhase(agentId, null);
    try {
      w.releaseAgent(agentId);
    } finally {
      deps.releaseMembers(claimed, involved);
      // A failed move leaves the apps with `from`.
      deps.appsPutBack(from);
      deps.appsPutBack(toUserId);
    }
  }
}

function cannotMoveDown(agent: AgentInfo): string {
  return `${agent.name} cannot run at the highest agent level of this member's permission pack with its engine and model. Change its engine or model first.`;
}

interface MoveInput {
  agent: AgentInfo;
  from: string | null;
  to: { id: string; name: string };
  changedBy: string;
  fromHost: AgentHost | undefined;
  toHost: AgentHost | undefined;
}

async function move(
  w: AgentHostMoveWiring,
  input: MoveInput,
): Promise<AgentHostMoveResult> {
  const { agent, from, to, changedBy, fromHost, toHost } = input;
  const agentId = agent.id;
  const oneHost = !fromHost && !toHost;
  const moveAgent = {
    id: agentId,
    name: agent.name,
    agentType: agent.agentType,
    cwd: agent.cwd,
  };
  // The folder, the apps and the schedules, by the new host's rule.
  const cwdFits = await folderFits(agent.cwd, to.id, oneHost);
  const cwd = cwdFits ? null : { from: agent.cwd, to: deps.agentHome(to.id) };
  const apps = w.agentApps(agentId, from);
  const movingApps: string[] = [];
  const judged: JudgedApp[] = [];
  const stayed: string[] = [];
  for (const { name, createdAt, cwd: folder } of apps) {
    if (await folderFits(folder, to.id, oneHost)) {
      movingApps.push(name);
      judged.push({ name, createdAt, cwd: folder });
    } else stayed.push(name);
  }
  stayed.sort();
  const judgedSchedules: JudgedSchedule[] = [];
  for (const { id, cwd: folder } of w.agentSchedules(agentId, from))
    judgedSchedules.push({
      id,
      cwd: folder,
      fits: await folderFits(folder, to.id, oneHost),
    });

  let left: LeftApp[] = [];
  let staged: StagedMove | null = null;
  let out: MoveOutResult | null = null;
  let fieldsWritten = false;
  const undoFiles = async () => {
    if (staged)
      await staged
        .undo()
        .catch((error: unknown) =>
          deps.log(
            `[agent-move] ${agentId}: the undo on the new host failed: ${(error as Error).message}`,
          ),
        );
    if (out) {
      try {
        out.undo();
      } catch (error) {
        deps.log(
          `[agent-move] ${agentId}: the undo in the office failed: ${(error as Error).message}`,
        );
      }
    }
  };
  // The stop that the first move down of this move took the agent from, given
  // back when the move fails after it. Null when it took nothing: a lower stop
  // that a member asked for before the move stays. No member's change lands
  // behind it, since the access routes refuse during the move.
  let tookFrom: AgentAccess | null = null;
  const fail = async (error: unknown): Promise<AgentHostMoveResult> => {
    const reason = reasonWithPrivateApps(
      (error as Error)?.message ?? String(error),
      left,
    );
    await undoFiles();
    if (tookFrom && w.getAgent(agentId))
      await w
        .setAccess(agentId, grantAt(tookFrom))
        .catch((accessError: unknown) =>
          deps.log(
            `[agent-move] ${agentId}: its access was not given back: ${(accessError as Error).message}`,
          ),
        );
    if (left.length > 0)
      try {
        deps.appsArrive(from, left);
      } catch (arriveError) {
        deps.log(
          `[agent-move] ${agentId}: the apps did not go back up: ${(arriveError as Error).message}`,
        );
      }
    deps.log(`[agent-move] ${agentId}: the move to ${to.id} failed: ${reason}`);
    try {
      w.systemLine(agentId, reason);
    } catch {}
    return { ok: false, status: 500, code: "host_move_failed", reason };
  };

  try {
    await w.holdAgent(agentId);
    if (movingApps.length > 0 && !oneHost)
      left = await deps.appsLeave(from, movingApps);
    const appTrees = movingApps.map((name) => ({
      src: join(OFFICE_APP_DATA_ROOT, name),
      destParts: ["apps", "data", name],
    }));
    if (fromHost) {
      const plan = deps.planOut(moveAgent, from!, fromHost, movingApps);
      out = await deps.transferOut(plan, fromHost);
    }
    if (toHost) {
      const plan = out
        ? deps.planInFromOut(moveAgent, out, to.id)
        : deps.planIn(moveAgent, from, to.id, appTrees);
      staged = await deps.stageIn(plan, toHost);
    }
    // The new manager's pack and the agent can change while the files move and
    // while a move down waits: both are read again until the agent fits, with
    // no await from there to setManager.
    for (;;) {
      const now = w.getAgent(agentId);
      if (!now) throw new Error(`${agent.name} was removed during the move`);
      const clamp = w.clampFor(now, to.id);
      if (clamp.kind === "keep") break;
      if (clamp.kind === "unknown") throw new Error(FOLDER_RULES_UNCHECKED);
      if (clamp.kind === "cannot") throw new Error(cannotMoveDown(now));
      const moved = await w.moveAccessDown(agentId, clamp.grant);
      tookFrom ??= moved.from;
    }
    const hostChange: AgentHostChange = {
      from,
      to: to.id,
      // To the office: the pins of what came back, before the fields.
      beforeFields: () => {
        if (!toHost && out) deps.applyPins(out.pins);
      },
      // To a member: their pins, after the fields.
      afterFields: () => {
        fieldsWritten = true;
        if (!staged) return;
        try {
          deps.applyPins(staged.pins);
        } catch (error) {
          // The member's host finds the sessions in their roots.
          deps.log(
            `[agent-move] ${agentId}: the pins on the new host were not written: ${(error as Error).message}`,
          );
        }
      },
      cwd,
      judged: { cwd: agent.cwd, agentType: agent.agentType },
      appsStayed: stayed,
    };
    const info = await w.setManager(
      agentId,
      to.id,
      to.name,
      changedBy,
      hostChange,
    );
    if (!info) throw new Error(`${agent.name} was removed during the move`);
  } catch (error) {
    if (!fieldsWritten) return await fail(error);
    // The fields are written: the move stands, whatever followed.
    deps.log(
      `[agent-move] ${agentId}: after the manager change: ${(error as Error).message}`,
    );
  }

  // The agent runs on the new host now.
  const behind = [...(out?.left ?? []), ...(staged?.left ?? [])].filter(
    (one) => one.kind !== "files",
  );
  if (behind.length > 0) {
    try {
      w.leftLine?.(agentId, behind);
    } catch (error) {
      deps.log(
        `[agent-move] ${agentId}: its chat was not told what did not move: ${(error as Error).message}`,
      );
    }
  }
  const nowPrivate = madePrivateLine(left);
  if (nowPrivate) {
    try {
      w.systemLine(agentId, nowPrivate);
    } catch {}
  }
  try {
    w.transferMade(agentId, from, to.id, judged, {
      judged: judgedSchedules,
      folder: cwd?.to ?? agent.cwd,
    });
  } catch (error) {
    deps.log(
      `[agent-move] ${agentId}: what it made did not move: ${(error as Error).message}`,
    );
  }
  if (left.length > 0) deps.appsArrive(to.id, left);
  deps.refreshSkills(agentId);
  if (out) await out.removeMemberCopy();
  if (staged) {
    staged.deleteOfficeCopies();
    await staged
      .done()
      .catch((error: unknown) =>
        deps.log(
          `[agent-move] ${agentId}: cannot remove the staging folder: ${(error as Error).message}`,
        ),
      );
  }
  if (out) {
    try {
      out.done();
    } catch {}
  }
  if (fromHost && from) {
    try {
      deps.removeShareFiles(from, agentId);
    } catch (error) {
      deps.log(
        `[agent-move] ${agentId}: cannot remove its share files: ${(error as Error).message}`,
      );
    }
  }
  const after = w.getAgent(agentId);
  return after
    ? { ok: true, agent: after }
    : {
        ok: false,
        status: 500,
        code: "host_move_failed",
        reason: `${agent.name} was removed during the move`,
      };
}
