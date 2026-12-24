// Remove API key, Remove Bedrock and Remove Vertex AI ask "Confirm?" before
// they run (task 2a79ac51, AGENTS.md "UI rules"): a removed value cannot be
// read back. The confirm belongs to the entry the member saw, so it ends when
// that entry goes or another takes its place. What ends an armed confirm on a
// button that stays (blur, Escape) is useConfirmStep's own test.
//
// happy-dom lays nothing out: a button keeps its width when it lays out the
// same texts, shown or not, in both states.

import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import type {
  ProviderAccountScope,
  ProviderAccountWire,
} from "../../shared/types.ts";

setUpDomTestFile();
const { act, cleanup, fireEvent, render } =
  await import("@testing-library/react");
const { createElement } = await import("react");
const { ProviderSignInCard } = await import("./ProviderSignInCard.tsx");
const { setApiShim } = await import("../api.ts");
const { translatorFor } = await import("../../shared/i18n/translate.ts");
const confirmName = translatorFor("en").t("common.confirmQuestion");

let calls: { method: string; path: string; body: unknown }[] = [];
const record = () => {
  calls = [];
  setApiShim(async (method, path, body) => {
    calls.push({ method, path, body });
    return { accounts: [] };
  });
};
afterEach(() => {
  cleanup();
  setApiShim(null);
  window.localStorage.clear();
});
afterAll(() => setApiShim(null));

type Provider = "claude" | "codex";
type Entry = Partial<ProviderAccountWire>;
const KEY: Entry = { apiKey: true };
const BEDROCK: Entry = {
  cloud: { name: "bedrock", region: "us-west-2", from: "entry" },
};
const VERTEX: Entry = {
  cloud: { name: "vertex", region: "global", projectId: "p-1", from: "entry" },
};
const MIA = "/api/users/Mia/provider-accounts";

type Place = { scope: ProviderAccountScope; pageLook: boolean; mia?: boolean };
const card = (
  entry: Entry,
  { scope, pageLook, mia }: Place,
  provider: Provider = "claude",
) =>
  createElement(ProviderSignInCard, {
    provider,
    scopes: [scope],
    canChangeOffice: true,
    pageLook,
    loaded: true,
    member: mia
      ? {
          username: "Mia",
          base: MIA,
          started: () => {},
          reread: async () => {},
        }
      : undefined,
    accounts: [
      {
        provider,
        scope,
        accountStatus: "not_connected",
        loginStatus: "idle",
        canBrowserLogin: true,
        ...entry,
      },
    ],
  });

const REMOVE = "[data-provider-api-key-remove], [data-claude-cloud-remove]";
const removeOf = (root: Element) => {
  const buttons = root.querySelectorAll<HTMLButtonElement>(REMOVE);
  expect(buttons.length).toBe(1);
  return buttons[0]!;
};
const press = (button: Element) =>
  act(async () => {
    fireEvent.click(button);
  });
const armedCount = (root: Element) =>
  root.querySelectorAll("[data-confirm-armed]").length;
// Buttons that read "Confirm?" to a person: hidden texts do not count. (A
// query by role costs too much for a table of renders.)
const askingCount = (root: Element) =>
  [...root.querySelectorAll("button")].filter((button) => {
    const seen = button.cloneNode(true) as Element;
    for (const hidden of seen.querySelectorAll("[aria-hidden]"))
      hidden.remove();
    return seen.textContent === confirmName;
  }).length;
// Every text the button lays out, shown or not.
const laidOut = (button: Element) =>
  [button, ...button.querySelectorAll("*")]
    .filter((el) => el.children.length === 0)
    .map((el) => el.textContent)
    .sort();

const places: [string, Place][] = [
  ["Office-wide on the page", { scope: "office", pageLook: true }],
  ["Personal on the page", { scope: "personal", pageLook: true }],
  [
    "a picked member's on the page",
    { scope: "personal", pageLook: true, mia: true },
  ],
  ["Office-wide in the chat card", { scope: "office", pageLook: false }],
  ["Personal in the chat card", { scope: "personal", pageLook: false }],
];
// Codex and Vertex AI share their buttons' code with the entry above them:
// one place on the page and one in the chat card.
const twoPlaces = [places[2]!, places[4]!];
const entries: [string, Provider, Entry, string, typeof places][] = [
  ["the Claude API key", "claude", KEY, "claude/api-key/remove", places],
  ["the Codex API key", "codex", KEY, "codex/api-key/remove", twoPlaces],
  ["Bedrock", "claude", BEDROCK, "claude/cloud/remove", places],
  ["Vertex AI", "claude", VERTEX, "claude/cloud/remove", twoPlaces],
];

// MUTANTS: the button removes on the first click; the armed button shows
// "Confirm?" alone and shrinks; the second click posts another scope or the
// viewer's own route for a picked member.
for (const [what, provider, entry, route, shownIn] of entries)
  describe(`Remove ${what}`, () => {
    for (const [where, place] of shownIn)
      it(`${where}: the first click asks, the second removes`, async () => {
        record();
        const { container } = render(card(entry, place, provider));
        const texts = laidOut(removeOf(container));
        expect({
          armed: armedCount(container),
          asking: askingCount(container),
        }).toEqual({ armed: 0, asking: 0 });

        await press(removeOf(container));
        expect(calls).toEqual([]);
        expect(removeOf(container).matches("[data-confirm-armed]")).toBe(true);
        expect(askingCount(container)).toBe(1);
        expect(laidOut(removeOf(container))).toEqual(texts);

        await press(removeOf(container));
        expect(calls).toEqual([
          {
            method: "POST",
            path: `${place.mia ? MIA : "/api/me/provider-accounts"}/${route}`,
            // A member's cloud route takes no scope.
            body: place.mia && entry.cloud ? {} : { scope: place.scope },
          },
        ]);
        expect(armedCount(container)).toBe(0);
      });
  });

// Another device changes the entry while this one asks. Each step is an
// answer from the office; the last one shows a Remove button again.
// MUTANT: the confirm's state lives in the card, or in a button that React
// reuses for the next entry.
const changes: [string, boolean, Entry, Entry[]][] = [
  ["the key goes and comes back", true, KEY, [{}, KEY]],
  ["the key goes and comes back", false, KEY, [{}, KEY]],
  ["Bedrock goes and comes back", true, BEDROCK, [{}, BEDROCK]],
  ["Bedrock goes and comes back", false, BEDROCK, [{}, BEDROCK]],
  ["Vertex AI takes the place of Bedrock", true, BEDROCK, [VERTEX]],
  ["Vertex AI takes the place of Bedrock", false, BEDROCK, [VERTEX]],
  [
    "a cloud holds the key's button for a while",
    true,
    KEY,
    [{ ...KEY, ...BEDROCK }, KEY],
  ],
];
describe("a confirm ends with its entry", () => {
  for (const [name, pageLook, from, steps] of changes)
    it(`${pageLook ? "page" : "chat card"}: ${name}`, async () => {
      record();
      const place: Place = { scope: "personal", pageLook };
      const { container, rerender } = render(card(from, place));
      await press(removeOf(container));
      expect(armedCount(container)).toBe(1);
      for (const step of steps) {
        await act(async () => rerender(card(step, place)));
        expect({
          armed: armedCount(container),
          asking: askingCount(container),
        }).toEqual({ armed: 0, asking: 0 });
      }
      // One click asks again; it removes nothing.
      await press(removeOf(container));
      expect({ armed: armedCount(container), calls }).toEqual({
        armed: 1,
        calls: [],
      });
    });
});
