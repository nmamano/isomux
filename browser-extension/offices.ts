// The offices the extension is paired with: the live connections, their
// storage keys, and the move of a one-office install to the many-office keys.

import {
  BROWSER_EXTENSION_PROTOCOL,
  EXTENSION_MIN_PROTOCOL,
  type BrowserGrantScope,
  type BrowserGrantDuration,
  type BrowserMetadata,
  fields,
  type Fields,
  type BrowserAccess,
  validAgentTabsScope,
  validBrowserAccess,
} from "../shared/browser-extension-protocol";

// A protocol version the extension speaks. Offices back to v2026.9.22 speak
// only EXTENSION_MIN_PROTOCOL; a later one answers in the highest version the
// hello allows.
export const spoken = (version: unknown): boolean =>
  Number.isInteger(version) &&
  (version as number) >= EXTENSION_MIN_PROTOCOL &&
  (version as number) <= BROWSER_EXTENSION_PROTOCOL;

export type OwnedTab = {
  tabId: number;
  children: Set<string>;
  // The page and frame loads in flight (eventForOffice).
  documents?: Set<string>;
  targetId?: string;
  parentTabId?: number;
  leafTabId?: number;
  popups: Map<string, OwnedTab>;
  attaching?: boolean;
  agent?: { id: string; name: string };
  scope?: BrowserGrantScope;
  durationMinutes?: BrowserGrantDuration;
  expiresAt?: number | null;
  phase?: "offering" | "on" | "revoking";
  work?: Promise<Fields>;
  releasing?: Promise<void>;
  // A debugger recovery in flight; sent once its "recovering" event went
  // out, so the office waits for a "recovered".
  recovery?: { sent: boolean };
  epoch?: number;
  // The origin the office pinned at the offer, sent back to resume it.
  offerOrigin?: string;
  resuming?: boolean;
  // An attach command got no answer within ATTACH_ANSWER_MS.
  unanswered?: boolean;
  // A popup in its setup that Chrome detached with target_closed: it loaded
  // a PDF, whose viewer swaps the renderer and keeps the page target.
  swapped?: boolean;
  // A tab an agent opened, until the office answers the open.
  opening?: boolean;
  // A tab opened via All agents: the agent's manager.
  manager?: { name: string };
  // The opened tab was closed; it is not closed again.
  tabClosed?: boolean;
  // A tab an agent opened closes when its grant ends: the popup's Close tab or
  // the agent's own close asked for it.
  closeTab?: boolean;
  // The grant's pages are muted: from the open for a tab an agent opened,
  // else from the agent's mute.
  muted?: boolean;
  // An offered tab that had sound before the agent's first mute gets it back
  // when its grant ends.
  restoreSound?: boolean;
};
export type Connection = {
  // The office's origin (officeOf): its key in connections and storage.
  office: string;
  ws: WebSocket;
  generation?: string;
  tabs: Map<string, OwnedTab>;
  creating: Set<string>;
  closed: boolean;
  terminal?: boolean;
  watchdog?: ReturnType<typeof setTimeout>;
  debuggerRecovery?: boolean;
  offerResume?: boolean;
  // The office accepts "office" offers, from ready.
  officeScope?: boolean;
  // The office takes agent tabs, from ready.
  agentTabs?: boolean;
  // The office takes access messages and "shared" offers, from ready.
  access?: boolean;
  // The office's extension package, from ready.
  officePackage?: string;
  // The office's store listing, from ready, when valid.
  storeUrl?: string;
  // The office takes files reports and sends reload, from ready.
  reload?: boolean;
  // The newer files version this connection last reported, and a disk read
  // in flight.
  filesSent?: string;
  filesReading?: boolean;
  // The office takes shares, from ready.
  share?: boolean;
  metadata?: BrowserMetadata;
  offers: Map<string, (ok: boolean) => void>;
  // The shares waiting for the office's answer, by id.
  shares: Map<string, (result: string) => void>;
  unpairResult?: (ok: boolean) => void;
};
// The extension holds a pairing per office at once (task 811ed3de): one
// connection per office, by origin. Offices are separate trust domains: no
// office reads or ends another office's tabs, offers or setting.
export const connections = new Map<string, Connection>();
// Per office: the configure serial, the reconnect backoff and timer, and the
// credential its own paired message saved, which must not reopen it.
type Slot = {
  configuration: number;
  retry: number;
  reconnect?: ReturnType<typeof setTimeout>;
  savedCredential?: string;
};
const slots = new Map<string, Slot>();
export function slot(office: string): Slot {
  let s = slots.get(office);
  if (!s) slots.set(office, (s = { configuration: 0, retry: 0 }));
  return s;
}
export const online = (c: Connection | undefined): c is Connection =>
  !!c?.generation && !c.closed;
