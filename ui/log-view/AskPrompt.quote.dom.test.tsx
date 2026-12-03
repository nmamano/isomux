// A quote in an ask card's prompt is a draft (task 9ed41b65): the card shows
// it as a block of plain text without the ">" marks, and the block's copy
// button writes that text, so what the member reads is what is copied. The
// grammar is in ui/log-view/ask-prompt-diff.test.ts.
import { afterEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { FeaturesProvider, StateCtx, initialState } =
  await import("../store.tsx");
const { PRODUCTION_FEATURES } = await import("../../shared/features.ts");
const { AskCard } = await import("./AskCard.tsx");
const { TaskOpener } = await import("./task-links.tsx");
type AskEntry = import("../../shared/types.ts").AskEntry;
type TaskItem = import("../../shared/types.ts").TaskItem;

const ASK = "ask9ed41";
const TASK = {
  id: "ce5e7fe0",
  title: "A task the member sees",
  priority: "P1",
  status: "open",
  createdBy: "Nil",
  username: "Nil",
  createdAt: 1,
  roomId: "r1",
} as TaskItem;

const saved = Object.getOwnPropertyDescriptor(navigator, "clipboard");
afterEach(() => {
  if (saved) Object.defineProperty(navigator, "clipboard", saved);
  else delete (navigator as unknown as Record<string, unknown>).clipboard;
});

// Every text that reaches the clipboard.
function clipboard(): string[] {
  const writes: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        writes.push(text);
      },
    },
  });
  return writes;
}

function mountCard(prompt: string) {
  const entry: AskEntry = {
    id: ASK,
    agentId: "a1",
    memberUserId: "u1",
    prompt,
    createdAt: Date.now() - 60_000,
    updatedAt: Date.now() - 60_000,
  } as AskEntry;
  const state = { ...initialState, tasks: [TASK], tasksLoaded: true };
  const view = render(
    createElement(
      TaskOpener.Provider,
      { value: () => {} },
      createElement(
        StateCtx.Provider,
        { value: state },
        createElement(FeaturesProvider, {
          features: PRODUCTION_FEATURES,
          children: createElement(AskCard, { entry, isMobile: false }),
        }),
      ),
    ),
  );
  const el = view.container.querySelector<HTMLElement>(
    `[data-ask="${ASK}"] [data-ask-prompt]`,
  );
  expect(el).not.toBeNull();
  return el!;
}

it("shows each quote as plain text without its marks, and its copy button writes that text", async () => {
  const writes = clipboard();
  const draft = `**Hi** Ana,\n\nIt is done in ${TASK.id}.`;
  const prompt = mountCard(
    `Draft for Ana, about ${TASK.id}:\n> **Hi** Ana,\n>\n> It is done in ${TASK.id}.\nOr shorter:\n> Bye\nSend one?`,
  );

  const quotes = [...prompt.querySelectorAll<HTMLElement>("[data-ask-quote]")];
  expect(quotes.length).toBe(2);
  expect(quotes.map((q) => q.textContent)).toStrictEqual([draft, "Bye"]);
  // The text outside the quotes is still markdown with task chips, so the
  // plain text inside is the block's own rule.
  const chips = [...prompt.querySelectorAll(".task-id-chip")];
  expect(chips.length).toBe(1);
  expect(quotes[0].contains(chips[0])).toBe(false);
  for (const q of quotes)
    expect(q.querySelector("strong, em, code, .task-id-chip")).toBeNull();
  expect(prompt.textContent).not.toContain(">");

  const buttons = quotes.map((q) => [...q.querySelectorAll("button")]);
  expect(buttons.map((b) => b.length)).toStrictEqual([1, 1]);
  await act(async () => {
    fireEvent.click(buttons[1][0]);
  });
  await act(async () => {
    fireEvent.click(buttons[0][0]);
  });
  expect(writes).toStrictEqual(["Bye", draft]);
});
