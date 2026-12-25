// The two scripts every page of the public site loads - the chat widget
// (site/chatbot.js) and the theme toggle (site/theme-toggle.js) - carry fixed
// labels of their own. They are shared files, not per-language copies, so they
// read the page's `<html lang>` and fall back to English for anything else.
//
// The widget also tells /api/chat which page it is on, and a language copy of
// a page lives under its own directory, so that classification has to see past
// the prefix. It is checked here on the outbound request body, not on the
// button the visitor clicked: the label and the page kind are different facts
// and a test that only reads the label would pass with the kind wrong.
//
// Each script is a browser IIFE, not a module: the test runs the real file in a
// document whose lang and path it sets first, then reads the DOM the script
// produced, or the request it tried to send. No request leaves the process -
// `fetch` is replaced for the duration.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import chatHandler, { CHAT_BUDGET } from "../api/chat.ts";
import { SITE_LANGUAGE_PATH } from "../shared/i18n/site-url.ts";
import { SUPPORTED_LANGUAGES } from "../shared/languages.ts";
import { setUpDomTestFile } from "../ui/test-support/dom.ts";

setUpDomTestFile();

const SITE = join(import.meta.dir, "..", "site");
const CHATBOT = readFileSync(join(SITE, "chatbot.js"), "utf8");
const THEME_TOGGLE = readFileSync(join(SITE, "theme-toggle.js"), "utf8");

// From the office's own tables, so a language added there without labels or a
// page-kind prefix in these scripts goes red here.
const LANGUAGES = SUPPORTED_LANGUAGES.map(({ code }) => code);

type ChatWindow = typeof window & {
  __chatOpen: () => void;
  __chatSend: (text: string) => void;
};

/** Run a site script in this document, after putting the page on `lang`. */
function runOn(lang: string, source: string): void {
  document.documentElement.lang = lang;
  new Function(source)();
}

const realFetch = globalThis.fetch;
beforeEach(() => {
  document.body.innerHTML = '<div id="chat-widget"></div>';
  localStorage.clear();
  history.pushState(null, "", "/");
});
afterEach(() => {
  globalThis.fetch = realFetch;
  // The widget's handlers for its own onclick attributes, on window.
  for (const name of [
    "__chatOpen",
    "__chatClose",
    "__chatSend",
    "__chatSubmit",
    "__chatStarter",
    "__docContext",
  ])
    delete (window as unknown as Record<string, unknown>)[name];
});

function openChat(lang: string): string {
  runOn(lang, CHATBOT);
  (window as ChatWindow).__chatOpen();
  return document.body.innerHTML;
}

function widgetLabels(lang: string): string[] {
  document.body.innerHTML = openChat(lang);
  return [
    document.querySelector(".chat-btn")?.getAttribute("aria-label") ?? "",
    document.querySelector(".chat-header-left")?.textContent ?? "",
    document.querySelector(".chat-close")?.getAttribute("aria-label") ?? "",
    document.querySelector(".chat-send")?.textContent ?? "",
    document.querySelector(".chat-input")?.getAttribute("placeholder") ?? "",
    ...Array.from(
      document.querySelectorAll(".chat-starter-btn"),
      (element) => element.textContent ?? "",
    ),
    document.querySelector(".chat-powered")?.textContent ?? "",
  ];
}

describe("the chat widget's own labels", () => {
  it("renders complete, distinct widgets in every supported language", () => {
    const english = widgetLabels("en");
    expect(english.every(Boolean)).toBe(true);
    for (const lang of LANGUAGES.filter((code) => code !== "en")) {
      const translated = widgetLabels(lang);
      expect(translated.length, lang).toBe(english.length);
      expect(translated.every(Boolean), lang).toBe(true);
      for (const [index, label] of translated.entries())
        expect(label, `${lang} label ${index + 1}`).not.toBe(english[index]);
    }
  });

  it("falls back to the English widget for an unsupported language", () => {
    expect(widgetLabels("fr")).toEqual(widgetLabels("en"));
  });
});

describe("the page kind the widget reports to /api/chat", () => {
  /** Send one message from `pathname` and return what the request carried. */
  async function outbound(
    pathname: string,
    lang: string,
  ): Promise<{ url: string; page: string }> {
    history.pushState(null, "", pathname);
    document.body.innerHTML = '<div id="chat-widget"></div>';
    let sent: { url: string; page: string } | null = null;
    let arrive: () => void = () => {};
    const arrived = new Promise<void>((resolve) => (arrive = resolve));
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      sent = { url: String(url), page: JSON.parse(String(init.body)).page };
      arrive();
      // An empty stream, so the widget's reader finishes instead of throwing.
      return new Response(
        new ReadableStream({ start: (c) => c.close() }),
      ) as Response;
    }) as unknown as typeof fetch;
    runOn(lang, CHATBOT);
    const w = window as ChatWindow;
    w.__chatOpen();
    w.__chatSend("hola");
    await arrived;
    return sent!;
  }

  it("reports the hosted page from every language's copy of it, to /api/chat", async () => {
    for (const lang of LANGUAGES) {
      const path = `${SITE_LANGUAGE_PATH[lang]}/hosted`;
      expect(await outbound(path, lang), path).toEqual({
        url: "/api/chat",
        page: "hosted",
      });
    }
  });

  it("reports the landing from every language's copy of it, and from a docs page", async () => {
    const paths: [string, string][] = [["/docs/hosting", "en"]];
    for (const lang of LANGUAGES) {
      const prefix = SITE_LANGUAGE_PATH[lang];
      paths.push([`${prefix}/`, lang]);
      if (prefix) paths.push([prefix, lang]);
    }
    for (const [path, lang] of paths)
      expect((await outbound(path, lang)).page, path).toBe("main");
  });
});

