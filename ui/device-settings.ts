// Per-device local-only settings. Stored in localStorage; not synced across devices.
//
// `username` is the name of the member using this browser; `device` is an
// optional label for this connection point ("Phone", "Laptop", ...). Per-user
// preferences (notif rooms, managed variables, language) live
// server-side on the user record - see server/users.ts - and are edited from
// the Settings page, so they follow a member across devices. What stays here is what
// is genuinely about THIS browser.

import type {
  NotifRoomsSetting,
  ProviderAccountWire,
} from "../shared/types.ts";
import type {
  CompanySignInWire,
  EnterpriseViewRes,
  SkillEngine,
  SkillSource,
} from "../shared/contract-shapes.ts";
import type { AccountUsageRowShape } from "../shared/account-usage.ts";
import type { ChatCopyFormat } from "./log-view/plain-copy.ts";
import {
  COMPANY_PROVIDER_KINDS,
  companyProviderKind,
  type CompanyProviderKind,
} from "./company-provider.ts";
import { isLoopbackUrl } from "./webhook-helpers.ts";
import { isHostedOrigin } from "../shared/public-origin.ts";
import { COMPANY_LINES_MAX } from "../shared/company-sign-in.ts";
import {
  clampSidebarWidth,
  parseChatSidebarPages,
  parseChatSidebarShape,
  type ChatSidebarChoice,
  type ChatSidebarPage,
  type ChatSidebarSections,
  type ChatSidebarShape,
} from "./chat-sidebar.ts";
import { parseOfficeShape, type OfficeShape } from "./office-shape.ts";
import {
  FILTER_PRIORITIES,
  type PriorityFilterValue,
} from "./task-priority.ts";

const KEY_USERNAME = "isomux-username";
const KEY_DEVICE = "isomux-device";
const KEY_CHAT_COPY_FORMAT = "isomux-chat-copy-format";

// The chat bar's Copy format. Markdown unless this browser picked another.
export function getChatCopyFormat(): ChatCopyFormat {
  try {
    const stored = localStorage.getItem(KEY_CHAT_COPY_FORMAT);
    if (stored === "plain" || stored === "html") return stored;
  } catch {}
  return "markdown";
}

export function setChatCopyFormat(format: ChatCopyFormat): void {
  try {
    localStorage.setItem(KEY_CHAT_COPY_FORMAT, format);
  } catch {}
}

const KEY_CHAT_SIDEBAR = "isomux-chat-sidebar";

// The desktop chat sidebar, open or closed, as this browser last chose it.
// Null until the member toggles it (ui/chat-sidebar.ts sidebarStartsOpen).
export function getChatSidebar(): ChatSidebarChoice | null {
  try {
    const stored = localStorage.getItem(KEY_CHAT_SIDEBAR);
    if (stored === "open" || stored === "closed") return stored;
  } catch {}
  return null;
}

export function setChatSidebar(choice: ChatSidebarChoice): void {
  try {
    localStorage.setItem(KEY_CHAT_SIDEBAR, choice);
  } catch {}
}

// The chat sidebar's open sections on this device (task c23f23d0). Two tabs
// on one device share it: the last write wins, with no sync between them.
const KEY_CHAT_SIDEBAR_SECTIONS = "isomux-chat-sidebar-sections";

// Null when nothing is stored or the stored value is not a valid
// ChatSidebarSections.
export function getChatSidebarSections(): ChatSidebarSections | null {
  try {
    const raw: unknown = JSON.parse(
      localStorage.getItem(KEY_CHAT_SIDEBAR_SECTIONS) ?? "null",
    );
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const { rooms, back, more, lobby, pinned, recent, members, anchor } =
      raw as Record<string, unknown>;
    const ids = (v: unknown): v is string[] =>
      Array.isArray(v) && v.every((id) => typeof id === "string");
    if (
      ids(rooms) &&
      ids(back) &&
      typeof more === "boolean" &&
      typeof lobby === "boolean" &&
      (anchor === null || typeof anchor === "string")
    )
      return {
        rooms,
        back,
        more,
        lobby,
        // Absent before task 5dac6b9b: the sections start open.
        pinned: typeof pinned === "boolean" ? pinned : true,
        recent: typeof recent === "boolean" ? recent : true,
        ...(typeof members === "boolean" ? { members } : {}),
        anchor,
      };
  } catch {}
  return null;
}

export function setChatSidebarSections(sections: ChatSidebarSections): void {
  try {
    localStorage.setItem(KEY_CHAT_SIDEBAR_SECTIONS, JSON.stringify(sections));
  } catch {}
}

// The shape of the sidebar's list as last drawn on this device (task
// 4dcad6bf), for its placeholders while it loads.
const KEY_CHAT_SIDEBAR_SHAPE = "isomux-chat-sidebar-shape";

// Null when nothing is stored or the stored value is not a sane shape.
export function getChatSidebarShape(): ChatSidebarShape | null {
  try {
    return parseChatSidebarShape(
      JSON.parse(localStorage.getItem(KEY_CHAT_SIDEBAR_SHAPE) ?? "null"),
    );
  } catch {}
  return null;
}

export function setChatSidebarShape(shape: ChatSidebarShape): void {
  try {
    localStorage.setItem(KEY_CHAT_SIDEBAR_SHAPE, JSON.stringify(shape));
  } catch {}
}

// The office's tab bar and room scene as last drawn on this device (task
// ea29a8e2), for their placeholders while the office state loads.
const KEY_OFFICE_SHAPE = "isomux-office-shape";

// Null when nothing is stored or the stored value is not a sane shape.
export function getOfficeShape(): OfficeShape | null {
  try {
    return parseOfficeShape(
      JSON.parse(localStorage.getItem(KEY_OFFICE_SHAPE) ?? "null"),
    );
  } catch {}
  return null;
}

export function setOfficeShape(shape: OfficeShape): void {
  try {
    localStorage.setItem(KEY_OFFICE_SHAPE, JSON.stringify(shape));
  } catch {}
}

// The page rows the member's permissions showed at the last self record on
// this device (task f66e07e3), drawn before the next one arrives.
const KEY_CHAT_SIDEBAR_PAGES = "isomux-chat-sidebar-pages";

// Null when nothing valid is stored: every page row draws.
export function getChatSidebarPages(): ChatSidebarPage[] | null {
  try {
    return parseChatSidebarPages(
      JSON.parse(localStorage.getItem(KEY_CHAT_SIDEBAR_PAGES) ?? "null"),
    );
  } catch {}
  return null;
}

export function setChatSidebarPages(pages: ChatSidebarPage[]): void {
  try {
    localStorage.setItem(KEY_CHAT_SIDEBAR_PAGES, JSON.stringify(pages));
  } catch {}
}

const KEY_CHAT_SIDEBAR_WIDTH = "isomux-chat-sidebar-width";

