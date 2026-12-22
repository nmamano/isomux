import { afterAll, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import { dataChips } from "../test-support/data-values.ts";
import type { ProviderAccountWire } from "../../shared/types.ts";

setUpDomTestFile();
const { act, fireEvent, render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { ProviderSignInCard } = await import("./ProviderSignInCard.tsx");
const { ApiError, setApiShim } = await import("../api.ts");
const { translatorFor } = await import("../../shared/i18n/translate.ts");
const { StoreProvider, useAppState } = await import("../store.tsx");
const { setShim, shimEmit } = await import("../ws.ts");
const { useProviderAccounts } =
  await import("../integrations/ProvidersSection.tsx");
const t = translatorFor("en").t;
// No server: the store's connect() fires no message; pushes go by shimEmit.
setShim(
  () => {},
  () => {},
);
afterAll(() => {
  setApiShim(null);
  setShim(null);
});

it("keeps browser sign-in available when the account check is unavailable", () => {
  const view = render(
    createElement(ProviderSignInCard, {
      provider: "codex",
      scopes: ["office"],
      canChangeOffice: true,
      accounts: [
        {
          provider: "codex",
          scope: "office",
          accountStatus: "unavailable",
          loginStatus: "idle",
          canBrowserLogin: true,
          error: "",
        },
      ],
    }),
  );

  expect(
    view.container.querySelector("[data-start-provider-login]"),
  ).not.toBeNull();
});

it("shows a shared login queue to members and reserves its cancel control for owners", async () => {
  const account = {
    provider: "claude" as const,
    scope: "office" as const,
    accountStatus: "not_connected" as const,
    loginStatus: "waiting_external" as const,
    canBrowserLogin: true,
    loginQueue: {
      holderName: "Ana",
      startedAt: Date.now() - 4 * 60_000,
    },
  };
  const card = (canCancelSharedLogin: boolean) =>
    createElement(ProviderSignInCard, {
      provider: "claude",
      scopes: ["office"],
      accounts: [account],
      canCancelSharedLogin,
    });
  const view = render(card(false));
  const queue = view.container.querySelector("[data-provider-login-queue]")!;
  expect(queue.textContent).toContain("Ana");
  expect(queue.textContent).toContain("Claude");
  expect(queue.textContent).toContain("4");
  // The holder's name is Data; the product and the count are words
  // (AGENTS.md "UI rules", task ea76bd44).
  expect(dataChips(queue)).toEqual(["Ana"]);
  expect(view.container.querySelector("[data-cancel-shared-login]")).toBeNull();
  expect(view.container.querySelector("[data-own-login-controls]")).toBeNull();
  expect(
    view.container.querySelector("[data-start-provider-login]"),
  ).toBeNull();

  let canceled = false;
  setApiShim(async (_method, path) => {
    if (path.endsWith("/cancel")) {
      canceled = true;
      return { canceled: true };
    }
    if (path.endsWith("/refresh")) return { accounts: [] };
    throw new Error(`unexpected ${path}`);
  });
  view.rerender(card(true));
  await act(async () => {
    fireEvent.click(
      view.container.querySelector("[data-cancel-shared-login]")!,
    );
  });
  expect(canceled).toBe(true);
});

it("composes a provider-aware queue explanation from structured 409 data", async () => {
  setApiShim(async (_method, path) => {
    if (path.endsWith("/login"))
      throw new ApiError(409, "shared_login_in_progress", "Conflict", {
        code: "shared_login_in_progress",
        holderName: "Ana",
        startedAt: Date.now() - 4 * 60_000,
      });
    throw new Error(`unexpected ${path}`);
  });
  const view = render(
    createElement(ProviderSignInCard, {
      provider: "claude",
      scopes: ["office"],
      canChangeOffice: true,
      accounts: [
        {
          provider: "claude",
          scope: "office",
          accountStatus: "not_connected",
          loginStatus: "idle",
          canBrowserLogin: true,
        },
      ],
    }),
  );
  await act(async () => {
    fireEvent.click(
      view.container.querySelector("[data-start-provider-login]")!,
    );
  });
  const alert = view.getByRole("alert");
  expect(alert.textContent).toContain("Ana");
  expect(alert.textContent).toContain("Claude");
  expect(alert.textContent).toContain("4");
  expect(alert.textContent).not.toContain("Codex");
  expect(dataChips(alert)).toEqual(["Ana"]);
});

// The other form of the queue sentence, under a minute.
it("names the holder of a sign-in started under a minute ago as data", () => {
  const view = render(
    createElement(ProviderSignInCard, {
      provider: "claude",
      scopes: ["office"],
      accounts: [
        {
          provider: "claude",
          scope: "office",
          accountStatus: "not_connected",
          loginStatus: "waiting_external",
          canBrowserLogin: true,
          loginQueue: { holderName: "Ana", startedAt: Date.now() - 10_000 },
        },
      ],
    }),
  );
  const queue = view.container.querySelector("[data-provider-login-queue]")!;
  // Enabling condition: the under-a-minute sentence.
  expect(queue.textContent).toContain(
    t("settings.signIn.queueHeldUnderMinute", {
      name: "Ana",
      provider: "Claude",
    }),
  );
  expect(dataChips(queue)).toEqual(["Ana"]);
  view.unmount();
});

// The card draws a sign-in from the account it is given, which the store
// holds (task da3fcc0b): the login answer and the server's push both land
// there, so the chat card, whose parent passes the store and nothing else,
// follows the server like the Integrations page.
function stubWindowOpen(): () => void {
  const originalOpen = window.open;
  window.open = () =>
    ({
      close() {},
      location: { href: "" },
      opener: null,
    }) as unknown as Window;
  return () => {
    window.open = originalOpen;
  };
}

function renderInStore(
  props: Omit<Parameters<typeof ProviderSignInCard>[0], "accounts">,
) {
  function StoreParent() {
    const { providerAccounts } = useAppState();
    return createElement(ProviderSignInCard, {
      ...props,
      accounts: providerAccounts,
    });
  }
  return render(
    createElement(StoreProvider, { children: createElement(StoreParent) }),
  );
}

const push = (accounts: ProviderAccountWire[]) =>
  act(async () => {
    shimEmit({ type: "provider_accounts_updated", accounts } as never);
  });

const claudeOffice: ProviderAccountWire = {
  provider: "claude",
  scope: "office",
  accountStatus: "not_connected",
  loginStatus: "idle",
  canBrowserLogin: true,
};
const claudeWaiting: ProviderAccountWire = {
  ...claudeOffice,
  loginStatus: "waiting_external",
  login: { phase: "waiting", authUrl: "https://example.test/login" },
};

it("shows the code field from the login answer alone, and drops it when the server ends the sign-in", async () => {
  const restoreOpen = stubWindowOpen();
  try {
    setApiShim(async (_method, path) => {
      if (path.endsWith("/login"))
        return {
          account: claudeWaiting,
          authUrl: "https://example.test/login",
        };
      throw new Error(`unexpected ${path}`);
    });
    const view = renderInStore({
      provider: "claude",
      scopes: ["office"],
      canChangeOffice: true,
    });
    await push([claudeOffice]);
    await act(async () => {
      fireEvent.click(
        view.container.querySelector("[data-start-provider-login]")!,
      );
    });
    // No push yet: the answer alone draws the waiting sign-in.
    expect(view.queryByRole("textbox")).not.toBeNull();
    expect(
      view.queryByRole("button", { name: t("settings.signIn.copyLink") }),
    ).not.toBeNull();

    // Another tab cancelled it, or it timed out: the server says idle.
    await push([claudeOffice]);
    expect(
      view.container.querySelector("[data-own-login-controls]"),
    ).toBeNull();
    expect(view.queryByRole("textbox")).toBeNull();
    expect(
      view.container.querySelector("[data-start-provider-login]"),
    ).not.toBeNull();
  } finally {
    restoreOpen();
  }
});

it("keeps the typed code across a push while Claude waits for it, and stops asking once Claude has it", async () => {
  const view = renderInStore({
    provider: "claude",
    scopes: ["office"],
    canChangeOffice: true,
  });
  await push([claudeWaiting]);
  await act(async () => {
    fireEvent.change(view.getByRole("textbox"), {
      target: { value: "code#state" },
    });
  });
  // A refresh or another member's change pushes the same sign-in again.
  await push([{ ...claudeWaiting }]);
  expect((view.getByRole("textbox") as HTMLInputElement).value).toBe(
    "code#state",
  );

  // The code went in from another tab, or this page loaded after it did.
  await push([{ ...claudeWaiting, login: { phase: "verifying" } }]);
  expect(view.queryByRole("textbox")).toBeNull();
  expect(
    view.queryByRole("button", { name: t("settings.signIn.submitCode") }),
  ).toBeNull();
  expect(
    view.queryByRole("button", { name: t("settings.signIn.cancelSignIn") }),
  ).not.toBeNull();
  expect(
    view.container
      .querySelector("[data-provider-account-state]")
      ?.getAttribute("data-provider-account-state"),
  ).toBe("waiting");
});

// The push and an HTTP answer travel apart: an answer computed before the
// sign-in ended can land after the push that ended it. Only the push moves
// the card, so the late answer cannot take it back to "verifying".
it("stays connected when an answer older than the success push lands after it", async () => {
  const stale: Array<() => void> = [];
  const verifying = {
    ...claudeWaiting,
    login: { phase: "verifying" as const },
  };
  setApiShim(async (_method, path) => {
    if (path.endsWith("/callback")) return { submitted: true };
    if (path.endsWith("/refresh"))
      return new Promise((resolveRefresh) => {
        stale.push(() => resolveRefresh({ accounts: [verifying] }));
      });
    throw new Error(`unexpected ${path}`);
  });
  const view = renderInStore({
    provider: "claude",
    scopes: ["office"],
    canChangeOffice: true,
    onStartNewConversation: async () => {},
  });
  await push([claudeWaiting]);
  await act(async () => {
    fireEvent.change(view.getByRole("textbox"), {
      target: { value: "code#state" },
    });
  });
  await act(async () => {
    fireEvent.click(
      view.getByRole("button", { name: t("settings.signIn.submitCode") }),
    );
  });
  await push([verifying]);
  await push([
    {
      ...claudeOffice,
      accountStatus: "connected",
      loginStatus: "succeeded",
      accountLabel: "owner@example.test",
    },
  ]);
  await act(async () => {
    for (const answer of stale) answer();
  });
  expect(
    view.container
      .querySelector("[data-provider-account-state]")
      ?.getAttribute("data-provider-account-state"),
  ).toBe("connected");
  expect(view.queryByRole("alert")).toBeNull();
  expect(view.container.querySelector("[data-own-login-controls]")).toBeNull();
  expect(
    view.queryByRole("button", {
      name: t("settings.signIn.startConversation"),
    }),
  ).not.toBeNull();
});

// The Integrations page's Refresh: the route pushes its answer, and the
// answer itself can be older than a push that overtook it.
it("does not let a Refresh answer older than a push replace it in the store", async () => {
  let answer!: () => void;
  setApiShim(async (_method, path) => {
    if (path.endsWith("/refresh"))
      return new Promise((resolveRefresh) => {
        answer = () => resolveRefresh({ accounts: [claudeWaiting] });
      });
    if (path === "/api/me/provider-accounts")
      return { accounts: [claudeWaiting] };
    throw new Error(`unexpected ${path}`);
  });
  let refresh!: () => void;
  function Page() {
    const accounts = useProviderAccounts(true);
    refresh = accounts.refresh;
    return createElement(ProviderSignInCard, {
      provider: "claude",
      scopes: ["office"],
      canChangeOffice: true,
      accounts: accounts.accounts,
      loaded: accounts.loaded,
    });
  }
  const view = render(
    createElement(StoreProvider, { children: createElement(Page) }),
  );
  await act(async () => {});
  await act(async () => refresh());
  const connected: ProviderAccountWire = {
    ...claudeOffice,
    accountStatus: "connected",
    loginStatus: "succeeded",
    accountLabel: "owner@example.test",
  };
  await push([connected]);
  await act(async () => answer());
  expect(
    view.container
      .querySelector("[data-provider-account-state]")
      ?.getAttribute("data-provider-account-state"),
  ).toBe("connected");
});

for (const late of [false, true]) {
  it(`clears a rejected code ${late ? "after" : "before"} the successful personal sign-in push`, async () => {
    const rejection =
      "Claude rejected this sign-in code. Click Sign in again and paste the code from the tab that opens.";
    let rejectCallback!: (error: Error) => void;
    setApiShim(async (_method, path) => {
      if (path.endsWith("/callback")) {
        return new Promise((_resolve, reject) => {
          rejectCallback = reject;
        });
      }
      throw new ApiError(502, "provider_error", "Sign-out failed");
    });
    const account = {
      provider: "claude" as const,
      scope: "personal" as const,
      accountStatus: "not_connected" as const,
      loginStatus: "waiting_external" as const,
      canBrowserLogin: true,
      login: {
        phase: "waiting" as const,
        authUrl: "https://example.test/login",
      },
    };
    const card = (overrides: object = {}) =>
      createElement(ProviderSignInCard, {
        provider: "claude",
        scopes: ["personal"],
        accounts: [{ ...account, ...overrides }],
        onStartNewConversation: async () => {},
      });
    const view = render(card());
    await act(async () => {
      fireEvent.change(view.getByRole("textbox"), {
        target: { value: "code#state" },
      });
    });
    await act(async () => {
      fireEvent.click(
        view.getByRole("button", { name: t("settings.signIn.submitCode") }),
      );
    });
    if (!late) {
      await act(async () => {
        rejectCallback(new ApiError(502, "provider_error", rejection));
      });
      expect(view.getByRole("alert").textContent).toBe(rejection);
    }
    await act(async () => {
      view.rerender(
        card({
          accountStatus: "connected",
          loginStatus: "succeeded",
          accountLabel: "person@example.test",
          login: undefined,
        }),
      );
    });
    if (late) {
      await act(async () => {
        rejectCallback(new ApiError(502, "provider_error", rejection));
      });
    }
    expect(
      view.container.querySelector('[data-provider-account-state="connected"]')
        ?.textContent,
    ).toContain(
      t("settings.signIn.connectedAs", { account: "person@example.test" }),
    );
    // The chat card gives the account the Data look the Integrations page
    // gives it: one sentence, one look (AGENTS.md "UI rules", task ea76bd44).
    expect(
      dataChips(
        view.container.querySelector(
          '[data-provider-account-state="connected"]',
        )!,
      ),
    ).toEqual(["person@example.test"]);
    expect(view.queryByRole("alert")).toBeNull();
    expect(
      view.queryByRole("button", {
        name: t("settings.signIn.startConversation"),
      }),
    ).not.toBeNull();
    // Signed out from another tab: the old rejection must have been
    // cleared, not merely hidden by Connected.
    await act(async () => {
      view.rerender(card({ loginStatus: "idle", login: undefined }));
    });
    expect(view.queryByText(rejection)).toBeNull();
    await act(async () => {
      view.rerender(
        card({
          accountStatus: "connected",
          loginStatus: "succeeded",
          accountLabel: "person@example.test",
          login: undefined,
        }),
      );
    });
    // A new operational failure must still be visible while connected.
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: t("common.signOut") }));
    });
    await act(async () => {
      fireEvent.click(
        view.getByRole("button", { name: t("settings.signIn.confirmSignOut") }),
      );
    });
    expect(view.getByRole("alert").textContent).toBe("Sign-out failed");
    // Nor does it come back after this card's own sign-out.
    await act(async () => {
      view.rerender(card({ loginStatus: "idle", login: undefined }));
    });
    expect(view.queryByText(rejection)).toBeNull();
  });
}

