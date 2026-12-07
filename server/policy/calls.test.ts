// Row 8 of the policy core, the call family (task 00d83732 slice 12): a
// handler's decision on who sends a request, with what in it. Cedar decides
// (rules/call.cedar, facts from calls.ts); there is no shadow (Isomux PM's
// standing ruling: a family with finite facts switches directly), so this
// grid is the check.
//
// The oracle is the TS as it decided before the switch, frozen in
// server/test-support/calls-frozen.ts. The grid runs each action on
// identities shaped as their mint sites make them (a session and an API
// token as owner and member, an agent token at each access stop and from
// before the slider, a run token, an app with and without an owner agent),
// with and without a user, and on each input the action reads. The test
// states the facts the rules can read (FACTS) and that the cells reach every
// class of each, per action. A second part checks each call site keeps its
// place among the handler's other answers.

import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { AGENT_ACCESS_STOPS } from "../../shared/agent-access.ts";
import type { ProviderAccountScope } from "../../shared/types.ts";
import { type Identity } from "../identity/index.ts";
import {
  loadCedarPolicies,
  restoreShippedCedarPolicies,
  setCedarPoliciesForTest,
  shippedPolicyText,
  unloadCedarPoliciesForTest,
} from "./cedar.ts";
import {
  CALL_ACTIONS,
  decide,
  onDecision,
  POLICY_FACTS_INVALID,
  type CallAction,
  type PolicyRequest,
} from "./core.ts";
import { takePolicyEvents } from "./policy-events.ts";
import { PROPERTY_CHECKS } from "./proofs.ts";
import {
  frozenAppContextRefused,
  frozenKilledRosterRefused,
  frozenNonSessionUpdateRefusal,
  frozenOfficeDenied,
  frozenThumbnailPathRefused,
} from "../test-support/calls-frozen.ts";
import {
  accountScopeAllowed,
  appContextAllowed,
  killedRosterAllowed,
  loadCallFacts,
  thumbnailPathAllowed,
  userFieldsAllowed,
} from "./calls.ts";
import type { RouteHandlerContext } from "../routes/executor.ts";
import { nonSessionUpdateRefusal } from "../routes/handlers/users.ts";
import { providerAccountsHandlers } from "../routes/handlers/provider-accounts.ts";
import { agentDirectoryHandlers } from "../routes/handlers/agent-directory.ts";
import { conversationHandlers } from "../routes/handlers/conversation.ts";
import { appsHandlers, type AppsDeps } from "../routes/handlers/apps.ts";
import {
  userCapabilities,
  apiCapabilities,
  agentCapabilities,
  runCapabilities,
  appCapabilities,
} from "./capabilities.ts";

beforeAll(() => {
  loadCedarPolicies();
}, 30_000);

let planted = false;
afterEach(() => {
  if (planted) restoreShippedCedarPolicies();
  planted = false;
});

function identities(): { name: string; identity: Identity }[] {
  const out: { name: string; identity: Identity }[] = [];
  for (const userId of ["u1", null] as const) {
    const who = userId ?? "no user";
    // An owner role only where a mint site puts one: a session and an API
    // token (guard-facts-invalid's role row).
    for (const role of ["owner", "member"] as const) {
      if (role === "owner" && userId === null) continue;
      out.push(
        {
          name: `session ${role} ${who}`,
          identity: {
            scope: "user",
            userId,
            role,
            capabilities: userCapabilities(),
          } as Identity,
        },
        {
          name: `api token ${role} ${who}`,
          identity: {
            scope: "api",
            userId,
            role,
            capabilities: apiCapabilities(),
            apiTokenId: "t1",
          } as Identity,
        },
      );
    }
    out.push({
      name: `run ${who}`,
      identity: {
        scope: "cron-run",
        userId,
        role: "member",
        capabilities: runCapabilities(),
        cronjobId: "j1",
        runId: "r1",
      } as Identity,
    });
    out.push({
      name: `app ${who}`,
      identity: {
        scope: "app",
        userId,
        role: "member",
        appName: "app1",
        capabilities: appCapabilities(null),
      } as Identity,
    });
    if (userId !== null)
      out.push({
        name: `app ${who} with an owner agent`,
        identity: {
          scope: "app",
          userId,
          role: "member",
          appName: "app1",
          ownerAgentId: "a9",
          capabilities: appCapabilities(null),
        } as Identity,
      });
    // An agent token at each stop (resolveToken), and from before the
    // slider (no agentAccess; privileged by its capability set).
    for (const access of AGENT_ACCESS_STOPS)
      out.push({
        name: `agent at ${access}, ${who}`,
        identity: {
          scope: "agent",
          userId,
          agentId: "a1",
          role: "member",
          capabilities: agentCapabilities(access === "privileged"),
          agentAccess: access,
        } as Identity,
      });
    for (const privileged of [false, true])
      out.push({
        name: `agent before the slider${privileged ? ", privileged" : ""}, ${who}`,
        identity: {
          scope: "agent",
          userId,
          agentId: "a1",
          role: "member",
          capabilities: agentCapabilities(privileged),
        } as Identity,
      });
  }
  return out;
}