// The sidebar's width on this device (task 5dac6b9b), clamped; null when
// nothing valid is stored.
export function getChatSidebarWidth(): number | null {
  try {
    const raw: unknown = JSON.parse(
      localStorage.getItem(KEY_CHAT_SIDEBAR_WIDTH) ?? "null",
    );
    if (typeof raw === "number" && Number.isFinite(raw))
      return clampSidebarWidth(raw);
  } catch {}
  return null;
}

export function setChatSidebarWidth(width: number): void {
  try {
    localStorage.setItem(
      KEY_CHAT_SIDEBAR_WIDTH,
      String(clampSidebarWidth(width)),
    );
  } catch {}
}

const LEGACY_KEY_DEFAULT_ROOM = "isomux-default-room";
const LEGACY_KEY_NOTIF_ROOMS = "isomux-notif-rooms";

export function getUsername(): string | null {
  if (typeof localStorage === "undefined") return null;
  return localStorage.getItem(KEY_USERNAME);
}

export function setUsername(name: string): void {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(KEY_USERNAME, name);
}

export function getDevice(): string | null {
  if (typeof localStorage === "undefined") return null;
  const v = localStorage.getItem(KEY_DEVICE);
  return v && v.trim() ? v : null;
}

export function setDevice(label: string | null): void {
  if (typeof localStorage === "undefined") return;
  if (label && label.trim()) localStorage.setItem(KEY_DEVICE, label.trim());
  else localStorage.removeItem(KEY_DEVICE);
}

// The Apps page filter, remembered on this device. It starts off.
export type AppFilter = "onlyMine";
const APP_FILTER_KEYS: Record<AppFilter, string> = {
  onlyMine: "isomux-apps-only-mine",
};

export function getAppFilter(filter: AppFilter): boolean {
  try {
    return localStorage.getItem(APP_FILTER_KEYS[filter]) === "true";
  } catch {
    return false;
  }
}

export function setAppFilter(filter: AppFilter, on: boolean): void {
  try {
    if (on) localStorage.setItem(APP_FILTER_KEYS[filter], "true");
    else localStorage.removeItem(APP_FILTER_KEYS[filter]);
  } catch {}
}

// The Inbox Asks tab's sort, remembered on this device. It starts as "agent",
// and a value this build does not know reads as "agent".
export type AsksSort = "agent" | "room" | "priority" | "age";
export const ASKS_SORTS: readonly AsksSort[] = [
  "agent",
  "room",
  "priority",
  "age",
];
const KEY_ASKS_SORT = "isomux-asks-sort";

export function getAsksSort(): AsksSort {
  try {
    const stored = localStorage.getItem(KEY_ASKS_SORT);
    return ASKS_SORTS.find((sort) => sort === stored) ?? "agent";
  } catch {
    return "agent";
  }
}

export function setAsksSort(sort: AsksSort): void {
  try {
    if (sort === "agent") localStorage.removeItem(KEY_ASKS_SORT);
    else localStorage.setItem(KEY_ASKS_SORT, sort);
  } catch {}
}

// The direction of the Asks tab's sort, remembered on this device. It starts
// as "asc", and a value this build does not know reads as "asc".
export type AsksSortDir = "asc" | "desc";

const KEY_ASKS_SORT_DIR = "isomux-asks-sort-dir";

export function getAsksSortDir(): AsksSortDir {
  try {
    return localStorage.getItem(KEY_ASKS_SORT_DIR) === "desc" ? "desc" : "asc";
  } catch {
    return "asc";
  }
}

export function setAsksSortDir(dir: AsksSortDir): void {
  try {
    if (dir === "asc") localStorage.removeItem(KEY_ASKS_SORT_DIR);
    else localStorage.setItem(KEY_ASKS_SORT_DIR, dir);
  } catch {}
}

// Whose asks the Inbox Asks tab lists for an office owner, remembered on
// this device: their own, every member's, or one other member's.
export type AsksMember =
  { kind: "mine" } | { kind: "all" } | { kind: "member"; name: string };

// Stored as "all" or "member:<name>", so a member named "all" or "mine"
// stays a member; nothing is mine, and so is a value this build does not
// know.
const KEY_ASKS_MEMBER = "isomux-asks-member";
const MEMBER_PREFIX = "member:";

export function getAsksMember(): AsksMember {
  try {
    const stored = localStorage.getItem(KEY_ASKS_MEMBER);
    if (stored === "all") return { kind: "all" };
    if (
      stored?.startsWith(MEMBER_PREFIX) &&
      stored.length > MEMBER_PREFIX.length
    )
      return { kind: "member", name: stored.slice(MEMBER_PREFIX.length) };
  } catch {}
  return { kind: "mine" };
}

export function setAsksMember(member: AsksMember): void {
  try {
    if (member.kind === "mine") localStorage.removeItem(KEY_ASKS_MEMBER);
    else
      localStorage.setItem(
        KEY_ASKS_MEMBER,
        member.kind === "all" ? "all" : MEMBER_PREFIX + member.name,
      );
  } catch {}
}

// The Inbox Asks tab's filters, remembered on this device: the rooms and the
// agents the member unchecked, and the checked priorities. They start as all.
export interface AsksFilterSetting {
  uncheckedRooms: string[];
  uncheckedAgents: string[];
  priorities: PriorityFilterValue[];
}

const KEY_ASKS_FILTER = "isomux-asks-filter";

const isAllAsksFilter = (filter: AsksFilterSetting) =>
  filter.uncheckedRooms.length === 0 &&
  filter.uncheckedAgents.length === 0 &&
  FILTER_PRIORITIES.every((p) => filter.priorities.includes(p));

const stringIds = (ids: unknown[]) =>
  ids.filter((id): id is string => typeof id === "string");

// A value that is not this shape reads as all; a room or agent id that is not
// a string, or a level this build does not know, is dropped. A value stored
// before the agent filter (task b3cb0a41), with no agent list, keeps its rooms
// and priorities and shows every agent.
export function getAsksFilter(): AsksFilterSetting {
  try {
    const stored: unknown = JSON.parse(
      localStorage.getItem(KEY_ASKS_FILTER) ?? "null",
    );
    if (stored && typeof stored === "object") {
      const { uncheckedRooms, uncheckedAgents, priorities } = stored as Record<
        string,
        unknown
      >;
      if (Array.isArray(uncheckedRooms) && Array.isArray(priorities)) {
        return {
          uncheckedRooms: stringIds(uncheckedRooms),
          uncheckedAgents: Array.isArray(uncheckedAgents)
            ? stringIds(uncheckedAgents)
            : [],
          priorities: FILTER_PRIORITIES.filter((p) => priorities.includes(p)),
        };
      }
    }
  } catch {}
  return {
    uncheckedRooms: [],
    uncheckedAgents: [],
    priorities: [...FILTER_PRIORITIES],
  };
}

