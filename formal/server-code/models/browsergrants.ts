// Who may drive which browser tab: the real extension worker (browser-extension/background.ts, offices.ts) and the real office side
// (server/browser-extension-service.ts, -bridge.ts, -connection.ts, -grant.ts, -store.ts), joined by sockets whose frames arrive one by one,
// on a small Chrome (stand-ins/chrome.ts) whose attach, detach and new tab answer when the model says so.
// formal/browser-grants/BrowserGrants.tla has the same rules: DriveAuthorized with NoSendAfterRelease, NoForeignAttachment, NoBlockWhilePaired
// and PopupCloseKeepsRoot; endedStaysEnded and officeKnowsSetting are more. A member's popup sends the worker's own messages (uiCommand), an
// agent's client uses the office's own assign() and its CDP frames. A frame of an older connection has its own socket, so NoStaleGeneration
// is a part of noForeignAttachment and driveAuthorized here.
import { accessOf } from "../../../browser-extension/background.ts";
import { connections } from "../../../browser-extension/offices.ts";
import { BrowserExtensionService } from "../../../server/browser-extension-service.ts";
import { BrowserExtensionStore } from "../../../server/browser-extension-store.ts";
import {
  browser,
  clocks,
  closeTab,
  dropDebugger,
  events,
  hooks,
  net,
} from "../stand-ins/chrome.ts";

// The configuration.
const MAX_STEPS: number = 9;
const TABS: string = "7"; // the member's own tabs
const START_ON: boolean = false; // tab 7 is ON at the start
const AGENTS: string = "a b"; // a is the member's agent, b another member's
const ACCESSES: string = "mine office"; // settings that the popup can choose
const START_ACCESS: string = "mine"; // the setting at the start
const OPENS: boolean = false; // agents open tabs
const CHANGES: string = ""; // room, unpairOffice
const POPUP: string = "offer"; // what the member does in the popup: offer off closeTab disconnect
const COMMANDS: string = "evaluate"; // evaluate, shot (two commands one after the other)
const CLIENT_ENDS: string = ""; // close (the client), revoke (the agent closes the tab)
const LOSSES: number = 0; // lost sockets
const PAGES: string = ""; // "7 close", "7 swap", "9 close", "9 swap"
const POPUPS: boolean = false; // the page opens one popup
const TIMERS: boolean = false; // the 3 s limits of a debugger recovery
const ROOT_STAYS: boolean = false; // only popups close: the root grant must stay
const FAIL_WRITES: boolean = false; // Chrome cannot save the setting

type Agent = "a" | "b";
type AccessName = "mine" | "office" | "none" | "mineOpen" | "officeOpen";
type Slot = 0 | 1;
type Client = {
  agent: Agent;
  grant: string;
  session: string;
  receive: (message: unknown) => Promise<void>;
  close: () => void;
  live: boolean;
};
const OFFICE = "http://127.0.0.1";
const ORIGIN = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const PAGE = "https://example.com/";
const ACCESS: Record<AccessName, any> = {
  none: null,
  mine: { agents: "mine", members: [], openTabs: false },
  office: { agents: "office", members: [], openTabs: false },
  mineOpen: { agents: "mine", members: [], openTabs: true },
  officeOpen: { agents: "office", members: [], openTabs: true },
};

let rooms: Record<Agent, boolean> = { a: true, b: true }; // the member reaches the agent's room
let steps = 0;
let started = false;
let losses = 0;
let popped = false;
let clients: Client[] = [];
let told: AccessName = "mine"; // the setting that the office read last
let ended: string[] = []; // grants that the member or the office ended, once the browser can know it
let closing: string[] = []; // grants that the agent closed in the office: the frame is on its way to the browser
let faults = { drive: false, foreign: false };
let seen = { otherRan: false, opened: false, popupRan: false };

