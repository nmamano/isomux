// The Settings list regrouped (task 4cbcebd8; Nil, 2026-12-22: "if sections
// have the same categories, then they should appear in the same order and
// relative positioning"): the whole order of the fixed rows, for an owner and
// a member; the office's own parts, which are one form as a member's are; and
// your own settings, which are one item however a door names them and are
// there before your record loads. The part tables are in
// ui/settings-parts.test.ts; the theme's saves in
// ui/theme-provider.dom.test.tsx and ui/App.settings-theme.dom.test.tsx; the
// setup and the DOM contract in ui/test-support/drill-in-fixture.tsx.
//
// DOM contract: Office > General's name input is input[data-office-name]; the
// theme picker is [data-theme-block], its choices [data-theme-row]; the avatar
// picker is [data-avatar-picker], aria-busy while your record loads; the
// language is select[data-member-language].

import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { render } = await import("@testing-library/react");
const { ApiError, setApiShim } = await import("../api.ts");
const {
  bodies,
  body,
  click,
  current,
  currentRows,
  dirty,
  discardPrompt,
  inputWith,
  item,
  mount,
  openPart,
  page,
  partRow,
  parts,
  resetDrillIn,
  save,
  saveButton,
  setRefuse,
  setRoute,
  settle,
  sidebarRow,
  sidebarRows,
  textarea,
  type,
  writes,
} = await import("../test-support/drill-in-fixture.tsx");
type View = Awaited<ReturnType<typeof mount>>;

beforeEach(resetDrillIn);
afterAll(() => setApiShim(null));

/** The fixed rows: not the rooms, nor New room. */
const fixedRows = (view: View) =>
  sidebarRows(view).filter((k) => k !== "newRoom" && !k.startsWith("room:"));
const selfRows = (view: View) =>
  sidebarRows(view).filter((k) => k.startsWith("self:"));

describe("the list's rows, in order", () => {
  it("an owner", async () => {
    setRoute((_method, path) =>
      path === "/api/office/enterprise"
        ? {
            available: true,
            enabled: false,
            locked: false,
            connected: null,
            problem: null,
          }
        : undefined,
    );
    const view = await mount();
    expect(fixedRows(view)).toEqual([
      "office:general",
      "office:instructions",
      "signIn",
      "office:agents",
      "address",
      "mail",
      "enterprise",
      "updates",
      "self:general",
      "self:instructions",
      "self:looks",
      "self:access",
      "self:signIn",
      "self:rooms",
      "self:notifications",
      "self:osUser",
      "device",
      "recording",
      "newDevice",
      "sessions",
      "audit",
      "usage",
      "storage",
      "move",
    ]);
    view.unmount();
  });

  it("a member: no row that would show nothing", async () => {
    const view = await mount({}, {}, "member");
    expect(fixedRows(view)).toEqual([
      "office:general",
      "office:instructions",
      "updates",
      "self:general",
      "self:instructions",
      "self:looks",
      "self:signIn",
      "self:rooms",
      "self:notifications",
      "device",
      "recording",
      "newDevice",
      "usage",
    ]);
    view.unmount();
  });
});

