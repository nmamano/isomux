// What an owner sees while the office cannot read the files of company
// sign-in (task ab6183d8, part 2, slice 4).
//
// What this freezes: the page names what is lost, sends exactly that and only
// at the second click, and looks again when the office says that it is not that
// damage any more. The route is in
// server/test-support/company-sign-in-damaged.test.ts.

import { afterAll, beforeEach, expect, it } from "bun:test";
import type { CompanyDamageWire } from "../../shared/contract-shapes.ts";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { ApiError, setApiShim } = await import("../api.ts");
const { CompanyDamaged } = await import("./CompanyDamaged.tsx");
const { onLanguage } = await import("../test-support/language-fixture.tsx");
const { click, resetDrillIn, setRoute, settle, writes } =
  await import("../test-support/drill-in-fixture.tsx");

beforeEach(resetDrillIn);
afterAll(() => setApiShim(null));

const ANSWER = { enabled: false, live: false };
async function show(damage: CompanyDamageWire, refusal?: Error) {
  const heard: unknown[] = [];
  setRoute((_method, path) => {
    if (!path.endsWith("/start-empty")) return undefined;
    if (refusal) throw refusal;
    return ANSWER;
  });
  const view = render(
    onLanguage(
      "en",
      createElement(CompanyDamaged, {
        damage,
        onStarted: (now) => void heard.push(now),
        onChanged: () => void heard.push("changed"),
      }),
    ),
  );
  await settle();
  const box = () =>
    view.container.querySelector<HTMLElement>("[data-company-damaged]");
  return {
    view,
    heard,
    box,
    lost: () =>
      [
        ...(box()?.querySelectorAll<HTMLElement>("[data-company-lost]") ?? []),
      ].map((el) => el.dataset.companyLost),
    start: () =>
      box()?.querySelector<HTMLButtonElement>("[data-company-start-empty]") ??
      null,
  };
}
const RECORDS = { records: true, settings: false };
const SETTINGS = { records: false, settings: true };
const BOTH = { records: true, settings: true };

it("names what is lost, and sends exactly that at the second click", async () => {
  for (const [damage, lost, body] of [
    [RECORDS, ["records"], { records: true }],
    [SETTINGS, ["settings"], { settings: true }],
    [BOTH, ["records", "settings"], { records: true, settings: true }],
  ] as const) {
    resetDrillIn();
    const { view, heard, start, lost: named } = await show(damage);
    expect(named().sort()).toEqual([...lost]);
    expect(start()?.dataset.confirm).toBeUndefined();
    await click(start());
    expect(start()?.dataset.confirm).toBeDefined();
    expect(writes()).toEqual([]);
    await click(start());
    expect(writes().map((c) => [c.method, c.path, c.body])).toEqual([
      ["POST", "/api/company-sign-in/start-empty", body],
    ]);
    expect(heard).toEqual([ANSWER]);
    view.unmount();
  }
});

it("says that a removed person can come back, only when the records are lost", async () => {
  for (const [damage, says] of [
    [RECORDS, true],
    [SETTINGS, false],
    [BOTH, true],
  ] as const) {
    const { view, box } = await show(damage);
    const line = box()?.querySelector("[data-company-removed-return]");
    expect([damage, !!line?.textContent]).toEqual([damage, says]);
    view.unmount();
  }
});

it("looks again when the damage is another one by now", async () => {
  const { view, heard, start } = await show(
    RECORDS,
    new ApiError(409, "changed", "fixture: changed"),
  );
  await click(start());
  await click(start());
  expect(heard).toEqual(["changed"]);
  view.unmount();
});

it("says why nothing was started, and offers it again", async () => {
  const { view, heard, box, start } = await show(
    RECORDS,
    new ApiError(500, "internal", "fixture: disk full"),
  );
  await click(start());
  await click(start());
  expect(heard).toEqual([]);
  expect(box()?.textContent).toContain("fixture: disk full");
  expect(start()?.disabled).toBe(false);
  view.unmount();
});
