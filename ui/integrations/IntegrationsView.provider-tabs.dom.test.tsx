// Model providers is one card with two tabs, Office-wide and Personal (task
// 92c30c31). A tab hides the other sign-ins, so the card must not hide what
// matters there: which tab the member's agents run on, a sign-in that does
// not work, a failed read. Both panels stay in the page, so the card keeps
// its height. What a tab change and a member change keep:
// IntegrationsView.provider-tabs-keep.dom.test.tsx.

import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import { dataChips } from "../test-support/data-values.ts";

setUpDomTestFile();

const { ApiError, setApiShim } = await import("../api.ts");
const { IntegrationsFake } =
  await import("../test-support/integrations-fake.ts");
const { act, fireEvent } = await import("@testing-library/react");
const { MEMBER, OWNER, card, click, pick, tab } =
  await import("../test-support/integrations-page-fixture.ts");
const { inUse, lines, mount, openTab, out, reachable, scopeTab, wire } =
  await import("../test-support/provider-tabs-fixture.ts");
afterAll(() => setApiShim(null));

type View = Awaited<ReturnType<typeof mount>>;
type Scope = "office" | "personal";

// The viewer's Codex agents run on the office sign-in, their Claude agents on
// a personal one that expired.
const VIEWER = [
  wire("codex", "office", inUse),
  wire("codex", "personal", out),
  wire("claude", "office"),
  wire("claude", "personal", { ...out, ...inUse }),
];
const VIEWER_LINES = {
  office: { state: "used", works: "codex", broken: null },
  personal: { state: "used", works: null, broken: "claude" },
};

let fake: InstanceType<typeof IntegrationsFake>;
function serve(owner: boolean) {
  fake = new IntegrationsFake(
    { username: owner ? "Ricky" : "Stephen", owner },
    ["Ricky", "Stephen", "Lena"],
  ).install();
  fake.officeSettings = {
    version: "1",
    memberUsageCap: false,
    memberUsageShare: 50,
    providerFallback: false,
  };
  fake.accounts = VIEWER;
}
beforeEach(() => serve(true));

// The panels a member can reach, and whether the other one is out of sight
// while it keeps its place in the page.
const panels = (view: View) => {
  const of = (scope: Scope) => {
    const inert = card(view, scope).closest<HTMLElement>("[inert]");
    return inert === null
      ? "shown"
      : inert.style.visibility === "hidden" &&
          inert.style.display !== "none" &&
          !inert.hidden
        ? "held"
        : `inert, visibility ${inert.style.visibility || "unset"}`;
  };
  return { office: of("office"), personal: of("personal") };
};
const plain = (state: string) => ({ state, works: null, broken: null });
describe("which tab is open", () => {
  it("an owner starts on Office-wide and a member on Personal, with the other panel out of reach in its place", async () => {
    const owner = await mount(OWNER);
    expect({ open: openTab(owner), ...panels(owner) }).toEqual({
      open: ["office"],
      office: "shown",
      personal: "held",
    });
    await click(scopeTab(owner, "personal"));
    expect({ open: openTab(owner), ...panels(owner) }).toEqual({
      open: ["personal"],
      office: "held",
      personal: "shown",
    });
    owner.unmount();

    serve(false);
    const member = await mount(MEMBER);
    expect({ open: openTab(member), ...panels(member) }).toEqual({
      open: ["personal"],
      office: "held",
      personal: "shown",
    });
  });

  it("opens on Personal for a member picked on another tab, and stays there on the way back to yours", async () => {
    const view = await mount();
    // An Office-wide choice from before the pick does not win over it.
    await click(scopeTab(view, "personal"));
    await click(scopeTab(view, "office"));
    await tab(view, "variables");
    await pick(view, "Lena");
    await tab(view, "providers");
    expect(openTab(view)).toEqual(["personal"]);
    await click(card(view, "personal").querySelector("[data-back-to-yours]"));
    expect(
      card(view, "personal").getAttribute("data-integrations-member"),
    ).toBeNull();
    expect(openTab(view)).toEqual(["personal"]);
  });

  it("works from the keyboard as one tab stop, and each tab names its panel", async () => {
    const view = await mount();
    const stops = () =>
      (["office", "personal"] as const).filter(
        (scope) => scopeTab(view, scope)!.tabIndex === 0,
      );
    const press = async (key: string) => {
      await act(async () => {
        fireEvent.keyDown(document.activeElement!, { key });
      });
      return {
        open: openTab(view),
        stops: stops(),
        focus: document.activeElement?.getAttribute("data-scope-tab"),
      };
    };
    const at = (scope: Scope) => ({
      open: [scope],
      stops: [scope],
      focus: scope,
    });
    expect(stops()).toEqual(["office"]);
    scopeTab(view, "office")!.focus();
    expect(await press("ArrowRight")).toEqual(at("personal"));
    expect(await press("ArrowLeft")).toEqual(at("office"));
    expect(await press("End")).toEqual(at("personal"));
    expect(await press("Home")).toEqual(at("office"));
    for (const scope of ["office", "personal"] as const) {
      const named = scopeTab(view, scope)!.getAttribute("aria-controls");
      const panel = named === null ? null : document.getElementById(named);
      expect(panel?.getAttribute("role")).toBe("tabpanel");
      expect(panel === card(view, scope)).toBe(true);
    }
  });
});

