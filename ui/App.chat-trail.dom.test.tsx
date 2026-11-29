// Back from a chat goes where the member came from (task 68ead740; Nil:
// "esc, back button and browser back arrow always go back to where you came
// from ... one exception is that tab and shift tab to cycle between agents,
// esc shouldn't just undo the cycling"). Here, with the desktop sidebar
// showing: its rows push, Tab does not, and human chats join the trail. The
// Back button's label and a gone agent are in
// ui/App.chat-trail-label.dom.test.tsx; the doors through pages in
// ui/App.agent-chat-room*.dom.test.tsx and ui/App.ask-agent-link.dom.test.tsx.
// The setup is in ui/test-support/agent-chat-back-fixture.tsx.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const { shimEmit } = await import("./ws.ts");
const {
  LOAD_ENTRY,
  agentRow,
  backScreen,
  backbencher,
  boot,
  builder,
  chatOpen,
  click,
  faraway,
  memberWire,
  openBackAgent,
  press,
  ranger,
  roomHeader,
  scout,
  setMemberDms,
  setMembers,
  sidebar,
} = await import("./test-support/chat-sidebar-fixture.tsx");
const { expectLanded, setUpAgentChatBackTests } =
  await import("./test-support/agent-chat-back-fixture.tsx");
const { saveView } = await import("./view-persistence.ts");
type View = import("./test-support/chat-sidebar-fixture.tsx").View;

setUpAgentChatBackTests();

/** The office on the front of `roomId`, no chat, the sidebar showing. */
async function bootIn(roomId: string): Promise<View> {
  saveView("member", { roomId, agentId: null, panel: null, lobby: false });
  const view = await boot();
  expect(sidebar(view)).not.toBeNull();
  expect(chatOpen(view)).toBe(false);
  return view;
}

const chatOf = () => /Agent (a\d)/.exec(document.title)?.[1] ?? null;
const humanChat = (view: View) =>
  view.container
    .querySelector("[data-human-chat]")
    ?.getAttribute("data-human-chat") ?? null;

/** Open `agentId`'s chat by its sidebar row, in a room the sidebar shows. */
async function openRow(view: View, roomId: string, agentId: string) {
  if (roomHeader(view, roomId)?.getAttribute("aria-expanded") !== "true")
    await click(roomHeader(view, roomId));
  await click(agentRow(view, agentId));
  expect(chatOf()).toBe(agentId);
}

it("sidebar rows push: Escape walks back through each chat the member opened, then to the back screen the first came from", async () => {
  const view = await bootIn("r1");
  await press("b");
  expect(backScreen(view)).toBe(true);
  await openRow(view, "r1", scout.id);
  await openBackAgent(view, "r2", backbencher.id);
  expect(chatOf()).toBe(backbencher.id);
  await openRow(view, "r2", faraway.id);
  await press("Escape");
  expect(chatOf()).toBe(backbencher.id);
  await press("Escape");
  expect(chatOf()).toBe(scout.id);
  await press("Escape");
  expectLanded(view, "r1", "back");
  view.unmount();
});

it("Tab and Shift+Tab do not push: Escape from where the cycle stopped returns to where the first chat came from", async () => {
  const view = await bootIn("r1");
  await press("b");
  expect(backScreen(view)).toBe(true);
  await openRow(view, "r1", scout.id);
  await press("Tab");
  expect(chatOf()).toBe(ranger.id);
  await press("Tab");
  expect(chatOf()).toBe(scout.id);
  await act(async () => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Tab",
        shiftKey: true,
        bubbles: true,
      }),
    );
  });
  expect(chatOf()).toBe(ranger.id);
  await press("Escape");
  expectLanded(view, "r1", "back");
  view.unmount();
});

it("a Tab that finds no other agent leaves nothing behind: the next chat the member opens still pushes", async () => {
  const view = await bootIn("r1");
  // Builder is alone in the first room's back room: Tab has nowhere to go.
  await openBackAgent(view, "r1", builder.id);
  await press("Tab");
  expect(chatOf()).toBe(builder.id);
  await openRow(view, "r1", scout.id);
  await press("Escape");
  expect(chatOf()).toBe(builder.id);
  await press("Escape");
  expectLanded(view, "r1", "front");
  // The office is home: the chat's entry went with it.
  expect(window.history.state).toEqual(LOAD_ENTRY);
  view.unmount();
});

it("a view whose agent was deleted comes back as no chat: Escape lands on the office it showed, and the entry goes", async () => {
  const view = await bootIn("r1");
  await openRow(view, "r1", scout.id);
  await openRow(view, "r1", ranger.id);
  await act(async () => {
    shimEmit({
      type: "agent_removed",
      agentId: scout.id,
      roomId: scout.roomId,
    } as never);
  });
  expect(chatOf()).toBe(ranger.id);
  await press("Escape");
  expectLanded(view, "r1", "front");
  expect(window.history.state).toEqual(LOAD_ENTRY);
  view.unmount();
});

it("human chats join the trail: Escape from a member's chat returns to the agent's chat it was opened from, and back", async () => {
  setMembers([memberWire("u2", "Ann")]);
  setMemberDms([
    {
      peerId: "u2",
      peerName: "Ann",
      removed: false,
      readPointer: null,
      unread: 0,
      lastAt: 100,
    },
  ]);
  const view = await bootIn("r1");
  await openRow(view, "r1", scout.id);
  await click(
    view.container.querySelector(
      'nav[data-chat-sidebar] button[data-sidebar-member="u2"]',
    ),
  );
  expect(humanChat(view)).not.toBeNull();
  const ann = humanChat(view);
  await openRow(view, "r1", ranger.id);
  await press("Escape");
  expect(humanChat(view)).toBe(ann);
  await press("Escape");
  expect(humanChat(view)).toBeNull();
  expect(chatOf()).toBe(scout.id);
  await press("Escape");
  expectLanded(view, "r1", "front");
  view.unmount();
});
