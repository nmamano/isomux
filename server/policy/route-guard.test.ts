// Row 2 of the policy core (task 00d83732): the Cedar rules for the route
// guards (rules/guard.cedar) decide stage 1 and the route's guard, since
// slice 6.
//
// The oracle is the TS path as it decided before the switch, frozen in
// server/test-support/guards-frozen.ts: stage 1 and the guard of the route's
// guard id. The grid runs every route
// of the table on a domain of identities shaped as their mint sites make them
// (identityFromSession and withMemberPack, resolveToken, the API-token
// middleware, appIdentityFromToken), and on an office (a fake GuardDeps) and
// params and bodies that hit each guard's branches. The Cedar side goes
// through guardRequest, so the loader and its GUARD_FACTS rows are under test
// with the rules.

import { afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  belowStandard,
  AGENT_ACCESS_STOPS,
} from "../../shared/agent-access.ts";
import {
  parseApiTokenLimits,
  type ApiTokenLimits,
} from "../../shared/api-token-limits.ts";
import type { UserRecord } from "../../shared/types.ts";
import { AppRegistryError } from "../app-registry.ts";
import { passesRouteStageOne } from "../identity/dispatch.ts";
import { ALLOW, FORBIDDEN, type GuardDeps } from "../identity/guards.ts";
import { type Capability, type Identity } from "../identity/index.ts";
import { withMemberPack } from "../identity/member-pack.ts";
import { runAuthorize } from "../routes/executor.ts";
import { ALL_ROUTES, type RouteAuth } from "../routes/table.ts";
import {
  FROZEN_GUARDS,
  frozenAuthorize,
  frozenStageOne,
  guardId as frozenGuardId,
} from "../test-support/guards-frozen.ts";
import {
  loadCedarPolicies,
  restoreShippedCedarPolicies,
  setCedarPoliciesForTest,
  shippedPolicyText,
  unloadCedarPoliciesForTest,
} from "./cedar.ts";
import {
  decide,
  onDecision,
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
  type Decision,
  type PolicyRequest,
} from "./core.ts";
import { takePolicyEvents } from "./policy-events.ts";
import {
  AGENT_GUARDS,
  GUARD_FACTS,
  guardAllows,
  guardRequest,
  MEMBER_GUARDS,
  type GuardId,
} from "./route-guard.ts";
import { WebhookRegistryError } from "../webhooks/registry.ts";
import {
  apiCapabilities,
  agentCapabilities,
  runCapabilities,
  appCapabilities,
} from "./capabilities.ts";
import { identityFromSession } from "../identity/session.ts";

beforeAll(() => {
  loadCedarPolicies();
}, 30_000);

let planted = false;
afterEach(() => {
  if (planted) restoreShippedCedarPolicies();
  planted = false;
});

type GuardedAuth = Exclude<RouteAuth, { kind: "public" }>;
type Params = Readonly<Record<string, string | undefined>>;

// ------------------------------------------------------------ the office

const OWNER = "u-owner";
const MEMBER = "u-member";
const USERNAMES: Readonly<Record<string, string>> = {
  owner: OWNER,
  member: MEMBER,
};

// What a guard can look up, keyed by the id it asks about. A room is live
// while it is in `rooms`; the caller reaches the rooms in `reach`. Room
// access is a free input of the rules until row 9 moves, so it does not
// depend on the caller here.
interface World {
  rooms: string[];
  reach: string[];
  agentRoom: Record<string, string>;
  spawner: Record<string, string>;
  manager: Record<string, string>;
  killedManager: Record<string, string>;
  killedRoom: Record<string, string>;
  cronVisible: string[];
  appOwner: Record<string, string>;
  webhookOwner: Record<string, string>;
  webhookMaker: Record<string, string>;
  jobCreator: Record<string, string>;
  jobMaker: Record<string, string>;
  // "<kind>:<id>"
  resourceRoom: Record<string, string>;
  memberRooms: Record<string, string[]>;
}

const EMPTY: World = {
  rooms: [],
  reach: [],
  agentRoom: {},
  spawner: {},
  manager: {},
  killedManager: {},
  killedRoom: {},
  cronVisible: [],
  appOwner: {},
  webhookOwner: {},
  webhookMaker: {},
  jobCreator: {},
  jobMaker: {},
  resourceRoom: {},
  memberRooms: {},
};

function at<T>(record: Record<string, T>, key: string): T | null {
  return Object.hasOwn(record, key) ? record[key]! : null;
}

// The lookups each call makes, and how often, while a map is given.
let recording: Map<string, number> | null = null;

function depsOf(world: World, owners: ReadonlySet<string>): GuardDeps {
  const seen = (name: string) =>
    recording?.set(name, (recording.get(name) ?? 0) + 1);
  return {
    hasRoomAccess: (_identity, roomId) => (
      seen("hasRoomAccess"),
      world.reach.includes(roomId)
    ),
    apiTokenHeardFrom: () => (seen("apiTokenHeardFrom"), false),
    // As production: an agent whose room is closed has none.
    roomIdForAgent: (id) => {
      seen("roomIdForAgent");
      const room = at(world.agentRoom, id);
      return room !== null && world.rooms.includes(room) ? room : null;
    },
    userIdForUsername: (username) => (
      seen("userIdForUsername"),
      at(USERNAMES, username)
    ),
    memberRoomIds: (userId) => (
      seen("memberRoomIds"),
      at(world.memberRooms, userId) ?? []
    ),
    cronjobCreatorUserId: (id) => (
      seen("cronjobCreatorUserId"),
      at(world.jobCreator, id)
    ),
    cronjobCreatorAgentId: (id) => (
      seen("cronjobCreatorAgentId"),
      at(world.jobMaker, id)
    ),
    agentSpawnerAgentId: (id) => (
      seen("agentSpawnerAgentId"),
      at(world.spawner, id)
    ),
    appOwnerUserId: (name) => (
      seen("appOwnerUserId"),
      at(world.appOwner, name)
    ),
    webhookOwnerUserId: (id) => (
      seen("webhookOwnerUserId"),
      at(world.webhookOwner, id)
    ),
    webhookCreatorAgentId: (id) => (
      seen("webhookCreatorAgentId"),
      at(world.webhookMaker, id)
    ),
    isOfficeOwnerUserId: (userId) => (
      seen("isOfficeOwnerUserId"),
      owners.has(userId)
    ),
    agentManagerUserId: (id) => (
      seen("agentManagerUserId"),
      at(world.manager, id)
    ),
    killedAgentManagerUserId: (id) => (
      seen("killedAgentManagerUserId"),
      at(world.killedManager, id)
    ),
    killedAgentLastRoomId: (id) => (
      seen("killedAgentLastRoomId"),
      at(world.killedRoom, id)
    ),
    roomExists: (roomId) => (seen("roomExists"), world.rooms.includes(roomId)),
    cronRunVisibleTo: (_identity, streamId) => (
      seen("cronRunVisibleTo"),
      world.cronVisible.includes(streamId)
    ),
    resourceRoomId: (kind, id) => (
      seen("resourceRoomId"),
      at(world.resourceRoom, `${kind}:${id}`)
    ),
  };
}
function depsWith(owners: ReadonlySet<string>): GuardDeps {
  return depsOf(EMPTY, owners);
}
const DEPS = depsWith(new Set([OWNER]));

// The lookups every request makes (guardRequest's base facts).
const BASE_LOOKUPS = ["isOfficeOwnerUserId", "userIdForUsername"];

// The lookups that read and parse a file in production (agent-history.json,
// office-persistence.ts): at most once each per request.
const FILE_LOOKUPS = ["killedAgentManagerUserId", "killedAgentLastRoomId"];

// ------------------------------------------------------------ identities