const store = new BrowserExtensionStore("/browser-connections.json", () => 1);
const service = new BrowserExtensionService(
  store,
  {
    memberExists: () => true,
    mayUse: (_member: string, agent: string) => agent === "a" && rooms.a,
    mayReach: (_member: string, agent: string) =>
      rooms[agent as Agent] === true,
    managerOf: (agent: string) => (agent === "a" ? "max" : "vera"),
    officeOrigins: () => ["https://office.x"],
  } as never,
  { storeUrl: null },
);

// The office's end of a socket.
net.opened = (link: any) => {
  const ws: any = {
    data: { kind: "extension", origin: ORIGIN },
    send: (text: string) => {
      if (link.ext.readyState === 1) {
        sentByOffice(JSON.parse(text));
        link.toBrowser = [...link.toBrowser, text];
        flow(link);
      }
    },
    close: (code?: number) => {
      if (link.closed) return;
      link.closed = true;
      link.toOffice = []; // nobody reads it
      service.close(ws);
      if (link.ext.readyState === 1)
        link.toBrowser = [...link.toBrowser, { close: code ?? 1000 }];
      flow(link);
    },
  };
  link.office = ws;
  service.open(ws);
  void Promise.resolve().then(() => link.ext.onopen?.());
};
const deliver = (link: any, side: "toOffice" | "toBrowser") => {
  const [first, ...rest] = link[side];
  link[side] = rest;
  if (side === "toOffice") {
    if (typeof first !== "string") {
      if (!link.closed) {
        link.closed = true;
        service.close(link.office);
      }
    } else if (!link.closed) {
      const message = JSON.parse(first);
      if (message.kind === "access") told = nameOf(message.access);
      service.message(link.office, first);
    }
  } else if (typeof first === "string") {
    if (link.ext.readyState === 1) link.ext.onmessage?.({ data: first });
  } else if (link.ext.readyState === 1) {
    link.ext.readyState = 3;
    link.ext.onclose?.({ code: first.close });
  }
  if (
    link.toOffice.length + link.toBrowser.length === 0 &&
    (link.closed || link.ext.readyState !== 1)
  )
    net.links = net.links.filter((one: any) => one !== link);
};
const nameOf = (access: any): AccessName =>
  (Object.keys(ACCESS) as AccessName[]).find(
    (name) => JSON.stringify(ACCESS[name]) === JSON.stringify(access),
  ) ?? "mine";
// A hello, its answer and the setting after it pass at once: until the office knows the setting, no step comes between.
let quick = true;
let first = true;
const settle = () => {
  quick = false;
  first = false;
  browser.auto = false;
};
const flow = (link: any) => {
  if (link.closed && link.ext.readyState !== 1)
    net.links = net.links.filter((one: any) => one !== link);
  if (!quick || link !== net.links.at(-1)) return;
  void Promise.resolve().then(() => {
    while (quick && link.toOffice.length > 0) deliver(link, "toOffice");
    while (quick && link.toBrowser.length > 0) deliver(link, "toBrowser");
    if (link.closed) settle();
    if (!link.office.data.connection?.accessKnown) return;
    if (!START_ON || first === false) settle();
    else if (tabsOn().length === 0) popup({ action: "offer", tabId: 7 });
    else if (tabsOn()[0][1].phase === "on") settle();
    else flow(link); // the worker goes on after its await
  });
};
net.sent = flow;

// The office's connection object, and a grant in it.
const officeEnd = (): any =>
  net.links
    .map((link: any) => link.office.data.connection)
    .find((one: any) => one?.active);
const worker = (): any => connections.get(OFFICE);
const grants = (): any[] => [...(officeEnd()?.assignments.values() ?? [])];
const paired = () => store.browsers("max").length > 0;
// The grant is live, the browser is paired, and the setting that the office read last lets the agent in.
const mayDrive = (agent: Agent, scope: any) => {
  if (!paired() || !rooms[agent]) return false;
  const wide = told === "office" || told === "officeOpen";
  if (scope?.kind === "opened")
    return (
      scope.agentId === agent &&
      ["mineOpen", "officeOpen"].includes(told) &&
      (agent === "a" || wide)
    );
  return agent === "a" || wide;
};
const agentOf = (params: any): Agent | null =>
  params?.expression?.split(" ")[0] ??
  (params?.clip ? (params.clip.y === 1 ? "a" : "b") : null);
