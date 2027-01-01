// The cards of the office's sign-in settings (task 2f2a947a): what Apply sends,
// and what the card says before the owner clicks. The server refuses a wrong
// body (routes-action-asks-company.test.ts); only these tests see that the card
// sends the version it showed, and the numbers of the question it asked.
import { afterAll, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, waitFor } = await import("@testing-library/react");
const { setApiShim, ApiError } = await import("../api.ts");
const { setShim, connect } = await import("../ws.ts");
const { memberAsk, mount, seeded } =
  await import("../test-support/ask-action-fixture.tsx");
const { NOTHING, OKTA } =
  await import("../test-support/company-card-fixture.tsx");
const { en } = await import("../../shared/i18n/en.ts");
const { getCompanySignInLayout, setCompanySignInLayout } =
  await import("../device-settings.ts");
type CompanySignInWire =
  import("../../shared/contract-shapes.ts").CompanySignInWire;
type CompanyAccountRes =
  import("../../shared/contract-shapes.ts").CompanyAccountRes;

setShim(() => {});
afterAll(() => {
  connect(
    () => {},
    () => {},
  );
  setShim(null);
  setApiShim(null);
});

const ID = "sig00001";
const RUN = `/api/asks/${ID}/action`;
const LIVE: CompanySignInWire = {
  ...NOTHING,
  enabled: true,
  live: true,
  provider: OKTA,
  blockers: [],
  access: {
    version: "v1",
    chosen: true,
    allowedGroups: ["staff", "leads"],
    ownersGroup: null,
    autoMembers: false,
    newMembers: { rooms: ["r1"], pack: null },
  },
};
// Casey (u2) of the fixture's office.
const ACCOUNT: CompanyAccountRes = {
  available: true,
  connected: true,
  email: "casey@acme.example",
  connectedAt: 1,
  earlier: false,
  offered: null,
  marked: null,
  refused: false,
  linksOff: true,
  onlyCompany: false,
  roleByGroup: false,
};
const MAIL = {
  configured: true,
  mode: "smtp",
  relayAvailable: false,
  keySet: false,
  host: "smtp.mailhost.example",
  port: 465,
  tls: "implicit",
  user: "postbox@mailhost.example",
  from: "office@mailhost.example",
  preset: null,
  passwordSet: true,
  lastError: null,
};

let company: CompanySignInWire;
let member: CompanyAccountRes;
let reads: string[] = [];
// Compared with toStrictEqual: toEqual takes a post with no body for no post.
let posts: unknown[] = [];
let answer: () => Promise<unknown>;
// Holds each read back until the test lets it go; null: none is held.
let held: (() => void)[] | null = null;
let unreadable = false;
beforeEach(() => {
  company = LIVE;
  member = ACCOUNT;
  reads = [];
  posts = [];
  held = null;
  unreadable = false;
  answer = async () => undefined;
  localStorage.clear();
  setApiShim(async (method, path, body) => {
    if (method === "POST") {
      expect(path).toBe(RUN);
      posts.push(body);
      return answer();
    }
    reads.push(path);
    if (held) await new Promise<void>((go) => held!.push(go));
    if (unreadable) throw new ApiError(503, "records_unreadable", "No.");
    if (path === "/api/company-sign-in") return company;
    if (path === "/api/mail-settings") return MAIL;
    if (path === "/api/email-sign-in")
      return { enabled: true, live: true, blockers: [] };
    if (path === "/api/users/Casey/company-account") return member;
    if (path === "/api/users/Morgan/company-account") return member;
    return undefined;
  });
});

const show = async (step: Record<string, unknown>) => {
  const m = await mount([memberAsk(ID, step)]);
  const card = () => m.card(ID);
  const q = <T extends HTMLElement = HTMLElement>(sel: string) =>
    card().querySelector<T>(sel);
  return {
    ...m,
    q,
    // The Apply that takes a click; null while there is none.
    ready: () => {
      const b = m.apply(ID);
      return b && !b.disabled ? b : null;
    },
    async loaded() {
      await waitFor(() => expect(this.ready() !== null).toBe(true));
    },
    async click(sel: string) {
      const b = q<HTMLButtonElement>(sel);
      expect({ sel, there: b !== null }).toEqual({ sel, there: true });
      await act(async () => {
        fireEvent.click(b!);
        await new Promise((r) => setTimeout(r, 0));
      });
    },
    row: (key: string) => q(`[data-ask-action-key="${key}"]`),
    marks: (attr: string) =>
      [...card().querySelectorAll(`[${attr}]`)].map((el) =>
        el.getAttribute(attr),
      ),
  };
};
const APPLY = "[data-ask-action-apply]";
const QUESTION = "[data-company-access-changes]";
const CONFIRM = "[data-company-access-confirm]";
const CANCEL = "[data-company-access-cancel]";
const access = (set: Record<string, unknown>) => ({
  kind: "company-access",
  set,
});
const CHANGES = { refused: 2, owners: 0, newOwners: 0, unknown: 1, you: "out" };
const asksAgain = async () => {
  throw new ApiError(409, "changes_access", "Confirm it first.", {
    changes: CHANGES,
  });
};

