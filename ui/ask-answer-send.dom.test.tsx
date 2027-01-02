// An answer that got no connection (task c7fadbcf): the words stay in the
// field, the card says that the answer waits, and the page sends the same try
// again by itself until the office answers or ASK_RESEND_WINDOW_MS is over;
// then the card says "Not sent" with a Try again. Through the real cards, the
// real reducer and the real apiFetch; the network and the clock are the
// test's. The office's side of a repeated try is in
// server/routes/handlers/asks-answer-resend.test.ts.
//
// Hooks: [data-ask-waiting] (the waiting line), [data-ask-try-again] (its
// button after the last try), [data-ask-closed-by] (another member's answer
// came first).
import { afterEach, beforeEach, expect, it, jest } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { useReducer, useState } = await import("react");
const { StateCtx, DispatchCtx, initialState, reducer } =
  await import("./store.tsx");
const { setApiShim } = await import("./api.ts");
const { openAsks } = await import("./asks-sync.ts");
const { AsksView, ASK_UNDO_MS } = await import("./components/AsksView.tsx");
const { AsksStack } = await import("./log-view/AsksStack.tsx");
const { translatorFor } = await import("../shared/i18n/translate.ts");
type AskEntry = import("../shared/types.ts").AskEntry;
type AppState = typeof initialState;

// One request of an answer, open until the test ends it.
interface Post {
  path: string;
  body: Record<string, unknown>;
  aborted: () => boolean;
  // The office answers.
  ok: () => Promise<void>;
  // It answers with a question of the draft's app: nothing went out.
  asks: () => Promise<void>;
  // It answers that the draft is in Gmail.
  drafted: (url?: string) => Promise<void>;
  refuse: (status: number, error?: Record<string, unknown>) => Promise<void>;
  // The browser gives up on it, in its own words.
  drop: () => Promise<void>;
}
let posts: Post[] = [];
const RAW = "Load failed";
const realFetch = globalThis.fetch;

// Lets the fetch's promises and their dispatches land.
const land = () =>
  act(async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  });
const advance = async (ms: number) => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
  await land();
};

beforeEach(() => {
  posts = [];
  setApiShim(null);
  globalThis.fetch = ((input: unknown, init?: RequestInit) => {
    if (init?.method !== "POST")
      return Promise.resolve(new Response(null, { status: 204 }));
    return new Promise<Response>((resolve, reject) => {
      let aborted = false;
      init.signal?.addEventListener("abort", () => {
        aborted = true;
        reject(new DOMException("The operation was aborted.", "AbortError"));
      });
      const end = async (run: () => void) => {
        run();
        await land();
      };
      posts.push({
        path: String(input),
        body: JSON.parse(String(init.body)) as Record<string, unknown>,
        aborted: () => aborted,
        ok: () => end(() => resolve(new Response(null, { status: 204 }))),
        asks: () => end(() => resolve(Response.json({ status: "question" }))),
        drafted: (url) =>
          end(() => resolve(Response.json({ status: "drafted", url }))),
        refuse: (status, error) =>
          end(() =>
            resolve(
              new Response(error ? JSON.stringify({ error }) : "<html>", {
                status,
              }),
            ),
          ),
        drop: () => end(() => reject(new TypeError(RAW))),
      });
    });
  }) as typeof fetch;
  jest.useFakeTimers();
});
let show = "visible";
const visibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
afterEach(async () => {
  // An answer outlives its card: end what a failed test left.
  for (const post of posts) await post.ok();
  jest.useRealTimers();
  globalThis.fetch = realFetch;
  show = "visible";
  if (visibility)
    Object.defineProperty(document, "visibilityState", visibility);
  else delete (document as unknown as Record<string, unknown>).visibilityState;
});

const WORDS = "Ship it on Monday";
const ask = (id: string, extra: Partial<AskEntry> = {}): AskEntry => ({
  id,
  agentId: "a1",
  memberUserId: "u1",
  prompt: `Question ${id}?`,
  createdAt: 1_000,
  updatedAt: 2_000,
  ...extra,
});

