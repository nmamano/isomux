// What the signup form posts.
//
// happy-dom is registered in this file's body and removed when it ends: the
// rest of the suite shares this process and needs Bun's own globals. Every
// module that touches the DOM is loaded after registration.

import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "https://storefront.example.com/signup" });
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { SignupForm } = await import("./signup-form");
const { captureSignupSource, SIGNUP_SOURCE_TTL_MS } =
  await import("../lib/signup-source");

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
  return Response.json({ ok: false, reason: "refused" }, { status: 400 });
}) as typeof fetch;

let container: HTMLElement;
let root: ReturnType<typeof createRoot> | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  posts = [];
});

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function render(): Promise<void> {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      createElement(SignupForm, {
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
      }),
    );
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