// A sign-out or cancel can push the not-connected account before its POST
// returns: the Sign in button is back while the action still runs. It must
// name that action, never "Signing in…" (task 5b0f2234).
it("names a running sign-out on the Sign in button that the push brings back", async () => {
  let finishSignOut!: () => void;
  const signedOut = {
    provider: "claude" as const,
    scope: "office" as const,
    accountStatus: "not_connected" as const,
    loginStatus: "idle" as const,
    canBrowserLogin: true,
  };
  setApiShim(async (_method, path) => {
    if (path.endsWith("/disconnect"))
      return new Promise((resolveSignOut) => {
        finishSignOut = () => resolveSignOut({ accounts: [signedOut] });
      });
    throw new Error(`unexpected ${path}`);
  });
  const card = (account: object) =>
    createElement(ProviderSignInCard, {
      provider: "claude",
      scopes: ["office"],
      canChangeOffice: true,
      pageLook: true,
      accounts: [account as typeof signedOut],
    });
  const view = render(
    card({
      ...signedOut,
      accountStatus: "connected",
      accountLabel: "office@example.test",
    }),
  );
  await act(async () => {
    fireEvent.click(view.container.querySelector("[data-provider-sign-out]")!);
  });
  await act(async () => {
    fireEvent.click(
      view.getByRole("button", { name: t("settings.signIn.confirmSignOut") }),
    );
  });
  await act(async () => view.rerender(card(signedOut)));
  const button = () =>
    view.container.querySelector<HTMLButtonElement>(
      "[data-start-provider-login]",
    )!;
  expect(button().textContent).toBe(t("settings.signIn.signingOut"));
  expect(button().disabled).toBe(true);

  await act(async () => finishSignOut());
  expect(button().textContent).toBe(t("settings.signIn.signIn"));
  expect(button().disabled).toBe(false);
});

