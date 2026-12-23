// An unknown-email card (task 3be8a01f part 4), through the real App and
// store: the card reads its address from GET /api/unknown-email-cards/:askId
// (no ask wire carries it), shows it as plain text, and Create member opens
// Settings on the New member form with only that email filled in.
// Task 1251e31d (Nil at sign-off: "Put Create member and Dismiss in one
// row"): Create member sits in the card's answer row, before Dismiss; the
// card is a normal ask, with no page on its wire.
// Task d65799fb (Nil: "this is all existing user. i want to add it to
// existing user not create"): the row also has Add to member, a picker of the
// office's members. A pick writes nothing: it opens Settings on that member
// with the address in their sign-in email field, unsaved (their Sign-in part;
// the owner's own is You > Sign-in). The owner's Save writes it
// through the member-email route.
// Markers: [data-ask], [data-unknown-email-address],
// select[data-unknown-email-add], button[data-unknown-email-create],
// button[data-ask-dismiss], input[data-new-member-email], [data-loading-dots].

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent } = await import("@testing-library/react");
const {
  ask,
  boot,
  go,
  inboxButton,
  setAsks,
  setExtraApi,
  setRole,
  setUpInboxTests,
} = await import("./test-support/inbox-fixture.tsx");
const { ApiError } = await import("./api.ts");
const { shimEmit } = await import("./ws.ts");
const { selfUserRecord } = await import("./test-support/language-fixture.tsx");
type View = import("./test-support/inbox-fixture.tsx").View;
type AskMemberWire = import("../shared/types.ts").AskMemberWire;

setUpInboxTests();

const ADDRESS = "zq7stranger@unlisted.example";

const officeAsk = (id: string, t: number): AskMemberWire => ({
  ...ask(id, ""),
  prompt: "WhatsApp stopped\n\nThe bridge exited.",
  createdAt: t,
  updatedAt: t,
  members: ["member"],
  priority: "P2",
  office: { feature: "whatsapp", name: "WhatsApp" },
  page: { state: "ringing" },
});

// The wire of a card that rings nobody: no page.
const unknownCard = (id: string, t: number): AskMemberWire => {
  const { page: _page, ...rest } = officeAsk(id, t);
  return {
    ...rest,
    prompt: "Someone asked to sign in with an email no member has.",
    office: { feature: "unknown-email", name: "Email sign-in" },
    unknownEmailCard: true,
  };
};

const card = (view: View, id: string) =>
  view.container.querySelector<HTMLElement>(`[data-ask="${id}"]`);

const dismissButton = (view: View, id: string) =>
  card(view, id)?.querySelector<HTMLButtonElement>(
    "button[data-ask-dismiss]",
  ) ?? null;

// The markers of the controls in the row that holds Dismiss, in order.
function dismissRow(view: View, id: string): string[] {
  const row = dismissButton(view, id)?.parentElement;
  if (!row) throw new Error(`no Dismiss row on ${id}`);
  return Array.from(row.querySelectorAll("button, select")).map((b) =>
    b.hasAttribute("data-unknown-email-add")
      ? "add"
      : b.hasAttribute("data-unknown-email-create")
        ? "create"
        : b.hasAttribute("data-ask-dismiss")
          ? "dismiss"
          : (b.textContent ?? "?"),
  );
}

const picker = (view: View, id: string) =>
  card(view, id)?.querySelector<HTMLSelectElement>(
    "select[data-unknown-email-add]",
  ) ?? null;

// Serves the card's address read; records every read.
function serveAddress(answer: (id: string) => Promise<unknown>) {
  const reads: string[] = [];
  setExtraApi((method, path) => {
    const m = /^\/api\/unknown-email-cards\/([^/]+)$/.exec(path);
    if (!m || method !== "GET") return undefined;
    reads.push(m[1]);
    return answer(m[1]);
  });
  return reads;
}

async function openInbox() {
  setRole("owner");
  const view = await boot();
  await act(async () => fireEvent.click(inboxButton(view)!));
  await act(async () => {});
  return view;
}

it("shows the card's address as plain text with Add to member and Create member; another office page has none of them", async () => {
  setAsks([unknownCard("q1", 3_000), officeAsk("q2", 2_000)]);
  const reads = serveAddress(async () => ({ address: ADDRESS }));
  const view = await openInbox();
  expect(reads).toEqual(["q1"]);
  const box = card(view, "q1")?.querySelector<HTMLElement>(
    "[data-unknown-email-address]",
  );
  expect(box?.textContent).toContain(ADDRESS);
  // Never a link.
  expect(card(view, "q1")?.querySelector("a[href*='zq7stranger']")).toBeNull();
  expect(box?.closest("a")).toBeNull();
  expect(
    card(view, "q1")?.querySelector("button[data-unknown-email-create]"),
  ).not.toBeNull();
  expect(
    card(view, "q2")?.querySelector("[data-unknown-email-address]"),
  ).toBeNull();
  expect(
    card(view, "q2")?.querySelector("button[data-unknown-email-create]"),
  ).toBeNull();
  expect(picker(view, "q1")).not.toBeNull();
  expect(picker(view, "q2")).toBeNull();
});

