// The asks.reply and asks.dismiss handlers against a delivery the test holds
// open. The office's own delivery reaches its acceptance decision without a
// step a test can hold, so the double-send guard is proven here, where the
// second request can land while the first is still in flight.
// The other ask route tests: asks-steps.test.ts, asks-messaging-drafts.test.ts,
// asks-answer-versions.test.ts and asks-sent-not-told.test.ts; their shared
// rig is server/test-support/ask-routes-fixture.ts.

import { afterEach, describe, expect, it } from "bun:test";
import type { AsksDeps } from "./asks.ts";
import type { RouteHandlerContext } from "../executor.ts";
import { type Identity } from "../../identity/index.ts";
import {
  ASK_SIMPLIFY_TEXT,
  ASK_SIMPLIFY_UNDO_TEXT,
} from "../../../shared/types.ts";
import { takePolicyEvents } from "../../policy/policy-events.ts";
import {
  plantFactsInvalid,
  restorePlantedPolicies,
} from "../../test-support/policy-plant.ts";
import { member, rig } from "../../test-support/ask-routes-fixture.ts";
import {
  userCapabilities,
  apiCapabilities,
  agentCapabilities,
  appCapabilities,
} from "../../policy/capabilities.ts";

describe("an answer in flight", () => {
  it("refuses a second reply or dismiss while the first is being delivered, and sends once", async () => {
    const { store, entry, handlers, ctx, held, delivered, outcome } = rig();
    const first = outcome(handlers["asks.reply"](ctx("Dwight")));
    await Promise.resolve();
    // The first delivery is held open: the guard, not a closed ask, answers.
    expect(delivered).toEqual(["Dwight"]);
    expect(store.get(entry.id)).not.toBeNull();
    const again = outcome(handlers["asks.reply"](ctx("Dwight")));
    const dismissed = outcome(handlers["asks.dismiss"](ctx()));
    // Task 1466ea8b: a postpone and a rewrite share the guard.
    const postponed = outcome(handlers["asks.postpone"](ctx()));
    const rewritten = outcome(handlers["asks.rewrite"](ctx("More context")));
    // Checked before awaiting them: a second delivery would wait forever on
    // the held promise.
    expect(delivered).toHaveLength(1);
    expect(await again).toBe("409 ask_busy");
    expect(await dismissed).toBe("409 ask_busy");
    expect(await postponed).toBe("409 ask_busy");
    expect(await rewritten).toBe("409 ask_busy");

    held[0].resolve({ ok: true });
    expect(await first).toBe("noContent");
    expect(store.get(entry.id)).toBeNull();
  });

  // A shared ask (task 9461c464): the guard is per ask, not per member.
  it("refuses a second member's reply or dismiss while the first member's is delivered, and sends once", async () => {
    const { store, handlers, ctx, held, delivered, outcome } = rig();
    const made = store.create({
      agentId: "a1",
      memberUserId: "u1",
      otherMemberUserIds: ["u2"],
      prompt: "Who locks up?",
    });
    if (!made.ok) throw new Error(made.code);
    const as = (userId: string, text?: string): RouteHandlerContext => ({
      ...ctx(text),
      identity: { ...member, userId },
      params: { askId: made.entry.id },
    });
    const first = outcome(handlers["asks.reply"](as("u1", "me")));
    await Promise.resolve();
    expect(delivered).toEqual(["me"]);
    const other = outcome(handlers["asks.reply"](as("u2", "me too")));
    const dismissed = outcome(handlers["asks.dismiss"](as("u2")));
    expect(delivered).toHaveLength(1);
    expect(await other).toBe("409 ask_busy");
    expect(await dismissed).toBe("409 ask_busy");
    held[0].resolve({ ok: true });
    expect(await first).toBe("noContent");
    expect(store.get(made.entry.id)).toBeNull();
  });

  it("lets the member answer again when the delivery is refused", async () => {
    const { store, entry, handlers, ctx, held, delivered, outcome } = rig();
    const first = outcome(handlers["asks.reply"](ctx("Dwight")));
    await Promise.resolve();
    held[0].resolve({
      ok: false,
      status: 429,
      code: "usage_cap",
      message: "capped",
    });
    expect(await first).toBe("429 usage_cap");
    expect(store.get(entry.id)).not.toBeNull();

    const retry = outcome(handlers["asks.reply"](ctx("Jim")));
    await Promise.resolve();
    expect(delivered).toEqual(["Dwight", "Jim"]);
    held[1].resolve({ ok: true });
    expect(await retry).toBe("noContent");
  });
});

