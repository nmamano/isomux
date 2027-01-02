// The question of a messaging app on a draft's card (task 1afcdfba): Google
// asks before it sends an email, in words that hold the recipient, the subject
// and the text of the answer. They show as they are: a mark or a link in them
// is the email's, and the member approves what they read.
import { expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { fireEvent, render, waitFor } = await import("@testing-library/react");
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
const DRAFT =
  'Gmail reply on "Shop":\n\n> To: ana@shop.example\n> Subject: Re: Bill\n> \n> Paid today.';
const entry = (labels: string[], question = true): AskMemberWire => ({
  id: "q1",
  agentId: "a1",
  memberUserId: "u1",
  prompt: DRAFT,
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
const page = (children: ReactElement) =>
  createElement(
    StateCtx.Provider,
    { value: initialState },
    createElement(FeaturesProvider, {
      features: PRODUCTION_FEATURES,
      children,
    }),
  );
const show = (children: ReactElement) => render(page(children)).container;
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
  expect(card.textContent).toContain("Paid today.");
});

// The draft is longer than the card shows at first, and its heading is not.
it("puts the card's own copy of the reply away while the question is open, with nothing to unfold", () => {
  const proto = window.HTMLElement.prototype;
  // The later files of this process measure with the same prototype.
  const own = (["scrollHeight", "clientHeight"] as const).map(
    (name) => [name, Object.getOwnPropertyDescriptor(proto, name)] as const,
  );
  Object.defineProperty(proto, "scrollHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.textContent?.includes("Paid today.") ? 500 : 20;
    },
  });
  Object.defineProperty(proto, "clientHeight", {
    configurable: true,
    get: () => 60,
  });
  try {
    const card = (question: boolean) =>
      page(
        createElement(AskCard, {
          ...common,
          entry: entry(["Allow once", "Don't allow"], question),
        }),
      );
    let view = render(card(false));
    // The prompt: the reply is there, its lines are cut, and a button is
    // below it.
    const seen = () => {
      const at =
        view.container.querySelector<HTMLElement>("[data-ask-prompt]")!;
      return {
        reply: at.textContent!.includes("Paid today."),
        cut: at.style.overflow === "hidden",
        button: at.nextElementSibling?.tagName === "BUTTON",
      };
    };
    const folded = { reply: true, cut: true, button: true };
    const unfolded = { reply: true, cut: false, button: true };
    const beside = { reply: false, cut: false, button: false };
    expect(seen()).toEqual(folded);
    view.rerender(card(true));
    expect(seen()).toEqual(beside);
    view.rerender(card(false));
    expect(seen()).toEqual(folded);
    // Most members unfold a long reply before they press Send.
    fireEvent.click(
      view.container.querySelector("[data-ask-prompt]")!.nextElementSibling!,
    );
    expect(seen()).toEqual(unfolded);
    view.rerender(card(true));
    expect(seen()).toEqual(beside);
    view.rerender(card(false));
    expect(seen()).toEqual(unfolded);
    view.unmount();
    // A page that opens on the question measures the reply when it is back.
    view = render(card(true));
    expect(seen()).toEqual(beside);
    view.rerender(card(false));
    expect(seen()).toEqual(folded);
  } finally {
    for (const [name, was] of own)
      if (was) Object.defineProperty(proto, name, was);
      else delete (proto as unknown as Record<string, unknown>)[name];
  }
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
    expect(pinned.textContent).not.toContain("Paid today.");
  } finally {
    setApiShim(null);
  }
});
