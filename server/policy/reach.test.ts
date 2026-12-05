// Row 6 of the policy core (task 00d83732 slice 7): member reach in Cedar
// (rules/reach.cedar, facts from reach.ts) beside the TS rule of
// identity/member-reach.ts, which still decides.
//
// The grid runs every row kind on a fake office and compares the Cedar
// decision on the loader's facts with the live TS answer; a short spec table
// pins the security cells on their own, so a change to both sides at once is
// still seen. The loader's lookups are checked against the TS rule's
// conditions: an office with no isolated member makes no lookup beyond the
// actor's own, and the agent-history parse runs only for a revive.
//
// The office: alice, carol and dave have their own OS user (alice and carol
// share one), bob has none. Each manages "<name>-agent"; "unmanaged-agent"
// has no manager; "gone" is no live agent. Killed agents: "alice-killed",
// "dave-killed".

import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { GuardDeps } from "../identity/guards.ts";
import type { Identity } from "../identity/index.ts";
import {
  agentReachRefusal,
  memberReachRefusal,
  promptAnswerRefusal,
  reachRuleRefusal,
  type ReachRule,
} from "../identity/member-reach.ts";
import {
  loadCedarPolicies,
  restoreShippedCedarPolicies,
  setCedarPoliciesForTest,
  shippedPolicyText,
} from "./cedar.ts";
import { decide } from "./core.ts";
import { takePolicyEvents } from "./policy-events.ts";
import { loadPromptAnswerFacts, loadReachFacts } from "./reach.ts";

beforeAll(() => {
  loadCedarPolicies();
}, 30_000);

let planted = false;
afterEach(() => {
  if (planted) restoreShippedCedarPolicies();
  planted = false;
});

const MANAGER: Record<string, string | null> = {
  "alice-agent": "alice",
  "bob-agent": "bob",
  "carol-agent": "carol",
  "dave-agent": "dave",
  "unmanaged-agent": null,
};
const KILLED: Record<string, string> = {
  "alice-killed": "alice",
  "dave-killed": "dave",
};
const ISOLATED = new Set(["alice", "carol", "dave"]);
const SAME_OS_USER = [["alice", "carol"]];

type Call = string;

// A fake office that logs each lookup as "name(arg,...)".
function office(log: Call[] = []): GuardDeps {
  return {
    roomIdForAgent: (id: string) => {
      log.push(`roomIdForAgent(${id})`);
      return id in MANAGER ? "room-1" : null;
    },
    agentManagerUserId: (id: string) => {
      log.push(`agentManagerUserId(${id})`);
      return MANAGER[id] ?? null;
    },
    killedAgentManagerUserId: (id: string) => {
      log.push(`killedAgentManagerUserId(${id})`);
      return KILLED[id] ?? null;
    },
    memberIsolated: (userId: string) => {
      log.push(`memberIsolated(${userId})`);
      return ISOLATED.has(userId);
    },
    sameMemberOsUser: (a: string, b: string) => {
      log.push(`sameMemberOsUser(${a},${b})`);
      return SAME_OS_USER.some(
        ([x, y]) => (a === x && b === y) || (a === y && b === x),
      );
    },
  } as unknown as GuardDeps;
}

const user = (userId: string): Identity =>
  ({ scope: "user", userId, role: "member", capabilities: [] }) as Identity;
const api = (userId: string): Identity =>
  ({ scope: "api", userId, role: "member", capabilities: [] }) as Identity;
const agentToken = (agentId: string, spawnedBy: string | null): Identity =>
  ({
    scope: "agent",
    userId: spawnedBy,
    agentId,
    role: "member",
    capabilities: [],
  }) as Identity;
const cronRun = (userId: string | null): Identity =>
  ({ scope: "cron-run", userId, role: "member", capabilities: [] }) as Identity;
const app = (userId: string | null): Identity =>
  ({ scope: "app", userId, role: "member", capabilities: [] }) as Identity;

