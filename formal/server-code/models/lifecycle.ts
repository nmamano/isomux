// An agent's life under a member's permission pack: kill, revive, spawn, a new manager, an access change, a pack save and a member's removal.
// The real code: createMemberCeiling (server/member-ceiling.ts), spawnLimitRefusal (server/policy/spawns.ts), the route handlers of spawn and
// revive with their guards, and the texts of revive, setAccess with its queue, setManager, reassignKilledAgents (server/agent-manager.ts),
// transferAgentManager and the last-room check of a revive (server/isomux-office.ts), spawnRefusal, and the ceiling check of createSession.
// The TLA+ original is formal/lifecycle/Lifecycle.tla, its policy part. Left out: tasks (NoHandOverList, NoHandOverClaim), schedules
// (ScheduleWithinMaker), routes, webhooks and apps (RouteDeadAfterFit, HookNoKilled, AppNoKilledReach, IdBound): the messaging, webhooks and
// runs models have the routes, the hooks and the runs; TypeOK (types).
import { createMemberCeiling } from "../../../server/member-ceiling.ts";
import { agentsHandlers } from "../../../server/routes/handlers/agents.ts";
import { capabilitySet } from "../../../server/policy/capabilities.ts";
import { guardAllows } from "../../../server/policy/route-guard.ts";
import { agentStopRefusal } from "../../../server/identity/agent-fit.ts";
import {
  beginMemberRemoval,
  memberClosed,
} from "../../../server/member-removal.ts";
import { createLifecycle } from "part:lifecycle";

// The configuration.
const OWNER: boolean = true; // M is an office owner at the start
const MAX_STEPS: number = 4;
const ACCESS: boolean = false;
const MOVES: boolean = false;
const MANAGERS: boolean = false;
const SPAWNS: boolean = false;
const REVIVES: boolean = true;
const WAITS: boolean = false; // a session restarts in a step of its own
const ISOLATED: boolean = false; // M has an own OS user: a revive waits for the member's runner
const TWO: boolean = true; // b is there too: a live b blocks each pack, because its engine cannot run at the ceiling

type Stop = "chat" | "office" | "standard" | "privileged";
type Mode = "default" | "auto" | "bypassPermissions";
type Info = {
  id: string;
  name: string;
  userId: string;
  manager: string;
  roomId: string;
  desk: number;
  cwd: string;
  access: Stop;
  privileged: boolean;
  permissionMode: Mode;
  agentType: "claude";
  modelFamily: string;
  spawnedByAgentId?: string;
  spawnRootAgentId?: string;
};
type Managed = { info: Info; sessionManager: any };
// The arguments of the steps in this configuration.
type TheAgent = "a" | "b";
type TheCaller = "O" | "M" | "V";
type TheRoom = "r1" | "r2";
type TheStop = "office" | "privileged";
type TheCeiling = "none" | "chat" | "office";
type TheMode = "default" | "bypassPermissions";
type TheMember = "O" | "M" | "V";

let steps = 0;
let role: "owner" | "member" = OWNER ? "owner" : "member";
let ceiling: "none" | "chat" | "office" = "none";
let isMember = true;
const agents = new Map<string, Managed>();
let history: Record<string, any> = {};
let sessions: { agent: string; id: number }[] = [];
let sessionsMade = 0;
let restarts: { agent: string; go: () => void }[] = [];
let looks: (() => void)[] = [];
const accessChanges = new Map<string, Promise<unknown>>();
// Of a killed agent: its stop and manager at the kill, and what it would have had it stayed alive.
let twins: Record<string, { stop: Stop; manager: string; killStop: Stop }> = {};
let faults = {
  beyondTwin: false,
  beyondTwinStrict: false,
  lastRoom: false,
  spawn: false,
  killedOther: false,
  aboveCeiling: false,
  halfRemoval: false,
};
let seen = {
  revived: false,
  clamped: false,
  byAgent: false,
  spawned: false,
  ownKill: false,
  twinMoved: false,
  passed: false,
  refusedSession: false,
  cannot: false,
};

