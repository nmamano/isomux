// The enterprise account page opened from an app's link (task 9889a8f9 S3):
// set_seats gives /enterprise?confirm=seats&from=F&to=T and
// manage_license_billing gives /enterprise?confirm=billing. The page points
// at the existing button (the quote's Confirm, the billing portal button),
// focuses the callout above it and never the button, and sends nothing until
// the person clicks.
//
// Markers as on the office page (office-view-confirm.dom.test.tsx): the
// callout is data-testid="app-confirm" with data-action and data-offered; the
// button it points at carries data-confirm-target.
//
// happy-dom is registered in this file's body and removed when it ends.

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({
  url: "https://storefront.example.com/enterprise",
});
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { EnterpriseAccount } = await import("./enterprise-view");
type View = import("../../enterprise").EnterpriseView;

const realFetch = globalThis.fetch;
let posts: { url: string; body: unknown }[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  posts.push({
    url:
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
  });
  return Response.json({ ok: false }, { status: 500 });
}) as typeof fetch;

/** The testid or data-action of each element scrollIntoView was called on. */
let scrolled: (string | null)[] = [];
const proto = Element.prototype as unknown as {
  scrollIntoView?: (arg?: unknown) => void;
};
const realScroll = proto.scrollIntoView;
proto.scrollIntoView = function (this: Element) {
  scrolled.push(
    this.getAttribute("data-testid") ?? this.getAttribute("data-action"),
  );
};

afterAll(async () => {
  globalThis.fetch = realFetch;
  if (realScroll) proto.scrollIntoView = realScroll;
  else delete proto.scrollIntoView;
  await GlobalRegistrator.unregister();
});

const T0 = Date.parse("2027-03-10T12:00:00Z");
const VIEW: View = {
  id: "ent-00000000-0000-4000-8000-000000000000",
  company: "Acme Inc.",
  billingEmail: "billing@acme.example",
  plan: "monthly",
  seats: 50,
  kind: "standard",
  priceNote: null,
  signature: {
    name: "Ada Admin",
    title: "IT Director",
    at: T0,
    agreementVersion: "v",
  },
  contractStart: T0,
  inUse: 30,
  offices: [],
  secret: "isx_ent_x_mac",
  nextInvoice: { issuedAt: T0 + 30 * 86_400_000, amountCents: 125_000 },
};
const NEGOTIATED: View = {
  ...VIEW,
  kind: "negotiated",
  priceNote: "a price",
  signature: null,
  nextInvoice: null,
};

let container: HTMLElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  posts = [];
  scrolled = [];
});

async function render(
  view: View,
  link: { confirm?: string; confirmFrom?: number; confirmTo?: number },
): Promise<HTMLElement> {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      createElement(EnterpriseAccount, {
        language: "en",
        view,
        now: T0,
        pdfPath: "/enterprise/agreement.pdf",
        maxSeats: 10_000,
        maxOfficeName: 100,
        ...link,
      }),
    );
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return container;
}

function callouts(page: HTMLElement): Element[] {
  return [...page.querySelectorAll('[data-testid="app-confirm"]')];
}

function seatsField(page: HTMLElement): string | undefined {
  return page.querySelector<HTMLInputElement>('input[name="seats"]')?.value;
}