it("does not say signing in while a cancel the push already ended still runs", async () => {
  let finishCancel!: () => void;
  const idle = {
    provider: "claude" as const,
    scope: "office" as const,
    accountStatus: "not_connected" as const,
    loginStatus: "idle" as const,
    canBrowserLogin: true,
  };
  setApiShim(async (_method, path) => {
    if (path.endsWith("/cancel"))
      return new Promise((resolveCancel) => {
        finishCancel = () => resolveCancel({ canceled: true });
      });
    if (path.endsWith("/refresh")) return { accounts: [idle] };
    throw new Error(`unexpected ${path}`);
  });
  const card = (account: object) =>
    createElement(ProviderSignInCard, {
      provider: "claude",
      scopes: ["office"],
      canChangeOffice: true,
      accounts: [account as typeof idle],
    });
  const view = render(
    card({
      ...idle,
      loginStatus: "waiting_external",
      login: { phase: "waiting", authUrl: "https://example.test/login" },
    }),
  );
  await act(async () => {
    fireEvent.click(
      view.getByRole("button", { name: t("settings.signIn.cancelSignIn") }),
    );
  });
  await act(async () => view.rerender(card(idle)));
  const button = () =>
    view.container.querySelector<HTMLButtonElement>(
      "[data-start-provider-login]",
    )!;
  expect(button().textContent).toBe(t("settings.signIn.signIn"));
  expect(button().disabled).toBe(true);

  await act(async () => finishCancel());
  expect(button().textContent).toBe(t("settings.signIn.signIn"));
  expect(button().disabled).toBe(false);
});