// The store with what shows the asks: the agent's chat stack, once or twice,
// or the Inbox. `phases`: where the answer to the first ask stood at each
// render.
function office(asks: AskEntry[], shows: "stack" | "two stacks" | "inbox") {
  const seeded: AppState = {
    ...initialState,
    asks,
    rooms: [{ id: "r1", name: "Room One" }] as AppState["rooms"],
    agents: [{ id: "a1", name: "Scout", roomId: "r1" }] as AppState["agents"],
  };
  const at = {
    state: seeded,
    dispatch: (_action: Parameters<typeof reducer>[1]) => {},
    close: () => {},
    phases: [] as (string | undefined)[],
  };
  function Office() {
    const [state, dispatch] = useReducer(reducer, seeded);
    const [open, setOpen] = useState(true);
    at.state = state;
    at.dispatch = dispatch;
    at.close = () => setOpen(false);
    at.phases.push(state.answeredAsks.get(asks[0].id));
    const stack = <AsksStack agentId="a1" isMobile={false} />;
    return (
      <StateCtx.Provider value={state}>
        <DispatchCtx.Provider value={dispatch}>
          {!open ? null : shows === "inbox" ? (
            <AsksView
              onFocusAgent={() => {}}
              filterAgentId={null}
              onFilterAgentHandled={() => {}}
              focusAskId={null}
              onClearFocus={() => {}}
            />
          ) : (
            <>
              {stack}
              {shows === "two stacks" && stack}
            </>
          )}
        </DispatchCtx.Provider>
      </StateCtx.Provider>
    );
  }
  const view = render(<Office />);
  return { view, at };
}

const cardsOf = (id: string) => [
  ...document.body.querySelectorAll<HTMLElement>(
    `[data-ask="${id}"]:not([data-ask-pending])`,
  ),
];
const fieldOf = (card: HTMLElement) =>
  card.querySelector<HTMLTextAreaElement>("[data-ask-reply-input]");
// The card as scalars. `locked`: no answer can go from its field.
function look(id: string, index = 0) {
  const card = cardsOf(id)[index];
  if (!card) return "no card";
  return {
    waits: card.querySelectorAll("[data-ask-waiting]").length,
    tryAgain: card.querySelectorAll("[data-ask-try-again]").length,
    alert: card.querySelectorAll("[role=alert]").length,
    locked: fieldOf(card)?.disabled,
    words: fieldOf(card)?.value,
  };
}
const WAITS = { waits: 1, tryAgain: 0, alert: 0, locked: true, words: WORDS };
const NOT_SENT = {
  waits: 0,
  tryAgain: 1,
  alert: 1,
  locked: false,
  words: WORDS,
};
const click = async (id: string, selector: string, index = 0) => {
  const el = cardsOf(id)[index].querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`no ${selector} on ${id}`);
  await act(async () => void fireEvent.click(el));
  await land();
};
const write = (id: string, text: string, index = 0) =>
  act(
    async () =>
      void fireEvent.change(fieldOf(cardsOf(id)[index])!, {
        target: { value: text },
      }),
  );
const submit = async (id: string, index = 0) => {
  await act(
    async () =>
      void fireEvent.submit(cardsOf(id)[index].querySelector("form")!),
  );
  await land();
};
async function answer(id: string, text = WORDS) {
  await write(id, text);
  await submit(id);
}
const last = () => posts[posts.length - 1];
const allTheSame = () =>
  posts.every(
    (p) =>
      p.path === posts[0].path && Bun.deepEquals(p.body, posts[0].body, true),
  );