describe("a simplify request (task 30915188)", () => {
  it("sends the fixed words once, flagged as a simplify; marks the ask only when the agent took it, and refuses a second while one waits", async () => {
    const {
      store,
      entry,
      handlers,
      ctx,
      held,
      delivered,
      deliveredFlags,
      outcome,
    } = rig();
    const first = outcome(handlers["asks.simplify"](ctx()));
    await Promise.resolve();
    expect(delivered).toEqual([ASK_SIMPLIFY_TEXT]);
    expect(deliveredFlags).toEqual([{ dismissed: false, simplify: true }]);
    // Not marked while the delivery is held open.
    expect(store.get(entry.id)?.simplifyRequestedAt).toBeUndefined();
    const busy = [
      outcome(handlers["asks.simplify"](ctx())),
      outcome(handlers["asks.reply"](ctx("Dwight"))),
      outcome(handlers["asks.dismiss"](ctx())),
    ];
    await Promise.resolve();
    // Checked before awaiting them: a second delivery would wait forever on
    // the held promise.
    expect(delivered).toHaveLength(1);
    expect(await Promise.all(busy)).toEqual([
      "409 ask_busy",
      "409 ask_busy",
      "409 ask_busy",
    ]);

    held[0].resolve({ ok: true });
    expect(await first).toBe("noContent");
    expect(typeof store.get(entry.id)?.simplifyRequestedAt).toBe("number");
    // Open, and waiting for the rewrite: no second message.
    const pending = outcome(handlers["asks.simplify"](ctx()));
    await Promise.resolve();
    expect(delivered).toHaveLength(1);
    expect(await pending).toBe("409 simplify_pending");
    // The member can still answer it.
    const reply = outcome(handlers["asks.reply"](ctx("Dwight")));
    await Promise.resolve();
    held[1].resolve({ ok: true });
    expect(await reply).toBe("noContent");
    expect(store.get(entry.id)).toBeNull();
  });

  it("is refused while a reply is being delivered", async () => {
    const { handlers, ctx, held, delivered, outcome } = rig();
    const reply = outcome(handlers["asks.reply"](ctx("Dwight")));
    await Promise.resolve();
    const simplify = outcome(handlers["asks.simplify"](ctx()));
    await Promise.resolve();
    expect(delivered).toEqual(["Dwight"]);
    expect(await simplify).toBe("409 ask_busy");
    held[0].resolve({ ok: true });
    expect(await reply).toBe("noContent");
  });

  it("leaves the ask unmarked when the delivery is refused, and the member can ask again", async () => {
    const { store, entry, handlers, ctx, held, delivered, outcome } = rig();
    const first = outcome(handlers["asks.simplify"](ctx()));
    await Promise.resolve();
    held[0].resolve({
      ok: false,
      status: 429,
      code: "usage_cap",
      message: "capped",
    });
    expect(await first).toBe("429 usage_cap");
    expect(store.get(entry.id)?.simplifyRequestedAt).toBeUndefined();

    const retry = outcome(handlers["asks.simplify"](ctx()));
    await Promise.resolve();
    expect(delivered).toEqual([ASK_SIMPLIFY_TEXT, ASK_SIMPLIFY_TEXT]);
    held[1].resolve({ ok: true });
    expect(await retry).toBe("noContent");
    expect(typeof store.get(entry.id)?.simplifyRequestedAt).toBe("number");
  });

  it("takes no text, not even a blank one, and sends nothing", async () => {
    const { store, entry, handlers, ctx, delivered, outcome } = rig();
    for (const text of ["Say it shorter", "", " "]) {
      const refused = outcome(handlers["asks.simplify"](ctx(text)));
      await Promise.resolve();
      expect([text, delivered]).toEqual([text, []]);
      expect(await refused).toBe("400 invalid_text");
    }
    expect(store.get(entry.id)?.simplifyRequestedAt).toBeUndefined();
  });

  it("answers 204 and brings back no ask the agent withdrew while the message was delivered", async () => {
    const { store, entry, handlers, ctx, held, outcome } = rig();
    const first = outcome(handlers["asks.simplify"](ctx()));
    await Promise.resolve();
    store.remove(entry.id, { outcome: "withdrawn" });
    held[0].resolve({ ok: true });
    expect(await first).toBe("noContent");
    expect(store.get(entry.id)).toBeNull();
    expect(store.listAll()).toEqual([]);
  });

  it("answers 204 and logs it when the mark cannot be written after the agent took the message", async () => {
    const { store, entry, handlers, ctx, held, delivered, outcome } = rig();
    const logged: unknown[][] = [];
    const error = console.error;
    console.error = (...args: unknown[]) => void logged.push(args);
    // The agent's acceptance settles the mark (task 3d7c839e).
    store.settleAnswer = () => {
      throw new Error("disk full");
    };
    try {
      const first = outcome(handlers["asks.simplify"](ctx()));
      await Promise.resolve();
      held[0].resolve({ ok: true });
      expect(await first).toBe("noContent");
    } finally {
      console.error = error;
    }
    expect(delivered).toHaveLength(1);
    expect(logged.map((args) => args.join(" ")).join("\n")).toContain(entry.id);
  });
});

