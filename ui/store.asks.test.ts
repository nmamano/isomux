// The store's asks: reply drafts, answers and their send errors, an ask
// appended to a chat draft, and other members' asks.

import { describe, it, expect } from "bun:test";
import { reducer, initialState, type AppState } from "./store.tsx";
import type { AskEntry } from "../shared/types.ts";
import type { AskAgentWire } from "../shared/contract-shapes.ts";
import type { AskAnswerError } from "./store-state.ts";

// An ask answer's error with no words of its own.
const UNEXPECTED: AskAnswerError = { kind: "unexpected" };

const ask = (id: string): AskEntry => ({
  id,
  agentId: "a1",
  memberUserId: "u1",
  prompt: `${id}?`,
  createdAt: 1,
  updatedAt: 1,
});

// A member's reply draft lives in the store, keyed by ask, so it outlives the
// card (task b612b515). It goes when the ask closes, and only then.
describe("reducer: ask reply drafts", () => {
  // A cleared field is a draft too: the member removed the default.
  const drafted = (): AppState => ({
    ...initialState,
    asks: [ask("k1"), ask("k2")],
    askDrafts: new Map([
      ["k1", "not yet"],
      ["k2", ""],
    ]),
  });

  it("keeps a draft per ask, including a cleared field, and null forgets it", () => {
    let s: AppState = { ...initialState, asks: [ask("k1"), ask("k2")] };
    s = reducer(s, { type: "set_ask_draft", askId: "k1", text: "not yet" });
    s = reducer(s, { type: "set_ask_draft", askId: "k2", text: "" });
    expect([...s.askDrafts]).toEqual([
      ["k1", "not yet"],
      ["k2", ""],
    ]);
    const forgot = reducer(s, {
      type: "set_ask_draft",
      askId: "k1",
      text: null,
    });
    expect([...forgot.askDrafts]).toEqual([["k2", ""]]);
  });

  it("drops the draft of a closed ask and keeps the others", () => {
    const s = reducer(drafted(), { type: "ask_removed", id: "k1" });
    expect([...s.askDrafts]).toEqual([["k2", ""]]);
  });

  it("drops drafts for asks a fresh list no longer holds, but not on a refused snapshot", () => {
    const base = drafted();
    const fresh = reducer(base, {
      type: "asks_loaded",
      entries: [ask("k2")],
      revision: base.asksRevision,
    });
    expect(fresh.asks.map((e) => e.id)).toEqual(["k2"]);
    expect([...fresh.askDrafts]).toEqual([["k2", ""]]);
    // A snapshot issued before a delta is refused whole, drafts included.
    const stale = reducer(base, {
      type: "asks_loaded",
      entries: [],
      revision: base.asksRevision - 1,
    });
    expect(stale.asks.map((e) => e.id)).toEqual(["k1", "k2"]);
    expect([...stale.askDrafts]).toEqual([
      ["k1", "not yet"],
      ["k2", ""],
    ]);
  });

  it("keeps the draft when the ask is updated", () => {
    const s = reducer(drafted(), {
      type: "ask_upserted",
      entry: { ...ask("k1"), updatedAt: 2 },
    });
    expect(s.askDrafts.get("k1")).toBe("not yet");
  });
});

