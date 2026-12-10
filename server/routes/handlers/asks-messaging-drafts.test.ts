// A messaging reply draft: who answers it, what each answer sends through the
// replies module, and the may-have-gone-out mark around a Send. A Send whose
// agent was not told is asks-sent-not-told.test.ts. Shared rig:
// server/test-support/ask-routes-fixture.ts.

import { describe, expect, it, spyOn } from "bun:test";
import type { AsksDeps } from "./asks.ts";
import { createAskStore } from "../../asks.ts";
import type { AskHistory } from "../../ask-history.ts";
import type { RouteHandlerContext } from "../executor.ts";
import { type Identity } from "../../identity/index.ts";
import type { MessagingAnswerResult } from "../../messaging/replies.ts";
import type { AskClosure, AskEntry } from "../../../shared/types.ts";
import { member, rig } from "../../test-support/ask-routes-fixture.ts";
import {
  apiCapabilities,
  agentCapabilities,
} from "../../policy/capabilities.ts";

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
    capabilities: apiCapabilities(),
  };
  const agent: Identity = {
    scope: "agent",
    userId: "u1",
    agentId: "a1",
    role: "member",
    capabilities: agentCapabilities(false),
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

// The member changes a draft's priority (task a3c2da07): the card shows the
// chip as on any reply card, and a change is no answer: the draft stays
// open, unsent, and the agent is not told. The route's other cases:
// server/test-support/ask-priority.test.ts.
describe("a reply draft's priority", () => {
  it("the member it is for changes it; the draft stays open and nothing is sent", async () => {
    const t = rig();
    const draft = { app: "whatsapp", routeId: "r1", text: "see you at 5" };
    const made = t.store.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Send to Mom?",
      options: ["Send", "Don't send"],
      messaging: draft,
      priority: "P3",
    });
    if (!made.ok) throw new Error(made.code);
    const handler = t.handlers["asks.setPriority"];
    expect(typeof handler).toBe("function");
    const result = await handler({
      ...t.ctx(),
      params: { askId: made.entry.id },
      body: { priority: "P0" },
    });
    expect(
      result.kind === "json" ? (result.body as AskEntry).priority : result.kind,
    ).toBe("P0");
    const after = t.store.get(made.entry.id);
    expect([after?.priority, after?.messaging]).toEqual(["P0", draft]);
    expect(after?.updatedAt).toBe(made.entry.updatedAt);
    expect(t.delivered).toEqual([]);
  });
});
