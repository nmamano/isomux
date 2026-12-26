// The owners' card about members whom company sign-in paused (task ab6183d8,
// part 2, slice 3), through the real App: its text names nobody, and the card
// reads the list from the office. The list itself is in
// components/CompanyPausedList.dom.test.tsx.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent } = await import("@testing-library/react");
const {
  ask,
  boot,
  inboxButton,
  setAsks,
  setExtraApi,
  setRole,
  setUpInboxTests,
} = await import("./test-support/inbox-fixture.tsx");
type AskMemberWire = import("../shared/types.ts").AskMemberWire;

setUpInboxTests();

const officeAsk = (id: string, over: Partial<AskMemberWire>): AskMemberWire => {
  const { page: _page, ...rest } = ask(id, "");
  return {
    ...rest,
    prompt: "Company sign-in",
    members: ["member"],
    office: { feature: "company-sign-in", name: "Company sign-in" },
    ...over,
  };
};

it("shows the list on that card alone, above one Dismiss", async () => {
  setAsks([
    officeAsk("q1", { priority: "P2", companyPausedCard: true }),
    officeAsk("q2", { priority: "P1", page: { state: "ringing" } }),
  ]);
  setExtraApi((_method, path) =>
    path === "/api/company-sign-in/paused"
      ? Promise.resolve({
          members: [
            {
              username: "Anna",
              owner: false,
              refused: true,
              since: 1,
              cause: "provider",
              detail: null,
              waits: { schedules: 0, webhooks: 0, scheduledMessages: 0 },
            },
          ],
        })
      : undefined,
  );
  setRole("owner");
  const view = await boot();
  await act(async () => fireEvent.click(inboxButton(view)!));
  await act(async () => {});
  const has = (id: string, selector: string) =>
    view.container.querySelectorAll(`[data-ask="${id}"] ${selector}`).length;
  const list = '[data-company-paused-member="Anna"]';
  expect([has("q1", list), has("q2", list)]).toEqual([1, 0]);
  expect(has("q1", "button[data-ask-dismiss]")).toBe(1);
});