const RANK: Record<string, number> = {
  chat: 0,
  office: 1,
  standard: 2,
  privileged: 3,
  none: 4,
};
const record = (id: string): any =>
  id === "O"
    ? { id, name: id, role: "owner", allowedRooms: [] }
    : id === "V"
      ? { id, name: id, role: "member", allowedRooms: ["r2"] }
      : id === "M" && isMember
        ? {
            id,
            name: id,
            role,
            allowedRooms: ["r1"],
            ...(role === "member" && ceiling !== "none"
              ? { pack: { agentCeiling: ceiling, areas: {} } }
              : {}),
          }
        : undefined;
const reaches = (id: string, room: string) =>
  record(id) !== undefined &&
  (record(id).role === "owner" || record(id).allowedRooms.includes(room));
const ceilingOf = (id: string) => record(id)?.pack?.agentCeiling ?? "none";
const infos = () => [...agents.values()].map((one) => one.info);
const freeSeat = (room: string) =>
  [8, 9, 10].find(
    (desk) => !infos().some((one) => one.roomId === room && one.desk === desk),
  )!;
// b's engine runs at Standard and above only.
const engineRuns = (family: string | null | undefined, stop: string) =>
  family !== "stuck" || RANK[stop] >= RANK.standard;

const start = (managed: Managed) => {
  managed.sessionManager.session = null;
  try {
    office.sessionGate(managed);
  } catch {
    seen = { ...seen, refusedSession: true };
    return false;
  }
  const { userId, access, id } = managed.info;
  faults = {
    ...faults,
    aboveCeiling: faults.aboveCeiling || RANK[access] > RANK[ceilingOf(userId)],
  };
  sessionsMade = sessionsMade + 1;
  managed.sessionManager.session = {
    id: sessionsMade,
    canAbortInPlace: () => false,
  };
  sessions = [...sessions, { agent: id, id: sessionsMade }];
  return true;
};
const end = (managed: Managed) => {
  const { session } = managed.sessionManager;
  sessions = sessions.filter((one) => one.id !== session?.id);
  managed.sessionManager.session = null;
};
const install = (info: Info) => {
  const managed: Managed = {
    info,
    sessionManager: {
      session: null,
      pendingTurn: null,
      sessionId: "s",
      endStopForSwap: () => {},
      clearEnvStale: () => {},
      abortForSwap: async () => {},
    },
  };
  agents.set(info.id, managed);
  return managed;
};
// A session ends, and the next one starts when the engine is ready.
const restart = (managed: Managed) =>
  new Promise<void>((done) => {
    end(managed);
    managed.sessionManager.session = { id: 0, canAbortInPlace: () => false };
    const go = () => {
      // The new session takes the place of one that a restart in between started.
      end(managed);
      if (agents.get(managed.info.id) === managed) start(managed);
      done();
    };
    if (WAITS) restarts = [...restarts, { agent: managed.info.id, go }];
    else go();
  });

