// Row 2 of the policy core in shadow (task 00d83732, slice 4): the Cedar
// rules for the route guards (rules/guard.cedar) beside the TS guards.
//
// The oracle is the TS path itself, live: runAuthorize (stage 1 plus the
// route's resourceGuard) for route.guard, and passesRouteStageOne for
// route.capability. Each grid runs every route of the table on a domain of
// identities shaped as their mint sites make them (identityFromSession and
// withMemberPack, resolveToken, the API-token middleware, appIdentityFromToken)
// and on params that hit each guard's branches.

import { afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import {
  belowStandard,
  AGENT_ACCESS_STOPS,
} from "../../shared/agent-access.ts";
import {
  parseApiTokenLimits,
  type ApiTokenLimits,
} from "../../shared/api-token-limits.ts";
import type { UserRecord } from "../../shared/types.ts";
import { passesRouteStageOne } from "../identity/dispatch.ts";
import {
  ALLOW,
  FORBIDDEN,
  guardId,
  type AuthzOutcome,
  type GuardDeps,
} from "../identity/guards.ts";
import {
  agentCapabilities,
  API_CAPABILITIES,
  APP_CAPABILITIES,
  appCapabilities,
  identityFromSession,
  RUN_CAPABILITIES,
  type Identity,
} from "../identity/index.ts";
import { withMemberPack } from "../identity/member-pack.ts";
import { runAuthorize } from "../routes/executor.ts";
import { ALL_ROUTES, type RouteAuth } from "../routes/table.ts";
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
  POLICY_FACTS_INVALID,
  type Decision,
  type PolicyRequest,
} from "./core.ts";
import { takePolicyEvents } from "./policy-events.ts";
import {
  guardRequest,
  KIND_A_GUARDS,
  KIND_B_GUARDS,
  shadowRouteAuthorize,
} from "./route-guard.ts";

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

// ------------------------------------------------------------ the domain

const OWNER = "u-owner";
const MEMBER = "u-member";
const USERNAMES: Readonly<Record<string, string>> = {
  owner: OWNER,
  member: MEMBER,
};

// Every lookup a guard may make. Kind A guards read only isOfficeOwnerUserId
// and userIdForUsername; the rest answer "none" so a kind B guard (whose TS
// answer the stage-1 grid does not compare) runs to its end.
function depsWith(owners: ReadonlySet<string>): GuardDeps {
  return {
    hasRoomAccess: () => false,
    apiTokenHeardFrom: () => false,
    roomIdForAgent: () => null,
    userIdForUsername: (username) => USERNAMES[username] ?? null,
    cronjobCreatorUserId: () => null,
    cronjobCreatorAgentId: () => null,
    agentSpawnerAgentId: () => null,
    appOwnerUserId: () => null,
    webhookOwnerUserId: () => null,
    webhookCreatorAgentId: () => null,
    isOfficeOwnerUserId: (userId) => owners.has(userId),
    agentManagerUserId: () => null,
    killedAgentManagerUserId: () => null,
    killedAgentLastRoomId: () => null,
    roomExists: () => false,
    cronRunVisibleTo: () => false,
  };
}
const DEPS = depsWith(new Set([OWNER]));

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

// As resolveToken makes them.
function agent(
  userId: string | null,
  privileged: boolean,
  below: boolean,
): Identity {
  return {
    scope: "agent",
    userId,
    agentId: "a1",
    role: "member",
    capabilities: agentCapabilities(privileged),
    agentAccess: below ? BELOW : privileged ? "privileged" : "standard",
    ...(below ? { apiTokenLimits: { areas: {} } } : {}),
  } as Identity;
}

function cronRun(userId: string | null): Identity {
  return {
    scope: "cron-run",
    userId,
    cronjobId: "c1",
    runId: "r1",
    role: "member",
    capabilities: RUN_CAPABILITIES,
  };
}

// As the API-token middleware makes it: the user's live role.
function api(owner: boolean, tokenLimits?: ApiTokenLimits): Identity {
  return {
    scope: "api",
    userId: owner ? OWNER : MEMBER,
    role: owner ? "owner" : "member",
    capabilities: API_CAPABILITIES,
    apiTokenId: "t1",
    apiTokenName: "token",
    ...(tokenLimits ? { apiTokenLimits: tokenLimits } : {}),
  };
}