const IDENTITIES = identities();
const pick = (name: string) =>
  IDENTITIES.find((i) => i.name === name)!.identity;

const SCOPES: readonly ProviderAccountScope[] = ["personal", "office"];
// users.update bodies: not an object (three kinds), no key, the name, the
// name and another key, another key only, and a name of null.
const BODIES: readonly unknown[] = [
  "x",
  null,
  [],
  {},
  { name: "n" },
  { name: "n", role: "owner" },
  { role: "owner" },
  { name: null },
];
const OBJECT_BODIES = BODIES.filter(
  (b): b is object => typeof b === "object" && b !== null && !Array.isArray(b),
);

interface Cell {
  name: string;
  action: CallAction;
  identity: Identity;
  inputs: { accountScope?: string; body?: unknown };
  // The frozen TS answer (true: allowed), and the live one.
  frozen: () => boolean;
  live: () => unknown;
}

function cells(): Cell[] {
  const out: Cell[] = [];
  for (const { name, identity } of IDENTITIES) {
    for (const accountScope of SCOPES)
      out.push({
        name: `${name} / accountScope ${accountScope}`,
        action: "call.accountScope",
        identity,
        inputs: { accountScope },
        frozen: () => !frozenOfficeDenied(identity, accountScope),
        live: () => accountScopeAllowed(identity, accountScope),
      });
    out.push({
      name: `${name} / appContext`,
      action: "call.appContext",
      identity,
      inputs: {},
      frozen: () => !frozenAppContextRefused(identity),
      live: () => appContextAllowed(identity),
    });
    // call.userFields decides only between the two 422s, on an object body.
    for (const body of OBJECT_BODIES)
      out.push({
        name: `${name} / userFields ${JSON.stringify(body)}`,
        action: "call.userFields",
        identity,
        inputs: { body },
        frozen: () => {
          const r = frozenNonSessionUpdateRefusal(identity, body);
          return !(r?.kind === "error" && r.status === 403);
        },
        live: () => userFieldsAllowed(identity, body),
      });
    out.push({
      name: `${name} / killedRoster`,
      action: "call.killedRoster",
      identity,
      inputs: {},
      frozen: () => !frozenKilledRosterRefused(identity),
      live: () => killedRosterAllowed(identity),
    });
    out.push({
      name: `${name} / thumbnailPath`,
      action: "call.thumbnailPath",
      identity,
      inputs: {},
      frozen: () => !frozenThumbnailPathRefused(identity),
      live: () => thumbnailPathAllowed(identity),
    });
  }
  return out;
}

const CELLS = cells();

const cedar = (c: Cell) =>
  decide(loadCallFacts(c.action, c.identity, c.inputs));