const sentByOffice = (message: any) => {
  if (message.kind !== "command" || message.method !== "cdp") return;
  const agent = agentOf(message.params.params);
  if (agent === null) return;
  const grant = grants().find((one) => one.id === message.assignment);
  if (
    !grant ||
    grant.state.kind === "released" ||
    !mayDrive(agent, grant.scope)
  )
    faults = { ...faults, drive: true };
};
hooks.holderOf = (tabId: number) => {
  for (const connection of connections.values())
    for (const [id, tab] of connection.tabs as Map<string, any>)
      if (
        tab.phase !== "revoking" &&
        (tab.tabId === tabId ||
          [...tab.popups.values()].some((popup: any) => popup.tabId === tabId))
      )
        return id;
  return "nobody";
};
hooks.ran = (tabId: number, _method: string, params: any) => {
  const agent = agentOf(params);
  if (agent === null) return;
  if (
    params.expression &&
    params.expression.split(" ")[1] !== browser.held[tabId]
  )
    faults = { ...faults, foreign: true };
  seen = {
    ...seen,
    otherRan: seen.otherRan || agent === "b",
    popupRan: seen.popupRan || tabId === 9,
  };
};

for (const tab of TABS.split(" ").filter(Boolean))
  browser.tabs = { ...browser.tabs, [Number(tab)]: { url: PAGE } };
{
  const { code } = store.pair("max", "chrome");
  const { credential } = store.redeem(code, ORIGIN, () => true) as any;
  browser.local = {
    ["connection:" + OFFICE]: { url: "ws://127.0.0.1/extension", credential },
    ...(START_ACCESS === "mine"
      ? {}
      : { ["access:" + OFFICE]: ACCESS[START_ACCESS as AccessName] }),
  };
}

const step = (allowed: boolean, make: () => unknown) => {
  if (!started || quick || steps === MAX_STEPS || !allowed) return;
  if (make() !== false) steps = steps + 1;
};
// The worker has connected.
export const start = () => {
  started = true; // the first connection is there, and with START_ON the first offer
};
// The popup asks the worker; `done` runs when the answer has no error.
const popup = (message: object, done = () => {}) => {
  events.message(
    {
      office: OFFICE,
      generation: worker()?.generation,
      windowId: 1,
      ...message,
    },
    { id: "x", url: "chrome-extension://x/connection.html" },
    (answer: any) => {
      if (answer.error === undefined) done();
    },
  );
};
const tabsOn = () => [...(worker()?.tabs ?? [])] as [string, any][];

export const offer = (tab: 7 | 8) =>
  step(
    POPUP.includes("offer") &&
      tab in browser.tabs &&
      worker()?.generation !== undefined &&
      !tabsOn().some(([, one]) => one.tabId === tab),
    () => popup({ action: "offer", tabId: tab }),
  );
const stop = (which: Slot, action: "stop" | "close") => {
  const id = tabsOn()[which][0];
  popup({ action, assignment: id }, () => {
    if (!ended.includes(id)) ended = [...ended, id];
  });
};
export const off = (which: Slot) =>
  step(POPUP.includes("off") && tabsOn()[which]?.[1].phase === "on", () =>
    stop(which, "stop"),
  );
export const closeTabOff = (which: Slot) =>
  step(POPUP.includes("closeTab") && tabsOn()[which]?.[1].phase === "on", () =>
    stop(which, "close"),
  );
export const setAccess = (name: AccessName, fails: boolean) =>
  step(
    ACCESSES.split(" ").includes(name) &&
      worker() !== undefined &&
      JSON.stringify(ACCESS[name]) !== JSON.stringify(setting()) &&
      (!fails || FAIL_WRITES),
    () => {
      browser.failWrite = fails;
      popup({ action: "access", access: ACCESS[name] });
    },
  );
const setting = () => accessOf(OFFICE);
export const disconnect = () =>
  step(POPUP.includes("disconnect") && worker() !== undefined, () =>
    popup({ action: "disconnect" }),
  );

