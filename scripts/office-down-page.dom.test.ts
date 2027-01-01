// The script of the page that Caddy shows while the office does not answer
// (task b1fe91a7): it opens the office by itself, and until then keeps the
// page's words and time current. The page around it is tested on a real Caddy
// in office-down-page.test.ts.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../ui/test-support/dom.ts";

setUpDomTestFile();

const { OFFICE_DOWN_SCRIPT } = await import("./office-down-page.ts");

const span = (seconds: number, label: string) =>
  `<main><p id="now">step one</p><span data-elapsed="${seconds}">${label}</span></main>`;
const NEXT = `<!doctype html><html><body><main><p id="now">step two</p><span data-elapsed="600">10:00</span></main></body></html>`;

type Answer =
  | {
      status: number;
      headers?: Record<string, string>;
      body?: string;
      /** Seconds until it comes. */
      late?: number;
    }
  | "redirect"
  | "no network"
  | "never";

const PAGE: Answer = {
  status: 502,
  headers: { "X-Isomux-Page": "down" },
  body: NEXT,
};

function open(answers: Answer[], body = span(83, "1:23")) {
  document.body.innerHTML = body;
  const calls: { url: string; init: RequestInit }[] = [];
  let reloads = 0;
  let clock = 1_000_000;
  const held: { due: number; send: () => void }[] = [];
  const timers: { fn: () => unknown; ms: number; due: number }[] = [];
  const fetchStub = (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    // The last answer stays.
    const answer = answers.length > 1 ? answers.shift()! : answers[0];
    if (answer === "never") return new Promise(() => {});
    if (answer === "no network")
      return Promise.reject(new TypeError("Failed to fetch"));
    const { status, headers, body } =
      answer === "redirect"
        ? { status: 0, headers: undefined, body: "" }
        : answer;
    const response = {
      status,
      ok: status >= 200 && status < 300,
      type: answer === "redirect" ? "opaqueredirect" : "basic",
      headers: new Headers(headers),
      text: () => Promise.resolve(body ?? ""),
    };
    const late = typeof answer === "object" ? answer.late : undefined;
    if (!late) return Promise.resolve(response);
    const due = clock + late * 1000;
    return new Promise((resolve) =>
      held.push({ due, send: () => resolve(response) }),
    );
  };
  // Both clocks the script can read follow the test's.
  const DateStub = class extends Date {
    static now() {
      return clock;
    }
  };
  new Function(
    "document",
    "fetch",
    "location",
    "DOMParser",
    "setInterval",
    "Date",
    "performance",
    OFFICE_DOWN_SCRIPT,
  )(
    document,
    fetchStub,
    { reload: () => void reloads++ },
    DOMParser,
    (fn: () => unknown, ms: number) => timers.push({ fn, ms, due: clock + ms }),
    DateStub,
    { now: () => clock },
  );
  return {
    calls,
    reloads: () => reloads,
    now: () => document.getElementById("now")?.textContent,
    elapsed: () => document.querySelector("[data-elapsed]")?.textContent,
    async wait(seconds: number) {
      for (let i = 0; i < seconds; i++) {
        clock += 1000;
        for (const timer of timers)
          if (timer.due <= clock) {
            timer.due += timer.ms;
            timer.fn();
          }
        for (const one of held) if (one.due <= clock) one.send();
        for (let turn = 0; turn < 10; turn++) await Promise.resolve();
      }
    },
  };
}

