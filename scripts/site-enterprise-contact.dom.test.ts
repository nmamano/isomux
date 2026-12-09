// The enterprise contact form on isomux.com (site/enterprise.html) counts a
// sent form in Google Analytics: one event with no parameters, only when the
// server accepted the message, and never any of what the visitor typed. Off
// the production host site/analytics.js defines no gtag, and the form still
// sends.
//
// The test runs the page's own form markup and inline script, with fetch and
// the Turnstile widget stubbed.

import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setUpDomTestFile } from "../ui/test-support/dom.ts";

setUpDomTestFile();

const PAGE = readFileSync(
  join(import.meta.dir, "..", "site", "enterprise.html"),
  "utf8",
);
const SECTION = PAGE.match(/<section id="contact">[\s\S]*?<\/section>/)?.[0];
const SCRIPT = PAGE.match(
  /<script>\s*(\/\/ The contact form[\s\S]*?)<\/script>/,
)?.[1];

type Win = typeof window & {
  dataLayer?: ArrayLike<unknown>[];
  gtag?: (...args: unknown[]) => void;
  turnstile?: unknown;
  onContactTurnstile?: () => void;
  onContactTurnstileError?: () => void;
};
const win = window as Win;
const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  delete win.dataLayer;
  delete win.gtag;
  delete win.turnstile;
  delete win.onContactTurnstile;
  delete win.onContactTurnstileError;
  document.body.innerHTML = "";
});

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
}

/** Opens the form, fills it and presses Send; the server answers `status`. */
async function send(status: number, withGtag: boolean): Promise<string> {
  if (SECTION === undefined || SCRIPT === undefined)
    throw new Error("contact form not found in site/enterprise.html");
  if (withGtag) {
    win.dataLayer = [];
    win.gtag = function () {
      // eslint-disable-next-line prefer-rest-params
      win.dataLayer!.push(arguments);
    };
  }
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) =>
    init?.method === "POST"
      ? Response.json(
          status === 200 ? { ok: true } : { error: { message: "Refused." } },
          { status },
        )
      : Response.json({
          turnstileSiteKey: "site-key",
          startedAt: 1,
        })) as typeof fetch;
  let solved: ((token: string) => void) | null = null;
  win.turnstile = {
    render: (_selector: string, options: { callback: (t: string) => void }) => {
      solved = options.callback;
      return "widget";
    },
    execute: () => solved?.("token"),
    reset: () => undefined,
  };
  document.body.innerHTML = SECTION;
  new Function(SCRIPT)();
  win.onContactTurnstile!();
  await settle();

  const form = document.getElementById("contact-form") as HTMLFormElement;
  (form.elements.namedItem("email") as HTMLInputElement).value =
    "buyer@example.com";
  (form.elements.namedItem("company") as HTMLInputElement).value = "Example Co";
  (form.elements.namedItem("message") as HTMLTextAreaElement).value =
    "A private message";
  // The enabling condition: the widget is ready and Send is live.
  expect(form.querySelector("button")?.disabled).toBe(false);
  form.requestSubmit();
  await settle();
  return document.getElementById("contact-status")?.textContent ?? "";
}

const calls = () => (win.dataLayer ?? []).map((entry) => Array.from(entry));

describe("the enterprise contact form", () => {
  it("counts a sent form as one event with no parameters", async () => {
    const status = await send(200, true);
    // The enabling condition: the form was replaced by the thanks line.
    expect(document.querySelector("textarea")).toBeNull();
    expect(status).toContain("buyer@example.com");
    expect(calls()).toEqual([["event", "enterprise_contact_sent"]]);
  });

  it("counts nothing when the server refused the message", async () => {
    const status = await send(400, true);
    expect(document.querySelector("textarea")?.tagName).toBe("TEXTAREA");
    expect(status).toContain("Refused.");
    expect(calls()).toEqual([]);
  });

  it("still sends where the site defines no gtag", async () => {
    await send(200, false);
    expect(document.querySelector("textarea")).toBeNull();
  });
});
