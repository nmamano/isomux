// The previous conversation (task cf2a3311, GitHub #112): the ways from the
// read view back to the agent's conversation - the composer's one button,
// Escape, the browser or phone Back - with the chat still open (the button's
// click: ui/App.previous-conversation-composer.dom.test.tsx). A read left while it loads is cancelled
// (close_log with its sessionId); a read still loading is sent again on a new
// socket. The link and the read view: ui/App.previous-conversation.dom.test.tsx.

import { expect, it, spyOn } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const {
  A,
  PAST,
  bootChat,
  chatOpen,
  click,
  commands,
  deliver,
  entry,
  finishOwn,
  liveLinks,
  openRead,
  readOpens,
  readView,
  settle,
  setUpPreviousConversationTests,
} = await import("./test-support/previous-conversation-fixture.tsx");
const { reconnect } = await import("./test-support/lazy-chat-fixture.tsx");
const { translatorFor } = await import("../shared/i18n/translate.ts");
const { t } = translatorFor("en");
type View = import("./test-support/previous-conversation-fixture.tsx").View;

setUpPreviousConversationTests();

const readComposer = (view: View) =>
  view.container.querySelector<HTMLElement>("[data-session-read-composer]");
const backButton = (view: View) =>
  readComposer(view)?.querySelector<HTMLElement>(
    "[data-session-read-composer-back]",
  ) ?? null;

// The live chat is on screen again, with its entry, and the chat is open.
function expectLive(view: View) {
  expect(readView(view)).toBeNull();
  expect(chatOpen(view)).toBe(true);
  expect(view.container.textContent).toContain("content-e1");
  expect(liveLinks(view)).toHaveLength(1);
}

it("a read has one button back, in the composer; the banner holds none (task 588200c8)", async () => {
  const { view, socket } = await bootChat();
  await finishOwn(socket, ["e1"]);
  await openRead(view, socket, ["p1"]);
  const read = readView(view)!;
  // Enabling condition: the read's sticky banner is on screen.
  const banner = Array.from(read.children).find(
    (c) => c instanceof HTMLElement && c.style.position === "sticky",
  );
  expect(banner).toBeDefined();
  expect(banner!.querySelectorAll("button").length).toBe(0);
  const backs = Array.from(view.container.querySelectorAll("button")).filter(
    (b) => b.textContent?.trim() === t("logView.sessionReadBack"),
  );
  expect(backs.length).toBe(1);
  expect(readComposer(view)!.contains(backs[0])).toBe(true);
});

it("Escape returns to the agent's conversation and keeps the chat open", async () => {
  const { view, socket } = await bootChat();
  await finishOwn(socket, ["e1"]);
  await openRead(view, socket, ["p1"]);
  await act(async () => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  await settle();
  expectLive(view);
});

it("Back returns to the agent's conversation, keeps the chat open, and puts the chat's history entry back", async () => {
  const { view, socket } = await bootChat();
  await finishOwn(socket, ["e1"]);
  await openRead(view, socket, ["p1"]);
  const push = spyOn(window.history, "pushState");
  try {
    await act(async () => {
      window.history.back();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await settle();
    expectLive(view);
    // The Back took the chat's entry; a second Back must leave the chat, so
    // the entry is pushed again.
    expect(push.mock.calls.length).toBeGreaterThan(0);
  } finally {
    push.mockRestore();
  }
});

it("leaving a read while it loads cancels it, and its late frames show nowhere", async () => {
  const { view, socket } = await bootChat();
  await finishOwn(socket, ["e1"]);
  await click(liveLinks(view)[0]);
  const [open] = readOpens(socket);
  // Enabling condition: the read view shows while the read loads.
  expect(readView(view)).not.toBeNull();
  await click(backButton(view));
  const closes = commands(socket, "close_log").filter(
    (c) => (c as { sessionId?: string }).sessionId !== undefined,
  );
  expect(closes).toHaveLength(1);
  expect(closes[0]).toMatchObject({
    agentId: A.id,
    requestId: open.requestId,
    sessionId: PAST.sessionId,
  });
  // The chat's own subscription stays: no close_log without a sessionId.
  expect(commands(socket, "close_log")).toHaveLength(1);
  await deliver(socket, {
    type: "log_entry",
    entry: entry("late", A.id),
    requestId: open.requestId,
  });
  await deliver(socket, {
    type: "log_open_done",
    agentId: A.id,
    requestId: open.requestId,
    sessionId: PAST.sessionId,
  });
  await settle();
  expectLive(view);
  expect(view.container.textContent).not.toContain("content-late");
});

it("a read still loading is sent again on a new socket", async () => {
  const { view, socket } = await bootChat();
  await finishOwn(socket, ["e1"]);
  await click(liveLinks(view)[0]);
  const [first] = readOpens(socket);
  const next = await reconnect(socket, [A]);
  const again = readOpens(next);
  expect(again).toHaveLength(1);
  expect(again[0].sessionId).toBe(PAST.sessionId);
  expect(again[0].requestId).not.toBe(first.requestId);
  expect(readView(view)).not.toBeNull();
});
