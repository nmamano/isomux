// Settings -> Office -> Sign-in -> Company sign-in (task ab6183d8): what goes
// wrong while it is on, and the result of a test.
//
// What this freezes:
//   - the card says what fails, who is paused and who waits for an owner;
//   - a click connects the account that the result named.
//
// The values and the switch are in CompanySignInCard.dom.test.tsx.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { ApiError, setApiShim } = await import("../api.ts");
const { CompanySignInCard } = await import("./CompanySignInCard.tsx");
const { onLanguage } = await import("../test-support/language-fixture.tsx");
const { click, setRoute, settle, writes } =
  await import("../test-support/drill-in-fixture.tsx");
const fixture = await import("../test-support/company-card-fixture.tsx");
const {
  NOTHING,
  OKTA,
  PASSED,
  button,
  card,
  enable,
  find,
  openForm,
  sent,
  there,
  endCard,
  resetCard,
} = fixture;
type View = import("../test-support/drill-in-fixture.tsx").View;

beforeEach(resetCard);
afterEach(endCard);
afterAll(() => setApiShim(null));

describe("what goes wrong while it is on", () => {
  const on = { enabled: true, live: true, provider: OKTA, blockers: [] };

  it("says which checks fail, for how many, with the provider's own words under Details", async () => {
    let view = await card(on);
    expect(there(view, "failing")).toBe(false);
    view.unmount();
    const said: string[] = [];
    const reasons = ["bad_client", "unreachable", "no_provider"] as const;
    for (const reason of reasons) {
      view = await card({
        ...on,
        failing: {
          reason,
          detail: "AADSTS7000222: expired",
          members: 47,
          since: Date.UTC(2026, 0, 2),
          pausesAt: Date.UTC(2026, 0, 3),
        },
      });
      const box = find(view, "failing");
      expect(box?.textContent).toContain("47");
      expect(box?.querySelector("details")?.textContent).toContain(
        "AADSTS7000222: expired",
      );
      said.push(box?.textContent ?? "");
      view.unmount();
    }
    expect(new Set(said).size).toBe(reasons.length);
  });

  it("offers the way out in place of the card while its files cannot be read", async () => {
    let damaged = true;
    setRoute((method, path) => {
      const error = new ApiError(503, "records_unreadable", "fixture", {
        code: "records_unreadable",
        damaged: { records: true, settings: false },
      });
      if (path === "/api/company-sign-in/start-empty") {
        damaged = false;
        return { ...NOTHING, ...on };
      }
      if (path === "/api/company-sign-in/paused") return { members: [] };
      if (path !== "/api/company-sign-in" || method !== "GET") return undefined;
      if (damaged) throw error;
      return { ...NOTHING, ...on };
    });
    const view = render(onLanguage("en", createElement(CompanySignInCard)));
    await settle();
    expect(there(view, 'lost="records"')).toBe(true);
    expect(
      ['lost="settings"', "enable", "set-up"].map((name) => there(view, name)),
    ).toEqual([false, false, false]);
    await click(button(view, "start-empty"));
    await click(button(view, "start-empty"));
    expect(there(view, "damaged")).toBe(false);
    expect(enable(view)?.checked).toBe(true);
    view.unmount();
  });

  it("lists the paused members, also while the switch is off", async () => {
    for (const state of [on, { ...on, enabled: false, live: false }]) {
      const view = await card(state, false, null, ["Anna"]);
      expect(there(view, 'paused-member="Anna"')).toBe(true);
      view.unmount();
    }
  });

  // The refused stay paused when the settings were lost and started empty.
  it("lists the paused members before it is set up again, and keeps the list when the form opens", async () => {
    const view = await card({}, false, null, ["Anna"]);
    const anna = 'paused-member="Anna"';
    expect([there(view, "set-up"), there(view, anna)]).toEqual([true, true]);
    // A second read that has no answer yet moves nothing.
    setRoute(() => new Promise(() => {}));
    await openForm(view);
    expect([there(view, "enable"), there(view, anna)]).toEqual([true, true]);
    view.unmount();
  });

  it("lists who waits for an owner, and loads that again when the settings change", async () => {
    const waiting = ["Nora"];
    const view = await card(on, false, null, [], waiting);
    expect(there(view, 'waiting-person="Nora"')).toBe(true);
    waiting.pop();
    await click(enable(view));
    await click(button(view, "off-confirm"));
    expect(there(view, 'waiting-person="Nora"')).toBe(false);
    view.unmount();
  });

  // Whom the office could not check comes in again when it goes off.
  it("loads the list again when the switch turns", async () => {
    const paused = ["Anna", "Bea"];
    const view = await card(on, false, null, paused);
    expect(there(view, 'paused-member="Bea"')).toBe(true);
    paused.pop();
    await click(enable(view));
    await click(button(view, "off-confirm"));
    expect([
      there(view, 'paused-member="Anna"'),
      there(view, 'paused-member="Bea"'),
    ]).toEqual([true, false]);
    paused.push("Bea");
    await click(enable(view));
    expect(there(view, 'paused-member="Bea"')).toBe(true);
    view.unmount();
  });
});

describe("the result of a test", () => {
  const result = (view: View) =>
    view.baseElement.querySelector<HTMLElement>("[data-company-test-result]");

  it("connects the account that it names to the owner, by a click", async () => {
    const view = await card({ draft: OKTA, blockers: [], test: PASSED });
    expect(result(view)?.dataset.companyTestResult).toBe("ok");
    expect(result(view)?.textContent).toContain("ivy@acme.example");
    expect(there(view, "test-connected")).toBe(false);
    expect(writes()).toEqual([]);
    await click(button(view, "test-connect"));
    expect(sent()).toEqual([
      [
        "POST",
        "/api/users/Tester/company-account/confirm",
        { offer: "offer-1" },
      ],
    ]);
    expect(there(view, "test-connected")).toBe(true);
    expect(there(view, "test-connect")).toBe(false);
    view.unmount();
  });

  it("says that nothing is connected when the office refuses the click", async () => {
    const view = await card({ draft: OKTA, blockers: [], test: PASSED });
    setRoute((_method, path) => {
      if (path.endsWith("/confirm"))
        throw new ApiError(409, "account_taken", "fixture: taken");
      return undefined;
    });
    await click(button(view, "test-connect"));
    expect(there(view, "test-connected")).toBe(false);
    expect(result(view)?.textContent).toContain("fixture: taken");
    view.unmount();
  });

  // AGENTS.md, UI rules: the reason in plain words, the raw error under
  // Details.
  it("keeps the provider's own words under Details", async () => {
    const detail = "AADSTS7000215: Invalid client secret provided.";
    const view = await card({
      draft: OKTA,
      blockers: ["test_needed"],
      test: { ok: false, at: 1, reason: "bad_client", detail },
    });
    expect(result(view)?.dataset.companyTestResult).toBe("bad_client");
    expect(result(view)?.textContent).toContain(detail);
    expect(result(view)?.querySelector("details")?.textContent ?? "").toContain(
      detail,
    );
    view.unmount();
  });
});
