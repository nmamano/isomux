// The asks.reply and asks.dismiss handlers against a delivery the test holds
// open. The office's own delivery reaches its acceptance decision without a
// step a test can hold, so the double-send guard is proven here, where the
// second request can land while the first is still in flight.

import {
  afterEach,
  describe,
  expect,
  it,
  setSystemTime,
  spyOn,
} from "bun:test";

import { askHandlers, type AsksDeps } from "./asks.ts";
import {
  createAskStore,
  type AskPersistence,
  type AskStoreDeps,
} from "../../asks.ts";
import type { AskHistory } from "../../ask-history.ts";
import type { RouteHandler, RouteHandlerContext } from "../executor.ts";
import type { Identity } from "../../identity/index.ts";
import {
  AGENT_CAPABILITIES,
  API_CAPABILITIES,
  APP_CAPABILITIES,
  USER_CAPABILITIES,
} from "../../identity/index.ts";
import type { MessagingAnswerResult } from "../../messaging/replies.ts";
import type { UserSendAcceptance } from "../../internal-types.ts";
import type { AskRunResult } from "../../ask-command-runner.ts";
import {
  ASK_SIMPLIFY_TEXT,
  ASK_SIMPLIFY_UNDO_TEXT,
  type AskClosure,
  type AskEntry,
} from "../../../shared/types.ts";
import { takePolicyEvents } from "../../policy/policy-events.ts";
import {
  plantFactsInvalid,
  restorePlantedPolicies,
} from "../../test-support/policy-plant.ts";

const member: Identity = {
  scope: "user",
  userId: "u1",
  role: "member",
  capabilities: USER_CAPABILITIES,
};

// `storeDeps`: the store's file and history, for a test that boots a
// second store from what the first wrote (task 3d7c839e).
function rig(
  over: Partial<AsksDeps> = {},
  storeDeps: Partial<AskStoreDeps> = {},
) {
  const store = createAskStore({
    persistence: {
      load: () => ({ kind: "missing" }),
      save: () => {},
      quarantine: () => true,
    },
    ...storeDeps,
  });
  const held: Array<{
    resolve: (result: UserSendAcceptance) => void;
    reject: (err: Error) => void;
  }> = [];
  const delivered: string[] = [];
  // Each delivery's dismiss and simplify flags.
  const deliveredFlags: Array<{ dismissed: boolean; simplify: boolean }> = [];
  // Each delivery's simplify-withdrawn flag.
  const deliveredUndone: boolean[] = [];
  // Each delivery's postponed flag.
  const deliveredPostponed: boolean[] = [];
  const deps: AsksDeps = {
    store,
    history: {
      record: () => {},
      recordEvent: () => {},
      members: () => [],
      has: () => false,
      get: () => null,
      getById: () => null,
      list: () => ({ items: [], nextBefore: null }),
      listEvents: () => ({ items: [], nextBefore: null }),
      recordPage: () => {},
      pageAskId: () => null,
      getByPageId: () => null,
      listPaged: () => ({ ok: true, items: [] }),
      reopen: () => {},
    },
    agent: () => ({ roomId: "r1", managerUserId: "u1" }),
    // Every app registered at the same moment: only the name tells two apart.
    app: () => ({ createdAt: 1, ownerUserId: "u1", targetAgentId: "a1" }),
    memberByName: () => null,
    memberName: () => "pat",
    memberCanSeeRoom: () => true,
    memberRoomHidden: () => false,
    roomMemberIds: () => [],
    isOfficeOwner: () => false,
    canReadAgentLogs: () => false,
    // Step asks (task c71cb60f): unused here.
    steps: {
      check: () => {
        throw new Error("unused");
      },
      isStepDone: () => {
        throw new Error("unused");
      },
    },
    affordances: {
      checkCommand: () => ({ ok: true }) as never,
      probeEditFile: async () => null,
      probeReadFile: async () => null,
      copyReadFile: async () => null,
      serveInPlace: async () => null,
    },
    filePath: () => null,
    contentTypeFor: () => "application/octet-stream",
    untrustedFileHeaders: () => ({}),
    deliver: (_identity, _entry, text, opts) => {
      delivered.push(text);
      deliveredFlags.push({
        dismissed: opts.dismissed,
        simplify: opts.simplify === true,
      });
      deliveredUndone.push(opts.simplifyUndone === true);
      deliveredPostponed.push(opts.postponed === true);
      return new Promise((resolve, reject) => held.push({ resolve, reject }));
    },
    ...over,
  };
  const handlers = askHandlers(deps);
  const made = store.create({
    agentId: "a1",
    memberUserId: "u1",
    prompt: "Who gives the toast?",
  });
  if (!made.ok) throw new Error(made.code);
  const { entry } = made;
  const ctx = (text?: string): RouteHandlerContext => ({
    identity: member,
    params: { askId: entry.id },
    body: text === undefined ? {} : { text },
    rawBody: "",
    query: new URLSearchParams(),
    req: new Request("http://localhost/"),
  });
  const outcome = async (pending: ReturnType<(typeof handlers)[string]>) => {
    const r = await pending;
    if (r.kind === "error") return `${r.status} ${r.code}`;
    return r.kind === "json" ? `json ${r.status ?? 200}` : r.kind;
  };
  return {
    deps,
    store,
    entry,
    handlers,
    ctx,
    held,
    delivered,
    deliveredFlags,
    deliveredUndone,
    deliveredPostponed,
    outcome,
  };
}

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

