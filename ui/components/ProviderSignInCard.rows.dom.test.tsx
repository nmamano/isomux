// A provider's row on Model providers has the same lines in every settled
// state and while it loads, so no row under it moves when the answer arrives
// (task 6f4b6fd9): the mark and name, one status line, one line of account
// buttons, and the same set-up buttons. What differs by state goes into the
// status, and its full sentences into the help tip beside it.
//
// happy-dom lays nothing out: this file owns which lines a row has. The
// heights are scripts/loading-check.sh's.

import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import { dataChips } from "../test-support/data-values.ts";
import type {
  ProviderAccountScope,
  ProviderAccountWire,
} from "../../shared/types.ts";

setUpDomTestFile();
const { act, cleanup, fireEvent, render, within } =
  await import("@testing-library/react");
const { createElement } = await import("react");
const { ProviderSignInCard } = await import("./ProviderSignInCard.tsx");
const { setApiShim } = await import("../api.ts");
const { translatorFor } = await import("../../shared/i18n/translate.ts");
const t = translatorFor("en").t;
afterEach(() => {
  cleanup();
  window.localStorage.clear();
});
afterAll(() => setApiShim(null));

type Provider = "claude" | "codex";
const EMAIL = "ana@example.test";
const MEMBER = {
  username: "Ana",
  base: "/api/users/Ana/provider-accounts",
  started: () => {},
  reread: async () => {},
};

const card = (
  provider: Provider,
  // Null: still loading. Undefined: the answer has no account for it.
  account: Partial<ProviderAccountWire> | null | undefined,
  {
    scope = "personal",
    pageLook = true,
    member = false,
  }: {
    scope?: ProviderAccountScope;
    pageLook?: boolean;
    member?: boolean;
  } = {},
) =>
  createElement(ProviderSignInCard, {
    provider,
    scopes: [scope],
    canChangeOffice: true,
    pageLook,
    loaded: account !== null,
    member: member ? MEMBER : undefined,
    accounts: account
      ? [
          {
            provider,
            scope,
            accountStatus: "not_connected",
            loginStatus: "idle",
            canBrowserLogin: true,
            ...account,
          },
        ]
      : [],
  });
const rowOf = (root: Element) =>
  root.querySelector<HTMLElement>("[data-provider-row]")!;
const statusOf = (row: Element) =>
  row.querySelector<HTMLElement>("[data-provider-account-state]")!;
const setUpOf = (row: Element) => [
  ...row.querySelectorAll<HTMLButtonElement>(
    "[data-provider-setup-actions] button",
  ),
];

// The row's parts in order. A line of any other kind (a hint, a note, an
// alert, a field) shows as its tag, and a line of account buttons with no
// button in it as "no account button".
function parts(row: Element): string[] {
  const out: string[] = [];
  const walk = (el: Element) => {
    if (el.matches("h5")) out.push("name");
    else if (el.matches("[data-provider-account-state]")) out.push("status");
    // The tip stands on the status line.
    else if (el.querySelector(":scope > [data-help-tip]")) return;
    else if (el.matches("[data-provider-account-actions]"))
      out.push(el.querySelector("button") ? "account" : "no account button");
    else if (el.matches("[data-provider-setup-actions]"))
      out.push(`${el.querySelectorAll("button").length} set-up`);
    else if (
      el.matches("p, label, input, button, [role=alert]") ||
      [...el.childNodes].some(
        (node) => node.nodeType === 3 && node.textContent?.trim(),
      )
    )
      out.push(el.tagName);
    else for (const child of el.children) walk(child);
  };
  for (const child of row.children) walk(child);
  return out;
}
const PARTS = {
  claude: ["name", "status", "account", "3 set-up"],
  codex: ["name", "status", "account", "1 set-up"],
};
// Every text a set-up button lays out, shown or not: its width.
const widths = (row: Element) =>
  setUpOf(row).map((button) => {
    const leaves = [button, ...button.querySelectorAll("*")].filter(
      (el) => el.children.length === 0,
    );
    return leaves.map((el) => el.textContent).sort();
  });