// An answer given on the Inbox leaves every count at once (answeredAsks), and
// a failed send keeps its error in the store so it outlives the card
// (askErrors; task ab332fb2). Both go with the ask.
describe("reducer: Inbox answers and send errors", () => {
  const open = (): AppState => ({
    ...initialState,
    asks: [ask("k1"), ask("k2"), ask("k3")],
  });

  it("moves an answer from undo to sending, and back to open on undo or on a failed send", () => {
    let s = reducer(open(), { type: "ask_answered", id: "k1", phase: "undo" });
    s = reducer(s, { type: "ask_answered", id: "k2", phase: "undo" });
    expect([...s.answeredAsks]).toEqual([
      ["k1", "undo"],
      ["k2", "undo"],
    ]);
    s = reducer(s, { type: "ask_undone", id: "k2" });
    s = reducer(s, { type: "ask_answered", id: "k1", phase: "sending" });
    expect([...s.answeredAsks]).toEqual([["k1", "sending"]]);
    s = reducer(s, {
      type: "ask_answer_failed",
      id: "k1",
      error: { kind: "server", message: "busy", code: "ask_busy" },
    });
    expect([...s.answeredAsks]).toEqual([]);
    expect([...s.askErrors]).toEqual([
      ["k1", { kind: "server", message: "busy", code: "ask_busy" }],
    ]);
    // The ask itself never left the slice.
    expect(s.asks.map((e) => e.id)).toEqual(["k1", "k2", "k3"]);
  });

  it("clears an ask's error when a new answer starts, on either path", () => {
    const failed = (): AppState => ({
      ...open(),
      askErrors: new Map([
        ["k1", UNEXPECTED],
        ["k2", UNEXPECTED],
      ]),
    });
    // The chat stack sends at once and does not hide the ask.
    const started = reducer(failed(), { type: "ask_answer_started", id: "k1" });
    expect([...started.askErrors]).toEqual([["k2", UNEXPECTED]]);
    expect([...started.answeredAsks]).toEqual([]);
    const held = reducer(failed(), {
      type: "ask_answered",
      id: "k1",
      phase: "undo",
    });
    expect([...held.askErrors]).toEqual([["k2", UNEXPECTED]]);
    expect([...held.answeredAsks]).toEqual([["k1", "undo"]]);
  });

  // The Try again of an answer that got no connection holds the old words.
  it("a change of the field, the tag or the automate words ends a Try again, on that ask only; any other error stays", () => {
    const network: AskAnswerError = {
      kind: "network",
      retry: {
        askId: "k1",
        agentId: "a1",
        kind: "reply",
        body: { text: "old", clientMessageId: "t1" },
        staysOpen: false,
      },
    };
    const failed = (): AppState => ({
      ...open(),
      askErrors: new Map<string, AskAnswerError>([
        ["k1", network],
        ["k2", network],
        ["k3", UNEXPECTED],
      ]),
    });
    for (const change of [
      { type: "set_ask_draft", text: "new" },
      { type: "set_ask_tag", tag: "dismiss" },
      { type: "set_ask_automate", automate: { open: true } },
    ] as const)
      expect([
        change.type,
        ...["k1", "k3"]
          .reduce((s, askId) => reducer(s, { ...change, askId }), failed())
          .askErrors.keys(),
      ]).toEqual([change.type, "k2", "k3"]);
  });

  it("drops both for a closed ask, and for asks a fresh list no longer holds", () => {
    const busy = (): AppState => ({
      ...open(),
      answeredAsks: new Map([
        ["k1", "sending"],
        ["k2", "undo"],
      ]),
      askErrors: new Map([
        ["k1", UNEXPECTED],
        ["k3", UNEXPECTED],
      ]),
    });
    const closed = reducer(busy(), { type: "ask_removed", id: "k1" });
    expect([...closed.answeredAsks]).toEqual([["k2", "undo"]]);
    expect([...closed.askErrors]).toEqual([["k3", UNEXPECTED]]);
    const base = busy();
    const fresh = reducer(base, {
      type: "asks_loaded",
      entries: [ask("k2")],
      revision: base.asksRevision,
    });
    expect([...fresh.answeredAsks]).toEqual([["k2", "undo"]]);
    expect([...fresh.askErrors]).toEqual([]);
  });

  // The agent or another device closed the ask while this tab held an
  // answer; the card's flush then fails against an ask that is gone.
  it("records nothing for an ask the slice no longer holds", () => {
    const gone = reducer(open(), { type: "ask_removed", id: "k1" });
    let late = reducer(gone, {
      type: "ask_answered",
      id: "k1",
      phase: "sending",
    });
    late = reducer(late, {
      type: "ask_answer_failed",
      id: "k1",
      error: UNEXPECTED,
    });
    // The same two actions for an ask still open are recorded.
    late = reducer(late, { type: "ask_answered", id: "k2", phase: "sending" });
    expect([...late.answeredAsks]).toEqual([["k2", "sending"]]);
    late = reducer(late, {
      type: "ask_answer_failed",
      id: "k2",
      error: UNEXPECTED,
    });
    expect([...late.answeredAsks]).toEqual([]);
    expect([...late.askErrors]).toEqual([["k2", UNEXPECTED]]);
  });

  // An answer with automate (task 2b814eda): the Inbox keeps the card in
  // place ("kept", out of every count like the other phases), and the sent
  // answer stays in the store from the tap until the pushed ask carries its
  // own, through the 204's ask_undone, so the card stays frozen whichever
  // comes first and whichever card draws it.
  it("an answer with automate: kept leaves the counts; the sent answer outlives ask_undone and goes with Undo, a failed send, a close, the pushed answer or a fresh list without the ask", async () => {
    const { openAsks } = await import("./asks-sync.ts");
    const sent = { outcome: "replied" as const, text: "Ship now", at: 5 };
    const withSent = (s: AppState, id: string) =>
      reducer(s, { type: "ask_sent_answer", id, answer: sent });
    let s = withSent(open(), "k1");
    s = reducer(s, { type: "ask_answered", id: "k1", phase: "kept" });
    expect([...s.answeredAsks]).toEqual([["k1", "kept"]]);
    expect(openAsks(s.asks, s.answeredAsks).map((e) => e.id)).toEqual([
      "k2",
      "k3",
    ]);
    // The 204 before the push: the ask counts again, the answer stays.
    s = reducer(s, { type: "ask_undone", id: "k1" });
    expect([...s.answeredAsks]).toEqual([]);
    expect([...s.askSentAnswers]).toEqual([["k1", sent]]);
    // A push without the answer (an unrelated edit) keeps it; the push with
    // the server's answer drops it.
    s = reducer(s, {
      type: "ask_upserted",
      entry: { ...ask("k1"), updatedAt: 2 },
    });
    expect([...s.askSentAnswers]).toEqual([["k1", sent]]);
    s = reducer(s, {
      type: "ask_upserted",
      entry: {
        ...ask("k1"),
        updatedAt: 3,
        automateRequest: { at: 6, words: "", answer: { ...sent, at: 6 } },
      },
    });
    expect([...s.askSentAnswers]).toEqual([]);

    // Each other way out, from a held answer.
    const held = () =>
      reducer(withSent(open(), "k2"), {
        type: "ask_answered",
        id: "k2",
        phase: "kept",
      });
    const outs: [string, AppState][] = [
      [
        "undo",
        reducer(held(), { type: "ask_sent_answer", id: "k2", answer: null }),
      ],
      [
        "failed",
        reducer(held(), {
          type: "ask_answer_failed",
          id: "k2",
          error: UNEXPECTED,
        }),
      ],
      ["removed", reducer(held(), { type: "ask_removed", id: "k2" })],
      [
        "fresh list",
        reducer(held(), {
          type: "asks_loaded",
          entries: [ask("k1")],
          revision: held().asksRevision,
        }),
      ],
    ];
    expect(outs.map(([how, r]) => [how, r.askSentAnswers.size])).toEqual([
      ["undo", 0],
      ["failed", 0],
      ["removed", 0],
      ["fresh list", 0],
    ]);
    // A fresh list that still holds the ask keeps the answer.
    const kept = held();
    const still = reducer(kept, {
      type: "asks_loaded",
      entries: [ask("k1"), ask("k2")],
      revision: kept.asksRevision,
    });
    expect([...still.askSentAnswers]).toEqual([["k2", sent]]);
  });
});

