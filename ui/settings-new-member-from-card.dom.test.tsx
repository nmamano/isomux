import { afterAll, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

// Task 3be8a01f part 4: Create member on an unknown-email card opens the New
// member form with only the email filled in. Create makes the member, saves
// the email (a second call: users.create stays free of emails) and mails the
// address a sign-in link (a third call). A refused mail leaves the member
// and the saved email, and opens the member's Sign-in part with the reason.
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

beforeEach(() => {
  calls.length = 0;
  refuseSend = null;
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
      return { sentTo: ADDRESS };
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
  expect(
    view.container.querySelector('[data-settings-part-body="signIn"]'),
  ).not.toBeNull();
  const box = view.container.querySelector<HTMLElement>("[data-member-email]");
  expect(box?.querySelector<HTMLInputElement>("input")?.value).toBe(ADDRESS);
  expect(box?.querySelector('[role="status"]')?.textContent).toContain(
    "Server reason for the test.",
  );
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
