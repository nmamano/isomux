// Settings -> Office -> Sign-in -> Company sign-in: "Only company accounts" and
// who signs in without one (task ab6183d8, part 4).
//
// What this freezes:
//   - the switch waits while a member would be left without a way in, and the
//     page lists them;
//   - a click that shuts a member out, or takes links from them, says so first;
//   - the page advises a way in for the day the provider does not answer, and
//     counts no owner whose links are off;
//   - what an owner typed in the form above stays.
//
// The routes are in server/test-support/company-sign-in-{mark,only-company}
// .test.ts, a member's own page in CompanyAccountSection.dom.test.tsx.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import type { CompanySignInWire } from "../../shared/contract-shapes.ts";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { ApiError, setApiShim } = await import("../api.ts");
const { apiCalls, click, setRefuse, settle, type } =
  await import("../test-support/drill-in-fixture.tsx");
const {
  OKTA,
  button,
  card,
  enable,
  endCard,
  field,
  find,
  resetCard,
  sent,
  setOffice,
  there,
} = await import("../test-support/company-card-fixture.tsx");
type View = import("../test-support/drill-in-fixture.tsx").View;

beforeEach(resetCard);
afterEach(endCard);
afterAll(() => setApiShim(null));

const ON = { enabled: true, live: true, provider: OKTA, blockers: [] };
const person = (username: string, owner = false) => ({ username, owner });
const guest = (username: string, refused = false, owner = false) => ({
  ...person(username, owner),
  refused,
});
const open = (
  state: Partial<CompanySignInWire>,
  paused: string[] = [],
  waiting: string[] = [],
) => card({ ...ON, ...state }, false, null, paused, waiting);
const box = (view: View) =>
  view.baseElement.querySelector<HTMLInputElement>("[data-company-only]");
const names = (view: View, list: "without" | "marked") =>
  [
    ...view.baseElement.querySelectorAll<HTMLElement>(
      `[data-company-${list}] [data-company-${list}-member]`,
    ),
  ].map((el) => el.getAttribute(`data-company-${list}-member`));
const line = (view: View, list: "without" | "marked", name: string) =>
  find(view, `${list}-member="${name}"`);
const allow = (view: View, name: string) =>
  line(view, "without", name)?.querySelector("[data-company-allow]") ?? null;
const stop = (view: View, name: string) =>
  line(view, "marked", name)?.querySelector<HTMLElement>(
    "[data-company-stop]",
  ) ?? null;
const note = (view: View) => find(view, "mark-note");
const MARK = (name: string) =>
  `/api/users/${encodeURIComponent(name)}/company-account/mark`;
const SWITCH = "/api/company-sign-in/only-company";