// "Discuss in chat" on an ask (tasks 715ab3dd, 149064de): a card's button
// appends the ask's text to the end of the agent's chat draft, after a blank
// line as Cite does, and asks the composer to take focus with the caret at
// the end of the draft.
describe("reducer: an ask appended to the chat draft", () => {
  const P = 'About your ask "Ship it?": ';
  const append = (draft: string, text = P): AppState =>
    reducer(
      {
        ...initialState,
        drafts: draft ? new Map([["a1", draft]]) : new Map(),
      },
      { type: "append_ask_to_draft", agentId: "a1", text },
    );
  // The draft after the action, and the caret the composer is asked for.
  const result = (s: AppState) => ({
    draft: s.drafts.get("a1"),
    caret: s.pendingComposerFocus.get("a1"),
  });

  it("puts the text in an empty draft, with the caret after it", () => {
    expect(result(append(""))).toEqual({ draft: P, caret: P.length });
  });

  it("appends the text after a blank line to a typed draft, with the caret at the end", () => {
    const want = "and the tag?\n\n" + P;
    expect(result(append("and the tag?"))).toEqual({
      draft: want,
      caret: want.length,
    });
    // A draft that ends with a line break gets one more, not two: one blank
    // line between, as Cite.
    expect(result(append("and the tag?\n"))).toEqual({
      draft: want,
      caret: want.length,
    });
  });

  it("does not add the same text twice, also after the member typed after it, but still asks for focus at the end", () => {
    for (const draft of [P, "and the tag?\n\n" + P, "x\n\n" + P + "why?"]) {
      expect(result(append(draft))).toEqual({ draft, caret: draft.length });
    }
  });

  it("appends the text of a different ask after the first one", () => {
    const Q = 'About your ask "Tag it?": ';
    const want = P + "why?\n\n" + Q;
    expect(result(append(P + "why?", Q))).toEqual({
      draft: want,
      caret: want.length,
    });
  });

  it("forgets the focus request once the composer took it, or when the agent goes", () => {
    const s = reducer(initialState, {
      type: "append_ask_to_draft",
      agentId: "a1",
      text: P,
    });
    const handled = reducer(s, {
      type: "composer_focus_handled",
      agentId: "a1",
    });
    expect(handled.pendingComposerFocus.has("a1")).toBe(false);
    // The draft stays: only the request is gone.
    expect(handled.drafts.get("a1")).toBe(P);
    const removed = reducer(s, {
      type: "agent_removed",
      agentId: "a1",
      roomId: "r1",
    });
    expect(removed.pendingComposerFocus.has("a1")).toBe(false);
  });
});