describe("the line of each tab", () => {
  it("waits for the first answer, says which agents run there, and stays through a Refresh", async () => {
    const release = fake.hold("/api/me/provider-accounts");
    const view = await mount();
    expect(lines(view)).toEqual({
      office: plain("loading"),
      personal: plain("loading"),
    });
    await act(async () => release());
    expect(lines(view)).toEqual(VIEWER_LINES);

    const refresh = fake.hold("/api/me/provider-accounts/refresh");
    await click(card(view, "office").querySelector("[data-providers-refresh]"));
    // The enabling condition: the Refresh is out.
    expect(
      fake.requests("POST", "/api/me/provider-accounts/refresh"),
    ).toHaveLength(1);
    expect(lines(view)).toEqual(VIEWER_LINES);
    await act(async () => refresh());
  });

  it("speaks of the picked member on both tabs, from that member's sign-ins", async () => {
    // Lena: Claude on her own sign-in, Codex on an office one that is out.
    fake.memberAccounts.set("lena", [
      wire("claude", "personal", inUse),
      wire("claude", "office"),
      wire("codex", "personal", out),
      wire("codex", "office", { ...out, ...inUse }),
    ]);
    const view = await mount();
    const names = (scope: Scope) =>
      dataChips(scopeTab(view, scope)!.querySelector("[data-scope-used]"));
    expect([names("office"), names("personal")]).toEqual([[], []]);

    await click(scopeTab(view, "personal"));
    const release = fake.hold("/api/users/Lena/provider-accounts");
    await pick(view, "Lena");
    // Never the viewer's own lines under her name.
    expect(lines(view)).toEqual({
      office: plain("loading"),
      personal: plain("loading"),
    });
    await act(async () => release());
    const lena = {
      office: { state: "used", works: null, broken: "codex" },
      personal: { state: "used", works: "claude", broken: null },
    };
    expect(lines(view)).toEqual(lena);
    expect([names("office"), names("personal")]).toEqual([["Lena"], ["Lena"]]);

    // The same with Office-wide open, where the Personal tab still names her.
    await click(scopeTab(view, "office"));
    expect(lines(view)).toEqual(lena);
    const personal = scopeTab(view, "personal")!.cloneNode(true) as Element;
    personal.querySelector("[data-scope-used]")!.remove();
    expect(dataChips(personal)).toContain("Lena");
  });

  it("claims nothing when the read fails, and says why once, whichever tab is open", async () => {
    serve(false);
    const shim = fake.handle.bind(fake);
    setApiShim(async (method, path, body) => {
      if (path === "/api/me/provider-accounts")
        throw new ApiError(500, "internal", "Could not reach the provider");
      return shim(method, path, body);
    });
    const view = await mount(MEMBER);
    expect(lines(view)).toEqual({
      office: plain("unknown"),
      personal: plain("unknown"),
    });
    const alerts = () =>
      [...view.container.querySelectorAll('[role="alert"]')]
        .filter((el) => el.textContent === "Could not reach the provider")
        .map(reachable);
    expect(alerts()).toEqual([true]);
    await click(scopeTab(view, "office"));
    expect(alerts()).toEqual([true]);
  });
});

it("marks the Personal tab when someone changed the viewer's sign-ins, in words too", async () => {
  const dots = (view: View) =>
    [...view.container.querySelectorAll("[data-changes-dot]")].map((el) => ({
      tab: el.closest("[data-scope-tab]")?.getAttribute("data-scope-tab"),
      says: (el.textContent ?? "").trim().length > 0,
    }));
  const none = await mount();
  expect(scopeTab(none, "personal")).not.toBeNull();
  expect(dots(none)).toEqual([]);
  none.unmount();

  fake.changes = [
    {
      time: Date.now(),
      by: "Lena",
      kind: "provider",
      action: "removed",
      name: "claude",
    },
  ];
  const view = await mount();
  expect(openTab(view)).toEqual(["office"]);
  expect(dots(view)).toEqual([{ tab: "personal", says: true }]);
  // The list is the viewer's own: not on another member's card.
  await pick(view, "Lena");
  expect(dots(view)).toEqual([]);
});

// Nil, 2026-12-22: the usage switches are the office's, so they stand under
// the tabs whichever tab is open. role-layout has them disabled for a member.
it("keeps the usage switches on their own card under the tabs, whichever tab is open", async () => {
  const view = await mount();
  const seen = () => {
    const tabs = view.container.querySelector("[data-provider-tabs]");
    const usage = [
      ...view.container.querySelectorAll("[data-member-usage-card]"),
    ];
    return {
      cards: usage.length,
      insideTabs: usage.some((el) => tabs?.contains(el) === true),
      underTabs: usage.every(
        (el) =>
          tabs !== null &&
          (tabs.compareDocumentPosition(el) &
            Node.DOCUMENT_POSITION_FOLLOWING) !==
            0,
      ),
      reachable: usage.every(reachable),
    };
  };
  const own = {
    cards: 1,
    insideTabs: false,
    underTabs: true,
    reachable: true,
  };
  expect(seen()).toEqual(own);
  await click(scopeTab(view, "personal"));
  expect(seen()).toEqual(own);
});