// A starter is a button that sends its own text. Its onclick must carry the
// text intact whatever quotes it holds (CodeQL js/incomplete-sanitization,
// task 0c5817c2).
describe("the chat widget's starter buttons", () => {
  /** Click starter `index` on a fresh widget; return [label, text sent]. */
  async function clickStarter(
    lang: string,
    onDocPage: boolean,
    index: number,
  ): Promise<[string, unknown] | null> {
    document.body.innerHTML = '<div id="chat-widget"></div>';
    if (onDocPage)
      (window as unknown as { __docContext: string }).__docContext = "A page.";
    let sent: unknown = null;
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      const { messages } = JSON.parse(String(init.body)) as {
        messages: { content: unknown }[];
      };
      sent = messages[messages.length - 1].content;
      return new Response(
        new ReadableStream({ start: (c) => c.close() }),
      ) as Response;
    }) as unknown as typeof fetch;
    runOn(lang, CHATBOT);
    (window as ChatWindow).__chatOpen();
    const buttons =
      document.querySelectorAll<HTMLButtonElement>(".chat-starter-btn");
    if (index >= buttons.length) return null;
    const label = buttons[index].textContent ?? "";
    // happy-dom does not run inline handlers. A browser runs the parsed
    // attribute value as a function body, so this does the same.
    new Function(buttons[index].getAttribute("onclick") ?? "").call(
      buttons[index],
    );
    for (let i = 0; i < 50 && sent === null; i++)
      await new Promise((resolve) => setTimeout(resolve, 0));
    return [label, sent];
  }

  it("sends each starter's own text, in every language, on a doc page and off one", async () => {
    let clicked = 0;
    for (const lang of LANGUAGES)
      for (const onDocPage of [false, true])
        for (let index = 0; ; index++) {
          const result = await clickStarter(lang, onDocPage, index);
          if (!result) break;
          const [label, sent] = result;
          expect(label, `${lang} ${onDocPage} ${index}`).toBeTruthy();
          expect(sent, `${lang} ${onDocPage} ${index}`).toBe(label);
          clicked++;
        }
    // The enabling condition: real buttons were clicked, both lists of
    // every language.
    expect(clicked).toBeGreaterThanOrEqual(LANGUAGES.length * 2 * 3);
  });
});

// A failed answer reaches the widget as api/chat.ts's structured error, and
// the widget words an out-of-credit upstream apart from any other failure.
// The 502 here is the real handler's, built from what Anthropic answered.
describe("the failure the widget shows", () => {
  let nextIp = 0;
  const statuses: number[] = [];

  /** The bot message the widget shows when Anthropic answers `upstream`. */
  async function failureFor(upstream: string): Promise<string> {
    const webhook = process.env.DISCORD_WEBHOOK_URL;
    delete process.env.DISCORD_WEBHOOK_URL;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      if (String(url) !== "/api/chat")
        return new Response(upstream, { status: 400 });
      const headers = new Headers(init.headers);
      headers.set("x-forwarded-for", `192.0.2.${++nextIp}`);
      const res = await chatHandler(
        new Request("https://isomux.com/api/chat", { ...init, headers }),
      );
      statuses.push(res.status);
      return res;
    }) as unknown as typeof fetch;
    try {
      runOn("en", CHATBOT);
      const w = window as ChatWindow;
      w.__chatOpen();
      w.__chatSend("hi");
      for (let i = 0; i < 50 && !document.querySelector(".chat-msg-bot"); i++)
        await new Promise((resolve) => setTimeout(resolve, 0));
      return document.querySelector(".chat-msg-bot")?.textContent ?? "";
    } finally {
      if (webhook !== undefined) process.env.DISCORD_WEBHOOK_URL = webhook;
    }
  }

  it("tells an out-of-credit upstream apart from another failure", async () => {
    const credit = await failureFor("Your credit balance is too low.");
    const other = await failureFor("Overloaded.");
    expect(credit).toBeTruthy();
    expect(other).toBeTruthy();
    // The enabling condition: both answers were the handler's 502.
    expect(statuses).toEqual([502, 502]);
    expect(credit).not.toBe(other);
  });
});

