// "Reply and save rule" (task 4898c572) on the handler rig: reply, dismiss
// and postpone take `rule`, the agent's suggested rule as the card showed it.
// The line is saved first, through the instructions-line step's own path
// (deps.steps.isStepDone says the line is held; deps.stepRuns.routeOf gives
// the PUT and deps.stepRuns.dispatch runs it as the caller), and then the
// answer goes with ruleSaved and the ask closes with the rule. Here the
// dispatch and the delivery are held open, so the order, the busy guard and
// a failed send after the write can be seen. The real PUT, the audit row and
// the push are in server/test-support/ask-suggested-rule.test.ts.

import { describe, expect, it } from "bun:test";
import type { AsksDeps } from "./asks.ts";
import type { AskClosure, AskEntry, AskStep } from "../../../shared/types.ts";
import { type Identity } from "../../identity/index.ts";
import { agentCapabilities } from "../../policy/capabilities.ts";
import type { AskChange } from "../../asks.ts";
import { rig } from "../../test-support/ask-routes-fixture.ts";

const LINE = "Tab order and copy changes: go with your pick, tell me after.";
// The rig's agent a1 is in room r1, managed by u1.
const RULE = { scope: "agent", targetId: "a1", line: LINE } as const;
const ROUTE = {
  method: "PUT" as const,
  path: "/api/agents/a1/instructions",
  body: { instructions: LINE, version: "v1" },
};

type Held<T> = { resolve: (v: T) => void; reject: (e: Error) => void };

// An open ask as the store loads it, for the fields the create does not
// take (automateScope, an automateRequest).
const stored = (id: string, fields: Partial<AskEntry> = {}): AskEntry => ({
  id,
  agentId: "a1",
  memberUserId: "u1",
  prompt: "Who takes the import bug?",
  createdAt: 1,
  updatedAt: 1,
  automateText: LINE,
  ...fields,
});

function ruleRig(over: Partial<AsksDeps> = {}, preload: AskEntry[] = []) {
  const changes: AskChange[] = [];
  const closures: AskClosure[] = [];
  // The steps the save asked about, and the picks the route was built with.
  const doneAsked: AskStep[] = [];
  const routed: Array<{ step: AskStep; pick: unknown }> = [];
  const dispatched: unknown[] = [];
  const dispatchHeld: Held<{ status: number; body: unknown }>[] = [];
  // The line is held once a dispatch succeeded, or from the start.
  const state = { held: false };
  const contactSends: string[] = [];
  const t = rig(
    {
      steps: {
        check: () => {
          throw new Error("unused");
        },
        isStepDone: async (entry) => {
          doneAsked.push(entry.step);
          return state.held;
        },
      },
      stepRuns: {
        routeOf: (step, _member, _session, pick) => {
          routed.push({ step, pick });
          return { ok: true, routes: [ROUTE] };
        },
        dispatch: (_identity, route) => {
          dispatched.push(route);
          return new Promise((resolve, reject) =>
            dispatchHeld.push({
              resolve: (r) => {
                if (r.status < 400) state.held = true;
                resolve(r);
              },
              reject,
            }),
          );
        },
      },
      messaging: {
        answer: async (entry) => {
          contactSends.push(entry.id);
          return { kind: "deliver", text: "SENT", outcome: "replied" };
        },
      },
      ...over,
    },
    {
      persistence: {
        load: () =>
          preload.length > 0
            ? { kind: "data", value: preload }
            : { kind: "missing" },
        save: () => {},
        quarantine: () => {
          throw new Error("the preloaded asks did not load");
        },
      },
      onChange: (c) => changes.push(c),
      history: {
        record: (_entry: AskEntry, closure: AskClosure) =>
          void closures.push(closure),
        recordEvent: () => {},
      } as never,
    },
  );
  const make = (fields: Record<string, unknown> = {}) => {
    const made = t.store.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Who takes the import bug?",
      automateText: LINE,
      ...fields,
    } as Parameters<typeof t.store.create>[0]);
    if (!made.ok) throw new Error(made.code);
    return made.entry.id;
  };
  const call = (opId: string, askId: string, body: Record<string, unknown>) =>
    t.outcome(t.handlers[opId]({ ...t.ctx(), params: { askId }, body }));
  // Lets every pending microtask and timer-free continuation run.
  const settle = () => new Promise((r) => setImmediate(r));
  const quick = (p: Promise<string>) =>
    Promise.race([p, settle().then(() => "still pending")]);
  // Each delivery's options as the handler sent them.
  const deliveredOpts: Array<Record<string, unknown>> = [];
  const deliver = t.deps.deliver;
  t.deps.deliver = (identity, entry, text, opts) => {
    deliveredOpts.push(opts as unknown as Record<string, unknown>);
    return deliver(identity, entry, text, opts);
  };
  return {
    ...t,
    changes,
    closures,
    doneAsked,
    routed,
    dispatched,
    dispatchHeld,
    state,
    contactSends,
    deliveredOpts,
    make,
    call,
    settle,
    quick,
  };
}

