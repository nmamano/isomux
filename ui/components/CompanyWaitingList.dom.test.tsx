// The people who wait for an owner of company sign-in (task ab6183d8, part 3).
//
// What this freezes: each button sends what the line showed; one that gives a
// member away or brings one back asks first, and Connect says before it whom it
// pauses; a click that failed says so on its line, and an old line is replaced;
// until the list is here, the place has its lines, as high as they will be.
//
// The routes are in server/test-support/company-sign-in-{list,decide}.test.ts.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import type { CompanyWaitingPersonWire } from "../../shared/contract-shapes.ts";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { ApiError, setApiShim } = await import("../api.ts");
const { CompanyWaitingList } = await import("./CompanyWaitingList.tsx");
const { translatorFor } = await import("../../shared/i18n/translate.ts");
const { COMPANY_LINES_MAX, _testSetCompanySignInReady } =
  await import("../../shared/company-sign-in.ts");
const { onLanguage, selfUserRecord } =
  await import("../test-support/language-fixture.tsx");
const {
  apiCalls,
  click,
  heldLook,
  resetDrillIn,
  setRoute,
  settle,
  type,
  writes,
} = await import("../test-support/drill-in-fixture.tsx");
type View = ReturnType<typeof render>;

beforeEach(() => {
  resetDrillIn();
  _testSetCompanySignInReady(true);
});
afterEach(() => _testSetCompanySignInReady(null));
afterAll(() => setApiShim(null));

const LIST = "/api/company-sign-in/waiting";
const person = (
  id: string,
  over: Partial<CompanyWaitingPersonWire> = {},
): CompanyWaitingPersonWire => ({
  id,
  name: `Person ${id}`,
  email: `${id}@acme.example`,
  groups: [],
  at: 1_700_000_000_000,
  why: "new",
  member: null,
  connect: false,
  restore: false,
  newName: `Person ${id}`,
  ...over,
});
const alike = (id: string, member: string) =>
  person(id, { why: "same-name", member, connect: true, newName: "" });

let people: CompanyWaitingPersonWire[] = [];
let more = false;
// What the office answers a click, in place of the list without the person.
let answer: (() => unknown) | null = null;
const members = () => new Map([["tester", selfUserRecord(null)]]);
const SAME = members();
const page = (props: Record<string, unknown> = {}, users = SAME) =>
  onLanguage(
    "en",
    createElement(CompanyWaitingList, { isMobile: false, ...props }),
    { users },
  );
async function list(
  now: CompanyWaitingPersonWire[],
  props: Record<string, unknown> = {},
): Promise<View> {
  people = now;
  answer = null;
  setRoute((method, path) => {
    if (path === LIST) return { people, more };
    if (method !== "POST" || !path.startsWith(`${LIST}/`)) return undefined;
    if (answer) return answer();
    people = people.filter((p) => p.id !== path.split("/").at(-1));
    return { people, more };
  });
  const view = render(page(props));
  await settle();
  return view;
}
afterEach(() => {
  more = false;
});
const lines = (view: View) =>
  [
    ...view.baseElement.querySelectorAll<HTMLElement>(
      "[data-company-waiting] [data-company-waiting-person]",
    ),
  ].map((el) => el.dataset.companyWaitingPerson);
const line = (view: View, id: string) =>
  view.baseElement.querySelector<HTMLElement>(
    `[data-company-waiting-person="${id}"]`,
  );
const part = <T extends HTMLElement = HTMLButtonElement>(
  view: View,
  id: string,
  name: string,
) => line(view, id)?.querySelector<T>(`[data-company-waiting-${name}]`) ?? null;
const has = (view: View, id: string, name: string) =>
  part(view, id, name) !== null;
const sent = () => writes().map((c) => [c.method, c.path, c.body]);
const loads = () => apiCalls().filter((c) => c.method === "GET").length;