// What a sign-out reaches beyond the office belongs to Sign out alone. Beside
// Test, it read as if Test signs the member out (task edc191be).
const signOutWarnings = [
  {
    name: "a CLI account of the machine",
    fields: { externalCli: true },
    warning: (provider: string) =>
      t("settings.signIn.externalWarning", { provider }),
  },
  {
    name: "an account directory the member chose",
    fields: { explicitDirectory: true },
    warning: () => t("settings.signIn.directoryWarning"),
  },
  { name: "a managed account", fields: {}, warning: () => null },
];
for (const { name, fields, warning } of signOutWarnings)
  for (const [provider, title] of [
    ["claude", "Claude"],
    ["codex", "Codex"],
  ] as const)
    for (const pageLook of [true, false]) {
      const where = pageLook ? "on the page" : "in the chat";
      const text = warning(title);
      const card = (canChangeOffice: boolean) =>
        createElement(ProviderSignInCard, {
          provider,
          scopes: ["office"],
          canChangeOffice,
          pageLook,
          accounts: [
            {
              provider,
              scope: "office",
              accountStatus: "connected",
              loginStatus: "idle",
              canBrowserLogin: true,
              ...fields,
            },
          ],
        });

      it(`${provider} ${where}, ${name}: the sign-out confirm step ${text ? "alone carries the warning" : "has no warning"}`, () => {
        const view = render(card(true));
        const signOut = () =>
          view.container.querySelector("[data-provider-sign-out]");
        const warned = () =>
          text !== null && view.container.textContent!.includes(text);
        const atRest = () => ({ signOut: !!signOut(), warned: warned() });
        expect(atRest()).toEqual({ signOut: true, warned: false });

        fireEvent.click(signOut()!);
        const dialog = view.getByRole("dialog");
        const describedBy = dialog.getAttribute("aria-describedby");
        if (text === null) expect(describedBy).toBeNull();
        else {
          // The id must name a real element inside the step.
          const description = [...dialog.querySelectorAll("[id]")].find(
            (element) => element.id === describedBy,
          );
          expect(description?.textContent).toBe(text);
        }
        expect(view.container.querySelector("[data-sign-in-test]")).toBeNull();

        fireEvent.click(view.getByRole("button", { name: t("common.cancel") }));
        expect(atRest()).toEqual({ signOut: true, warned: false });
      });

      if (text !== null)
        it(`${provider} ${where}, ${name}: a viewer who may not sign out reads no warning`, () => {
          const view = render(card(false));
          expect(
            view.container.querySelector(
              '[data-provider-account-state="connected"]',
            ) !== null,
          ).toBe(true);
          expect(view.container.textContent).not.toContain(text);
        });
    }

it("leaves a member only the status and Test of an office sign-in", () => {
  const account = (
    scope: "office" | "personal",
    accountStatus: "connected" | "not_connected",
  ) => ({
    provider: "codex" as const,
    scope,
    accountStatus,
    accountLabel: accountStatus === "connected" ? "ana@example.com" : undefined,
    loginStatus: "idle" as const,
    canBrowserLogin: true,
  });
  const card = (
    canChangeOffice: boolean,
    accountStatus: "connected" | "not_connected",
    pageLook: boolean,
  ) =>
    createElement(ProviderSignInCard, {
      provider: "codex",
      accounts: [
        account("office", accountStatus),
        account("personal", accountStatus),
      ],
      canChangeOffice,
      pageLook,
    });
  const half = (
    view: ReturnType<typeof render>,
    scope: "office" | "personal",
  ) =>
    view.container.querySelector(`[data-sign-in-scope="${scope}"]`)!
      .parentElement!;
  const controls = (root: Element) => ({
    signIn: !!root.querySelector("[data-start-provider-login]"),
    signOut: !!root.querySelector("[data-provider-sign-out]"),
    test: !!root.querySelector("[data-sign-in-test]"),
    askOwner: !!root.querySelector("[data-ask-office-owner]"),
  });

  // The chat card: signed out.
  const member = render(card(false, "not_connected", false));
  expect(controls(half(member, "office"))).toEqual({
    signIn: false,
    signOut: false,
    test: false,
    askOwner: true,
  });
  expect(controls(half(member, "personal"))).toEqual({
    signIn: true,
    signOut: false,
    test: false,
    askOwner: false,
  });
  member.rerender(card(true, "not_connected", false));
  expect(controls(half(member, "office"))).toEqual({
    signIn: true,
    signOut: false,
    test: false,
    askOwner: false,
  });

  // An owner's sign-in in progress: the queue speaks, not the line.
  member.rerender(
    createElement(ProviderSignInCard, {
      provider: "codex",
      scopes: ["office"],
      accounts: [
        {
          ...account("office", "not_connected"),
          loginStatus: "waiting_external" as const,
          loginQueue: { holderName: "Ana", startedAt: Date.now() },
        },
      ],
    }),
  );
  expect(controls(half(member, "office"))).toEqual({
    signIn: false,
    signOut: false,
    test: false,
    askOwner: false,
  });
  expect(
    member.container.querySelector("[data-provider-login-queue]"),
  ).not.toBeNull();

  // The Integrations page: signed in.
  member.rerender(card(false, "connected", true));
  expect(controls(half(member, "office"))).toEqual({
    signIn: false,
    signOut: false,
    test: true,
    askOwner: false,
  });
  expect(half(member, "office").textContent).toContain("ana@example.com");
  // Sign out keeps its place beside Test, disabled (task 3d517a07), and so
  // does "Use an API key" (task b34bf45c).
  expect(
    [...half(member, "office").querySelectorAll("button")].filter(
      (b) => b.disabled,
    ).length,
  ).toBe(2);
  expect(controls(half(member, "personal"))).toEqual({
    signIn: false,
    signOut: true,
    test: true,
    askOwner: false,
  });
  member.rerender(card(true, "connected", true));
  expect(controls(half(member, "office"))).toEqual({
    signIn: false,
    signOut: true,
    test: true,
    askOwner: false,
  });
});