export const toOffice = (which: Slot) =>
  step(
    net.links[which] !== undefined && net.links[which].toOffice.length > 0,
    () => deliver(net.links[which], "toOffice"),
  );
export const toBrowser = (which: Slot) =>
  step(
    net.links[which] !== undefined && net.links[which].toBrowser.length > 0,
    () => {
      const link = net.links[which];
      deliver(link, "toBrowser");
      if (link.toBrowser.length > 0) return;
      ended = [
        ...ended.filter((other) => !closing.includes(other)),
        ...closing,
      ];
      closing = [];
    },
  );
// Chrome answers the call that waits longest, or a later one of another tab.
export const chromeAnswers = (which: Slot, ok: boolean) =>
  step(
    browser.waiting[which] !== undefined &&
      (ok || browser.waiting[which].kind === "attach"),
    () => {
      const call = browser.waiting[which];
      browser.waiting = browser.waiting.filter((one) => one !== call);
      call.go(ok);
    },
  );

export const assign = (agent: Agent) =>
  step(
    AGENTS.split(" ").includes(agent) &&
      !clients.some((client) => client.live && client.agent === agent),
    () => {
      const connection = officeEnd();
      const id = connection?.offered(agent);
      if (!id) return false;
      const client: Client = {
        agent,
        grant: id,
        session: "",
        receive: async () => {},
        close: () => {},
        live: true,
      };
      const end = () => {
        client.live = false;
        clients = clients.filter((other) => other !== client);
      };
      try {
        const made = connection.assign(
          agent,
          { send: () => {}, close: end },
          true,
        );
        client.receive = made.receive;
        client.close = () => {
          end();
          made.close();
        };
      } catch {
        return false;
      }
      client.session = connection.assignments.get(id).session;
      clients = [...clients, client];
    },
  );
export const command = (agent: Agent, kind: "evaluate" | "shot" | "popup") =>
  step(COMMANDS.split(" ").includes(kind), () => {
    const client = clients.find((one) => one.agent === agent && one.live);
    if (!client) return false;
    const page: string | undefined =
      kind === "popup"
        ? grants()
            .find((one) => one.id === client.grant)
            ?.popups.keys()
            .next().value
        : client.session;
    if (page === undefined) return false;
    const message =
      kind !== "shot"
        ? {
            id: 1,
            sessionId: page,
            method: "Runtime.evaluate",
            params: { expression: `${agent} ${client.grant}` },
          }
        : {
            id: 1,
            sessionId: client.session,
            method: "Page.captureScreenshot",
            params: {
              clip: {
                x: 0,
                y: agent === "a" ? 1 : 2,
                width: 1,
                height: 1,
                scale: 1,
              },
            },
          };
    void client.receive(message);
  });
export const clientEnds = (agent: Agent) =>
  step(CLIENT_ENDS.includes("close"), () => {
    const client = clients.find((one) => one.agent === agent && one.live);
    if (!client) return false;
    client.close();
  });
// The agent closes the tab that it drives (browser_close): the office ends the grant.
export const agentCloses = (agent: Agent) =>
  step(
    CLIENT_ENDS.includes("revoke") && officeEnd()?.offered(agent) !== undefined,
    () => {
      const id = officeEnd().offered(agent);
      officeEnd().revoke(agent);
      closing = [...closing.filter((other) => other !== id), id];
    },
  );
export const openTab = (agent: Agent) =>
  step(
    OPENS &&
      AGENTS.split(" ").includes(agent) &&
      officeEnd()?.openVia(agent) !== undefined &&
      grants().every((one) => one.scope.kind !== "opened"),
    () => {
      const connection = officeEnd();
      void connection
        .openTab(agent, connection.openVia(agent))
        .then((result: any) => {
          if (result.target) seen = { ...seen, opened: true };
        });
    },
  );
// An agent leaves the member's rooms, or comes back; the office looks at each grant again.
export const moveAgent = (agent: Agent) =>
  step(CHANGES.includes("room"), () => {
    rooms = { ...rooms, [agent]: !rooms[agent] };
    service.revalidate();
  });
