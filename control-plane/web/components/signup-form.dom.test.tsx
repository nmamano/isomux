// What the signup form posts, and what its name field does with the text a
// person types: the rule itself is in office-name.test.ts.
//
// happy-dom is registered in this file's body and removed when it ends: the
// rest of the suite shares this process and needs Bun's own globals. Every
// module that touches the DOM is loaded after registration.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { PlainMessageKey } from "../lib/i18n/translate";
import type { SupportedLanguageCode as Language } from "../lib/i18n/languages";

GlobalRegistrator.register({ url: "https://storefront.example.com/signup" });
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement } = await import("react");
const { createRoot, hydrateRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { SignupForm } = await import("./signup-form");
const { captureSignupSource, SIGNUP_SOURCE_TTL_MS } =
  await import("../lib/signup-source");
const { translatorFor } = await import("../lib/i18n/translate");

const realFetch = globalThis.fetch;
afterAll(async () => {
  globalThis.fetch = realFetch;
  await GlobalRegistrator.unregister();
});

interface Post {
  url: string;
  method: string;
  headers: [string, string][];
  body: FormData;
}
let posts: Post[] = [];

// Every request is refused, so the form stays on the page.
const REFUSED: Record<string, unknown> = { ok: false, reason: "refused" };
let answer: () => Response | Promise<Response> = () => refusal(REFUSED);
function refusal(body: Record<string, unknown>): Response {
  return Response.json(body, { status: 400 });
}
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  posts.push({
    url:
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    method: init?.method ?? "GET",
    headers: [...new Headers(init?.headers).entries()],
    body: init?.body as FormData,
  });
  return answer();
}) as typeof fetch;

let container: HTMLElement;
let root: ReturnType<typeof createRoot> | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  posts = [];
  answer = () => refusal(REFUSED);
});

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

type FormProps = Parameters<typeof SignupForm>[0];

function form(over: Partial<FormProps> = {}) {
  return createElement(SignupForm, {
    language: "en",
    domain: "test.isomux.app",
    initialName: "acme",
    plans: [
      {
        id: "office",
        label: "Entry",
        specification: "4 vCPU",
        customerPrice: null,
      },
      {
        id: "poweruser",
        label: "Poweruser",
        specification: "8 vCPU",
        customerPrice: null,
      },
    ],
    ...over,
  });
}

async function render(over: Partial<FormProps> = {}): Promise<void> {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(form(over));
  });
}

function button(selector: string): HTMLButtonElement {
  return container.querySelector(selector) as HTMLButtonElement;
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.click();
  });
  await settle();
}

test("submit posts the name, the plan and the code, and no key", async () => {
  await render();
  await click(button('[data-testid="signup-submit"]'));
  expect(posts.length).toBe(1);
  const [post] = posts;
  expect([post.method, post.url]).toEqual(["POST", "/api/signup"]);
  expect(post.body.get("officeName")).toBe("acme");
  expect([...post.body.keys()].sort()).toEqual([
    "couponId",
    "officeName",
    "plan",
    "signupIntent",
  ]);
});

// The signup source (task 8a12ba81): a page of this app stored it when the
// visitor arrived, and the submit posts it with the reservation. An expired one
// is not posted: the 30-day window is the promise on the privacy page.
async function submitWithStoredSource(capturedAt: number): Promise<Post> {
  captureSignupSource(
    "https://storefront.example.com/?utm_source=newsletter&utm_campaign=launch-week" +
      "&ref_host=t.co&landing_path=%2Fblog%2Fhosted",
    "",
    localStorage,
    capturedAt,
  );
  try {
    await render();
    await click(button('[data-testid="signup-submit"]'));
  } finally {
    localStorage.clear();
  }
  expect(posts.length).toBe(1);
  return posts[0];
}