export function setAsksFilter(filter: AsksFilterSetting): void {
  try {
    if (isAllAsksFilter(filter)) localStorage.removeItem(KEY_ASKS_FILTER);
    else localStorage.setItem(KEY_ASKS_FILTER, JSON.stringify(filter));
  } catch {}
}

// Whether the member closed the office's "Install as app" notice
// (OfficeInstallNotice) or installed from it on this device. It shows until
// then.
const KEY_INSTALL_NOTICE_SEEN = "isomux-install-notice-dismissed";

export function officeInstallNoticeSeen(): boolean {
  try {
    return localStorage.getItem(KEY_INSTALL_NOTICE_SEEN) !== null;
  } catch {
    return false;
  }
}

export function markOfficeInstallNoticeSeen(): void {
  try {
    localStorage.setItem(KEY_INSTALL_NOTICE_SEEN, "1");
  } catch {}
}

// Read legacy localStorage prefs used during the one-shot claim_user
// migration. Once the server acks the claim, the corresponding keys can be
// cleared via `clearLegacyUserPrefs()` so they don't drift. The legacy
// default-room key is no longer read (the Default Room setting was removed),
// but clearLegacyUserPrefs still sweeps it so stale keys don't linger.
export function readLegacyUserPrefs(): {
  notifRooms: NotifRoomsSetting;
} {
  if (typeof localStorage === "undefined") return { notifRooms: [] };
  const raw = localStorage.getItem(LEGACY_KEY_NOTIF_ROOMS);
  let notifRooms: NotifRoomsSetting = [];
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (
        Array.isArray(parsed) &&
        parsed.every((x): x is string => typeof x === "string")
      ) {
        notifRooms = parsed;
      }
      // Legacy "all" sentinel collapses to []; the user can re-enable
      // notifications per-room through the Settings page if they want.
    } catch {}
  }
  return { notifRooms };
}

export function clearLegacyUserPrefs(): void {
  if (typeof localStorage === "undefined") return;
  localStorage.removeItem(LEGACY_KEY_DEFAULT_ROOM);
  localStorage.removeItem(LEGACY_KEY_NOTIF_ROOMS);
}

export { shouldNotifyRoom } from "../shared/notif-rooms.ts";

export type { NotifRoomsSetting };

// The Integrations page's last tab, remembered on this device (Nil,
// 2026-10-13). Read against the tabs the viewer has now: a stored value that
// is none of them (an older build's tab, junk) reads as no choice.
const KEY_INTEGRATIONS_TAB = "isomux-integrations-tab";

export function getIntegrationsTab<T extends string>(
  tabs: readonly T[],
): T | null {
  try {
    const raw = localStorage.getItem(KEY_INTEGRATIONS_TAB);
    // The Messages tab's id until task eea114cc.
    const stored = raw === "messaging" ? "messages" : raw;
    return tabs.find((tab) => tab === stored) ?? null;
  } catch {
    return null;
  }
}

export function setIntegrationsTab(tab: string): void {
  try {
    localStorage.setItem(KEY_INTEGRATIONS_TAB, tab);
  } catch {}
}

// The Settings sidebar groups a member opened on this device (Rooms,
// Members), by group id. A group not in the set starts collapsed.
// Stored as a JSON array of group ids; a value that is not one reads as none.
const KEY_SETTINGS_GROUPS_OPEN = "isomux-settings-groups-open";

export function getSettingsGroupsOpen(): Set<string> {
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(KEY_SETTINGS_GROUPS_OPEN) ?? "[]",
    );
    return Array.isArray(parsed) && parsed.every((id) => typeof id === "string")
      ? new Set(parsed)
      : new Set();
  } catch {
    return new Set();
  }
}

export function setSettingsGroupOpen(id: string, open: boolean): void {
  const ids = getSettingsGroupsOpen();
  if (open) ids.add(id);
  else ids.delete(id);
  try {
    localStorage.setItem(KEY_SETTINGS_GROUPS_OPEN, JSON.stringify([...ids]));
  } catch {}
}

// Whether this page is on a Hosted office's address. False outside a browser
// page (a render to a string), as on a self-hosted office.
export function onHostedOrigin(): boolean {
  return (
    typeof window !== "undefined" && isHostedOrigin(window.location.origin)
  );
}

// What a pane showed when it last loaded on this device. While it loads
// again, it holds that layout, so it keeps its height when the answer arrives
// (task 0eab60fd). Before a pane's first load on a device it holds the layout
// a first visit most likely gets, usually its fuller one (`fallback`). `read`
// returns null for a stored value it cannot use.
function getHeldLayout<T>(
  key: string,
  read: (raw: Record<string, unknown>) => T | null,
  fallback: T,
): T {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (raw && typeof raw === "object" && !Array.isArray(raw))
      return read(raw as Record<string, unknown>) ?? fallback;
  } catch {}
  return fallback;
}

function setHeldLayout(key: string, layout: object): void {
  try {
    localStorage.setItem(key, JSON.stringify(layout));
  } catch {}
}

// The member usage card: the share row, and how many status lines. Its read
// waits on the providers only while the cap is on, so the fuller layout is
// also the load long enough to see.
const KEY_MEMBER_USAGE_LAYOUT = "isomux-member-usage-layout";

export type MemberUsageLayout = { share: boolean; status: number };

export function getMemberUsageLayout(): MemberUsageLayout {
  return getHeldLayout(
    KEY_MEMBER_USAGE_LAYOUT,
    ({ share, status }) =>
      typeof share === "boolean" &&
      typeof status === "number" &&
      Number.isInteger(status) &&
      status >= 0 &&
      status <= 4
        ? { share, status }
        : null,
    { share: true, status: 2 },
  );
}

export function setMemberUsageLayout(layout: MemberUsageLayout): void {
  setHeldLayout(KEY_MEMBER_USAGE_LAYOUT, layout);
}

// Integrations → Model providers: the rows the account usage card drew last
// (tasks 3e70b6d4, faf036ad). A first visit holds one office row. A layout
// stored in an older shape is dropped.
const KEY_ACCOUNT_USAGE_LAYOUT = "isomux-account-usage-layout";
const ACCOUNT_USAGE_STATES: readonly unknown[] = [
  "usage",
  "no_limit",
  "signed_out",
  "expired",
  "failed",
];

function accountUsageShape(raw: unknown): AccountUsageRowShape | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { state, office, email } = raw as Record<string, unknown>;
  return ACCOUNT_USAGE_STATES.includes(state) &&
    typeof office === "boolean" &&
    typeof email === "boolean"
    ? { state: state as AccountUsageRowShape["state"], office, email }
    : null;
}