const wake = {
  online: () => window.dispatchEvent(new Event("online")),
  visible: () => {
    show = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
  },
  hidden: () => {
    show = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
  },
};
async function on(event: keyof typeof wake) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => show,
  });
  await act(async () => void wake[event]());
  await land();
}
// The short way to Not sent: a sleep past the window, and the last try fails.
async function sleepToTheEnd() {
  await last().drop();
  jest.setSystemTime(Date.now() + 10 * 60_000);
  await on("online");
  await last().drop();
}
// From one failed try to the last one: each further try is dropped, until the
// first one that ends 2 minutes or more after the first failure.
async function failToTheEnd(id: string) {
  await last().drop();
  let since = 0;
  for (const gap of [1_000, 2_000, 4_000, ...Array<number>(22).fill(5_000)]) {
    await advance(gap);
    since += gap;
    await last().drop();
  }
  // Still waiting at 117 s, before the last one at 122 s.
  expect([since, look(id)]).toEqual([117_000, WAITS]);
  await advance(5_000);
  await last().drop();
}

// MUTANTS: a second try with a new id or the ask's new version (allTheSame);
// one more delay, or none (each gap); a card that shows the failure, or
// unlocks, between the tries (look); a timer left after the office answered.
it("goes out again after 1, 2, 4 and then every 5 seconds, the same each time, while the card keeps the words and says that it waits", async () => {
  const { at } = office([ask("q1")], "stack");
  await answer("q1");
  expect(posts.length).toBe(1);
  expect(posts[0].path).toBe("/api/asks/q1/reply");
  expect(posts[0].body).toEqual({
    text: WORDS,
    updatedAt: 2_000,
    clientMessageId: expect.any(String),
  });
  expect(posts[0].body.clientMessageId).not.toBe("");
  let tries = 1;
  for (const gap of [1_000, 2_000, 4_000, 5_000, 5_000]) {
    await last().drop();
    expect([tries, look("q1")]).toEqual([tries, WAITS]);
    expect(cardsOf("q1")[0].textContent).not.toMatch(/Load failed|TypeError/);
    await advance(gap - 1);
    expect(posts.length).toBe(tries);
    await advance(1);
    expect(posts.length).toBe(++tries);
    // The card does not change while a later try is on its way.
    expect([tries, look("q1")]).toEqual([tries, WAITS]);
  }
  expect(allTheSame()).toBe(true);
  await last().ok();
  expect(look("q1")).toBe("no card");
  expect(at.state.asks.length).toBe(0);
  await advance(60_000);
  expect(posts.length).toBe(tries);
});

// The Inbox takes an answered ask out of the list and out of every count; one
// that waits is not answered yet. MUTANTS: the phase set back to "sending" at
// each later try (phases); openAsks that leaves a waiting ask out.
it("on the Inbox the card comes back while its answer waits, counts as open, and does not leave the list during the later tries", async () => {
  const { at } = office([ask("q1"), ask("q2")], "inbox");
  await answer("q1");
  await advance(ASK_UNDO_MS);
  expect(posts.length).toBe(1);
  // The enabling state: an answer on its way has no card and counts nowhere.
  const open = () =>
    openAsks(at.state.asks, at.state.answeredAsks).map((e) => e.id);
  expect([look("q1"), open()]).toEqual(["no card", ["q2"]]);
  at.phases.length = 0;
  await last().drop();
  expect([look("q1"), open()]).toEqual([WAITS, ["q1", "q2"]]);
  await advance(1_000);
  expect(posts.length).toBe(2);
  expect([look("q1"), open()]).toEqual([WAITS, ["q1", "q2"]]);
  await last().drop();
  expect([...new Set(at.phases)]).toEqual(["waiting"]);
  await advance(2_000);
  await last().ok();
  expect([look("q1"), open()]).toEqual(["no card", ["q2"]]);
});

// MUTANTS: a try after the last one (posts); a window counted from the last
// failure (never ends) or from the first post; a Try again that makes a new
// id, or that gives up at its first failure because the window is not new.
it("stops at the first try that fails 2 minutes after the first failure: Not sent, with a Try again that sends the same try for another 2 minutes", async () => {
  office([ask("q1")], "stack");
  await answer("q1");
  // The first failure starts the clock, not the tap.
  await advance(30_000);
  await failToTheEnd("q1");
  expect(look("q1")).toEqual(NOT_SENT);
  const alert = cardsOf("q1")[0].querySelector("[role=alert]")!.textContent;
  expect(alert).toContain(translatorFor("en").t("common.noConnection"));
  expect(alert).not.toMatch(/Load failed|TypeError/);
  const tries = posts.length;
  await advance(60_000);
  expect(posts.length).toBe(tries);

  await click("q1", "[data-ask-try-again]");
  expect(posts.length).toBe(tries + 1);
  await last().drop();
  expect(look("q1")).toEqual(WAITS);
  await advance(1_000);
  expect(posts.length).toBe(tries + 2);
  expect(allTheSame()).toBe(true);
  await last().ok();
  expect(look("q1")).toBe("no card");
});

