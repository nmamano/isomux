// The Integrations page on a cold load (task 482193cb): App mounts it before
// the session is here, so nobody knows yet which tabs the viewer may open. The
// page keeps the asked-for tab, in its held form, until it knows. App clears
// the request after the mount, so the later frames come without it.

import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const { setApiShim } = await import("../api.ts");
const { IntegrationsFake } =
  await import("../test-support/integrations-fake.ts");
const { MEMBER, OWNER, click, open, page, selectedTab, tab } =
  await import("../test-support/integrations-page-fixture.ts");
const { setApiTokensHeldCount } = await import("../device-settings.ts");
const { LOBBY_ROOM } = await import("../../shared/types.ts");
afterAll(() => setApiShim(null));

const TAB_KEY = "isomux-integrations-tab";

let fake: InstanceType<typeof IntegrationsFake>;
beforeEach(() => {
  fake = new IntegrationsFake({ username: "Ricky", owner: true }, [
    "Ricky",
    "Stephen",
  ]).install();
});

type View = Awaited<ReturnType<typeof open>>;
const rows = (view: View) =>
  [...view.container.querySelectorAll("[data-integrations-tab]")].map((el) =>
    el.getAttribute("data-integrations-tab"),
  );
const phone = { ...OWNER, isMobile: true };

