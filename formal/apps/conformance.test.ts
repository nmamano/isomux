// The conformance block of Apps.tla against the server. The model's laws
// compare two of its own decisions: what an app may call (AppMay) and what
// its owner agent may call with its own token (OwnerMay). A law between two
// copies holds on the server only when both copies equal the server, so the
// decision tables are checked here in both directions, over the whole owner
// grid, with the server's own identity code: mintAgentToken and resolveToken
// for the agent, appIdentityFromToken for the app, then withMemberPack and
// authorizeRoute on the route the block names for each op. The spec ASSUMEs
// its AgentLogic and AppLogic equal the same tables, so TLC checks the other
// side.
//
// Two handler rules are calls too: the chosen-target rule of
// apps.sendMessage (appTargetRefusal) and the room of tasks.create
// (taskCreateRoom). The delivery refusals of a message (sendAsApp and the
// agent send) are not called: the model gives a message no refusal past the
// route.

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  AGENT_ACCESS_STOPS,
  grantAt,
  type AgentAccess,
} from "../../shared/agent-access.ts";
import type { ApiTokenAreaLevels } from "../../shared/api-token-limits.ts";
import type { MemberPack } from "../../shared/pack-fit.ts";
import type { UserRecord } from "../../shared/types.ts";
import { type Identity } from "../../server/identity/index.ts";
import { mintAgentToken, resolveToken } from "../../server/identity/tokens.ts";
import { withMemberPack } from "../../server/identity/member-pack.ts";
import { appIdentityFromToken } from "../../server/app-tokens.ts";
import { buildProductionGuardDeps } from "../../server/identity/guard-deps.ts";
import type { GuardDeps } from "../../server/identity/guards.ts";
import { authorizeRoute } from "../../server/routes/executor.ts";
import { API_ROUTES } from "../../server/routes/table.ts";
import { taskCreateRoom } from "../../server/routes/handlers/tasks.ts";
import { appTargetRefusal } from "../../server/routes/handlers/apps.ts";
import { boardRoomIdsForIdentity } from "../../server/board-rooms.ts";
import {
  afterBlock,
  parseConformanceBlock,
  strings,
  stringSet,
  type TlaValue,
} from "../tla-literal.ts";
import {
  agentCapabilities,
  appCapabilities,
} from "../../server/policy/capabilities.ts";

// The never list has no list of its own in the code (slice 23 of task
// 00d83732: rules/capability.cedar). What the code shows of it is the
// composition: for each owner flag, an app's set is its owner agent's set
// without the list, plus the app's own set; and the app's own set holds none
// of it. A name on the list that no agent holds (secret:show) changes no set;
// the capability.hold properties cover it.
function neverListMismatches(never: readonly string[]): string[] {
  const own = appCapabilities(null);
  const wrong = own
    .filter((c) => never.includes(c))
    .map((c) => `the app's own set holds ${c}`);
  for (const privileged of [false, true]) {
    const want = [
      ...new Set([
        ...agentCapabilities(privileged).filter((c) => !never.includes(c)),
        ...own,
      ]),
    ].sort();
    const got = [...appCapabilities(privileged)].sort();
    if (JSON.stringify(got) !== JSON.stringify(want))
      wrong.push(
        `owner privileged=${privileged}: ${JSON.stringify(got)} != ${JSON.stringify(want)}`,
      );
  }
  return wrong;
}

const SPEC = readFileSync(join(import.meta.dir, "Apps.tla"), "utf8");
const DEFS = parseConformanceBlock(SPEC);

const def = (name: string): TlaValue => {
  const value = DEFS.get(name);
  if (!value) throw new Error(`${name} is not in the conformance block`);
  return value;
};

// A set of tuples of strings, as rows.
const tuples = (name: string): string[][] => {
  const value = def(name);
  if (value.kind !== "set") throw new Error(`${name} is not a set`);
  return value.items.map((item) => strings(item, name));
};

const sorted = (xs: readonly string[]) => [...xs].sort();

// The office of the grid: owner O, the app owner M (a member, not an office
// owner), and V. The app's agent A is in r1; B is V's agent at Chat in r2.
// roomReach: M reaches r2. A is M's (or V's when the manager does not match)
// and live or killed.
const O = "uO";
const M = "uM";
const V = "uV";
const A = "agentA";
const B = "agentB";
const R1 = "r1";
const R2 = "r2";
const APP = "app1";

interface Row {
  stop: AgentAccess;
  pack: string;
  match: boolean;
  live: boolean;
  rr: boolean;
}

// The model's member packs, from the block (they are model choices, not code
// constants): areas per pack name, ceiling "office".
const PACKS: Record<string, MemberPack | undefined> = { none: undefined };
for (const [name, area, level] of tuples("PACK_AREAS")) {
  const pack = PACKS[name] ?? { areas: {}, agentCeiling: "office" };
  (pack.areas as Record<string, string>)[area] = level;
  PACKS[name] = pack;
}
const PACK_NAMES = Object.keys(PACKS);