// MUTANT: Try again left on the card after an edit, over a body that holds
// the old words.
it("after Not sent, other words in the field take the Try again away, and they go as a new answer", async () => {
  office([ask("q1")], "stack");
  await answer("q1");
  await sleepToTheEnd();
  expect(look("q1")).toEqual(NOT_SENT);
  await write("q1", "Ship it on Friday");
  expect(look("q1")).toEqual({
    ...NOT_SENT,
    tryAgain: 0,
    alert: 0,
    words: "Ship it on Friday",
  });
  const old = last().body;
  await submit("q1");
  expect(last().body.text).toBe("Ship it on Friday");
  expect(last().body.clientMessageId).not.toBe(old.clientMessageId);
  await last().ok();
  expect(look("q1")).toBe("no card");
});

// The rule stage's Change box is a field of its own. MUTANT: Try again left on
// the card after an edit there.
it("after a change of the rule that was not sent, other words in its box take the Try again away", async () => {
  office(
    [
      ask("q1", {
        automateRequest: {
          at: 1_000,
          byUserId: "u1",
          words: "",
          answer: { outcome: "replied", text: "Yes", at: 1_000 },
        },
        step: {
          kind: "instructions-line",
          scope: "agent",
          targetId: "a1",
          line: "Merge when green.",
        },
      }),
    ],
    "stack",
  );
  const box = () =>
    cardsOf("q1")[0].querySelector<HTMLTextAreaElement>(
      "[data-ask-rule-change-input]",
    )!;
  const type = (text: string) =>
    act(async () => void fireEvent.change(box(), { target: { value: text } }));
  const tryAgain = () =>
    cardsOf("q1")[0].querySelectorAll("[data-ask-try-again]").length;
  await type("Only small fixes.");
  await click("q1", "[data-ask-rule-change]");
  expect(posts.map((p) => p.path)).toEqual(["/api/asks/q1/rewrite"]);
  await sleepToTheEnd();
  expect([tryAgain(), box().value]).toEqual([1, "Only small fixes."]);
  await type("Only docs.");
  expect([tryAgain(), box().value]).toEqual([0, "Only docs."]);
});

// A proxy's 502 is no answer; the office's own error is one. MUTANTS: a
// refusal that is tried again (posts); one shown as no connection; a second
// tap that keeps the refused try's id.
it("ends at the office's own error, with its words and no Try again; the next answer is a new try", async () => {
  office([ask("q1")], "stack");
  await answer("q1");
  await last().drop();
  await advance(1_000);
  await last().refuse(502);
  expect(look("q1")).toEqual(WAITS);
  await advance(2_000);
  expect(posts.length).toBe(3);
  await last().refuse(409, {
    code: "agent_stopped",
    message: "REASON-stopped",
  });
  expect(look("q1")).toEqual({ ...NOT_SENT, tryAgain: 0 });
  expect(cardsOf("q1")[0].querySelector("[role=alert]")!.textContent).toContain(
    "REASON-stopped",
  );
  await advance(60_000);
  expect(posts.length).toBe(3);
  await submit("q1");
  expect(posts.length).toBe(4);
  expect(last().body.clientMessageId).not.toBe(posts[0].body.clientMessageId);
  await last().ok();
  expect(look("q1")).toBe("no card");
});

