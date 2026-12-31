// Settings -> Office -> Sign-in -> Company sign-in, "Who can sign in" (task
// ab6183d8, part 3).
//
// What this freezes:
//   - the owner chooses "Everyone" themselves: it is never the start value;
//   - a save sends all that the page shows, and the version it was given;
//   - a change that costs members their access, or the switch that brings it,
//     goes out a second time only by a click, with the numbers that were shown.
//
// What the routes do is in server/test-support/company-sign-in-access*.test.ts.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import type {
  CompanyAccessChangeWire,
  CompanyAccessWire,
  CompanySignInTestWire,
  CompanySignInWire,
} from "../../shared/contract-shapes.ts";
import { MEMBER_PACK_PRESETS } from "../../shared/pack-fit.ts";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { ApiError, setApiShim } = await import("../api.ts");
const { getCompanySignInLayout } = await import("../device-settings.ts");
const { CompanyAccessSection } = await import("./CompanyAccessSection.tsx");
const { CompanySignInCard } = await import("./CompanySignInCard.tsx");
const { _testSetCompanySignInReady } =
  await import("../../shared/company-sign-in.ts");
const { onLanguage } = await import("../test-support/language-fixture.tsx");
const { ROOM, click, resetDrillIn, setRoute, settle, type, writes } =
  await import("../test-support/drill-in-fixture.tsx");

const OKTA = "https://acme.okta.com";
const ENTRA = "https://login.microsoftonline.com/3f1c0a52/v2.0";
const GOOGLE = "https://accounts.google.com";
const ACCESS: CompanyAccessWire = {
  version: "v1",
  chosen: true,
  allowedGroups: ["staff"],
  ownersGroup: null,
  autoMembers: true,
  newMembers: { rooms: [], pack: MEMBER_PACK_PRESETS.workWithAgents },
};
const CHANGES: CompanyAccessChangeWire = {
  refused: 3,
  owners: 0,
  newOwners: 0,
  unknown: 1,
  you: "out",
};

beforeEach(() => {
  resetDrillIn();
  _testSetCompanySignInReady(true);
});
afterEach(() => _testSetCompanySignInReady(null));
afterAll(() => setApiShim(null));

type View = ReturnType<typeof render>;
const q = <T extends HTMLElement = HTMLElement>(view: View, name: string) =>
  view.baseElement.querySelector<T>(`[data-company-${name}]`);
const there = (view: View, name: string) => q(view, name) !== null;
const radio = (view: View, who: string) =>
  q<HTMLInputElement>(view, `who="${who}"`);
const groups = (view: View) =>
  [...view.baseElement.querySelectorAll("[data-company-group]")].map((el) =>
    el.getAttribute("data-company-group"),
  );
const notes = (view: View) =>
  [...view.baseElement.querySelectorAll("[data-company-note]")]
    .map((el) => el.getAttribute("data-company-note"))
    .sort();
const save = (view: View) => q<HTMLButtonElement>(view, "access-save");
const sent = () => writes().map((c) => [c.method, c.path, c.body]);
const PATH = "/api/company-sign-in/access";
const asks = () =>
  new ApiError(409, "changes_access", "x", { changes: CHANGES });

type Props = Parameters<typeof CompanyAccessSection>[0];
const element = (props: Partial<Props>) =>
  onLanguage(
    "en",
    createElement(CompanyAccessSection, {
      access: ACCESS,
      held: getCompanySignInLayout(true),
      issuer: OKTA,
      draftWaits: false,
      addGroup: null,
      onSaved: () => {},
      ...props,
    }),
    { rooms: [ROOM] },
  );
async function section(props: Partial<Props> = {}): Promise<View> {
  const view = render(element(props));
  await settle();
  return view;
}
const { chosen: _chosen, ...SAME } = ACCESS;

