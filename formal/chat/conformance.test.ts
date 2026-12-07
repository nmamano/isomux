// The conformance block of Chat.tla against the server. The model's steps read
// the block's tables and its properties read only the documented policy, so a
// property holds on the server only when each table equals the server's
// answer over the whole grid, in both directions. The tables are computed
// here with the server's own code: authorizeRoute on the real route
// declarations over buildProductionGuardDeps, the identities as
// auth-middleware builds them (mintAgentToken + resolveToken, mintRunToken,
// appIdentityFromToken, withMemberPack), roomChatReach, the guard's
// hasRoomAccess, roomAccess, hasOfficeOwnerReach, the record decisions, the
// event registry through emit(), and pushAllowedForPack.
//
// Where a table drops an input (the owner answer of an edit, the agent of a
// 1:1 message, the agent room of an identity that is not room-bound), the
// test checks that the code does not read it either, so a dropped input
// cannot hide a rule.
//
// The two gap flags need a running office: gaps.test.ts.

import { describe, expect, it } from "bun:test";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { grantAt, type AgentAccess } from "../../shared/agent-access.ts";
import type { MemberPack } from "../../shared/pack-fit.ts";
import type { UserRecord } from "../../shared/types.ts";
import { OfficeState } from "../../shared/office-state.ts";
import { STATE_ROOT } from "../../server/config.ts";
import {
  createOfficePersistence,
  type OfficePersistenceDeps,
} from "../../server/office-persistence.ts";
import { type Identity } from "../../server/identity/index.ts";
import {
  mintAgentToken,
  mintRunToken,
  resolveToken,
} from "../../server/identity/tokens.ts";
import { withMemberPack } from "../../server/identity/member-pack.ts";
import { appIdentityFromToken } from "../../server/app-tokens.ts";
import { buildProductionGuardDeps } from "../../server/identity/guard-deps.ts";
import {
  hasOfficeOwnerReach,
  type GuardDeps,
} from "../../server/identity/guards.ts";
import { authorizeRoute } from "../../server/routes/executor.ts";
import { API_ROUTES } from "../../server/routes/table.ts";
import { EVENT_REGISTRY, type EventId } from "../../server/events/registry.ts";
import { emit } from "../../server/events/emit.ts";
import {
  WS_PUSH_AREA,
  pushAllowedForPack,
  type WsPushKind,
} from "../../server/ws-push-area.ts";
import { roomChatReach } from "../../server/routes/handlers/members-chat.ts";
import { roomAccess } from "../../server/policy/rooms.ts";
import {
  chatDeleteAllowed,
  chatEditAllowed,
  chatMarkReadAllowed,
  dmChangeAllowed,
} from "../../server/policy/records.ts";
import {
  afterBlock,
  parseConformanceBlock,
  str,
  type TlaValue,
} from "../tla-literal.ts";
import {
  userCapabilities,
  apiCapabilities,
} from "../../server/policy/capabilities.ts";

const SPEC = readFileSync(join(import.meta.dir, "Chat.tla"), "utf8");
const DEFS = parseConformanceBlock(SPEC);

const def = (name: string): TlaValue => {
  const value = DEFS.get(name);
  if (!value) throw new Error(`${name} is not in the conformance block`);
  return value;
};

// A set of strings, or of tuples of strings, as sorted rows.
const rowsOf = (name: string): string[] => {
  const value = def(name);
  if (value.kind !== "set") throw new Error(`${name} is not a set`);
  return value.items
    .map((item) => {
      if (item.kind === "string") return item.value;
      if (item.kind !== "seq") throw new Error(`${name}: not a row`);
      return item.items.map((x) => str(x, name)).join(" ");
    })
    .sort();
};
const tuples = (name: string): string[][] =>
  rowsOf(name).map((r) => r.split(" "));
const flag = (name: string): string => str(def(name), name);

const sorted = (xs: Iterable<string>) => [...new Set(xs)].sort();
const TF = (b: boolean) => (b ? "T" : "F");
const BOOLS = [true, false];

