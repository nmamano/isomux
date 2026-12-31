// Settings -> Office -> Sign-in -> Company sign-in (task ab6183d8): the card
// keeps its layout while it loads (the UI rule in AGENTS.md). Email sign-in and
// the sign-in links stand below it.
//
// What this freezes: a device that showed the card draws the same parts at the
// next visit, before any answer; what cannot be known then stays disabled and
// unnamed; and the kept shape follows the office.
//
// happy-dom lays nothing out: blockShape compares the block tree.
// `bash scripts/loading-check.sh` measures the pixels.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import type {
  CompanyPausedMemberWire,
  CompanySignInWire,
  CompanyWaitingPersonWire,
} from "../../shared/contract-shapes.ts";
import { setUpDomTestFile } from "../test-support/dom.ts";
import {
  blockShape,
  deferred,
  heldControls,
} from "../test-support/held-shape.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { COMPANY_LINES_MAX } = await import("../../shared/company-sign-in.ts");
const { ApiError, setApiShim } = await import("../api.ts");
const { CompanySignInCard } = await import("./CompanySignInCard.tsx");
const { onLanguage, stateWithSelfUser } =
  await import("../test-support/language-fixture.tsx");
const { apiCalls, click, setRoute, settle } =
  await import("../test-support/drill-in-fixture.tsx");
const { NOTHING, OKTA, enable, endCard, find, resetCard, there } =
  await import("../test-support/company-card-fixture.tsx");
const {
  companySignInLayoutOf,
  getCompanySignInLayout,
  setCompanySignInLayout,
} = await import("../device-settings.ts");
type View = import("../test-support/drill-in-fixture.tsx").View;

beforeEach(resetCard);
afterEach(endCard);
afterAll(() => setApiShim(null));

const SETTINGS = "/api/company-sign-in";
const WAITING = `${SETTINGS}/waiting`;
const PAUSED = `${SETTINGS}/paused`;

const waits = (name: string): CompanyWaitingPersonWire => ({
  id: name,
  name,
  email: `${name.toLowerCase()}@acme.example`,
  groups: ["staff"],
  at: 1,
  why: "same-name",
  member: name,
  connect: true,
  restore: false,
  newName: "",
});
// The lines without a button for a member: a new person, and a member who can
// no longer be connected.
const fresh = (name: string): CompanyWaitingPersonWire => ({
  ...waits(name),
  why: "new",
  member: null,
  connect: false,
});
const gone = (name: string): CompanyWaitingPersonWire => ({
  ...waits(name),
  why: "removed",
  connect: false,
});
const restorable = (name: string): CompanyWaitingPersonWire => ({
  ...gone(name),
  restore: true,
});
const refused = (username: string): CompanyPausedMemberWire => ({
  username,
  owner: false,
  refused: true,
  since: 1,
  cause: "groups",
  detail: null,
  waits: { schedules: 0, webhooks: 0, scheduledMessages: 0 },
});
const onHold = (username: string): CompanyPausedMemberWire => ({
  ...refused(username),
  refused: false,
  cause: "not_checked",
});

interface Office {
  settings: CompanySignInWire;
  people: CompanyWaitingPersonWire[];
  paused: CompanyPausedMemberWire[];
}
const officeOf = (
  settings: Partial<CompanySignInWire> = {},
  people: (string | CompanyWaitingPersonWire)[] = [],
  paused: (string | CompanyPausedMemberWire)[] = [],
): Office => ({
  settings: { ...NOTHING, ...settings },
  people: people.map((one) => (typeof one === "string" ? waits(one) : one)),
  paused: paused.map((one) => (typeof one === "string" ? refused(one) : one)),
});

// One visit of the card. `gates`: what a read waits for before its answer.
async function visit(
  office: Office,
  gates: Partial<Record<string, Promise<unknown>>> = {},
  session: { companySignIn?: boolean } = {},
): Promise<View> {
  setRoute(async (method, path, body) => {
    if (method === "GET") await gates[path];
    if (path === PAUSED) return { members: office.paused };
    if (path === WAITING) return { people: office.people, more: false };
    if (path.startsWith(`${WAITING}/`)) {
      office.people = [];
      return { people: [], more: false };
    }
    if (path === `${SETTINGS}/enabled`)
      office.settings = {
        ...office.settings,
        ...(body as { enabled: boolean }),
      };
    return path.startsWith(SETTINGS) ? office.settings : undefined;
  });
  const { sessionContext } = stateWithSelfUser("en");
  const view = render(
    onLanguage("en", createElement(CompanySignInCard), {
      sessionContext: { ...sessionContext!, ...session },
    }),
  );
  await settle();
  return view;
}
async function leave(view: View): Promise<void> {
  await act(async () => view.unmount());
}
const never = () => new Promise<never>(() => {});
const heldVisit = (office: Office, session = {}) =>
  visit(office, { [SETTINGS]: never() }, session);

