// Your own sign-in email (task 3afe972e; Nil, 2026-11-29: "are the two save
// buttons back to back necessary?", "why is this button red?"). It is a field
// of You > General, saved by the form's one Save like every other field: one
// click writes it, with no armed confirm step and no Save of its own. An
// office owner edits it; a member reads it. The Sign-in links pane no longer
// carries it. Another member's email (Members > <member> > Sign-in) is in
// UserSettingsView.member-email.dom.test.tsx; the setup and the DOM contract
// in ui/test-support/drill-in-fixture.tsx.
//
// DOM contract: the email block is [data-member-email]; its saved-state line
// is [data-member-email-state]; "Send confirmation again" is
// [data-member-email-resend].

import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { ApiError, setApiShim } = await import("../api.ts");
const {
  apiCalls,
  body,
  click,
  current,
  dirty,
  mount,
  openPart,
  resetDrillIn,
  save,
  saveButton,
  setRoute,
  type,
  writes,
} = await import("../test-support/drill-in-fixture.tsx");
type View = Awaited<ReturnType<typeof mount>>;

// You, as the fixture's store has you (selfUserRecord: u1, Tester).
const SELF = { id: "u1", name: "Tester" };
const OLD = "me@example.com";
const INVALID = "fixture: invalid";

let stored: { email: string | null; confirmed: boolean };

beforeEach(() => {
  resetDrillIn();
  stored = { email: OLD, confirmed: true };
  setRoute((method, path, reqBody) => {
    if (path !== `/api/users/${SELF.name}/email`) return undefined;
    if (method === "GET") return { ...stored };
    if (method === "DELETE") {
      stored = { email: null, confirmed: false };
      return null;
    }
    const email = (reqBody as { email?: string }).email ?? "";
    if (!/^[^@\s]+@[^@\s]+$/.test(email))
      throw new ApiError(422, "invalid_email", INVALID);
    stored = { email, confirmed: false };
    return { email, confirmed: false, mailed: "confirm" };
  });
});
afterAll(() => setApiShim(null));

const block = (view: View, part: string) =>
  body(view, part)?.querySelector<HTMLElement>("[data-member-email]") ?? null;
const emailInput = (view: View, part: string) =>
  block(view, part)?.querySelector<HTMLInputElement>('input[type="email"]') ??
  null;
/** The email block's buttons other than "Send confirmation again". */
const ownButtons = (view: View, part: string) =>
  [...(block(view, part)?.querySelectorAll("button") ?? [])].filter(
    (b) => !b.hasAttribute("data-member-email-resend"),
  ).length;
const writeLines = () => writes().map((c) => `${c.method} ${c.path}`);
/** Every email input and email block anywhere on the page. */
const anyEmailUi = (view: View) =>
  view.baseElement.querySelectorAll('[data-member-email], input[type="email"]')
    .length;

describe("an owner's own sign-in email", () => {
  it("is a field of You > General with no button of its own; one click on the footer Save writes it and dots only General", async () => {
    const view = await mount({ initialTarget: { kind: "user", id: SELF.id } });
    expect(current(view)).toEqual(["general"]);
    expect(emailInput(view, "general")?.value).toBe(OLD);
    expect(ownButtons(view, "general")).toBe(0);

    await type(emailInput(view, "general"), "new@example.com");
    expect(dirty(view)).toEqual(["general"]);
    // One click: no armed step between the click and the write.
    await save(view);
    expect(writes().map((c) => [c.method, c.path, c.body])).toEqual([
      ["PUT", `/api/users/${SELF.name}/email`, { email: "new@example.com" }],
    ]);
    expect({
      dirty: dirty(view),
      field: emailInput(view, "general")?.value,
      // The new address is not confirmed yet.
      resend:
        block(view, "general")?.querySelector<HTMLButtonElement>(
          "[data-member-email-resend]",
        )?.disabled === false,
    }).toEqual({ dirty: [], field: "new@example.com", resend: true });
    view.unmount();
  });

  it("a refused address, saved from another part, opens General with the typed text and its dot", async () => {
    const view = await mount({ initialTarget: { kind: "user", id: SELF.id } });
    await type(emailInput(view, "general"), "not an email");
    await openPart(view, "instructions");
    expect(dirty(view)).toEqual(["general"]);
    await save(view);
    expect({
      writes: writeLines(),
      current: current(view),
      dirty: dirty(view),
      field: emailInput(view, "general")?.value,
      message: (view.baseElement.textContent ?? "").split(INVALID).length - 1,
    }).toEqual({
      writes: [`PUT /api/users/${SELF.name}/email`],
      current: ["general"],
      dirty: ["general"],
      field: "not an email",
      message: 1,
    });
    view.unmount();
  });

  it("Cancel puts the saved address back and writes nothing", async () => {
    const view = await mount({ initialTarget: { kind: "user", id: SELF.id } });
    await type(emailInput(view, "general"), "other@example.com");
    const cancel = saveButton(view)?.previousElementSibling ?? null;
    expect(cancel).not.toBeNull();
    await click(cancel);
    expect({
      field: emailInput(view, "general")?.value,
      dirty: dirty(view),
      writes: writeLines(),
    }).toEqual({ field: OLD, dirty: [], writes: [] });
    view.unmount();
  });
});

describe("a member's own sign-in email", () => {
  it("shows in You > General as the address, read only", async () => {
    const view = await mount(
      { initialTarget: { kind: "user", id: SELF.id } },
      {},
      "member",
    );
    expect(current(view)).toEqual(["general"]);
    const state = block(view, "general")?.querySelector(
      "[data-member-email-state]",
    );
    expect({
      block: block(view, "general") !== null,
      input: emailInput(view, "general") !== null,
      buttons: ownButtons(view, "general"),
      address: state?.textContent?.includes(OLD) ?? false,
      read: apiCalls().some(
        (c) => c.method === "GET" && c.path === `/api/users/${SELF.name}/email`,
      ),
    }).toEqual({
      block: true,
      input: false,
      buttons: 0,
      address: true,
      read: true,
    });
    view.unmount();
  });
});

describe("Settings > You > Sign-in links", () => {
  for (const role of ["owner", "member"] as const) {
    it(`has no sign-in email of its own (${role})`, async () => {
      const view = await mount(
        { initialTarget: { kind: "section", section: "signInLinks" } },
        {},
        role,
      );
      // The pane is up.
      expect(
        view.baseElement.querySelector('[data-testid="settings-content"]'),
      ).not.toBeNull();
      expect(anyEmailUi(view)).toBe(0);
      view.unmount();
    });
  }
});
