// The office pages an ask can link to (task 3ea6fdb3), and the lists they
// come from: the UI's full-page views (ui/routes.ts), the Integrations
// sidebar tabs (ui/integrations/IntegrationsView.tsx), the Automations tabs
// and some Settings sections (task aecb79f9). The server checks a link
// against OFFICE_LINK_PATHS and the UI opens the page officeLinkFor names, so
// a new page or tab is a link target with no second list.
//
// A link is an office page name in path form, an agent's chat as
// /agents/<agentId> (task 9aaec0eb), or one ask as /inbox/asks/<askId>
// (task 84aadfab). The tab and section
// forms (/integrations/mcp) are also URL routes that the address bar accepts but
// never shows (ui/routes.ts, task df206fe3). The agent form is accepted the
// same way: it opens that chat and the address bar shows "/" (agentIdForPath,
// task 680747d8).

export const OFFICE_PAGES = [
  "tasks",
  "cronjobs",
  "apps",
  "skills",
  "integrations",
  "settings",
  "asks",
] as const;
export type Page = (typeof OFFICE_PAGES)[number];

export const INTEGRATIONS_TABS = [
  "providers",
  "mcp",
  "secrets",
  "variables",
  "voice",
  "browser",
  "computer",
  // Owners only: a room's GitHub issue link (task 7ac5ba2e).
  "github",
  // The viewer's own personal API tokens. They moved here from Settings (task
  // db800fd8).
  "api-tokens",
  // The viewer's own messaging apps, their chats and the message log.
  "messages",
] as const;
export type IntegrationsTab = (typeof INTEGRATIONS_TABS)[number];

/** The Automations tabs a path names, beyond Schedules, which the page's own
 *  path opens. */
export const AUTOMATIONS_TABS = ["webhooks", "runs"] as const;
export type AutomationsTab = (typeof AUTOMATIONS_TABS)[number];

/** The Settings sections a path names: the path's last segment, and the
 *  section it opens. */
export const SETTINGS_SECTIONS = {
  "sign-in": "signIn",
  mail: "mail",
  storage: "storage",
  enterprise: "enterprise",
  // The viewer's own (task 04db1d0c).
  notifications: "notifications",
} as const;
export type LinkedSettingsSection =
  (typeof SETTINGS_SECTIONS)[keyof typeof SETTINGS_SECTIONS];

/** The canonical path for a page, or "/" for the office. */
export function pathForPage(page: Page | null): string {
  if (page === null) return "/";
  if (page === "cronjobs") return "/automations";
  if (page === "asks") return "/inbox/asks";
  return `/${page}`;
}

export type VoiceRow = "calls" | "mic";

export interface PageLink {
  page: Page;
  tab?: IntegrationsTab;
  automationsTab?: AutomationsTab;
  settingsSection?: LinkedSettingsSection;
  // The ask an /inbox/asks/<askId> link opens in the Asks tab (task 84aadfab).
  askId?: string;
  // The agent the Asks tab filters to (the chat's ask stack, task 586ebfe1).
  // The UI sets it; no ask link does.
  onlyAgent?: string;
  // The row that the Voice tab marks: the phone button of a chat (task
  // 997aa51e) or a mic that is not set up (task b198ae59) opens it so. Never in
  // an address.
  voiceRow?: VoiceRow;
}

export interface AgentLink {
  agentId: string;
}

export type OfficeLink = PageLink | AgentLink;

