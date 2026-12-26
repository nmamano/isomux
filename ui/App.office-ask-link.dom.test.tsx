// The button of an office ask that names a tab or a Settings section (task
// aecb79f9), and the same path typed as an address: the page opens there, the
// address bar shows the page's own path, Close goes back, and the next open
// from the office is the plain page. Through the real App and store. The first
// frame and the room filter are in ui/components/CronjobsView.header, the
// paths in ui/routes.test.ts, and which ask has which link in
// server/test-support/office-ask-links.test.ts.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent } = await import("@testing-library/react");
const {
  ask,
  boot,
  inboxButton,
  inboxOpen,
  officeLink,
  setAsks,
  setExtraApi,
  setRole,
  setUpInboxTests,
} = await import("./test-support/inbox-fixture.tsx");
const { en } = await import("../shared/i18n/en.ts");
type View = import("./test-support/inbox-fixture.tsx").View;
type AskMemberWire = import("../shared/types.ts").AskMemberWire;

setUpInboxTests();

const officeAsk = (id: string, link: string): AskMemberWire => ({
  ...ask(id, "", link),
  members: ["member"],
  office: { feature: "webhooks", name: "Webhooks" },
});

function pageReads() {
  setExtraApi((method, path) => {
    if (method !== "GET") return undefined;
    if (path === "/api/cron-runs") return Promise.resolve({ jobs: [] });
    if (path === "/api/webhooks") return Promise.resolve([]);
    // The Settings panes show their load error; the section is what counts.
    if (/^\/api\/(storage|backup|company-sign-in)/.test(path))
      return Promise.reject(new Error("no fixture"));
    return undefined;
  });
}

const openTab = (view: View) =>
  [...view.container.querySelectorAll<HTMLElement>("[data-schedules-tab]")]
    .filter((tab) => tab.style.color === "var(--bg-base)")
    .map((tab) => tab.dataset.schedulesTab);
const openSection = (view: View) =>
  [
    ...view.container.querySelectorAll<HTMLElement>(
      '[data-sidebar-row][aria-current="true"]',
    ),
  ].map((row) => row.dataset.sidebarRow);
const click = async (el: Element | null) => {
  expect(el === null).toBe(false);
  await act(async () => {
    fireEvent.click(el!);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};
const close = (view: View) =>
  click(view.container.querySelector("[data-page-close]"));

it("an ask's button opens the Automations tab, Close returns to the Inbox, and a plain open is on Schedules", async () => {
  pageReads();
  setAsks([
    officeAsk("a1a1a1a1", "/automations/webhooks"),
    officeAsk("b2b2b2b2", "/automations/runs"),
  ]);
  const view = await boot();
  await click(inboxButton(view) ?? null);
  for (const [id, tab] of [
    ["a1a1a1a1", "webhooks"],
    ["b2b2b2b2", "runs"],
  ]) {
    await click(officeLink(view, id));
    expect([id, openTab(view)]).toEqual([id, [tab]]);
    expect(window.location.pathname).toBe("/automations");
    await close(view);
    expect(inboxOpen(view)).toBe(true);
  }
  await close(view);
  await click(view.queryByTitle(en["common.automations"]));
  expect(openTab(view)).toEqual(["cronjobs"]);
});

it("an address opens the Automations tab once", async () => {
  pageReads();
  const view = await boot("/automations/runs");
  expect(openTab(view)).toEqual(["runs"]);
  expect(window.location.pathname).toBe("/automations");
  await close(view);
  await click(view.queryByTitle(en["common.automations"]));
  expect(openTab(view)).toEqual(["cronjobs"]);
});

it("an ask's button and an address open the Settings section", async () => {
  pageReads();
  setRole("owner");
  setAsks([
    officeAsk("a1a1a1a1", "/settings/storage"),
    officeAsk("b2b2b2b2", "/settings/sign-in"),
  ]);
  const view = await boot("/settings/mail");
  expect(openSection(view)).toEqual(["mail"]);
  expect(window.location.pathname).toBe("/settings");
  await close(view);
  await click(inboxButton(view) ?? null);
  for (const [id, section] of [
    ["a1a1a1a1", "storage"],
    ["b2b2b2b2", "signIn"],
  ]) {
    await click(officeLink(view, id));
    expect([id, openSection(view)]).toEqual([id, [section]]);
    expect(window.location.pathname).toBe("/settings");
    await close(view);
    expect(inboxOpen(view)).toBe(true);
  }
});
