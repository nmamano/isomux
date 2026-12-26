// Settings -> Office -> Sign-in -> Company sign-in (task ab6183d8).
//
// What this freezes:
//   - values go to the provider only by a test, and the switch takes only
//     tested values;
//   - a stored secret is offered only for its own issuer and client;
//   - a click connects the account that the result named.
//
// What the routes do is in server/test-support/company-sign-in*.test.ts.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  spyOn,
} from "bun:test";
import type {
  CompanyProviderWire,
  CompanySignInTestWire,
  CompanySignInWire,
} from "../../shared/contract-shapes.ts";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { ApiError, setApiShim } = await import("../api.ts");
const { CompanySignInCard } = await import("./CompanySignInCard.tsx");
const { en } = await import("../../shared/i18n/en.ts");
const { _testSetCompanySignInReady } =
  await import("../../shared/company-sign-in.ts");
const { onLanguage } = await import("../test-support/language-fixture.tsx");
const {
  click,
  discardPrompt,
  mount,
  resetDrillIn,
  setRoute,
  settle,
  sidebarRow,
  type,
  writes,
} = await import("../test-support/drill-in-fixture.tsx");
type View = Awaited<ReturnType<typeof mount>>;

const AT_PROVIDER = "https://acme.okta.com/authorize?state=s";
const OKTA: CompanyProviderWire = {
  issuer: "https://acme.okta.com",
  clientId: "office-client",
  domain: null,
  groupsClaim: "groups",
  secretSet: true,
};
const NOTHING: CompanySignInWire = {
  enabled: false,
  live: false,
  redirectUri: "https://office.example.test/auth/company/callback",
  provider: null,
  draft: null,
  blockers: ["provider_needed"],
  test: null,
};
const PASSED: CompanySignInTestWire = {
  ok: true,
  at: 1,
  name: "Ivy Admin",
  email: "ivy@acme.example",
  emailVerified: true,
  groups: [],
  connected: false,
  offer: "offer-1",
};

let assign: ReturnType<typeof spyOn>;
beforeEach(() => {
  resetDrillIn();
  _testSetCompanySignInReady(true);
  assign = spyOn(window.location, "assign").mockImplementation(() => {});
});
afterEach(() => {
  assign.mockRestore();
  _testSetCompanySignInReady(null);
});
afterAll(() => setApiShim(null));

const find = (view: View, name: string) =>
  view.baseElement.querySelector<HTMLElement>(`[data-company-${name}]`);
// A yes or no: a failed assertion on an element prints the whole page.
const there = (view: View, name: string) => find(view, name) !== null;
const button = (view: View, name: string) =>
  view.baseElement.querySelector<HTMLButtonElement>(`[data-company-${name}]`);
const field = (view: View, name: string) =>
  view.baseElement.querySelector<HTMLInputElement>(
    `[data-company-field="${name}"]`,
  );
const sent = () => writes().map((c) => [c.method, c.path, c.body ?? null]);

// The office's answers: a PUT saves a draft as the server does.
let office: CompanySignInWire;
async function card(
  state: Partial<CompanySignInWire> = {},
  inSettings = false,
  cannotStart: InstanceType<typeof ApiError> | null = null,
): Promise<View> {
  office = { ...NOTHING, ...state };
  setRoute((method, path, body) => {
    if (path === "/api/company-sign-in/test") {
      if (cannotStart) throw cannotStart;
      return { url: AT_PROVIDER };
    }
    if (path === "/api/company-sign-in/enabled") {
      const { enabled } = body as { enabled: boolean };
      office = {
        ...office,
        enabled,
        provider: office.draft ?? office.provider,
        draft: null,
        blockers: [],
      };
      return office;
    }
    if (path.endsWith("/company-account/confirm")) return null;
    if (path !== "/api/company-sign-in") return undefined;
    if (method === "PUT" && (body as { draft?: null }).draft === null)
      office = { ...office, draft: null, blockers: [], test: null };
    else if (method === "PUT") {
      const { clientSecret: _s, ...values } = body as Record<string, unknown>;
      office = {
        ...office,
        draft: { ...OKTA, ...values } as CompanyProviderWire,
        blockers: ["test_needed"],
      };
    }
    return office;
  });
  if (inSettings)
    return mount({ initialTarget: { kind: "section", section: "signIn" } });
  const view = render(onLanguage("en", createElement(CompanySignInCard)));
  await settle();
  return view;
}
const pick = (view: View, kind: string) => type(field(view, "kind"), kind);
const enable = (view: View) =>
  view.baseElement.querySelector<HTMLInputElement>("[data-company-enable]");