describe("who can sign in", () => {
  it("has no start value: the owner picks everyone or groups before a save", async () => {
    const view = await section({
      access: { ...ACCESS, chosen: false, allowedGroups: null },
    });
    expect([
      radio(view, "everyone")?.checked,
      radio(view, "groups")?.checked,
      save(view)?.disabled,
    ]).toEqual([false, false, true]);
    await click(radio(view, "groups"));
    // No group yet: that would let nobody in.
    expect(save(view)?.disabled).toBe(true);
    await click(radio(view, "everyone"));
    await click(save(view));
    expect(sent()).toEqual([["PUT", PATH, { ...SAME, allowedGroups: null }]]);
    view.unmount();
  });

  it("sends all of it, as the owner left it", async () => {
    const view = await section();
    await type(q(view, "group-new"), "  /writers ");
    await click(q(view, "group-add"));
    expect(groups(view)).toEqual(["staff", "/writers"]);
    // The same one again is no second one.
    await type(q(view, "group-new"), "staff");
    await click(q(view, "group-add"));
    expect(groups(view)).toEqual(["staff", "/writers"]);
    await click(
      view.baseElement.querySelector('[data-company-group="staff"] button'),
    );
    await type(q(view, "owners-group"), "boss ");
    await click(q(view, `room="${ROOM.id}"`));
    await type(q(view, "level"), "readOnly");
    // Typed and not added: a save must not drop it.
    await type(q(view, "group-new"), "guests");
    await click(save(view));
    expect(sent()).toEqual([
      [
        "PUT",
        PATH,
        {
          version: "v1",
          allowedGroups: ["/writers", "guests"],
          ownersGroup: "boss",
          autoMembers: true,
          newMembers: {
            rooms: [ROOM.id],
            pack: MEMBER_PACK_PRESETS.readOnly,
          },
        },
      ],
    ]);
    view.unmount();
  });

  it("keeps an access level that this page cannot name", async () => {
    const pack = {
      areas: { tasks: "read" as const },
      agentCeiling: "chat" as const,
    };
    const view = await section({
      access: { ...ACCESS, newMembers: { rooms: [], pack } },
    });
    await click(q(view, "auto"));
    await click(save(view));
    expect(sent()).toEqual([
      [
        "PUT",
        PATH,
        { ...SAME, autoMembers: false, newMembers: { rooms: [], pack } },
      ],
    ]);
    view.unmount();
  });

  it("takes a group of the test as it came, and saves nothing by itself", async () => {
    const view = await section();
    const addGroup = { group: "isomux " };
    view.rerender(element({ addGroup }));
    await settle();
    expect(groups(view)).toEqual(["staff", "isomux "]);
    // Removed after that, it stays away.
    await click(
      view.baseElement.querySelector('[data-company-group="isomux "] button'),
    );
    view.rerender(element({ addGroup }));
    await settle();
    expect([groups(view), sent()]).toEqual([["staff"], []]);
    view.unmount();
  });

  it("says what the owner must know, only where it is so", async () => {
    const everyone = { ...ACCESS, allowedGroups: null };
    const room = { rooms: [ROOM.id], pack: null };
    const rows: [Partial<Props>, string[]][] = [
      [{}, ["no-rooms"]],
      [{ access: { ...ACCESS, newMembers: room } }, []],
      [{ access: { ...ACCESS, autoMembers: false } }, []],
      [
        { access: { ...everyone, newMembers: room }, issuer: ENTRA },
        ["assignment"],
      ],
      [{ access: { ...everyone, newMembers: room } }, []],
      [{ access: { ...ACCESS, newMembers: room }, issuer: ENTRA }, []],
      [
        { access: { ...ACCESS, newMembers: room, ownersGroup: "boss" } },
        ["owners"],
      ],
      [
        { access: { ...ACCESS, newMembers: room }, draftWaits: true },
        ["office-wide"],
      ],
    ];
    const seen: string[][] = [];
    for (const [props] of rows) {
      const view = await section(props);
      seen.push(notes(view) as string[]);
      view.unmount();
    }
    expect(seen).toEqual(rows.map(([, want]) => want));
  });

  it("sends no room that went away while the page was open", async () => {
    // No box shows it, so the owner could not take it out: 422 at each save.
    const view = await section({
      access: {
        ...ACCESS,
        newMembers: { ...ACCESS.newMembers, rooms: ["gone", ROOM.id] },
      },
    });
    await click(q(view, "auto"));
    await click(save(view));
    expect(sent()).toEqual([
      [
        "PUT",
        PATH,
        {
          ...SAME,
          autoMembers: false,
          newMembers: { ...ACCESS.newMembers, rooms: [ROOM.id] },
        },
      ],
    ]);
    view.unmount();
  });

  it("offers no groups at Google", async () => {
    const view = await section({
      access: { ...ACCESS, chosen: false, allowedGroups: null },
      issuer: GOOGLE,
    });
    expect([
      radio(view, "groups")?.disabled ?? true,
      there(view, "owners-group"),
    ]).toEqual([true, false]);
    await click(radio(view, "everyone"));
    expect(save(view)?.disabled).toBe(false);
    view.unmount();
  });
});

