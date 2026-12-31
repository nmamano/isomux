// Ctrl+Z and redo in an ask card's reply field after a tap that replaced its
// words (task 52f6fb79): the words, the tag and the Undo line go back
// together, a field the member never touched is untouched again, and an option
// that erases the member's own words shows the Undo line, as a suggestion
// does. The browser's undo history is a stand-in here (edit-history.ts); the
// real one is ask-field-undo.live.test.ts. Dictation: ask-voice.dom.test.tsx.
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
} from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, waitFor } = await import("@testing-library/react");
const { setApiShim } = await import("../api.ts");
const { setShim, connect } = await import("../ws.ts");
const { NOW, mount, seeded } =
  await import("../test-support/asks-stack-fixture.tsx");
const { installEditHistory } = await import("../test-support/edit-history.ts");
const { primaryPointer } = await import("../test-support/pointer.ts");
type AskEntry = import("../../shared/types.ts").AskEntry;

// No socket: the store's provider would open one.
beforeAll(() => setShim(() => {}));
afterAll(() => {
  connect(
    () => {},
    () => {},
  );
  setShim(null);
  setApiShim(null);
});

let posts: { path: string; text: unknown }[] = [];
let keys: ReturnType<typeof installEditHistory>;
beforeEach(() => {
  posts = [];
  setApiShim(async (method, path, body) => {
    if (method === "POST")
      posts.push({ path, text: (body as { text?: unknown }).text });
    return undefined;
  });
  keys = installEditHistory();
});
afterEach(() => keys.remove());

const AGENT = "t1";
const ID = "uuuu5201";
const ask = (fields: Partial<AskEntry> = {}): AskEntry => ({
  id: ID,
  agentId: AGENT,
  memberUserId: "u1",
  prompt: "Which one?",
  createdAt: NOW - 60_000,
  updatedAt: NOW - 60_000,
  ...fields,
});
const push = (entry: AskEntry) =>
  act(async () => seeded({ type: "ask_upserted", entry: entry as never }));

// One open card in the agent's stack, and what the member does and sees.
async function open(fields: Partial<AskEntry> = {}) {
  const { container: root } = mount(false, AGENT);
  await push(ask(fields));
  const collapsed = "[data-asks-stack=collapsed] button";
  await waitFor(() =>
    expect(root.querySelectorAll("[data-asks-stack]").length).toBe(1),
  );
  const opener = root.querySelector<HTMLElement>(collapsed);
  if (opener) await act(async () => void fireEvent.click(opener));
  await waitFor(() =>
    expect(root.querySelectorAll(`[data-ask="${ID}"]`).length).toBe(1),
  );
  const find = <E extends HTMLElement>(selector: string) =>
    root.querySelector<E>(`[data-ask="${ID}"] ${selector}`)!;
  const click = (selector: string) =>
    act(async () => void fireEvent.click(find(selector)));
  const field = () => find<HTMLTextAreaElement>("[data-ask-reply-input]");
  return {
    field,
    type: (value: string) => keys.type(field(), value),
    option: (words: string) =>
      act(async () => {
        const buttons = [
          ...root.querySelectorAll<HTMLElement>(
            `[data-ask="${ID}"] [data-ask-option]`,
          ),
        ].filter((b) => b.textContent === words);
        expect(buttons.length).toBe(1);
        fireEvent.click(buttons[0]);
      }),
    tag: (name: string) => click(`[data-ask-tag="${name}"]`),
    suggestion: (name: string) => click(`[data-ask-suggestion="${name}"]`),
    undoLine: () => click("[data-ask-replaced-undo]"),
    send: () => click("[data-ask-send]"),
    // The field, its chip and the Undo line, as scalars.
    seen: () => [
      field().value,
      find("[data-ask-tag-chip]")?.dataset.askTagChip ?? null,
      find("[data-ask-replaced]") ? "undo line" : null,
    ],
  };
}

const OPTIONS = { options: ["Yes", "No", "Later"] };

it("Ctrl+Z after an option tap brings back the member's words with their tag and then goes on through the typing; redo takes the tag off again", async () => {
  const card = await open(OPTIONS);
  await card.tag("rewrite");
  await card.type("Say");
  await card.type("Say it shorter");
  await card.option("Yes");
  expect(card.seen()).toEqual(["Yes", null, "undo line"]);
  await card.type("Yes, but");
  expect(card.seen()).toEqual(["Yes, but", null, null]);

  const back = [];
  while (await keys.undo()) back.push(card.seen());
  expect(back.map(([words, chip]) => [words, chip])).toEqual([
    ["Yes", null],
    ["Say it shorter", "rewrite"],
    ["Say", "rewrite"],
    ["", "rewrite"],
  ]);
  const again = [];
  while (await keys.redo()) again.push(card.seen());
  expect(again.map(([words, chip]) => [words, chip])).toEqual([
    ["Say", "rewrite"],
    ["Say it shorter", "rewrite"],
    ["Yes", null],
    ["Yes, but", null],
  ]);

  // The words that came back go where their tag sends them, not as the answer.
  await keys.undo();
  await keys.undo();
  await card.send();
  expect(posts).toEqual([
    { path: `/api/asks/${ID}/rewrite`, text: "Say it shorter" },
  ]);
});