it("a company-access Apply waits for the values now, sends their version, and sends the question's numbers only after its own button", async () => {
  held = [];
  const m = await show(access({ removeGroups: ["staff"] }));
  await waitFor(() => expect(held!.length).toBeGreaterThan(0));
  expect(m.ready()).toBe(null);
  await act(async () => {
    const waiting = held!;
    held = null;
    for (const go of waiting) go();
  });
  await m.loaded();
  answer = asksAgain;
  await m.click(APPLY);
  expect(posts).toStrictEqual([{ version: "v1" }]);
  // The question is in the place of Apply, and a cancel sends nothing.
  await waitFor(() => expect(m.q(QUESTION) !== null).toBe(true));
  expect(m.apply(ID) === null).toBe(true);
  await m.click(CANCEL);
  expect(m.q(QUESTION) === null).toBe(true);
  expect(posts).toHaveLength(1);
  await m.click(APPLY);
  await waitFor(() => expect(m.q(QUESTION) !== null).toBe(true));
  answer = async () => undefined;
  await m.click(CONFIRM);
  expect(posts.slice(1)).toStrictEqual([
    { version: "v1" },
    { version: "v1", confirm: CHANGES },
  ]);
  m.view.unmount();
});

it("values that changed since are read again before the next Apply, which sends their version", async () => {
  const m = await show(access({ addGroups: ["sales"] }));
  await m.loaded();
  answer = async () => {
    throw new ApiError(409, "changed", "These settings changed.");
  };
  company = { ...LIVE, access: { ...LIVE.access, version: "v2" } };
  held = [];
  await m.click(APPLY);
  await waitFor(() => expect(held!.length).toBeGreaterThan(0));
  expect(m.ready()).toBe(null);
  expect(m.q("[role=alert]") !== null).toBe(true);
  await act(async () => {
    const waiting = held!;
    held = null;
    for (const go of waiting) go();
  });
  await m.loaded();
  answer = async () => undefined;
  await m.click(APPLY);
  expect(posts).toStrictEqual([{ version: "v1" }, { version: "v2" }]);
  m.view.unmount();
});

it("a company-access card that could not read the values says so and has no Apply", async () => {
  unreadable = true;
  const m = await show(access({ addGroups: ["sales"] }));
  await waitFor(() =>
    expect(m.q("[data-ask-action-blocker]") !== null).toBe(true),
  );
  expect(m.ready()).toBe(null);
  m.view.unmount();
});

// The server refuses both steps then, and the groups of now are the draft's.
it("while new values of the provider wait, the cards say so, and no group of theirs shows as the one now", async () => {
  company = {
    ...LIVE,
    enabled: false,
    live: false,
    draft: LIVE.provider,
    blockers: ["test_needed"],
    access: { ...LIVE.access, allowedGroups: ["draft-group"] },
  };
  const m = await show(access({ addGroups: ["sales"], autoMembers: true }));
  await waitFor(() =>
    expect(m.marks("data-ask-sign-in-note")).toEqual(["draft"]),
  );
  expect(m.q("[data-ask-action]")!.textContent).not.toContain("draft-group");
  // What the step sets shows; the groups that would be left are not known.
  expect(m.marks("data-ask-action-key")).toEqual(["autoMembers"]);
  const auto = m.row("autoMembers")!;
  expect(auto.getAttribute("data-ask-action-requested")).toBe("on");
  expect(auto.getAttribute("data-ask-action-current")).toBe(null);
  expect(m.marks("data-ask-group-in")).toEqual(["sales"]);
  m.view.unmount();
  const on = await show({ kind: "company-sign-in", enabled: true });
  await waitFor(() =>
    expect(on.marks("data-ask-sign-in-note")).toEqual(["draft"]),
  );
  on.view.unmount();
  // Off needs nothing of the provider.
  const off = await show({ kind: "company-sign-in", enabled: false });
  await off.loaded();
  expect(off.marks("data-ask-sign-in-note")).toEqual(["off"]);
  off.view.unmount();
});

// The numbers belong to the step that asked: a click on the old question must
// not confirm the new step.
it("the agent's edit of the step takes the question away", async () => {
  const m = await show(access({ removeGroups: ["staff"] }));
  await m.loaded();
  answer = asksAgain;
  await m.click(APPLY);
  await waitFor(() => expect(m.q(QUESTION) !== null).toBe(true));
  await act(async () => {
    seeded({
      type: "ask_upserted",
      entry: {
        ...memberAsk(ID, access({ removeGroups: ["leads"] })),
        updatedAt: Date.now() + 1000,
      },
    } as never);
  });
  await m.loaded();
  expect(m.q(QUESTION) === null).toBe(true);
  expect(first(m, "allowedGroups now")).toEqual(["leads"]);
  answer = async () => undefined;
  await m.click(APPLY);
  expect(posts).toStrictEqual([{ version: "v1" }, { version: "v1" }]);
  m.view.unmount();
});