// Step asks (task c71cb60f): the create hands the step to the step check
// and stores the step and the link it gives; the agent sends no link with
// a step, and neither changes after the create. The check itself is
// server/step-asks.test.ts.
describe("a step ask", () => {
  const STEP = { kind: "browser-pairing" };
  const CHECKED = {
    ok: true as const,
    step: { kind: "browser-pairing" as const },
    link: "/integrations/browser",
  };
  function stepRig(answer: Awaited<ReturnType<AsksDeps["steps"]["check"]>>) {
    const inputs: unknown[] = [];
    const t = rig({
      memberByName: (name) =>
        name === "nil" ? { id: "u-owner", name: "nil" } : null,
      steps: {
        check: async (input) => {
          inputs.push(input);
          return answer;
        },
        isStepDone: async () => false,
      },
    });
    const create = (body: Record<string, unknown>) =>
      t.handlers["agents.createAsk"]({
        ...t.ctx(),
        params: { id: "a1" },
        body,
      });
    return { ...t, inputs, create };
  }

  it("stores the step and the link the check gives, and passes the check who the ask is for", async () => {
    const t = stepRig(CHECKED);
    const made = await t.create({ text: "Pair your Chrome?", step: STEP });
    expect([made.kind, made.kind === "json" ? made.status : null]).toEqual([
      "json",
      201,
    ]);
    const stored = t.store
      .listAll()
      .find((e) => e.prompt === "Pair your Chrome?")!;
    expect([stored.step, stored.link, stored.memberUserId]).toEqual([
      { kind: "browser-pairing" },
      "/integrations/browser",
      "u1",
    ]);
    await t.create({ text: "Sign in?", step: STEP, member: "nil" });
    expect(t.inputs).toEqual([
      {
        step: STEP,
        agentId: "a1",
        roomId: "r1",
        managerUserId: "u1",
        memberUserId: "u1",
        memberNamed: false,
      },
      {
        step: STEP,
        agentId: "a1",
        roomId: "r1",
        managerUserId: "u1",
        memberUserId: "u-owner",
        memberNamed: true,
      },
    ]);
  });

  it("answers the check's refusal, and refuses a link with a step before checking it", async () => {
    const t = stepRig({
      ok: false,
      status: 409,
      code: "step_done",
      message: "done",
    });
    const before = t.store.listAll().length;
    expect(await t.outcome(t.create({ text: "Pair?", step: STEP }))).toBe(
      "409 step_done",
    );
    expect(
      await t.outcome(
        t.create({ text: "Pair?", step: STEP, link: "/integrations/browser" }),
      ),
    ).toBe("400 invalid_request");
    expect(t.inputs).toHaveLength(1);
    expect(t.store.listAll()).toHaveLength(before);
  });

  it("keeps the step and its link through an edit; the rest of the ask still edits", async () => {
    const t = stepRig(CHECKED);
    await t.create({ text: "Pair your Chrome?", step: STEP });
    const stored = t.store
      .listAll()
      .find((e) => e.prompt === "Pair your Chrome?")!;
    const edit = (body: Record<string, unknown>) =>
      t.outcome(
        t.handlers["agents.editAsk"]({
          ...t.ctx(),
          params: { id: "a1", askId: stored.id },
          body,
        }),
      );
    expect(await edit({ text: "Pair?", step: { kind: "github-link" } })).toBe(
      "400 invalid_request",
    );
    expect(await edit({ text: "Pair?", link: "/integrations/mcp" })).toBe(
      "400 invalid_request",
    );
    expect(await edit({ text: "Pair?", link: "" })).toBe("400 invalid_request");
    // A plain ask cannot gain a step either.
    expect(
      await t.outcome(
        t.handlers["agents.editAsk"]({
          ...t.ctx(),
          params: { id: "a1", askId: t.entry.id },
          body: { text: "Toast?", step: STEP },
        }),
      ),
    ).toBe("400 invalid_request");
    expect(await edit({ text: "Pair your Chrome now?" })).toBe("json 200");
    expect(t.store.get(stored.id)).toMatchObject({
      prompt: "Pair your Chrome now?",
      step: { kind: "browser-pairing" },
      link: "/integrations/browser",
    });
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
    capabilities: APP_CAPABILITIES,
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

// A WhatsApp reply draft (task d03a61d8, slice 2b): only the row's member,
// signed in, answers it, and the answer goes to the replies module before the
// agent is told. The dispatch by app is server/messaging/replies.test.ts; what
// each answer sends is server/whatsapp/replies.test.ts;
// here the module is a fake whose results the test picks.
describe("a WhatsApp reply draft", () => {
  const DRAFT = { app: "whatsapp", routeId: "r1", text: "see you at 5" };
  const settle = () => new Promise((r) => setImmediate(r));
  // A refusal answers before any delivery: one held open shows as pending
  // instead of hanging the test.
  const quick = (p: Promise<string>) =>
    Promise.race([p, settle().then(() => "still pending")]);
  const as = (
    identity: Identity,
    t: ReturnType<typeof rig>,
    id: string,
    text?: string,
  ) => ({
    ...t.ctx(text),
    identity,
    params: { askId: id },
  });
  const owner: Identity = { ...member, userId: "u-owner", role: "owner" };
  const apiToken: Identity = {
    scope: "api",
    userId: "u1",
    role: "member",
    apiTokenId: "tok1",
    apiTokenName: "laptop",
    capabilities: API_CAPABILITIES,
  };
  const agent: Identity = {
    scope: "agent",
    userId: "u1",
    agentId: "a1",
    role: "member",
    capabilities: AGENT_CAPABILITIES,
  };

  function draftRig() {
    const calls: {
      askId: string;
      dismissed: boolean;
      text: string | undefined;
      tag?: "postpone" | "rewrite";
    }[] = [];
    const results: Array<
      MessagingAnswerResult | Promise<MessagingAnswerResult>
    > = [];
    // Whether each draft the module got carried the may-have-gone-out mark
    // (task 6f8bf5b4).
    const marks: boolean[] = [];
    // Each close's outcome, as the store's history got it.
    const closes: string[] = [];
    const history = {
      record: (entry: AskEntry, closure: AskClosure) =>
        closes.push(`${entry.id} ${closure.outcome}`),
      recordEvent: () => {},
      reopen: () => {},
      has: () => false,
      getById: () => null,
    } as unknown as AskHistory;
    const t = rig(
      {
        isOfficeOwner: (userId) => userId === "u-owner",
        messaging: {
          answer: async (entry, input) => {
            calls.push({ askId: entry.id, ...input });
            marks.push(entry.messaging?.mayHaveGoneOut === true);
            return (
              results.shift() ?? {
                kind: "deliver",
                text: "SENT NOTICE",
                outcome: "replied",
              }
            );
          },
        },
      },
      { history },
    );
    const made = t.store.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Send to Mom?",
      options: ["Send", "Don't send"],
      messaging: DRAFT,
    });
    if (!made.ok) throw new Error(made.code);
    return { ...t, draft: made.entry, calls, results, closes, marks };
  }

  it("an owner, the member's API token and an agent get 404 for Send, Don't send, a dismiss, a postpone and a rewrite: nothing sent, nobody told; the member's Send goes", async () => {
    const t = draftRig();
    for (const [who, identity] of [
      ["owner", owner],
      ["api token", apiToken],
      ["agent", agent],
    ] as const) {
      for (const [opId, text] of [
        ["asks.reply", "Send"],
        ["asks.reply", "Don't send"],
        ["asks.dismiss", undefined],
        ["asks.postpone", "Later"],
        ["asks.rewrite", "Shorter"],
        ["asks.simplify", undefined],
      ] as const)
        expect(
          `${who} ${opId} ${await quick(t.outcome(t.handlers[opId](as(identity, t, t.draft.id, text))))}`,
        ).toBe(`${who} ${opId} 404 not_found`);
    }
    expect(t.calls).toEqual([]);
    expect(t.delivered).toEqual([]);
    expect(t.store.get(t.draft.id)).not.toBeNull();

    // The same owner and token answer a plain ask: the draft refused them.
    for (const identity of [owner, apiToken]) {
      const plain = t.store.create({
        agentId: "a1",
        memberUserId: "u1",
        prompt: "Toast?",
      });
      if (!plain.ok) throw new Error(plain.code);
      const pending = t.outcome(
        t.handlers["asks.reply"](as(identity, t, plain.entry.id, "Send")),
      );
      await settle();
      t.held.at(-1)!.resolve({ ok: true });
      expect(await pending).toBe("noContent");
    }
    // A plain ask never reaches WhatsApp, whatever its words.
    expect(t.calls).toEqual([]);

    const sent = t.outcome(
      t.handlers["asks.reply"](as(member, t, t.draft.id, "Send")),
    );
    await settle();
    expect(t.calls).toEqual([
      { askId: t.draft.id, dismissed: false, text: "Send" },
    ]);
    expect(t.delivered.at(-1)).toBe("SENT NOTICE");
    t.held.at(-1)!.resolve({ ok: true });
    expect(await sent).toBe("noContent");
    expect(t.store.get(t.draft.id)).toBeNull();
  });

  it("a dismiss goes to the module with the member's note, and the agent gets the module's words", async () => {
    const t = draftRig();
    t.results.push({
      kind: "deliver",
      text: "NOT SENT: not now",
      outcome: "dismissed",
    });
    const pending = t.outcome(
      t.handlers["asks.dismiss"](as(member, t, t.draft.id, "not now")),
    );
    await settle();
    expect(t.calls).toEqual([
      { askId: t.draft.id, dismissed: true, text: "not now" },
    ]);
    expect(t.delivered).toEqual(["NOT SENT: not now"]);
    expect(t.deliveredFlags).toEqual([{ dismissed: true, simplify: false }]);
    t.held[0].resolve({ ok: true });
    expect(await pending).toBe("noContent");
    expect(t.store.get(t.draft.id)).toBeNull();
  });

  it("a send that fails answers its status and keeps the ask open, with nothing told; the next Send can go", async () => {
    const t = draftRig();
    t.results.push({
      kind: "fail",
      status: 504,
      code: "whatsapp_unknown",
      error: "no answer",
    });
    expect(
      await quick(
        t.outcome(t.handlers["asks.reply"](as(member, t, t.draft.id, "Send"))),
      ),
    ).toBe("504 whatsapp_unknown");
    expect(t.delivered).toEqual([]);
    expect(t.store.get(t.draft.id)).not.toBeNull();
    const again = t.outcome(
      t.handlers["asks.reply"](as(member, t, t.draft.id, "Send")),
    );
    await settle();
    t.held[0].resolve({ ok: true });
    expect(await again).toBe("noContent");
    expect(t.calls).toHaveLength(2);
  });

  // Task 6f8bf5b4: a Send with no answer in time may have gone out. The
  // draft keeps a mark, so the module words a later answer that way.
  const sendUnknown: MessagingAnswerResult = {
    kind: "fail",
    status: 504,
    code: "messaging_send_unknown",
    error: "no answer in time",
  };

  it("a Send with no answer in time marks the open draft as may have gone out; the next answer reaches the module with the mark", async () => {
    const t = draftRig();
    t.results.push(sendUnknown);
    expect(
      await quick(
        t.outcome(t.handlers["asks.reply"](as(member, t, t.draft.id, "Send"))),
      ),
    ).toBe("504 messaging_send_unknown");
    expect(t.delivered).toEqual([]);
    expect(t.store.get(t.draft.id)?.messaging).toEqual({
      ...DRAFT,
      mayHaveGoneOut: true,
    });
    // Twice in a row: still one mark, still open.
    t.results.push(sendUnknown);
    expect(
      await quick(
        t.outcome(t.handlers["asks.reply"](as(member, t, t.draft.id, "Send"))),
      ),
    ).toBe("504 messaging_send_unknown");
    t.results.push({ kind: "deliver", text: "TOLD", outcome: "replied" });
    const next = t.outcome(
      t.handlers["asks.reply"](as(member, t, t.draft.id, "Don't send")),
    );
    await settle();
    expect(t.marks).toEqual([false, true, true]);
    expect(t.delivered).toEqual(["TOLD"]);
    t.held[0].resolve({ ok: true });
    expect(await next).toBe("noContent");
    expect(t.store.get(t.draft.id)).toBeNull();
  });

  it("any other failed answer leaves the draft unmarked: a refused send, no link, another 504, an app this release does not know", async () => {
    for (const res of [
      { status: 502, code: "messaging_send_failed" },
      { status: 502, code: "messaging_not_linked" },
      { status: 504, code: "whatsapp_unknown" },
      { status: 409, code: "messaging_app_unknown" },
    ] as const) {
      const t = draftRig();
      t.results.push({ kind: "fail", ...res, error: "no" });
      expect(
        await quick(
          t.outcome(
            t.handlers["asks.reply"](as(member, t, t.draft.id, "Send")),
          ),
        ),
      ).toBe(`${res.status} ${res.code}`);
      expect([res.code, t.store.get(t.draft.id)?.messaging]).toEqual([
        res.code,
        DRAFT,
      ]);
    }
  });

  it("a mark the store cannot write is logged; the member still gets the 504 and the ask stays open", async () => {
    const t = draftRig();
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      t.store.markSendUnknown = () => {
        throw new Error("EROFS");
      };
      t.results.push(sendUnknown);
      expect(
        await quick(
          t.outcome(
            t.handlers["asks.reply"](as(member, t, t.draft.id, "Send")),
          ),
        ),
      ).toBe("504 messaging_send_unknown");
      expect(logged).toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
    expect(t.delivered).toEqual([]);
    expect(t.store.get(t.draft.id)).not.toBeNull();
  });

  it("a row gone at Send time: the agent gets the notice, the ask closes and the member gets the 409", async () => {
    const t = draftRig();
    t.results.push({
      kind: "deliver",
      text: "ROW GONE",
      outcome: "replied",
      refusal: {
        status: 409,
        code: "messaging_route_gone",
        error: "the row is gone",
      },
    });
    const pending = t.outcome(
      t.handlers["asks.reply"](as(member, t, t.draft.id, "Send")),
    );
    await settle();
    expect(t.delivered).toEqual(["ROW GONE"]);
    t.held[0].resolve({ ok: true });
    expect(await pending).toBe("409 messaging_route_gone");
    expect(t.store.get(t.draft.id)).toBeNull();
  });

  it("a second answer while the first is with WhatsApp is 409 ask_busy: one send", async () => {
    const t = draftRig();
    let release!: (r: MessagingAnswerResult) => void;
    t.results.push(new Promise((r) => (release = r)));
    const first = t.outcome(
      t.handlers["asks.reply"](as(member, t, t.draft.id, "Send")),
    );
    await settle();
    expect(t.calls).toHaveLength(1);
    expect(
      await quick(
        t.outcome(t.handlers["asks.reply"](as(member, t, t.draft.id, "Send"))),
      ),
    ).toBe("409 ask_busy");
    expect(
      await quick(
        t.outcome(t.handlers["asks.dismiss"](as(member, t, t.draft.id))),
      ),
    ).toBe("409 ask_busy");
    for (const opId of [
      "asks.postpone",
      "asks.rewrite",
      "asks.simplify",
    ] as const)
      expect(
        `${opId} ${await quick(t.outcome(t.handlers[opId](as(member, t, t.draft.id))))}`,
      ).toBe(`${opId} 409 ask_busy`);
    expect(t.calls).toHaveLength(1);
    release({ kind: "deliver", text: "SENT NOTICE", outcome: "replied" });
    await settle();
    t.held[0].resolve({ ok: true });
    expect(await first).toBe("noContent");
    expect(t.calls).toHaveLength(1);
  });

  // Task 0962b9d2: Postpone and Rewrite on a draft send nothing and close it;
  // the module words the agent's message, and a rewrite is drafted again as
  // a new ask, so the card gets no rewrite mark.
  it("a postpone goes to the module with the member's note and the postpone tag; the agent gets the module's words flagged postponed; the ask closes as postponed", async () => {
    const t = draftRig();
    for (const note of ["Circle back at: 6pm", undefined]) {
      const made = t.store.create({
        agentId: "a1",
        memberUserId: "u1",
        prompt: "Send to Mom?",
        options: ["Send", "Don't send"],
        messaging: DRAFT,
      });
      if (!made.ok) throw new Error(made.code);
      const id = made.entry.id;
      t.results.push({
        kind: "deliver",
        text: `POSTPONED ${note}`,
        outcome: "postponed",
      });
      const pending = t.outcome(
        t.handlers["asks.postpone"](as(member, t, id, note)),
      );
      await settle();
      expect(t.calls.at(-1)).toEqual({
        askId: id,
        dismissed: false,
        text: note,
        tag: "postpone",
      });
      expect(t.delivered.at(-1)).toBe(`POSTPONED ${note}`);
      expect([t.deliveredFlags.at(-1), t.deliveredPostponed.at(-1)]).toEqual([
        { dismissed: false, simplify: false },
        true,
      ]);
      t.held.at(-1)!.resolve({ ok: true });
      expect(await pending).toBe("noContent");
      expect(t.closes.at(-1)).toBe(`${id} postponed`);
      expect(t.store.get(id)).toBeNull();
    }
    expect(t.calls).toHaveLength(2);
  });

  it("a rewrite, with words or blank, and a simplify go to the module with the rewrite tag; the agent gets the module's words with no rewrite or postpone flag; the ask closes as replied, never marked", async () => {
    const t = draftRig();
    for (const [opId, words] of [
      ["asks.rewrite", "Shorter, no emoji"],
      ["asks.rewrite", undefined],
      ["asks.rewrite", "   "],
      ["asks.simplify", undefined],
    ] as const) {
      const made = t.store.create({
        agentId: "a1",
        memberUserId: "u1",
        prompt: "Send to Mom?",
        options: ["Send", "Don't send"],
        messaging: DRAFT,
      });
      if (!made.ok) throw new Error(made.code);
      const id = made.entry.id;
      t.results.push({
        kind: "deliver",
        text: `REWRITE ${opId} ${words}`,
        outcome: "replied",
      });
      const pending = t.outcome(t.handlers[opId](as(member, t, id, words)));
      await settle();
      expect(t.calls.at(-1)).toEqual({
        askId: id,
        dismissed: false,
        // A blank field is no words.
        text: words?.trim() ? words : undefined,
        tag: "rewrite",
      });
      expect(t.delivered.at(-1)).toBe(`REWRITE ${opId} ${words}`);
      expect([t.deliveredFlags.at(-1), t.deliveredPostponed.at(-1)]).toEqual([
        { dismissed: false, simplify: false },
        false,
      ]);
      // Marked or not, the ask is still open until the close.
      expect(t.store.get(id)?.simplifyRequestedAt).toBeUndefined();
      t.held.at(-1)!.resolve({ ok: true });
      expect(await pending).toBe("noContent");
      expect(t.closes.at(-1)).toBe(`${id} replied`);
      expect(t.store.get(id)).toBeNull();
    }
    expect(t.calls).toHaveLength(4);
  });

  it("a postpone while the module holds it blocks a Send (409 ask_busy, one call); a refused delivery leaves the draft open", async () => {
    const t = draftRig();
    let release!: (r: MessagingAnswerResult) => void;
    t.results.push(new Promise((r) => (release = r)));
    const first = t.outcome(
      t.handlers["asks.postpone"](as(member, t, t.draft.id, "later")),
    );
    await settle();
    expect(t.calls).toHaveLength(1);
    expect(
      await quick(
        t.outcome(t.handlers["asks.reply"](as(member, t, t.draft.id, "Send"))),
      ),
    ).toBe("409 ask_busy");
    expect(t.calls).toHaveLength(1);
    release({ kind: "deliver", text: "POSTPONED", outcome: "postponed" });
    await settle();
    t.held[0].resolve({
      ok: false,
      status: 429,
      code: "usage_cap",
      message: "capped",
    });
    expect(await first).toBe("429 usage_cap");
    expect(t.closes).toEqual([]);
    expect(t.store.get(t.draft.id)).not.toBeNull();
  });

  it("a simplify withdrawal stays 409 messaging_draft: no rewrite is ever pending on a draft; nothing sent or told", async () => {
    const t = draftRig();
    expect(
      await quick(
        t.outcome(t.handlers["asks.simplifyUndo"](as(member, t, t.draft.id))),
      ),
    ).toBe("409 messaging_draft");
    expect([t.delivered, t.calls]).toEqual([[], []]);
    expect(t.store.get(t.draft.id)).not.toBeNull();
  });

  it("the agent cannot edit it, only withdraw it, and cannot make one through a plain ask", async () => {
    const t = draftRig();
    const agentCtx = (
      askId: string | undefined,
      body: unknown,
    ): RouteHandlerContext => {
      const params: Record<string, string> = { id: "a1" };
      if (askId) params.askId = askId;
      return { ...t.ctx(), identity: agent, params, body };
    };
    expect(
      await t.outcome(
        t.handlers["agents.editAsk"](
          agentCtx(t.draft.id, { text: "Send to Mom now?" }),
        ),
      ),
    ).toBe("409 messaging_draft");
    expect(t.store.get(t.draft.id)).toMatchObject({
      prompt: "Send to Mom?",
      messaging: DRAFT,
    });

    // A create or an edit naming a draft does not get one.
    expect(
      await t.outcome(
        t.handlers["agents.createAsk"](
          agentCtx(undefined, { text: "Send?", messaging: DRAFT }),
        ),
      ),
    ).toBe("json 201");
    expect(
      await t.outcome(
        t.handlers["agents.editAsk"](
          agentCtx(t.entry.id, { text: "Toast?", messaging: DRAFT }),
        ),
      ),
    ).toBe("json 200");
    expect(
      t.store
        .listAll()
        .filter((e) => e.messaging)
        .map((e) => e.id),
    ).toEqual([t.draft.id]);

    expect(
      await t.outcome(t.handlers["agents.deleteAsk"](agentCtx(t.draft.id, {}))),
    ).toBe("noContent");
    expect(t.store.get(t.draft.id)).toBeNull();
    expect(t.calls).toEqual([]);
  });
});

// An action step (task e3d1bc63): the member the ask is for runs the step's
// own route from the card. The handler hands the route to the dispatch with
// the caller's own identity and holds one run per ask at a time. The run
// through the real executor and the close are
// server/test-support/routes-action-asks.test.ts.
describe("an action step run from the card", () => {
  const ROUTE = {
    method: "PUT" as const,
    path: "/api/agents/a2/access",
    body: { access: "privileged" },
  };
  // The caller as the office builds it: a session with its member pack. A
  // run with an identity built again from the user id would lose it.
  const caller: Identity = {
    ...member,
    apiTokenLimits: { areas: { asks: "write" } },
    memberPack: {
      pack: { areas: { asks: "write" }, agentCeiling: "standard" },
      rooms: ["r1"],
    },
  };
  function runRig(over: Partial<AsksDeps> = {}) {
    const dispatched: Array<{
      identity: Identity;
      route: unknown;
      opts: unknown;
    }> = [];
    const held: Array<{
      resolve: (r: { status: number; body: unknown }) => void;
      reject: (err: Error) => void;
    }> = [];
    const t = rig({
      stepRuns: {
        routeOf: (step) =>
          step.kind === "agent-access" ? { ok: true, routes: [ROUTE] } : null,
        dispatch: (identity, route, opts) => {
          dispatched.push({ identity, route, opts });
          return new Promise((resolve, reject) =>
            held.push({ resolve, reject }),
          );
        },
      },
      ...over,
    });
    const open = (step?: AskEntry["step"], memberUserId = "u1") => {
      const made = t.store.create({
        agentId: "a1",
        memberUserId,
        prompt: "Make Curator privileged?",
        ...(step ? { step } : {}),
      });
      if (!made.ok) throw new Error(made.code);
      return made.entry.id;
    };
    const run = (askId: string, identity: Identity = caller) =>
      t.handlers["asks.runAction"]({
        identity,
        params: { askId },
        body: undefined,
        rawBody: "",
        query: new URLSearchParams(),
        req: new Request("http://localhost/"),
        callerSessionIdHash: "sess-hash",
      });
    return { ...t, dispatched, held, open, run };
  }
  const ACTION = {
    kind: "agent-access" as const,
    agentId: "a2",
    access: "privileged" as const,
  };

  it("dispatches the step's route once with the caller's own identity and session, the ask id, and passes the route's answer back", async () => {
    const t = runRig();
    const askId = t.open(ACTION);
    const first = t.run(askId);
    await Promise.resolve();
    expect(t.dispatched).toEqual([
      {
        identity: caller,
        route: ROUTE,
        opts: { askId, callerSessionIdHash: "sess-hash" },
      },
    ]);
    t.held[0].resolve({ status: 200, body: { agent: { id: "a2" } } });
    const r = await first;
    expect(r).toMatchObject({
      kind: "json",
      body: { agent: { id: "a2" } },
    });
    expect((r as { status?: number }).status ?? 200).toBe(200);
    // The run does not close the ask: the change does, through reconcile.
    expect(t.store.get(askId)).not.toBeNull();
  });

  it("refuses a second run while the first is in flight, and runs again once it settled or failed", async () => {
    const t = runRig();
    const askId = t.open(ACTION);
    // The second run comes with no await between: the claim is made before
    // the handler's first await, or a second dispatch is a second change.
    const first = t.outcome(t.run(askId));
    const again = t.outcome(t.run(askId));
    expect(t.dispatched).toHaveLength(1);
    expect(await again).toBe("409 action_in_flight");
    t.held[0].resolve({
      status: 422,
      body: { error: { code: "engine_below_standard", message: "no" } },
    });
    await first;
    const second = t.run(askId);
    await Promise.resolve();
    expect(t.dispatched).toHaveLength(2);
    t.held[1].reject(new Error("dispatch broke"));
    await Promise.resolve(second).catch(() => {});
    const third = t.run(askId);
    await Promise.resolve();
    expect(t.dispatched).toHaveLength(3);
    t.held[2].resolve({ status: 200, body: {} });
    await third;
  });

  it("is 404 for another member and an unknown ask, and 409 not_runnable for a link step or no step, with nothing dispatched", async () => {
    const t = runRig();
    const askId = t.open(ACTION);
    const other: Identity = { ...member, userId: "u2" };
    expect(await t.outcome(t.run(askId, other))).toBe("404 not_found");
    expect(await t.outcome(t.run("nope"))).toBe("404 not_found");
    const linkStep = t.open({ kind: "browser-pairing" });
    expect(await t.outcome(t.run(linkStep))).toBe("409 not_runnable");
    const plain = t.open();
    expect(await t.outcome(t.run(plain))).toBe("409 not_runnable");
    expect(t.dispatched).toEqual([]);
  });

  // Task 9e392b0a: the agent's edit of the step never lands under a run in
  // flight, so a run never mixes the old step with the new one. The check
  // sits after the edit's last await: a run that starts while the new step
  // is being checked is caught too.
  describe("the agent's edit of the step while a run is in flight", () => {
    const agentIdentity: Identity = {
      scope: "agent",
      userId: "u1",
      agentId: "a1",
      role: "member",
      capabilities: AGENT_CAPABILITIES,
    };
    const OFFICE = { ...ACTION, access: "office" as const };
    function editRig(check: AsksDeps["steps"]["check"]) {
      const t = runRig({ steps: { check, isStepDone: async () => false } });
      const edit = (askId: string, step: unknown) =>
        t.handlers["agents.editAsk"]({
          identity: agentIdentity,
          params: { id: "a1", askId },
          body: { step },
          rawBody: "",
          query: new URLSearchParams(),
          req: new Request("http://localhost/"),
        });
      return { ...t, edit };
    }
    const checked: AsksDeps["steps"]["check"] = async (input) => ({
      ok: true,
      step: input.step as NonNullable<AskEntry["step"]>,
      link: undefined,
    });

    it("an edit sent while the run is in flight: 409 action_in_flight, the step kept; once the run settled the edit lands", async () => {
      const t = editRig(checked);
      const askId = t.open(ACTION);
      const run = t.run(askId);
      await Promise.resolve();
      expect(t.dispatched).toHaveLength(1);
      expect(await t.outcome(t.edit(askId, OFFICE))).toBe(
        "409 action_in_flight",
      );
      expect(t.store.get(askId)?.step).toEqual(ACTION);
      t.held[0].resolve({ status: 200, body: {} });
      await run;
      expect(await t.outcome(t.edit(askId, OFFICE))).toBe("json 200");
      expect(t.store.get(askId)?.step).toEqual(OFFICE);
    });

    it("a run that starts while the new step is being checked: the edit answers 409 action_in_flight and the step is kept", async () => {
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => (release = resolve));
      let checks = 0;
      const t = editRig(async (input) => {
        checks += 1;
        await gate;
        return checked(input);
      });
      const askId = t.open(ACTION);
      const edit = t.outcome(t.edit(askId, OFFICE));
      // The edit is in its check before the run starts.
      for (let i = 0; i < 20 && checks === 0; i++) await Promise.resolve();
      expect(checks).toBe(1);
      const run = t.run(askId);
      await Promise.resolve();
      expect(t.dispatched).toHaveLength(1);
      release();
      expect(await edit).toBe("409 action_in_flight");
      expect(t.store.get(askId)?.step).toEqual(ACTION);
      t.held[0].resolve({ status: 200, body: {} });
      await run;
    });
  });
});

describe("a command run from the card (task c3b91695)", () => {
  type Done = {
    resolve: (r: AskRunResult) => void;
    reject: (err: Error) => void;
  };
  const OK: AskRunResult = {
    exitCode: 0,
    signal: null,
    timedOut: false,
    durationMs: 2100,
    output: "all green\n",
  };
  function runRig(
    opts: {
      refusal?: "terminal_forbidden" | "agent_limited" | null;
      startFails?: boolean;
    } = {},
  ) {
    const started: Array<{ agentId: string; command: string }> = [];
    const runs: Done[] = [];
    const notices: Array<{ agentId: string; text: string }> = [];
    const t = rig({
      commandRuns: {
        refusal: () => opts.refusal ?? null,
        start: async (agentId, command) => {
          started.push({ agentId, command });
          if (opts.startFails) throw new Error("spawn ENOENT");
          return {
            done: new Promise<AskRunResult>((resolve, reject) =>
              runs.push({ resolve, reject }),
            ),
          };
        },
        notify: (agentId, text) => notices.push({ agentId, text }),
        now: () => 1000,
      },
    });
    const open = (commands: string[], memberUserId = "u1") => {
      const made = t.store.create({
        agentId: "a1",
        memberUserId,
        prompt: "Run the checks?",
        affordances: { commands },
      });
      if (!made.ok) throw new Error(made.code);
      return made.entry.id;
    };
    const run = (askId: string, command: string, identity: Identity = member) =>
      t.handlers["asks.runCommand"]({
        identity,
        params: { askId },
        body: { command },
        rawBody: "",
        query: new URLSearchParams(),
        req: new Request("http://localhost/"),
      });
    const reply = (askId: string, text: string) =>
      t.handlers["asks.reply"]({
        identity: member,
        params: { askId },
        body: { text },
        rawBody: "",
        query: new URLSearchParams(),
        req: new Request("http://localhost/"),
      });
    const runOf = (askId: string, command: string) =>
      t.store.get(askId)?.runs?.find((r) => r.command === command);
    return { ...t, started, runs, notices, open, run, reply, runOf };
  }
  // Until the run's end has gone through the store and the delivery.
  async function settle(pred: () => boolean, label: string) {
    const deadline = Date.now() + 2000;
    while (!pred()) {
      if (Date.now() > deadline) throw new Error(`settle timed out: ${label}`);
      await new Promise((r) => setTimeout(r, 1));
    }
  }

  it("answers 202 with the running run, started once with the agent and the exact command", async () => {
    const t = runRig();
    const askId = t.open(["bun test"]);
    const r = await t.run(askId, "bun test");
    expect(r).toMatchObject({
      kind: "json",
      status: 202,
      body: { command: "bun test", by: "u1", state: "running" },
    });
    expect(t.started).toEqual([{ agentId: "a1", command: "bun test" }]);
    expect(t.runOf(askId, "bun test")?.state).toBe("running");
  });

  it("refuses, with nothing started: 404 for another member or an unknown ask, before the caller's refusal", async () => {
    const t = runRig({ refusal: "terminal_forbidden" });
    const askId = t.open(["bun test"]);
    const other: Identity = { ...member, userId: "u2" };
    expect(await t.outcome(t.run(askId, "bun test", other))).toBe(
      "404 not_found",
    );
    expect(await t.outcome(t.run("nope", "bun test"))).toBe("404 not_found");
    expect(await t.outcome(t.run(askId, "bun test"))).toBe(
      "403 terminal_forbidden",
    );
    expect(t.started).toEqual([]);
  });

  it("refuses an agent below Standard access", async () => {
    const t = runRig({ refusal: "agent_limited" });
    const askId = t.open(["bun test"]);
    expect(await t.outcome(t.run(askId, "bun test"))).toBe("403 agent_limited");
    expect(t.started).toEqual([]);
  });

  it("runs only a command the ask lists, byte for byte, and only one that shows as it runs", async () => {
    const t = runRig();
    const askId = t.open(["bun test", "ls \u001b[8mrm -rf ~\u001b[0m"]);
    for (const command of ["bun test ", "bun  test", "bun lint", ""])
      expect({
        command,
        outcome: await t.outcome(t.run(askId, command)),
      }).toEqual({ command, outcome: "409 command_changed" });
    const hidden = await t.outcome(
      t.run(askId, "ls \u001b[8mrm -rf ~\u001b[0m"),
    );
    expect(hidden.startsWith("409 ")).toBe(true);
    expect(hidden).not.toBe("409 command_changed");
    expect(t.started).toEqual([]);
  });

  it("refuses a second run of the ask while one runs, and runs again once it ended", async () => {
    const t = runRig();
    const askId = t.open(["bun test", "bun lint"]);
    // No await between the taps: the claim comes before the first await.
    const first = t.outcome(t.run(askId, "bun test"));
    const again = t.outcome(t.run(askId, "bun lint"));
    expect(await again).toBe("409 run_in_progress");
    expect(await first).toBe("json 202");
    expect(t.started).toHaveLength(1);
    t.runs[0].resolve({ ...OK, exitCode: 1 });
    await settle(() => t.runOf(askId, "bun test")?.state === "done", "done");
    expect(await t.outcome(t.run(askId, "bun lint"))).toBe("json 202");
    expect(t.started).toHaveLength(2);
  });

  it("a start that fails answers 500 and leaves no running run", async () => {
    const t = runRig({ startFails: true });
    const askId = t.open(["bun test"]);
    expect(await t.outcome(t.run(askId, "bun test"))).toBe("500 run_failed");
    expect(t.runOf(askId, "bun test")).toBeUndefined();
    expect(t.store.get(askId)).not.toBeNull();
  });

  it("a success writes the done run, then answers the ask as the member with the command and its output, and closes it", async () => {
    const t = runRig();
    const askId = t.open(["bun test"]);
    await t.run(askId, "bun test");
    t.runs[0].resolve(OK);
    await settle(() => t.delivered.length === 1, "the reply");
    // The run is on the entry before the agent is answered.
    expect(t.runOf(askId, "bun test")).toMatchObject({
      state: "done",
      exitCode: 0,
      output: "all green\n",
      durationMs: 2100,
    });
    expect(t.delivered[0]).toContain("bun test");
    expect(t.delivered[0]).toContain("all green");
    expect(t.deliveredFlags[0].dismissed).toBe(false);
    // A member reply while the run's answer is delivered: one answer. The
    // reply would deliver at once, before its first await.
    const busy = t.outcome(t.reply(askId, "Done"));
    expect(t.delivered).toHaveLength(1);
    expect(await busy).toBe("409 ask_busy");
    t.held[0].resolve({ ok: true });
    await settle(() => t.store.get(askId) === null, "the close");
    expect(t.delivered).toHaveLength(1);
    expect(t.notices).toEqual([]);
  });

  it("a refused answer leaves the ask open with its done run", async () => {
    const t = runRig();
    const askId = t.open(["bun test"]);
    await t.run(askId, "bun test");
    t.runs[0].resolve(OK);
    await settle(() => t.held.length === 1, "the reply");
    t.held[0].resolve({
      ok: false,
      status: 429,
      code: "usage_cap",
      message: "capped",
    });
    await new Promise((r) => setTimeout(r, 5));
    expect(t.store.get(askId)).not.toBeNull();
    expect(t.runOf(askId, "bun test")).toMatchObject({
      state: "done",
      exitCode: 0,
    });
  });

  it("a failure keeps the ask open, and the agent gets a notice with the command, how it ended and the output", async () => {
    for (const [name, result] of [
      ["exit 3", { ...OK, exitCode: 3, output: "3 failed\n" }],
      [
        "signal",
        { ...OK, exitCode: null, signal: "SIGKILL", output: "3 failed\n" },
      ],
      [
        "timeout",
        {
          ...OK,
          exitCode: null,
          signal: "SIGTERM",
          timedOut: true,
          output: "3 failed\n",
        },
      ],
    ] as const) {
      const t = runRig();
      const askId = t.open(["bun test"]);
      await t.run(askId, "bun test");
      t.runs[0].resolve(result);
      await settle(() => t.notices.length === 1, `${name}: the notice`);
      expect({ name, agent: t.notices[0].agentId }).toEqual({
        name,
        agent: "a1",
      });
      expect(t.notices[0].text).toContain("bun test");
      expect(t.notices[0].text).toContain("3 failed");
      expect(t.delivered).toEqual([]);
      expect(t.store.get(askId)).not.toBeNull();
      expect({ name, run: t.runOf(askId, "bun test") }).toMatchObject({
        name,
        run: {
          state: "done",
          exitCode: result.exitCode,
          signal: result.signal,
          ...(result.timedOut ? { timedOut: true } : {}),
        },
      });
    }
  });

  it("closes only when every command succeeded, with each command in the answer", async () => {
    const t = runRig();
    const askId = t.open(["bun test", "bun lint"]);
    await t.run(askId, "bun test");
    t.runs[0].resolve(OK);
    await settle(() => t.notices.length === 1, "the first notice");
    expect(t.delivered).toEqual([]);
    expect(t.store.get(askId)).not.toBeNull();
    await t.run(askId, "bun lint");
    t.runs[1].resolve({ ...OK, output: "no lint\n" });
    await settle(() => t.delivered.length === 1, "the reply");
    expect(t.delivered[0]).toContain("bun test");
    expect(t.delivered[0]).toContain("bun lint");
    t.held[0].resolve({ ok: true });
    await settle(() => t.store.get(askId) === null, "the close");
  });

  it("a run that ends after the ask closed: the agent gets the notice, nothing is answered or written", async () => {
    const t = runRig();
    const askId = t.open(["bun test"]);
    await t.run(askId, "bun test");
    const dismiss = t.handlers["asks.dismiss"]({
      identity: member,
      params: { askId },
      body: {},
      rawBody: "",
      query: new URLSearchParams(),
      req: new Request("http://localhost/"),
    });
    await settle(() => t.held.length === 1, "the dismiss");
    t.held[0].resolve({ ok: true });
    await dismiss;
    expect(t.store.get(askId)).toBeNull();
    t.runs[0].resolve(OK);
    await settle(() => t.notices.length === 1, "the notice");
    expect(t.notices[0].text).toContain("bun test");
    expect(t.delivered).toHaveLength(1);
    expect(t.store.get(askId)).toBeNull();
  });

  it("a run whose command the agent dropped meanwhile: the notice, and the run is not written back", async () => {
    const t = runRig();
    const askId = t.open(["bun test"]);
    await t.run(askId, "bun test");
    t.store.edit(askId, "Run the lint?", undefined, undefined, {
      commands: ["bun lint"],
    });
    expect(t.runOf(askId, "bun test")).toBeUndefined();
    t.runs[0].resolve(OK);
    await settle(() => t.notices.length === 1, "the notice");
    expect(t.runOf(askId, "bun test")).toBeUndefined();
    expect(t.delivered).toEqual([]);
    expect(t.store.get(askId)).not.toBeNull();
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
        capabilities: API_CAPABILITIES,
      },
      {
        scope: "agent",
        userId: "u1",
        agentId: "a1",
        role: "member",
        capabilities: AGENT_CAPABILITIES,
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

// Gaps 1-4 of the asks model (formal/asks, task 41d23a98). The Inbox holds an
// answer for its Undo time before it posts it, and the agent can edit the ask
// meanwhile: the answer names the version its card showed (updatedAt), and an
// answer to an older version is refused before anything is sent. An edit or
// a delete while an answer is on its way is refused too, so the answer never
// closes a text it did not answer, and a withdrawn ask is never answered.
describe("an answer and the ask's version (task 41d23a98)", () => {
  afterEach(() => {
    setSystemTime();
  });
  const agentIdentity: Identity = {
    scope: "agent",
    userId: "u1",
    agentId: "a1",
    role: "member",
    capabilities: AGENT_CAPABILITIES,
  };
  const appIdentity: Identity = {
    scope: "app",
    userId: "u1",
    role: "member",
    appName: "one",
    capabilities: APP_CAPABILITIES,
  };
  const call = (
    identity: Identity,
    params: Record<string, string>,
    body: unknown,
  ) => ({
    identity,
    params,
    body,
    rawBody: "",
    query: new URLSearchParams(),
    req: new Request("http://localhost/"),
  });
  // The rig with a delivery that also records the prompt the agent reads
  // (deliverAskAnswer quotes entry.prompt). `accept`: the agent takes each
  // message at once, so a refusal test that today's code lets through ends
  // on its assertion, not on a delivery held forever.
  function versionRig(accept = false) {
    const prompts: string[] = [];
    const held: Array<(result: UserSendAcceptance) => void> = [];
    const t = rig({
      deliver: (_identity, entry) => {
        prompts.push(entry.prompt);
        if (accept) return Promise.resolve({ ok: true });
        return new Promise((resolve) => held.push(resolve));
      },
    });
    const answer = (
      opId: string,
      body: Record<string, unknown>,
      askId = t.entry.id,
    ) => t.outcome(t.handlers[opId](call(member, { askId }, body)));
    const agentEdit = (body: Record<string, unknown>, askId = t.entry.id) =>
      t.outcome(
        t.handlers["agents.editAsk"](
          call(agentIdentity, { id: "a1", askId }, body),
        ),
      );
    const agentDelete = (askId = t.entry.id) =>
      t.outcome(
        t.handlers["agents.deleteAsk"](
          call(agentIdentity, { id: "a1", askId }, {}),
        ),
      );
    return { ...t, prompts, held, answer, agentEdit, agentDelete };
  }

  // One row per answer route; reply with automate is gap 1 at the rule stage
  // (the new text would go to its rule stage on the old one's answer).
  const ROUTES: Array<[string, string, Record<string, unknown>]> = [
    ["reply", "asks.reply", { text: "Dwight" }],
    ["reply and automate", "asks.reply", { text: "Dwight", automate: "" }],
    ["dismiss", "asks.dismiss", {}],
    ["postpone", "asks.postpone", { text: "Monday" }],
    ["rewrite", "asks.rewrite", { text: "Say who" }],
  ];

  it("an answer to the version before the agent's edit is 409 ask_changed on every answer route: nothing sent, the ask open with the new text, unmarked", async () => {
    for (const [label, opId, body] of ROUTES) {
      const t = versionRig(true);
      const shown = t.entry.updatedAt;
      // A later millisecond, so the edit's version differs on any clock.
      setSystemTime(new Date(Date.now() + 5));
      expect(await t.agentEdit({ text: "Who gives the toast tonight?" })).toBe(
        "json 200",
      );
      setSystemTime();
      const now = t.store.get(t.entry.id)!;
      // The enabling state: the ask changed, and its version with it.
      expect(now.prompt).toBe("Who gives the toast tonight?");
      expect(now.updatedAt).not.toBe(shown);
      const got = await t.answer(opId, { ...body, updatedAt: shown });
      const after = t.store.get(t.entry.id);
      expect({
        label,
        got,
        prompts: t.prompts,
        prompt: after?.prompt,
        marked: after?.simplifyRequestedAt !== undefined,
        automate: after?.automateRequest !== undefined,
      }).toEqual({
        label,
        got: "409 ask_changed",
        prompts: [],
        prompt: "Who gives the toast tonight?",
        marked: false,
        automate: false,
      });
    }
  });

  it("an answer to the version the ask has goes, and the agent reads that text; with no version it goes as before", async () => {
    for (const withVersion of [true, false]) {
      const t = versionRig();
      setSystemTime(new Date(Date.now() + 5));
      expect(await t.agentEdit({ text: "Who gives the toast tonight?" })).toBe(
        "json 200",
      );
      setSystemTime();
      const current = t.store.get(t.entry.id)!.updatedAt;
      const sent = t.answer("asks.reply", {
        text: "Dwight",
        ...(withVersion ? { updatedAt: current } : {}),
      });
      await Promise.resolve();
      expect({ withVersion, prompts: t.prompts }).toEqual({
        withVersion,
        prompts: ["Who gives the toast tonight?"],
      });
      t.held[0]({ ok: true });
      expect(await sent).toBe("noContent");
      expect(t.store.get(t.entry.id)).toBeNull();
    }
  });

  it("a version that is not a number is 400 invalid_updated_at, with nothing sent", async () => {
    const t = versionRig(true);
    for (const updatedAt of [String(t.entry.updatedAt), true, {}])
      expect(
        `${JSON.stringify(updatedAt)} ${await t.answer("asks.reply", { text: "Dwight", updatedAt })}`,
      ).toBe(`${JSON.stringify(updatedAt)} 400 invalid_updated_at`);
    expect(t.prompts).toEqual([]);
    expect(t.store.get(t.entry.id)?.prompt).toBe("Who gives the toast?");
  });

  it("the agent's edit and delete while a reply is on its way: 409 ask_busy, the ask as the member answered it; the reply then closes it", async () => {
    const t = versionRig();
    const reply = t.answer("asks.reply", {
      text: "Dwight",
      updatedAt: t.entry.updatedAt,
    });
    await Promise.resolve();
    expect(t.prompts).toEqual(["Who gives the toast?"]);
    expect(await t.agentEdit({ text: "Who gives the toast tonight?" })).toBe(
      "409 ask_busy",
    );
    expect(await t.agentDelete()).toBe("409 ask_busy");
    // Still open, as the member read it: the delete did not withdraw it.
    expect(t.store.get(t.entry.id)?.prompt).toBe("Who gives the toast?");
    t.held[0]({ ok: true });
    expect(await reply).toBe("noContent");
    expect(t.store.get(t.entry.id)).toBeNull();
  });

  it("an app's edit and delete of its ask while a reply is on its way: 409 ask_busy, the ask unchanged", async () => {
    const t = versionRig();
    const made = t.store.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Merge the queue?",
      app: { name: "one", createdAt: 1 },
    });
    if (!made.ok) throw new Error(made.code);
    const id = made.entry.id;
    const reply = t.answer("asks.reply", { text: "Yes" }, id);
    await Promise.resolve();
    expect(t.prompts).toEqual(["Merge the queue?"]);
    expect(
      await t.outcome(
        t.handlers["asks.appEdit"](
          call(appIdentity, { askId: id }, { text: "Merge it now?" }),
        ),
      ),
    ).toBe("409 ask_busy");
    expect(
      await t.outcome(
        t.handlers["asks.appDelete"](call(appIdentity, { askId: id }, {})),
      ),
    ).toBe("409 ask_busy");
    expect(t.store.get(id)?.prompt).toBe("Merge the queue?");
    t.held[0]({ ok: true });
    expect(await reply).toBe("noContent");
    expect(t.store.get(id)).toBeNull();
  });

  it("an edit that started before the reply and lands while it is on its way: 409 ask_busy, the ask as the member answered it", async () => {
    const t = versionRig();
    // The edit runs to its first await (the affordances), then the reply
    // starts its delivery before the edit writes.
    const edit = t.agentEdit({ text: "Who gives the toast tonight?" });
    const reply = t.answer("asks.reply", {
      text: "Dwight",
      updatedAt: t.entry.updatedAt,
    });
    await Promise.resolve();
    // The enabling state: the reply is on its way while the edit waits.
    expect(t.prompts).toEqual(["Who gives the toast?"]);
    expect(await edit).toBe("409 ask_busy");
    expect(t.store.get(t.entry.id)?.prompt).toBe("Who gives the toast?");
    t.held[0]({ ok: true });
    expect(await reply).toBe("noContent");
    expect(t.store.get(t.entry.id)).toBeNull();
  });

  it("the agent's edit while a rewrite request is on its way: 409 ask_busy; the mark then goes on the text the member asked about", async () => {
    const t = versionRig();
    const rewrite = t.answer("asks.rewrite", {
      text: "Say who",
      updatedAt: t.entry.updatedAt,
    });
    await Promise.resolve();
    expect(t.prompts).toEqual(["Who gives the toast?"]);
    expect(await t.agentEdit({ text: "Who gives the toast tonight?" })).toBe(
      "409 ask_busy",
    );
    t.held[0]({ ok: true });
    expect(await rewrite).toBe("noContent");
    const after = t.store.get(t.entry.id);
    expect([after?.prompt, typeof after?.simplifyRequestedAt]).toEqual([
      "Who gives the toast?",
      "number",
    ]);
  });
});

// Gap 5 of the asks model (formal/asks, task 3d7c839e). The store writes the
// answer's mark before the delivery, and the agent's acceptance settles it.
// A server stop between the acceptance and the close leaves the mark on
// disk: the ask is busy after the restart, and the boot settles the mark
// from the agent's chat and queue (store.settleAtBoot; the office's
// `reached` is in server/test-support/asks.test.ts). A stop here is a
// second store and handler set booted from what the first wrote while the
// delivery was held: the agent has the message, the close never ran.
describe("an answer and a server stop (task 3d7c839e)", () => {
  afterEach(() => {
    setSystemTime();
  });
  const agentIdentity: Identity = {
    scope: "agent",
    userId: "u1",
    agentId: "a1",
    role: "member",
    capabilities: AGENT_CAPABILITIES,
  };
  const DRAFT = { app: "whatsapp", routeId: "r1", text: "see you at 5" };

  function stopRig(over: Partial<AsksDeps> = {}) {
    setSystemTime(new Date(1_000_000));
    const disk = { entries: null as AskEntry[] | null, failing: false };
    const fileOf = (d: typeof disk): AskPersistence => ({
      load: () =>
        d.entries === null
          ? { kind: "missing" }
          : { kind: "data", value: structuredClone(d.entries) },
      save: (entries) => {
        if (d.failing) throw new Error("disk full");
        d.entries = structuredClone(entries);
      },
      quarantine: () => true,
    });
    // Each close as the history got it.
    const closures: string[] = [];
    const history = {
      record: (entry: AskEntry, closure: AskClosure) =>
        closures.push(
          `${entry.id} ${closure.outcome} ${closure.answer ?? "-"} ${closure.byUserId ?? "-"}`,
        ),
      recordEvent: () => {},
      reopen: () => {},
      has: () => false,
      getById: () => null,
    } as unknown as AskHistory;
    // Each delivery: its text, the answer id on its ref, and the mark the
    // file held when it went.
    const sent: Array<{
      askId: string;
      text: string;
      answerId: string | undefined;
      markOnDisk: string | undefined;
    }> = [];
    const held: Array<{
      resolve: (result: UserSendAcceptance) => void;
      reject: (err: Error) => void;
    }> = [];
    // Off: the agent takes each delivery at once, so a second answer that
    // today's code lets through ends on its assertion, not on a delivery
    // held forever.
    const hold = { on: true };
    const t = rig(
      {
        deliver: (_identity, entry, text, opts) => {
          sent.push({
            askId: entry.id,
            text,
            answerId: opts.answerId,
            markOnDisk: disk.entries?.find((e) => e.id === entry.id)?.answering
              ?.id,
          });
          if (!hold.on) return Promise.resolve({ ok: true });
          return new Promise((resolve, reject) =>
            held.push({ resolve, reject }),
          );
        },
        messaging: {
          answer: async (_entry, input) => ({
            kind: "deliver",
            text: `SENT ${input.text ?? ""}`,
            outcome: "replied",
          }),
        },
        ...over,
      },
      { persistence: fileOf(disk), history },
    );
    // The file as a stop now leaves it.
    const atStop = () => structuredClone(disk.entries);
    // A boot from `entries`: a new store and handler set on its own file.
    const bootFrom = (entries: AskEntry[] | null) => {
      const store = createAskStore({
        persistence: fileOf({ entries, failing: false }),
        history,
      });
      return { store, handlers: askHandlers({ ...t.deps, store }) };
    };
    const call = (
      handlers: Record<string, RouteHandler>,
      opId: string,
      body: Record<string, unknown> = {},
      opts: { identity?: Identity; params?: Record<string, string> } = {},
    ) =>
      t.outcome(
        handlers[opId]({
          identity: opts.identity ?? member,
          params: opts.params ?? { askId: t.entry.id },
          body,
          rawBody: "",
          query: new URLSearchParams(),
          req: new Request("http://localhost/"),
        }),
      );
    const agentDelete = (
      handlers: Record<string, RouteHandler>,
      askId = t.entry.id,
    ) =>
      call(
        handlers,
        "agents.deleteAsk",
        {},
        {
          identity: agentIdentity,
          params: { id: "a1", askId },
        },
      );
    return {
      ...t,
      disk,
      closures,
      sent,
      held,
      hold,
      atStop,
      bootFrom,
      call,
      agentDelete,
    };
  }
  async function until(pred: () => boolean, label: string) {
    const deadline = Date.now() + 2000;
    while (!pred()) {
      if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
      await new Promise((r) => setTimeout(r, 1));
    }
  }
  // A handler that throws reads as "threw".
  const settled = (p: Promise<string>) => p.catch(() => "threw");

  // The incident of the model (AsksStop stopAnswerTwice). MUTANTS: the
  // mark written after the delivery (dies on markOnDisk); answering() that
  // ignores the mark (dies on the busy refusals); settleAtBoot that drops a
  // reached mark (dies on the close).
  it("after a stop between the agent's acceptance and the close, the ask is busy until the boot closes it, and a second answer never goes", async () => {
    const t = stopRig();
    const first = settled(t.call(t.handlers, "asks.reply", { text: "Dwight" }));
    await until(() => t.sent.length === 1, "the reply went");
    const answerId = t.sent[0].answerId;
    expect(typeof answerId).toBe("string");
    // The mark was on disk before the reply went, with the reply's id.
    expect(t.sent[0].markOnDisk).toBe(answerId);
    const after = t.bootFrom(t.atStop());
    t.hold.on = false;
    expect({
      reply: await t.call(after.handlers, "asks.reply", {
        text: "Jim",
        updatedAt: t.entry.updatedAt,
      }),
      dismiss: await t.call(after.handlers, "asks.dismiss", {}),
      postpone: await t.call(after.handlers, "asks.postpone", {}),
      agentDelete: await t.agentDelete(after.handlers),
    }).toEqual({
      reply: "409 ask_busy",
      dismiss: "409 ask_busy",
      postpone: "409 ask_busy",
      agentDelete: "409 ask_busy",
    });
    const boot = after.store.settleAtBoot(
      (entry) => entry.answering?.id === answerId,
    );
    expect(boot.map((e) => e.id)).toEqual([t.entry.id]);
    expect({
      open: after.store.get(t.entry.id),
      closures: t.closures,
      again: await t.call(after.handlers, "asks.reply", { text: "Jim" }),
      sent: t.sent.map((s) => s.text),
    }).toEqual({
      open: null,
      closures: [`${t.entry.id} replied Dwight u1`],
      again: "404 not_found",
      sent: ["Dwight"],
    });
    t.held[0].resolve({ ok: true });
    await first;
  });

  // A stop before the agent took it: the boot drops the mark, and the
  // member answers again with the version their card shows. MUTANTS:
  // settleAtBoot that settles an unreached mark (dies on the open ask); a
  // mark that changes updatedAt (dies on ask_changed).
  it("after a stop before the agent took the answer, the boot drops the mark and the member's next answer goes", async () => {
    const t = stopRig();
    void settled(t.call(t.handlers, "asks.reply", { text: "Dwight" }));
    await until(() => t.sent.length === 1, "the reply went");
    const after = t.bootFrom(t.atStop());
    after.store.settleAtBoot(() => false);
    expect({
      mark: after.store.get(t.entry.id)?.answering,
      closures: t.closures,
    }).toEqual({ mark: undefined, closures: [] });
    const again = settled(
      t.call(after.handlers, "asks.reply", {
        text: "Jim",
        updatedAt: t.entry.updatedAt,
      }),
    );
    await until(() => t.sent.length === 2, "the second reply went");
    expect(t.sent.map((s) => s.text)).toEqual(["Dwight", "Jim"]);
    t.held[1].resolve({ ok: true });
    expect(await again).toBe("noContent");
    t.held[0].resolve({ ok: true });
  });

  // Each answer route marks the ask with the step its close runs today, and
  // the boot runs that step: the ask after a stop and boot is the ask after
  // a live acceptance. MUTANT: a route's mark with the wrong step (dies on
  // its row's boot state).
  type Row = {
    label: string;
    op: string;
    body: Record<string, unknown>;
    // The ask the row answers, made ready on the rig's store.
    prep?: (t: ReturnType<typeof stopRig>) => string;
    // The ask after the answer: "closed <outcome> <answer> <by>" or
    // "open" with its automate request and rewrite mark.
    want: string;
  };
  const ROWS: Row[] = [
    {
      label: "reply",
      op: "asks.reply",
      body: { text: "Dwight" },
      want: "closed replied Dwight u1",
    },
    {
      label: "reply and automate",
      op: "asks.reply",
      body: { text: "Dwight", automate: "Pick yourself" },
      want: "open automate=Pick yourself answer=replied:Dwight",
    },
    {
      label: "dismiss",
      op: "asks.dismiss",
      body: { text: "Not needed" },
      want: "closed dismissed Not needed u1",
    },
    {
      label: "postpone",
      op: "asks.postpone",
      body: { text: "Monday" },
      want: "closed postponed Monday u1",
    },
    {
      label: "postpone and automate",
      op: "asks.postpone",
      body: { text: "Monday", automate: "" },
      want: "open automate= answer=postponed:Monday",
    },
    {
      label: "dismiss at the rule stage",
      op: "asks.dismiss",
      body: {},
      prep: (t) => {
        t.store.markAutomate(t.entry.id, "u1", "Pick yourself", {
          outcome: "replied",
          text: "Dwight",
        });
        return t.entry.id;
      },
      // The close of an ask at its rule stage records the answer that
      // reached the rule stage (askClosureFor).
      want: "closed replied Dwight u1",
    },
    {
      label: "rewrite",
      op: "asks.rewrite",
      body: { text: "Say who" },
      want: "open rewrite",
    },
    {
      label: "rewrite and automate",
      op: "asks.rewrite",
      body: { text: "Say who", automate: "Pick yourself" },
      want: "open automate=Pick yourself rewrite",
    },
    { label: "simplify", op: "asks.simplify", body: {}, want: "open rewrite" },
    {
      label: "rewrite withdrawn",
      op: "asks.simplifyUndo",
      body: {},
      prep: (t) => {
        t.store.requestSimplify(t.entry.id, "u1");
        return t.entry.id;
      },
      want: "open",
    },
    {
      label: "messaging draft",
      op: "asks.reply",
      body: { text: "Dwight" },
      prep: (t) => {
        const made = t.store.create({
          agentId: "a1",
          memberUserId: "u1",
          prompt: "Send this reply?",
          messaging: DRAFT,
        });
        if (!made.ok) throw new Error(made.code);
        return made.entry.id;
      },
      want: "closed replied Dwight u1",
    },
  ];
  const stateOf = (
    store: ReturnType<typeof createAskStore>,
    closures: string[],
    id: string,
  ) => {
    const e = store.get(id);
    if (!e)
      return (closures.find((c) => c.startsWith(`${id} `)) ?? "gone").replace(
        `${id} `,
        "closed ",
      );
    const a = e.automateRequest;
    return [
      "open",
      ...(a
        ? [
            `automate=${a.words}`,
            ...(a.answer
              ? [`answer=${a.answer.outcome}:${a.answer.text ?? "-"}`]
              : []),
          ]
        : []),
      ...(e.simplifyRequestedAt !== undefined ? ["rewrite"] : []),
      ...(e.answering ? ["MARKED"] : []),
    ].join(" ");
  };
  async function answerRow(row: Row, mode: "live" | "boot") {
    const t = stopRig();
    const id = row.prep ? row.prep(t) : t.entry.id;
    const pending = settled(
      t.call(t.handlers, row.op, row.body, { params: { askId: id } }),
    );
    await until(() => t.sent.length === 1, `${row.label} went`);
    // The enabling state: the mark on disk carries the delivery's id.
    const marked =
      t.sent[0].answerId !== undefined &&
      t.sent[0].markOnDisk === t.sent[0].answerId;
    if (mode === "live") {
      t.held[0].resolve({ ok: true });
      const result = await pending;
      return { marked, result, state: stateOf(t.store, t.closures, id) };
    }
    const after = t.bootFrom(t.atStop());
    after.store.settleAtBoot(
      (entry) => entry.answering?.id === t.sent[0].answerId,
    );
    const state = stateOf(after.store, t.closures, id);
    t.held[0].resolve({ ok: true });
    await pending;
    return { marked, result: "noContent", state };
  }
  it("each answer route marks the ask with the step its close runs, and a boot runs it as the live close does", async () => {
    for (const row of ROWS) {
      for (const mode of ["live", "boot"] as const)
        expect({
          label: row.label,
          mode,
          ...(await answerRow(row, mode)),
        }).toEqual({
          label: row.label,
          mode,
          marked: true,
          result: "noContent",
          state: row.want,
        });
    }
  });

  // MUTANT: a refusal that leaves the mark (dies on busy, and on the next
  // reply).
  it("a refused delivery leaves no mark: the member answers again with the version their card shows", async () => {
    const t = stopRig();
    const first = settled(t.call(t.handlers, "asks.reply", { text: "Dwight" }));
    await until(() => t.sent.length === 1, "the reply went");
    t.held[0].resolve({
      ok: false,
      status: 409,
      code: "agent_busy",
      message: "busy",
    } as UserSendAcceptance);
    expect(await first).toBe("409 agent_busy");
    expect({
      mark: t.store.get(t.entry.id)?.answering,
      onDisk: t.disk.entries?.find((e) => e.id === t.entry.id)?.answering,
      busy: t.store.answering(t.entry.id),
    }).toEqual({ mark: undefined, onDisk: undefined, busy: false });
    const again = settled(
      t.call(t.handlers, "asks.reply", {
        text: "Jim",
        updatedAt: t.entry.updatedAt,
      }),
    );
    await until(() => t.sent.length === 2, "the second reply went");
    t.held[1].resolve({ ok: true });
    expect(await again).toBe("noContent");
  });

  // The writeFail limit of the model: the agent has the answer, the close
  // cannot be written. MUTANT: the in-flight guard alone (dies on the
  // second reply, which today goes).
  it("when the close cannot be written, the ask stays busy, never answered twice, and the next boot closes it", async () => {
    const t = stopRig();
    const first = settled(t.call(t.handlers, "asks.reply", { text: "Dwight" }));
    await until(() => t.sent.length === 1, "the reply went");
    const answerId = t.sent[0].answerId;
    t.disk.failing = true;
    t.hold.on = false;
    t.held[0].resolve({ ok: true });
    // The agent has it: the member's reply is done, the close is logged.
    expect(await first).toBe("noContent");
    // The disk works again; the close was not written.
    t.disk.failing = false;
    expect({
      reply: await t.call(t.handlers, "asks.reply", { text: "Jim" }),
      agentDelete: await t.agentDelete(t.handlers),
      sent: t.sent.map((s) => s.text),
    }).toEqual({
      reply: "409 ask_busy",
      agentDelete: "409 ask_busy",
      sent: ["Dwight"],
    });
    const after = t.bootFrom(t.disk.entries);
    after.store.settleAtBoot((entry) => entry.answering?.id === answerId);
    expect({
      open: after.store.get(t.entry.id),
      closures: t.closures,
    }).toEqual({ open: null, closures: [`${t.entry.id} replied Dwight u1`] });
  });

  // MUTANT: the delivery sent although the mark could not be written (dies
  // on sent).
  it("when the mark cannot be written, nothing is sent and the member can answer again", async () => {
    const t = stopRig();
    t.disk.failing = true;
    t.hold.on = false;
    const first = await settled(
      t.call(t.handlers, "asks.reply", { text: "Dwight" }),
    );
    // A 500, or a throw the route turns into one.
    expect(first === "threw" || first.startsWith("500 ") ? "500" : first).toBe(
      "500",
    );
    expect({
      sent: t.sent.length,
      busy: t.store.answering(t.entry.id),
    }).toEqual({ sent: 0, busy: false });
    t.disk.failing = false;
    expect(await t.call(t.handlers, "asks.reply", { text: "Jim" })).toBe(
      "noContent",
    );
    expect(t.sent.map((s) => s.text)).toEqual(["Jim"]);
  });

  // A delivery that throws: the handler reads the agent's chat and queue
  // now (askAnswerReached) and settles or drops the mark, so the ask is
  // not busy until the next restart. MUTANT: a throw that leaves the mark
  // (dies on busy in both rows).
  it("a delivery that throws settles the mark from the agent's chat and queue now", async () => {
    for (const reached of [true, false]) {
      const asked: string[] = [];
      const t = stopRig({
        askAnswerReached: (agentId, askId, answerId) => {
          asked.push(`${agentId} ${askId} ${answerId}`);
          return reached;
        },
      });
      const first = settled(
        t.call(t.handlers, "asks.reply", { text: "Dwight" }),
      );
      await until(() => t.sent.length === 1, "the reply went");
      t.held[0].reject(new Error("socket closed"));
      await first;
      expect({
        reached,
        asked,
        open: t.store.get(t.entry.id)?.id ?? null,
        mark: t.store.get(t.entry.id)?.answering,
        busy: t.store.answering(t.entry.id),
        closures: t.closures,
      }).toEqual({
        reached,
        asked: [`a1 ${t.entry.id} ${t.sent[0].answerId}`],
        open: reached ? null : t.entry.id,
        mark: undefined,
        busy: false,
        closures: reached ? [`${t.entry.id} replied Dwight u1`] : [],
      });
    }
  });

  // The answer a run gives when every command of the ask succeeded (task
  // c3b91695) is an answer too. MUTANT: finishRun without the mark (dies
  // on markOnDisk, and on the busy refusal after the stop).
  it("a run's answer is marked too: after a stop the ask is busy", async () => {
    const runs: Array<(r: AskRunResult) => void> = [];
    const t = stopRig({
      commandRuns: {
        refusal: () => null,
        start: async () => ({
          done: new Promise<AskRunResult>((resolve) => runs.push(resolve)),
        }),
        notify: () => {},
        now: () => 1000,
      },
    });
    const made = t.store.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Run the checks?",
      affordances: { commands: ["bun test"] },
    });
    if (!made.ok) throw new Error(made.code);
    const id = made.entry.id;
    expect(
      await t.call(
        t.handlers,
        "asks.runCommand",
        { command: "bun test" },
        {
          params: { askId: id },
        },
      ),
    ).toBe("json 202");
    await until(() => runs.length === 1, "the run started");
    runs[0]({
      exitCode: 0,
      signal: null,
      timedOut: false,
      durationMs: 5,
      output: "ok\n",
    });
    await until(() => t.sent.length === 1, "the run's answer went");
    expect(t.sent[0].markOnDisk).toBe(t.sent[0].answerId);
    expect(t.sent[0].answerId).toBeDefined();
    const after = t.bootFrom(t.atStop());
    t.hold.on = false;
    expect(
      await t.call(
        after.handlers,
        "asks.reply",
        { text: "Jim" },
        {
          params: { askId: id },
        },
      ),
    ).toBe("409 ask_busy");
    t.held[0].resolve({ ok: true });
  });
});

// Task 9bc398c2: the draft is marked "may have gone out" before its Send
// leaves (the module calls beforeSend right before the network call), so a
// Send the office's restart cuts leaves the mark in the asks file. The mark
// is cleared only when the Send failed for a known reason and this answer set
// it. The module is a fake that calls beforeSend as the real ones do; what
// each real module does is server/whatsapp/replies.test.ts and
// server/discord/replies.test.ts.
describe("a reply draft's Send and the may-have-gone-out mark", () => {
  const DRAFT = { app: "whatsapp", routeId: "r1", text: "see you at 5" };
  const settle = () => new Promise((r) => setImmediate(r));

  // A store whose file is a variable: `saved` is what a restart reads.
  function sendRig(over: Partial<AsksDeps> = {}) {
    let saved: AskEntry[] = [];
    const persistence = {
      load: () =>
        saved.length > 0
          ? ({ kind: "data", value: structuredClone(saved) } as const)
          : ({ kind: "missing" } as const),
      save: (entries: AskEntry[]) => void (saved = structuredClone(entries)),
      quarantine: () => true,
    };
    const store = createAskStore({ persistence });
    const made = store.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Send to Mom?",
      options: ["Send", "Don't send"],
      messaging: DRAFT,
    });
    if (!made.ok) throw new Error(made.code);
    const id = made.entry.id;
    // What the fake module does for the next answer: "send" calls
    // beforeSend and then answers `result` (a promise that never settles is a
    // Send the restart cut); "quiet" answers without a send.
    const script: Array<{
      send: boolean;
      result: MessagingAnswerResult | Promise<MessagingAnswerResult>;
    }> = [];
    // Per answer: the mark the module got, the mark in the store and in the
    // file right after beforeSend returned (null with no send), and whether
    // the send went.
    const seen: {
      markIn: boolean;
      markAtSend: { store: boolean; file: boolean } | null;
    }[] = [];
    let sends = 0;
    const markOf = (e: AskEntry | null | undefined) =>
      e?.messaging?.mayHaveGoneOut === true;
    const t = rig({
      store,
      messaging: {
        answer: async (entry, _input, beforeSend) => {
          const step = script.shift() ?? {
            send: false,
            result: { kind: "deliver", text: "TOLD", outcome: "replied" },
          };
          const rec: (typeof seen)[number] = {
            markIn: markOf(entry),
            markAtSend: null,
          };
          seen.push(rec);
          if (step.send) {
            beforeSend();
            rec.markAtSend = {
              store: markOf(store.get(id)),
              file: markOf(saved.find((e) => e.id === id)),
            };
            sends++;
          }
          return step.result;
        },
      },
      ...over,
    });
    const reply = (text: string) =>
      t
        .outcome(
          t.handlers["asks.reply"]({
            ...t.ctx(text),
            params: { askId: id },
          }),
        )
        .catch(() => "threw");
    const restart = () => createAskStore({ persistence });
    return {
      ...t,
      store,
      id,
      script,
      seen,
      sends: () => sends,
      reply,
      restart,
      markOf,
      saved: () => saved,
    };
  }

  // MUTANT: answerDraft keeps passing () => {} (dies on markAtSend), or marks
  // only in memory (dies on the restarted store).
  it("a Send the restart cuts: the draft is marked in the store and in the file before the send, and the next store reads the mark", async () => {
    const t = sendRig();
    t.script.push({ send: true, result: new Promise(() => {}) });
    void t.reply("Send");
    await settle();
    expect(t.sends()).toBe(1);
    expect(t.seen).toEqual([
      { markIn: false, markAtSend: { store: true, file: true } },
    ]);
    // The office restarts here: the HTTP answer never comes.
    const after = t.restart();
    expect(t.markOf(after.get(t.id))).toBe(true);
    // The draft as it was, with the mark only.
    expect(after.get(t.id)?.messaging).toEqual({
      ...DRAFT,
      mayHaveGoneOut: true,
    });
  });

  // MUTANT: no unmark on a known failure (dies on the store), or an unmark
  // only in memory (dies on the file).
  it("a Send that fails for a known reason clears the mark it set, in the store and in the file", async () => {
    for (const res of [
      { status: 502, code: "messaging_send_failed" },
      { status: 502, code: "messaging_not_linked" },
    ] as const) {
      const t = sendRig();
      t.script.push({
        send: true,
        result: { kind: "fail", ...res, error: "no" },
      });
      expect(await t.reply("Send")).toBe(`${res.status} ${res.code}`);
      // The enabling condition: the mark was set while the send ran.
      expect([res.code, t.seen[0].markAtSend]).toEqual([
        res.code,
        { store: true, file: true },
      ]);
      expect([res.code, t.store.get(t.id)?.messaging]).toEqual([
        res.code,
        DRAFT,
      ]);
      expect([res.code, t.restart().get(t.id)?.messaging]).toEqual([
        res.code,
        DRAFT,
      ]);
    }
  });

  // MUTANT: unmark whatever the earlier state (dies on the second Send's
  // mark).
  it("a known failure on a draft an earlier Send marked keeps the mark", async () => {
    const t = sendRig();
    t.script.push({
      send: true,
      result: {
        kind: "fail",
        status: 504,
        code: "messaging_send_unknown",
        error: "no answer in time",
      },
    });
    expect(await t.reply("Send")).toBe("504 messaging_send_unknown");
    expect(t.markOf(t.store.get(t.id))).toBe(true);
    t.script.push({
      send: true,
      result: {
        kind: "fail",
        status: 502,
        code: "messaging_send_failed",
        error: "no",
      },
    });
    expect(await t.reply("Send")).toBe("502 messaging_send_failed");
    expect(t.seen.map((s) => s.markIn)).toEqual([false, true]);
    expect(t.markOf(t.store.get(t.id))).toBe(true);
    expect(t.markOf(t.restart().get(t.id))).toBe(true);
  });

  // MUTANT: answerDraft catches a throw of the mark and sends anyway (dies
  // on sends).
  it("a mark the store cannot write stops the send: nothing goes out, nobody is told, the ask stays open and unmarked", async () => {
    const told: string[] = [];
    const t = sendRig({
      deliver: async (_identity, _entry, text) => {
        told.push(text);
        return { ok: true };
      },
    });
    const logged = spyOn(console, "error").mockImplementation(() => {});
    t.store.markSendUnknown = () => {
      throw new Error("EROFS");
    };
    t.script.push({
      send: true,
      result: { kind: "deliver", text: "SENT", outcome: "replied" },
    });
    let res: string;
    try {
      res = await t.reply("Send");
    } finally {
      logged.mockRestore();
    }
    // The enabling condition: the module got to the send.
    expect(t.seen).toHaveLength(1);
    expect(t.sends()).toBe(0);
    expect(told).toEqual([]);
    // A 500 of some code, or a throw the executor answers 500.
    expect([res, /^(500 |threw$)/.test(res)]).toEqual([res, true]);
    expect(t.store.get(t.id)?.messaging).toEqual(DRAFT);
  });

  // The reply went out but the agent was not told: a later Don't send must
  // not tell the agent "Not sent".
  // MUTANT: unmark on a deliver failure, or unmark before the deliver (dies
  // on the Don't send's mark).
  it("a Send that went out and then failed to reach the agent leaves the draft open and marked; the next answer reaches the module with the mark", async () => {
    let failDeliver = true;
    const delivered: string[] = [];
    const t = sendRig({
      deliver: async (_identity, _entry, text) => {
        delivered.push(text);
        if (failDeliver) {
          failDeliver = false;
          return {
            ok: false,
            status: 409,
            code: "agent_busy",
            message: "busy",
          };
        }
        return { ok: true };
      },
    });
    t.script.push({
      send: true,
      result: { kind: "deliver", text: "SENT", outcome: "replied" },
    });
    expect(await t.reply("Send")).toBe("409 agent_busy");
    expect(t.sends()).toBe(1);
    expect(delivered).toEqual(["SENT"]);
    expect(t.markOf(t.store.get(t.id))).toBe(true);
    expect(await t.reply("Don't send")).toBe("noContent");
    expect(t.seen.map((s) => s.markIn)).toEqual([false, true]);
    expect(delivered).toEqual(["SENT", "TOLD"]);
    expect(t.store.get(t.id)).toBeNull();
  });

  // MUTANT: answerDraft marks before it calls the module (dies on the store
  // and the file).
  it("an answer that sends nothing marks nothing", async () => {
    const t = sendRig();
    const before = t.saved().find((e) => e.id === t.id);
    t.script.push({
      send: false,
      result: {
        kind: "fail",
        status: 409,
        code: "messaging_app_unknown",
        error: "no",
      },
    });
    expect(await t.reply("Send")).toBe("409 messaging_app_unknown");
    expect(t.store.get(t.id)?.messaging).toEqual(DRAFT);
    expect(t.saved().find((e) => e.id === t.id)).toEqual(before);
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
      capabilities: USER_CAPABILITIES,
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