// Each actor with the facts the TS gives it.
const ACTORS: { name: string; identity: Identity; isolated: boolean }[] = [
  { name: "alice", identity: user("alice"), isolated: true },
  { name: "carol", identity: user("carol"), isolated: true },
  { name: "bob", identity: user("bob"), isolated: false },
  { name: "alice's token", identity: api("alice"), isolated: true },
  { name: "bob's token", identity: api("bob"), isolated: false },
  // Acts for alice (its current manager), spawned by bob.
  {
    name: "alice-agent spawned by bob",
    identity: agentToken("alice-agent", "bob"),
    isolated: true,
  },
  // Acts for bob, spawned by alice.
  {
    name: "bob-agent spawned by alice",
    identity: agentToken("bob-agent", "alice"),
    isolated: false,
  },
  // A gone agent: refused (unresolved) only when its spawner is isolated.
  {
    name: "gone agent of alice",
    identity: agentToken("gone", "alice"),
    isolated: true,
  },
  {
    name: "gone agent of bob",
    identity: agentToken("gone", "bob"),
    isolated: false,
  },
  {
    name: "unmanaged agent",
    identity: agentToken("unmanaged-agent", "alice"),
    isolated: false,
  },
  { name: "office job", identity: cronRun(null), isolated: false },
  { name: "alice's job", identity: cronRun("alice"), isolated: true },
  { name: "alice's app", identity: app("alice"), isolated: true },
  { name: "office app", identity: app(null), isolated: false },
];

const AGENT_IDS = [
  "alice-agent",
  "bob-agent",
  "carol-agent",
  "dave-agent",
  "unmanaged-agent",
  "gone",
  "",
];

const BODIES: { name: string; body: unknown }[] = [
  { name: "no body", body: undefined },
  { name: "null", body: null },
  { name: "{}", body: {} },
  { name: "{name}", body: { name: "x" } },
  { name: "{name,outfit}", body: { name: "x", outfit: {} } },
  { name: "{name,cwd}", body: { name: "x", cwd: "/srv" } },
  { name: "{cwd}", body: { cwd: "/srv" } },
  { name: "{permissionMode}", body: { permissionMode: "bypass" } },
  { name: "array", body: ["x"] },
  { name: "string", body: "cwd" },
];

interface Cell {
  name: string;
  actor: (typeof ACTORS)[number];
  rule: ReachRule | undefined;
  params: Record<string, string | undefined>;
  body: unknown;
  opId?: string;
}

const AGENT_FIELDS: ReachRule = {
  kind: "agentFields",
  param: "id",
  open: ["outfit", "name"],
};

// Every row kind with the inputs it reads. The agent rows read one param,
// so the other carries a different agent (a loader that reads the wrong
// param flips the answer).
function cells(): Cell[] {
  const out: Cell[] = [];
  for (const actor of ACTORS) {
    const add = (c: Omit<Cell, "actor" | "name">, what: string) =>
      out.push({ ...c, actor, name: `${actor.name} / ${what}` });
    const other = (id: string) =>
      id === "dave-agent" ? "alice-agent" : "dave-agent";
    for (const id of AGENT_IDS) {
      add(
        {
          rule: { kind: "agent", param: "id" },
          params: { id, agentId: other(id) },
          body: undefined,
        },
        `agent(id=${id})`,
      );
      add(
        {
          rule: { kind: "agent", param: "agentId" },
          params: { agentId: id, id: other(id) },
          body: undefined,
        },
        `agent(agentId=${id})`,
      );
      for (const { name, body } of BODIES)
        add(
          {
            rule: AGENT_FIELDS,
            params: { id, agentId: other(id) },
            body,
            opId: "agents.update",
          },
          `agentFields(id=${id}, ${name})`,
        );
    }
    for (const id of ["alice-killed", "dave-killed", "unknown", "alice-agent"])
      for (const opId of ["agents.spawn", "agents.revive", undefined])
        add(
          { rule: { kind: "result" }, params: { id }, body: {}, opId },
          `result(${opId ?? "no opId"}, id=${id})`,
        );
    for (const { name, body } of BODIES)
      add(
        { rule: { kind: "roomCwd" }, params: {}, body, opId: "rooms.rename" },
        `roomCwd(${name})`,
      );
    add({ rule: { kind: "owners" }, params: {}, body: undefined }, "owners");
    add(
      {
        rule: { kind: "refuse", reason: "r", message: "m" },
        params: {},
        body: undefined,
      },
      "refuse",
    );
    add({ rule: { kind: "open", reason: "r" }, params: {}, body: {} }, "open");
    add({ rule: undefined, params: {}, body: {} }, "no row");
  }
  return out;
}

const CELLS = cells();