describe("a simplify request withdrawn (task fc2021b7)", () => {
  it("is refused with nothing sent when no request waits; sends the fixed words once, flagged, and clears the mark only when the agent took them; the ask stays open", async () => {
    const {
      store,
      entry,
      handlers,
      ctx,
      held,
      delivered,
      deliveredFlags,
      deliveredUndone,
      outcome,
    } = rig();
    const none = outcome(handlers["asks.simplifyUndo"](ctx()));
    await Promise.resolve();
    expect(await none).toBe("409 simplify_not_pending");
    // Takes no text, as a simplify request.
    store.requestSimplify(entry.id, "u1");
    const texted = outcome(handlers["asks.simplifyUndo"](ctx("Keep it")));
    await Promise.resolve();
    expect(await texted).toBe("400 invalid_text");
    expect(delivered).toEqual([]);

    const undo = outcome(handlers["asks.simplifyUndo"](ctx()));
    await Promise.resolve();
    expect(delivered).toEqual([ASK_SIMPLIFY_UNDO_TEXT]);
    expect(deliveredFlags).toEqual([{ dismissed: false, simplify: false }]);
    expect(deliveredUndone).toEqual([true]);
    // Still marked while the delivery is held open, and nothing else goes.
    expect(typeof store.get(entry.id)?.simplifyRequestedAt).toBe("number");
    const busy = [
      outcome(handlers["asks.simplifyUndo"](ctx())),
      outcome(handlers["asks.reply"](ctx("Dwight"))),
    ];
    await Promise.resolve();
    expect(delivered).toHaveLength(1);
    expect(await Promise.all(busy)).toEqual(["409 ask_busy", "409 ask_busy"]);

    held[0].resolve({ ok: true });
    expect(await undo).toBe("noContent");
    expect(store.get(entry.id)?.simplifyRequestedAt).toBeUndefined();
    expect(store.get(entry.id)?.prompt).toBe("Who gives the toast?");
    // Nothing waits any more: no second withdrawal, and a new simplify goes.
    const again = outcome(handlers["asks.simplifyUndo"](ctx()));
    await Promise.resolve();
    expect(await again).toBe("409 simplify_not_pending");
    expect(delivered).toHaveLength(1);
    const simplify = outcome(handlers["asks.simplify"](ctx()));
    await Promise.resolve();
    expect(delivered).toEqual([ASK_SIMPLIFY_UNDO_TEXT, ASK_SIMPLIFY_TEXT]);
    held[1].resolve({ ok: true });
    expect(await simplify).toBe("noContent");
  });

  it("keeps the mark when the delivery is refused, and the member can withdraw again", async () => {
    const { store, entry, handlers, ctx, held, delivered, outcome } = rig();
    store.requestSimplify(entry.id, "u1");
    const first = outcome(handlers["asks.simplifyUndo"](ctx()));
    await Promise.resolve();
    held[0].resolve({
      ok: false,
      status: 429,
      code: "usage_cap",
      message: "capped",
    });
    expect(await first).toBe("429 usage_cap");
    expect(typeof store.get(entry.id)?.simplifyRequestedAt).toBe("number");

    const retry = outcome(handlers["asks.simplifyUndo"](ctx()));
    await Promise.resolve();
    expect(delivered).toEqual([ASK_SIMPLIFY_UNDO_TEXT, ASK_SIMPLIFY_UNDO_TEXT]);
    held[1].resolve({ ok: true });
    expect(await retry).toBe("noContent");
    expect(store.get(entry.id)?.simplifyRequestedAt).toBeUndefined();
  });

  it("answers 204 and keeps the rewrite when the agent rewrote the ask while the withdrawal was delivered", async () => {
    const { store, entry, handlers, ctx, held, outcome } = rig();
    store.requestSimplify(entry.id, "u1");
    const undo = outcome(handlers["asks.simplifyUndo"](ctx()));
    await Promise.resolve();
    const rewritten = store.edit(entry.id, "Toast: Dwight or Jim?");
    // A later clock, so a write after the rewrite would show in updatedAt.
    await new Promise((r) => setTimeout(r, 5));
    held[0].resolve({ ok: true });
    expect(await undo).toBe("noContent");
    // The rewrite as it was written, without the withdrawal's mark (task
    // 3d7c839e), which its settle drops.
    const { answering: _mark, ...asRewritten } = rewritten!;
    expect(store.get(entry.id)).toEqual(asRewritten);
    expect(rewritten?.originalPrompt).toBe("Who gives the toast?");
  });

  it("answers 204 and brings back no ask the agent withdrew while the message was delivered", async () => {
    const { store, entry, handlers, ctx, held, outcome } = rig();
    store.requestSimplify(entry.id, "u1");
    const undo = outcome(handlers["asks.simplifyUndo"](ctx()));
    await Promise.resolve();
    store.remove(entry.id, { outcome: "withdrawn" });
    held[0].resolve({ ok: true });
    expect(await undo).toBe("noContent");
    expect(store.listAll()).toEqual([]);
  });

  it("answers 204 and logs it when the mark cannot be cleared after the agent took the message", async () => {
    const { store, entry, handlers, ctx, held, delivered, outcome } = rig();
    store.requestSimplify(entry.id, "u1");
    const logged: unknown[][] = [];
    const error = console.error;
    console.error = (...args: unknown[]) => void logged.push(args);
    // The agent's acceptance settles the mark (task 3d7c839e).
    store.settleAnswer = () => {
      throw new Error("disk full");
    };
    try {
      const undo = outcome(handlers["asks.simplifyUndo"](ctx()));
      await Promise.resolve();
      held[0].resolve({ ok: true });
      expect(await undo).toBe("noContent");
    } finally {
      console.error = error;
    }
    expect(delivered).toEqual([ASK_SIMPLIFY_UNDO_TEXT]);
    expect(logged.map((args) => args.join(" ")).join("\n")).toContain(entry.id);
  });
});

