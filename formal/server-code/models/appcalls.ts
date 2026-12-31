// What an app may call with its token: the real token store and identity of server/app-tokens.ts on the real registry, the real member pack,
// the real route table and its checks (authorizeRoute, appTargetRefusal), the real PATCH route with its wait for the folder checks, and the
// real move of a member's agents down to the pack's ceiling.
// formal/apps/Apps.tla has the same rules: AppWithinOwner, PrivReachHumanCode, RestartNoWiden. App sessions, owner changes and public apps
// are three other models: appsessions, appowner, apppublic. EXCUSE_LATER is the known gap laterPromotion of formal/apps/README.md.
// Wider than there, as the server is: the maker of an app can be an agent of another member (the server asks only for a shared room).
import {
  appIdentityFromToken,
  appTokens,
  setAppOwnerAgentResolver,
} from "../../../server/app-tokens.ts";
import { appRegistry } from "../../../server/app-registry.ts";
import { capabilitySet } from "../../../server/policy/capabilities.ts";
import { buildProductionGuardDeps } from "../../../server/identity/guard-deps.ts";
import { withMemberPack } from "../../../server/identity/member-pack.ts";
import {
  mintAgentToken,
  resolveToken,
  _testResetTokens,
} from "../../../server/identity/tokens.ts";
import { createMemberCeiling } from "../../../server/member-ceiling.ts";
import { authorizeRoute } from "../../../server/routes/executor.ts";
import {
  appsHandlers,
  appTargetRefusal,
} from "../../../server/routes/handlers/apps.ts";
import { API_ROUTES } from "../../../server/routes/table.ts";
import { createAppDeps } from "part:app-deps";
import {
  claimUser,
  getUserById,
  updateUserById,
} from "../../../server/users.ts";
import { ids } from "../stand-ins/crypto.ts";
import { modelSupervisor, systemd } from "../stand-ins/systemd.ts";
import { agentAccessOf, grantAt } from "../../../shared/agent-access.ts";

// The configuration.
const MAX_STEPS: number = 5;
const OPS: string =
  "msgTarget ask page readLog writeTask manageApp privOp msgAgent";
const STOPS: string = "chat office standard privileged";
const PACK_NAMES: string = "none work read msg";
const CHANGES: string = "demote rooms kill revive keep moveDown boot";
const PATCHES: string = "";
const CALLERS: string = "human app a p";
const MAKERS: string = "a p";
const RESTARTS: number = 0;
const EXCUSE_LATER: boolean = true;

type Op =
  | "msgTarget"
  | "ask"
  | "page"
  | "readLog"
  | "writeTask"
  | "manageApp"
  | "privOp"
  | "msgAgent";
type Agent = "a" | "p" | "b";
type Stop = "chat" | "office" | "standard" | "privileged";
type PackName = "none" | "work" | "read" | "msg";
type Change = "demote" | "rooms" | "kill" | "revive" | "keep" | "boot";
type Caller = "human" | "app" | "a" | "p";
type Patch = "command" | "cwd" | "makerA" | "makerP" | "makerB" | "cwdMakerP";
type Command = {
  who: string;
  priv: boolean;
  race: boolean;
  makerAtSet: string | null;
  makerPrivAtSet: boolean;
};

const PACKS: Record<PackName, any> = {
  none: null,
  work: {
    areas: { agents: "write", tasks: "write", apps: "write", pager: "write" },
    agentCeiling: "office",
  },
  read: { areas: { logs: "read", office: "read" }, agentCeiling: "office" },
  msg: { areas: { agents: "write", tasks: "write" }, agentCeiling: "office" },
};
const max = claimUser("max", { role: "owner" });
const vera = claimUser("vera", { role: "member", allowedRooms: ["r2"] });
let agents: Record<
  Agent,
  { live: boolean; room: string; userId: string; stop: Stop }
> = {
  a: { live: true, room: "r1", userId: max.id, stop: "standard" },
  p: { live: true, room: "r1", userId: max.id, stop: "standard" },
  b: { live: true, room: "r2", userId: vera.id, stop: "chat" },
};
let steps = 0;
let restarts = 0;
let booted = true;
let waiting: { go: () => void } | null = null; // a PATCH in its folder checks
let command: Command = {
  who: "a",
  priv: false,
  race: false,
  makerAtSet: "a",
  makerPrivAtSet: false,
};
let faults = { beyond: false, code: false, early: false, stale: false };
let seen = {
  base: false,
  priv: false,
  cut: false,
  down: false,
  refused: false,
};

