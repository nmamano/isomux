import { afterAll, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

// Task 3be8a01f part 4: Create member on an unknown-email card opens the New
// member form with only the email filled in. Create makes the member and
// saves the email (a second call: users.create stays free of emails).
// Task 64653ac7: Create mails nothing. The line under the field is the plain
// New member one, and the new member opens on their Sign-in part, where the
// owner mails the link with a button that names the address.
setUpDomTestFile();

const { act, fireEvent, render, within } =
  await import("@testing-library/react");
const { createElement } = await import("react");
const { UserSettingsView } = await import("./components/UserSettingsView.tsx");
const { onLanguage, selfUserRecord } =
  await import("./test-support/language-fixture.tsx");
const { setApiShim } = await import("./api.ts");
const { en } = await import("../shared/i18n/en.ts");

const ADDRESS = "zq7stranger@unlisted.example";
const calls: { method: string; path: string; body: unknown }[] = [];

// A message with its {email} filled, as the UI renders it.
const withEmail = (template: string, email: string) =>
  template.replace("{email}", email);

beforeEach(() => {
  calls.length = 0;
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
    if (method === "POST" && path === "/api/users/Neo/email/sign-in-link")
      return { sentTo: ADDRESS };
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

it("before Create, the line under the email field is the plain New member one: how the address is saved", async () => {
  const view = render(settings());
  await act(async () => {});
  expect(shownLine(view)).toBe(
    withEmail(en["settings.members.newEmailShown"], ADDRESS),
  );
  // The owner edits the address: the line follows it.
  const field = view.container.querySelector<HTMLInputElement>(
    "input[data-new-member-email]",
  )!;
  fireEvent.change(field, { target: { value: "  Other@Unlisted.EXAMPLE " } });
  expect(shownLine(view)).toBe(
    withEmail(en["settings.members.newEmailShown"], "other@unlisted.example"),
  );
  fireEvent.change(field, { target: { value: "" } });
  expect(shownLine(view)?.trim()).toBe("");
  expect(writes()).toEqual([]);
});

it("Create makes the member and saves the email, and mails nothing", async () => {
  const view = await createNeo();
  expect(writes()).toEqual(["POST /api/users", "PUT /api/users/Neo/email"]);
  const created = calls.find((c) => c.method === "POST")!;
  expect(JSON.stringify(created.body)).not.toContain("zq7stranger");
  expect(created.body).toMatchObject({ name: "Neo", role: "member" });
  await pushNeo(view);
  expect(writes()).toEqual(["POST /api/users", "PUT /api/users/Neo/email"]);
});

it("the new member opens on their Sign-in part, with a button that mails the saved address and no line that says a mail went", async () => {
  const view = await createNeo();
  await pushNeo(view);
  expect(
    view.container.querySelector('[data-settings-part-body="signIn"]'),
  ).not.toBeNull();
  const email = view.container.querySelector<HTMLButtonElement>(
    "button[data-member-sign-in-link-email]",
  );
  expect(email?.textContent ?? "").toContain(ADDRESS);
  expect(email?.disabled).toBe(false);
  // The email's outcome line holds its place but says nothing (task 7af446e2).
  expect(
    view.container
      .querySelector('[data-member-email] [role="status"]')
      ?.textContent?.trim() ?? "",
  ).toBe("");
  expect(
    view.container.querySelector("[data-member-sign-in-link-sent]"),
  ).toBeNull();
});