test("submit posts the stored signup source", async () => {
  const post = await submitWithStoredSource(Date.now());
  expect(
    ["utm_source", "utm_campaign", "ref_host", "landing_path"].map((key) =>
      post.body.get(key),
    ),
  ).toEqual(["newsletter", "launch-week", "t.co", "/blog/hosted"]);
});

test("submit posts no expired signup source", async () => {
  const post = await submitWithStoredSource(
    Date.now() - SIGNUP_SOURCE_TTL_MS - 60_000,
  );
  // The enabling condition: the form did post.
  expect(post.body.get("officeName")).toBe("acme");
  expect(
    ["utm_source", "utm_campaign", "ref_host", "landing_path"].filter((key) =>
      post.body.has(key),
    ),
  ).toEqual([]);
});

// The session can end while the form is open. The route then redirects to the
// sign-in page (api/signup/route.test.ts), and the browser follows it. The
// visitor signs in again for the plan they have selected now, not for none.
test("after the session ended, the form goes to the sign-in page for the selected plan", async () => {
  const refusing = globalThis.fetch;
  const left: string[] = [];
  const assign = spyOn(window.location, "assign").mockImplementation(
    (url: string | URL) => void left.push(String(url)),
  );
  globalThis.fetch = (async () => {
    const response = new Response("<html></html>", {
      headers: { "content-type": "text/html" },
    });
    Object.defineProperties(response, {
      redirected: { value: true },
      url: { value: "https://storefront.example.com/signin" },
    });
    return response;
  }) as unknown as typeof fetch;
  try {
    await render();
    // Not the first plan, which the form checks by itself.
    await click(
      container.querySelector('input[value="poweruser"]') as HTMLElement,
    );
    await click(button('[data-testid="signup-submit"]'));
  } finally {
    assign.mockRestore();
    globalThis.fetch = refusing;
  }
  const targets = left.map(
    (href) => new URL(href, "https://storefront.example.com/signup"),
  );
  expect(
    targets.map((url) => [
      url.origin,
      url.pathname,
      url.searchParams.get("plan"),
    ]),
  ).toEqual([["https://storefront.example.com", "/signin", "poweruser"]]);
});

const nameField = () =>
  button('[data-testid="office-name"]') as unknown as HTMLInputElement;
const codeField = () =>
  button('[data-testid="coupon"]') as unknown as HTMLInputElement;
const submit = () => click(button('[data-testid="signup-submit"]'));

/** The text of the element with this test id, or null when there is none. */
function textOf(testId: string): string | null {
  return (
    container.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ??
    null
  );
}
const problem = () => textOf("office-name-error");
const codeProblem = () => textOf("coupon-error");

/** Puts text in the field the way a browser does before its input event. */
function put(text: string, caret = text.length, field = nameField()): void {
  // The prototype's setter, not the element's: React tracks the value it last
  // wrote on the element, and an assignment there reads as no change.
  Reflect.set(Object.getPrototypeOf(field) as object, "value", text, field);
  field.setSelectionRange(caret, caret);
}

/** One edit: the field holds `text` and the caret stands at `caret`. */
async function edit(
  text: string,
  { caret = text.length, isComposing = false, field = nameField() } = {},
): Promise<void> {
  await act(async () => {
    put(text, caret, field);
    field.dispatchEvent(
      new InputEvent("input", { bubbles: true, isComposing }),
    );
  });
}

/** `text` key by key, each one at the end of what the field then holds. */
async function typeKeys(text: string): Promise<void> {
  for (const key of text) await edit(nameField().value + key);
}

async function fire(type: string, init: KeyboardEventInit = {}): Promise<void> {
  await act(async () => {
    const event = type.startsWith("key")
      ? new KeyboardEvent(type, { bubbles: true, ...init })
      : new Event(type, { bubbles: true });
    nameField().dispatchEvent(event);
  });
}

/** Input composition: a Chinese or Japanese keyboard, and most phone ones. */
async function compose(text: string): Promise<void> {
  await fire("compositionstart");
  await edit(text, { isComposing: true });
}

