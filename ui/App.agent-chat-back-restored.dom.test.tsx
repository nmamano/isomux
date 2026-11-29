// Back from an agent's chat goes up to the agent's own room view (task
// ea6df0ce): the rule and the setup are in
// ui/test-support/agent-chat-back-fixture.tsx. Here: a back agent's and the
// receptionist's chat the saved spot restores while it names another room.
// Front agents are in ui/App.agent-chat-back.dom.test.tsx.

import { it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { backbencher, receptionist } =
  await import("./test-support/chat-sidebar-fixture.tsx");
const { bootOn, expectChat, expectLanded, leave, setUpAgentChatBackTests } =
  await import("./test-support/agent-chat-back-fixture.tsx");

setUpAgentChatBackTests();

it("a back agent's restored chat: Escape goes to its own room's back screen, not the saved room's", async () => {
  const view = await bootOn("r1", backbencher.id);
  expectChat(view, backbencher.id, "back");
  await leave(view, "escape");
  expectLanded(view, "r2", "back");
  view.unmount();
});

it("a back agent's restored chat: the browser Back goes to its own room's back screen", async () => {
  const view = await bootOn("r1", backbencher.id);
  expectChat(view, backbencher.id, "back");
  await leave(view, "history");
  expectLanded(view, "r2", "back");
  view.unmount();
});

it("the receptionist's restored chat: the Back button goes to the Lobby", async () => {
  const view = await bootOn("r1", receptionist.id);
  expectChat(view, receptionist.id, "lobby");
  await leave(view, "button");
  expectLanded(view, null, "lobby");
  view.unmount();
});