describe("the switch", () => {
  it("is there, with its lists, only while company sign-in is on", async () => {
    const members = { withoutAccount: [person("Bo")], marked: [guest("Gus")] };
    for (const enabled of [true, false]) {
      const view = await open({ ...members, enabled, live: enabled });
      expect(enable(view)?.checked).toBe(enabled);
      expect([
        there(view, "only"),
        there(view, "without"),
        there(view, "marked"),
      ]).toEqual([enabled, enabled, enabled]);
      view.unmount();
    }
  });

  it("goes on and off with a click, and waits while a member has no way in", async () => {
    let view = await open({});
    expect([box(view)?.checked, box(view)?.disabled]).toEqual([false, false]);
    expect([there(view, "without"), there(view, "marked")]).toEqual([
      false,
      false,
    ]);
    await click(box(view));
    expect([sent(), box(view)?.checked]).toEqual([
      [["PUT", SWITCH, { on: true }]],
      true,
    ]);
    expect(box(view)?.disabled).toBe(false);
    view.unmount();

    view = await open({ withoutAccount: [person("Bo")] });
    expect([box(view)?.checked, box(view)?.disabled]).toEqual([false, true]);
    const waits = find(view, "without")?.parentElement?.textContent;
    view.unmount();

    // Added by hand while it is on: that stops nobody from turning it off.
    resetCard();
    view = await open({ onlyCompany: true, withoutAccount: [person("Bo")] });
    expect([box(view)?.checked, box(view)?.disabled]).toEqual([true, false]);
    expect(names(view, "without")).toEqual(["Bo"]);
    // Before it, those members come in with links. Now they do not.
    expect(find(view, "without")?.parentElement?.textContent).not.toBe(waits);
    await click(box(view));
    expect([sent(), box(view)?.checked]).toEqual([
      [["PUT", SWITCH, { on: false }]],
      false,
    ]);
    view.unmount();
  });

  it("says why it stays off when a member was added meanwhile, and lists them", async () => {
    const view = await open({});
    setOffice({ withoutAccount: [person("Bo")] });
    await click(box(view));
    expect(view.baseElement.textContent).toContain("fixture: waits");
    expect(names(view, "without")).toEqual(["Bo"]);
    expect([box(view)?.checked, box(view)?.disabled]).toEqual([false, true]);
    view.unmount();
  });

  it("is named in the question before company sign-in goes off", async () => {
    for (const onlyCompany of [true, false]) {
      const view = await open({ onlyCompany });
      await click(enable(view));
      expect([there(view, "off-ask"), there(view, "off-only")]).toEqual([
        true,
        onlyCompany,
      ]);
      await click(button(view, "off-confirm"));
      expect([there(view, "only"), enable(view)?.checked]).toEqual([
        false,
        false,
      ]);
      view.unmount();
    }
  });

  // They load after the settings, so they move no control of this section.
  it("stands above the lists that come later", async () => {
    const view = await open({ marked: [guest("Gus")] }, ["Anna"], ["Nora"]);
    const all = ["only", "marked", "waiting", "paused"].map((name) =>
      find(view, name),
    );
    expect(all.map((el) => el !== null)).toEqual([true, true, true, true]);
    const late = all.slice(2);
    for (const early of all.slice(0, 2))
      expect(late.map((el) => early!.compareDocumentPosition(el!) & 4)).toEqual(
        [4, 4],
      );
    view.unmount();
  });
});

describe("a member without an account", () => {
  it("is allowed without one by one click, and then the switch can go on", async () => {
    const view = await open({
      withoutAccount: [person("Anna Lee"), person("Olga", true)],
    });
    expect(names(view, "without")).toEqual(["Anna Lee", "Olga"]);
    const [anna, olga] = ["Anna Lee", "Olga"].map((name) =>
      line(view, "without", name),
    );
    expect(anna?.textContent).toContain("Anna Lee");
    expect(anna?.textContent).not.toContain("Owner");
    expect(olga?.textContent).toContain("Owner");
    await click(allow(view, "Anna Lee"));
    expect(sent()).toEqual([["PUT", MARK("Anna Lee"), null]]);
    expect([names(view, "without"), names(view, "marked")]).toEqual([
      ["Olga"],
      ["Anna Lee"],
    ]);
    expect(box(view)?.disabled).toBe(true);
    await click(allow(view, "Olga"));
    expect(there(view, "without")).toBe(false);
    expect(box(view)?.disabled).toBe(false);
    view.unmount();
  });

  // No address and no card connects an owner: only their own click does.
  it("who is an owner must be signed in to connect, and the page says so", async () => {
    for (const [onlyCompany, owner, want] of [
      [true, true, true],
      [true, false, false],
      [false, true, false],
    ] as const) {
      const view = await open({
        onlyCompany,
        withoutAccount: [person("Bo", owner)],
      });
      expect([there(view, "without"), there(view, "only-owner-out")]).toEqual([
        true,
        want,
      ]);
      view.unmount();
    }
  });
});

