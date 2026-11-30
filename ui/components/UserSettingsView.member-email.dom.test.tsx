// A member's sign-in email as a field of the member form (task 2f39f146;
// Nil at sign-off: "Two Save buttons on one page: let the dialog Save also
// save the email"). Settings > Members > <member> > Sign-in: the email has no
// Save of its own; the form's one Save writes it (PUT, or DELETE for an
// emptied field) against the member's name before a rename, the Sign-in part
// shows the unsaved-edits dot, and Cancel puts the saved address back. A
// refused address keeps the typed text and opens Sign-in; a mail failure
// after the server stored the address leaves the form clean. "Send
// confirmation again" acts at once, and only on the saved address; it always
// shows, enabled only when it applies, after the state and outcome lines
// (task 7af446e2), so nothing under it moves. The rest of the drill-in is in
// UserSettingsView.drill-in.dom.test.tsx.

import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { ApiError, setApiShim } = await import("../api.ts");
const { normalizeEmail } = await import("../../shared/member-email.ts");
const { selfUserRecord } = await import("../test-support/language-fixture.tsx");
const {
  STEPHEN,
  apiCalls,
  body,
  click,
  current,
  dirty,
  inputWith,
  mount,
  openPart,
  page,
  resetDrillIn,
  save,
  saveButton,
  setRoute,
  settle,
  type,
  writes,
} = await import("../test-support/drill-in-fixture.tsx");
type View = Awaited<ReturnType<typeof mount>>;

interface Stored {
  email: string | null;
  confirmed: boolean;
}

// The server's email per member name, as the memberEmail.* routes keep it.
let store: Map<string, Stored>;
// The mail send fails after the address is stored (502 mail_failed).
let mailDown: boolean;
// The member names whose GET waits until the test answers it.
let holdGet: Set<string>;
let heldGets: { name: string; answer: (v: Stored) => void }[];

const INVALID = "fixture: invalid";
const MAIL_DOWN = "fixture: mail down";

function fakeEmailRoutes(pending: (name: string) => boolean) {
  setRoute((method, path, reqBody) => {
    const m = /^\/api\/users\/([^/]+)\/email$/.exec(path);
    if (!m) return undefined;
    const name = decodeURIComponent(m[1]!);
    const now = store.get(name) ?? { email: null, confirmed: false };
    if (method === "GET") {
      if (holdGet.has(name))
        return new Promise<Stored>((answer) => heldGets.push({ name, answer }));
      return { ...now };
    }
    if (method === "DELETE") {
      store.set(name, { email: null, confirmed: false });
      return null;
    }
    const raw = (reqBody as { email?: unknown } | undefined)?.email;
    const email = typeof raw === "string" ? normalizeEmail(raw) : null;
    if (!email) throw new ApiError(422, "invalid_email", INVALID);
    if (now.email === email && now.confirmed) return { ...now, mailed: "none" };
    store.set(name, { email, confirmed: false });
    if (pending(name)) return { email, confirmed: false, mailed: "none" };
    if (mailDown) throw new ApiError(502, "mail_failed", MAIL_DOWN);
    return { email, confirmed: false, mailed: "confirm" };
  });
}

beforeEach(() => {
  resetDrillIn();
  store = new Map([["Stephen", { email: "old@example.com", confirmed: true }]]);
  mailDown = false;
  holdGet = new Set();
  heldGets = [];
  fakeEmailRoutes(() => false);
});
afterAll(() => setApiShim(null));

const section = (view: View) =>
  body(view, "signIn")?.querySelector<HTMLElement>("[data-member-email]") ??
  null;
const emailField = (view: View) =>
  section(view)?.querySelector<HTMLInputElement>('input[type="email"]') ?? null;
const resend = (view: View) =>
  section(view)?.querySelector<HTMLButtonElement>(
    "[data-member-email-resend]",
  ) ?? null;
/** "Send confirmation again" shows and can be clicked. */
const resendLive = (view: View) => resend(view)?.disabled === false;
const stateLine = (view: View) =>
  section(view)?.querySelector<HTMLElement>("[data-member-email-state]") ??
  null;
const outcomeLine = (view: View) =>
  section(view)?.querySelector<HTMLElement>('[role="status"]') ?? null;
/** The text of the Data values (emails shown as values) inside `el`. */
const dataValues = (el: Element | null) =>
  [...(el?.querySelectorAll("[data-integrations-data]") ?? [])].map(
    (d) => d.textContent,
  );
/** `a` comes before `b` in document order. */
const precedes = (a: Element | null, b: Element | null) =>
  a !== null && b !== null && (a.compareDocumentPosition(b) & 4) !== 0;
