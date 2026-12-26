// The Access part of a member's settings page while the owners group of company
// sign-in decides who is an owner (task ab6183d8): the role is off, the page
// says why, and nothing moves while it asks. The control itself is in
// MemberAccessControl.dom.test.tsx, apart from this file for the time cap of a
// DOM test file.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { UserSettingsView } = await import("./UserSettingsView.tsx");
const { onLanguage, selfUserRecord, stateWithSelfUser } =
  await import("../test-support/language-fixture.tsx");
const { ApiError, setApiShim } = await import("../api.ts");
const { _testSetCompanySignInReady } =
  await import("../../shared/company-sign-in.ts");
const { translatorFor } = await import("../../shared/i18n/translate.ts");

import type { SessionContext, UserRecord } from "../../shared/types.ts";

const { t } = translatorFor("en");

// What GET company-account answers, and who asked it.
let companyAccount: unknown = {};
let companyAsked: string[] = [];

beforeEach(() => {
  window.localStorage.clear();
  companyAccount = {};
  companyAsked = [];
  setApiShim(async (method, path) => {
    if (method === "GET" && path.endsWith("/company-account")) {
      companyAsked.push(path);
      return companyAccount;
    }
    if (path.startsWith("/api/memory"))
      return { text: "", version: "0", size: 0, cap: 4000 };
    if (path === "/api/removed-members") return { members: [] };
    if (path.endsWith("/instructions"))
      return { instructions: "", version: "1" };
    return {};
  });
});
afterEach(() => _testSetCompanySignInReady(null));
afterAll(() => setApiShim(null));

const SELF = selfUserRecord("en");

function member(over: Partial<UserRecord> = {}): UserRecord {
  return {
    ...selfUserRecord("en"),
    id: "member-id",
    name: "Marc",
    role: "member",
    ...over,
  };
}

type View = ReturnType<typeof render>;

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

// The settings page on `target`'s Access part (task 1f79f2e3), viewed by the
// owner Tester.
async function open(
  target: UserRecord,
  company: Pick<SessionContext, "companySignIn" | "companyOwnersGroup"> = {},
): Promise<View> {
  const users = new Map([[SELF.name.toLowerCase(), SELF]]);
  users.set(target.name.toLowerCase(), target);
  const view = render(
    onLanguage(
      "en",
      createElement(UserSettingsView, {
        initialTarget: { kind: "user", id: target.id, part: "access" },
        onClose: () => {},
        onSwitchUser: () => {},
      }),
      {
        users,
        rooms: [],
        hasReceivedInitialState: true,
        sessionContext: {
          ...stateWithSelfUser("en").sessionContext!,
          ...company,
        },
      },
    ),
  );
  await settle();
  return view;
}

function section(view: View): HTMLElement {
  const el = view.container.querySelector<HTMLElement>("[data-member-access]");
  if (!el) throw new Error("no Access section");
  return el;
}

function step(view: View, level: string): HTMLElement {
  const el = section(view).querySelector<HTMLElement>(
    `[role="radio"][data-member-level="${level}"]`,
  );
  if (!el) throw new Error(`no step ${level}`);
  return el;
}

function areaSelect(view: View, area: string): HTMLSelectElement {
  const el = section(view).querySelector<HTMLSelectElement>(
    `select[data-area="${area}"]`,
  );
  if (!el) throw new Error(`no select for ${area}`);
  return el;
}

function ceilingStep(view: View, stop: string): HTMLElement {
  const el = section(view).querySelector<HTMLElement>(
    `[role="radio"][data-member-ceiling="${stop}"]`,
  );
  if (!el) throw new Error(`no ceiling step ${stop}`);
  return el;
}

function saveButton(view: View): HTMLButtonElement {
  const el = view
    .getAllByRole("button")
    .find((b) =>
      [t("common.save"), t("common.saved")].includes(b.textContent ?? ""),
    );
  if (!el) throw new Error("no Save button");
  return el as HTMLButtonElement;
}

async function click(el: HTMLElement) {
  await act(async () => {
    fireEvent.click(el);
  });
}

describe("while the owners group of company sign-in decides the role", () => {
  const BY_GROUP = { companySignIn: true, companyOwnersGroup: true };
  const off = (el: HTMLElement) =>
    el.closest('[aria-disabled="true"], :disabled') !== null;
  // What can still be changed: the levels, one area, one ceiling stop.
  const usable = (view: View) => [
    !off(step(view, "owner")),
    !off(step(view, "readOnly")),
    !off(areaSelect(view, "tasks")),
    !off(ceilingStep(view, "folder")),
  ];
  const says = (view: View) =>
    !!section(view).querySelector("[data-member-role-by-group]")?.textContent;

  it("nobody can pick Owner for a member, nor take it from an owner, and the page says why", async () => {
    _testSetCompanySignInReady(true);
    for (const [target, roleByGroup, want] of [
      [member(), true, [false, true, true, true]],
      [member({ role: "owner" }), true, [false, false, false, false]],
      [member(), false, [true, true, true, true]],
    ] as [UserRecord, boolean, boolean[]][]) {
      companyAccount = { available: true, connected: true, roleByGroup };
      const view = await open(target, BY_GROUP);
      expect([target.role, usable(view), says(view)]).toEqual([
        target.role,
        want,
        roleByGroup,
      ]);
      expect(companyAsked).toContain("/api/users/Marc/company-account");
      await click(step(view, "owner"));
      expect(saveButton(view).disabled).toBe(
        roleByGroup || target.role === "owner",
      );
      view.unmount();
    }
  });

  // MUTANT: the reason is drawn only when the answer comes, and all below it
  // moves down; or Owner can be picked until then.
  it("the reason keeps its place and the role waits, until the answer comes", async () => {
    _testSetCompanySignInReady(true);
    const place = (view: View) =>
      section(view).querySelector("[data-member-role-by-group]");
    const lines = (view: View) => section(view).querySelectorAll("p").length;
    for (const [target, waits] of [
      [member(), [false, true, true, true]],
      [member({ role: "owner" }), [false, false, false, false]],
    ] as [UserRecord, boolean[]][]) {
      for (const answer of ["group", "hand", "none"]) {
        const held = Promise.withResolvers<unknown>();
        companyAccount = held.promise;
        const view = await open(target, BY_GROUP);
        expect([target.role, usable(view), says(view)]).toEqual([
          target.role,
          waits,
          false,
        ]);
        expect(
          place(view)?.querySelector("[data-loading-dots]") ?? null,
        ).not.toBeNull();
        const before = lines(view);
        if (answer === "none") held.reject(new ApiError(503, "x", "fixture"));
        else
          held.resolve({
            available: true,
            connected: true,
            roleByGroup: answer === "group",
          });
        await settle();
        expect([answer, usable(view), says(view)]).toEqual([
          answer,
          answer === "group" ? waits : [true, true, true, true],
          answer === "group",
        ]);
        expect(
          place(view)?.querySelector("[data-loading-dots]") ?? null,
        ).toBeNull();
        if (answer === "group") expect(lines(view)).toBe(before);
        view.unmount();
      }
    }
  });

  it("an office without an owners group does not ask", async () => {
    _testSetCompanySignInReady(true);
    for (const company of [{}, { companySignIn: true }]) {
      const view = await open(member(), company);
      expect([companyAsked, usable(view)]).toEqual([
        [],
        [true, true, true, true],
      ]);
      expect(
        section(view).querySelector("[data-member-role-by-group]"),
      ).toBeNull();
      view.unmount();
    }
  });
});