describe("call.*: the Cedar rules", () => {
  // MUTANT: in the rules, write the account permit as `!= "office"`, let an
  // owner API token sign the office account in, let an app attach an app
  // context, read otherKeys the wrong way round, let a run list the killed
  // roster, or let a non-agent give a thumbnail path (each dies on the
  // list).
  test("answer as the frozen TS on every cell of the grid", () => {
    const wrong: string[] = [];
    const answers = new Map<CallAction, Set<boolean>>();
    for (const c of CELLS) {
      const ts = c.frozen();
      const d = cedar(c);
      const live = c.live();
      if (!d.allow && d.code !== "forbidden")
        wrong.push(`${c.name}: ${d.code} ${d.rule}`);
      else if (d.allow !== ts || (live === true) !== ts)
        wrong.push(
          `${c.name}: frozen TS ${ts}, Cedar ${d.allow}, live ${String(live)}`,
        );
      answers.set(c.action, (answers.get(c.action) ?? new Set()).add(ts));
    }
    expect(wrong).toEqual([]);
    // Every action reaches both answers.
    for (const [action, set] of answers)
      expect([action, [...set].sort()]).toEqual([action, [false, true]]);
    expect([...answers.keys()].sort()).toEqual([...CALL_ACTIONS].sort());
    expect(takePolicyEvents()).toEqual([]);
  });

  // The PM's condition for a switch with no shadow: the facts the rules can
  // read are stated here, and the cells reach every class of each, per
  // action. A rule that reads a new fact fails the first assertion; a class
  // the cells do not reach fails the second. MUTANT: a loader that drops the
  // account scope or computes otherKeys as false (dies on the class table),
  // or names the scope on an action that does not read it.
  test("reach every class of every fact the rules read", () => {
    const FACTS = {
      principal: ["agentId", "role", "scope"],
      resource: ["accountScope", "otherKeys"],
      context: [] as string[],
    };
    const reached = new Map<string, Set<string>>();
    const add = (key: string, value: string) =>
      reached.set(key, (reached.get(key) ?? new Set()).add(value));
    for (const c of CELLS) {
      const req = loadCallFacts(c.action, c.identity, c.inputs);
      expect({
        principal: Object.keys(req.principal).sort(),
        resource: Object.keys(req.resource).sort(),
        context: Object.keys(req.context).sort(),
      }).toEqual(FACTS);
      add(`${c.action} scope`, req.principal.scope);
      add(`${c.action} role`, req.principal.role);
      add(`${c.action} agentId`, req.principal.agentId === "" ? "" : "set");
      add(`${c.action} accountScope`, req.resource.accountScope);
      add(`${c.action} otherKeys`, String(req.resource.otherKeys));
    }
    const want = new Map<string, string[]>();
    for (const action of CALL_ACTIONS) {
      want.set(`${action} scope`, ["agent", "api", "app", "cron-run", "user"]);
      want.set(`${action} role`, ["member", "owner"]);
      want.set(`${action} agentId`, ["", "set"]);
      want.set(
        `${action} accountScope`,
        action === "call.accountScope" ? ["office", "personal"] : [""],
      );
      want.set(
        `${action} otherKeys`,
        action === "call.userFields" ? ["false", "true"] : ["false"],
      );
    }
    const sorted = (m: Map<string, Set<string> | string[]>) =>
      Object.fromEntries([...m].map(([k, v]) => [k, [...v].sort()]));
    expect(sorted(reached)).toEqual(sorted(want));
  });

  // The security cells, independent of the TS. MUTANT: a rule edit that
  // changes TS and Cedar together.
  test("the spec cells", () => {
    const allow = (
      action: CallAction,
      identity: Identity,
      inputs: { accountScope?: string; body?: unknown } = {},
    ) => decide(loadCallFacts(action, identity, inputs)).allow;
    const owner = pick("session owner u1");
    const member = pick("session member u1");
    const ownerToken = pick("api token owner u1");
    const privileged = pick("agent at privileged, u1");
    const run = pick("run u1");
    const app = pick("app u1 with an owner agent");
    // Only an owner's session signs the office account in or out.
    expect(allow("call.accountScope", owner, { accountScope: "office" })).toBe(
      true,
    );
    expect(allow("call.accountScope", member, { accountScope: "office" })).toBe(
      false,
    );
    expect(
      allow("call.accountScope", ownerToken, { accountScope: "office" }),
    ).toBe(false);
    expect(
      allow("call.accountScope", member, { accountScope: "personal" }),
    ).toBe(true);
    // An app context comes only from a session or an API token.
    expect(allow("call.appContext", ownerToken)).toBe(true);
    expect(allow("call.appContext", privileged)).toBe(false);
    expect(allow("call.appContext", app)).toBe(false);
    // A caller that is not a session changes only a name.
    expect(allow("call.userFields", privileged, { body: { name: "n" } })).toBe(
      true,
    );
    expect(
      allow("call.userFields", privileged, { body: { name: "n", role: "x" } }),
    ).toBe(false);
    expect(allow("call.userFields", member, { body: { role: "x" } })).toBe(
      true,
    );
    // A run never lists the killed roster.
    expect(allow("call.killedRoster", run)).toBe(false);
    expect(allow("call.killedRoster", privileged)).toBe(true);
    // Only an agent gives a thumbnail as a path.
    expect(allow("call.thumbnailPath", privileged)).toBe(true);
    expect(allow("call.thumbnailPath", app)).toBe(false);
    expect(allow("call.thumbnailPath", owner)).toBe(false);
  });
});

