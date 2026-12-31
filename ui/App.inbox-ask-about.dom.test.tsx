// "Discuss in chat" from the Inbox, through the real App and store (tasks
// 715ab3dd, e3c25581, 149064de): the button opens the Inbox's chat panel on
// the agent, with the ask's text after the draft the member had left in that
// agent's chat (a blank line between, as Cite), the composer focused and the
// caret at the end, and the ask still open. The draft is the chat's: the full
// chat opens on it, and the focus
// request is spent, so the full chat does not move the caret again. A draft
// Discuss changes after a failed send goes as a new message. Cite on the ask's
// text takes the same way into the panel. The panel's text box keeps its small
// height, so it scrolls to the caret: without that it showed the start of the
// draft, with the caret out of view below (task 951d0663). The
// chat-side behaviour is in ui/log-view/ask-about.dom.test.tsx; the setup in
// ui/test-support/inbox-fixture.tsx.

import { afterEach, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, waitFor } = await import("@testing-library/react");
const {
  ask,
  boot,
  chatComposer,
  chatPanel,
  chatSelect,
  inboxButton,
  openFullChat,
  sentMessages,
  setAsks,
  setMessagePost,
  setUpInboxTests,
} = await import("./test-support/inbox-fixture.tsx");
const { askExcerpt } = await import("./log-view/ask-about.ts");
const { citationBlock, insertCite } = await import("./log-view/cite.ts");
const { saveDraft } = await import("./view-persistence.ts");
const { layOutTextareas, scrolledToEnd } =
  await import("./test-support/textarea-layout.ts");

setUpInboxTests();

const PROMPT = "Should we move the nightly backups to the desktop box tonight?";
const DRAFT = "What about\nthe branch\nand the tag?";

// The panel's text box has the height its CSS gives it, about three lines;
// every other field is as tall as its text.
const PANEL_BOX = 64;
// happy-dom has no layout: a selection gets a size, and every box is big
// enough to hold it, so the Cite pill shows. Descriptors, put back after each
// test: happy-dom's classes outlive the window.
const rectsDesc = Object.getOwnPropertyDescriptor(
  Range.prototype,
  "getClientRects",
);
const boundsDesc = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "getBoundingClientRect",
);
let undoLayout = () => {};
beforeEach(() => {
  undoLayout = layOutTextareas({
    box: (el) => (el.closest("[data-agent-chat-panel]") ? PANEL_BOX : null),
  });
});
afterEach(() => {
  undoLayout();
  const putBack = (target: object, name: string, d?: PropertyDescriptor) => {
    if (d) Object.defineProperty(target, name, d);
    else Reflect.deleteProperty(target, name);
  };
  putBack(Range.prototype, "getClientRects", rectsDesc);
  putBack(HTMLElement.prototype, "getBoundingClientRect", boundsDesc);
  window.getSelection()?.removeAllRanges();
});

it("opens the chat panel on the agent with the ask's text after the draft, the caret at the end, and the full chat keeps that draft", async () => {
  setAsks([{ ...ask("q1", "a1"), prompt: PROMPT }]);
  // The draft the member left in Scout's chat; the store restores it.
  saveDraft("member", "a1", DRAFT);
  const view = await boot();

  await act(async () => fireEvent.click(inboxButton(view)!));
  expect(view.container.querySelector("[data-asks-group]")).not.toBeNull();
  expect(chatPanel(view)).toBeNull();

  const button = view.container.querySelector<HTMLButtonElement>(
    '[data-ask="q1"] button[data-ask-about]',
  );
  expect(button).not.toBeNull();
  // No wait after the click: the composer takes focus inside it, since a
  // phone browser opens its keyboard only for a focus inside the tap.
  act(() => {
    fireEvent.click(button!);
  });

  // The Inbox stays, with the ask still open, and the panel is on Scout.
  expect(window.location.pathname).toBe("/inbox/asks");
  expect(view.container.querySelector('[data-ask="q1"]')).not.toBeNull();
  expect(view.container.querySelector("[data-asks-stack]")).toBeNull();
  expect(chatSelect(view)?.value).toBe("a1");
  const ta = chatComposer(view)!;
  expect(ta).not.toBeNull();
  // A boolean, not toBe on two nodes: a red run would serialise both.
  expect(document.activeElement === ta).toBe(true);
  expect(ta.value.startsWith(DRAFT + "\n\n")).toBe(true);
  const added = ta.value.slice(DRAFT.length + 2);
  expect(added.startsWith("\n")).toBe(false);
  expect(added).toContain(`"${askExcerpt(PROMPT)}"`);
  // At the end of the new draft, after the ask's text.
  expect(ta.selectionStart).toBe(ta.value.length);
  expect(ta.selectionEnd).toBe(ta.value.length);
  // The box is shorter than the draft, and it shows the caret's line.
  expect(scrolledToEnd(ta)).toEqual({ overflows: true, atEnd: true });
  const text = ta.value;

  // The full chat opens on the same draft, with the caret at the end where a
  // mount puts it.
  await openFullChat(view);
  expect(view.container.querySelector("[data-asks-stack]")).not.toBeNull();
  const all = view.container.querySelectorAll("textarea");
  const composer = all[all.length - 1];
  expect(composer.value).toBe(text);
  expect(composer.selectionStart).toBe(text.length);
});