const records = () =>
  (Object.keys(agents) as Agent[])
    .filter((id) => agents[id].live)
    .map((id) => ({
      id,
      name: id,
      roomId: agents[id].room,
      userId: agents[id].userId,
      agentType: "claude",
      modelFamily: "",
      cwd: "/work",
      ...grantAt(agents[id].stop),
      privileged: agents[id].stop === "privileged",
    }));
const getAgent = (id: string): any => records().find((one) => one.id === id);
const killed = (id: string) =>
  id in agents && !agents[id as Agent].live ? agents[id as Agent] : null;
const guardDeps = buildProductionGuardDeps({
  roomUser: (id: string) => getUserById(id) ?? null,
  isLobbyRoom: () => false,
  getAllAgents: records,
  getRooms: () => [{ id: "r1" }, { id: "r2" }],
  killedAgentManagerUserId: (id: string) => killed(id)?.userId ?? null,
  killedAgentLastRoomId: (id: string) => killed(id)?.room ?? null,
  killedAgentGrant: (id: string) =>
    killed(id) ? grantAt(killed(id)!.stop) : null,
  cronRunVisibleTo: () => false,
  memberIsolated: () => false,
  sameMemberOsUser: () => true,
  getUserByName: () => null,
  memberRoomIds: (id: string) => getUserById(id)?.allowedRooms ?? [],
  getUserById: (id: string) => getUserById(id) ?? null,
  userRecordById: (id: string) => getUserById(id) ?? null,
  listCronjobs: () => [],
  resourceRoomId: () => null,
  listApps: () => appRegistry.list(),
  listWebhooks: () => [],
  apiTokenHeardFrom: () => false,
  agentHeardFrom: () => false,
  memberHeardFrom: () => false,
} as never);
const app = () => appRegistry.get("hello")!;

// As server/isomux-office.ts sets it at boot.
const setResolver = () =>
  setAppOwnerAgentResolver((id) => {
    const one = getAgent(id);
    return one
      ? { agentId: id, userId: one.userId, access: agentAccessOf(one) }
      : null;
  });
setResolver();
{
  const record = appRegistry.register({
    name: "hello",
    command: "serve",
    cwd: "/work",
    userId: max.id,
    username: "max",
    createdBy: "a",
    createdByAgentId: "a",
  });
  modelSupervisor.provisionToken(
    "hello",
    appTokens.mint(record.name, record.userId),
  );
  modelSupervisor.install(record);
}

// The identities of the callers, as server/auth-middleware.ts makes them.
const appIdentity = () => {
  const identity =
    systemd.token === null ? null : appIdentityFromToken(systemd.token);
  return identity && withMemberPack(identity, getUserById);
};
const agentIdentity = (id: string) => {
  const one = getAgent(id);
  if (!one) return null;
  const last = ids.last;
  const identity = resolveToken(
    mintAgentToken(id, one.userId, grantAt(agents[id as Agent].stop)),
  );
  _testResetTokens();
  ids.last = last; // the look at an identity leaves nothing behind
  return identity && withMemberPack(identity, getUserById);
};
const routeOf = (method: string, path: string) =>
  API_ROUTES.find(
    (route: any) => route.method === method && route.path === path,
  );
const allows = (
  method: string,
  path: string,
  identity: any,
  params: Record<string, string>,
  body: unknown,
) =>
  authorizeRoute(routeOf(method, path), identity, params, body, guardDeps) ===
  null;
// One real route for each kind of call (OP_ROUTES in Apps.tla).
const answer = (identity: any, scope: "app" | "agent", op: Op): boolean => {
  if (!identity) return false;
  if (op === "msgTarget")
    return allows("POST", "/api/app/message", identity, {}, { text: "hi" });
  if (op === "ask")
    return allows("POST", "/api/app/asks", identity, {}, { text: "q" });
  if (op === "page")
    return allows("POST", "/api/app/pager", identity, {}, { title: "t" });
  if (op === "readLog")
    return allows(
      "GET",
      "/api/agents/:id/logs",
      identity,
      { id: "b" },
      undefined,
    );
  if (op === "writeTask")
    return allows(
      "POST",
      "/api/tasks",
      identity,
      {},
      { title: "t", roomId: "r1" },
    );
  if (op === "manageApp")
    return allows(
      "POST",
      "/api/apps/:name/restart",
      identity,
      { name: "hello" },
      undefined,
    );
  if (op === "privOp")
    return allows("GET", "/api/floors", identity, {}, undefined);
  if (scope === "agent")
    return allows(
      "POST",
      "/api/agents/:id/messages",
      identity,
      { id: "b" },
      { text: "hi" },
    );
  return (
    allows(
      "POST",
      "/api/app/message",
      identity,
      {},
      { text: "hi", targetAgentId: "b" },
    ) && appTargetRefusal(identity, "b", guardDeps) === null
  );
};
const packOf = (id: string | null): PackName => {
  const user = id === null ? undefined : getUserById(id);
  if (user?.role !== "member" || !user.pack) return "none";
  return (["work", "read", "msg"] as PackName[]).find(
    (name) =>
      PACKS[name].areas.logs === user.pack!.areas.logs &&
      PACKS[name].areas.apps === user.pack!.areas.apps,
  )!;
};
const OWN = ["msgTarget", "ask", "page"];
// The app's own three calls, cut by its owner's pack: only "work" has the pager, and the other two are in no area.
const ownCall = (op: Op) =>
  OWN.includes(op) &&
  (packOf(app().userId) === "none" ||
    (op === "page" && packOf(app().userId) === "work"));