describe("a member who signs in without an account", () => {
  // What the second click does, for another member and for the caller.
  it.each([
    ["refused", true, false],
    ["refused", true, true],
    ["only", false, true],
  ] as const)(
    "is told what the second click does: %s, refused %p, only company accounts %p",
    async (kind, refused, onlyCompany) => {
      const said: (string | null)[] = [];
      for (const name of ["Gus", "Tester"]) {
        resetCard();
        const view = await open({
          onlyCompany,
          marked: [guest("Other"), guest(name, refused, name === "Tester")],
        });
        expect(note(view)).toBeNull();
        await click(stop(view, name));
        expect(sent()).toEqual([]);
        expect(note(view)?.dataset.companyMarkNote).toBe(kind);
        expect([
          stop(view, name)?.dataset.confirm !== undefined,
          stop(view, "Other")?.dataset.confirm !== undefined,
        ]).toEqual([true, false]);
        said.push(note(view)!.textContent);
        await click(stop(view, name));
        expect(sent()).toEqual([["DELETE", MARK(name), null]]);
        expect(names(view, "marked")).toEqual(["Other"]);
        // Refused, they are on the list of paused members only.
        expect(names(view, "without")).toEqual(refused ? [] : [name]);
        view.unmount();
        endCard();
      }
      resetCard();
      // The caller hears about themselves.
      expect(said[0]).toContain("Gus");
      expect(said[1]).not.toContain("Tester");
    },
  );

  it("goes back with one click when that changes nothing for them", async () => {
    const view = await open({ marked: [guest("Gus")] });
    await click(stop(view, "Gus"));
    expect(sent()).toEqual([["DELETE", MARK("Gus"), null]]);
    expect([names(view, "without"), names(view, "marked")]).toEqual([
      ["Gus"],
      [],
    ]);
    view.unmount();
  });

  it("stays on the list when the office could not save it, and the page says why", async () => {
    const view = await open({
      withoutAccount: [person("Bo")],
      marked: [guest("Gus")],
    });
    for (const [method, name, at] of [
      ["DELETE", "Gus", () => stop(view, "Gus")],
      ["PUT", "Bo", () => allow(view, "Bo")],
    ] as const) {
      const why = `fixture: not saved ${name}`;
      setRefuse({
        route: `${method} ${MARK(name)}`,
        error: new ApiError(500, "not_saved", why),
      });
      await click(at());
      expect(view.baseElement.textContent).toContain(why);
      expect([names(view, "without"), names(view, "marked")]).toEqual([
        ["Bo"],
        ["Gus"],
      ]);
      expect(at()?.hasAttribute("disabled")).toBe(false);
    }
    view.unmount();
  });
});

describe("the advice to keep one owner without an account", () => {
  // MUTANT: an owner with neither counts while the switch is on. They have no
  // link and no code then, so nobody comes in on that day.
  it.each([
    ["no owner is without one", {}, true],
    ["a guest is no owner", { marked: [guest("Gus")] }, true],
    ["an owner has the mark", { marked: [guest("Olga", false, true)] }, false],
    [
      "an owner has the mark, and the switch is on",
      { onlyCompany: true, marked: [guest("Olga", false, true)] },
      false,
    ],
    ["an owner has neither", { withoutAccount: [person("Olga", true)] }, false],
    [
      "an owner has neither, and the switch is on",
      { onlyCompany: true, withoutAccount: [person("Olga", true)] },
      true,
    ],
  ] as [string, Partial<CompanySignInWire>, boolean][])(
    "%s",
    async (_what, state, advised) => {
      const view = await open(state);
      expect([there(view, "only"), there(view, "advice")]).toEqual([
        true,
        advised,
      ]);
      view.unmount();
    },
  );
});

it("a click here keeps what the owner typed in the form", async () => {
  const view = await open({ withoutAccount: [person("Bo")] });
  await type(field(view, "clientId"), "typed-client");
  await click(allow(view, "Bo"));
  expect(names(view, "marked")).toEqual(["Bo"]);
  await click(box(view));
  await settle();
  expect(box(view)?.checked).toBe(true);
  expect(field(view, "clientId")?.value).toBe("typed-client");
  // The lists come from the office, never from the click.
  expect(
    apiCalls().filter(
      (c) => c.method === "GET" && c.path === "/api/company-sign-in",
    ).length,
  ).toBeGreaterThan(1);
  view.unmount();
});
