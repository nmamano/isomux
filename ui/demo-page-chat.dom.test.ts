// The site chat on the public demo's own page, ui/demo.html (task d1d69693):
// there for a visitor of /demo and not when another page embeds the demo, in the
// office's language, and its button only over the office. The test runs the
// page's scripts in the browser's order, and the page's styles on the real App.
// The button's place is not covered: happy-dom lays out nothing.

import { afterEach, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { boot, chatOpen, openFirstDesk, setUpChatSidebarTests } =
  await import("./test-support/chat-sidebar-fixture.tsx");
const { clickRoom, overview, withReducedMotion } =
  await import("./test-support/overview-fixture.ts");
const { DEMO_FEATURES } = await import("../shared/features.ts");
const { SUPPORTED_LANGUAGES } = await import("../shared/languages.ts");

setUpChatSidebarTests();

const file = (path: string) =>
  readFileSync(join(import.meta.dir, "..", path), "utf8");
const PAGE = file("ui/demo.html");
const SCRIPT = /<script\b([^>]*)>([^]*?)<\/script>/g;

const button = () => document.querySelector<HTMLElement>(".chat-btn");

let put: Element[] = [];
afterEach(() => {
  for (const el of put) el.remove();
  put = [];
  document.documentElement.lang = "";
  Reflect.deleteProperty(navigator, "language");
  for (const name of Object.keys(window))
    if (name.startsWith("__chat")) Reflect.deleteProperty(window, name);
});

/** Opens the page at an address: its chat, its styles, then its scripts. */
function openPage(address: string, browserLanguage = "en-US"): void {
  window.history.replaceState(null, "", address);
  Object.defineProperty(navigator, "language", {
    configurable: true,
    value: browserLanguage,
  });
  // Without the scripts and links, which happy-dom tries to load.
  const page = new DOMParser().parseFromString(
    PAGE.replace(SCRIPT, "").replace(/<link\b[^>]*>/g, ""),
    "text/html",
  );
  document.documentElement.lang = page.documentElement.lang;
  const styles = [...page.querySelectorAll("style")].map((s) => s.textContent!);
  if (/<link\b[^>]*href="\/chatbot\.css"/.test(PAGE))
    styles.unshift(file("site/chatbot.css"));
  for (const text of styles) {
    const style = document.createElement("style");
    style.textContent = text;
    document.head.append(style);
    put.push(style);
  }
  const chat = page.querySelector("#chat-widget");
  if (chat) {
    document.body.append(chat);
    put.push(chat);
  }
  const scripts = [...PAGE.matchAll(SCRIPT)];
  for (const [, attributes, text] of scripts)
    if (!attributes.includes("src=")) new Function(text)();
  // Deferred, so after the inline ones.
  if (scripts.some(([, attributes]) => attributes.includes('"/chatbot.js"')))
    new Function(file("site/chatbot.js"))();
}

it("has the chat on its own, and not when a page embeds it", () => {
  openPage("/demo");
  expect(button() !== null).toBe(true);
  for (const el of put) el.remove();
  for (const address of [
    "/demo?embed",
    "/demo?embed&overview=wide&lang=en",
    "/demo?embed&rooms=Dev,Family",
  ]) {
    openPage(address);
    expect([address, document.querySelector("#chat-widget") !== null]).toEqual([
      address,
      false,
    ]);
  }
});

it("speaks the office's language: the address's, else the browser's", () => {
  const label = (address: string, browserLanguage: string) => {
    openPage(address, browserLanguage);
    // The launcher has the same label in Spanish and in Catalan.
    const close = document.querySelector(".chat-close")!;
    const text = close.getAttribute("aria-label");
    for (const el of put) el.remove();
    return text;
  };
  const codes = SUPPORTED_LANGUAGES.map(({ code }) => code);
  const byAddress = codes.map((code) => label(`/demo?lang=${code}`, "fr-FR"));
  expect(new Set(byAddress).size).toBe(codes.length);
  expect(codes.map((code) => label("/demo", `${code}-XX`))).toEqual(byAddress);
  expect(label("/demo", "fr-FR")).toBe(byAddress[codes.indexOf("en")]);
});

it("shows the chat's button over the building and a room, not over a chat", async () => {
  openPage("/demo");
  // A new copy each time: happy-dom keeps the style of an element it has seen.
  const shown = () => {
    const copy = button()!.cloneNode() as HTMLElement;
    button()!.after(copy);
    const { display } = getComputedStyle(copy);
    copy.remove();
    return display !== "none";
  };
  expect(shown()).toBe(false);
  const view = await boot({ ...DEMO_FEATURES, overviewFirst: true });
  expect([overview(view) !== null, shown()]).toEqual([true, true]);
  // Else the walls rise for a while first.
  await withReducedMotion(() => clickRoom(view, "r1"));
  expect([overview(view) !== null, shown()]).toEqual([false, true]);
  await openFirstDesk(view);
  expect([chatOpen(view), shown()]).toEqual([true, false]);
});
