// Row 15, who opens an app (task 00d83732 slice 15): canUserAccessApp (a
// member's user id, or a room-limited API token) and agentMayOpenApp (an
// agent's preview grant) on a real office, against the frozen TS of
// server/test-support/apps-frozen.ts with the same office lookups. Cedar
// decides (rules/app.cedar, app.open); no shadow, so this grid is the
// check.
//
// The switch changes one answer on purpose (Isomux PM, 2026-12-06): a pack
// binds every identity of its member, so an agent of a member whose pack has
// no apps area opens no app. The grid expects the new answer on exactly
// those cells and the frozen answer on every other one.

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { startTestServer, type TestServer } from "./harness.ts";
import { spawnAgent } from "./app-host-test-kit.ts";
import {
  frozenAgentMayOpenApp,
  frozenCanUserAccessApp,
  type FrozenAppDeps,
} from "./apps-frozen.ts";
import {
  createAccessPolicy,
  type AccessPolicyDeps,
} from "../office-access-policy.ts";
import { viewerUserId } from "../app-visibility.ts";
import { tokenRooms, type Identity } from "../identity/index.ts";
import { mintAgentToken, resolveToken } from "../identity/tokens.ts";
import { withMemberPack } from "../identity/member-pack.ts";
import { getUserById, getUserByName, updateUserById } from "../users.ts";
import {
  restoreShippedCedarPolicies,
  setCedarPoliciesForTest,
  shippedPolicyText,
  unloadCedarPoliciesForTest,
} from "../policy/cedar.ts";
import { onDecision, type PolicyRequest } from "../policy/core.ts";
import { takePolicyEvents } from "../policy/policy-events.ts";
import { AGENT_ACCESS_STOPS, grantAt } from "../../shared/agent-access.ts";
import type { MemberPack } from "../../shared/pack-fit.ts";
import type { AppRecord } from "../../shared/types.ts";

type OpenReq = Extract<PolicyRequest, { action: "app.open" }>;

let srv: TestServer;
let policy: ReturnType<typeof createAccessPolicy>;
let deps: FrozenAppDeps;
const ids: Record<string, string> = {};
let roomA = "";
let roomB = "";

const NO_APPS: MemberPack = { areas: { files: "write" }, agentCeiling: "web" };
const WITH_APPS: MemberPack = {
  areas: { files: "write", apps: "read" },
  agentCeiling: "web",
};
const GONE = "u-removed";

beforeAll(async () => {
  srv = await startTestServer();
  await srv.seedOwner("Morgan");
  roomA = srv.agentManager.getRooms()[0].id;
  roomB = srv.agentManager.createRoom("Room B");
  // Mia: full member of A; Nora: no room; Pia: a pack with no apps area;
  // Quinn: a pack with one. All but Nora reach room A.
  for (const name of ["Mia", "Nora", "Pia", "Quinn"])
    await srv.seedMember(name);
  for (const name of ["Morgan", "Mia", "Nora", "Pia", "Quinn"])
    ids[name] = getUserByName(name)!.id;
  const fields: [string, { allowedRooms: string[]; pack?: MemberPack }][] = [
    ["Mia", { allowedRooms: [roomA] }],
    ["Nora", { allowedRooms: [] }],
    ["Pia", { allowedRooms: [roomA], pack: NO_APPS }],
    ["Quinn", { allowedRooms: [roomA], pack: WITH_APPS }],
  ];
  for (const [name, change] of fields)
    expect(updateUserById(ids[name], change).ok).toBe(true);
  // App makers: one in room A, one in room B, one killed.
  ids.inA = (await spawnAgent(srv, "Maker A")).id;
  const inB = await srv.agentManager.spawn(
    "Maker B",
    srv.workDir,
    "default",
    undefined,
    undefined,
    roomB,
    undefined,
    undefined,
    undefined,
    undefined,
    "claude",
  );
  ids.inB = inB!.id;
  ids.dead = (await spawnAgent(srv, "Maker gone")).id;
  await srv.agentManager.kill(ids.dead);
  expect([
    srv.agentManager.getAgent(ids.inB)?.roomId,
    srv.agentManager.getAgent(ids.dead),
  ]).toEqual([roomB, undefined]);

  policy = createAccessPolicy({
    buildLiveGuardDeps: () => srv.guardDeps,
  } as unknown as AccessPolicyDeps);
  deps = {
    getUserById,
    agentAlive: (id) => srv.agentManager.getAgent(id) !== undefined,
    appVisibilityFacts: (app) => policy.appVisibilityFacts(app),
    tokenRooms,
    viewerUserId,
    hasRoomAccess: (identity, roomId) =>
      srv.guardDeps.hasRoomAccess(identity, roomId),
  };
}, 60_000);

afterAll(async () => {
  await srv?.stop();
});

let planted = false;
afterEach(() => {
  if (planted) restoreShippedCedarPolicies();
  planted = false;
});

// ------------------------------------------------------------ the grid

const OWNERS = () =>
  [ids.Morgan, ids.Mia, ids.Pia, ids.Quinn, GONE, null] as (string | null)[];
