// The Model providers card while the owner changes tab or member (task
// 92c30c31). Both panels stay mounted, so a typed key survives a tab change;
// a key typed for a member, or a late answer about them, never shows under
// the next one. The tabs: IntegrationsView.provider-tabs.dom.test.tsx.

import { afterAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import { dataChips } from "../test-support/data-values.ts";

setUpDomTestFile();

const { setApiShim } = await import("../api.ts");
const { IntegrationsFake } =
  await import("../test-support/integrations-fake.ts");
const { act } = await import("@testing-library/react");
const { createElement } = await import("react");
const { USERS, card, click, pick, stateFor, type } =
  await import("../test-support/integrations-page-fixture.ts");
const {
  Page,
  block,
  inUse,
  lines,
  mount,
  openTab,
  out,
  reachable,
  scopeTab,
  wire,
} = await import("../test-support/provider-tabs-fixture.ts");
afterAll(() => setApiShim(null));

type View = Awaited<ReturnType<typeof mount>>;
type Scope = "office" | "personal";

let fake: InstanceType<typeof IntegrationsFake>;
beforeEach(() => {
  fake = new IntegrationsFake({ username: "Ricky", owner: true }, [
    "Ricky",
    "Stephen",
    "Lena",
  ]).install();
  fake.accounts = [
    wire("codex", "office", inUse),
    wire("codex", "personal", out),
    wire("claude", "office", inUse),
    wire("claude", "personal", out),
  ];
});

const keyField = (view: View, scope: Scope, provider: "claude" | "codex") =>
  block(view, scope, provider).querySelector<HTMLInputElement>(
    "[data-provider-api-key-input]",
  );

describe("what a tab change and a member change keep", () => {
  it("keeps a typed key across tabs, and drops one typed for the member picked before", async () => {
    fake.memberAccounts.set("stephen", [
      wire("claude", "personal", { ...out, ...inUse }),
    ]);
    fake.memberAccounts.set("lena", [
      wire("claude", "personal", { ...out, ...inUse }),
    ]);
    const view = await mount();
    const openKey = (scope: Scope) =>
      click(
        block(view, scope, "claude").querySelector(
          "[data-provider-api-key-open]",
        ),
      );
    await openKey("office");
    await type(keyField(view, "office", "claude"), "office-key");

    await click(scopeTab(view, "personal"));
    await pick(view, "Stephen");
    await openKey("personal");
    await type(keyField(view, "personal", "claude"), "stephen-key");
    await click(scopeTab(view, "office"));
    expect(keyField(view, "office", "claude")?.value).toBe("office-key");
    await click(scopeTab(view, "personal"));
    expect(keyField(view, "personal", "claude")?.value).toBe("stephen-key");

    await pick(view, "Lena");
    expect(block(view, "personal", "claude")).not.toBeNull();
    expect(keyField(view, "personal", "claude")).toBeNull();
    // The office's form is not Stephen's: it is still open.
    expect(keyField(view, "office", "claude")?.value).toBe("office-key");
  });

  it("shows no late answer for the member picked before under the next one", async () => {
    const STEPHEN = "stephen-codex@example.com";
    fake.memberAccounts.set("stephen", [
      wire("claude", "personal", out),
      wire("codex", "personal", { ...inUse, accountLabel: STEPHEN }),
    ]);
    const lena = [
      wire("claude", "personal", { ...out, ...inUse }),
      wire("codex", "personal", out),
      wire("codex", "office", inUse),
    ];
    fake.memberAccounts.set("lena", lena);
    const LENA_LINES = {
      office: { state: "used", works: "codex", broken: null },
      personal: { state: "used", works: null, broken: "claude" },
    };
    const originalOpen = window.open;
    window.open = () =>
      ({ close() {}, location: { href: "" }, opener: null }) as never;
    try {
      const view = await mount();
      await click(scopeTab(view, "personal"));
      // A read of Stephen's that answers once Lena is on the card.
      const read = fake.hold("/api/users/Stephen/provider-accounts");
      await pick(view, "Stephen");
      expect(
        fake.requests("GET", "/api/users/Stephen/provider-accounts").length,
      ).toBeGreaterThan(0);
      await pick(view, "Lena");
      expect(lines(view)).toEqual(LENA_LINES);
      await act(async () => read());
      expect(lines(view)).toEqual(LENA_LINES);
      expect(card(view, "personal").textContent).not.toContain(STEPHEN);

      // A start on Stephen's card that answers once Lena is on it.
      await pick(view, "Stephen");
      const start = fake.hold(
        "/api/users/Stephen/provider-accounts/claude/login",
      );
      await click(
        block(view, "personal", "claude").querySelector(
          "[data-start-provider-login]",
        ),
      );
      expect(
        fake.requests(
          "POST",
          "/api/users/Stephen/provider-accounts/claude/login",
        ),
      ).toHaveLength(1);
      await pick(view, "Lena");
      await act(async () => start());
      expect(lines(view)).toEqual(LENA_LINES);
      expect(
        block(view, "personal", "claude").querySelector(
          "[data-own-login-controls]",
        ),
      ).toBeNull();
    } finally {
      window.open = originalOpen;
    }
  });

  // A provider check can take seconds: what an earlier visit showed is not
  // the answer for this one.
  it("waits for a new read of a member the owner comes back to", async () => {
    fake.memberAccounts.set("stephen", [
      wire("claude", "personal", { ...inUse, accountLabel: "old@example.com" }),
      wire("codex", "office", inUse),
    ]);
    const view = await mount();
    await click(scopeTab(view, "personal"));
    await pick(view, "Stephen");
    expect(card(view, "personal").textContent).toContain("old@example.com");
    await pick(view, "");
    fake.memberAccounts.set("stephen", [
      wire("claude", "personal", { ...out, ...inUse }),
      wire("codex", "office", inUse),
    ]);
    const read = fake.hold("/api/users/Stephen/provider-accounts");
    await pick(view, "Stephen");
    const seen = () => ({
      line: lines(view).personal.state,
      claude: block(view, "personal", "claude")
        .querySelector("[data-provider-account-state]")
        ?.getAttribute("data-provider-account-state"),
    });
    expect(seen()).toEqual({ line: "loading", claude: "checking" });
    await act(async () => read());
    expect(seen()).toEqual({ line: "used", claude: "not_connected" });
  });

  // React clears a longhand it removes beside a shorthand that stays, so the
  // card would keep a border in the text's color. happy-dom does not compute
  // it: React's own warning is the signal.
  it("is orange only on the picked member's own panel, and gets its own border back", async () => {
    const warned = spyOn(console, "error").mockImplementation(() => {});
    try {
      const view = await mount();
      const orange = () =>
        view.container
          .querySelector("[data-provider-tabs]")!
          .getAttribute("style")!
          .includes("--orange-border");
      const seen = [orange()];
      await click(scopeTab(view, "personal"));
      await pick(view, "Lena");
      seen.push(orange());
      await click(scopeTab(view, "office"));
      seen.push(orange());
      await click(scopeTab(view, "personal"));
      seen.push(orange());
      await pick(view, "");
      seen.push(orange());
      expect(seen).toEqual([false, true, false, true, false]);
      expect(
        warned.mock.calls.filter(([text]) =>
          String(text).includes("style property during rerender"),
        ).length,
      ).toBe(0);
    } finally {
      warned.mockRestore();
    }
  });

  it("says that a picked member left the office, on the tab the owner has open", async () => {
    const view = await mount();
    await click(scopeTab(view, "personal"));
    await pick(view, "Lena");
    await click(scopeTab(view, "office"));
    const without = new Map(USERS);
    without.delete("lena");
    view.rerender(
      createElement(Page, { state: stateFor("Ricky", "u1", "owner", without) }),
    );
    await act(async () => {});
    const notes = [...view.container.querySelectorAll("[data-member-gone]")];
    expect(notes.map((el) => [reachable(el), dataChips(el)])).toEqual([
      [true, ["Lena"]],
    ]);
    expect(openTab(view)).toEqual(["office"]);
    expect(
      card(view, "personal").getAttribute("data-integrations-member"),
    ).toBeNull();
  });
});