// Two apps registered in the same millisecond have the same createdAt, which
// the real server cannot set up on purpose; only the name tells their asks
// apart (task 1f453011).
describe("an app's own asks", () => {
  const asApp = (appName: string): Identity => ({
    scope: "app",
    userId: "u1",
    role: "member",
    appName,
    capabilities: appCapabilities(null),
  });

  it("reach only the app of the same name, at the same registration time", async () => {
    const { store, handlers, outcome } = rig();
    const made = store.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Merge the queue?",
      app: { name: "one", createdAt: 1 },
    });
    if (!made.ok) throw new Error(made.code);
    const id = made.entry.id;
    const ctx = (appName: string, body: unknown = {}): RouteHandlerContext => ({
      identity: asApp(appName),
      params: { askId: id },
      body,
      rawBody: "",
      query: new URLSearchParams(),
      req: new Request("http://localhost/"),
    });
    const listed = async (appName: string) => {
      const r = await handlers["asks.appList"](ctx(appName));
      return r.kind === "json"
        ? (r.body as Array<{ id: string }>).map((e) => e.id)
        : r;
    };
    expect(await listed("one")).toEqual([id]);
    expect(await outcome(handlers["asks.appGet"](ctx("one")))).toBe("json 200");

    expect(await listed("two")).toEqual([]);
    for (const [opId, body] of [
      ["asks.appGet", {}],
      ["asks.appEdit", { text: "spoof" }],
      ["asks.appDelete", {}],
    ] as const)
      expect(`${opId} ${await outcome(handlers[opId](ctx("two", body)))}`).toBe(
        `${opId} 404 not_found`,
      );
    expect(store.get(id)?.prompt).toBe("Merge the queue?");
  });
});

