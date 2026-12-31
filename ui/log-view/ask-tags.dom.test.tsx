// The ask card's tags (task 1466ea8b): Dismiss, Postpone and Rewrite under
// the agent's options. A tag is a chip at the start of the reply box; the
// send button takes its name and its button sends; at most one; an option
// takes it off. Suggestions sit above the box for Postpone and Rewrite. Each
// tag sends the box to its own route as typed. The agent can recommend one.
// The stack sends at once; the Inbox holds every answer but a rewrite.
// Task 9d79a544: a suggestion tap replaces the box's words (no append),
// with an Undo line when it erased the member's own words; "File as a task"
// is plain Postpone words; each tag button carries the option's mark.
// Task 9429915c: a tag tap keeps the box's words and puts the tag on top.
// Task 52ebeb9a: on a box the member never touched, it empties the default.
import { afterAll, afterEach, beforeEach, expect, it, jest } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, waitFor } = await import("@testing-library/react");
const { setApiShim } = await import("../api.ts");
const { setShim, connect } = await import("../ws.ts");
const { NOW, mount, seeded } =
  await import("../test-support/asks-stack-fixture.tsx");
const { ASK_UNDO_MS } = await import("../components/AsksView.tsx");
const inbox = await import("../test-support/asks-view.ts");
type AskEntry = import("../../shared/types.ts").AskEntry;
type View = ReturnType<typeof mount>;

// No socket: the store's provider would open one.
setShim(() => {});
afterAll(() => {
  connect(
    () => {},
    () => {},
  );
  setShim(null);
});

let posts: { path: string; text: unknown }[] = [];
beforeEach(() => {
  posts = [];
  setApiShim(async (method, path, body) => {
    if (method === "POST")
      posts.push({
        path,
        text: (body as { text?: unknown } | undefined)?.text,
      });
    return undefined;
  });
});
afterEach(() => jest.useRealTimers());
afterAll(() => setApiShim(null));

const AGENT = "t1";
const ask = (id: string, fields: Partial<AskEntry> = {}): AskEntry => ({
  id,
  agentId: AGENT,
  memberUserId: "u1",
  prompt: `Question ${id}?`,
  createdAt: NOW - 60_000,
  updatedAt: NOW - 60_000,
  ...fields,
});

// The stack of agent t1 with these asks, opened.
async function stack(...entries: AskEntry[]): Promise<View> {
  const view = mount(false, AGENT);
  await act(async () => {
    for (const entry of entries)
      seeded({ type: "ask_upserted", entry: entry as never });
  });
  await waitFor(() =>
    expect(view.container.querySelector("[data-asks-stack]")).not.toBe(null),
  );
  const collapsed = view.container.querySelector<HTMLElement>(
    "[data-asks-stack=collapsed] button",
  );
  if (collapsed) await act(async () => void fireEvent.click(collapsed));
  await waitFor(() =>
    expect(
      view.container.querySelectorAll(`[data-ask="${entries[0].id}"]`).length,
    ).toBe(1),
  );
  return view;
}

const card = (root: HTMLElement, id: string) =>
  root.querySelector<HTMLElement>(`[data-ask="${id}"]`)!;
const input = (root: HTMLElement, id: string) =>
  card(root, id).querySelector<HTMLTextAreaElement>("[data-ask-reply-input]")!;
const tagButton = (root: HTMLElement, id: string, tag: string) =>
  card(root, id).querySelector<HTMLButtonElement>(`[data-ask-tag="${tag}"]`)!;
// Scalars only: a failed toBe on two DOM nodes serialises both.
const tags = (root: HTMLElement, id: string) =>
  [...card(root, id).querySelectorAll<HTMLElement>("[data-ask-tag]")].map(
    (b) => b.dataset.askTag,
  );
const chip = (root: HTMLElement, id: string) =>
  card(root, id).querySelector<HTMLElement>("[data-ask-tag-chip]")?.dataset
    .askTagChip ?? null;
const sendButton = (root: HTMLElement, id: string) =>
  card(root, id).querySelector<HTMLButtonElement>("[data-ask-send]")!;
const sends = (root: HTMLElement, id: string) =>
  sendButton(root, id)?.dataset.askSend ?? null;
// The tag buttons marked as the one a tap sends.
const tagSends = (root: HTMLElement, id: string) =>
  [...card(root, id).querySelectorAll<HTMLElement>("[data-ask-tag-sends]")].map(
    (b) => b.dataset.askTag,
  );
const suggestions = (root: HTMLElement, id: string) =>
  [
    ...card(root, id).querySelectorAll<HTMLElement>("[data-ask-suggestion]"),
  ].map((b) => b.dataset.askSuggestion);
const suggestion = (root: HTMLElement, id: string, name: string) =>
  card(root, id).querySelector<HTMLButtonElement>(
    `[data-ask-suggestion="${name}"]`,
  )!;