describe("the provider's values", () => {
  it("go out as an issuer address, are saved, and are tested at the provider", async () => {
    const rows: [string, Record<string, string>, Record<string, unknown>][] = [
      [
        "okta",
        { address: " acme.okta.com " },
        { issuer: "https://acme.okta.com", domain: null },
      ],
      [
        "entra",
        { address: "3f1c0a52" },
        {
          issuer: "https://login.microsoftonline.com/3f1c0a52/v2.0",
          domain: null,
        },
      ],
      [
        "google",
        { domain: "acme.example" },
        { issuer: "https://accounts.google.com", domain: "acme.example" },
      ],
      [
        "other",
        { address: "https://id.acme.example/realms/a" },
        { issuer: "https://id.acme.example/realms/a", domain: null },
      ],
    ];
    for (const [kind, typed, want] of rows) {
      const view = await card();
      await pick(view, kind);
      await type(field(view, "clientId"), "office-client");
      await type(field(view, "clientSecret"), "s3cret");
      // Each kind asks for its own value.
      expect([kind, button(view, "test")?.disabled]).toEqual([kind, true]);
      for (const [name, value] of Object.entries(typed))
        await type(field(view, name), value);
      expect([kind, button(view, "test")?.disabled]).toEqual([kind, false]);
      await click(button(view, "test"));
      expect(sent()).toEqual([
        [
          "PUT",
          "/api/company-sign-in",
          expect.objectContaining({
            ...want,
            clientId: "office-client",
            clientSecret: "s3cret",
          }),
        ],
        ["POST", "/api/company-sign-in/test", null],
      ]);
      expect(assign.mock.calls).toEqual([[AT_PROVIDER]]);
      // The secret does not stay on the page.
      expect(field(view, "clientSecret")?.value).toBe("");
      view.unmount();
      resetDrillIn();
      assign.mockClear();
    }
  });

  it("keep a stored secret only for its own issuer and client", async () => {
    const view = await card({ provider: OKTA, blockers: [] });
    expect(button(view, "test")?.disabled).toBe(false);
    for (const [name, other] of [
      ["clientId", "another"],
      ["address", "https://other.okta.com"],
    ] as const) {
      const own = field(view, name)!.value;
      await type(field(view, name), other);
      expect([name, button(view, "test")?.disabled]).toEqual([name, true]);
      await type(field(view, name), own);
      expect([name, button(view, "test")?.disabled]).toEqual([name, false]);
    }
    // Nothing changed: a test only, and nothing is saved.
    await click(button(view, "test"));
    expect(sent()).toEqual([["POST", "/api/company-sign-in/test", null]]);
    view.unmount();
  });

  it("do not drop the groups claim, which this page does not show", async () => {
    const provider = { ...OKTA, groupsClaim: "isomux_groups" };
    const draft = { ...OKTA, groupsClaim: "the_next_name" };
    for (const [state, address, want] of [
      [{ provider }, OKTA.issuer, "isomux_groups"],
      [{ provider, draft }, OKTA.issuer, "the_next_name"],
      // Another provider has its own name for it.
      [{ provider, draft }, "https://other.okta.com", undefined],
    ] as const) {
      const view = await card({ ...state, blockers: [] });
      await type(field(view, "address"), address);
      await type(field(view, "clientSecret"), "a new one");
      await click(button(view, "test"));
      const body = sent()[0][2] as { groupsClaim?: string };
      expect([address, body.groupsClaim]).toEqual([address, want]);
      view.unmount();
      resetDrillIn();
    }
  });

  it("ask before the owner leaves them unsaved", async () => {
    const view = await card({ provider: OKTA, blockers: [] }, true);
    await type(field(view, "clientId"), "another");
    await click(sidebarRow(view, "office:general"));
    expect(discardPrompt(view) !== null).toBe(true);
    expect(field(view, "clientId")?.value).toBe("another");
    view.unmount();
  });

  it("stay on the page with the reason when the test cannot start", async () => {
    const view = await card();
    const route = (method: string, path: string) => {
      if (path === "/api/company-sign-in/test")
        throw new ApiError(502, "bad_issuer", "fixture: bad issuer");
      return path === "/api/company-sign-in"
        ? { ...NOTHING, ...(method === "PUT" ? { draft: OKTA } : {}) }
        : undefined;
    };
    setRoute(route);
    await type(field(view, "address"), "acme.okta.com");
    await type(field(view, "clientId"), "office-client");
    await type(field(view, "clientSecret"), "s3cret");
    await click(button(view, "test"));
    expect(assign.mock.calls).toEqual([]);
    expect(field(view, "clientId")?.value).toBe("office-client");
    // The words that a failed test has for the same fault.
    expect(find(view, "sign-in")?.textContent).toContain(
      en["settings.companySignIn.reason.badIssuer"],
    );
    // And the owner can try again.
    expect(button(view, "test")?.disabled).toBe(false);
    view.unmount();
  });
});