const MAKERS = () => [undefined, ids.inA, ids.inB, ids.dead];

function apps(): AppRecord[] {
  const out: AppRecord[] = [];
  for (const owner of OWNERS())
    for (const maker of MAKERS())
      out.push({
        name: `app-${out.length}`,
        userId: owner,
        ...(maker === undefined ? {} : { createdByAgentId: maker }),
      } as unknown as AppRecord);
  return out;
}

const VIEWERS = () => ["Morgan", "Mia", "Nora", "Pia", "Quinn", GONE];
const idOf = (name: string) => ids[name] ?? name;
const roleOf = (userId: string) =>
  getUserById(userId)?.role ?? ("member" as const);

// What canUserAccessApp is asked with: no identity, a session, a full API
// token, and room-limited tokens on room A, room B and no room.
function callers(userId: string): [string, Identity | undefined][] {
  const base = { userId, role: roleOf(userId), capabilities: [] };
  const api = (rooms?: string[]) =>
    ({
      ...base,
      scope: "api",
      ...(rooms ? { apiTokenLimits: { rooms } } : {}),
    }) as unknown as Identity;
  return [
    ["no identity", undefined],
    ["session", { ...base, scope: "user" } as unknown as Identity],
    ["full token", api()],
    ["token on A", api([roomA])],
    ["token on B", api([roomB])],
    ["token on no room", api([])],
  ];
}

// An agent's identity: alive or killed, by each manager and by none.
function agentCallers(): [string, Identity, string][] {
  const out: [string, Identity, string][] = [];
  for (const manager of [...VIEWERS(), null])
    for (const [state, agentId] of [
      ["alive", ids.inA],
      ["dead", ids.dead],
    ])
      out.push([
        `agent ${state} of ${manager ?? "nobody"}`,
        {
          scope: "agent",
          agentId,
          userId: manager === null ? null : idOf(manager),
          role: "member",
          capabilities: [],
        } as unknown as Identity,
        agentId,
      ]);
  return out;
}

function seen<T>(fn: () => T): { value: T; requests: OpenReq[] } {
  const requests: OpenReq[] = [];
  const off = onDecision((req) => {
    if (req.action === "app.open") requests.push(req as OpenReq);
  });
  try {
    return { value: fn(), requests };
  } finally {
    off();
  }
}

function reach(req: OpenReq, reached: Set<string>) {
  for (const [k, v] of Object.entries(req.principal))
    reached.add(`principal.${k}=${String(v)}`);
  for (const [k, v] of Object.entries(req.resource))
    reached.add(`resource.${k}=${String(v)}`);
}

const ALL_FACTS = [
  "principal.kind=agent",
  "principal.kind=member",
  "principal.kind=token",
  ...["known", "packNoApps", "isOfficeOwner", "hasUser"].flatMap((k) => [
    `principal.${k}=false`,
    `principal.${k}=true`,
  ]),
  ...["ownApp", "hasCreator", "creatorLive", "creatorRoomAccess"].flatMap(
    (k) => [`resource.${k}=false`, `resource.${k}=true`],
  ),
].sort();