function limits(value: unknown): ApiTokenLimits {
  const parsed = parseApiTokenLimits(value);
  if (!parsed) throw new Error(`fixture limits rejected: ${String(value)}`);
  return parsed;
}

const BELOW = AGENT_ACCESS_STOPS.find((stop) => belowStandard(stop))!;

// The user ids an identity carries: an owner, a member, none.
const USER_IDS: readonly (string | null)[] = [OWNER, MEMBER, null];

function user(role: "owner" | "member"): Identity {
  return identityFromSession({
    userId: role === "owner" ? OWNER : MEMBER,
    role,
  });
}

function packedMember(): Identity {
  const record = {
    id: MEMBER,
    role: "member",
    allowedRooms: ["room1"],
    pack: { areas: { logs: "read" }, agentCeiling: "office" },
  } as unknown as UserRecord;
  return withMemberPack(user("member"), (id) =>
    id === MEMBER ? record : undefined,
  );
}

// As resolveToken makes them: an agent below Standard carries its pack as
// token limits (tokens.ts agentTokenLimits), rooms included.
function agent(
  userId: string | null,
  privileged: boolean,
  below: boolean,
  packRooms?: string[],
): Identity {
  return {
    scope: "agent",
    userId,
    agentId: "a1",
    role: "member",
    capabilities: agentCapabilities(privileged),
    agentAccess: below ? BELOW : privileged ? "privileged" : "standard",
    ...(below
      ? {
          apiTokenLimits: {
            areas: {},
            ...(packRooms ? { rooms: packRooms } : {}),
          },
        }
      : {}),
  } as Identity;
}

function cronRun(userId: string | null): Identity {
  return {
    scope: "cron-run",
    userId,
    cronjobId: "c1",
    runId: "r1",
    role: "member",
    capabilities: runCapabilities(),
  };
}

// As the API-token middleware makes it: the user's live role.
function api(owner: boolean, tokenLimits?: ApiTokenLimits): Identity {
  return {
    scope: "api",
    userId: owner ? OWNER : MEMBER,
    role: owner ? "owner" : "member",
    capabilities: apiCapabilities(),
    apiTokenId: "t1",
    apiTokenName: "token",
    ...(tokenLimits ? { apiTokenLimits: tokenLimits } : {}),
  };
}

// As appIdentityFromToken makes it: an owner agent (a9) only when the app has
// a user (the agent's manager must be the app's user).
function app(userId: string | null, ownerPrivileged?: boolean): Identity {
  const reach = userId !== null && ownerPrivileged !== undefined;
  return {
    scope: "app",
    userId,
    appName: "app1",
    role: "member",
    ...(reach ? { ownerAgentId: "a9" } : {}),
    capabilities: reach
      ? appCapabilities(ownerPrivileged)
      : appCapabilities(null),
  };
}

function identities(): [string, Identity][] {
  const out: [string, Identity][] = [
    ["user owner", user("owner")],
    ["user member", user("member")],
    ["user member with a pack", packedMember()],
  ];
  for (const userId of USER_IDS) {
    for (const privileged of [false, true]) {
      for (const below of [false, true])
        out.push([
          `agent ${userId} privileged=${privileged} below=${below}`,
          agent(userId, privileged, below),
        ]);
      out.push([
        `agent ${userId} privileged=${privileged} below with a room-limited pack`,
        agent(userId, privileged, true, ["room1"]),
      ]);
    }
    out.push([`cron-run ${userId}`, cronRun(userId)]);
    out.push([`app ${userId} no owner agent`, app(userId)]);
    if (userId !== null) {
      out.push([`app ${userId} owner agent`, app(userId, false)]);
      out.push([`app ${userId} privileged owner agent`, app(userId, true)]);
    }
  }
  for (const owner of [true, false]) {
    const who = owner ? "owner" : "member";
    out.push([`api ${who}`, api(owner)]);
    out.push([
      `api ${who} areas`,
      api(owner, limits({ areas: { logs: "read" } })),
    ]);
    out.push([`api ${who} rooms`, api(owner, limits({ rooms: ["room1"] }))]);
    out.push([
      `api ${who} replies only`,
      api(owner, limits({ repliesOnly: true })),
    ]);
  }
  return out;
}

// The identity with the capabilities `auth` needs added, so the resource
// guard alone answers.
// Only a member's session holds user:self (guard-facts-invalid row ii), so
// another caller gets the rest of the route's set: stage 1 is any-of.
function withRouteCaps(identity: Identity, auth: GuardedAuth): Identity {
  const required = (
    auth.kind === "capability" ? [auth.requiredCapability].flat() : []
  ).filter((c) => identity.scope === "user" || c !== "user:self");
  return {
    ...identity,
    capabilities: [
      ...new Set<Capability>([...identity.capabilities, ...required]),
    ],
  };
}

// ------------------------------------------------------------ the cases

interface Case {
  label: string;
  params: Record<string, string>;
  body: unknown;
  world: World;
}
// A step of a case: the case with one more choice, or null for a choice that
// makes no sense with the earlier ones.
type Step = (c: Case) => Case | null;
type Group = readonly Step[];

function put(
  c: Case,
  label: string,
  add: {
    params?: Record<string, string>;
    body?: { value: unknown };
    world?: Partial<World>;
  } = {},
): Case {
  const world = { ...c.world } as Record<string, unknown>;
  for (const [key, value] of Object.entries(add.world ?? {})) {
    const old = world[key];
    world[key] = Array.isArray(value)
      ? [...(old as unknown[]), ...value]
      : { ...(old as object), ...value };
  }
  return {
    label: `${c.label} ${label}`,
    params: { ...c.params, ...add.params },
    body: add.body ? add.body.value : c.body,
    world: world as unknown as World,
  };
}

// params.id, set by an earlier group.
const idOf = (c: Case): string | null =>
  Object.hasOwn(c.params, "id") && c.params.id !== "" ? c.params.id! : null;

const ROOM_STATES: readonly [string, Partial<World>, string][] = [
  ["in a reached room", { rooms: ["rA"], reach: ["rA"] }, "rA"],
  ["in an unreached room", { rooms: ["rA"] }, "rA"],
  ["in a closed room", { reach: ["rX"] }, "rX"],
];

// :id is an agent: absent, blank, the caller agent (a1) or another (a2),
// unknown or live in a room of each state.
const AGENT: Group = [
  (c) => put(c, "no id"),
  (c) => put(c, "blank id", { params: { id: "" } }),
  ...["a1", "a2"].flatMap((id): Step[] => [
    (c) => put(c, `${id} unknown`, { params: { id } }),
    ...ROOM_STATES.map(
      ([state, world, room]): Step =>
        (c) =>
          put(c, `${id} ${state}`, {
            params: { id },
            world: { ...world, agentRoom: { [id]: room } },
          }),
    ),
  ]),
];

// :id without rooms.
const ID: Group = [
  (c) => put(c, "no id"),
  (c) => put(c, "blank id", { params: { id: "" } }),
  (c) => put(c, "a1", { params: { id: "a1" } }),
  (c) => put(c, "a2", { params: { id: "a2" } }),
];

// A lookup on :id answering each of `values` (null: none).
function onId(
  name: string,
  values: readonly (string | null)[],
  key: keyof World,
): Group {
  return values.map((value): Step => (c) => {
    if (value === null) return put(c, `no ${name}`);
    const id = idOf(c);
    return id === null
      ? null
      : put(c, `${name} ${value}`, { world: { [key]: { [id]: value } } });
  });
}

const USERS: readonly (string | null)[] = [null, OWNER, MEMBER];