// An owner or the member unpairs the browser in the office.
export const unpairInOffice = () =>
  step(CHANGES.includes("unpairOffice") && paired(), () => {
    store.revoke("max");
    service.disconnect("max", true);
  });
// The network goes; the extension connects again.
export const lose = () =>
  step(losses < LOSSES && worker() !== undefined, () => {
    losses = losses + 1;
    const link = worker().ws.link;
    link.toBrowser = [];
    link.toOffice = [...link.toOffice, { close: 1006 }];
    link.ext.readyState = 3;
    link.ext.onclose({ code: 1006 });
  });
export const connectAgain = () =>
  step(losses > 0 && worker() === undefined && !quick, () => {
    quick = true;
    browser.auto = true;
    events.changed(
      {
        ["connection:" + OFFICE]: {
          newValue: browser.local["connection:" + OFFICE],
        },
      },
      "local",
    );
  });
export const pageGoes = (tab: 7 | 9, kind: "close" | "swap") =>
  step(
    PAGES.includes(`${tab} ${kind}`) &&
      tab in browser.tabs &&
      tab in browser.held,
    () => (kind === "close" ? closeTab(tab) : dropDebugger(tab)),
  );
export const chromeTells = () =>
  step(browser.detached.length > 0, () => {
    const [tab, ...rest] = browser.detached;
    browser.detached = rest;
    events.detach({ tabId: tab }, "target_closed");
  });
// A limit passes. The office's longer one, for a popup (6 s), passes only after the extension's own (3 s), and not while a frame is on its way
// to the office: a frame that takes 3 s more would end the root grant (as in BrowserGrants.tla, SrvRecTimeout).
export const reattachTimer = (which: Slot) =>
  step(
    TIMERS &&
      clocks.waiting[which] !== undefined &&
      (clocks.waiting[which].ms === 3000 ||
        (clocks.waiting.every((timer) => timer.ms !== 3000) &&
          net.links.every((link) => link.toOffice.length === 0))),
    () => {
      const timer = clocks.waiting[which];
      clocks.waiting = clocks.waiting.filter((other) => other !== timer);
      timer.run();
    },
  );
export const popupOpens = () =>
  step(
    POPUPS && !popped && tabsOn()[0]?.[1].phase === "on" && 7 in browser.tabs,
    () => {
      popped = true;
      browser.tabs = { ...browser.tabs, 9: { url: PAGE } };
      events.navigation({ tabId: 9, sourceTabId: 7 });
    },
  );

export const driveAuthorized = (): boolean => !faults.drive;
export const noForeignAttachment = (): boolean =>
  !faults.foreign && onMeansHeld();
// Each tab that the extension shows as ON is attached by its own grant, unless its debugger recovers or Chrome has not told its end yet.
const onMeansHeld = () =>
  tabsOn().every(
    ([id, tab]) =>
      tab.phase !== "on" ||
      tab.recovery ||
      browser.detached.includes(tab.tabId) ||
      browser.held[tab.tabId] === id,
  );
// A grant that the member turned off, or the office ended, never comes back.
export const endedStaysEnded = (): boolean =>
  tabsOn().every(([id, tab]) => !ended.includes(id) || tab.phase !== "on");
// When only popups close or swap, the grant of the root tab stays on both sides.
export const popupCloseKeepsRoot = (): boolean =>
  !ROOT_STAYS ||
  !started ||
  quick ||
  (tabsOn()[0]?.[1].phase === "on" &&
    grants().length === 1 &&
    grants()[0].state.kind !== "released");
export const noBlockWhilePaired = (): boolean =>
  browser.local["connection:" + OFFICE]?.blocked !== true || !paired();
// What the popup shows and what the office uses are the same when nothing is on its way, also when Chrome could not save the setting.
export const officeKnowsSetting = (): boolean =>
  !started ||
  quick ||
  net.links.length !== 1 ||
  net.links[0].toOffice.length > 0 ||
  officeEnd() === undefined ||
  worker()?.generation === undefined ||
  nameOf(setting()) === told;
