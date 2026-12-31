// Back from an agent's chat goes where the member came from (task
// 68ead740), and without a trail up to the agent's own room view (task
// ea6df0ce): the rule and the setup are in
// ui/test-support/agent-chat-back-fixture.tsx. The chats opened through
// openAgentChat (the Inbox, Apps, a mention, a task) are in
// ui/App.agent-chat-room*.dom.test.tsx, the trail's own cases in
// ui/App.chat-trail*.dom.test.tsx. Here: a front agent's chat the saved spot
// restores while it names another room. Back agents and the receptionist are
// in ui/App.agent-chat-back-restored.dom.test.tsx, a desk number on a back
// screen in ui/App.agent-chat-back-desk.dom.test.tsx.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { LOAD_ENTRY, click, faraway } =
  await import("./test-support/chat-sidebar-fixture.tsx");
const {
  OFFICE_NAME,
  bootOn,
  expectChat,
  expectLanded,
  leave,
  setUpAgentChatBackTests,
} = await import("./test-support/agent-chat-back-fixture.tsx");

setUpAgentChatBackTests();

it("a front agent's restored chat: the Back button goes to the front of the agent's room, not the saved room", async () => {
  const view = await bootOn("r1", faraway.id);
  expectChat(view, faraway.id, OFFICE_NAME);
  await leave(view, "button");
  expectLanded(view, "r2", "front");
  expect(window.history.state).toEqual(LOAD_ENTRY);
  view.unmount();
});

it("a front agent's restored chat: the browser Back goes to the front of the agent's room", async () => {
  const view = await bootOn("r1", faraway.id);
  expectChat(view, faraway.id, OFFICE_NAME);
  await leave(view, "history");
  expectLanded(view, "r2", "front");
  view.unmount();
});

// A shared link opened cold over the restored chat: the entry is not ours
// (ruling 8), so leaving the chat replaces it instead of going back, and the
// room still comes from the agent.
it("a front agent's restored chat under a cold link: Escape goes to the front of the agent's room, on the same entry", async () => {
  const view = await bootOn("r1", faraway.id, "/tasks");
  const entries = window.history.length;
  await click(view.container.querySelector("[data-page-close]"));
  expectChat(view, faraway.id, OFFICE_NAME);
  await leave(view, "escape");
  expectLanded(view, "r2", "front");
  expect(window.history.length).toBe(entries);
  expect(window.location.pathname).toBe("/");
  view.unmount();
});