it("cites the ask's text into the chat panel after the draft, with the caret's line in view, and again when the panel is open", async () => {
  Range.prototype.getClientRects = () =>
    Object.assign([new DOMRect(10, 40, 100, 20)], {
      item: () => null,
    }) as unknown as DOMRectList;
  HTMLElement.prototype.getBoundingClientRect = () =>
    new DOMRect(0, 0, 500, 500);
  setAsks([{ ...ask("q1", "a1"), prompt: PROMPT }]);
  saveDraft("member", "a1", DRAFT);
  const view = await boot();
  await act(async () => fireEvent.click(inboxButton(view)!));
  expect(chatPanel(view)).toBeNull();

  // Selects `text` in the ask and presses the pill, which is portalled into
  // <body>, outside the rendered tree.
  async function cite(text: string) {
    const prompt = view.container.querySelector(
      '[data-ask="q1"] [data-ask-prompt]',
    )!;
    const walker = document.createTreeWalker(prompt, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node && !node.textContent!.includes(text)) node = walker.nextNode();
    expect(node === null).toBe(false);
    const at = node!.textContent!.indexOf(text);
    await act(async () => {
      window
        .getSelection()!
        .setBaseAndExtent(node!, at, node!, at + text.length);
      document.dispatchEvent(new Event("selectionchange"));
    });
    const pills = () =>
      [...document.body.querySelectorAll("button")].filter(
        (b) => !view.container.contains(b),
      );
    await waitFor(() => expect(pills().length).toBe(1));
    // No wait after the press: the focus is inside the tap, as above.
    act(() => {
      fireEvent.pointerDown(pills()[0], { button: 0, pointerType: "mouse" });
    });
  }
  const expectAtEnd = (want: string) => {
    const ta = chatComposer(view)!;
    expect(ta.value).toBe(want);
    expect(document.activeElement === ta).toBe(true);
    expect([ta.selectionStart, ta.selectionEnd]).toEqual([
      want.length,
      want.length,
    ]);
    expect(scrolledToEnd(ta)).toEqual({ overflows: true, atEnd: true });
  };

  await cite("nightly backups");
  const first = insertCite(DRAFT, citationBlock("nightly backups")).draft;
  expectAtEnd(first);

  // The panel is open now, so no mount puts the caret or the scroll there.
  chatComposer(view)!.blur();
  chatComposer(view)!.scrollTop = 0;
  await cite("desktop box");
  expectAtEnd(insertCite(first, citationBlock("desktop box")).draft);
});

it("sends a draft changed from outside the panel after a failed send as a new message", async () => {
  setAsks([ask("q1", "a1"), ask("q2", "a1")]);
  // The first send fails, as when the reply is lost on the way back; the
  // server may still have the message under its id.
  let fail = true;
  setMessagePost(async () => {
    if (fail) throw new Error("offline");
    return { messageId: "m", queued: false };
  });
  const view = await boot();
  await act(async () => fireEvent.click(inboxButton(view)!));
  await act(async () =>
    fireEvent.click(
      view.container.querySelector<HTMLButtonElement>(
        '[data-asks-agent="a1"]',
      )!,
    ),
  );
  await act(async () =>
    fireEvent.change(chatComposer(view)!, { target: { value: "first" } }),
  );
  await act(async () => {
    fireEvent.submit(chatPanel(view)!.querySelector("form")!);
  });
  expect(sentMessages.length).toBe(1);
  expect(chatComposer(view)!.value).toBe("first");

  // "Discuss in chat" on the agent's other ask changes the draft from the
  // Inbox, not from the panel's composer.
  fail = false;
  await act(async () =>
    fireEvent.click(
      view.container.querySelector<HTMLButtonElement>(
        '[data-ask="q2"] button[data-ask-about]',
      )!,
    ),
  );
  const text = chatComposer(view)!.value;
  expect(text.startsWith("first")).toBe(true);
  expect(text).not.toBe("first");
  await act(async () => {
    fireEvent.submit(chatPanel(view)!.querySelector("form")!);
  });
  expect(sentMessages.length).toBe(2);
  expect(sentMessages[1].body.text).toBe(text);
  // A new text is a new message: the old id would let the server drop it as
  // a repeat of the first.
  expect(sentMessages[1].body.clientMessageId).not.toBe(
    sentMessages[0].body.clientMessageId,
  );
});