// :id is a killed agent: its manager and last room. A live agent (any
// agentRoom) has neither, as in production (office-persistence.ts).
const KILLED: Group = [
  (c) => put(c, "not killed"),
  ...USERS.flatMap((manager) =>
    [["no last room", {} as Partial<World>, null] as const, ...ROOM_STATES].map(
      ([state, world, room]): Step =>
        (c) => {
          const id = idOf(c);
          if (id === null || Object.hasOwn(c.world.agentRoom, id)) return null;
          if (manager === null && room === null) return null;
          return put(c, `killed, manager ${manager}, last room ${state}`, {
            world: {
              ...world,
              ...(manager === null ? {} : { killedManager: { [id]: manager } }),
              ...(room === null ? {} : { killedRoom: { [id]: room } }),
            },
          });
        },
    ),
  ),
];

const CRON_VISIBLE: Group = [
  (c) => put(c, "no run stream"),
  (c) => {
    const id = idOf(c);
    return id === null
      ? null
      : put(c, "a visible run stream", { world: { cronVisible: [id] } });
  },
];

// The caller run's own job (c1): its creator.
const RUN_JOB: Group = USERS.map(
  (creator): Step =>
    (c) =>
      creator === null
        ? put(c, "no run job creator")
        : put(c, `run job creator ${creator}`, {
            world: { jobCreator: { c1: creator } },
          }),
);

const RESOURCE_ROOMS: readonly [string, Partial<World> | null][] = [
  ["no room", null],
  ["a reached room", { reach: ["rR"] }],
  ["an unreached room", {}],
];

// An app, webhook or cronjob named by `param`: absent, blank, or `id` with
// each owner, maker and room.
function resource(
  kind: "app" | "webhook" | "cronjob",
  param: string,
  id: string,
  owner: keyof World,
  maker: { key: keyof World; values: readonly (string | null)[] } | null,
): Group {
  const steps: Step[] = [
    (c) => put(c, `no ${param}`),
    (c) => put(c, `blank ${param}`, { params: { [param]: "" } }),
  ];
  for (const ownerId of USERS)
    for (const makerId of maker?.values ?? [null])
      for (const [state, room] of RESOURCE_ROOMS)
        steps.push((c) =>
          put(c, `${kind} ${id} owner ${ownerId} maker ${makerId} ${state}`, {
            params: { [param]: id },
            world: {
              ...(ownerId === null ? {} : { [owner]: { [id]: ownerId } }),
              ...(maker && makerId !== null
                ? { [maker.key]: { [id]: makerId } }
                : {}),
              ...(room === null
                ? {}
                : { ...room, resourceRoom: { [`${kind}:${id}`]: "rR" } }),
            },
          }),
        );
  return steps;
}

const APP = resource("app", "name", "app1", "appOwner", null);
const WEBHOOK = resource("webhook", "id", "h1", "webhookOwner", {
  key: "webhookMaker",
  values: [null, "a1", "a3"],
});
// a9 is the apps' owner agent.
const CRONJOB = resource("cronjob", "id", "c1", "jobCreator", {
  key: "jobMaker",
  values: [null, "a1", "a9", "a3"],
});

const USERNAME: Group = [
  (c) => put(c, "no username"),
  ...["", "owner", "member", "ghost"].map(
    (username): Step =>
      (c) =>
        put(c, `username "${username}"`, { params: { username } }),
  ),
];

// :username and the live rooms that member reaches.
const MEMBER_ROOMS: Group = [
  (c) => put(c, "no username"),
  (c) => put(c, "username ghost", { params: { username: "ghost" } }),
  ...["owner", "member"].flatMap((username) =>
    (
      [
        ["no rooms", [], []],
        ["a reached room", ["rM"], ["rM"]],
        ["an unreached room", ["rM"], []],
        ["an unreached and a reached room", ["rM", "rN"], ["rN"]],
      ] as const
    ).map(
      ([state, rooms, reach]): Step =>
        (c) =>
          put(c, `username ${username} with ${state}`, {
            params: { username },
            world: {
              reach: [...reach],
              memberRooms: { [USERNAMES[username]!]: [...rooms] },
            },
          }),
    ),
  ),
];

const PARAM_ROOM: Group = [
  (c) => put(c, "no roomId"),
  (c) => put(c, "blank roomId", { params: { roomId: "" } }),
  (c) =>
    put(c, "a reached roomId", {
      params: { roomId: "rP" },
      world: { reach: ["rP"] },
    }),
  (c) => put(c, "an unreached roomId", { params: { roomId: "rP" } }),
];

// Bodies that are no object: each reads as no field.
const NOT_OBJECTS: readonly [string, unknown][] = [
  ["no body", undefined],
  ["a null body", null],
  ["an array body", []],
  ["a string body", "x"],
  ["an empty body", {}],
];

function bodyField(
  field: string,
  values: readonly [string, unknown, Partial<World>?][],
): Group {
  return [
    ...NOT_OBJECTS.map(
      ([label, value]): Step =>
        (c) =>
          put(c, label, { body: { value } }),
    ),
    ...values.map(
      ([label, value, world]): Step =>
        (c) =>
          put(c, `body ${field} ${label}`, {
            body: { value: { [field]: value } },
            world: world ?? {},
          }),
    ),
  ];
}

function bodyRoom(field: string): Group {
  return bodyField(field, [
    ['""', ""],
    ["a number", 5],
    ["a reached room", "rB", { reach: ["rB"] }],
    ["an unreached room", "rB"],
  ]);
}

const SENDER = bodyField("senderAgentId", [
  ["a1", "a1"],
  ["a2", "a2"],
  ['""', ""],
  ["a number", 5],
  ["null", null],
]);

const ROLE: Group = [
  ...bodyField("role", [
    ["member", "member"],
    ["owner", "owner"],
    ['""', ""],
    ["a number", 5],
    ["a list", ["member"]],
  ]),
  (c) => put(c, 'the string body "member"', { body: { value: "member" } }),
];

// The lookups and body fields each guard that reads more than the caller, a
// user lookup or a param depends on (guards-frozen.ts), as groups of choices;
// the grid takes their product. Written from the TS guards, not from
// GUARD_FACTS.
const DOMAINS: Readonly<Record<string, readonly Group[]>> = {
  agentAbort: [AGENT],
  "agentParam(id)": [AGENT],
  "and(agentDirectoryReader,requiresRoomAccess(paramAgentId:id))": [AGENT],
  "and(agentParam(id),agentKill)": [
    AGENT,
    onId("spawner", [null, "a1", "a3"], "spawner"),
  ],
  "and(agentParam(id),requiresRoomAccess(bodyRoomId:targetRoomId))": [
    AGENT,
    bodyRoom("targetRoomId"),
  ],
  "and(authenticated,agentFilesRead)": [AGENT, KILLED, CRON_VISIBLE],
  "and(authenticated,agentFilesUpload)": [AGENT],
  "and(notApp,agentParam(id))": [AGENT],
  "and(notApp,conversationReset)": [AGENT],
  "and(notApp,cronjobOwnerOrOfficeOwner(id))": [CRONJOB],
  "and(or(userScope,webhookMakerAgent(id)),webhookOwnerOrOfficeOwner(id))": [
    WEBHOOK,
  ],
  "and(userScope,or(officeOwner,agentManagerMatch(id)))": [
    ID,
    onId("manager", USERS, "manager"),
  ],
  "and(userScope,webhookOwnerOrOfficeOwner(id))": [WEBHOOK],
  "appOwnerOrOfficeOwner(name)": [APP],
  conversationReset: [AGENT],
  "cronjobOwnerOrOfficeOwner(id)": [CRONJOB],
  liveAgentReadAccess: [AGENT],
  logSearchAccess: [AGENT, KILLED],
  "memberSessionsReader(username)": [USERNAME],
  "memberSharesRoom(username)": [MEMBER_ROOMS],
  messageSend: [AGENT, RUN_JOB, SENDER],
  "or(officeOwner,ownerProxyMemberCreate)": [ROLE],
  queueCancelAccess: [AGENT],
  "requiresRoomAccess(bodyRoomId:roomId)": [bodyRoom("roomId")],
  "requiresRoomAccess(paramRoomId:roomId)": [PARAM_ROOM],
  scheduledMessagesOwner: [AGENT],
  "webhookOwnerOrOfficeOwner(id)": [WEBHOOK],
};