describe("app.open: the Cedar rules on a real office", () => {
  // MUTANT: in the loader, read the token's owner role instead of
  // identityUserIsOfficeOwner, ask the room answer of a token's member
  // instead of the token, give a token the member kind, read a removed
  // member as known, or match an app with no owner as one's own (each dies
  // on the list).
  test("canUserAccessApp answers as the frozen rule on every viewer, caller and app", () => {
    const wrong: string[] = [];
    const reached = new Set<string>();
    const answers = new Set<boolean>();
    for (const name of VIEWERS())
      for (const [caller, identity] of callers(idOf(name)))
        for (const app of apps()) {
          const ts = frozenCanUserAccessApp(deps, app, idOf(name), identity);
          const { value: live, requests } = seen(() =>
            policy.canUserAccessApp(app, idOf(name), identity),
          );
          for (const r of requests) reach(r, reached);
          answers.add(ts);
          if (requests.length !== 1)
            wrong.push(`${name} ${caller}: ${requests.length} decisions`);
          if (live !== ts)
            wrong.push(
              `${name} / ${caller} / owner ${String(app.userId)} maker ${String(app.createdByAgentId)}: frozen ${ts}, live ${live}`,
            );
        }
    expect([...answers].sort()).toEqual([false, true]);
    // Each fact both ways, but the agent kind and a viewer with no user
    // (the agent grid has them).
    expect([...reached].sort()).toEqual(
      ALL_FACTS.filter(
        (f) => f !== "principal.kind=agent" && f !== "principal.hasUser=false",
      ),
    );
    expect(wrong).toEqual([]);
    expect(takePolicyEvents()).toEqual([]);
  }, 30_000);

  // MUTANT: an agent whose manager's pack has no apps area read as one with
  // no pack (the Q3 cells answer as before), or a dead agent read as alive
  // (each dies on the list).
  test("agentMayOpenApp answers as the frozen rule, and no agent of a member whose pack has no apps area opens an app", () => {
    const wrong: string[] = [];
    const reached = new Set<string>();
    let changed = 0;
    for (const [caller, identity, agentId] of agentCallers())
      for (const app of apps()) {
        const frozen = frozenAgentMayOpenApp(deps, identity, agentId, app);
        // The switch: a pack with no apps area binds its member's agents.
        const q3 = identity.userId === ids.Pia;
        const want = frozen && !q3;
        if (frozen && q3) changed++;
        const { value: live, requests } = seen(() =>
          policy.agentMayOpenApp(identity, agentId, app),
        );
        for (const r of requests) reach(r, reached);
        if (requests.length !== 1)
          wrong.push(`${caller}: ${requests.length} decisions`);
        if (live !== want)
          wrong.push(
            `${caller} / owner ${String(app.userId)} maker ${String(app.createdByAgentId)}: want ${want}, live ${live}`,
          );
      }
    // The enabling condition: the frozen rule opened some of the Q3 cells.
    expect(changed).toBeGreaterThan(0);
    expect([...reached].sort()).toEqual(
      ALL_FACTS.filter(
        (f) => f !== "principal.kind=member" && f !== "principal.kind=token",
      ),
    );
    expect(wrong).toEqual([]);
    expect(takePolicyEvents()).toEqual([]);
  }, 30_000);

  // The agent kind has no token room condition: an agent's identity never
  // carries token rooms. Every grant the agent manager mints is grantAt of
  // the stop (areas only), and a member's pack adds areas only. MUTANT: a
  // grant or a pack cap that adds rooms (dies here, before the agent kind
  // could lose a room condition it needs).
  test("an agent's identity carries no token rooms at any stop, under a pack with rooms", () => {
    const rooms: string[] = [];
    for (const stop of AGENT_ACCESS_STOPS)
      for (const manager of ["Mia", "Pia", "Quinn"]) {
        const raw = mintAgentToken(ids.inA, ids[manager], grantAt(stop));
        const identity = withMemberPack(resolveToken(raw)!, getUserById);
        if (tokenRooms(identity) !== null) rooms.push(`${stop} ${manager}`);
      }
    // The enabling condition: Pia's capped identity has her pack's rooms.
    const pia = withMemberPack(
      resolveToken(mintAgentToken(ids.inA, ids.Pia, grantAt("office")))!,
      getUserById,
    );
    expect(pia.memberPack?.rooms).toEqual([roomA]);
    expect(rooms).toEqual([]);
  });
});

// ------------------------------------------------------------ failures

describe("app.open: a failure of the policy core", () => {
  // Cells each rule opens today: an owner, a member's own app, a member by
  // its room, an owner's agent, a member's agent by its room.
  const answers = () => {
    const byRoom = apps().find(
      (a) => a.userId === ids.Morgan && a.createdByAgentId === ids.inA,
    )!;
    const own = apps().find(
      (a) => a.userId === ids.Mia && a.createdByAgentId === undefined,
    )!;
    const agent = (manager: string) =>
      ({
        scope: "agent",
        agentId: ids.inA,
        userId: ids[manager],
        role: "member",
        capabilities: [],
      }) as unknown as Identity;
    return [
      policy.canUserAccessApp(own, ids.Morgan),
      policy.canUserAccessApp(own, ids.Mia),
      policy.canUserAccessApp(byRoom, ids.Mia, callers(ids.Mia)[3][1]),
      policy.agentMayOpenApp(agent("Morgan"), ids.inA, own),
      policy.agentMayOpenApp(agent("Mia"), ids.inA, byRoom),
    ];
  };

  // MUTANT: a caller that reads a failure as an allow (`!== false` for
  // `=== true`) in canUserAccessApp or agentMayOpenApp (dies on the list).
  test("no rules loaded: nobody opens an app", () => {
    expect(answers()).toEqual([true, true, true, true, true]);
    unloadCedarPoliciesForTest();
    planted = true;
    const { value, requests } = seen(answers);
    expect(value).toEqual([false, false, false, false, false]);
    expect(requests.length).toBe(5);
    takePolicyEvents();
  });

  test("facts-invalid: nobody opens an app, recorded as facts-invalid", () => {
    const text = shippedPolicyText();
    const at = text.indexOf('@id("app-facts-invalid")');
    const unless = text.indexOf("unless {", at);
    const end = text.indexOf("};", unless);
    expect([at > 0, unless > at, end > unless]).toEqual([true, true, true]);
    planted = true;
    setCedarPoliciesForTest(
      `${text.slice(0, unless)}unless { false && (${text.slice(unless + "unless {".length, end)}) ${text.slice(end)}`,
    );
    expect(answers()).toEqual([false, false, false, false, false]);
    const events = takePolicyEvents().map(
      (e) => `${String(e.kind)} ${e.action}`,
    );
    expect(events.length).toBeGreaterThan(0);
    expect(events.filter((e) => e !== "facts-invalid app.open")).toEqual([]);
  });
});
