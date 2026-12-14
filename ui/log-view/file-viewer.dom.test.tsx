// A file on the iPhone Home Screen office opens in the office's own viewer,
// with a way back (task dd755695). There, a link to a file on the office host
// opens as a page in the app's window, which has no back button: Nil opened a
// PDF and had to close the app.
//
// Pins, through the real renderers (a file card's chip and a link in chat
// text): a plain click opens the file in a viewer over the office, with the
// file's own name, a frame of the file and a download; Close and Escape take
// the member back; a file the browser cannot draw goes to the share sheet;
// in a Safari tab the link keeps its default. Which click counts is tabled in
// ui/home-screen-file.dom.test.ts.
//
// The DOM origin is http://localhost/ (ui/test-support/dom.ts).

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { ReactElement } from "react";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, render, within } =
  await import("@testing-library/react");
const { HomeScreenFiles } = await import("./file-viewer.tsx");
const { FileViewCard } = await import("./FileViewCard.tsx");
const { Markdown } = await import("./Markdown.tsx");
const { onLanguage } = await import("../test-support/language-fixture.tsx");
const { translatorFor } = await import("../../shared/i18n/translate.ts");
const { asDevice, stubShareSheet, IPHONE_HOME_SCREEN } =
  await import("../test-support/ios-home-screen.ts");
const { resetHomeScreenDownloadCache } =
  await import("../home-screen-download.ts");

const BASE = "http://localhost/";
const CLOSE = translatorFor("en").t("common.close");

const PDF = {
  filename: "1765-ab12.pdf",
  originalName: "Lease 2027.pdf",
  mediaType: "application/pdf",
  size: 2048,
};
const ZIP = {
  filename: "1765-cd34.zip",
  originalName: "photos.zip",
  mediaType: "application/zip",
  size: 4096,
};

// Whether the browser would follow the link: read at the window, after every
// listener on the way. The test then stops the navigation itself.
let followed: boolean[] = [];
function recordNavigation(e: Event) {
  if (e.type !== "click") return;
  followed.push(!e.defaultPrevented);
  e.preventDefault();
}

let undoDevice: () => void = () => {};
beforeEach(() => {
  followed = [];
  window.addEventListener("click", recordNavigation);
  resetHomeScreenDownloadCache();
  undoDevice = asDevice(IPHONE_HOME_SCREEN);
});
afterEach(() => {
  undoDevice();
  window.removeEventListener("click", recordNavigation);
  resetHomeScreenDownloadCache();
});

function mount(element: ReactElement) {
  return render(
    onLanguage(
      "en",
      <>
        <HomeScreenFiles />
        {element}
      </>,
    ),
  );
}

function mountCard() {
  return mount(<FileViewCard attachments={[PDF, ZIP]} agentId="agent-1" />);
}

function chipFor(root: HTMLElement, filename: string): HTMLAnchorElement {
  const chip = [
    ...root.querySelectorAll<HTMLAnchorElement>("a[href]:not([download])"),
  ].find((a) => a.getAttribute("href")?.endsWith(`/${filename}`));
  if (!chip) throw new Error(`no chip for ${filename} rendered`);
  return chip;
}

function viewers(): HTMLElement[] {
  return [...document.body.querySelectorAll<HTMLElement>('[role="dialog"]')];
}

const pathOf = (src: string | null) => {
  const url = new URL(src ?? "", BASE);
  return url.pathname + url.search;
};

describe("HomeScreenFiles", () => {
  it("opens a file card's PDF in the viewer, with its name, a frame and a download", () => {
    const view = mountCard();
    fireEvent.click(chipFor(view.container, PDF.filename));
    expect(followed).toEqual([false]);
    const shown = viewers();
    expect(shown.length).toBe(1);
    // Over the office, not inside the card.
    expect(view.container.contains(shown[0])).toBe(false);
    const frames = shown[0].querySelectorAll("iframe");
    expect(frames.length).toBe(1);
    expect(pathOf(frames[0].getAttribute("src"))).toBe(
      `/api/files/agent-1/${PDF.filename}`,
    );
    expect(shown[0].textContent).toContain(PDF.originalName);
    // The download (on this device, the share sheet: Open in Books, Save to
    // Files) saves the same file under its own name.
    const saves = shown[0].querySelectorAll<HTMLAnchorElement>("a[download]");
    expect(saves.length).toBe(1);
    expect(saves[0].getAttribute("download")).toBe(PDF.originalName);
    expect(new URL(saves[0].getAttribute("href")!, BASE).pathname).toBe(
      `/api/files/agent-1/${PDF.filename}`,
    );
    view.unmount();
  });

  it("goes back to the office on Close", () => {
    const view = mountCard();
    fireEvent.click(chipFor(view.container, PDF.filename));
    expect(viewers().length).toBe(1);
    fireEvent.click(within(viewers()[0]).getByRole("button", { name: CLOSE }));
    expect(viewers().length).toBe(0);
    // The office is still there, and the file opens again.
    fireEvent.click(chipFor(view.container, PDF.filename));
    expect(viewers().length).toBe(1);
    view.unmount();
  });

  it("goes back to the office on Escape", () => {
    const view = mountCard();
    fireEvent.click(chipFor(view.container, PDF.filename));
    expect(viewers().length).toBe(1);
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(viewers().length).toBe(0);
    view.unmount();
  });

  it("opens a file linked in chat text, named by its path", () => {
    const view = mount(
      <Markdown content="The notes: [read them](/api/files/agent-1/notes.txt)." />,
    );
    const link = view.container.querySelector<HTMLAnchorElement>(
      'a[href="/api/files/agent-1/notes.txt"]',
    );
    if (!link) throw new Error("chat did not render the link");
    fireEvent.click(link);
    expect(followed).toEqual([false]);
    const shown = viewers();
    expect(shown.length).toBe(1);
    expect(pathOf(shown[0].querySelector("iframe")!.getAttribute("src"))).toBe(
      "/api/files/agent-1/notes.txt",
    );
    expect(shown[0].textContent).toContain("notes.txt");
    view.unmount();
  });

  it("sends a file the browser cannot draw to the share sheet, under its own name", async () => {
    const sheet = stubShareSheet("zip bytes", "application/zip");
    try {
      const view = mountCard();
      fireEvent.click(chipFor(view.container, ZIP.filename));
      expect(followed).toEqual([false]);
      expect(viewers().length).toBe(0);
      // The fetch starts in the click, so the share sheet can open in it.
      expect(sheet.fetches.map(pathOf)).toEqual([
        `/api/files/agent-1/${ZIP.filename}`,
      ]);
      await act(async () => {
        for (let i = 0; i < 5 && sheet.shares.length === 0; i++)
          await new Promise((r) => setTimeout(r, 0));
      });
      expect(sheet.shares.length).toBe(1);
      expect(sheet.shares[0].files?.map((f) => f.name)).toEqual([
        ZIP.originalName,
      ]);
      view.unmount();
    } finally {
      sheet.undo();
    }
  });

  it("leaves the link to the browser in a Safari tab", () => {
    undoDevice();
    undoDevice = asDevice({ ...IPHONE_HOME_SCREEN, standalone: false });
    const view = mountCard();
    fireEvent.click(chipFor(view.container, PDF.filename));
    expect(followed).toEqual([true]);
    expect(viewers().length).toBe(0);
    view.unmount();
  });
});