function cedarAllows(c: Cell): ReturnType<typeof decide> {
  return decide(
    loadReachFacts(
      c.actor.identity,
      c.rule,
      c.params,
      c.body,
      office(),
      c.opId,
    ),
  );
}

function tsAllows(c: Cell): boolean {
  return (
    reachRuleRefusal(
      c.rule,
      c.actor.identity,
      c.params,
      c.body,
      office(),
      c.opId,
    ) === null
  );
}

const kindOf = (c: Cell) => c.rule?.kind ?? "none";

describe("reach.call: Cedar on the loader's facts", () => {
  // MUTANT: drop reach-own-agent's same-OS-user arm, or read
  // principal.userId for member in reach-result, or containsAll the other
  // way round in reach-open-fields (each dies on the mismatch list).
  test("decides as the TS rule on every cell of the grid", () => {
    const mismatches: string[] = [];
    const answers = new Map<string, Set<boolean>>();
    for (const c of CELLS) {
      const ts = tsAllows(c);
      const cedar = cedarAllows(c);
      if (!cedar.allow)
        expect({ cell: c.name, code: cedar.code }).toEqual({
          cell: c.name,
          code: "forbidden",
        });
      if (cedar.allow !== ts)
        mismatches.push(`${c.name}: TS ${ts}, Cedar ${cedar.allow}`);
      const key = `${kindOf(c)} ${c.actor.isolated ? "isolated" : "not isolated"}`;
      answers.set(key, (answers.get(key) ?? new Set()).add(ts));
    }
    expect(mismatches).toEqual([]);
    // The grid reaches both answers on every gated row for an isolated
    // actor, and only allow for one that is not.
    for (const kind of ["agent", "agentFields", "result", "roomCwd"])
      expect([kind, [...answers.get(`${kind} isolated`)!].sort()]).toEqual([
        kind,
        [false, true],
      ]);
    for (const kind of ["owners", "refuse", "none"])
      expect([kind, [...answers.get(`${kind} isolated`)!]]).toEqual([
        kind,
        [false],
      ]);
    for (const [key, set] of answers)
      if (key.endsWith(" not isolated"))
        expect([key, [...set]]).toEqual([key, [true]]);
    // With the shadow wired, every TS call above also ran Cedar beside it.
    expect(takePolicyEvents()).toEqual([]);
  });

  // The security cells, independent of the TS rule. MUTANT: a rule edit
  // that changes TS and Cedar together.
  test("the spec cells", () => {
    const allow = (
      actor: Identity,
      rule: ReachRule | undefined,
      params: Record<string, string>,
      body: unknown,
      opId?: string,
    ) =>
      decide(loadReachFacts(actor, rule, params, body, office(), opId)).allow;
    const agent: ReachRule = { kind: "agent", param: "id" };
    const result: ReachRule = { kind: "result" };
    const alice = user("alice");
    // Agent rows: own, same OS user; not another's, unmanaged or gone.
    expect(allow(alice, agent, { id: "alice-agent" }, undefined)).toBe(true);
    expect(allow(alice, agent, { id: "carol-agent" }, undefined)).toBe(true);
    expect(allow(alice, agent, { id: "dave-agent" }, undefined)).toBe(false);
    expect(allow(alice, agent, { id: "bob-agent" }, undefined)).toBe(false);
    expect(allow(alice, agent, { id: "unmanaged-agent" }, undefined)).toBe(
      false,
    );
    expect(allow(alice, agent, { id: "gone" }, undefined)).toBe(false);
    // agentFields on another's agent: only the open keys.
    const dave = { id: "dave-agent" };
    expect(allow(alice, AGENT_FIELDS, dave, { name: "x" })).toBe(true);
    expect(allow(alice, AGENT_FIELDS, dave, { name: "x", cwd: "/" })).toBe(
      false,
    );
    expect(allow(alice, AGENT_FIELDS, dave, ["x"])).toBe(false);
    // Spawn and revive: only an agent the actor manages. An agent acts for
    // its current manager, so bob's spawn of alice-agent cannot spawn.
    expect(allow(alice, result, {}, {}, "agents.spawn")).toBe(true);
    expect(
      allow(agentToken("alice-agent", "bob"), result, {}, {}, "agents.spawn"),
    ).toBe(false);
    expect(
      allow(alice, result, { id: "alice-killed" }, {}, "agents.revive"),
    ).toBe(true);
    expect(
      allow(alice, result, { id: "dave-killed" }, {}, "agents.revive"),
    ).toBe(false);
    expect(allow(alice, result, { id: "unknown" }, {}, "agents.revive")).toBe(
      false,
    );
    // A room's folder.
    const roomCwd: ReachRule = { kind: "roomCwd" };
    expect(allow(alice, roomCwd, {}, { cwd: "/" })).toBe(false);
    expect(allow(alice, roomCwd, {}, { name: "x" })).toBe(true);
    // Owners, refuse, no row.
    expect(allow(alice, { kind: "owners" }, {}, undefined)).toBe(false);
    expect(allow(alice, undefined, {}, undefined)).toBe(false);
    // A gone agent of an isolated member passes only an open row.
    const gone = agentToken("gone", "alice");
    expect(allow(gone, { kind: "open", reason: "r" }, {}, {})).toBe(true);
    expect(allow(gone, agent, { id: "alice-agent" }, undefined)).toBe(false);
    expect(allow(gone, result, {}, {}, "agents.spawn")).toBe(false);
    // Not isolated: every row passes.
    const bob = user("bob");
    expect(allow(bob, { kind: "owners" }, {}, undefined)).toBe(true);
    expect(allow(bob, undefined, {}, undefined)).toBe(true);
    expect(allow(bob, agent, { id: "dave-agent" }, undefined)).toBe(true);
  });
});