// The controls a press reaches.
const LIVE = {
  signIn: "[data-start-provider-login]",
  signOut: "[data-provider-sign-out]",
  test: "[data-sign-in-test]",
  useKey: "[data-provider-api-key-open]",
  removeKey: "[data-provider-api-key-remove]",
  bedrock: '[data-claude-cloud-open="bedrock"]',
  vertex: '[data-claude-cloud-open="vertex"]',
  removeCloud: "[data-claude-cloud-remove]",
};
type Control = keyof typeof LIVE;
const usable = (button: HTMLButtonElement) =>
  !button.disabled && !button.closest("[inert]");
// Each usable button by its name in LIVE; one with none shows its text.
const live = (row: Element) =>
  [...row.querySelectorAll<HTMLButtonElement>("button:not([data-help-tip])")]
    .filter(usable)
    .map(
      (button) =>
        (Object.keys(LIVE) as Control[]).find((name) =>
          button.matches(LIVE[name]),
        ) ?? button.textContent!,
    )
    .sort();

// The sentences in the tip beside the status; null with no tip.
async function tip(row: Element): Promise<HTMLElement | null> {
  const button = row.querySelector("[data-help-tip]");
  if (!button) return null;
  // The status line cuts what does not fit: the tip is not part of it.
  expect(statusOf(row).contains(button)).toBe(false);
  await act(async () => fireEvent.click(button));
  return row.querySelector("[data-provider-status-detail]");
}

const connected = {
  accountStatus: "connected",
  accountLabel: EMAIL,
} as const;
const CLOUDS: Control[] = ["bedrock", "vertex"];
const NEW: Control[] = ["useKey", ...CLOUDS];

type Case = {
  name: string;
  only?: Provider;
  scope?: ProviderAccountScope;
  member?: boolean;
  account: Partial<ProviderAccountWire> | undefined;
  live: Control[];
  // What the status line and its tip carry; no `tip`: there is none.
  status: string[];
  tip?: string[];
  chips?: string[];
};
const cases: Case[] = [
  {
    name: "signed in",
    account: connected,
    live: ["signOut", "test", ...NEW],
    status: [EMAIL],
  },
  {
    name: "a sign-in that may end soon",
    only: "claude",
    account: {
      ...connected,
      signInEnd: { state: "may_end", at: Date.parse("2027-01-19T12:00:00Z") },
    },
    live: ["signIn", "signOut", "test", ...NEW],
    status: ["19", EMAIL],
    // The status line cuts its end: the account is in the tip too.
    tip: ["19", EMAIL],
  },
  { name: "signed out", account: {}, live: ["signIn", ...NEW], status: [] },
  {
    name: "a sign-in that ended",
    only: "claude",
    account: { accountLabel: EMAIL, signInEnd: { state: "expired" } },
    live: ["signIn", ...NEW],
    status: [EMAIL],
  },
  {
    name: "an API key",
    account: { apiKey: true },
    live: ["signIn", "removeKey", ...CLOUDS],
    status: [t("settings.signIn.apiKey")],
    tip: [t("settings.signIn.apiKeyPersonal")],
  },
  {
    name: "an API key on a connected account, on a member's card",
    member: true,
    account: { ...connected, apiKey: true },
    live: ["signOut", "test", "removeKey", ...CLOUDS],
    status: [t("settings.signIn.apiKey"), EMAIL],
    tip: [t("settings.signIn.apiKeyMember", { member: "Ana" }), EMAIL],
  },
  {
    name: "a cloud entry",
    only: "claude",
    account: {
      ...connected,
      cloud: { name: "bedrock", region: "us-west-2", from: "entry" },
    },
    live: ["signOut", "test", "removeCloud"],
    status: ["Amazon Bedrock", "us-west-2"],
    tip: ["us-west-2"],
  },
  {
    name: "a cloud from the server's environment",
    only: "claude",
    scope: "office",
    account: { cloud: { name: "vertex", region: "global", from: "server" } },
    live: ["signIn"],
    status: ["Google Vertex AI"],
    tip: [t("settings.signIn.cloudServer", { cloud: "Google Vertex AI" })],
  },
  {
    name: "a variable that no longer chooses a cloud, on a member's card",
    only: "claude",
    member: true,
    account: { ...connected, cloudVariable: "CLAUDE_CODE_USE_BEDROCK" },
    live: ["signOut", "test", ...NEW],
    status: [EMAIL],
    chips: ["CLAUDE_CODE_USE_BEDROCK"],
  },
  {
    name: "a model key from a variable",
    only: "claude",
    account: {
      apiKeySource: "member_variable",
      apiKeyName: "ANTHROPIC_AUTH_TOKEN",
    },
    live: ["signIn", ...NEW],
    status: [t("settings.signIn.apiKey")],
    chips: ["ANTHROPIC_AUTH_TOKEN"],
  },
  {
    // The source line speaks to the viewer about their own agents.
    name: "a model key from a variable, on a member's card",
    only: "claude",
    member: true,
    account: {
      apiKeySource: "member_variable",
      apiKeyName: "ANTHROPIC_AUTH_TOKEN",
    },
    live: ["signIn", ...NEW],
    status: [t("settings.signIn.apiKey")],
  },
  {
    name: "a check that timed out",
    account: { accountStatus: "unavailable", error: "check timed out" },
    live: ["signIn", ...NEW],
    status: [t("settings.signIn.unavailable")],
    tip: ["check timed out"],
  },
  {
    name: "an account that cannot be read",
    account: {
      accountStatus: "unavailable",
      canBrowserLogin: false,
      error: "no such folder",
    },
    live: NEW,
    status: [t("settings.signIn.unavailable")],
    tip: ["no such folder"],
  },
  {
    name: "an answer with no account",
    account: undefined,
    live: [],
    status: [t("settings.signIn.unavailable")],
  },
];

