// Settings -> Office -> Sign-in -> Company sign-in with an office that answers
// as the server does (task ab6183d8), for CompanySignInCard*.dom.test.tsx. A
// test loads it with `await import(...)` after setUpDomTestFile(), never
// statically, and calls resetCard() in beforeEach and endCard() in afterEach.

import { spyOn } from "bun:test";
import { render } from "@testing-library/react";
import { createElement } from "react";
import type {
  CompanyProviderWire,
  CompanySignInTestWire,
  CompanySignInWire,
} from "../../shared/contract-shapes.ts";
import { _testSetCompanySignInReady } from "../../shared/company-sign-in.ts";
import { ApiError } from "../api.ts";
import { CompanySignInCard } from "../components/CompanySignInCard.tsx";
import {
  click,
  mount,
  resetDrillIn,
  setRoute,
  settle,
  type,
  type View,
  writes,
} from "./drill-in-fixture.tsx";
import { onLanguage } from "./language-fixture.tsx";

export const AT_PROVIDER = "https://acme.okta.com/authorize?state=s";
export const OKTA: CompanyProviderWire = {
  issuer: "https://acme.okta.com",
  clientId: "office-client",
  domain: null,
  groupsClaim: "groups",
  secretEndsOn: null,
  secretSet: true,
};
export const NOTHING: CompanySignInWire = {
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
  provider: null,
  draft: null,
  blockers: ["provider_needed"],
  test: null,
  access: {
    version: "v1",
    chosen: false,
    allowedGroups: null,
    ownersGroup: null,
    autoMembers: true,
    newMembers: { rooms: [], pack: null },
  },
};
export const PASSED: CompanySignInTestWire = {
  ok: true,
  at: 1,
  name: "Ivy Admin",
  email: "ivy@acme.example",
  emailVerified: true,
  groups: [],
  entry: null,
  connected: false,
  offer: "offer-1",
};

export let assign: ReturnType<typeof spyOn>;
export function resetCard(): void {
  resetDrillIn();
  _testSetCompanySignInReady(true);
  assign = spyOn(window.location, "assign").mockImplementation(() => {});
}
export function endCard(): void {
  assign.mockRestore();
  _testSetCompanySignInReady(null);
}

export const find = (view: View, name: string) =>
  view.baseElement.querySelector<HTMLElement>(`[data-company-${name}]`);
// A yes or no: a failed assertion on an element prints the whole page.
export const there = (view: View, name: string) => find(view, name) !== null;
export const button = (view: View, name: string) =>
  view.baseElement.querySelector<HTMLButtonElement>(`[data-company-${name}]`);
export const field = (view: View, name: string) =>
  view.baseElement.querySelector<HTMLInputElement>(
    `[data-company-field="${name}"]`,
  );
export const sent = () =>
  writes().map((c) => [c.method, c.path, c.body ?? null]);

// The office's answers: a PUT saves a draft as the server does.
export let office: CompanySignInWire;
/** What another owner or the members did meanwhile. */
export function setOffice(next: Partial<CompanySignInWire>): void {
  office = { ...office, ...next };
}
function markMember(username: string, on: boolean): void {
  const { withoutAccount, marked } = office;
  const was = [...withoutAccount, ...marked].find(
    (m) => m.username === username,
  );
  const line = { username, owner: was?.owner === true };
  // Refused, they are in neither list.
  const back = !marked.some((m) => m.username === username && m.refused);
  const others = <T extends { username: string }>(list: T[]) =>
    list.filter((m) => m.username !== username);
  office = {
    ...office,
    withoutAccount: [...others(withoutAccount), ...(!on && back ? [line] : [])],
    marked: [...others(marked), ...(on ? [{ ...line, refused: false }] : [])],
  };
}
export async function card(
  state: Partial<CompanySignInWire> = {},
  inSettings = false,
  cannotStart: ApiError | null = null,
  paused: string[] = [],
  waiting: string[] = [],
): Promise<View> {
  office = { ...NOTHING, ...state };
  setRoute((method, path, body) => {
    if (path === "/api/company-sign-in/test") {
      if (cannotStart) throw cannotStart;
      return { url: AT_PROVIDER };
    }
    if (path === "/api/company-sign-in/enabled") {
      const { enabled } = body as { enabled: boolean };
      office = {
        ...office,
        enabled,
        onlyCompany: enabled && office.onlyCompany,
        provider: office.draft ?? office.provider,
        draft: null,
        blockers: [],
      };
      return office;
    }
    if (path === "/api/company-sign-in/only-company") {
      const { on } = body as { on: boolean };
      if (on && office.withoutAccount.length > 0)
        throw new ApiError(409, "members_without_account", "fixture: waits");
      office = { ...office, onlyCompany: on };
      return office;
    }
    if (path.endsWith("/company-account/mark")) {
      markMember(decodeURIComponent(path.split("/")[3]), method === "PUT");
      return null;
    }
    if (path.endsWith("/company-account/confirm")) return null;
    if (path === "/api/company-sign-in/paused")
      return {
        members: paused.map((username) => ({
          username,
          owner: false,
          refused: true,
          since: 1,
          cause: "provider",
          detail: null,
          waits: { schedules: 0, webhooks: 0, scheduledMessages: 0 },
        })),
      };
    if (path === "/api/company-sign-in/waiting")
      return {
        people: waiting.map((name) => ({
          id: name,
          name,
          email: null,
          groups: [],
          at: 1,
          why: "new",
          member: null,
          connect: false,
          restore: false,
          newName: name,
        })),
        more: false,
      };
    if (path !== "/api/company-sign-in") return undefined;
    if (method === "PUT" && (body as { draft?: null }).draft === null)
      office = { ...office, draft: null, blockers: [], test: null };
    else if (method === "PUT") {
      const { clientSecret: _s, ...values } = body as Record<string, unknown>;
      office = {
        ...office,
        draft: { ...OKTA, ...values } as CompanyProviderWire,
        blockers: ["test_needed"],
      };
    }
    return office;
  });
  if (inSettings)
    return mount({ initialTarget: { kind: "section", section: "signIn" } });
  const view = render(onLanguage("en", createElement(CompanySignInCard)));
  await settle();
  return view;
}
// The form of an office where company sign-in is not set up.
export const openForm = (view: View) => click(button(view, "set-up"));
export const pick = (view: View, kind: string) =>
  type(field(view, "kind"), kind);
export const enable = (view: View) =>
  view.baseElement.querySelector<HTMLInputElement>("[data-company-enable]");
