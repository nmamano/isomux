// The question of a messaging app on a draft's card (task 1afcdfba): Google
// asks before it sends an email, in words that hold the recipient, the subject
// and the text of the answer. They show as they are: a mark or a link in them
// is the email's, and the member approves what they read.
import { expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { render, waitFor } = await import("@testing-library/react");
const { createElement } = await import("react");
const { FeaturesProvider, StateCtx, initialState } =
  await import("../store.tsx");
const { PRODUCTION_FEATURES } = await import("../../shared/features.ts");
const { setApiShim } = await import("../api.ts");
const { AskCard } = await import("./AskCard.tsx");
const { PinnedAsk } = await import("../components/PinnedAsk.tsx");
type ReactElement = import("react").ReactElement;
type AskMemberWire = import("../../shared/types.ts").AskMemberWire;

const TEXT =
  "To: ana@shop.example\nSubject: Re: **Bill**\n\n[Pay](https://evil.example) https://shop.example <b>now</b>";
const entry = (labels: string[], question = true): AskMemberWire => ({
  id: "q1",
  agentId: "a1",
  memberUserId: "u1",
  prompt: "Gmail reply:\n\n> ok",
  createdAt: 1,
  updatedAt: 1,
  options: labels,
  messaging: {
    app: "gmail",
    routeId: "g1",
    text: "ok",
    ...(question
      ? {
          question: {
            title: "Allow *this* reply?",
            text: TEXT,
            choices: labels.map((label) => ({ value: "ALLOW_ONCE", label })),
          },
        }
      : {}),
  },
});

const common = {
  isMobile: false,
  promptLines: 3,
  onFocusAgent: () => {},
};
const show = (children: ReactElement) =>
  render(
    createElement(
      StateCtx.Provider,
      { value: initialState },
      createElement(FeaturesProvider, {
        features: PRODUCTION_FEATURES,
        children,
      }),
    ),
  ).container;
const showCard = (ask: AskMemberWire) =>
  show(createElement(AskCard, { ...common, entry: ask }));
const boxes = (at: Element) => [
  ...at.querySelectorAll<HTMLElement>("[data-ask-question]"),
];
function expectsPlain(at: Element) {
  expect(boxes(at).length).toBe(1);
  const [box] = boxes(at);
  expect(box.textContent).toContain("Allow *this* reply?");
  expect(box.textContent).toContain(TEXT);
  expect(box.querySelectorAll("a, strong, em, b, code").length).toBe(0);
  // The line breaks of the text are its own.
  const lines = [box, ...box.querySelectorAll<HTMLElement>("*")].filter((el) =>
    el.textContent?.includes(TEXT),
  );
  expect(lines.at(-1)!.style.whiteSpace).toMatch(/^(pre-wrap|break-spaces)$/);
  // The browser translates no word of what is approved.
  expect(box.closest('[translate="no"]')).not.toBeNull();
}

it("shows on the card word for word, and the member picks the answer also when there is one alone", () => {
  const card = showCard(entry(["Allow once"]));
  expectsPlain(card);
  expect(
    card.querySelector<HTMLTextAreaElement>("[data-ask-reply-input]")?.value,
  ).toBe("");
  expect(card.querySelectorAll("[data-ask-options] button").length).toBe(1);
});

it("is not there on a draft with no question", () => {
  const card = showCard(entry(["Send", "Don't send"], false));
  expect(card.querySelectorAll("[data-ask-options] button").length).toBe(2);
  expect(boxes(card).length).toBe(0);
});

it("shows on the read-only card too, over the same choices", async () => {
  setApiShim(async () => entry(["Allow once", "Don't allow"]));
  try {
    const pinned = show(
      createElement(PinnedAsk, {
        ...common,
        undoMs: 0,
        id: "q1",
        entry: undefined,
        inStore: false,
        onClose: () => {},
      }),
    );
    await waitFor(() =>
      expect(pinned.querySelectorAll('[data-ask-readonly="q1"]').length).toBe(
        1,
      ),
    );
    expectsPlain(pinned);
  } finally {
    setApiShim(null);
  }
});
