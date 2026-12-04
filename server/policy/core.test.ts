// The policy core, slice 1 (task 00d83732): decide() answers with the TS
// rules, and the Cedar rules run in shadow on the same request.
//
// Each grid compares three things on every request of a family's real domain:
// the TS answer (decide) with today's function, Cedar's answer (cedarDecide)
// with today's function, and the shadow (no event may be recorded). Today's
// functions are the oracle: shared/api-token-limits.ts routeAllowedByLimits
// plus the replies-only block of authorizeRoute, shared/pack-fit.ts
// fitsInside, server/identity/agent-fit.ts agentStopRefusal, and the label
// rule of message-queue.ts agentSenderTrust (copied below, as it is not
// exported).
//
// The domain is the values the loader can see: token limits that
// parseApiTokenLimits accepts, cut by a member pack as withMemberPack cuts
// them, packs that count (packCountsForRule), and targets with the fixed
// office grant (grantAt), as accessGrantOf gives.

import { afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import {
  AGENT_ACCESS_STOPS,
  belowStandard,
  grantAt,
  type AgentAccess,
} from "../../shared/agent-access.ts";
import {
  API_TOKEN_AREAS,
  parseApiTokenLimits,
  routeAllowedByLimits,
  writesEqualFullAccess,
  type ApiTokenAccess,
  type ApiTokenArea,
  type ApiTokenAreaLevels,
  type ApiTokenLimits,
  type RouteTokenArea,
} from "../../shared/api-token-limits.ts";
import type { AgentSenderTrust } from "../../shared/identity.ts";
import {
  fitsInside,
  MEMBER_CEILING_STOPS,
  packCountsForRule,
  type FitTarget,
  type MemberPack,
  type PackSender,
} from "../../shared/pack-fit.ts";
import { agentStopRefusal } from "../identity/agent-fit.ts";
import { API_CAPABILITIES } from "../identity/index.ts";
import { withMemberPack } from "../identity/member-pack.ts";
import type { UserRecord } from "../../shared/types.ts";
import {
  cedarDecide,
  cedarLoaded,
  loadCedarPolicies,
  restoreShippedCedarPolicies,
  setCedarPoliciesForTest,
  shippedPolicyText,
  shippedSchemaText,
} from "./cedar.ts";
import {
  agentSenderLabel,
  decide,
  FACTS_INVALID_IDS,
  onDecision,
  POLICY_ACTIONS,
  POLICY_FACTS_INVALID,
  POLICY_IDS,
  type PolicyRequest,
} from "./core.ts";
import {
  agentSenderFacts,
  callerFacts,
  fitRequest,
  placeRequest,
  receiverFacts,
  routeFacts,
  routeRequest,
  senderFacts,
  targetFacts,
} from "./facts.ts";
import { takeShadowEvents, type ShadowEvent } from "./shadow-registry.ts";

beforeAll(() => {
  loadCedarPolicies();
}, 30_000);

// A test that plants another policy set puts the shipped one back, even when
// it fails half way.
let planted = false;
afterEach(() => {
  if (planted) restoreShippedCedarPolicies();
  planted = false;
});
function plant(text: string): void {
  planted = true;
  setCedarPoliciesForTest(text);
}

// Runs `req` through decide and cedarDecide; returns both answers. The grids
// assert no shadow event after their loop.
function both(req: PolicyRequest): { ts: boolean; cedar: boolean } {
  const d = decide(req);
  const c = cedarDecide(req);
  expect(c.errors).toEqual([]);
  return { ts: d.allow, cedar: c.allow };
}

// Collects every disagreement of a grid, so one failure shows them all.
class Diffs {
  private lines: string[] = [];
  count = 0;
  check(label: unknown, got: { ts: boolean; cedar: boolean }, want: boolean) {
    this.count += 1;
    if (got.ts !== want || got.cedar !== want)
      this.lines.push(
        `want ${want} ts ${got.ts} cedar ${got.cedar}: ${JSON.stringify(label)}`,
      );
  }
  done(minCases: number): void {
    // The grid ran on the domain, not on an empty filter.
    expect(this.count).toBeGreaterThanOrEqual(minCases);
    expect(this.lines.slice(0, 20)).toEqual([]);
    expect(cedarLoaded()).toBe(true);
    const events = takeShadowEvents();
    expect(events.slice(0, 10)).toEqual([]);
  }
}

const LEVELS = [undefined, "read", "write"] as const;
type MaybeLevel = (typeof LEVELS)[number];

function areasWith(
  area: ApiTokenArea,
  level: MaybeLevel,
  others: "none" | "max",
): ApiTokenAreaLevels {
  const out: ApiTokenAreaLevels = {};
  for (const a of API_TOKEN_AREAS) {
    const l: MaybeLevel =
      a === area
        ? level
        : others === "none"
          ? undefined
          : writesEqualFullAccess(a)
            ? "read"
            : "write";
    if (l) out[a] = l;
  }
  return out;
}

// ---------------------------------------------------------------- route.call

// Today: routeAllowedByLimits, then the replies-only block of authorizeRoute
// (route.call only).
function routeOracle(
  action: "route.call" | "route.area",
  limits: ApiTokenLimits | undefined,
  tokenArea: RouteTokenArea | undefined,
  heardFrom: boolean,
): boolean {
  if (!routeAllowedByLimits(limits, tokenArea)) return false;
  if (action === "route.area") return true;
  return !(
    limits?.repliesOnly &&
    typeof tokenArea === "object" &&
    tokenArea.area === "agents" &&
    tokenArea.level === "write" &&
    !(tokenArea.reply && heardFrom)
  );
}

function routeAreas(area: ApiTokenArea): RouteTokenArea[] {
  const out: RouteTokenArea[] = [];
  for (const level of ["read", "write"] as ApiTokenAccess[]) {
    out.push({ area, level });
    // Only agents write routes carry reply (server/routes/table.ts).
    if (area === "agents" && level === "write")
      out.push({ area, level, reply: true });
  }
  return out;
}

// The limits of an API token of a member with `pack`, as the auth
// middleware makes them: withMemberPack cuts each area to the pack's level
// and keeps repliesOnly, so a replies-only token can lose agents write.
function packCut(
  limits: ApiTokenLimits,
  pack: MemberPack | undefined,
): ApiTokenLimits {
  const user = {
    id: "u1",
    role: "member",
    allowedRooms: [],
    ...(pack ? { pack } : {}),
  } as unknown as UserRecord;
  const identity = withMemberPack(
    {
      scope: "api",
      userId: "u1",
      apiTokenId: "t1",
      role: "member",
      capabilities: API_CAPABILITIES,
      apiTokenLimits: limits,
    },
    (id) => (id === "u1" ? user : undefined),
  );
  return identity.apiTokenLimits!;
}

function limitsGrid(area: ApiTokenArea): ApiTokenLimits[] {
  const parsed: ApiTokenLimits[] = [];
  const packs: (MemberPack | undefined)[] = [undefined];
  for (const level of LEVELS)
    for (const others of ["none", "max"] as const) {
      packs.push({
        areas: areasWith(area, level, others),
        agentCeiling: "office",
      });
      for (const repliesOnly of [false, true]) {
        const limits = parseApiTokenLimits({
          areas: areasWith(area, level, others),
          ...(repliesOnly ? { repliesOnly: true } : {}),
        });
        if (limits) parsed.push(limits);
      }
    }
  const out = new Map<string, ApiTokenLimits>();
  for (const limits of parsed)
    for (const pack of packs) {
      const cut = packCut(limits, pack);
      out.set(JSON.stringify(cut), cut);
    }
  return [...out.values()];
}

describe("route.call and route.area: TS and Cedar equal today's rule", () => {
  test.each([...API_TOKEN_AREAS])("area %s", (area) => {
    const diffs = new Diffs();
    const grid = limitsGrid(area);
    // The grid holds a replies-only token that a pack cut below agents
    // write: parseApiTokenLimits alone never makes one.
    expect(
      grid.some((l) => l.repliesOnly && l.areas && l.areas.agents !== "write"),
    ).toBe(true);
    for (const action of ["route.call", "route.area"] as const)
      for (const limits of grid)
        for (const tokenArea of routeAreas(area))
          for (const heardFrom of [false, true]) {
            const req = routeRequest(action, limits, tokenArea, heardFrom);
            diffs.check(
              { action, limits, tokenArea, heardFrom },
              both(req),
              routeOracle(action, limits, tokenArea, heardFrom),
            );
          }
    diffs.done(60);
  });

  test("no limits, limits with no areas, always and undeclared routes", () => {
    const diffs = new Diffs();
    const limitsList: (ApiTokenLimits | undefined)[] = [
      undefined,
      parseApiTokenLimits({ rooms: ["r1"] })!,
      parseApiTokenLimits({ repliesOnly: true })!,
      parseApiTokenLimits({ areas: {} })!,
      parseApiTokenLimits({ areas: { agents: "write" }, repliesOnly: true })!,
    ];
    const tokenAreas: (RouteTokenArea | undefined)[] = [
      undefined,
      "always",
      { area: "agents", level: "write" },
      { area: "agents", level: "write", reply: true },
      { area: "logs", level: "read" },
    ];
    for (const action of ["route.call", "route.area"] as const)
      for (const limits of limitsList)
        for (const tokenArea of tokenAreas)
          for (const heardFrom of [false, true])
            diffs.check(
              { action, limits, tokenArea, heardFrom },
              both(routeRequest(action, limits, tokenArea, heardFrom)),
              routeOracle(action, limits, tokenArea, heardFrom),
            );
    diffs.done(100);
  });

  // The executor answers an area refusal before a replies-only one, each with
  // its own message: the deciding rule keeps today's order.
  test("an area refusal names no rule; a replies-only refusal names its rule", () => {
    const readOnlyAgents = parseApiTokenLimits({
      areas: { agents: "read" },
    })!;
    const area = decide(
      routeRequest("route.call", readOnlyAgents, {
        area: "agents",
        level: "write",
      }),
    );
    expect(area).toMatchObject({ allow: false, rule: null });

    const replies = parseApiTokenLimits({
      areas: { agents: "write" },
      repliesOnly: true,
    })!;
    const order = decide(
      routeRequest("route.call", replies, { area: "agents", level: "write" }),
    );
    expect(order).toMatchObject({ allow: false, rule: POLICY_IDS.repliesOnly });
    // A reply to an agent that wrote first passes.
    expect(
      decide(
        routeRequest(
          "route.call",
          replies,
          { area: "agents", level: "write", reply: true },
          true,
        ),
      ).allow,
    ).toBe(true);
    expect(takeShadowEvents()).toEqual([]);
  });
});

// ---------------------------------------------------- agent.fit, agent.write

function fitOracle(
  sender: PackSender | null,
  target: FitTarget | null,
  self: boolean,
): boolean {
  return !sender || self || !target || fitsInside(sender, target);
}

function targetAt(
  access: AgentAccess,
  roomId = "r1",
  managerRooms?: string[],
): FitTarget {
  const grant = grantAt(access);
  return {
    access,
    ...(grant.pack ? { pack: grant.pack } : {}),
    roomId,
    ...(managerRooms ? { managerRooms } : {}),
  };
}

const CONTEXTS = [
  { reply: false, heardFrom: false },
  { reply: true, heardFrom: false },
  { reply: false, heardFrom: true },
  { reply: true, heardFrom: true },
];

describe("agent.fit, agent.write and label.text.plain: TS and Cedar equal today's rule", () => {
  test.each([...API_TOKEN_AREAS])("area %s", (area) => {
    const diffs = new Diffs();
    for (const level of LEVELS)
      for (const others of ["none", "max"] as const) {
        const areas = areasWith(area, level, others);
        if (!packCountsForRule(areas)) continue;
        for (const agent of [false, true])
          for (const stop of AGENT_ACCESS_STOPS) {
            const target = targetAt(stop);
            for (const ceiling of AGENT_ACCESS_STOPS) {
              const sender: PackSender = { agent, areas, ceiling };
              const fits = fitOracle(sender, target, false);
              const ctx = { self: false, reply: false, heardFrom: false };
              diffs.check(
                { action: "agent.fit", sender, target },
                both(
                  fitRequest(
                    "agent.fit",
                    senderFacts(sender),
                    targetFacts(target),
                    ctx,
                  ),
                ),
                fits,
              );
            }
            // agent.write and the label: the highest ceiling, every context.
            const sender: PackSender = { agent, areas, ceiling: "privileged" };
            const fits = fitOracle(sender, target, false);
            for (const c of CONTEXTS)
              diffs.check(
                { action: "agent.write", sender, target, c },
                both(
                  fitRequest(
                    "agent.write",
                    senderFacts(sender),
                    targetFacts(target),
                    { self: false, ...c },
                  ),
                ),
                fits || (c.reply && c.heardFrom),
              );
            for (const repliesOnlyToken of [false, true])
              diffs.check(
                {
                  action: "label.text.plain",
                  sender,
                  target,
                  repliesOnlyToken,
                },
                both(
                  fitRequest(
                    "label.text.plain",
                    senderFacts(sender, repliesOnlyToken),
                    targetFacts(target),
                    { self: false, reply: false, heardFrom: false },
                  ),
                ),
                !repliesOnlyToken && fits,
              );
          }
      }
    diffs.done(300);
  });

  test("rooms: a room-limited sender reaches only agents whose rooms it has", () => {
    const diffs = new Diffs();
    const areas = areasWith("office", "read", "max");
    const roomSets: (string[] | undefined)[] = [
      undefined,
      [],
      ["r1"],
      ["r2"],
      ["r1", "r2"],
    ];
    for (const rooms of roomSets)
      for (const roomId of ["r1", "r2"])
        for (const managerRooms of roomSets)
          for (const stop of ["chat", "office", "folder", "web"] as const) {
            const sender: PackSender = {
              agent: false,
              areas,
              ...(rooms ? { rooms } : {}),
              ceiling: "privileged",
            };
            const target = targetAt(stop, roomId, managerRooms);
            const fits = fitOracle(sender, target, false);
            for (const c of [CONTEXTS[0]!, CONTEXTS[3]!])
              diffs.check(
                { sender, target, c },
                both(
                  fitRequest(
                    "agent.write",
                    senderFacts(sender),
                    targetFacts(target),
                    { self: false, ...c },
                  ),
                ),
                fits || (c.reply && c.heardFrom),
              );
            diffs.check(
              { action: "agent.fit", sender, target },
              both(
                fitRequest(
                  "agent.fit",
                  senderFacts(sender),
                  targetFacts(target),
                  { self: false, reply: false, heardFrom: false },
                ),
              ),
              fits,
            );
          }
    diffs.done(400);
  });

  test("no pack that counts, a write to itself and an unknown agent all fit", () => {
    const diffs = new Diffs();
    // A sender that fits nothing with a pack: no areas, ceiling chat.
    const tight: PackSender = { agent: true, areas: {}, ceiling: "chat" };
    for (const stop of AGENT_ACCESS_STOPS) {
      const target = targetAt(stop);
      const cases: [PackSender | null, FitTarget | null, boolean][] = [
        [null, target, false],
        [tight, target, true],
        [tight, null, false],
        [tight, target, false],
      ];
      for (const [sender, tgt, self] of cases)
        for (const repliesOnlyToken of [false, true]) {
          const s = senderFacts(sender, repliesOnlyToken);
          const t = targetFacts(tgt);
          const ctx = { self, reply: false, heardFrom: false };
          const fits = fitOracle(sender, tgt, self);
          const label = { sender, tgt, self, repliesOnlyToken };
          diffs.check(
            { ...label, action: "agent.fit" },
            both(fitRequest("agent.fit", s, t, ctx)),
            fits,
          );
          diffs.check(
            { ...label, action: "agent.write" },
            both(fitRequest("agent.write", s, t, ctx)),
            fits,
          );
          diffs.check(
            { ...label, action: "label.text.plain" },
            both(fitRequest("label.text.plain", s, t, ctx)),
            !repliesOnlyToken && fits,
          );
        }
    }
    diffs.done(140);
  });
});

// ---------------------------------------------------------------- agent.place

describe("agent.place: TS and Cedar equal agentStopRefusal", () => {
  test("every manager shape at every stop", () => {
    const diffs = new Diffs();
    type Manager = Parameters<typeof agentStopRefusal>[0];
    const managers: Manager[] = [
      null,
      undefined,
      { role: "owner" },
      { role: "member" },
      ...MEMBER_CEILING_STOPS.map((agentCeiling): Manager => ({
        role: "member",
        pack: { areas: {}, agentCeiling },
      })),
    ];
    for (const manager of managers)
      for (const stop of AGENT_ACCESS_STOPS)
        diffs.check(
          { manager, stop },
          both(placeRequest(manager, stop)),
          !agentStopRefusal(manager, stop),
        );
    diffs.done(48);
  });
});

// ----------------------------------------------------------------- labels

// message-queue.ts agentSenderTrust, as of main 8e87bbdeb: the sender's live
// token (getAgentTokenIdentity) and the receiver's manager.
function todayTrust(
  sender: {
    userId: string | null;
    privileged: boolean;
    access: AgentAccess;
  } | null,
  receiverUserId: string | null | undefined,
): AgentSenderTrust | undefined {
  if (sender && belowStandard(sender.access)) return "limited";
  if (!sender?.userId || sender.userId !== receiverUserId) return undefined;
  return sender.privileged ? "same-manager-privileged" : "same-manager";
}

describe("agent sender labels", () => {
  test("every sender and receiver: the label of today's rule", () => {
    const tokens: Parameters<typeof todayTrust>[0][] = [null];
    for (const userId of [null, "u1", "u2"])
      for (const privileged of [false, true])
        for (const access of AGENT_ACCESS_STOPS)
          tokens.push({ userId, privileged, access });
    const wrong: string[] = [];
    let count = 0;
    for (const token of tokens)
      for (const receiver of [null, undefined, "u1", "u2"]) {
        count += 1;
        const got = agentSenderLabel(
          agentSenderFacts(token),
          receiverFacts(receiver),
        );
        const want = todayTrust(token, receiver);
        if (got !== want)
          wrong.push(
            `${JSON.stringify({ token, receiver })}: ${got} != ${want}`,
          );
      }
    expect(count).toBe(148);
    expect(wrong).toEqual([]);
    expect(cedarLoaded()).toBe(true);
    expect(takeShadowEvents()).toEqual([]);
  });

  test("the label goes through the shadow: a Cedar rule that denies every label is a mismatch, and TS still decides", () => {
    plant(
      `${shippedPolicyText()}\n@id("planted-deny-all")\nforbid (principal, action, resource);\n`,
    );
    const label = agentSenderLabel(
      agentSenderFacts({
        userId: "u1",
        privileged: true,
        access: "privileged",
      }),
      receiverFacts("u1"),
    );
    expect(label).toBe("same-manager-privileged");
    const events = takeShadowEvents();
    expect(
      events.some(
        (e) => e.kind === "mismatch" && e.action.startsWith("label.agent."),
      ),
    ).toBe(true);
  });
});

// ----------------------------------------------------------------- the shadow

// A token-free call: every rule set allows it. Built when a test runs.
const noLimitsCall = (): PolicyRequest =>
  routeRequest("route.call", undefined, { area: "logs", level: "read" });

describe("the shadow", () => {
  test("a Cedar rule set that denies what TS allows is recorded and logged once per key; TS still decides", () => {
    plant(
      `${shippedPolicyText()}\n@id("planted-deny-all")\nforbid (principal, action, resource);\n`,
    );
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      for (let i = 0; i < 5; i++)
        expect(decide(noLimitsCall()).allow).toBe(true);
      expect(error).toHaveBeenCalledTimes(1);
      // Another action is another key.
      const area = routeRequest("route.area", undefined, {
        area: "logs",
        level: "read",
      });
      expect(decide(area).allow).toBe(true);
      expect(error).toHaveBeenCalledTimes(2);
    } finally {
      error.mockRestore();
    }
    const events = takeShadowEvents();
    expect(events.map((e) => [e.kind, e.action])).toEqual([
      ...Array.from({ length: 5 }, () => ["mismatch", "route.call"]),
      ["mismatch", "route.area"],
    ]);
  });

  test("the same answer from another rule is a mismatch (allow side)", () => {
    const id = `@id("${POLICY_IDS.noLimits}")`;
    const text = shippedPolicyText();
    expect(text).toContain(id);
    plant(text.replace(id, `@id("planted-renamed")`));
    expect(decide(noLimitsCall()).allow).toBe(true);
    const events = takeShadowEvents();
    expect(events.map((e) => [e.kind, e.action])).toEqual([
      ["mismatch", "route.call"],
    ]);
  });

  test("the same answer from another rule is a mismatch (deny side)", () => {
    const id = `@id("${POLICY_IDS.repliesOnly}")`;
    const text = shippedPolicyText();
    expect(text).toContain(id);
    plant(text.replace(id, `@id("planted-renamed")`));
    const replies = parseApiTokenLimits({
      areas: { agents: "write" },
      repliesOnly: true,
    })!;
    const d = decide(
      routeRequest("route.call", replies, { area: "agents", level: "write" }),
    );
    expect(d).toMatchObject({ allow: false, rule: POLICY_IDS.repliesOnly });
    const events = takeShadowEvents();
    expect(events.map((e) => [e.kind, e.action])).toEqual([
      ["mismatch", "route.call"],
    ]);
  });

  test("a Cedar evaluation error never reaches the caller: TS decides and the error is recorded", () => {
    // Overflows for any level above 0.
    plant(
      `${shippedPolicyText()}\n@id("planted-overflow")\npermit (principal is Caller, action == Action::"route.call", resource)\nwhen { principal.lv.logs + 9223372036854775807 > 0 };\n`,
    );
    const limits = parseApiTokenLimits({ areas: { logs: "read" } })!;
    const req = routeRequest("route.call", limits, {
      area: "logs",
      level: "read",
    });
    expect(cedarDecide(req).errors.length).toBeGreaterThan(0);
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(decide(req).allow).toBe(true);
    } finally {
      error.mockRestore();
    }
    const events = takeShadowEvents();
    expect(events.length).toBeGreaterThan(0);
    expect(
      events.every(
        (e) =>
          e.action === "route.call" &&
          (e.kind === "mismatch" || e.kind === "engine-error"),
      ),
    ).toBe(true);
  });

  test("onDecision sees each decision with the TS answer until it unsubscribes", () => {
    const call = noLimitsCall();
    const seen: [PolicyRequest, unknown][] = [];
    const off = onDecision((req, d) => seen.push([req, d]));
    const d = decide(call);
    off();
    decide(call);
    expect(seen).toEqual([[call, d]]);
    expect(takeShadowEvents()).toEqual([]);
  });
});

