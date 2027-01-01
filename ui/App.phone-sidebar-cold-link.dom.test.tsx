// The phone drawer over a view on a cold link's entry (task 20528e01). The
// link opened the office with nothing of ours under it, so the drawer puts
// one entry of its own on top: Back closes the drawer, and the next Back
// leaves, as it does with no drawer. Every other close takes that entry away
// again, so the link's entry is the last one and shows the view on screen.
// The drawer over the office and over an entry we pushed is in
// ui/App.phone-sidebar-history.dom.test.tsx; the setup in
// ui/test-support/chat-sidebar-fixture.tsx.
//
// The history here is [SITE, the link's entry], and a Back that lands on SITE
// has left the office: in the Android app, the list of offices.

import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent } = await import("@testing-library/react");
const {
  ask,
  bootPhone,
  chatOpen,
  click,
  goBack,
  press,
  resizeWindow,
  scout,
  setAsks,
  setUpChatSidebarTests,
} = await import("./test-support/chat-sidebar-fixture.tsx");
type View = import("./test-support/chat-sidebar-fixture.tsx").View;

setUpChatSidebarTests();

const SITE = { site: true };
let left = false;
// Leaving unloads the page, so the App must not hear this popstate. Added
// before the App mounts, this listener runs first.
const leave = (e: PopStateEvent) => {
  if ((e.state as typeof SITE | null)?.site !== true) return;
  left = true;
  e.stopImmediatePropagation();
};

let backSpy: ReturnType<typeof spyOn>;
// While it is a list, a Back waits in it until the test lands it.
let held: (() => void)[] | null = null;
beforeEach(() => {
  left = false;
  held = null;
  window.addEventListener("popstate", leave);
  // happy-dom fires popstate inside history.back(); a browser fires it later.
  const realBack = window.history.back.bind(window.history);
  backSpy = spyOn(window.history, "back").mockImplementation(() => {
    if (held) held.push(realBack);
    else setTimeout(realBack, 0);
  });
});
afterEach(() => {
  backSpy.mockRestore();
  window.removeEventListener("popstate", leave);
});

const drawer = (view: View) =>
  view.baseElement.querySelector("[data-phone-sidebar]");
const inDrawer = (view: View, selector: string) =>
  view.baseElement.querySelector<HTMLElement>(
    `[data-phone-sidebar] nav[data-chat-sidebar] ${selector}`,
  );
const backdrop = (view: View) =>
  view.baseElement.querySelector("[data-phone-sidebar-backdrop]");
const navRow = (view: View, row: string) =>
  inDrawer(view, `button[data-sidebar-nav="${row}"]`);

/** Load `path` from another page, as a tap on a link or a notification. */
async function follow(path: string): Promise<View> {
  window.history.replaceState(SITE, "", "/");
  window.history.pushState(null, "", "/");
  return bootPhone(undefined, path);
}
/** Scout's chat on a cold link's entry: the link's page, closed onto it. */
async function chatOnLinkEntry(): Promise<View> {
  const view = await follow("/tasks");
  await press("1");
  await press("Escape");
  expect(shown(view)).toEqual(CHAT);
  return view;
}
async function openDrawer(view: View): Promise<void> {
  await click(view.baseElement.querySelector("button[data-show-sidebar]"));
  expect(drawer(view)).not.toBeNull();
}
/** Forward into the drawer's entry, as the App wrote it. happy-dom's
 *  replaceState drops the entries after the current one, which a browser
 *  keeps, so this puts the entry back before it fires the popstate. */
async function goForwardTo(entry: {
  state: unknown;
  path: string;
}): Promise<void> {
  await act(async () => {
    window.history.pushState(entry.state, "", entry.path);
    window.dispatchEvent(new PopStateEvent("popstate", { state: entry.state }));
  });
  await settle();
}
/** Let a deferred history.back() land. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** What the member sees, and the address. */
const shown = (view: View) => ({
  left,
  drawer: drawer(view) !== null,
  chat: chatOpen(view),
  tasks: view.baseElement.querySelector("[data-tasks-page]") !== null,
  path: window.location.pathname,
});
const OFFICE = {
  left: false,
  drawer: false,
  chat: false,
  tasks: false,
  path: "/",
};
const CHAT = { ...OFFICE, chat: true };
const TASKS = { ...OFFICE, tasks: true, path: "/tasks" };

it("from a notification's Inbox link into the agent's chat: Back closes the drawer and the chat stays; the next Back leaves", async () => {
  setAsks([{ ...ask("q1", scout.id), link: `/agents/${scout.id}` }]);
  const view = await follow("/inbox/asks");
  expect(shown(view).path).toBe("/inbox/asks");
  await click(
    view.container.querySelector('[data-ask="q1"] [data-ask-office-link]'),
  );
  expect(shown(view)).toEqual(CHAT);

  await openDrawer(view);
  await goBack();
  expect(shown(view)).toEqual(CHAT);
  await goBack();
  expect(left).toBe(true);
});

