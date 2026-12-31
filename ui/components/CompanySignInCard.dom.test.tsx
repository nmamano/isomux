// Settings -> Office -> Sign-in -> Company sign-in (task ab6183d8): the
// provider's values and the switch.
//
// What this freezes:
//   - an office that did not set it up shows the form only after a click;
//   - values go to the provider only by a test, and the switch takes only
//     tested values;
//   - a stored secret is offered only for its own issuer and client;
//   - off asks first.
//
// What it says while it is on is in CompanySignInCard.state.dom.test.tsx, and
// what the routes do in server/test-support/company-sign-in*.test.ts.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import type { CompanySignInWire } from "../../shared/contract-shapes.ts";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { ApiError, setApiShim } = await import("../api.ts");
const { en } = await import("../../shared/i18n/en.ts");
const {
  apiCalls,
  click,
  discardPrompt,
  resetDrillIn,
  setRoute,
  settle,
  sidebarRow,
  type,
} = await import("../test-support/drill-in-fixture.tsx");
const { render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { CompanySignInCard } = await import("./CompanySignInCard.tsx");
const { onLanguage } = await import("../test-support/language-fixture.tsx");
const fixture = await import("../test-support/company-card-fixture.tsx");
const {
  AT_PROVIDER,
  NOTHING,
  OKTA,
  PASSED,
  button,
  card,
  enable,
  field,
  find,
  openForm,
  pick,
  sent,
  there,
  endCard,
  resetCard,
} = fixture;

beforeEach(resetCard);
afterEach(endCard);
afterAll(() => setApiShim(null));

describe("while it is not set up", () => {
  const formNow = (view: Awaited<ReturnType<typeof card>>) => [
    there(view, "set-up"),
    field(view, "kind") !== null,
    enable(view) !== null,
  ];
  const [CLOSED, OPEN] = [
    [true, false, false],
    [false, true, true],
  ];

  it("shows the form only after a click, which saves nothing and leads to the first field", async () => {
    const view = await card();
    expect(formNow(view)).toEqual(CLOSED);
    expect([there(view, "access"), there(view, "test")]).toEqual([
      false,
      false,
    ]);
    const asked = apiCalls().length;
    await openForm(view);
    expect(formNow(view)).toEqual(OPEN);
    expect(document.activeElement === field(view, "kind")).toBe(true);
    expect(
      apiCalls()
        .slice(asked)
        .filter((c) => c.method !== "GET"),
    ).toEqual([]);
    view.unmount();
  });

  it("is over once values are saved or the switch is on: the form is there at once", async () => {
    for (const [what, state] of [
      ["values that wait for a test", { draft: OKTA }],
      ["values, and the switch off", { provider: OKTA, blockers: [] }],
      ["the switch on, and the values lost", { enabled: true }],
    ] as [string, Partial<CompanySignInWire>][]) {
      const view = await card(state);
      expect([what, ...formNow(view)]).toEqual([what, ...OPEN]);
      view.unmount();
      resetDrillIn();
    }
  });

  // Nothing is kept on this device, and no answer is here yet.
  it("does not close the form on an owner who comes back from the test", async () => {
    setRoute((_method, path) =>
      path === "/api/company-sign-in" ? new Promise(() => {}) : undefined,
    );
    const view = render(
      onLanguage("en", createElement(CompanySignInCard, { fromTest: true })),
    );
    await settle();
    expect(formNow(view)).toEqual(OPEN);
    view.unmount();
  });
});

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
        "other",
        { address: "https://id.acme.example/realms/a" },
        { issuer: "https://id.acme.example/realms/a", domain: null },
      ],
    ];
    for (const [kind, typed, want] of rows) {
      const view = await card();
      await openForm(view);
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
      expect(fixture.assign.mock.calls).toEqual([[AT_PROVIDER]]);
      // The secret does not stay on the page.
      expect(field(view, "clientSecret")?.value).toBe("");
      view.unmount();
      resetDrillIn();
      fixture.assign.mockClear();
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

  it("name the owner who stays only because no other one can come in", async () => {
    for (const keptOwner of ["Olga", null]) {
      const view = await card({ enabled: true, provider: OKTA, keptOwner });
      expect(find(view, "kept-owner")?.textContent?.includes("Olga")).toBe(
        keptOwner ? true : undefined,
      );
      view.unmount();
    }
  });

  it("ask the same for unsaved values of who can sign in", async () => {
    const view = await card({ provider: OKTA, blockers: [] }, true);
    await click(view.baseElement.querySelector("[data-company-auto]"));
    await click(sidebarRow(view, "office:general"));
    expect(discardPrompt(view) !== null).toBe(true);
    view.unmount();
  });

  it("stay on the page with the reason when the test cannot start", async () => {
    const view = await card();
    await openForm(view);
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
    expect(fixture.assign.mock.calls).toEqual([]);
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
    await click(button(view, "off-confirm"));
    expect(sent()[0][2]).toEqual({ enabled: false });
    expect(enable(view)?.checked).toBe(false);
    view.unmount();
  });

  it("asks before it goes off, and says how many people that lets in", async () => {
    const on = { enabled: true, live: true, provider: OKTA, blockers: [] };
    const asked = async (members: number) => {
      const view = await card({
        ...on,
        onHold: { members, signInAgain: 0, you: null },
      });
      expect(there(view, "off-ask")).toBe(false);
      await click(enable(view));
      return view;
    };
    let view = await asked(0);
    const nobody = find(view, "off-ask")?.textContent ?? "";
    expect(nobody).not.toBe("");
    expect(sent()).toEqual([]);
    await click(button(view, "off-cancel"));
    expect([there(view, "off-ask"), enable(view)?.checked]).toEqual([
      false,
      true,
    ]);
    expect(sent()).toEqual([]);
    view.unmount();

    view = await asked(47);
    const text = find(view, "off-ask")?.textContent ?? "";
    expect(text).toContain("47");
    expect(nobody).not.toMatch(/\d/);
    view.unmount();
  });

  it("says before it goes on who is on hold first, and whether the owner is", async () => {
    const said = async (
      onHold: CompanySignInWire["onHold"],
      enabled = false,
    ) => {
      const view = await card({
        enabled,
        live: enabled,
        provider: OKTA,
        blockers: [],
        onHold,
      });
      const text = find(view, "on-hold")?.textContent ?? null;
      // It is a line, not a question.
      if (!enabled) expect(enable(view)?.disabled).toBe(false);
      view.unmount();
      return text;
    };
    expect(await said({ members: 0, signInAgain: 0, you: null })).toBeNull();
    const others = await said({ members: 47, signInAgain: 0, you: null });
    const again = await said({ members: 47, signInAgain: 12, you: null });
    const all = await said({ members: 12, signInAgain: 12, you: null });
    // Whom the office checks by itself, and who must sign in: nobody is in both.
    const numbers = (text: string | null) => text?.match(/\d+/g);
    expect([others, again, all].map(numbers)).toEqual([
      ["47"],
      ["35", "12"],
      ["12"],
    ]);
    const mine = await said({ members: 47, signInAgain: 12, you: "check" });
    const signIn = await said({ members: 47, signInAgain: 12, you: "sign-in" });
    expect(new Set([again, mine, signIn]).size).toBe(3);
    expect(
      await said({ members: 47, signInAgain: 0, you: null }, true),
    ).toBeNull();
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

  // What the owner must know before the values go live.
  it("says that everybody signs in again for another client, and more for another provider", async () => {
    const other = { ...OKTA, clientId: "next-client" };
    const entra = { ...other, issuer: "https://login.example.test/v2.0" };
    const again = { members: 3, signInAgain: 2, you: null };
    const none = { members: 0, signInAgain: 0, you: null };
    const says = async (state: Partial<CompanySignInWire>) => {
      const view = await card({ provider: OKTA, blockers: [], ...state });
      const note = find(view, "new-client");
      const said = [note?.dataset.companyNewClient ?? null, note?.textContent];
      view.unmount();
      return said;
    };
    for (const enabled of [true, false]) {
      const at = { enabled, live: enabled, onHold: none };
      const client = await says({ ...at, draft: other });
      const issuer = await says({ ...at, draft: entra });
      expect([enabled, client[0], issuer[0]]).toEqual([
        enabled,
        "client",
        "issuer",
      ]);
      expect(issuer[1]).not.toBe(client[1]);
      // A new secret, or no live values, changes nothing for anybody.
      expect((await says({ ...at, draft: { ...OKTA } }))[0]).toBeNull();
      expect((await says({ ...at, draft: null }))[0]).toBeNull();
      expect(
        (await says({ ...at, provider: null, draft: other }))[0],
      ).toBeNull();
    }
    // Off, and somebody would be paused at once: that line speaks alone.
    const off = { enabled: false, live: false, onHold: again };
    expect((await says({ ...off, draft: other }))[0]).toBeNull();
    expect((await says({ ...off, draft: entra }))[0]).toBe("issuer");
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