describe("a line", () => {
  it("says who it is and why they wait, with the buttons that fit", async () => {
    const view = await list([
      person("a", { groups: ["ops", "staff"] }),
      alike("b", "Anna Kim"),
      person("c", { why: "same-email", member: "Bo" }),
      person("d", { why: "removed", member: "Cleo", restore: true }),
      person("e", { why: "removed" }),
      person("f", { why: "removed", member: "Eve", connect: true }),
      person("g", { name: null, email: null, groups: "too-many", newName: "" }),
    ]);
    expect(lines(view)).toEqual(["a", "b", "c", "d", "e", "f", "g"]);
    const text = (id: string) => line(view, id)?.textContent ?? "";
    for (const word of ["Person a", "a@acme.example", "ops", "staff"])
      expect(text("a")).toContain(word);
    for (const [id, name] of [
      ["b", "Anna Kim"],
      ["c", "Bo"],
      ["d", "Cleo"],
      ["f", "Eve"],
    ])
      expect(text(id)).toContain(name);
    for (const id of lines(view))
      expect(text(id!)).not.toMatch(/null|undefined|too-many|\{/);
    expect(text("g")).toContain(
      translatorFor("en").t("settings.companySignIn.waiting.tooManyGroups"),
    );
    // Why, in words of its own for each.
    const words = (id: string) =>
      part<HTMLElement>(view, id, "why")?.textContent ?? "";
    expect(new Set(["a", "b", "c", "d", "e", "f"].map(words)).size).toBe(6);
    expect(words("a")).not.toBe("");
    expect(
      ["a", "b", "c", "d", "e", "f", "g"].map((id) =>
        ["connect", "restore", "create", "dismiss"]
          .filter((name) => has(view, id, name))
          .join(),
      ),
    ).toEqual([
      "create,dismiss",
      "connect,create,dismiss",
      "create,dismiss",
      "restore,create,dismiss",
      "create,dismiss",
      "connect,create,dismiss",
      "create,dismiss",
    ]);
    view.unmount();
  });
});

describe("a click", () => {
  it.each(["connect", "restore"] as const)(
    "%s asks first, and then sends what the line showed",
    async (what) => {
      const anna = {
        ...alike("b", "Anna"),
        ...(what === "restore"
          ? { why: "removed" as const, connect: false, restore: true }
          : {}),
      };
      const view = await list([person("a"), anna, alike("c", "Cleo")]);
      const before = line(view, "b")!.textContent;
      await click(part(view, "b", what));
      expect(part(view, "b", what)?.dataset.confirm).toBeDefined();
      expect(part(view, "c", "connect")?.dataset.confirm).toBeUndefined();
      expect(line(view, "b")!.textContent).not.toBe(before);
      expect([has(view, "b", "note"), has(view, "c", "note")]).toEqual([
        what === "connect",
        false,
      ]);
      expect(sent()).toEqual([]);
      await click(part(view, "b", what));
      expect(sent()).toEqual([
        ["POST", `${LIST}/b`, { do: what, why: anna.why, member: "Anna" }],
      ]);
      expect(lines(view)).toEqual(["a", "c"]);
      view.unmount();
    },
  );

  it("asks again when the line names another member by now", async () => {
    const view = await list([alike("b", "Anna")]);
    await click(part(view, "b", "connect"));
    people = [alike("b", "Bo")];
    view.rerender(page({}, members()));
    await settle();
    expect(line(view, "b")?.textContent).toContain("Bo");
    expect(part(view, "b", "connect")?.dataset.confirm).toBeUndefined();
    expect(has(view, "b", "note")).toBe(false);
    await click(part(view, "b", "connect"));
    expect(sent()).toEqual([]);
    view.unmount();
  });

  it("Create asks for the name first, and offers the one that fits", async () => {
    const view = await list([person("a"), alike("b", "Anna")]);
    const field = (id: string) => part<HTMLInputElement>(view, id, "name");
    expect([field("a") === null, field("b") === null]).toEqual([true, true]);
    await click(part(view, "b", "create"));
    expect([field("a") === null, field("b")?.value]).toEqual([true, ""]);
    // Nothing goes out without a name.
    await click(part(view, "b", "create-confirm"));
    expect(sent()).toEqual([]);
    await click(part(view, "a", "create"));
    expect(field("a")?.value).toBe("Person a");
    await type(field("a"), "Nora Lee");
    // The members changed, so the list loads again: what is typed stays.
    const before = loads();
    view.rerender(page({}, members()));
    await settle();
    expect(loads()).toBe(before + 1);
    expect(field("a")?.value).toBe("Nora Lee");
    await click(part(view, "a", "create-confirm"));
    expect(sent()).toEqual([
      [
        "POST",
        `${LIST}/a`,
        { do: "create", why: "new", member: null, name: "Nora Lee" },
      ],
    ]);
    expect(lines(view)).toEqual(["b"]);
    view.unmount();
  });

  it("Dismiss is one click, sent once", async () => {
    const view = await list([person("a"), person("b")]);
    const gate = Promise.withResolvers<unknown>();
    answer = () => gate.promise;
    await click(part(view, "a", "dismiss"));
    await click(part(view, "a", "dismiss"));
    expect(sent()).toEqual([
      ["POST", `${LIST}/a`, { do: "dismiss", why: "new", member: null }],
    ]);
    gate.resolve({ people: [person("b")], more: false });
    await settle();
    expect(lines(view)).toEqual(["b"]);
    view.unmount();
  });

  it("that failed says so on its line, and can be tried again", async () => {
    const view = await list([person("a"), person("b")]);
    answer = () => {
      throw new ApiError(409, "seats_full", "fixture: no seat");
    };
    await click(part(view, "b", "create"));
    await type(part<HTMLInputElement>(view, "b", "name"), "Bea");
    await click(part(view, "b", "create-confirm"));
    expect(part<HTMLElement>(view, "b", "error")?.textContent).toContain(
      "fixture: no seat",
    );
    expect(has(view, "a", "error")).toBe(false);
    expect(part<HTMLInputElement>(view, "b", "name")?.value).toBe("Bea");
    answer = null;
    await click(part(view, "b", "create-confirm"));
    expect(lines(view)).toEqual(["a"]);
    view.unmount();
  });

  it("on an old line shows what is true now", async () => {
    const view = await list([person("a"), person("b")]);
    const now = alike("a", "Anna");
    answer = () => {
      people = [now, person("b")];
      throw new ApiError(409, "changed", "fixture: changed");
    };
    await click(part(view, "a", "dismiss"));
    await settle();
    expect(line(view, "a")?.textContent).toContain("Anna");
    expect(part<HTMLElement>(view, "a", "error")?.textContent).toContain(
      "fixture: changed",
    );
    answer = null;
    await click(part(view, "a", "dismiss"));
    expect(sent().at(-1)).toEqual([
      "POST",
      `${LIST}/a`,
      { do: "dismiss", why: "same-name", member: "Anna" },
    ]);
    view.unmount();
  });
});

describe("the list", () => {
  it("loads again when its place says so, and keeps what it shows when that fails", async () => {
    const view = await list([person("a")], { after: 1 });
    const before = loads();
    people = [person("b"), person("a")];
    view.rerender(page({ after: 2 }));
    await settle();
    expect(loads()).toBe(before + 1);
    expect(lines(view)).toEqual(["b", "a"]);
    setRoute(() => {
      throw new ApiError(503, "records_unreadable", "fixture: damaged");
    });
    view.rerender(page({ after: 3 }));
    await settle();
    expect(lines(view)).toEqual(["b", "a"]);
    view.unmount();
  });

  it("does not bring back who is gone, with an answer from before the click", async () => {
    const view = await list([person("a"), person("b")]);
    const old = Promise.withResolvers<unknown>();
    setRoute((method) =>
      method === "GET" ? old.promise : { people: [person("b")], more: false },
    );
    view.rerender(page({}, members()));
    await click(part(view, "a", "dismiss"));
    expect(lines(view)).toEqual(["b"]);
    old.resolve({ people: [person("a"), person("b")], more: false });
    await settle();
    expect(lines(view)).toEqual(["b"]);
    view.unmount();
  });

  it("shows on the card that it is on its way, until the answer, a failed one too", async () => {
    const gate = Promise.withResolvers<unknown>();
    setRoute(() => gate.promise);
    const view = render(page({ loading: true }));
    await settle();
    const dots = () =>
      view.container.querySelectorAll("[data-loading-dots]").length;
    expect(dots()).toBe(1);
    gate.reject(new ApiError(503, "records_unreadable", "fixture: damaged"));
    await settle();
    expect([dots(), view.container.textContent]).toEqual([0, ""]);
    view.unmount();
  });

  it("says when more people came than it can show", async () => {
    const shown = async () => {
      const view = await list([person("a")]);
      const it =
        view.baseElement.querySelector("[data-company-waiting-more]") !== null;
      view.unmount();
      return it;
    };
    expect(await shown()).toBe(false);
    more = true;
    expect(await shown()).toBe(true);
  });

  it("draws nothing when nobody waits, with a title or not", async () => {
    for (const titled of [false, true]) {
      const view = await list([], { titled });
      expect(view.container.textContent).toBe("");
      view.unmount();
    }
  });
});

// Connect and Restore are there for some only, and on a phone the buttons then
// take a line more.
it("holds a line for each person until the list is here, with as many buttons as come", async () => {
  let arrive: (value: unknown) => void = () => {};
  setRoute(() => new Promise((resolve) => (arrive = resolve)));
  const view = render(page({ held: [true, false], loading: true }));
  await settle();
  const held = (of: View) => [
    ...of.baseElement.querySelectorAll<HTMLElement>("[data-company-held-line]"),
  ];
  const buttons = (el: HTMLElement) => el.querySelectorAll("button").length;
  const before = held(view);
  expect(
    before.map((el) => [
      el.dataset.companyHeldLine,
      el.getAttribute("aria-hidden"),
      [...el.querySelectorAll("button")].every((b) => b.disabled),
    ]),
  ).toEqual([
    ["button", "true", true],
    ["plain", "true", true],
  ]);
  // The text that gives the height is made up (a date of 1970, a reason).
  expect(before.map(heldLook)).toEqual(
    before.map(() => ({ bar: true, words: "" })),
  );
  expect(lines(view)).toEqual([]);
  const counts = before.map(buttons);
  arrive({ people: [alike("a", "Anna Kim"), person("b")], more: false });
  await settle();
  expect(held(view)).toHaveLength(0);
  expect(lines(view)).toEqual(["a", "b"]);
  expect([line(view, "a")!, line(view, "b")!].map(buttons)).toEqual(counts);
  view.unmount();

  // The list scrolls: more lines than fill it hold nothing.
  const many = render(
    page({ wait: true, held: Array(COMPANY_LINES_MAX + 5).fill(true) }),
  );
  expect(held(many)).toHaveLength(COMPANY_LINES_MAX);
  many.unmount();
});