function product(groups: readonly Group[]): Case[] {
  let cases: Case[] = [
    { label: "", params: {}, body: undefined, world: EMPTY },
  ];
  for (const group of groups)
    cases = cases.flatMap((c) =>
      group.map((step) => step(c)).filter((n): n is Case => n !== null),
    );
  return cases;
}

// The other guards read at most :username, :id and :runId.
const PARAMS: readonly Params[] = [
  {},
  { username: "owner" },
  { username: "member" },
  { username: "ghost" },
  { id: "a1" },
  { id: "a2" },
  { id: "c1", runId: "r1" },
  { id: "c1", runId: "r2" },
  { id: "c2", runId: "r1" },
  { id: "", runId: "" },
];

function casesOf(id: string): Case[] {
  const groups = DOMAINS[id];
  if (groups) return product(groups);
  return PARAMS.map((p) => ({
    label: JSON.stringify(p),
    params: p as Record<string, string>,
    body: undefined,
    world: EMPTY,
  }));
}

// ------------------------------------------------------------ the routes

const GUARDED: { opId: string; auth: GuardedAuth; id: GuardId }[] =
  ALL_ROUTES.flatMap((route) =>
    route.auth.kind === "public"
      ? []
      : [{ opId: route.opId, auth: route.auth, id: route.auth.guard }],
  );

function stage1Key(auth: GuardedAuth): string {
  return auth.kind === "capability"
    ? [auth.requiredCapability].flat().sort().join("|")
    : "authenticated";
}

// One route per (guard id, stage 1): routes with the same pair have the same
// facts for every request.
function routesOf(id: string): { opId: string; auth: GuardedAuth }[] {
  const seen = new Map<string, { opId: string; auth: GuardedAuth }>();
  for (const route of GUARDED)
    if (route.id === id && !seen.has(stage1Key(route.auth)))
      seen.set(stage1Key(route.auth), route);
  return [...seen.values()];
}

// A deny with a failure code is a wrong answer even where TS refuses.
class Diffs {
  private lines: string[] = [];
  count = 0;
  check(label: string, got: Decision, want: boolean, permit?: string) {
    this.count += 1;
    const wrongDeny = !got.allow && got.code !== "forbidden";
    const wrongPermit =
      got.allow && permit !== undefined && !got.rules.includes(permit);
    if (got.allow !== want || wrongDeny || wrongPermit)
      this.lines.push(`want ${want} got ${JSON.stringify(got)}: ${label}`);
  }
  done(minCases: number): void {
    expect(this.count).toBeGreaterThanOrEqual(minCases);
    expect(this.lines.slice(0, 20)).toEqual([]);
    const events = takePolicyEvents();
    expect(events.slice(0, 10)).toEqual([]);
  }
}

// Runs fn, adds the lookups it made to `into`, and returns its answer and
// how often it made each lookup.
function recorded<T>(
  into: Set<string>,
  fn: () => T,
): { value: T; counts: Map<string, number> } {
  const counts = new Map<string, number>();
  recording = counts;
  try {
    return { value: fn(), counts };
  } finally {
    recording = null;
    for (const name of counts.keys()) into.add(name);
  }
}

// ------------------------------------------------------------ the table

describe("guard ids", () => {
  test("no GUARD_FACTS row is unused, every guard with a domain here is a route's, and each frozen guard carries the id it is filed under", () => {
    const used = new Set<string>(GUARDED.map((r) => r.id));
    expect(Object.keys(GUARD_FACTS).filter((id) => !used.has(id))).toEqual([]);
    expect(Object.keys(DOMAINS).filter((id) => !used.has(id))).toEqual([]);
    // The oracle's guard of an id is the expression that id names (the
    // frozen combinators compose the ids of their parts).
    const misfiled = Object.entries(FROZEN_GUARDS)
      .filter(([id, guard]) => frozenGuardId(guard) !== id)
      .map(([id, guard]) => `${id} -> ${frozenGuardId(guard)}`);
    expect(misfiled).toEqual([]);
    expect(Object.keys(FROZEN_GUARDS).sort()).toEqual(
      Object.keys(GUARD_FACTS).sort(),
    );
  });
});

// ------------------------------------------------------------ the grid

