// Your own sign-in email (task 3afe972e; Nil, 2026-11-29: "are the two save
// buttons back to back necessary?", "why is this button red?"). It is a field
// of You > Sign-in (task 4cbcebd8), saved by the form's one Save like every
// other field: one click writes it, with no armed confirm step and no Save of
// its own. An office owner edits it; a member reads it. Another member's email (Members > <member> > Sign-in) is in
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
describe("an owner's own sign-in email", () => {
  it("is a field of You > Sign-in with no button of its own; one click on the footer Save writes it and dots only Sign-in", async () => {
    const view = await mount({
      initialTarget: { kind: "self", part: "signIn" },
    });
    expect(current(view)).toEqual(["signIn"]);
    expect(emailInput(view, "signIn")?.value).toBe(OLD);
    expect(ownButtons(view, "signIn")).toBe(0);

    await type(emailInput(view, "signIn"), "new@example.com");
    expect(dirty(view)).toEqual(["signIn"]);
    // One click: no armed step between the click and the write.
    await save(view);
    expect(writes().map((c) => [c.method, c.path, c.body])).toEqual([
      ["PUT", `/api/users/${SELF.name}/email`, { email: "new@example.com" }],
    ]);
    expect({
      dirty: dirty(view),
      field: emailInput(view, "signIn")?.value,
      // The new address is not confirmed yet.
      resend:
        block(view, "signIn")?.querySelector<HTMLButtonElement>(
          "[data-member-email-resend]",
        )?.disabled === false,
    }).toEqual({ dirty: [], field: "new@example.com", resend: true });
    view.unmount();
  });

  it("a refused address, saved from another part, opens Sign-in with the typed text and its dot", async () => {
    const view = await mount({
      initialTarget: { kind: "self", part: "signIn" },
    });
    await type(emailInput(view, "signIn"), "not an email");
    await openPart(view, "instructions");
    expect(dirty(view)).toEqual(["signIn"]);
    await save(view);
    expect({
      writes: writeLines(),
      current: current(view),
      dirty: dirty(view),
      field: emailInput(view, "signIn")?.value,
      message: (view.baseElement.textContent ?? "").split(INVALID).length - 1,
    }).toEqual({
      writes: [`PUT /api/users/${SELF.name}/email`],
      current: ["signIn"],
      dirty: ["signIn"],
      field: "not an email",
      message: 1,
    });
    view.unmount();
  });

  it("Cancel puts the saved address back and writes nothing", async () => {
    const view = await mount({
      initialTarget: { kind: "self", part: "signIn" },
    });
    await type(emailInput(view, "signIn"), "other@example.com");
    const cancel = saveButton(view)?.previousElementSibling ?? null;
    expect(cancel).not.toBeNull();
    await click(cancel);
    expect({
      field: emailInput(view, "signIn")?.value,
      dirty: dirty(view),
      writes: writeLines(),
    }).toEqual({ field: OLD, dirty: [], writes: [] });
    view.unmount();
  });
});

describe("a member's own sign-in email", () => {
  it("shows in You > Sign-in as the address, read only", async () => {
    const view = await mount(
      { initialTarget: { kind: "self", part: "signIn" } },
      {},
      "member",
    );
    expect(current(view)).toEqual(["signIn"]);
    const state = block(view, "signIn")?.querySelector(
      "[data-member-email-state]",
    );
    expect({
      block: block(view, "signIn") !== null,
      input: emailInput(view, "signIn") !== null,
      buttons: ownButtons(view, "signIn"),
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