// The office of the grid: O an owner, M the caller's member (role and pack
// vary), V a member. C is M's agent in r1; APP an app of M.
const O = "uO";
const M = "uM";
const V = "uV";
const C = "agentC";
const APP = "app1";
const LOBBY = "lobby";
const R1 = "r1";
const R2 = "r2";

type Level = "none" | "read" | "write" | "full";
const LEVELS: Level[] = ["none", "read", "write", "full"];
// The model's scopes, and the two the model says pass no chat route.
type Scope = "user" | "api" | "standard" | "privileged" | "app" | "cron-run";
const MODEL_SCOPES: Scope[] = ["user", "api", "standard", "privileged"];
const ALL_SCOPES: Scope[] = [...MODEL_SCOPES, "app", "cron-run"];

interface Office {
  role: "owner" | "member";
  // M's pack: the level of each chat area; "full" for both is no pack.
  chat: Level;
  dm: Level;
  grants: string[];
  // A room-limited API token, its rooms.
  tokenRooms: string[] | null;
  // The pack's agent ceiling (the model keeps packed members' Standard and
  // Privileged agents: the pack's cut must not depend on it).
  ceiling: AgentAccess;
}

function packOf(o: Office): MemberPack | undefined {
  if (o.chat === "full" && o.dm === "full") return undefined;
  const areas: Record<string, string> = { office: "read" };
  if (o.chat !== "none") areas.membersChat = o.chat;
  if (o.dm !== "none") areas.directMessages = o.dm;
  return { areas, agentCeiling: o.ceiling } as unknown as MemberPack;
}

function users(o: Office): Map<string, UserRecord> {
  const rec = (
    id: string,
    role: "owner" | "member",
    rooms: string[],
    pack?: MemberPack,
  ) =>
    [
      id,
      {
        id,
        name: id,
        role,
        allowedRooms: rooms,
        ...(pack ? { pack } : {}),
      } as unknown as UserRecord,
    ] as const;
  return new Map([
    rec(O, "owner", []),
    rec(M, o.role, o.grants, o.role === "member" ? packOf(o) : undefined),
    rec(V, "member", [R2]),
  ]);
}

function world(o: Office, stop: AgentAccess = "standard"): GuardDeps {
  const us = users(o);
  return buildProductionGuardDeps({
    roomUser: (uid) => us.get(uid) ?? null,
    isLobbyRoom: (id) => id === LOBBY,
    getAllAgents: () => [{ id: C, roomId: R1, userId: M, access: stop }],
    getRooms: () => [{ id: LOBBY }, { id: R1 }, { id: R2 }],
    killedAgentManagerUserId: () => null,
    killedAgentLastRoomId: () => null,
    cronRunVisibleTo: () => false,
    memberIsolated: () => false,
    sameMemberOsUser: (a, b) => a === b,
    getUserByName: (name) => (us.has(name) ? { id: name } : null),
    memberRoomIds: (uid) => us.get(uid)?.allowedRooms ?? [],
    getUserById: (uid) => {
      const u = us.get(uid);
      return u ? { role: u.role } : null;
    },
    userRecordById: (uid) => us.get(uid) ?? null,
    listCronjobs: () => [],
    resourceRoomId: () => null,
    listApps: () => [{ name: APP, userId: M }],
    listWebhooks: () => [],
    apiTokenHeardFrom: () => false,
    killedAgentGrant: () => null,
    agentHeardFrom: () => false,
    memberHeardFrom: () => false,
  });
}