// A member whose permission pack gives environment at read only (task
// 119d0b47): every sign-in route is environment write, so neither scope has a
// usable control. The chat card's line about an office owner keeps the office rule:
// an owner cannot sign in a member's personal account.
it("leaves a member at environment read the status of each sign-in and no usable control", async () => {
  const { StateCtx } = await import("../store.tsx");
  const { selfUserRecord, stateWithSelfUser } =
    await import("../test-support/language-fixture.tsx");
  const atLevel = (level: "read" | "write") => {
    const record = {
      ...selfUserRecord("en"),
      role: "member" as const,
      pack: { areas: { environment: level }, agentCeiling: "office" },
    };
    const base = stateWithSelfUser("en");
    return {
      ...base,
      users: new Map([[record.name.toLowerCase(), record]]),
      sessionContext: { ...base.sessionContext!, role: "member" as const },
    } as typeof base;
  };
  const account = (
    scope: "office" | "personal",
    accountStatus: "connected" | "not_connected",
  ) => ({
    provider: "codex" as const,
    scope,
    accountStatus,
    accountLabel: accountStatus === "connected" ? "ana@example.com" : undefined,
    loginStatus: "idle" as const,
    canBrowserLogin: true,
  });
  const card = (
    level: "read" | "write",
    accountStatus: "connected" | "not_connected",
    pageLook: boolean,
  ) =>
    createElement(
      StateCtx.Provider,
      { value: atLevel(level) },
      createElement(ProviderSignInCard, {
        provider: "codex",
        accounts: [
          account("office", accountStatus),
          account("personal", accountStatus),
        ],
        canChangeOffice: false,
        pageLook,
      }),
    );
  const controls = (
    view: ReturnType<typeof render>,
    scope: "office" | "personal",
  ) => {
    const root = view.container.querySelector(
      `[data-sign-in-scope="${scope}"]`,
    )!.parentElement!;
    return {
      signIn: !!root.querySelector("[data-start-provider-login]"),
      signOut: !!root.querySelector("[data-provider-sign-out]"),
      test: !!root.querySelector("[data-sign-in-test]"),
      // The page draws what the viewer cannot use, disabled, in its place
      // (task 3d517a07); the chat card leaves it out.
      disabled: [...root.querySelectorAll("button")].filter((b) => b.disabled)
        .length,
      askOwner: !!root.querySelector("[data-ask-office-owner]"),
      status: !!root.querySelector("[data-provider-account-state]"),
    };
  };
  const none = { signIn: false, signOut: false, test: false, disabled: 0 };

  // The chat card, signed out: at write the member signs in their own.
  const view = render(card("write", "not_connected", false));
  expect(controls(view, "personal")).toEqual({
    ...none,
    signIn: true,
    askOwner: false,
    status: true,
  });
  view.rerender(card("read", "not_connected", false));
  expect(controls(view, "office")).toEqual({
    ...none,
    askOwner: true,
    status: true,
  });
  expect(controls(view, "personal")).toEqual({
    ...none,
    askOwner: false,
    status: true,
  });

  // The Integrations page, signed out: Sign in at write on their own only;
  // the office's, and both at read, draw disabled. "Use an API key" on the
  // Codex card (task b34bf45c) draws disabled wherever Sign in does.
  const KEY = 1;
  view.rerender(card("write", "not_connected", true));
  expect(controls(view, "office")).toEqual({
    ...none,
    disabled: 1 + KEY,
    askOwner: false,
    status: true,
  });
  expect(controls(view, "personal")).toEqual({
    ...none,
    signIn: true,
    askOwner: false,
    status: true,
  });
  view.rerender(card("read", "not_connected", true));
  for (const scope of ["office", "personal"] as const)
    expect(controls(view, scope)).toEqual({
      ...none,
      disabled: 1 + KEY,
      askOwner: false,
      status: true,
    });

  // Signed in: Test and Sign out at write; Sign out of the office's, and
  // both at read, draw disabled.
  view.rerender(card("write", "connected", true));
  expect(controls(view, "office")).toEqual({
    ...none,
    test: true,
    disabled: 1 + KEY,
    askOwner: false,
    status: true,
  });
  expect(controls(view, "personal")).toEqual({
    ...none,
    signOut: true,
    test: true,
    askOwner: false,
    status: true,
  });
  view.rerender(card("read", "connected", true));
  for (const scope of ["office", "personal"] as const)
    expect(controls(view, scope)).toEqual({
      ...none,
      disabled: 2 + KEY,
      askOwner: false,
      status: true,
    });
});