it("Add to member, Create member and Dismiss are one row, in that order; the address line is above it; another office page keeps Dismiss alone", async () => {
  setAsks([unknownCard("q1", 3_000), officeAsk("q2", 2_000)]);
  serveAddress(async () => ({ address: ADDRESS }));
  const view = await openInbox();
  expect(card(view, "q1")?.textContent).toContain(ADDRESS);
  expect(dismissRow(view, "q1")).toEqual(["add", "create", "dismiss"]);
  // The row is not the address line's box.
  const line = card(view, "q1")?.querySelector("[data-unknown-email-address]");
  expect(line).not.toBeNull();
  expect(line?.contains(dismissButton(view, "q1"))).toBe(false);
  expect(dismissButton(view, "q1")?.parentElement?.contains(line ?? null)).toBe(
    false,
  );
  // Each card has one Create member and one picker.
  expect(
    card(view, "q1")?.querySelectorAll("button[data-unknown-email-create]")
      .length,
  ).toBe(1);
  expect(
    card(view, "q1")?.querySelectorAll("select[data-unknown-email-add]").length,
  ).toBe(1);
  expect(dismissRow(view, "q2")).toEqual(["dismiss"]);
});

it("while the address is read, the line with the loading dots in the address's place, a disabled picker and a disabled Create member are already in place", async () => {
  setAsks([unknownCard("q1", 3_000)]);
  let answer!: (v: unknown) => void;
  const reads = serveAddress(() => new Promise((r) => (answer = r)));
  const view = await openInbox();
  expect(reads).toEqual(["q1"]);
  const button = () =>
    card(view, "q1")?.querySelector<HTMLButtonElement>(
      "button[data-unknown-email-create]",
    ) ?? null;
  expect(
    card(view, "q1")?.querySelector("[data-unknown-email-address]"),
  ).not.toBeNull();
  expect(button()?.disabled).toBe(true);
  expect(picker(view, "q1")?.disabled).toBe(true);
  // Already in the Dismiss row, so the row does not change when it loads.
  expect(dismissRow(view, "q1")).toEqual(["add", "create", "dismiss"]);
  expect(card(view, "q1")?.textContent).not.toContain("zq7stranger");
  // Task 19cfa942: the address's place on the line shows the loading dots,
  // and the line says it is busy.
  const line = () =>
    card(view, "q1")?.querySelector<HTMLElement>(
      "[data-unknown-email-address]",
    ) ?? null;
  expect(line()?.querySelectorAll("[data-loading-dots]").length).toBe(1);
  expect(line()?.getAttribute("aria-busy")).toBe("true");
  await act(async () => answer({ address: ADDRESS }));
  expect(line()?.textContent).toContain(ADDRESS);
  expect(line()?.querySelectorAll("[data-loading-dots]").length).toBe(0);
  expect(line()?.getAttribute("aria-busy")).not.toBe("true");
  expect(button()?.disabled).toBe(false);
  expect(picker(view, "q1")?.disabled).toBe(false);
  expect(dismissRow(view, "q1")).toEqual(["add", "create", "dismiss"]);
});

it("with the address refused (the card closed), it shows no address, no picker and no Create member, and keeps Dismiss", async () => {
  setAsks([unknownCard("q1", 3_000)]);
  const reads = serveAddress(async () => {
    throw new ApiError(404, "not_found", "Not found.");
  });
  const view = await openInbox();
  expect(card(view, "q1")).not.toBeNull();
  // The card asked (the case is live).
  expect(reads).toEqual(["q1"]);
  expect(card(view, "q1")?.textContent).not.toContain("zq7stranger");
  expect(
    card(view, "q1")?.querySelector("button[data-unknown-email-create]"),
  ).toBeNull();
  expect(
    card(view, "q1")?.querySelector("[data-unknown-email-address]"),
  ).toBeNull();
  expect(picker(view, "q1")).toBeNull();
  expect(dismissRow(view, "q1")).toEqual(["dismiss"]);
  expect(dismissButton(view, "q1")?.disabled).toBe(false);
});

