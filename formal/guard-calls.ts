// The server side of the formal access models: an office described as specs
// (members, an identity, a target agent), the Identity and GuardDeps the
// server builds for it, and the server's answer for each step. Both
// formal/authority-bend/conformance.test.ts (Part B) and the TLA+ trace
// (formal/authority/trace.ts) ask the server through this file, so the call
// of each route is written once.
//
// A few handler checks are copies, marked "Copy:" below: the handler checks
// them inline, so there is no function to call. formal/authority/README.md
// lists them.

import {
  belowStandard,
  grantAt,
  stopIncludes,
  type AgentAccess,
} from "../shared/agent-access.ts";
import type {
  ApiTokenAreaLevels,
  ApiTokenLimits,
} from "../shared/api-token-limits.ts";
import { managerRoomsOf, type MemberPack } from "../shared/pack-fit.ts";
import type { UserRecord } from "../shared/types.ts";
import {
  API_CAPABILITIES,
  APP_CAPABILITIES,
  RUN_CAPABILITIES,
  USER_CAPABILITIES,
  agentCapabilities,
  appCapabilities,
  type Identity,
} from "../server/identity/index.ts";
import { withMemberPack } from "../server/identity/member-pack.ts";
import { API_ROUTES } from "../server/routes/table.ts";
import { authorizeRoute } from "../server/routes/executor.ts";
import { buildProductionGuardDeps } from "../server/identity/guard-deps.ts";
import type { GuardDeps } from "../server/identity/guards.ts";
import { roomChatReach } from "../server/routes/handlers/members-chat.ts";

// Rooms, members and agents are numbers in the specs and strings on the
// server.
export const roomId = (n: number): string => `r${n}`;
export const userId = (n: number): string => `u${n}`;
export const agentId = (n: number): string => `a${n}`;

// The rooms of the office.
export const ROOMS = [1, 2, 3, 4];

// A member as the tests build one.
export interface MemberSpec {
  id: number;
  owner: boolean;
  pack?: MemberPack;
  rooms: number[];
  os: number;
}

export const userRecord = (m: MemberSpec): UserRecord =>
  ({
    id: userId(m.id),
    name: `member ${m.id}`,
    role: m.owner ? "owner" : "member",
    allowedRooms: m.rooms.map(roomId),
    ...(m.pack ? { pack: m.pack } : {}),
  }) as unknown as UserRecord;

export interface TokenLimitsSpec {
  // Absent: full access (the token has no limits).
  areas?: ApiTokenAreaLevels;
  rooms?: number[];
  replies?: boolean;
}

export type IdentSpec =
  | { kind: "user"; m: MemberSpec }
  | { kind: "token"; m: MemberSpec; lim: TokenLimitsSpec | null }
  | {
      kind: "agent";
      m: MemberSpec;
      id: number;
      stop: AgentAccess;
      room: number;
    }
  | {
      kind: "app";
      m: MemberSpec;
      // The agent that made the app, and its stop while it is live with the
      // app's member as manager (null: gone, or another manager's).
      owner: number | null;
      ownerStop: AgentAccess | null;
      // The agent the app's messages go to by default (messageTargetAgentId
      // ?? createdByAgentId), or none.
      target: number | null;
    }
  | { kind: "run"; m: MemberSpec; target: boolean };

// The agent a step acts on.
export interface TargetSpec {
  id: number;
  stop: AgentAccess;
  room: number;
  mgr: MemberSpec;
  spawner: number | null;
}

export const tsLimits = (
  lim: TokenLimitsSpec | null,
): ApiTokenLimits | undefined =>
  lim === null
    ? undefined
    : {
        ...(lim.areas ? { areas: lim.areas } : {}),
        ...(lim.rooms ? { rooms: lim.rooms.map(roomId) } : {}),
        ...(lim.replies ? { repliesOnly: true as const } : {}),
      };