export function getAccountUsageLayout(): AccountUsageRowShape[] {
  return getHeldLayout<{ rows: AccountUsageRowShape[] }>(
    KEY_ACCOUNT_USAGE_LAYOUT,
    ({ rows }) => {
      if (!Array.isArray(rows) || rows.length > 50) return null;
      const shapes = rows.map(accountUsageShape);
      return shapes.every((shape) => shape !== null) ? { rows: shapes } : null;
    },
    { rows: [{ state: "usage", office: true, email: true }] },
  ).rows;
}

export function setAccountUsageLayout(rows: AccountUsageRowShape[]): void {
  setHeldLayout(KEY_ACCOUNT_USAGE_LAYOUT, { rows });
}

// Settings → Access: a hosted office's card, or the switch and, when it is
// on, the public URL field.
const KEY_EXTERNAL_ACCESS_LAYOUT = "isomux-external-access-layout";

export type ExternalAccessLayout = { hosted: boolean; enabled: boolean };

export function getExternalAccessLayout(): ExternalAccessLayout {
  return getHeldLayout(
    KEY_EXTERNAL_ACCESS_LAYOUT,
    ({ hosted, enabled }) =>
      typeof hosted === "boolean" && typeof enabled === "boolean"
        ? { hosted, enabled }
        : null,
    // A first visit: a page on an isomux.app address is a Hosted office's,
    // and a page served from outside this machine reached the office from
    // outside, so its external access is on.
    {
      hosted: onHostedOrigin(),
      enabled: !isLoopbackUrl(window.location.origin),
    },
  );
}

export function setExternalAccessLayout(layout: ExternalAccessLayout): void {
  setHeldLayout(KEY_EXTERNAL_ACCESS_LAYOUT, layout);
}

// Settings → Office → Mail: whether the pane shows the relay choice (a Hosted
// office), which form it showed (the relay key or the SMTP account), and
// whether mail was set up (the test and turn-off buttons, your own email).
const KEY_MAIL_LAYOUT = "isomux-mail-layout";

export type MailLayout = {
  relayAvailable: boolean;
  mode: "smtp" | "relay";
  configured: boolean;
};

export function getMailLayout(): MailLayout {
  const hosted = onHostedOrigin();
  return getHeldLayout(
    KEY_MAIL_LAYOUT,
    ({ relayAvailable, mode, configured }) =>
      typeof relayAvailable === "boolean" &&
      (mode === "smtp" || mode === "relay") &&
      typeof configured === "boolean"
        ? { relayAvailable, mode, configured }
        : null,
    // A first visit: a page on an isomux.app address is a Hosted office's,
    // which is offered the relay first.
    {
      relayAvailable: hosted,
      mode: hosted ? "relay" : "smtp",
      configured: false,
    },
  );
}

export function setMailLayout(layout: MailLayout): void {
  setHeldLayout(KEY_MAIL_LAYOUT, layout);
}

// Settings → Office → Enterprise: whether the office has the Enterprise box
// (the sidebar row), and which parts of the pane it showed.
export type EnterpriseLayout = {
  available: boolean;
  enabled: boolean;
  connected: boolean;
  locked: boolean;
  problem: boolean;
};

const KEY_ENTERPRISE_LAYOUT = "isomux-enterprise-layout";

// What this device keeps of an answer, so Settings draws the same row and
// the same pane while the next read waits (task 3755fad4).
export function enterpriseLayoutOf(view: EnterpriseViewRes): EnterpriseLayout {
  return {
    available: view.available,
    enabled: view.enabled,
    connected: view.connected !== null,
    locked: view.locked,
    problem: view.problem !== null,
  };
}

export function getEnterpriseLayout(): EnterpriseLayout {
  return getHeldLayout(
    KEY_ENTERPRISE_LAYOUT,
    ({ available, enabled, connected, locked, problem }) =>
      typeof available === "boolean" &&
      typeof enabled === "boolean" &&
      typeof connected === "boolean" &&
      typeof locked === "boolean" &&
      typeof problem === "boolean"
        ? { available, enabled, connected, locked, problem }
        : null,
    // A first visit: every office but a Hosted one has the box, and a page on
    // an isomux.app address is a Hosted office's.
    {
      available: !onHostedOrigin(),
      enabled: false,
      connected: false,
      locked: false,
      problem: false,
    },
  );
}

export function setEnterpriseLayout(layout: EnterpriseLayout): void {
  setHeldLayout(KEY_ENTERPRISE_LAYOUT, layout);
}

// Settings → Usage: how many rows each table had.
export type UsageLayout = { agents: number; rooms: number; schedules: number };

const KEY_USAGE_LAYOUT = "isomux-usage-layout";

// A sanity bound only: the counts are exact, so a lower cap would bring the
// growth back.
const ROW_COUNT_MAX = 1000;
const isRowCount = (n: unknown): n is number =>
  typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= ROW_COUNT_MAX;

// `fallback` is what the reader sees of the office, for a first visit.
export function getUsageLayout(fallback: UsageLayout): UsageLayout {
  return getHeldLayout(
    KEY_USAGE_LAYOUT,
    ({ agents, rooms, schedules }) =>
      isRowCount(agents) && isRowCount(rooms) && isRowCount(schedules)
        ? { agents, rooms, schedules }
        : null,
    fallback,
  );
}

export function setUsageLayout(layout: UsageLayout): void {
  setHeldLayout(KEY_USAGE_LAYOUT, layout);
}

// Settings → Office → Sign-in → Company sign-in: which parts the card showed,
// and the lines of its lists. No names.
export type CompanySignInLayout = {
  // The form shows, and not the closed card with Set up.
  setUp: boolean;
  enabled: boolean;
  kind: CompanyProviderKind;
  // How long the redirect address is. 0: there is none without a Public URL, and
  // one line says so.
  address: number;
  // "More" opens by itself for the day on which the client secret ends.
  more: boolean;
  // Saved values that are not live yet, with their two buttons.
  waiting: boolean;
  who: "everyone" | "groups" | null;
  groups: number;
  // The note under the owners group; "too": it is not one of the allowed groups,
  // which the note then says.
  owners: "none" | "in" | "too";
  onlyCompany: boolean;
  // No owner could sign in on a day without the provider.
  advice: boolean;
  without: number;
  marked: number;
  // The two lists that load after the settings, at most COMPANY_LINES_MAX lines:
  // whether each has the button for a member, as such a line is higher on a
  // phone.
  people: readonly boolean[];
  paused: readonly boolean[];
};

const KEY_COMPANY_SIGN_IN_LAYOUT = "isomux-company-sign-in-layout";

const isCompanyLines = (v: unknown): v is boolean[] =>
  Array.isArray(v) &&
  v.length <= COMPANY_LINES_MAX &&
  v.every((line) => typeof line === "boolean");