// The ask can leave this page while its answer waits: the answer landed and
// only its reply was lost, or another member was first. Only the office knows
// which. MUTANTS: a send that stops once the ask is gone (posts, no notice);
// a notice that needs the ask in the store; two notices; a failure for an ask
// that is gone which leaves the ask marked as being answered (its card is
// locked when a take-back brings it back).
it("asks the office also when the ask is gone here: nothing more to say when the answer landed, and who was first when it did not", async () => {
  const kim = { code: "ask_closed", message: "closed", by: "kim" };
  const snapshot = (at: ReturnType<typeof office>["at"]) =>
    at.dispatch({
      type: "asks_loaded",
      entries: [ask("q2")],
      revision: at.state.asksRevision,
    });
  const push = (by?: string) => (at: ReturnType<typeof office>["at"]) =>
    at.dispatch({ type: "ask_removed", id: "q1", ...(by ? { by } : {}) });
  const rows: [
    string,
    (at: ReturnType<typeof office>["at"]) => void,
    (post: Post) => Promise<void>,
    string[],
  ][] = [
    ["landed, a fresh list", snapshot, (p) => p.ok(), []],
    ["landed, the push", push(), (p) => p.ok(), []],
    [
      "kim was first, a fresh list",
      snapshot,
      (p) => p.refuse(409, kim),
      ["kim"],
    ],
    [
      "kim was first, the push",
      push("kim"),
      (p) => p.refuse(409, kim),
      ["kim"],
    ],
    [
      "withdrawn, a fresh list",
      snapshot,
      (p) => p.refuse(404, { code: "not_found", message: "gone" }),
      [],
    ],
  ];
  for (const [label, leaves, reply, notices] of rows) {
    posts = [];
    const { view, at } = office([ask("q1"), ask("q2")], "stack");
    await answer("q1");
    await last().drop();
    await act(async () => leaves(at));
    expect([label, look("q1")]).toEqual([label, "no card"]);
    await advance(1_000);
    expect([label, posts.length, allTheSame()]).toEqual([label, 2, true]);
    await reply(last());
    await advance(60_000);
    expect({
      label,
      posts: posts.length,
      notices: [
        ...document.body.querySelectorAll<HTMLElement>("[data-ask-closed-by]"),
      ].map((el) => el.dataset.askClosedBy),
      errors: at.state.askErrors.size,
    }).toEqual({ label, posts: 2, notices, errors: 0 });
    // The answer that closed it is taken back: the ask is open to a new one.
    await act(async () =>
      at.dispatch({
        type: "ask_upserted",
        entry: ask("q1", { updatedAt: 3_000 }),
      }),
    );
    const back = look("q1");
    expect([label, back !== "no card" && back.locked]).toEqual([label, false]);
    view.unmount();
  }
});

// MUTANTS: a wake that waits for the timer; one that leaves the timer, so two
// tries go; one that leaves a hanging try, or a first try that never failed;
// an abort shown as a failure; a hidden page that counts as a wake; a listener
// left after the end.
it("goes at once when the network or the page comes back, in place of a try that hangs, and only while an answer waits", async () => {
  for (const event of ["online", "visible"] as const) {
    posts = [];
    const { view } = office([ask("q1")], "stack");
    await answer("q1");
    // The first try hangs, as after a change of network.
    await on(event);
    expect([event, posts.length, posts[0].aborted()]).toEqual([event, 2, true]);
    await last().drop();
    expect([event, look("q1")]).toEqual([event, WAITS]);
    await advance(200);
    await on("hidden");
    expect([event, posts.length]).toEqual([event, 2]);
    await on(event);
    expect([event, posts.length]).toEqual([event, 3]);
    // That try hangs now, and no timer sends another beside it.
    await advance(20_000);
    expect([event, posts.length, posts[2].aborted()]).toEqual([
      event,
      3,
      false,
    ]);
    await on(event);
    expect([event, posts.length, posts[2].aborted()]).toEqual([event, 4, true]);
    expect([event, look("q1")]).toEqual([event, WAITS]);
    expect(allTheSame()).toBe(true);
    await last().ok();
    expect([event, look("q1")]).toEqual([event, "no card"]);
    await on(event);
    expect([event, posts.length]).toEqual([event, 4]);
    view.unmount();
  }
});