const ANSWERS = [
  ["asks.reply", { text: "Jim" }, "replied"],
  ["asks.dismiss", {}, "dismissed"],
  ["asks.postpone", { text: "Next week" }, "postponed"],
] as const;

describe("an answer with the suggested rule", () => {
  it("saves the line first through the instructions-line step's route, then sends the answer with ruleSaved, and closes with the rule (reply, dismiss, postpone)", async () => {
    for (const [opId, body, outcome] of ANSWERS) {
      const t = ruleRig();
      const id = t.make();
      const pending = t.call(opId, id, { ...body, rule: RULE });
      await t.settle();
      const step = {
        kind: "instructions-line",
        scope: "agent",
        line: LINE,
        targetId: "a1",
      };
      expect({ opId, asked: t.doneAsked, routed: t.routed }).toEqual({
        opId,
        asked: [step as AskStep],
        routed: [
          { step: step as AskStep, pick: { scope: "agent", line: LINE } },
        ],
      });
      expect(t.dispatched).toEqual([ROUTE]);
      // Nothing goes to the agent while the write is out.
      expect(t.delivered).toEqual([]);
      t.dispatchHeld[0].resolve({ status: 200, body: {} });
      await t.settle();
      expect(t.delivered).toHaveLength(1);
      expect({ opId, ruleSaved: t.deliveredOpts[0].ruleSaved }).toEqual({
        opId,
        ruleSaved: { scope: "agent", line: LINE },
      });
      // No rule stage: no automate words go.
      expect(t.deliveredOpts[0].automate).toBeUndefined();
      t.held[0].resolve({ ok: true });
      expect(await pending).toBe("noContent");
      expect(t.store.get(id)).toBeNull();
      expect({
        opId,
        closures: t.closures.map((c) => [c.outcome, c.rule]),
      }).toEqual({
        opId,
        closures: [[outcome, LINE]],
      });
    }
  });

  it("a line the instructions already hold: no write, the answer still goes with ruleSaved and the ask closes with the rule", async () => {
    const t = ruleRig();
    t.state.held = true;
    const id = t.make();
    const pending = t.call("asks.reply", id, { text: "Jim", rule: RULE });
    await t.settle();
    expect(t.dispatched).toEqual([]);
    expect(t.delivered).toEqual(["Jim"]);
    expect(t.deliveredOpts[0].ruleSaved).toEqual({
      scope: "agent",
      line: LINE,
    });
    t.held[0].resolve({ ok: true });
    expect(await pending).toBe("noContent");
    expect(t.closures.map((c) => c.rule)).toEqual([LINE]);
  });

  it("a refused write answers the route with the write's refusal; nothing goes to the agent and the ask stays open", async () => {
    const t = ruleRig();
    const id = t.make();
    const pending = t.call("asks.reply", id, { text: "Jim", rule: RULE });
    await t.settle();
    t.dispatchHeld[0].resolve({
      status: 403,
      body: { error: { code: "member_not_allowed", message: "no" } },
    });
    expect(await pending).toBe("403 member_not_allowed");
    expect(t.delivered).toEqual([]);
    expect(t.store.get(id)).not.toBeNull();
    expect(t.closures).toEqual([]);
  });

  it("holds the ask busy from before the write: a second answer, with or without the rule, is 409 ask_busy and there is one write", async () => {
    const t = ruleRig();
    const id = t.make();
    const first = t.call("asks.reply", id, { text: "Jim", rule: RULE });
    // Sent before the first gets past any await.
    const others = [
      t.quick(t.call("asks.reply", id, { text: "Dwight", rule: RULE })),
      t.quick(t.call("asks.dismiss", id, { rule: RULE })),
      t.quick(t.call("asks.reply", id, { text: "Dwight" })),
    ];
    expect(await Promise.all(others)).toEqual([
      "409 ask_busy",
      "409 ask_busy",
      "409 ask_busy",
    ]);
    expect(t.dispatched).toHaveLength(1);
    t.dispatchHeld[0].resolve({ status: 200, body: {} });
    await t.settle();
    t.held[0].resolve({ ok: true });
    expect(await first).toBe("noContent");
    expect(t.delivered).toEqual(["Jim"]);
  });

  it("a send refused after the write leaves the line saved and the ask open; the retry finds the line held, writes nothing and sends", async () => {
    const t = ruleRig();
    const id = t.make();
    const first = t.call("asks.reply", id, { text: "Jim", rule: RULE });
    await t.settle();
    t.dispatchHeld[0].resolve({ status: 200, body: {} });
    await t.settle();
    t.held[0].resolve({
      ok: false,
      status: 429,
      code: "usage_cap",
      message: "capped",
    });
    expect(await first).toBe("429 usage_cap");
    expect(t.store.get(id)).not.toBeNull();
    expect(t.state.held).toBe(true);
    const retry = t.call("asks.reply", id, { text: "Jim", rule: RULE });
    await t.settle();
    expect(t.dispatched).toHaveLength(1);
    t.held[1].resolve({ ok: true });
    expect(await retry).toBe("noContent");
    expect(t.closures.map((c) => c.rule)).toEqual([LINE]);
  });

  it("a plain answer saves no rule: no write, no ruleSaved, no rule on the closure", async () => {
    const t = ruleRig();
    const id = t.make();
    const pending = t.call("asks.reply", id, { text: "Jim" });
    await t.settle();
    t.held[0].resolve({ ok: true });
    expect(await pending).toBe("noContent");
    expect([t.dispatched, t.doneAsked]).toEqual([[], []]);
    expect(t.deliveredOpts[0].ruleSaved).toBeUndefined();
    expect(t.closures.map((c) => c.rule)).toEqual([undefined]);
  });
});