// chrome.storage.local keeps one record per office, so two offices that
// write at once do not race over one shared object.
export const CONNECTION_PREFIX = "connection:";
export const ACCESS_PREFIX = "access:";
export const connectionKey = (office: string) => CONNECTION_PREFIX + office;
export const accessKey = (office: string) => ACCESS_PREFIX + office;
// The office's http(s) origin from its stored socket url.
export function officeOf(url: unknown): string | undefined {
  if (typeof url !== "string") return undefined;
  try {
    const u = new URL(url);
    u.protocol = u.protocol === "wss:" ? "https:" : "http:";
    return u.origin;
  } catch {
    return undefined;
  }
}
// The picked office the popup named last, so a popup that names none opens
// on it.
export const SELECTED_KEY = "selectedOffice";
// Before 0.10.0 the extension kept one connection under "connection" and its
// setting under "access" (and before that "agentTabs"). The worker start
// moves them to the office's own keys, once; everything that reads storage
// waits for it. A setting with no connection to move has no office and is
// dropped.
const LEGACY_CONNECTION_KEY = "connection";
const LEGACY_ACCESS_KEY = "access";
const LEGACY_AGENT_TABS_KEY = "agentTabs";
export const migrated: Promise<void> = (async () => {
  try {
    const stored = await chrome.storage.local.get([
      LEGACY_CONNECTION_KEY,
      LEGACY_ACCESS_KEY,
      LEGACY_AGENT_TABS_KEY,
    ]);
    if (!Object.keys(stored).length) return;
    const record = stored[LEGACY_CONNECTION_KEY];
    const office = record ? officeOf(fields(record).url) : undefined;
    let setting: BrowserAccess | undefined;
    if (LEGACY_ACCESS_KEY in stored) {
      if (validBrowserAccess(stored[LEGACY_ACCESS_KEY]))
        setting = stored[LEGACY_ACCESS_KEY];
    } else if (LEGACY_AGENT_TABS_KEY in stored) {
      const value = stored[LEGACY_AGENT_TABS_KEY];
      const scope =
        value && typeof value === "object"
          ? (value as Fields).scope
          : undefined;
      if (validAgentTabsScope(scope) && scope !== null)
        setting = {
          agents: scope === "office" ? "office" : "mine",
          members: [],
          openTabs: true,
        };
    }
    if (office) {
      const present = await chrome.storage.local.get([
        connectionKey(office),
        accessKey(office),
      ]);
      const writes: Record<string, unknown> = {};
      if (!(connectionKey(office) in present))
        writes[connectionKey(office)] = record;
      if (setting && !(accessKey(office) in present))
        writes[accessKey(office)] = setting;
      if (Object.keys(writes).length) await chrome.storage.local.set(writes);
    }
    await chrome.storage.local.remove([
      LEGACY_CONNECTION_KEY,
      LEGACY_ACCESS_KEY,
      LEGACY_AGENT_TABS_KEY,
    ]);
  } catch {}
})();
// Every stored office's record, by origin.
export async function storedOffices(): Promise<Map<string, Fields>> {
  await migrated;
  const all = await chrome.storage.local.get(null);
  const result = new Map<string, Fields>();
  for (const key of Object.keys(all).sort())
    if (key.startsWith(CONNECTION_PREFIX) && all[key])
      result.set(key.slice(CONNECTION_PREFIX.length), fields(all[key]));
  return result;
}
