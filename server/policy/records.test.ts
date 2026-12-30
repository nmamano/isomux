// Row 8 of the policy core, the record family (task 00d83732 slice 9): the
// checks a handler makes on the stored record it then changes or reads. Cedar decides
// (rules/record.cedar, facts from records.ts); there was no shadow (Isomux
// PM's ruling, as for slice 3), so this grid is the check.
//
// The oracle is the TS rule as it decided before the switch, frozen in
// server/test-support/records-frozen.ts. The grid runs each action on
// identities shaped as their mint sites make them (a session, an API token,
// an agent token at each access stop and from before the slider, a run
// token, an app) and on records whose ids are the caller's, another's,
// absent, or the caller's OTHER id (an agent id that equals the caller's
// user id), so a rule that compares the wrong pair of ids is seen. The test
// states the facts the rules can read (FACTS) and that the cells reach every
// equality class of each, per action. The owner lookup is counted: it runs
// only for a delete by an identity that is not room-bound, once.

import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  AGENT_ACCESS_STOPS,
  agentLimitsAt,
  belowStandard,
} from "../../shared/agent-access.ts";
import { type Identity } from "../identity/index.ts";
import {
  loadCedarPolicies,
  restoreShippedCedarPolicies,
  setCedarPoliciesForTest,
  shippedPolicyText,
  unloadCedarPoliciesForTest,
} from "./cedar.ts";
import { decide, type RecordAction } from "./core.ts";
import { takePolicyEvents } from "./policy-events.ts";
import {
  frozenChatDeleteAllowed,
  frozenChatEditAllowed,
  frozenChatMarkReadAllowed,
  frozenDmChangeAllowed,
  frozenTaskChangeAllowed,
} from "../test-support/records-frozen.ts";
import {
  chatDeleteAllowed,
  chatEditAllowed,
  chatMarkReadAllowed,
  dmChangeAllowed,
  isRoomBoundAgent,
  loadRecordFacts,
  messageLogReadAllowed,
  taskChangeAllowed,
  type RecordFields,
} from "./records.ts";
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

// The caller is member "u1", or its agent "a1"; "u2" and "a2" are another
// member and agent.
const USER_IDS = ["u1", null] as const;