it("Ctrl+Z after a suggestion tap, and after the Undo line's Undo, goes back one tap at a time with the Undo line as it was", async () => {
  const card = await open(OPTIONS);
  await card.type("My note");
  await card.tag("postpone");
  await card.suggestion("file");
  const filed = card.seen();
  expect(filed.slice(1)).toEqual(["postpone", "undo line"]);
  await keys.undo();
  expect(card.seen()).toEqual(["My note", "postpone", null]);
  await keys.redo();
  expect(card.seen()).toEqual(filed);

  await card.undoLine();
  expect(card.seen()).toEqual(["My note", "postpone", null]);
  await keys.undo();
  expect(card.seen()).toEqual(filed);
  await card.undoLine();
  expect(card.seen()).toEqual(["My note", "postpone", null]);
});

it("keeps the Undo line to the member's own words through a chain of options, also after a Ctrl+Z in the chain", async () => {
  const card = await open(OPTIONS);
  await card.type("My note");
  await card.option("Yes");
  await card.option("No");
  expect(card.seen()).toEqual(["No", null, "undo line"]);
  await keys.undo();
  expect(card.seen()).toEqual(["Yes", null, "undo line"]);
  await card.option("Later");
  expect(card.seen()).toEqual(["Later", null, "undo line"]);
  await card.undoLine();
  expect(card.seen()).toEqual(["My note", null, null]);
});

it("shows no Undo line when a tap erases none of the member's own words: an untouched default, a blank field, an option they tapped before", async () => {
  const card = await open({ ...OPTIONS, recommended: "No" });
  expect(card.field().value).toBe("No");
  await card.option("Yes");
  expect(card.seen()).toEqual(["Yes", null, null]);
  await card.option("Later");
  expect(card.seen()).toEqual(["Later", null, null]);
  await card.tag("postpone");
  await card.suggestion("file");
  expect(card.seen().slice(1)).toEqual(["postpone", null]);
  await card.type(" ");
  await card.option("Yes");
  expect(card.seen()).toEqual(["Yes", null, null]);
});

it("brings a tag back that was put on between a Ctrl+Z and its redo", async () => {
  const card = await open(OPTIONS);
  await card.type("Say it shorter");
  await card.option("Yes");
  await keys.undo();
  await card.tag("rewrite");
  expect(card.seen()).toEqual(["Say it shorter", "rewrite", null]);
  await keys.redo();
  expect(card.seen()).toEqual(["Yes", null, "undo line"]);
  // And on the option's side of the step.
  await card.tag("dismiss");
  await keys.undo();
  expect(card.seen()).toEqual(["Say it shorter", "rewrite", null]);
  await keys.redo();
  expect(card.seen().slice(0, 2)).toEqual(["Yes", "dismiss"]);
});

it.each([
  ["an option", { recommended: "No" }],
  ["a tag", { recommended: "No" }],
  ["a tag", { recommendedTag: "dismiss", recommendedText: "Not now" }],
] as const)(
  "Ctrl+Z after a tap on %s makes an untouched field untouched again: it follows the agent's next edit (%j)",
  async (tap, fields) => {
    const card = await open({ ...OPTIONS, ...fields });
    const before = card.seen();
    if (tap === "an option") await card.option("Yes");
    else await card.tag("postpone");
    // Enabling: the tap changed the words and the tag or the option.
    expect(card.seen()[0]).not.toBe(before[0]);
    expect(await keys.undo()).toBe(true);
    expect(card.seen()).toEqual(before);
    await push(
      ask({ ...OPTIONS, recommended: "Later", updatedAt: NOW - 30_000 }),
    );
    expect(card.seen()).toEqual(["Later", null, null]);
  },
);

it("on a touch screen, an option tap leaves the focus where it is, and the Undo line brings back the words and the tag", async () => {
  const mouseAgain = primaryPointer(true);
  try {
    const card = await open(OPTIONS);
    await card.tag("rewrite");
    await card.type("Say it shorter");
    // The tap on a button takes the focus from the field.
    await act(async () => card.field().blur());
    let focuses = 0;
    card.field().addEventListener("focus", () => focuses++);
    await card.option("Yes");
    expect(card.seen()).toEqual(["Yes", null, "undo line"]);
    await card.undoLine();
    expect(card.seen()).toEqual(["Say it shorter", "rewrite", null]);
    expect(focuses).toBe(0);
  } finally {
    mouseAgain();
  }
});
