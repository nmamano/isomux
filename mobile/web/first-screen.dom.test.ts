// The phone app's first screen (mobile/web/first-screen.ts, task 49e075ad)
// with a fake phone around it: which office opens, what the app keeps, and
// that no end of a request leaves the person stuck.

import { afterEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "../../ui/test-support/dom.ts";
import {
  SUPPORTED_LANGUAGES,
  type SupportedLanguageCode,
} from "../../shared/languages.ts";
import type { OfficeAnswer } from "../../shared/office-answer.ts";
import type { OfficeViewEnd } from "./native.ts";

setUpDomTestFile();
const { translatorFor } = await import("../../shared/i18n/translate.ts");
const { mountFirstScreen, OFFICE_KEY } = await import("./first-screen.ts");

const OFFICE = "https://office.example.com";
const OTHER = "https://other.example.com";
const TOKEN = "AbC-1";
const LINK = `${OFFICE}/i/${TOKEN}`;

const card = (name: string | null): OfficeAnswer => ({
  status: 200,
  contentType: "application/json; charset=utf-8",
  locked: null,
  text: JSON.stringify({ isomux: 1, name }),
});

// A request that the test ends when it wants.
interface Held<A, R> {
  asked: A;
  resolve(value: R): void;
  reject(reason: Error): void;
}
function held<A, R>(list: Held<A, R>[], asked: A): Promise<R> {
  const { promise, resolve, reject } = Promise.withResolvers<R>();
  list.push({ asked, resolve, reject });
  return promise;
}

afterEach(() => document.body.replaceChildren());

function start({
  stored,
  allowHttp = false,
  language = "en",
}: {
  stored?: unknown;
  allowHttp?: boolean;
  language?: SupportedLanguageCode;
} = {}) {
  const kept = new Map<string, string>();
  if (stored !== undefined)
    kept.set(
      OFFICE_KEY,
      typeof stored === "string" ? stored : JSON.stringify(stored),
    );
  // Everything the app ever wrote, also what it took back.
  const written: string[] = [];
  const looks: Held<string, OfficeAnswer | null>[] = [];
  const opens: Held<{ url: string; origin: string }, OfficeViewEnd>[] = [];
  const outside: string[] = [];
  const root = document.createElement("div");
  document.body.append(root);
  mountFirstScreen(root, {
    native: {
      readCard: (origin) => held(looks, origin),
      openOffice: (office) => held(opens, { ...office }),
      openOutside: (url) => void outside.push(url),
    },
    storage: {
      getItem: (key) => kept.get(key) ?? null,
      setItem: (key, value) => {
        written.push(key, value);
        kept.set(key, value);
      },
      removeItem: (key) => void kept.delete(key),
    },
    allowHttp,
    t: translatorFor(language).t,
  });
  const field = () => {
    const inputs = root.querySelectorAll("input");
    expect(inputs).toHaveLength(1);
    return inputs[0]!;
  };
  const press = (action: string) => {
    const control = root.querySelector<HTMLElement>(
      `[data-action="${action}"]`,
    );
    if (!control)
      throw new Error(`no "${action}" at step ${root.dataset.step}`);
    control.click();
  };
  const screen = {
    root,
    looks,
    opens,
    outside,
    written,
    field,
    press,
    step: () => root.dataset.step,
    refusal: () =>
      root.querySelector<HTMLElement>("[data-refusal]")?.dataset.refusal ??
      null,
    name: () => root.querySelector("[data-name]")?.textContent ?? null,
    origin: () => root.querySelector("[data-origin]")?.textContent ?? null,
    office: () => {
      const text = kept.get(OFFICE_KEY);
      return text === undefined ? null : (JSON.parse(text) as unknown);
    },
    type(text: string) {
      field().value = text;
      field().dispatchEvent(new Event("input", { bubbles: true }));
    },
    look(text: string) {
      screen.type(text);
      press("look");
    },
    async answer(answer: OfficeAnswer | null, look = looks.at(-1)!) {
      look.resolve(answer);
      await settled();
    },
    async end(end: OfficeViewEnd) {
      opens.at(-1)!.resolve(end);
      await settled();
    },
    async find(text: string, name: string | null = "Ana's office") {
      screen.look(text);
      await screen.answer(card(name));
      expect(screen.step()).toBe("found");
    },
  };
  return screen;
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

for (const [label, answer, name] of [
  ["an office with a name", card("Ana's office"), "Ana's office"],
  ["an office without a name", card(null), null],
  [
    "an office from before the card",
    {
      status: 401,
      contentType: "application/json",
      locked: null,
      text: '{"error":"unauthenticated"}',
    },
    null,
  ],
  [
    "a locked office",
    { status: 503, contentType: "text/html", locked: "1", text: "" },
    null,
  ],
] satisfies [string, OfficeAnswer, string | null][]) {
  it(`shows ${label} before it opens it`, async () => {
    const app = start();
    expect(app.step()).toBe("type");
    app.look("office.example.com");
    expect(app.step()).toBe("looking");
    expect(app.looks.map((look) => look.asked)).toEqual([OFFICE]);
    await app.answer(answer);
    expect(app.step()).toBe("found");
    expect([app.name(), app.origin()]).toEqual([name, OFFICE]);
    // Nothing is opened or kept before the person says so.
    expect([app.opens.length, app.written]).toEqual([0, []]);
    app.press("open");
    expect(app.step()).toBe("open");
    expect(app.opens).toHaveLength(1);
    expect(app.opens[0]!.asked.origin).toBe(OFFICE);
    expect(new URL(app.opens[0]!.asked.url).href).toBe(`${OFFICE}/`);
  });
}

// "Go" on the phone's keyboard submits the form that the field is in.
it("looks for the office on the keyboard's Go", () => {
  const app = start();
  app.type("office.example.com");
  app.field().form!.requestSubmit();
  expect(app.step()).toBe("looking");
  expect(app.looks).toHaveLength(1);
});

for (const [text, refusal] of [
  ["my office", "invalid"],
  ["http://office.example.com", "needsHttps"],
] as const) {
  it(`refuses "${text}" as ${refusal} and asks no server`, async () => {
    const app = start();
    app.look(text);
    expect([app.step(), app.refusal()]).toEqual(["type", refusal]);
    expect(app.looks).toHaveLength(0);
    // The person corrects what they typed.
    expect(app.field().value).toBe(text);
    await app.find("office.example.com");
    expect(app.refusal()).toBeNull();
  });
}

// A translation that writes the value in another way would lose its mark.
for (const [text, refusal, value] of [
  ["my office", "invalid", "office.example.com"],
  ["http://office.example.com", "needsHttps", "https://"],
] as const) {
  it(`marks ${value} in the refusal, in each language, and keeps the sentence`, () => {
    for (const { code } of SUPPORTED_LANGUAGES) {
      const app = start({ language: code });
      app.look(text);
      const line = app.root.querySelector("[data-refusal]")!;
      expect(line.textContent).toBe(
        translatorFor(code).t(`mobile.error.${refusal}`),
      );
      const marked = [...line.children].map((child) => child.textContent);
      expect([code, marked]).toEqual([code, [value]]);
    }
  });
}

const website: OfficeAnswer = {
  status: 200,
  contentType: "text/html",
  locked: null,
  text: "<!doctype html>",
};
for (const [label, refusal, finish] of [
  ["a website that is no office", "notOffice", (look) => look.resolve(website)],
  ["no answer", "unreachable", (look) => look.resolve(null)],
  [
    "a request that breaks",
    "unreachable",
    (look) => look.reject(new Error("no network")),
  ],
] satisfies [
  string,
  string,
  (look: Held<string, OfficeAnswer | null>) => void,
][]) {
  it(`says ${refusal} for ${label}, and a second try works`, async () => {
    const app = start();
    app.look("office.example.com");
    finish(app.looks[0]!);
    await settled();
    expect([app.step(), app.refusal()]).toEqual(["type", refusal]);
    app.press("look");
    expect(app.looks.map((look) => look.asked)).toEqual([OFFICE, OFFICE]);
    await app.answer(card(null));
    expect(app.step()).toBe("found");
  });
}

it("drops an answer that comes after the person went back", async () => {
  const app = start();
  app.look("office.example.com");
  app.press("change");
  expect(app.step()).toBe("type");
  await app.answer(card("Ana's office"));
  expect([app.step(), app.refusal(), app.origin()]).toEqual([
    "type",
    null,
    null,
  ]);
});

for (const late of ["before", "after"] as const) {
  it(`keeps the second office when the first answers ${late} it`, async () => {
    const app = start();
    app.look("office.example.com");
    app.press("change");
    app.look("other.example.com");
    const [first, second] = app.looks;
    if (late === "before") {
      await app.answer(card("The first"), first);
      expect(app.step()).toBe("looking");
    }
    await app.answer(card("The second"), second);
    if (late === "after") await app.answer(card("The first"), first);
    expect([app.step(), app.name(), app.origin()]).toEqual([
      "found",
      "The second",
      OTHER,
    ]);
  });
}

it("keeps the office from the moment it opens, and never the sign-in link", async () => {
  const app = start();
  await app.find(LINK);
  expect(app.office()).toBeNull();
  app.press("open");
  expect(new URL(app.opens[0]!.asked.url).href).toBe(LINK);
  // The person can end the app now: the view's end never comes.
  expect(app.office()).toEqual({ origin: OFFICE, name: "Ana's office" });
  // Back at the office's first page: the link is spent.
  await app.end("closed");
  expect([app.step(), app.name(), app.origin()]).toEqual([
    "found",
    "Ana's office",
    OFFICE,
  ]);
  app.press("open");
  expect(app.opens).toHaveLength(2);
  expect(new URL(app.opens[1]!.asked.url).href).toBe(`${OFFICE}/`);
  expect(app.written.length).toBeGreaterThan(0);
  expect(app.written.join("\n")).not.toContain(TOKEN);
});

for (const [label, finish] of [
  ["does not load", (open) => open.resolve("failed")],
  ["cannot open", (open) => open.reject(new Error("an office is open"))],
] satisfies [
  string,
  (open: Held<{ url: string; origin: string }, OfficeViewEnd>) => void,
][]) {
  it(`tries the same link again after an office that ${label}`, async () => {
    const app = start();
    await app.find(LINK);
    app.press("open");
    finish(app.opens[0]!);
    await settled();
    expect([app.step(), app.refusal()]).toEqual(["type", "unreachable"]);
    // The office answered a moment ago: the next start offers it.
    expect(app.office()).toEqual({ origin: OFFICE, name: "Ana's office" });
    app.press("look");
    await app.answer(card("Ana's office"));
    app.press("open");
    expect(app.opens).toHaveLength(2);
    expect(new URL(app.opens[1]!.asked.url).href).toBe(LINK);
    expect(app.written.join("\n")).not.toContain(TOKEN);
  });
}

it("starts with the office that opened last, and changes it only at Open", async () => {
  const stored = { origin: OFFICE, name: "Ana's office" };
  const app = start({ stored });
  expect([app.step(), app.name(), app.origin()]).toEqual([
    "found",
    "Ana's office",
    OFFICE,
  ]);
  app.press("change");
  expect(app.step()).toBe("type");
  await app.find("other.example.com", null);
  expect(app.office()).toEqual(stored);
  app.press("open");
  expect(app.office()).toEqual({ origin: OTHER, name: null });
});

it("opens the stored office at its first page", () => {
  const app = start({ stored: { origin: OFFICE, name: null } });
  expect([app.step(), app.name()]).toEqual(["found", null]);
  app.press("open");
  expect(app.opens[0]!.asked.origin).toBe(OFFICE);
  expect(new URL(app.opens[0]!.asked.url).href).toBe(`${OFFICE}/`);
});

const HTTP = { origin: "http://localhost:4000", name: null };
for (const [label, stored] of [
  ["broken JSON", "{"],
  ["null", "null"],
  ["another shape", { url: OFFICE }],
  ["an address that is none", { origin: "my office", name: null }],
  ["a script", { origin: "javascript:alert(1)", name: null }],
  ["an http office", HTTP],
] as const) {
  it(`starts with the address field when it kept ${label}`, async () => {
    const app = start({ stored });
    expect([app.step(), app.refusal()]).toEqual(["type", null]);
    await app.find("office.example.com");
  });
}

it("starts with an http office in the test build", () => {
  const app = start({ stored: HTTP, allowHttp: true });
  expect([app.step(), app.origin()]).toEqual(["found", HTTP.origin]);
});

// The name comes from a server that anyone can run.
it("shows an office's name as text, with the whole address beside it", async () => {
  const long = `https://${"isomux.".repeat(20)}example.net`;
  const name = "<b data-evil>isomux.com</b>";
  const app = start();
  await app.find(long, name);
  expect(app.name()).toBe(name);
  expect(app.root.querySelector("[data-evil]") === null).toBe(true);
  expect(app.origin()).toBe(long);
});

it("opens the guide for a person without an office in the phone's browser", () => {
  const app = start();
  // A link that the page follows itself would replace the app's screen.
  let followed = true;
  app.root.addEventListener("click", (event) => {
    followed = !event.defaultPrevented;
  });
  app.press("guide");
  expect(followed).toBe(false);
  expect(app.outside).toHaveLength(1);
  const guide = new URL(app.outside[0]!);
  expect([guide.protocol, guide.hostname]).toEqual(["https:", "isomux.com"]);
  expect(app.step()).toBe("type");
});
