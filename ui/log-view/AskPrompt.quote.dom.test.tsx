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

function mountCard(prompt: string, messaging?: AskEntry["messaging"]) {
  const entry: AskEntry = {
    id: ASK,
    agentId: "a1",
    memberUserId: "u1",
    prompt,
    createdAt: Date.now() - 60_000,
    updatedAt: Date.now() - 60_000,
    ...(messaging ? { messaging } : {}),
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

// Task 125f2606 (Nil's note at the sign-off of 0962b9d2: show what will
// appear to the receiver): a messaging reply draft's quote is drawn with its
// app's marks, and its copy button still writes the text with the marks, as
// it pastes into the app. Which marks each app reads is in
// draft-format.test.ts; here, that the card uses them and draws each one.
const { WHATSAPP_APP } = await import("../../shared/whatsapp.ts");
const { DISCORD_APP } = await import("../../shared/discord.ts");

function draftFor(app: string, text: string): AskEntry["messaging"] {
  return { app, routeId: "r1", text };
}

// The quote's text with each mark as <tag>, so a case reads as the draft.
function drawn(quote: Element): string {
  const walk = (node: Node): string => {
    if (node.nodeType === 3) return node.textContent ?? "";
    const el = node as HTMLElement;
    // The copy button is not part of the draft.
    if (el.tagName === "BUTTON") return "";
    const inner = [...el.childNodes].map(walk).join("");
    const tag = el.hasAttribute("data-draft-spoiler")
      ? "sp"
      : el.tagName.toLowerCase();
    return ["strong", "em", "s", "u", "code", "sp"].includes(tag)
      ? `<${tag}>${inner}</${tag}>`
      : inner;
  };
  return [...quote.childNodes].map(walk).join("");
}

it("draws a WhatsApp draft's quote with WhatsApp's marks, and its copy button writes the text with the marks", async () => {
  const writes = clipboard();
  const draft = "see *you* at 5\n_soon_ ~not~ `x`";
  const prompt = mountCard(
    `WhatsApp reply to "Mom":\n\n> see *you* at 5\n> _soon_ ~not~ \`x\``,
    draftFor(WHATSAPP_APP, draft),
  );
  const quote = prompt.querySelector<HTMLElement>("[data-ask-quote]")!;
  expect(drawn(quote)).toBe(
    "see <strong>you</strong> at 5\n<em>soon</em> <s>not</s> <code>x</code>",
  );
  await act(async () => {
    fireEvent.click(quote.querySelector("button")!);
  });
  expect(writes).toStrictEqual([draft]);
});

it("draws a Discord draft's quote with Discord's marks", () => {
  const draft = "**b** *i* __u__ ~~s~~ ||sp||";
  const prompt = mountCard(
    `Discord reply to "Ana", in #general:\n\n> ${draft}`,
    draftFor(DISCORD_APP, draft),
  );
  expect(drawn(prompt.querySelector("[data-ask-quote]")!)).toBe(
    "<strong>b</strong> <em>i</em> <u>u</u> <s>s</s> <sp>sp</sp>",
  );
});

it("keeps a quote as plain text on an ask that is not a draft, and on a draft for an app this release does not know", () => {
  const text = "see *you* at 5";
  for (const messaging of [undefined, draftFor("signal", text)]) {
    const prompt = mountCard(`Reply?\n\n> ${text}`, messaging);
    const quote = prompt.querySelector("[data-ask-quote]")!;
    expect([messaging?.app, drawn(quote)]).toStrictEqual([
      messaging?.app,
      text,
    ]);
  }
});

// The pinned read of an ask (the Inbox link to one that is not open) passes
// the draft's app too.
it("draws a draft's marks in the pinned read of the ask", async () => {
  const { setApiShim } = await import("../api.ts");
  const { PinnedAsk } = await import("../components/PinnedAsk.tsx");
  const { waitFor } = await import("@testing-library/react");
  const id = "pinw0001";
  const text = "see *you* at 5";
  setApiShim(async (method, path) =>
    method === "GET" && path === `/api/asks/${id}`
      ? {
          id,
          agentId: "a1",
          memberUserId: "u1",
          member: "Nil",
          prompt: `WhatsApp reply to "Mom":\n\n> ${text}`,
          messaging: draftFor(WHATSAPP_APP, text),
          createdAt: 1,
          updatedAt: 1,
        }
      : undefined,
  );
  try {
    const view = render(
      createElement(
        StateCtx.Provider,
        { value: initialState },
        createElement(FeaturesProvider, {
          features: PRODUCTION_FEATURES,
          children: createElement(PinnedAsk, {
            id,
            entry: undefined,
            inStore: false,
            isMobile: false,
            undoMs: 0,
            promptLines: 3,
            onFocusAgent: () => {},
            onClose: () => {},
          }),
        }),
      ),
    );
    await waitFor(() =>
      expect(
        view.container.querySelectorAll(
          `[data-ask-readonly="${id}"] [data-ask-quote]`,
        ).length,
      ).toBe(1),
    );
    const quote = view.container.querySelector(
      `[data-ask-readonly="${id}"] [data-ask-quote]`,
    )!;
    expect(drawn(quote)).toBe("see <strong>you</strong> at 5");
    view.unmount();
  } finally {
    setApiShim(null);
  }
});
