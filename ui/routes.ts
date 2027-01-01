// The office UI's full-page views are real URLs, and this module is the
// whole mapping between a path and a page. It is pure and DOM-free on purpose
// (ruling 6 of internal-docs/url-routing-loop.md): the table is unit-tested
// here, and App's wiring is covered by the render tests instead.
//
// Agent chats are deliberately NOT routes (ruling 3), so a chat and the office
// share one path, "/". The path of a tab or a Settings section
// (/integrations/mcp, /automations/runs, /settings/storage) opens it but is
// never written: the address bar shows the page's own path (tasks df206fe3,
// aecb79f9). An agent's
// address (/agents/<agentId>) opens that chat the same way, and the address
// bar shows "/" (task 680747d8).

import {
  ASK_LINK_PREFIX,
  askIdForSegment,
  askLinkFor,
  officeLinkFor,
  pathForPage,
  type Page,
  type PageLink,
} from "../shared/office-links.ts";

import {
  GMAIL_SIGN_IN_ERRORS,
  type GmailSignInError,
} from "../shared/gmail.ts";
import { topPage, type PageStack, type PageStackAction } from "./page-stack.ts";
import type { PresencePage } from "../shared/presence-pages.ts";

// The page list lives in shared/office-links.ts, where the server reads it
// to check an ask's link.
export { pathForPage, type Page };

/**
 * The page a pathname names, or null for the office.
 *
 * Trailing slashes are tolerated because a browser will follow one and the
 * route should still resolve. Matching is case-sensitive: `/Tasks` is not a
 * route, the same way it would not be on any other site.
 */
export function pageForPath(pathname: string): Page | null {
  // Only a trailing slash is forgiven. The leading slash is part of the route:
  // ruling 3 names four paths at the root, so "tasks" and "//tasks" are not
  // them. A switch rather than a lookup table, so "/constructor" cannot answer
  // with something inherited from Object.prototype.
  switch (pathname.replace(/\/+$/, "")) {
    case "/tasks":
      return "tasks";
    case "/automations":
      return "cronjobs";
    case "/apps":
      return "apps";
    case "/skills":
      return "skills";
    case "/integrations":
      return "integrations";
    case "/settings":
      return "settings";
    // The Inbox (task c952e551).
    case "/inbox/asks":
      return "asks";
    // A typed /inbox. Accepted, never produced.
    case "/inbox":
      return "asks";
    // The Inbox's Pages tab until pages became asks (task 74e8fc07), and the
    // Inbox tabs as their own pages until 2026-10-18. Accepted so an old link
    // or bookmark keeps working, never produced.
    case "/inbox/pages":
    case "/pager":
    case "/asks":
      return "asks";
    // "users" is what the settings page was called before it was renamed, and
    // the saved-spot parser still reads that name (ui/view-persistence.ts).
    // Accepted so an old link keeps working, never produced.
    case "/users":
      return "settings";
    // The automations page lived at /cronjobs until 2026-10-16. Accepted so
    // an old link keeps working, never produced.
    case "/cronjobs":
      return "cronjobs";
    // One ask (/inbox/asks/<askId>, task 84aadfab) and the tab and section
    // paths (/integrations/mcp), from the one link list.
    default:
      if (askIdForPath(pathname) !== null) return "asks";
      if (pathname.startsWith("/inbox/pages/")) return "asks";
      return pageLinkForPath(pathname)?.page ?? null;
  }
}

/** The page a pathname names, with its tab or section (`/integrations/<tab>`,
 *  `/automations/<tab>`, `/settings/<section>`), or null. The tab and section
 *  forms are accepted, never produced. A trailing slash is forgiven. */
export function pageLinkForPath(pathname: string): PageLink | null {
  return officeLinkFor(pathname.replace(/\/+$/, ""));
}

// The longest id the deep link accepts. Ids are 16 hex characters (8 on older
// pages); the bound only keeps a pasted URL from carrying junk into the view.
const PAGER_LINK_ID_MAX = 64;

/**
 * The page id in a Discord or push link from before pages were asks,
 * `<origin>/?pager=<id>`, or null. The parameter opens the Inbox on the page's
 * ask (askIdForPage in ui/inbox.ts) on any path.
 */
