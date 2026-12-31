// The phone app's first screen (mobile/web/first-screen.ts, task 49e075ad)
// with a fake phone around it: which office opens, what the app keeps, and
// that no end of a request leaves the person stuck.

import { afterEach, expect, it, spyOn } from "bun:test";
import encodeQR from "qr";
import { setUpDomTestFile } from "../../ui/test-support/dom.ts";
import {
  SUPPORTED_LANGUAGES,
  type SupportedLanguageCode,
} from "../../shared/languages.ts";
import type { OfficeAnswer } from "../../shared/office-answer.ts";
import type { HttpResult, OfficeViewEnd, PageStart, Tap } from "./native.ts";
import type { ReportRequest } from "./report.ts";

setUpDomTestFile();
const { translatorFor } = await import("../../shared/i18n/translate.ts");
const { mountFirstScreen, OFFICES_KEY } = await import("./first-screen.ts");
const { CONSENT_KEY, CONSENT_VERSION } = await import("./consent.ts");

const OFFICE = "https://office.example.com";
const OTHER = "https://other.example.com";
const TOKEN = "AbC-1";
const LINK = `${OFFICE}/i/${TOKEN}`;
const THIRD = "https://third.example.com";
const ANAS = { origin: OFFICE, name: "Ana's office" };
const SECOND = { origin: OTHER, name: "The second" };
const NAMELESS = { origin: THIRD, name: null };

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
  consent = "given",
  allowHttp = false,
  language = "en",
  tap = null,
  shared = false,
}: {
  stored?: unknown;
  // What the person tapped before this page came.
  tap?: Tap | null;
  // Whether something that the person shared waits for the first office.
  shared?: boolean;
  // notKept: the phone keeps no yes.
  consent?: "given" | "none" | "notKept";
  allowHttp?: boolean;
  language?: SupportedLanguageCode;
} = {}) {
  const kept = new Map<string, string>();
  if (stored !== undefined)
    kept.set(
      OFFICES_KEY,
      typeof stored === "string" ? stored : JSON.stringify(stored),
    );
  if (consent === "given") kept.set(CONSENT_KEY, CONSENT_VERSION);
  // Everything the app ever wrote, also what it took back.
  const written: string[] = [];
  const looks: Held<string, OfficeAnswer | null>[] = [];
  const opens: Held<{ url: string; origin: string }, OfficeViewEnd>[] = [];
  const starts: Held<null, PageStart>[] = [];
  const closes: Held<null, void>[] = [];
  const forgets: Held<{ origin: string; signOut: boolean }, void>[] = [];
  const requests: Held<ReportRequest, HttpResult>[] = [];
  let leave: (() => void) | null = null;
  let tapped: (() => void) | null = null;
  // The last one is what the phone has for a notification.
  const keptForPhone: unknown[] = [];
  const outside: string[] = [];
  let historyForgotten = 0;
  const root = document.createElement("div");
  document.body.append(root);
  mountFirstScreen(root, {
    native: {
      start() {
        // A long press between the two calls would be lost.
        expect(leave).not.toBeNull();
        return held(starts, null);
      },
      onLeave: (listener) => void (leave = listener),
      closeOffice: () => held(closes, null),
      onTap: (listener) => void (tapped = listener),
      takeTap() {
        const taken = tap;
        tap = null;
        return Promise.resolve(taken);
      },
      keepOffices: (offices) =>
        void keptForPhone.push(structuredClone(offices)),
      hasShare: () => Promise.resolve(shared),
      readCard: (origin) => held(looks, origin),
      request: (options) => held(requests, options),
      openOffice: (office) => held(opens, { ...office }),
      forget: (office) => held(forgets, { ...office }),
      forgetHistory: () => void historyForgotten++,
      openOutside: (url) => void outside.push(url),
    },
    storage: {
      getItem: (key) => kept.get(key) ?? null,
      setItem: (key, value) => {
        if (consent === "notKept" && key === CONSENT_KEY)
          throw new Error("no space");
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
  const control = (action: string, inside: Element = root) =>
    inside.querySelector<HTMLButtonElement>(`[data-action="${action}"]`);
  const press = (action: string, inside?: Element) => {
    const found = control(action, inside);
    if (!found) throw new Error(`no "${action}" at step ${root.dataset.step}`);
    found.click();
  };
  const row = (origin: string) => {
    const found = [...root.querySelectorAll<HTMLElement>("[data-office]")].find(
      (row) => row.dataset.office === origin,
    );
    if (!found) throw new Error(`no row of ${origin}`);
    return found;
  };
  const screen = {
    root,
    looks,
    opens,
    starts,
    closes,
    forgets,
    requests,
    outside,
    written,
    keptForPhone,
    field,
    press,
    control,
    row,
    // What a person reads in each row, from the top.
    rows: () =>
      [...root.querySelectorAll<HTMLElement>("[data-office]")].map((row) => ({
        origin: row.querySelector("[data-origin]")?.textContent,
        name: row.querySelector("[data-name]")?.textContent ?? null,
      })),
    pick: (origin: string) => press("pick", row(origin)),
    // "Remove", and yes to its question.
    remove(origin: string) {
      press("remove", row(origin));
      press("remove-yes", row(origin));
    },
    problem: (origin: string) =>
      row(origin).querySelector<HTMLElement>("[data-problem]")?.dataset
        .problem ?? null,
    step: () => root.dataset.step,
    refusal: () =>
      root.querySelector<HTMLElement>("[data-refusal]")?.dataset.refusal ??
      null,
    name: () => root.querySelector("[data-name]")?.textContent ?? null,
    origin: () => root.querySelector("[data-origin]")?.textContent ?? null,
    // What the app keeps.
    offices: () => {
      const text = kept.get(OFFICES_KEY);
      return text === undefined ? [] : (JSON.parse(text) as unknown);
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
    async begin(answer: PageStart) {
      expect(starts).toHaveLength(1);
      starts[0]!.resolve(answer);
      await settled();
    },
    // The long press on the app's icon, while this page is there.
    async leave() {
      leave!();
      await settled();
    },
    // A tap outside the app, while this page is there.
    async tap(to: Tap) {
      tap = to;
      tapped!();
      await settled();
    },
    // From another app, while this page is there.
    async share() {
      shared = true;
      tapped!();
      await settled();
    },
    // Whether it says where the shared text or files go.
    saysShared: () =>
      root.querySelector<HTMLElement>("[data-shared]")?.hidden === false,
    urls: () => opens.map((open) => open.asked.url),
    // How often the phone was told that Back has nothing to go through.
    historyForgotten: () => historyForgotten,
    // Nobody took the last tap.
    tapWaits: () => tap !== null,
    expectList(...offices: { origin: string; name: string | null }[]) {
      expect([screen.step(), screen.rows()]).toEqual(["offices", offices]);
    },
    // The address field as on a fresh install.
    expectEmptyField() {
      expect([screen.step(), screen.refusal()]).toEqual(["type", null]);
      expect(field().value).toBe("");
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
  expect(app.offices()).toEqual([]);
  app.press("open");
  expect(new URL(app.opens[0]!.asked.url).href).toBe(LINK);
  // The person can end the app now: the view's end never comes.
  expect(app.offices()).toEqual([ANAS]);
  await app.end("closed");
  app.expectList(ANAS);
  // The office's first page: the link is spent.
  app.pick(OFFICE);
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
    // The office answered a moment ago: the next start opens it.
    expect(app.offices()).toEqual([ANAS]);
    app.press("look");
    await app.answer(card("Ana's office"));
    app.press("open");
    expect(app.opens).toHaveLength(2);
    expect(new URL(app.opens[1]!.asked.url).href).toBe(LINK);
    expect(app.written.join("\n")).not.toContain(TOKEN);
  });
}

// ----- the list of offices -----

it("lists the offices, the last opened first, and changes that only at Open", async () => {
  const app = start({ stored: [ANAS, SECOND, NAMELESS] });
  await app.begin("stay");
  app.expectList(ANAS, SECOND, NAMELESS);
  app.press("add");
  app.expectEmptyField();
  // One that is in the list, with a new name.
  await app.find("third.example.com", "The third");
  expect(app.offices()).toEqual([ANAS, SECOND, NAMELESS]);
  app.press("open");
  const third = { origin: THIRD, name: "The third" };
  expect(app.offices()).toEqual([third, ANAS, SECOND]);
  await app.end("closed");
  app.expectList(third, ANAS, SECOND);
  app.pick(SECOND.origin);
  expect(app.opens.at(-1)!.asked.origin).toBe(OTHER);
  expect(new URL(app.opens.at(-1)!.asked.url).href).toBe(`${OTHER}/`);
  await app.end("closed");
  app.expectList(SECOND, third, ANAS);
});

it("leads from the address field back to the list, when there is one", async () => {
  const app = start({ stored: [ANAS] });
  await app.begin("stay");
  app.press("add");
  app.look("my office");
  app.press("offices");
  app.expectList(ANAS);
  expect(start().control("offices")).toBeNull();
});

for (const stored of [[ANAS], [SECOND, ANAS, NAMELESS]]) {
  it(`opens the last office by itself when the person starts the app, with ${stored.length} in the list`, async () => {
    const app = start({ stored });
    // Nothing to tap before it is known why the page starts.
    expect([app.step(), app.root.childElementCount]).toEqual([undefined, 0]);
    await app.begin("open");
    const last = stored[0]!;
    expect([app.step(), app.name(), app.origin()]).toEqual([
      "open",
      last.name,
      last.origin,
    ]);
    expect(app.opens).toHaveLength(1);
    expect(app.opens[0]!.asked.origin).toBe(last.origin);
    expect(new URL(app.opens[0]!.asked.url).href).toBe(`${last.origin}/`);
    // Back from it, it does not open again.
    await app.end("closed");
    app.expectList(...stored);
    expect([app.opens.length, app.starts.length]).toEqual([1, 1]);
  });
}

// Most often the phone's VPN is off: one tap tries again.
for (const [label, reach, order] of [
  ["at the start", (app) => app.begin("open"), [ANAS, SECOND]],
  [
    "from the list",
    async (app) => {
      await app.begin("stay");
      app.pick(OTHER);
    },
    [SECOND, ANAS],
  ],
] satisfies [
  string,
  (app: ReturnType<typeof start>) => Promise<void>,
  { origin: string; name: string }[],
][]) {
  it(`says at its row that an office opened ${label} does not answer`, async () => {
    const app = start({ stored: [ANAS, SECOND] });
    await reach(app);
    const [opened, other] = order;
    await app.end("failed");
    app.expectList(...order);
    expect([app.problem(opened!.origin), app.problem(other!.origin)]).toEqual([
      "unreachable",
      null,
    ]);
    app.pick(opened!.origin);
    expect(app.opens.map((open) => open.asked.origin)).toEqual([
      opened!.origin,
      opened!.origin,
    ]);
    await app.end("closed");
    expect(app.problem(opened!.origin)).toBeNull();
  });
}

// Android makes the first screen again under an open office, or after the
// person left it. A phone that does not say why the page starts is no reason
// to open one either.
for (const [label, finish] of [
  ["came again", (begin) => begin.resolve("stay")],
  ["does not say why it starts", (begin) => begin.reject(new Error("none"))],
  // A long press on the icon of the closed app.
  ["starts for another office", (begin) => begin.resolve("leave")],
] satisfies [string, (begin: Held<null, PageStart>) => void][]) {
  it(`opens no office by itself when the page ${label}`, async () => {
    const app = start({ stored: [ANAS, SECOND] });
    finish(app.starts[0]!);
    await settled();
    app.expectList(ANAS, SECOND);
    expect(app.opens).toHaveLength(0);
  });
}

it("asks before it removes an office, and a no changes nothing", async () => {
  const app = start({ stored: [ANAS, SECOND] });
  await app.begin("stay");
  app.press("remove", app.row(OFFICE));
  // The question names the office, and a tap in its row opens nothing.
  app.expectList(ANAS, SECOND);
  const asking = (origin: string) =>
    ["pick", "remove", "remove-yes", "remove-no"].filter((action) =>
      app.control(action, app.row(origin)),
    );
  expect(asking(OFFICE)).toEqual(["remove-yes", "remove-no"]);
  expect(asking(OTHER)).toEqual(["pick", "remove"]);
  app.press("remove-no", app.row(OFFICE));
  expect(asking(OFFICE)).toEqual(["pick", "remove"]);
  expect(app.forgets).toHaveLength(0);
  expect(app.offices()).toEqual([ANAS, SECOND]);
});

it("removes an office once the phone has forgotten it", async () => {
  const app = start({ stored: [ANAS, SECOND] });
  await app.begin("stay");
  app.remove(OTHER);
  expect(app.forgets.map((forget) => forget.asked)).toEqual([
    { origin: OTHER, signOut: true },
  ]);
  // Not yet: the sign-in may still be here.
  expect(app.offices()).toEqual([ANAS, SECOND]);
  for (const action of ["remove-yes", "remove-no"])
    expect([action, app.control(action, app.row(OTHER))!.disabled]).toEqual([
      action,
      true,
    ]);
  app.forgets[0]!.resolve();
  await settled();
  app.expectList(ANAS);
  expect(app.offices()).toEqual([ANAS]);
  // The last one: as on a fresh install.
  app.remove(OFFICE);
  app.forgets[1]!.resolve();
  await settled();
  app.expectEmptyField();
  expect(app.control("offices")).toBeNull();
  expect(app.offices()).toEqual([]);
});

it("keeps an office that the phone cannot forget, and says so at its row", async () => {
  const app = start({ stored: [ANAS, SECOND] });
  await app.begin("stay");
  app.remove(OFFICE);
  app.forgets[0]!.reject(new Error("a cookie stays"));
  await settled();
  app.expectList(ANAS, SECOND);
  expect([app.problem(OFFICE), app.problem(OTHER)]).toEqual([
    "notRemoved",
    null,
  ]);
  expect(app.offices()).toEqual([ANAS, SECOND]);
  app.remove(OFFICE);
  app.forgets[1]!.resolve();
  await settled();
  app.expectList(SECOND);
});

// Cookies know no port: the sign-in at the other one would go too.
it("keeps the sign-in while another office of the list has the same host, and says which it is", async () => {
  const port = { origin: `${OFFICE}:8443`, name: "Another port" };
  const app = start({ stored: [ANAS, port, SECOND] });
  await app.begin("stay");
  const signsOut = (origin: string) => {
    app.press("remove", app.row(origin));
    return app.row(origin).querySelector("[data-signs-out]") !== null;
  };
  expect(signsOut(OTHER)).toBe(true);
  expect(signsOut(OFFICE)).toBe(false);
  app.press("remove-yes", app.row(OFFICE));
  app.forgets[0]!.resolve();
  await settled();
  // Now it is the only one with this host.
  expect(signsOut(port.origin)).toBe(true);
  app.press("remove-yes", app.row(port.origin));
  expect(app.forgets.map((forget) => forget.asked)).toEqual([
    { origin: OFFICE, signOut: false },
    { origin: port.origin, signOut: true },
  ]);
});

for (const [label, finish, left] of [
  ["is gone", (forget) => forget.resolve(), [NAMELESS, SECOND]],
  [
    "stays",
    (forget) => forget.reject(new Error("no")),
    [NAMELESS, ANAS, SECOND],
  ],
] satisfies [
  string,
  (forget: Held<{ origin: string; signOut: boolean }, void>) => void,
  { origin: string; name: string | null }[],
][]) {
  it(`stays in the office that the person opened before the removed one ${label}`, async () => {
    const app = start({ stored: [ANAS, SECOND, NAMELESS] });
    await app.begin("stay");
    app.remove(OFFICE);
    app.pick(THIRD);
    finish(app.forgets[0]!);
    await settled();
    expect([app.step(), app.origin()]).toEqual(["open", THIRD]);
    expect(app.offices()).toEqual(left);
    await app.end("closed");
    app.expectList(...left);
  });
}

// The phone counts the starts, so it hears of this one too.
for (const [label, finish] of [
  ["open", (begin) => begin.resolve("open")],
  ["leave", (begin) => begin.resolve("leave")],
  ["nothing", (begin) => begin.reject(new Error("none"))],
] satisfies [string, (begin: Held<null, PageStart>) => void][]) {
  it(`shows the address field at once with no office, and keeps the text when the start then says ${label}`, async () => {
    const app = start();
    expect(app.step()).toBe("type");
    app.type("office.exa");
    expect(app.starts).toHaveLength(1);
    finish(app.starts[0]!);
    await settled();
    expect([app.step(), app.field().value]).toEqual(["type", "office.exa"]);
    expect(app.opens).toHaveLength(0);
  });
}

// ----- another address, while an office opens or is open -----

const ends = [
  ["closes", (open) => open.resolve("closed")],
  ["does not load", (open) => open.resolve("failed")],
  ["cannot open", (open) => open.reject(new Error("no"))],
] satisfies [
  string,
  (open: Held<{ url: string; origin: string }, OfficeViewEnd>) => void,
][];

for (const [label, finish] of ends) {
  it(`leads to the list while an office opens, also when that office ${label} later`, async () => {
    const app = start({ stored: [ANAS, SECOND] });
    await app.begin("open");
    app.press("offices");
    app.expectList(ANAS, SECOND);
    expect(app.closes).toHaveLength(1);
    app.press("add");
    app.type("other.exa");
    finish(app.opens[0]!);
    app.closes[0]!.resolve();
    await settled();
    expect([app.step(), app.refusal(), app.field().value]).toEqual([
      "type",
      null,
      "other.exa",
    ]);
    // It is still the last one: a tap by mistake costs one tap.
    expect(app.offices()).toEqual([ANAS, SECOND]);
  });
}

// The phone refuses a second office while the first one still ends.
for (const [label, finish] of [
  ["closes", (close) => close.resolve()],
  ["cannot be closed", (close) => close.reject(new Error("no"))],
] satisfies [string, (close: Held<null, void>) => void][]) {
  it(`opens the next office after the first one, which ${label}`, async () => {
    const app = start({ stored: [ANAS, SECOND] });
    await app.begin("open");
    app.press("offices");
    app.pick(OTHER);
    expect(app.step()).toBe("open");
    await settled();
    expect(app.opens).toHaveLength(1);
    app.opens[0]!.resolve("closed");
    finish(app.closes[0]!);
    await settled();
    expect(app.opens.map((open) => open.asked.origin)).toEqual([OFFICE, OTHER]);
    // The end of the first one is not the end of this one.
    expect([app.step(), app.name()]).toEqual(["open", "The second"]);
    await app.end("closed");
    app.expectList(SECOND, ANAS);
  });
}

for (const [label, leave] of [
  ["the button", (app) => app.press("offices")],
  ["the long press", (app) => app.leave()],
] satisfies [string, (app: ReturnType<typeof start>) => unknown][]) {
  it(`opens no office that the person left with ${label} while it waited for the first one`, async () => {
    const app = start({ stored: [ANAS, SECOND] });
    await app.begin("open");
    app.press("offices");
    app.pick(OTHER);
    await leave(app);
    app.opens[0]!.resolve("closed");
    for (const close of app.closes) close.resolve();
    await settled();
    app.expectList(SECOND, ANAS);
    expect(app.opens).toHaveLength(1);
  });
}

// ----- the long press on the app's icon -----

for (const [step, reach, finish] of [
  ["type", (app) => app.look("my office"), () => {}],
  [
    "looking",
    (app) => app.look("other.example.com"),
    (app) => app.answer(card("The second")),
  ],
  ["found", (app) => app.find("other.example.com"), () => {}],
  [
    "open",
    async (app) => {
      await app.find("other.example.com");
      app.press("open");
    },
    (app) => app.end("closed"),
  ],
] satisfies [
  string,
  (app: ReturnType<typeof start>) => unknown,
  (app: ReturnType<typeof start>) => unknown,
][]) {
  it(`gives the list after the long press at the step "${step}", or the address field with no office`, async () => {
    for (const stored of [undefined, [ANAS]]) {
      const app = start({ stored });
      if (stored) {
        await app.begin("stay");
        app.press("add");
      }
      await reach(app);
      expect(app.step()).toBe(step);
      const kept = app.offices() as { origin: string; name: string | null }[];
      const expectStart = () =>
        kept.length > 0 ? app.expectList(...kept) : app.expectEmptyField();
      await app.leave();
      expectStart();
      // What the step waited for comes late.
      await finish(app);
      expectStart();
      expect(app.offices()).toEqual(kept);
    }
  });
}

it("opens no office when the long press comes before the start is known", async () => {
  const app = start({ stored: [ANAS] });
  await app.leave();
  app.expectList(ANAS);
  await app.begin("open");
  app.expectList(ANAS);
  expect(app.opens).toHaveLength(0);
});

// ----- a tap on a notification -----

// The app's native side writes every origin with its port.
const TAP = { origin: `${OTHER}:443`, path: "/chats/ana?at=2#last" };
const TAPPED = `${OTHER}/chats/ana?at=2#last`;

for (const startsFor of ["open", "stay", "leave"] satisfies PageStart[]) {
  it(`opens the office of the notification that started the app, when the start says ${startsFor}`, async () => {
    const app = start({ stored: [ANAS, SECOND], tap: TAP });
    expect(app.step()).toBeUndefined();
    await app.begin(startsFor);
    expect(app.urls()).toEqual([TAPPED]);
    expect([app.step(), app.name()]).toEqual(["open", "The second"]);
    // It is the last office now, and an old tap opens nothing.
    await app.end("closed");
    app.expectList(SECOND, ANAS);
    expect(app.opens).toHaveLength(1);
  });
}

for (const [step, reach] of [
  ["offices", () => {}],
  ["type", (app) => app.press("add")],
  [
    "found",
    async (app) => {
      app.press("add");
      await app.find("third.example.com");
    },
  ],
  ["write", (app) => app.press("report")],
] satisfies [string, (app: ReturnType<typeof start>) => unknown][]) {
  it(`opens the office of a notification that comes at the step "${step}"`, async () => {
    const app = start({ stored: [ANAS, SECOND] });
    await app.begin("stay");
    await reach(app);
    expect(app.step()).toBe(step);
    await app.tap(TAP);
    expect(app.urls()).toEqual([TAPPED]);
    expect(app.step()).toBe("open");
  });
}

// The office ends first, and its end and the tap come one right after the other.
it("leaves the tap to an open office, and opens the next one once that has ended", async () => {
  const app = start({ stored: [ANAS, SECOND] });
  await app.begin("open");
  await app.tap(TAP);
  expect([app.opens.length, app.tapWaits()]).toEqual([1, true]);
  app.opens[0]!.resolve("closed");
  await settled();
  await app.tap(TAP);
  expect(app.opens.map((open) => open.asked.origin)).toEqual([OFFICE, OTHER]);
});

for (const [label, reach] of [
  ["before the start", async (app) => app.begin("open")],
  [
    "at the list",
    async (app) => {
      await app.begin("stay");
      await app.tap({ origin: `${THIRD}:443`, path: "/" });
    },
  ],
] satisfies [string, (app: ReturnType<typeof start>) => Promise<void>][]) {
  it(`shows the list for a tap ${label} on a notification of an office that is gone`, async () => {
    const app = start({
      stored: [ANAS, SECOND],
      tap: label === "before the start" ? { origin: THIRD, path: "/" } : null,
    });
    await reach(app);
    app.expectList(ANAS, SECOND);
    expect([app.opens.length, app.tapWaits()]).toEqual([0, false]);
  });
}

// The path comes in a message.
for (const path of [
  "//evil.example.com/",
  "https://evil.example.com/",
  "\\\\evil.example.com",
  "javascript:alert(1)",
  `blob:${OTHER}/1`,
  `http://${new URL(OTHER).host}/chats`,
  "https://",
]) {
  it(`opens the start of the office for the path ${path}`, async () => {
    const app = start({ stored: [ANAS, SECOND], tap: { ...TAP, path } });
    await app.begin("open");
    expect(app.urls()).toEqual([`${OTHER}/`]);
  });
}

it("asks for the consent before it opens the office of a notification", async () => {
  const app = start({ stored: [ANAS, SECOND], tap: TAP, consent: "none" });
  await app.begin("open");
  expect([app.step(), app.opens.length]).toEqual(["consent", 0]);
  app.press("agree");
  await settled();
  expect(app.urls()).toEqual([TAPPED]);
});

// ----- a link that the person opens with the app -----

const CARRIES = "https://isomux.com/open#";
const OPENED = { link: CARRIES + encodeURIComponent(LINK) };

for (const [label, stored] of [
  ["a fresh install", undefined],
  ["an app with that office", [ANAS, SECOND]],
] as const) {
  it(`shows the office of a link that starts ${label}, and opens it only after the person's yes`, async () => {
    const app = start({ stored, tap: OPENED });
    await app.begin("open");
    expect([app.step(), app.origin()]).toEqual(["looking", OFFICE]);
    expect(app.looks.map(({ asked }) => asked)).toEqual([OFFICE]);
    await app.answer(card("Ana's office"));
    expect([app.step(), app.name(), app.origin()]).toEqual([
      "found",
      "Ana's office",
      OFFICE,
    ]);
    expect(app.opens).toHaveLength(0);
    app.press("open");
    expect(app.urls()).toEqual([LINK]);
    expect(app.written.join()).not.toContain(TOKEN);
  });
}

it("shows the office of a link that comes while the person looks at another one", async () => {
  const app = start({ stored: [SECOND] });
  await app.begin("stay");
  app.press("add");
  await app.find("third.example.com", "The third");
  await app.tap(OPENED);
  await app.answer(card("Ana's office"));
  expect([app.step(), app.origin(), app.opens.length]).toEqual([
    "found",
    OFFICE,
    0,
  ]);
});

// Any app of the phone can send any address.
for (const link of [
  "https://isomux.com/open",
  `https://evil.example.com/open#${LINK}`,
  "mailto:ana@example.com",
]) {
  it(`starts as usual with ${link}, which carries no link`, async () => {
    const app = start({ stored: [ANAS], tap: { link } });
    await app.begin("open");
    expect([app.urls(), app.looks.length]).toEqual([[`${OFFICE}/`], 0]);

    document.body.replaceChildren();
    const fresh = start({ tap: { link } });
    await fresh.begin("open");
    fresh.expectEmptyField();
  });
}

it("says that a link is no address of an office, and opens nothing", async () => {
  const app = start({ stored: [ANAS], tap: { link: `${CARRIES}my%20office` } });
  await app.begin("open");
  expect([app.step(), app.refusal()]).toEqual(["type", "invalid"]);
  expect([app.looks.length, app.opens.length]).toEqual([0, 0]);
});

it("says that what the person shared goes to the first office, and keeps the address that they typed", async () => {
  const app = start();
  await app.begin("open");
  app.type(OFFICE);
  expect(app.saysShared()).toBe(false);
  await app.share();
  expect([app.saysShared(), app.field().value]).toEqual([true, OFFICE]);

  document.body.replaceChildren();
  const next = start({ shared: true });
  await next.begin("open");
  expect(next.saysShared()).toBe(true);
  await next.find(OFFICE);
  next.press("open");
  expect(next.urls()).toEqual([`${OFFICE}/`]);
});

it("gives the phone the list of offices at the start and at each change", async () => {
  const app = start({ stored: [ANAS] });
  expect(app.keptForPhone).toEqual([[ANAS]]);
  await app.begin("stay");
  app.press("add");
  await app.find("other.example.com", "The second");
  app.press("open");
  await app.end("closed");
  expect(app.keptForPhone.at(-1)).toEqual([SECOND, ANAS]);
  app.remove(OFFICE);
  app.forgets[0]!.resolve();
  await settled();
  expect(app.keptForPhone.at(-1)).toEqual([SECOND]);
});

const HTTP = { origin: "http://localhost:4000", name: null };
for (const [label, stored] of [
  ["broken JSON", "{"],
  ["null", "null"],
  ["another shape", { url: OFFICE }],
  ["no office", []],
  ["an address that is none", [{ origin: "my office", name: null }]],
  ["a script", [{ origin: "javascript:alert(1)", name: null }]],
  ["an http office", [HTTP]],
] as const) {
  it(`starts with the address field when it kept ${label}`, async () => {
    const app = start({ stored });
    app.expectEmptyField();
    await app.begin("open");
    expect(app.opens).toHaveLength(0);
    await app.find("office.example.com");
    app.press("open");
    expect(app.offices()).toEqual([ANAS]);
  });
}

it("hides only the broken ones of the offices that it kept", async () => {
  const app = start({
    stored: [null, HTTP, { name: "No address" }, ANAS, 7, { origin: OTHER }],
  });
  await app.begin("open");
  expect(app.opens.map((open) => open.asked.origin)).toEqual([OFFICE]);
  await app.end("closed");
  app.expectList(ANAS, { origin: OTHER, name: null });
});

it("lists an http office in the test build", async () => {
  const app = start({ stored: [HTTP], allowHttp: true });
  await app.begin("stay");
  app.expectList(HTTP);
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
  app.press("open");
  await app.end("closed");
  app.expectList({ origin: long, name });
  expect(app.root.querySelector("[data-evil]") === null).toBe(true);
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

// ----- consent: before an office opens for the first time -----

// Each way to an office. again: the way to it from where a "Not now" leads.
const ways: {
  label: string;
  stored?: { origin: string; name: string | null }[];
  reach: (app: ReturnType<typeof start>) => Promise<void>;
  again: (app: ReturnType<typeof start>) => void;
  url: string;
  after: { origin: string; name: string | null }[];
}[] = [
  {
    label: "a link that the person typed",
    async reach(app) {
      await app.find(LINK);
      app.press("open");
    },
    again: (app) => app.press("open"),
    url: LINK,
    after: [ANAS],
  },
  {
    label: "a row of the list",
    stored: [ANAS, SECOND],
    async reach(app) {
      await app.begin("stay");
      app.pick(OTHER);
    },
    again: (app) => app.pick(OTHER),
    url: `${OTHER}/`,
    after: [SECOND, ANAS],
  },
  {
    label: "the start of the app",
    stored: [ANAS, SECOND],
    reach: (app) => app.begin("open"),
    again: (app) => app.pick(OFFICE),
    url: `${OFFICE}/`,
    after: [ANAS, SECOND],
  },
];

for (const { label, stored, reach, again, url, after } of ways) {
  it(`asks for the consent before it opens or keeps the office of ${label}, and goes on with that office`, async () => {
    const app = start({ stored, consent: "none" });
    await reach(app);
    expect(app.step()).toBe("consent");
    expect([app.opens.length, app.written]).toEqual([0, []]);
    app.press("agree");
    expect(app.step()).toBe("open");
    expect(app.opens.map((open) => new URL(open.asked.url).href)).toEqual([
      url,
    ]);
    expect(app.offices()).toEqual(after);
    await app.end("closed");
    app.expectList(...after);
    // Once.
    app.pick(after[0]!.origin);
    expect([app.step(), app.opens.length]).toEqual(["open", 2]);
    expect(app.written.join("\n")).not.toContain(TOKEN);
  });

  it(`opens and keeps nothing after "Not now" for the office of ${label}, and asks again`, async () => {
    const app = start({ stored, consent: "none" });
    await reach(app);
    app.press("decline");
    if (stored) {
      app.expectList(...stored);
      for (const { origin } of stored) expect(app.problem(origin)).toBeNull();
    } else
      expect([app.step(), app.name(), app.origin()]).toEqual([
        "found",
        ANAS.name,
        OFFICE,
      ]);
    expect([app.opens.length, app.written]).toEqual([0, []]);
    again(app);
    expect(app.step()).toBe("consent");
    app.press("agree");
    expect(app.opens.map((open) => new URL(open.asked.url).href)).toEqual([
      url,
    ]);
  });

  it(`says where the person came from when the office of ${label} does not load after the consent`, async () => {
    const app = start({ stored, consent: "none" });
    await reach(app);
    app.press("agree");
    await app.end("failed");
    if (stored)
      expect([app.step(), app.problem(after[0]!.origin)]).toEqual([
        "offices",
        "unreachable",
      ]);
    else
      expect([app.step(), app.refusal(), app.field().value]).toEqual([
        "type",
        "unreachable",
        LINK,
      ]);
  });

  it(`opens no office of ${label} when the long press comes at the consent`, async () => {
    const app = start({ stored, consent: "none" });
    await reach(app);
    await app.leave();
    if (stored) app.expectList(...stored);
    else app.expectEmptyField();
    expect([app.opens.length, app.written]).toEqual([0, []]);
  });
}

it("opens the office after the consent also when the phone cannot keep the yes", async () => {
  const app = start({ stored: [ANAS, SECOND], consent: "notKept" });
  await app.begin("open");
  app.press("agree");
  expect([app.step(), app.opens.length]).toEqual(["open", 1]);
  // The second one waits for the end of the first, also after the consent.
  app.press("offices");
  app.pick(OTHER);
  app.press("agree");
  await settled();
  expect([app.step(), app.opens.length]).toEqual(["open", 1]);
  app.closes[0]!.resolve();
  await settled();
  expect(app.opens.at(-1)!.asked.origin).toBe(OTHER);
});

// ----- Report -----

it("sends a report from the list of offices, and comes back to it", async () => {
  const fresh = start();
  expect(fresh.control("report")).toBeNull();
  const app = start({ stored: [ANAS, SECOND] });
  await app.begin("stay");
  app.press("report");
  expect(app.rows()).toEqual([]);
  const text = () => app.root.querySelector("textarea")!;
  text().value = "It wrote something bad.";
  // The text would be gone: it is the only thing that the person can lose here.
  await app.leave();
  expect(text().value).toBe("It wrote something bad.");
  app.press("send");
  expect(app.requests.map(({ asked }) => asked.data.message)).toEqual([
    "It wrote something bad.",
  ]);
  await app.leave();
  app.requests[0]!.resolve({ status: 200, headers: {}, data: { ok: true } });
  await settled();
  expect(app.root.querySelector("textarea")).toBeNull();
  app.press("close");
  app.expectList(ANAS, SECOND);
});

// The phone's camera: what the page asked for, the code in front of it, and whether
// it is on.
const undo: (() => void)[] = [];
afterEach(() => {
  for (const one of undo.splice(0)) one();
});
function camera() {
  const phone = {
    asks: [] as Held<MediaStreamConstraints | undefined, MediaStream>[],
    sees: null as string | null,
    on: 0,
    // The person's yes to the phone's question.
    async yes() {
      phone.on++;
      const track = { stop: () => void phone.on-- };
      const stream = { getTracks: () => [track] } as unknown as MediaStream;
      phone.asks.at(-1)!.resolve(stream);
      await settled();
    },
    // Some pictures later.
    looks: () => new Promise((resolve) => setTimeout(resolve, 400)),
  };
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: (asked?: MediaStreamConstraints) => held(phone.asks, asked),
    },
  });
  undo.push(() => Reflect.deleteProperty(navigator, "mediaDevices"));
  const { prototype } = HTMLVideoElement;
  for (const [name, value] of [
    ["videoWidth", 1280],
    ["videoHeight", 960],
    // happy-dom takes only a stream of its own.
    ["srcObject", null],
  ] as const) {
    Object.defineProperty(prototype, name, {
      configurable: true,
      writable: true,
      value,
    });
    undo.push(() => Reflect.deleteProperty(prototype, name));
  }
  const spies = [
    spyOn(prototype, "play").mockResolvedValue(),
    spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage() {},
      getImageData: (_x: number, _y: number, width: number, height: number) =>
        picture(phone.sees, width, height),
    } as never),
  ];
  undo.push(...spies.map((spy) => () => spy.mockRestore()));
  return phone;
}

// A grey wall, with this code on a white sheet.
function picture(code: string | null, width: number, height: number) {
  const data = new Uint8ClampedArray(width * height * 4).fill(180);
  const rows = code === null ? [] : encodeQR(code, "raw", { scale: 6 });
  for (const [y, row] of rows.entries())
    for (const [x, dark] of row.entries())
      data.fill(
        dark ? 20 : 250,
        ((y + 40) * width + x + 90) * 4,
        ((y + 40) * width + x + 91) * 4,
      );
  return { data, width, height };
}

it("opens the office of a sign-in code that the camera sees, and keeps no link", async () => {
  const phone = camera();
  const app = start();
  app.press("scan");
  expect(app.step()).toBe("scan");
  // The camera at the back, and no microphone.
  expect(phone.asks[0]!.asked).toEqual({
    video: expect.objectContaining({ facingMode: "environment" }),
  });
  await phone.yes();
  await phone.looks();
  expect([app.step(), phone.on]).toEqual(["scan", 1]);
  phone.sees = LINK;
  await phone.looks();
  expect([app.step(), app.looks.map(({ asked }) => asked), phone.on]).toEqual([
    "looking",
    [OFFICE],
    0,
  ]);
  await app.answer(card("Ana's office"));
  app.press("open");
  expect(app.urls()).toEqual([LINK]);
  expect(app.written.join()).not.toContain(TOKEN);
});

it("says that a code is no address of an office", async () => {
  const phone = camera();
  const app = start();
  app.press("scan");
  phone.sees = "WIFI:S:Cafe;T:WPA;P:secret;;";
  await phone.yes();
  await phone.looks();
  expect([app.step(), app.refusal(), phone.on]).toEqual(["type", "invalid", 0]);
  expect(app.looks).toHaveLength(0);
});

for (const [label, leave, step] of [
  ["Cancel", (app) => app.press("cancel"), "type"],
  ["the long press", (app) => app.leave(), "offices"],
] satisfies [string, (app: ReturnType<typeof start>) => unknown, string][])
  for (const asked of ["before", "after"] as const)
    it(`turns the camera off when ${label} comes ${asked} the phone's yes`, async () => {
      const phone = camera();
      const app = start({ stored: [ANAS] });
      await app.begin("stay");
      app.press("add");
      app.type("other.example");
      app.press("scan");
      if (asked === "after") await phone.yes();
      await leave(app);
      if (asked === "before") await phone.yes();
      phone.sees = LINK;
      await phone.looks();
      expect([app.step(), phone.on, app.looks]).toEqual([step, 0, []]);
      // What the person had typed.
      if (step === "type") expect(app.field().value).toBe("other.example");
    });

it("says that there is no camera, and Cancel still leads back", async () => {
  const phone = camera();
  const app = start();
  app.press("scan");
  phone.asks[0]!.reject(new DOMException("", "NotAllowedError"));
  await settled();
  expect(app.root.querySelector('[role="alert"]')).not.toBeNull();
  expect(app.root.querySelector("video")).toBeNull();
  app.press("cancel");
  app.expectEmptyField();
});

it("offers no scanner in a web view without a camera", () => {
  expect(start().control("scan")).toBeNull();
});

// ----- the demo -----

for (const [label, leave] of [
  ["its button", (app) => app.press("demo-close")],
  // As the browser does it for Back.
  ["Back", () => window.dispatchEvent(new PopStateEvent("popstate"))],
  ["a notification of an office that is gone", (app) => app.tap(TAP)],
] satisfies [string, (app: ReturnType<typeof start>) => unknown][])
  it(`leaves the demo by ${label}, and with it the steps that Back could take`, async () => {
    const steps = window.history.length;
    const app = start();
    await app.begin("open");
    // The test page loads no frame, and says so.
    const says = spyOn(console, "error").mockImplementation(() => {});
    app.press("demo");
    says.mockRestore();
    expect(app.step()).toBe("demo");
    const frame = app.root.querySelector("iframe")!;
    // The build puts it there, and asks nobody for it.
    expect(frame.getAttribute("src")).toBe("demo/index.html");
    // Back leaves the demo, not the app.
    expect(window.history.length).toBe(steps + 1);
    expect(app.historyForgotten()).toBe(0);
    await leave(app);
    app.expectEmptyField();
    expect(app.root.querySelector("iframe")).toBeNull();
    expect(app.historyForgotten()).toBe(1);
  });

it("keeps what the person typed when Back comes with no demo", async () => {
  const app = start();
  await app.begin("open");
  app.type("office.example");
  window.dispatchEvent(new PopStateEvent("popstate"));
  expect(app.field().value).toBe("office.example");
});

it("offers the demo to a person without an office only", async () => {
  const app = start({ stored: [ANAS] });
  await app.begin("stay");
  expect(app.control("demo")).toBeNull();
  app.press("add");
  expect(app.control("demo")).toBeNull();
});
