// The company account of a member in Settings (task ab6183d8): You, Sign-in, and
// a member's page for an owner.
//
// What this freezes:
//   - a hidden feature draws nothing and asks for nothing;
//   - in an office that uses it, the section keeps its place while it loads;
//   - a click connects the account that the page named, and Cancel none;
//   - only an owner can disconnect, and only with a second click.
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
  CompanyAccountRes,
  CompanyNoticeWire,
} from "../../shared/contract-shapes.ts";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { ApiError, setApiShim } = await import("../api.ts");
const { CompanyAccountSection } = await import("./CompanyAccountSection.tsx");
const { NewDevicePane } = await import("./MyDevicesPane.tsx");
const { _testSetCompanySignInReady } =
  await import("../../shared/company-sign-in.ts");
const { onLanguage, stateWithSelfUser } =
  await import("../test-support/language-fixture.tsx");
const { apiCalls, click, mount, resetDrillIn, setRoute, settle, writes } =
  await import("../test-support/drill-in-fixture.tsx");
type View = Awaited<ReturnType<typeof mount>>;

const AT_PROVIDER = "https://acme.okta.com/authorize?state=s";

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
const sent = () => writes().map((c) => [c.method, c.path, c.body ?? null]);

let account: CompanyAccountRes;
let onlyWayIn: boolean | null = null;
async function memberPage(
  state: Partial<CompanyAccountRes>,
  who: "own" | "owner-own" | "owner-other" = "own",
  notice?: CompanyNoticeWire,
): Promise<View> {
  account = {
    available: true,
    connected: false,
    email: null,
    connectedAt: null,
    earlier: false,
    offered: null,
    roleByGroup: false,
    ...state,
  };
  setRoute((method, path) => {
    if (path.endsWith("/company-account/connect")) return { url: AT_PROVIDER };
    if (path.endsWith("/company-account/confirm")) {
      account = {
        ...account,
        connected: true,
        email: account.offered!.email,
        offered: null,
      };
      return null;
    }
    if (!path.endsWith("/company-account")) return undefined;
    if (method === "DELETE") {
      account = { ...account, connected: false, email: null };
      return null;
    }
    return account;
  });
  const own = who !== "owner-other";
  const view = render(
    onLanguage(
      "en",
      createElement(CompanyAccountSection, {
        username: own ? "Tester" : "Stephen",
        isMe: own,
        viewerIsOwner: who !== "own",
        onOnlyWayIn: (only: boolean) => void (onlyWayIn = only),
      }),
      {
        sessionContext: {
          ...stateWithSelfUser("en").sessionContext!,
          companyNotice: notice,
        },
      },
    ),
  );
  await settle();
  return view;
}
const state = (view: View) =>
  find(view, "account-state")?.dataset.companyAccountState ?? null;
const OFFER = {
  id: "offer-7",
  name: "Anna Kim",
  email: "anna@acme.example",
  losesOwner: false,
};

describe("while the feature is hidden", () => {
  // MUTANT: the card draws, asks, and goes on the 404. Everything below it
  // then jumps up, and every owner sees a feature that is not there.
  it("draws nothing and asks for nothing, on the owner's page and on a member's", async () => {
    _testSetCompanySignInReady(false);
    const asked: string[] = [];
    setRoute(async (_method, path) => {
      if (!path.includes("/company-")) return undefined;
      asked.push(path);
      await new Promise(() => {});
    });
    for (const initialTarget of [
      { kind: "section", section: "signIn" },
      { kind: "self", part: "signIn" },
    ]) {
      const view = await mount({ initialTarget });
      expect([there(view, "sign-in"), there(view, "account")]).toEqual([
        false,
        false,
      ]);
      view.unmount();
    }
    expect(asked).toEqual([]);
  });
});

describe("its place in Settings", () => {
  it("is You, Sign-in, and for an owner each member's Sign-in", async () => {
    setRoute((_method, path) =>
      path.endsWith("/company-account")
        ? {
            available: true,
            connected: path.includes("/Stephen/"),
            email: null,
            connectedAt: null,
            offered: null,
          }
        : undefined,
    );
    for (const [initialTarget, want] of [
      [{ kind: "self", part: "signIn" }, "none"],
      [{ kind: "user", id: "u2", part: "signIn" }, "connected"],
    ] as const) {
      const view = await mount({ initialTarget });
      expect([want, state(view)]).toEqual([want, want]);
      // Not for the owner's own click on somebody else's page.
      expect(there(view, "account-connect")).toBe(want === "none");
      view.unmount();
    }
  });
});