describe("the office", () => {
  const OFFICE = { initialTarget: { kind: "office" } };
  const name = (view: View) =>
    body(view, "general")?.querySelector<HTMLInputElement>(
      "input[data-office-name]",
    ) ?? null;
  const texts = (view: View) =>
    body(view, "instructions")?.querySelectorAll("textarea").length ?? 0;

  it("opens on General; each part shows its own fields, as rows of the list and not a drill-in", async () => {
    const view = await mount(OFFICE);
    expect({
      item: item(view),
      current: currentRows(view),
      parts: parts(view),
      bodies: bodies(view),
      name: name(view) !== null,
    }).toEqual({
      item: null,
      current: ["office:general"],
      parts: ["general", "instructions", "agents"],
      bodies: ["general"],
      name: true,
    });
    await openPart(view, "instructions");
    // The instructions and the memory.
    expect(texts(view)).toBe(2);
    expect(view.baseElement.querySelector("[data-office-name]")).toBeNull();
    await openPart(view, "agents");
    expect(bodies(view)).toEqual(["agents"]);
    expect(currentRows(view)).toEqual(["office:agents"]);
    view.unmount();
  });

  it("a member reads the name and the instructions, without the memory, and saves nothing", async () => {
    const view = await mount(OFFICE, {}, "member");
    expect(parts(view)).toEqual(["general", "instructions"]);
    expect(name(view)?.readOnly).toBe(true);
    await openPart(view, "instructions");
    expect(texts(view)).toBe(1);
    expect(textarea(body(view, "instructions"))?.readOnly).toBe(true);
    expect(saveButton(view)).toBeNull();
    view.unmount();
  });

  it("is one form: an edit stays, with its dot, over all three parts, and Sign-in between them asks before it leaves", async () => {
    const view = await mount(OFFICE);
    await type(name(view), "Acme");
    await openPart(view, "agents");
    expect({ dirty: dirty(view), prompt: discardPrompt(view) }).toEqual({
      dirty: ["general"],
      prompt: null,
    });
    await openPart(view, "instructions");
    await type(textarea(body(view, "instructions")), "Be brief.");
    expect(dirty(view)).toEqual(["general", "instructions"]);

    await click(sidebarRow(view, "signIn"));
    expect({
      prompt: discardPrompt(view) !== null,
      current: currentRows(view),
    }).toEqual({ prompt: true, current: ["office:instructions"] });
    await click(discardPrompt(view)!.querySelector("button"));
    expect(currentRows(view)).toEqual(["signIn"]);
    // The office's rows are no open item's now, so no dot is left on them.
    expect(dirty(view)).toEqual([]);
    await click(sidebarRow(view, "office:general"));
    expect(name(view)?.value).toBe("");
    view.unmount();
  });

  it("a refused save opens the part of the refused field", async () => {
    setRefuse({
      route: "PUT /api/office/settings",
      error: new ApiError(409, "version_conflict", "fixture: stale"),
    });
    const view = await mount(OFFICE);
    await type(name(view), "Acme");
    await openPart(view, "agents");
    await save(view);
    expect([current(view), dirty(view)]).toEqual([["general"], ["general"]]);
    view.unmount();

    setRefuse({
      route: "PUT /api/office/instructions",
      error: new ApiError(409, "version_conflict", "fixture: stale"),
    });
    const second = await mount({
      initialTarget: { kind: "office", part: "instructions" },
    });
    await type(textarea(body(second, "instructions")), "Be brief.");
    await openPart(second, "general");
    await save(second);
    expect([current(second), dirty(second)]).toEqual([
      ["instructions"],
      ["instructions"],
    ]);
    second.unmount();
  });
});