describe("a seats link", () => {
  test("shows the quote, marks its Confirm, focuses the callout, and posts only on the click", async () => {
    const page = await render(VIEW, {
      confirm: "seats",
      confirmFrom: 50,
      confirmTo: 60,
    });

    expect(page.querySelectorAll('[data-testid="seat-quote"]').length).toBe(1);
    expect(seatsField(page)).toBe("60");
    const shown = callouts(page);
    expect(shown.length).toBe(1);
    expect(shown[0].getAttribute("data-action")).toBe("seats");
    expect(shown[0].getAttribute("data-offered")).toBe("true");
    expect(shown[0].getAttribute("tabindex")).toBe("-1");

    const targets = page.querySelectorAll<HTMLButtonElement>(
      "[data-confirm-target]",
    );
    expect(targets.length).toBe(1);
    // The marked button is the quote's Confirm.
    expect(
      targets[0]
        .closest('[data-testid="seat-quote"]')
        ?.getAttribute("data-testid"),
    ).toBe("seat-quote");
    expect(scrolled.length).toBeGreaterThan(0);
    expect(document.activeElement?.getAttribute("data-testid")).toBe(
      "app-confirm",
    );
    expect(posts.length).toBe(0);

    await act(async () => {
      targets[0].click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(posts).toStrictEqual([
      { url: "/api/enterprise/seats", body: { from: 50, to: 60 } },
    ]);
  });

  test("whose from is stale fills nothing, marks nothing and focuses the not-offered callout", async () => {
    const page = await render(VIEW, {
      confirm: "seats",
      confirmFrom: 40,
      confirmTo: 60,
    });
    expect(page.querySelectorAll('[data-testid="seat-quote"]').length).toBe(0);
    expect(seatsField(page)).toBe("50");
    expect(page.querySelectorAll("[data-confirm-target]").length).toBe(0);
    const shown = callouts(page);
    expect(shown.length).toBe(1);
    expect(shown[0].getAttribute("data-offered")).toBe("false");
    expect(document.activeElement?.getAttribute("data-testid")).toBe(
      "app-confirm",
    );
    expect(posts.length).toBe(0);
  });

  test("the stale and the offered callouts say different things", async () => {
    const offered = await render(VIEW, {
      confirm: "seats",
      confirmFrom: 50,
      confirmTo: 60,
    });
    const offeredText = callouts(offered)[0]?.textContent;
    await act(async () => root?.unmount());
    container?.remove();
    const stale = await render(VIEW, {
      confirm: "seats",
      confirmFrom: 40,
      confirmTo: 60,
    });
    const staleText = callouts(stale)[0]?.textContent;
    expect(typeof offeredText).toBe("string");
    expect(typeof staleText).toBe("string");
    expect(offeredText).not.toBe(staleText);
  });
});

describe("a billing link", () => {
  test("marks the portal button of a standard license and focuses the callout", async () => {
    const page = await render(VIEW, { confirm: "billing" });
    const targets = page.querySelectorAll("[data-confirm-target]");
    expect(targets.length).toBe(1);
    expect(targets[0].getAttribute("data-action")).toBe("billing-portal");
    expect(scrolled).toContain("billing-portal");
    const shown = callouts(page);
    expect(shown.length).toBe(1);
    expect(shown[0].getAttribute("data-action")).toBe("billing");
    expect(shown[0].getAttribute("data-offered")).toBe("true");
    expect(document.activeElement?.getAttribute("data-testid")).toBe(
      "app-confirm",
    );
    expect(posts.length).toBe(0);
  });

  test("on a negotiated license says it is not offered", async () => {
    const page = await render(NEGOTIATED, { confirm: "billing" });
    expect(page.querySelectorAll("[data-confirm-target]").length).toBe(0);
    const shown = callouts(page);
    expect(shown.length).toBe(1);
    expect(shown[0].getAttribute("data-offered")).toBe("false");
    expect(document.activeElement?.getAttribute("data-testid")).toBe(
      "app-confirm",
    );
  });
});

test("an unknown or missing confirm shows no callout and marks nothing", async () => {
  for (const confirm of [undefined, "", "secret"]) {
    const page = await render(VIEW, confirm === undefined ? {} : { confirm });
    expect([confirm, callouts(page).length]).toStrictEqual([confirm, 0]);
    expect(page.querySelectorAll("[data-confirm-target]").length).toBe(0);
    expect(page.querySelectorAll('[data-testid="seat-quote"]').length).toBe(0);
    await act(async () => root?.unmount());
    container?.remove();
  }
});