describe("while the account loads", () => {
  // Which elements stand in the section, without their text.
  const shape = (view: View) =>
    [...(find(view, "account")?.querySelectorAll("h5, p, button") ?? [])].map(
      (el) => el.tagName,
    );
  async function held(companySignIn: boolean | undefined, isMe = true) {
    const answer = Promise.withResolvers<unknown>();
    setRoute((_method, path) =>
      path.endsWith("/company-account") ? answer.promise : undefined,
    );
    const view = render(
      onLanguage(
        "en",
        createElement(CompanyAccountSection, {
          username: isMe ? "Tester" : "Stephen",
          isMe,
          viewerIsOwner: !isMe,
          onOnlyWayIn: () => {},
        }),
        {
          sessionContext: {
            userId: "tester",
            username: "Tester",
            role: isMe ? "member" : "owner",
            currentSessionPrefix: "00000000",
            connectionId: "c1",
            companySignIn,
          },
        },
      ),
    );
    await settle();
    const arrive = async (next: Partial<CompanyAccountRes> | Error) => {
      if (next instanceof Error) answer.reject(next);
      else
        answer.resolve({
          available: true,
          connected: false,
          email: null,
          connectedAt: null,
          offered: null,
          ...next,
        });
      await settle();
    };
    return { view, arrive };
  }

  // MUTANT: nothing is drawn until the answer. All below it then moves down.
  it("the section stands there, and its button waits", async () => {
    for (const isMe of [true, false]) {
      const { view, arrive } = await held(true, isMe);
      expect([isMe, state(view)]).toEqual([isMe, "loading"]);
      const before = shape(view);
      // Nobody can click before the page knows whether an account is there.
      expect(button(view, "account-connect")?.disabled).toBe(
        isMe ? true : undefined,
      );
      await arrive({});
      expect([isMe, state(view)]).toEqual([isMe, "none"]);
      expect(shape(view)).toEqual(before);
      expect(button(view, "account-connect")?.disabled).toBe(
        isMe ? false : undefined,
      );
      view.unmount();
    }
  });

  it("an answer that fails takes the button's place, and the section stays", async () => {
    const { view, arrive } = await held(true);
    await arrive(new ApiError(503, "records_unreadable", "fixture: damaged"));
    expect(there(view, "account")).toBe(true);
    expect(there(view, "account-connect")).toBe(false);
    expect(
      find(view, "account")?.querySelector('[role="status"]')?.textContent,
    ).toBeTruthy();
    view.unmount();
  });

  it("an office without company sign-in shows no place for it", async () => {
    for (const next of [
      { available: false },
      new ApiError(503, "records_unreadable", "fixture: damaged"),
    ]) {
      const { view, arrive } = await held(undefined);
      expect(there(view, "account")).toBe(false);
      await arrive(next);
      expect(there(view, "account")).toBe(false);
      view.unmount();
    }
  });
});