const officeState = {
  rooms: [{ id: "r1" }, { id: "r2" }],
  getAllAgents: infos,
  updateAgent: (id: string, changes: Partial<Info>) => {
    const managed = agents.get(id)!;
    managed.info = { ...managed.info, ...changes };
    return [];
  },
  kill: () => [],
};
const memberCeiling = createMemberCeiling({
  getUserById: record,
  getAllAgents: infos,
  engineRuns: (agent: { modelFamily?: string }, stop: string) =>
    engineRuns(agent.modelFamily, stop),
  folderRefusal: () => null,
  setAccess: (id: string, grant: unknown) => office.moveAccessDown(id, grant),
} as never);
const preconditions = new Map<string, (context: unknown) => unknown>();
const office = createLifecycle({
  agents,
  loadAgentHistory: () => JSON.parse(JSON.stringify(history)),
  saveAgentHistory: (next: Record<string, unknown>) => {
    history = next;
  },
  officeState,
  deps: {},
  emit: () => {},
  getUserById: record,
  memberCeiling,
  memberCeilingClamp: memberCeiling.clampedGrant,
  agentCwdProblem: () =>
    new Promise((done) => (looks = [...looks, () => done(null)])),
  memberFolderHost: (id: string) => (ISOLATED && id === "M" ? {} : null),
  agentHome: () => "/home",
  validateCwd: (cwd: string) => cwd,
  resolveAgentCwd: (cwd: string) => cwd,
  listAgentSessions: () => [],
  getSessionCwd: () => null,
  placementFolderRefusal: () => null,
  persistAll: () => {},
  logCache: new Map(),
  mintAgentToken: () => {},
  revokeAgentToken: () => {},
  restartWithNotice: (managed: Managed) => restart(managed),
  newConversation: async (id: string) => restart(agents.get(id)!),
  engineRunsAccessHere: (_type: string, stop: string, family: string | null) =>
    engineRuns(family, stop),
  accessChanges,
  sameAgentHost: () => true,
  agentHostMoving: () => false,
  moveAgentHost: async () => ({ ok: false }),
  madeRecordsMove: () => ({ transfer: () => {} }),
  canAccess: (user: { id: string }, room: string) => reaches(user.id, room),
  preconditions,
  agentManager: {
    getAgent: (id: string) => agents.get(id)?.info,
    moveAccessDown: (id: string, grant: unknown) =>
      office.moveAccessDown(id, grant),
    setManager: (id: string, to: string, name: string, by: string) =>
      office.setManager(id, to, name, by),
    getKilledAgentSummaries: () =>
      Object.keys(history)
        .filter((id) => !agents.has(id))
        .map((id) => ({ id, lastRoomId: history[id].lastRoomId })),
  },
  // server/agent-restore.ts: the ceiling once more, then the agent and its session.
  restoreOrReviveAgent: ({ persisted, roomIdx, deskOverride }: any) => {
    const roomId = officeState.rooms[roomIdx].id;
    const now = office.clampedToCeiling(
      persisted,
      "claude",
      persisted.userId,
      roomId,
    );
    const stop: Stop = now.privileged
      ? "privileged"
      : (now.access ?? "standard");
    const twin = twins[persisted.id];
    const clamp: any = memberCeiling.clampFor(
      {
        ...persisted,
        access: twin.killStop,
        privileged: twin.killStop === "privileged",
      } as never,
      record(twin.manager)?.pack,
    );
    const allowed = clamp.kind === "move" ? clamp.grant.access : twin.killStop;
    const isWithin = persisted.userId === twin.manager;
    faults = {
      ...faults,
      beyondTwinStrict:
        faults.beyondTwinStrict || !isWithin || RANK[stop] > RANK[twin.stop],
      beyondTwin:
        faults.beyondTwin ||
        !isWithin ||
        (RANK[stop] > RANK[twin.stop] &&
          (stop !== allowed || RANK[stop] > RANK[twin.killStop])),
    };
    seen = {
      ...seen,
      revived: true,
      clamped: seen.clamped || stop !== twin.killStop,
    };
    const managed = install({
      ...now,
      access: stop,
      privileged: stop === "privileged",
      roomId,
      desk: deskOverride,
    });
    return { sessionOk: start(managed), sessionError: null };
  },
});

const DEFAULT: Omit<Info, "id" | "name" | "permissionMode" | "modelFamily"> = {
  userId: "M",
  manager: "M",
  roomId: "r1",
  desk: 8,
  cwd: "/w",
  access: "standard",
  privileged: false,
  agentType: "claude",
};
start(
  install({
    ...DEFAULT,
    id: "a",
    name: "a",
    permissionMode: "bypassPermissions",
    modelFamily: "f",
  }),
);
if (TWO)
  start(
    install({
      ...DEFAULT,
      id: "b",
      name: "b",
      desk: 9,
      permissionMode: "default",
      modelFamily: "stuck",
      spawnedByAgentId: "a",
      spawnRootAgentId: "a",
    }),
  );