describe("a rule that is not the one on the ask now", () => {
  it("is 409 rule_changed: nothing written or sent, the ask open, and the ask is sent again so the card redraws", async () => {
    const cases: [string, Record<string, unknown>, Record<string, unknown>][] =
      [
        ["another line", {}, { ...RULE, line: "Always pick Jim." }],
        ["a trailing space", {}, { ...RULE, line: `${LINE} ` }],
        ["another scope", {}, { ...RULE, scope: "room" }],
        ["another target", {}, { ...RULE, targetId: "a2" }],
        // The room of the agent is r1 now; the card drew another one.
        [
          "a room that is not the agent's now",
          { automateScope: "room" },
          { ...RULE, scope: "room", targetId: "r-old" },
        ],
        ["no automateText", { automateText: undefined }, RULE],
        // "Rewrite and automate" words wait for the answer.
        [
          "pending automate words",
          { automateRequest: { at: 2, words: "Always Jim" } },
          RULE,
        ],
      ];
    for (const [label, fields, rule] of cases)
      for (const [opId, body] of ANSWERS) {
        const id = "abcd0042";
        const t = ruleRig({}, [stored(id, fields as Partial<AskEntry>)]);
        const before = t.changes.length;
        expect(
          `${label} ${opId} ${await t.quick(t.call(opId, id, { ...body, rule }))}`,
        ).toBe(`${label} ${opId} 409 rule_changed`);
        expect([label, t.dispatched, t.delivered]).toEqual([label, [], []]);
        expect(t.store.get(id)).not.toBeNull();
        expect(
          t.changes
            .slice(before)
            .filter((c) => c.kind === "upserted" && c.entry.id === id).length,
        ).toBe(1);
      }
  });

  it("the room rule the card drew is saved when the agent is still in that room", async () => {
    const id = "abcd0043";
    const t = ruleRig({}, [stored(id, { automateScope: "room" })]);
    const pending = t.call("asks.reply", id, {
      text: "Jim",
      rule: { scope: "room", targetId: "r1", line: LINE },
    });
    await t.settle();
    expect(t.routed.map((r) => r.step)).toEqual([
      { kind: "instructions-line", scope: "room", line: LINE, targetId: "r1" },
    ] as AskStep[]);
    t.dispatchHeld[0].resolve({ status: 200, body: {} });
    await t.settle();
    t.held[0].resolve({ ok: true });
    expect(await pending).toBe("noContent");
  });
});

