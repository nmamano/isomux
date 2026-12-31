// Back from an agent's chat goes where the member came from (task 68ead740):
// the rule and the setup are in ui/test-support/agent-chat-back-fixture.tsx.
// Here: a chat that a desk number opened on a back screen.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { LOAD_ENTRY, activeRoom, backScreen, goBack, press, scout } =
  await import("./test-support/chat-sidebar-fixture.tsx");
const {
  BACK_ROOM_NAME,
  bootOn,
  expectChat,
  expectLanded,
  leave,
  setUpAgentChatBackTests,
} = await import("./test-support/agent-chat-back-fixture.tsx");

setUpAgentChatBackTests();

it("a desk number on a back screen opens that front agent; each way back returns to the back screen it came from", async () => {
  const view = await bootOn("r1", null);
  expect(activeRoom(view)).toBe("r1");
  await press("b");
  expect(backScreen(view)).toBe(true);
  // The back screen is deep: it holds one entry of its own. The chat shares
  // it, and each way back leaves that entry, no more and no less.
  const entries = window.history.length;
  for (const exit of ["button", "escape", "history"] as const) {
    await press("1");
    expectChat(view, scout.id, BACK_ROOM_NAME);
    await leave(view, exit);
    expectLanded(view, "r1", "back");
    expect(window.history.state).not.toEqual(LOAD_ENTRY);
    expect(window.history.length).toBe(entries);
  }
  // So the browser's Back then leaves the back screen for the office, which
  // is home.
  await goBack();
  expectLanded(view, "r1", "front");
  expect(window.history.state).toEqual(LOAD_ENTRY);
  view.unmount();
});