// Of a line in the two late lists only the buttons count: its place has the
// usual line inside, and a real one can be longer.
function shape(view: View): string {
  const card = find(view, "sign-in")!.cloneNode(true) as HTMLElement;
  const late =
    "[data-company-waiting], [data-company-paused], ul[aria-busy=true]";
  for (const line of card.querySelectorAll(`:is(${late}) > li`))
    line.replaceChildren(...line.querySelectorAll("button"));
  return blockShape(card);
}
// What the card explains, which can take one line or two.
const said = (view: View) =>
  [...find(view, "sign-in")!.querySelectorAll("p")]
    .filter((p) => !p.matches("li p"))
    .map((p) => p.textContent);
type Drawn = { shape: string; said: string[] };
const drawn = (view: View): Drawn => ({ shape: shape(view), said: said(view) });
// A blank line keeps its place and fills in.
function expectDrawn(view: View, last: Drawn): void {
  const now = drawn(view);
  expect(now.shape).toBe(last.shape);
  expect(
    now.said.map((text, i) => (text.trim() ? text : last.said[i])),
  ).toEqual(last.said);
}
const moreOpen = (view: View) =>
  view.baseElement.querySelector("details")?.open;

const owner = { username: "Ivy", owner: true };
const on = { enabled: true, live: true, provider: OKTA, blockers: [] };
const ENTRA = {
  ...OKTA,
  issuer: "https://login.microsoftonline.com/3f1c0a52/v2.0",
};
const GOOGLE = {
  ...OKTA,
  issuer: "https://accounts.google.com",
  domain: "acme.example",
};
const chosen = {
  ...NOTHING.access,
  chosen: true,
  allowedGroups: ["staff", "it"],
  ownersGroup: "bosses",
};
const FULL =
  "Entra, new values wait, an owners group that may not enter, all lists";
const NOT_SET_UP = "nothing set up, and a member who is still paused";
const OFFICES: Record<string, () => Office> = {
  [NOT_SET_UP]: () => officeOf({}, [], ["Finn"]),
  "no Public URL": () =>
    officeOf({ draft: OKTA, redirectUri: null, blockers: ["test_needed"] }),
  "Google, everyone, only company accounts": () =>
    officeOf({
      ...on,
      provider: GOOGLE,
      access: { ...NOTHING.access, chosen: true },
      onlyCompany: true,
      marked: [{ ...owner, refused: false }],
    }),
  [FULL]: () =>
    officeOf(
      {
        ...on,
        // Another provider here would add a note, which may come late.
        provider: ENTRA,
        draft: { ...ENTRA, secretEndsOn: "2100-01-01" },
        access: chosen,
        withoutAccount: [
          { username: "Anna", owner: false },
          { username: "Bea", owner: false },
        ],
        marked: [{ username: "Cleo", owner: false, refused: false }],
      },
      [fresh("Hugo"), "Dora", gone("Kim"), restorable("Lena")],
      [onHold("Finn"), "Gus", onHold("Jo")],
    ),
  "another provider, an owners group among the allowed ones": () =>
    officeOf({
      ...on,
      provider: { ...OKTA, issuer: "https://login.acme.example" },
      access: { ...chosen, ownersGroup: "it" },
      withoutAccount: [owner],
    }),
  "everyone that Entra lets in, and new people since only company accounts":
    () =>
      officeOf({
        ...on,
        provider: ENTRA,
        access: { ...NOTHING.access, chosen: true },
        onlyCompany: true,
        withoutAccount: [{ username: "Anna", owner: false }],
      }),
  "Entra saved, and nobody chosen yet": () =>
    officeOf({ draft: ENTRA, blockers: ["test_needed"] }),
  "values saved and switched off": () =>
    officeOf({
      draft: GOOGLE,
      access: { ...NOTHING.access, chosen: true },
      blockers: [],
      withoutAccount: [owner],
    }),
};