// Whether an owner can sign in without the provider. One in the first list has
// no way in while "Only company accounts" is on.
export const companyOwnerComesIn = ({
  onlyCompany,
  withoutAccount,
  marked,
}: Pick<
  CompanySignInWire,
  "onlyCompany" | "withoutAccount" | "marked"
>): boolean =>
  marked.some(({ owner }) => owner) ||
  (!onlyCompany && withoutAccount.some(({ owner }) => owner));

// Nobody saved values of a provider yet: the card is closed then.
export const companySignInSetUp = ({
  enabled,
  provider,
  draft,
}: Pick<CompanySignInWire, "enabled" | "provider" | "draft">): boolean =>
  enabled || provider !== null || draft !== null;

export function companySignInLayoutOf(
  state: CompanySignInWire,
  { people, paused }: Pick<CompanySignInLayout, "people" | "paused">,
): CompanySignInLayout {
  const { enabled, access, draft, provider } = state;
  const shown = draft ?? provider;
  const { allowedGroups, ownersGroup } = access;
  const count = (n: number) => Math.min(n, ROW_COUNT_MAX);
  return {
    setUp: companySignInSetUp(state),
    enabled,
    kind: shown ? companyProviderKind(shown.issuer) : "okta",
    address: count(state.redirectUri?.length ?? 0),
    more: !!shown?.secretEndsOn,
    waiting: enabled && draft !== null,
    who: !access.chosen ? null : allowedGroups ? "groups" : "everyone",
    groups: count(allowedGroups?.length ?? 0),
    owners:
      ownersGroup === null
        ? "none"
        : allowedGroups && !allowedGroups.includes(ownersGroup)
          ? "too"
          : "in",
    onlyCompany: state.onlyCompany,
    advice: enabled && !companyOwnerComesIn(state),
    without: enabled ? count(state.withoutAccount.length) : 0,
    marked: enabled ? count(state.marked.length) : 0,
    people: people.slice(0, COMPANY_LINES_MAX),
    paused: paused.slice(0, COMPANY_LINES_MAX),
  };
}

// `enabled`: what the session says, for a first visit.
export function getCompanySignInLayout(enabled: boolean): CompanySignInLayout {
  return getHeldLayout(KEY_COMPANY_SIGN_IN_LAYOUT, readCompanySignInLayout, {
    setUp: enabled,
    enabled,
    kind: "okta",
    // As the external access card guesses.
    address: isLoopbackUrl(window.location.origin)
      ? 0
      : `${window.location.origin}/auth/company/callback`.length,
    more: false,
    waiting: false,
    who: enabled ? "groups" : null,
    groups: enabled ? 1 : 0,
    owners: "none",
    onlyCompany: false,
    advice: enabled,
    without: 0,
    marked: 0,
    people: [],
    paused: [],
  });
}

function readCompanySignInLayout(
  raw: Record<string, unknown>,
): CompanySignInLayout | null {
  const { setUp, enabled, kind, address, more, waiting, who, groups } = raw;
  const { owners, onlyCompany, advice, without, marked, people, paused } = raw;
  const known = COMPANY_PROVIDER_KINDS.find((one) => one === kind);
  return typeof setUp === "boolean" &&
    typeof enabled === "boolean" &&
    known &&
    isRowCount(address) &&
    typeof more === "boolean" &&
    typeof waiting === "boolean" &&
    (who === "everyone" || who === "groups" || who === null) &&
    isRowCount(groups) &&
    (owners === "none" || owners === "in" || owners === "too") &&
    typeof onlyCompany === "boolean" &&
    typeof advice === "boolean" &&
    isRowCount(without) &&
    isRowCount(marked) &&
    isCompanyLines(people) &&
    isCompanyLines(paused)
    ? {
        setUp,
        enabled,
        kind: known,
        address,
        more,
        waiting,
        who,
        groups,
        owners,
        onlyCompany,
        advice,
        without,
        marked,
        people,
        paused,
      }
    : null;
}

export function setCompanySignInLayout(layout: CompanySignInLayout): void {
  setHeldLayout(KEY_COMPANY_SIGN_IN_LAYOUT, layout);
}

// Settings → Move office: whether the move-in card showed the not-fresh
// blocker, and how many reasons it listed. The held card order follows it.
export type MoveInLayout = { blocked: boolean; reasons: number };

const KEY_MOVE_IN_LAYOUT = "isomux-move-in-layout";

// `fallback` is the caller's guess from the office state, for a first visit.
export function getMoveInLayout(fallback: MoveInLayout): MoveInLayout {
  return getHeldLayout(
    KEY_MOVE_IN_LAYOUT,
    ({ blocked, reasons }) =>
      typeof blocked === "boolean" && isRowCount(reasons)
        ? { blocked, reasons }
        : null,
    fallback,
  );
}

export function setMoveInLayout(layout: MoveInLayout): void {
  setHeldLayout(KEY_MOVE_IN_LAYOUT, layout);
}

// Settings → Finish the copy: what it listed last. Each row, by whether a
// value is typed in it (else it has a line of text and a button), and how many
// members. Nothing: the menu has no such page.
export type CopySetupLayout = { rows: boolean[]; members: number };

const KEY_COPY_SETUP_LAYOUT = "isomux-copy-setup-layout";

export function getCopySetupLayout(): CopySetupLayout {
  return getHeldLayout(
    KEY_COPY_SETUP_LAYOUT,
    ({ rows, members }) =>
      Array.isArray(rows) &&
      rows.length <= ROW_COUNT_MAX &&
      rows.every((row) => typeof row === "boolean") &&
      isRowCount(members)
        ? { rows, members }
        : null,
    { rows: [], members: 0 },
  );
}

export function setCopySetupLayout({ rows, members }: CopySetupLayout): void {
  setHeldLayout(KEY_COPY_SETUP_LAYOUT, {
    rows: rows.slice(0, ROW_COUNT_MAX),
    members: Math.min(members, ROW_COUNT_MAX),
  });
}

// Settings → Storage: whether the automatic cleanup showed its last-run line.
export type StorageLayout = { lastRun: boolean };

const KEY_STORAGE_LAYOUT = "isomux-storage-layout";

export function getStorageLayout(): StorageLayout {
  return getHeldLayout(
    KEY_STORAGE_LAYOUT,
    ({ lastRun }) => (typeof lastRun === "boolean" ? { lastRun } : null),
    // The cleanup runs on its own, so most offices have a last run.
    { lastRun: true },
  );
}

export function setStorageLayout(layout: StorageLayout): void {
  setHeldLayout(KEY_STORAGE_LAYOUT, layout);
}

// Automations → Webhooks: how many rows the list showed, after the room
// filter (at most WEBHOOKS_HELD_ROWS_MAX).
const KEY_WEBHOOKS_LAYOUT = "isomux-webhooks-layout";
export const WEBHOOKS_HELD_ROWS_MAX = 20;

export type WebhooksLayout = { rows: number };