// The identity as server/auth-middleware.ts makes it: the token store's (or
// the session's) identity, then withMemberPack.
export function tsIdentity(x: IdentSpec): Identity {
  const uid = userId(x.m.id);
  const role = x.m.owner ? "owner" : "member";
  let base: Identity;
  switch (x.kind) {
    case "user":
      base = {
        scope: "user",
        userId: uid,
        role,
        capabilities: USER_CAPABILITIES,
      };
      break;
    case "token": {
      const limits = tsLimits(x.lim);
      base = {
        scope: "api",
        userId: uid,
        apiTokenId: "t1",
        role,
        capabilities: API_CAPABILITIES,
        ...(limits ? { apiTokenLimits: limits } : {}),
      };
      break;
    }
    case "agent": {
      // tokens.ts resolveToken and agentTokenLimits: below Standard, the
      // grant's pack, or no area at all at chat.
      const pack = grantAt(x.stop).pack;
      const limits = belowStandard(x.stop)
        ? (pack ?? { areas: {} })
        : undefined;
      base = {
        scope: "agent",
        userId: uid,
        agentId: agentId(x.id),
        role: "member",
        agentAccess: x.stop,
        capabilities: agentCapabilities(x.stop === "privileged"),
        ...(limits ? { apiTokenLimits: limits } : {}),
      };
      break;
    }
    case "app":
      // app-tokens.ts appIdentityFromToken: the owner agent's reach while it
      // is live with the app's member as manager.
      base = {
        scope: "app",
        userId: uid,
        appName: "app",
        role: "member",
        ...(x.owner !== null && x.ownerStop !== null
          ? { ownerAgentId: agentId(x.owner) }
          : {}),
        capabilities:
          x.ownerStop !== null
            ? appCapabilities(agentCapabilities(x.ownerStop === "privileged"))
            : APP_CAPABILITIES,
      };
      break;
    case "run":
      base = {
        scope: "cron-run",
        userId: uid,
        cronjobId: "c1",
        runId: "run1",
        role: "member",
        capabilities: RUN_CAPABILITIES,
      };
      break;
  }
  const rec = userRecord(x.m);
  return withMemberPack(base, (id) => (id === uid ? rec : undefined));
}

// A seeded generator, so a red run repeats.
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const lower = (a: AgentAccess, b: AgentAccess): AgentAccess =>
  stopIncludes(a, b) ? b : a;

// The office the guards read: the identity's member, its own agent (or an
// app's owner agent), and the target agent, live or killed.
export function worldDeps(
  x: IdentSpec,
  t: TargetSpec | null,
  opts: { killed: boolean; heard: boolean },
): GuardDeps {
  const users = new Map<string, MemberSpec>();
  users.set(userId(x.m.id), x.m);
  if (t) users.set(userId(t.mgr.id), t.mgr);
  const agents: {
    id: string;
    roomId: string;
    userId: string | null;
    spawnedByAgentId?: string;
    access?: AgentAccess;
  }[] = [];
  if (x.kind === "agent")
    agents.push({
      id: agentId(x.id),
      roomId: roomId(x.room),
      userId: userId(x.m.id),
      access: x.stop,
    });
  if (x.kind === "app" && x.owner !== null && x.ownerStop !== null)
    agents.push({
      id: agentId(x.owner),
      roomId: roomId(1),
      userId: userId(x.m.id),
      access: x.ownerStop,
    });
  if (t && !opts.killed && !agents.some((a) => a.id === agentId(t.id)))
    agents.push({
      id: agentId(t.id),
      roomId: roomId(t.room),
      userId: userId(t.mgr.id),
      access: t.stop,
      ...(t.spawner !== null ? { spawnedByAgentId: agentId(t.spawner) } : {}),
    });
  const isKilled = (id: string) => !!t && opts.killed && id === agentId(t.id);
  const heardFrom = (id: string) => !!t && opts.heard && id === agentId(t.id);
  return buildProductionGuardDeps({
    hasRoomAccessForUser: (uid, r) => {
      const u = users.get(uid);
      if (!u || !ROOMS.map(roomId).includes(r)) return false;
      return u.owner || u.rooms.map(roomId).includes(r);
    },
    getAllAgents: () => agents,
    getRooms: () => ROOMS.map((n) => ({ id: roomId(n) })),
    killedAgentManagerUserId: (id) => (isKilled(id) ? userId(t!.mgr.id) : null),
    killedAgentLastRoomId: (id) => (isKilled(id) ? roomId(t!.room) : null),
    cronRunVisibleTo: () => false,
    memberIsolated: (uid) => {
      const u = users.get(uid);
      return !!u && !u.owner && u.os !== 0;
    },
    sameMemberOsUser: (a, b) => {
      const ua = users.get(a);
      const ub = users.get(b);
      return !!ua && !!ub && ua.os === ub.os;
    },
    getUserByName: (name) => {
      const u = [...users.values()].find((m) => `m${m.id}` === name);
      return u ? { id: userId(u.id) } : null;
    },
    memberRoomIds: (uid) => (users.get(uid)?.rooms ?? []).map(roomId),
    getUserById: (uid) => {
      const u = users.get(uid);
      return u ? { role: u.owner ? "owner" : "member" } : null;
    },
    userRecordById: (uid) => {
      const u = users.get(uid);
      return u ? userRecord(u) : null;
    },
    listCronjobs: () => [{ id: "c1", userId: userId(x.m.id) }],
    listApps: () => [{ name: "app", userId: userId(x.m.id) }],
    listWebhooks: () => [],
    apiTokenHeardFrom: (_tok, aid) => heardFrom(aid),
    killedAgentGrant: (id) => {
      if (!isKilled(id)) return null;
      // A revive gives the agent back at its manager's ceiling at most
      // (memberCeiling.clampedGrant).
      const ceiling =
        !t!.mgr.owner && t!.mgr.pack ? t!.mgr.pack.agentCeiling : null;
      const grant = grantAt(ceiling ? lower(t!.stop, ceiling) : t!.stop);
      const managerRooms = managerRoomsOf(userRecord(t!.mgr));
      return { ...grant, ...(managerRooms ? { managerRooms } : {}) };
    },
    agentHeardFrom: (_recv, writer) => heardFrom(writer),
    memberHeardFrom: (_uid, aid) => heardFrom(aid),
  });
}

