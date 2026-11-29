import { afterAll, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

// Task 3be8a01f part 4: Create member on an unknown-email card opens the New
// member form with only the email filled in. Create makes the member, saves
// the email (a second call: users.create stays free of emails) and mails the
// address a sign-in link (a third call). A refused mail leaves the member
// and the saved email, and opens the member's Sign-in part with the reason.
// Task bf9d3b4c: the form says before Create that it mails the address, and a
// sent mail opens the Sign-in part with a success line that names it.
setUpDomTestFile();

const { act, fireEvent, render, within } =
  await import("@testing-library/react");
const { createElement } = await import("react");
const { UserSettingsView } = await import("./components/UserSettingsView.tsx");
const { onLanguage, selfUserRecord } =
  await import("./test-support/language-fixture.tsx");
const { setApiShim, ApiError } = await import("./api.ts");
const { en } = await import("../shared/i18n/en.ts");

const ADDRESS = "zq7stranger@unlisted.example";
const calls: { method: string; path: string; body: unknown }[] = [];
let refuseSend: InstanceType<typeof ApiError> | null = null;
// The sign-in-link route's answer. The default names an address that differs
// from the typed one, so a status line that names the field instead of what
// the server says it mailed shows.
const SENT_TO = "zq7stranger@relay.unlisted.example";
let sendAnswer: object = { sentTo: SENT_TO };

// A message with its {email} filled, as the UI renders it.
const withEmail = (template: string, email: string) =>
  template.replace("{email}", email);

beforeEach(() => {
  calls.length = 0;
  refuseSend = null;
  sendAnswer = { sentTo: SENT_TO };
  setApiShim(async (method, path, body) => {
    calls.push({ method, path, body });
    if (path.startsWith("/api/memory"))
      return { text: "", version: "0", size: 0, cap: 4000 };
    if (method === "POST" && path === "/api/users")
      return { user: { id: "u9", name: "Neo" } };
    if (path === "/api/users/Neo/email") {
      if (method === "PUT") return { email: ADDRESS, confirmed: false };
      if (method === "GET") return { email: ADDRESS, confirmed: false };
    }
    if (method === "POST" && path === "/api/users/Neo/email/sign-in-link") {
      if (refuseSend) throw refuseSend;
      return sendAnswer;
    }
    return {};
  });
});
afterAll(() => setApiShim(null));

function neo() {
  return {
    ...selfUserRecord(null),
    id: "u9",
    name: "Neo",
    role: "member" as const,
    pendingSignIn: true as const,
  };
}

function settings(over = {}) {
  return onLanguage(
    "en",
    createElement(UserSettingsView, {
      onSwitchUser: () => {},
      onClose: () => {},
      initialTarget: { kind: "newMember" as const, email: ADDRESS },
    }),
    over,
  );
}

async function createNeo() {
  const view = render(settings());
  await act(async () => {});
  const detail = view.getByTestId("settings-content");
  const field = view.container.querySelector<HTMLInputElement>(
    "input[data-new-member-email]",
  );
  // Only the email comes from the card.
  expect(field?.value).toBe(ADDRESS);
  expect(detail.querySelector<HTMLInputElement>("input")?.value).toBe("");
  fireEvent.change(detail.querySelector("input")!, {
    target: { value: "Neo" },
  });
  calls.length = 0;
  await act(async () => {
    fireEvent.click(
      within(detail).getByRole("button", {
        name: en["settings.members.create"],
      }),
    );
  });
  return view;
}

const writes = () =>
  calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path}`);

// The office pushes the new member; the view then draws their record.
async function pushNeo(view: Awaited<ReturnType<typeof createNeo>>) {
  view.rerender(
    settings({
      users: new Map([
        ["tester", selfUserRecord("en")],
        ["neo", neo()],
      ]),
      invitesList: [],
      invitesLoaded: true,
    }),
  );
  await act(async () => {});
}

const shownLine = (view: ReturnType<typeof render>) =>
  view.container.querySelector("[data-new-member-email-shown]")?.textContent ??
  null;

it("before Create, the line under the email field says Create member mails that address a sign-in link", async () => {
  const view = render(settings());
  await act(async () => {});
  expect(shownLine(view)).toBe(
    withEmail(en["settings.members.newEmailWillMail"], ADDRESS),
  );
  // The owner edits the address: the line names what Create will mail.
  const field = view.container.querySelector<HTMLInputElement>(
    "input[data-new-member-email]",
  )!;
  fireEvent.change(field, { target: { value: "  Other@Unlisted.EXAMPLE " } });
  expect(shownLine(view)).toBe(
    withEmail(
      en["settings.members.newEmailWillMail"],
      "other@unlisted.example",
    ),
  );
  // No address, no mail: the line is blank.
  fireEvent.change(field, { target: { value: "" } });
  expect(shownLine(view)?.trim()).toBe("");
  expect(writes()).toEqual([]);
});

it("creates the member, saves the email, then mails the address a sign-in link", async () => {
  await createNeo();
  expect(writes()).toEqual([
    "POST /api/users",
    "PUT /api/users/Neo/email",
    "POST /api/users/Neo/email/sign-in-link",
  ]);
  const created = calls.find((c) => c.method === "POST")!;
  expect(JSON.stringify(created.body)).not.toContain("zq7stranger");
  expect(created.body).toMatchObject({ name: "Neo", role: "member" });
});

it("a sent mail opens the member's Sign-in part with a success line naming the address the server mailed", async () => {
  const view = await createNeo();
  await pushNeo(view);
  expect(
    view.container.querySelector('[data-settings-part-body="signIn"]'),
  ).not.toBeNull();
  const status = view.container.querySelector<HTMLElement>(
    '[data-member-email] [role="status"]',
  );
  expect(status?.textContent ?? null).toBe(
    withEmail(en["settings.members.newEmailMailed"], SENT_TO),
  );
  // A success line, not the red error line.
  expect(status?.style.color).not.toContain("--red-text");
  expect(writes()).toEqual([
    "POST /api/users",
    "PUT /api/users/Neo/email",
    "POST /api/users/Neo/email/sign-in-link",
  ]);
});

it("an answer with no sentTo names the address the form saved", async () => {
  sendAnswer = {};
  const view = await createNeo();
  await pushNeo(view);
  expect(
    view.container.querySelector('[data-member-email] [role="status"]')
      ?.textContent ?? null,
  ).toBe(withEmail(en["settings.members.newEmailMailed"], ADDRESS));
});

it("a refused mail opens the member's Sign-in part with the saved address and the reason", async () => {
  refuseSend = new ApiError(
    409,
    "mail_not_set_up",
    "Server reason for the test.",
  );
  const view = await createNeo();
  expect(writes()).toEqual([
    "POST /api/users",
    "PUT /api/users/Neo/email",
    "POST /api/users/Neo/email/sign-in-link",
  ]);
  await pushNeo(view);
  expect(
    view.container.querySelector('[data-settings-part-body="signIn"]'),
  ).not.toBeNull();
  const box = view.container.querySelector<HTMLElement>("[data-member-email]");
  expect(box?.querySelector<HTMLInputElement>("input")?.value).toBe(ADDRESS);
  const status = box?.querySelector<HTMLElement>('[role="status"]');
  expect(status?.textContent).toContain("Server reason for the test.");
  expect(status?.style.color).toContain("--red-text");
  // The address is saved: nothing more is written, and the member's sign-in
  // link button is on the page.
  expect(
    view.container.querySelector("[data-member-sign-in-link]"),
  ).not.toBeNull();
  expect(writes()).toEqual([
    "POST /api/users",
    "PUT /api/users/Neo/email",
    "POST /api/users/Neo/email/sign-in-link",
  ]);
});