describe("call.*: the users.update block for a caller that is not a session", () => {
  // The block whole, in its order: 422 not an object, the 403, 422 no name.
  // MUTANT: the decision moved before the object check, or after the name
  // check (dies on the list with the cell).
  test("answers as the frozen block for every body and every caller", () => {
    const wrong: string[] = [];
    const codes = new Set<string>();
    for (const { name, identity } of IDENTITIES)
      for (const body of BODIES) {
        const was = frozenNonSessionUpdateRefusal(identity, body);
        const now = nonSessionUpdateRefusal(identity, body);
        codes.add(
          was === null
            ? "null"
            : was.kind === "error"
              ? `${was.status}`
              : was.kind,
        );
        if (JSON.stringify(now) !== JSON.stringify(was))
          wrong.push(
            `${name} / ${JSON.stringify(body)}: ${JSON.stringify(was)} -> ${JSON.stringify(now)}`,
          );
      }
    expect(wrong).toEqual([]);
    // Enabling condition: the grid reaches every answer of the block.
    expect([...codes].sort()).toEqual(["403", "422", "null"]);
  });
});

describe("call.*: the facts no identity or request has", () => {
  const valid = (
    action: CallAction,
  ): Extract<PolicyRequest, { action: CallAction }> => ({
    action,
    principal: { scope: "user", role: "member", agentId: "" },
    resource: {
      accountScope: action === "call.accountScope" ? "personal" : "",
      otherKeys: false,
    },
    context: {},
  });
  type Spoil = (r: ReturnType<typeof valid>) => void;
  const ROWS: [string, CallAction[], Spoil][] = [
    ["an unknown scope", [...CALL_ACTIONS], (r) => (r.principal.scope = "x")],
    ["an unknown role", [...CALL_ACTIONS], (r) => (r.principal.role = "x")],
    [
      "an owner that is not a session or a token",
      [...CALL_ACTIONS],
      (r) => {
        r.principal.scope = "agent";
        r.principal.agentId = "a1";
        r.principal.role = "owner";
      },
    ],
    [
      "an agent with no agent id",
      [...CALL_ACTIONS],
      (r) => (r.principal.scope = "agent"),
    ],
    [
      "an agent id on a caller that is not an agent",
      [...CALL_ACTIONS],
      (r) => (r.principal.agentId = "a1"),
    ],
    [
      "no account scope on call.accountScope",
      ["call.accountScope"],
      (r) => (r.resource.accountScope = ""),
    ],
    [
      "an unknown account scope on call.accountScope",
      ["call.accountScope"],
      (r) => (r.resource.accountScope = "user"),
    ],
    [
      "an account scope on another action",
      CALL_ACTIONS.filter((a) => a !== "call.accountScope"),
      (r) => (r.resource.accountScope = "personal"),
    ],
    [
      "otherKeys on another action",
      CALL_ACTIONS.filter((a) => a !== "call.userFields"),
      (r) => (r.resource.otherKeys = true),
    ],
  ];
  // MUTANT: drop one condition of call-facts-invalid (dies on its row).
  test.each(ROWS)(
    "%s: a deny with policy_facts_invalid, recorded as its own kind",
    (_name, actions, spoil) => {
      for (const action of actions) {
        const req = valid(action);
        // Enabling condition: the request before the spoil is valid.
        const before = decide(req);
        expect([
          action,
          before.allow || before.code !== POLICY_FACTS_INVALID,
        ]).toEqual([action, true]);
        takePolicyEvents();
        const spoiled = structuredClone(req);
        spoil(spoiled);
        const d = decide(spoiled);
        expect([action, d.allow, d.allow ? null : d.code]).toEqual([
          action,
          false,
          POLICY_FACTS_INVALID,
        ]);
        expect(
          takePolicyEvents().map((e) => [String(e.kind), e.action]),
        ).toEqual([["facts-invalid", action]]);
      }
    },
  );
});

describe("call.*: the proofs", () => {
  // MUTANT: drop an action's property from proofs.ts (dies on the list).
  test("every call action has a property that must hold, and its file exists", () => {
    const missing: string[] = [];
    for (const action of CALL_ACTIONS) {
      const checks = PROPERTY_CHECKS.filter(
        (c) => c.action === action && c.expect === "holds",
      );
      if (checks.length === 0) missing.push(`${action}: no property`);
      for (const c of checks)
        if (!existsSync(join(import.meta.dir, "properties", c.property)))
          missing.push(`${action}: ${c.property} missing`);
    }
    expect(missing).toEqual([]);
  });
});

