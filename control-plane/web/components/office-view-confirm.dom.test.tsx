// The office page opened from an app's link (task 9889a8f9 S2): the Isomux
// Cloud MCP's billing tools give a person /office/<name>?confirm=<action>.
// The page points at the existing button for that action and never acts on
// its own: the person's click on that button is the confirmation.
//
// The button is not focused: cancel, keep, reinstate and the billing portal
// act on one click, so a focused one would act on a Space or Enter meant to
// scroll the page. Focus goes to the callout.
//
// Markers (agreed with the worker): the callout is data-testid="app-confirm"
// with data-action=<action> and data-offered="true"|"false"; the button it
// points at carries data-confirm-target.
//
// happy-dom is registered in this file's body and removed when it ends.

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ProgressView } from "../lib/services.server";

GlobalRegistrator.register({ url: "https://storefront.example.com/office" });
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { OfficeView } = await import("./office-view");
const { webTranslatorFor } = await import("../lib/i18n/rich");
const { SUPPORTED_LANGUAGES } = await import("../lib/i18n/languages");

const realFetch = globalThis.fetch;
/** Every request the page sent that is not the progress poll. */
let sent: { url: string; method: string }[] = [];
/** An answer for one path; any other path fails with no reason. */
let answers: Record<string, () => Response> = {};
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
  if (url.startsWith("/api/progress/"))
    return new Response("{}", { status: 500 });
  sent.push({ url, method: (init?.method ?? "GET").toUpperCase() });
  const answer = answers[url];
  if (answer) return answer();
  return Response.json({ ok: false }, { status: 500 });
}) as typeof fetch;

/** The testid of each element scrollIntoView was called on. */
let scrolled: (string | null)[] = [];
const proto = Element.prototype as unknown as {
  scrollIntoView?: (arg?: unknown) => void;
};
const realScroll = proto.scrollIntoView;
proto.scrollIntoView = function (this: Element) {
  scrolled.push(this.getAttribute("data-testid"));
};

afterAll(async () => {
  globalThis.fetch = realFetch;
  if (realScroll) proto.scrollIntoView = realScroll;
  else delete proto.scrollIntoView;
  await GlobalRegistrator.unregister();
});

const liveView: ProgressView = {
  asOf: 0,
  instanceId: "instance-test",
  officeName: "test-office",
  hostname: "test-office.example.test",
  sshTarget: null,
  plan: "V153",
  tier: {
    label: "Entry",
    specification: "4 vCPU, 8 GB RAM, 100 GB SSD",
    customerPrice: { amounts: { USD: 9, EUR: 8 }, billingPeriod: "month" },
    currency: "EUR" as const,
  },
  serviceState: "live",
  goal: "live",
  origin: "created",
  steps: [],
  otherOperations: [],
  ready: true,
  ended: false,
  attention: [],
  access: { state: "held", expiresAt: null, ceilingProven: true },
  handoff: {
    canMint: true,
    invite: { state: "none", operationId: null, mintedAt: 1 },
    revocation: { state: "none", customerConfirmed: false, confirmedAt: null },
  },
  serverKey: { state: "installed", deadline: null },
  liveness: null,
  checkoutOver: false,
  restart: { state: "none", active: false, lastRequestedAt: null },
  subscription: {
    status: "active",
    currentPeriodEnd: Date.UTC(2027, 1, 14),
    cancelAtPeriodEnd: false,
    comped: false,
    endedAt: null,
    customerCancelled: false,
    scheduledEndBy: null,
    cancellationPolicy: "launch",
  },
  lifecycle: null,
};

/** The customer cancelled; the period is still open, so Keep is offered. */
const cancelledView: ProgressView = {
  ...liveView,
  subscription: {
    ...liveView.subscription!,
    cancelAtPeriodEnd: true,
    customerCancelled: true,
    scheduledEndBy: "customer",
  },
};

const suspendedView: ProgressView = {
  ...liveView,
  serviceState: "suspended",
  ready: false,
  subscription: {
    ...liveView.subscription!,
    status: "canceled",
    endedAt: 0,
    customerCancelled: true,
  },
  lifecycle: {
    phase: "suspended",
    graceEnd: 0,
    retentionEnd: Date.UTC(2027, 1, 14),
    poweredOff: true,
    reinstate: { allowed: true, reason: null },
  },
};

const ACTIONS = [
  { action: "cancel", view: liveView, button: "cancel-button" },
  { action: "uncancel", view: cancelledView, button: "uncancel-button" },
  { action: "reinstate", view: suspendedView, button: "reinstate-button" },
  { action: "billing", view: liveView, button: "billing-portal" },
] as const;

let box: HTMLElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  box?.remove();
  box = null;
  sent = [];
  scrolled = [];
  answers = {};
});