export function pagerIdForSearch(search: string): string | null {
  const id = new URLSearchParams(search).get("pager")?.trim() ?? "";
  return id.length > 0 && id.length <= PAGER_LINK_ID_MAX ? id : null;
}

/**
 * The agent an address names, `/agents/<agentId>` (the ask link form,
 * shared/office-links.ts), or null. The app widget links an agent's name
 * here (task 680747d8). Accepted, never produced: the office opens the chat
 * and the address bar shows "/". A trailing slash is forgiven.
 */
export function agentIdForPath(pathname: string): string | null {
  const link = askLinkFor(pathname.replace(/\/+$/, ""));
  return link && "agentId" in link ? link.agentId : null;
}

/**
 * The ask an address names, `/inbox/asks/<askId>` (task 84aadfab), or null.
 * Accepted, never produced: the Asks tab pins the ask and the address bar
 * shows /inbox/asks. A trailing slash is forgiven.
 */
export function askIdForPath(pathname: string): string | null {
  const path = pathname.replace(/\/+$/, "");
  return path.startsWith(ASK_LINK_PREFIX)
    ? askIdForSegment(path.slice(ASK_LINK_PREFIX.length))
    : null;
}

/**
 * Where a company sign-in ends that started in Settings
 * (`/?settings=<door>`, server/company-sign-in/http.ts): the page that shows
 * the test's result, or the account to connect. Null for any other value.
 */
export type SettingsDoor = "company-sign-in" | "company-account";
export function settingsDoorForSearch(search: string): SettingsDoor | null {
  const door = new URLSearchParams(search).get("settings");
  return door === "company-sign-in" || door === "company-account" ? door : null;
}

/** The page the URL opens at boot: the pager link first, then the path. */
export function pageForLocation(pathname: string, search: string): Page | null {
  if (pagerIdForSearch(search) !== null) return "asks";
  if (settingsDoorForSearch(search) !== null) return "settings";
  const page = pageForPath(pathname);
  // An MCP sign-in started before the Integrations page came back to
  // /settings; its result belongs on the Integrations page.
  if (page === "settings" && mcpSignInForSearch(search) !== null)
    return "integrations";
  return page;
}

/**
 * The result code of an MCP server sign-in that came back to the office
 * (`?mcpSignIn=<code>`, from server/routes/handlers/mcp-servers.ts), or null.
 */
export function mcpSignInForSearch(search: string): string | null {
  const code = new URLSearchParams(search).get("mcpSignIn")?.trim() ?? "";
  return code.length > 0 && code.length <= 64 ? code : null;
}

/**
 * How a Gmail sign-in ended that came back to the office
 * (`/integrations?gmailSignIn=<code>`, from server/routes/handlers/gmail.ts):
 * "ok" or a GmailSignInError. Null for any other value.
 */
export function gmailSignInForSearch(
  search: string,
): "ok" | GmailSignInError | null {
  const code = new URLSearchParams(search).get("gmailSignIn");
  return code === "ok"
    ? code
    : (GMAIL_SIGN_IN_ERRORS.find((error) => error === code) ?? null);
}

export interface PageShortcutInput {
  key: string;
  isInput?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  /** Set only by the keyup path, when createLoneShiftTracker saw Shift
   *  pressed and released with no other key in between. */
  loneShift?: boolean;
}

/** What a page key does to the page stack, "home" when it closes the page
 *  that shows, or null when the key does nothing. */
export function pageShortcut(
  input: PageShortcutInput,
  stack: PageStack,
): Exclude<PageStackAction, { type: "set" }> | "home" | null {
  // Settings only opens; leaving it must pass its own unsaved-edit guard,
  // which lives in the mounted page.
  if (
    input.isInput ||
    topPage(stack) === "settings" ||
    input.metaKey ||
    input.ctrlKey ||
    input.altKey
  )
    return null;
  // Decided by the action, not by this stack: two keydowns can come before
  // React renders, and the second must read the first one's result.
  if (input.key === "t") return { type: "toggle", page: "tasks" };
  // Apps and the Inbox (task f55581c3) replace every page, and close only
  // when they show: under Tasks they come to the front.
  if (input.key === "a" || input.key === "i") {
    const page = input.key === "a" ? "apps" : "asks";
    return topPage(stack) === page ? "home" : { type: "only", page };
  }
  if (input.key === "s") return { type: "open", page: "settings" };
  return null;
}

