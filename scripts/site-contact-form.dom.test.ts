// The contact forms on isomux.com (site/enterprise.html and
// site/small-business.html) run one script, site/contact-form.js. The form's
// data-form names it for /api/contact, for the Turnstile widget and for the
// count in Google Analytics: one event with no parameters, only when the
// server accepted the message, and never any of what the visitor typed. Off
// the production host site/analytics.js defines no gtag, and the form still
// sends.
//
// Its texts are in the language of the page. What the API answers is English,
// so a translated page says it in its own words.
//
// The test runs each page's own form markup with the script, with fetch and
// the Turnstile widget stubbed.

import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import contactApi, { CONTACT_LIMITS } from "../api/contact.ts";
import { setUpDomTestFile } from "../ui/test-support/dom.ts";

setUpDomTestFile();

const SITE = join(import.meta.dir, "..", "site");
const SCRIPT = readFileSync(join(SITE, "contact-form.js"), "utf8");

type Form = { file: string; form: string; event: string; who: string };
const ENTERPRISE: Form = {
  file: "enterprise.html",
  form: "enterprise",
  event: "enterprise_contact_sent",
  who: "company",
};
const SMALL_BUSINESS: Form = {
  file: "small-business.html",
  form: "small-business",
  event: "small_business_contact_sent",
  who: "name",
};
const TRANSLATED: Form[] = ["es", "ca", "zh"].map((language) => ({
  ...SMALL_BUSINESS,
  file: `${language}/small-business.html`,
}));

type Win = typeof window & {
  dataLayer?: ArrayLike<unknown>[];
  gtag?: (...args: unknown[]) => void;
  turnstile?: unknown;
  onContactTurnstile?: () => void;
  onContactTurnstileError?: () => void;
};
const win = window as Win;
const realFetch = globalThis.fetch;
let posts: { url: string; body: unknown }[] = [];
let actions: unknown[] = [];
let botCheckFails: (() => unknown) | null = null;

afterEach(() => {
  globalThis.fetch = realFetch;
  posts = [];
  actions = [];
  botCheckFails = null;
  delete win.dataLayer;
  delete win.gtag;
  delete win.turnstile;
  delete win.onContactTurnstile;
  delete win.onContactTurnstileError;
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("lang");
});

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
}

const contactForm = () =>
  document.querySelector("form.contact-form") as HTMLFormElement;
const button = () => contactForm().querySelector("button")!;
const status = () =>
  document.getElementById("contact-status")?.textContent ?? "";
const accepted = () => Response.json({ ok: true });
const configured = () =>
  Response.json({ turnstileSiteKey: "site-key", startedAt: 1 });

/** Opens the page's form: `config` answers its GET, `answer` its POST. */
function open(
  { file }: Form,
  answer: () => Response | Promise<Response>,
  config: () => Response = configured,
): void {
  const path = join(SITE, file);
  const page = existsSync(path) ? readFileSync(path, "utf8") : "";
  const markup = page.match(
    /<form\s[^>]*class="contact-form"[\s\S]*?<\/form>/,
  )?.[0];
  if (markup === undefined)
    throw new Error(`contact form not found in site/${file}`);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== "POST") return config();
    posts.push({ url: String(input), body: JSON.parse(String(init.body)) });
    return answer();
  }) as typeof fetch;
  let solved: ((token: string) => void) | null = null;
  win.turnstile = {
    render: (
      target: string | Element,
      options: {
        action?: string;
        callback: (t: string) => void;
        "error-callback": () => unknown;
      },
    ) => {
      actions.push(options.action);
      solved = options.callback;
      botCheckFails = options["error-callback"];
      // The real widget keeps its token in an input of the form it sits in.
      const input = document.createElement("input");
      input.type = "hidden";
      input.name = "cf-turnstile-response";
      input.value = "token";
      const place =
        typeof target === "string" ? document.querySelector(target) : target;
      place!.append(input);
      return "widget";
    },
    execute: () => solved?.("token"),
    reset: () => undefined,
  };
  document.documentElement.lang = page.match(/<html\s[^>]*lang="([^"]+)"/)![1];
  document.body.innerHTML = markup;
  new Function(SCRIPT)();
}

/** Fills the form and presses Send. */
async function send({ who }: Form): Promise<void> {
  win.onContactTurnstile!();
  await settle();
  const form = contactForm();
  const values = {
    email: "buyer@example.com",
    [who]: "Example Bakery",
    message: "A private message",
  };
  for (const [name, value] of Object.entries(values))
    (form.elements.namedItem(name) as HTMLInputElement).value = value;
  // The enabling condition: the widget is ready and Send is live.
  expect(button().disabled).toBe(false);
  form.requestSubmit();
  await settle();
}

function defineGtag(): void {
  win.dataLayer = [];
  win.gtag = function () {
    // eslint-disable-next-line prefer-rest-params
    win.dataLayer!.push(arguments);
  };
}
const events = () => (win.dataLayer ?? []).map((entry) => Array.from(entry));