describe("route.guard: Cedar gives the frozen TS answer on every route", () => {
  const ids = identities();
  test.each(Object.keys(GUARD_FACTS).map((id) => [id]))(
    "%s",
    (id) => {
      const routes = routesOf(id);
      expect(routes.length).toBeGreaterThan(0);
      const cases = casesOf(id);
      const diffs = new Diffs();
      const tsLookups = new Set<string>();
      const loaderLookups = new Set<string>();
      const repeated: string[] = [];
      let allowed = 0;
      let denied = 0;
      routes.forEach((route, index) => {
        // Every case on the guard's first route; stage 1 reads no fact, so
        // the other routes of the guard take a seventh of them.
        const some = index === 0 ? cases : cases.filter((_c, i) => i % 7 === 0);
        for (const c of some) {
          const deps = depsOf(c.world, new Set([OWNER]));
          for (const [who, identity] of ids) {
            const ts = recorded(tsLookups, () =>
              frozenAuthorize(route.auth, {
                identity,
                params: c.params,
                body: c.body,
                deps,
              }),
            ).value.ok;
            if (ts) allowed += 1;
            else denied += 1;
            const { value: req, counts } = recorded(loaderLookups, () =>
              guardRequest(route.auth, identity, c.params, c.body, deps),
            );
            for (const name of FILE_LOOKUPS)
              if ((counts.get(name) ?? 0) > 1)
                repeated.push(`${name} ${route.opId} ${who}${c.label}`);
            diffs.check(
              `${route.opId} ${who}${c.label}`,
              decide(req),
              ts,
              `guard:${id}`,
            );
          }
        }
      });
      // Enabling condition: the grid reaches both answers of the guard.
      expect(allowed).toBeGreaterThan(0);
      expect(denied).toBeGreaterThan(0);
      diffs.done(ids.length * cases.length);
      // C1: the loader makes no lookup the TS guard never makes.
      const extra = [...loaderLookups].filter(
        (name) => !BASE_LOOKUPS.includes(name) && !tsLookups.has(name),
      );
      expect(extra).toEqual([]);
      // C1: a lookup that reads a file is made at most once per request.
      expect(repeated.slice(0, 5)).toEqual([]);
    },
    60_000,
  );

  test("a guard that needs a user id never matches a caller with none through two empty ids", () => {
    // Callers with no user id, given the route's capabilities so the guard
    // rule alone answers, in an office where every room is reached and
    // every owner, maker and manager lookup finds nobody: both ids are
    // empty.
    const world: World = {
      ...EMPTY,
      rooms: ["rA"],
      reach: ["rA"],
      agentRoom: { a3: "rA" },
      killedRoom: { a2: "rA" },
      resourceRoom: {
        "app:app1": "rA",
        "webhook:h1": "rA",
        "cronjob:c1": "rA",
      },
    };
    const deps = depsOf(world, new Set([OWNER]));
    const ghost = { username: "ghost" };
    const cases: [GuardId, Identity[], Record<string, string>[]][] = [
      [
        "integrationSelfOrOwner",
        [agent(null, true, false), cronRun(null), app(null)],
        [ghost, {}],
      ],
      [
        "selfUserOrApi",
        [agent(null, true, false), cronRun(null), app(null)],
        [ghost, {}],
      ],
      [
        "selfOrEnvOwner",
        [agent(null, true, false), cronRun(null), app(null)],
        [ghost, {}],
      ],
      [
        "selfOrOwner",
        [agent(null, true, false), cronRun(null), app(null)],
        [ghost, {}],
      ],
      [
        "or(selfOrOwner,proxyMemberPrompt)",
        [agent(null, true, false), cronRun(null), app(null)],
        [ghost, {}],
      ],
      [
        "or(selfOrOwner,proxyMemberRename)",
        [agent(null, true, false), cronRun(null), app(null)],
        [ghost, {}],
      ],
      [
        "memberSessionsReader(username)",
        [agent(null, true, false)],
        [ghost, {}],
      ],
      ["memberSharesRoom(username)", [agent(null, true, false)], [ghost, {}]],
      [
        "appOwnerOrOfficeOwner(name)",
        [agent(null, true, false), agent(null, false, false)],
        [{ name: "app1" }],
      ],
      [
        "webhookOwnerOrOfficeOwner(id)",
        [agent(null, true, false), agent(null, false, false)],
        [{ id: "h1" }],
      ],
      [
        "and(or(userScope,webhookMakerAgent(id)),webhookOwnerOrOfficeOwner(id))",
        [agent(null, true, false)],
        [{ id: "h1" }],
      ],
      [
        "cronjobOwnerOrOfficeOwner(id)",
        [agent(null, true, false), agent(null, false, false)],
        [{ id: "c1" }],
      ],
      [
        "and(notApp,cronjobOwnerOrOfficeOwner(id))",
        [agent(null, true, false), agent(null, false, false)],
        [{ id: "c1" }],
      ],
      [
        "logSearchAccess",
        [agent(null, true, false), agent(null, false, false)],
        [{ id: "a2" }],
      ],
      ["messageSend", [cronRun(null)], [{ id: "a3" }]],
    ];
    const diffs = new Diffs();
    for (const [id, callers, paramsList] of cases)
      for (const route of routesOf(id))
        for (const caller of callers)
          for (const p of paramsList) {
            const boosted = withRouteCaps(caller, route.auth);
            // Enabling condition: the TS guard refuses this caller.
            expect([
              id,
              FROZEN_GUARDS[route.auth.guard]({
                identity: boosted,
                params: p,
                deps,
              }),
            ]).toEqual([id, FORBIDDEN]);
            const req = guardRequest(route.auth, boosted, p, undefined, deps);
            expect((req.principal as { userId: string }).userId).toBe("");
            diffs.check(
              `${route.opId} ${caller.scope} ${JSON.stringify(p)}`,
              decide(req),
              false,
            );
          }
    diffs.done(60);
  });

  test("route.guard holds stage 1: the same request without the route's capability is refused", () => {
    const auth = routeWith("officeOwner", "capability");
    const req = guardRequest(auth, user("owner"), {}, undefined, DEPS);
    // Enabling condition: the owner passes the whole route.
    expect(decide(req).allow).toBe(true);
    const caps = (req.principal as { caps: string[] }).caps;
    const required = (req.resource as { required: string[] }).required;
    expect(required.length).toBeGreaterThan(0);
    const without = {
      ...req,
      principal: {
        ...req.principal,
        caps: caps.filter((cap) => !required.includes(cap)),
      },
    } as PolicyRequest;
    expect(decide(without)).toMatchObject({ allow: false, code: "forbidden" });
  });

  test("passesRouteStageOne, which the OpenCode broker asks with no request, is the frozen stage 1 on every route", () => {
    const wrong: string[] = [];
    let passed = 0;
    let refused = 0;
    for (const route of GUARDED)
      for (const [who, identity] of identities())
        for (const caller of [identity, withRouteCaps(identity, route.auth)]) {
          const want = frozenStageOne(route.auth, caller);
          if (want) passed += 1;
          else refused += 1;
          if (passesRouteStageOne(route.auth, caller) !== want)
            wrong.push(`${route.opId} ${who}`);
        }
    // Enabling condition: both answers occur.
    expect(passed).toBeGreaterThan(0);
    expect(refused).toBeGreaterThan(0);
    expect(wrong.slice(0, 10)).toEqual([]);
  });
});

// ------------------------------------------------------------ facts-invalid

describe("facts-invalid: guard facts no identity or office has", () => {
  const route = routesOf("officeOwner")[0]!;
  // A valid request, then one fact made wrong.
  const base = (identity: Identity): PolicyRequest =>
    guardRequest(route.auth, identity, {}, undefined, DEPS);
  type Facts = Record<string, unknown>;
  const cases: [
    string,
    () => Identity,
    (p: Facts, r: Facts, ctx: Facts) => void,
  ][] = [
    [
      "a scope no identity has",
      () => user("owner"),
      (p) => (p.scope = "robot"),
    ],
    ["a role no user has", () => user("owner"), (p) => (p.role = "admin")],
    [
      "an agent with the owner role",
      () => agent(OWNER, false, false),
      (p) => (p.role = "owner"),
    ],
    [
      "an agent that does not act for an agent",
      () => agent(OWNER, false, false),
      (p) => (p.actsForAgent = false),
    ],
    [
      "a user that acts for an agent",
      () => user("owner"),
      (p) => (p.actsForAgent = true),
    ],
    [
      "a room limit without token limits",
      () => api(true),
      (p) => (p.roomLimited = true),
    ],
    [
      "a room-limited user",
      () => user("owner"),
      (p) => ((p.roomLimited = true), (p.hasTokenLimits = true)),
    ],
    [
      "an agent with no agent id",
      () => agent(OWNER, false, false),
      (p) => (p.agentId = ""),
    ],
    ["a user with an agent id", () => user("owner"), (p) => (p.agentId = "a1")],
    [
      "an api token with a run",
      () => api(true),
      (p) => ((p.cronjobId = "c1"), (p.runId = "r1")),
    ],
    [
      "a user with a token id",
      () => user("owner"),
      (p) => (p.apiTokenId = "t1"),
    ],
    [
      "an agent with an app name",
      () => agent(OWNER, false, false),
      (p) => (p.appName = "app1"),
    ],
    [
      "a stage 1 no route has",
      () => user("owner"),
      (_p, r) => (r.stage1 = "public"),
    ],
    [
      "a reach agent for a caller that acts for none",
      () => user("owner"),
      (p) => (p.reachAgentId = "a1"),
    ],
    [
      "an app acting for an agent with no reach agent",
      () => app(MEMBER, false),
      (p) => (p.reachAgentId = ""),
    ],
    [
      "an agent whose reach agent is another agent",
      () => agent(OWNER, false, false),
      (p) => (p.reachAgentId = "a2"),
    ],
    [
      "a live agent with a killed agent's last room",
      () => user("owner"),
      (_p, _r, ctx) => ((ctx.agentLive = true), (ctx.killedRoomKnown = true)),
    ],
    [
      "a live agent with a killed agent's manager",
      () => user("owner"),
      (_p, _r, ctx) => (
        (ctx.agentLive = true),
        (ctx.killedManagerUserId = MEMBER)
      ),
    ],
    [
      "a killed agent's last room that exists but is not known",
      () => user("owner"),
      (_p, _r, ctx) => (ctx.killedRoomExists = true),
    ],
    [
      "a body sender value with no body sender",
      () => user("owner"),
      (_p, _r, ctx) => (ctx.bodySenderAgentId = "a1"),
    ],
    // Slice 10: what the member routes rely on (properties/guard-member.cedar).
    // A member, not an owner: an owner's ownerUser answer would trip row (iii).
    ["a user with no user id", () => user("member"), (p) => (p.userId = "")],
    [
      "user:self held by a caller that is not a user",
      () => agent(OWNER, true, false),
      (p) => (p.caps = [...(p.caps as string[]), "user:self"]),
    ],
    [
      "an owner answer for a caller with no user id",
      () => api(true),
      (p, _r, ctx) => ((p.userId = ""), (ctx.ownerUser = true)),
    ],
  ];
  test.each(cases)(
    "%s: a deny with policy_facts_invalid, recorded as its own kind",
    (_name, make, spoil) => {
      const req = base(make());
      // Enabling condition: the request before the spoil is valid.
      const before = decide(req);
      expect(before.allow || before.code !== POLICY_FACTS_INVALID).toBe(true);
      const principal = { ...(req.principal as unknown as Facts) };
      const resource = { ...(req.resource as unknown as Facts) };
      const context = { ...(req.context as unknown as Facts) };
      spoil(principal, resource, context);
      const spy = spyOn(console, "error").mockImplementation(() => {});
      let d: Decision;
      try {
        d = decide({
          ...req,
          principal,
          resource,
          context,
        } as unknown as PolicyRequest);
      } finally {
        spy.mockRestore();
      }
      expect(d).toMatchObject({ allow: false, code: POLICY_FACTS_INVALID });
      expect(takePolicyEvents().map((e) => [String(e.kind), e.action])).toEqual(
        [["facts-invalid", "route.guard"]],
      );
    },
  );
});