export const routeOf = (opId: string) => {
  const route = API_ROUTES.find((r) => r.opId === opId);
  if (!route) throw new Error(`no route ${opId}`);
  return route;
};

// Whether the executor lets identity x call the route, before the handler.
export const executorAllows = (
  x: IdentSpec,
  opId: string,
  params: Record<string, string>,
  body: unknown,
  deps: GuardDeps,
): boolean =>
  authorizeRoute(routeOf(opId), tsIdentity(x), params, body, deps) === null;

// A step and its arguments. The target agent and whether it wrote to the
// identity first (heard) are the world's, passed beside the call.
export type StepCall =
  | { step: "Spawn"; room: number; stop: AgentAccess }
  | { step: "Kill" }
  | { step: "SetAccess"; stop: AgentAccess }
  | { step: "SetManager" }
  | { step: "Message" }
  | { step: "InstrAgent" }
  | { step: "Revive"; room: number }
  | { step: "Answer" }
  | { step: "InstrMember"; who: number }
  | { step: "InstrOffice" }
  | { step: "InstrRoom"; room: number }
  | { step: "Notes"; scope: "all" | "room" | "member"; who: number }
  | { step: "Chat"; room: number }
  | { step: "RegisterApp" }
  | { step: "CreateMember"; role: "owner" | "member"; packed: boolean }
  | { step: "OwnerBrowser"; other: number };

export type StepName = StepCall["step"];

const needsTarget = (t: TargetSpec | null): TargetSpec => {
  if (!t) throw new Error("this step needs a target agent");
  return t;
};

