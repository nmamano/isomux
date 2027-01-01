// A control on the office page that fails says so beside it.
//
// The page asks the server on each click. When the request fails - the server
// answers with no reason of its own, or the request never reaches it - the
// customer reads one danger callout: a whole sentence, the same one either way.
//
// happy-dom is registered in this file's body and removed when it ends: the
// rest of the suite shares this process and needs Bun's own globals. Every
// module that touches the DOM is loaded after registration.

import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ProgressView } from "../lib/services.server";
import type { OfficeCard } from "../lib/session-view";
import type { PlainMessageKey } from "../lib/i18n/translate";
import {
  SUPPORTED_LANGUAGES,
  type SupportedLanguageCode,
} from "../lib/i18n/languages";

GlobalRegistrator.register({ url: "https://storefront.example.com/office" });
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { renderToStaticMarkup } = await import("react-dom/server");
const { OfficeView } = await import("./office-view");
const { Dashboard } = await import("../app/home-view");
const { webTranslatorFor } = await import("../lib/i18n/rich");
const { SUPPORT_EMAIL } = await import("../lib/support-email");

const realFetch = globalThis.fetch;
afterAll(async () => {
  globalThis.fetch = realFetch;
  await GlobalRegistrator.unregister();
});

/** What the progress poll answers. Null: it fails, so the view stays the one
 * the test rendered. */
let polled: ProgressView | null = null;
/** How every click request fails. */
let failure: "no-reason" | "unreachable" = "no-reason";
let clicked: string[] = [];
/** A test that needs a particular answer for one path sets it here; the call
 * count lets a script answer differently the second time. */
let answers: Record<string, (call: number) => Response> = {};
/** Each click request's method and parsed JSON body, in order. */
let sent: { url: string; method: string; body: unknown }[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
  if (url.startsWith("/api/progress/"))
    return polled ? Response.json(polled) : new Response("{}", { status: 500 });
  clicked.push(url);
  let body: unknown;
  try {
    body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
  } catch {
    body = init?.body ?? null;
  }
  sent.push({ url, method: (init?.method ?? "GET").toUpperCase(), body });
  const answer = answers[url];
  if (answer) return answer(clicked.filter((u) => u === url).length);
  if (failure === "unreachable") throw new TypeError("Failed to fetch");
  return Response.json({ ok: false }, { status: 500 });
}) as typeof fetch;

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

interface Control {
  name: string;
  view: ProgressView;
  /** Steps before the click, for a control that needs them. */
  prepare?: (box: HTMLElement) => void;
  button: string;
  callout: string;
}

const CONTROLS: Control[] = [
  {
    name: "owner invite",
    view: liveView,
    button: "invite-button",
    callout: "invite-problem",
  },
  {
    name: "remove our access",
    view: liveView,
    prepare: (box) =>
      box
        .querySelector<HTMLInputElement>(
          '[data-testid="signed-in-confirmation"]',
        )!
        .click(),
    button: "revoke-button",
    callout: "handoff-problem",
  },
  {
    name: "restart",
    view: liveView,
    button: "restart-button",
    callout: "action-problem",
  },
  {
    name: "cancel",
    view: liveView,
    button: "cancel-button",
    callout: "billing-problem",
  },
  {
    name: "reinstate",
    view: suspendedView,
    button: "reinstate-button",
    callout: "billing-problem",
  },
];

let box: HTMLElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  box?.remove();
  box = null;
  clicked = [];
  sent = [];
  answers = {};
});

/** Renders the page, clicks the control and returns its callout text, or null
 * when no callout shows. */
