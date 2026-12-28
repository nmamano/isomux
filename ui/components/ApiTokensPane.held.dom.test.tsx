// Integrations > API tokens keeps its layout while the member's own token list
// loads (task 23f88919, the UI rule in AGENTS.md): before GET
// /api/me/api-tokens answers, the list draws as many blank token cards as it
// showed when it last loaded on this device (stored per member name, the signed-in
// member's), or the one Loading line for none, with Copy and Revoke disabled.
//
// happy-dom lays nothing out: blockShape compares the block and control tree
// drawn while the read waits with the tree drawn once it answered. GET
// /api/me/rooms answers at once, so only the token list differs.
//
// Seam: ApiTokensPane under the store state (the signed-in member's name comes
// from sessionContext), over setApiShim. The stored count is read and written
// through device-settings.

import { afterAll, afterEach, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import { blockShape, heldControls } from "../test-support/held-shape.ts";

setUpDomTestFile();

const { act, cleanup, fireEvent, render } =
  await import("@testing-library/react");
const { createElement } = await import("react");
const { ApiTokensPane } = await import("./ApiTokensPane.tsx");
const { onLanguage, stateWithSelfUser } =
  await import("../test-support/language-fixture.tsx");
const { setApiShim } = await import("../api.ts");
const { getApiTokensHeldCount, setApiTokensHeldCount } =
  await import("../device-settings.ts");
const { translatorFor } = await import("../../shared/i18n/translate.ts");
type ApiTokenWire = import("../../shared/contract-shapes.ts").ApiTokenWire;

const en = translatorFor("en");
const loading = en.t("common.loading");
// The held count is stored under the signed-in member's name.
const SELF = stateWithSelfUser(null).sessionContext!.username;

function token(id: string): ApiTokenWire {
  return {
    id,
    name: `token ${id}`,
    tokenPrefix: "isomux_pat_abcdefgh",
    createdAt: 1_000,
    expiresAt: null,
    lastUsedAt: null,
  };
}
const tokens = (n: number) =>
  Array.from({ length: n }, (_, i) => token(`t${i}`));

// Each GET of the list waits until `answer` or `fail` settles it. DELETE and
// POST are recorded and succeed; GET /api/me/rooms answers at once.
let sent: string[] = [];
function serve(list: ApiTokenWire[]) {
  const reads: {
    resolve: (v: { apiTokens: ApiTokenWire[] }) => void;
    reject: (e: Error) => void;
  }[] = [];
  setApiShim(async (method, path) => {
    if (method === "GET" && path === "/api/me/api-tokens")
      return new Promise((resolve, reject) => reads.push({ resolve, reject }));
    if (path === "/api/me/rooms") return { rooms: [] };
    sent.push(`${method} ${path}`);
    if (method === "POST" && path === "/api/me/api-tokens")
      return { token: "isomux_pat_new", apiToken: token("new") };
    return undefined;
  });
  return {
    pending: () => reads.length,
    answer: async () => {
      await act(async () => reads.shift()!.resolve({ apiTokens: list }));
      await settle();
    },
    fail: async () => {
      await act(async () => reads.shift()!.reject(new Error("network down")));
      await settle();
    },
  };
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function mount(over: Record<string, unknown> = {}) {
  const view = render(
    onLanguage("en", createElement(ApiTokensPane), over as never),
  );
  await settle();
  return view.container;
}

const busy = (root: Element) =>
  root.querySelectorAll('[aria-busy="true"]').length;
const cards = (root: Element) => root.querySelectorAll("[data-api-token]");

async function click(el: Element) {
  await act(async () => {
    fireEvent.click(el);
  });
}

beforeEach(() => {
  window.localStorage.clear();
  sent = [];
});
afterEach(() => cleanup());
afterAll(() => setApiShim(null));

// null: this device never loaded the list.
for (const stored of [null, 0, 2]) {
  it(`holds the shape of the last load (${stored ?? "first visit"})`, async () => {
    const n = stored ?? 0;
    if (stored !== null) setApiTokensHeldCount(SELF, stored);
    const read = serve(tokens(n));
    const root = await mount();

    expect(read.pending()).toBe(1);
    expect(cards(root).length).toBe(0);
    expect(root.textContent).toContain(loading);
    // Copy (the ID) and Revoke on each held card.
    const held = heldControls(root);
    expect(held.length).toBe(2 * n);
    expect(held.every((c) => (c as HTMLButtonElement).disabled)).toBe(true);
    if (n > 0) expect(busy(root)).toBe(1);
    const shape = blockShape(root);

    await read.answer();
    expect(cards(root).length).toBe(n);
    expect(root.textContent).not.toContain(loading);
    expect(busy(root)).toBe(0);
    expect(blockShape(root)).toBe(shape);
  });
}

it("a held card's buttons send nothing", async () => {
  setApiTokensHeldCount(SELF, 2);
  const read = serve(tokens(2));
  const root = await mount();
  const buttons = heldControls(root);
  expect(buttons.length).toBe(4);
  // Revoke asks first: two clicks would send it on a real card.
  for (const button of buttons) for (let i = 0; i < 2; i++) await click(button);
  await settle();
  expect(sent).toEqual([]);
  expect(read.pending()).toBe(1);
});

it("stores the count of each load, revoke and create, for the signed-in member", async () => {
  setApiTokensHeldCount(SELF, 5);
  setApiTokensHeldCount("Zed", 4);
  const read = serve(tokens(3));
  const root = await mount();
  expect(getApiTokensHeldCount(SELF)).toBe(5);
  await read.answer();
  expect(getApiTokensHeldCount(SELF)).toBe(3);

  const revoke = root.querySelector<HTMLButtonElement>(
    '[data-api-token="t0"] button:not(.copy-btn)',
  )!;
  await click(revoke);
  await click(revoke);
  await settle();
  expect(sent).toEqual(["DELETE /api/me/api-tokens/t0"]);
  expect(cards(root).length).toBe(2);
  expect(getApiTokensHeldCount(SELF)).toBe(2);

  await act(async () => {
    fireEvent.change(root.querySelector('[data-testid="api-token-name"]')!, {
      target: { value: "Script" },
    });
  });
  await click(root.querySelector('[data-testid="api-token-create"]')!);
  await settle();
  expect(sent).toContain("POST /api/me/api-tokens");
  expect(cards(root).length).toBe(3);
  expect(getApiTokensHeldCount(SELF)).toBe(3);
  expect(getApiTokensHeldCount("Zed")).toBe(4);
});

it("with no signed-in member it draws the one Loading line and stores nothing", async () => {
  // A count stored for a member must not be drawn when nobody is signed in.
  setApiTokensHeldCount(SELF, 2);
  const read = serve(tokens(2));
  const root = await mount({
    sessionContext: null,
    hasReceivedInitialState: true,
  });
  expect(heldControls(root).length).toBe(0);
  expect(root.textContent).toContain(loading);
  await read.answer();
  expect(cards(root).length).toBe(2);
  expect(getApiTokensHeldCount(SELF)).toBe(2);
  for (const id of ["null", "undefined", ""])
    expect(getApiTokensHeldCount(id)).toBe(0);
});

// A cold load (task 482193cb): with one known member the count is theirs; with
// two it would be a guess.
it("before the session arrives it holds the rows of the only member this device knows", async () => {
  const early = { sessionContext: null, hasReceivedInitialState: false };
  setApiTokensHeldCount(SELF, 2);
  serve(tokens(2));
  expect(heldControls(await mount(early)).length).toBe(4);
  cleanup();

  setApiTokensHeldCount("Zed", 4);
  serve(tokens(2));
  expect(heldControls(await mount(early)).length).toBe(0);
});

it("a failed first read drops the held cards, shows the error and keeps the stored count", async () => {
  setApiTokensHeldCount(SELF, 2);
  const read = serve(tokens(2));
  const root = await mount();
  expect(heldControls(root).length).toBe(4);
  await read.fail();

  expect(root.textContent).toContain(en.t("settings.apiTokens.loadFailed"));
  expect(root.textContent).not.toContain(loading);
  expect(busy(root)).toBe(0);
  expect(cards(root).length).toBe(0);
  expect(getApiTokensHeldCount(SELF)).toBe(2);
});