it("a company-sign-in turn-on sends no body first, then the question's numbers", async () => {
  company = { ...LIVE, enabled: false, live: false };
  const m = await show({ kind: "company-sign-in", enabled: true });
  await m.loaded();
  answer = asksAgain;
  await m.click(APPLY);
  expect(posts).toStrictEqual([undefined]);
  await waitFor(() => expect(m.q(QUESTION) !== null).toBe(true));
  answer = async () => undefined;
  await m.click(CONFIRM);
  expect(posts.slice(1)).toStrictEqual([{ confirm: CHANGES }]);
  m.view.unmount();
});

it.each([
  { kind: "mail-remove" },
  { kind: "company-sign-in", enabled: false },
  { kind: "company-account-remove", userId: "u2" },
  { kind: "company-account-mark", userId: "u2", on: true },
])("asks again before it runs: $kind", async (step) => {
  const m = await show(step);
  await m.loaded();
  await m.click(APPLY);
  expect(posts).toStrictEqual([]);
  expect(m.q("[data-ask-action-confirm]") !== null).toBe(true);
  await m.click(APPLY);
  expect(posts).toStrictEqual([undefined]);
  m.view.unmount();
});

// The agent cannot read the lists, so the owner must see what goes: it is in
// front in the list of now, where the cut hides it last.
it("a whole list of a company-access card shows once, beside the one of now with the names that go in front", async () => {
  company = {
    ...LIVE,
    access: { ...LIVE.access, newMembers: { rooms: ["r2", "r1"], pack: null } },
  };
  const m = await show(
    access({
      allowedGroups: ["staff", "sales"],
      newMembers: { rooms: ["r2"] },
    }),
  );
  await m.loaded();
  expect(linesOf(m)).toEqual([
    ...pair("allowedGroups"),
    ...pair("newMembers.rooms"),
  ]);
  expect({
    groups: rest(m, "allowedGroups now"),
    groupsAsked: asked(m, "allowedGroups"),
    // The rooms by their names.
    rooms: rest(m, "newMembers.rooms now"),
    roomsAsked: asked(m, "newMembers.rooms"),
  }).toEqual({
    groups: ["leads", "staff"],
    groupsAsked: ["staff", "sales"],
    rooms: ["Studio", "Garden"],
    roomsAsked: ["Garden"],
  });
  m.view.unmount();
});

it("a company-access card says what a wider value does, with no question of the server", async () => {
  company = {
    ...LIVE,
    enterpriseHint: true,
    access: {
      ...LIVE.access,
      newMembers: {
        rooms: [],
        pack: { areas: { tasks: "read" }, agentCeiling: "chat" },
      },
    },
  };
  const m = await show(
    access({
      ownersGroup: "chiefs",
      autoMembers: true,
      newMembers: { pack: null },
    }),
  );
  await m.loaded();
  expect(m.marks("data-ask-sign-in-note").toSorted()).toEqual([
    "enterprise",
    "no-rooms",
    "owners-group",
  ]);
  expect(m.row("ownersGroup")!.textContent).toContain("chiefs");
  expect(m.row("newMembers.pack")!.textContent).toContain(
    en["settings.apiTokens.access.full"],
  );
  m.view.unmount();
});

it("a mail-settings card shows only the keys the step sets, now and asked", async () => {
  const m = await show({
    kind: "mail-settings",
    set: { port: 587, from: "new@mailhost.example" },
  });
  await m.loaded();
  const text = (key: string) => m.row(key)!.textContent;
  expect(text("port")).toMatch(/465.*587/);
  expect(text("from")).toMatch(
    /office@mailhost\.example.*new@mailhost\.example/,
  );
  expect(m.row("tls") === null).toBe(true);
  m.view.unmount();
});