for (const form of [ENTERPRISE, SMALL_BUSINESS, ...TRANSLATED])
  describe(`the contact form of site/${form.file}`, () => {
    it("posts its name and its fields, and asks Turnstile for its own action", async () => {
      open(form, accepted);
      await send(form);
      expect(actions).toEqual([`${form.form}-contact`]);
      expect(posts).toEqual([
        {
          url: "/api/contact",
          body: {
            form: form.form,
            email: "buyer@example.com",
            [form.who]: "Example Bakery",
            message: "A private message",
            website: "",
            startedAt: 1,
            turnstileToken: "token",
          },
        },
      ]);
    });

    it("counts a sent form as one event with no parameters", async () => {
      defineGtag();
      open(form, accepted);
      await send(form);
      // The enabling condition: the form was replaced by the thanks line.
      expect(document.querySelectorAll("textarea").length).toBe(0);
      expect(status()).toContain("buyer@example.com");
      expect(events()).toEqual([["event", form.event]]);
    });
  });

for (const form of [ENTERPRISE, SMALL_BUSINESS])
  describe(`a refusal on site/${form.file}`, () => {
    it("keeps a refused message, goes to the field the server names, and counts nothing", async () => {
      defineGtag();
      open(form, () =>
        Response.json(
          { error: { message: "Refused.", field: form.who } },
          { status: 400 },
        ),
      );
      await send(form);
      expect(posts).toHaveLength(1);
      expect(document.querySelector("textarea")?.value).toBe(
        "A private message",
      );
      expect(status()).toContain("Refused.");
      expect(document.activeElement?.getAttribute("name")).toBe(form.who);
      expect(button().disabled).toBe(false);
      expect(events()).toEqual([]);
    });
  });

describe("site/contact-form.js", () => {
  it("still sends where the site defines no gtag", async () => {
    open(ENTERPRISE, accepted);
    await send(ENTERPRISE);
    expect(posts).toHaveLength(1);
    expect(document.querySelectorAll("textarea").length).toBe(0);
  });

  const outages: [string, () => void][] = [
    [
      "the server has no form",
      () => {
        open(ENTERPRISE, accepted, () => new Response("{}", { status: 503 }));
        win.onContactTurnstile!();
      },
    ],
    [
      "Turnstile does not load",
      () => {
        open(ENTERPRISE, accepted);
        win.onContactTurnstileError!();
      },
    ],
  ];
  for (const [name, start] of outages)
    it(`gives the mail address and keeps Send off when ${name}`, async () => {
      start();
      await settle();
      expect(button().disabled).toBe(true);
      expect(status()).toContain("llc@isomux.com");
    });
});

const MAIL = "llc@isomux.com";
const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const API_ENV = {
  TURNSTILE_SITE_KEY: "site-key",
  TURNSTILE_SECRET_KEY: "secret-key",
  RESEND_API_KEY: "resend-key",
};
let callers = 0;

/** What the real API answers to a message of the small business form. */
async function apiAnswer({
  body = {},
  raw,
  env = API_ENV,
  sent = 1,
  upstream = () => Promise.reject(new TypeError("unreachable")),
}: {
  body?: Record<string, unknown>;
  raw?: string;
  env?: Partial<typeof API_ENV>;
  sent?: number;
  upstream?: (url: string) => Promise<Response>;
}): Promise<Response> {
  const before = Object.keys(API_ENV).map(
    (key) => [key, process.env[key]] as const,
  );
  const fetchBefore = globalThis.fetch;
  const caller = `203.0.113.${++callers}`;
  for (const [key] of before) delete process.env[key];
  Object.assign(process.env, env);
  globalThis.fetch = ((input: RequestInfo | URL) =>
    upstream(String(input))) as typeof fetch;
  try {
    let answer: Response;
    do {
      answer = await contactApi(
        new Request("https://isomux.com/api/contact", {
          method: "POST",
          headers: { "x-forwarded-for": caller },
          body:
            raw ??
            JSON.stringify({
              form: "small-business",
              name: "Example Bakery",
              email: "buyer@example.com",
              message: "A private message",
              website: "",
              startedAt: 1,
              turnstileToken: "token",
              ...body,
            }),
        }),
      );
    } while (--sent > 0);
    return answer;
  } finally {
    globalThis.fetch = fetchBefore;
    for (const [key, value] of before)
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  }
}

type ApiError = { code: string; message: string; field?: string };

/** Each error the API gives a form, by the code and the field it must have. */
const REFUSALS: Record<string, () => Promise<Response>> = {
  "invalid_request name": () => apiAnswer({ body: { name: " " } }),
  "invalid_request email": () => apiAnswer({ body: { email: "a@b" } }),
  "invalid_request message": () => apiAnswer({ body: { message: " " } }),
  "invalid_request form": () => apiAnswer({ body: { form: "other" } }),
  invalid_json: () => apiAnswer({ raw: "{" }),
  request_too_large: () =>
    apiAnswer({ raw: " ".repeat(CONTACT_LIMITS.maxBodyBytes + 1) }),
  rate_limit_exceeded: () => apiAnswer({ sent: 4 }),
  not_configured: () => apiAnswer({ env: {} }),
  verification_failed: () => apiAnswer({ body: { turnstileToken: "" } }),
  verification_unavailable: () => apiAnswer({}),
  send_failed: () =>
    apiAnswer({
      upstream: async (url) =>
        url === SITEVERIFY
          ? Response.json({
              success: true,
              hostname: "isomux.com",
              action: "small-business-contact",
            })
          : new Response("{}", { status: 500 }),
    }),
  a_new_code: async () =>
    Response.json(
      { error: { code: "a_new_code", message: "A new English sentence." } },
      { status: 400 },
    ),
};