it("Create member opens the New member form with only the email filled in", async () => {
  setAsks([unknownCard("q1", 3_000)]);
  serveAddress(async () => ({ address: ADDRESS }));
  const view = await openInbox();
  const create = card(view, "q1")?.querySelector<HTMLButtonElement>(
    "button[data-unknown-email-create]",
  );
  expect(create).not.toBeNull();
  await act(async () => fireEvent.click(create!));
  await act(async () => {});
  const field = view.container.querySelector<HTMLInputElement>(
    "input[data-new-member-email]",
  );
  expect(field?.value).toBe(ADDRESS);
  // The name is not taken from the card.
  const content = view.getByTestId("settings-content");
  expect(content.querySelector<HTMLInputElement>("input")?.value).toBe("");
});

// --- Add to member (task d65799fb) ---

// The owner's office: the owner is "member" (u1, from the fixture's session),
// with two other members whose full records reach the owner. Emitted out of
// name order: the picker sorts them as the Settings member list does.
async function emitMembers() {
  const full = (id: string, name: string, role: "owner" | "member") => ({
    ...selfUserRecord(null),
    id,
    name,
    role,
  });
  await act(async () => {
    shimEmit({
      type: "users_admin_list",
      users: [
        full("u3", "Zed", "member"),
        full("u1", "member", "owner"),
        full("u2", "Ann", "member"),
      ],
    } as never);
  });
}

// Serves the card's address and the member-email routes; records the email
// writes. Ann has no address; the owner has a confirmed one.
function serveCardAndEmails() {
  const stored = new Map<string, { email: string | null; confirmed: boolean }>([
    ["Ann", { email: null, confirmed: false }],
    ["Zed", { email: "zed@example.com", confirmed: true }],
    ["member", { email: "own@example.com", confirmed: true }],
  ]);
  const writes: { method: string; path: string; body: unknown }[] = [];
  setExtraApi((method, path, body) => {
    if (method === "GET" && /^\/api\/unknown-email-cards\/[^/]+$/.test(path))
      return Promise.resolve({ address: ADDRESS });
    const m = /^\/api\/users\/([^/]+)\/email$/.exec(path);
    if (!m) return undefined;
    const name = decodeURIComponent(m[1]!);
    if (method === "GET") return Promise.resolve({ ...stored.get(name)! });
    writes.push({ method, path, body });
    const email = (body as { email: string }).email;
    stored.set(name, { email, confirmed: false });
    return Promise.resolve({ email, confirmed: false, mailed: "confirm" });
  });
  return writes;
}