// "... and automate" (task 33891b5b): only an ask the agent could decide
// alone next time takes it. Everywhere else every answer route refuses
// `automate` before anything happens: nothing sent to a contact or the
// agent, the ask still open. Without `automate` the same
// answers keep working as before (the dismiss of an ask with no agent).
describe("an answer with automate on an ask that cannot be automated", () => {
  const DRAFT = { app: "whatsapp", routeId: "r1", text: "see you at 5" };
  const settle = () => new Promise((r) => setImmediate(r));
  const quick = (p: Promise<string>) =>
    Promise.race([p, settle().then(() => "still pending")]);
  const ROUTES = [
    ["asks.reply", { text: "Yes" }],
    ["asks.dismiss", {}],
    ["asks.postpone", {}],
    ["asks.rewrite", {}],
  ] as const;

  function automateRig() {
    const contactSends: string[] = [];
    const t = rig({
      messaging: {
        answer: async (entry) => {
          contactSends.push(entry.id);
          return { kind: "deliver", text: "SENT", outcome: "replied" };
        },
      },
    });
    const make = (fields: Record<string, unknown>) => {
      const made = t.store.create({
        agentId: "a1",
        memberUserId: "u1",
        prompt: "Which one?",
        ...fields,
      } as Parameters<typeof t.store.create>[0]);
      if (!made.ok) throw new Error(made.code);
      return made.entry;
    };
    const asks = {
      app: make({ app: { name: "one", createdAt: 1 } }),
      draft: make({ options: ["Send", "Don't send"], messaging: DRAFT }),
      step: make({ step: { kind: "browser-pairing" } }),
      noAgent: make({
        agentId: "",
        office: { feature: "whatsapp", name: "WhatsApp" },
        page: { recipients: ["u1"] },
      }),
    };
    const send = (opId: string, askId: string, body: Record<string, unknown>) =>
      quick(
        t.outcome(
          t.handlers[opId]({
            ...t.ctx(),
            params: { askId },
            body,
          }),
        ),
      );
    return { ...t, asks, contactSends, send };
  }

  it("every answer route is 409 automate_not_offered on an app's ask, a messaging draft, a step ask and an ask with no agent, words or blank; nothing sent or closed", async () => {
    const t = automateRig();
    for (const [kind, entry] of Object.entries(t.asks))
      for (const [opId, body] of ROUTES)
        for (const automate of ["Always pick the same", ""])
          expect(
            `${kind} ${opId} ${await t.send(opId, entry.id, { ...body, automate })}`,
          ).toBe(`${kind} ${opId} 409 automate_not_offered`);
    expect([t.delivered, t.contactSends]).toEqual([[], []]);
    for (const entry of Object.values(t.asks))
      expect(t.store.get(entry.id)?.simplifyRequestedAt).toBeUndefined();
    expect(
      Object.values(t.asks).filter((e) => t.store.get(e.id) === null),
    ).toHaveLength(0);
  });

  it("a draft the caller may not answer stays 404 with automate: no 409 tells an owner, a token or an agent that it exists", async () => {
    const t = automateRig();
    const others: Identity[] = [
      { ...member, userId: "u-owner", role: "owner" },
      {
        scope: "api",
        userId: "u1",
        role: "member",
        apiTokenId: "tok1",
        apiTokenName: "laptop",
        capabilities: apiCapabilities(),
      },
      {
        scope: "agent",
        userId: "u1",
        agentId: "a1",
        role: "member",
        capabilities: agentCapabilities(false),
      },
    ];
    for (const identity of others)
      for (const [opId, body] of ROUTES) {
        const r = await quick(
          t.outcome(
            t.handlers[opId]({
              ...t.ctx(),
              identity,
              params: { askId: t.asks.draft.id },
              body: { ...body, automate: "x" },
            }),
          ),
        );
        expect(`${identity.scope} ${opId} ${r}`).toBe(
          `${identity.scope} ${opId} 404 not_found`,
        );
      }
    expect([t.delivered, t.contactSends]).toEqual([[], []]);
  });

  it("without automate, the ask with no agent still closes on a dismiss (the refusal is automate's, not the ask's)", async () => {
    const t = automateRig();
    expect(await t.send("asks.dismiss", t.asks.noAgent.id, {})).toBe(
      "noContent",
    );
    expect(t.store.get(t.asks.noAgent.id)).toBeNull();
  });

  it("automateOffered: an agent's plain ask only; not an app's ask, a draft, an ask with no agent, a step, a secret or a sudo request", async () => {
    const { automateOffered } = await import("../../../shared/types.ts");
    const plain = { agentId: "a1" };
    expect(
      [
        plain,
        { ...plain, app: { name: "one", createdAt: 1 } },
        { ...plain, messaging: DRAFT },
        { agentId: "" },
        { ...plain, step: { kind: "browser-pairing" as const } },
        {
          ...plain,
          secret: {
            requestId: "r1",
            name: "GH_TOKEN",
            hosts: ["api.github.com"],
            form: { kind: "authorization" as const },
            reason: "PR",
          },
        },
        {
          ...plain,
          sudo: { requestId: "r2", command: "apt update", cwd: "/w" },
        },
      ].map((e) => automateOffered(e as Parameters<typeof automateOffered>[0])),
    ).toEqual([true, false, false, false, false, false, false]);
  });
});