async function failedClick(
  language: SupportedLanguageCode,
  control: Control,
): Promise<string | null> {
  await act(async () => root?.unmount());
  box?.remove();
  clicked = [];
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  await act(async () => {
    root!.render(
      createElement(OfficeView, {
        language,
        initial: control.view,
        instanceId: control.view.instanceId,
      }),
    );
  });
  const page = box;
  await act(async () => control.prepare?.(page));
  const button = page.querySelector<HTMLButtonElement>(
    `[data-testid="${control.button}"]`,
  );
  // The control is on screen and can be pressed, or the test proves nothing.
  expect([control.button, button !== null && !button.disabled]).toEqual([
    control.button,
    true,
  ]);
  await act(async () => {
    button!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  // The click reached the network, so the callout is the answer to it.
  expect(clicked.length).toBeGreaterThan(0);
  const callout = page.querySelector(`[data-testid="${control.callout}"]`);
  if (!callout) return null;
  expect(callout.classList.contains("callout-danger")).toBe(true);
  return callout.textContent;
}

for (const { code: language } of SUPPORTED_LANGUAGES) {
  test.each(CONTROLS.map((control) => [control.name, control] as const))(
    `${language}: a failed %s shows one whole sentence, whether the server answered or not`,
    async (_name, control) => {
      failure = "no-reason";
      const answered = await failedClick(language, control);
      failure = "unreachable";
      const unreachable = await failedClick(language, control);

      expect([control.name, answered]).not.toEqual([control.name, null]);
      // A sentence start: a letter, and never a lowercase one (a script
      // without case, such as Chinese, passes on its first character).
      expect(answered!).toMatch(/^(?!\p{Ll})\p{L}/u);
      expect(answered!).toMatch(/[.!?。]$/u);
      expect([control.name, unreachable]).toEqual([control.name, answered]);
    },
  );
}

// A REFUSAL THE SERVER EXPLAINS carries a code beside its English sentence.
// The page words the code in the reader's language, and shows the server's
// sentence only for a code it has no words for.

/** The path each control asks, a code its table can send, and the catalog key
 * that code reads as. The key is spelled here rather than derived, so the
 * expectation does not come from the derivation under test. */
const REFUSALS: Record<string, { path: string; code: string; key: string }> = {
  "owner invite": {
    path: "/api/invite",
    code: "not_live",
    key: "refusals.requestNotLive",
  },
  "remove our access": {
    path: "/api/handoff",
    code: "revocation_in_progress",
    key: "refusals.requestRevocationInProgress",
  },
  restart: {
    path: "/api/restart",
    code: "restart_in_progress",
    key: "refusals.requestRestartInProgress",
  },
  cancel: {
    path: "/api/cancel",
    code: "already_cancelled",
    key: "refusals.cancelAlreadyCancelled",
  },
  reinstate: {
    path: "/api/reinstate",
    code: "too_late",
    key: "refusals.reinstatementTooLate",
  },
};

const DELIVERED = "The English sentence the server sent.";

test.each(CONTROLS.map((control) => [control.name, control] as const))(
  "es: a refused %s reads the refusal in Spanish, or the server's sentence for an unknown code",
  async (name, control) => {
    const refusal = REFUSALS[name];
    const spanish = (
      webTranslatorFor("es").t as unknown as (key: string) => string
    )(refusal.key);
    // The catalog holds the key (an unknown key echoes itself), and its
    // sentence is not the one the server sent.
    expect([name, spanish === refusal.key, spanish === DELIVERED]).toEqual([
      name,
      false,
      false,
    ]);

    answers = {
      [refusal.path]: () =>
        Response.json(
          { ok: false, code: refusal.code, reason: DELIVERED },
          { status: 409 },
        ),
    };
    const known = await failedClick("es", control);
    expect(clicked).toContain(refusal.path);
    expect([name, known]).toEqual([name, spanish]);

    answers = {
      [refusal.path]: () =>
        Response.json(
          { ok: false, code: "a_code_from_the_future", reason: DELIVERED },
          { status: 409 },
        ),
    };
    const unknown = await failedClick("es", control);
    expect(clicked).toContain(refusal.path);
    expect([name, unknown]).toEqual([name, DELIVERED]);
  },
);

// THE INVITE IS COLLECTED BY A POLL after the ask succeeds. Its answer carries
// a status, the protocol value, and a reason, which is the seam's English prose
// for logs. The page words the status in the reader's language.

const REVEAL_STATUSES = [
  ["expired_or_lost", 200, "office.invite.gone"],
  ["window_closed", 200, "office.invite.closed"],
  ["failed", 200, "office.invite.failed"],
  ["forbidden", 404, "office.invite.failed"],
] as const;

async function askForInvite(language: SupportedLanguageCode): Promise<void> {
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  await act(async () => {
    root!.render(
      createElement(OfficeView, {
        language,
        initial: liveView,
        instanceId: liveView.instanceId,
      }),
    );
  });
  await act(async () => {
    box!
      .querySelector<HTMLButtonElement>('[data-testid="invite-button"]')!
      .click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

// The status picks the key whatever the language; Spanish shows the page's
// language reaches the words.
test.each(REVEAL_STATUSES)(
  "es: an invite the poll answers %s is worded by its status, never by the seam's reason",
  async (status, httpStatus, key) => {
    const language = "es";
    answers = {
      "/api/invite": () => Response.json({ ok: true, operationId: "op-1" }),
      "/api/invite/reveal": () =>
        Response.json(
          { status, reason: "the seam's own words" },
          { status: httpStatus },
        ),
    };
    await askForInvite(language);
    // The poll asked, so the callout is its answer.
    expect(clicked).toContain("/api/invite/reveal");
    const callout = box!.querySelector('[data-testid="invite-problem"]');
    expect([status, callout?.textContent]).toEqual([
      status,
      webTranslatorFor(language).t(key),
    ]);
  },
);

test("a reveal poll the network drops is one missed poll: the next answer still shows the link", async () => {
  // The poll waits two seconds between asks; this test does not.
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) =>
    realSetTimeout(
      run,
      ms === 2_000 ? 0 : ms,
      ...rest,
    )) as unknown as typeof setTimeout;
  try {
    answers = {
      "/api/invite": () => Response.json({ ok: true, operationId: "op-1" }),
      "/api/invite/reveal": (call) => {
        if (call === 1) throw new TypeError("Failed to fetch");
        return Response.json({
          status: "ready",
          url: "https://test-office.example.test/i/owner",
        });
      },
    };
    await askForInvite("en");
    await act(async () => {
      for (
        let i = 0;
        i < 20 && !box!.querySelector("[data-testid=invite-link]");
        i++
      )
        await new Promise((resolve) => realSetTimeout(resolve, 5));
    });
    expect(clicked.filter((url) => url === "/api/invite/reveal")).toHaveLength(
      2,
    );
    expect(
      box!.querySelector('[data-testid="invite-link"]')?.getAttribute("href"),
    ).toBe("https://test-office.example.test/i/owner");
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
});

// THE PAGE'S SHAPE. The head names the office, its state and, once there is a
// way in, the link to it. A ready office puts Getting in first; while it is
// being built, Progress comes first and Getting in waits beside it. The plan
// and the subscription are one card. The DOM order is the order a reader and a
// narrow screen meet, so it is asserted on the document, not on the CSS.
describe("the office page's layout", () => {
  const page = (view: ProgressView): HTMLElement => {
    const box = document.createElement("div");
    box.innerHTML = renderToStaticMarkup(
      createElement(OfficeView, {
        language: "en",
        initial: view,
        instanceId: view.instanceId,
      }),
    );
    return box;
  };
  const byId = (box: HTMLElement, testId: string): HTMLElement => {
    const element = box.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
    expect([testId, element?.tagName ?? null]).not.toEqual([testId, null]);
    return element!;
  };
  const before = (a: HTMLElement, b: HTMLElement): boolean =>
    (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  const OPEN = `a[href="https://${liveView.hostname}"]`;

  test("a ready office: the way in is in the head, Getting in before Progress", () => {
    const box = page(liveView);
    const head = byId(box, "office-header");
    for (const testId of ["office-hostname", "office-status"])
      expect([testId, head.contains(byId(box, testId))]).toEqual([
        testId,
        true,
      ]);
    expect(head.querySelector(OPEN)?.tagName ?? null).toBe("A");
    expect(head.contains(byId(box, "steps"))).toBe(false);
    expect(before(byId(box, "handoff"), byId(box, "steps"))).toBe(true);
    expect(byId(box, "office-tier").contains(byId(box, "subscription"))).toBe(
      true,
    );
  });

  test("the plan card names the plan once, with or without a subscription", () => {
    // The subscription line sits under the plan's own name, so it does not
    // repeat it. Both of its branches: a subscription, and none yet.
    for (const [state, view] of [
      ["subscribed", liveView],
      ["no subscription", { ...liveView, subscription: null }],
    ] as const) {
      const card = byId(page(view), "office-tier");
      const line = card.querySelector('[data-testid="subscription"]');
      // The enabling condition: the line is drawn and says something.
      expect([state, (line?.textContent ?? "").length > 0]).toEqual([
        state,
        true,
      ]);
      expect([
        state,
        card.textContent.split(view.tier.label).length - 1,
      ]).toEqual([state, 1]);
    }
  });

  test("an office being built: Progress before Getting in, nothing to open", () => {
    const box = page({ ...liveView, ready: false });
    expect(byId(box, "office-header").querySelector(OPEN)).toBeNull();
    expect(box.querySelector(OPEN)).toBeNull();
    expect(before(byId(box, "steps"), byId(box, "handoff"))).toBe(true);
    expect(byId(box, "office-tier").contains(byId(box, "subscription"))).toBe(
      true,
    );
  });
});

// THE KEY STEP (task 82efc8d6). The server decides the state; the page puts the
// card on top while there is something to do, and keeps the invite back until
// the key is on the server. The card itself is in server-key-card.dom.test.tsx.
describe("the server administrator key on the office page", () => {
  const page = (view: ProgressView): HTMLElement => {
    const element = document.createElement("div");
    element.innerHTML = renderToStaticMarkup(
      createElement(OfficeView, {
        language: "en",
        initial: view,
        instanceId: view.instanceId,
      }),
    );
    return element;
  };
  const tag = (element: HTMLElement, testId: string): string | null =>
    element.querySelector(`[data-testid="${testId}"]`)?.tagName ?? null;
  const needed: ProgressView = {
    ...liveView,
    serverKey: { state: "needed", deadline: Date.UTC(2027, 0, 11) },
    handoff: {
      ...liveView.handoff,
      canMint: false,
      invite: { state: "none", operationId: null, mintedAt: null },
    },
  };

  test("while a key is needed its card leads, and there is no invite or removal to press", () => {
    for (const ready of [true, false]) {
      const element = page({ ...needed, ready });
      const card = element.querySelector('[data-testid="server-key"]')!;
      expect(card.getAttribute("data-key-state")).toBe("needed");
      for (const later of ["handoff", "steps"])
        expect([
          later,
          card.compareDocumentPosition(
            element.querySelector(`[data-testid="${later}"]`)!,
          ) & Node.DOCUMENT_POSITION_FOLLOWING,
        ]).toEqual([later, Node.DOCUMENT_POSITION_FOLLOWING]);
      expect(tag(element, "invite-button")).toBeNull();
      expect(tag(element, "revoke-button")).toBeNull();
    }
    // The enabling condition: with the key installed the same office has both.
    const open = page(liveView);
    expect(tag(open, "invite-button")).toBe("BUTTON");
    expect(tag(open, "revoke-button")).toBe("BUTTON");
  });

  test("an office with nothing to say about a key shows no card", () => {
    const element = page({
      ...needed,
      serverKey: { state: "none", deadline: null },
    });
    expect(tag(element, "handoff")).toBe("SECTION");
    expect(tag(element, "server-key")).toBeNull();
  });

  // An office from before this step: it had an invite, and its key is missing.
  test("only a closed window reads as closed", () => {
    const minted: ProgressView = {
      ...needed,
      handoff: {
        ...needed.handoff,
        invite: { state: "done", operationId: "op-1", mintedAt: 1 },
      },
    };
    expect(tag(page(minted), "invite-closed")).toBeNull();
    const closed = page({
      ...minted,
      access: { state: "gone", expiresAt: 1, ceilingProven: true },
      serverKey: { state: "none", deadline: null },
    });
    expect(tag(closed, "invite-closed")).toBe("P");
  });

  // Between the save and the install no operation is active, so the page must
  // not fall back to its slow poll.
  test.each([
    ["installing", 3_000],
    ["installed", 30_000],
  ] as const)("%s polls every %i ms", async (state, delay) => {
    const delays: unknown[] = [];
    const real = globalThis.setTimeout;
    const spy = spyOn(globalThis, "setTimeout").mockImplementation(((
      run: () => void,
      ms?: number,
    ) => {
      delays.push(ms);
      return real(run, ms);
    }) as typeof setTimeout);
    try {
      box = document.createElement("div");
      document.body.append(box);
      root = createRoot(box);
      await act(async () => {
        root!.render(
          createElement(OfficeView, {
            language: "en",
            initial: { ...liveView, serverKey: { state, deadline: null } },
            instanceId: liveView.instanceId,
          }),
        );
      });
    } finally {
      spy.mockRestore();
    }
    expect(delays.filter((ms) => ms === 3_000 || ms === 30_000)).toEqual([
      delay,
    ]);
  });
});

// THE SETUP TIME (task a0c19552). A reload makes a new key, so the page may say
// "you can close this page" only once the office has the customer's key.
describe("the setup-time note", () => {
  const building: ProgressView = {
    ...liveView,
    serviceState: "provisioning",
    ready: false,
    handoff: {
      ...liveView.handoff,
      canMint: false,
      invite: { state: "none", operationId: null, mintedAt: null },
    },
  };
  const withKey = (
    state: ProgressView["serverKey"]["state"],
  ): ProgressView => ({
    ...building,
    serverKey: {
      state,
      deadline: state === "needed" ? Date.UTC(2027, 0, 11) : null,
    },
  });
  const show = async (view: ProgressView): Promise<HTMLElement> => {
    await act(async () => root?.unmount());
    box?.remove();
    box = document.createElement("div");
    document.body.append(box);
    root = createRoot(box);
    await act(async () => {
      root!.render(
        createElement(OfficeView, {
          language: "en",
          initial: view,
          instanceId: view.instanceId,
        }),
      );
    });
    return box;
  };
  const find = (page: HTMLElement, testId: string) =>
    page.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  const step = (page: HTMLElement): string | null =>
    find(page, "setup-time")?.getAttribute("data-setup-step") ?? null;

  test.each([
    ["needed", "needs-key"],
    ["installing", "can-close"],
    ["installed", "can-close"],
    ["none", null],
    ["missed", null],
  ] as const)("key %s: %p", async (state, expected) => {
    const page = await show(withKey(state));
    // The enabling condition: the page follows a build.
    expect(find(page, "steps") !== null).toBe(true);
    expect(step(page)).toBe(expected);
  });

  // On a phone the key card fills the first screen, and the note says what to
  // do before the customer leaves.
  test("comes between the page head and the key card", async () => {
    const page = await show(withKey("needed"));
    const note = find(page, "setup-time");
    expect(note?.tagName ?? null).not.toBeNull();
    const follows = (a: HTMLElement, b: HTMLElement): boolean =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(follows(find(page, "office-header")!, note!)).toBe(true);
    expect(follows(note!, find(page, "server-key")!)).toBe(true);
  });

  // Each row differs in one fact from an office that has the note.
  test.each<[string, Partial<ProgressView>]>([
    ["ready", { ready: true, serviceState: "live" }],
    ["powered off", { serviceState: "suspended" }],
    ["ended", { ended: true, serviceState: "deprovisioned" }],
    [
      "delayed, with an attention text that says so",
      {
        attention: [
          {
            kind: "setup_slow",
            reasonClass: "inactivity_deadline",
            severity: "warning",
            summary: "A step is slow.",
            acknowledged: false,
            raisedAt: 0,
            emailAfter: 1,
            restartedAt: null,
          },
        ],
      },
    ],
    [
      "left without a subscription, which ended during the build",
      {
        subscription: {
          ...liveView.subscription!,
          status: "canceled",
          endedAt: 1,
        },
      },
    ],
  ])("is not there when the office is %s", async (_name, change) => {
    expect(step(await show(withKey("installed")))).toBe("can-close");
    const page = await show({ ...withKey("installed"), ...change });
    expect(find(page, "office-header") !== null).toBe(true);
    expect(find(page, "setup-time")?.tagName ?? null).toBeNull();
  });

  // The progress poll fails in this file, so the view still says "needed"
  // after the save: the page must believe the answer to the save.
  test("changes as soon as the key is saved, before the next poll", async () => {
    Object.defineProperty(window, "isSecureContext", {
      value: true,
      configurable: true,
    });
    try {
      answers["/api/server-key"] = () => Response.json({ ok: true });
      const page = await show(withKey("needed"));
      const press = async (selector: string) => {
        await act(async () => {
          page.querySelector<HTMLElement>(selector)!.click();
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
      };
      const reveal = () =>
        page.querySelector<HTMLButtonElement>(".key-reveal")!;
      for (let i = 0; i < 100 && reveal().disabled; i++)
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
      expect(reveal().disabled).toBe(false);
      await press(".key-reveal");
      await press(".key-confirm input");
      // Taken and confirmed is not saved: a reload now still loses this key.
      expect(step(page)).toBe("needs-key");
      await press('[data-testid="server-key-save"]');
      expect(clicked).toEqual(["/api/server-key"]);
      expect(step(page)).toBe("can-close");
    } finally {
      delete (globalThis as { isSecureContext?: boolean }).isSecureContext;
    }
  });
});

// THE CARD AND PAYMENT BUTTON (task 87e0251d). A Hosted customer updates the
// card and pays the open invoice on Stripe's portal: the page asks the route
// for a session and goes to its URL. It is there while the subscription has
// not ended - the payment-suspended office first of all.

const paymentSuspendedView: ProgressView = {
  ...liveView,
  serviceState: "suspended",
  ready: false,
  subscription: { ...liveView.subscription!, status: "unpaid" },
  lifecycle: null,
};

describe("the card and payment button", () => {
  const PORTAL = "/api/billing/portal";
  const staticPage = (view: ProgressView): HTMLElement => {
    const page = document.createElement("div");
    page.innerHTML = renderToStaticMarkup(
      createElement(OfficeView, {
        language: "en",
        initial: view,
        instanceId: view.instanceId,
      }),
    );
    return page;
  };

  test("shown while the subscription has not ended, in the plan card; not for an ended one or none", () => {
    for (const [state, view, shown] of [
      ["active", liveView, true],
      [
        "past due",
        {
          ...liveView,
          subscription: { ...liveView.subscription!, status: "past_due" },
        },
        true,
      ],
      ["payment-suspended", paymentSuspendedView, true],
      ["ended", suspendedView, false],
      ["no subscription", { ...liveView, subscription: null }, false],
    ] as const) {
      const page = staticPage(view);
      // The enabling condition: the plan card is drawn either way.
      expect([
        state,
        page.querySelector('[data-testid="office-tier"]') !== null,
      ]).toEqual([state, true]);
      const button = page.querySelector<HTMLButtonElement>(
        '[data-testid="billing-portal"]',
      );
      expect([state, button !== null]).toEqual([state, shown]);
      if (button) {
        expect([state, button.disabled]).toEqual([state, false]);
        expect([
          state,
          page.querySelector('[data-testid="office-tier"]')!.contains(button),
        ]).toEqual([state, true]);
        expect([state, (button.textContent ?? "").trim().length > 0]).toEqual([
          state,
          true,
        ]);
      }
    }
  });

  async function mount(
    language: SupportedLanguageCode,
    view: ProgressView,
  ): Promise<HTMLElement> {
    await act(async () => root?.unmount());
    box?.remove();
    box = document.createElement("div");
    document.body.append(box);
    root = createRoot(box);
    await act(async () => {
      root!.render(
        createElement(OfficeView, {
          language,
          initial: view,
          instanceId: view.instanceId,
        }),
      );
    });
    return box;
  }

  async function press(page: HTMLElement): Promise<void> {
    const button = page.querySelector<HTMLButtonElement>(
      '[data-testid="billing-portal"]',
    );
    expect(button !== null && !button.disabled).toBe(true);
    await act(async () => {
      button!.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  test("a press asks the route for this office's session and goes to its URL", async () => {
    const assign = spyOn(window.location, "assign").mockImplementation(
      () => {},
    );
    try {
      answers = {
        [PORTAL]: () =>
          Response.json({
            ok: true,
            url: "https://billing.stripe.example/s/1",
          }),
      };
      const page = await mount("en", paymentSuspendedView);
      await press(page);
      expect(sent).toEqual([
        {
          url: PORTAL,
          method: "POST",
          body: { instanceId: paymentSuspendedView.instanceId },
        },
      ]);
      expect(assign.mock.calls).toEqual([
        ["https://billing.stripe.example/s/1"],
      ]);
      expect(
        page.querySelector('[data-testid="billing-portal-failed"]'),
      ).toBeNull();
      // Back from Stripe's page can restore this page from the back/forward
      // cache as it was: the button must be pressable again.
      expect(
        page.querySelector<HTMLButtonElement>('[data-testid="billing-portal"]')!
          .disabled,
      ).toBe(false);
    } finally {
      assign.mockRestore();
    }
  });

  for (const { code: language } of SUPPORTED_LANGUAGES) {
    test(`${language}: a refused or failed press stays on the page and says so in one whole sentence`, async () => {
      const assign = spyOn(window.location, "assign").mockImplementation(
        () => {},
      );
      try {
        const outcomes: (string | null)[] = [];
        for (const mode of ["refused", "no-reason", "unreachable"] as const) {
          sent = [];
          clicked = [];
          answers =
            mode === "refused"
              ? {
                  [PORTAL]: () =>
                    Response.json(
                      { ok: false, reason: "stripe" },
                      { status: 409 },
                    ),
                }
              : {};
          failure = mode === "unreachable" ? "unreachable" : "no-reason";
          const page = await mount(language, paymentSuspendedView);
          await press(page);
          // The enabling condition: the press reached the route.
          expect([mode, sent.map((r) => r.url)]).toEqual([mode, [PORTAL]]);
          const callout = page.querySelector(
            '[data-testid="billing-portal-failed"]',
          );
          expect([mode, callout?.classList.contains("callout-danger")]).toEqual(
            [mode, true],
          );
          const text = callout?.textContent ?? "";
          expect([mode, /^(?!\p{Ll})\p{L}/u.test(text)]).toEqual([mode, true]);
          expect([mode, /[.!?。]$/u.test(text)]).toEqual([mode, true]);
          expect([
            mode,
            page.querySelector<HTMLButtonElement>(
              '[data-testid="billing-portal"]',
            )!.disabled,
          ]).toEqual([mode, false]);
          outcomes.push(text);
        }
        expect(assign.mock.calls.length).toBe(0);
        // One sentence, however the press failed.
        expect(new Set(outcomes).size).toBe(1);
      } finally {
        failure = "no-reason";
        assign.mockRestore();
      }
    });
  }
});

// A subscription Stripe ended (task 4f950673). Its timeline has no grace week
// (graceEnd null), whatever the subscription's own cancellation policy says:
// a legacy-policy subscription must get the no-grace sentence with the real
// date, never the grace sentence (which would print day(null)).
describe("an office whose subscription Stripe ended", () => {
  const RESTART_BY = Date.UTC(2027, 1, 14);
  const endedView = (
    phase: "power_off_due" | "suspended",
    policy: "legacy" | "launch",
  ): ProgressView => ({
    ...liveView,
    serviceState: phase === "suspended" ? "suspended" : "live",
    ready: false,
    subscription: {
      ...liveView.subscription!,
      status: "canceled",
      endedAt: Date.UTC(2027, 0, 31),
      customerCancelled: false,
      cancellationPolicy: policy,
    },
    lifecycle: {
      phase,
      graceEnd: null,
      retentionEnd: RESTART_BY,
      poweredOff: phase === "suspended",
      reinstate:
        phase === "suspended"
          ? { allowed: true, reason: null }
          : {
              allowed: false,
              code: "power_off_not_proven",
              reason: "The English sentence the server sent.",
            },
    },
  });
  const page = (view: ProgressView): HTMLElement => {
    const box = document.createElement("div");
    box.innerHTML = renderToStaticMarkup(
      createElement(OfficeView, {
        language: "en",
        initial: view,
        instanceId: view.instanceId,
      }),
    );
    return box;
  };
  const shown = (box: HTMLElement, testId: string): boolean =>
    box.querySelector(`[data-testid="${testId}"]`) !== null;

  test.each(["legacy", "launch"] as const)(
    "being powered off (policy %s): the no-grace sentence with the date, no grace, no cancel offer",
    (policy) => {
      const box = page(endedView("power_off_due", policy));
      expect([policy, shown(box, "cancel-power-off")]).toEqual([policy, true]);
      expect([policy, shown(box, "cancel-grace")]).toEqual([policy, false]);
      expect([policy, shown(box, "cancel-button")]).toEqual([policy, false]);
      const text =
        box.querySelector('[data-testid="cancel-power-off"]')?.textContent ??
        "";
      expect([policy, text.includes("2027-02-14")]).toEqual([policy, true]);
    },
  );

  test("suspended: the suspension and its date, and the restart offered", () => {
    const box = page(endedView("suspended", "legacy"));
    expect(shown(box, "cancel-suspended")).toBe(true);
    expect(
      (
        box.querySelector('[data-testid="cancel-suspended"]')?.textContent ?? ""
      ).includes("2027-02-14"),
    ).toBe(true);
    expect(shown(box, "reinstate-button")).toBe(true);
    expect(shown(box, "cancel-button")).toBe(false);
  });
});

describe("an end that the customer did not schedule", () => {
  // "Keep my office" undoes only an end the customer scheduled. For an end set
  // by a dispute or anything else, the page names the date and the support
  // address instead, and offers no undo.
  const PERIOD_END = liveView.subscription!.currentPeriodEnd!;
  const scheduledView = (
    by: "customer" | "dispute" | "other" | null,
    policy: "legacy" | "launch",
  ): ProgressView => ({
    ...liveView,
    subscription: {
      ...liveView.subscription!,
      cancelAtPeriodEnd: true,
      scheduledEndBy: by,
      cancellationPolicy: policy,
    },
  });
  const page = (view: ProgressView): HTMLElement => {
    const box = document.createElement("div");
    box.innerHTML = renderToStaticMarkup(
      createElement(OfficeView, {
        language: "en",
        initial: view,
        instanceId: view.instanceId,
      }),
    );
    return box;
  };
  const count = (box: HTMLElement, selector: string): number =>
    box.querySelectorAll(selector).length;
  const panelText = (box: HTMLElement): string =>
    box.querySelector('[data-testid="cancel-scheduled-billing"]')
      ?.textContent ?? "";

  const CASES = (["dispute", "other", null] as const).flatMap((by) =>
    (["legacy", "launch"] as const).map(
      (policy) => [String(by), policy, by] as const,
    ),
  );
  test.each(CASES)(
    "set by %s (policy %s): no Keep my office, the end date and a support mail link",
    (_name, policy, by) => {
      const box = page(scheduledView(by, policy));
      const label = [by, policy];
      expect([
        ...label,
        count(box, '[data-testid="uncancel-button"]'),
        count(box, '[data-testid="uncancel-caveat"]'),
        count(box, '[data-testid="cancel-button"]'),
        count(box, '[data-testid="cancel-scheduled-billing"]'),
        count(
          box,
          `[data-testid="cancel-scheduled-billing"] a[href="mailto:${SUPPORT_EMAIL}"]`,
        ),
        panelText(box).includes(
          new Date(PERIOD_END).toISOString().slice(0, 10),
        ),
      ]).toEqual([...label, 0, 0, 0, 1, 1, true]);
    },
  );

  test("a dispute says why; another reason does not claim one", () => {
    // The two must read differently: the dispute sentence names the reason,
    // and the other one must not borrow it.
    for (const policy of ["legacy", "launch"] as const) {
      const dispute = panelText(page(scheduledView("dispute", policy)));
      const other = panelText(page(scheduledView("other", policy)));
      expect([policy, dispute.length > 0, dispute === other]).toEqual([
        policy,
        true,
        false,
      ]);
    }
  });

  test.each(["legacy", "launch"] as const)(
    "set by the customer (policy %s): Keep my office as before, no support panel",
    (policy) => {
      const box = page(scheduledView("customer", policy));
      expect([
        policy,
        count(box, '[data-testid="uncancel-button"]'),
        count(box, '[data-testid="cancel-scheduled"]'),
        count(box, '[data-testid="cancel-scheduled-billing"]'),
      ]).toEqual([policy, 1, 1, 0]);
    },
  );
});

// THE ATTENTION MESSAGE (task e293d062). The projection decides the case; the
// page says it, with the times, and says whether to email us now or later.
describe("the attention message", () => {
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  const RAISED = Date.UTC(2030, 0, 15, 12);
  type Item = ProgressView["attention"][number];
  const item = (kind: Item["kind"], over: Partial<Item> = {}): Item => ({
    kind,
    reasonClass: "operation_condition",
    severity: "critical",
    raisedAt: RAISED,
    acknowledged: false,
    emailAfter: RAISED + (kind === "office_down" ? 15 * MINUTE : 12 * HOUR),
    restartedAt: null,
    summary: "English from the projection",
    ...over,
  });
  const office = (
    attention: Item[],
    over: Partial<ProgressView> = {},
  ): ProgressView => {
    const ready = attention.every((a) => a.kind.startsWith("office"));
    return {
      ...liveView,
      asOf: RAISED + HOUR,
      ready,
      serviceState: ready ? "live" : "provisioning",
      attention,
      ...over,
    };
  };
  const show = async (view: ProgressView) => {
    await act(async () => root?.unmount());
    box?.remove();
    box = document.createElement("div");
    document.body.append(box);
    root = createRoot(box);
    await act(async () => {
      root!.render(
        createElement(OfficeView, {
          language: "en",
          initial: view,
          instanceId: view.instanceId,
        }),
      );
    });
    return read();
  };
  const read = () => {
    const callout = box!.querySelector<HTMLElement>(
      '[data-testid="attention"]',
    );
    const status = box!.querySelector('[data-testid="office-status"]')!;
    return {
      group: callout?.getAttribute("data-attention") ?? null,
      email: callout?.getAttribute("data-email") ?? null,
      text: callout?.textContent ?? null,
      lines: callout?.querySelectorAll("li").length ?? 0,
      advice: [...(callout?.querySelectorAll("p") ?? [])].map(
        (line) => line.textContent ?? "",
      ),
      times: [...(callout?.querySelectorAll("time") ?? [])].map((time) =>
        Date.parse(time.getAttribute("datetime") ?? ""),
      ),
      mail:
        callout?.querySelector(`a[href="mailto:${SUPPORT_EMAIL}"]`)
          ?.textContent ?? null,
      state: status.getAttribute("data-state"),
      status: status.textContent,
    };
  };

  const DEADLINE = RAISED + 12 * HOUR;
  const DOWN_DEADLINE = RAISED + 15 * MINUTE;
  test.each<[Item["kind"], number, string, string, number[], string]>([
    ["office_down", 14, "down", "after", [RAISED, DOWN_DEADLINE], "failed"],
    ["office_problem", 60, "problem", "after", [RAISED, DEADLINE], "done"],
    ["setup_slow", 60, "setup", "after", [RAISED, DEADLINE], "active"],
    ["setup_overdue", 60, "setup", "after", [RAISED, DEADLINE], "active"],
    ["setup_problem", 60, "setup", "after", [RAISED, DEADLINE], "active"],
    // The deadline is over: no date in the past to wait for.
    ["office_down", 15, "down", "now", [RAISED], "failed"],
    ["office_problem", 12 * 60, "problem", "now", [RAISED], "done"],
    ["setup_slow", 100 * 60, "setup", "now", [RAISED], "active"],
  ])(
    "%s, read %i minutes after: %s, email %s",
    async (kind, minutes, group, email, times, state) => {
      const page = await show(
        office([item(kind)], { asOf: RAISED + minutes * MINUTE }),
      );
      expect(page).toMatchObject({
        group,
        email,
        times,
        state,
        mail: SUPPORT_EMAIL,
      });
    },
  );

  test("the wait and the call to email now do not read the same", async () => {
    for (const kind of [
      "office_down",
      "office_problem",
      "setup_problem",
    ] as const) {
      const wait = await show(office([item(kind)], { asOf: RAISED }));
      const now = await show(office([item(kind)], { asOf: DEADLINE }));
      expect([kind, wait.email, now.email]).toEqual([kind, "after", "now"]);
      // The advice itself, not only the time that goes away.
      expect([kind, wait.advice.at(-1) === now.advice.at(-1)]).toEqual([
        kind,
        false,
      ]);
    }
  });

  // Many of these alarms are over in minutes, and in some of them the
  // office works and only our check does not get through (task 4a261b47).
  test("a down office always says what to do when it opens, and never waits in the words of the other cases", async () => {
    const down = (asOf: number, over: Partial<Item> = {}) =>
      show(office([item("office_down", over)], { asOf }));
    const wait = await down(RAISED);
    const now = await down(DOWN_DEADLINE);
    const restartedAt = RAISED + MINUTE;
    const restarted = await down(RAISED + 6 * MINUTE, {
      restartedAt,
      emailAfter: restartedAt,
    });
    expect([wait.email, now.email, restarted.email]).toEqual([
      "after",
      "now",
      "now",
    ]);
    const others = [
      ...(await show(office([item("office_problem")]))).advice,
      ...(await show(office([item("setup_slow")]))).advice,
    ];
    expect(others).toHaveLength(2);
    expect(wait.advice.filter((line) => others.includes(line))).toEqual([]);
    expect(
      wait.advice.filter(
        (line) => now.advice.includes(line) && restarted.advice.includes(line),
      ),
    ).toHaveLength(1);
  });

  test("an open page goes from the wait to email now at the next poll", async () => {
    let poll: (() => void) | undefined;
    const real = globalThis.setTimeout;
    const spy = spyOn(globalThis, "setTimeout").mockImplementation(((
      run: () => void,
      ms?: number,
    ) => {
      if (ms !== 30_000) return real(run, ms);
      poll = run;
      return 0;
    }) as typeof setTimeout);
    try {
      const view = office([item("office_down")], { asOf: DOWN_DEADLINE - 1 });
      expect((await show(view)).email).toBe("after");
      const mounted = box!.querySelector("main")!;
      mounted.setAttribute("data-same-page", "");
      // Only the server's clock has moved.
      polled = { ...view, asOf: DOWN_DEADLINE };
      await act(async () => {
        poll!();
        await new Promise((resolve) => real(resolve, 5));
      });
      expect(read()).toMatchObject({ email: "now", times: [RAISED] });
      expect(box!.querySelectorAll("main[data-same-page]").length).toBe(1);
    } finally {
      polled = null;
      spy.mockRestore();
    }
  });

  test("a down office: the head stops saying ready, and a restart that did not help is told with its time", async () => {
    const well = await show(office([]));
    expect(well).toMatchObject({ group: null, state: "done" });
    const down = await show(office([item("office_down")]));
    expect(down.status).not.toBe(well.status);
    const restartedAt = RAISED + HOUR / 2;
    const again = await show(office([item("office_down", { restartedAt })]));
    expect(again).toMatchObject({
      group: "down",
      email: "now",
      times: [RAISED, restartedAt],
    });
  });

  // The office page and the office's card on the home page say the same word
  // in the same look (task ffed43ae): deleted, then powered off, then not
  // answering, then the setup.
  const facts = { ready: true, poweredOff: false, ended: false };
  test.each<
    [
      string,
      Item["kind"][],
      Partial<ProgressView>,
      Omit<OfficeCard, "instanceId" | "officeName" | "hostname" | "plan">,
      string,
      PlainMessageKey,
    ]
  >([
    ["set up", [], {}, { ...facts, notAnswering: false }, "done", "home.ready"],
    [
      "in setup",
      [],
      { ready: false, serviceState: "provisioning" },
      { ...facts, ready: false, notAnswering: false },
      "active",
      "home.notReady",
    ],
    [
      "down",
      ["office_down"],
      {},
      { ...facts, notAnswering: true },
      "failed",
      "office.notAnswering",
    ],
    [
      "down, and not ready",
      ["office_down"],
      { ready: false },
      { ...facts, ready: false, notAnswering: true },
      "failed",
      "office.notAnswering",
    ],
    [
      "down and powered off",
      ["office_down"],
      { serviceState: "suspended" },
      { ...facts, poweredOff: true, notAnswering: true },
      "powered-off",
      "home.poweredOff",
    ],
    [
      "down, powered off and deleted",
      ["office_down"],
      { serviceState: "suspended", ended: true },
      { ready: true, poweredOff: true, ended: true, notAnswering: true },
      "ended",
      "home.ended",
    ],
  ])(
    "%s: the page and the home page's card show the same chip",
    async (_name, kinds, over, card, state, word) => {
      const i18n = webTranslatorFor("en");
      const view = office(
        kinds.map((kind) => item(kind)),
        over,
      );
      const page = await show(view);
      const home = document.createElement("div");
      home.innerHTML = renderToStaticMarkup(
        createElement(Dashboard, {
          i18n,
          offices: [
            {
              instanceId: view.instanceId,
              officeName: view.officeName,
              hostname: view.hostname,
              plan: view.tier,
              ...card,
            },
          ],
        }),
      );
      const chips = [...home.querySelectorAll("[data-state]")].map((chip) => [
        chip.getAttribute("data-state"),
        chip.textContent,
      ]);
      expect({ page: [page.state, page.status], home: chips }).toEqual({
        page: [state, i18n.t(word)],
        home: [[state, i18n.t(word)]],
      });
    },
  );

  test("we say that we have no access only when our key is gone", async () => {
    const text = async (state: ProgressView["access"]["state"]) =>
      (
        await show(
          office([item("office_down")], {
            access: { state, expiresAt: null, ceilingProven: true },
          }),
        )
      ).text;
    const held = await text("held");
    expect(await text("needs_attention")).toBe(held);
    expect(await text("gone")).not.toBe(held);
  });

  test("several items of a setup: a line each, and the times of the first", async () => {
    const later = item("setup_overdue", {
      raisedAt: RAISED + HOUR,
      emailAfter: DEADLINE + HOUR,
    });
    const page = await show(
      office([later, item("setup_slow")], { asOf: RAISED + 2 * HOUR }),
    );
    expect(page).toMatchObject({
      group: "setup",
      email: "after",
      lines: 2,
      times: [RAISED, DEADLINE],
    });
  });

  test("an item we have seen says so, and a down office still says to email now", async () => {
    for (const kind of ["office_down", "setup_slow"] as const) {
      const fresh = await show(office([item(kind)]));
      const seen = await show(office([item(kind, { acknowledged: true })]));
      expect([kind, seen.text === fresh.text]).toEqual([kind, false]);
      expect([kind, seen.email]).toEqual([kind, fresh.email]);
    }
  });

  test("an office that was set up reads nothing of a setup", async () => {
    for (const kind of ["office_down", "office_problem"] as const)
      for (const asOf of [RAISED + HOUR, DEADLINE]) {
        const { text } = await show(office([item(kind)], { asOf }));
        expect(text!.length).toBeGreaterThan(0);
        expect(text).not.toMatch(/set.?up/i);
      }
  });
});
