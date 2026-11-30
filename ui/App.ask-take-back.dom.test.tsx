// The x on a queued ask answer (task de3b773c; Nil, 2026-11-30): it takes
// the answer back in one click, with no confirm, since nothing is lost. The
// server reopens the ask (server/test-support/ask-take-back.test.ts); this
// device fills the reopened ask's card with the answer the member gave, so
// they can change it and answer again. A chip whose x gives nothing back
// keeps its confirm. Through the real App and store: the queue chips sit in
// the agent's chat over its asks stack. An answer to the reopened ask is in
// ui/App.ask-reopen-inbox.dom.test.tsx.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent } = await import("@testing-library/react");
const { ApiError } = await import("./api.ts");
const { shimEmit } = await import("./ws.ts");
const {
  ask,
  boot,
  chatFromInbox,
  inboxButton,
  setAsks,
  setExtraApi,
  setUpInboxTests,
} = await import("./test-support/inbox-fixture.tsx");
type View = import("./test-support/inbox-fixture.tsx").View;
type AskEntry = import("../shared/types.ts").AskEntry;
type AskRef = import("../shared/types.ts").AskRef;
type QueuedMessage = import("../shared/types.ts").QueuedMessage;

setUpInboxTests();

const ASK_DISMISSED_TEXT = (await import("../shared/types.ts"))
  .ASK_DISMISSED_TEXT;
const ASK_POSTPONED_TEXT = (await import("../shared/types.ts"))
  .ASK_POSTPONED_TEXT;

// The DELETEs of queue items, and the answer to one: 204 unless a test sets
// its own.
function queueDeletes(answer: () => Promise<unknown> = async () => undefined) {
  const deletes: string[] = [];
  setExtraApi((method, path) => {
    if (method !== "DELETE" || !path.includes("/queue/")) return undefined;
    deletes.push(path);
    return answer();
  });
  return deletes;
}

// A member's queued answer to `entry`.
const chip = (
  id: string,
  entry: AskEntry,
  text: string,
  ref: Partial<AskRef> = {},
): QueuedMessage => ({
  id,
  sender: { kind: "user", username: "member" },
  text,
  queuedAt: 1,
  ask: { id: entry.id, prompt: entry.prompt, ...ref },
});

async function emit(msg: unknown) {
  await act(async () => shimEmit(msg as never));
  await act(async () => {});
}
const setQueue = (queue: QueuedMessage[]) =>
  emit({
    type: "agent_updated",
    agentId: "a1",
    changes: { state: "thinking", queue },
  });

// The one button of the chip that holds `text`: the chip's x.
function xOf(view: View, text: string): HTMLButtonElement {
  const buttons = [
    ...view.container.querySelectorAll<HTMLButtonElement>("button"),
  ].filter((b) => {
    const row = b.parentElement;
    return (
      !!row?.textContent?.includes(text) &&
      row.querySelectorAll("button").length === 1 &&
      row.textContent.length < 400
    );
  });
  expect(buttons.length).toBe(1);
  return buttons[0];
}
const stackCard = (view: View, id: string) =>
  view.container.querySelector<HTMLElement>(
    `[data-asks-stack] [data-ask="${id}"]`,
  );
const fieldOf = (view: View, id: string) =>
  stackCard(view, id)?.querySelector<HTMLTextAreaElement>(
    "[data-ask-reply-input]",
  )?.value ?? null;
const tagOf = (view: View, id: string) =>
  stackCard(view, id)
    ?.querySelector<HTMLElement>("[data-ask-tag-chip]")
    ?.getAttribute("data-ask-tag-chip") ?? null;
const automateOf = (view: View, id: string) =>
  stackCard(view, id)?.querySelector<HTMLTextAreaElement>(
    "[data-ask-automate-input]",
  )?.value ?? null;

// Boot into Scout's chat with `asks` open; the stack shows them.
async function chatWith(asks: AskEntry[]) {
  setAsks(asks);
  const view = await boot();
  await act(async () => fireEvent.click(inboxButton(view)!));
  await chatFromInbox(view, "a1");
  for (const a of asks) expect(stackCard(view, a.id)).not.toBeNull();
  return view;
}

it("the x on a queued reply takes it back in one click, and the reopened ask's card holds the reply, with no tag the member did not send", async () => {
  // The agent recommends putting it off; the member replied instead.
  const q1: AskEntry = { ...ask("q1", "a1"), recommendedTag: "postpone" };
  const deletes = queueDeletes();
  const view = await chatWith([q1]);
  // The enabling state: untouched, the card starts on the recommended tag.
  expect(tagOf(view, q1.id)).toBe("postpone");
  // Queued: the ask closed with it.
  await emit({ type: "ask_removed", id: q1.id });
  await setQueue([chip("m1", q1, "WORDS-REPLY")]);
  expect(stackCard(view, q1.id)).toBeNull();
  const x = xOf(view, "WORDS-REPLY");
  await act(async () => fireEvent.click(x));
  expect(deletes).toEqual(["/api/agents/a1/queue/m1"]);
  expect(x.hasAttribute("data-confirm-armed")).toBe(false);
  // The server's reopen arrives after the 204.
  await setQueue([]);
  await emit({ type: "ask_upserted", entry: q1 });
  expect([fieldOf(view, q1.id), tagOf(view, q1.id)]).toEqual([
    "WORDS-REPLY",
    null,
  ]);
});