const click = (el: HTMLElement) => act(async () => void fireEvent.click(el));
const type = (root: HTMLElement, id: string, value: string) =>
  act(async () => {
    fireEvent.change(input(root, id), { target: { value } });
  });
const precedes = (a: Node, b: Node) =>
  (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
// What a suggestion puts in the box: its words, and a space after a label
// that ends with a colon (it asks for words after it).
const wordsOf = (root: HTMLElement, id: string, name: string) => {
  const words = suggestion(root, id, name).textContent!.trim();
  return words.endsWith(":") ? `${words} ` : words;
};
// The "text replaced" line under the box, and its Undo.
const replacedLines = (root: HTMLElement, id: string) =>
  card(root, id).querySelectorAll("[data-ask-replaced]").length;
const replacedUndo = (root: HTMLElement, id: string) =>
  card(root, id).querySelector<HTMLButtonElement>(
    "[data-ask-replaced] [data-ask-replaced-undo]",
  )!;
// The box, its chip and the line, as scalars.
const state = (root: HTMLElement, id: string) => ({
  value: input(root, id).value,
  chip: chip(root, id),
  line: replacedLines(root, id),
});

it("draws Dismiss, Postpone and Rewrite in a row after the agent's options, and no Dismiss, file or Simplify buttons under the box; Reply is off while the box is empty", async () => {
  const view = await stack(ask("tttt1001", { options: ["Yes", "No"] }));
  const root = view.container;
  expect(tags(root, "tttt1001")).toEqual(["dismiss", "postpone", "rewrite"]);
  const options = card(root, "tttt1001").querySelector("[data-ask-options]")!;
  // Their own row, after the options and before the box.
  expect(options.contains(tagButton(root, "tttt1001", "dismiss"))).toBe(false);
  expect(precedes(options, tagButton(root, "tttt1001", "dismiss"))).toBe(true);
  expect(
    precedes(tagButton(root, "tttt1001", "rewrite"), input(root, "tttt1001")),
  ).toBe(true);
  expect(
    card(root, "tttt1001").querySelectorAll(
      "[data-ask-dismiss], [data-ask-file-task], [data-ask-simplify]",
    ).length,
  ).toBe(0);
  expect([chip(root, "tttt1001"), sends(root, "tttt1001")]).toEqual([
    null,
    "reply",
  ]);
  expect(input(root, "tttt1001").value).toBe("");
  expect(sendButton(root, "tttt1001").disabled).toBe(true);
  expect(tagSends(root, "tttt1001")).toEqual([]);
});

it("puts a tag on the box as a chip that names the send button and makes its button the one that sends; one tag at a time; an option takes it off", async () => {
  const view = await stack(
    ask("tttt1002"),
    ask("tttt1003", { options: ["Yes", "No"] }),
  );
  const root = view.container;
  await click(tagButton(root, "tttt1002", "dismiss"));
  expect(posts).toEqual([]);
  expect([
    chip(root, "tttt1002"),
    sends(root, "tttt1002"),
    tagSends(root, "tttt1002"),
  ]).toEqual(["dismiss", "dismiss", ["dismiss"]]);
  // A tagged send with an empty box is on.
  await type(root, "tttt1002", "");
  expect(sendButton(root, "tttt1002").disabled).toBe(false);

  // Another tag takes its place.
  await click(tagButton(root, "tttt1002", "postpone"));
  expect([
    chip(root, "tttt1002"),
    sends(root, "tttt1002"),
    tagSends(root, "tttt1002"),
  ]).toEqual(["postpone", "postpone", ["postpone"]]);
  expect(
    card(root, "tttt1002").querySelectorAll("[data-ask-tag-chip]").length,
  ).toBe(1);
  // The chip sits at the start of the box.
  expect(
    precedes(
      card(root, "tttt1002").querySelector("[data-ask-tag-chip]")!,
      input(root, "tttt1002"),
    ),
  ).toBe(true);

  // An option takes the tag off: the box holds the option, and Reply sends.
  await click(tagButton(root, "tttt1003", "rewrite"));
  expect(chip(root, "tttt1003")).toBe("rewrite");
  await click(
    card(root, "tttt1003").querySelectorAll<HTMLElement>(
      "[data-ask-option]",
    )[0],
  );
  expect(posts).toEqual([]);
  expect([
    chip(root, "tttt1003"),
    sends(root, "tttt1003"),
    tagSends(root, "tttt1003"),
    input(root, "tttt1003").value,
  ]).toEqual([null, "reply", [], "Yes"]);
});

it("takes the tag off with its × or with Backspace at the box start; Backspace over selected words or past the start keeps it", async () => {
  const view = await stack(ask("tttt1004"));
  const root = view.container;
  const id = "tttt1004";
  await click(tagButton(root, id, "rewrite"));
  await click(
    card(root, id).querySelector<HTMLElement>("[data-ask-tag-chip-remove]")!,
  );
  expect([chip(root, id), sends(root, id)]).toEqual([null, "reply"]);

  await click(tagButton(root, id, "dismiss"));
  await type(root, id, "abc");
  const el = input(root, id);
  const backspace = (from: number, to: number) =>
    act(async () => {
      el.focus();
      el.setSelectionRange(from, to);
      fireEvent.keyDown(el, { key: "Backspace" });
    });
  // Words selected from the start: Backspace deletes them, not the tag.
  await backspace(0, 3);
  expect(chip(root, id)).toBe("dismiss");
  // The caret past the start.
  await backspace(1, 1);
  expect(chip(root, id)).toBe("dismiss");
  // At the start: the tag goes, the words stay.
  await backspace(0, 0);
  expect([chip(root, id), sends(root, id), el.value]).toEqual([
    null,
    "reply",
    "abc",
  ]);
  expect(posts).toEqual([]);
});

it("sends each tag to its route with the box as typed, and with no words when the box is blank", async () => {
  const cases: [string, string[], string][] = [
    ["dismiss", [], "dismiss"],
    ["postpone", [], "postpone"],
    ["rewrite", [], "rewrite"],
  ];
  let n = 0;
  for (const [tag, picks, route] of cases)
    for (const words of ["Not this quarter", ""]) {
      const id = `tttt20${String(n++).padStart(2, "0")}`;
      posts = [];
      const view = await stack(ask(id));
      const root = view.container;
      await click(tagButton(root, id, tag));
      for (const pick of picks) await click(suggestion(root, id, pick));
      await type(root, id, words);
      await click(sendButton(root, id));
      expect({ tag, picks, words, posts }).toEqual({
        tag,
        picks,
        words,
        posts: [
          {
            path: `/api/asks/${id}/${route}`,
            text: words === "" ? undefined : words,
          },
        ],
      });
      view.unmount();
    }
});

it("sends a note that matches the old default: no 'changed from the prefill' rule is left", async () => {
  const view = await stack(ask("tttt1005"));
  const root = view.container;
  const id = "tttt1005";
  const defaultText = input(root, id).value;
  expect(defaultText).not.toBe("");
  await click(tagButton(root, id, "dismiss"));
  await type(root, id, defaultText);
  await click(sendButton(root, id));
  expect(posts).toEqual([
    { path: `/api/asks/${id}/dismiss`, text: defaultText },
  ]);
});

it("sends the tagged answer from the tag's own button and from Enter", async () => {
  const view = await stack(ask("tttt1006"), ask("tttt1007"));
  const root = view.container;
  // A second tap on the tag that sends.
  await click(tagButton(root, "tttt1006", "postpone"));
  await type(root, "tttt1006", "Circle back at: Friday");
  expect(posts).toEqual([]);
  await click(tagButton(root, "tttt1006", "postpone"));
  expect(posts).toEqual([
    { path: "/api/asks/tttt1006/postpone", text: "Circle back at: Friday" },
  ]);
  posts = [];
  await click(tagButton(root, "tttt1007", "rewrite"));
  await type(root, "tttt1007", "More context");
  await act(async () => {
    fireEvent.keyDown(input(root, "tttt1007"), { key: "Enter" });
  });
  expect(posts).toEqual([
    { path: "/api/asks/tttt1007/rewrite", text: "More context" },
  ]);
});

it("shows suggestions above the box only for Postpone and Rewrite; a suggestion's words replace the box's words and keep the tag", async () => {
  const view = await stack(ask("tttt1008"));
  const root = view.container;
  const id = "tttt1008";
  const hints = () =>
    card(root, id).querySelectorAll("[data-ask-rewrite-hint]").length;
  expect([suggestions(root, id), hints()]).toEqual([[], 0]);
  await click(tagButton(root, id, "dismiss"));
  expect([suggestions(root, id), hints()]).toEqual([[], 0]);

  await click(tagButton(root, id, "postpone"));
  expect([suggestions(root, id), hints()]).toEqual([
    ["file", "circle-back"],
    0,
  ]);
  for (const name of ["file", "circle-back"])
    expect(precedes(suggestion(root, id, name), input(root, id))).toBe(true);
  // File as a task is words like the others: the tag stays Postpone.
  await click(suggestion(root, id, "file"));
  expect([chip(root, id), sends(root, id), input(root, id).value]).toEqual([
    "postpone",
    "postpone",
    wordsOf(root, id, "file"),
  ]);
  // The next suggestion replaces those words; it does not follow them.
  await click(suggestion(root, id, "circle-back"));
  expect([chip(root, id), input(root, id).value]).toEqual([
    "postpone",
    wordsOf(root, id, "circle-back"),
  ]);

  await type(root, id, "");
  await click(tagButton(root, id, "rewrite"));
  expect([suggestions(root, id), hints()]).toEqual([
    ["simplify", "context", "visuals", "answer"],
    1,
  ]);
  for (const name of ["simplify", "context", "visuals", "answer"])
    expect(precedes(suggestion(root, id, name), input(root, id))).toBe(true);
  await click(suggestion(root, id, "context"));
  expect(input(root, id).value).toBe(wordsOf(root, id, "context"));
  // Over typed words: the box holds only the suggestion's words.
  await type(root, id, "Please");
  await click(suggestion(root, id, "visuals"));
  expect([chip(root, id), input(root, id).value]).toEqual([
    "rewrite",
    wordsOf(root, id, "visuals"),
  ]);
  expect(posts).toEqual([]);
});

it("starts an untouched card with the agent's recommended tag and its words, starred; Enter sends it; a tag this UI does not know is ignored", async () => {
  const view = await stack(
    ask("tttt1009", {
      recommendedTag: "postpone",
      recommendedText: "Circle back at: Monday",
    }),
    ask("tttt1010", { recommendedTag: "automate", recommendedText: "x" }),
  );
  const root = view.container;
  const marked = (id: string) =>
    [
      ...card(root, id).querySelectorAll<HTMLElement>(
        "[data-ask-tag-recommended]",
      ),
    ].map((b) => b.dataset.askTag);
  expect([
    chip(root, "tttt1009"),
    sends(root, "tttt1009"),
    input(root, "tttt1009").value,
    marked("tttt1009"),
  ]).toEqual(["postpone", "postpone", "Circle back at: Monday", ["postpone"]]);
  expect([
    tags(root, "tttt1010"),
    chip(root, "tttt1010"),
    sends(root, "tttt1010"),
    marked("tttt1010"),
  ]).toEqual([["dismiss", "postpone", "rewrite"], null, "reply", []]);

  await act(async () => {
    fireEvent.keyDown(input(root, "tttt1009"), { key: "Enter" });
  });
  expect(posts).toEqual([
    { path: "/api/asks/tttt1009/postpone", text: "Circle back at: Monday" },
  ]);
});

it("keeps the recommended tag off once the member took it off", async () => {
  const view = await stack(
    ask("tttt1011", { recommendedTag: "dismiss", recommendedText: "Done" }),
  );
  const root = view.container;
  await click(
    card(root, "tttt1011").querySelector<HTMLElement>(
      "[data-ask-tag-chip-remove]",
    )!,
  );
  expect([chip(root, "tttt1011"), sends(root, "tttt1011")]).toEqual([
    null,
    "reply",
  ]);
  // A later push of the ask (an edit of another field) does not bring it back.
  await act(async () => {
    seeded({
      type: "ask_upserted",
      entry: ask("tttt1011", {
        recommendedTag: "dismiss",
        recommendedText: "Done",
        priority: "P1",
      }) as never,
    });
  });
  expect(chip(root, "tttt1011")).toBe(null);
});

// Task 39d79a4e: an edit of the ask moves the star. The button that lost it
// is re-rendered, not mounted again, and must get the padding of a button
// that never had it (a removed paddingLeft next to an unchanged padding
// clears the left padding).
it("gives the option and the tag that lose the star after an edit the padding of one that never had it", async () => {
  const options = ["design", "hold", "obsolete"];
  const view = await stack(ask("tttt1012", { options, recommended: "hold" }));
  const root = view.container;
  const option = (name: string) =>
    [
      ...card(root, "tttt1012").querySelectorAll<HTMLElement>(
        "[data-ask-option]",
      ),
    ].find((b) => b.textContent!.includes(name))!;
  // Scalars only: the four sides as the inline style sets them.
  const pad = (el: HTMLElement) =>
    [
      el.style.paddingTop,
      el.style.paddingRight,
      el.style.paddingBottom,
      el.style.paddingLeft,
    ].join(" ");
  const starred = (attr: string) =>
    [...card(root, "tttt1012").querySelectorAll<HTMLElement>(`[${attr}]`)].map(
      (b) => b.dataset.askTag ?? b.textContent!.trim(),
    );
  const edit = (fields: Partial<AskEntry>) =>
    act(async () => {
      seeded({
        type: "ask_upserted",
        entry: ask("tttt1012", { options, ...fields }) as never,
      });
    });

  // Before: the starred option is tight on the left, the others are not.
  const plain = pad(option("design"));
  expect(pad(option("hold"))).not.toBe(plain);
  option("hold").dataset.probe = "same-node";
  tagButton(root, "tttt1012", "dismiss").dataset.probe = "same-node";

  await edit({ recommended: "obsolete" });
  expect(starred("data-ask-option-recommended")).toEqual([
    expect.stringContaining("obsolete"),
  ]);
  // The same button, re-rendered: a fresh mount draws it right anyway.
  expect(option("hold").dataset.probe).toBe("same-node");
  expect({
    hold: pad(option("hold")),
    design: pad(option("design")),
    obsoleteTight: pad(option("obsolete")) !== plain,
  }).toEqual({ hold: plain, design: plain, obsoleteTight: true });

  // The same for the tags: the agent moves its recommended tag.
  await edit({ recommended: "obsolete", recommendedTag: "dismiss" });
  const tagPlain = pad(tagButton(root, "tttt1012", "rewrite"));
  expect(pad(tagButton(root, "tttt1012", "dismiss"))).not.toBe(tagPlain);
  await edit({ recommended: "obsolete", recommendedTag: "postpone" });
  expect(starred("data-ask-tag-recommended")).toEqual(["postpone"]);
  expect(tagButton(root, "tttt1012", "dismiss").dataset.probe).toBe(
    "same-node",
  );
  expect({
    dismiss: pad(tagButton(root, "tttt1012", "dismiss")),
    rewrite: pad(tagButton(root, "tttt1012", "rewrite")),
    postponeTight: pad(tagButton(root, "tttt1012", "postpone")) !== tagPlain,
  }).toEqual({ dismiss: tagPlain, rewrite: tagPlain, postponeTight: true });
});

// The Inbox: a postpone waits out the Undo time like the other answers, a
// rewrite goes at once and the ask stays.
it("on the Inbox, holds a postpone on a postpone line and sends a rewrite at once", async () => {
  jest.useFakeTimers();
  const { view } = inbox.mount([
    inbox.ask("held", "a1", 5),
    inbox.ask("rw", "a1", 4),
  ]);
  const root = view.container;
  await click(tagButton(root, "held", "postpone"));
  await type(root, "held", "Circle back at: 9am");
  await click(sendButton(root, "held"));
  const line = root.querySelector<HTMLElement>(
    '[data-ask="held"][data-ask-pending], [data-ask="held"] [data-ask-pending]',
  );
  expect(line?.dataset.askPending).toBe("postpone");
  expect(posts).toEqual([]);

  await click(tagButton(root, "rw", "rewrite"));
  await type(root, "rw", "More context");
  await click(sendButton(root, "rw"));
  expect(posts).toEqual([
    { path: "/api/asks/rw/rewrite", text: "More context" },
  ]);
  // Sent: the tag and the words are reset, and the ask is still there.
  expect([chip(root, "rw"), card(root, "rw") !== null]).toEqual([null, true]);

  await act(async () => {
    jest.advanceTimersByTime(ASK_UNDO_MS);
  });
  await act(async () => {});
  expect(posts).toEqual([
    { path: "/api/asks/rw/rewrite", text: "More context" },
    { path: "/api/asks/held/postpone", text: "Circle back at: 9am" },
  ]);
});

it("on the Inbox, an ask with no agent has only its Dismiss button", async () => {
  const { view } = inbox.mount([
    { ...inbox.ask("noagent", "", 5), agentId: "" },
  ]);
  const root = view.container;
  expect([
    tags(root, "noagent"),
    card(root, "noagent").querySelectorAll("[data-ask-dismiss]").length,
  ]).toEqual([[], 1]);
});

// Task 0962b9d2: a reply draft to a messaging contact takes the three tags.
// The server closes the draft on a rewrite (the agent drafts again as a new
// ask), so the card goes.
it("on the Inbox, a reply draft to a messaging contact has the three tags, and its card goes once a rewrite is sent", async () => {
  const draft = (id: string, ageMin: number) =>
    ({
      ...inbox.ask(id, "a1", ageMin),
      options: ["Send", "Don't send"],
      messaging: { app: "whatsapp", routeId: "r1", text: "On my way" },
    }) as AskEntry;
  const { view } = inbox.mount([
    draft("draft", 5),
    inbox.ask("plain", "a1", 4),
  ]);
  const root = view.container;
  expect(tags(root, "draft")).toEqual(["dismiss", "postpone", "rewrite"]);
  // With Rewrite on, a plain ask's hint says it keeps the ask open; a draft
  // closes, so it has none.
  await click(tagButton(root, "draft", "rewrite"));
  await click(tagButton(root, "plain", "rewrite"));
  expect(
    card(root, "draft").querySelectorAll("[data-ask-rewrite-hint]").length,
  ).toBe(0);
  expect(
    card(root, "plain").querySelectorAll("[data-ask-rewrite-hint]").length,
  ).toBe(1);

  await type(root, "draft", "Warmer, please");
  await click(sendButton(root, "draft"));
  expect(posts).toEqual([
    { path: "/api/asks/draft/rewrite", text: "Warmer, please" },
  ]);
  await waitFor(() =>
    expect(root.querySelectorAll('[data-ask="draft"]').length).toBe(0),
  );
  // No push removed it: a plain ask on the same page is still there.
  expect(root.querySelectorAll('[data-ask="plain"]').length).toBe(1);
});

// Task d5b90352 (Nil, 2026-12-02): a tag's suggestions depend on the tag
// only. Every kind of ask that takes the tag shows the plain ask's list for
// it (task 77a09890 brought back the ones a messaging draft had lost).
it("on the Inbox, every kind of ask shows each tag's suggestions as a plain ask does", async () => {
  const kinds: AskEntry[] = [
    {
      ...inbox.ask("whatsapp", "a1", 9),
      options: ["Send", "Don't send"],
      messaging: { app: "whatsapp", routeId: "r1", text: "On my way" },
    },
    {
      ...inbox.ask("discord", "a1", 8),
      messaging: {
        app: "discord",
        routeId: "r2",
        text: "On my way",
        channelId: "c1",
        replyTo: "m1",
      },
    },
    {
      ...inbox.ask("options", "a1", 7),
      options: ["Yes", "No"],
      recommended: "Yes",
    },
    {
      ...inbox.ask("postponed", "a1", 6),
      recommendedTag: "postpone",
      recommendedText: "Later",
    },
    {
      ...inbox.ask("rewritten", "a1", 5),
      recommendedTag: "rewrite",
      recommendedText: "Simpler",
    },
    {
      ...inbox.ask("app", "a1", 4),
      app: { name: "triage-bot", createdAt: NOW },
    },
  ];
  const { view } = inbox.mount([...kinds, inbox.ask("plain", "a1", 1)]);
  const root = view.container;
  // A tag tap on a tag that already sends would send: tap only to put it on.
  const putOn = async (id: string, tag: string) => {
    if (chip(root, id) !== tag) await click(tagButton(root, id, tag));
    expect(chip(root, id)).toBe(tag);
  };
  const seen: Record<string, Record<string, (string | undefined)[]>> = {};
  const want: typeof seen = {};
  for (const tag of ["postpone", "rewrite"]) {
    await putOn("plain", tag);
    const plain = suggestions(root, "plain");
    // More than one, so the match is not between two cut lists.
    expect(plain.length).toBeGreaterThan(1);
    for (const { id } of kinds) {
      await putOn(id, tag);
      (seen[id] ??= {})[tag] = suggestions(root, id);
      (want[id] ??= {})[tag] = plain;
    }
  }
  expect(seen).toEqual(want);
  expect(posts).toEqual([]);
});

// Task 9d79a544: a suggestion tap that erases the member's own words shows a
// line with Undo, which brings back the words and the tag from before the
// tap. Task 9429915c: a tag tap erases nothing of the member's and shows
// no line.
const focusedField = () => {
  const el = document.activeElement as HTMLElement | null;
  return el?.hasAttribute("data-ask-reply-input")
    ? el.closest<HTMLElement>("[data-ask]")!.dataset.ask!
    : null;
};

it("a tag tap keeps the member's own words in the box and puts the tag on top, with no Undo line, and focuses the box: typed words, the default typed again, a tapped option; a tap on another tag keeps them too", async () => {
  const view = await stack(
    ask("tttt3001"),
    ask("tttt3018"),
    ask("tttt3013", { options: ["Yes", "No"] }),
  );
  const root = view.container;
  await type(root, "tttt3001", "My own words");
  // The member typed the untouched default again: the box is theirs. (A
  // change to the same value fires no change event: clear it first.)
  const typedDefault = input(root, "tttt3018").value;
  await type(root, "tttt3018", "");
  await type(root, "tttt3018", typedDefault);
  await click(
    card(root, "tttt3013").querySelectorAll<HTMLElement>(
      "[data-ask-option]",
    )[1],
  );
  for (const id of ["tttt3001", "tttt3018", "tttt3013"]) {
    const shown = input(root, id).value;
    expect([id, shown === ""]).toEqual([id, false]);
    for (const name of ["dismiss", "postpone"]) {
      await act(async () => (document.activeElement as HTMLElement)?.blur());
      expect([id, name, focusedField()]).toEqual([id, name, null]);
      await click(tagButton(root, id, name));
      expect([id, name, state(root, id), focusedField()]).toEqual([
        id,
        name,
        { value: shown, chip: name, line: 0 },
        id,
      ]);
    }
  }
  expect(posts).toEqual([]);
});

// Task 52ebeb9a (Nil, 2026-12-20): the exception to 9429915c. A box the
// member never touched holds only the agent's default; a tag tap empties it,
// or shows the agent's words when the tag is the agent's own.
it("a tag tap empties an untouched box: the 'done' default, the agent's recommended option, the agent's words under another tag; a tap back on the agent's tag shows its words again; × keeps the box empty", async () => {
  const view = await stack(
    ask("tttt3101"),
    ask("tttt3102", { options: ["Yes", "No"], recommended: "No" }),
    ask("tttt3103", {
      recommendedTag: "postpone",
      recommendedText: "Circle back at: Monday",
    }),
  );
  const root = view.container;
  // The recommended-tag card starts with Postpone, whose tap would send.
  const taps: Record<string, [string, string]> = {
    tttt3101: ["dismiss", "rewrite"],
    tttt3102: ["postpone", "dismiss"],
    tttt3103: ["dismiss", "rewrite"],
  };
  for (const [id, [first, second]] of Object.entries(taps)) {
    expect([id, input(root, id).value === ""]).toEqual([id, false]);
    for (const name of [first, second]) {
      await act(async () => (document.activeElement as HTMLElement)?.blur());
      expect([id, name, focusedField()]).toEqual([id, name, null]);
      await click(tagButton(root, id, name));
      expect([id, name, state(root, id), focusedField()]).toEqual([
        id,
        name,
        { value: "", chip: name, line: 0 },
        id,
      ]);
    }
  }
  await click(tagButton(root, "tttt3103", "postpone"));
  expect(state(root, "tttt3103")).toEqual({
    value: "Circle back at: Monday",
    chip: "postpone",
    line: 0,
  });
  // The tap erased the default; taking the tag off does not bring it back.
  await click(
    card(root, "tttt3101").querySelector<HTMLElement>(
      "[data-ask-tag-chip-remove]",
    )!,
  );
  expect(state(root, "tttt3101")).toEqual({ value: "", chip: null, line: 0 });
  expect(posts).toEqual([]);
});

it("sends each tag with no words after a tag tap on an untouched box, and the agent's words with the agent's tag tapped back", async () => {
  let n = 0;
  for (const fields of [
    {},
    { options: ["Yes", "No"], recommended: "No" },
    { recommendedTag: "dismiss" as const, recommendedText: "Not needed" },
  ])
    for (const tag of ["dismiss", "postpone", "rewrite"]) {
      // The recommended-tag card starts with Dismiss: move off it first.
      if (fields.recommendedTag === tag) continue;
      const id = `tttt32${String(n++).padStart(2, "0")}`;
      posts = [];
      const view = await stack(ask(id, fields));
      const root = view.container;
      await click(tagButton(root, id, tag));
      await click(tagButton(root, id, tag));
      expect({ fields, tag, posts }).toEqual({
        fields,
        tag,
        posts: [{ path: `/api/asks/${id}/${tag}`, text: undefined }],
      });
      view.unmount();
    }
  posts = [];
  const view = await stack(
    ask("tttt3299", {
      recommendedTag: "dismiss",
      recommendedText: "Not needed",
    }),
  );
  const root = view.container;
  await click(tagButton(root, "tttt3299", "postpone"));
  await click(tagButton(root, "tttt3299", "dismiss"));
  await click(tagButton(root, "tttt3299", "dismiss"));
  expect(posts).toEqual([
    { path: "/api/asks/tttt3299/dismiss", text: "Not needed" },
  ]);
});

it("a suggestion tap over typed words shows the Undo line, and Undo brings back the typed words with the tag", async () => {
  const view = await stack(
    ask("tttt3003", { options: ["Yes", "No"] }),
    ask("tttt3004"),
  );
  const root = view.container;
  // Words typed after the tag.
  const id = "tttt3003";
  await click(tagButton(root, id, "rewrite"));
  await type(root, id, "Please");
  await click(suggestion(root, id, "context"));
  expect(state(root, id)).toEqual({
    value: wordsOf(root, id, "context"),
    chip: "rewrite",
    line: 1,
  });
  await click(replacedUndo(root, id));
  expect(state(root, id)).toEqual({
    value: "Please",
    chip: "rewrite",
    line: 0,
  });

  // An option after the suggestion keeps the line (task 52f6fb79): Undo
  // brings back the words and the tag from before the suggestion.
  await click(suggestion(root, id, "context"));
  await click(card(root, id).querySelector<HTMLElement>("[data-ask-option]")!);
  expect(state(root, id)).toEqual({ value: "Yes", chip: null, line: 1 });
  await click(replacedUndo(root, id));
  expect(state(root, id)).toEqual({
    value: "Please",
    chip: "rewrite",
    line: 0,
  });

  // Words typed before the tag; a second suggestion tap keeps the line, and
  // Undo brings back the words from before the first.
  const other = "tttt3004";
  await type(root, other, "My long note");
  await click(tagButton(root, other, "postpone"));
  expect(state(root, other)).toEqual({
    value: "My long note",
    chip: "postpone",
    line: 0,
  });
  await click(suggestion(root, other, "circle-back"));
  await click(suggestion(root, other, "file"));
  expect(state(root, other)).toEqual({
    value: wordsOf(root, other, "file"),
    chip: "postpone",
    line: 1,
  });
  await click(replacedUndo(root, other));
  expect(state(root, other)).toEqual({
    value: "My long note",
    chip: "postpone",
    line: 0,
  });
  expect(posts).toEqual([]);
});

it("shows no Undo line when a suggestion tap after a tag tap erases only the untouched default, the agent's option, the agent's words or a blank box", async () => {
  const view = await stack(
    ask("tttt3005"),
    ask("tttt3006", {
      recommendedTag: "postpone",
      recommendedText: "Circle back at: Monday",
    }),
    ask("tttt3007", {
      recommendedTag: "dismiss",
      recommendedText: "Not needed any more",
    }),
    ask("tttt3016", { options: ["Yes", "No"], recommended: "No" }),
    ask("tttt3017"),
  );
  const root = view.container;
  // The agent's words with its own tag: no tag tap.
  await click(suggestion(root, "tttt3006", "file"));
  expect(state(root, "tttt3006")).toEqual({
    value: wordsOf(root, "tttt3006", "file"),
    chip: "postpone",
    line: 0,
  });
  // The untouched default, the agent's words for another tag, the agent's
  // option: each emptied by the tag tap, then the suggestion fills the box.
  for (const id of ["tttt3005", "tttt3007", "tttt3016"]) {
    expect([id, input(root, id).value === ""]).toEqual([id, false]);
    await click(tagButton(root, id, "postpone"));
    await click(suggestion(root, id, "file"));
    expect([id, state(root, id)]).toEqual([
      id,
      { value: wordsOf(root, id, "file"), chip: "postpone", line: 0 },
    ]);
  }
  // A blank box with a tag.
  await click(tagButton(root, "tttt3017", "postpone"));
  await type(root, "tttt3017", "");
  await click(suggestion(root, "tttt3017", "file"));
  expect(state(root, "tttt3017")).toEqual({
    value: wordsOf(root, "tttt3017", "file"),
    chip: "postpone",
    line: 0,
  });
  expect(posts).toEqual([]);
});

it("takes the Undo line away when the box changes another way: typing, the tag's ×, or a tag tap, which does not bring it back on a tap back to the first tag", async () => {
  const view = await stack(ask("tttt3008"), ask("tttt3010"), ask("tttt3018"));
  const root = view.container;
  const replace = async (id: string) => {
    await click(tagButton(root, id, "rewrite"));
    await type(root, id, "Words of mine");
    await click(suggestion(root, id, "context"));
    expect([id, replacedLines(root, id)]).toEqual([id, 1]);
  };
  await replace("tttt3008");
  await type(root, "tttt3008", "x");
  expect(state(root, "tttt3008")).toEqual({
    value: "x",
    chip: "rewrite",
    line: 0,
  });
  // Typed back to what the tap left: the line stays gone.
  await type(root, "tttt3008", wordsOf(root, "tttt3008", "context"));
  expect(replacedLines(root, "tttt3008")).toBe(0);

  await replace("tttt3010");
  const left = input(root, "tttt3010").value;
  await click(
    card(root, "tttt3010").querySelector<HTMLElement>(
      "[data-ask-tag-chip-remove]",
    )!,
  );
  expect(state(root, "tttt3010")).toEqual({ value: left, chip: null, line: 0 });

  await replace("tttt3018");
  const words = input(root, "tttt3018").value;
  await click(tagButton(root, "tttt3018", "postpone"));
  expect(state(root, "tttt3018")).toEqual({
    value: words,
    chip: "postpone",
    line: 0,
  });
  await click(tagButton(root, "tttt3018", "rewrite"));
  expect(state(root, "tttt3018")).toEqual({
    value: words,
    chip: "rewrite",
    line: 0,
  });
  expect(posts).toEqual([]);
});

it("files as a task with Postpone and the suggestion's words: the agent gets a postpone with them, never a file-task", async () => {
  const view = await stack(ask("tttt3011"));
  const root = view.container;
  const id = "tttt3011";
  await click(tagButton(root, id, "postpone"));
  await click(suggestion(root, id, "file"));
  const words = wordsOf(root, id, "file");
  expect(words).not.toBe("");
  expect([chip(root, id), sends(root, id), input(root, id).value]).toEqual([
    "postpone",
    "postpone",
    words,
  ]);
  await click(sendButton(root, id));
  expect(posts).toEqual([{ path: `/api/asks/${id}/postpone`, text: words }]);
});

it("draws each tag button with the agent options' mark: the pencil when it does not send, the arrow when it does, always shown", async () => {
  const view = await stack(ask("tttt3012", { options: ["Yes", "No"] }));
  const root = view.container;
  const id = "tttt3012";
  const options = () => [
    ...card(root, id).querySelectorAll<HTMLElement>("[data-ask-option]"),
  ];
  // The drawn mark of a button: its svg, with no hidden box around it.
  const mark = (b: HTMLElement) => {
    const svg = b.querySelector("svg");
    if (!svg) return "none";
    for (let el: Element | null = svg; el && el !== b; el = el.parentElement)
      if ((el as HTMLElement).style?.visibility === "hidden") return "hidden";
    return svg.outerHTML;
  };
  const pencil = mark(options()[0]);
  // Option Yes in the box: its button sends.
  await click(options()[0]);
  const arrow = mark(options()[0]);
  expect(pencil).not.toBe(arrow);
  expect([pencil.startsWith("<svg"), arrow.startsWith("<svg")]).toEqual([
    true,
    true,
  ]);
  await click(tagButton(root, id, "dismiss"));
  const marks = () =>
    ["dismiss", "postpone", "rewrite"].map((tag) => {
      const m = mark(tagButton(root, id, tag));
      return m === pencil ? "pencil" : m === arrow ? "arrow" : m;
    });
  expect(marks()).toEqual(["arrow", "pencil", "pencil"]);
  await click(
    card(root, id).querySelector<HTMLElement>("[data-ask-tag-chip-remove]")!,
  );
  expect(marks()).toEqual(["pencil", "pencil", "pencil"]);
});
