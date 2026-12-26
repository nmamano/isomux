// An outside link in chat leaves the iPhone Home Screen app for the member's
// browser (task d4ccffb7): iOS opens such a link from a Home Screen web app in
// an in-app view, not in the member's browser. The browser is the member's
// choice of Safari or Chrome (ui/elevator-panel-store.ts), read at the click;
// here it is made. The first tap, which asks for it, is in
// ui/open-in-browser.dom.test.tsx.
// The office's own links stay in the window, which holds the session.
//
// Pins, through the real renderers: chat text (Markdown, its raw HTML and its
// outside image links), the members chat (InlineMarkdown) and an ask's site
// button each send an outside link to the browser on a plain click; the
// office's links, other devices and a click with a modifier keep the default.
// Which click counts is tabled in ui/safari-link.dom.test.ts; the page mounts
// are in ui/linked-image-mount.dom.test.tsx.
//
// The DOM origin is http://localhost/ (ui/test-support/dom.ts).

import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import type { ReactElement } from "react";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { fireEvent, render } = await import("@testing-library/react");
const { ChatLinksToBrowser } = await import("./chat-link-browser.tsx");
const { Markdown } = await import("./Markdown.tsx");
const { InlineMarkdown } = await import("../members-chat/InlineMarkdown.tsx");
const { OutsideLinkButton } = await import("./OutsideLink.tsx");
const { saveFloorBrowser, FLOOR_BROWSER_STORAGE_KEY } =
  await import("../elevator-panel-store.ts");
const { onLanguage } = await import("../test-support/language-fixture.tsx");
const { asDevice, IPHONE_HOME_SCREEN, leavePage } =
  await import("../test-support/ios-home-screen.ts");

const OUT = "https://parking.example/book?day=3";

// Whether the browser would follow the link: read at the window, after every
// listener on the way. The test then stops the navigation itself.
let followed: boolean[] = [];
function recordNavigation(e: Event) {
  if (e.type !== "click") return;
  followed.push(!e.defaultPrevented);
  e.preventDefault();
}

let assigned: string[] = [];
let assign: ReturnType<typeof spyOn>;
let undoDevice: () => void = () => {};
beforeEach(() => {
  followed = [];
  assigned = [];
  window.addEventListener("click", recordNavigation);
  assign = spyOn(window.location, "assign").mockImplementation(
    (url: string | URL) => void assigned.push(String(url)),
  );
  localStorage.setItem(FLOOR_BROWSER_STORAGE_KEY, "safari");
  undoDevice = asDevice(IPHONE_HOME_SCREEN);
});
afterEach(() => {
  leavePage();
  undoDevice();
  assign.mockRestore();
  window.removeEventListener("click", recordNavigation);
  localStorage.removeItem(FLOOR_BROWSER_STORAGE_KEY);
});

function mount(element: ReactElement) {
  return render(
    onLanguage(
      "en",
      <>
        <ChatLinksToBrowser />
        {element}
      </>,
    ),
  );
}

function linkTo(root: HTMLElement, href: string): HTMLAnchorElement {
  const link = [...root.querySelectorAll<HTMLAnchorElement>("a[href]")].find(
    (a) => a.getAttribute("href") === href,
  );
  if (!link) throw new Error(`no link to ${href} rendered`);
  return link;
}

const CHAT = [
  `Book it here: [parking](${OUT}).`,
  "The task is [on the board](/tasks/abc).",
  "The app: [hello](https://hello.localhost/).",
  '<a href="https://raw.example/page">raw link</a>',
  "![photo](https://images.example/p.png)",
].join("\n\n");

describe("ChatLinksToBrowser", () => {
  it("opens an agent's outside link in the chosen browser, not in the window", () => {
    const view = mount(<Markdown content={CHAT} />);
    fireEvent.click(linkTo(view.container, OUT));
    expect(assigned).toEqual(["x-safari-" + OUT]);
    expect(followed).toEqual([false]);
    view.unmount();
  });

  it("uses the choice at the click, not at the mount", () => {
    const view = mount(<Markdown content={CHAT} />);
    const link = linkTo(view.container, OUT);
    saveFloorBrowser("chrome");
    fireEvent.click(link);
    saveFloorBrowser("safari");
    fireEvent.click(link);
    expect(assigned).toEqual([
      "googlechromes://parking.example/book?day=3",
      "x-safari-" + OUT,
    ]);
    view.unmount();
  });

  it("sends raw HTML links and outside image links in chat text too", () => {
    const view = mount(<Markdown content={CHAT} />);
    fireEvent.click(linkTo(view.container, "https://raw.example/page"));
    const image = view.container.querySelector<HTMLAnchorElement>(
      'a[href="https://images.example/p.png"]',
    );
    if (!image) throw new Error("no outside image link rendered");
    fireEvent.click(image);
    expect(assigned).toEqual([
      "x-safari-https://raw.example/page",
      "x-safari-https://images.example/p.png",
    ]);
    expect(followed).toEqual([false, false]);
    view.unmount();
  });

  it("keeps the office's own links and its apps' links in the window", () => {
    const view = mount(<Markdown content={CHAT} />);
    fireEvent.click(linkTo(view.container, "/tasks/abc"));
    fireEvent.click(linkTo(view.container, "https://hello.localhost/"));
    expect(assigned.length).toBe(0);
    expect(followed).toEqual([true, true]);
    view.unmount();
  });

  it("sends an outside link in the members chat", () => {
    const view = mount(<InlineMarkdown content={`See [parking](${OUT})`} />);
    fireEvent.click(linkTo(view.container, OUT));
    expect(assigned).toEqual(["x-safari-" + OUT]);
    expect(followed).toEqual([false]);
    view.unmount();
  });

  it("sends an ask's outside site", () => {
    const view = mount(<OutsideLinkButton link={OUT} style={{}} />);
    const button = view.container.querySelector<HTMLAnchorElement>(
      "a[data-ask-outside-link]",
    );
    if (!button) throw new Error("no site button rendered");
    fireEvent.click(button);
    expect(assigned).toEqual(["x-safari-" + OUT]);
    expect(followed).toEqual([false]);
    view.unmount();
  });

  it("acts under a view that stops clicks from bubbling", () => {
    const view = mount(
      <div onClick={(e) => e.stopPropagation()}>
        <Markdown content={CHAT} />
      </div>,
    );
    const notFollowed = !fireEvent.click(linkTo(view.container, OUT));
    expect(assigned).toEqual(["x-safari-" + OUT]);
    expect(notFollowed).toBe(true);
    view.unmount();
  });

  it("keeps the browser's new tab for a ctrl-click", () => {
    const view = mount(<Markdown content={CHAT} />);
    fireEvent.click(linkTo(view.container, OUT), { ctrlKey: true });
    expect(assigned.length).toBe(0);
    expect(followed).toEqual([true]);
    view.unmount();
  });

  it("leaves links alone outside the Home Screen app", () => {
    undoDevice();
    undoDevice = asDevice({ ...IPHONE_HOME_SCREEN, standalone: false });
    const view = mount(<Markdown content={CHAT} />);
    fireEvent.click(linkTo(view.container, OUT));
    expect(assigned.length).toBe(0);
    expect(followed).toEqual([true]);
    view.unmount();
  });
});
