// Settings > Office > Mail saves through the page's one save footer (task
// 3afe972e; Nil, 2026-11-29: "what should happen with all the fields after
// the key is created? ... it's not clear if that means editing the existing
// entry"). The fields edit the one saved account: Save is in the footer like
// every part (ui/test-support/save-footer-contract.ts), Cancel puts the saved
// account back, a save error shows in the footer, leaving with an edit asks
// first, and "Send test mail" tests the saved account, so it waits while the
// form holds an edit. Your own sign-in email is not in this pane; a link
// opens it in You > General (UserSettingsView.own-email.dom.test.tsx).
//
// DOM contract: the mail fields are in [data-mail-form]; "Send test mail" is
// [data-mail-test]; the link to your sign-in email is
// [data-mail-own-email-link].

import { afterAll, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { ApiError, setApiShim } = await import("./api.ts");
const { en } = await import("../shared/i18n/en.ts");
const {
  body,
  click,
  current,
  discardPrompt,
  listRow,
  mount,
  resetDrillIn,
  setRefuse,
  setRoute,
  type,
  writes,
} = await import("./test-support/drill-in-fixture.tsx");
const { EDITED, expectFooterPlacement, expectSaveCycle, footerState } =
  await import("./test-support/save-footer-contract.ts");
import type { MailSettingsWire } from "../shared/contract-shapes.ts";
type View = Awaited<ReturnType<typeof mount>>;

const HOST = "smtp.example.com";
const SAVE_FAIL = "fixture: save refused";

// The office's mail account as the server keeps it: an SMTP account that is
// set up, its password stored.
let account: MailSettingsWire;

beforeEach(() => {
  resetDrillIn();
  account = {
    configured: true,
    mode: "smtp",
    relayAvailable: false,
    keySet: false,
    host: HOST,
    port: 587,
    tls: "starttls",
    user: "office@example.com",
    from: "office@example.com",
    preset: null,
    passwordSet: true,
    lastError: null,
  };
  setRoute((method, path, reqBody) => {
    if (path === "/api/users/Tester/email")
      return method === "GET"
        ? { email: "me@example.com", confirmed: true }
        : undefined;
    if (path === "/api/mail-settings/test" && method === "POST")
      return { sentTo: "me@example.com", confirm: false };
    if (path !== "/api/mail-settings") return undefined;
    if (method === "GET") return { ...account };
    if (method === "DELETE") {
      account = { ...account, configured: false, mode: null };
      return null;
    }
    const b = reqBody as Record<string, unknown>;
    account = {
      ...account,
      host: b.host as string,
      port: b.port as number,
      tls: b.tls as MailSettingsWire["tls"],
      user: b.user as string,
      from: b.from as string,
    };
    return { ...account };
  });
});
afterAll(() => setApiShim(null));

const openMail = () =>
  mount({ initialTarget: { kind: "section", section: "mail" } });
const form = (view: View) =>
  view.baseElement.querySelector<HTMLElement>("[data-mail-form]");
/** The Host field: the form's first text field for an account on "Other". */
const host = (view: View) => {
  const fields = [
    ...(form(view)?.querySelectorAll<HTMLInputElement>("input") ?? []),
  ].filter((i) => i.type !== "radio");
  return fields[0] ?? null;
};
const testButton = (view: View) =>
  view.baseElement.querySelector<HTMLButtonElement>("[data-mail-test]");
const mailWrites = () =>
  writes().filter((c) => c.path.startsWith("/api/mail-settings"));
const shown = (view: View, text: string) =>
  (view.baseElement.textContent ?? "").split(text).length - 1;

it("opens with nothing to save, and saves, edits and cancels like every part; Save PUTs the edit and keeps the stored password", async () => {
  const view = await openMail();
  expect(host(view)?.value).toBe(HOST);
  expectFooterPlacement(view.baseElement);
  await expectSaveCycle({
    root: view.baseElement,
    value: () => host(view)?.value,
    edit: async (step) => {
      await type(host(view), `smtp${step}.example.com`);
    },
  });
  const puts = mailWrites();
  expect(puts.map((c) => c.method)).toEqual(["PUT"]);
  const sent = puts[0]!.body as Record<string, unknown>;
  expect({ host: sent.host, password: "password" in sent }).toEqual({
    host: "smtp1.example.com",
    password: false,
  });
  view.unmount();
});

it("Send test mail waits while the form holds an edit, and tests the saved account after Cancel", async () => {
  const view = await openMail();
  expect(testButton(view)?.disabled).toBe(false);
  await type(host(view), "smtp9.example.com");
  expect(footerState(view.baseElement)).toEqual(EDITED);
  expect(testButton(view)?.disabled).toBe(true);
  // Cancel: the footer's button before Save.
  const cancel = view.baseElement.querySelector(
    "[data-settings-footer] [data-settings-save]",
  )?.previousElementSibling;
  await click(cancel ?? null);
  expect(host(view)?.value).toBe(HOST);
  expect(testButton(view)?.disabled).toBe(false);
  await click(testButton(view));
  expect(mailWrites().map((c) => `${c.method} ${c.path}`)).toEqual([
    "POST /api/mail-settings/test",
  ]);
  view.unmount();
});

it("a refused save shows its message once, in the footer, and keeps the edit", async () => {
  setRefuse({
    route: "PUT /api/mail-settings",
    error: new ApiError(400, "invalid_request", SAVE_FAIL),
  });
  const view = await openMail();
  await type(host(view), "smtp1.example.com");
  await click(
    view.baseElement.querySelector(
      "[data-settings-footer] [data-settings-save]",
    ),
  );
  const footer = view.baseElement.querySelector("[data-settings-footer]");
  expect({
    inFooter: footer?.textContent?.includes(SAVE_FAIL) ?? false,
    shown: shown(view, SAVE_FAIL),
    host: host(view)?.value,
    footer: footerState(view.baseElement),
  }).toEqual({
    inFooter: true,
    shown: 1,
    host: "smtp1.example.com",
    footer: EDITED,
  });
  view.unmount();
});

it("leaving with an edit asks first", async () => {
  const view = await openMail();
  await type(host(view), "smtp1.example.com");
  await click(listRow(view, en["settings.sidebar.usage"]));
  expect({
    prompt: discardPrompt(view) !== null,
    form: form(view) !== null,
  }).toEqual({ prompt: true, form: true });
  view.unmount();
});

it("has no sign-in email of its own; its link opens yours in You > General", async () => {
  const view = await openMail();
  expect(form(view)).not.toBeNull();
  const content = view.baseElement.querySelector(
    '[data-testid="settings-content"]',
  );
  expect(
    content?.querySelectorAll('[data-member-email], input[type="email"]')
      .length,
  ).toBe(0);
  await click(view.baseElement.querySelector("[data-mail-own-email-link]"));
  expect({
    current: current(view),
    email: body(view, "general")?.querySelector("[data-member-email]") != null,
  }).toEqual({ current: ["general"], email: true });
  view.unmount();
});