describe("a failure of the policy core", () => {
  const owner = pick("session owner u1");
  const agent = pick("agent at privileged, u1");
  // Each function on a cell the rules allow.
  const answers = () => [
    accountScopeAllowed(owner, "office"),
    appContextAllowed(owner),
    userFieldsAllowed(agent, { name: "n" }),
    killedRosterAllowed(owner),
    thumbnailPathAllowed(agent),
  ];

  // MUTANT: a function that answers a failed decision as an allow, or
  // answers without asking Cedar.
  test("refuses at every call site: no rules loaded, or facts-invalid", () => {
    expect(answers()).toEqual([true, true, true, true, true]);
    unloadCedarPoliciesForTest();
    planted = true;
    expect(answers().filter((a) => a === true)).toEqual([]);
    expect(takePolicyEvents().filter((e) => e.kind !== "engine-error")).toEqual(
      [],
    );
    const text = shippedPolicyText();
    const at = text.indexOf('@id("call-facts-invalid")');
    const unless = text.indexOf("unless {", at);
    expect([at > 0, unless > at]).toEqual([true, true]);
    setCedarPoliciesForTest(
      `${text.slice(0, unless)}unless { false &&${text.slice(unless + "unless {".length)}`,
    );
    expect(answers().filter((a) => a === true)).toEqual([]);
    expect(
      takePolicyEvents().filter((e) => e.kind !== "facts-invalid"),
    ).toEqual([]);
  });
});

// ------------------------------------------------------------ the sites

function ctxOf(
  identity: Identity,
  over: Partial<RouteHandlerContext> = {},
): RouteHandlerContext {
  return {
    identity,
    ...(identity.userId ? { memberId: identity.userId } : {}),
    params: {},
    body: undefined,
    rawBody: "",
    query: new URLSearchParams(),
    req: new Request("http://localhost/"),
    ...over,
  };
}

// Deps whose every member throws: a site that reaches past its refusal is
// seen.
function throwing<T extends object>(given: Partial<T>): T {
  return new Proxy(given, {
    get(target, key) {
      if (key in target) return target[key as keyof typeof target];
      if (key === "then") return undefined;
      return () => {
        throw new Error(`reached deps.${String(key)}`);
      };
    },
  }) as T;
}

