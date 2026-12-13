// The phone Inbox undoes the page scroll iOS leaves after the keyboard
// closes (task 795c3626). The Inbox's header is in flow, so a leftover
// window scroll puts its Close under the phone's opaque top bar, which takes
// the tap. While an answer box has focus the keyboard is up, and iOS's scroll
// keeps that box in view: the Inbox leaves it. The setup is in
// ui/test-support/inbox-fixture.tsx.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, within } = await import("@testing-library/react");
const { en } = await import("../shared/i18n/en.ts");
const { ask, boot, inboxOpen, setAsks, setUpInboxTests } =
  await import("./test-support/inbox-fixture.tsx");
type View = import("./test-support/inbox-fixture.tsx").View;

setUpInboxTests();

// A stand-in visualViewport, a settable window scroll, and a scrollTo that
// records each call and moves the scroll as a browser does.
interface Page {
  view: View;
  scrolls: [number, number][];
  // iOS leaves the window scrolled by `y`; the visual viewport then fires.
  leaveScrolled: (y: number) => Promise<void>;
  // The window is scrolled by `y`, and nothing fires.
  setScroll: (y: number) => void;
}

async function inInbox(width: number, run: (page: Page) => Promise<void>) {
  const saved = ["innerWidth", "scrollX", "scrollY", "scrollTo"].map(
    (key) => [key, Object.getOwnPropertyDescriptor(window, key)] as const,
  );
  const viewport = Object.assign(new EventTarget(), {
    offsetTop: 0,
    offsetLeft: 0,
    height: 800,
    width,
    scale: 1,
  });
  let scrollY = 0;
  const scrolls: [number, number][] = [];
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
  });
  Object.defineProperty(window, "visualViewport", {
    configurable: true,
    value: viewport,
  });
  Object.defineProperty(window, "scrollX", {
    configurable: true,
    get: () => 0,
  });
  Object.defineProperty(window, "scrollY", {
    configurable: true,
    get: () => scrollY,
  });
  Object.defineProperty(window, "scrollTo", {
    configurable: true,
    value: (x: number, y: number) => {
      scrolls.push([x, y]);
      scrollY = y;
    },
  });
  let view: View | undefined;
  try {
    setAsks([ask("q1", "a1")]);
    view = await boot("/inbox/asks");
    // The store reads the width again on a resize, after its 150 ms debounce.
    await act(async () => {
      window.dispatchEvent(new Event("resize"));
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    expect(inboxOpen(view)).toBe(true);
    scrolls.length = 0;
    await run({
      view,
      scrolls,
      leaveScrolled: async (y) => {
        scrollY = y;
        await act(async () => {
          viewport.dispatchEvent(new Event("resize"));
        });
      },
      setScroll: (y) => {
        scrollY = y;
      },
    });
  } finally {
    view?.unmount();
    Reflect.deleteProperty(window, "visualViewport");
    for (const [key, desc] of saved) {
      if (desc) Object.defineProperty(window, key, desc);
      else Reflect.deleteProperty(window, key);
    }
    window.dispatchEvent(new Event("resize"));
  }
}

// The phone layout is on: the header leaves room for the phone's top bar.
const phoneHeader = (view: View) =>
  view.container.querySelector<HTMLElement>("[data-inbox] > div")!.style
    .paddingTop !== "";

const answerBox = (view: View) =>
  view.container.querySelector<HTMLTextAreaElement>('[data-ask="q1"] textarea');

it("on a phone, scrolls the page back to the top when iOS leaves it scrolled and nothing editable has focus", async () => {
  await inInbox(390, async ({ view, scrolls, leaveScrolled }) => {
    expect(phoneHeader(view)).toBe(true);
    // A focused button is not a keyboard: the scroll is undone.
    const close =
      view.container.querySelector<HTMLElement>("[data-page-close]")!;
    close.focus();
    expect(document.activeElement).toBe(close);
    await leaveScrolled(120);
    expect(scrolls).toEqual([[0, 0]]);
    expect(window.scrollY).toBe(0);

    // Not scrolled: no call.
    scrolls.length = 0;
    await leaveScrolled(0);
    expect(scrolls).toEqual([]);
  });
});

it("on a phone, leaves the page scroll while an ask's answer box has focus, and undoes it once the box loses focus", async () => {
  await inInbox(390, async ({ view, scrolls, leaveScrolled }) => {
    expect(phoneHeader(view)).toBe(true);
    const box = answerBox(view);
    expect(box).not.toBeNull();
    box!.focus();
    expect(document.activeElement).toBe(box);
    await leaveScrolled(120);
    expect(scrolls).toEqual([]);

    // The keyboard closes: the box loses focus, then the viewport fires.
    box!.blur();
    expect(document.activeElement).not.toBe(box);
    await leaveScrolled(120);
    expect(scrolls).toEqual([[0, 0]]);
  });
});

it("on a desktop, leaves the page scroll alone", async () => {
  await inInbox(1280, async ({ view, scrolls, leaveScrolled }) => {
    expect(phoneHeader(view)).toBe(false);
    await leaveScrolled(120);
    expect(scrolls).toEqual([]);
  });
});

it("on a phone, stops undoing the page scroll once the Inbox closes", async () => {
  await inInbox(390, async ({ view, scrolls, leaveScrolled }) => {
    expect(phoneHeader(view)).toBe(true);
    await leaveScrolled(120);
    expect(scrolls).toEqual([[0, 0]]);

    await act(async () =>
      fireEvent.click(view.container.querySelector("[data-page-close]")!),
    );
    expect(inboxOpen(view)).toBe(false);
    scrolls.length = 0;
    await leaveScrolled(120);
    expect(scrolls).toEqual([]);
  });
});

it("on a phone, undoes a page scroll left from before the Inbox opened, with no viewport event", async () => {
  await inInbox(390, async ({ view, scrolls, setScroll }) => {
    expect(phoneHeader(view)).toBe(true);
    await act(async () =>
      fireEvent.click(view.container.querySelector("[data-page-close]")!),
    );
    expect(inboxOpen(view)).toBe(false);
    setScroll(120);
    // A phone opens the Inbox from the overflow menu.
    await act(async () => fireEvent.click(view.getByText("⋯")));
    await act(async () =>
      fireEvent.click(
        within(document.body).getByText(en["nav.inbox"]).closest("button")!,
      ),
    );
    expect(inboxOpen(view)).toBe(true);
    expect(scrolls).toEqual([[0, 0]]);
  });
});
