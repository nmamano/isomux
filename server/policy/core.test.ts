// The policy core (task 00d83732). Slice 2: decide() answers with the Cedar
// rules (rules/*.cedar); the TS rules are gone.
//
// Each grid compares decide() on every request of a family's real domain with
// today's rule, frozen below as the oracle: routeAllowedByLimits (the token
// area rule of shared/api-token-limits.ts) plus the replies-only block of
// authorizeRoute, fitsInside (shared/pack-fit.ts), agentStopRefusal before the
// policy core, agentSenderTrust of message-queue.ts, and (slice 3)
// writesAsData and runMessageIsData. Copies as of main
// bc745fda0: a change to a rule changes its copy here in the same commit, so
// a review sees each request it opens or closes.
//
// The domain is the values the loader can see: token limits that
// parseApiTokenLimits accepts, cut by a member pack as withMemberPack cuts
// them, packs that count (packCountsForRule), and targets with the fixed
// office grant (grantAt), as accessGrantOf gives.

import { afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  AGENT_ACCESS_STOPS,
  belowStandard,
  grantAt,
  stopHasFolder,
  stopHasPack,
  stopIncludes,
  type AgentAccess,
} from "../../shared/agent-access.ts";
import {
  API_TOKEN_AREAS,
  REPLIES_ONLY_READ_AREAS,
  parseApiTokenLimits,
  writesEqualFullAccess,
  type ApiTokenAccess,
  type ApiTokenArea,
  type ApiTokenAreaLevels,
  type ApiTokenLimits,
  type RouteTokenArea,
} from "../../shared/api-token-limits.ts";
import type { AgentSenderTrust } from "../../shared/identity.ts";
import {
  MEMBER_CEILING_STOPS,
  packCountsForRule,
  type FitTarget,
  type MemberPack,
  type PackSender,
} from "../../shared/pack-fit.ts";
import {
  agentStopRefusal,
  packSenderOf,
  runMessageIsData,
  writesAsData,
} from "../identity/agent-fit.ts";
import { type Identity } from "../identity/index.ts";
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
  unloadCedarPoliciesForTest,
} from "./cedar.ts";
import {
  agentSenderLabel,
  decide,
  FACTS_INVALID_IDS,
  onDecision,
  POLICY_ACTIONS,
  POLICY_FACTS_INVALID,
  POLICY_IDS,
  type Decision,
  type PolicyRequest,
  type WriterFacts,
} from "./core.ts";
import {
  agentSenderFacts,
  callerFacts,
  fitRequest,
  messageRequest,
  placeRequest,
  receiverFacts,
  routeFacts,
  routeRequest,
  senderFacts,
  targetFacts,
  writerFacts,
  writerRequest,
} from "./facts.ts";
import { takePolicyEvents, type PolicyEvent } from "./policy-events.ts";
import { apiCapabilities } from "./capabilities.ts";

// Protocol values: the code of an ordinary refusal, and of a deny because the
// engine failed.
const FORBIDDEN = "forbidden";
const POLICY_ENGINE_ERROR = "policy_engine_error";

beforeAll(() => {
  loadCedarPolicies();
}, 30_000);

// A test that plants another policy set, or unloads it, puts the shipped one
// back, even when it fails half way.
let planted = false;
afterEach(() => {
  if (planted) restoreShippedCedarPolicies();
  planted = false;
});
function plant(text: string): void {
  planted = true;
  setCedarPoliciesForTest(text);
}
function unload(): void {
  planted = true;
  unloadCedarPoliciesForTest();
}

// Collects every disagreement of a grid, so one failure shows them all. A
// refusal is an ordinary one: a deny with a policy failure code is a wrong
// answer even where the oracle refuses.
class Diffs {
  private lines: string[] = [];
  count = 0;
  check(label: unknown, got: Decision, want: boolean) {
    this.count += 1;
    if (got.allow !== want || (!got.allow && got.code !== FORBIDDEN))
      this.lines.push(
        `want ${want} got ${JSON.stringify(got)}: ${JSON.stringify(label)}`,
      );
  }
  done(minCases: number): void {
    // The grid ran on the domain, not on an empty filter.
    expect(this.count).toBeGreaterThanOrEqual(minCases);
    expect(this.lines.slice(0, 20)).toEqual([]);
    expect(cedarLoaded()).toBe(true);
    const events = takePolicyEvents();
    expect(events.slice(0, 10)).toEqual([]);
  }
}

// ------------------------------------------------------ today's rules, frozen

// shared/api-token-limits.ts routeAllowedByLimits as of main bc745fda0.
function todayAreaRule(
  limits: ApiTokenLimits | undefined,
  tokenArea: RouteTokenArea | undefined,
): boolean {
  if (!limits) return true;
  if (!tokenArea) return false;
  if (!limits.areas) return true;
  if (tokenArea === "always") return true;
  const held = Object.hasOwn(limits.areas, tokenArea.area)
    ? limits.areas[tokenArea.area]
    : undefined;
  if (held === "write") return true;
  return held === "read" && tokenArea.level === "read";
}

const LEVEL_RANK = { read: 1, write: 2 } as const;