const makerNow = () => {
  const { createdByAgentId, userId } = app();
  const one = createdByAgentId ? getAgent(createdByAgentId) : undefined;
  return one && one.userId === userId ? (createdByAgentId as Agent) : null;
};

const step = (allowed: boolean, make: () => unknown) => {
  if (steps === MAX_STEPS || !allowed) return;
  if (make() !== false) steps = steps + 1;
};

export const call = (op: Op) =>
  step(OPS.split(" ").includes(op) && systemd.process !== "none", () => {
    const identity = appIdentity();
    const ok = answer(identity, "app", op);
    const maker = makerNow();
    const reach = identity?.ownerAgentId !== undefined;
    const priv =
      reach && !!identity?.capabilities.includes("office:read" as never) && ok;
    const human =
      command.who === "human" ||
      command.who === app().createdByAgentId ||
      command.priv;
    const later =
      EXCUSE_LATER &&
      !command.race &&
      (!command.makerPrivAtSet ||
        command.makerAtSet !== app().createdByAgentId);
    faults = {
      beyond:
        faults.beyond ||
        (ok &&
          !ownCall(op) &&
          !(
            maker !== null &&
            !OWN.includes(op) &&
            answer(agentIdentity(maker), "agent", op)
          )),
      code: faults.code || (priv && !human && !later),
      early: faults.early || (reach && !booted),
      stale: faults.stale || (reach && maker === null),
    };
    const cut =
      !ok &&
      reach &&
      maker !== null &&
      !OWN.includes(op) &&
      ["chat", "office"].includes(agents[maker].stop);
    seen = {
      ...seen,
      base: seen.base || (ok && !reach),
      priv: seen.priv || (priv && human),
      cut: seen.cut || cut,
    };
  });

const PRIV = (id: string | null) =>
  id !== null &&
  getAgent(id) !== undefined &&
  agents[id as Agent].stop === "privileged";
export const setAccess = (id: "a" | "p", stop: Stop) =>
  step(
    STOPS.includes(stop) &&
      agents[id].live &&
      agents[id].stop !== stop &&
      (packOf(agents[id].userId) === "none" ||
        ["chat", "office"].includes(stop)),
    () => {
      agents = { ...agents, [id]: { ...agents[id], stop } };
    },
  );

let downPending = false;
const ceiling = createMemberCeiling({
  getUserById,
  getAllAgents: records as never,
  engineRuns: () => true,
  folderRefusal: () => null,
  setAccess: async (id, grant) => {
    seen = { ...seen, down: true };
    agents = {
      ...agents,
      [id]: {
        ...agents[id as Agent],
        stop: agentAccessOf(grant as never) as Stop,
      },
    };
  },
});
// The pack is saved; the agents move down in a later step, as they do in the office.
export const pack = (name: PackName) =>
  step(
    PACK_NAMES.includes(name) &&
      getUserById(max.id)!.role === "member" &&
      packOf(max.id) !== name,
    () => {
      updateUserById(max.id, { pack: PACKS[name] });
      downPending = name !== "none";
    },
  );
export const moveDown = () =>
  step(downPending, () => {
    downPending = false;
    void ceiling.moveMemberAgentsDown(max.id);
  });
