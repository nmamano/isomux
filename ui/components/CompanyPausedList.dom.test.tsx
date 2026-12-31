// The members whom company sign-in paused (task ab6183d8, part 2, slice 3).
//
// What this freezes: an owner can remove a refused member from the list, by
// two clicks, and never a member on hold, which is an outage and not a person
// who left; the list follows the office's members; until it is here, the place
// has its lines, as high as they will be.
//
// The route is in server/test-support/company-sign-in-failing.test.ts.

import { afterAll, afterEach, beforeEach, expect, it } from "bun:test";
import type { CompanyPausedMemberWire } from "../../shared/contract-shapes.ts";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { ApiError, setApiShim } = await import("../api.ts");
const { CompanyPausedList } = await import("./CompanyPausedList.tsx");
const { COMPANY_LINES_MAX, _testSetCompanySignInReady } =
  await import("../../shared/company-sign-in.ts");
const { onLanguage, selfUserRecord } =
  await import("../test-support/language-fixture.tsx");
const { click, heldLook, resetDrillIn, setRoute, settle, writes } =
  await import("../test-support/drill-in-fixture.tsx");
type View = ReturnType<typeof render>;

beforeEach(() => {
  resetDrillIn();
  _testSetCompanySignInReady(true);
});
afterEach(() => _testSetCompanySignInReady(null));
afterAll(() => setApiShim(null));

const member = (
  username: string,
  over: Partial<CompanyPausedMemberWire> = {},
): CompanyPausedMemberWire => ({
  username,
  owner: false,
  refused: true,
  since: 1_700_000_000_000,
  cause: "provider",
  detail: null,
  waits: { schedules: 0, webhooks: 0, scheduledMessages: 0 },
  ...over,
});

let paused: CompanyPausedMemberWire[] = [];
let refusal: InstanceType<typeof ApiError> | null = null;
const user = (name: string) => ({ ...selfUserRecord(null), id: name, name });
// The page as the office's members are now.
const page = () =>
  onLanguage("en", createElement(CompanyPausedList, { isMobile: false }), {
    users: new Map(
      ["Tester", ...paused.map((m) => m.username)].map((name) => [
        name.toLowerCase(),
        name === "Tester" ? selfUserRecord(null) : user(name),
      ]),
    ),
  });
async function list(members: CompanyPausedMemberWire[]): Promise<View> {
  paused = members;
  refusal = null;
  setRoute((method, path) => {
    if (path === "/api/company-sign-in/paused") return { members: paused };
    if (method !== "DELETE") return undefined;
    if (refusal) throw refusal;
    const name = decodeURIComponent(path.split("/").at(-1)!);
    paused = paused.filter((m) => m.username !== name);
    return {};
  });
  const view = render(page());
  await settle();
  return view;
}
const lines = (view: View) =>
  [
    ...view.baseElement.querySelectorAll<HTMLElement>(
      "[data-company-paused] [data-company-paused-member]",
    ),
  ].map((el) => el.dataset.companyPausedMember);
const line = (view: View, name: string) =>
  view.baseElement.querySelector<HTMLElement>(
    `[data-company-paused-member="${name}"]`,
  );
const removeButton = (view: View, name: string) =>
  line(view, name)?.querySelector<HTMLButtonElement>("[data-company-remove]") ??
  null;

it("lists each member with the provider's text, and offers Remove member only for the refused", async () => {
  const view = await list([
    member("Anna", { detail: "The user is not assigned." }),
    member("Olga", {
      owner: true,
      refused: false,
      cause: "not_checked",
      since: null,
      waits: { schedules: 7, webhooks: 8, scheduledMessages: 9 },
    }),
    member("Dana", { refused: false, cause: "sign_in_again", since: null }),
  ]);
  expect(lines(view)).toEqual(["Anna", "Olga", "Dana"]);
  expect(line(view, "Anna")?.textContent).toContain(
    "The user is not assigned.",
  );
  // Runs and calls in a pause are lost, and messages go out after it.
  const waits = line(view, "Olga")!.querySelector("p")!.textContent.split(".");
  const facts = waits.filter((fact) => /\b[789]\b/.test(fact));
  expect(facts.map((fact) => fact.match(/\b[789]\b/g))).toEqual([
    ["7", "8"],
    ["9"],
  ]);
  const [off, later] = facts.map((fact) => fact.split(/\d/)[0].trim());
  expect(off).not.toBe(later);
  // No time is known for Dana.
  expect(line(view, "Dana")?.textContent).not.toMatch(/1970|Invalid|NaN|null/);
  // What waits is said only when something does.
  expect(line(view, "Dana")?.textContent).not.toContain("0");
  expect(
    ["Anna", "Olga", "Dana"].map((name) => removeButton(view, name) !== null),
  ).toEqual([true, false, false]);
  view.unmount();
});

