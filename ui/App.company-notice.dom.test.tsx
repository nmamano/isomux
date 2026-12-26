// The notice of company sign-in in the real App (task ab6183d8, part 2,
// slice 4): it stands over the office, and its button opens the member's own
// sign-in page or the office's. The notice itself is in
// components/CompanyNotice.dom.test.tsx.

import { afterEach, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent } = await import("@testing-library/react");
const { shimEmit } = await import("./ws.ts");
const { _testSetCompanySignInReady } =
  await import("../shared/company-sign-in.ts");
const { boot, setExtraApi, setRole, setUpInboxTests } =
  await import("./test-support/inbox-fixture.tsx");

setUpInboxTests();
beforeEach(() => _testSetCompanySignInReady(true));
afterEach(() => _testSetCompanySignInReady(null));

it.each([
  ["connect-again", "/company-account"],
  ["records-damaged", "/api/company-sign-in"],
] as const)("leads for %s to the page that asks for %s", async (kind, page) => {
  const asked: string[] = [];
  setExtraApi((_method, path) => {
    if (path.includes("/company-")) asked.push(path);
    return undefined;
  });
  setRole("owner");
  const view = await boot();
  const notice = () =>
    view.container.querySelector<HTMLElement>("[data-company-notice]");
  expect(notice() === null).toBe(true);
  await act(async () =>
    shimEmit({
      type: "session_context",
      context: {
        username: "member",
        userId: "u1",
        role: "owner",
        companyNotice: kind === "connect-again" ? { kind, at: 1 } : { kind },
      },
    } as never),
  );
  expect(notice()?.dataset.companyNotice).toBe(kind);
  expect(asked).toEqual([]);
  await act(
    async () =>
      void fireEvent.click(
        notice()!.querySelector("[data-company-notice-open]")!,
      ),
  );
  await act(async () => {});
  expect(asked.map((path) => path.endsWith(page))).toContain(true);
  view.unmount();
});