/** The section's buttons other than "Send confirmation again". */
const ownButtons = (view: View) =>
  [...(section(view)?.querySelectorAll("button") ?? [])].filter(
    (b) => !b.hasAttribute("data-member-email-resend"),
  ).length;
/** The footer's Cancel: the button before Save. */
const cancelButton = (view: View) =>
  saveButton(view)?.previousElementSibling ?? null;
/** How many times `text` shows on the page. */
const shown = (view: View, text: string) =>
  (view.baseElement.textContent ?? "").split(text).length - 1;
const writeLines = () => writes().map((c) => `${c.method} ${c.path}`);
const emailGets = (name: string) =>
  apiCalls().filter(
    (c) => c.method === "GET" && c.path === `/api/users/${name}/email`,
  ).length;

async function openSignIn(view: View) {
  await openPart(view, "signIn");
  expect(emailField(view)?.value).toBe("old@example.com");
}

describe("the member's email in the member form", () => {
  it("has no button of its own, dots only Sign-in, and the footer Save from another part PUTs it against the member's name", async () => {
    const view = await mount({ initialUserId: STEPHEN.id });
    await openSignIn(view);
    expect(ownButtons(view)).toBe(0);
    await type(emailField(view), "new@example.com");
    expect(dirty(view)).toEqual(["signIn"]);
    await openPart(view, "general");
    await save(view);
    expect(writes().map((c) => [c.method, c.path, c.body])).toEqual([
      ["PUT", "/api/users/Stephen/email", { email: "new@example.com" }],
    ]);
    expect(dirty(view)).toEqual([]);
    await openPart(view, "signIn");
    expect({
      field: emailField(view)?.value,
      // The new address is not confirmed yet.
      resend: resendLive(view),
      buttons: ownButtons(view),
    }).toEqual({ field: "new@example.com", resend: true, buttons: 0 });
    view.unmount();
  });

  it("an emptied field and Save removes the address", async () => {
    const view = await mount({ initialUserId: STEPHEN.id });
    await openSignIn(view);
    await type(emailField(view), "");
    expect(dirty(view)).toEqual(["signIn"]);
    await save(view);
    expect(writeLines()).toEqual(["DELETE /api/users/Stephen/email"]);
    expect({ dirty: dirty(view), field: emailField(view)?.value }).toEqual({
      dirty: [],
      field: "",
    });
    view.unmount();
  });

  it("a refused address stops the save before the record, keeps the typed text and the dot, opens Sign-in and shows the message once", async () => {
    const view = await mount({ initialUserId: STEPHEN.id });
    await openSignIn(view);
    await type(emailField(view), "not an email");
    await openPart(view, "general");
    await type(inputWith(body(view, "general"), "Stephen"), "Steve");
    await save(view);
    expect({
      writes: writeLines(),
      current: current(view),
      dirty: dirty(view),
      field: emailField(view)?.value,
      message: shown(view, INVALID),
    }).toEqual({
      writes: ["PUT /api/users/Stephen/email"],
      current: ["signIn"],
      dirty: ["general", "signIn"],
      field: "not an email",
      message: 1,
    });
    view.unmount();
  });

  it("a mail failure after the server stored the address: the form reads clean, the resend shows, and the message shows once", async () => {
    mailDown = true;
    const view = await mount({ initialUserId: STEPHEN.id });
    await openSignIn(view);
    expect(resendLive(view)).toBe(false);
    const getsBefore = emailGets("Stephen");
    await type(emailField(view), "new@example.com");
    await save(view);
    expect({
      // The failure reads the stored state again.
      reread: emailGets("Stephen") > getsBefore,
      current: current(view),
      dirty: dirty(view),
      field: emailField(view)?.value,
      resend: resendLive(view),
      message: shown(view, MAIL_DOWN),
    }).toEqual({
      reread: true,
      current: ["signIn"],
      dirty: [],
      field: "new@example.com",
      resend: true,
      message: 1,
    });
    view.unmount();
  });

  it("the resend is off while the field holds an edit; Cancel puts the saved address back; the resend PUTs the saved address at once", async () => {
    store.set("Stephen", { email: "old@example.com", confirmed: false });
    const view = await mount({ initialUserId: STEPHEN.id });
    await openSignIn(view);
    expect(resendLive(view)).toBe(true);
    await type(emailField(view), "other@example.com");
    expect(resendLive(view)).toBe(false);
    await click(cancelButton(view));
    expect({
      field: emailField(view)?.value,
      dirty: dirty(view),
      resend: resendLive(view),
    }).toEqual({ field: "old@example.com", dirty: [], resend: true });
    expect(writes()).toHaveLength(0);
    await click(resend(view));
    await settle();
    expect(writes().map((c) => [c.method, c.path, c.body])).toEqual([
      ["PUT", "/api/users/Stephen/email", { email: "old@example.com" }],
    ]);
    expect({
      field: emailField(view)?.value,
      dirty: dirty(view),
    }).toEqual({ field: "old@example.com", dirty: [] });
    view.unmount();
  });

  it("names the typed address under the field only when Save will mail it to a valid address", async () => {
    const view = await mount({ initialUserId: STEPHEN.id });
    await openSignIn(view);
    const textHas = (s: string) => section(view)?.textContent?.includes(s);
    await type(emailField(view), "new@example.com");
    expect(textHas("new@example.com")).toBe(true);
    await type(emailField(view), "nope");
    expect({ dirty: dirty(view), named: textHas("nope") }).toEqual({
      dirty: ["signIn"],
      named: false,
    });
    view.unmount();

    // A member who never signed in gets no mail.
    fakeEmailRoutes(() => true);
    const pending = { ...STEPHEN, pendingSignIn: true as const };
    const second = await mount(
      { initialUserId: STEPHEN.id },
      {
        users: new Map([
          ["tester", selfUserRecord(null)],
          ["stephen", pending],
        ]),
      },
    );
    await openSignIn(second);
    await type(emailField(second), "new@example.com");
    expect({
      dirty: dirty(second),
      named: section(second)?.textContent?.includes("new@example.com"),
    }).toEqual({ dirty: ["signIn"], named: false });
    second.unmount();
  });

  it("a rename and a new address in one Save: the email goes to the original name, before the record PATCH", async () => {
    const view = await mount({ initialUserId: STEPHEN.id });
    await type(inputWith(body(view, "general"), "Stephen"), "Steve");
    await openSignIn(view);
    await type(emailField(view), "new@example.com");
    await save(view);
    const lines = writeLines();
    expect(lines.slice().sort()).toEqual([
      "PATCH /api/users/Stephen",
      "PUT /api/users/Stephen/email",
    ]);
    expect(lines.indexOf("PUT /api/users/Stephen/email")).toBeLessThan(
      lines.indexOf("PATCH /api/users/Stephen"),
    );
    view.unmount();
  });

  it("after a rename the field holds the new name's address, and a late answer for the old name does not overwrite it", async () => {
    store.set("Steve", { email: "steve@example.com", confirmed: true });
    holdGet.add("Stephen");
    const view = await mount({ initialUserId: STEPHEN.id });
    // The owner renames the member; the name field then matches the record
    // the broadcast brings.
    await type(inputWith(body(view, "general"), "Stephen"), "Steve");
    await openPart(view, "signIn");
    expect(heldGets.map((g) => g.name)).toContain("Stephen");
    // The rename's broadcast: the same member (id), a new name.
    const renamed = { ...STEPHEN, name: "Steve" };
    view.rerender(
      page(
        { initialUserId: STEPHEN.id },
        {
          users: new Map([
            ["tester", selfUserRecord(null)],
            ["steve", renamed],
          ]),
        },
      ),
    );
    await settle();
    expect(emailGets("Steve")).toBeGreaterThan(0);
    for (const g of heldGets)
      g.answer({ email: "stale@example.com", confirmed: true });
    await settle();
    expect({
      current: current(view),
      field: emailField(view)?.value,
      dirty: dirty(view),
    }).toEqual({
      current: ["signIn"],
      field: "steve@example.com",
      dirty: [],
    });
    view.unmount();
  });

  it("an address that differs from the saved one only in case and spaces is no edit, and a Save shows the saved form", async () => {
    const view = await mount({ initialUserId: STEPHEN.id });
    await openSignIn(view);
    await type(emailField(view), "  OLD@Example.com ");
    expect(dirty(view)).toEqual([]);
    await openPart(view, "general");
    await type(inputWith(body(view, "general"), "Stephen"), "Steve");
    await save(view);
    expect(writeLines()).toEqual(["PATCH /api/users/Stephen"]);
    await openPart(view, "signIn");
    expect(emailField(view)?.value).toBe("old@example.com");
    view.unmount();
  });
});

