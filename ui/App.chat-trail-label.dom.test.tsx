// Back from a chat goes where the member came from, and its label says where
// that is (task 68ead740). Here, with the sidebar hidden so the chat shows
// its own Back button: the Inbox through each way back, a chat opened from
// another chat, and a chat whose origin agent was deleted. The sidebar's rows
// and Tab are in ui/App.chat-trail.dom.test.tsx; the setup is in
// ui/test-support/agent-chat-back-fixture.tsx.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const { en } = await import("../shared/i18n/en.ts");
const { shimEmit } = await import("./ws.ts");
const { ask, backbencher, chatOpen, click, faraway, press, setAsks, scout } =
  await import("./test-support/chat-sidebar-fixture.tsx");
const {
  BACK_ROOM_NAME,
  OFFICE_NAME,
  backButton,
  bootOn,
  expectBackNames,
  expectChat,
  expectLanded,
  leave,
  setUpAgentChatBackTests,
} = await import("./test-support/agent-chat-back-fixture.tsx");
type View = import("./test-support/chat-sidebar-fixture.tsx").View;

setUpAgentChatBackTests();

const inboxOpen = (view: View) =>
  view.container.querySelector("[data-inbox]") !== null;
const panelAgent = (view: View) =>
  view.container.querySelector<HTMLSelectElement>(
    "[data-agent-chat-panel] select[data-agent-chat-select]",
  )?.value ?? null;

/** From the Inbox, Faraway's full chat through its chat panel. */
async function openFarawayFromInbox(view: View) {
  expect(inboxOpen(view)).toBe(true);
  await click(
    view.container.querySelector(`[data-asks-agent="${faraway.id}"]`),
  );
  expect(panelAgent(view)).toBe(faraway.id);
  await click(
    view.container.querySelector(
      "[data-agent-chat-panel] button[data-agent-chat-full]",
    ),
  );
  expect(inboxOpen(view)).toBe(false);
}

it("a chat opened from the Inbox names the Inbox; the Back button, Escape and the browser Back each return to it, panel open", async () => {
  setAsks([ask("q1", faraway.id)]);
  const view = await bootOn("r1", null);
  for (const exit of ["button", "escape", "history"] as const) {
    await press("i");
    await openFarawayFromInbox(view);
    expectChat(view, faraway.id, en["nav.inbox"]);
    await leave(view, exit);
    expect(chatOpen(view)).toBe(false);
    expect(inboxOpen(view)).toBe(true);
    expect(panelAgent(view)).toBe(faraway.id);
    expect(window.location.pathname).toBe("/inbox/asks");
    // The panel, then the Inbox, close onto the room the member was in.
    await press("Escape");
    await press("Escape");
    // The Inbox's close steps back through history, whose popstate (put
    // off a tick by the fixture, as a browser does) resets the view.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expectLanded(view, "r1", "front");
  }
  view.unmount();
});

it("a chat opened from the Inbox over another chat names the Inbox, returns to it over that chat, and that chat then names its own origin", async () => {
  setAsks([ask("q1", faraway.id)]);
  const view = await bootOn("r1", null);
  await press("1");
  expectChat(view, scout.id, OFFICE_NAME);
  await press("i");
  await openFarawayFromInbox(view);
  expectChat(view, faraway.id, en["nav.inbox"]);
  await leave(view, "button");
  expect(inboxOpen(view)).toBe(true);
  // The Inbox's Close names the chat under it.
  expect(
    view.container.querySelector("[data-page-close]")?.textContent,
  ).toContain(scout.name);
  await press("Escape");
  await press("Escape");
  expectChat(view, scout.id, OFFICE_NAME);
  await leave(view, "button");
  expectLanded(view, "r1", "front");
  view.unmount();
});

it("a chat opened from a back agent's chat names that agent; with that agent deleted, it names the back screen and returns there", async () => {
  // An ask's link opens Backbencher's chat; Backbencher's own ask links to
  // Faraway's.
  setAsks([
    { ...ask("q1", scout.id), link: `/agents/${backbencher.id}` },
    { ...ask("q2", backbencher.id), link: `/agents/${faraway.id}` },
  ]);
  const view = await bootOn("r1", null);
  await press("i");
  await click(
    view.container.querySelector('[data-ask="q1"] [data-ask-office-link]'),
  );
  expectChat(view, backbencher.id, en["nav.inbox"]);
  await click(
    view.container.querySelector(
      '[data-asks-stack] [data-ask="q2"] [data-ask-office-link]',
    ),
  );
  expectChat(view, faraway.id, backbencher.name);
  // Back once, and the way forward again: the label is the same.
  await leave(view, "escape");
  expectChat(view, backbencher.id, en["nav.inbox"]);
  await click(
    view.container.querySelector(
      '[data-asks-stack] [data-ask="q2"] [data-ask-office-link]',
    ),
  );
  expectChat(view, faraway.id, backbencher.name);
  await act(async () => {
    shimEmit({
      type: "agent_removed",
      agentId: backbencher.id,
      roomId: backbencher.roomId,
    } as never);
  });
  expect(backButton(view)).not.toBeNull();
  expectBackNames(view, BACK_ROOM_NAME);
  await leave(view, "button");
  expectLanded(view, "r2", "back");
  view.unmount();
});