/** Sends the page's form, refused with `answer`: the line and the field it shows. */
async function refusal(
  page: Form,
  answer: Response,
): Promise<{ line: string; focused: string | null }> {
  posts = [];
  open(page, () => answer);
  await send(page);
  expect(posts).toHaveLength(1);
  expect(button().disabled).toBe(false);
  const focused = document.activeElement?.getAttribute("name") ?? null;
  return { line: status(), focused };
}

/** The lines a form shows by itself, with no answer of the API in them. */
const OWN_LINES: Record<string, (page: Form) => Promise<string>> = {
  "as it sends": async (page) => {
    open(page, () => new Promise<Response>(() => {}));
    await send(page);
    return status();
  },
  "after a sent message": async (page) => {
    open(page, accepted);
    await send(page);
    return status();
  },
  "when the server has no form": async (page) => {
    open(page, accepted, () => new Response("{}", { status: 503 }));
    await settle();
    return status();
  },
  "when the connection drops": async (page) => {
    open(page, () => Promise.reject(new TypeError("offline")));
    await send(page);
    return status();
  },
  "when the bot check fails": async (page) => {
    open(page, accepted);
    win.onContactTurnstile!();
    await settle();
    botCheckFails!();
    return status();
  },
};

const sentences = (line: string) =>
  line.split(/(?<=\.)\s+/).filter((sentence) => /\p{L}/u.test(sentence));

/** Every sentence of `english` that `line` still holds. */
const leftInEnglish = (line: string, english: string) =>
  sentences(english).filter((sentence) => line.includes(sentence));

describe("the texts of site/contact-form.js", () => {
  for (const page of TRANSLATED) {
    for (const [name, show] of Object.entries(OWN_LINES))
      it(`are in the language of site/${page.file} ${name}`, async () => {
        const english = await show(SMALL_BUSINESS);
        const line = await show(page);
        expect(sentences(english).length).toBeGreaterThan(0);
        expect(line.trim()).not.toBe("");
        expect(leftInEnglish(line, english)).toEqual([]);
        // Where to write instead, or where the answer goes.
        const address =
          name === "after a sent message" ? "buyer@example.com" : MAIL;
        if (name !== "as it sends") expect(line).toContain(address);
      });
  }

  for (const [name, refuse] of Object.entries(REFUSALS))
    it(`say a refusal of the API in the language of the page: ${name}`, async () => {
      const answer = await refuse();
      const { error } = (await answer.clone().json()) as { error: ApiError };
      expect([error.code, error.field ?? []].flat().join(" ")).toBe(name);
      // An English page shows the API's own sentence.
      const english = await refusal(SMALL_BUSINESS, answer.clone());
      expect(english.line).toContain(error.message);
      // A field to correct gets the focus; any other refusal, the address.
      const toCorrect = ["name", "email", "message"].includes(
        error.field ?? "",
      );
      for (const page of TRANSLATED) {
        const { line, focused } = await refusal(page, answer.clone());
        expect(line.trim(), page.file).not.toBe("");
        expect(leftInEnglish(line, english.line), page.file).toEqual([]);
        expect(focused, page.file).toBe(toCorrect ? error.field! : null);
        expect(line.includes(MAIL), page.file).toBe(!toCorrect);
      }
    });

  it("tell apart what the visitor can do something about", async () => {
    const answers: Response[] = [];
    for (const name of [
      "invalid_request name",
      "invalid_request email",
      "invalid_request message",
      "rate_limit_exceeded",
      "verification_failed",
      "a_new_code",
    ])
      answers.push(await REFUSALS[name]());
    for (const page of TRANSLATED) {
      const lines = new Set<string>();
      for (const answer of answers)
        lines.add((await refusal(page, answer.clone())).line);
      expect(lines.size, page.file).toBe(answers.length);
    }
  });

  it("differ between the translated pages", async () => {
    const thanks: string[] = [];
    for (const page of TRANSLATED)
      thanks.push(await OWN_LINES["after a sent message"](page));
    expect(new Set(thanks).size).toBe(TRANSLATED.length);
  });

  it("are English in a language the script does not have", async () => {
    const outage = OWN_LINES["when the server has no form"];
    const english = await outage(SMALL_BUSINESS);
    open(SMALL_BUSINESS, accepted);
    document.documentElement.lang = "fr";
    new Function(SCRIPT)();
    win.onContactTurnstileError!();
    expect(status()).toBe(english);
  });
});
