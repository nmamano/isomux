// Model only: Chrome for the extension worker, the sockets between it and the office, and the timers that the model fires. The names of the
// timers and the socket inside are others, because the search has functions of its own with their names.
import { ids } from "./crypto.ts";
type Json = Record<string, any>;
const copy = (value: unknown) =>
  value === undefined ? undefined : JSON.parse(JSON.stringify(value));

// An assignment id has 36 letters.
const uuids = {
  randomUUID: () => {
    ids.last = ids.last + 1;
    return String(ids.last).padStart(36, "0");
  },
};

// Only the timers of a debugger recovery fire, when the model says so.
export const clocks = {
  waiting: [] as { id: number; ms: number; run: () => void }[],
  last: 0,
};
const later = (run: () => void, ms?: number): any => {
  if (ms !== 3000 && ms !== 6000) return 0;
  clocks.last = clocks.last + 1;
  const id = clocks.last;
  clocks.waiting = [...clocks.waiting, { id, ms, run }];
  return id;
};
const never = (id: any) => {
  if (id) clocks.waiting = clocks.waiting.filter((timer) => timer.id !== id);
};
const noBeat = (..._args: any[]): any => ({});
export {
  later as setTimeout,
  never as clearTimeout,
  noBeat as setInterval,
  never as clearInterval,
};

// The debugger's holder: the grant that attached. A call that Chrome has not answered waits in `waiting`.
export const browser = {
  tabs: {} as Record<number, { url: string }>,
  held: {} as Record<number, string>,
  waiting: [] as {
    kind: "attach" | "detach" | "create";
    tabId: number;
    go: (ok: boolean) => void;
  }[],
  local: {} as Json,
  session: {} as Json,
  detached: [] as number[], // closed tabs whose onDetach is on its way
  lastTab: 100,
  failWrite: false,
  auto: true, // Chrome answers at once
};
const on = {
  message: null as any,
  detach: null as any,
  changed: null as any,
  navigation: null as any,
};
export const events = on;
export const hooks = {
  holderOf: (_tabId: number): string => "",
  ran: (_tabId: number, _method: string, _params: Json) => {},
};
const gate = (
  kind: "attach" | "detach" | "create",
  tabId: number,
  act: () => any,
  fail: () => Error,
) =>
  new Promise<any>((done, refuse) => {
    if (browser.auto) {
      try {
        done(act());
      } catch (error) {
        refuse(error);
      }
      return;
    }
    browser.waiting = [
      ...browser.waiting,
      {
        kind,
        tabId,
        go: (ok) => {
          if (!ok) return refuse(fail());
          try {
            done(act());
          } catch (error) {
            refuse(error);
          }
        },
      },
    ];
  });