describe("a member's company account", () => {
  it("connects by the way to the provider, and then only by a click on the named account", async () => {
    let view = await memberPage({});
    expect(state(view)).toBe("none");
    await click(button(view, "account-connect"));
    expect(assign.mock.calls).toEqual([[AT_PROVIDER]]);
    view.unmount();

    // Back from the provider.
    resetDrillIn();
    view = await memberPage({ offered: OFFER });
    const text = find(view, "offer")?.textContent ?? "";
    // The account and the member: on a shared computer either can be another.
    for (const part of [OFFER.name, OFFER.email, "Tester"])
      expect(text).toContain(part);
    expect(writes()).toEqual([]);
    await click(button(view, "offer-connect"));
    expect(sent()).toEqual([
      [
        "POST",
        "/api/users/Tester/company-account/confirm",
        { offer: "offer-7" },
      ],
    ]);
    expect([state(view), there(view, "offer")]).toEqual(["connected", false]);
    view.unmount();
  });

  it("says it before the click when the click costs an owner the role", async () => {
    for (const losesOwner of [true, false]) {
      const view = await memberPage(
        { offered: { ...OFFER, losesOwner } },
        "owner-own",
      );
      expect([losesOwner, there(view, "loses-owner")]).toEqual([
        losesOwner,
        losesOwner,
      ]);
      expect(there(view, "offer-connect")).toBe(true);
      view.unmount();
    }
  });

  it("connects nothing on Cancel", async () => {
    const view = await memberPage({ offered: OFFER });
    await click(button(view, "offer-cancel"));
    expect(there(view, "offer")).toBe(false);
    expect(state(view)).toBe("none");
    expect(writes()).toEqual([]);
    view.unmount();
  });

  it("reads the offer again after a refusal, so a dead one goes", async () => {
    const view = await memberPage({ offered: OFFER });
    setRoute((_method, path) => {
      if (path.endsWith("/confirm"))
        throw new ApiError(409, "not_offered", "fixture: not offered");
      return path.endsWith("/company-account")
        ? { ...account, offered: null }
        : undefined;
    });
    await click(button(view, "offer-connect"));
    expect(there(view, "offer")).toBe(false);
    expect(state(view)).toBe("none");
    expect(find(view, "account")?.textContent).toContain(
      "fixture: not offered",
    );
    view.unmount();
  });

  it("is disconnected only by an owner, and only with a second click", async () => {
    const connected = { connected: true, email: "anna@acme.example" };
    let view = await memberPage(connected, "own");
    expect(state(view)).toBe("connected");
    expect(there(view, "account-disconnect")).toBe(false);
    view.unmount();

    for (const [who, name] of [
      ["owner-own", "Tester"],
      ["owner-other", "Stephen"],
    ] as const) {
      resetDrillIn();
      view = await memberPage(connected, who);
      await click(button(view, "account-disconnect"));
      expect([who, sent()]).toEqual([who, []]);
      await click(button(view, "account-disconnect"));
      expect([who, sent()]).toEqual([
        who,
        [["DELETE", `/api/users/${name}/company-account`, null]],
      ]);
      expect(state(view)).toBe("none");
      view.unmount();
    }
  });

  // The account of an earlier provider goes only when the new one is there.
  it("of an earlier provider offers the new one to the member alone", async () => {
    const earlier = { connected: true, email: OFFER.email, earlier: true };
    let view = await memberPage(earlier);
    expect(state(view)).toBe("earlier");
    expect(find(view, "account")?.textContent).toContain(OFFER.email);
    await click(button(view, "account-connect"));
    expect(assign.mock.calls).toEqual([[AT_PROVIDER]]);
    view.unmount();

    // Back from the provider: the offer, with the old account still connected.
    resetDrillIn();
    view = await memberPage({ ...earlier, offered: OFFER });
    await click(button(view, "offer-connect"));
    expect(sent()).toEqual([
      [
        "POST",
        "/api/users/Tester/company-account/confirm",
        { offer: "offer-7" },
      ],
    ]);
    view.unmount();

    view = await memberPage(earlier, "owner-other");
    expect(state(view)).toBe("earlier");
    expect(there(view, "account-connect")).toBe(false);
    view.unmount();
  });

  it("says when the member must sign in again, on their own page only", async () => {
    const connected = { connected: true, email: OFFER.email };
    const notice = {
      kind: "sign-in-again",
      at: Date.UTC(2030, 4, 17, 12),
    } as const;
    let view = await memberPage(connected, "owner-own", notice);
    const link = find(view, "account-again");
    expect(link?.getAttribute("href")).toStartWith("/auth/company?next=");
    expect(find(view, "account")?.textContent).toContain("17");
    view.unmount();
    for (const [who, other] of [
      // The notice is the owner's, and the page is Stephen's.
      ["owner-other", notice],
      ["own", undefined],
      ["own", { ...notice, kind: "take-new-values" }],
    ] as const) {
      view = await memberPage(connected, who, other);
      expect([who, there(view, "account-again")]).toEqual([who, false]);
      view.unmount();
    }
  });

  it("is never connected by an owner for somebody else", async () => {
    const view = await memberPage({ offered: OFFER }, "owner-other");
    expect(state(view)).toBe("none");
    expect([there(view, "account-connect"), there(view, "offer")]).toEqual([
      false,
      false,
    ]);
    view.unmount();
  });

  it("shows only where it matters: company sign-in is on, or an account is there", async () => {
    let view = await memberPage({ available: false });
    expect(there(view, "account")).toBe(false);
    view.unmount();
    // Only while it is on, the account is the one way in.
    for (const available of [false, true]) {
      view = await memberPage({ available, connected: true });
      expect([state(view), onlyWayIn]).toEqual(["connected", available]);
      view.unmount();
    }
  });

  it("makes New device name the office's address, not an error", async () => {
    setRoute((method, path) => {
      if (method === "POST" && path === "/api/invites/self")
        throw new ApiError(409, "company_account_only", "fixture: only");
      return undefined;
    });
    const view = render(onLanguage("en", createElement(NewDevicePane)));
    await settle();
    expect(
      view.baseElement.querySelector("[data-new-device-company]")?.textContent,
    ).toContain(window.location.origin);
    expect(view.baseElement.textContent).not.toContain("fixture: only");
    expect(
      apiCalls().filter((c) => c.path === "/api/invites/self").length,
    ).toBe(1);
    view.unmount();
  });
});