// Other members' open asks, for an office owner (task a49856f7): their own
// slice, kept like the asks slice (a snapshot a delta overtook is refused and
// read again), and never touching the member's own asks.
describe("reducer: other members' asks", () => {
  const other = (id: string, member = "pat"): AskAgentWire => ({
    id,
    agentId: "a1",
    memberUserId: `u-${member}`,
    member,
    prompt: `${id}?`,
    createdAt: 1,
    updatedAt: 1,
  });
  const own: AskEntry = {
    id: "own",
    agentId: "a1",
    memberUserId: "u1",
    prompt: "own?",
    createdAt: 1,
    updatedAt: 1,
  };
  const ids = (s: AppState) => s.othersAsks.map((e) => e.id);

  it("loads a snapshot, upserts in place or appends, and removes, leaving the own slice alone", () => {
    let s: AppState = { ...initialState, asks: [own] };
    s = reducer(s, {
      type: "others_asks_loaded",
      entries: [other("o1"), other("o2")],
      revision: s.othersAsksRevision,
    });
    expect(ids(s)).toEqual(["o1", "o2"]);
    s = reducer(s, {
      type: "others_ask_upserted",
      entry: { ...other("o1"), prompt: "edited?" },
    });
    s = reducer(s, { type: "others_ask_upserted", entry: other("o3", "sam") });
    expect(s.othersAsks.map((e) => [e.id, e.prompt])).toEqual([
      ["o1", "edited?"],
      ["o2", "o2?"],
      ["o3", "o3?"],
    ]);
    s = reducer(s, { type: "others_ask_removed", id: "o2" });
    expect(ids(s)).toEqual(["o1", "o3"]);
    // An id the slice does not hold changes nothing on the other side.
    s = reducer(s, { type: "others_ask_removed", id: "own" });
    expect(s.asks.map((e) => e.id)).toEqual(["own"]);
    expect(ids(s)).toEqual(["o1", "o3"]);
  });

  it("refuses a snapshot a delta overtook and asks for another; the own slice's revision is not involved", () => {
    const base: AppState = {
      ...initialState,
      othersAsks: [other("o1")],
    };
    const issued = base.othersAsksRevision;
    const moved = reducer(base, {
      type: "others_ask_upserted",
      entry: other("o2"),
    });
    expect(moved.othersAsksRevision).not.toBe(issued);
    expect(moved.asksRevision).toBe(base.asksRevision);
    const stale = reducer(moved, {
      type: "others_asks_loaded",
      entries: [],
      revision: issued,
    });
    expect(ids(stale)).toEqual(["o1", "o2"]);
    expect(stale.othersAsksFetchSeq).toBe(moved.othersAsksFetchSeq + 1);
    expect(stale.asksFetchSeq).toBe(moved.asksFetchSeq);
    const removed = reducer(moved, { type: "others_ask_removed", id: "o1" });
    expect(removed.othersAsksRevision).not.toBe(moved.othersAsksRevision);
    const fresh = reducer(removed, {
      type: "others_asks_loaded",
      entries: [other("o9")],
      revision: removed.othersAsksRevision,
    });
    expect(ids(fresh)).toEqual(["o9"]);
  });

  // An owner answers another member's ask on the Inbox (task d555a32e): the
  // answer, its error and the draft are kept as for an own ask.
  it("marks an answer to another member's ask and its failure, and drops the mark, the error and the draft with the ask", () => {
    let s: AppState = {
      ...initialState,
      asks: [own],
      othersAsks: [other("o1"), other("o2")],
    };
    s = reducer(s, { type: "ask_answered", id: "o1", phase: "undo" });
    expect([...s.answeredAsks]).toEqual([["o1", "undo"]]);
    s = reducer(s, { type: "ask_answered", id: "o1", phase: "sending" });
    s = reducer(s, { type: "ask_answer_failed", id: "o1", error: UNEXPECTED });
    expect([...s.answeredAsks]).toEqual([]);
    expect([...s.askErrors]).toEqual([["o1", UNEXPECTED]]);
    s = reducer(s, { type: "set_ask_draft", askId: "o2", text: "later" });
    s = reducer(s, { type: "ask_answered", id: "o2", phase: "undo" });
    // The close of another member's ask, as the push brings it.
    s = reducer(s, { type: "others_ask_removed", id: "o2" });
    s = reducer(s, { type: "others_ask_removed", id: "o1" });
    expect({
      drafts: [...s.askDrafts],
      answered: [...s.answeredAsks],
      errors: [...s.askErrors],
    }).toEqual({ drafts: [], answered: [], errors: [] });
  });

  it("keeps a mark through a fresh list of either slice while its ask is open in the other, and drops it once its own slice no longer holds it", () => {
    const base: AppState = {
      ...initialState,
      asks: [own],
      othersAsks: [other("o1")],
      askDrafts: new Map([
        ["own", "mine"],
        ["o1", "theirs"],
      ]),
      answeredAsks: new Map([
        ["own", "undo"],
        ["o1", "undo"],
      ]),
      askErrors: new Map([
        ["own", UNEXPECTED],
        ["o1", UNEXPECTED],
      ]),
    };
    const marks = (s: AppState) =>
      [s.askDrafts, s.answeredAsks, s.askErrors].map((m) => [...m.keys()]);
    const ownFresh = reducer(base, {
      type: "asks_loaded",
      entries: [own],
      revision: base.asksRevision,
    });
    expect(marks(ownFresh)).toEqual([
      ["own", "o1"],
      ["own", "o1"],
      ["own", "o1"],
    ]);
    const othersFresh = reducer(base, {
      type: "others_asks_loaded",
      entries: [other("o1")],
      revision: base.othersAsksRevision,
    });
    expect(marks(othersFresh)).toEqual(marks(base));
    const othersClosed = reducer(base, {
      type: "others_asks_loaded",
      entries: [],
      revision: base.othersAsksRevision,
    });
    expect(marks(othersClosed)).toEqual([["own"], ["own"], ["own"]]);
    const ownClosed = reducer(base, {
      type: "asks_loaded",
      entries: [],
      revision: base.asksRevision,
    });
    expect(marks(ownClosed)).toEqual([["o1"], ["o1"], ["o1"]]);
  });

  // The answering card dispatches ask_removed once the POST lands, before
  // the others_ask_removed push may come.
  it("drops another member's ask on ask_removed, and a snapshot issued before cannot bring it back", () => {
    const base: AppState = {
      ...initialState,
      asks: [own],
      othersAsks: [other("o1"), other("o2")],
      answeredAsks: new Map([["o1", "sending"]]),
    };
    const issued = base.othersAsksRevision;
    const closed = reducer(base, { type: "ask_removed", id: "o1" });
    expect(ids(closed)).toEqual(["o2"]);
    expect([...closed.answeredAsks]).toEqual([]);
    expect(closed.asks.map((e) => e.id)).toEqual(["own"]);
    const stale = reducer(closed, {
      type: "others_asks_loaded",
      entries: [other("o1"), other("o2")],
      revision: issued,
    });
    expect(ids(stale)).toEqual(["o2"]);
  });
});
