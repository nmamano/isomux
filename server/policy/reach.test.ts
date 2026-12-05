// Row 6 of the policy core (task 00d83732): member reach and the
// prompt-answer refusal decide with Cedar (rules/reach.cedar, facts from
// reach.ts) since slice 8.
//
// The oracle is the TS rule as it decided before the switch, frozen in
// server/test-support/reach-frozen.ts. The grid runs every row kind on a
// fake office and compares the live answer (status, code and message) with
// it; a short spec table pins the security cells on their own, so a change
// to both sides at once is still seen. The loader's lookups are checked
// against the TS rule's conditions: an office with no isolated member makes
// no lookup beyond the actor's own, and the agent-history parse runs only
// for a revive. A failure of the policy core refuses at every site.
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
  type ReachRefusal,
  type ReachRule,
} from "../identity/member-reach.ts";
import {
  frozenPromptAnswerRefusal,
  frozenReachRuleRefusal,
} from "../test-support/reach-frozen.ts";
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
} from "./core.ts";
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

function live(c: Cell, deps: GuardDeps = office()) {
  return reachRuleRefusal(
    c.rule,
    c.actor.identity,
    c.params,
    c.body,
    deps,
    c.opId,
  );
}

function frozen(c: Cell) {
  return frozenReachRuleRefusal(
    c.rule,
    c.actor.identity,
    c.params,
    c.body,
    office(),
    c.opId,
  );
}

const kindOf = (c: Cell) => c.rule?.kind ?? "none";

describe("reach.call: the Cedar rules", () => {
  // MUTANT: drop reach-own-agent's same-OS-user arm, or read
  // principal.userId for member in reach-result, or containsAll the other
  // way round in reach-open-fields; in the message map, swap two kinds'
  // messages or take unresolved after the row kind (each dies on the list).
  test("answer as the frozen TS rule on every cell, status, code and message", () => {
    const wrong: string[] = [];
    const answers = new Map<string, Set<boolean>>();
    const messages = new Set<string>();
    for (const c of CELLS) {
      const want = frozen(c);
      const got = live(c);
      if (!Bun.deepEquals(got, want))
        wrong.push(
          `${c.name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`,
        );
      const key = `${kindOf(c)} ${c.actor.isolated ? "isolated" : "not isolated"}`;
      answers.set(key, (answers.get(key) ?? new Set()).add(want === null));
      if (want) messages.add(want.message);
    }
    expect(wrong).toEqual([]);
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
    // Every message of the frozen rule is reached: the owner one (owners and
    // no row), a gone agent, another's agent, a spawn, a room folder and the
    // refuse row's own.
    expect(messages.size).toBe(6);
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

  // The TS rule is gone: the live rule makes the loader's lookups, once.
  // MUTANT: keep the TS rule (or the slice 7 shadow) beside the decision
  // (dies on the doubled list).
  test("the live rule makes only the loader's lookups", () => {
    const wrong: string[] = [];
    for (const c of CELLS) {
      const log: Call[] = [];
      live(c, office(log));
      const want = expectedLookups(c);
      if (JSON.stringify(log) !== JSON.stringify(want))
        wrong.push(`${c.name}: ${log.join(" ")} (want ${want.join(" ")})`);
    }
    expect(wrong).toEqual([]);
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
  // list for a not-isolated actor), or let prompt.answer skip the reach
  // permits' agent check; or keep a reach.call decision beside it (dies on
  // the decision count).
  test("answers as the frozen TS expression on every actor, agent and flag, in one decision", () => {
    const wrong: string[] = [];
    const answers = new Set<boolean>();
    const actions: string[] = [];
    const off = onDecision((req) => actions.push(req.action));
    try {
      for (const actor of ACTORS)
        for (const agentId of AGENT_IDS)
          for (const how of HOWS) {
            const want = frozenPromptAnswerRefusal(
              actor.identity,
              agentId,
              how,
              office(),
            );
            const before = actions.length;
            const got = promptAnswerRefusal(
              actor.identity,
              agentId,
              how,
              office(),
            );
            const made = actions.slice(before);
            answers.add(want);
            if (got !== want || made.join() !== "prompt.answer")
              wrong.push(
                `${actor.name} -> ${agentId} ${JSON.stringify(how)}: refused ${got}, want ${want}; decisions ${made.join() || "none"}`,
              );
          }
    } finally {
      off();
    }
    expect(wrong).toEqual([]);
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

describe("a failure of the policy core", () => {
  const bob = user("bob");
  const plain = { viaMcp: false, textIsData: false };

  // No rules loaded: every decision is an engine error. Bob has no own OS
  // user, so the TS rule passed him on every row. MUTANT: answer a failed
  // decision as an allow (null), or with the 403 message map.
  test("refuses at every site: a 500 for a route and for the agent check, a refused prompt answer", () => {
    unloadCedarPoliciesForTest();
    planted = true;
    const failed: ReachRefusal = { status: 500, code: POLICY_ENGINE_ERROR };
    expect(
      memberReachRefusal(
        bob,
        { opId: "agents.setInstructions" },
        { id: "bob-agent" },
        {},
        office(),
      ),
    ).toEqual(failed);
    expect(agentReachRefusal(bob, "bob-agent", office())).toEqual(failed);
    expect(promptAnswerRefusal(bob, "bob-agent", plain, office())).toBe(true);
    const kinds = takePolicyEvents().map((e) => e.kind);
    expect(kinds.length).toBeGreaterThan(0);
    expect(kinds.filter((k) => k !== "engine-error")).toEqual([]);
  });

  // reach-facts-invalid fires on every request: for an isolated actor on a
  // refused row, the 500 comes before the message map. MUTANT: map every
  // deny to its 403 message (dies on alice's owners row).
  test("a facts-invalid deny is a 500, never a 403 with a reach message", () => {
    const text = shippedPolicyText();
    const at = text.indexOf('@id("reach-facts-invalid")');
    const when = text.indexOf("when {", at);
    expect([at > 0, when > at]).toEqual([true, true]);
    setCedarPoliciesForTest(
      `${text.slice(0, when)}when { true ||${text.slice(when + "when {".length)}`,
    );
    planted = true;
    const failed: ReachRefusal = { status: 500, code: POLICY_FACTS_INVALID };
    expect(
      reachRuleRefusal(
        { kind: "owners" },
        user("alice"),
        {},
        undefined,
        office(),
      ),
    ).toEqual(failed);
    expect(
      memberReachRefusal(
        bob,
        { opId: "agents.setInstructions" },
        { id: "bob-agent" },
        {},
        office(),
      ),
    ).toEqual(failed);
    expect(promptAnswerRefusal(bob, "bob-agent", plain, office())).toBe(true);
    const kinds = takePolicyEvents().map((e) => e.kind);
    expect(kinds.length).toBeGreaterThan(0);
    expect(kinds.filter((k) => k !== "facts-invalid")).toEqual([]);
  });
});