for (const provider of ["claude", "codex"] as const)
  describe(`${provider} on Model providers`, () => {
    // Codex has no cloud buttons.
    const controls = (names: Control[]) =>
      names
        .filter((name) => provider === "claude" || !CLOUDS.includes(name))
        .sort();

    for (const entry of cases) {
      if (entry.only && entry.only !== provider) continue;
      it(`${entry.name}: the lines it held while it loaded, with the facts in the status`, async () => {
        const { scope, member } = entry;
        const view = render(card(provider, null, { scope, member }));
        const held = {
          state: statusOf(rowOf(view.container)).getAttribute(
            "data-provider-account-state",
          ),
          status: statusOf(rowOf(view.container)).textContent,
          parts: parts(rowOf(view.container)),
          live: live(rowOf(view.container)),
        };
        const heldWidths = widths(rowOf(view.container));
        expect(held).toEqual({
          state: "checking",
          status: t("settings.signIn.checking"),
          parts: PARTS[provider],
          live: [],
        });

        view.rerender(card(provider, entry.account, { scope, member }));
        const row = rowOf(view.container);
        expect({ parts: parts(row), live: live(row) }).toEqual({
          parts: PARTS[provider],
          live: controls(entry.live),
        });
        expect(widths(row)).toEqual(heldWidths);

        for (const fact of entry.status)
          expect(statusOf(row).textContent).toContain(fact);
        const detail = await tip(row);
        expect(detail !== null).toBe(!!(entry.tip ?? entry.chips));
        for (const sentence of entry.tip ?? [])
          expect(detail!.textContent).toContain(sentence);
        if (entry.chips) expect(dataChips(detail!)).toEqual(entry.chips);
      });
    }

    it("a sign-in in progress and a queue keep a Sign in nobody can press on the account line", () => {
      for (const over of [
        {
          login: { phase: "waiting", authUrl: "https://example.test/login" },
        },
        { loginQueue: { holderName: "Ben", startedAt: Date.now() } },
      ] satisfies Partial<ProviderAccountWire>[]) {
        const view = render(
          card(provider, { loginStatus: "waiting_external", ...over }),
        );
        const line = rowOf(view.container).querySelector<HTMLElement>(
          "[data-provider-account-actions]",
        )!;
        expect(
          within(line)
            .getAllByRole<HTMLButtonElement>("button")
            .map((button) => [button.textContent, button.disabled]),
        ).toEqual([[t("settings.signIn.signIn"), true]]);
        view.unmount();
      }
    });

    if (provider === "claude")
      it("a sign-in that waits on an account with a cloud says only that it waits", () => {
        const view = render(
          card(provider, {
            loginStatus: "waiting_external",
            login: { phase: "waiting", authUrl: "https://example.test/login" },
            cloud: { name: "bedrock", region: "us-west-2", from: "entry" },
          }),
        );
        expect(statusOf(rowOf(view.container)).textContent).toBe(
          t("settings.signIn.waiting"),
        );
      });

    it("the page never shows the sign-in hint, and the chat card does", () => {
      const hint = t(
        provider === "claude"
          ? "settings.signIn.claudeHint"
          : "settings.signIn.codexHint",
      );
      const waiting = {
        loginStatus: "waiting_external",
        login: { phase: "waiting", authUrl: "https://example.test/login" },
      } as const;
      const hinted = (
        account: Partial<ProviderAccountWire>,
        pageLook: boolean,
      ) => {
        const view = render(card(provider, account, { pageLook }));
        const text = view.container.textContent!;
        view.unmount();
        return text.includes(hint);
      };
      expect({
        page: hinted({}, true),
        pageWaiting: hinted(waiting, true),
        chat: hinted({}, false),
      }).toEqual({ page: false, pageWaiting: false, chat: true });
    });

    it("the reason of a failed sign-in is a line, and so is an account the chat card cannot read", () => {
      const alert = (
        account: Partial<ProviderAccountWire>,
        pageLook: boolean,
      ) => {
        const view = render(card(provider, account, { pageLook }));
        const text = view.queryByRole("alert")?.textContent ?? null;
        view.unmount();
        return text;
      };
      expect(alert({ loginStatus: "failed", error: "refused" }, true)).toBe(
        "refused",
      );
      expect(
        alert({ accountStatus: "unavailable", error: "no folder" }, false),
      ).toBe("no folder");
    });

    it("the key field opens under the set-up buttons, which stay in place", async () => {
      const row = rowOf(render(card(provider, connected)).container);
      const before = widths(row);
      await act(async () => fireEvent.click(row.querySelector(LIVE.useKey)!));
      const field = row.querySelector("[data-provider-api-key-input]")!;
      const setUp = row.querySelector("[data-provider-setup-actions]")!;
      expect(
        setUp.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(setUp.contains(field)).toBe(false);
      expect(widths(row)).toEqual(before);
    });

    it("only the two answers can be pressed while it asks to confirm a sign-out, and the set-up buttons keep their space", async () => {
      const row = rowOf(render(card(provider, connected)).container);
      const rest = { live: live(row), setUp: widths(row) };
      const click = (el: Element) => act(async () => fireEvent.click(el));
      await click(row.querySelector(LIVE.signOut)!);
      expect({ live: live(row), setUp: widths(row) }).toEqual({
        live: [t("common.cancel"), t("settings.signIn.confirmSignOut")].sort(),
        setUp: rest.setUp,
      });
      await click(
        within(row).getByRole("button", { name: t("common.cancel") }),
      );
      expect({ live: live(row), setUp: widths(row) }).toEqual(rest);
    });
  });

it("a set-up button reads as what it does now, also when a cloud holds it", () => {
  const cloud = {
    name: "bedrock",
    region: "us-west-2",
    from: "entry",
  } as const;
  const names = (account: Partial<ProviderAccountWire>) => {
    const view = render(card("claude", account));
    const scope = within(
      rowOf(view.container).querySelector<HTMLElement>(
        "[data-provider-setup-actions]",
      )!,
    );
    // By accessible name: the label that only holds the width is not read.
    const found = [
      "settings.signIn.apiKeyUse" as const,
      "settings.signIn.apiKeyRemove" as const,
      "settings.signIn.cloudUseBedrock" as const,
      "settings.signIn.cloudRemoveBedrock" as const,
      "settings.signIn.cloudUseVertex" as const,
      "settings.signIn.cloudRemoveVertex" as const,
    ].filter((key) => scope.queryByRole("button", { name: t(key) }));
    view.unmount();
    return found;
  };
  expect(names({})).toEqual([
    "settings.signIn.apiKeyUse",
    "settings.signIn.cloudUseBedrock",
    "settings.signIn.cloudUseVertex",
  ]);
  expect(names({ apiKey: true, cloud })).toEqual([
    "settings.signIn.apiKeyRemove",
    "settings.signIn.cloudRemoveBedrock",
    "settings.signIn.cloudUseVertex",
  ]);
});