async function settle() {
  for (let i = 0; i < 3; i++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

// Picks the member named `name` in the card's picker, as a member does.
async function pick(view: View, id: string, name: string) {
  const select = picker(view, id);
  expect(select).not.toBeNull();
  const option = Array.from(select!.options).find((o) => o.text === name);
  expect(option).toBeDefined();
  await act(async () => {
    fireEvent.change(select!, { target: { value: option!.value } });
  });
  await settle();
}

const partBody = (view: View, part: string) =>
  view.baseElement.querySelector<HTMLElement>(
    `[data-settings-part-body="${part}"]`,
  );
const emailField = (view: View, part: string) =>
  partBody(view, part)?.querySelector<HTMLInputElement>(
    '[data-member-email] input[type="email"]',
  ) ?? null;
const currentPart = (view: View) =>
  Array.from(
    view.baseElement.querySelectorAll(
      'button[data-settings-part][aria-current="true"]',
    ),
  ).map((el) => el.getAttribute("data-settings-part"));
const dirtyParts = (view: View) =>
  Array.from(
    view.baseElement.querySelectorAll(
      "button[data-settings-part][data-settings-part-dirty]",
    ),
  ).map((el) => el.getAttribute("data-settings-part"));
const saveButton = (view: View) =>
  view.baseElement.querySelector<HTMLButtonElement>("[data-settings-save]");

// Settings' back row, then the member's row in the list, then their Sign-in
// part.
async function openFromList(view: View, name: string) {
  const back = view.baseElement.querySelector<HTMLButtonElement>(
    "button[data-settings-back]",
  );
  expect(back).not.toBeNull();
  await act(async () => fireEvent.click(back!));
  await settle();
  const group = view.baseElement.querySelector<HTMLButtonElement>(
    '[data-sidebar-group-toggle="members"]',
  );
  if (group?.getAttribute("aria-expanded") === "false") {
    await act(async () => fireEvent.click(group));
    await settle();
  }
  // A member row of the Settings list starts with the member's name (the
  // role follows it).
  const row = Array.from(view.baseElement.querySelectorAll("button")).find(
    (b) =>
      b.closest("nav[data-chat-sidebar]") === null &&
      !b.hasAttribute("data-settings-part") &&
      (b.textContent ?? "").startsWith(name),
  );
  expect(row).toBeDefined();
  await act(async () => fireEvent.click(row!));
  await settle();
  const signIn = view.baseElement.querySelector<HTMLButtonElement>(
    'button[data-settings-part="signIn"]',
  );
  expect(signIn).not.toBeNull();
  await act(async () => fireEvent.click(signIn!));
  await settle();
  expect(currentPart(view)).toEqual(["signIn"]);
}

async function openCard() {
  setAsks([unknownCard("q1", 3_000)]);
  const writes = serveCardAndEmails();
  const view = await openInbox();
  await emitMembers();
  await settle();
  return { view, writes };
}

it("the picker lists every member by name, the owner too, after a placeholder that cannot be picked; it starts on the placeholder", async () => {
  const { view } = await openCard();
  const select = picker(view, "q1");
  expect(select).not.toBeNull();
  const options = Array.from(select!.options);
  expect(options).toHaveLength(4);
  expect(options[0]!.disabled).toBe(true);
  expect(options[0]!.value).toBe("");
  expect(options.slice(1).map((o) => o.text)).toEqual(["Ann", "member", "Zed"]);
  expect(options.slice(1).every((o) => !o.disabled)).toBe(true);
  expect(select!.value).toBe("");
  // The picker has a name for assistive tech.
  expect(select!.getAttribute("aria-label")?.trim()).toBeTruthy();
});

it("picking another member writes nothing and opens their Sign-in part with the address in the field, unsaved; Save writes it", async () => {
  const { view, writes } = await openCard();
  await pick(view, "q1", "Ann");
  expect(writes).toEqual([]);
  expect(currentPart(view)).toEqual(["signIn"]);
  expect(emailField(view, "signIn")?.value).toBe(ADDRESS);
  expect(dirtyParts(view)).toEqual(["signIn"]);
  expect(saveButton(view)?.disabled).toBe(false);
  await act(async () => fireEvent.click(saveButton(view)!));
  await settle();
  expect(writes.map((w) => `${w.method} ${w.path}`)).toEqual([
    "PUT /api/users/Ann/email",
  ]);
  expect(writes[0]!.body).toEqual({ email: ADDRESS });
  expect(dirtyParts(view)).toEqual([]);
});

it("picking the owner themself opens You > Sign-in with the address in their own email field, unsaved", async () => {
  const { view, writes } = await openCard();
  await pick(view, "q1", "member");
  expect(writes).toEqual([]);
  expect(currentPart(view)).toEqual(["signIn"]);
  // Your own row of the list, not a drilled member.
  expect(
    view.baseElement
      .querySelector('button[data-sidebar-row="self:signIn"]')
      ?.getAttribute("aria-current"),
  ).toBe("true");
  expect(emailField(view, "signIn")?.value).toBe(ADDRESS);
  expect(dirtyParts(view)).toEqual(["signIn"]);
});

it("after Cancel the address stays out of the field across part switches and a fresh mount of the panel; a second pick of the same member puts it back", async () => {
  const { view, writes } = await openCard();
  await pick(view, "q1", "Zed");
  expect(emailField(view, "signIn")?.value).toBe(ADDRESS);
  // The footer's Cancel is the button before Save.
  const cancel = saveButton(view)?.previousElementSibling as HTMLElement | null;
  expect(cancel).not.toBeNull();
  await act(async () => fireEvent.click(cancel!));
  await settle();
  expect(emailField(view, "signIn")?.value).toBe("zed@example.com");
  for (const part of ["general", "signIn"]) {
    const row = view.baseElement.querySelector<HTMLButtonElement>(
      `button[data-settings-part="${part}"]`,
    );
    expect(row).not.toBeNull();
    await act(async () => fireEvent.click(row!));
    await settle();
    expect(currentPart(view)).toEqual([part]);
  }
  expect(emailField(view, "signIn")?.value).toBe("zed@example.com");
  expect(dirtyParts(view)).toEqual([]);
  // Out to the member list and into Zed again: the panel mounts afresh and
  // still reads only the saved address.
  await openFromList(view, "Ann");
  expect(emailField(view, "signIn")?.value ?? "").toBe("");
  await openFromList(view, "Zed");
  expect(emailField(view, "signIn")?.value).toBe("zed@example.com");
  expect(dirtyParts(view)).toEqual([]);
  // Back to the Inbox: the picker is on its placeholder again, and the same
  // member picked again gets the address again.
  await go("back");
  await settle();
  expect(card(view, "q1")).not.toBeNull();
  expect(picker(view, "q1")?.value).toBe("");
  await pick(view, "q1", "Zed");
  expect(currentPart(view)).toEqual(["signIn"]);
  expect(emailField(view, "signIn")?.value).toBe(ADDRESS);
  expect(writes).toEqual([]);
});