async function leave(): Promise<void> {
  await act(async () => {
    nameField().focus();
    nameField().blur();
  });
}

test("the name turns into a valid one key by key, and the form posts it", async () => {
  await render({ initialName: "" });
  await typeKeys("My Café");
  expect(nameField().value).toBe("my-cafe");
  expect(textOf("office-address-preview")).toContain("my-cafe.test.isomux.app");
  expect(problem()).toBeNull();
  await submit();
  expect(posts.map((post) => post.body.get("officeName"))).toEqual(["my-cafe"]);
});

test("a name from the address is shown as the name it stands for", async () => {
  await render({ initialName: "My Office" });
  expect(nameField().value).toBe("my-office");
  expect(textOf("office-address-preview")).toContain(
    "my-office.test.isomux.app",
  );
});

test("the caret stays after the text typed in the middle", async () => {
  await render({ initialName: "myoffice" });
  await edit("my office", { caret: 3 });
  expect([nameField().value, nameField().selectionStart]).toEqual([
    "my-office",
    3,
  ]);
  // One typed character becomes two.
  await edit("myß-office", { caret: 3 });
  expect([nameField().value, nameField().selectionStart]).toEqual([
    "myss-office",
    4,
  ]);
});

test("composed text is left alone until the composition ends", async () => {
  await render({ initialName: "" });
  await compose("Caf\u00e9 B");
  expect(nameField().value).toBe("Caf\u00e9 B");
  await fire("compositionend");
  expect(nameField().value).toBe("cafe-b");

  await compose("\u4f60\u597d");
  expect([nameField().value, problem()]).toEqual(["\u4f60\u597d", null]);
  await fire("compositionend");
  // The text stays, so the person sees what the rule is about.
  expect(nameField().value).toBe("\u4f60\u597d");
  expect(problem()).toBe(
    translatorFor("en").t("refusals.signupNameCharacters"),
  );
  // It has no address to show.
  expect(textOf("office-address-preview")).toBeNull();
});

test("a reserved name is judged when the person leaves the field, and an edit clears it", async () => {
  await render({ initialName: "" });
  await typeKeys("support");
  expect(problem()).toBeNull();
  await leave();
  expect(problem()).toBe(translatorFor("en").t("refusals.signupNameReserved"));
  // A screen reader hears the problem with the field.
  const field = nameField();
  expect(field.getAttribute("aria-invalid")).toBe("true");
  const described = field.getAttribute("aria-describedby") ?? "";
  expect(document.getElementById(described)?.textContent?.trim()).toBe(
    problem()!,
  );
  await typeKeys("s");
  expect([nameField().value, problem()]).toEqual(["supports", null]);
  expect(nameField().getAttribute("aria-invalid")).not.toBe("true");
});

test("leaving the field takes the hyphen off the end, and an empty field is no problem yet", async () => {
  await render({ initialName: "" });
  await leave();
  expect(problem()).toBeNull();
  // A phone keyboard adds a space after a word.
  await typeKeys("office ");
  expect(nameField().value).toBe("office-");
  await leave();
  expect([nameField().value, problem()]).toEqual(["office", null]);
});