const removeCasey = { kind: "company-account-remove", userId: "u2" };
const removeMorgan = { kind: "company-account-remove", userId: "u1" };
const mark = (on: boolean) => ({
  kind: "company-account-mark",
  userId: "u2",
  on,
});
const NOTE = "data-ask-sign-in-note";
const END = "data-company-mark-note";
it.each([
  ["mail-remove", { kind: "mail-remove" }, {}, {}, NOTE, ["mail-remove"]],
  [
    "company sign-in off",
    { kind: "company-sign-in", enabled: false },
    {},
    {},
    NOTE,
    ["off"],
  ],
  [
    "company sign-in off, with the second switch on",
    { kind: "company-sign-in", enabled: false },
    { onlyCompany: true },
    {},
    NOTE,
    ["off", "only"],
  ],
  [
    "an account while links work without it",
    removeCasey,
    {},
    {},
    NOTE,
    ["disconnect"],
  ],
  [
    "the account of a refused member",
    removeCasey,
    {},
    { refused: true },
    NOTE,
    ["paused"],
  ],
  [
    "an account with company sign-in off",
    removeCasey,
    { enabled: false, live: false },
    { available: false, linksOff: false },
    NOTE,
    [],
  ],
  [
    "an account under Only company accounts",
    removeCasey,
    { onlyCompany: true },
    { onlyCompany: true },
    NOTE,
    ["no-way-in"],
  ],
  [
    "an owner's account under Only company accounts",
    removeMorgan,
    { onlyCompany: true },
    { onlyCompany: true },
    NOTE,
    ["no-way-in", "owner-out"],
  ],
  ["a mark that ends an account", mark(true), {}, {}, NOTE, ["connected"]],
  [
    "a mark for a member with no account",
    mark(true),
    {},
    { connected: false, email: null },
    NOTE,
    ["no-account"],
  ],
  // The mark drops the account also then.
  [
    "a mark with company sign-in off",
    mark(true),
    { enabled: false, live: false },
    { available: false, linksOff: false },
    NOTE,
    ["connected"],
  ],
  [
    "a mark that lets a refused member in",
    mark(true),
    {},
    { refused: true },
    NOTE,
    ["refused"],
  ],
  [
    "the end of a mark that covers a refusal",
    mark(false),
    {},
    { connected: false, email: null, marked: { refused: true } },
    END,
    ["refused"],
  ],
  [
    "the end of a mark under Only company accounts",
    mark(false),
    { onlyCompany: true },
    {
      connected: false,
      email: null,
      marked: { refused: false },
      onlyCompany: true,
    },
    END,
    ["only"],
  ],
] as const)(
  "says what stops working: %s",
  async (_name, step, office, account, attr, notes) => {
    company = { ...LIVE, ...office };
    member = { ...ACCOUNT, ...account } as CompanyAccountRes;
    const m = await show(step);
    await m.loaded();
    expect(m.marks(attr).toSorted()).toEqual([...notes]);
    for (const note of notes)
      expect(m.q(`[${attr}="${note}"]`)!.textContent!.trim()).not.toBe("");
    m.view.unmount();
  },
);

// ---- The card keeps its height when the values arrive (task cd2816ed) ----
// happy-dom has no layout: these see which lines the card has, and what is in
// them. The heights are measured in a browser.

const letGo = async () => {
  await act(async () => {
    const waiting = held!;
    held = null;
    for (const go of waiting) go();
  });
};
const showHeld = async (step: Record<string, unknown>) => {
  held = [];
  const m = await show(step);
  await waitFor(() => expect(held!.length).toBeGreaterThan(0));
  return m;
};
type Shown = Awaited<ReturnType<typeof show>>;
const LINE = "[data-ask-line],[data-ask-moved]";
const BAR = "[data-held-bar],[data-ask-action-loading]";
const nameOfLine = (el: Element) =>
  el.getAttribute("data-ask-moved") ??
  [
    el.closest("[data-ask-action-key]")?.getAttribute("data-ask-action-key") ??
      "name",
    el.getAttribute("data-ask-line"),
  ].join(" ");
const linesOf = (m: Shown) =>
  [...m.q("[data-ask-action]")!.querySelectorAll(LINE)].map(nameOfLine);
const barred = (m: Shown) =>
  [...m.q("[data-ask-action]")!.querySelectorAll(LINE)]
    .filter((el) => el.querySelector(BAR))
    .map(nameOfLine);
const line = (m: Shown, name: string) =>
  [...m.q("[data-ask-action]")!.querySelectorAll<HTMLElement>(LINE)].find(
    (el) => nameOfLine(el) === name,
  );