export interface OfficeShortcutState {
  /** An agent's or a member's chat shows. */
  chatShown: boolean;
  stack: PageStack;
}

/** "o" goes to the room view, as the sidebar's Office row does (Nil,
 *  2026-12-17): true when a chat or a page covers the office, except
 *  Settings, which must pass its own unsaved-edit guard. */
export function officeShortcut(
  input: PageShortcutInput,
  state: OfficeShortcutState,
): boolean {
  if (
    input.key !== "o" ||
    input.isInput ||
    input.metaKey ||
    input.ctrlKey ||
    input.altKey
  )
    return false;
  const top = topPage(state.stack);
  if (top === "settings") return false;
  return state.chatShown || top !== null;
}

export interface BackRoomShortcutState {
  /** The current room has a back room: it is not the lobby. */
  hasBackRoom: boolean;
  backRoomOpen: boolean;
  /** An agent's log or a page shows over the office. */
  covered: boolean;
}

/** "b" goes between a room's front and its back room (Nil, 2026-10-15),
 *  and a lone Shift or Shift+Tab goes from the back room to the front
 *  (Nil, 2026-10-20): "open" or "close" the back room, or null when the key
 *  does nothing. */
export function backRoomShortcut(
  input: PageShortcutInput,
  state: BackRoomShortcutState,
): "open" | "close" | null {
  if (
    input.isInput ||
    input.metaKey ||
    input.ctrlKey ||
    input.altKey ||
    state.covered ||
    !state.hasBackRoom
  )
    return null;
  if (input.key === "b") return state.backRoomOpen ? "close" : "open";
  const toFront =
    (input.key === "Shift" && input.loneShift === true) ||
    (input.key === "Tab" && input.shiftKey === true);
  return toFront && state.backRoomOpen ? "close" : null;
}

export interface LoneShiftTracker {
  /** repeat is KeyboardEvent.repeat: a held key's auto-repeat. */
  keydown(key: string, repeat?: boolean): void;
  /** True when this keyup ends a Shift press with no other key in it. */
  keyup(key: string): boolean;
  /** Forget a pending Shift press (a click or a window blur). */
  reset(): void;
}

export function createLoneShiftTracker(): LoneShiftTracker {
  // True from a Shift keydown until another key, a reset or Shift's keyup.
  let armed = false;
  return {
    keydown(key, repeat = false) {
      // A held key's auto-repeat changes nothing: a Shift held through a
      // click stays spoiled.
      if (!repeat) armed = key === "Shift";
    },
    keyup(key) {
      if (key !== "Shift") return false;
      const lone = armed;
      armed = false;
      return lone;
    },
    reset() {
      armed = false;
    },
  };
}

/**
 * The wall item a member's ghost stands beside while this page is open, or
 * null when the page has none.
 */
export function presencePageFor(page: Page | null): PresencePage | null {
  switch (page) {
    case "tasks":
    case "apps":
    case "cronjobs":
    case "settings":
      return page;
    case "asks":
      return "inbox";
    case "skills":
    case "integrations":
    case null:
      return null;
  }
}

/** The office overview's address (task 6edb6b07). Read only at boot; while
 *  the overview shows and nothing deep covers it, the address bar shows it. */
export const OVERVIEW_PATH = "/overview";

/** True when a pathname names the office overview. A trailing slash is
 *  forgiven. */
export function isOverviewPath(pathname: string): boolean {
  return pathname.replace(/\/+$/, "") === OVERVIEW_PATH;
}

/** The path to replace the address with so it follows the store: "/overview"
 *  while the overview is open and nothing deep shows, "/" when it is closed
 *  and the address still names it; null when the address is already right
 *  (or a deep view owns it). */
export function overviewPathFor(
  overviewOpen: boolean,
  deep: boolean,
  pathname: string,
): string | null {
  if (deep) return null;
  if (overviewOpen) return pathname === OVERVIEW_PATH ? null : OVERVIEW_PATH;
  return isOverviewPath(pathname) ? "/" : null;
}
