// What ends the read of a previous conversation (task 6291548e): the member
// leaves the agent, from the read or from a page over it, or opens the
// agent's own chat again by name. Then the agent's chat is the live one. A
// page alone keeps the read: ui/App.previous-conversation-chips.dom.test.tsx.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { openPanel } = await import("./test-support/lazy-chat-fixture.tsx");
const {
  A,
  AGENT,
  ASK_ID,
  B,
  bootWithIds,
  chatOpen,
  click,
  deliverAsk,
  openRead,
  readChip,
  readCloses,
  settle,
  setUpPreviousConversationTests,
  shownRead,
  startRead,
} = await import("./test-support/previous-conversation-fixture.tsx");
type View = import("./test-support/previous-conversation-fixture.tsx").View;

setUpPreviousConversationTests();

const inSidebar = (view: View, selector: string) =>
  view.container.querySelector(`nav[data-chat-sidebar] ${selector}`);
const agentRow = (id: string) => `button[data-sidebar-agent="${id}"]`;

// The live chat, with its own entries, and no read over it.
function expectLive(view: View) {
  expect(window.location.pathname).toBe("/");
  expect(shownRead(view)).toBeNull();
  expect(chatOpen(view)).toBe(true);
  expect(view.container.textContent).toContain("content-e1");
}

for (const { name, row } of [
  { name: "another agent", row: agentRow(B.id) },
  { name: "the office", row: 'button[data-sidebar-nav="office"]' },
])
  it(`leaving a page over a loading read for ${name} cancels the read, and the agent's chat is live after`, async () => {
    const { view, socket } = await bootWithIds();
    const open = await startRead(view, socket);
    await click(readChip(view, AGENT.id, ASK_ID));
    expect(window.location.pathname).toBe("/inbox/asks");

    await click(inSidebar(view, row));
    expect(
      readCloses(socket).map((c) => ({
        agentId: c.agentId,
        requestId: c.requestId,
      })),
    ).toEqual([{ agentId: A.id, requestId: open.requestId }]);

    await click(inSidebar(view, agentRow(A.id)));
    expectLive(view);
  });

it("opening the agent's own chat again, from its sidebar row or from the Inbox over the read, shows the live chat", async () => {
  const { view, socket } = await bootWithIds();
  await openRead(view, socket, [AGENT]);
  await click(inSidebar(view, agentRow(A.id)));
  expectLive(view);

  await openRead(view, socket, [AGENT]);
  await click(readChip(view, AGENT.id, ASK_ID));
  // A second ask, so the list under the pinned one names the agent.
  await deliverAsk(socket, "b0b0e0f1");
  await settle();
  await openPanel(view, A.id);
  await click(view.container.querySelector("[data-agent-chat-full]"));
  expectLive(view);
});
