// The office page's mail relay key asks before it makes a key (task 8d3050b2):
// a new key stops the one before, so the first click sends nothing.
//
// Markers: data-mail-relay-make opens the callout
// data-testid="mail-relay-confirm", which holds data-mail-relay-confirm and
// data-mail-relay-cancel; the made key is in data-mail-relay-key.
//
// happy-dom is registered in this file's body and removed when it ends.

import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "https://storefront.example.com/office" });
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MailRelayPanel } = await import("./mail-relay-panel");
const { webTranslatorFor } = await import("../lib/i18n/rich");

const KEY = "relay-key-under-test";
const POST = {
  url: "/api/mail-relay-key",
  method: "POST",
  body: { instanceId: "inst-1" },
};

const realFetch = globalThis.fetch;
let posts: unknown[] = [];
/** Answers the oldest request that still waits. */
let waiting: ((response: Response) => void)[] = [];
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  posts.push({
    url: input,
    method: init?.method,
    body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
  });
  return new Promise<Response>((resolve) => waiting.push(resolve));
}) as typeof fetch;

afterAll(async () => {
  globalThis.fetch = realFetch;
  await GlobalRegistrator.unregister();
});

let container: HTMLElement;
let root: ReturnType<typeof createRoot>;

beforeEach(async () => {
  posts = [];
  waiting = [];
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(MailRelayPanel, {
        i18n: webTranslatorFor("en"),
        instanceId: "inst-1",
      }),
    );
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

function button(marker: "make" | "confirm" | "cancel") {
  return container.querySelector<HTMLButtonElement>(
    `button[data-mail-relay-${marker}]`,
  );
}

async function click(marker: "make" | "confirm" | "cancel") {
  const target = button(marker);
  if (!target) throw new Error(`no ${marker} button`);
  await act(async () => target.click());
}

async function answer(response: Response) {
  const resolve = waiting.shift();
  if (!resolve) throw new Error("no request waits for an answer");
  await act(async () => {
    resolve(response);
    await new Promise((done) => setTimeout(done, 0));
  });
}

/** What the panel shows: the question, the way in, a made key, an error. */
function state() {
  const callout = container.querySelector('[data-testid="mail-relay-confirm"]');
  return {
    asks:
      callout !== null &&
      callout.contains(button("confirm")) &&
      callout.contains(button("cancel")),
    make: button("make") !== null,
    key: container.querySelector("[data-mail-relay-key]") !== null,
    alert: container.querySelector('[role="alert"]') !== null,
  };
}

const START = { asks: false, make: true, key: false, alert: false };
const ASKS = { asks: true, make: false, key: false, alert: false };

test("the first click asks and sends nothing, and Cancel takes the question away", async () => {
  expect(state()).toStrictEqual(START);
  await click("make");
  expect(posts).toStrictEqual([]);
  expect(state()).toStrictEqual(ASKS);

  await click("cancel");
  expect(state()).toStrictEqual(START);
  expect(posts).toStrictEqual([]);
});

test("Confirm sends one request, locks both buttons until the answer, and shows the key masked; the next key asks again", async () => {
  await click("make");
  await click("confirm");
  expect(posts).toStrictEqual([POST]);
  expect(button("confirm")?.disabled).toBe(true);
  expect(button("cancel")?.disabled).toBe(true);

  await answer(Response.json({ key: KEY }));
  expect(state()).toStrictEqual({ ...START, key: true });
  expect(container.textContent).not.toContain(KEY);

  await click("make");
  expect(state()).toStrictEqual({ ...ASKS, key: true });
  expect(button("confirm")?.disabled).toBe(false);
  expect(posts).toStrictEqual([POST]);
});

test("a failed request keeps the question open with an error, so Confirm is the retry; Cancel clears the error", async () => {
  await click("make");
  await click("confirm");
  await answer(Response.json({}, { status: 500 }));
  expect(state()).toStrictEqual({ ...ASKS, alert: true });

  await click("confirm");
  expect(posts).toStrictEqual([POST, POST]);
  await answer(Response.json({}, { status: 500 }));
  expect(state()).toStrictEqual({ ...ASKS, alert: true });

  await click("cancel");
  expect(state()).toStrictEqual(START);
});