describe("before the session arrives", () => {
  const cold = (state: typeof OWNER) =>
    ({
      ...state,
      sessionContext: null,
      hasReceivedInitialState: false,
      users: new Map(),
      rooms: [],
      allRooms: [],
    }) as unknown as typeof OWNER;
  // GitHub issues draws its form for an office with a room.
  const rooms = [LOBBY_ROOM, { ...LOBBY_ROOM, id: "r1", type: "office" }];
  const settled = {
    ...OWNER,
    rooms,
    allRooms: rooms,
  } as unknown as typeof OWNER;
  const arrive = (view: View, state: typeof OWNER) =>
    act(async () => {
      view.rerender(page(state));
    });
  // The server sends the session first; the roster and the rooms come some
  // frames later.
  const sessionOnly = {
    ...cold(OWNER),
    sessionContext: OWNER.sessionContext,
  };
  const remember = (id: string) => window.localStorage.setItem(TAB_KEY, id);
  const remembered = () => window.localStorage.getItem(TAB_KEY);
  const asMember = () => {
    fake = new IntegrationsFake({ username: "Stephen", owner: false }, [
      "Ricky",
      "Stephen",
    ]).install();
  };

  // Each tab that needs the session or the role, with a mark of its pane.
  const LATE = [
    ["pager", '[data-testid="pager-settings"]'],
    ["api-tokens", '[data-testid="api-token-create"]'],
    ["messaging", "[data-whatsapp-state]"],
    ["github", "[data-github-link]"],
  ] as const;

  it.each(LATE)(
    "holds a requested %s tab, then opens and remembers it",
    async (id, pane) => {
      remember("variables");
      const view = await open(cold(OWNER), { request: { tab: id } });
      expect(selectedTab(view)).toBe(id);
      // Its held form, not an empty page that grows later.
      expect(view.container.querySelector(pane)).not.toBeNull();

      await arrive(view, sessionOnly);
      expect(selectedTab(view)).toBe(id);
      expect(view.container.querySelector(pane)).not.toBeNull();

      await arrive(view, settled);
      expect(selectedTab(view)).toBe(id);
      expect(view.container.querySelector(pane)).not.toBeNull();
      expect(remembered()).toBe(id);
    },
  );

  it.each(LATE)("holds a remembered %s tab over a reload", async (id, pane) => {
    remember(id);
    const view = await open(cold(OWNER));
    expect(selectedTab(view)).toBe(id);

    await arrive(view, settled);
    expect(selectedTab(view)).toBe(id);
    expect(view.container.querySelector(pane)).not.toBeNull();
    expect(remembered()).toBe(id);
  });

  it.each([
    ["the remembered tab", "variables", "variables"],
    ["Model providers with none", null, "providers"],
  ])(
    "a member who asked for GitHub issues falls back to %s, and it is not remembered or read",
    async (_, before, opens) => {
      asMember();
      if (before) remember(before);
      const view = await open(cold(MEMBER), { request: { tab: "github" } });
      await arrive(view, MEMBER);
      expect(selectedTab(view)).toBe(opens);
      expect(remembered()).toBe(before);
      expect(fake.requests("GET", "/api/office/secrets")).toHaveLength(0);
    },
  );

  // Pager's reads carry the member's name and GitHub issues' are an owner's,
  // so neither asks before the session and the rooms are here.
  it.each([
    [
      "pager",
      ["/api/users/Ricky/pager-settings", "/api/users/Ricky/push-devices"],
    ],
    ["github", ["/api/office/secrets", "/api/rooms/r1/github-link"]],
  ])("reads nothing for a held %s tab, then once", async (id, paths) => {
    const reads = () =>
      fake
        .requests(
          "GET",
          /pager-settings|push-devices|office\/secrets|github-link/,
        )
        .map((call) => call.path)
        .sort();
    const view = await open(cold(OWNER), { request: { tab: id } });
    expect(reads()).toEqual([]);
    await arrive(view, settled);
    expect(reads()).toEqual(paths);
  });

  // A control that leaves for one frame makes the page jump twice.
  it("keeps the Pager card's picker in every frame", async () => {
    const picker = (view: View) =>
      view.container.querySelectorAll("[data-integrations-picker]").length;
    const view = await open(cold(OWNER), { request: { tab: "pager" } });
    const seen = [picker(view)];
    for (const state of [sessionOnly, settled]) {
      await arrive(view, state);
      seen.push(picker(view));
    }
    expect(seen).toEqual([1, 1, 1]);
  });

  it("holds the API token rows of the last load from the first frame", async () => {
    window.localStorage.removeItem("isomux-api-tokens-layout");
    setApiTokensHeldCount("Ricky", 2);
    const release = fake.hold("/api/me/api-tokens");
    const held = (view: View) =>
      view.container.querySelectorAll(
        '[aria-busy="true"] button:not(.copy-btn)',
      ).length;
    const view = await open(cold(OWNER), { request: { tab: "api-tokens" } });
    const first = held(view);
    await arrive(view, settled);
    expect([first, held(view)]).toEqual([2, 2]);
    await act(async () => release());
    window.localStorage.removeItem("isomux-api-tokens-layout");
  });

  it("keeps the tab a member picked meanwhile, not the asked-for one", async () => {
    const view = await open(cold(OWNER), { request: { tab: "pager" } });
    await tab(view, "variables");
    expect(selectedTab(view)).toBe("variables");

    await arrive(view, OWNER);
    expect(selectedTab(view)).toBe("variables");
    expect(remembered()).toBe("variables");
  });

  describe("on a phone", () => {
    const listShown = (view: View) => rows(view).length > 0;
    const pager = (view: View) =>
      view.container.querySelector('[data-testid="pager-settings"]');
    const coldPhone = cold(phone);

    it("shows the requested tab, not the list", async () => {
      const view = await open(coldPhone, { request: { tab: "pager" } });
      expect(listShown(view)).toBe(false);
      await arrive(view, phone);
      expect(listShown(view)).toBe(false);
      expect(pager(view)).not.toBeNull();
    });

    it("shows the list to a member who asked for GitHub issues", async () => {
      asMember();
      const member = { ...MEMBER, isMobile: true };
      const view = await open(cold(member), { request: { tab: "github" } });
      await arrive(view, member);
      expect(listShown(view)).toBe(true);
    });

    it("shows the list first when the tab is only remembered", async () => {
      remember("pager");
      const view = await open(coldPhone);
      expect(listShown(view)).toBe(true);
      await arrive(view, phone);
      expect(listShown(view)).toBe(true);
    });

    it("stays on the list when the member went back to it", async () => {
      const view = await open(coldPhone, { request: { tab: "pager" } });
      await click(view.container.querySelector("[data-integrations-back]"));
      expect(listShown(view)).toBe(true);
      await arrive(view, phone);
      expect(listShown(view)).toBe(true);
    });
  });
});