describe("the order and look of the Sign-in email block (task 7af446e2)", () => {
  it("after a save that mails: the state, then the outcome naming the address as a value, then the resend", async () => {
    const view = await mount({ initialUserId: STEPHEN.id });
    await openSignIn(view);
    await type(emailField(view), "new@example.com");
    await save(view);
    await openPart(view, "signIn");
    expect({
      inputFirst: precedes(emailField(view), stateLine(view)),
      stateThenOutcome: precedes(stateLine(view), outcomeLine(view)),
      outcomeThenResend: precedes(outcomeLine(view), resend(view)),
      sentTo: dataValues(outcomeLine(view)),
      resend: resendLive(view),
    }).toEqual({
      inputFirst: true,
      stateThenOutcome: true,
      outcomeThenResend: true,
      sentTo: ["new@example.com"],
      resend: true,
    });
    view.unmount();
  });

  it("the state stands out from the hint: not confirmed and confirmed each have a colour of their own, no address keeps the hint colour, and the sent outcome is larger and not hint-coloured", async () => {
    store.set("Stephen", { email: "old@example.com", confirmed: false });
    const view = await mount({ initialUserId: STEPHEN.id });
    await openSignIn(view);
    const unconfirmed = stateLine(view)?.style.color;
    // The same line, while the field holds an edit, is the willSend hint,
    // with the typed address as a value.
    await type(emailField(view), "new@example.com");
    const hint = stateLine(view)?.style.color;
    const hintSize = parseFloat(stateLine(view)?.style.fontSize ?? "");
    const willSendValue = dataValues(stateLine(view));
    await click(cancelButton(view));
    await click(resend(view));
    const outcome = outcomeLine(view)?.style.color;
    const outcomeSize = parseFloat(outcomeLine(view)?.style.fontSize ?? "");
    const sentTo = dataValues(outcomeLine(view));
    view.unmount();

    store.set("Stephen", { email: "old@example.com", confirmed: true });
    const second = await mount({ initialUserId: STEPHEN.id });
    await openSignIn(second);
    const confirmed = stateLine(second)?.style.color;
    second.unmount();

    // No address: nothing to stand out, the line keeps the hint's look.
    store.set("Stephen", { email: null, confirmed: false });
    const third = await mount({ initialUserId: STEPHEN.id });
    await openPart(third, "signIn");
    const none = stateLine(third)?.style.color;
    third.unmount();

    expect({
      willSendValue,
      sentTo,
      distinctColours: new Set([unconfirmed, confirmed, hint]).size,
      outcomeIsHint: outcome === hint,
      outcomeLarger: outcomeSize > hintSize,
      noneIsHint: none === hint,
    }).toEqual({
      willSendValue: ["new@example.com"],
      sentTo: ["old@example.com"],
      distinctColours: 3,
      outcomeIsHint: false,
      outcomeLarger: true,
      noneIsHint: true,
    });
  });

  it("the resend always shows, so nothing moves: off while the email loads and for a confirmed address, on once an unconfirmed one loads", async () => {
    holdGet.add("Stephen");
    const view = await mount({ initialUserId: STEPHEN.id });
    await openPart(view, "signIn");
    expect(heldGets.map((g) => g.name)).toContain("Stephen");
    const loading = {
      resend: resend(view) !== null,
      live: resendLive(view),
      // The outcome line holds its place before any outcome.
      outcome: outcomeLine(view) !== null,
    };
    for (const g of heldGets)
      g.answer({ email: "old@example.com", confirmed: false });
    await settle();
    const loaded = {
      resend: resend(view) !== null,
      live: resendLive(view),
      outcome: outcomeLine(view) !== null,
    };
    view.unmount();

    holdGet.clear();
    store.set("Stephen", { email: "old@example.com", confirmed: true });
    const second = await mount({ initialUserId: STEPHEN.id });
    await openSignIn(second);
    const confirmed = {
      resend: resend(second) !== null,
      live: resendLive(second),
      outcome: outcomeLine(second) !== null,
    };
    second.unmount();

    expect({ loading, loaded, confirmed }).toEqual({
      loading: { resend: true, live: false, outcome: true },
      loaded: { resend: true, live: true, outcome: true },
      confirmed: { resend: true, live: false, outcome: true },
    });
  });

  it("a member who never signed in gets no resend: a save mails nothing", async () => {
    fakeEmailRoutes(() => true);
    store.set("Stephen", { email: "old@example.com", confirmed: false });
    const pending = { ...STEPHEN, pendingSignIn: true as const };
    const view = await mount(
      { initialUserId: STEPHEN.id },
      {
        users: new Map([
          ["tester", selfUserRecord(null)],
          ["stephen", pending],
        ]),
      },
    );
    await openSignIn(view);
    expect(resend(view)).toBeNull();
    view.unmount();
  });
});
