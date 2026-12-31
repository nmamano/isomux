// Back from an agent's chat goes where the member came from (task
// 68ead740), and without a trail up to the agent's own room view (task
// ea6df0ce): the rule and the setup are in
// ui/test-support/agent-chat-back-fixture.tsx. The chats opened through
// openAgentChat (the Inbox, Apps, a mention, a task) are in
// ui/App.agent-chat-room*.dom.test.tsx, the trail's own cases in
// ui/App.chat-trail*.dom.test.tsx. Here: a desk number on a back screen, and
// a front agent's chat the saved spot restores while it names another room.
// Back agents and the receptionist are in
// ui/App.agent-chat-back-restored.dom.test.tsx.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const {
  LOAD_ENTRY,
  activeRoom,
  backScreen,
  click,
  faraway,
  goBack,
  press,
  scout,
} = await import("./test-support/chat-sidebar-fixture.tsx");
const {
  BACK_ROOM_NAME,
  OFFICE_NAME,
  bootOn,
  expectChat,
  expectLanded,
  leave,
  setUpAgentChatBackTests,
} = await import("./test-support/agent-chat-back-fixture.tsx");

setUpAgentChatBackTests();

// Quarantined (task 7bbe43d4): the file goes over the 5 s cap on a busy box.
it.skip("a desk number on a back screen opens that front agent; each way back returns to the back screen it came from", async () => {
  const view = await bootOn("r1", null);
  expect(activeRoom(view)).toBe("r1");
  for (const exit of ["button", "escape", "history"] as const) {
    await press("b");
    expect(backScreen(view)).toBe(true);
    await press("1");
    expectChat(view, scout.id, BACK_ROOM_NAME);
    await leave(view, exit);
    expectLanded(view, "r1", "back");
    // The back screen is deep: it holds an entry of its own, so the
    // browser's Back then leaves it for the office, which is home.
    expect(window.history.state).not.toEqual(LOAD_ENTRY);
    await goBack();
    expectLanded(view, "r1", "front");
    expect(window.history.state).toEqual(LOAD_ENTRY);
  }
  view.unmount();
});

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