// ------------------------------------------------------------ member routes

// Slice 10 (task 00d83732): a route with `member: true` acts for the caller's
// member, and the executor refuses it a caller with no user id as a bug (a
// 500). The route table ties each such route to a guard that admits only a
// caller with a user id: MEMBER_GUARDS, proved by properties/guard-member.cedar,
// or a stage 1 that needs exactly user:self (only a member's session holds
// it).
describe("member routes: the guard admits only a caller with a user id", () => {
  const isUserSelfOnly = (auth: RouteAuth) =>
    auth.kind === "capability" &&
    [auth.requiredCapability].flat().join() === "user:self";
  const memberGuards: readonly string[] = MEMBER_GUARDS;

  // MUTANT: mark a route member whose guard is operationalAuthenticated, or
  // whose stage 1 also admits another capability (dies on the list).
  test("every member route names a member guard or needs exactly user:self", () => {
    const members = ALL_ROUTES.filter(
      (r) => r.auth.kind !== "public" && r.auth.member === true,
    );
    const wrong = members
      .filter(
        (r) =>
          r.auth.kind === "public" ||
          !(memberGuards.includes(r.auth.guard) || isUserSelfOnly(r.auth)),
      )
      .map((r) => r.opId);
    expect(wrong).toEqual([]);
    // The enabling routes: both arms are used.
    expect(
      members.some(
        (r) => r.auth.kind !== "public" && memberGuards.includes(r.auth.guard),
      ),
    ).toBe(true);
    expect(
      members.some(
        (r) =>
          r.auth.kind !== "public" &&
          !memberGuards.includes(r.auth.guard) &&
          isUserSelfOnly(r.auth),
      ),
    ).toBe(true);
  });

  // The property names the guards it proves: its list must be MEMBER_GUARDS,
  // or the table test above trusts a guard nothing proved. MUTANT: add a
  // guard to MEMBER_GUARDS only (dies on the comparison).
  test("the property's guard list is MEMBER_GUARDS", () => {
    const text = readFileSync(
      join(import.meta.dir, "properties", "guard-member.cedar"),
      "utf8",
    );
    const list = /!\[([^\]]*)\]\.contains\(resource\.guard\)/.exec(text);
    expect(list).not.toBeNull();
    const named = [...list![1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(named.sort()).toEqual([...MEMBER_GUARDS].sort());
  });

  // memberDms.* and backends.listModels moved from operationalAuthenticated
  // to and(operationalAuthenticated,hasOwningUser): a caller with no user id
  // passes stage 1 and the old guard, and is now refused by the route's
  // guard. MUTANT: one of them back on operationalAuthenticated.
  test("a privileged agent with no manager passes stage 1 and the old guard, and the new guard refuses it", () => {
    const moved = ALL_ROUTES.filter(
      (r) =>
        r.opId.startsWith("memberDms.") || r.opId === "backends.listModels",
    );
    expect(moved.some((r) => r.opId === "backends.listModels")).toBe(true);
    expect(
      moved.filter((r) => r.opId.startsWith("memberDms.")).length,
    ).toBeGreaterThan(1);
    const orphan = agent(null, true, false);
    const managed = agent(MEMBER, true, false);
    const answers = moved.map((r) => {
      const params = { username: MEMBER, id: "m1", agentType: "claude" };
      return {
        opId: r.opId,
        stage1: passesRouteStageOne(r.auth, orphan),
        oldGuard: guardAllows(
          "operationalAuthenticated",
          orphan,
          params,
          undefined,
          DEPS,
        ),
        orphan: runAuthorize(r.auth, orphan, params, undefined, DEPS).ok,
        managed: runAuthorize(r.auth, managed, params, undefined, DEPS).ok,
      };
    });
    expect(answers).toEqual(
      moved.map((r) => ({
        opId: r.opId,
        stage1: true,
        oldGuard: true,
        orphan: false,
        managed: true,
      })),
    );
  });
});

// ------------------------------------------------------------ agent routes

// Slice 11 (task 00d83732): a route with `agent: true` acts for the calling
// agent itself, and the executor refuses it a caller that is not an agent
// with an id as a bug (a 500). The route table ties each such route to a
// guard of AGENT_GUARDS, proved by properties/guard-agent.cedar.
describe("agent routes: the guard admits only an agent with an agent id", () => {
  const agentGuards: readonly string[] = AGENT_GUARDS;

  // MUTANT: mark an agent route whose guard is operationalAuthenticated
  // (dies on the list).
  test("every agent route names an agent guard", () => {
    const agents = ALL_ROUTES.filter(
      (r) => r.auth.kind !== "public" && r.auth.agent === true,
    );
    // Enabling condition: the table has agent routes.
    expect(agents.length).toBeGreaterThan(0);
    const wrong = agents
      .filter(
        (r) => r.auth.kind === "public" || !agentGuards.includes(r.auth.guard),
      )
      .map((r) => r.opId);
    expect(wrong).toEqual([]);
  });

  // MUTANT: add a guard to AGENT_GUARDS only (dies on the comparison).
  test("the property's guard list is AGENT_GUARDS", () => {
    const text = readFileSync(
      join(import.meta.dir, "properties", "guard-agent.cedar"),
      "utf8",
    );
    const list = /!\[([^\]]*)\]\.contains\(resource\.guard\)/.exec(text);
    expect(list).not.toBeNull();
    const named = [...list![1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(named.sort()).toEqual([...AGENT_GUARDS].sort());
  });

  // pager.raise moved from and(notApp,operationalAuthenticated) to
  // agentTokenSender, and the view routes that need view:manage from
  // authenticated to userScope: only the agent set (and an app, which
  // the old guard refused) hold pager:raise, and only the user set holds
  // view:manage. MUTANT: a moved route on a guard that admits more or fewer
  // callers (dies on the comparison, naming the caller).
  test("the moved routes answer every caller as their old guard did", () => {
    const OLD: Record<string, GuardId> = {
      "pager.raise": "and(notApp,operationalAuthenticated)",
      "view.setOrder": "authenticated",
      "view.setShown": "authenticated",
      "view.setNotifRooms": "authenticated",
      "view.setTucked": "authenticated",
      "view.setPinned": "authenticated",
      "view.setPushRooms": "authenticated",
      "view.listRooms": "authenticated",
    };
    const moved = ALL_ROUTES.filter((r) => r.opId in OLD);
    expect(moved.map((r) => r.opId).sort()).toEqual(Object.keys(OLD).sort());
    let allowed = 0;
    let denied = 0;
    const diffs: string[] = [];
    for (const r of moved) {
      if (r.auth.kind === "public") throw new Error(`${r.opId} is public`);
      // Enabling condition: the route really moved.
      expect([r.opId, r.auth.guard === OLD[r.opId]]).toEqual([r.opId, false]);
      const old: RouteAuth = { ...r.auth, guard: OLD[r.opId]! };
      for (const [who, identity] of identities()) {
        const now = runAuthorize(r.auth, identity, {}, undefined, DEPS);
        const was = runAuthorize(old, identity, {}, undefined, DEPS);
        if (now.ok) allowed++;
        else denied++;
        if (JSON.stringify(now) !== JSON.stringify(was))
          diffs.push(
            `${r.opId} ${who}: ${JSON.stringify(was)} -> ${JSON.stringify(now)}`,
          );
      }
    }
    // Enabling condition: the grid reaches both answers.
    expect(allowed).toBeGreaterThan(0);
    expect(denied).toBeGreaterThan(0);
    expect(diffs).toEqual([]);
  });
});

// ------------------------------------------------------------ runAuthorize

// A fresh user id per case, so no line logged once for another case hides
// this one's.
let fresh = 0;
function freshOwner(world: World = EMPTY): {
  identity: Identity;
  deps: GuardDeps;
} {
  const userId = `u-owner-${++fresh}-${Date.now()}`;
  return {
    identity: identityFromSession({ userId, role: "owner" }),
    deps: depsOf(world, new Set([userId])),
  };
}
function routeWith(id: GuardId, kind?: "capability"): GuardedAuth {
  const route = GUARDED.find(
    (r) => r.id === id && (kind === undefined || r.auth.kind === kind),
  );
  if (!route) throw new Error(`no route with guard ${id}`);
  return route.auth;
}
function decisions(fn: () => void): PolicyRequest[] {
  const seen: PolicyRequest[] = [];
  const off = onDecision((req) => seen.push(req));
  try {
    fn();
  } finally {
    off();
  }
  return seen;
}
function errorCalls(fn: () => void): number {
  const spy = spyOn(console, "error").mockImplementation(() => {});
  let calls = 0;
  try {
    fn();
  } finally {
    calls = spy.mock.calls.length;
    spy.mockRestore();
  }
  return calls;
}

// a2 lives in a room the caller reaches.
const A2_REACHED: World = {
  ...EMPTY,
  rooms: ["rA"],
  reach: ["rA"],
  agentRoom: { a2: "rA" },
};

// Plants `extra` beside the shipped rules for this test.
function plant(extra: string): void {
  planted = true;
  setCedarPoliciesForTest(`${shippedPolicyText()}\n${extra}\n`);
}

describe("runAuthorize: Cedar decides stage 1 and the route's guard", () => {
  test("every guarded route makes one route.guard decision on its guard with the guard's facts loaded; a public route makes none and is allowed", () => {
    const { identity, deps } = freshOwner(A2_REACHED);
    const officeOwner = decisions(() =>
      expect(
        runAuthorize(routeWith("officeOwner"), identity, {}, undefined, deps),
      ).toEqual(ALLOW),
    );
    expect(officeOwner.map((r) => r.action)).toEqual(["route.guard"]);
    expect((officeOwner[0]!.resource as { guard: string }).guard).toBe(
      "officeOwner",
    );
    const send = decisions(() =>
      expect(
        runAuthorize(
          routeWith("messageSend"),
          identity,
          { id: "a2" },
          undefined,
          deps,
        ),
      ).toEqual(ALLOW),
    );
    expect(send.map((r) => r.action)).toEqual(["route.guard"]);
    expect(send[0]!.resource).toMatchObject({ guard: "messageSend" });
    expect(send[0]!.context).toMatchObject({ agentRoomAccess: true });
    const pub = ALL_ROUTES.find((r) => r.auth.kind === "public")!;
    const none = decisions(() =>
      expect(runAuthorize(pub.auth, identity, {}, undefined, deps)).toEqual(
        ALLOW,
      ),
    );
    expect(none).toEqual([]);
    expect(takePolicyEvents()).toEqual([]);
  });

  test("the body reaches the decision: an agent's sender field that is not its own is refused", () => {
    const deps = depsOf(A2_REACHED, new Set([OWNER]));
    const auth = routeWith("messageSend");
    const caller = agent(MEMBER, false, false);
    // Enabling condition: stage 1 passes, and the same call with no sender
    // field is allowed.
    expect(passesRouteStageOne(auth, caller)).toBe(true);
    expect(runAuthorize(auth, caller, { id: "a2" }, undefined, deps)).toEqual(
      ALLOW,
    );
    const body = { senderAgentId: "a2" };
    const seen = decisions(() =>
      expect(runAuthorize(auth, caller, { id: "a2" }, body, deps)).toEqual(
        FORBIDDEN,
      ),
    );
    expect(seen.map((r) => r.context)).toMatchObject([
      { bodySenderSet: true, bodySenderAgentId: "a2" },
    ]);
    expect(takePolicyEvents()).toEqual([]);
  });

  test("a Cedar deny refuses with the one 403 where the frozen guard allows", () => {
    const { identity, deps } = freshOwner(A2_REACHED);
    const calls = [
      ["officeOwner", {}],
      ["messageSend", { id: "a2" }],
    ] as const;
    // Enabling condition: the frozen path and the shipped rules allow this
    // owner.
    for (const [id, params] of calls) {
      const auth = routeWith(id);
      expect(frozenAuthorize(auth, { identity, params, deps }).ok).toBe(true);
      expect(runAuthorize(auth, identity, params, undefined, deps)).toEqual(
        ALLOW,
      );
    }
    plant(
      `@id("planted-deny-all")\nforbid (principal, action == Action::"route.guard", resource);`,
    );
    for (const [id, params] of calls)
      expect([
        id,
        runAuthorize(routeWith(id), identity, params, undefined, deps),
      ]).toEqual([id, FORBIDDEN]);
    expect(takePolicyEvents()).toEqual([]);
  });

  test("a Cedar permit allows where the frozen guard refuses", () => {
    const deps = depsOf(EMPTY, new Set([OWNER]));
    const member = user("member");
    const auth = routeWith("officeOwner", "capability");
    // Enabling condition: stage 1 passes, and the frozen path and the
    // shipped rules refuse a member.
    expect(passesRouteStageOne(auth, member)).toBe(true);
    expect(
      frozenAuthorize(auth, { identity: member, params: {}, deps }),
    ).toEqual(FORBIDDEN);
    expect(runAuthorize(auth, member, {}, undefined, deps)).toEqual(FORBIDDEN);
    plant(
      `@id("planted-permit-member")\npermit (principal, action == Action::"route.guard", resource)\nwhen { principal.userId == "${MEMBER}" && resource.guard == "officeOwner" };`,
    );
    expect(runAuthorize(auth, member, {}, undefined, deps)).toEqual(ALLOW);
    expect(takePolicyEvents()).toEqual([]);
  });

  test("with no rule set loaded the request is a 500 policy_engine_error, and the engine error is recorded", () => {
    const { identity, deps } = freshOwner();
    const auth = routeWith("officeOwner");
    // Enabling condition: the owner passes with the rules loaded.
    expect(runAuthorize(auth, identity, {}, undefined, deps)).toEqual(ALLOW);
    planted = true;
    unloadCedarPoliciesForTest();
    let outcome: unknown;
    errorCalls(() => {
      outcome = runAuthorize(auth, identity, {}, undefined, deps);
    });
    expect(outcome).toEqual({
      ok: false,
      status: 500,
      code: POLICY_ENGINE_ERROR,
    });
    const kinds = takePolicyEvents().map((e) => String(e.kind));
    expect(kinds.length).toBeGreaterThan(0);
    expect(kinds.every((kind) => kind === "engine-error")).toBe(true);
  });

  test("facts no identity holds are a 500 policy_facts_invalid, recorded as their own kind", () => {
    const deps = depsOf(A2_REACHED, new Set([OWNER]));
    const auth = routeWith("messageSend");
    // An agent minted with role owner: tokens.ts gives every non-user
    // identity role member.
    const forged: Identity = { ...agent(OWNER, true, false), role: "owner" };
    // Enabling condition: stage 1 passes and the frozen path allows it.
    expect(passesRouteStageOne(auth, forged)).toBe(true);
    expect(
      frozenAuthorize(auth, { identity: forged, params: { id: "a2" }, deps })
        .ok,
    ).toBe(true);
    let outcome: unknown;
    errorCalls(() => {
      outcome = runAuthorize(auth, forged, { id: "a2" }, undefined, deps);
    });
    expect(outcome).toEqual({
      ok: false,
      status: 500,
      code: POLICY_FACTS_INVALID,
    });
    expect(takePolicyEvents().map((e) => [String(e.kind), e.action])).toEqual([
      ["facts-invalid", "route.guard"],
    ]);
  });

  // A damaged app or webhook registry: every caller of an app's or a webhook's
  // own route gets the registry's own registry_corrupt answer, its recovery
  // advice included, as the handlers and the list routes give it (Nil's
  // sign-off note on task 00d83732). Any other throw still propagates.
  const corruptCases: readonly [
    string,
    GuardId,
    Record<string, string>,
    Partial<World>,
    (message: string) => Error,
    (deps: GuardDeps, boom: () => never) => GuardDeps,
  ][] = [
    [
      "the app registry",
      "appOwnerOrOfficeOwner(name)",
      { name: "app1" },
      { appOwner: { app1: MEMBER } },
      (message) => new AppRegistryError("registry_corrupt", message),
      (deps, boom) => ({ ...deps, appOwnerUserId: boom }),
    ],
    [
      "the webhook registry",
      "webhookOwnerOrOfficeOwner(id)",
      { id: "wh1" },
      { webhookOwner: { wh1: MEMBER } },
      (message) => new WebhookRegistryError("registry_corrupt", message),
      (deps, boom) => ({
        ...deps,
        webhookOwnerUserId: boom,
        webhookCreatorAgentId: boom,
      }),
    ],
  ];
  const callers: readonly [string, () => Identity][] = [
    ["an office owner", () => user("owner")],
    ["the resource's owner, a member", () => user("member")],
  ];

  test.each(
    corruptCases.flatMap(([what, guard, params, world, make, damage]) =>
      callers.map(
        ([who, identity]) =>
          [what, who, guard, params, world, make, damage, identity] as const,
      ),
    ),
  )(
    "%s damaged: %s gets 500 registry_corrupt with the registry's own message, and no policy event",
    (_what, _who, guard, params, world, make, damage, identity) => {
      const auth = routeWith(guard);
      const deps = depsOf({ ...EMPTY, ...world }, new Set([OWNER]));
      // Enabling condition: on a sound registry the caller is allowed.
      expect(runAuthorize(auth, identity(), params, undefined, deps)).toEqual(
        ALLOW,
      );
      takePolicyEvents();
      const error = make(`registry damaged ${++fresh}`);
      const damaged = damage(deps, () => {
        throw error;
      });
      expect(
        runAuthorize(auth, identity(), params, undefined, damaged),
      ).toEqual({
        ok: false,
        status: 500,
        code: "registry_corrupt",
        message: error.message,
      });
      expect(takePolicyEvents()).toEqual([]);
    },
  );

  // Flip cases, one per property the answer depends on: the error's class,
  // and its code.
  test.each([
    [
      "a plain Error that carries the code registry_corrupt",
      (message: string) =>
        Object.assign(new Error(message), { code: "registry_corrupt" }),
    ],
    [
      "an AppRegistryError with another code",
      (message: string) => new AppRegistryError("persist_failed", message),
    ],
    [
      "a WebhookRegistryError with another code",
      (message: string) => new WebhookRegistryError("persist_failed", message),
    ],
  ] as const)(
    "%s thrown in the loader propagates, also for an office owner, and records no policy event",
    (_name, make) => {
      const auth = routeWith("appOwnerOrOfficeOwner(name)");
      const deps = depsOf(
        { ...EMPTY, appOwner: { app1: MEMBER } },
        new Set([OWNER]),
      );
      const error = make(`lookup failed ${++fresh}`);
      const damaged: GuardDeps = {
        ...deps,
        appOwnerUserId: () => {
          throw error;
        },
      };
      // Enabling condition: the same request on a sound registry is allowed.
      expect(
        runAuthorize(auth, user("owner"), { name: "app1" }, undefined, deps),
      ).toEqual(ALLOW);
      takePolicyEvents();
      let thrown: unknown;
      errorCalls(() => {
        try {
          runAuthorize(
            auth,
            user("owner"),
            { name: "app1" },
            undefined,
            damaged,
          );
        } catch (caught) {
          thrown = caught;
        }
      });
      expect(thrown).toBe(error);
      expect(takePolicyEvents()).toEqual([]);
    },
  );
});

// ------------------------------------------------------------ guardAllows

// The handler checks that ask a route guard's question outside a route
// (isomux-office.ts: who reads an agent's logs, who manages a schedule).
const HANDLER_GUARDS = [
  "logSearchAccess",
  "cronjobOwnerOrOfficeOwner(id)",
] as const satisfies readonly GuardId[];

describe("guardAllows: the guard alone, with no stage 1", () => {
  test.each(HANDLER_GUARDS.map((id) => [id]))(
    "%s: the frozen guard's answer for every identity, also one with no capability",
    (id) => {
      const wrong: string[] = [];
      let allowed = 0;
      let denied = 0;
      let allowedWithoutCaps = 0;
      for (const c of casesOf(id)) {
        const deps = depsOf(c.world, new Set([OWNER]));
        for (const [who, identity] of identities())
          for (const caller of [identity, { ...identity, capabilities: [] }]) {
            const want = FROZEN_GUARDS[id]({
              identity: caller,
              params: c.params,
              body: c.body,
              deps,
            }).ok;
            const got = guardAllows(id, caller, c.params, c.body, deps);
            if (got) allowed += 1;
            else denied += 1;
            if (got && caller.capabilities.length === 0)
              allowedWithoutCaps += 1;
            if (got !== want)
              wrong.push(
                `want ${want} ${who} caps=${caller.capabilities.length}${c.label}`,
              );
          }
      }
      // Enabling condition: both answers occur, and a caller with no
      // capability at all is allowed (no route's stage 1 applies).
      expect(allowed).toBeGreaterThan(0);
      expect(denied).toBeGreaterThan(0);
      expect(allowedWithoutCaps).toBeGreaterThan(0);
      expect(wrong.slice(0, 20)).toEqual([]);
      expect(takePolicyEvents()).toEqual([]);
    },
    60_000,
  );

  test("an engine error is false, and is recorded", () => {
    const { identity, deps } = freshOwner(A2_REACHED);
    // Enabling condition: the owner passes with the rules loaded.
    expect(
      guardAllows("logSearchAccess", identity, { id: "a2" }, undefined, deps),
    ).toBe(true);
    planted = true;
    unloadCedarPoliciesForTest();
    let got: boolean | undefined;
    errorCalls(() => {
      got = guardAllows(
        "logSearchAccess",
        identity,
        { id: "a2" },
        undefined,
        deps,
      );
    });
    expect(got).toBe(false);
    expect(takePolicyEvents().map((e) => String(e.kind))).toContain(
      "engine-error",
    );
  });
});