it("the backdrop, the hide button and a window that stops being a phone each close the drawer at once and go back exactly once; the next Back leaves", async () => {
  const view = await chatOnLinkEntry();
  const closers: [string, () => Element | null][] = [
    ["backdrop", () => backdrop(view)],
    ["hide", () => inDrawer(view, "button[data-sidebar-collapse]")],
  ];
  const seen: Record<string, unknown> = {};
  for (const [name, find] of closers) {
    await openDrawer(view);
    backSpy.mockClear();
    await act(async () => {
      fireEvent.click(find()!);
    });
    const goneAtOnce = drawer(view) === null;
    await settle();
    seen[name] = {
      goneAtOnce,
      backs: backSpy.mock.calls.length,
      shown: shown(view),
    };
  }
  await openDrawer(view);
  backSpy.mockClear();
  await resizeWindow(1440);
  await settle();
  seen.resize = {
    goneAtOnce: true,
    backs: backSpy.mock.calls.length,
    shown: shown(view),
  };
  const want = { goneAtOnce: true, backs: 1, shown: CHAT };
  expect(seen).toEqual({ backdrop: want, hide: want, resize: want });
  await goBack();
  expect(left).toBe(true);
});

it("a page row puts its page on the link's entry: one step back, the page's address, and the next Back leaves", async () => {
  const view = await chatOnLinkEntry();
  await openDrawer(view);
  backSpy.mockClear();
  await click(navRow(view, "tasks"));
  await settle();
  expect(backSpy.mock.calls.length).toBe(1);
  expect(shown(view)).toEqual(TASKS);
  await goBack();
  expect(left).toBe(true);
});

it("the Office row puts the office on the link's entry; a chat opened from there is one step deeper, as from any office", async () => {
  const view = await chatOnLinkEntry();
  await openDrawer(view);
  backSpy.mockClear();
  await click(navRow(view, "office"));
  await settle();
  expect(backSpy.mock.calls.length).toBe(1);
  expect(shown(view)).toEqual(OFFICE);

  await press("1");
  expect(shown(view)).toEqual(CHAT);
  await goBack();
  expect(shown(view)).toEqual(OFFICE);
  await goBack();
  expect(left).toBe(true);
});

it("after a row, the page's own close replaces the entry and never goes back (ruling 8)", async () => {
  const view = await chatOnLinkEntry();
  await openDrawer(view);
  await click(navRow(view, "tasks"));
  await settle();
  backSpy.mockClear();
  // The page closes onto the chat under it, the chat onto the page it was
  // opened from, and that one onto the office.
  for (const next of [CHAT, TASKS, OFFICE]) {
    await press("Escape");
    await settle();
    expect(shown(view)).toEqual(next);
  }
  expect(backSpy.mock.calls.length).toBe(0);
});

it("a view that changes under the open drawer is the view Back shows, on the link's entry", async () => {
  const view = await chatOnLinkEntry();
  await openDrawer(view);
  await press("t");
  expect(shown(view)).toEqual({ ...TASKS, drawer: true });
  await goBack();
  expect(shown(view)).toEqual(TASKS);

  // Down to the office under the open drawer, by way of the page that the
  // chat was opened from.
  await press("Escape");
  await openDrawer(view);
  for (const next of [TASKS, OFFICE]) {
    await press("Escape");
    expect(shown(view)).toEqual({ ...next, drawer: true });
  }
  await goBack();
  expect(shown(view)).toEqual(OFFICE);
  await goBack();
  expect(left).toBe(true);
});

it("Forward opens the drawer again, over the view that shows now; a Back from there shows that view on the link's entry", async () => {
  const view = await chatOnLinkEntry();
  await openDrawer(view);
  // The drawer's entry stays the drawer's when the view under it changes.
  await press("t");
  const entry = { state: window.history.state, path: window.location.pathname };
  await click(backdrop(view));
  await settle();
  await press("Escape");
  expect(shown(view)).toEqual(CHAT);
  await goForwardTo(entry);
  expect(shown(view)).toEqual({ ...CHAT, drawer: true });
  await goBack();
  expect(shown(view)).toEqual(CHAT);

  // The link's entry holds a page, and the office comes up under the drawer.
  await openDrawer(view);
  await click(navRow(view, "tasks"));
  await settle();
  await goForwardTo(entry);
  for (const next of [TASKS, CHAT, TASKS, OFFICE]) {
    expect(shown(view)).toEqual({ ...next, drawer: true });
    if (next !== OFFICE) await press("Escape");
  }
  await goBack();
  expect(shown(view)).toEqual(OFFICE);
  await goBack();
  expect(left).toBe(true);
});

it("a drawer opened again before the step back has landed still closes with Back", async () => {
  const view = await chatOnLinkEntry();
  await openDrawer(view);
  const waiting: (() => void)[] = (held = []);
  await click(backdrop(view));
  expect(waiting.length).toBe(1);
  await openDrawer(view);
  held = null;
  await act(async () => waiting[0]());
  await settle();
  expect(shown(view)).toEqual({ ...CHAT, drawer: true });
  await goBack();
  expect(shown(view)).toEqual(CHAT);
  await goBack();
  expect(left).toBe(true);
});

it("after a reload with the drawer open, a Back onto the drawer's old entry is the office, not the drawer", async () => {
  const view = await chatOnLinkEntry();
  await openDrawer(view);
  const entry = window.history.state;
  view.unmount();

  // The reload comes back to that entry as the office's, and a chat is
  // pushed on top of it. boot() writes its own state, so the drawer's is put
  // back; with no saved view, the chat opens by a key here.
  window.localStorage.clear();
  const again = await bootPhone();
  window.history.replaceState(entry, "", "/");
  await press("1");
  expect(shown(again)).toEqual(CHAT);
  await goBack();
  expect(window.history.state).toEqual(entry);
  expect(shown(again)).toEqual(OFFICE);
});