it("each kind of answer comes back as it was given: a dismiss and a postpone as their tag with the note or an empty field, an answer with automate with its words, a rewrite as the rewrite tag", async () => {
  const [q1, q2, q3, q4, q5] = ["q1", "q2", "q3", "q4", "q5"].map((id) =>
    ask(id, "a1"),
  );
  const deletes = queueDeletes();
  const view = await chatWith([q1, q2, q3, q4, q5]);
  // A dismiss and a postpone closed their asks; the rule stage's answer and
  // a rewrite request keep theirs open.
  await emit({ type: "ask_removed", id: q1.id });
  await emit({ type: "ask_removed", id: q2.id });
  await emit({ type: "ask_removed", id: q5.id });
  await setQueue([
    chip("m1", q1, "WORDS-DISMISS", { dismissed: true }),
    chip("m2", q2, ASK_POSTPONED_TEXT, { postponed: true }),
    chip("m3", q3, "WORDS-AUTOMATE", { automate: "WORDS-RULE" }),
    chip("m4", q4, "WORDS-REWRITE", { simplify: true }),
    chip("m5", q5, ASK_DISMISSED_TEXT, { dismissed: true }),
  ]);
  // The bare postpone and the bare dismiss show the chat's words for them,
  // so their chips are found by the ask they answer.
  for (const text of [
    "WORDS-DISMISS",
    q2.prompt,
    "WORDS-AUTOMATE",
    "WORDS-REWRITE",
    q5.prompt,
  ])
    await act(async () => fireEvent.click(xOf(view, text)));
  expect([...deletes].sort()).toEqual(
    ["m1", "m2", "m3", "m4", "m5"].map((m) => `/api/agents/a1/queue/${m}`),
  );
  await setQueue([]);
  for (const a of [q1, q2, q3, q4, q5])
    await emit({ type: "ask_upserted", entry: a });
  const shown = (id: string) => ({
    id,
    field: fieldOf(view, id),
    tag: tagOf(view, id),
    automate: automateOf(view, id),
  });
  expect([q1, q2, q3, q4, q5].map((a) => shown(a.id))).toEqual([
    { id: "q1", field: "WORDS-DISMISS", tag: "dismiss", automate: null },
    { id: "q2", field: "", tag: "postpone", automate: null },
    { id: "q3", field: "WORDS-AUTOMATE", tag: null, automate: "WORDS-RULE" },
    { id: "q4", field: "WORDS-REWRITE", tag: "rewrite", automate: null },
    { id: "q5", field: "", tag: "dismiss", automate: null },
  ]);
});

it("a take-back the server refuses fills nothing; a plain message's x and a withdrawn rewrite's x still ask first", async () => {
  const q1 = ask("q1", "a1");
  const q2 = ask("q2", "a1");
  const deletes = queueDeletes(async () => {
    throw new ApiError(404, "not_queued", "No waiting message.");
  });
  const view = await chatWith([q1, q2]);
  await emit({ type: "ask_removed", id: q1.id });
  await setQueue([
    chip("m1", q1, "WORDS-LATE"),
    {
      id: "m2",
      sender: { kind: "user", username: "member" },
      text: "PLAIN-LINE",
      queuedAt: 2,
    },
    chip("m3", q2, "WORDS-UNDO", { simplifyUndone: true }),
  ]);
  await act(async () => fireEvent.click(xOf(view, "WORDS-LATE")));
  expect(deletes).toEqual(["/api/agents/a1/queue/m1"]);
  // Delivered meanwhile; the ask comes back for another reason. Its field
  // is as untouched as q2's, which nothing filled.
  await emit({ type: "ask_upserted", entry: q1 });
  expect(fieldOf(view, q2.id)).not.toBeNull();
  expect(fieldOf(view, q1.id)).toBe(fieldOf(view, q2.id));
  // A withdrawn rewrite's chip shows the chat's words for it: found by its
  // ask.
  for (const text of ["PLAIN-LINE", q2.prompt]) {
    await act(async () => fireEvent.click(xOf(view, text)));
    expect({
      text,
      armed: xOf(view, text).hasAttribute("data-confirm-armed"),
    }).toEqual({ text, armed: true });
  }
  expect(deletes).toEqual(["/api/agents/a1/queue/m1"]);
});
