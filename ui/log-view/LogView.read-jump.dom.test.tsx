// The jump-to-bottom button while a previous conversation is open for reading
// (task 2ae6ce1b): it follows the read's own scroll box, and the live chat
// under the read keeps its place and its own button. The live chat's rules:
// LogView.follow-resize.dom.test.tsx. A read that draws late:
// LogView.read-late-draw.dom.test.tsx.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const {
  setUpSessionReadTests,
  END,
  OLDER,
  PAST,
  UP,
  jumpButtons,
  liveChat,
  frames,
  scrollTo,
  mountAtEnd,
  click,
  openRead,
  closeRead,
} = await import("../test-support/session-read-fixture.tsx");

setUpSessionReadTests();

it("a read shows the button when the member scrolls up in it; a press goes to the end of the read", async () => {
  const { view } = await mountAtEnd();
  const { read, scroll } = await openRead(view, liveChat(view));
  expect(jumpButtons(view)).toHaveLength(0);

  await scrollTo(read, scroll, END);
  await scrollTo(read, scroll, UP);
  const buttons = jumpButtons(view);
  expect(buttons).toHaveLength(1);
  // Over the read, which covers the pane.
  expect(Number(buttons[0].style.zIndex)).toBeGreaterThan(
    Number(read.style.zIndex),
  );

  await click(buttons[0]);
  expect(scroll.geometry.scrollTop).toBe(END);
  expect(jumpButtons(view)).toHaveLength(0);

  // The member can leave the end again.
  await scrollTo(read, scroll, END);
  await scrollTo(read, scroll, UP);
  expect(jumpButtons(view)).toHaveLength(1);
});

it("a live chat scrolled up keeps its place and its button under a read", async () => {
  const { view, live, liveScroll } = await mountAtEnd();
  await scrollTo(live, liveScroll, UP);
  expect(jumpButtons(view)).toHaveLength(1);
  liveScroll.writes.length = 0;

  const { read, scroll } = await openRead(view, liveChat(view));
  // The read is at its end, whatever the chat under it does.
  expect(jumpButtons(view)).toHaveLength(0);
  await scrollTo(read, scroll, END);
  await scrollTo(read, scroll, UP);
  await click(jumpButtons(view)[0]);
  expect(scroll.geometry.scrollTop).toBe(END);
  await frames();
  expect(liveScroll.writes).toEqual([]);

  await closeRead(view);
  await frames();
  expect(liveScroll.writes).toEqual([]);
  expect(liveScroll.geometry.scrollTop).toBe(UP);
  const buttons = jumpButtons(view);
  expect(buttons).toHaveLength(1);
  await click(buttons[0]);
  expect(liveScroll.geometry.scrollTop).toBe(END);
  expect(jumpButtons(view)).toHaveLength(0);
});

it("each read starts at its end with no button, also after one the member left scrolled up", async () => {
  const { view } = await mountAtEnd();
  const first = await openRead(view, liveChat(view));
  expect(first.read.dataset.sessionRead).toBe(PAST.sessionId);
  await scrollTo(first.read, first.scroll, END);
  await scrollTo(first.read, first.scroll, UP);
  expect(jumpButtons(view)).toHaveLength(1);

  // The read's own link, to the conversation before it.
  const older = await openRead(view, first.read);
  expect(older.read.dataset.sessionRead).toBe(OLDER.sessionId);
  expect(jumpButtons(view)).toHaveLength(0);
  await scrollTo(older.read, older.scroll, END);
  await scrollTo(older.read, older.scroll, UP);
  expect(jumpButtons(view)).toHaveLength(1);

  // Closed while scrolled up: the live chat, at its end, shows none.
  await closeRead(view);
  expect(jumpButtons(view)).toHaveLength(0);
  await openRead(view, liveChat(view));
  expect(jumpButtons(view)).toHaveLength(0);
});

it("an image that loads late keeps a read at its end, and leaves a member who scrolled up", async () => {
  const { view } = await mountAtEnd();
  const { read, scroll } = await openRead(view, liveChat(view));
  await scrollTo(read, scroll, END);
  const imageLoads = async () => {
    const image = document.createElement("img");
    read.lastElementChild!.appendChild(image);
    // load does not bubble.
    await act(async () => {
      image.dispatchEvent(new Event("load"));
    });
    image.remove();
  };

  scroll.geometry.scrollHeight = 1600;
  await imageLoads();
  expect(scroll.geometry.scrollTop).toBe(1400);
  expect(jumpButtons(view)).toHaveLength(0);

  await scrollTo(read, scroll, UP);
  scroll.geometry.scrollHeight = 2000;
  await imageLoads();
  expect(scroll.geometry.scrollTop).toBe(UP);
  expect(jumpButtons(view)).toHaveLength(1);
});