async function open(
  view: ProgressView,
  confirm?: string,
  language: (typeof SUPPORTED_LANGUAGES)[number]["code"] = "en",
): Promise<HTMLElement> {
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  await act(async () => {
    root!.render(
      createElement(OfficeView, {
        language,
        initial: view,
        instanceId: view.instanceId,
        ...(confirm === undefined ? {} : { confirm }),
      }),
    );
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return box;
}

function testidsOf(page: HTMLElement, selector: string): string[] {
  return [...page.querySelectorAll(selector)].map(
    (el) => el.getAttribute("data-testid") ?? "",
  );
}

describe("an app's link to confirm a billing change", () => {
  test.each(ACTIONS.map((a) => [a.action, a] as const))(
    "%s: points at the existing button, focuses the callout, and sends nothing",
    async (_name, { action, view, button }) => {
      const page = await open(view, action);

      // The action is offered on this view, or the case proves nothing.
      expect(testidsOf(page, `[data-testid="${button}"]`).length).toBe(1);

      const callouts = page.querySelectorAll('[data-testid="app-confirm"]');
      expect(callouts.length).toBe(1);
      const callout = callouts[0];
      expect(callout.getAttribute("data-action")).toBe(action);
      expect(callout.getAttribute("data-offered")).toBe("true");
      expect((callout.textContent ?? "").trim().length).toBeGreaterThan(0);

      expect(testidsOf(page, "[data-confirm-target]")).toStrictEqual([button]);
      expect(scrolled).toContain(button);

      // Focus is on the callout, never on a button that acts on one key.
      expect(document.activeElement?.getAttribute("data-testid")).toBe(
        "app-confirm",
      );
      expect(callout.getAttribute("tabindex")).toBe("-1");

      // Opening the page asked the server for nothing.
      expect(sent.length).toBe(0);
    },
  );

  test("an action the office does not offer now says so and marks no button", async () => {
    // A live office with no cancellation: Keep (uncancel) is not offered.
    const page = await open(liveView, "uncancel");

    expect(testidsOf(page, '[data-testid="uncancel-button"]').length).toBe(0);
    const callouts = page.querySelectorAll('[data-testid="app-confirm"]');
    expect(callouts.length).toBe(1);
    expect(callouts[0].getAttribute("data-action")).toBe("uncancel");
    expect(callouts[0].getAttribute("data-offered")).toBe("false");
    expect(testidsOf(page, "[data-confirm-target]").length).toBe(0);
    expect(sent.length).toBe(0);
  });

  test("the offered and the not-offered callouts say different things", async () => {
    const offered = await open(cancelledView, "uncancel");
    const offeredText = offered.querySelector(
      '[data-testid="app-confirm"]',
    )?.textContent;
    await act(async () => root?.unmount());
    box?.remove();
    const absent = await open(liveView, "uncancel");
    const absentText = absent.querySelector(
      '[data-testid="app-confirm"]',
    )?.textContent;

    expect(typeof offeredText).toBe("string");
    expect(typeof absentText).toBe("string");
    expect(offeredText).not.toBe(absentText);
  });

  test("an unknown or missing confirm value shows no callout", async () => {
    for (const confirm of [undefined, "delete", ""]) {
      const page = await open(liveView, confirm);
      expect([
        confirm,
        page.querySelectorAll('[data-testid="app-confirm"]').length,
      ]).toStrictEqual([confirm, 0]);
      expect(page.querySelectorAll("[data-confirm-target]").length).toBe(0);
      await act(async () => root?.unmount());
      box?.remove();
    }
  });

  test("the click on the pointed-at button is what sends the change", async () => {
    const page = await open(liveView, "cancel");
    expect(sent.length).toBe(0);

    const target = page.querySelector<HTMLButtonElement>(
      "[data-confirm-target]",
    );
    expect(target?.getAttribute("data-testid")).toBe("cancel-button");
    await act(async () => {
      target!.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(sent.map((s) => [s.method, s.url])).toStrictEqual([
      ["POST", "/api/cancel"],
    ]);
  });
});

// /api/restart now answers "not_found" for an office that is not the
// account's (the same code restart_office gives). The page words it from its
// catalog in every language, not with the server's English.
describe("a restart refused as not found", () => {
  const DELIVERED = "The English sentence the server sent.";
  test.each(SUPPORTED_LANGUAGES.map((l) => [l.code] as const))(
    "%s: reads the catalog's sentence",
    async (language) => {
      const words = (
        webTranslatorFor(language).t as unknown as (key: string) => string
      )("refusals.requestNotFound");
      expect([language, words === "refusals.requestNotFound"]).toStrictEqual([
        language,
        false,
      ]);
      answers = {
        "/api/restart": () =>
          Response.json(
            { ok: false, code: "not_found", reason: DELIVERED },
            { status: 409 },
          ),
      };
      const page = await open(liveView, undefined, language);
      const button = page.querySelector<HTMLButtonElement>(
        '[data-testid="restart-button"]',
      );
      expect(button?.getAttribute("data-testid")).toBe("restart-button");
      await act(async () => {
        button!.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(sent.map((s) => s.url)).toContain("/api/restart");
      const callout = page.querySelector('[data-testid="action-problem"]');
      expect([language, callout?.textContent]).toStrictEqual([language, words]);
    },
  );
});