const noTab = (tabId: number) => new Error("No tab with id: " + tabId + ".");
const tabOf = (tabId: number) => ({
  id: tabId,
  url: browser.tabs[tabId].url,
  active: true,
  windowId: 1,
  mutedInfo: { muted: false },
});
const area = (name: "local" | "session") => ({
  get: async (keys: string | string[] | null) => {
    const all = browser[name];
    if (keys === null) return copy(all);
    return copy(
      Object.fromEntries(
        [keys]
          .flat()
          .filter((key) => key in all)
          .map((key) => [key, all[key]]),
      ),
    );
  },
  set: async (values: Json) => {
    if (name === "local" && browser.failWrite) {
      browser.failWrite = false;
      throw new Error("storage write failed");
    }
    const changes: Json = {};
    for (const key of Object.keys(values))
      if (JSON.stringify(browser[name][key]) !== JSON.stringify(values[key]))
        changes[key] = { newValue: copy(values[key]) };
    browser[name] = { ...browser[name], ...copy(values) };
    if (name === "local" && Object.keys(changes).length > 0)
      on.changed(changes, "local");
  },
  remove: async (keys: string | string[]) => {
    const changes: Json = {};
    const next = { ...browser[name] };
    for (const key of [keys].flat())
      if (key in next) {
        changes[key] = {};
        delete next[key];
      }
    browser[name] = next;
    if (name === "local" && Object.keys(changes).length > 0)
      on.changed(changes, "local");
  },
  setAccessLevel: async () => {},
});
const quiet = async () => {};
const listener = (name: keyof typeof on) => ({
  addListener: (run: any) => {
    on[name] = run;
  },
});
export const chrome: any = {
  action: {
    setBadgeText: quiet,
    setBadgeBackgroundColor: quiet,
    setTitle: quiet,
  },
  alarms: { create: quiet, clear: quiet, onAlarm: { addListener: () => {} } },
  management: { getSelf: async () => ({ installType: "development" }) },
  runtime: {
    id: "x",
    getURL: (path: string) => "chrome-extension://x/" + path,
    getManifest: () => ({ version: "0.7.1" }),
    reload: () => {},
    onMessage: listener("message"),
    onStartup: { addListener: () => {} },
    onInstalled: { addListener: () => {} },
  },
  storage: {
    local: area("local"),
    session: area("session"),
    onChanged: listener("changed"),
  },
  webNavigation: { onCreatedNavigationTarget: listener("navigation") },
  windows: {
    getLastFocused: async () => ({ id: 1, state: "normal", focused: false }),
    update: quiet,
    get: async () => ({ id: 2 }),
    create: async () => ({
      id: 2,
      tabs: [{ id: (await chrome.tabs.create({})).id }],
    }),
  },
  tabs: {
    onUpdated: { addListener: () => {} },
    get: async (tabId: number) => {
      if (!(tabId in browser.tabs)) throw noTab(tabId);
      return tabOf(tabId);
    },
    update: async (tabId: number) => {
      if (!(tabId in browser.tabs)) throw noTab(tabId);
      return tabOf(tabId);
    },
    create: (_options: unknown) =>
      gate(
        "create",
        0,
        () => {
          browser.lastTab = browser.lastTab + 1;
          browser.tabs = {
            ...browser.tabs,
            [browser.lastTab]: { url: "about:blank" },
          };
          return { id: browser.lastTab, windowId: 2 };
        },
        () => new Error("no window"),
      ),
    remove: async (list: number | number[]) => {
      for (const tabId of [list].flat()) closeTab(tabId);
    },
  },
  debugger: {
    getTargets: async () =>
      Object.keys(browser.tabs).map((id) => ({
        id: "target-" + id,
        tabId: Number(id),
        type: "page",
      })),
    attach: ({ tabId }: { tabId: number }) =>
      gate(
        "attach",
        tabId,
        () => {
          if (!(tabId in browser.tabs)) throw noTab(tabId);
          if (tabId in browser.held)
            throw new Error(
              "Another debugger is already attached to the tab with id: " +
                tabId +
                ".",
            );
          browser.held = { ...browser.held, [tabId]: hooks.holderOf(tabId) };
        },
        () => new Error("Cannot attach to this target."),
      ),
    detach: ({ tabId }: { tabId: number }) => {
      // A detach of a tab that has no debugger answers at once.
      if (!(tabId in browser.held))
        return Promise.reject(
          new Error(
            "Debugger is not attached to the tab with id: " + tabId + ".",
          ),
        );
      return gate(
        "detach",
        tabId,
        () => {
          const { [tabId]: _gone, ...rest } = browser.held;
          browser.held = rest;
        },
        () => new Error("not in the model"),
      );
    },
    sendCommand: async (
      { tabId }: { tabId: number },
      method: string,
      params: Json = {},
    ) => {
      if (!(tabId in browser.held))
        throw new Error(
          "Debugger is not attached to the tab with id: " + tabId + ".",
        );
      hooks.ran(tabId, method, params);
      if (method === "Target.getTargetInfo")
        return {
          targetInfo: {
            targetId: "target-" + tabId,
            type: "page",
            url: browser.tabs[tabId].url,
          },
        };
      if (method === "Page.getLayoutMetrics")
        return { cssVisualViewport: { zoom: 1 } };
      if (method === "Page.getFrameTree")
        return {
          frameTree: {
            frame: { id: "target-" + tabId, url: browser.tabs[tabId].url },
          },
        };
      return {};
    },
    onEvent: { addListener: () => {} },
    onDetach: listener("detach"),
  },
};
// The page of a tab goes: Chrome ends the debugger session, and tells it a moment later.
export const closeTab = (tabId: number) => {
  if (!(tabId in browser.tabs)) return;
  const { [tabId]: _tab, ...tabs } = browser.tabs;
  browser.tabs = tabs;
  dropDebugger(tabId);
};
export const dropDebugger = (tabId: number) => {
  if (!(tabId in browser.held)) return;
  const { [tabId]: _gone, ...held } = browser.held;
  browser.held = held;
  browser.detached = [...browser.detached, tabId];
};

// The sockets: what each side sent, in order, until the model delivers it.
export type Link = {
  ext: FakeSocket;
  office: any;
  toOffice: (string | { close: number })[];
  toBrowser: (string | { close: number })[];
};
export const net = {
  links: [] as Link[],
  opened: (_link: Link) => {},
  sent: (_link: Link) => {},
};
class FakeSocket {
  static OPEN = 1;
  readyState = 1;
  onopen?: () => void;
  onclose?: (event: { code: number }) => void;
  onerror?: () => void;
  onmessage?: (event: { data: string }) => void;
  link: Link;
  constructor(_url: string) {
    this.link = { ext: this, office: null, toOffice: [], toBrowser: [] };
    net.links = [...net.links, this.link];
    net.opened(this.link);
  }
  send(text: string) {
    this.link.toOffice = [...this.link.toOffice, text];
    net.sent(this.link);
  }
  close() {
    if (this.readyState !== 1) return;
    this.readyState = 3;
    this.link.toBrowser = [];
    this.link.toOffice = [...this.link.toOffice, { close: 1000 }];
    net.sent(this.link);
  }
}
export { FakeSocket as WebSocket, uuids as crypto };
