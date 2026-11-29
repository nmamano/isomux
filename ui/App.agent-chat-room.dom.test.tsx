// A chat opened from a page follows its agent into the agent's room (task
// 1faeb586), through the real App and store, and out of that chat Back
// returns to the page it was opened from, as it was (task 68ead740: "always
// go back to where you came from"). The Inbox doors here; the Apps page and a chat's agent link in
// ui/App.agent-chat-room-links.dom.test.tsx, one file each because the 5 s cap
// is per file. The ask's own agent link is in ui/App.ask-agent-link.dom.test.tsx.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent } = await import("@testing-library/react");
const { en } = await import("../shared/i18n/en.ts");
const { shimEmit } = await import("./ws.ts");
const { activeRoom, backScreen, boot, escape, setAsks, setUpAgentLinkTests } =
  await import("./test-support/agent-link-fixture.tsx");
type AskEntry = import("../shared/types.ts").AskEntry;
type TaskItem = import("../shared/types.ts").TaskItem;
type View = import("./test-support/agent-link-fixture.tsx").View;

setUpAgentLinkTests();

const ask = (id: string, agentId: string, link?: string): AskEntry => ({
  id,
  agentId,
  memberUserId: "u1",
  prompt: `Question ${id}?`,
  createdAt: 1_000,
  updatedAt: 1_000,
  ...(link ? { link } : {}),
});

// The office opens on the Lobby: go to the first room, away from the room of
// the agents the doors lead to.
async function enterFirstRoom(view: View) {
  const tab = view.container.querySelector<HTMLElement>(
    '[data-room-tab-button="r1"]',
  );
  expect(tab).not.toBeNull();
  await act(async () => fireEvent.click(tab!));
  expect(activeRoom(view)).toBe("r1");
}

const inboxOpen = (view: View) =>
  view.container.querySelector("[data-inbox]") !== null;

// Open the Inbox from the office bar, on its Asks tab.
async function openInbox(view: View) {
  const inbox = [...view.container.querySelectorAll("button")].find(
    (b) =>
      b.querySelector(".nav-action-label")?.textContent === en["nav.inbox"],
  )!;
  await act(async () => fireEvent.click(inbox));
  expect(inboxOpen(view)).toBe(true);
}

// The Inbox's chat panel (task e3c25581) opens the agent's full chat.
async function openFullChat(view: View) {
  const button = view.container.querySelector<HTMLButtonElement>(
    "[data-agent-chat-panel] button[data-agent-chat-full]",
  );
  expect(button).not.toBeNull();
  await act(async () => fireEvent.click(button!));
}

const panelAgent = (view: View) =>
  view.container.querySelector<HTMLSelectElement>(
    "[data-agent-chat-panel] select[data-agent-chat-select]",
  )?.value ?? null;

// Escape out of the chat named `name`.
async function leaveChat(view: View, name: string) {
  expect(document.title).toContain(name);
  expect(inboxOpen(view)).toBe(false);
  await escape();
  expect(document.title).not.toContain(name);
}

// The Inbox is back with its chat panel on `agentId`; Escape closes the
// panel, then the Inbox, onto the front of the room the member was in, not
// the room of the chat's agent (r2), which the chat had made current.
async function expectInboxWithPanel(view: View, agentId: string) {
  expect(inboxOpen(view)).toBe(true);
  expect(panelAgent(view)).toBe(agentId);
  await escape();
  expect(inboxOpen(view)).toBe(true);
  expect(panelAgent(view)).toBeNull();
  await escape();
  expect(inboxOpen(view)).toBe(false);
  expect(activeRoom(view)).toBe("r1");
  expect(backScreen(view)).toBe(false);
}

it("a chat opened from the Inbox's chat panel, after Discuss in chat: Escape returns to the Inbox with the panel", async () => {
  setAsks([ask("q1", "a2")]);
  const view = await boot();
  await enterFirstRoom(view);
  await openInbox(view);
  const discuss = view.container.querySelector<HTMLButtonElement>(
    '[data-ask="q1"] button[data-ask-about]',
  );
  expect(discuss).not.toBeNull();
  await act(async () => fireEvent.click(discuss!));
  await openFullChat(view);
  await leaveChat(view, "Faraway");
  await expectInboxWithPanel(view, "a2");
  view.unmount();
});

it("a back agent's chat opened from the Inbox: Escape returns to the Inbox with the panel", async () => {
  setAsks([ask("q1", "a3")]);
  const view = await boot();
  await enterFirstRoom(view);
  expect(backScreen(view)).toBe(false);
  await openInbox(view);
  // The ask's agent name opens the panel too.
  const name = view.container.querySelector<HTMLButtonElement>(
    '[data-asks-agent="a3"]',
  );
  expect(name).not.toBeNull();
  await act(async () => fireEvent.click(name!));
  await openFullChat(view);
  await leaveChat(view, "Backbencher");
  // The back screen went with the chat: the Inbox was opened over the front.
  await expectInboxWithPanel(view, "a3");
  view.unmount();
});

it("a chat opened from the Tasks page stacked on the Inbox closes both pages; Escape brings back both, Tasks on top", async () => {
  setAsks([ask("q1", "a1", "/tasks")]);
  const view = await boot();
  await enterFirstRoom(view);
  await act(async () => {
    shimEmit({
      type: "tasks",
      tasks: [
        {
          id: "0a1b2c3d",
          title: "Faraway's task",
          status: "open",
          createdBy: "Faraway",
          createdByAgentId: "a2",
          createdAt: 1_000,
          // A task of the first room, which the board shows by default.
          roomId: "r1",
          version: "v1",
        } as TaskItem,
      ],
    } as never);
  });
  await openInbox(view);
  // The ask's link opens Tasks on top of the Inbox.
  const link = view.container.querySelector<HTMLButtonElement>(
    '[data-ask="q1"] [data-ask-office-link]',
  );
  expect(link).not.toBeNull();
  await act(async () => fireEvent.click(link!));
  const tasksPage = () => view.container.querySelector("[data-tasks-page]");
  const board = tasksPage();
  expect(board).not.toBeNull();
  // The task's creator links to its chat.
  const creator = [...board!.querySelectorAll<HTMLElement>("span")].find(
    (s) => s.textContent === "Faraway" && s.style.cursor === "pointer",
  );
  expect(creator).toBeDefined();
  await act(async () => fireEvent.click(creator!));
  // Both pages closed: the chat shows, not the Inbox that was under Tasks.
  expect(tasksPage()).toBeNull();
  await leaveChat(view, "Faraway");
  // Tasks is back on top, with the Inbox under it.
  expect(tasksPage()).not.toBeNull();
  expect(window.location.pathname).toBe("/tasks");
  await escape();
  expect(tasksPage()).toBeNull();
  expect(inboxOpen(view)).toBe(true);
  await escape();
  expect(inboxOpen(view)).toBe(false);
  expect(activeRoom(view)).toBe("r1");
  view.unmount();
});