describe("the next visit", () => {
  it.each(Object.keys(OFFICES))(
    "draws the parts of the last one before each answer: %s",
    async (name) => {
      let view = await visit(OFFICES[name]());
      const last = drawn(view);
      await leave(view);

      const settings = deferred<void>();
      const lists = deferred<void>();
      const asked = apiCalls().length;
      view = await visit(OFFICES[name](), {
        [SETTINGS]: settings.promise,
        [WAITING]: lists.promise,
        [PAUSED]: lists.promise,
      });
      // The lists wait for the settings, and the page for both.
      const reads = () =>
        apiCalls()
          .slice(asked)
          .map((c) => c.path);
      expect(reads()).toEqual([SETTINGS]);
      expectDrawn(view, last);
      await act(async () => settings.resolve());
      await settle();
      // Nobody waits for an owner while it is not set up.
      expect(reads().sort()).toEqual(
        name === NOT_SET_UP ? [SETTINGS, PAUSED] : [SETTINGS, PAUSED, WAITING],
      );
      expectDrawn(view, last);
      await act(async () => lists.resolve());
      await settle();
      expectDrawn(view, last);
      await leave(view);
    },
  );

  it("offers no control and claims no value before the answer, and keeps no name on the device", async () => {
    const full = OFFICES[FULL];
    let view = await visit(full());
    await leave(view);
    const kept = JSON.stringify({ ...window.localStorage });
    for (const name of [
      "Anna",
      "Cleo",
      "Dora",
      "Hugo",
      "Finn",
      "staff",
      "bosses",
    ])
      expect([name, kept.includes(name)]).toEqual([name, false]);

    view = await heldVisit(full());
    const controls = heldControls(view.baseElement);
    // The form, the groups, the switches and a line of each list.
    expect(controls.length).toBeGreaterThan(15);
    // happy-dom does not hand a fieldset's state down to :disabled.
    const live = controls.filter(
      (el) => !el.matches(":disabled") && !el.closest("fieldset:disabled"),
    );
    expect(live.map((el) => el.outerHTML.slice(0, 80))).toEqual([]);
    const boxes = [
      enable(view)!,
      view.baseElement.querySelector<HTMLInputElement>("[data-company-only]")!,
    ];
    expect(boxes.map((b) => [b.checked, b.indeterminate])).toEqual([
      [false, true],
      [false, true],
    ]);
    // The switch that was on claims it no more than the others.
    await leave(view);
    view = await visit(OFFICES["Google, everyone, only company accounts"]());
    const only = () =>
      view.baseElement.querySelector<HTMLInputElement>("[data-company-only]")!;
    expect(only().checked).toBe(true);
    await leave(view);
    view = await heldVisit(full());
    expect(only().checked).toBe(false);
    await leave(view);
  });

  it("shows Set up from the start where it is not set up, to be clicked after the answer", async () => {
    let view = await visit(OFFICES[NOT_SET_UP]());
    await leave(view);
    const settings = deferred<void>();
    view = await visit(OFFICES[NOT_SET_UP](), { [SETTINGS]: settings.promise });
    const now = () => {
      const setUp = find(view, "set-up");
      const waits =
        setUp?.matches(":disabled") || !!setUp?.closest("fieldset:disabled");
      return [!setUp ? null : waits ? "waits" : "ready", there(view, "enable")];
    };
    expect(now()).toEqual(["waits", false]);
    await act(async () => settings.resolve());
    await settle();
    expect(now()).toEqual(["ready", false]);
    await leave(view);
  });

  it("never says that a list is there while it waits for it", async () => {
    let view = await visit(OFFICES[FULL]());
    await leave(view);
    view = await heldVisit(OFFICES[FULL]());
    expect(["waiting", "paused"].map((name) => there(view, name))).toEqual([
      false,
      false,
    ]);
    await leave(view);
  });

  it("follows the office: a switch turned on, and the last person who waited", async () => {
    let view = await visit(
      officeOf({ ...on, enabled: false, live: false }, ["Dora"]),
    );
    await click(enable(view));
    await click(
      view.baseElement.querySelector("[data-company-waiting-dismiss]"),
    );
    expect(there(view, "waiting")).toBe(false);
    const last = shape(view);
    await leave(view);
    view = await heldVisit(officeOf(on));
    expect(there(view, "only")).toBe(true);
    expect(shape(view)).toBe(last);
    await leave(view);
  });

  it("follows lists that have other lines and as many as before", async () => {
    const office = officeOf(
      { ...on, enabled: false, live: false },
      ["Dora", fresh("Hugo")],
      ["Finn", onHold("Jo")],
    );
    let view = await visit(office);
    // Both lists load again after the switch.
    office.people = [fresh("Hugo"), waits("Kim")];
    office.paused = [onHold("Finn"), refused("Jo")];
    await click(enable(view));
    const buttons = (name: string) =>
      [...find(view, name)!.querySelectorAll(":scope > li")].map(
        (line) => line.querySelectorAll("button").length,
      );
    expect([buttons("waiting"), buttons("paused")]).toEqual([
      [2, 3],
      [0, 1],
    ]);
    const last = shape(view);
    await leave(view);
    view = await heldVisit(office);
    expect(shape(view)).toBe(last);
    await leave(view);
  });

  it("gives the place of a list back when the list cannot be read", async () => {
    let view = await visit(OFFICES[FULL]());
    await leave(view);
    const office = officeOf({ ...on, access: chosen });
    view = await visit(office);
    const without = shape(view);
    await leave(view);

    view = await visit(officeOf({ ...on, access: chosen }, ["Dora"], ["Finn"]));
    expect(shape(view)).not.toBe(without);
    await leave(view);
    const no = Promise.reject(new ApiError(503, "records_unreadable", "no"));
    no.catch(() => {});
    view = await visit(office, { [WAITING]: no, [PAUSED]: no });
    expect(shape(view)).toBe(without);
    await leave(view);
  });
});

