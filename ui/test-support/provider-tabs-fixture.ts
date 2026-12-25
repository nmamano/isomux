// Shared by the tests of the cards with Office-wide and Personal tabs (Model
// providers, task 92c30c31; Voice, task 6b3e5565): what the tabs show, and for
// Model providers the wires and the page on a live store (the cards read the
// accounts from it). Import it with
// `await import(...)` after setUpDomTestFile(), like every DOM module.

import { act, render } from "@testing-library/react";
import { createElement, useReducer } from "react";
import type { ProviderAccountWire } from "../../shared/types.ts";
import { DispatchCtx, reducer } from "../store.tsx";
import { OWNER, card, page, type View } from "./integrations-page-fixture.ts";

type Provider = "claude" | "codex";
type Scope = "office" | "personal";

export const wire = (
  provider: Provider,
  scope: Scope,
  over: Partial<ProviderAccountWire> = {},
): ProviderAccountWire => ({
  provider,
  scope,
  accountStatus: "connected",
  loginStatus: "idle",
  canBrowserLogin: true,
  ...over,
});
export const out = { accountStatus: "not_connected" } as const;
export const inUse = { effective: true } as const;

export function Page({ state }: { state: typeof OWNER }) {
  const [live, dispatch] = useReducer(reducer, state);
  return createElement(
    DispatchCtx.Provider,
    { value: dispatch },
    page({ ...live, users: state.users }),
  );
}
export async function mount(state: typeof OWNER = OWNER): Promise<View> {
  const view = render(createElement(Page, { state }));
  await act(async () => {});
  return view;
}

export const scopeTab = (view: View, scope: Scope) =>
  view.container.querySelector<HTMLElement>(`[data-scope-tab="${scope}"]`);
export const openTab = (view: View) =>
  [...view.container.querySelectorAll("[data-scope-tab]")]
    .filter((el) => el.getAttribute("aria-selected") === "true")
    .map((el) => el.getAttribute("data-scope-tab"));
export const reachable = (el: Element) => !el.closest("[inert]");
// The panels a member can reach, and whether the other one is out of sight
// while it keeps its place in the page.
export const panels = (view: View) => {
  const of = (scope: Scope) => {
    const inert = card(view, scope).closest<HTMLElement>("[inert]");
    return inert === null
      ? "shown"
      : inert.style.visibility === "hidden" &&
          inert.style.display !== "none" &&
          !inert.hidden
        ? "held"
        : `inert, visibility ${inert.style.visibility || "unset"}`;
  };
  return { office: of("office"), personal: of("personal") };
};

// The line of a tab: which of the shown member's agents run on it.
const line = (view: View, scope: Scope) => {
  const el = scopeTab(view, scope)?.querySelector("[data-scope-used]") ?? null;
  return {
    state: el?.getAttribute("data-scope-used") ?? "(no line)",
    works: el?.getAttribute("data-scope-works") ?? null,
    broken: el?.getAttribute("data-scope-broken") ?? null,
  };
};
export const lines = (view: View) => ({
  office: line(view, "office"),
  personal: line(view, "personal"),
});

export const block = (view: View, scope: Scope, provider: Provider) =>
  card(view, scope).querySelector<HTMLElement>(
    `[data-provider-card="${provider}"]`,
  )!;