// The routes: their guards (server/routes/table/agents.ts), then the real handlers.
const SETS = [
  { kind: "user" },
  { kind: "agent", privileged: false },
  { kind: "agent", privileged: true },
].map((holder) => capabilitySet(holder as never));
const identityOf = (caller: string): any => {
  if (!agents.has(caller))
    return {
      scope: "user",
      userId: caller,
      role: record(caller)?.role ?? "member",
      capabilities: SETS[0],
    };
  const { userId, access } = agents.get(caller)!.info;
  const isPrivileged = access === "privileged";
  return {
    scope: "agent",
    agentId: caller,
    userId,
    role: "member",
    access,
    privileged: isPrivileged,
    capabilities: isPrivileged ? SETS[2] : SETS[1],
  };
};
const guardDeps = {
  isOfficeOwnerUserId: (id: string) => record(id)?.role === "owner",
  hasRoomAccess: (identity: { userId: string }, room: string) =>
    reaches(identity.userId, room),
  roomIdForAgent: (id: string) => agents.get(id)?.info.roomId ?? null,
  agentSpawnerAgentId: (id: string) =>
    agents.get(id)?.info.spawnedByAgentId ?? null,
  roomExists: () => true,
} as never;
const manages = (identity: any) =>
  identity.capabilities.includes("agent:manage");
const isCaller = (caller: string) =>
  caller in RANK ? false : agents.has(caller) || record(caller) !== undefined;
const nameLimit = () => ({ username: "x" });
const handlers = agentsHandlers({
  roomForDesks: (id: string) => ({ id, cwd: "/w" }),
  getAgent: (id: string) => agents.get(id)?.info,
  attributionFor: nameLimit,
  revive: (id: string, room: string, desk: number | null | undefined) =>
    office.revive(id, room, desk),
  // The parts of the spawn route's office side (server/office-agents-routes.ts) that this model reads: the limits of the spawner, the
  // manager's ceiling, and the name.
  spawn: async (input: any) => {
    const refusal = input.spawner
      ? await office.spawnRefusal(input, input.spawner, "f")
      : null;
    if (refusal) return refusal;
    const stop: Stop = input.grant?.access ?? "standard";
    if (
      memberClosed(input.userId) ||
      agentStopRefusal(record(input.userId), stop as never) ||
      infos().some((one) => one.name === input.name)
    )
      return { ok: false, reason: "name_taken", message: "" };
    const info: Info = {
      ...DEFAULT,
      id: "c",
      name: input.name,
      permissionMode: input.permissionMode ?? "auto",
      modelFamily: "f",
      userId: input.userId,
      manager: input.userId,
      roomId: input.roomId,
      desk: freeSeat(input.roomId),
      access: stop,
      privileged: false,
      ...(input.spawner
        ? {
            spawnedByAgentId: input.spawner.spawnedByAgentId,
            spawnRootAgentId: input.spawner.spawnRootAgentId,
          }
        : {}),
    };
    start(install(info));
    return { ok: true, agent: info };
  },
} as never);

const isIdle = () =>
  restarts.length === 0 && looks.length === 0 && accessChanges.size === 0;
const begins = (caller: string) => {
  if (steps === MAX_STEPS || !isCaller(caller)) return false;
  return true;
};
const MODES: string[] = ["default", "auto", "bypassPermissions"];
// A mode within the spawner's, as the task says it: the same engine with the same mode or a stricter one.
const modeWithin = (child: string, spawner: string) =>
  spawner === "bypassPermissions" ||
  MODES.indexOf(child) <= MODES.indexOf(spawner);