export function getWebhooksLayout(): WebhooksLayout {
  return getHeldLayout(
    KEY_WEBHOOKS_LAYOUT,
    ({ rows }) =>
      typeof rows === "number" &&
      Number.isInteger(rows) &&
      rows >= 0 &&
      rows <= WEBHOOKS_HELD_ROWS_MAX
        ? { rows }
        : null,
    // The fuller layout: the table with one row, not the empty box.
    { rows: 1 },
  );
}

export function setWebhooksLayout(layout: WebhooksLayout): void {
  setHeldLayout(KEY_WEBHOOKS_LAYOUT, {
    rows: Math.min(layout.rows, WEBHOOKS_HELD_ROWS_MAX),
  });
}

// The API token cards: how many a member's token list showed when it last
// loaded on this device, per member name (at most API_TOKENS_HELD_MAX).
// Unknown: 0, the one Loading line where "No API tokens" will be. By name, not
// id: the demo makes new ids at each boot, so an id key never holds there. A
// rename costs one jump on the next visit.
export const API_TOKENS_HELD_MAX = 20;

const KEY_API_TOKENS_LAYOUT = "isomux-api-tokens-layout";

const isApiTokensCount = (n: unknown): n is number =>
  typeof n === "number" &&
  Number.isInteger(n) &&
  n >= 0 &&
  n <= API_TOKENS_HELD_MAX;

function apiTokensCounts(): Record<string, number> {
  return getHeldLayout(
    KEY_API_TOKENS_LAYOUT,
    (raw) =>
      Object.fromEntries(
        Object.entries(raw).filter(([, n]) => isApiTokensCount(n)),
      ) as Record<string, number>,
    {},
  );
}

// Null: the session has not named the member yet. The count is then the one
// member's this device knows; with more than one it is 0, and the rows come in
// with the session.
export function getApiTokensHeldCount(username: string | null): number {
  const counts = apiTokensCounts();
  if (username === null) {
    const known = Object.values(counts);
    return known.length === 1 ? known[0] : 0;
  }
  return Object.hasOwn(counts, username) ? counts[username] : 0;
}

export function setApiTokensHeldCount(username: string, count: number): void {
  setHeldLayout(KEY_API_TOKENS_LAYOUT, {
    ...apiTokensCounts(),
    [username]: Math.min(count, API_TOKENS_HELD_MAX),
  });
}

// The Apps page: whether the filter bar showed, and how many rows each
// section showed after the filters (at most APPS_HELD_ROWS_MAX each).
export const APPS_HELD_ROWS_MAX = 20;

export type AppsLayout = {
  filters: boolean;
  running: number;
  stopped: number;
  archived: number;
};

const KEY_APPS_LAYOUT = "isomux-apps-layout";

const isAppsRowCount = (n: unknown): n is number =>
  typeof n === "number" &&
  Number.isInteger(n) &&
  n >= 0 &&
  n <= APPS_HELD_ROWS_MAX;

export function getAppsLayout(): AppsLayout {
  return getHeldLayout(
    KEY_APPS_LAYOUT,
    ({ filters, running, stopped, archived }) =>
      typeof filters === "boolean" &&
      isAppsRowCount(running) &&
      isAppsRowCount(stopped) &&
      isAppsRowCount(archived)
        ? { filters, running, stopped, archived }
        : null,
    // The fuller layout: the filter bar and one running app.
    { filters: true, running: 1, stopped: 0, archived: 0 },
  );
}

export function setAppsLayout(layout: AppsLayout): void {
  const cap = (n: number) => Math.min(n, APPS_HELD_ROWS_MAX);
  setHeldLayout(KEY_APPS_LAYOUT, {
    filters: layout.filters,
    running: cap(layout.running),
    stopped: cap(layout.stopped),
    archived: cap(layout.archived),
  });
}

// Skills: what the page showed when it last loaded on this device: each
// engine tab's count, the groups of one tab with each row's height, and on
// desktop the heights of the auto-opened skill's header and controls row.
// The heights depend on the width (padding, line wraps): one device, the
// last width wins.
export const SKILLS_HELD_ROWS_MAX = 40;

export type SkillsHeldTab = "all" | SkillEngine;

export type SkillsLayout = {
  counts: Record<SkillsHeldTab, number>;
  tab: SkillsHeldTab;
  groups: { source: SkillSource; rows: number[] }[];
  detail: { head: number; controls: number } | null;
};

// A first visit: the built-in skills (more than nine, most with a two-line
// description) shared by every engine, and nothing else yet.
export const SKILLS_LAYOUT_FALLBACK: SkillsLayout = {
  counts: { all: 10, claude: 0, codex: 0, opencode: 0 },
  tab: "all",
  groups: [{ source: "isomux", rows: Array.from({ length: 10 }, () => 72) }],
  detail: { head: 90, controls: 32 },
};

const KEY_SKILLS_LAYOUT = "isomux-skills-layout";
const SKILLS_HELD_TABS: readonly SkillsHeldTab[] = [
  "all",
  "claude",
  "codex",
  "opencode",
];
const SKILL_SOURCES: readonly SkillSource[] = [
  "user",
  "project",
  "plugin",
  "isomux",
];

const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const isHeight = (v: unknown): v is number => isInt(v, 1, 400);

function readSkillsLayout(raw: Record<string, unknown>): SkillsLayout | null {
  const { counts, tab, groups, detail } = raw;
  if (!counts || typeof counts !== "object") return null;
  const c = counts as Record<string, unknown>;
  if (!SKILLS_HELD_TABS.every((k) => isInt(c[k], 0, 99999))) return null;
  if (!SKILLS_HELD_TABS.includes(tab as SkillsHeldTab)) return null;
  if (!Array.isArray(groups)) return null;
  const seen = new Set<unknown>();
  let rowCount = 0;
  for (const g of groups as unknown[]) {
    if (!g || typeof g !== "object") return null;
    const { source, rows } = g as Record<string, unknown>;
    if (!SKILL_SOURCES.includes(source as SkillSource) || seen.has(source))
      return null;
    seen.add(source);
    if (!Array.isArray(rows) || rows.length === 0 || !rows.every(isHeight))
      return null;
    rowCount += rows.length;
  }
  if (rowCount > SKILLS_HELD_ROWS_MAX) return null;
  let held: SkillsLayout["detail"] = null;
  if (detail !== null) {
    if (!detail || typeof detail !== "object") return null;
    const { head, controls } = detail as Record<string, unknown>;
    if (!isHeight(head) || !isHeight(controls)) return null;
    held = { head, controls };
  }
  return {
    counts: {
      all: c.all as number,
      claude: c.claude as number,
      codex: c.codex as number,
      opencode: c.opencode as number,
    },
    tab: tab as SkillsHeldTab,
    groups: (groups as { source: SkillSource; rows: number[] }[]).map((g) => ({
      source: g.source,
      rows: [...g.rows],
    })),
    detail: held,
  };
}