describe("a rule where none may go", () => {
  it("is 409 automate_not_offered on an app's ask, a messaging draft, a step ask and an ask with no agent, on reply, dismiss and postpone; nothing written, sent to a contact or the agent, or closed", async () => {
    const t = ruleRig();
    const asks = {
      app: t.make({
        automateText: undefined,
        app: { name: "one", createdAt: 1 },
      }),
      draft: t.make({
        automateText: undefined,
        options: ["Send", "Don't send"],
        messaging: { app: "whatsapp", routeId: "r1", text: "see you at 5" },
      }),
      step: t.make({
        automateText: undefined,
        step: { kind: "browser-pairing" },
      }),
      noAgent: t.make({
        automateText: undefined,
        agentId: "",
        office: { feature: "whatsapp", name: "WhatsApp" },
        page: { recipients: ["u1"] },
      }),
    };
    for (const [kind, id] of Object.entries(asks))
      for (const [opId, body] of ANSWERS)
        expect(
          `${kind} ${opId} ${await t.quick(t.call(opId, id, { ...body, rule: RULE }))}`,
        ).toBe(`${kind} ${opId} 409 automate_not_offered`);
    expect([t.dispatched, t.delivered, t.contactSends]).toEqual([[], [], []]);
    for (const id of Object.values(asks))
      expect(t.store.get(id)).not.toBeNull();
  });

  it("is 409 automate_not_offered at the rule stage (a dismiss there declines the proposed rule; it saves no suggested one)", async () => {
    const id = "abcd0044";
    const t = ruleRig({}, [
      stored(id, {
        automateRequest: {
          at: 2,
          words: "",
          answer: { outcome: "replied", text: "Jim", at: 2 },
        },
      }),
    ]);
    expect(await t.quick(t.call("asks.dismiss", id, { rule: RULE }))).toBe(
      "409 automate_not_offered",
    );
    expect([t.dispatched, t.delivered]).toEqual([[], []]);
  });

  it("is 400 invalid_rule with automate, in a bad shape, and on rewrite, simplify and the simplify withdrawal; nothing written or sent", async () => {
    const t = ruleRig();
    const id = t.make();
    const bad: [string, string, Record<string, unknown>][] = [
      [
        "asks.reply",
        "with automate",
        { text: "Jim", rule: RULE, automate: "x" },
      ],
      ["asks.dismiss", "with blank automate", { rule: RULE, automate: "" }],
      ["asks.reply", "a string", { text: "Jim", rule: LINE }],
      [
        "asks.reply",
        "no line",
        { text: "Jim", rule: { scope: "agent", targetId: "a1" } },
      ],
      [
        "asks.reply",
        "a number line",
        { text: "Jim", rule: { ...RULE, line: 5 } },
      ],
      [
        "asks.reply",
        "no target",
        { text: "Jim", rule: { scope: "agent", line: LINE } },
      ],
      [
        "asks.reply",
        "an unknown scope",
        { text: "Jim", rule: { ...RULE, scope: "office" } },
      ],
      ["asks.rewrite", "on rewrite", { text: "Shorter", rule: RULE }],
      ["asks.simplify", "on simplify", { rule: RULE }],
      ["asks.simplifyUndo", "on the withdrawal", { rule: RULE }],
    ];
    for (const [opId, label, body] of bad)
      expect(`${opId} ${label} ${await t.quick(t.call(opId, id, body))}`).toBe(
        `${opId} ${label} 400 invalid_rule`,
      );
    expect([t.dispatched, t.delivered]).toEqual([[], []]);
    expect(t.store.get(id)?.simplifyRequestedAt).toBeUndefined();
  });
});
describe("the rule stage's satisfied step", () => {
  // The ask after the member's "You do it" answer: open at the rule stage.
  const ruleStage = (id: string): AskEntry =>
    stored(id, {
      automateRequest: {
        at: 2,
        words: "You do it",
        answer: { outcome: "replied", text: "You do it", at: 3 },
      },
    });
  const sentStep = {
    kind: "instructions-line",
    scope: "member",
    line: LINE,
    targetId: "u1",
  } as AskStep;
  const agentIdentity: Identity = {
    scope: "agent",
    userId: "u1",
    agentId: "a1",
    role: "member",
    capabilities: agentCapabilities(false),
  };

  function editRig(held: boolean) {
    return ruleRig(
      {
        steps: {
          check: async () => ({ ok: true, step: sentStep }),
          isStepDone: async () => held,
        },
      },
      [ruleStage("abcd0042")],
    );
  }

  // The agent's edit: the route passes its own ask finder.
  const callEdit = (t: ReturnType<typeof editRig>, id: string) =>
    t.outcome(
      t.handlers["agents.editAsk"]({
        ...t.ctx(),
        identity: agentIdentity,
        params: { id: "a1", askId: id },
        body: { step: sentStep },
      }),
    );

  it("the agent attaches a rule whose line the instructions already hold: the ask closes as done with the rule, and no save route runs", async () => {
    const t = editRig(true);
    const id = "abcd0042";
    expect(await callEdit(t, id)).toBe("json 200");
    // No save route: the line is already in the instructions.
    expect(t.routed).toEqual([]);
    expect(t.dispatched).toEqual([]);
    expect(t.store.get(id)).toBeNull();
    expect(t.closures.map((c) => [c.outcome, c.rule])).toEqual([
      ["replied", LINE],
    ]);
  });

  it("a rule whose line does not hold yet: the ask stays open with the step, as before", async () => {
    const t = editRig(false);
    const id = "abcd0042";
    expect(await callEdit(t, id)).toBe("json 200");
    expect(t.store.get(id)?.step).toEqual(sentStep);
    expect(t.closures).toEqual([]);
    expect(t.routed).toEqual([]);
    expect(t.dispatched).toEqual([]);
  });
});