function identity(scope: Scope, o: Office): Identity {
  const us = users(o);
  const get = (id: string) => us.get(id);
  switch (scope) {
    case "user":
      return withMemberPack(
        {
          scope: "user",
          userId: M,
          role: o.role,
          capabilities: userCapabilities(),
        },
        get,
      );
    case "api":
      return withMemberPack(
        {
          scope: "api",
          userId: M,
          role: o.role,
          capabilities: apiCapabilities(),
          apiTokenId: "tok",
          apiTokenName: "tok",
          ...(o.tokenRooms ? { apiTokenLimits: { rooms: o.tokenRooms } } : {}),
        } as Identity,
        get,
      );
    case "standard":
    case "privileged": {
      const base = resolveToken(mintAgentToken(C, M, grantAt(scope)));
      if (!base) throw new Error("the minted agent token does not resolve");
      return withMemberPack(base, get);
    }
    case "cron-run": {
      const base = resolveToken(mintRunToken("job1", "run1", M));
      if (!base) throw new Error("the minted run token does not resolve");
      return withMemberPack(base, get);
    }
    case "app": {
      const app = appIdentityFromToken(
        "raw",
        {
          lookup: (raw: string) => (raw === "raw" ? { appName: APP } : null),
        } as unknown as Parameters<typeof appIdentityFromToken>[1],
        (name) => (name === APP ? { userId: M, createdByAgentId: C } : null),
        (id) =>
          id === C ? { agentId: C, userId: M, access: "privileged" } : null,
      );
      if (!app) throw new Error("the app token does not resolve");
      return withMemberPack(app, get);
    }
  }
}

const BASE: Office = {
  role: "member",
  chat: "full",
  dm: "full",
  grants: [R1],
  tokenRooms: null,
  ceiling: "privileged",
};

// The chat routes: every route of the three op families.
const CHAT_ROUTES = API_ROUTES.filter(
  (r) =>
    r.opId.startsWith("roomChat.") ||
    r.opId.startsWith("membersChat.") ||
    r.opId.startsWith("memberDms."),
);

function routeOf(method: string, path: string) {
  const found = API_ROUTES.filter(
    (r) => r.method === method && r.path === path,
  );
  if (found.length !== 1) throw new Error(`no single route ${method} ${path}`);
  return found[0];
}

// A body that passes each route's own shape checks, so only the gate
// decides.
const PARAMS = { roomId: R1, id: "x", username: V, filename: "f.png" };
const BODY = { text: "hi", active: true, lastReadId: "x" };

const passes = (
  route: (typeof API_ROUTES)[number],
  scope: Scope,
  o: Office,
): boolean =>
  authorizeRoute(
    route,
    identity(scope, o),
    PARAMS,
    BODY,
    world(o, scope === "privileged" ? "privileged" : "standard"),
  ) === null;

// The packs of the grid: no pack, or both areas at none/read/write; two
// agent ceilings.
function* packGrid(): Generator<Office> {
  yield { ...BASE, role: "owner" };
  yield BASE;
  for (const chat of ["none", "read", "write"] as Level[])
    for (const dm of ["none", "read", "write"] as Level[])
      for (const ceiling of ["chat", "privileged"] as AgentAccess[])
        yield { ...BASE, chat, dm, ceiling };
}

// Each rule of the model's pick of a room-bound agent: the minted identities.
const roomBound = (scope: Scope) => scope === "standard";