// The server's answer for identity x taking `call`, with target agent t and
// heard: t wrote to x first.
export function serverAllows(
  x: IdentSpec,
  t: TargetSpec | null,
  call: StepCall,
  heard: boolean,
): boolean {
  const live = () => worldDeps(x, t, { killed: false, heard });
  const params = () => ({ id: agentId(needsTarget(t).id) });
  switch (call.step) {
    case "Spawn":
      return (
        executorAllows(
          x,
          "agents.spawn",
          {},
          { roomId: roomId(call.room), access: call.stop },
          worldDeps(x, null, { killed: false, heard }),
        ) &&
        // Copy: the handler refuses Privileged at spawn (handlers/agents.ts).
        call.stop !== "privileged"
      );
    case "Kill":
      return executorAllows(x, "agents.kill", params(), undefined, live());
    case "SetAccess":
      return executorAllows(
        x,
        "agents.setAccess",
        params(),
        { access: call.stop },
        live(),
      );
    case "SetManager":
      return executorAllows(
        x,
        "agents.setManager",
        params(),
        { userId: userId(needsTarget(t).mgr.id) },
        live(),
      );
    case "Message": {
      const target = needsTarget(t);
      // An app messages through apps.sendMessage: its default target, or a
      // chosen agent while it has a live owner agent.
      if (x.kind === "app")
        return x.target === target.id
          ? executorAllows(x, "apps.sendMessage", {}, { text: "hi" }, live())
          : executorAllows(
              x,
              "apps.sendMessage",
              {},
              { text: "hi", targetAgentId: agentId(target.id) },
              live(),
            ) &&
              // Copy: the handler's chosen-target rule (handlers/apps.ts).
              x.ownerStop !== null;
      return (
        executorAllows(
          x,
          "agents.sendMessage",
          params(),
          { text: "hi" },
          live(),
        ) &&
        // Copy: the handler refuses an immediate send to itself (self_send).
        !(x.kind === "agent" && x.id === target.id)
      );
    }
    case "InstrAgent":
      return executorAllows(
        x,
        "agents.setInstructions",
        params(),
        { instructions: "x" },
        live(),
      );
    case "Revive": {
      const target = needsTarget(t);
      // Copy: the reviveLastRoomAccess precondition (isomux-office.ts): the
      // member reaches the last room, inside the token's rooms.
      const lastRoom = roomId(target.room);
      const pre =
        (x.m.owner || x.m.rooms.map(roomId).includes(lastRoom)) &&
        (tsIdentity(x).apiTokenLimits?.rooms?.includes(lastRoom) ?? true);
      return (
        executorAllows(
          x,
          "agents.revive",
          params(),
          { roomId: roomId(call.room) },
          worldDeps(x, target, { killed: true, heard: false }),
        ) && pre
      );
    }
    case "Answer":
      return executorAllows(
        x,
        "asks.reply",
        { askId: "k1" },
        { answer: "y" },
        live(),
      );
    case "InstrMember":
      return executorAllows(
        x,
        "users.setInstructions",
        { username: `m${call.who}` },
        { text: "x" },
        live(),
      );
    case "InstrOffice":
      return executorAllows(
        x,
        "office.setInstructions",
        {},
        { text: "x" },
        live(),
      );
    case "InstrRoom":
      return executorAllows(
        x,
        "rooms.setInstructions",
        { roomId: roomId(call.room) },
        { text: "x" },
        live(),
      );
    case "Notes":
      return call.scope === "all"
        ? executorAllows(
            x,
            "officeEnv.set",
            { name: "K" },
            { value: "v" },
            live(),
          )
        : call.scope === "member"
          ? executorAllows(
              x,
              "userEnv.set",
              { username: `m${call.who}`, name: "K" },
              { value: "v" },
              live(),
            )
          : false;
    case "Chat": {
      const deps = live();
      const room = roomId(call.room);
      return (
        executorAllows(
          x,
          "roomChat.post",
          { roomId: room },
          { text: "x" },
          deps,
        ) &&
        roomChatReach(tsIdentity(x), room, {
          // Copy: the wiring of isomux-office.ts (roomChat deps), with no lobby.
          roomOpen: (r) => ROOMS.map(roomId).includes(r),
          isLobby: () => false,
          hasRoomAccess: (identity, r) => deps.hasRoomAccess(identity, r),
          agentRoomId: (id) => deps.roomIdForAgent(id),
        }).ok
      );
    }
    case "RegisterApp":
      return executorAllows(x, "apps.register", {}, { name: "app2" }, live());
    case "CreateMember":
      return (
        executorAllows(
          x,
          "users.create",
          {},
          {
            name: "new",
            role: call.role,
            ...(call.packed
              ? { pack: { areas: {}, agentCeiling: "chat" } }
              : {}),
          },
          live(),
        ) &&
        // Copy: the handler refuses a pack on an owner (owner_has_no_pack).
        !(call.packed && call.role === "owner")
      );
    case "OwnerBrowser":
      return executorAllows(
        x,
        "users.setAccess",
        { username: `m${call.other}` },
        { allowedRooms: [] },
        live(),
      );
  }
}
