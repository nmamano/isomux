// A provider-remove ask's card (task e45ae707): which credential goes, and
// what the member's agents sign in with next, from one read of their
// accounts. The button waits for that read and asks again before it runs.
// The rule itself is providerRemovalEffect (provider-use.test.ts).
import { afterAll, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, waitFor } = await import("@testing-library/react");
const { setApiShim, ApiError } = await import("../api.ts");
const { setShim, connect } = await import("../ws.ts");
const { memberAsk, mount, seeded } =
  await import("../test-support/ask-action-fixture.tsx");
const { en } = await import("../../shared/i18n/en.ts");
type Wire = import("../../shared/types.ts").ProviderAccountWire;

setShim(() => {});
afterAll(() => {
  connect(
    () => {},
    () => {},
  );
  setShim(null);
});

const ID = "prov0001";
const ACCOUNTS = "/api/me/provider-accounts";

let posts: [path: string, body: unknown][] = [];
let gets: string[] = [];
let accounts: () => unknown = () => ({ accounts: [] });
beforeEach(() => {
  posts = [];
  gets = [];
  setApiShim(async (method, path, body) => {
    if (method !== "GET") {
      posts.push([`${method} ${path}`, body]);
      return undefined;
    }
    gets.push(path);
    return path === ACCOUNTS ? accounts() : undefined;
  });
});
afterAll(() => setApiShim(null));

const wire = (
  scope: Wire["scope"],
  over: Partial<Wire> = {},
  provider: Wire["provider"] = "claude",
): Wire => ({
  provider,
  scope,
  accountStatus: "connected",
  loginStatus: "idle",
  canBrowserLogin: true,
  ...over,
});
const answer = (...wires: Wire[]) => {
  accounts = () => ({
    accounts: [wire("office", { effective: true }, "codex"), ...wires],
  });
};
const step = (credential: string, scope = "personal") => ({
  kind: "provider-remove",
  provider: "claude",
  credential,
  scope,
});

// The card as Morgan (u1) sees it; `memberUserId` is who the ask is for.
async function card(s: Record<string, unknown>, memberUserId = "u1") {
  const m = await mount([{ ...memberAsk(ID, s), memberUserId } as never]);
  await act(async () => {
    seeded({
      type: "session_context",
      context: {
        userId: "u1",
        username: "Morgan",
        role: "owner",
        currentSessionPrefix: "abcd1234",
      },
    } as never);
  });
  const line = () =>
    m.block(ID)!.querySelector<HTMLElement>("[data-ask-action-effect]");
  return {
    view: m.view,
    block: () => m.block(ID)!,
    apply: () => m.apply(ID),
    effect: () => line()?.dataset.askActionEffect,
    line: () => line()?.textContent?.trim() ?? "",
  };
}

it.each([
  ["moves", "sign-in", [wire("personal", { effective: true }), wire("office")]],
  [
    "unused",
    "sign-in",
    [wire("personal", { effective: true, apiKey: true }), wire("office")],
  ],
  [
    "none",
    "sign-in",
    [
      wire("personal", { effective: true }),
      wire("office", { accountStatus: "not_connected" }),
    ],
  ],
  ["unknown", "sign-in", [wire("personal"), wire("office")]],
] as [string, string, Wire[]][])(
  "says what the agents do next: %s; the button asks again before it runs",
  async (effect, credential, wires) => {
    answer(...wires);
    const { view, block, apply, ...c } = await card(step(credential));
    await waitFor(() => expect(c.effect()).toBe(effect));
    expect(c.line()).not.toBe("");
    expect(block().dataset.askActionProvider).toBe("claude");
    expect(block().querySelector("[data-ask-action-others]") === null).toBe(
      true,
    );
    expect(apply()!.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(apply()!);
    });
    expect(posts.length).toBe(0);
    expect(apply()!.hasAttribute("data-ask-action-confirm")).toBe(true);
    await act(async () => {
      fireEvent.click(apply()!);
    });
    expect(posts).toEqual([[`POST /api/asks/${ID}/action`, undefined]]);
    view.unmount();
  },
);

it("tells the next credential apart: the member's own key, the office's sign-in", async () => {
  answer(
    wire("personal", {
      effective: true,
      apiKey: true,
      cloud: { name: "bedrock", region: "us-west-2", from: "entry" },
    }),
    wire("office"),
  );
  const own = await card(step("cloud"));
  await waitFor(() => expect(own.effect()).toBe("moves"));
  const toOwnKey = own.line();
  own.view.unmount();
  answer(wire("personal", { effective: true }), wire("office"));
  const office = await card(step("sign-in"));
  await waitFor(() => expect(office.effect()).toBe("moves"));
  expect(office.line()).not.toBe(toOwnKey);
  office.view.unmount();
});

it("an office credential also says that other members' agents can lose it", async () => {
  answer(wire("personal", { effective: true }), wire("office"));
  const { view, block, ...c } = await card(step("sign-in", "office"));
  await waitFor(() => expect(c.effect()).toBe("unused"));
  const others = block().querySelector("[data-ask-action-others]");
  expect((others?.textContent ?? "").trim()).not.toBe("");
  view.unmount();
});

it("keeps the page's sign-out warning for a sign-in in the member's own folder, and has none for a key", async () => {
  const warning = en["settings.signIn.directoryWarning"];
  answer(
    wire("personal", {
      effective: true,
      explicitDirectory: true,
      apiKey: true,
    }),
    wire("office"),
  );
  const signOut = await card(step("sign-in"));
  await waitFor(() => expect(signOut.effect()).toBe("unused"));
  expect(signOut.block().textContent!.includes(warning)).toBe(true);
  signOut.view.unmount();
  const key = await card(step("api-key"));
  await waitFor(() => expect(key.effect()).toBe("moves"));
  expect(key.block().textContent!.includes(warning)).toBe(false);
  key.view.unmount();
});

it("waits for the read; one that fails makes no claim, and the button works", async () => {
  let fail: (err: unknown) => void = () => {};
  accounts = () => new Promise((_, reject) => (fail = reject));
  const { view, apply, ...c } = await card(step("api-key"));
  await waitFor(() => expect(gets).toContain(ACCOUNTS));
  expect(apply()!.disabled).toBe(true);
  await act(async () => fail(new ApiError(500, "internal", "No.")));
  await waitFor(() => expect(c.effect()).toBe("unknown"));
  expect(apply()!.disabled).toBe(false);
  view.unmount();
});

it("another member's ask reads none of the viewer's accounts and has no button", async () => {
  answer(wire("personal", { effective: true }), wire("office"));
  const { view, block, apply } = await card(step("sign-in"), "u2");
  await act(() => new Promise<void>((r) => setTimeout(r, 20)));
  expect(block().dataset.askActionProvider).toBe("claude");
  expect(gets.includes(ACCOUNTS)).toBe(false);
  expect(apply() === null).toBe(true);
  view.unmount();
});