// Past the site's daily ceiling, api/chat.ts refuses every visitor. The widget
// says so in the page's language, points to the docs, and stays usable. The
// refusal here is the real handler's.
describe("the chat widget past the site's daily limit", () => {
  const usdPerDay = CHAT_BUDGET.usdPerDay;
  const webhook = process.env.DISCORD_WEBHOOK_URL;
  let nextIp = 0;
  beforeEach(() => {
    delete process.env.DISCORD_WEBHOOK_URL;
  });
  afterEach(() => {
    CHAT_BUDGET.usdPerDay = usdPerDay;
    if (webhook !== undefined) process.env.DISCORD_WEBHOOK_URL = webhook;
  });

  it("points to the docs in the page's language, and answers again when the limit allows it", async () => {
    const notes: string[] = [];
    for (const lang of LANGUAGES) {
      document.body.innerHTML = '<div id="chat-widget"></div>';
      const sent: unknown[] = [];
      const statuses: number[] = [];
      globalThis.fetch = (async (url: string, init: RequestInit) => {
        if (String(url) !== "/api/chat")
          return new Response(
            `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "An answer." } })}\n\n`,
          );
        sent.push(JSON.parse(String(init.body)).messages);
        const headers = new Headers(init.headers);
        headers.set("x-forwarded-for", `198.51.100.${++nextIp}`);
        const res = await chatHandler(
          new Request("https://isomux.com/api/chat", { ...init, headers }),
        );
        statuses.push(res.status);
        return res;
      }) as unknown as typeof fetch;
      const bots = () => document.querySelectorAll(".chat-msg-bot");
      const say = async (text: string, replies: number) => {
        (window as ChatWindow).__chatSend(text);
        for (let i = 0; i < 100 && bots().length < replies; i++)
          await new Promise((resolve) => setTimeout(resolve, 0));
        // The answer is whole when the widget takes the next message.
        const button = document.querySelector<HTMLButtonElement>(".chat-send")!;
        for (let i = 0; i < 100 && button.disabled; i++)
          await new Promise((resolve) => setTimeout(resolve, 0));
        expect(bots().length, lang).toBe(replies);
        expect(button.disabled, lang).toBe(false);
      };

      runOn(lang, CHATBOT);
      (window as ChatWindow).__chatOpen();
      CHAT_BUDGET.usdPerDay = 0;
      await say("first", 1);
      expect(statuses, lang).toEqual([503]);
      const links = [...bots()[0].querySelectorAll("a")];
      expect(
        links.map((a) => a.getAttribute("href")),
        lang,
      ).toEqual(["https://isomux.com/docs"]);
      notes.push(bots()[0].textContent ?? "");

      CHAT_BUDGET.usdPerDay = usdPerDay;
      await say("second", 2);
      expect(statuses, lang).toEqual([503, 200]);
      expect(bots()[1].textContent, lang).toBe("An answer.");
      // Neither the note nor the question it answered goes to the model.
      expect(sent[1], lang).toEqual([{ role: "user", content: "second" }]);
    }
    expect(new Set(notes).size).toBe(LANGUAGES.length);
  });
});

describe("the theme toggle's own label", () => {
  /** The button's title after a run on `lang` with `saved` in localStorage. */
  function label(lang: string, saved: string | null): string {
    // Each run appends its own button, so start from an empty body or the
    // query keeps answering with the first language's button.
    document.body.innerHTML = "";
    localStorage.clear();
    if (saved) localStorage.setItem("isomux-theme", saved);
    runOn(lang, THEME_TOGGLE);
    const buttons = document.querySelectorAll("button.theme-toggle");
    expect(buttons.length).toBe(1);
    const title = buttons[0].getAttribute("title") ?? "";
    // A screen reader hears the same sentence the tooltip shows.
    expect(buttons[0].getAttribute("aria-label")).toBe(title);
    return title;
  }

  // The button names the mode it would switch TO, so the two halves of the
  // label table are reached by two different saved states. happy-dom's
  // matchMedia answers the light-mode query, so with nothing saved the page is
  // already light and the button offers dark; a saved "dark" is what makes it
  // offer light.
  it("offers dark when the page is light", () => {
    const labels = LANGUAGES.map((lang) => label(lang, "light"));
    expect(labels.every(Boolean)).toBe(true);
    expect(new Set(labels).size).toBe(labels.length);
    expect(label("de", "light")).toBe(labels[0]);
  });

  it("offers light when the page is dark", () => {
    const labels = LANGUAGES.map((lang) => label(lang, "dark"));
    expect(labels.every(Boolean)).toBe(true);
    expect(new Set(labels).size).toBe(labels.length);
    expect(label("de", "dark")).toBe(labels[0]);
  });

  it("follows the system when nothing is saved", () => {
    expect(label("ca", null)).toBe(label("ca", "light"));
  });

  // The dark side stores the app's default dark theme, so the embedded /demo
  // iframe shows the same palette; the light side stores "light".
  it("stores dark for dark and light for light", () => {
    document.body.innerHTML = "";
    localStorage.clear();
    localStorage.setItem("isomux-theme", "light");
    runOn("en", THEME_TOGGLE);
    const btn = document.querySelector<HTMLButtonElement>(
      "button.theme-toggle",
    )!;
    btn.click();
    expect(localStorage.getItem("isomux-theme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme-mode")).toBe(
      "dark",
    );
    btn.click();
    expect(localStorage.getItem("isomux-theme")).toBe("light");
  });
});