function users(row: Row): Map<string, UserRecord> {
  const pack = PACKS[row.pack];
  const rec = (
    id: string,
    role: "owner" | "member",
    rooms: string[],
    p?: MemberPack,
  ) =>
    [
      id,
      {
        id,
        name: id,
        role,
        allowedRooms: rooms,
        ...(p ? { pack: p } : {}),
      } as unknown as UserRecord,
    ] as const;
  return new Map([
    rec(O, "owner", []),
    rec(M, "member", row.rr ? [R1, R2] : [R1], pack),
    rec(V, "member", [R2]),
  ]);
}

function world(row: Row): GuardDeps {
  const us = users(row);
  const aManager = row.match ? M : V;
  const agents = [
    ...(row.live
      ? [{ id: A, roomId: R1, userId: aManager, access: row.stop }]
      : []),
    { id: B, roomId: R2, userId: V, access: "chat" as AgentAccess },
  ];
  const killedA = (id: string) => !row.live && id === A;
  return buildProductionGuardDeps({
    roomUser: (uid) => us.get(uid) ?? null,
    isLobbyRoom: () => false,
    getAllAgents: () => agents,
    getRooms: () => [{ id: R1 }, { id: R2 }],
    killedAgentManagerUserId: (id) => (killedA(id) ? aManager : null),
    killedAgentLastRoomId: (id) => (killedA(id) ? R1 : null),
    cronRunVisibleTo: () => false,
    memberIsolated: () => false,
    sameMemberOsUser: () => true,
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
    killedAgentGrant: (id) => (killedA(id) ? grantAt(row.stop) : null),
    agentHeardFrom: () => false,
    memberHeardFrom: () => false,
  });
}

// The owner agent's own identity, as auth-middleware builds it: the token
// the agent manager mints at its stop, then the member's pack.
function agentIdentity(row: Row): Identity {
  const raw = mintAgentToken(A, M, grantAt(row.stop));
  const base = resolveToken(raw);
  if (!base) throw new Error("the minted agent token does not resolve");
  const us = users(row);
  return withMemberPack(base, (id) => us.get(id));
}

// The app's identity, as auth-middleware builds it: appIdentityFromToken over
// a registry with the app (owner M, made by A) and the agent resolver
// isomux-office.ts sets at boot (a live agent, its manager, its stop), then
// the member's pack.
function appIdentity(row: Row): Identity {
  const identity = appIdentityFromToken(
    "raw",
    {
      lookup: (raw: string) => (raw === "raw" ? { appName: APP } : null),
    } as unknown as Parameters<typeof appIdentityFromToken>[1],
    (name) => (name === APP ? { userId: M, createdByAgentId: A } : null),
    (id) =>
      id === A && row.live
        ? {
            agentId: A,
            userId: row.match ? M : V,
            access: row.stop,
          }
        : null,
  );
  if (!identity) throw new Error("the app token does not resolve");
  const us = users(row);
  return withMemberPack(identity, (id) => us.get(id));
}

const routes = tuples("OP_ROUTES");

function routeFor(scope: string, op: string) {
  const row = routes.find((r) => r[0] === scope && r[1] === op);
  if (!row) throw new Error(`OP_ROUTES has no ${scope} route for ${op}`);
  const route = API_ROUTES.find(
    (r) => r.method === row[2] && r.path === row[3],
  );
  if (!route) throw new Error(`no route ${row[2]} ${row[3]}`);
  return route;
}

const executorAllows = (
  scope: string,
  op: string,
  identity: Identity,
  params: Record<string, string>,
  body: unknown,
  deps: GuardDeps,
) => authorizeRoute(routeFor(scope, op), identity, params, body, deps) === null;

// tasks.create's room: the handler files the task in r1 (M always reaches it)
// only when the caller's board rooms hold it.
function taskRoomOk(identity: Identity, row: Row): boolean {
  const us = users(row);
  const placed = taskCreateRoom(
    identity,
    { roomId: R1 },
    {
      accessibleRoomIds: (id) =>
        boardRoomIdsForIdentity(id, {
          userById: (uid) => us.get(uid) ?? null,
          accessibleRoomIdsFor: (user) =>
            new Set(user.role === "owner" ? [R1, R2] : user.allowedRooms),
          cronjobFacts: () => ({ liveRoomId: null, makerUserId: M }),
        }),
      defaultCreateRoomId: () => undefined,
    },
  );
  return placed.ok;
}

// The server's answer for a caller of `scope` taking `op` in `row`.
function serverAllows(scope: "agent" | "app", op: string, row: Row): boolean {
  const identity = scope === "agent" ? agentIdentity(row) : appIdentity(row);
  const deps = world(row);
  const call = (params: Record<string, string>, body: unknown) =>
    executorAllows(scope, op, identity, params, body, deps);
  switch (op) {
    case "readLog":
      return call({ id: B }, undefined);
    case "writeTask":
      return call({}, { title: "t", roomId: R1 }) && taskRoomOk(identity, row);
    case "manageApp":
      return call({ name: APP }, undefined);
    case "privOp":
      return call({}, undefined);
    case "msgAgent":
      return scope === "agent"
        ? call({ id: B }, { text: "hi" })
        : call({}, { text: "hi", targetAgentId: B }) &&
            // handlers/apps.ts: a chosen target follows the owner agent's
            // own send.
            appTargetRefusal(identity, B, deps) === null;
    case "msgTarget":
      return call({}, { text: "hi" });
    case "ask":
      return call({}, { text: "q" });
    case "page":
      return call({}, { title: "t" });
  }
  throw new Error(`unknown op ${op}`);
}

