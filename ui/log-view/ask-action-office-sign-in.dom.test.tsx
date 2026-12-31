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
  expect(m.marks("data-ask-group-out")).toEqual(["leads"]);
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

// The agent cannot read the lists, so the owner must see what goes, not only
// what the list is after.
it("a company-access card names each group and room that comes and goes", async () => {
  const m = await show(
    access({
      allowedGroups: ["leads", "sales"],
      newMembers: { rooms: ["r2"] },
    }),
  );
  await m.loaded();
  expect({
    groupsIn: m.marks("data-ask-group-in"),
    groupsOut: m.marks("data-ask-group-out"),
    roomsIn: m.marks("data-ask-room-in"),
    roomsOut: m.marks("data-ask-room-out"),
  }).toEqual({
    groupsIn: ["sales"],
    groupsOut: ["staff"],
    roomsIn: ["r2"],
    roomsOut: ["r1"],
  });
  // The rooms by their names.
  expect(m.q("[data-ask-room-out]")!.textContent).toContain("Studio");
  expect(m.row("autoMembers") === null).toBe(true);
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