// What the member can read of a line: not the unseen copy that holds its place.
const seenText = (el: Element | undefined) => {
  const copy = el?.cloneNode(true) as Element | undefined;
  for (const unseen of copy?.querySelectorAll(`${HELD},${HELD_VALUE}`) ?? [])
    unseen.remove();
  return copy?.textContent ?? null;
};
const HELD = "[data-ask-held-note]";
const HELD_VALUE = "[data-ask-held-value]";
const namesIn = (text: string | null | undefined) =>
  (text ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
// A value of an add or remove step: the step's names, whole, and then the rest
// of the list, in the cut. Null: the line has none in front.
const first = (m: Shown, name: string) => {
  const el = line(m, name)?.querySelector("[data-ask-first]");
  if (!el) return null;
  expect(el.closest("[data-ask-cut]") === null).toBe(true);
  expect(el.closest("[aria-hidden=true]") === null).toBe(true);
  return namesIn(el.textContent);
};
const rest = (m: Shown, name: string) =>
  namesIn(line(m, name)?.querySelector("[data-ask-cut]")?.textContent);
const asked = (m: Shown, key: string) =>
  namesIn(seenText(line(m, `${key} asked`))?.replace("→", ""));
const cutIn = (m: Shown, name: string) =>
  line(m, name)?.querySelector("[data-ask-cut]") != null;
const CARE = "Customer Care Europe and Middle East";
const pair = (key: string) => [`${key} now`, `${key} asked`];
type LinesCase = {
  what: string;
  step: Record<string, unknown>;
  lines: string[];
  barsIn: string[];
};

// `barsIn`: the lines whose value only the read tells.
it.each<LinesCase>([
  {
    what: "a mail address",
    step: { kind: "mail-settings", set: { from: "new@mailhost.example" } },
    lines: pair("from"),
    barsIn: ["from now"],
  },
  {
    what: "an account that goes",
    step: { kind: "company-account-remove", userId: "u2" },
    lines: pair("name"),
    barsIn: ["name now"],
  },
  {
    what: "a group that comes",
    step: access({ addGroups: ["sales"] }),
    lines: pair("allowedGroups"),
    barsIn: pair("allowedGroups"),
  },
  {
    // One is there already, and the only one to go is gone.
    what: "names that change nothing",
    step: access({ addGroups: ["staff", "sales"], removeGroups: ["old"] }),
    lines: pair("allowedGroups"),
    barsIn: pair("allowedGroups"),
  },
  {
    what: "a whole list, with no group that goes",
    step: access({ allowedGroups: ["staff", "leads", "sales"] }),
    lines: pair("allowedGroups"),
    barsIn: ["allowedGroups now"],
  },
  {
    what: "a room that goes",
    step: access({ newMembers: { removeRooms: ["r1"] } }),
    lines: pair("newMembers.rooms"),
    barsIn: pair("newMembers.rooms"),
  },
  {
    what: "the rooms and the access of new members, and the owners group",
    step: access({
      ownersGroup: "chiefs",
      newMembers: { rooms: ["r2"], pack: null },
    }),
    lines: [
      ...pair("ownersGroup"),
      ...pair("newMembers.rooms"),
      ...pair("newMembers.pack"),
    ],
    barsIn: ["ownersGroup now", "newMembers.rooms now", "newMembers.pack now"],
  },
])(
  "a card has the same lines before and after its values: $what",
  async ({ step, lines, barsIn }) => {
    const m = await showHeld(step);
    expect({ lines: linesOf(m), barsIn: barred(m) }).toEqual({ lines, barsIn });
    await letGo();
    await m.loaded();
    expect({ lines: linesOf(m), barsIn: barred(m) }).toEqual({
      lines,
      barsIn: [],
    });
    // Each line says something.
    for (const name of lines)
      expect({ name, text: seenText(line(m, name))!.trim() }).not.toEqual({
        name,
        text: "",
      });
    m.view.unmount();
  },
);

// An agent must not be able to hide a name at the cut end of a line.
it("a name of the step shows at once and is never in a cut line; a value of the office is cut", async () => {
  const whole = await showHeld(
    access({ allowedGroups: ["leads", CARE], ownersGroup: CARE }),
  );
  for (const at of ["held", "loaded"]) {
    for (const name of ["allowedGroups asked", "ownersGroup asked"])
      expect({
        at,
        name,
        there: seenText(line(whole, name))?.includes(CARE),
        cut: cutIn(whole, name),
      }).toEqual({ at, name, there: true, cut: false });
    if (at === "loaded") break;
    await letGo();
    await whole.loaded();
  }
  expect(cutIn(whole, "allowedGroups now")).toBe(true);
  whole.view.unmount();

  // Each list of a step that adds or removes has the step's names in front. An
  // added one that is there already stays: it is in the new list too.
  const both = await showHeld(
    access({
      addGroups: ["staff", CARE],
      removeGroups: ["leads"],
      newMembers: { addRooms: ["r2"] },
    }),
  );
  const seen = () => ({
    now: first(both, "allowedGroups now"),
    asked: first(both, "allowedGroups asked"),
    rooms: first(both, "newMembers.rooms asked"),
  });
  const names = { now: ["leads"], asked: ["staff", CARE], rooms: ["Garden"] };
  expect(seen()).toEqual(names);
  await letGo();
  await both.loaded();
  expect(seen()).toEqual(names);
  // The rest of each list is the office's, and no name is there twice.
  expect({
    now: rest(both, "allowedGroups now"),
    asked: rest(both, "allowedGroups asked"),
    roomsNow: rest(both, "newMembers.rooms now"),
    rooms: rest(both, "newMembers.rooms asked"),
  }).toEqual({
    now: ["staff"],
    asked: [],
    roomsNow: ["Studio"],
    rooms: ["Studio"],
  });
  both.view.unmount();
});

// The names of the step must show somewhere, and the card must not make up a
// list that the office did not give.
const unchosen = {
  access: { ...LIVE.access, chosen: false, allowedGroups: null },
  blockers: ["groups_needed"],
};
const allFour = {
  addGroups: ["sales"],
  removeGroups: ["staff"],
  newMembers: { addRooms: ["r2"], removeRooms: ["r1"] },
};
it.each([
  ["the read fails", {}, true, allFour],
  ["new values of the provider wait", { draft: OKTA }, false, allFour],
  // Only what adds: with no groups chosen, a removal has no list after it.
  [
    "nothing is chosen yet",
    unchosen,
    false,
    { addGroups: ["sales"], newMembers: { addRooms: ["r2"] } },
  ],
  [
    "everyone comes in, so no group can go",
    { access: { ...LIVE.access, allowedGroups: null } },
    false,
    { addGroups: ["sales"], removeGroups: ["staff"] },
  ],
] as const)(
  "the names that come and go have a line of their own when the card has no two lists: %s",
  async (_name, office, fails, set) => {
    company = { ...LIVE, ...office } as CompanySignInWire;
    const m = await showHeld(access(set));
    unreadable = fails;
    await letGo();
    await waitFor(() => expect(m.q(BAR) === null).toBe(true));
    const rooms = "newMembers" in set ? set.newMembers : {};
    const kinds = [
      ["group-in", "sales", "sales", true],
      ["group-out", "staff", "staff", "removeGroups" in set],
      ["room-in", "r2", "Garden", "addRooms" in rooms],
      ["room-out", "r1", "Studio", "removeRooms" in rooms],
    ].flatMap(([kind, id, name, has]) =>
      has ? [[kind, id, name] as string[]] : [],
    );
    expect(linesOf(m)).toEqual(kinds.map(([kind]) => kind!));
    for (const [kind, id, name] of kinds) {
      expect({ kind, ids: m.marks(`data-ask-${kind}`) }).toEqual({
        kind,
        ids: [id!],
      });
      expect(seenText(line(m, kind!))).toContain(name!);
      expect({ kind, cut: cutIn(m, kind!) }).toEqual({ kind, cut: false });
    }
    m.view.unmount();
    // Everyone is a value of now, which the row of a whole list shows.
    if (!("newMembers" in set)) return;

    // A step that holds the whole list has it in its row, and no other line.
    const whole = await show(
      access({ allowedGroups: ["staff"], newMembers: { rooms: ["r2"] } }),
    );
    await waitFor(() => expect(whole.q(BAR) === null).toBe(true));
    expect(linesOf(whole)).toEqual([
      ...pair("allowedGroups"),
      ...pair("newMembers.rooms"),
    ]);
    expect(asked(whole, "allowedGroups")).toEqual(["staff"]);
    expect(
      whole.row("allowedGroups")!.getAttribute("data-ask-action-current"),
    ).toBe(null);
    whole.view.unmount();
  },
);

// "None" and "everyone" are answers of the office.
const NONE = en["asks.action.companyNone"];
const EVERYONE = en["settings.companySignIn.access.everyone"];
it("a list of the office that is empty, or is everyone, says so", async () => {
  const last = await show(access({ removeGroups: ["staff", "leads"] }));
  await last.loaded();
  expect(first(last, "allowedGroups now")).toEqual(["staff", "leads"]);
  expect(seenText(line(last, "allowedGroups asked"))).toContain(NONE);
  last.view.unmount();

  company = { ...LIVE, access: { ...LIVE.access, allowedGroups: null } };
  const narrow = await show(access({ allowedGroups: ["staff"] }));
  await narrow.loaded();
  expect(seenText(line(narrow, "allowedGroups now"))).toContain(EVERYONE);
  narrow.view.unmount();
  // Everyone may come in, before and after: the step adds no group to a list.
  const same = await showHeld(
    access({ addGroups: ["sales"], autoMembers: true }),
  );
  expect(first(same, "allowedGroups asked")).toEqual(["sales"]);
  await letGo();
  await same.loaded();
  for (const name of pair("allowedGroups")) {
    expect(seenText(line(same, name))).toContain(EVERYONE);
    expect(seenText(line(same, name))).not.toContain("sales");
  }
  same.view.unmount();
});

const session = (more: Record<string, unknown> = {}) =>
  act(async () => {
    seeded({
      type: "session_context",
      context: {
        userId: "u1",
        username: "Morgan",
        role: "owner",
        companySignIn: true,
        ...more,
      },
    } as never);
  });
const textOf = (m: Shown, sel: string) =>
  [...m.q("[data-ask-action]")!.querySelectorAll(sel)]
    .map((el) => el.textContent)
    .join("|");
const NOTES = `[${NOTE}],[${END}]`;
// What this device saw last in Settings.
const remember = (more: Record<string, unknown>) =>
  setCompanySignInLayout({ ...getCompanySignInLayout(true), ...more });
const autoOn = { access: { ...LIVE.access, autoMembers: true } };
const ENTRA = {
  provider: {
    ...OKTA,
    issuer: "https://login.microsoftonline.com/acme.example/v2.0",
  },
};
const onlyMark = { connected: false, email: null, marked: { refused: false } };

it.each([
  ["an account that goes", removeCasey, {}, {}, {}],
  ["the owner's own account", removeMorgan, {}, {}, {}],
  [
    "an account under Only company accounts",
    removeCasey,
    { onlyCompany: true },
    {},
    { onlyCompany: true },
  ],
  [
    "an owner's account under Only company accounts",
    removeMorgan,
    { onlyCompany: true },
    {},
    { onlyCompany: true },
  ],
  [
    "the end of a mark under Only company accounts",
    mark(false),
    { onlyCompany: true },
    {},
    { ...onlyMark, onlyCompany: true },
  ],
  [
    "the end of an owner's mark under Only company accounts",
    { kind: "company-account-mark", userId: "u1", on: false },
    { onlyCompany: true },
    {},
    { ...onlyMark, onlyCompany: true },
  ],
  [
    "new members, on a self-hosted office",
    access({ autoMembers: true }),
    {},
    { enterpriseHint: true },
    {},
  ],
  [
    "no rooms for new members",
    access({ newMembers: { rooms: [] } }),
    {},
    autoOn,
    {},
  ],
  [
    "everyone, with Entra",
    access({ allowedGroups: null }),
    { kind: "entra" },
    ENTRA,
    {},
  ],
] as const)(
  "the note that the read brings has its place before: %s",
  async (_name, step, layout, office, account) => {
    remember(layout);
    company = { ...LIVE, ...office } as CompanySignInWire;
    member = { ...ACCOUNT, ...account } as CompanyAccountRes;
    held = [];
    const m = await show(step);
    await session();
    // The unseen copy is no answer of the office: no mark, and nobody reads it.
    expect(m.q(NOTES) === null).toBe(true);
    const copies = [...m.q("[data-ask-action]")!.querySelectorAll(HELD)];
    expect(copies.length).toBeGreaterThan(0);
    for (const copy of copies)
      expect({
        hidden: copy.closest("[aria-hidden=true]") !== null,
        gray: copy.closest("[data-held-bar]") !== null,
      }).toEqual({ hidden: true, gray: true });
    const place = textOf(m, HELD);
    await letGo();
    await m.loaded();
    expect(textOf(m, NOTES)).toBe(place);
    expect(m.q(BAR) === null).toBe(true);
    m.view.unmount();
  },
);

// The address comes with the read, so the copy cannot be the whole note.
it("the note on an account that a mark ends has its place before", async () => {
  held = [];
  const m = await show(mark(true));
  await session();
  expect(textOf(m, HELD)).not.toBe("");
  expect(m.q(HELD)!.closest("[data-held-bar]") !== null).toBe(true);
  expect(m.q(NOTES) === null).toBe(true);
  await letGo();
  await m.loaded();
  expect(textOf(m, NOTES)).toContain(ACCOUNT.email!);
  expect(m.q(BAR) === null).toBe(true);
  m.view.unmount();
});

// A sentence, or a name, that the read takes away leaves its place.
it("what the read takes out of a note or a line keeps its place", async () => {
  const owners = await showHeld(access({ ownersGroup: "staff" }));
  const before = textOf(owners, `[${NOTE}="owners-group"]`);
  expect(before).toContain(en["asks.action.companyOwnersToo"]);
  await letGo();
  await owners.loaded();
  expect(textOf(owners, `[${NOTE}="owners-group"]`)).not.toContain(
    en["asks.action.companyOwnersToo"],
  );
  expect(textOf(owners, HELD)).toBe(before);
  owners.view.unmount();

  const gone = await showHeld(access({ removeGroups: [CARE, "staff"] }));
  expect(first(gone, "allowedGroups now")).toEqual([CARE, "staff"]);
  await letGo();
  await gone.loaded();
  expect(first(gone, "allowedGroups now")).toEqual(["staff"]);
  const copy = line(gone, "allowedGroups now")!.querySelector(HELD_VALUE)!;
  expect(copy.closest("[aria-hidden=true]") !== null).toBe(true);
  expect(namesIn(copy.textContent)).toEqual([CARE, "staff"]);
  gone.view.unmount();
});

const setURL = (url: string) =>
  (
    globalThis as unknown as {
      happyDOM: { setURL: (url: string) => void };
    }
  ).happyDOM.setURL(url);
// An empty gap in most offices is a fault too.
it.each([
  ["an account, with company sign-in off", removeCasey, {}, false, false],
  ["the end of a mark", mark(false), {}, true, false],
  [
    "the end of an owner's mark",
    { kind: "company-account-mark", userId: "u1", on: false },
    {},
    true,
    false,
  ],
  [
    "the end of a mark, with company sign-in off",
    mark(false),
    { onlyCompany: true },
    false,
    false,
  ],
  ["new members on Hosted", access({ autoMembers: true }), {}, true, true],
  [
    "new members with rooms, on Hosted",
    access({ autoMembers: true, newMembers: { rooms: ["r2"] } }),
    {},
    true,
    true,
  ],
  // The sentence names Entra, and this office signs in with Okta.
  ["everyone, with Okta", access({ allowedGroups: null }), {}, true, false],
  [
    "rooms for new members",
    access({ autoMembers: false, newMembers: { rooms: ["r2"] } }),
    {},
    true,
    false,
  ],
] as const)(
  "no place is held for a note that will not come: %s",
  async (_name, step, layout, companySignIn, hosted) => {
    const home = window.location.href;
    if (hosted) setURL("https://acme.isomux.app/");
    try {
      remember(layout);
      member = { ...ACCOUNT, available: companySignIn, ...onlyMark };
      if (step.kind === "company-account-remove")
        member = { ...ACCOUNT, available: companySignIn };
      held = [];
      const m = await show(step);
      await session({ companySignIn });
      const early = m.marks(NOTE);
      expect(m.q(HELD) === null).toBe(true);
      await letGo();
      await m.loaded();
      expect(m.q(HELD) === null).toBe(true);
      expect(m.marks(NOTE)).toEqual(early);
      m.view.unmount();
    } finally {
      if (hosted) setURL(home);
    }
  },
);

it("a step that changes only the access of new members says nothing of their rooms", async () => {
  company = {
    ...LIVE,
    access: {
      ...LIVE.access,
      autoMembers: true,
      newMembers: { rooms: [], pack: { areas: {}, agentCeiling: "chat" } },
    },
  };
  const m = await show(access({ newMembers: { pack: null } }));
  await m.loaded();
  expect(m.marks(NOTE)).toEqual([]);
  m.view.unmount();
});

const TOGGLE = "[data-ask-cut-toggle]";
it("a value that the cut hides opens with its button, and stays open when the values are read again", async () => {
  const proto = window.HTMLElement.prototype;
  const old = (["scrollWidth", "clientWidth"] as const).map(
    (name) => [name, Object.getOwnPropertyDescriptor(proto, name)] as const,
  );
  // As in a browser: only a cut text is wider than its place.
  let long: string | null = CARE;
  const width = (inner: boolean) =>
    function (this: HTMLElement) {
      return inner &&
        long !== null &&
        this.hasAttribute("data-ask-cut") &&
        this.textContent!.includes(long)
        ? 900
        : 300;
    };
  Object.defineProperty(proto, "scrollWidth", {
    configurable: true,
    get: width(true),
  });
  Object.defineProperty(proto, "clientWidth", {
    configurable: true,
    get: width(false),
  });
  try {
    company = {
      ...LIVE,
      access: {
        ...LIVE.access,
        allowedGroups: ["staff", CARE],
        ownersGroup: "chiefs",
      },
    };
    const m = await show(
      access({ allowedGroups: ["staff", CARE, "ops"], ownersGroup: "leads" }),
    );
    await m.loaded();
    const toggle = () =>
      line(m, "allowedGroups now")!.querySelector<HTMLElement>(TOGGLE);
    // Only the value that does not fit has one.
    expect(
      [...m.q("[data-ask-action]")!.querySelectorAll(TOGGLE)].map((b) =>
        nameOfLine(b.closest(LINE)!),
      ),
    ).toEqual(["allowedGroups now"]);
    const open = () => toggle()?.getAttribute("aria-expanded");
    expect(open()).toBe("false");
    expect(toggle()!.getAttribute("aria-label")).not.toBe(null);
    await act(async () => void fireEvent.click(toggle()!));
    expect(open()).toBe("true");
    // The open text has its whole width, so nothing is cut now.
    long = null;
    answer = async () => {
      throw new ApiError(409, "changed", "These settings changed.");
    };
    held = [];
    await m.click(APPLY);
    await waitFor(() => expect(held!.length).toBeGreaterThan(0));
    expect(open()).toBe("true");
    company = { ...company, access: { ...company.access, version: "v2" } };
    await letGo();
    await m.loaded();
    expect(open()).toBe("true");
    long = CARE;
    await act(async () => void fireEvent.click(toggle()!));
    expect(open()).toBe("false");
    m.view.unmount();
  } finally {
    for (const [name, was] of old)
      if (was) Object.defineProperty(proto, name, was);
      else Reflect.deleteProperty(proto, name);
  }
});

// The words of a switch are known before the read, so they give the place its
// width in every language. The kinds of cards name the two values each their way.
it.each([
  [true, { kind: "email-sign-in", enabled: true }],
  [false, { kind: "email-sign-in", enabled: false }],
  [true, { kind: "office-settings", set: { limitResume: true } }],
  [false, { kind: "office-settings", set: { limitResume: false } }],
])("the place of a switch has its words, to %p: %j", async (to, step) => {
  const m = await showHeld(step);
  const word = (on: boolean) => en[on ? "asks.action.on" : "asks.action.off"];
  const place = m.q("[data-ask-action-loading]")!;
  expect(place.textContent).toBe(`${word(!to)}→${word(to)}`);
  expect(place.getAttribute("aria-hidden")).toBe("true");
  m.view.unmount();
});