export const kill = (caller: TheCaller | "a", x: TheAgent | "c") => {
  const target = agents.get(x);
  if (!target || (caller as string) === x || !begins(caller)) return;
  const identity = identityOf(caller);
  if (
    !(manages(identity) || identity.capabilities.includes("agent:spawn")) ||
    !guardAllows(
      "and(agentParam(id),agentKill)",
      identity,
      { id: x },
      undefined,
      guardDeps,
    )
  )
    return;
  steps = steps + 1;
  if (identity.scope === "agent" && !manages(identity)) {
    faults = {
      ...faults,
      killedOther:
        faults.killedOther ||
        target.info.spawnedByAgentId !== caller ||
        !reaches(identity.userId, target.info.roomId),
    };
    seen = { ...seen, ownKill: true };
  }
  const { access, userId, roomId } = target.info;
  history = {
    ...history,
    [x]: { ...target.info, lastRoomId: roomId, lastSessionId: "s" },
  };
  twins = {
    ...twins,
    [x]: { stop: access, manager: userId, killStop: access },
  };
  end(target);
  agents.delete(x);
};
export const revive = (
  caller: TheCaller | "a",
  x: TheAgent | "c",
  room: TheRoom,
) => {
  if (!REVIVES || !history[x] || agents.has(x) || !begins(caller)) return;
  const identity = identityOf(caller);
  if (
    !manages(identity) ||
    !guardAllows(
      "requiresRoomAccess(bodyRoomId:roomId)",
      identity,
      { id: x },
      { roomId: room },
      guardDeps,
    )
  )
    return;
  const context = { identity, params: { id: x }, body: { roomId: room } };
  if (preconditions.get("reviveLastRoomAccess")!(context) !== null) return;
  const canMove = reaches(identity.userId, history[x].lastRoomId);
  const count = looks.length;
  const goes = () => {
    steps = steps + 1;
    faults = { ...faults, lastRoom: faults.lastRoom || !canMove };
    if (identity.scope === "agent") seen = { ...seen, byAgent: true };
  };
  const answer = Promise.resolve(handlers["agents.revive"](context as never));
  const waits = looks.length > count;
  if (waits) goes();
  void answer.then((result: any) => {
    if (result.code === "agents_cannot_move_down")
      seen = { ...seen, cannot: true };
    if (!waits && agents.has(x)) goes();
  });
};
// The member's runner has looked at the folder of a revive.
export const looked = () => {
  const go = looks[0];
  if (!go) return;
  looks = looks.slice(1);
  go();
};
export const spawn = (
  caller: TheCaller | "a" | "b",
  room: TheRoom,
  mode: TheMode | "none",
) => {
  if (!SPAWNS || agents.has("c") || history.c || !begins(caller)) return;
  const identity = identityOf(caller);
  if (
    !(manages(identity) || identity.capabilities.includes("agent:spawn")) ||
    !guardAllows(
      "requiresRoomAccess(bodyRoomId:roomId)",
      identity,
      {},
      { roomId: room },
      guardDeps,
    )
  )
    return;
  steps = steps + 1;
  const spawner = agents.get(caller)?.info;
  void Promise.resolve(
    handlers["agents.spawn"]({
      identity,
      params: {},
      body: {
        name: "c",
        roomId: room,
        ...(mode === "none" ? {} : { permissionMode: mode }),
      },
    } as never),
  ).then(() => {
    const child = agents.get("c")?.info;
    if (!child || !spawner || manages(identity)) return;
    seen = { ...seen, spawned: true };
    faults = {
      ...faults,
      spawn:
        faults.spawn ||
        child.userId !== spawner.userId ||
        !reaches(spawner.userId, child.roomId) ||
        !modeWithin(child.permissionMode, spawner.permissionMode) ||
        RANK[child.access] > RANK.standard,
    };
  });
};
export const setAccess = (x: TheAgent, stop: TheStop) => {
  const target = agents.get(x);
  if (
    !ACCESS ||
    !target ||
    target.info.access === stop ||
    !begins("O") ||
    agentStopRefusal(record(target.info.userId), stop as never)
  )
    return;
  steps = steps + 1;
  void office.setAccess(x, { access: stop });
};
// An engine is ready: the session of an access change or a manager change starts.
export const restarted = () => {
  const first = restarts[0];
  if (!first) return;
  restarts = restarts.slice(1);
  first.go();
};
export const move = (x: TheAgent, room: TheRoom) => {
  const target = agents.get(x);
  if (!MOVES || !target || target.info.roomId === room || !begins("O")) return;
  steps = steps + 1;
  target.info = { ...target.info, roomId: room, desk: freeSeat(room) };
};
// As isHostMoveRefusal (server/agent-host-move.ts).
const isRefusal = (result: unknown) =>
  typeof result === "object" &&
  result !== null &&
  (result as { ok?: unknown }).ok === false;