// Task 00d83732 slice 18: who reads and answers an ask is ask.see (and
// ask.ownerView for an office owner). A failure of the rules is a 500 with
// its code at each answer site, nothing delivered; a list leaves the ask out.
describe("a failure of the policy core", () => {
  afterEach(restorePlantedPolicies);
  const call = (
    t: ReturnType<typeof rig>,
    name: string,
    params: Record<string, string> = {},
    body: unknown = {},
  ) =>
    t.handlers[name]({
      identity: member,
      params: { askId: t.entry.id, ...params },
      body,
      rawBody: "",
      query: new URLSearchParams(),
      req: new Request("http://localhost/"),
      callerSessionIdHash: "sess-hash",
    });
  // The outcome, or "pending" when the handler waits (a delivery held open).
  const settle = async (
    t: ReturnType<typeof rig>,
    pending: ReturnType<typeof call>,
  ) =>
    Promise.race([
      t.outcome(pending),
      new Promise<string>((r) => setTimeout(() => r("pending"), 200)),
    ]);

  // MUTANT: readableBy or runAction reads the failure as not found (404),
  // or as readable (the reply is delivered: "pending"), or a list reads it
  // as visible (each dies on the list).
  it("reply, dismiss, ack, the command run, the file and the action run answer 500 with the code; nothing is delivered; the list leaves the ask out", async () => {
    const t = rig({
      commandRuns: {
        run: async () => {
          throw new Error("unused");
        },
      } as unknown as AsksDeps["commandRuns"],
    });
    // The enabling state: the member lists and reads the ask.
    const listed = (await call(t, "asks.list")) as {
      kind: string;
      body?: unknown;
    };
    expect((listed.body as unknown[] | undefined)?.length).toBe(1);
    plantFactsInvalid("ask-facts-invalid");
    const outcomes = [
      await settle(t, call(t, "asks.reply", {}, { text: "Pat" })),
      await settle(t, call(t, "asks.dismiss", {}, {})),
      await settle(t, call(t, "asks.ack")),
      await settle(t, call(t, "asks.runCommand", {}, { command: "ls" })),
      await settle(t, call(t, "asks.getFile", { filename: "a.txt" })),
      await settle(t, call(t, "asks.runAction")),
    ];
    expect(outcomes).toEqual(Array(6).fill("500 policy_facts_invalid"));
    expect(t.delivered).toEqual([]);
    const after = (await call(t, "asks.list")) as { body?: unknown };
    expect(after.body).toEqual([]);
    takePolicyEvents();
  });

  // An office owner answers another member's ask through ask.ownerView,
  // asked only when ask.see says no. Only ask.ownerView fails here. MUTANT:
  // readableBy reads ask.ownerView's failure as shown (the reply is
  // delivered: "pending") or as not shown (404) (dies on the list).
  it("an office owner on another member's ask: a failure of ask.ownerView alone answers 500 with the code; nothing is delivered", async () => {
    const t = rig({ isOfficeOwner: (id) => id === "u-owner" });
    const owner: Identity = {
      scope: "user",
      userId: "u-owner",
      role: "owner",
      capabilities: userCapabilities(),
    };
    const as = (name: string, body: unknown = {}) =>
      t.handlers[name]({
        identity: owner,
        params: { askId: t.entry.id },
        body,
        rawBody: "",
        query: new URLSearchParams(),
        req: new Request("http://localhost/"),
        callerSessionIdHash: "sess-hash",
      });
    // The enabling state: the owner lists u1's ask as another member's.
    const others = (await as("asks.listOthers")) as { body?: unknown };
    expect((others.body as unknown[] | undefined)?.length).toBe(1);
    plantFactsInvalid("ask-facts-invalid", undefined, "ask.ownerView");
    expect([
      await settle(t, as("asks.reply", { text: "Pat" })),
      await settle(t, as("asks.getFile")),
    ]).toEqual(["500 policy_facts_invalid", "500 policy_facts_invalid"]);
    expect(t.delivered).toEqual([]);
    takePolicyEvents();
  });
});