const LINKS: ReadonlyArray<{ path: string; link: PageLink }> = [
  ...OFFICE_PAGES.map((page) => ({ path: pathForPage(page), link: { page } })),
  // The Inbox's Pages tab until pages became asks (task 74e8fc07): an ask
  // that links it, or an agent that still sends it, opens the Inbox.
  { path: "/inbox/pages", link: { page: "asks" } },
  ...INTEGRATIONS_TABS.map((tab) => ({
    path: `${pathForPage("integrations")}/${tab}`,
    link: { page: "integrations" as const, tab },
  })),
  // The Messages tab until task eea114cc: stored asks and older agents still
  // send it.
  {
    path: "/integrations/messaging",
    link: { page: "integrations", tab: "messages" },
  },
  ...AUTOMATIONS_TABS.map((automationsTab) => ({
    path: `${pathForPage("cronjobs")}/${automationsTab}`,
    link: { page: "cronjobs" as const, automationsTab },
  })),
  ...Object.entries(SETTINGS_SECTIONS).map(([segment, settingsSection]) => ({
    path: `${pathForPage("settings")}/${segment}`,
    link: { page: "settings" as const, settingsSection },
  })),
  // The Pager tab until task 04db1d0c: stored asks and older agents still send
  // it.
  {
    path: "/integrations/pager",
    link: { page: "settings", settingsSection: "notifications" },
  },
];

/** Every office page path an ask's `link` accepts. */
export const OFFICE_LINK_PATHS: readonly string[] = LINKS.map((l) => l.path);

/** The page a link names, or null. Exact match only: no aliases, no trailing
 *  slash, no query. */
export function officeLinkFor(path: unknown): PageLink | null {
  const found = LINKS.find((l) => l.path === path);
  return found ? { ...found.link } : null;
}

/** The agent-chat form of an ask's link: `/agents/<agentId>`. */
export const AGENT_LINK_PREFIX = "/agents/";

/** The one-ask form of an ask's link and of the address: `/inbox/asks/<askId>`. */
export const ASK_LINK_PREFIX = "/inbox/asks/";

/** The ask id a path segment holds: lowercase hex, 8 to 64 characters, or
 *  null. The one check of the address (ui/routes.ts askIdForPath) and of an
 *  ask's link. */
export function askIdForSegment(segment: string): string | null {
  return /^[0-9a-f]{8,64}$/.test(segment) ? segment : null;
}

/** The page or agent an ask's link names, or null. The agent form takes one
 *  non-empty segment; whether the agent exists is the caller's check. */
export function askLinkFor(path: unknown): OfficeLink | null {
  if (typeof path === "string" && path.startsWith(AGENT_LINK_PREFIX)) {
    const agentId = path.slice(AGENT_LINK_PREFIX.length);
    return agentId && !agentId.includes("/") ? { agentId } : null;
  }
  if (typeof path === "string" && path.startsWith(ASK_LINK_PREFIX)) {
    const askId = askIdForSegment(path.slice(ASK_LINK_PREFIX.length));
    return askId ? { page: "asks", askId } : null;
  }
  return officeLinkFor(path);
}

/** An outside page an ask's link names: the https URL to open and the site
 *  its button names (task 0355f4b7). */
export interface OutsideLink {
  url: string;
  site: string;
}

/** The longest outside link an ask or a value request takes. */
export const OUTSIDE_LINK_MAX = 2048;

const HTTPS_PREFIX = "https://";

/** The outside https page a link names, or null. Only a plain https URL:
 *  the URL parser repairs forms such as "https:github.com" or one with
 *  spaces, so those are refused and the button opens the address it names.
 *  `url` is the parse, `site` its host with one leading "www." removed; a
 *  host in another script stays in its ASCII form, so a lookalike shows. A
 *  user name or password in the URL is refused. */
export function outsideLinkFor(value: unknown): OutsideLink | null {
  if (
    typeof value !== "string" ||
    value.length > OUTSIDE_LINK_MAX ||
    !value.startsWith(HTTPS_PREFIX) ||
    // eslint-disable-next-line no-control-regex -- control characters are what it refuses
    /[\s\x00-\x1f\x7f]/.test(value)
  )
    return null;
  const authority = value.slice(HTTPS_PREFIX.length).split(/[/?#\\]/)[0];
  if (authority === "" || authority.includes("@")) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || !parsed.hostname) return null;
  if (parsed.username || parsed.password) return null;
  return { url: parsed.href, site: parsed.host.replace(/^www\./, "") };
}