// ------------------------------------------------------------ facts-invalid

describe("facts-invalid: facts no office holds", () => {
  // Built inside each test: the loader runs only once the case runs.
  const logsRead = () => parseApiTokenLimits({ areas: { logs: "read" } })!;
  const invalid: [string, () => PolicyRequest][] = [
    [
      "route: a level of 3",
      () => ({
        action: "route.call",
        principal: {
          ...callerFacts(logsRead()),
          lv: { ...callerFacts(logsRead()).lv, logs: 3 as 2 },
        },
        resource: routeFacts({ area: "logs", level: "read" }),
        context: { heardFrom: false },
      }),
    ],
    [
      "fit: a stop rank of 7",
      () => ({
        action: "agent.fit",
        principal: senderFacts({ agent: false, areas: {}, ceiling: "office" }),
        resource: { ...targetFacts(targetAt("office")), stopRank: 7 },
        context: { self: false, reply: false, heardFrom: false },
      }),
    ],
    [
      "place: a stop rank of 6",
      () =>
        ({
          ...placeRequest(null, "office"),
          resource: { stopRank: 6 },
        }) as PolicyRequest,
    ],
    [
      "label: a stop rank of -1",
      () => ({
        action: "label.agent.plain",
        principal: {
          ...agentSenderFacts({
            userId: "u1",
            privileged: false,
            access: "standard",
          }),
          stopRank: -1,
        },
        resource: receiverFacts("u2"),
        context: {},
      }),
    ],
  ];

  test.each(invalid)(
    "%s: Cedar denies by its facts-invalid rule, recorded as its own kind and logged",
    (_name, build) => {
      const req = build();
      const cedar = cedarDecide(req);
      expect(cedar.allow).toBe(false);
      expect(cedar.reasons.some((id) => FACTS_INVALID_IDS.has(id))).toBe(true);
      const error = spyOn(console, "error").mockImplementation(() => {});
      let logged: string;
      try {
        decide(req);
        logged = error.mock.calls.map((args) => args.join(" ")).join("\n");
      } finally {
        error.mockRestore();
      }
      // The code is a protocol value: the log names it.
      expect(logged).toContain(POLICY_FACTS_INVALID);
      const events: ShadowEvent[] = takeShadowEvents();
      expect(
        events.some(
          (e) => e.kind === "facts-invalid" && e.action === req.action,
        ),
      ).toBe(true);
    },
  );
});

// ----------------------------------------------------------- the rule files

describe("the rule files", () => {
  test("the schema's Levels record has exactly the token areas", () => {
    const block = /type\s+Levels\s*=\s*\{([^}]*)\}/.exec(shippedSchemaText());
    expect(block).not.toBeNull();
    const keys = [...block![1]!.matchAll(/(\w+)\s*:/g)].map((m) => m[1]);
    expect([...keys].sort()).toEqual([...API_TOKEN_AREAS].sort());
  });

  test("every action is in the schema, and every rule TS names is a Cedar policy id", () => {
    const schema = shippedSchemaText();
    for (const action of POLICY_ACTIONS)
      expect(schema).toContain(`"${action}"`);
    const text = shippedPolicyText();
    const ids = new Set(
      [...text.matchAll(/@id\("([^"]+)"\)/g)].map((m) => m[1]),
    );
    const missing = Object.values(POLICY_IDS).filter((id) => !ids.has(id));
    expect(missing).toEqual([]);
    expect([...FACTS_INVALID_IDS].filter((id) => !ids.has(id))).toEqual([]);
  });
});