// The lookups the TS rule makes for a cell, in its order: the actor's own
// (reachActor, memberIsolated), then the row's, only for an isolated,
// resolved actor.
function expectedLookups(c: Cell): Call[] {
  const out: Call[] = [];
  const identity = c.actor.identity;
  let member: string | null;
  let unresolved = false;
  if (identity.scope === "agent") {
    const id = identity.agentId ?? "";
    out.push(`roomIdForAgent(${id})`);
    if (id in MANAGER) {
      out.push(`agentManagerUserId(${id})`);
      member = MANAGER[id] ?? null;
    } else {
      unresolved = true;
      member = identity.userId;
    }
  } else member = identity.userId;
  if (member !== null) out.push(`memberIsolated(${member})`);
  const isolated = member !== null && ISOLATED.has(member);
  if (!isolated || unresolved || !c.rule) return out;
  const rule = c.rule;
  if (rule.kind === "agent" || rule.kind === "agentFields") {
    const id = c.params[rule.param] ?? "";
    out.push(`roomIdForAgent(${id})`);
    if (id in MANAGER) {
      out.push(`agentManagerUserId(${id})`);
      const manager = MANAGER[id] ?? null;
      if (manager !== null && manager !== member)
        out.push(`sameMemberOsUser(${manager},${member})`);
    }
  }
  if (rule.kind === "result" && c.opId === "agents.revive")
    out.push(`killedAgentManagerUserId(${c.params.id ?? ""})`);
  return out;
}

describe("reach.call: the loader's lookups", () => {
  // MUTANT: load the agent or killed-agent facts for every actor (before
  // the isolated check), or for every result row (not only a revive), or
  // call sameMemberOsUser when the manager is null (each dies on the list).
  test("are the TS rule's, in its order, on every cell", () => {
    const wrong: string[] = [];
    for (const c of CELLS) {
      const log: Call[] = [];
      loadReachFacts(
        c.actor.identity,
        c.rule,
        c.params,
        c.body,
        office(log),
        c.opId,
      );
      const want = expectedLookups(c);
      if (JSON.stringify(log) !== JSON.stringify(want))
        wrong.push(`${c.name}: ${log.join(" ")} (want ${want.join(" ")})`);
    }
    expect(wrong).toEqual([]);
    // The enabling cells: a revive by an isolated actor parses the history,
    // and a not-isolated actor's agent row looks up nothing of the target.
    const revive = CELLS.find(
      (c) =>
        c.actor.name === "alice" &&
        c.opId === "agents.revive" &&
        c.params.id === "dave-killed",
    )!;
    expect(expectedLookups(revive)).toContain(
      "killedAgentManagerUserId(dave-killed)",
    );
    const bobAgent = CELLS.find(
      (c) => c.actor.name === "bob" && c.name.endsWith("agent(id=dave-agent)"),
    )!;
    expect(expectedLookups(bobAgent)).toEqual(["memberIsolated(bob)"]);
  });
});