// shared/pack-fit.ts fitsInside as of main bc745fda0.
function todayFitsInside(sender: PackSender, target: FitTarget): boolean {
  if (target.access === "chat") return true;
  if (!stopHasPack(target.access) || !target.pack?.areas) return false;
  if (!stopIncludes(sender.ceiling, target.access)) return false;
  if (sender.agent && stopHasFolder(target.access)) return false;
  for (const [area, level] of Object.entries(target.pack.areas)) {
    const own = sender.areas[area as ApiTokenArea];
    const needed = area === "membersChat" ? "read" : level;
    if (!own || LEVEL_RANK[own] < LEVEL_RANK[needed]) return false;
  }
  if (sender.rooms) {
    const rooms = sender.rooms;
    if (!rooms.includes(target.roomId)) return false;
    if (!target.managerRooms?.every((room) => rooms.includes(room)))
      return false;
  }
  return true;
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

// Today: the area rule, then the replies-only rules of authorizeRoute:
// a replies-only token writes in no full-access area and manages no agent
// (both actions: the call can never pass), and writes to an agent only as a reply (route.call only).
function routeOracle(
  action: "route.call" | "route.area",
  limits: ApiTokenLimits | undefined,
  tokenArea: RouteTokenArea | undefined,
  heardFrom: boolean,
): boolean {
  if (!todayAreaRule(limits, tokenArea)) return false;
  if (
    limits?.repliesOnly &&
    typeof tokenArea === "object" &&
    REPLIES_ONLY_READ_AREAS.has(tokenArea.area) &&
    tokenArea.level === "write"
  )
    return false;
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
      capabilities: apiCapabilities(),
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

describe("route.call and route.area: decide() gives today's rule", () => {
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
              decide(req),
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
      parseApiTokenLimits({
        areas: { agents: "write", memory: "write" },
        repliesOnly: true,
      })!,
      parseApiTokenLimits({ areas: { memory: "write" } })!,
    ];
    const tokenAreas: (RouteTokenArea | undefined)[] = [
      undefined,
      "always",
      { area: "agents", level: "write" },
      { area: "agents", level: "write", reply: true },
      { area: "logs", level: "read" },
      { area: "memory", level: "read" },
      { area: "memory", level: "write" },
    ];
    for (const action of ["route.call", "route.area"] as const)
      for (const limits of limitsList)
        for (const tokenArea of tokenAreas)
          for (const heardFrom of [false, true])
            diffs.check(
              { action, limits, tokenArea, heardFrom },
              decide(routeRequest(action, limits, tokenArea, heardFrom)),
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
    expect(area).toMatchObject({ allow: false, code: FORBIDDEN, rule: null });

    const replies = parseApiTokenLimits({
      areas: { agents: "write" },
      repliesOnly: true,
    })!;
    const order = decide(
      routeRequest("route.call", replies, { area: "agents", level: "write" }),
    );
    expect(order).toMatchObject({
      allow: false,
      code: FORBIDDEN,
      rule: POLICY_IDS.repliesOnly,
    });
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
    expect(takePolicyEvents()).toEqual([]);
  });

  // The cases of shared/api-token-limits.test.ts before slice 2, where the
  // area rule lived.
  test("route.area case by case: no limits, a route with no area, always, rooms only, read and write", () => {
    const readTasks: ApiTokenLimits = { areas: { tasks: "read" } };
    const writeTasks: ApiTokenLimits = { areas: { tasks: "write" } };
    const roomsOnly: ApiTokenLimits = { rooms: ["room-a"] };
    const cases: [
      string,
      ApiTokenLimits | undefined,
      RouteTokenArea | undefined,
      boolean,
    ][] = [
      ["no limits, no area", undefined, undefined, true],
      [
        "no limits, an area",
        undefined,
        { area: "environment", level: "write" },
        true,
      ],
      ["limited, no area", { areas: {} }, undefined, false],
      ["write tasks, no area", writeTasks, undefined, false],
      ["no areas held, always", { areas: {} }, "always", true],
      [
        "rooms only, environment write",
        roomsOnly,
        { area: "environment", level: "write" },
        true,
      ],
      [
        "no rooms, tasks read",
        { rooms: [] },
        { area: "tasks", level: "read" },
        true,
      ],
      ["rooms only, no area", roomsOnly, undefined, false],
      ["read tasks, read", readTasks, { area: "tasks", level: "read" }, true],
      [
        "read tasks, write",
        readTasks,
        { area: "tasks", level: "write" },
        false,
      ],
      ["write tasks, read", writeTasks, { area: "tasks", level: "read" }, true],
      [
        "write tasks, write",
        writeTasks,
        { area: "tasks", level: "write" },
        true,
      ],
      [
        "write tasks, pager read",
        writeTasks,
        { area: "pager", level: "read" },
        false,
      ],
    ];
    const got = cases.map(([label, limits, tokenArea]) => [
      label,
      decide(routeRequest("route.area", limits, tokenArea)).allow,
    ]);
    expect(got).toEqual(cases.map(([label, , , allowed]) => [label, allowed]));
    expect(takePolicyEvents()).toEqual([]);
  });

  // Tasks df0026db, 1e0d0e5f: a replies-only token never writes a full-access
  // area nor agent management (agents read that text as trusted, or take it
  // as an order), whatever its areas say. The
  // server lowers those writes before the facts (repliesOnlyLimits), so this
  // rule holds for facts that skip that. Both actions refuse it (the MCP tool
  // list and a chat command's areas offer no call that can never pass); an
  // area refusal still answers first.
  test("a replies-only token writes no full-access area and manages no agent: the rule names itself, after an area refusal", () => {
    const RULE = "replies-only-trusted-write";
    const noAreas = parseApiTokenLimits({ repliesOnly: true })!;
    const fullAreas = API_TOKEN_AREAS.filter((a) =>
      REPLIES_ONLY_READ_AREAS.has(a),
    );
    expect(fullAreas).toHaveLength(10);
    for (const area of fullAreas) {
      const write: RouteTokenArea = { area, level: "write" };
      const read: RouteTokenArea = { area, level: "read" };
      const withArea = parseApiTokenLimits({
        areas: { agents: "write", [area]: "write" },
        repliesOnly: true,
      })!;
      const readArea = parseApiTokenLimits({
        areas: { agents: "write", [area]: "read" },
        repliesOnly: true,
      })!;
      const plain = parseApiTokenLimits({
        areas: { agents: "write", [area]: "write" },
      })!;
      // The enabling condition: these areas let the write through.
      expect({ area, ok: todayAreaRule(withArea, write) }).toEqual({
        area,
        ok: true,
      });
      expect(todayAreaRule(noAreas, write)).toBe(true);
      for (const action of ["route.call", "route.area"] as const) {
        for (const limits of [withArea, noAreas]) {
          for (const heardFrom of [false, true])
            expect({
              area,
              action,
              limits,
              heardFrom,
              d: decide(routeRequest(action, limits, write, heardFrom)),
            }).toMatchObject({
              area,
              action,
              limits,
              heardFrom,
              d: { allow: false, rule: RULE },
            });
          expect({
            area,
            action,
            limits,
            read: decide(routeRequest(action, limits, read)).allow,
          }).toEqual({ area, action, limits, read: true });
        }
        // No write in its areas: the area refusal, which names no rule.
        expect({
          area,
          action,
          d: decide(routeRequest(action, readArea, write)),
        }).toMatchObject({ area, action, d: { allow: false, rule: null } });
        // The same areas without the switch write there.
        expect({
          area,
          action,
          allow: decide(routeRequest(action, plain, write)).allow,
        }).toEqual({ area, action, allow: true });
      }
    }
    // Areas outside the set: the switch takes no write there but an agent
    // write that is not a reply.
    for (const area of API_TOKEN_AREAS.filter(
      (a) => a !== "agents" && !REPLIES_ONLY_READ_AREAS.has(a),
    )) {
      const limits = parseApiTokenLimits({
        areas: { agents: "write", [area]: "write" },
        repliesOnly: true,
      })!;
      expect({
        area,
        allow: decide(
          routeRequest("route.call", limits, { area, level: "write" }),
        ).allow,
      }).toEqual({ area, allow: true });
    }
    expect(Object.values(POLICY_IDS)).toContain(RULE);
    expect(takePolicyEvents()).toEqual([]);
  });
});