// Task b34bf45c: Codex bills an API key only from its card ("Use an API
// key", as Claude's). A key set there reads as the scope's state, and no
// line on the card names a variable key.
it("a Codex card key reads as the API key state on its scope", () => {
  const wire = (
    scope: "office" | "personal",
    apiKey: boolean,
  ): ProviderAccountWire => ({
    provider: "codex",
    scope,
    accountStatus: "not_connected",
    loginStatus: "idle",
    canBrowserLogin: true,
    ...(apiKey ? { apiKey: true } : {}),
  });
  const half = (view: ReturnType<typeof render>, scope: string) =>
    view.container.querySelector(`[data-sign-in-scope="${scope}"]`)!
      .parentElement!;
  const seen = (view: ReturnType<typeof render>, scope: string) => {
    const root = half(view, scope);
    return {
      state: root
        .querySelector("[data-provider-account-state]")
        ?.getAttribute("data-provider-account-state"),
      keySet: !!root.querySelector("[data-provider-api-key-state]"),
      sourceLines: root.querySelectorAll("[data-codex-api-key-source]").length,
    };
  };
  const view = render(
    createElement(ProviderSignInCard, {
      provider: "codex",
      accounts: [wire("office", false), wire("personal", true)],
      canChangeOffice: true,
    }),
  );
  expect([seen(view, "office"), seen(view, "personal")]).toEqual([
    { state: "not_connected", keySet: false, sourceLines: 0 },
    { state: "apiKey", keySet: true, sourceLines: 0 },
  ]);
  view.rerender(
    createElement(ProviderSignInCard, {
      provider: "codex",
      accounts: [wire("office", true), wire("personal", false)],
      canChangeOffice: true,
    }),
  );
  expect([seen(view, "office"), seen(view, "personal")]).toEqual([
    { state: "apiKey", keySet: true, sourceLines: 0 },
    { state: "not_connected", keySet: false, sourceLines: 0 },
  ]);
});

// A refused code keeps the field for another paste. A code that reaches no
// sign-in (it ended on the server) leaves the form, so its error never sits
// next to a code field (task 457a18a6). The card that took the code stops
// asking for it on the server's verifying phase (the test above).
{
  const form = (view: ReturnType<typeof render>) => ({
    field: view.queryAllByRole("textbox").length,
    submit: view.queryAllByRole("button", {
      name: t("settings.signIn.submitCode"),
    }).length,
    cancel: view.queryAllByRole("button", {
      name: t("settings.signIn.cancelSignIn"),
    }).length,
    state: view.container
      .querySelector("[data-provider-account-state]")
      ?.getAttribute("data-provider-account-state"),
  });
  async function submit(view: ReturnType<typeof render>) {
    await act(async () => {
      fireEvent.change(view.getByRole("textbox"), {
        target: { value: "code#state" },
      });
    });
    await act(async () => {
      fireEvent.click(
        view.getByRole("button", { name: t("settings.signIn.submitCode") }),
      );
    });
  }

  it("keeps the code field once Claude refused the code", async () => {
    setApiShim(async (_method, path) => {
      if (path.endsWith("/callback"))
        throw new ApiError(502, "provider_error", "Refused");
      throw new Error(`unexpected ${path}`);
    });
    const view = renderInStore({
      provider: "claude",
      scopes: ["office"],
      canChangeOffice: true,
    });
    await push([claudeWaiting]);
    await submit(view);
    expect(view.getByRole("alert").textContent).toBe("Refused");
    expect(form(view)).toEqual({
      field: 1,
      submit: 1,
      cancel: 1,
      state: "waiting",
    });
  });

  for (const started of ["by the push", "on this card"] as const) {
    it(`leaves the form when a code reaches no sign-in started ${started}`, async () => {
      const restoreOpen = stubWindowOpen();
      try {
        let refuse!: () => void;
        setApiShim(async (_method, path) => {
          if (path.endsWith("/login"))
            return {
              account: claudeWaiting,
              authUrl: "https://example.test/login",
            };
          if (path.endsWith("/callback"))
            return new Promise((_resolve, reject) => {
              refuse = () =>
                reject(
                  new ApiError(
                    409,
                    "no_login_in_progress",
                    "No sign-in is in progress.",
                  ),
                );
            });
          throw new Error(`unexpected ${path}`);
        });
        const view = renderInStore({
          provider: "claude",
          scopes: ["office"],
          canChangeOffice: true,
        });
        await push([started === "by the push" ? claudeWaiting : claudeOffice]);
        if (started === "on this card")
          await act(async () => {
            fireEvent.click(
              view.container.querySelector("[data-start-provider-login]")!,
            );
          });
        expect(form(view)).toEqual({
          field: 1,
          submit: 1,
          cancel: 1,
          state: "waiting",
        });
        await submit(view);
        // The sign-in ended on the server (a timeout, another tab) while
        // the code was on its way.
        await push([claudeOffice]);
        expect(form(view)).toEqual({
          field: 0,
          submit: 0,
          cancel: 0,
          state: "not_connected",
        });
        await act(async () => refuse());
        expect(view.getByRole("alert").textContent).toBe(
          "No sign-in is in progress.",
        );
        expect(form(view).field).toBe(0);
        expect(
          view.container.querySelector("[data-start-provider-login]"),
        ).not.toBeNull();
      } finally {
        restoreOpen();
      }
    });
  }
}