// As appIdentityFromToken makes it: an owner agent only when the app has a
// user (the agent's manager must be the app's user).
function app(userId: string | null, ownerPrivileged?: boolean): Identity {
  const reach = userId !== null && ownerPrivileged !== undefined;
  return {
    scope: "app",
    userId,
    appName: "app1",
    role: "member",
    ...(reach ? { ownerAgentId: "a9" } : {}),
    capabilities: reach
      ? appCapabilities(agentCapabilities(ownerPrivileged))
      : APP_CAPABILITIES,
  };
}

function identities(): [string, Identity][] {
  const out: [string, Identity][] = [
    ["user owner", user("owner")],
    ["user member", user("member")],
    ["user member with a pack", packedMember()],
  ];
  for (const userId of USER_IDS) {
    for (const privileged of [false, true])
      for (const below of [false, true])
        out.push([
          `agent ${userId} privileged=${privileged} below=${below}`,
          agent(userId, privileged, below),
        ]);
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

// Each guard reads at most :username, :id and :runId.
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

const GUARDED: { opId: string; auth: GuardedAuth; id: string }[] =
  ALL_ROUTES.flatMap((route) =>
    route.auth.kind === "public"
      ? []
      : [
          {
            opId: route.opId,
            auth: route.auth,
            id: guardId(route.auth.resourceGuard) ?? "",
          },
        ],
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

// ------------------------------------------------------------ the lists

describe("guard ids", () => {
  test("every guarded route's guard has an id, in exactly one of KIND_A_GUARDS and KIND_B_GUARDS, and no entry is unused", () => {
    const missing = GUARDED.filter((r) => r.id === "").map((r) => r.opId);
    expect(missing).toEqual([]);
    const both = KIND_A_GUARDS.filter((id) => KIND_B_GUARDS.includes(id));
    expect(both).toEqual([]);
    const listed = new Set([...KIND_A_GUARDS, ...KIND_B_GUARDS]);
    expect(listed.size).toBe(KIND_A_GUARDS.length + KIND_B_GUARDS.length);
    const unlisted = GUARDED.filter((r) => !listed.has(r.id)).map(
      (r) => `${r.opId} ${r.id}`,
    );
    expect(unlisted).toEqual([]);
    const used = new Set(GUARDED.map((r) => r.id));
    expect([...listed].filter((id) => !used.has(id))).toEqual([]);
  });
});

// ------------------------------------------------------------ the grids

describe("route.guard: Cedar gives the TS answer on every kind A route", () => {
  const ids = identities();
  test.each(KIND_A_GUARDS.map((id) => [id]))("%s", (id) => {
    const routes = routesOf(id);
    expect(routes.length).toBeGreaterThan(0);
    const diffs = new Diffs();
    let allowed = 0;
    let denied = 0;
    routes.forEach((route, index) => {
      // The params grid on the guard's first route; stage 1 reads no
      // param, so the other routes of the guard take {} and the self
      // params.
      const params = index === 0 ? PARAMS : PARAMS.slice(0, 3);
      for (const [who, identity] of ids)
        for (const p of params) {
          const ts = runAuthorize(
            route.auth,
            identity,
            p as Record<string, string>,
            undefined,
            DEPS,
          );
          if (ts.ok) allowed += 1;
          else denied += 1;
          const got = decide(
            guardRequest("route.guard", route.auth, identity, p, DEPS),
          );
          diffs.check(
            `${route.opId} ${who} ${JSON.stringify(p)}`,
            got,
            ts.ok,
            `guard:${id}`,
          );
        }
    });
    // Enabling condition: the grid reaches both answers of the guard.
    expect(allowed).toBeGreaterThan(0);
    expect(denied).toBeGreaterThan(0);
    diffs.done(ids.length * PARAMS.length);
  });

  test("a guard that needs a user id never matches a caller with none through two empty ids", () => {
    // Callers with no user id and an unknown or absent username: both ids
    // are empty. The caller is given the route's capabilities, so the guard
    // rule alone answers.
    const callers = [agent(null, true, false), cronRun(null), app(null)];
    const diffs = new Diffs();
    for (const id of [
      "integrationSelfOrOwner",
      "selfUserOrApi",
      "selfOrEnvOwner",
      "selfOrOwner",
      "or(selfOrOwner,proxyMemberPrompt)",
      "or(selfOrOwner,proxyMemberRename)",
    ])
      for (const route of routesOf(id))
        for (const caller of callers)
          for (const p of [{ username: "ghost" }, {}] as Record<
            string,
            string
          >[]) {
            // Enabling condition: the TS guard refuses this caller.
            expect(
              route.auth.resourceGuard({
                identity: caller,
                params: p,
                deps: DEPS,
              }),
            ).toEqual(FORBIDDEN);
            const req = guardRequest(
              "route.guard",
              route.auth,
              caller,
              p,
              DEPS,
            );
            const facts = req.principal as { caps: string[]; userId: string };
            expect(facts.userId).toBe("");
            const required = (req.resource as { required: string[] }).required;
            diffs.check(
              `${route.opId} ${facts.userId} ${JSON.stringify(p)}`,
              decide({
                ...req,
                principal: {
                  ...req.principal,
                  caps: [...facts.caps, ...required],
                },
              } as PolicyRequest),
              false,
            );
          }
    diffs.done(36);
  });
});

describe("route.capability: Cedar gives stage 1 on every guarded route", () => {
  test("every (stage 1, identity) of the table", () => {
    const ids = identities();
    const seen = new Set<string>();
    const diffs = new Diffs();
    let passed = 0;
    let refused = 0;
    for (const route of GUARDED) {
      if (seen.has(stage1Key(route.auth))) continue;
      seen.add(stage1Key(route.auth));
      for (const [who, identity] of ids) {
        const want = passesRouteStageOne(route.auth, identity);
        if (want) passed += 1;
        else refused += 1;
        diffs.check(
          `${route.opId} ${who}`,
          decide(
            guardRequest("route.capability", route.auth, identity, {}, DEPS),
          ),
          want,
        );
      }
    }
    expect(passed).toBeGreaterThan(0);
    expect(refused).toBeGreaterThan(0);
    diffs.done(ids.length * 2);
  });

  test("route.guard holds stage 1 too: the same request without the route's capability is refused", () => {
    const auth = routeWith("officeOwner", "capability");
    const req = guardRequest("route.guard", auth, user("owner"), {}, DEPS);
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
});

// ------------------------------------------------------------ facts-invalid

describe("facts-invalid: guard facts no identity has", () => {
  const route = routesOf("officeOwner")[0]!;
  // A valid request the shipped rules allow, then one fact made wrong.
  const base = (identity: Identity): PolicyRequest =>
    guardRequest("route.guard", route.auth, identity, {}, DEPS);
  type Facts = Record<string, unknown>;
  const cases: [string, () => Identity, (p: Facts, r: Facts) => void][] = [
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
  ];
  test.each(cases)(
    "%s: a deny with policy_facts_invalid, recorded as its own kind",
    (_name, make, spoil) => {
      const req = base(make());
      const principal = { ...(req.principal as unknown as Facts) };
      const resource = { ...(req.resource as unknown as Facts) };
      spoil(principal, resource);
      const spy = spyOn(console, "error").mockImplementation(() => {});
      let d: Decision;
      try {
        d = decide({ ...req, principal, resource } as unknown as PolicyRequest);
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

// ------------------------------------------------------------ the shadow

// A fresh user id per case, so no answer the shadow kept from another case
// applies.
let fresh = 0;
function freshOwner(): { identity: Identity; deps: GuardDeps } {
  const userId = `u-owner-${++fresh}-${Date.now()}`;
  return {
    identity: identityFromSession({ userId, role: "owner" }),
    deps: depsWith(new Set([userId])),
  };
}
function routeWith(id: string, kind?: "capability"): GuardedAuth {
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

describe("the shadow in runAuthorize", () => {
  test("a kind A route runs route.guard on its guard, a kind B route route.capability, a public route nothing", () => {
    const { identity, deps } = freshOwner();
    const kindA = decisions(() =>
      runAuthorize(routeWith("officeOwner"), identity, {}, undefined, deps),
    );
    expect(kindA.map((r) => r.action)).toEqual(["route.guard"]);
    expect((kindA[0]!.resource as { guard: string }).guard).toBe("officeOwner");
    const kindB = decisions(() =>
      runAuthorize(
        routeWith("messageSend"),
        identity,
        { id: "a1" },
        undefined,
        deps,
      ),
    );
    expect(kindB.map((r) => r.action)).toEqual(["route.capability"]);
    const pub = ALL_ROUTES.find((r) => r.auth.kind === "public")!;
    expect(
      decisions(() => runAuthorize(pub.auth, identity, {}, undefined, deps)),
    ).toEqual([]);
    expect(takePolicyEvents()).toEqual([]);
  });

  test("a TS answer Cedar does not give is recorded as a mismatch naming the guard; the same answer records nothing", () => {
    const { identity, deps } = freshOwner();
    const auth = routeWith("officeOwner");
    // Enabling condition: TS and Cedar allow this owner.
    expect(runAuthorize(auth, identity, {}, undefined, deps)).toEqual(ALLOW);
    expect(takePolicyEvents()).toEqual([]);
    errorCalls(() => shadowRouteAuthorize(auth, identity, {}, deps, FORBIDDEN));
    const events = takePolicyEvents();
    expect(events.map((e) => [String(e.kind), e.action])).toEqual([
      ["mismatch", "route.guard"],
    ]);
    expect(events[0]!.detail).toContain("officeOwner");
  });

  test("on a kind B route the shadow compares Cedar with TS stage 1: a guard deny after stage 1 is no mismatch, a Cedar stage 1 that differs is", () => {
    const { identity, deps } = freshOwner();
    const auth = routeWith("messageSend");
    // Enabling condition: the owner passes stage 1 and the guard refuses
    // (no agent a1 in the fake office).
    expect(passesRouteStageOne(auth, identity)).toBe(true);
    expect(runAuthorize(auth, identity, { id: "a1" }, undefined, deps)).toEqual(
      FORBIDDEN,
    );
    expect(takePolicyEvents()).toEqual([]);
    // A rule set whose stage 1 refuses everyone: TS still refuses by its
    // guard, and the shadow reports Cedar's stage 1.
    planted = true;
    setCedarPoliciesForTest(
      `${shippedPolicyText()}\n@id("planted-no-stage-1")\nforbid (principal, action == Action::"route.capability", resource);\n`,
    );
    let outcome: AuthzOutcome | undefined;
    errorCalls(() => {
      outcome = runAuthorize(auth, identity, { id: "a1" }, undefined, deps);
    });
    expect(outcome).toEqual(FORBIDDEN);
    expect(takePolicyEvents().map((e) => [String(e.kind), e.action])).toEqual([
      ["mismatch", "route.capability"],
    ]);
  });

  test("a mismatch is recorded each time and logged once", () => {
    const { identity, deps } = freshOwner();
    // A guard no other case of this file reports, so its key is new here.
    const auth = routeWith("memberScope");
    // Enabling condition: TS allows a member's session.
    expect(runAuthorize(auth, identity, {}, undefined, deps)).toEqual(ALLOW);
    expect(takePolicyEvents()).toEqual([]);
    const lines = errorCalls(() => {
      shadowRouteAuthorize(auth, identity, {}, deps, FORBIDDEN);
      shadowRouteAuthorize(auth, identity, {}, deps, FORBIDDEN);
    });
    expect(lines).toBe(1);
    expect(takePolicyEvents().map((e) => String(e.kind))).toEqual([
      "mismatch",
      "mismatch",
    ]);
  });

  test("TS decides: a rule set that denies every route keeps the TS allow, and records the mismatch", () => {
    const { identity, deps } = freshOwner();
    const auth = routeWith("officeOwner");
    planted = true;
    setCedarPoliciesForTest(
      `${shippedPolicyText()}\n@id("planted-deny-all")\nforbid (principal, action, resource);\n`,
    );
    let outcome: AuthzOutcome | undefined;
    errorCalls(() => {
      outcome = runAuthorize(auth, identity, {}, undefined, deps);
    });
    expect(outcome).toEqual(ALLOW);
    expect(takePolicyEvents().map((e) => [String(e.kind), e.action])).toEqual([
      ["mismatch", "route.guard"],
    ]);
  });

  test("TS decides: with no rule set loaded the request still gets the TS answer, and the engine error is recorded", () => {
    const { identity, deps } = freshOwner();
    const auth = routeWith("officeOwner");
    planted = true;
    unloadCedarPoliciesForTest();
    let outcome: AuthzOutcome | undefined;
    errorCalls(() => {
      outcome = runAuthorize(auth, identity, {}, undefined, deps);
    });
    expect(outcome).toEqual(ALLOW);
    const kinds = takePolicyEvents().map((e) => String(e.kind));
    expect(kinds).toContain("engine-error");
  });
});