export const transfer = (x: TheAgent, to: TheMember) => {
  const target = agents.get(x);
  if (
    !MANAGERS ||
    !target ||
    target.info.userId === to ||
    !record(to) ||
    !begins("O")
  )
    return;
  steps = steps + 1;
  void office.transferAgentManager(x, to, "O");
};
const twinsAfter = (
  change: (
    twin: { stop: Stop; manager: string; killStop: Stop },
    id: string,
  ) => { stop: Stop; manager: string; killStop: Stop },
) => {
  twins = Object.fromEntries(
    Object.entries(twins).map(([id, twin]) => [
      id,
      agents.has(id) ? twin : change(twin, id),
    ]),
  );
};
export const savePack = (next: TheCeiling) => {
  if (role !== "member" || !isMember || ceiling === next || !begins("O"))
    return;
  if (
    next !== "none" &&
    memberCeiling.agentsThatCannotMoveDown("M", {
      agentCeiling: next,
      areas: {},
    } as never).length > 0
  )
    return;
  steps = steps + 1;
  ceiling = next;
  void memberCeiling.moveMemberAgentsDown("M");
  twinsAfter((twin, id) => {
    const stop =
      twin.manager === "M" &&
      next !== "none" &&
      id !== "b" &&
      RANK[twin.stop] > RANK[next]
        ? next
        : twin.stop;
    if (stop !== twin.stop) seen = { ...seen, twinMoved: true };
    return { ...twin, stop };
  });
};
export const demote = () => {
  if (role !== "owner" || !isMember || !begins("O")) return;
  steps = steps + 1;
  role = "member";
};
// The removal of M: M is closed, then the live agents go one by one, the killed ones, and the record (server/office-users-routes.ts). A member
// with an own OS user is not removed.
export const removeMember = () => {
  if (!isMember || ISOLATED || memberClosed("M") || !begins("O")) return;
  // As closedForRemoval: no removal starts while a manager change from or to M runs.
  if (office.memberUserCallRunning("M")) return;
  steps = steps + 1;
  const begun = beginMemberRemoval("M", "O");
  const work = async () => {
    for (const { id, userId } of infos())
      if (userId === "M") {
        const moved = await office.transferAgentManager(id, "O", "O", {
          removal: true,
        });
        // As users.delete: a refused change ends the removal halfway, and M stays. On one host that must not happen (removalEndsWhole).
        if (isRefusal(moved)) {
          faults = { ...faults, halfRemoval: true };
          if (begun.ok) begun.removal.end();
          return;
        }
      }
    if (
      office.reassignKilledAgents("M", { userId: "O", manager: "O" }).length > 0
    )
      seen = { ...seen, passed: true };
    twinsAfter((twin) =>
      twin.manager === "M" ? { ...twin, manager: "O" } : twin,
    );
    isMember = false;
    if (begun.ok) begun.removal.removed();
  };
  void work();
};

export const reviveWithinTwin = (): boolean => !faults.beyondTwin;
export const reviveWhereMovable = (): boolean => !faults.lastRoom;
export const spawnWithinSpawner = (): boolean => !faults.spawn;
export const spawnerKillsOwn = (): boolean => !faults.killedOther;
// Not in the TLA+ model: no session starts above the ceiling; an agent has one session and a desk of its own; when no work waits, no live agent
// is above its manager's ceiling; and a removed member manages no agent, live or killed.
export const noSessionAbove = (): boolean => !faults.aboveCeiling;
export const oneSession = (): boolean =>
  ["a", "b", "c"].every(
    (id) => sessions.filter((one) => one.agent === id).length <= 1,
  );
export const oneDesk = (): boolean =>
  new Set(infos().map((one) => one.roomId + one.desk)).size === agents.size;
export const settledUnderCeiling = (): boolean =>
  !isIdle() ||
  infos().every((one) => RANK[one.access] <= RANK[ceilingOf(one.userId)]);
// A removal that began gives away each agent of the member: no other manager change gets in its way.
export const removalEndsWhole = (): boolean => !faults.halfRemoval;
export const nothingOfRemoved = (): boolean =>
  isMember ||
  (infos().every((one) => one.userId !== "M") &&
    Object.entries(history).every(
      ([id, one]) => agents.has(id) || one.userId !== "M",
    ));