// MUTANTS: a wake past the window that gives up with no try; one that starts
// a new window.
it("a page that slept past the 2 minutes makes one last try when it wakes", async () => {
  office([ask("q1")], "stack");
  await answer("q1");
  await last().drop();
  await on("hidden");
  // Asleep: the clock goes on, the page's timers do not.
  jest.setSystemTime(Date.now() + 10 * 60_000);
  await on("visible");
  expect(posts.length).toBe(2);
  expect(look("q1")).toEqual(WAITS);
  await last().drop();
  expect(look("q1")).toEqual(NOT_SENT);
  await advance(60_000);
  expect(posts.length).toBe(2);
});

// The same ask can have a card in the Inbox and one in a chat. MUTANT: a card
// that locks from its own state only.
it("every card of the ask waits and is locked, and a tap on another card sends no second answer", async () => {
  office([ask("q1")], "two stacks");
  expect(cardsOf("q1").length).toBe(2);
  await answer("q1");
  await submit("q1", 1);
  expect(posts.length).toBe(1);
  await last().drop();
  expect([look("q1"), look("q1", 1)]).toEqual([WAITS, WAITS]);
  await submit("q1", 1);
  expect(posts.length).toBe(1);
  await advance(1_000);
  await submit("q1", 1);
  expect(posts.length).toBe(2);
  await last().refuse(409, { code: "agent_stopped", message: "REASON" });
  const refused = { ...NOT_SENT, tryAgain: 0 };
  expect([look("q1"), look("q1", 1)]).toEqual([refused, refused]);
});

// MUTANT: a timer or an end that lives in the card.
it("goes on after its card is gone from the screen, and closes the ask", async () => {
  const { at } = office([ask("q1")], "stack");
  await answer("q1");
  await last().drop();
  await act(async () => at.close());
  expect(look("q1")).toBe("no card");
  expect(at.state.asks.length).toBe(1);
  await advance(1_000);
  expect(posts.length).toBe(2);
  await last().ok();
  expect(at.state.asks.length).toBe(0);
});

// An answer after which the ask stays open: a rewrite, and an answer with
// automate, which goes to the rule stage. MUTANTS: a rewrite on the old path,
// with no second try; an end that removes the ask, or that leaves the words,
// the tag or the automate section behind.
it("a rewrite and an answer with automate wait and go again too; the ask stays open and its field starts again", async () => {
  for (const kind of ["rewrite", "automate"] as const) {
    posts = [];
    const { view, at } = office([ask("q1")], "stack");
    if (kind === "rewrite") {
      await click("q1", '[data-ask-tag="rewrite"]');
      await write("q1", WORDS);
      await click("q1", '[data-ask-send="rewrite"]');
    } else {
      await write("q1", WORDS);
      await click("q1", "[data-ask-automate-open]");
      await click("q1", "[data-ask-automate-send]");
    }
    expect([kind, posts.map((p) => p.path)]).toEqual([
      kind,
      [`/api/asks/q1/${kind === "rewrite" ? "rewrite" : "reply"}`],
    ]);
    expect(posts[0].body).toMatchObject({
      text: WORDS,
      updatedAt: 2_000,
      clientMessageId: expect.any(String),
    });
    await last().drop();
    // Not at its rule stage yet: the member's words are in the field.
    expect([kind, look("q1")]).toEqual([kind, WAITS]);
    const waits = () => {
      const now = look("q1");
      return now === "no card" ? now : [now.waits, now.alert, now.tryAgain];
    };
    await advance(1_000);
    expect([kind, posts.length, allTheSame()]).toEqual([kind, 2, true]);
    await last().ok();
    expect([kind, waits()]).toEqual([kind, [0, 0, 0]]);
    const s = at.state;
    expect({
      kind,
      open: openAsks(s.asks, s.answeredAsks).map((e) => e.id),
      left: [
        s.askDrafts.get("q1"),
        s.askTags.get("q1"),
        s.askAutomate.get("q1"),
        s.answeringAsks.has("q1"),
      ],
    }).toEqual({
      kind,
      open: ["q1"],
      left: [undefined, undefined, undefined, false],
    });
    await advance(60_000);
    expect([kind, posts.length]).toEqual([kind, 2]);
    view.unmount();
  }
});

