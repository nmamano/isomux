// The way back from the provider when a company sign-in started in Settings
// (task ab6183d8): the server sends the browser to /?settings=<door>, and the
// office opens the row that shows the result. Which addresses the server uses
// is in server/test-support/company-sign-in*.test.ts.

import { afterAll, beforeAll, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { boot, setRole, setSelfUser, setUpChatSidebarTests } =
  await import("./test-support/chat-sidebar-fixture.tsx");

setUpChatSidebarTests();

const { _testSetCompanySignInReady } =
  await import("../shared/company-sign-in.ts");
beforeAll(() => _testSetCompanySignInReady(true));
afterAll(() => _testSetCompanySignInReady(null));

const openRow = (view: Awaited<ReturnType<typeof boot>>) =>
  view.baseElement
    .querySelector('button[data-sidebar-row][aria-current="true"]')
    ?.getAttribute("data-sidebar-row") ?? null;

it("opens the row of the test's result, or of the account to connect, and leaves a plain address", async () => {
  setRole("owner");
  setSelfUser({ role: "owner" });
  for (const [door, row] of [
    ["company-sign-in", "signIn"],
    ["company-account", "self:signIn"],
  ]) {
    const view = await boot(undefined, `/?settings=${door}`);
    expect([door, openRow(view)]).toEqual([door, row]);
    // A reload or a bookmark does not bring the result back.
    expect(window.location.pathname + window.location.search).toBe("/settings");
    view.unmount();
  }
});