describe("a change that costs members their access", () => {
  it("is asked with its numbers, and goes out again only by the click", async () => {
    let saves = 0;
    const next = { enabled: true } as CompanySignInWire;
    setRoute((_method, path, body) => {
      if (path !== PATH) return undefined;
      if (!(body as { confirm?: unknown }).confirm) throw asks();
      return next;
    });
    const view = await section({ onSaved: () => void saves++ });
    await type(q(view, "group-new"), "stafff");
    await click(save(view));
    const text = q(view, "access-changes")?.textContent ?? "";
    expect([text.includes("3"), text.includes("1"), saves]).toEqual([
      true,
      true,
      0,
    ]);
    await click(q(view, "access-cancel"));
    expect([there(view, "access-changes"), sent().length]).toEqual([false, 1]);

    await click(save(view));
    await click(q(view, "access-confirm"));
    const body = { ...SAME, allowedGroups: ["staff", "stafff"] };
    expect(sent()).toEqual([
      ["PUT", PATH, body],
      ["PUT", PATH, body],
      ["PUT", PATH, { ...body, confirm: CHANGES }],
    ]);
    expect([there(view, "access-changes"), saves]).toEqual([false, 1]);
    view.unmount();
  });
});

describe("the card around it", () => {
  const PROVIDER = {
    issuer: OKTA,
    clientId: "office-client",
    domain: null,
    groupsClaim: "groups",
    secretEndsOn: null,
    secretSet: true,
  };
  const PASSED: CompanySignInTestWire = {
    ok: true,
    at: 1,
    name: "Ivy Admin",
    email: "ivy@acme.example",
    emailVerified: true,
    groups: ["isomux", "staff"],
    entry: "not_in_group",
    connected: false,
    offer: null,
  };
  const STATE: CompanySignInWire = {
    enabled: false,
    live: false,
    onHold: { members: 0, signInAgain: 0, you: null },
    failing: null,
    keptOwner: null,
    onlyCompany: false,
    withoutAccount: [],
    marked: [],
    enterpriseHint: false,
    redirectUri: "https://office.example.test/auth/company/callback",
    provider: PROVIDER,
    draft: null,
    blockers: [],
    test: null,
    access: ACCESS,
  };
  async function card(
    state: Partial<CompanySignInWire>,
    enable?: (body: unknown) => unknown,
    loading = false,
  ): Promise<View> {
    const office = { ...STATE, ...state };
    setRoute((_method, path, body) => {
      if (path === "/api/company-sign-in/enabled")
        return enable ? enable(body) : { ...office, enabled: true };
      if (path === "/api/company-sign-in/paused") return { members: [] };
      if (path !== "/api/company-sign-in") return undefined;
      return loading ? new Promise(() => {}) : office;
    });
    const view = render(
      onLanguage("en", createElement(CompanySignInCard), { rooms: [ROOM] }),
    );
    await settle();
    return view;
  }

  // Its place does not grow when the settings arrive (AGENTS.md, UI rules).
  it("has it from the start of the next visit, and it can be used once there is a provider", async () => {
    const usable = (view: View) =>
      there(view, "access") &&
      q(view, "auto")?.closest("fieldset:disabled") === null;
    const got: boolean[][] = [];
    for (const state of [
      { provider: null, blockers: ["provider_needed"] },
      { provider: null, draft: PROVIDER },
      {},
      null,
    ] as (Partial<CompanySignInWire> | null)[]) {
      const view = await card(state ?? {}, undefined, state === null);
      if (state?.blockers) await click(q(view, "set-up"));
      got.push([there(view, "access"), usable(view)]);
      view.unmount();
    }
    expect(got).toEqual([
      [true, false],
      [true, true],
      [true, true],
      [true, false],
    ]);
  });

  // MUTANT: a line is drawn only when the settings are there, and all below it
  // moves down.
  it("says at the switch what happens to a new person, and keeps its height while it loads", async () => {
    const lines = (view: View) =>
      q(view, "access")!.querySelectorAll("p").length;
    const says = (view: View) => [
      !!q(view, "auto-off")?.textContent,
      !!q(view, "enterprise-hint")?.textContent,
    ];
    // The visit before this one, so the place is known.
    (await card({})).unmount();
    const loading = await card({}, undefined, true);
    const height = lines(loading);
    expect(says(loading)).toEqual([false, false]);
    loading.unmount();
    for (const [autoMembers, enterpriseHint, want] of [
      [true, true, [false, true]],
      [true, false, [false, false]],
      [false, true, [true, false]],
      [false, false, [true, false]],
    ] as [boolean, boolean, boolean[]][]) {
      const view = await card({
        access: { ...ACCESS, autoMembers },
        enterpriseHint,
      });
      expect([autoMembers, enterpriseHint, ...says(view)]).toEqual([
        autoMembers,
        enterpriseHint,
        ...want,
      ]);
      expect([autoMembers, enterpriseHint, lines(view)]).toEqual([
        autoMembers,
        enterpriseHint,
        height,
      ]);
      // It goes with the click, before the save.
      await click(q(view, "auto"));
      expect(says(view)).toEqual([autoMembers, !autoMembers && enterpriseHint]);
      view.unmount();
    }
  });

  it("adds a group of the test by a click, and tells too many groups from none", async () => {
    const view = await card({ test: PASSED });
    expect(q(view, "test-entry")?.dataset.companyTestEntry).toBe(
      "not_in_group",
    );
    await click(q(view, 'test-group="isomux"'));
    expect(groups(view)).toEqual(["staff", "isomux"]);
    view.unmount();

    const lines: (string | undefined)[] = [];
    for (const named of ["too-many", []] as const) {
      const other = await card({
        test: { ...PASSED, groups: named as "too-many" | string[] },
      });
      lines.push(q(other, "test-no-groups")?.textContent ?? undefined);
      other.unmount();
    }
    expect(lines[0]).toBeTruthy();
    // None: mostly a claim that the provider does not send, so it is named.
    expect(lines[1]).toContain(PROVIDER.groupsClaim);
    expect(lines[0]).not.toBe(lines[1]);
  });

  it("asks the same question when the switch brings it", async () => {
    const view = await card({}, (body) => {
      if (!(body as { confirm?: unknown }).confirm) throw asks();
      return { ...STATE, enabled: true };
    });
    await click(q(view, "enable"));
    expect(q<HTMLInputElement>(view, "enable")?.checked).toBe(false);
    await click(q(view, "access-confirm"));
    expect(sent()).toEqual([
      ["PUT", "/api/company-sign-in/enabled", { enabled: true }],
      [
        "PUT",
        "/api/company-sign-in/enabled",
        { enabled: true, confirm: CHANGES },
      ],
    ]);
    expect(q<HTMLInputElement>(view, "enable")?.checked).toBe(true);
    view.unmount();
  });

  it("takes that question away when the owner changes what it was about", async () => {
    const view = await card({}, () => {
      throw asks();
    });
    await click(q(view, "enable"));
    expect(there(view, "access-changes")).toBe(true);
    // Not saved, so the switch waits, and its question with it.
    await click(q(view, "auto"));
    expect([
      there(view, "access-changes"),
      q<HTMLInputElement>(view, "enable")?.disabled,
      // The test leaves the page.
      q<HTMLButtonElement>(view, "test")?.disabled,
    ]).toEqual([false, true, true]);
    view.unmount();
  });

  it("shows all the values of another owner after 409 changed, the provider's too", async () => {
    const view = await card({});
    const issuer = "https://other.okta.com";
    setRoute((method, path) => {
      if (path === PATH) throw new ApiError(409, "changed", "x");
      if (path === "/api/company-sign-in/paused") return { members: [] };
      return method === "GET" && path === "/api/company-sign-in"
        ? {
            ...STATE,
            draft: { ...PROVIDER, issuer },
            access: { ...ACCESS, version: "v2", allowedGroups: ["theirs"] },
          }
        : undefined;
    });
    await click(q(view, "auto"));
    await click(save(view));
    // With the old address the next "Save and test" would undo their draft.
    expect([
      q<HTMLInputElement>(view, 'field="address"')?.value,
      groups(view),
      q<HTMLInputElement>(view, "auto")?.checked,
    ]).toEqual([issuer, ["theirs"], true]);
    view.unmount();
  });

  it("keeps what the owner typed for the provider when who can sign in is saved", async () => {
    const view = await card({});
    setRoute((_method, path) =>
      path === PATH
        ? {
            ...STATE,
            access: { ...ACCESS, version: "v2", autoMembers: false },
          }
        : undefined,
    );
    await type(q(view, 'field="clientId"'), "another");
    await click(q(view, "auto"));
    await click(save(view));
    expect([
      q<HTMLInputElement>(view, "auto")?.checked,
      save(view)?.disabled,
      q<HTMLInputElement>(view, 'field="clientId"')?.value,
    ]).toEqual([false, true, "another"]);
    view.unmount();
  });
});
