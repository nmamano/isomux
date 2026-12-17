// The previous conversation (task cf2a3311, GitHub #112): the ways from the
// read view back to the agent's conversation - the banner's button, Escape,
// the browser or phone Back, and a send from the composer, which goes to the
// agent - with the chat still open. A read left while it loads is cancelled
// (close_log with its sessionId); a read still loading is sent again on a new
// socket. The link and the read view: ui/App.previous-conversation.dom.test.tsx.

import { expect, it, spyOn } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent } = await import("@testing-library/react");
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
  sentMessages,
  settle,
  setUpPreviousConversationTests,
} = await import("./test-support/previous-conversation-fixture.tsx");
const { reconnect } = await import("./test-support/lazy-chat-fixture.tsx");
type View = import("./test-support/previous-conversation-fixture.tsx").View;

setUpPreviousConversationTests();

const backButton = (view: View) =>
  view.container.querySelector<HTMLElement>("[data-session-read-back]");

// The live chat is on screen again, with its entry, and the chat is open.
function expectLive(view: View) {
  expect(readView(view)).toBeNull();
  expect(chatOpen(view)).toBe(true);
  expect(view.container.textContent).toContain("content-e1");
  expect(liveLinks(view)).toHaveLength(1);
}

it("the banner's button returns to the agent's conversation", async () => {
  const { view, socket } = await bootChat();
  await finishOwn(socket, ["e1"]);
  await openRead(view, socket, ["p1"]);
  await click(backButton(view));
  expectLive(view);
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

it("a send from the composer goes to the agent and returns the pane to its conversation", async () => {
  const { view, socket } = await bootChat();
  await finishOwn(socket, ["e1"]);
  await openRead(view, socket, ["p1"]);
  const composer = view.container.querySelector<HTMLTextAreaElement>(
    ".log-view-shell textarea",
  );
  expect(composer).not.toBeNull();
  await act(async () =>
    fireEvent.change(composer!, { target: { value: "hello agent" } }),
  );
  // Enter sends (the fixture is not touch-primary).
  await act(async () => {
    fireEvent.keyDown(composer!, { key: "Enter" });
  });
  await settle();
  expect(sentMessages.map((m) => m.path)).toEqual([
    `/api/agents/${A.id}/messages`,
  ]);
  expect(sentMessages[0].body.text).toBe("hello agent");
  expectLive(view);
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
