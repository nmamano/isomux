// Task and ask ids in a previous conversation (task 6291548e): in the read
// view each is a chip, in a member's message and in the agent's text, as in
// the live chat; it opens its page over the read, and Back, Escape and the
// page's Close return to the read. What text chips and what it leaves plain:
// ui/log-view/Markdown.*-links.dom.test.tsx. What ends a read:
// ui/App.previous-conversation-leave.dom.test.tsx.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const {
  AGENT,
  ASK_ID,
  MEMBER,
  PAST,
  TASK,
  TASK_ID,
  bootWithIds,
  chatOpen,
  click,
  finishRead,
  openRead,
  readChip,
  readCloses,
  readOpens,
  readView,
  settle,
  setUpPreviousConversationTests,
  shownRead,
  startRead,
} = await import("./test-support/previous-conversation-fixture.tsx");
type View = import("./test-support/previous-conversation-fixture.tsx").View;

setUpPreviousConversationTests();

it("a member's message and the agent's text in a read chip their task and ask ids, and nothing edits", async () => {
  const { view, socket } = await bootWithIds();
  // Enabling condition: the live chat's member message can be edited.
  expect(view.container.querySelectorAll("[data-edit-message]").length).toBe(1);
  await openRead(view, socket, [MEMBER, AGENT]);
  expect({
    memberTask: readChip(view, MEMBER.id, TASK_ID) !== null,
    memberAsk: readChip(view, MEMBER.id, ASK_ID) !== null,
    agentTask: readChip(view, AGENT.id, TASK_ID) !== null,
    agentAsk: readChip(view, AGENT.id, ASK_ID) !== null,
  }).toEqual({
    memberTask: true,
    memberAsk: true,
    agentTask: true,
    agentAsk: true,
  });
  expect(readView(view)!.querySelectorAll("[data-edit-message]").length).toBe(
    0,
  );
});

const pages = {
  // The task's detail, on the Tasks page.
  task: {
    id: TASK_ID,
    path: "/tasks",
    shows: (view: View) =>
      view.container.querySelector(`input[value="${TASK.title}"]`) !== null,
  },
  // The ask, pinned over the Inbox's list.
  ask: {
    id: ASK_ID,
    path: "/inbox/asks",
    shows: (view: View) =>
      view.container.querySelector(
        `[data-asks-pinned="${ASK_ID}"] [data-ask="${ASK_ID}"]`,
      ) !== null,
  },
};
const waysBack: Record<string, (view: View) => Promise<void>> = {
  Back: () =>
    act(async () => {
      window.history.back();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }),
  Escape: () =>
    act(async () => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    }),
  Close: (view) => click(view.container.querySelector("[data-page-close]")),
};

it("each chip of a read opens its page over the read, and Back, Escape and Close return to the read", async () => {
  const { view, socket } = await bootWithIds();
  await openRead(view, socket, [MEMBER, AGENT]);
  for (const { kind, from, way } of [
    { kind: "ask", from: AGENT.id, way: "Back" },
    { kind: "task", from: MEMBER.id, way: "Back" },
    { kind: "ask", from: MEMBER.id, way: "Escape" },
    { kind: "task", from: AGENT.id, way: "Close" },
  ] as const) {
    const page = pages[kind];
    await click(readChip(view, from, page.id));
    // The row's name is in each compare, so a red one says which.
    const row = `${kind} chip of ${from}, ${way}`;
    expect({
      row,
      path: window.location.pathname,
      shows: page.shows(view),
    }).toEqual({ row, path: page.path, shows: true });

    await waysBack[way](view);
    await settle();
    expect({
      row,
      chat: chatOpen(view),
      read: shownRead(view),
      chip: readChip(view, from, page.id) !== null,
    }).toEqual({ row, chat: true, read: PAST.sessionId, chip: true });
  }
  // The read it was all along, not a second one.
  expect(readOpens(socket)).toHaveLength(1);
});

it("a read still loading goes on under a page, and is whole on the way back", async () => {
  const { view, socket } = await bootWithIds();
  await startRead(view, socket);
  await click(readChip(view, AGENT.id, ASK_ID));
  expect(window.location.pathname).toBe("/inbox/asks");
  expect(readCloses(socket)).toHaveLength(0);
  await finishRead(socket, ["p2"]);

  await waysBack.Back(view);
  await settle();
  expect(shownRead(view)).toBe(PAST.sessionId);
  expect(readChip(view, AGENT.id, ASK_ID) !== null).toBe(true);
  expect(readView(view)!.textContent).toContain("content-p2");
  expect(readOpens(socket)).toHaveLength(1);
});