describe("More, which holds the day on which the client secret ends", () => {
  const withDay = () =>
    officeOf({ ...on, provider: { ...OKTA, secretEndsOn: "2100-01-01" } });
  async function toggle(view: View, open: boolean): Promise<void> {
    const details = view.baseElement.querySelector("details")!;
    await act(async () => {
      details.open = open;
      fireEvent(details, new Event("toggle"));
    });
  }

  it("is open from the start when it was opened by a day, and closes when the day is gone", async () => {
    let view = await visit(withDay());
    expect(moreOpen(view)).toBe(true);
    await leave(view);
    const settings = deferred<void>();
    view = await visit(officeOf(on), { [SETTINGS]: settings.promise });
    expect(moreOpen(view)).toBe(true);
    await act(async () => settings.resolve());
    await settle();
    expect(moreOpen(view)).toBe(false);
    await leave(view);
    view = await heldVisit(officeOf(on));
    expect(moreOpen(view)).toBe(false);
    await leave(view);
  });

  it.each([true, false])(
    "stays as the owner left it while the settings loaded (day kept: %j)",
    async (day) => {
      const office = day ? withDay : () => officeOf(on);
      let view = await visit(office());
      await leave(view);
      const settings = deferred<void>();
      view = await visit(office(), { [SETTINGS]: settings.promise });
      await toggle(view, !day);
      await act(async () => settings.resolve());
      await settle();
      expect(moreOpen(view)).toBe(!day);
      await leave(view);
    },
  );
});

describe("a first visit on this device", () => {
  it.each([true, false])(
    "takes on or off from the session: %j",
    async (companySignIn) => {
      const view = await heldVisit(officeOf(), { companySignIn });
      expect(["only", "enable", "set-up"].map((n) => there(view, n))).toEqual([
        companySignIn,
        companySignIn,
        !companySignIn,
      ]);
      await leave(view);
    },
  );

  it("is what a broken or an older shape gives, and a very long list is cut and kept", () => {
    const first = getCompanySignInLayout(true);
    const lines = (length: number, every: number) =>
      Array.from({ length }, (_, i) => i % every === 0);
    setCompanySignInLayout(
      companySignInLayoutOf(
        {
          ...NOTHING,
          ...on,
          access: {
            ...chosen,
            allowedGroups: Array.from({ length: 1200 }, (_, i) => `g${i}`),
          },
        },
        { people: lines(1200, 3), paused: lines(1200, 4) },
      ),
    );
    const kept = getCompanySignInLayout(false);
    expect(kept).toMatchObject({ enabled: true, groups: 1000 });
    expect(kept.people).toEqual(lines(COMPANY_LINES_MAX, 3));
    expect(kept.paused).toEqual(lines(COMPANY_LINES_MAX, 4));

    const [key] = Object.keys({ ...window.localStorage }).filter((k) =>
      k.includes("company-sign-in"),
    );
    // What each field cannot be; undefined drops it. A list was a count before.
    const noLines = [
      2,
      [1],
      [true, null],
      Array(COMPANY_LINES_MAX + 1).fill(true),
    ];
    for (const field of Object.keys(kept))
      for (const wrong of [
        ...[undefined, "x", -1, 1.5, 1001, {}],
        ...(field === "people" || field === "paused" ? noLines : []),
      ]) {
        window.localStorage.setItem(
          key,
          JSON.stringify({ ...kept, [field]: wrong }),
        );
        expect([field, wrong, getCompanySignInLayout(true)]).toEqual([
          field,
          wrong,
          first,
        ]);
      }
    for (const raw of ["junk", "[]", "null", "{}"]) {
      window.localStorage.setItem(key, raw);
      expect([raw, getCompanySignInLayout(true)]).toEqual([raw, first]);
    }
  });
});
