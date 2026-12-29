import { afterAll, afterEach, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";
import type { CompanyAccountRes } from "../shared/contract-shapes.ts";
import type { InviteWire } from "../shared/types.ts";

// Task 64653ac7: on the Sign-in part of a member who never signed in, an
// owner mails the member's saved sign-in email a sign-in link with a button
// beside "Create sign-in link". The button names the address it mails; with
// no saved address (none, still loading, or an unsaved edit of the field) it
// stays in place, disabled, and names none. A sent mail leaves one line that names
// the address the server mailed, in place of the buttons; a refusal shows the
// server's reason and keeps the buttons.
setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { UserSettingsView } = await import("./components/UserSettingsView.tsx");
const { onLanguage, selfUserRecord, stateWithSelfUser } =
  await import("./test-support/language-fixture.tsx");
const { setApiShim, ApiError } = await import("./api.ts");
const { _testSetCompanySignInReady } =
  await import("../shared/company-sign-in.ts");

const ADDRESS = "pia7@unlisted.example";
// What the send route says it mailed. It differs from the saved address, so a
// line that names the field instead of the server's answer shows.
const SENT_TO = "pia7@relay.unlisted.example";
const MAIL_PATH = "/api/users/Pia/email/sign-in-link";
const MINT = "button[data-member-sign-in-link-create]";
const EMAIL = "button[data-member-sign-in-link-email]";
const SENT = "[data-member-sign-in-link-sent]";
const DAY = 24 * 60 * 60 * 1000;

const calls: { method: string; path: string; body: unknown }[] = [];
let savedEmail: string | null = ADDRESS;
// The email load's answer; a held promise keeps it loading.
let emailLoad: () => Promise<unknown> = async () => ({
  email: savedEmail,
  confirmed: false,
});
// Each test sets how the two actions answer; a held promise is pending.
let mail: () => Promise<unknown> = async () => ({ sentTo: SENT_TO });
let mint: () => Promise<unknown> = async () => ({
  url: "https://example.com/i/pia",
  invite: {},
});
let account: () => Promise<unknown> = async () => ({});

beforeEach(() => {
  calls.length = 0;
  savedEmail = ADDRESS;
  emailLoad = async () => ({ email: savedEmail, confirmed: false });
  mail = async () => ({ sentTo: SENT_TO });
  mint = async () => ({ url: "https://example.com/i/pia", invite: {} });
  setApiShim(async (method, path, body) => {
    calls.push({ method, path, body });
    if (path.startsWith("/api/memory"))
      return { text: "", version: "0", size: 0, cap: 4000 };
    if (method === "GET" && path === "/api/users/Pia/email") return emailLoad();
    if (method === "GET" && path === "/api/users/Pia/company-account")
      return account();
    if (method === "POST" && path === MAIL_PATH) return mail();
    if (method === "POST" && path === "/api/invites") return mint();
    return {};
  });
});
afterEach(() => _testSetCompanySignInReady(null));
afterAll(() => setApiShim(null));

function held() {
  let resolve!: (v: unknown) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function pia(role: "member" | "owner" = "member") {
  return {
    ...selfUserRecord(null),
    id: "u2",
    name: "Pia",
    role,
    pendingSignIn: true as const,
  };
}

function ownerLink(): InviteWire {
  return {
    tokenPrefix: "abcd1234",
    kind: "owner",
    username: "Pia",
    role: "member",
    createdBy: "u1",
    createdAt: 0,
    expiresAt: Date.now() + DAY,
  };
}

// Settings drilled into Pia's Sign-in part.
function settings(
  invitesList: InviteWire[] = [],
  role: "member" | "owner" = "member",
  companySignIn?: true,
) {
  return onLanguage(
    "en",
    createElement(UserSettingsView, {
      onSwitchUser: () => {},
      onClose: () => {},
      initialTarget: { kind: "user" as const, id: "u2", part: "signIn" },
    }),
    {
      users: new Map([
        ["tester", selfUserRecord("en")],
        ["pia", pia(role)],
      ]),
      ...(companySignIn && {
        sessionContext: {
          ...stateWithSelfUser("en").sessionContext!,
          companySignIn,
        },
      }),
      invitesList,
      invitesLoaded: true,
    },
  );
}

async function onPiaSignIn() {
  const view = render(settings());
  await act(async () => {});
  expect(
    view.container.querySelector('[data-settings-part-body="signIn"]'),
  ).not.toBeNull();
  return view;
}

type View = Awaited<ReturnType<typeof onPiaSignIn>>;
const box = (view: View) =>
  view.container.querySelector<HTMLElement>("[data-member-sign-in-link]");
const emailBtn = (view: View) =>
  view.container.querySelector<HTMLButtonElement>(EMAIL);
const mintBtn = (view: View) =>
  view.container.querySelector<HTMLButtonElement>(MINT);
const posts = (path: string) =>
  calls.filter((c) => c.method === "POST" && c.path === path);
// The value spans (Data) of an element: an address in a sentence looks
// unlike the words around it (AGENTS.md "UI rules").
const values = (el: Element | null | undefined) =>
  [...(el?.querySelectorAll("[data-integrations-data]") ?? [])].map(
    (e) => e.textContent,
  );

it("with a saved email, the Sign-in part offers to mail the link to that address, beside Create sign-in link", async () => {
  const view = await onPiaSignIn();
  const email = emailBtn(view);
  expect(email).not.toBeNull();
  expect(email!.disabled).toBe(false);
  expect(values(email)).toEqual([ADDRESS]);
  // Same row, same look as the mint button (AGENTS.md "one look per kind").
  expect(mintBtn(view)).not.toBeNull();
  // Scalars only: toBe on two DOM nodes dumps both on a failure.
  expect(mintBtn(view)!.parentElement!.contains(email)).toBe(true);
  for (const prop of ["background", "color", "border"] as const)
    expect(email!.style[prop]).toBe(mintBtn(view)!.style[prop]);
  expect(email!.style.background).not.toBe("");
  // Opening the page mails nothing.
  expect(posts(MAIL_PATH)).toEqual([]);
  view.unmount();
});

// The button holds its place in every state (AGENTS.md "UI rules": nothing
// moves while the email loads or while the owner types in the field below
// it, which on a phone stacks under the buttons): with no saved address to
// mail, it is disabled and names no address.
it("without a saved email, the email button is there but disabled, names no address, and starts nothing; Create sign-in link stays", async () => {
  savedEmail = null;
  const view = await onPiaSignIn();
  expect(emailBtn(view)?.disabled).toBe(true);
  expect(values(emailBtn(view))).toEqual([]);
  await act(async () => {
    fireEvent.click(emailBtn(view)!);
  });
  expect(posts(MAIL_PATH)).toEqual([]);
  expect(mintBtn(view)?.disabled).toBe(false);
  view.unmount();
});

it("while the email loads, the email button holds its place, disabled, naming no address", async () => {
  const pending = held();
  emailLoad = () => pending.promise;
  const view = await onPiaSignIn();
  expect(emailBtn(view)?.disabled).toBe(true);
  expect(values(emailBtn(view))).toEqual([]);
  await act(async () => {
    pending.resolve({ email: ADDRESS, confirmed: false });
  });
  expect(emailBtn(view)?.disabled).toBe(false);
  expect(values(emailBtn(view))).toEqual([ADDRESS]);
  view.unmount();
});

it("an unsaved edit of the email field disables the button and takes the address off it, so it never names an address that is not saved", async () => {
  const view = await onPiaSignIn();
  const field = view.container.querySelector<HTMLInputElement>(
    "[data-member-email] input",
  )!;
  expect(field.value).toBe(ADDRESS);
  fireEvent.change(field, { target: { value: "other@unlisted.example" } });
  expect(emailBtn(view)?.disabled).toBe(true);
  expect(values(emailBtn(view))).toEqual([]);
  expect(emailBtn(view)?.textContent ?? "").not.toContain("other@");
  // Back to the saved address: the button names it and works again.
  fireEvent.change(field, { target: { value: ADDRESS } });
  expect(emailBtn(view)?.disabled).toBe(false);
  expect(values(emailBtn(view))).toEqual([ADDRESS]);
  view.unmount();
});

it("mails once; while it is in flight neither button starts anything; then one line names the address the server mailed, and it stays when the link is listed", async () => {
  const pending = held();
  mail = () => pending.promise;
  const view = await onPiaSignIn();
  await act(async () => {
    fireEvent.click(emailBtn(view)!);
  });
  expect(emailBtn(view)?.disabled).toBe(true);
  expect(mintBtn(view)?.disabled).toBe(true);
  // A second click and a click on the mint button start nothing.
  await act(async () => {
    fireEvent.click(emailBtn(view)!);
    fireEvent.click(mintBtn(view)!);
  });
  expect(posts(MAIL_PATH)).toEqual([
    { method: "POST", path: MAIL_PATH, body: undefined },
  ]);
  expect(posts("/api/invites")).toEqual([]);

  await act(async () => {
    pending.resolve({ sentTo: SENT_TO });
  });
  // The buttons give way to the line.
  expect(emailBtn(view)).toBeNull();
  expect(mintBtn(view)).toBeNull();
  const sent = view.container.querySelector(SENT);
  expect(sent).not.toBeNull();
  expect(values(sent)).toEqual([SENT_TO]);

  // The invites_list broadcast now lists Pia's owner link, which hides the
  // buttons on a later visit: the line stays on this one.
  view.rerender(settings([ownerLink()]));
  await act(async () => {});
  expect(values(view.container.querySelector(SENT))).toEqual([SENT_TO]);
  view.unmount();
});

it("while a mint is in flight, the email button starts nothing", async () => {
  const pending = held();
  mint = () => pending.promise;
  const view = await onPiaSignIn();
  await act(async () => {
    fireEvent.click(mintBtn(view)!);
  });
  expect(emailBtn(view)?.disabled).toBe(true);
  await act(async () => {
    fireEvent.click(emailBtn(view)!);
  });
  expect(posts(MAIL_PATH)).toEqual([]);
  await act(async () => {
    pending.resolve({ url: "https://example.com/i/pia", invite: {} });
  });
  view.unmount();
});

it.each([
  [409, "mail_not_set_up"],
  [502, "mail_failed"],
])(
  "a refused mail (%i) shows the server's reason in red and keeps both buttons",
  async (status, code) => {
    mail = async () => {
      throw new ApiError(status, code, "Server reason for the test.");
    };
    const view = await onPiaSignIn();
    await act(async () => {
      fireEvent.click(emailBtn(view)!);
    });
    const reason = [...box(view)!.querySelectorAll<HTMLElement>("p")].find(
      (p) => p.textContent?.includes("Server reason for the test."),
    );
    expect(reason).toBeDefined();
    expect(reason!.style.color).toContain("--red-text");
    expect(view.container.querySelector(SENT)).toBeNull();
    expect(emailBtn(view)?.disabled).toBe(false);
    expect(mintBtn(view)?.disabled).toBe(false);
    view.unmount();
  },
);

// ---- Company sign-in (task ab6183d8, part 4) ----
// A link or a code opens nothing for a member whose company account is the only
// way in: the page says how they sign in instead.
const place = (view: View) =>
  view.container
    .querySelector("[data-member-sign-in-company]")
    ?.getAttribute("data-member-sign-in-company") ?? null;
const ACCOUNT: CompanyAccountRes = {
  available: true,
  connected: false,
  email: null,
  connectedAt: null,
  earlier: false,
  offered: null,
  marked: null,
  refused: false,
  linksOff: true,
  onlyCompany: true,
  roleByGroup: false,
};
async function inCompany(
  over: Partial<CompanyAccountRes>,
  role: "member" | "owner" = "member",
) {
  _testSetCompanySignInReady(true);
  account = async () => ({ ...ACCOUNT, ...over });
  const view = render(settings([], role, true));
  for (let i = 0; i < 3; i++) await act(async () => {});
  return view;
}

it.each([
  ["refused", { refused: true, connected: true }, "owner", ADDRESS],
  // Neither an address nor a card connects an owner.
  ["owner", {}, "owner", ADDRESS],
  ["account", { connected: true }, "owner", ADDRESS],
  ["account", { connected: true }, "member", null],
  ["email", {}, "member", ADDRESS],
  ["no-email", {}, "member", null],
] as [string, Partial<CompanyAccountRes>, "member" | "owner", string | null][])(
  "while no link opens for them, the page says how they sign in: %s %j %s %s",
  async (kind, over, role, email) => {
    savedEmail = email;
    const view = await inCompany(over, role);
    expect(place(view)).toBe(kind === "refused" ? "paused" : kind);
    expect([mintBtn(view), emailBtn(view)]).toEqual([null, null]);
    const text = view.container.querySelector(
      "[data-member-sign-in-company]",
    )!.textContent;
    expect(text).toContain("Pia");
    expect(text?.includes(ADDRESS)).toBe(kind === "email");
    view.unmount();
  },
);

it("with links, the two buttons come in the place that waited for them", async () => {
  const pending = held();
  _testSetCompanySignInReady(true);
  account = () => pending.promise;
  const view = render(settings([], "member", true));
  await act(async () => {});
  // MUTANT: the buttons first. A click makes a link that opens nothing.
  expect([place(view), mintBtn(view)]).toEqual(["loading", null]);
  await act(async () => {
    pending.resolve({ ...ACCOUNT, linksOff: false, onlyCompany: false });
  });
  expect(place(view)).toBeNull();
  expect([mintBtn(view)?.disabled, emailBtn(view)?.disabled]).toEqual([
    false,
    false,
  ]);
  view.unmount();
});

// No button comes for them: a place that waits would close again, and move all
// below it.
it.each([
  [false, null],
  // The link opens nothing now: the page still says how they come in.
  [true, "email"],
] as [boolean, string | null][])(
  "a member whose link is still out has no place that waits: links off %j",
  async (linksOff, after) => {
    const pending = held();
    _testSetCompanySignInReady(true);
    account = () => pending.promise;
    const view = render(settings([ownerLink()], "member", true));
    await act(async () => {});
    const seen = () => [place(view), mintBtn(view), emailBtn(view)];
    expect(seen()).toEqual([null, null, null]);
    await act(async () => {
      pending.resolve({ ...ACCOUNT, linksOff, onlyCompany: linksOff });
    });
    expect(seen()).toEqual([after, null, null]);
    view.unmount();
  },
);

it("the place waits no more when the account cannot be read", async () => {
  const pending = held();
  _testSetCompanySignInReady(true);
  account = () => pending.promise;
  const view = render(settings([], "member", true));
  await act(async () => {});
  expect(place(view)).toBe("loading");
  await act(async () => {
    pending.reject(new ApiError(503, "records_unreadable", "fixture: damaged"));
  });
  expect(place(view)).not.toBe("loading");
  view.unmount();
});

it("an office without company sign-in has its buttons at once", async () => {
  _testSetCompanySignInReady(true);
  account = () => new Promise(() => {});
  const view = render(settings());
  await act(async () => {});
  expect([place(view), mintBtn(view)?.disabled]).toEqual([null, false]);
  view.unmount();
});