// The card with the name is at the top of a long form on a phone, and the
// button is at its end.
describe("a problem at the button goes to its field", () => {
  let scrolled: Element[] = [];
  const scroll = spyOn(Element.prototype, "scrollIntoView");
  beforeEach(() => {
    scrolled = [];
    scroll.mockImplementation(function (this: Element) {
      scrolled.push(this);
    });
  });
  afterAll(() => scroll.mockRestore());

  function expectAtField(language: Language, key: PlainMessageKey): void {
    expect(problem()).toBe(translatorFor(language).t(key));
    expect(textOf("signup-error")).toBeNull();
    expect(document.activeElement === nameField()).toBe(true);
    expect(scrolled.some((element) => element.contains(nameField()))).toBe(
      true,
    );
  }

  test.each([
    ["", "refusals.signupNameEmpty"],
    ["support", "refusals.signupNameReserved"],
    ["\u4f60\u597d", "refusals.signupNameCharacters"],
    ["a".repeat(64), "refusals.signupNameTooLong"],
    ["xn--acme", "refusals.signupNamePunycode"],
  ] as const)("%p is not sent", async (name, key) => {
    await render({ language: "es", initialName: "" });
    if (name) await edit(name);
    await submit();
    expectAtField("es", key);
    expect(posts).toEqual([]);
    // The corrected name goes out.
    await edit("acme");
    await submit();
    expect(posts.map((post) => post.body.get("officeName"))).toEqual(["acme"]);
  });

  test("a taken name is refused at the field, in the reader's language, until it is edited", async () => {
    answer = () =>
      refusal({ ok: false, code: "name_taken", reason: '"acme" is taken.' });
    await render({ language: "es" });
    await submit();
    expect(posts).toHaveLength(1);
    expectAtField("es", "refusals.signupNameTaken");
    await edit("acme2");
    expect(problem()).toBeNull();
    expect(textOf("office-address-preview")).toContain("acme2.test.isomux.app");
  });

  test("a refusal of a name the person already changed is not shown at the new one", async () => {
    let refuse = (_: Response) => {};
    answer = () =>
      new Promise<Response>((resolve) => {
        refuse = resolve;
      });
    await render();
    await submit();
    expect(posts).toHaveLength(1);
    await edit("acme2");
    await act(async () =>
      refuse(refusal({ ok: false, code: "name_taken", reason: "taken" })),
    );
    await settle();
    expect(button('[data-testid="signup-submit"]').disabled).toBe(false);
    expect([nameField().value, problem(), textOf("signup-error")]).toEqual([
      "acme2",
      null,
      null,
    ]);
    // Nothing to show there, so the person is not moved to the field either.
    expect(document.activeElement === nameField()).toBe(false);
  });

  // The promotional code (task b736939a), by the same rules as the name.
  describe("a refused code", () => {
    const REFUSED_CODE = {
      ok: false,
      code: "coupon_refused",
      reason: "Server sentence 5d0c.",
    };
    const WORDS = translatorFor("es").t("refusals.signupCouponRefused");
    const typeCode = (text: string) => edit(text, { field: codeField() });

    function expectAtCode(): void {
      expect([codeProblem(), problem(), textOf("signup-error")]).toEqual([
        WORDS,
        null,
        null,
      ]);
      expect(document.activeElement === codeField()).toBe(true);
      expect(scrolled.some((element) => element.contains(codeField()))).toBe(
        true,
      );
      // A screen reader hears the problem with the field.
      expect(codeField().getAttribute("aria-invalid")).toBe("true");
      const described = codeField().getAttribute("aria-describedby") ?? "";
      expect(document.getElementById(described)?.textContent?.trim()).toBe(
        WORDS,
      );
    }

    test("shows at the code field, in the reader's language, until it is edited", async () => {
      answer = () => refusal(REFUSED_CODE);
      await render({ language: "es" });
      await typeCode(" LAUNCH 50 ");
      await submit();
      expect(posts).toHaveLength(1);
      expectAtCode();
      // The route drops the spaces around a code, so this is the same code.
      await typeCode("LAUNCH 50");
      expectAtCode();

      await typeCode("LAUNCH 5");
      expect(codeProblem()).toBeNull();
      expect(codeField().getAttribute("aria-invalid")).not.toBe("true");
      // The same wrong code again.
      await typeCode("LAUNCH 50");
      scrolled = [];
      await submit();
      expect(posts).toHaveLength(2);
      expectAtCode();

      await typeCode("");
      expect(codeProblem()).toBeNull();
      await submit();
      expect(posts[2].body.get("couponId")).toBe("");
    });

    // As for the name below: no event of it reaches the script.
    test("shows for a code typed before the page is live", async () => {
      answer = () => refusal(REFUSED_CODE);
      container = document.createElement("div");
      document.body.appendChild(container);
      container.innerHTML = renderToString(form({ language: "es" }));
      put("LAUNCH 50", 9, codeField());
      await act(async () => {
        root = hydrateRoot(container, form({ language: "es" }));
      });
      await settle();
      await submit();
      expect(posts.map((post) => post.body.get("couponId"))).toEqual([
        "LAUNCH 50",
      ]);
      expectAtCode();
    });

    test("is not shown when the person changed the code meanwhile", async () => {
      let refuse = (_: Response) => {};
      answer = () =>
        new Promise<Response>((resolve) => {
          refuse = resolve;
        });
      await render({ language: "es" });
      await typeCode("LAUNCH 50");
      await submit();
      expect(posts).toHaveLength(1);
      await typeCode("LAUNCH 60");
      await act(async () => refuse(refusal(REFUSED_CODE)));
      await settle();
      expect(button('[data-testid="signup-submit"]').disabled).toBe(false);
      expect([codeProblem(), textOf("signup-error")]).toEqual([null, null]);
      expect(document.activeElement === codeField()).toBe(false);
      expect(scrolled).toEqual([]);
    });

    test("goes when the form is sent again, so a taken name then stands alone", async () => {
      answer = () => refusal(REFUSED_CODE);
      await render({ language: "es" });
      await typeCode("LAUNCH 50");
      await submit();
      expectAtCode();
      answer = () => refusal({ ok: false, code: "name_taken", reason: "x" });
      await submit();
      expect(posts).toHaveLength(2);
      expect(codeProblem()).toBeNull();
      expectAtField("es", "refusals.signupNameTaken");
    });
  });

  test.each([
    ["held_checkout", translatorFor("es").t("refusals.signupHeldCheckout")],
    ["unpaid_office", translatorFor("es").t("refusals.signupUnpaidOffice")],
    ["office_limit", translatorFor("es").t("refusals.signupOfficeLimit")],
    // Without words of ours, the server's own sentence.
    ["a_later_code", "Server sentence 5d0c."],
    [undefined, "Server sentence 5d0c."],
  ])("a refusal with the code %p stays at the button", async (code, shown) => {
    answer = () =>
      refusal({ ok: false, code, reason: "Server sentence 5d0c." });
    await render({ language: "es" });
    await submit();
    expect(posts).toHaveLength(1);
    expect([textOf("signup-error"), problem(), codeProblem()]).toEqual([
      shown,
      null,
      null,
    ]);
    expect(document.activeElement === nameField()).toBe(false);
  });
});

test("the button judges the text in the field: before a blur, and in a composition that never ends", async () => {
  await render({ initialName: "" });
  await typeKeys("office ");
  await submit();
  await compose("My Office");
  await submit();
  expect(posts.map((post) => post.body.get("officeName"))).toEqual([
    "office",
    "my-office",
  ]);
  await compose("\u4f60\u597d");
  await submit();
  expect(posts).toHaveLength(2);
  expect(problem()).toBe(
    translatorFor("en").t("refusals.signupNameCharacters"),
  );
});

// The page is server-rendered: on a slow phone a person types before the
// script runs, and no event of that reaches it.
test("a name typed before the page is live counts", async () => {
  container = document.createElement("div");
  document.body.appendChild(container);
  container.innerHTML = renderToString(form({ initialName: "" }));
  put("My Office");
  await act(async () => {
    root = hydrateRoot(container, form({ initialName: "" }));
  });
  await settle();
  expect(textOf("office-address-preview")).toContain(
    "my-office.test.isomux.app",
  );
  expect(problem()).toBeNull();
  await submit();
  expect(posts.map((post) => post.body.get("officeName"))).toEqual([
    "my-office",
  ]);
});