const TF = (b: boolean) => (b ? "T" : "F");
const BOOLS = [true, false];

// The ops of the model (Apps.tla AgentOps and AppOps). OP_ROUTES must name a
// route for each.
const AGENT_OPS = ["readLog", "writeTask", "manageApp", "privOp", "msgAgent"];
const APP_OPS = [...AGENT_OPS, "msgTarget", "ask", "page"];
const opsOf = (scope: string) => (scope === "agent" ? AGENT_OPS : APP_OPS);

describe("Apps.tla conformance block", () => {
  it("copies the capability sets of an app and of an agent", () => {
    expect(sorted(stringSet(def("APP_CAPABILITIES"), "APP"))).toEqual(
      sorted(appCapabilities(null)),
    );
    expect(
      neverListMismatches(stringSet(def("APP_NEVER_INHERITED"), "NEVER")),
    ).toEqual([]);
    expect(sorted(stringSet(def("AGENT_CAPABILITIES"), "AGENT"))).toEqual(
      sorted(agentCapabilities(false)),
    );
    expect(
      sorted(stringSet(def("PRIVILEGED_AGENT_CAPABILITIES"), "PRIV")),
    ).toEqual(sorted(agentCapabilities(true)));
  });

  it("copies the access stops in order and the office grant below Standard", () => {
    expect(strings(def("AGENT_ACCESS_STOPS"), "STOPS")).toEqual([
      ...AGENT_ACCESS_STOPS,
    ]);
    const areas = tuples("AGENT_OFFICE_AREAS")
      .map(([a, l]) => `${a}=${l}`)
      .sort();
    // tokens.ts agentTokenLimits: the grant's pack at office, folder and web;
    // no area at all at chat; no limits at standard and privileged.
    for (const stop of AGENT_ACCESS_STOPS) {
      const raw = mintAgentToken(A, M, grantAt(stop));
      const limits = resolveToken(raw)?.apiTokenLimits;
      const got = limits
        ? Object.entries(limits.areas as ApiTokenAreaLevels)
            .map(([a, l]) => `${a}=${l}`)
            .sort()
        : null;
      const want =
        stop === "chat"
          ? []
          : stop === "standard" || stop === "privileged"
            ? null
            : areas;
      expect({ stop, areas: got }).toEqual({ stop, areas: want });
    }
  });

  it("names real routes with their capability and token area", () => {
    for (const scope of ["agent", "app"])
      expect({
        scope,
        ops: sorted(routes.filter((r) => r[0] === scope).map((r) => r[1])),
      }).toEqual({ scope, ops: sorted(opsOf(scope)) });
    for (const [scope, op, method, path, capability, area, level] of routes) {
      const route = API_ROUTES.find(
        (r) => r.method === method && r.path === path,
      );
      const auth = route?.auth as
        | { kind: string; requiredCapability?: string | readonly string[] }
        | undefined;
      const caps =
        auth?.kind === "capability"
          ? ([] as string[]).concat(auth.requiredCapability ?? [])
          : [];
      expect({
        scope,
        op,
        route: route ? `${route.method} ${route.path}` : null,
        capability: caps.includes(capability),
        // "always": open to every limited identity, which no row names.
        area:
          route?.tokenArea === undefined
            ? ["-", "-"]
            : route.tokenArea === "always"
              ? ["always", "always"]
              : [route.tokenArea.area, route.tokenArea.level],
      }).toEqual({
        scope,
        op,
        route: `${method} ${path}`,
        capability: true,
        area: [area, level],
      });
    }
  });

  it("AGENT_DECISIONS are the server's answers for the owner agent's own token", () => {
    const got: string[] = [];
    for (const stop of AGENT_ACCESS_STOPS)
      for (const pack of PACK_NAMES)
        for (const rr of BOOLS)
          for (const op of opsOf("agent"))
            if (
              serverAllows("agent", op, {
                stop,
                pack,
                match: true,
                live: true,
                rr,
              })
            )
              got.push([stop, pack, TF(rr), op].join(" "));
    const want = tuples("AGENT_DECISIONS").map((r) => r.join(" "));
    expect(sorted(got)).toEqual(sorted(want));
  });

  it("APP_DECISIONS are the server's answers for the app's token", () => {
    const got: string[] = [];
    for (const stop of AGENT_ACCESS_STOPS)
      for (const pack of PACK_NAMES)
        for (const match of BOOLS)
          for (const live of BOOLS)
            for (const rr of BOOLS)
              for (const op of opsOf("app"))
                if (serverAllows("app", op, { stop, pack, match, live, rr }))
                  got.push(
                    [stop, pack, TF(match), TF(live), TF(rr), op].join(" "),
                  );
    const want = tuples("APP_DECISIONS").map((r) => r.join(" "));
    expect(sorted(got)).toEqual(sorted(want));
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