function identities(): { name: string; identity: Identity }[] {
  const out: { name: string; identity: Identity }[] = [];
  for (const userId of USER_IDS) {
    const who = userId ?? "no user";
    out.push(
      {
        name: `session ${who}`,
        identity: {
          scope: "user",
          userId,
          role: "member",
          capabilities: userCapabilities(),
        } as Identity,
      },
      {
        name: `api token ${who}`,
        identity: {
          scope: "api",
          userId,
          role: "member",
          capabilities: apiCapabilities(),
          apiTokenId: "t1",
        } as Identity,
      },
      {
        name: `run ${who}`,
        identity: {
          scope: "cron-run",
          userId,
          role: "member",
          capabilities: runCapabilities(),
          cronjobId: "j1",
          runId: "r1",
        } as Identity,
      },
      {
        name: `app ${who}`,
        identity: {
          scope: "app",
          userId,
          role: "member",
          capabilities: appCapabilities(null),
        } as Identity,
      },
    );
    // An app with a live owner agent "a1" at each stop (appIdentityFromToken):
    // below Standard it carries that agent's stop and limits (task 747764ec).
    for (const access of AGENT_ACCESS_STOPS) {
      const limits = agentLimitsAt(access);
      out.push({
        name: `app of an agent at ${access}, ${who}`,
        identity: {
          scope: "app",
          userId,
          role: "member",
          appName: "hello",
          ownerAgentId: "a1",
          ...(limits ? { ownerAgent: { access, limits } } : {}),
          capabilities: appCapabilities(access === "privileged"),
        } as Identity,
      });
    }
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

// Task 747764ec, after the frozen TS rule: an app whose owner agent is below
// Standard changes only the tasks that agent created, as the agent does.
const appOfAgentBelowStandard = (identity: Identity) =>
  identity.scope === "app" &&
  identity.ownerAgent !== undefined &&
  belowStandard(identity.ownerAgent.access);

// Each record id is the caller's, another's, absent, or the caller's other
// id ("u1" where an agent id goes, "a1" where a user id goes).
const TASKS = [undefined, "a1", "a2", "u1"].map((createdByAgentId) =>
  createdByAgentId === undefined ? {} : { createdByAgentId },
);
const POSTS = ["u1", "u2", "", "a1"].flatMap((userId) =>
  [undefined, "a1", "a2", "u1"].map((agentId) =>
    agentId === undefined ? { userId } : { userId, agentId },
  ),
);
const DMS = ["u1", "u2", "", "a1"].map((userId) => ({ userId }));
const LOGS = DMS;

// Task eea114cc, newer than the frozen TS rules: a member's whole message log
// is for that member's agents at Standard or above.
const readsWholeLog = (identity: Identity, memberId: string) =>
  identity.scope === "agent" &&
  !(identity.agentAccess && belowStandard(identity.agentAccess)) &&
  identity.userId !== null &&
  identity.userId === memberId;

interface Cell {
  name: string;
  action: RecordAction;
  identity: Identity;
  record: RecordFields;
  owner: boolean;
  // The frozen TS answer, and the live (Cedar) one.
  frozen: () => boolean;
  live: () => unknown;
}

function cells(): Cell[] {
  const out: Cell[] = [];
  for (const { name, identity } of IDENTITIES) {
    for (const task of TASKS)
      out.push({
        name: `${name} / task ${JSON.stringify(task)}`,
        action: "record.task.change",
        identity,
        record: task,
        owner: false,
        frozen: () =>
          appOfAgentBelowStandard(identity)
            ? task.createdByAgentId === identity.ownerAgentId
            : frozenTaskChangeAllowed(identity, task),
        live: () => taskChangeAllowed(identity, task),
      });
    for (const post of POSTS) {
      out.push({
        name: `${name} / edit ${JSON.stringify(post)}`,
        action: "record.chat.edit",
        identity,
        record: post,
        owner: false,
        frozen: () => frozenChatEditAllowed(identity, post),
        live: () => chatEditAllowed(identity, post),
      });
      for (const owner of [false, true])
        out.push({
          name: `${name} / delete ${JSON.stringify(post)}${owner ? ", owner" : ""}`,
          action: "record.chat.delete",
          identity,
          record: post,
          owner,
          frozen: () => frozenChatDeleteAllowed(identity, post, () => owner),
          live: () => chatDeleteAllowed(identity, post, () => owner),
        });
    }
    out.push({
      name: `${name} / markRead`,
      action: "record.chat.markRead",
      identity,
      record: {},
      owner: false,
      frozen: () => frozenChatMarkReadAllowed(identity),
      live: () => chatMarkReadAllowed(identity),
    });
    for (const log of LOGS)
      out.push({
        name: `${name} / message log ${JSON.stringify(log)}`,
        action: "record.messages.read",
        identity,
        record: log,
        owner: false,
        frozen: () => readsWholeLog(identity, log.userId),
        live: () => messageLogReadAllowed(identity, log.userId),
      });
    // A DM caller always has a user (pairOf refuses one without).
    if (identity.userId)
      for (const message of DMS)
        out.push({
          name: `${name} / dm ${JSON.stringify(message)}`,
          action: "record.dm.change",
          identity,
          record: message,
          owner: false,
          frozen: () => frozenDmChangeAllowed(identity, message),
          live: () => dmChangeAllowed(identity, message),
        });
  }
  return out;
}

const CELLS = cells();

function cedar(c: Cell) {
  return decide(
    loadRecordFacts(
      c.action,
      c.identity,
      c.record,
      c.action === "record.chat.delete" ? () => c.owner : undefined,
    ),
  );
}

describe("record.*: the Cedar rules", () => {
  // MUTANT: in the rules, drop the `!= ""` on an id comparison (an agent or
  // a user with no id would own a record with none), let a privileged agent
  // take the agent arm of ownership, or let a room-bound agent use the owner
  // arm of a delete (each dies on the list).
  test("answer as the frozen TS rule on every cell of the grid", () => {
    const wrong: string[] = [];
    const answers = new Map<RecordAction, Set<boolean>>();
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
    expect([...answers.keys()].sort()).toEqual([
      "record.chat.delete",
      "record.chat.edit",
      "record.chat.markRead",
      "record.dm.change",
      "record.messages.read",
      "record.task.change",
    ]);
    expect(takePolicyEvents()).toEqual([]);
  });

  // The PM's condition for a switch with no shadow: the facts the rules can
  // read are stated here, and the cells reach every equality class of each,
  // per action. A rule that reads a new fact fails the first assertion (add
  // the fact here, and its classes below); a fact whose classes the cells do
  // not reach fails the second. MUTANT: a record or identity dimension
  // dropped from the grid (dies on the class table).
  test("reach every equality class of every fact the rules read", () => {
    const FACTS = {
      principal: [
        "agentId",
        "officeOwner",
        "privileged",
        "reachAgentId",
        "scope",
        "stopRank",
        "userId",
      ],
      resource: ["agentId", "createdByAgentId", "userId"],
      context: [] as string[],
    };
    // The record fields each action carries ("" otherwise).
    const CARRIES: Record<RecordAction, string[]> = {
      "record.task.change": ["createdByAgentId"],
      "record.chat.edit": ["agentId", "userId"],
      "record.chat.delete": ["agentId", "userId"],
      "record.chat.markRead": [],
      "record.dm.change": ["userId"],
      "record.messages.read": ["userId"],
    };
    const ALL = [
      "both-empty",
      "caller-empty",
      "record-empty",
      "equal",
      "different",
    ];
    const cls = (p: string, r: string) =>
      p === "" && r === ""
        ? "both-empty"
        : p === ""
          ? "caller-empty"
          : r === ""
            ? "record-empty"
            : p === r
              ? "equal"
              : "different";
    const reached = new Map<string, Set<string>>();
    const add = (key: string, value: string) =>
      reached.set(key, (reached.get(key) ?? new Set()).add(value));
    for (const c of CELLS) {
      const req = loadRecordFacts(
        c.action,
        c.identity,
        c.record,
        c.action === "record.chat.delete" ? () => c.owner : undefined,
      );
      expect({
        principal: Object.keys(req.principal).sort(),
        resource: Object.keys(req.resource).sort(),
        context: Object.keys(req.context).sort(),
      }).toEqual(FACTS);
      const p = req.principal;
      add(`${c.action} scope`, p.scope);
      add(`${c.action} stopRank`, String(p.stopRank));
      add(`${c.action} privileged`, String(p.privileged));
      add(`${c.action} officeOwner`, String(p.officeOwner));
      for (const field of CARRIES[c.action])
        for (const id of ["userId", "agentId", "reachAgentId"] as const)
          add(
            `${c.action} ${id}~${field}`,
            cls(p[id], req.resource[field as keyof typeof req.resource]),
          );
    }
    const want = new Map<string, string[]>();
    for (const action of Object.keys(CARRIES) as RecordAction[]) {
      want.set(`${action} scope`, ["agent", "api", "app", "cron-run", "user"]);
      want.set(`${action} stopRank`, ["0", "1", "2", "3", "4", "5"]);
      want.set(`${action} privileged`, ["false", "true"]);
      want.set(
        `${action} officeOwner`,
        action === "record.chat.delete" ? ["false", "true"] : ["false"],
      );
      for (const field of CARRIES[action])
        for (const id of ["userId", "agentId", "reachAgentId"])
          // A DM caller always has a user (pairOf).
          want.set(
            `${action} ${id}~${field}`,
            action === "record.dm.change" && id === "userId"
              ? ["different", "equal", "record-empty"]
              : ALL,
          );
    }
    const got = Object.fromEntries(
      [...reached].map(([k, v]) => [k, [...v].sort()]),
    );
    const expected = Object.fromEntries(
      [...want].map(([k, v]) => [k, [...v].sort()]),
    );
    expect(got).toEqual(expected);
  });

  // The security cells, independent of the TS rule. MUTANT: a rule edit
  // that changes TS and Cedar together.
  test("the spec cells", () => {
    const pick = (name: string) =>
      IDENTITIES.find((i) => i.name === name)!.identity;
    const allow = (
      action: RecordAction,
      identity: Identity,
      record: RecordFields,
      owner = false,
    ) =>
      decide(
        loadRecordFacts(
          action,
          identity,
          record,
          action === "record.chat.delete" ? () => owner : undefined,
        ),
      ).allow;
    const office = pick("agent at office, u1");
    const standard = pick("agent at standard, u1");
    const privileged = pick("agent at privileged, u1");
    const member = pick("session u1");
    // An agent below Standard changes only a task it created.
    expect(
      allow("record.task.change", office, { createdByAgentId: "a1" }),
    ).toBe(true);
    expect(
      allow("record.task.change", office, { createdByAgentId: "a2" }),
    ).toBe(false);
    expect(allow("record.task.change", office, {})).toBe(false);
    expect(allow("record.task.change", standard, {})).toBe(true);
    // So does an app of one (task 747764ec): only the tasks of its owner
    // agent, not its own (an app's task names no agent) nor another's.
    const appOfOffice = pick("app of an agent at office, u1");
    expect(
      allow("record.task.change", appOfOffice, { createdByAgentId: "a1" }),
    ).toBe(true);
    expect(
      allow("record.task.change", appOfOffice, { createdByAgentId: "a2" }),
    ).toBe(false);
    expect(allow("record.task.change", appOfOffice, {})).toBe(false);
    expect(
      allow("record.task.change", pick("app of an agent at standard, u1"), {}),
    ).toBe(true);
    expect(allow("record.task.change", pick("app u1"), {})).toBe(true);
    // A room-bound agent edits only its own post, never its manager's.
    expect(
      allow("record.chat.edit", standard, { userId: "u1", agentId: "a1" }),
    ).toBe(true);
    expect(allow("record.chat.edit", standard, { userId: "u1" })).toBe(false);
    // An office owner deletes another's post, unless it is a room-bound agent.
    expect(allow("record.chat.delete", member, { userId: "u2" }, true)).toBe(
      true,
    );
    expect(allow("record.chat.delete", member, { userId: "u2" }, false)).toBe(
      false,
    );
    expect(
      allow("record.chat.delete", privileged, { userId: "u2" }, true),
    ).toBe(true);
    // A post with no user is owned by no caller through the user arm.
    expect(
      allow("record.chat.edit", pick("session no user"), { userId: "" }),
    ).toBe(false);
    // A room-bound agent never moves a read pointer; a privileged one does.
    expect(allow("record.chat.markRead", standard, {})).toBe(false);
    expect(allow("record.chat.markRead", privileged, {})).toBe(true);
    // A DM message is changed only by the member who wrote it.
    expect(allow("record.dm.change", member, { userId: "u1" })).toBe(true);
    expect(allow("record.dm.change", member, { userId: "u2" })).toBe(false);
    // A member's whole message log: their agents at Standard or above, and
    // nothing else that acts for them.
    const reads = IDENTITIES.filter((i) =>
      allow("record.messages.read", i.identity, { userId: "u1" }),
    ).map((i) => i.name);
    expect(reads.sort()).toEqual([
      "agent at privileged, u1",
      "agent at standard, u1",
      "agent before the slider, privileged, u1",
      "agent before the slider, u1",
    ]);
    expect(allow("record.messages.read", standard, { userId: "u2" })).toBe(
      false,
    );
  });
});

describe("record.*: the owner lookup", () => {
  // MUTANT: look the owner answer up for every identity, or for every
  // action in the loader, or twice in chatDeleteAllowed (TS and the shadow
  // each asking).
  test("runs once for a delete by an identity that is not room-bound, else never", () => {
    const wrong: string[] = [];
    for (const { name, identity } of IDENTITIES) {
      const want = isRoomBoundAgent(identity) ? 0 : 1;
      let calls = 0;
      chatDeleteAllowed(identity, { userId: "u2" }, () => {
        calls += 1;
        return false;
      });
      if (calls !== want) wrong.push(`${name}: delete ${calls}, want ${want}`);
      for (const action of [
        "record.task.change",
        "record.chat.edit",
        "record.chat.delete",
        "record.chat.markRead",
        "record.dm.change",
        "record.messages.read",
      ] as const) {
        if (action === "record.dm.change" && !identity.userId) continue;
        let loaded = 0;
        loadRecordFacts(action, identity, { userId: "u2" }, () => {
          loaded += 1;
          return false;
        });
        const expected = action === "record.chat.delete" ? want : 0;
        if (loaded !== expected)
          wrong.push(`${name}: loader ${action} ${loaded}, want ${expected}`);
      }
    }
    expect(wrong).toEqual([]);
    // The enabling identities: both counts are reached.
    expect(IDENTITIES.some((i) => isRoomBoundAgent(i.identity))).toBe(true);
    expect(IDENTITIES.some((i) => !isRoomBoundAgent(i.identity))).toBe(true);
    expect(takePolicyEvents()).toEqual([]);
  });
});

describe("a failure of the policy core", () => {
  const member = IDENTITIES.find((i) => i.name === "session u1")!.identity;
  const mine = { userId: "u1" };
  const agent = IDENTITIES.find((i) => i.name === "agent at standard, u1")!;
  // Each function on a cell the rules allow.
  const answers = () => ({
    "record.task.change": taskChangeAllowed(member, {}),
    "record.chat.edit": chatEditAllowed(member, mine),
    "record.chat.delete": chatDeleteAllowed(member, mine, () => false),
    "record.chat.markRead": chatMarkReadAllowed(member),
    "record.dm.change": dmChangeAllowed(member, mine),
    "record.messages.read": messageLogReadAllowed(agent.identity, "u1"),
  });

  // MUTANT: a function that answers a failed decision as an allow.
  test("refuses at every record site: no rules loaded, or facts-invalid", () => {
    expect(new Set(Object.values(answers()))).toEqual(new Set([true]));
    unloadCedarPoliciesForTest();
    planted = true;
    const unloaded = Object.values(answers());
    expect(unloaded.filter((a) => a === true)).toEqual([]);
    expect(takePolicyEvents().filter((e) => e.kind !== "engine-error")).toEqual(
      [],
    );
    const text = shippedPolicyText();
    const at = text.indexOf('@id("record-facts-invalid")');
    const unless = text.indexOf("unless {", at);
    expect([at > 0, unless > at]).toEqual([true, true]);
    setCedarPoliciesForTest(
      `${text.slice(0, unless)}unless { false &&${text.slice(unless + "unless {".length)}`,
    );
    const invalid = Object.values(answers());
    expect(invalid.filter((a) => a === true)).toEqual([]);
    expect(
      takePolicyEvents().filter((e) => e.kind !== "facts-invalid"),
    ).toEqual([]);
  });
});