// ---------------------------------------------------- agent.fit, agent.write

function fitOracle(
  sender: PackSender | null,
  target: FitTarget | null,
  self: boolean,
): boolean {
  return !sender || self || !target || todayFitsInside(sender, target);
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

describe("agent.fit, agent.write and label.text.plain: decide() gives today's rule", () => {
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
              const sender: PackSender = {
                agent,
                app: false,
                memberPack: false,
                areas,
                ceiling,
              };
              const fits = fitOracle(sender, target, false);
              const ctx = { self: false, reply: false, heardFrom: false };
              diffs.check(
                { action: "agent.fit", sender, target },
                decide(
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
            const sender: PackSender = {
              agent,
              app: false,
              memberPack: false,
              areas,
              ceiling: "privileged",
            };
            const fits = fitOracle(sender, target, false);
            for (const c of CONTEXTS)
              diffs.check(
                { action: "agent.write", sender, target, c },
                decide(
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
                decide(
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
              app: false,
              memberPack: false,
              areas,
              ...(rooms ? { rooms } : {}),
              ceiling: "privileged",
            };
            const target = targetAt(stop, roomId, managerRooms);
            const fits = fitOracle(sender, target, false);
            for (const c of [CONTEXTS[0]!, CONTEXTS[3]!])
              diffs.check(
                { sender, target, c },
                decide(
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
              decide(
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
    const tight: PackSender = {
      agent: true,
      app: false,
      memberPack: false,
      areas: {},
      ceiling: "chat",
    };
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
            decide(fitRequest("agent.fit", s, t, ctx)),
            fits,
          );
          diffs.check(
            { ...label, action: "agent.write" },
            decide(fitRequest("agent.write", s, t, ctx)),
            fits,
          );
          diffs.check(
            { ...label, action: "label.text.plain" },
            decide(fitRequest("label.text.plain", s, t, ctx)),
            !repliesOnlyToken && fits,
          );
        }
    }
    diffs.done(140);
  });
});

// ------------------------------------------------------------ agent.message

// Task 29e18ebc: an agent at Office, Folder or Web, whose manager has no pack
// that counts, writes first to each agent in the rooms that its manager
// reaches. Every other sender keeps the rule of agent.write.
function mayWriteFirst(sender: PackSender, roomReached: boolean): boolean {
  return (
    sender.agent &&
    !sender.app &&
    !sender.memberPack &&
    stopHasPack(sender.ceiling) &&
    roomReached
  );
}

describe("agent.message: agent.write, and the right of an agent with a pack to write first", () => {
  // The fixed grant, and a pack that fits nothing with tools.
  test.each([
    ["the fixed grant", grantAt("office").pack!.areas!],
    ["no areas", {}],
  ])("%s", (_name, areas) => {
    const diffs = new Diffs();
    let opened = 0;
    for (const agent of [false, true])
      for (const app of [false, true])
        for (const memberPack of [false, true])
          for (const ceiling of AGENT_ACCESS_STOPS) {
            const sender: PackSender = {
              agent,
              app,
              memberPack,
              areas,
              ceiling,
            };
            const s = senderFacts(sender);
            for (const stop of AGENT_ACCESS_STOPS) {
              const t = targetFacts(targetAt(stop));
              const fits = fitOracle(sender, targetAt(stop), false);
              const none = { self: false, reply: false, heardFrom: false };
              // The rules beside it do not read who the sender is.
              for (const action of ["agent.fit", "label.text.plain"] as const)
                diffs.check(
                  { action, sender, stop },
                  decide(fitRequest(action, s, t, none)),
                  fits,
                );
              for (const c of CONTEXTS) {
                const write = fits || (c.reply && c.heardFrom);
                diffs.check(
                  { action: "agent.write", sender, stop, c },
                  decide(
                    fitRequest("agent.write", s, t, { self: false, ...c }),
                  ),
                  write,
                );
                for (const roomReached of [false, true]) {
                  const want = write || mayWriteFirst(sender, roomReached);
                  if (want && !write) opened += 1;
                  diffs.check(
                    { action: "agent.message", sender, stop, c, roomReached },
                    decide(
                      messageRequest(s, t, { self: false, ...c, roomReached }),
                    ),
                    want,
                  );
                }
              }
            }
          }
    diffs.done(3_000);
    // The enabling condition: the grid has requests that only the new right
    // lets through.
    expect(opened).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------- agent.place

// agentStopRefusal before the policy core: a member whose pack sets an agent
// ceiling places no agent above it.
function todayPlaceAllowed(
  manager: Pick<UserRecord, "role" | "pack"> | null | undefined,
  stop: AgentAccess,
): boolean {
  const ceiling =
    manager?.role === "member" ? manager.pack?.agentCeiling : undefined;
  return !ceiling || stopIncludes(ceiling, stop);
}

describe("agent.place: decide() gives today's ceiling rule", () => {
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
          decide(placeRequest(manager, stop)),
          todayPlaceAllowed(manager, stop),
        );
    diffs.done(48);
  });
});

// ----------------------------------------------------------------- labels

// message-queue.ts agentSenderTrust, as of main 8e87bbdeb: the sender's live
// token (getAgentTokenIdentity) and the receiver's manager.
// `killed` (task 29e18ebc): with no live token, the access that the sender had
// when it was killed.
function todayTrust(
  sender: {
    userId: string | null;
    privileged: boolean;
    access: AgentAccess;
  } | null,
  receiverUserId: string | null | undefined,
  killed: { access: AgentAccess } | null = null,
): AgentSenderTrust | undefined {
  const access = (sender ?? killed)?.access;
  if (access && belowStandard(access)) return "limited";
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
    const senders = [
      ...tokens.map((token) => ({ token, killed: null })),
      ...AGENT_ACCESS_STOPS.map((access) => ({
        token: null,
        killed: { access },
      })),
    ];
    const wrong: string[] = [];
    let count = 0;
    for (const { token, killed } of senders)
      for (const receiver of [null, undefined, "u1", "u2"]) {
        count += 1;
        const got = agentSenderLabel(
          agentSenderFacts(token, killed),
          receiverFacts(receiver),
        );
        const want = todayTrust(token, receiver, killed);
        if (got !== want)
          wrong.push(
            `${JSON.stringify({ token, killed, receiver })}: ${got} != ${want}`,
          );
      }
    expect(count).toBe(172);
    expect(wrong).toEqual([]);
    expect(cedarLoaded()).toBe(true);
    expect(takePolicyEvents()).toEqual([]);
  });

  test("Cedar decides the label: a rule set that denies every label gives the floor, limited", () => {
    const privilegedSender = agentSenderFacts({
      userId: "u1",
      privileged: true,
      access: "privileged",
    });
    // Enabling condition: the shipped rules give this sender the top label.
    expect(agentSenderLabel(privilegedSender, receiverFacts("u1"))).toBe(
      "same-manager-privileged",
    );
    plant(
      `${shippedPolicyText()}\n@id("planted-deny-all")\nforbid (principal, action, resource);\n`,
    );
    expect(agentSenderLabel(privilegedSender, receiverFacts("u1"))).toBe(
      "limited",
    );
    // An ordinary forbid is no policy event.
    expect(takePolicyEvents()).toEqual([]);
  });
});

// ------------------------------------------------------------ text marks

// Today's data marks on text an identity writes for agents to read, as of
// main 1ec1b037b: writesAsData of server/identity/agent-fit.ts (a board task,
// a room chat or 1:1 chat post) and runMessageIsData of
// server/routes/handlers/cron.ts (a schedule run message). true = the text is
// data. packSenderOf is the live one: it is the loader's input, not the rule.
function todayWritesAsData(identity: Identity): boolean {
  if (identity.apiTokenLimits?.repliesOnly === true) return true;
  if (
    identity.scope === "agent" &&
    identity.agentAccess !== undefined &&
    belowStandard(identity.agentAccess)
  )
    return true;
  return packSenderOf(identity) !== null;
}
function todayRunMessageIsData(identity: Identity): boolean {
  if (identity.scope === "user") return false;
  if (identity.scope === "api")
    return identity.apiTokenLimits?.repliesOnly === true;
  return true;
}

const WRITER_SCOPES = ["user", "api", "agent", "cron-run", "app"] as const;

// The loader's input for `identity`, as writesAsData and runMessageIsData
// pass it (facts.ts writerFacts).
function writerOf(identity: Identity): WriterFacts {
  return writerFacts({
    scope: identity.scope,
    repliesOnly: identity.apiTokenLimits?.repliesOnly === true,
    agentAccess: identity.agentAccess,
    sender: packSenderOf(identity),
  });
}

// Every identity shape the two marks can see: each scope, with no limits,
// replies-only limits, areas that count for the pack rule (tasks write, and
// no area at all as an agent at chat has), areas that do not (files write),
// for an agent each stop or none (only an agent token carries a stop; the
// Writer fact grid below covers a stop on any scope), and a member with no pack or a pack at each
// member ceiling (or one that does not count), cut as the auth middleware
// cuts it (withMemberPack).
function writerIdentities(): Identity[] {
  const limitsShapes: (ApiTokenLimits | undefined)[] = [
    undefined,
    parseApiTokenLimits({ repliesOnly: true })!,
    parseApiTokenLimits({ areas: { tasks: "write" } })!,
    parseApiTokenLimits({ areas: { tasks: "write" }, repliesOnly: true })!,
    parseApiTokenLimits({ areas: { files: "write" } })!,
    { areas: {} },
  ];
  const packs: (MemberPack | undefined)[] = [
    undefined,
    ...MEMBER_CEILING_STOPS.map((agentCeiling): MemberPack => ({
      areas: { tasks: "write" },
      agentCeiling,
    })),
    { areas: { files: "write" }, agentCeiling: "office" },
  ];
  const out: Identity[] = [];
  for (const scope of WRITER_SCOPES)
    for (const limits of limitsShapes)
      for (const access of scope === "agent"
        ? [undefined, ...AGENT_ACCESS_STOPS]
        : [undefined])
        for (const pack of packs) {
          const user = {
            id: "u1",
            role: "member",
            allowedRooms: [],
            ...(pack ? { pack } : {}),
          } as unknown as UserRecord;
          out.push(
            withMemberPack(
              {
                scope,
                userId: "u1",
                role: "member",
                capabilities: [],
                ...(limits ? { apiTokenLimits: limits } : {}),
                ...(access ? { agentAccess: access } : {}),
              },
              (id) => (id === "u1" ? user : undefined),
            ),
          );
        }
  return out;
}

describe("label.shared.plain and label.run.plain: the data marks on text an identity writes", () => {
  test("every identity shape: writesAsData and both decisions give today's marks", () => {
    const identities = writerIdentities();
    const wrong: string[] = [];
    // Enabling condition: the grid reaches both answers of both marks.
    const seen = new Set<string>();
    for (const identity of identities) {
      const shown = JSON.stringify(identity);
      const shared = todayWritesAsData(identity);
      const run = todayRunMessageIsData(identity);
      seen.add(`shared ${shared}`);
      seen.add(`run ${run}`);
      if (writesAsData(identity) !== shared)
        wrong.push(`writesAsData ${!shared}: ${shown}`);
      const facts = writerOf(identity);
      for (const [action, data] of [
        ["label.shared.plain", shared],
        ["label.run.plain", run],
      ] as const) {
        const got = decide(writerRequest(action, facts));
        if (got.allow === data || (!got.allow && got.code !== FORBIDDEN))
          wrong.push(`${action} ${JSON.stringify(got)}: ${shown}`);
      }
    }
    expect(identities.length).toBe(
      (4 + 7) * 6 * (MEMBER_CEILING_STOPS.length + 2),
    );
    expect([...seen].sort()).toEqual([
      "run false",
      "run true",
      "shared false",
      "shared true",
    ]);
    expect(wrong.slice(0, 20)).toEqual([]);
    expect(cedarLoaded()).toBe(true);
    expect(takePolicyEvents()).toEqual([]);
  });

  // The rule over every Writer fact, written from the design: shared text is
  // plain unless the writer is a replies-only token, an agent below Standard
  // (rank 4) or a writer with a pack that counts; a run message is plain only
  // from a member at the keyboard or an API token that is not replies-only.
  test("every Writer fact: the designed rule, and a shared-text deny with one reason names its forbid", () => {
    const diffs = new Diffs();
    const named: string[] = [];
    for (const scope of WRITER_SCOPES)
      for (const repliesOnly of [false, true])
        for (let stopRank = 0; stopRank <= 5; stopRank++)
          for (const packCounts of [false, true]) {
            const facts: WriterFacts = {
              scope,
              repliesOnly,
              stopRank,
              packCounts,
            };
            const reasons = [
              ...(repliesOnly ? [POLICY_IDS.sharedRepliesOnly] : []),
              ...(scope === "agent" && stopRank < 4
                ? [POLICY_IDS.sharedBelowStandard]
                : []),
              ...(packCounts ? [POLICY_IDS.sharedPack] : []),
            ];
            const shared = decide(writerRequest("label.shared.plain", facts));
            diffs.check(
              ["label.shared.plain", facts],
              shared,
              reasons.length === 0,
            );
            if (
              reasons.length === 1 &&
              !shared.allow &&
              shared.rule !== reasons[0]
            )
              named.push(
                `${shared.rule} != ${reasons[0]}: ${JSON.stringify(facts)}`,
              );
            diffs.check(
              ["label.run.plain", facts],
              decide(writerRequest("label.run.plain", facts)),
              scope === "user" || (scope === "api" && !repliesOnly),
            );
          }
    expect(named).toEqual([]);
    diffs.done(240);
  });

  test("the loader: an agent with no stop is at Standard; a writer with no pack that counts has packCounts false", () => {
    const sender = packSenderOf({
      scope: "api",
      userId: "u1",
      role: "member",
      capabilities: [],
      apiTokenLimits: parseApiTokenLimits({ areas: { tasks: "write" } })!,
    });
    // Enabling condition: tasks write counts for the pack rule.
    expect(sender).not.toBeNull();
    expect(
      writerFacts({
        scope: "agent",
        repliesOnly: false,
        agentAccess: undefined,
        sender: null,
      }),
    ).toEqual({
      scope: "agent",
      repliesOnly: false,
      stopRank: AGENT_ACCESS_STOPS.indexOf("standard"),
      packCounts: false,
    });
    expect(
      writerFacts({
        scope: "api",
        repliesOnly: true,
        agentAccess: "office",
        sender,
      }),
    ).toEqual({
      scope: "api",
      repliesOnly: true,
      stopRank: AGENT_ACCESS_STOPS.indexOf("office"),
      packCounts: true,
    });
  });
});

// --------------------------------------------------------- Cedar decides

// A token-free call: the shipped rules allow it (no-limits). Built when a
// test runs.
const noLimitsCall = (): PolicyRequest =>
  routeRequest("route.call", undefined, { area: "logs", level: "read" });

const DENY_ALL = `\n@id("planted-deny-all")\nforbid (principal, action, resource);\n`;

// The console.error lines of `fn`, joined.
function errorLines(fn: () => void): { calls: number; text: string } {
  const error = spyOn(console, "error").mockImplementation(() => {});
  try {
    fn();
    return {
      calls: error.mock.calls.length,
      text: error.mock.calls.map((args) => args.join(" ")).join("\n"),
    };
  } finally {
    error.mockRestore();
  }
}

describe("Cedar decides", () => {
  test("a forbid in the Cedar rules refuses what no TS rule would: an ordinary refusal that names the forbid", () => {
    expect(decide(noLimitsCall())).toEqual({
      allow: true,
      rules: [POLICY_IDS.noLimits],
    });
    plant(`${shippedPolicyText()}${DENY_ALL}`);
    expect(decide(noLimitsCall())).toEqual({
      allow: false,
      code: FORBIDDEN,
      rule: "planted-deny-all",
    });
    expect(takePolicyEvents()).toEqual([]);
  });

  test("the answer does not depend on Cedar's reason order: sorted permits, the first forbid in sorted order", () => {
    // Planted ids that sort before and after the shipped ones, written in
    // the other order.
    plant(
      `${shippedPolicyText()}
@id("zzz-planted-permit")
permit (principal, action == Action::"route.call", resource);
@id("aaa-planted-permit")
permit (principal, action == Action::"route.call", resource);
@id("zzz-planted-forbid")
forbid (principal, action == Action::"route.area", resource);
@id("aaa-planted-forbid")
forbid (principal, action == Action::"route.area", resource);
`,
    );
    expect(decide(noLimitsCall())).toEqual({
      allow: true,
      rules: ["aaa-planted-permit", POLICY_IDS.noLimits, "zzz-planted-permit"],
    });
    expect(
      decide(
        routeRequest("route.area", undefined, { area: "logs", level: "read" }),
      ),
    ).toEqual({ allow: false, code: FORBIDDEN, rule: "aaa-planted-forbid" });
    expect(takePolicyEvents()).toEqual([]);
  });

  test("a facts-invalid forbid wins over another forbid beside it, whatever their order", () => {
    plant(
      `${shippedPolicyText()}\n@id("aaa-planted-forbid")\nforbid (principal, action, resource);\n`,
    );
    const limits = parseApiTokenLimits({ areas: { logs: "read" } })!;
    const req: PolicyRequest = {
      action: "route.call",
      principal: {
        ...callerFacts(limits),
        lv: { ...callerFacts(limits).lv, logs: 3 as 2 },
      },
      resource: routeFacts({ area: "logs", level: "read" }),
      context: { heardFrom: false },
    };
    // Enabling condition: both forbids fire.
    expect([...cedarDecide(req).reasons].sort()).toEqual([
      "aaa-planted-forbid",
      POLICY_IDS.routeFactsInvalid,
    ]);
    let d: Decision | undefined;
    errorLines(() => {
      d = decide(req);
    });
    expect(d).toEqual({
      allow: false,
      code: POLICY_FACTS_INVALID,
      rule: POLICY_IDS.routeFactsInvalid,
    });
    expect(takePolicyEvents().map((e) => [e.kind, e.action])).toEqual([
      ["facts-invalid", "route.call"],
    ]);
  });

  test("an allow that comes with a Cedar evaluation error is a deny: Cedar skips a policy that errors, and a skipped forbid would open the gate", () => {
    // Overflows for any level above 0.
    plant(
      `${shippedPolicyText()}\n@id("planted-overflow")\nforbid (principal is Caller, action == Action::"route.call", resource)\nwhen { principal.lv.logs + 9223372036854775807 > 0 };\n`,
    );
    const limits = parseApiTokenLimits({ areas: { logs: "read" } })!;
    const req = routeRequest("route.call", limits, {
      area: "logs",
      level: "read",
    });
    // Enabling condition: Cedar allows (the forbid is skipped) and reports
    // the error.
    const raw = cedarDecide(req);
    expect(raw.allow).toBe(true);
    expect(raw.errors.length).toBeGreaterThan(0);
    let d: Decision | undefined;
    const log = errorLines(() => {
      d = decide(req);
      d = decide(req);
    });
    expect(d).toMatchObject({ allow: false, code: POLICY_ENGINE_ERROR });
    // Logged once per key, and the line names the code.
    expect(log.calls).toBe(1);
    expect(log.text).toContain(POLICY_ENGINE_ERROR);
    const events: PolicyEvent[] = takePolicyEvents();
    expect(events.length).toBeGreaterThan(0);
    expect(
      events.every(
        (e) => e.kind === "engine-error" && e.action === "route.call",
      ),
    ).toBe(true);
  });

  test("with no rule set loaded, every family fails closed with policy_engine_error, and the core does not load it again", () => {
    // Enabling condition: each request is allowed with the shipped set.
    const requests: PolicyRequest[] = [
      noLimitsCall(),
      routeRequest("route.area", undefined, { area: "logs", level: "read" }),
      fitRequest("agent.fit", senderFacts(null), targetFacts(null), {
        self: false,
        reply: false,
        heardFrom: false,
      }),
      fitRequest("agent.write", senderFacts(null), targetFacts(null), {
        self: false,
        reply: false,
        heardFrom: false,
      }),
      fitRequest("label.text.plain", senderFacts(null), targetFacts(null), {
        self: false,
        reply: false,
        heardFrom: false,
      }),
      messageRequest(senderFacts(null), targetFacts(null), {
        self: false,
        reply: false,
        heardFrom: false,
        roomReached: false,
      }),
      placeRequest(null, "office"),
      {
        action: "label.agent.plain",
        principal: agentSenderFacts(null),
        resource: receiverFacts(null),
        context: {},
      },
    ];
    expect(requests.map((r) => decide(r).allow)).toEqual(
      requests.map(() => true),
    );
    expect(agentStopRefusal(null, "office")).toBe(false);
    unload();
    let decisions: Decision[] = [];
    let label: AgentSenderTrust | undefined;
    let refused = false;
    const log = errorLines(() => {
      decisions = requests.map((r) => decide(r));
      label = agentSenderLabel(agentSenderFacts(null), receiverFacts(null));
      refused = agentStopRefusal(null, "office");
      // A second round: still no set (no lazy load after the unload).
      decisions.push(decide(noLimitsCall()));
    });
    expect(cedarLoaded()).toBe(false);
    expect(decisions.map((d) => [d.allow, d.allow ? null : d.code])).toEqual(
      decisions.map(() => [false, POLICY_ENGINE_ERROR]),
    );
    // The label falls to the floor; the placement is refused.
    expect(label).toBe("limited");
    expect(refused).toBe(true);
    expect(log.text).toContain(POLICY_ENGINE_ERROR);
    const events = takePolicyEvents();
    expect(new Set(events.map((e) => e.kind))).toEqual(
      new Set(["engine-error"]),
    );
    expect(new Set(events.map((e) => e.action))).toEqual(
      new Set(
        requests
          .map((r) => r.action)
          .concat([
            "label.agent.sameManager",
            "label.agent.sameManagerPrivileged",
          ]),
      ),
    );
    // The shipped set back, the same request is allowed again.
    restoreShippedCedarPolicies();
    expect(decide(noLimitsCall()).allow).toBe(true);
  });

  test("with no rule set loaded, a member's shared text and run messages are data: the marks fail closed", () => {
    const member: Identity = {
      scope: "user",
      userId: "u1",
      role: "owner",
      capabilities: [],
    };
    // Enabling condition: with the shipped rules both are plain.
    expect([writesAsData(member), runMessageIsData(member)]).toEqual([
      false,
      false,
    ]);
    unload();
    let marks: boolean[] = [];
    errorLines(() => {
      marks = [writesAsData(member), runMessageIsData(member)];
    });
    expect(marks).toEqual([true, true]);
    expect(takePolicyEvents().map((e) => [e.kind, e.action])).toEqual([
      ["engine-error", "label.shared.plain"],
      ["engine-error", "label.run.plain"],
    ]);
  });

  test("a process that is not a test loads the rules at its first decision", () => {
    const dir = mkdtempSync(join(tmpdir(), "policy-lazy-"));
    try {
      const file = join(dir, "first-decision.ts");
      const core = new URL("./core.ts", import.meta.url).pathname;
      const facts = new URL("./facts.ts", import.meta.url).pathname;
      writeFileSync(
        file,
        `import { decide } from ${JSON.stringify(core)};
import { routeRequest } from ${JSON.stringify(facts)};
const d = decide(routeRequest("route.call", undefined, { area: "logs", level: "read" }));
console.log(JSON.stringify({ env: process.env.NODE_ENV ?? null, d }));
`,
      );
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([key]) => key !== "NODE_ENV"),
      );
      const run = Bun.spawnSync(["bun", file], {
        cwd: dir,
        env,
        stdout: "pipe",
        stderr: "pipe",
      });
      const out = run.stdout.toString().trim().split("\n").pop() ?? "";
      expect({ exit: run.exitCode, stderr: run.stderr.toString() }).toEqual({
        exit: 0,
        stderr: "",
      });
      const { env: childEnv, d } = JSON.parse(out) as {
        env: string | null;
        d: Decision;
      };
      // Enabling condition: the child is not a test process.
      expect(childEnv).not.toBe("test");
      expect(d).toEqual({ allow: true, rules: [POLICY_IDS.noLimits] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test("onDecision sees each decision with its answer until it unsubscribes", () => {
    const call = noLimitsCall();
    const seen: [PolicyRequest, unknown][] = [];
    const off = onDecision((req, d) => seen.push([req, d]));
    const d = decide(call);
    off();
    decide(call);
    expect(seen).toEqual([[call, d]]);
    expect(takePolicyEvents()).toEqual([]);
  });
});

// ------------------------------------------------------------ facts-invalid

describe("facts-invalid: facts no office holds", () => {
  // Built inside each test: the loader runs only once the case runs.
  const logsRead = () => parseApiTokenLimits({ areas: { logs: "read" } })!;
  const invalid: [string, string, () => PolicyRequest][] = [
    [
      "route: a level of 3",
      POLICY_IDS.routeFactsInvalid,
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
      POLICY_IDS.fitFactsInvalid,
      () => ({
        action: "agent.fit",
        principal: senderFacts({
          agent: false,
          app: false,
          memberPack: false,
          areas: {},
          ceiling: "office",
        }),
        resource: { ...targetFacts(targetAt("office")), stopRank: 7 },
        context: { self: false, reply: false, heardFrom: false },
      }),
    ],
    [
      "message: a stop rank of 7, from an agent that may write first",
      POLICY_IDS.fitFactsInvalid,
      () =>
        messageRequest(
          senderFacts({
            agent: true,
            app: false,
            memberPack: false,
            areas: {},
            ceiling: "office",
          }),
          { ...targetFacts(targetAt("office")), stopRank: 7 },
          { self: false, reply: false, heardFrom: false, roomReached: true },
        ),
    ],
    [
      "place: a stop rank of 6",
      POLICY_IDS.placeFactsInvalid,
      () =>
        ({
          ...placeRequest(null, "office"),
          resource: { stopRank: 6 },
        }) as PolicyRequest,
    ],
    [
      "label: a stop rank of -1",
      POLICY_IDS.labelFactsInvalid,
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
    // Each writer below is plain by the permits alone (a member with no pack).
    [
      "writer: a scope no identity has",
      POLICY_IDS.writerFactsInvalid,
      () => ({
        action: "label.shared.plain",
        principal: {
          scope: "robot",
          repliesOnly: false,
          stopRank: 4,
          packCounts: false,
        },
        resource: {},
        context: {},
      }),
    ],
    [
      "writer: a stop rank of 6",
      POLICY_IDS.writerFactsInvalid,
      () => ({
        action: "label.run.plain",
        principal: {
          scope: "user",
          repliesOnly: false,
          stopRank: 6,
          packCounts: false,
        },
        resource: {},
        context: {},
      }),
    ],
  ];

  test.each(invalid)(
    "%s: a deny with policy_facts_invalid that names the facts-invalid rule, recorded as its own kind and logged",
    (_name, id, build) => {
      const req = build();
      let d: Decision | undefined;
      const log = errorLines(() => {
        d = decide(req);
      });
      expect(d).toEqual({ allow: false, code: POLICY_FACTS_INVALID, rule: id });
      // The code is a protocol value: the log names it.
      expect(log.text).toContain(POLICY_FACTS_INVALID);
      expect(takePolicyEvents().map((e) => [e.kind, e.action])).toEqual([
        ["facts-invalid", req.action],
      ]);
    },
  );

  // Its own case: the log line of a scope no identity has, on the same
  // action, is logged once per rule set, so this one need not log.
  test("writer: a stop rank of -1 is a deny with policy_facts_invalid, recorded as its own kind", () => {
    let d: Decision | undefined;
    errorLines(() => {
      d = decide({
        action: "label.shared.plain",
        principal: {
          scope: "user",
          repliesOnly: false,
          stopRank: -1,
          packCounts: false,
        },
        resource: {},
        context: {},
      });
    });
    expect(d).toEqual({
      allow: false,
      code: POLICY_FACTS_INVALID,
      rule: POLICY_IDS.writerFactsInvalid,
    });
    expect(takePolicyEvents().map((e) => [e.kind, e.action])).toEqual([
      ["facts-invalid", "label.shared.plain"],
    ]);
  });

  test("a label whose facts no office holds falls to limited, where the permits alone would give the top label", () => {
    const sender = {
      ...agentSenderFacts({
        userId: "u1",
        privileged: true,
        access: "privileged",
      }),
      stopRank: 9,
    };
    let label: AgentSenderTrust | undefined;
    errorLines(() => {
      label = agentSenderLabel(sender, receiverFacts("u1"));
    });
    expect(label).toBe("limited");
    const events = takePolicyEvents();
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((e) => e.kind === "facts-invalid")).toBe(true);
  });
});

// ----------------------------------------------------------- the rule files

describe("the rule files", () => {
  test("the schema's Levels record has exactly the token areas", () => {
    const block = /type\s+Levels\s*=\s*\{([^}]*)\}/.exec(shippedSchemaText());
    expect(block).not.toBeNull();
    const keys = [...block![1]!.matchAll(/(\w+)\s*:/g)].map((m) => m[1]);
    expect([...keys].sort()).toEqual([...API_TOKEN_AREAS].sort());
  });

  test("every action is in the schema, and every policy id the core names is a Cedar policy id", () => {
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