// A refused code ends the sign-in with the callback's reason. When the
// account push carries the same reason, the card says it once (task
// 457a18a6).
it("says a refused code's reason once when the push carries it too", async () => {
  const reason = "Refused for a test reason.";
  setApiShim(async (_method, path) => {
    if (path.endsWith("/callback"))
      throw new ApiError(502, "provider_error", reason);
    throw new Error(`unexpected ${path}`);
  });
  const account: ProviderAccountWire = {
    provider: "claude",
    scope: "office",
    accountStatus: "not_connected",
    loginStatus: "waiting_external",
    canBrowserLogin: true,
    login: { phase: "waiting", authUrl: "https://example.test/login" },
  };
  const card = (overrides: Partial<ProviderAccountWire> = {}) =>
    createElement(ProviderSignInCard, {
      provider: "claude",
      scopes: ["office"],
      canChangeOffice: true,
      accounts: [{ ...account, ...overrides }],
    });
  const view = render(card());
  await act(async () => {
    fireEvent.change(view.getByRole("textbox"), {
      target: { value: "code#state" },
    });
  });
  await act(async () => {
    fireEvent.click(
      view.getByRole("button", { name: t("settings.signIn.submitCode") }),
    );
  });
  await act(async () => {
    view.rerender(
      card({ loginStatus: "interrupted", error: reason, login: undefined }),
    );
  });
  expect(view.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([
    reason,
  ]);
});

// The sign-in link and the device code belong to one sign-in, and they ride
// on its wire: a card mounted while it waits (another tab, a reload) offers
// them, and once the server says it ended the card stops offering them
// (tasks 457a18a6, da3fcc0b).
for (const provider of ["claude", "codex"] as const) {
  it(`offers the ${provider === "claude" ? "sign-in link" : "device code"} of a waiting sign-in from its wire, and drops it once the sign-in ends`, async () => {
    const waiting: ProviderAccountWire = {
      provider,
      scope: "office",
      accountStatus: "not_connected",
      loginStatus: "waiting_external",
      canBrowserLogin: true,
      login: {
        phase: "waiting",
        authUrl: "https://example.test/login",
        userCode: provider === "codex" ? "ABCD-1234" : undefined,
      },
    };
    const card = (account: ProviderAccountWire) =>
      createElement(ProviderSignInCard, {
        provider,
        scopes: ["office"],
        canChangeOffice: true,
        accounts: [account],
      });
    const offered = (view: ReturnType<typeof render>) =>
      provider === "claude"
        ? view.queryAllByRole("button", {
            name: t("settings.signIn.copyLink"),
          }).length
        : view.queryAllByText("ABCD-1234").length;
    const view = render(card(waiting));
    expect(offered(view)).toBe(1);
    await act(async () =>
      view.rerender(
        card({
          ...waiting,
          loginStatus: "interrupted",
          login: undefined,
          error: "Sign-in timed out. Start again.",
        }),
      ),
    );
    expect(
      view.container.querySelector("[data-start-provider-login]"),
    ).not.toBeNull();
    expect(offered(view)).toBe(0);
  });
}

// Task 2abdc171 part 2: "Use an API key" on the Claude card, each scope.
// The field is a password field whose value never outlives it; the save and
// the remove go to the scope's routes (the member's routes on an owner's
// member card); a refused save says why without the key. Codex has the
// same control (task b34bf45c). The office scope needs canChangeOffice.
// MUTANTS: the save posts no scope; Cancel keeps the typed value; the error
// line shows the request; the office button shows without canChangeOffice.
{
  const KEY = "sk-ant-api03-typed-in-the-field";
  const claude = (
    scope: "office" | "personal",
    apiKey = false,
    provider: "claude" | "codex" = "claude",
  ): ProviderAccountWire => ({
    provider,
    scope,
    accountStatus: "not_connected",
    loginStatus: "idle",
    canBrowserLogin: true,
    ...(apiKey ? { apiKey: true } : {}),
  });
  const half = (view: ReturnType<typeof render>, scope: string) =>
    view.container.querySelector(`[data-sign-in-scope="${scope}"]`)!
      .parentElement!;
  const typeKey = (root: Element, value: string) => {
    const input = root.querySelector(
      "[data-provider-api-key-input]",
    ) as HTMLInputElement;
    fireEvent.change(input, { target: { value } });
    return input;
  };

  for (const provider of ["claude", "codex"] as const)
    it(`${provider}: saves a personal key from a password field, then shows the key state with a remove control`, async () => {
      const calls: { method: string; path: string; body: unknown }[] = [];
      setApiShim(async (method, path, body) => {
        calls.push({ method, path, body });
        if (path.endsWith("/refresh")) return { accounts: [] };
        return {
          accounts: [claude("personal", !path.endsWith("/remove"), provider)],
        };
      });
      const card = (apiKey: boolean) =>
        createElement(ProviderSignInCard, {
          provider,
          accounts: [
            claude("office", false, provider),
            claude("personal", apiKey, provider),
          ],
          canChangeOffice: true,
        });
      const view = render(card(false));
      const personal = half(view, "personal");
      expect(
        personal.querySelector("[data-provider-api-key-input]"),
      ).toBeNull();
      await act(async () => {
        fireEvent.click(
          personal.querySelector("[data-provider-api-key-open]")!,
        );
      });
      const input = typeKey(personal, KEY);
      expect(input.type).toBe("password");
      expect(["off", "new-password"]).toContain(
        input.getAttribute("autocomplete") ?? "",
      );
      await act(async () => {
        fireEvent.click(
          personal.querySelector("[data-provider-api-key-save]")!,
        );
      });
      const saves = calls.filter((c) => c.path.endsWith("/api-key"));
      expect(saves).toEqual([
        {
          method: "POST",
          path: `/api/me/provider-accounts/${provider}/api-key`,
          body: { scope: "personal", key: KEY },
        },
      ]);
      // The field is gone, and nothing on the card holds the key.
      expect(
        personal.querySelector("[data-provider-api-key-input]"),
      ).toBeNull();
      expect(view.container.innerHTML.includes(KEY)).toBe(false);

      view.rerender(card(true));
      const after = half(view, "personal");
      expect(
        after.querySelector("[data-provider-api-key-state]"),
      ).not.toBeNull();
      expect(
        after
          .querySelector("[data-provider-account-state]")
          ?.getAttribute("data-provider-account-state"),
      ).toBe("apiKey");
      expect(after.querySelector("[data-provider-api-key-open]")).toBeNull();
      await act(async () => {
        fireEvent.click(after.querySelector("[data-provider-api-key-remove]")!);
      });
      expect(calls.filter((c) => c.path.endsWith("/api-key/remove"))).toEqual([
        {
          method: "POST",
          path: `/api/me/provider-accounts/${provider}/api-key/remove`,
          body: { scope: "personal" },
        },
      ]);
      setApiShim(null);
    });

  it("Cancel drops the typed key: the field opens empty again", async () => {
    setApiShim(async (_m, path) => {
      throw new Error(`unexpected ${path}`);
    });
    const view = render(
      createElement(ProviderSignInCard, {
        provider: "claude",
        scopes: ["personal"],
        accounts: [claude("personal")],
      }),
    );
    const root = half(view, "personal");
    await act(async () => {
      fireEvent.click(root.querySelector("[data-provider-api-key-open]")!);
    });
    typeKey(root, KEY);
    await act(async () => {
      fireEvent.click(root.querySelector("[data-provider-api-key-cancel]")!);
    });
    expect(root.querySelector("[data-provider-api-key-input]")).toBeNull();
    await act(async () => {
      fireEvent.click(root.querySelector("[data-provider-api-key-open]")!);
    });
    expect(
      (root.querySelector("[data-provider-api-key-input]") as HTMLInputElement)
        .value,
    ).toBe("");
    setApiShim(null);
  });

  it("a refused save says so without the key, and keeps the field open", async () => {
    setApiShim(async (_m, path) => {
      if (path.endsWith("/api-key"))
        throw new ApiError(422, "invalid_api_key", "Invalid API key");
      return { accounts: [] };
    });
    const view = render(
      createElement(ProviderSignInCard, {
        provider: "claude",
        scopes: ["personal"],
        accounts: [claude("personal")],
      }),
    );
    const root = half(view, "personal");
    await act(async () => {
      fireEvent.click(root.querySelector("[data-provider-api-key-open]")!);
    });
    typeKey(root, KEY);
    await act(async () => {
      fireEvent.click(root.querySelector("[data-provider-api-key-save]")!);
    });
    const error = root.querySelector("[data-provider-api-key-error]");
    expect(error).not.toBeNull();
    expect(error!.textContent!.length).toBeGreaterThan(0);
    expect(view.container.textContent!.includes(KEY)).toBe(false);
    expect(root.querySelector("[data-provider-api-key-input]")).not.toBeNull();
    setApiShim(null);
  });

  for (const provider of ["claude", "codex"] as const)
    it(`${provider}: the office scope offers the key only to whoever may change the office`, () => {
      const card = (canChangeOffice: boolean) =>
        createElement(ProviderSignInCard, {
          provider,
          accounts: [
            claude("office", false, provider),
            claude("personal", false, provider),
          ],
          canChangeOffice,
        });
      const view = render(card(false));
      const offers = () => ({
        office: !!half(view, "office").querySelector(
          "[data-provider-api-key-open]",
        ),
        personal: !!half(view, "personal").querySelector(
          "[data-provider-api-key-open]",
        ),
      });
      expect(offers()).toEqual({ office: false, personal: true });
      view.rerender(card(true));
      expect(offers()).toEqual({ office: true, personal: true });
    });

  it("an owner's member card saves through the member's routes", async () => {
    const calls: { path: string; body: unknown }[] = [];
    setApiShim(async (_m, path, body) => {
      calls.push({ path, body });
      return { accounts: [claude("personal", true)] };
    });
    const base = "/api/users/Mia/provider-accounts";
    const view = render(
      createElement(ProviderSignInCard, {
        provider: "claude",
        scopes: ["personal"],
        accounts: [claude("personal")],
        member: {
          username: "Mia",
          base,
          started: () => {},
          reread: async () => {},
        },
      }),
    );
    const root = half(view, "personal");
    await act(async () => {
      fireEvent.click(root.querySelector("[data-provider-api-key-open]")!);
    });
    typeKey(root, KEY);
    await act(async () => {
      fireEvent.click(root.querySelector("[data-provider-api-key-save]")!);
    });
    const save = calls.find((c) => c.path.endsWith("/api-key"));
    expect(save?.path).toBe(`${base}/claude/api-key`);
    expect((save?.body as { key?: string } | undefined)?.key).toBe(KEY);
    setApiShim(null);
  });
}

// On Model providers a provider is a short block (task 92c30c31): every
// button in one row, and what a button opens goes under it.
{
  const signedIn = (provider: "claude" | "codex") =>
    render(
      createElement(ProviderSignInCard, {
        provider,
        scopes: ["office"],
        canChangeOffice: true,
        pageLook: true,
        accounts: [
          {
            provider,
            scope: "office",
            accountStatus: "connected",
            loginStatus: "idle",
            canBrowserLogin: true,
          },
        ],
      }),
    ).container;
  const click = (el: Element | null) => act(async () => fireEvent.click(el!));

  it("the page's block has its sign-in, Test, key and cloud buttons in one row, and a form under it", async () => {
    const row = (root: Element) => {
      const rows = root.querySelectorAll("[data-provider-actions]");
      const has = (selector: string) =>
        rows[0]?.querySelectorAll(selector).length ?? 0;
      return {
        rows: rows.length,
        signOut: has("[data-provider-sign-out]"),
        test: has("[data-sign-in-test]"),
        key: has("[data-provider-api-key-open]"),
        clouds: has("[data-claude-cloud-open]"),
      };
    };
    const own = { rows: 1, signOut: 1, test: 1, key: 1 };
    expect(row(signedIn("codex"))).toEqual({ ...own, clouds: 0 });
    const claude = signedIn("claude");
    expect(row(claude)).toEqual({ ...own, clouds: 2 });

    await click(claude.querySelector("[data-provider-api-key-open]"));
    const field = claude.querySelector("[data-provider-api-key-input]");
    expect({
      inRow: !!field?.closest("[data-provider-actions]"),
      under: !!field?.closest("[data-provider-row-detail]"),
    }).toEqual({ inRow: false, under: true });
  });

  // The replaced buttons keep their space: on a phone the row is two lines
  // high, and the page must not move (AGENTS.md "UI rules").
  it("the page's block offers only the two answers while it asks to confirm a sign-out, in the space of the row", async () => {
    const root = signedIn("claude");
    const buttons = () => {
      const all = [
        ...root.querySelectorAll("[data-provider-actions] button"),
      ].map((el) => el.closest<HTMLElement>("[inert]"));
      return {
        live: all.filter((inert) => inert === null).length,
        held: all.filter((inert) => inert?.style.visibility === "hidden")
          .length,
      };
    };
    expect(buttons()).toEqual({ live: 5, held: 0 });
    await click(root.querySelector("[data-provider-sign-out]"));
    expect(buttons()).toEqual({ live: 2, held: 5 });
    await click(root.querySelector('[role="dialog"] button'));
    expect(buttons()).toEqual({ live: 5, held: 0 });
  });
}