describe("the script of the office-down page", () => {
  beforeEach(() => expect(OFFICE_DOWN_SCRIPT).not.toBe(""));

  it("asks for one fixed address every 5 seconds, as a browser asks for a page", async () => {
    const page = open(["no network"]);
    await page.wait(20);
    expect(page.calls.length).toBeGreaterThanOrEqual(4);
    expect(page.calls.length).toBeLessThanOrEqual(5);
    for (const { url, init } of page.calls) {
      // Never the page's own address: an invite link would be used up.
      expect(url).toBe("/__isomux/office-down");
      expect(init.redirect).toBe("manual");
      expect(init.cache).toBe("no-store");
      expect(new Headers(init.headers).get("accept")).toContain("text/html");
    }
  });

  it.each<[string, Answer]>([
    ["a page", { status: 200 }],
    ["a redirect to the sign-in", "redirect"],
    ["not found", { status: 404 }],
    ["not signed in", { status: 401 }],
    ["an error of its own", { status: 500 }],
    [
      "its locked page",
      { status: 503, headers: { "X-Isomux-Locked": "1" }, body: "locked" },
    ],
  ])("opens the office when it answers with %s", async (_, answer) => {
    const page = open([PAGE, answer]);
    await page.wait(5);
    expect(page.reloads()).toBe(0);
    await page.wait(5);
    expect(page.reloads()).toBe(1);
  });

  it.each<[string, Answer]>([
    ["no network", "no network"],
    ["a bare 502", { status: 502 }],
    ["a bare 503", { status: 503 }],
    ["a bare 504", { status: 504 }],
    // Caddy's template failed: the header is there, the page is not.
    [
      "an empty page",
      { status: 502, headers: { "X-Isomux-Page": "down" }, body: "" },
    ],
    ["no answer at all", "never"],
  ])("keeps the page and asks again after %s", async (_, answer) => {
    const page = open([answer, { status: 200 }]);
    await page.wait(5);
    expect(page.reloads()).toBe(0);
    expect(page.now()).toBe("step one");
    await page.wait(5);
    expect(page.reloads()).toBe(1);
  });

  it("follows the update: the new words come in without a reload", async () => {
    const page = open([PAGE]);
    await page.wait(5);
    expect(page.now()).toBe("step two");
    expect(page.reloads()).toBe(0);
  });

  it("keeps the newer words when an older answer comes after them", async () => {
    const page = open([
      { ...PAGE, late: 7 },
      { ...PAGE, body: NEXT.replace("step two", "step three") },
    ]);
    await page.wait(10);
    expect(page.now()).toBe("step three");
    await page.wait(3);
    expect(page.now()).toBe("step three");
  });

  it("ends old tries that hang, and never the newest", async () => {
    const page = open(["never"]);
    await page.wait(60);
    expect(page.calls.length).toBeGreaterThanOrEqual(10);
    const live = page.calls.map(({ init }) => !init.signal?.aborted);
    expect(live.at(-1)).toBe(true);
    expect(live.filter(Boolean).length).toBeLessThanOrEqual(5);
  });

  it("counts the time on from the server's seconds, before and after new words", async () => {
    const page = open([PAGE]);
    expect(page.elapsed()).toBe("1:23");
    await page.wait(2);
    expect(page.elapsed()).toBe("1:25");
    await page.wait(3);
    expect(page.elapsed()).toBe("10:00");
    await page.wait(2);
    expect(page.elapsed()).toBe("10:02");
  });

  it("writes an hour as the office's own screen does", async () => {
    const page = open([
      { ...PAGE, body: NEXT.replace('"600">10:00', '"3599">59:59') },
      "no network",
    ]);
    await page.wait(6);
    expect(page.elapsed()).toBe("1:00:00");
  });

  // The server does not know the visitor's time zone, so it sends the start as
  // a number in a hidden line, after the line to read without a script.
  describe("the line with the time to restart the server", () => {
    const STARTED = Date.UTC(2027, 0, 1, 2, 5, 40) / 1000;
    const main = (started: number | null) =>
      `<main><p>no restart</p>${
        started === null
          ? ""
          : `\n<p hidden data-started="${started}">from <time data-after="0"></time> to <time data-after="1800"></time></p>`
      }</main>`;
    const answer = (started: number | null): Answer => ({
      ...PAGE,
      body: `<!doctype html><html><body>${main(started)}</body></html>`,
    });
    // What a visitor reads. A browser can put a narrow space before "PM".
    const read = () =>
      Array.from(document.querySelectorAll("main p"))
        .filter((p) => !p.closest("[hidden]"))
        .map((p) => (p.textContent ?? "").replace(/\s/g, " "));

    const zone = process.env.TZ;
    beforeEach(() => void (process.env.TZ = "America/New_York"));
    afterEach(() => {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
      document.documentElement.removeAttribute("lang");
    });

    it.each([
      ["en", "from 9:05 PM to 9:35 PM"],
      ["es", "from 21:05 to 21:35"],
    ])(
      "takes the other line's place, with the visitor's times in %s",
      async (language, line) => {
        document.documentElement.lang = language;
        open(["no network"], main(STARTED));
        expect(read()).toEqual([line]);
      },
    );

    it("follows the page: no line, the line, and none again", async () => {
      document.documentElement.lang = "en";
      const page = open(
        [answer(STARTED), answer(STARTED), answer(null)],
        main(null),
      );
      expect(read()).toEqual(["no restart"]);
      for (const lines of [
        ["from 9:05 PM to 9:35 PM"],
        ["from 9:05 PM to 9:35 PM"],
        ["no restart"],
      ]) {
        await page.wait(5);
        expect(read()).toEqual(lines);
      }
    });
  });
});