describe("the switch", () => {
  it("turns on only with tested values, and always off", async () => {
    let view = await card({ draft: OKTA, blockers: ["test_needed"] });
    expect(enable(view)?.disabled).toBe(true);
    view.unmount();

    view = await card({ draft: OKTA, blockers: [], test: PASSED });
    expect(enable(view)?.disabled).toBe(false);
    // Typed over the tested ones: the switch would turn on other values.
    await type(field(view, "clientId"), "another");
    expect(enable(view)?.disabled).toBe(true);
    await type(field(view, "clientId"), OKTA.clientId);
    await click(enable(view));
    expect(sent()).toEqual([
      ["PUT", "/api/company-sign-in/enabled", { enabled: true }],
    ]);
    expect(enable(view)?.checked).toBe(true);
    view.unmount();

    resetDrillIn();
    // The secret is gone after a restored backup: it can still go off.
    view = await card({
      enabled: true,
      provider: { ...OKTA, secretSet: false },
      blockers: ["provider_needed"],
    });
    expect([enable(view)?.checked, enable(view)?.disabled]).toEqual([
      true,
      false,
    ]);
    await click(enable(view));
    expect(sent()[0][2]).toEqual({ enabled: false });
    view.unmount();
  });

  it("holds new values back while it is on, until they are tested and the owner takes them", async () => {
    const next = { ...OKTA, clientId: "next-client" };
    const on = { enabled: true, live: true, provider: OKTA, draft: next };
    let view = await card({ ...on, blockers: ["test_needed"] });
    expect(button(view, "use-new")?.disabled).toBe(true);
    view.unmount();

    view = await card({ ...on, blockers: [], test: PASSED });
    // The card shows the values that wait.
    expect(field(view, "clientId")?.value).toBe("next-client");
    expect(button(view, "use-new")?.disabled).toBe(false);
    await click(button(view, "use-new"));
    expect(sent()).toEqual([
      ["PUT", "/api/company-sign-in/enabled", { enabled: true }],
    ]);
    expect(there(view, "use-new")).toBe(false);
    view.unmount();

    // With no other values there is nothing to take or to drop.
    view = await card({ ...on, draft: null, blockers: [] });
    expect([there(view, "use-new"), there(view, "drop-new")]).toEqual([
      false,
      false,
    ]);
    view.unmount();
  });

  it("drops the new values by a click, with what the page says and holds of them", async () => {
    const view = await card(
      {
        enabled: true,
        live: true,
        provider: OKTA,
        draft: { ...OKTA, clientId: "next-client" },
        blockers: ["test_needed"],
      },
      false,
      new ApiError(502, "bad_issuer", "fixture: bad issuer"),
    );
    await click(button(view, "test"));
    const text = () => find(view, "sign-in")?.textContent ?? "";
    const reason = en["settings.companySignIn.reason.badIssuer"];
    expect(text()).toContain(reason);
    await type(field(view, "clientSecret"), "typed and not saved");

    await click(button(view, "drop-new"));
    expect(sent()).toEqual([
      ["POST", "/api/company-sign-in/test", null],
      ["PUT", "/api/company-sign-in", { draft: null }],
    ]);
    expect([
      field(view, "clientId")?.value,
      field(view, "clientSecret")?.value,
      enable(view)?.checked,
      there(view, "drop-new"),
      there(view, "use-new"),
    ]).toEqual([OKTA.clientId, "", true, false, false]);
    // The address that the reason speaks of is gone.
    expect(text()).not.toContain(reason);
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