export const change = (kind: Change) => {
  const a = agents.a;
  const possible =
    CHANGES.includes(kind) &&
    ((kind === "demote" && getUserById(max.id)!.role === "owner") ||
      (kind === "rooms" &&
        getUserById(max.id)!.role === "member" &&
        getUserById(max.id)!.allowedRooms.length === 1) ||
      ((kind === "kill" || kind === "keep") && a.live && a.userId === max.id) ||
      (kind === "revive" && !a.live) ||
      (kind === "boot" && !booted));
  step(possible, () => {
    if (kind === "demote")
      updateUserById(max.id, { role: "member", allowedRooms: ["r1"] });
    else if (kind === "rooms")
      updateUserById(max.id, { allowedRooms: ["r1", "r2"] });
    else if (kind === "kill") agents = { ...agents, a: { ...a, live: false } };
    else if (kind === "revive") agents = { ...agents, a: { ...a, live: true } };
    // A move to another host that leaves the app with the old manager, or the time between the agent's write and the app's.
    else if (kind === "keep")
      agents = { ...agents, a: { ...a, userId: vera.id } };
    else {
      booted = true;
      setResolver();
    }
  });
};
export const restart = () =>
  step(restarts < RESTARTS, () => {
    restarts = restarts + 1;
    booted = false;
    waiting = null;
    setAppOwnerAgentResolver(() => null);
  });

// The folder checks of a PATCH end when the model says so.
let folderDone: (() => void) | null = null;
const handlers = appsHandlers({
  appHostingUnsupportedReason: () => null,
  get: (name: string) => appRegistry.get(name),
  update: (name: string, change: object) => appRegistry.update(name, change),
  serverResources: () => ({ memoryMb: 1024, cpus: 2 }),
  isPrivilegedAgent: (id: string) => getAgent(id)?.privileged === true,
  ...createAppDeps({
    agentManager: { getAgent },
    buildLiveGuardDeps: () => guardDeps,
    inAccessibleRooms: (user: any, room: string) =>
      user.role === "owner" || user.allowedRooms.includes(room),
  }).deps,
  validateCwd: (cwd: string) =>
    new Promise((done) => {
      folderDone = () => done({ ok: true, resolved: cwd });
    }),
  reinstall: () => {},
  states: () => new Map(),
  publicUrl: () => null,
  shortUrl: () => null,
  announce: () => {},
} as never);
const callerOf = (by: Caller) =>
  by === "human"
    ? {
        scope: "user",
        userId: max.id,
        role: getUserById(max.id)!.role,
        capabilities: capabilitySet({ kind: "user" }),
      }
    : by === "app"
      ? appIdentity()
      : agentIdentity(by);
const wrote = (
  by: Caller,
  caller: string | null,
  makerAtSet: string | null,
  makerPrivAtSet: boolean,
) => {
  const priv = by === "human" || PRIV(caller);
  const race = !priv && PRIV(app().createdByAgentId ?? null);
  command = {
    who: by === "app" ? (caller ?? "app") : by,
    priv,
    race,
    makerAtSet,
    makerPrivAtSet,
  };
};
export const patch = (by: Caller, what: Patch) =>
  step(
    PATCHES.split(" ").includes(what) &&
      CALLERS.split(" ").includes(by) &&
      waiting === null &&
      (by !== "app" || systemd.process !== "none"),
    () => {
      const identity: any = callerOf(by);
      if (!identity) return false;
      if (!allows("PATCH", "/api/apps/:name", identity, { name: "hello" }, {}))
        return false;
      const maker =
        what === "makerA"
          ? "a"
          : what === "makerB"
            ? "b"
            : what === "makerP" || what === "cwdMakerP"
              ? "p"
              : undefined;
      if (maker !== undefined && !MAKERS.split(" ").includes(maker))
        return false;
      const body = {
        ...(what === "command" ? { command: `run-${by}` } : {}),
        ...(what.startsWith("cwd") ? { cwd: `/work/${by}` } : {}),
        ...(maker ? { createdByAgentId: maker } : {}),
      };
      const before = app();
      const caller: string | null =
        by === "human"
          ? null
          : by === "app"
            ? (identity.ownerAgentId ?? null)
            : by;
      const makerPrivAtSet = PRIV(before.createdByAgentId ?? null);
      folderDone = null;
      void (
        handlers["apps.update"]({
          params: { name: "hello" },
          body,
          identity,
        } as never) as Promise<any>
      ).then((result) => {
        if (
          what.startsWith("cwd") &&
          result.kind === "error" &&
          waiting !== null
        )
          seen = { ...seen, refused: true };
        waiting = null;
        if (app().command !== before.command || app().cwd !== before.cwd)
          wrote(by, caller, before.createdByAgentId ?? null, makerPrivAtSet);
      });
      if (folderDone !== null) waiting = { go: folderDone };
    },
  );
export const folderChecked = () =>
  step(waiting !== null, () => {
    folderDone = null;
    waiting!.go();
  });

export const appWithinOwner = (): boolean => !faults.beyond;
export const privReachHumanCode = (): boolean => !faults.code;
export const restartNoWiden = (): boolean => !faults.early && !faults.stale;