// MUTANT: Try again that sends, with the card in its unanswered look.
it("Try again on an answer with automate freezes the card with the sent answer, as the first send does", async () => {
  office([ask("q1")], "stack");
  await write("q1", WORDS);
  await click("q1", "[data-ask-automate-open]");
  await click("q1", "[data-ask-automate-send]");
  const frozen = () => {
    const card = cardsOf("q1")[0];
    return [
      card.querySelectorAll("[data-ask-answer-sent]").length,
      fieldOf(card) === null,
    ];
  };
  // The enabling state: the look of the first send.
  expect(frozen()).toEqual([1, true]);
  await sleepToTheEnd();
  expect(look("q1")).toEqual(NOT_SENT);
  const tries = posts.length;
  await click("q1", "[data-ask-try-again]");
  expect([posts.length, allTheSame()]).toEqual([tries + 1, true]);
  expect(frozen()).toEqual([1, true]);
  await last().ok();
  expect(frozen()).toEqual([1, true]);
});

// A draft to a contact closes on a rewrite: the agent drafts again.
it("a rewrite of a messaging draft that got through on a later try closes its card", async () => {
  const { at } = office(
    [
      ask("q1", {
        options: ["Send", "Don't send"],
        messaging: { app: "whatsapp", routeId: "r1", text: "see you at 5" },
      }),
    ],
    "stack",
  );
  await click("q1", '[data-ask-tag="rewrite"]');
  await write("q1", WORDS);
  await click("q1", '[data-ask-send="rewrite"]');
  await last().drop();
  expect(look("q1")).toEqual(WAITS);
  await advance(1_000);
  expect(posts.length).toBe(2);
  await last().ok();
  expect([look("q1"), at.state.asks.length]).toEqual(["no card", 0]);
});

// Gmail asks the member before it sends (task 1afcdfba): the answer comes back
// with the question, which the office pushes to the page first.
const gmailDraft = (id: string): AskEntry =>
  ask(id, {
    options: ["Send", "Don't send"],
    messaging: { app: "gmail", routeId: "g1", text: "I paid it." },
  });
const asksOn = (id: string): AskEntry => {
  const draft = gmailDraft(id);
  const question = {
    title: "Allow?",
    text: "To: ana",
    choices: [
      { value: "ALLOW_ONCE", label: "Allow once" },
      { value: "DENY_ONCE", label: "Don't allow" },
    ],
  };
  return {
    ...draft,
    options: question.choices.map((c) => c.label),
    messaging: { ...draft.messaging!, question } as AskEntry["messaging"],
  };
};
const optionsOf = (id: string) =>
  [
    ...cardsOf(id)[0].querySelectorAll<HTMLElement>(
      "[data-ask-options] button",
    ),
  ].map((b) => b.textContent?.trim());

it("a draft whose app asks back keeps its card, which takes the answer to the question", async () => {
  const { at } = office([gmailDraft("q1")], "stack");
  await answer("q1", "Send\nFile the bill");
  await act(async () =>
    at.dispatch({ type: "ask_upserted", entry: asksOn("q1") }),
  );
  await last().asks();
  // The office has the member's words, so a second press does not repeat them.
  expect(look("q1")).toEqual({
    waits: 0,
    tryAgain: 0,
    alert: 0,
    locked: false,
    words: "",
  });
  expect(optionsOf("q1")).toEqual(["Allow once", "Don't allow"]);
  await answer("q1", "Allow once");
  expect(posts.map((p) => p.body.text)).toEqual([
    "Send\nFile the bill",
    "Allow once",
  ]);
  expect(posts[1].body.clientMessageId).not.toBe(posts[0].body.clientMessageId);
  await last().ok();
  expect([look("q1"), at.state.asks.length]).toEqual(["no card", 0]);
});