describe("prompt.answer", () => {
  const HOWS = [
    { viaMcp: false, textIsData: false },
    { viaMcp: true, textIsData: false },
    { viaMcp: false, textIsData: true },
    { viaMcp: true, textIsData: true },
  ];

  // MUTANT: drop forbid prompt-via-mcp or prompt-text-data (dies on the
  // mismatch list for a not-isolated actor), or let prompt.answer skip the
  // reach permits' agent check.
  test("decides as the TS expression on every actor, agent and flag", () => {
    const mismatches: string[] = [];
    const answers = new Set<boolean>();
    for (const actor of ACTORS)
      for (const agentId of AGENT_IDS)
        for (const how of HOWS) {
          const tsRefused = promptAnswerRefusal(
            actor.identity,
            agentId,
            how,
            office(),
          );
          const cedar = decide(
            loadPromptAnswerFacts(actor.identity, agentId, how, office()),
          );
          if (!cedar.allow) expect(cedar.code).toBe("forbidden");
          answers.add(tsRefused);
          if (cedar.allow === tsRefused)
            mismatches.push(
              `${actor.name} -> ${agentId} ${JSON.stringify(how)}: TS refused ${tsRefused}, Cedar allow ${cedar.allow}`,
            );
        }
    expect(mismatches).toEqual([]);
    expect([...answers].sort()).toEqual([false, true]);
    expect(takePolicyEvents()).toEqual([]);
  });

  test("the spec cells", () => {
    const allow = (
      actor: Identity,
      agentId: string,
      how: { viaMcp: boolean; textIsData: boolean },
    ) => decide(loadPromptAnswerFacts(actor, agentId, how, office())).allow;
    const plain = { viaMcp: false, textIsData: false };
    // Never through MCP or for text marked as data, even for an actor that
    // is not isolated on its own agent.
    expect(allow(user("bob"), "bob-agent", plain)).toBe(true);
    expect(
      allow(user("bob"), "bob-agent", { viaMcp: true, textIsData: false }),
    ).toBe(false);
    expect(
      allow(api("bob"), "bob-agent", { viaMcp: false, textIsData: true }),
    ).toBe(false);
    // An isolated actor answers only its own or a same-OS-user agent.
    expect(allow(user("alice"), "alice-agent", plain)).toBe(true);
    expect(allow(user("alice"), "carol-agent", plain)).toBe(true);
    expect(allow(user("alice"), "dave-agent", plain)).toBe(false);
    expect(allow(agentToken("gone", "alice"), "alice-agent", plain)).toBe(
      false,
    );
  });
});

describe("the shadow", () => {
  // Every reach.call and prompt.answer decision denies: each TS allow below
  // is then a mismatch event. MUTANT: a site that does not run the shadow
  // (dies on its count).
  const DENY_ALL = `${shippedPolicyText()}
@id("test-reach-deny-all")
forbid (principal, action in [Action::"reach.call", Action::"prompt.answer"], resource);
`;

  const mismatchesOf = (action: string) =>
    takePolicyEvents().filter(
      (e) => e.kind === "mismatch" && e.action === action,
    ).length;

  test("runs beside the TS rule at each site, and records a mismatch", () => {
    setCedarPoliciesForTest(DENY_ALL);
    planted = true;
    const bob = user("bob");
    // The executor's route check.
    expect(
      memberReachRefusal(
        bob,
        { opId: "agents.setInstructions" },
        { id: "dave-agent" },
        {},
        office(),
      ),
    ).toBeNull();
    expect(mismatchesOf("reach.call")).toBe(1);
    // The terminal, command run and prompt checks' agent rule.
    expect(agentReachRefusal(bob, "dave-agent", office())).toBeNull();
    expect(mismatchesOf("reach.call")).toBe(1);
    // A message's prompt-answer check: its own prompt.answer decision.
    expect(
      promptAnswerRefusal(
        bob,
        "dave-agent",
        { viaMcp: false, textIsData: false },
        office(),
      ),
    ).toBe(false);
    expect(mismatchesOf("prompt.answer")).toBe(1);
    // A cell where TS and Cedar agree records nothing.
    expect(
      reachRuleRefusal(
        { kind: "owners" },
        user("alice"),
        {},
        undefined,
        office(),
      ),
    ).not.toBeNull();
    expect(takePolicyEvents()).toEqual([]);
  });
});