it("removes a member at the second click, and then the line goes", async () => {
  const view = await list([member("Anna Lee"), member("Bea")]);
  await click(removeButton(view, "Anna Lee"));
  expect(removeButton(view, "Anna Lee")?.dataset.confirm).toBeDefined();
  expect(removeButton(view, "Bea")?.dataset.confirm).toBeUndefined();
  expect(writes()).toEqual([]);
  await click(removeButton(view, "Anna Lee"));
  expect(writes().map((c) => [c.method, c.path])).toEqual([
    ["DELETE", "/api/users/Anna%20Lee"],
  ]);
  view.rerender(page());
  await settle();
  expect(lines(view)).toEqual(["Bea"]);
  view.unmount();
});

it("says why a member was not removed, and keeps the line", async () => {
  const view = await list([member("Anna")]);
  refusal = new ApiError(409, "move_in_progress", "fixture: moving");
  await click(removeButton(view, "Anna"));
  await click(removeButton(view, "Anna"));
  expect(
    line(view, "Anna")?.querySelector("[data-company-remove-error]")
      ?.textContent,
  ).toContain("fixture: moving");
  expect(removeButton(view, "Anna")?.disabled).toBe(false);
  view.unmount();
});

// An empty list says that nobody is paused.
it("keeps what it shows when a later load fails", async () => {
  const view = await list([member("Anna")]);
  setRoute(() => {
    throw new ApiError(503, "records_unreadable", "fixture: damaged");
  });
  view.rerender(page());
  await settle();
  expect(lines(view)).toEqual(["Anna"]);
  view.unmount();
});

it("draws no list when nobody is paused", async () => {
  const view = await list([]);
  expect(view.baseElement.querySelector("[data-company-paused]") === null).toBe(
    true,
  );
  view.unmount();
});

// Only a refused member's line has the button, which on a phone is a line of
// its own.
it("holds a line for each member until the list is here, with the button's place where one comes", async () => {
  let arrive: (value: unknown) => void = () => {};
  const held = [true, false];
  const list = (over: object) =>
    onLanguage(
      "en",
      createElement(CompanyPausedList, {
        isMobile: true,
        held,
        loading: true,
        ...over,
      }),
      { users: new Map([["tester", selfUserRecord(null)]]) },
    );
  setRoute(() => new Promise((resolve) => (arrive = resolve)));
  const view = render(list({}));
  await settle();
  const heldLines = () => [
    ...view.baseElement.querySelectorAll<HTMLElement>(
      "[data-company-held-line]",
    ),
  ];
  const real = () =>
    lines(view).map((name) => removeButton(view, name!) !== null);
  expect(
    heldLines().map((el) => [
      el.dataset.companyHeldLine,
      el.getAttribute("aria-hidden"),
      [...el.querySelectorAll("button")].map((b) => b.disabled),
    ]),
  ).toEqual([
    ["button", "true", [true]],
    ["plain", "true", []],
  ]);
  // The text that gives the height is made up (a date of 1970, a reason).
  expect(heldLines().map(heldLook)).toEqual(
    held.map(() => ({ bar: true, words: "" })),
  );
  expect(real()).toEqual([]);
  // On a phone the button is higher, in both.
  const { padding } = heldLines()[0].querySelector("button")!.style;
  arrive({
    members: [
      member("Anna"),
      member("Olga", { refused: false, cause: "not_checked" }),
    ],
  });
  await settle();
  expect([heldLines().length, real()]).toEqual([0, held]);
  expect(removeButton(view, "Anna")!.style.padding).toBe(padding);
  view.unmount();

  // The list scrolls: more lines than fill it hold nothing.
  const many = render(
    list({ wait: true, held: Array(COMPANY_LINES_MAX + 5).fill(true) }),
  );
  expect(
    many.baseElement.querySelectorAll("[data-company-held-line]").length,
  ).toBe(COMPANY_LINES_MAX);
  many.unmount();
});