it("the Inbox keeps the card of a Gmail draft in its place while the answer goes, and takes any other one away", async () => {
  for (const app of ["gmail", "telegram"]) {
    posts = [];
    const first = gmailDraft("q1");
    first.messaging!.app = app;
    const { view, at } = office([first, ask("q2"), ask("q3")], "inbox");
    const order = () =>
      [...document.body.querySelectorAll<HTMLElement>("[data-ask]")].map(
        (el) => el.dataset.ask,
      );
    const before = order();
    expect(before).toHaveLength(3);
    await answer("q1", "Send");
    await advance(ASK_UNDO_MS);
    expect([app, posts.length]).toEqual([app, 1]);
    if (app === "telegram") {
      expect(order()).toEqual(before.filter((id) => id !== "q1"));
      await last().ok();
    } else {
      expect(order()).toEqual(before);
      // One answer at a time.
      const card = cardsOf("q1")[0];
      expect(fieldOf(card)?.disabled ?? true).toBe(true);
      expect(card.querySelector("[data-ask-undo]")).toBeNull();
      await act(async () =>
        at.dispatch({ type: "ask_upserted", entry: asksOn("q1") }),
      );
      await last().asks();
      expect([order(), optionsOf("q1")]).toEqual([
        before,
        ["Allow once", "Don't allow"],
      ]);
      expect(look("q1")).toMatchObject({ locked: false, words: "", alert: 0 });
    }
    view.unmount();
  }
});

it("a Gmail draft that Google refused keeps its card in the Inbox, with the reason and the words", async () => {
  office([gmailDraft("q1"), ask("q2")], "inbox");
  await answer("q1", "Send");
  await advance(ASK_UNDO_MS);
  await last().refuse(502, { code: "messaging_send_failed", message: "no" });
  expect(look("q1")).toMatchObject({ alert: 1, locked: false, words: "Send" });
});

// The ask is closed, and the way to the draft is left where it was.
it("an answer that is a draft in Gmail leaves its link until the member closes it, in the chat and in the Inbox", async () => {
  const url = "https://mail.google.com/mail/?authuser=me%40example.com#all/1";
  const inGmail = (id: string): AskEntry => ({
    ...gmailDraft(id),
    options: ["Put in Gmail", "Don't send"],
  });
  for (const shows of ["stack", "inbox"] as const)
    for (const link of [url, undefined]) {
      const row = [shows, link];
      const { view, at } = office([inGmail("q1"), ask("q2")], shows);
      await answer("q1", "Put in Gmail");
      // The office's word to every page that the ask is closed can come before
      // its answer to this one, or after it.
      if (shows === "stack")
        await act(async () => at.dispatch({ type: "ask_removed", id: "q1" }));
      await last().drafted(link);
      expect([...row, look("q1"), at.state.asks.length]).toEqual([
        ...row,
        "no card",
        1,
      ]);
      const results = () => [
        ...document.body.querySelectorAll<HTMLElement>(
          '[data-ask-result="q1"]',
        ),
      ];
      expect([...row, results().length]).toEqual([...row, 1]);
      const links = [
        ...results()[0].querySelectorAll<HTMLAnchorElement>(
          "a[data-gmail-draft-link]",
        ),
      ].map((a) => [a.getAttribute("href"), a.target, a.rel]);
      expect([...row, links]).toEqual([
        ...row,
        link ? [[url, "_blank", expect.stringContaining("noopener")]] : [],
      ]);
      expect(results()[0].textContent).toContain("Gmail");
      await act(
        async () =>
          void fireEvent.click(
            results()[0].querySelector("[data-ask-result-close]")!,
          ),
      );
      expect([...row, results().length]).toEqual([...row, 0]);
      view.unmount();
    }
});

it("an answer that puts nothing in Gmail leaves no card behind", async () => {
  const { at } = office([gmailDraft("q1")], "stack");
  await answer("q1", "Don't send");
  await last().ok();
  expect([look("q1"), at.state.askResults.size]).toEqual(["no card", 0]);
});