describe("your own settings", () => {
  const themeBlock = (view: View) =>
    body(view, "looks")?.querySelector<HTMLElement>("[data-theme-block]") ??
    null;
  const avatar = (view: View) =>
    body(view, "looks")?.querySelector<HTMLElement>("[data-avatar-picker]") ??
    null;

  it("are one item, whether a door names you or your id: the way between them keeps an unsaved edit and asks nothing", async () => {
    // Doors that know an id: your ghost, a card's pick, Members > yourself.
    for (const props of [
      { initialUserId: "u1" },
      { initialTarget: { kind: "user", id: "u1", part: "general" } },
      { initialTarget: { kind: "self", part: "general" } },
    ]) {
      // The device keeps the Members group open: each door starts closed.
      resetDrillIn();
      const view = await mount(props);
      expect({ item: item(view), current: currentRows(view) }).toEqual({
        item: null,
        current: ["self:general"],
      });
      await type(inputWith(body(view, "general"), "Tester"), "Testy");
      await openPart(view, "rooms");
      // Members > yourself.
      await click(
        view.baseElement.querySelector('[data-sidebar-group-toggle="members"]'),
      );
      await click(
        [...view.baseElement.querySelectorAll("button")].find(
          (b) =>
            !b.hasAttribute("data-sidebar-row") &&
            b.textContent?.startsWith("Tester"),
        ) ?? null,
      );
      expect({
        prompt: discardPrompt(view) !== null,
        current: currentRows(view),
        kept: inputWith(body(view, "general"), "Testy") !== null,
        dirty: dirty(view),
      }).toEqual({
        prompt: false,
        current: ["self:general"],
        kept: true,
        dirty: ["general"],
      });
      view.unmount();
    }
  });

  for (const role of ["owner", "member"] as const)
    it(`Looks (${role}) opens before your record loads, with the theme ready and the avatar held; the record moves no row`, async () => {
      const props = { initialTarget: { kind: "self", part: "looks" } };
      const loading = page(props, { users: new Map() }, role);
      const view = render(loading);
      await settle();
      const themes = () =>
        themeBlock(view)?.querySelectorAll("[data-theme-row]:not([disabled])")
          .length;
      expect({
        current: currentRows(view),
        themes: themes(),
        avatar: avatar(view)?.getAttribute("aria-busy"),
      }).toEqual({ current: ["self:looks"], themes: 6, avatar: "true" });
      const before = selfRows(view);
      expect(before).toContain("self:looks");
      // A held control does nothing.
      for (const b of avatar(view)!.querySelectorAll<
        HTMLButtonElement | HTMLInputElement
      >("button, input"))
        expect(b.disabled).toBe(true);

      view.rerender(page(props, {}, role));
      await settle();
      expect({
        rows: selfRows(view),
        current: currentRows(view),
        themes: themes(),
        avatar: avatar(view)?.getAttribute("aria-busy") ?? "false",
      }).toEqual({
        rows: before,
        current: ["self:looks"],
        themes: 6,
        avatar: "false",
      });
      view.unmount();
    });

  it("in Looks the avatar waits for Save, with a dot; the theme is no part of the form", async () => {
    const view = await mount({
      initialTarget: { kind: "self", part: "looks" },
    });
    await click(
      themeBlock(view)!.querySelector("[data-theme-row]:not([data-selected])"),
    );
    expect([dirty(view), saveButton(view)?.disabled]).toEqual([[], true]);
    const color = avatar(view)!.querySelector<HTMLInputElement>("input")!;
    await type(color, "#123456");
    expect([dirty(view), saveButton(view)?.disabled]).toEqual([
      ["looks"],
      false,
    ]);
    await save(view);
    expect(writes().map((c) => `${c.method} ${c.path}`)).toEqual([
      "PATCH /api/users/Tester",
    ]);
    view.unmount();
  });

  it("the language saves with the name, each in its own request; a refused language, saved from another part, opens General", async () => {
    const language = (view: View) =>
      body(view, "general")?.querySelector("select[data-member-language]") ??
      null;
    const view = await mount({ initialTarget: { kind: "self" } });
    await type(inputWith(body(view, "general"), "Tester"), "Testy");
    await type(language(view), "es");
    await openPart(view, "instructions");
    expect(dirty(view)).toEqual(["general"]);
    await save(view);
    const sent = writes();
    expect(sent.map((c) => `${c.method} ${c.path}`).sort()).toEqual([
      "PATCH /api/me/preferences",
      "PATCH /api/users/Tester",
    ]);
    expect(sent.find((c) => c.path === "/api/me/preferences")?.body).toEqual({
      language: "es",
    });
    view.unmount();

    resetDrillIn();
    setRefuse({
      route: "PATCH /api/me/preferences",
      error: new ApiError(500, "internal", "fixture: refused"),
    });
    const second = await mount({ initialTarget: { kind: "self" } });
    await type(language(second), "es");
    await openPart(second, "instructions");
    await save(second);
    expect([current(second), dirty(second)]).toEqual([
      ["general"],
      ["general"],
    ]);
    second.unmount();
  });

  for (const role of ["owner", "member"] as const)
    it(`Sign-in (${role}) holds your email, your links and your sessions`, async () => {
      const mine = {
        tokenPrefix: "mine3333",
        kind: "owner",
        username: "Tester",
        role: "member",
        createdBy: "Tester",
        createdAt: 1,
        expiresAt: Date.now() + 86_400_000,
      };
      const view = await mount(
        { initialTarget: { kind: "self", part: "signIn" } },
        {
          invitesList: [
            mine,
            { ...mine, tokenPrefix: "ann44444", username: "Ann" },
          ],
          invitesLoaded: true,
          activeSessions: [],
          activeSessionsLoaded: true,
        },
        role,
      );
      const text = body(view, "signIn")?.textContent ?? "";
      expect({
        row: partRow(view, "signIn")?.getAttribute("aria-current"),
        email:
          body(view, "signIn")?.querySelector("[data-member-email]") != null,
        mine: text.includes("mine3333"),
        another: text.includes("ann44444"),
      }).toEqual({ row: "true", email: true, mine: true, another: false });
      view.unmount();
    });
});
