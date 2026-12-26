// Another member's card, beyond the picker itself: a member who leaves takes
// the card back to You with a notice, and a Test on their secret goes through
// their route. Their sign-ins: IntegrationsView.member-sign-in.dom.test.tsx.

import { afterAll, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import { dataChips } from "../test-support/data-values.ts";

setUpDomTestFile();

const { setApiShim } = await import("../api.ts");
const { IntegrationsFake, secret } =
  await import("../test-support/integrations-fake.ts");
const { translatorFor } = await import("../../shared/i18n/translate.ts");
const { USERS, card, click, open, pick, stateFor, tab } =
  await import("../test-support/integrations-page-fixture.ts");
const { scopeTab } = await import("../test-support/provider-tabs-fixture.ts");
afterAll(() => setApiShim(null));

const { t } = translatorFor("en");
type View = Awaited<ReturnType<typeof open>>;

// The notice that a member left, once on the page and in reach.
const goneNotice = (view: View) =>
  [...view.container.querySelectorAll("[data-member-gone]")].map((el) => [
    el.closest("[inert]") === null,
    el.textContent,
  ]);

let fake: InstanceType<typeof IntegrationsFake>;
beforeEach(() => {
  fake = new IntegrationsFake({ username: "Ricky", owner: true }, [
    "Ricky",
    "Stephen",
    "Lena",
  ]).install();
});

it("goes back to You with a notice when the member's route says they are gone", async () => {
  // The roster still lists Stephen; the server no longer knows him.
  fake.members = ["Ricky", "Lena"];
  const view = await open();
  await tab(view, "secrets");
  await pick(view, "Stephen");
  const card2 = card(view, "personal");
  expect(card2.getAttribute("data-integrations-member")).toBeNull();
  expect(goneNotice(view)).toEqual([
    [true, t("integrations.memberGone", { member: "Stephen" })],
  ]);
  expect(dataChips(scopeTab(view, "personal"))).toEqual([]);
  // Picking again clears the notice.
  await pick(view, "Lena");
  expect(goneNotice(view)).toEqual([]);
});

it("goes back to You when the member leaves the roster", async () => {
  const view = await open();
  await tab(view, "secrets");
  await pick(view, "Lena");
  const without = new Map(USERS);
  without.delete("lena");
  view.rerender(
    (await import("../test-support/integrations-page-fixture.ts")).page(
      stateFor("Ricky", "u1", "owner", without),
    ),
  );
  const mine = card(view, "personal");
  expect(mine.getAttribute("data-integrations-member")).toBeNull();
  expect(goneNotice(view)).toEqual([
    [true, t("integrations.memberGone", { member: "Lena" })],
  ]);
});

it("tests a member's secret through the member's route, and a switch clears the result", async () => {
  fake
    .scope("Stephen")
    .secrets.push(secret("GH_TOKEN", { hosts: ["api.github.com"] }));
  const view = await open();
  await tab(view, "secrets");
  await pick(view, "Stephen");
  await click(card(view, "personal").querySelector("[data-connection-test]"));
  expect(
    fake.requests("POST", "/api/users/Stephen/secrets/GH_TOKEN/test"),
  ).toHaveLength(1);
  expect(
    card(view, "personal").querySelector("[data-connection-test-result]"),
  ).not.toBeNull();
  await pick(view, "Lena");
  await pick(view, "Stephen");
  expect(
    card(view, "personal").querySelector("[data-connection-test-result]"),
  ).toBeNull();
});