export function getSkillsLayout(): SkillsLayout {
  return getHeldLayout(
    KEY_SKILLS_LAYOUT,
    readSkillsLayout,
    SKILLS_LAYOUT_FALLBACK,
  );
}

// Keeps the first SKILLS_HELD_ROWS_MAX rows: the rows past the cap are below
// the fold.
export function setSkillsLayout(layout: SkillsLayout): void {
  let left = SKILLS_HELD_ROWS_MAX;
  const groups: SkillsLayout["groups"] = [];
  for (const g of layout.groups) {
    if (left === 0) break;
    const rows = g.rows.slice(0, left);
    left -= rows.length;
    if (rows.length > 0) groups.push({ source: g.source, rows });
  }
  setHeldLayout(KEY_SKILLS_LAYOUT, { ...layout, groups });
}

// Integrations: whether the page showed the member's line above a tab's intro.
// A first visit holds an owner's page, without it.
const KEY_INTEGRATIONS_LAYOUT = "isomux-integrations-layout";

export type IntegrationsLayout = { memberLine: boolean };

export function getIntegrationsLayout(): IntegrationsLayout {
  return getHeldLayout(
    KEY_INTEGRATIONS_LAYOUT,
    ({ memberLine }) =>
      typeof memberLine === "boolean" ? { memberLine } : null,
    { memberLine: false },
  );
}

export function setIntegrationsLayout(layout: IntegrationsLayout): void {
  setHeldLayout(KEY_INTEGRATIONS_LAYOUT, layout);
}

// Settings → You → Notifications: whether a Discord webhook was saved (the
// button of its row says so).
const KEY_PAGER_LAYOUT = "isomux-pager-layout";

export type PagerLayout = { webhook: boolean };

export function getPagerLayout(): PagerLayout {
  return getHeldLayout(
    KEY_PAGER_LAYOUT,
    ({ webhook }) => (typeof webhook === "boolean" ? { webhook } : null),
    { webhook: true },
  );
}

export function setPagerLayout(layout: PagerLayout): void {
  setHeldLayout(KEY_PAGER_LAYOUT, layout);
}

// Settings → You → Notifications: how many other devices the list had (at most
// PUSH_DEVICES_HELD_MAX).
const KEY_PUSH_DEVICES_LAYOUT = "isomux-push-devices-layout";
const PUSH_DEVICES_HELD_MAX = 10;

export type PushDevicesLayout = { others: number };

export function getPushDevicesLayout(): PushDevicesLayout {
  return getHeldLayout(
    KEY_PUSH_DEVICES_LAYOUT,
    ({ others }) =>
      typeof others === "number" && Number.isInteger(others) && others >= 0
        ? { others: Math.min(others, PUSH_DEVICES_HELD_MAX) }
        : null,
    { others: 0 },
  );
}

export function setPushDevicesLayout(layout: PushDevicesLayout): void {
  setHeldLayout(KEY_PUSH_DEVICES_LAYOUT, layout);
}

// Integrations → Messages: whether WhatsApp was linked, and how many contact
// rows it had (at most WHATSAPP_HELD_ROWS_MAX).
const KEY_WHATSAPP_LAYOUT = "isomux-whatsapp-layout";
export const WHATSAPP_HELD_ROWS_MAX = 20;

export type WhatsAppLayout = { linked: boolean; rows: number };

// A first visit is most likely a member who has not linked yet.
export function getWhatsAppLayout(): WhatsAppLayout {
  return getHeldLayout(
    KEY_WHATSAPP_LAYOUT,
    ({ linked, rows }) =>
      typeof linked === "boolean" &&
      Number.isInteger(rows) &&
      (rows as number) >= 0 &&
      (rows as number) <= WHATSAPP_HELD_ROWS_MAX
        ? { linked, rows: rows as number }
        : null,
    { linked: false, rows: 0 },
  );
}

export function setWhatsAppLayout(layout: WhatsAppLayout): void {
  setHeldLayout(KEY_WHATSAPP_LAYOUT, {
    linked: layout.linked,
    rows: Math.min(layout.rows, WHATSAPP_HELD_ROWS_MAX),
  });
}

// Integrations → Messages: how many Discord bots and routes the card
// showed (each at most DISCORD_HELD_MAX).
export const DISCORD_HELD_MAX = 20;

export type DiscordLayout = { bots: number; rows: number };

const KEY_DISCORD_LAYOUT = "isomux-discord-layout";

const heldCount = (n: unknown): n is number =>
  Number.isInteger(n) &&
  (n as number) >= 0 &&
  (n as number) <= DISCORD_HELD_MAX;

// A first visit is most likely a member with no bot.
export function getDiscordLayout(): DiscordLayout {
  return getHeldLayout(
    KEY_DISCORD_LAYOUT,
    ({ bots, rows }) =>
      heldCount(bots) && heldCount(rows) ? { bots, rows } : null,
    { bots: 0, rows: 0 },
  );
}

export function setDiscordLayout(layout: DiscordLayout): void {
  setHeldLayout(KEY_DISCORD_LAYOUT, {
    bots: Math.min(layout.bots, DISCORD_HELD_MAX),
    rows: Math.min(layout.rows, DISCORD_HELD_MAX),
  });
}

// Integrations → Messages: whether the Telegram card showed a bot, and how
// many routes (at most DISCORD_HELD_MAX).
export type TelegramLayout = { bot: boolean; rows: number };

const KEY_TELEGRAM_LAYOUT = "isomux-telegram-layout";

// A first visit is most likely a member with no bot.
export function getTelegramLayout(): TelegramLayout {
  return getHeldLayout(
    KEY_TELEGRAM_LAYOUT,
    ({ bot, rows }) =>
      typeof bot === "boolean" && heldCount(rows) ? { bot, rows } : null,
    { bot: false, rows: 0 },
  );
}

export function setTelegramLayout(layout: TelegramLayout): void {
  setHeldLayout(KEY_TELEGRAM_LAYOUT, {
    bot: layout.bot,
    rows: Math.min(layout.rows, DISCORD_HELD_MAX),
  });
}

// Integrations → Messages: whether the Gmail section showed a mailbox, how
// many routes (at most DISCORD_HELD_MAX), and the line on the other emails.
export type GmailLayout = { mailbox: boolean; rows: number; others: boolean };

const KEY_GMAIL_LAYOUT = "isomux-gmail-layout";

// A first visit is most likely a member with no mailbox.
export function getGmailLayout(): GmailLayout {
  return getHeldLayout(
    KEY_GMAIL_LAYOUT,
    ({ mailbox, rows, others }) =>
      typeof mailbox === "boolean" &&
      heldCount(rows) &&
      typeof others === "boolean"
        ? { mailbox, rows, others }
        : null,
    { mailbox: false, rows: 0, others: false },
  );
}