describe("call sites: each decision keeps its place", () => {
  // The 422s on the body come first; then the office decision (a 403 with
  // no message); then the work. MUTANT: the decision before a 422.
  test("providerAccounts: a member's bad body is the 422, the office scope the 403, and no work runs", async () => {
    const calls: string[] = [];
    const handlers = providerAccountsHandlers(
      throwing<Parameters<typeof providerAccountsHandlers>[0]>({
        start: async () => {
          calls.push("start");
          return { ok: true, value: {} };
        },
        callback: async () => {
          calls.push("callback");
          return { ok: true, value: {} };
        },
        disconnect: async () => {
          calls.push("disconnect");
          return { ok: true, value: { accounts: [] } };
        },
      }),
    );
    const member = pick("session member u1");
    const owner = pick("session owner u1");
    const run = async (op: string, identity: Identity, body: unknown) => {
      const r = await handlers[op]!(
        ctxOf(identity, { params: { provider: "claude" }, body }),
      );
      return r.kind === "error"
        ? [op, r.status, r.code, r.message ?? null]
        : [op, "ok"];
    };
    expect([
      await run("providerAccounts.start", member, { method: "browser" }),
      await run("providerAccounts.callback", member, { scope: "office" }),
      await run("providerAccounts.disconnect", member, {}),
      await run("providerAccounts.start", member, {
        scope: "office",
        method: "browser",
      }),
      await run("providerAccounts.callback", member, {
        scope: "office",
        code: "c",
      }),
      await run("providerAccounts.disconnect", member, { scope: "office" }),
    ]).toEqual([
      ["providerAccounts.start", 422, "invalid_scope", null],
      ["providerAccounts.callback", 422, "invalid_callback", null],
      ["providerAccounts.disconnect", 422, "invalid_scope", null],
      ["providerAccounts.start", 403, "forbidden", null],
      ["providerAccounts.callback", 403, "forbidden", null],
      ["providerAccounts.disconnect", 403, "forbidden", null],
    ]);
    expect(calls).toEqual([]);
    // Enabling condition: an owner gets past the decision to the work.
    await run("providerAccounts.disconnect", owner, { scope: "office" });
    expect(calls).toEqual(["disconnect"]);
  });

  // MUTANT: the run refusal before the query checks.
  test("agents.discovery: a run's bad killed query is the 400, a good one the 403", async () => {
    const handler = agentDirectoryHandlers(
      throwing({
        originAllowed: () => true,
        roomIdsFor: () => new Set<string>(),
        isLobbyRoom: () => false,
        liveManifest: () => [],
        killedAgents: () => [],
        killedAgentsForManager: () => [],
      }),
    )["agents.discovery"]!;
    const answer = async (identity: Identity, query: string) => {
      const r = await handler(
        ctxOf(identity, { query: new URLSearchParams(query) }),
      );
      return r.kind === "error" ? [r.status, r.code] : ["ok"];
    };
    const run = pick("run u1");
    expect([
      await answer(run, "killed=2"),
      await answer(run, "killed=1&limit=x"),
      await answer(run, "killed=1"),
      // Enabling condition: another caller is served.
      await answer(pick("agent at privileged, u1"), "killed=1"),
    ]).toEqual([
      [400, "invalid_request"],
      [400, "invalid_request"],
      [403, "forbidden"],
      ["ok"],
    ]);
  });

  // The decision runs only when the body carries an app context, as before.
  // MUTANT: the decision on every send (an agent's plain send is refused),
  // or none (no call.appContext decision is made).
  test("agents.sendMessage: call.appContext is decided only for a body with an app context", async () => {
    const handler = conversationHandlers(throwing({}))["agents.sendMessage"]!;
    const decided: string[] = [];
    const stop = onDecision((req) => decided.push(req.action));
    const agent = pick("agent at privileged, u1");
    const answer = async (body: unknown) => {
      try {
        const r = await handler(ctxOf(agent, { params: { id: "a2" }, body }));
        return r.kind === "error" ? [r.status, r.code] : ["ok"];
      } catch (err) {
        return [
          "past the checks",
          (err as Error).message.startsWith("reached"),
        ];
      }
    };
    let plain: unknown[];
    let withContext: unknown[];
    let plainDecided: string[];
    try {
      plain = await answer({ text: "hi" });
      plainDecided = decided.filter((a) => a.startsWith("call."));
      decided.length = 0;
      withContext = await answer({
        text: "hi",
        appContext: { app: "app1", view: { path: "/" } },
      });
    } finally {
      stop();
    }
    expect(plain).toEqual(["past the checks", true]);
    expect(plainDecided).toEqual([]);
    expect(withContext).toEqual([403, "forbidden"]);
    expect(decided.filter((a) => a.startsWith("call."))).toEqual([
      "call.appContext",
    ]);
  });

  // The decision comes before the body is read: a refused caller's body is
  // never read. MUTANT: readCappedBody before the decision.
  test("apps.setThumbnail by path: a refused caller's body is not read", async () => {
    const record = { name: "hello", userId: "u1" };
    const handler = appsHandlers(
      throwing<AppsDeps>({
        appHostingUnsupportedReason: () => null,
        get: () => record as never,
        registrationGeneration: () => 1,
      }),
    )["apps.setThumbnail"]!;
    const send = async (identity: Identity) => {
      // A request whose body records any touch: Bun's Request reads a
      // stream body ahead, so the stream's own pull is no signal.
      let pulled = false;
      const real = new Request("http://localhost/api/apps/hello/thumbnail", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: '{"path":"/x.png"}',
      });
      const req = new Proxy(real, {
        get(target, key) {
          if (
            key === "body" ||
            key === "arrayBuffer" ||
            key === "text" ||
            key === "json" ||
            key === "bytes" ||
            key === "blob"
          )
            pulled = true;
          const value = Reflect.get(target, key, target) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      let status: number | string;
      try {
        const r = await handler(
          ctxOf(identity, { params: { name: "hello" }, req }),
        );
        status = r.kind === "error" ? r.status : "ok";
      } catch {
        status = "past the decision";
      }
      return { status, pulled };
    };
    expect(await send(pick("session owner u1"))).toEqual({
      status: 403,
      pulled: false,
    });
    expect((await send(pick("app u1 with an owner agent"))).pulled).toBe(false);
    // Enabling condition: an agent's body is read.
    expect((await send(pick("agent at privileged, u1"))).pulled).toBe(true);
  });
});
