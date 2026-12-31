// The owners' cards about members whom company sign-in paused, and about people
// who wait for an owner (task ab6183d8), through the real App: their texts name
// nobody, and each card reads its list from the office. The lists themselves are
// in components/CompanyPausedList.dom.test.tsx and CompanyWaitingList.dom.test.tsx.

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

it("shows each list on its own card alone, above one Dismiss", async () => {
  setAsks([
    officeAsk("q1", { priority: "P2", companyPausedCard: true }),
    officeAsk("q2", { priority: "P1", page: { state: "ringing" } }),
    officeAsk("q3", { priority: "P2", companyWaitingCard: true }),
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
      : path === "/api/company-sign-in/waiting"
        ? Promise.resolve({
            people: [
              {
                id: "w1",
                name: "Nora",
                email: null,
                groups: [],
                at: 1,
                why: "new",
                member: null,
                connect: false,
                restore: false,
                newName: "Nora",
              },
            ],
            more: false,
          })
        : undefined,
  );
  setRole("owner");
  const view = await boot();
  await act(async () => fireEvent.click(inboxButton(view)!));
  await act(async () => {});
  const has = (id: string, selector: string) =>
    view.container.querySelectorAll(`[data-ask="${id}"] ${selector}`).length;
  const on = (selector: string) =>
    ["q1", "q2", "q3"].map((id) => has(id, selector));
  expect(on('[data-company-paused-member="Anna"]')).toEqual([1, 0, 0]);
  expect(on('[data-company-waiting-person="w1"]')).toEqual([0, 0, 1]);
  expect(on("button[data-ask-dismiss]")).toEqual([1, 1, 1]);
});

// The office says with the ask which lines the list has (task 557ce78d), so the
// cards below do not move when it arrives.
it("each card holds the lines that its ask tells, and one that tells none shows the dots", async () => {
  setAsks([
    officeAsk("q1", { companyPausedCard: true, companyLines: [true, false] }),
    officeAsk("q2", { companyWaitingCard: true, companyLines: [false] }),
    officeAsk("q3", { companyWaitingCard: true }),
  ]);
  setExtraApi((_method, path) =>
    path.startsWith("/api/company-sign-in/")
      ? new Promise(() => {})
      : undefined,
  );
  setRole("owner");
  const view = await boot();
  await act(async () => fireEvent.click(inboxButton(view)!));
  await act(async () => {});
  expect(
    ["q1", "q2", "q3"].map((id) => {
      const card = view.container.querySelector(`[data-ask="${id}"]`)!;
      const held = card.querySelectorAll<HTMLElement>(
        "[data-company-held-line]",
      );
      return [
        [...held].map((el) => el.dataset.companyHeldLine),
        card.querySelectorAll("[data-loading-dots]").length,
      ];
    }),
  ).toEqual([
    [["button", "plain"], 0],
    [["plain"], 0],
    [[], 1],
  ]);
});