describe("Chat.tla conformance block", () => {
  it("OP_ROUTES name one route each, with its area and level", () => {
    const ops = tuples("OP_ROUTES");
    expect(new Set(ops.map((r) => r[0])).size).toBe(ops.length);
    for (const [op, method, path, area, level] of ops) {
      const route = routeOf(method, path);
      expect({ op, tokenArea: route.tokenArea as unknown }).toEqual({
        op,
        tokenArea: { area, level },
      });
    }
  });

  it("every chat route is a modeled op, or a lobby alias that decides like its roomChat op", () => {
    const modeled = new Set(
      tuples("OP_ROUTES").map(([, m, p]) => routeOf(m, p).opId),
    );
    const stray: string[] = [];
    for (const route of CHAT_ROUTES) {
      if (modeled.has(route.opId)) continue;
      if (!route.opId.startsWith("membersChat.")) {
        stray.push(route.opId);
        continue;
      }
      // The alias runs the same handler (roomChatHandlers, roomId = the
      // lobby); its gate must be the roomChat route's too.
      const twin = CHAT_ROUTES.find(
        (r) => r.opId === route.opId.replace("membersChat.", "roomChat."),
      );
      if (!twin || !modeled.has(twin.opId)) {
        stray.push(route.opId);
        continue;
      }
      expect({
        opId: route.opId,
        auth: route.auth,
        tokenArea: route.tokenArea,
      }).toEqual({
        opId: route.opId,
        auth: twin.auth,
        tokenArea: twin.tokenArea,
      });
    }
    expect(stray).toEqual([]);
  });

  it("ROUTE_GATE and CHATLESS_SCOPES are authorizeRoute's answers over every identity and pack", () => {
    // key: scope, area, M's level of the area, the route's level. Every route
    // with one key, every level of the other area, both agent ceilings and a
    // room-limited token must answer alike, or the key hides a rule.
    const answers = new Map<string, Set<boolean>>();
    for (const scope of ALL_SCOPES)
      for (const base of packGrid())
        for (const tokenRooms of scope === "api" ? [null, [R1]] : [null]) {
          const o = { ...base, tokenRooms };
          for (const route of CHAT_ROUTES) {
            const tokenArea = route.tokenArea;
            if (typeof tokenArea !== "object")
              throw new Error(`${route.opId}: no area`);
            const { area, level } = tokenArea;
            if (area !== "membersChat" && area !== "directMessages")
              throw new Error(`${route.opId}: area ${String(area)}`);
            const lvl =
              o.role === "owner"
                ? "full"
                : area === "membersChat"
                  ? o.chat
                  : o.dm;
            const key = `${scope} ${area} ${lvl} ${String(level)}`;
            const set = answers.get(key) ?? new Set<boolean>();
            set.add(passes(route, scope, o));
            answers.set(key, set);
          }
        }
    const mixed = [...answers].filter(([, v]) => v.size > 1).map(([k]) => k);
    expect(mixed).toEqual([]);
    const allowed = [...answers].filter(([, v]) => v.has(true)).map(([k]) => k);
    expect(sorted(allowed)).toEqual(rowsOf("ROUTE_GATE"));
    const chatless = ALL_SCOPES.filter(
      (s) => !allowed.some((k) => k.startsWith(`${s} `)),
    );
    expect(sorted(chatless)).toEqual(rowsOf("CHATLESS_SCOPES"));
    // The enabling condition: the grid reached every level of both areas.
    for (const lvl of LEVELS)
      expect({
        lvl,
        seen: [...answers.keys()].some((k) => k.includes(` ${lvl} `)),
      }).toEqual({ lvl, seen: true });
  });

  it("ROOM_REACH is roomChatReach on an open room, and ROOM_CLOSED_STATUS on a closed one", () => {
    const got: string[] = [];
    const closed = new Set<string>();
    for (const scope of MODEL_SCOPES) {
      const id = identity(scope, BASE);
      for (const lobby of BOOLS)
        for (const access of BOOLS) {
          const bound = roomBound(scope);
          const answers = new Set<string>();
          for (const inRoom of BOOLS) {
            const deps = (open: boolean) => ({
              roomOpen: () => open,
              isLobby: (r: string) => lobby && r === R1,
              hasRoomAccess: () => access,
              agentRoomId: (a: string) => (a === C ? (inRoom ? R1 : R2) : null),
            });
            const res = roomChatReach(id, R1, deps(true));
            const shut = roomChatReach(id, R1, deps(false));
            closed.add(shut.ok ? "ok" : String(shut.status));
            if (bound) {
              if (res.ok)
                got.push(
                  [TF(bound), TF(lobby), TF(access), TF(inRoom)].join(" "),
                );
            } else answers.add(TF(res.ok));
          }
          if (!bound) {
            // An identity that is not room-bound does not read the agent's
            // room: the block writes its in-room input as "F".
            expect({ scope, answers: answers.size }).toEqual({
              scope,
              answers: 1,
            });
            if (answers.has("T"))
              got.push([TF(bound), TF(lobby), TF(access), "F"].join(" "));
          }
        }
    }
    expect(sorted(got)).toEqual(rowsOf("ROOM_REACH"));
    expect([...closed]).toEqual([flag("ROOM_CLOSED_STATUS")]);
  });

  it("ROOM_ACCESS_GUARD is the guard's hasRoomAccess for every identity of a live member", () => {
    // Target r1 or the lobby; granted: r1 in the grants; grantedAll: r1 and
    // r2 (every live room but the lobby). The model's grants never hold the
    // lobby.
    const got: string[] = [];
    const answers = new Map<string, Set<boolean>>();
    for (const scope of MODEL_SCOPES)
      for (const role of ["owner", "member"] as const)
        for (const grants of [[], [R1], [R2], [R1, R2]])
          for (const target of [R1, LOBBY])
            for (const tokenRooms of scope === "api"
              ? [null, [R1], [R2], [LOBBY]]
              : [null]) {
              const o: Office = { ...BASE, role, grants, tokenRooms };
              const ok = world(o).hasRoomAccess(identity(scope, o), target);
              const lobby = target === LOBBY;
              const granted = !lobby && grants.includes(target);
              const grantedAll = grants.includes(R1) && grants.includes(R2);
              const key = [
                TF(role === "owner"),
                TF(granted),
                TF(grantedAll),
                TF(lobby),
                TF(tokenRooms !== null),
                TF(tokenRooms !== null && tokenRooms.includes(target)),
              ].join(" ");
              const set = answers.get(key) ?? new Set<boolean>();
              set.add(ok);
              answers.set(key, set);
              if (ok) got.push(key);
            }
    expect([...answers].filter(([, v]) => v.size > 1).map(([k]) => k)).toEqual(
      [],
    );
    expect(sorted(got)).toEqual(rowsOf("ROOM_ACCESS_GUARD"));
  });

  it("ROOM_ACCESS_ROOM and NO_USER_ROOM_ACCESS are canAccess's roomAccess use", () => {
    // canAccess (isomux-office.ts) is roomAccess use "room" on the user
    // record and the room, with the record's own grants.
    const got: string[] = [];
    for (const owner of BOOLS)
      for (const grants of [[], [R1], [R2], [R1, R2]])
        for (const target of [R1, LOBBY]) {
          const ok = roomAccess({
            use: "room",
            user: { role: owner ? "owner" : "member", allowedRooms: grants },
            roomId: target,
            isLobby: (id) => id === LOBBY,
          });
          const lobby = target === LOBBY;
          if (ok)
            got.push(
              [
                TF(owner),
                TF(!lobby && grants.includes(target)),
                TF(lobby),
              ].join(" "),
            );
        }
    expect(sorted(got)).toEqual(rowsOf("ROOM_ACCESS_ROOM"));
    const noUser = new Set<boolean>();
    for (const user of [undefined, null])
      for (const target of [LOBBY, R1])
        noUser.add(
          roomAccess({
            use: "room",
            user,
            roomId: target,
            isLobby: (id) => id === LOBBY,
          }),
        );
    expect([...noUser].map(TF) as string[]).toEqual([
      flag("NO_USER_ROOM_ACCESS"),
    ]);
  });

  it("OWNER_REACH is hasOfficeOwnerReach for every model identity", () => {
    const got: string[] = [];
    for (const scope of MODEL_SCOPES)
      for (const owner of BOOLS)
        for (const tokenRooms of scope === "api" ? [null, [R1]] : [null]) {
          const o: Office = {
            ...BASE,
            role: owner ? "owner" : "member",
            tokenRooms,
          };
          const reach = hasOfficeOwnerReach(identity(scope, o), {
            isOfficeOwnerUserId: (uid) => users(o).get(uid)?.role === "owner",
          });
          if (reach)
            got.push([scope, TF(owner), TF(tokenRooms !== null)].join(" "));
        }
    expect(sorted(got)).toEqual(rowsOf("OWNER_REACH"));
  });

  it("RECORD_DECISIONS are chatEditAllowed, chatDeleteAllowed and dmChangeAllowed", () => {
    // owner: the isOwner answer the delete handler passes (the model's
    // OWNER_REACH); an edit and a 1:1 change must not read it. same agent:
    // the record's agentId is the caller's agent; a post with another agent
    // and a post with none must decide alike.
    const got: string[] = [];
    const answers = new Map<string, Set<boolean>>();
    const add = (key: string, ok: boolean) => {
      const set = answers.get(key) ?? new Set<boolean>();
      set.add(ok);
      answers.set(key, set);
      if (ok) got.push(key);
    };
    for (const scope of MODEL_SCOPES)
      for (const owner of BOOLS)
        for (const sameUser of BOOLS)
          for (const sameAgent of scope === "user" || scope === "api"
            ? [false]
            : BOOLS)
            for (const otherAgent of sameAgent ? [C] : [undefined, "agentZ"]) {
              const id = identity(scope, {
                ...BASE,
                role: owner ? "owner" : "member",
              });
              const post = {
                userId: sameUser ? M : V,
                ...(otherAgent ? { agentId: otherAgent } : {}),
              };
              const tail = `${scope} ${TF(owner)} ${TF(sameUser)} ${TF(sameAgent)}`;
              add(`edit ${tail}`, chatEditAllowed(id, post) === true);
              add(
                `delete ${tail}`,
                chatDeleteAllowed(id, post, () => owner) === true,
              );
              add(
                `dmChange ${tail}`,
                dmChangeAllowed(id, { userId: post.userId }) === true,
              );
            }
    expect([...answers].filter(([, v]) => v.size > 1).map(([k]) => k)).toEqual(
      [],
    );
    // An edit and a 1:1 change do not read the owner answer.
    for (const act of ["edit", "dmChange"])
      for (const key of answers.keys()) {
        if (!key.startsWith(`${act} `)) continue;
        const flip = key.replace(
          / (T|F) (T|F) (T|F)$/,
          (_m, a, b, c) => ` ${a === "T" ? "F" : "T"} ${b} ${c}`,
        );
        expect({ key, same: answers.get(flip) }).toEqual({
          key,
          same: answers.get(key),
        });
      }
    expect(sorted(got)).toEqual(rowsOf("RECORD_DECISIONS"));
  });

  it("MARK_READ_SCOPES are the model scopes chatMarkReadAllowed lets through", () => {
    const got = MODEL_SCOPES.filter(
      (scope) => chatMarkReadAllowed(identity(scope, BASE)) === true,
    );
    expect(sorted(got)).toEqual(rowsOf("MARK_READ_SCOPES"));
  });

  it("EVENT_AUDIENCE, PUSH_AREA: the registry, emit()'s recipients and the push areas of the chat events", () => {
    const audience = tuples("EVENT_AUDIENCE");
    // The block's events are exactly the events the chat routes declare.
    const emitted = sorted(CHAT_ROUTES.flatMap((r) => r.emits ?? []));
    expect(sorted(audience.map((r) => r[0]))).toEqual(emitted);
    for (const [kind, want] of audience)
      expect({
        kind,
        audience: EVENT_REGISTRY[kind as EventId].audience as string,
      }).toEqual({ kind, audience: want });
    // Where emit() sends each: a room event to the sessions with access to
    // the room it carries, a member event to that member's sessions. Never
    // an API token's socket, never every session.
    for (const [kind] of audience) {
      const asked: string[] = [];
      emit(
        kind as EventId,
        {
          roomId: R1,
          peerId: V,
          id: "x",
          message: {},
          readPointer: null,
          unread: 0,
        } as never,
        { userId: M },
        {
          sessionsForApiToken: () => (asked.push("api-token"), []),
          allSessions: () => (asked.push("all"), []),
          ownerSessions: () => (asked.push("owners"), []),
          sessionsForUser: (u) => (asked.push(`user ${u}`), []),
          sessionByConnectionId: () => (asked.push("connection"), null),
          sessionsForRoomAccess: (rooms) => (
            asked.push(`room ${rooms.join(",")}`),
            []
          ),
          roomIdForAgent: () => null,
          deliver: () => {},
        },
      );
      const want =
        audience.find((r) => r[0] === kind)![1] === "room-ACL"
          ? [`room ${R1}`]
          : [`user ${M}`];
      expect({ kind, asked }).toEqual({ kind, asked: want });
    }
    const area = tuples("PUSH_AREA");
    expect(sorted(area.map((r) => r[0]))).toEqual(emitted);
    for (const [kind, want] of area)
      expect({
        kind,
        area: WS_PUSH_AREA[kind as WsPushKind] as unknown,
      }).toEqual({
        kind,
        area: want,
      });
  });

  it("PUSH_LEVELS are the pack levels pushAllowedForPack lets through", () => {
    const got = new Set<string>();
    for (const [kind, area] of tuples("PUSH_AREA"))
      for (const lvl of LEVELS) {
        const other = area === "membersChat" ? "directMessages" : "membersChat";
        const answers = new Set<boolean>();
        for (const otherLvl of ["none", "read", "write"]) {
          const areas: Record<string, string> = {};
          if (lvl !== "none") areas[area] = lvl;
          if (otherLvl !== "none") areas[other] = otherLvl;
          const pack =
            lvl === "full"
              ? undefined
              : ({ areas, agentCeiling: "chat" } as unknown as MemberPack);
          answers.add(pushAllowedForPack(pack, kind as WsPushKind));
        }
        expect({ kind, lvl, answers: answers.size }).toEqual({
          kind,
          lvl,
          answers: 1,
        });
        if (answers.has(true)) got.add(lvl);
      }
    expect(sorted(got)).toEqual(rowsOf("PUSH_LEVELS"));
  });

  it("ROOM_ID_SOURCE: a new room never takes the id of a closed room that left a chat", () => {
    // createRoom (office-persistence.ts) reserves the ids of the chats under
    // room-chats/ besides the live rooms', and OfficeState.createRoom draws
    // until the id is free. Drive the draw: the random source first returns
    // the closed room's id bytes, then random ones.
    expect(flag("ROOM_ID_SOURCE")).toBe("reserves-closed-chat-ids");
    const closedId = "c105ed01";
    const chatDir = join(STATE_ROOT, "room-chats", closedId);
    mkdirSync(chatDir, { recursive: true });
    const state = new OfficeState();
    state.createRoom("Lobby");
    const persistence = createOfficePersistence({
      officeState: state,
      emit: () => {},
    } as unknown as OfficePersistenceDeps);
    const bytes = Uint8Array.from(Buffer.from(closedId, "hex"));
    const real = crypto.getRandomValues.bind(crypto);
    let forced = 0;
    const spy = <T extends ArrayBufferView | null>(array: T): T => {
      if (array instanceof Uint8Array && array.length === 4 && forced < 5) {
        forced++;
        array.set(bytes);
        return array;
      }
      return real(array as never) as T;
    };
    (crypto as { getRandomValues: unknown }).getRandomValues = spy;
    let created = "";
    try {
      created = persistence.createRoom("New");
    } finally {
      (crypto as { getRandomValues: unknown }).getRandomValues = real;
      rmSync(chatDir, { recursive: true, force: true });
    }
    // The enabling condition: the draw was offered the closed id.
    expect(forced).toBeGreaterThan(0);
    expect(created).not.toBe(closedId);
    expect(created).toMatch(/^[0-9a-f]{8}$/);
  });

  it("holds only definitions the model reads", () => {
    const model = afterBlock(SPEC);
    for (const name of DEFS.keys())
      expect({ name, read: new RegExp(`\\b${name}\\b`).test(model) }).toEqual({
        name,
        read: true,
      });
  });
});