export function setGmailLayout(layout: GmailLayout): void {
  setHeldLayout(KEY_GMAIL_LAYOUT, {
    ...layout,
    rows: Math.min(layout.rows, DISCORD_HELD_MAX),
  });
}

// Integrations → Messages: how many rows Needs attention showed (at most
// DISCORD_HELD_MAX), and whether the Log's tab had a number.
const KEY_MESSAGES_LAYOUT = "isomux-messages-layout";

export type MessagesLayout = { attention: number; lost: boolean };

export function getMessagesLayout(): MessagesLayout {
  return getHeldLayout(
    KEY_MESSAGES_LAYOUT,
    ({ attention, lost }) =>
      heldCount(attention) && typeof lost === "boolean"
        ? { attention, lost }
        : null,
    { attention: 0, lost: false },
  );
}

export function setMessagesLayout(layout: MessagesLayout): void {
  setHeldLayout(KEY_MESSAGES_LAYOUT, {
    attention: Math.min(layout.attention, DISCORD_HELD_MAX),
    lost: layout.lost,
  });
}

// Integrations → Model providers: the row each Codex and Claude sign-in
// card drew under its status (a Sign out row, that row with the end date of
// the sign-in and Sign in again, a Sign in row, or none), on the office card
// and on the viewer's own.
const KEY_PROVIDER_LAYOUT = "isomux-provider-layout";

export type ProviderRow = "signOut" | "renew" | "signIn" | "none";
export type ProviderLayout = {
  office: { codex: ProviderRow; claude: ProviderRow };
  personal: { codex: ProviderRow; claude: ProviderRow };
};

const PROVIDER_ROWS: readonly unknown[] = [
  "signOut",
  "renew",
  "signIn",
  "none",
];

const providerRows = (
  raw: unknown,
): { codex: ProviderRow; claude: ProviderRow } | null => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { codex, claude } = raw as Record<string, unknown>;
  return PROVIDER_ROWS.includes(codex) && PROVIDER_ROWS.includes(claude)
    ? { codex: codex as ProviderRow, claude: claude as ProviderRow }
    : null;
};

// The account buttons a sign-in card draws for an account it knows: null while a
// sign-in runs (its controls, not a row to hold). A viewer who may not change
// the sign-in gets the same row, disabled.
export function drawnProviderRow(
  account: ProviderAccountWire,
): ProviderRow | null {
  if (account.login || account.loginQueue) return null;
  if (account.accountStatus === "connected")
    return account.signInEnd?.state === "may_end" ? "renew" : "signOut";
  return account.canBrowserLogin ? "signIn" : "none";
}

// A first visit holds an office that is signed in and a viewer who is not.
export function getProviderLayout(): ProviderLayout {
  return getHeldLayout(
    KEY_PROVIDER_LAYOUT,
    ({ office, personal }) => {
      const o = providerRows(office);
      const p = providerRows(personal);
      return o && p ? { office: o, personal: p } : null;
    },
    {
      office: { codex: "signOut", claude: "signOut" },
      personal: { codex: "signIn", claude: "signIn" },
    },
  );
}

export function setProviderLayout(layout: ProviderLayout): void {
  setHeldLayout(KEY_PROVIDER_LAYOUT, layout);
}

// Integrations → GitHub issues: whether the room the card opens on was
// linked, and whether an office secret could sign the sync (a select, not the
// "no secret" line). A first visit is an owner who has not set it up. The
// GitHub link form in an ask card reads and writes `secret` too.
const KEY_GITHUB_LAYOUT = "isomux-github-layout";

export type GithubLayout = { linked: boolean; secret: boolean };

export function getGithubLayout(): GithubLayout {
  return getHeldLayout(
    KEY_GITHUB_LAYOUT,
    ({ linked, secret }) =>
      typeof linked === "boolean" && typeof secret === "boolean"
        ? { linked, secret }
        : null,
    { linked: false, secret: false },
  );
}

export function setGithubLayout(layout: GithubLayout): void {
  setHeldLayout(KEY_GITHUB_LAYOUT, layout);
}

// Settings > a member > OS user (task 6268674f): what the section showed
// last. `unsupported`, `run`, `command` and `commandHint` are facts of the
// office; "on" is one of the member.
export type OsUserLayout = {
  shape: "off" | "on" | "unsupported";
  run: "password" | "no_password" | null;
  // The length of each word of the office's disable command, never its text.
  command?: number[];
  // The row that asks for the container's name.
  commandHint?: true;
  // "on", with the root-capable warning in place of the hint.
  root?: true;
};

const KEY_OS_USER_LAYOUT = "isomux-os-user-layout";

// As stored: the office's facts once, and the members last seen "on".
type StoredOsUserLayout = {
  supported: boolean;
  office: Pick<OsUserLayout, "run" | "command" | "commandHint">;
  on: Record<string, "plain" | "root">;
};

function storedOsUserLayout(): StoredOsUserLayout {
  return getHeldLayout<StoredOsUserLayout>(
    KEY_OS_USER_LAYOUT,
    ({ supported, office, on }) => ({
      supported: supported !== false,
      office: osUserOfficeFacts(office),
      on: Object.fromEntries(
        Object.entries(on && typeof on === "object" ? on : {}).filter(
          ([, look]) => look === "plain" || look === "root",
        ),
      ),
    }),
    { supported: true, office: { run: null }, on: {} },
  );
}

function osUserOfficeFacts(raw: unknown): StoredOsUserLayout["office"] {
  const { run, command, commandHint } = (
    raw && typeof raw === "object" ? raw : {}
  ) as Record<string, unknown>;
  return {
    run: run === "password" || run === "no_password" ? run : null,
    ...(Array.isArray(command) &&
    command.length > 0 &&
    command.length <= 50 &&
    command.every((n) => isInt(n, 1, 300))
      ? { command }
      : {}),
    ...(commandHint === true ? { commandHint } : {}),
  };
}

export function getOsUserLayout(username: string): OsUserLayout {
  const { supported, office, on } = storedOsUserLayout();
  if (!supported) return { shape: "unsupported", ...office };
  if (!Object.hasOwn(on, username)) return { shape: "off", ...office };
  return on[username] === "root"
    ? { shape: "on", ...office, root: true }
    : { shape: "on", ...office };
}

export function setOsUserLayout(username: string, layout: OsUserLayout): void {
  const { on } = storedOsUserLayout();
  const { [username]: _last, ...others } = on;
  setHeldLayout(KEY_OS_USER_LAYOUT, {
    supported: layout.shape !== "unsupported",
    office: {
      run: layout.run,
      command: layout.command,
      commandHint: layout.commandHint,
    },
    on:
      layout.shape === "on"
        ? { ...others, [username]: layout.root ? "root" : "plain" }
        : layout.shape === "off"
          ? others
          : on,
  } satisfies StoredOsUserLayout);
}
