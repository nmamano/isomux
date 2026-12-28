// A member's Sign-in part keeps its layout while their API token list loads
// (task 23f88919, the UI rule in AGENTS.md): before GET
// /api/users/:username/api-tokens answers, the part draws as many blank token
// cards as the list showed when it last loaded on this device (stored per
// member name), or the one Loading line for none, with Revoke disabled.
//
// happy-dom lays nothing out: blockShape compares the block and control tree
// of the part body drawn while the read waits with the tree drawn once it
// answered. Every other read of the part answers at once, so only the token
// list differs between the two.
//
// Seam: the real Settings page opened on the member's Sign-in part, over
// setApiShim. The stored count is read and written through device-settings.

import { afterAll, afterEach, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import { blockShape, heldControls } from "../test-support/held-shape.ts";

setUpDomTestFile();

const { act, cleanup, fireEvent, render } =
  await import("@testing-library/react");
const { settingsAt } = await import("../test-support/settings-item.tsx");
const { onLanguage, selfUserRecord } =
  await import("../test-support/language-fixture.tsx");
const { setApiShim } = await import("../api.ts");
const { getApiTokensHeldCount, setApiTokensHeldCount } =
  await import("../device-settings.ts");
const { translatorFor } = await import("../../shared/i18n/translate.ts");
type ApiTokenWire = import("../../shared/contract-shapes.ts").ApiTokenWire;

const en = translatorFor("en");
const loading = en.t("common.loading");

const BETH_ID = "u2";
// The held count is stored under the member's name.
const BETH = "Beth";
const beth = {
  ...selfUserRecord(null),
  id: BETH_ID,
  name: BETH,
  role: "member",
};
const self = selfUserRecord(null);

function tokens(n: number): ApiTokenWire[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `b${i}`,
    name: `Beth token ${i}`,
    tokenPrefix: "isomux_pat_abcdefgh",
    createdAt: 1_000,
    expiresAt: null,
    lastUsedAt: null,
  }));
}

// Each GET of Beth's list waits until `answer` or `fail` settles it. DELETEs
// are recorded and succeed; every other read answers at once.
let deletes: string[] = [];
function serve(list: ApiTokenWire[]) {
  const reads: {
    resolve: (v: { apiTokens: ApiTokenWire[] }) => void;
    reject: (e: Error) => void;
  }[] = [];
  setApiShim(async (method, path) => {
    if (method === "GET" && path === "/api/users/Beth/api-tokens")
      return new Promise((resolve, reject) => reads.push({ resolve, reject }));
    if (method === "DELETE" && path.startsWith("/api/users/Beth/api-tokens/")) {
      deletes.push(path);
      return undefined;
    }
    if (path === "/api/me/rooms") return { rooms: [] };
    // The other reads the member's settings page makes on mount.
    if (path.startsWith("/api/memory"))
      return { text: "", version: "0", size: 0, cap: 4000 };
    if (path.startsWith("/api/me/provider-accounts")) return { accounts: [] };
    if (path.endsWith("/env/names")) return { names: [], providers: [] };
    return {};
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

async function mount() {
  const view = render(
    onLanguage(
      "en",
      settingsAt({ kind: "user", id: BETH_ID, part: "signIn" }),
      {
        users: new Map([
          [self.name.toLowerCase(), self],
          [beth.name.toLowerCase(), beth],
        ]) as never,
        hasReceivedInitialState: true,
      },
    ),
  );
  await settle();
  const body = view.container.querySelector<HTMLElement>(
    '[data-settings-part-body="signIn"]',
  );
  expect(body).not.toBeNull();
  return body!;
}

const busy = (root: Element) =>
  root.querySelectorAll('[aria-busy="true"]').length;
const cards = (root: Element) => root.querySelectorAll("[data-api-token]");

beforeEach(() => {
  window.localStorage.clear();
  deletes = [];
});
afterEach(() => cleanup());
afterAll(() => setApiShim(null));

// null: this device never loaded Beth's list.
for (const stored of [null, 0, 2]) {
  it(`holds the shape of the last load (${stored ?? "first visit"})`, async () => {
    const n = stored ?? 0;
    if (stored !== null) setApiTokensHeldCount(BETH, stored);
    const read = serve(tokens(n));
    const body = await mount();

    // The condition: the list read is out, and nothing real is drawn.
    expect(read.pending()).toBe(1);
    expect(cards(body).length).toBe(0);
    expect(body.textContent).toContain(loading);
    // Copy (the ID) and Revoke per held card, disabled, inside the busy part.
    const held = heldControls(body);
    expect(held.length).toBe(2 * n);
    expect(held.every((c) => (c as HTMLButtonElement).disabled)).toBe(true);
    if (n > 0) expect(busy(body)).toBe(1);
    const shape = blockShape(body);

    await read.answer();
    expect(cards(body).length).toBe(n);
    expect(body.textContent).not.toContain(loading);
    expect(busy(body)).toBe(0);
    expect(blockShape(body)).toBe(shape);
  });
}

it("a held card's buttons send nothing", async () => {
  setApiTokensHeldCount(BETH, 2);
  const read = serve(tokens(2));
  const body = await mount();
  const buttons = heldControls(body);
  expect(buttons.length).toBe(4);
  // Revoke asks first: two clicks would send it on a real card.
  for (const button of buttons)
    for (let i = 0; i < 2; i++)
      await act(async () => {
        fireEvent.click(button);
      });
  await settle();
  expect(deletes).toEqual([]);
  expect(read.pending()).toBe(1);
});

it("stores the count of each load and each revoke, for this member's name", async () => {
  setApiTokensHeldCount(BETH, 5);
  setApiTokensHeldCount("Zed", 4);
  const read = serve(tokens(3));
  const body = await mount();
  // While held, the stored count stays what the last load left.
  expect(getApiTokensHeldCount(BETH)).toBe(5);
  await read.answer();
  expect(cards(body).length).toBe(3);
  expect(getApiTokensHeldCount(BETH)).toBe(3);

  const revoke = body.querySelector<HTMLButtonElement>(
    '[data-api-token="b0"] button:not(.copy-btn)',
  )!;
  for (let i = 0; i < 2; i++)
    await act(async () => {
      fireEvent.click(revoke);
    });
  await settle();
  expect(deletes).toEqual(["/api/users/Beth/api-tokens/b0"]);
  expect(cards(body).length).toBe(2);
  expect(getApiTokensHeldCount(BETH)).toBe(2);
  // Another member's count is not touched.
  expect(getApiTokensHeldCount("Zed")).toBe(4);
});

it("a failed first read drops the held cards, shows the error and keeps the stored count", async () => {
  setApiTokensHeldCount(BETH, 2);
  const read = serve(tokens(2));
  const body = await mount();
  expect(heldControls(body).length).toBe(4);
  await read.fail();

  expect(body.textContent).toContain(en.t("settings.apiTokens.loadFailed"));
  expect(body.textContent).not.toContain(loading);
  expect(busy(body)).toBe(0);
  expect(cards(body).length).toBe(0);
  expect(getApiTokensHeldCount(BETH)).toBe(2);
});
