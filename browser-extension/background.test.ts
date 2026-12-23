import { beforeAll, test, expect } from "bun:test";
import { runInNewContext } from "node:vm";
import {
  ATTACH_ANSWER_MS,
  BROWSER_EXTENSION_PROTOCOL,
  BROWSER_REATTACH_MS,
  CHROME_WEB_STORE_URL,
  EXTENSION_MAX_BYTES,
  EXTENSION_MIN_PROTOCOL,
  fields,
  type Fields,
} from "../shared/browser-extension-protocol";
import manifest from "./manifest.json";
import { extensionCatalogs } from "../scripts/build-browser-extension";

// The scope of the member's offer from the popup on an office that does not
// take access messages, with the default setting (My agents): the popup names
// no agent and no expiry (task 7355640c).
const OFFERED = { kind: "all" } as const;

// The fixture office, and its keys in chrome.storage.local: one connection
// and one access setting per office (task 811ed3de).
const OFFICE = "http://127.0.0.1";
const CONNECTION = `connection:${OFFICE}`;
const ACCESS = `access:${OFFICE}`;

let source: string;
beforeAll(async () => {
  const build = await Bun.build({
    entrypoints: ["browser-extension/background.ts"],
    target: "browser",
    plugins: [extensionCatalogs()],
  });
  if (!build.success) throw new Error("Extension build failed");
  source = await build.outputs[0].text();
});
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function harness(
  autoAck = true,
  debuggerRecovery = true,
  // offerResume: the office advertises offer resume in ready. session: the
  // chrome.storage.session of an earlier worker, for a worker restart.
  // slowSession: session reads answer after the first socket could open.
  // extensionVersion: this extension's manifest version (default: the real
  // one). officePackage: the office's package in ready. leftover: the tabs
  // whose debugger session an earlier worker of this extension left attached
  // when Chrome stopped it; Chrome refuses a new attach to them until this
  // extension detaches them, and refuses a detach of any other tab.
  opts: {
    offerResume?: boolean;
    // The office accepts offers to All agents (task d4224f2f).
    officeScope?: boolean;
    session?: Map<string, unknown>;
    slowSession?: boolean;
    extensionVersion?: string;
    officePackage?: string;
    leftover?: number[];
    // The office takes agent tabs (task 73a9fb57): ready has agentTabs.
    agentTabs?: boolean;
    // The office takes access messages and shared offers (task 7355640c).
    access?: boolean;
    // chrome.storage.local apart from the connection, for example the agent
    // tabs setting and the opened tab ids an earlier run kept.
    local?: Map<string, unknown>;
    // The office takes files reports and sends reload (task 2f43d351).
    reload?: boolean;
    // The version in manifest.json on disk (default: the running one).
    // "fail": the read rejects; "bad": the file is not JSON.
    disk?: string;
    // The oldest office the store extension must serve (v2026.9.22): its
    // ready has no flags and no package, whatever the other options say.
    oldestOffice?: boolean;
    // chrome.management.getSelf().installType (default "development", an
    // unpacked build); "reject": getSelf rejects. slowSelf: getSelf answers
    // after the first socket could open.
    installType?: string;
    slowSelf?: boolean;
    // More fields of the office's ready, for example storeUrl.
    ready?: Fields;
    // The tabs' mute state of an earlier worker: Chrome keeps it across a
    // worker restart.
    mutes?: Map<
      number,
      { muted: boolean; reason?: string; extensionId?: string }
    >;
    // The fixture office's connection is stored as 0.9.x stored it, under
    // "connection", for the worker start to move.
    legacy?: boolean;
  } = {},
) {
  let disk = opts.disk;
  // Reads of manifest.json on disk, and chrome.runtime.reload calls.
  let diskReads = 0;
  let reloads = 0;
  const sockets: FakeSocket[] = [];
  const calls: string[] = [];
  // Each debugger command with its target and parameters.
  const commands: Array<{
    tabId: number;
    sessionId?: string;
    method: string;
    params?: unknown;
  }> = [];
  let debuggerDetached!: (source: { tabId: number }, reason: string) => void;
  let cdpEvent!: (
    source: { tabId: number; sessionId?: string },
    method: string,
    params?: Fields,
  ) => void;
  // The UTF-8 size of every frame the extension sent.
  const frames: number[] = [];
  const leftover = opts.leftover ? new Set(opts.leftover) : undefined;
  let targets: Array<{ id: string; tabId?: number; type: string }> = leftover
    ? [
        // A tab this extension never attached, and a target with no tab.
        { id: "foreign", tabId: 5, type: "page" },
        { id: "worker", type: "service_worker" },
        ...[...leftover].map((tabId) => ({
          id: tabId === 7 ? "owned" : `target-${tabId}`,
          tabId,
          type: "page",
        })),
      ]
    : [{ id: "owned", tabId: 7, type: "page" }];
  let updated!: (id: number, change: { status?: string }) => void;
  let badgeDelay: () => Promise<void> = async () => {};
  let navigation!: (event: { sourceTabId: number; tabId: number }) => void;
  let attach: () => Promise<void> = async () => {};
  let detach: (tabId: number) => Promise<void> = async () => {};
  let evaluation: () => Promise<unknown> = async () => ({});
  let focus: () => Promise<unknown> = async () => ({});
  let chooser: () => Promise<unknown> = async () => ({});
  let resume: () => Promise<unknown> = async () => ({});
  const intercepted: Array<{ tabId: number; params: unknown }> = [];
  // A tab that shows a JavaScript dialog: from the command `from` on, no
  // command to the tab answers. chrome.debugger.detach rejects the pending
  // ones, as Chrome does ("Detached while handling command.").
  const dialogs = new Map<
    number,
    {
      from: string;
      open: boolean;
      pending: Array<{ answer: () => void; fail: (error: Error) => void }>;
    }
  >();
  const detachedTabs: number[] = [];
  const focused: Array<{ tabId: number; params: unknown }> = [];
  let targetInfo: (tabId: number) => Promise<unknown> = async (tabId) => ({
    targetInfo: {
      targetId: tabId === 7 ? "owned" : `target-${tabId}`,
      type: "page",
      url: "https://example.com/",
    },
  });
  let changed!: (_changes: unknown, area: string) => void;
  // The changes of chrome.storage.local that Chrome has not told yet, while a
  // test holds them; and whether the next write of a connection fails.
  let heldChanges: Array<() => void> | undefined;
  let failConnectionWrite = false;
  let selected = {
    id: 7,
    url: "https://example.com/",
    active: true,
    windowId: 1,
  };
  let getTab = async () => selected;
  let assignment = "assignment";
  class FakeSocket {
    static OPEN = 1;
    readyState = 1;
    onopen?: () => void;
    onclose?: (event: { code: number }) => void;
    onerror?: () => void;
    onmessage?: (event: { data: string }) => void;
    sent: Fields[] = [];
    constructor(readonly url: string) {
      sockets.push(this);
    }
    send(data: string) {
      frames.push(Buffer.byteLength(data));
      const msg = fields(JSON.parse(data));
      this.sent.push(msg);
      if (autoAck && msg.kind === "result" && msg.id === 1)
        queueMicrotask(() =>
          this.receive({
            kind: "offered",
            scope: this.sent.findLast(
              (m) => m.kind === "offer" && m.assignment === assignment,
            )?.scope,
            generation: "generation-1",
            assignment,
            durationMinutes: 0,
            expiresAt: null,
            error: msg.error,
          }),
        );
    }
    close() {
      this.readyState = 3;
      this.onclose?.({ code: 1000 });
    }
    receive(message: Fields) {
      this.onmessage?.({ data: JSON.stringify(message) });
    }
  }
  let runtimeMessage!: (
    value: unknown,
    sender: { id?: string; url?: string },
    reply: (value: unknown) => void,
  ) => boolean | undefined;
  const badges: { text: string | null; tabId?: number }[] = [];
  const session = opts.session ?? new Map<string, unknown>();
  // chrome.storage.local, every key. The fixture office is paired unless the
  // map already holds a connection (a worker restart, or a test's own).
  const local = opts.local ?? new Map<string, unknown>();
  if (![...local.keys()].some((key) => key.startsWith("connection")))
    local.set(opts.legacy ? "connection" : CONNECTION, {
      url: "ws://127.0.0.1/extension",
      credential: "fixture",
    });
  // Tabs and windows the extension made. Made tabs show about:blank until a
  // test changes their url; a removed one leaves both maps.
  let nextTab = 100;
  let nextWindow = 10;
  const madeTabs = new Map<
    number,
    { id: number; windowId: number; url: string }
  >();
  const windows = new Map<number, { id: number; state?: string }>();
  const tabUpdates: Array<{ tabId: number; options: Record<string, unknown> }> =
    [];
  const removedTabs: number[] = [];
  // Tabs a site opened that chrome.tabs.get answers with their own id, by
  // id; the lookup may run a step first (task 2d5e9bc6).
  const siteTabs = new Map<number, () => void>();
  // Each tab's mutedInfo as Chrome reports it. A mute or unmute through
  // chrome.tabs.update names this extension; memberMute is the member's own
  // change in Chrome.
  const mutes =
    opts.mutes ??
    new Map<
      number,
      { muted: boolean; reason?: string; extensionId?: string }
    >();
  const mutedInfo = (tabId: number) => ({
    ...(mutes.get(tabId) ?? { muted: false }),
  });
  const createdWindows: Array<Record<string, unknown>> = [];
  let windowCreate: () => Promise<void> = async () => {};
  // The member's last focused normal window (null: Chrome has none), and the
  // window calls in order; "made" is a create that Chrome finished.
  // refuseBounds: Chrome refuses a create with bounds, as it does for bounds
  // mostly off screen; "placed" refuses only bounds with a position, "all"
  // also a size alone. refuseUpdate: Chrome refuses a window update.
  let lastFocused: Record<string, unknown> | null = {
    id: 1,
    focused: true,
    state: "normal",
    left: 0,
    top: 0,
    width: 1200,
    height: 900,
  };
  const windowCalls: Array<{ call: string; arg?: unknown }> = [];
  let refuseBounds: "placed" | "all" | null = null;
  let refuseUpdate = false;
  let installed!: (details: { reason: string }) => void;
  let startup!: () => void;
  const chrome = {
    action: {
      setBadgeText: async (value: { text: string | null; tabId?: number }) => {
        badges.push(value);
        await badgeDelay();
      },
      setBadgeBackgroundColor: async () => {},
      setTitle: async () => {},
    },
    windows: {
      update: async (id: number, options: Record<string, unknown>) => {
        windowCalls.push({ call: "update", arg: { id, ...options } });
        if (refuseUpdate) throw new Error(`No window with id: ${id}.`);
      },
      create: async (options: Record<string, unknown>) => {
        windowCalls.push({ call: "create", arg: options });
        createdWindows.push(options);
        await windowCreate();
        if (
          refuseBounds &&
          (refuseBounds === "all"
            ? ["left", "top", "width", "height"]
            : ["left", "top"]
          ).some((key) => key in options)
        )
          throw new Error(
            "Invalid value for bounds. Bounds must be at least 50% within visible screen space.",
          );
        windowCalls.push({ call: "made" });
        const id = ++nextWindow;
        windows.set(id, {
          id,
          ...(typeof options.state === "string"
            ? { state: options.state }
            : {}),
        });
        const tab = { id: ++nextTab, windowId: id, url: "about:blank" };
        madeTabs.set(tab.id, tab);
        return { id, tabs: [{ ...tab }] };
      },
      get: async (id: number) => {
        const window = windows.get(id);
        if (!window) throw new Error(`No window with id: ${id}.`);
        return { ...window };
      },
      getLastFocused: async (options: unknown) => {
        windowCalls.push({ call: "getLastFocused", arg: options });
        if (!lastFocused) throw new Error("No last-focused window");
        return { ...lastFocused };
      },
    },
    alarms: {
      create: async () => {},
      clear: async () => true,
      onAlarm: { addListener() {} },
    },
    storage: {
      local: {
        set: async (value: Record<string, unknown>) => {
          if (
            failConnectionWrite &&
            Object.keys(value).some((key) => key.startsWith("connection:"))
          ) {
            failConnectionWrite = false;
            throw new Error("storage write failed");
          }
          const changes: Record<string, Fields> = {};
          for (const [key, item] of Object.entries(value)) {
            // Chrome tells no change for an equal value.
            if (Bun.deepEquals(local.get(key), item)) continue;
            changes[key] = {
              ...(local.has(key) ? { oldValue: local.get(key) } : {}),
              newValue: item,
            };
            local.set(key, item);
          }
          if (!Object.keys(changes).length) return;
          if (heldChanges) heldChanges.push(() => changed(changes, "local"));
          else changed(changes, "local");
        },
        setAccessLevel: () => Promise.resolve(),
        // One key, several, or null for every key, as Chrome takes them.
        get: async (keys: string | string[] | null) =>
          Object.fromEntries(
            keys === null
              ? [...local]
              : [keys]
                  .flat()
                  .flatMap((key) =>
                    local.has(key) ? [[key, local.get(key)]] : [],
                  ),
          ),
        remove: async (keys: string | string[]) => {
          const changes: Record<string, Fields> = {};
          for (const key of [keys].flat()) {
            if (!local.has(key)) continue;
            changes[key] = { oldValue: local.get(key) };
            local.delete(key);
          }
          changed(changes, "local");
        },
      },
      session: {
        get: async (key: string) => {
          if (opts.slowSession)
            await new Promise((resolve) => setTimeout(resolve, 20));
          return session.has(key) ? { [key]: session.get(key) } : {};
        },
        set: async (value: Record<string, unknown>) => {
          for (const [key, item] of Object.entries(value))
            session.set(key, item);
        },
        remove: async (keys: string | string[]) => {
          for (const key of [keys].flat()) session.delete(key);
        },
      },
      onChanged: {
        addListener: (callback: typeof changed) => {
          changed = callback;
        },
      },
    },
    management: {
      getSelf: async () => {
        if (opts.slowSelf)
          await new Promise((resolve) => setTimeout(resolve, 20));
        if (opts.installType === "reject") throw new Error("getSelf failed");
        return { installType: opts.installType ?? "development" };
      },
    },
    runtime: {
      id: "fixture-id",
      getURL: (path: string) => "chrome-extension://fixture-id/" + path,
      getManifest: () => ({
        version: opts.extensionVersion ?? manifest.version,
      }),
      reload: () => {
        reloads++;
      },
      onMessage: {
        addListener: (fn: typeof runtimeMessage) => {
          runtimeMessage = fn;
        },
      },
      onStartup: {
        addListener: (fn: typeof startup) => {
          startup = fn;
        },
      },
      onInstalled: {
        addListener: (fn: typeof installed) => {
          installed = fn;
        },
      },
    },
    webNavigation: {
      onCreatedNavigationTarget: {
        addListener: (fn: typeof navigation) => {
          navigation = fn;
        },
      },
    },
    tabs: {
      onUpdated: {
        addListener(fn: typeof updated) {
          updated = fn;
        },
      },
      update: async (tabId: number, options: Record<string, unknown>) => {
        tabUpdates.push({ tabId, options });
        if (typeof options.muted === "boolean")
          mutes.set(tabId, {
            muted: options.muted,
            reason: "extension",
            extensionId: "fixture-id",
          });
        return {
          id: tabId,
          windowId: madeTabs.get(tabId)?.windowId ?? 1,
          mutedInfo: mutedInfo(tabId),
        };
      },
      query: async () => [{ ...selected, mutedInfo: mutedInfo(selected.id) }],
      get: (id: number) => {
        const made = madeTabs.get(id);
        const site = siteTabs.get(id);
        if (site && !removedTabs.includes(id))
          return Promise.resolve().then(() => {
            site();
            return { id, windowId: 1, mutedInfo: mutedInfo(id) };
          });
        return made
          ? // Without the tabs permission, Chrome gives no url for a tab
            // the extension made.
            Promise.resolve({
              id: made.id,
              windowId: made.windowId,
              active: false,
              mutedInfo: mutedInfo(made.id),
            })
          : made === undefined && removedTabs.includes(id)
            ? Promise.reject(new Error(`No tab with id: ${id}.`))
            : id !== selected.id && mutes.has(id)
              ? // A page a site opened.
                Promise.resolve({ id, windowId: 1, mutedInfo: mutedInfo(id) })
              : getTab().then((tab) => ({
                  ...tab,
                  mutedInfo: mutedInfo(tab.id),
                }));
      },
      create: async (options: { windowId?: number; url?: string }) => {
        if (options.windowId !== undefined && !windows.has(options.windowId))
          throw new Error(`No window with id: ${options.windowId}.`);
        const tab = {
          id: ++nextTab,
          windowId: options.windowId ?? 1,
          url: options.url ?? "about:blank",
        };
        madeTabs.set(tab.id, tab);
        return { ...tab };
      },
      remove: async (ids: number | number[]) => {
        for (const id of [ids].flat()) {
          removedTabs.push(id);
          const made = madeTabs.get(id);
          madeTabs.delete(id);
          // Chrome closes a window with its last tab.
          if (
            made &&
            ![...madeTabs.values()].some((t) => t.windowId === made.windowId)
          )
            windows.delete(made.windowId);
        }
      },
    },
    debugger: {
      getTargets: async () => targets,
      attach: async (target: { tabId: number }) => {
        calls.push("attach");
        if (leftover?.has(target.tabId))
          throw new Error(
            `Another debugger is already attached to the tab with id: ${target.tabId}.`,
          );
        await attach();
        leftover?.add(target.tabId);
      },
      detach: async (target: { tabId: number }) => {
        calls.push("detach");
        detachedTabs.push(target.tabId);
        // Chrome answers a detach later than the storage reads a worker
        // starts with.
        if (leftover) for (let i = 0; i < 3; i++) await settle();
        if (leftover && !leftover.delete(target.tabId))
          throw new Error(
            `Debugger is not attached to the tab with id: ${target.tabId}.`,
          );
        const dialog = dialogs.get(target.tabId);
        for (const command of dialog?.pending.splice(0) ?? [])
          command.fail(new Error("Detached while handling command."));
        return detach(target.tabId);
      },
      sendCommand: (
        target: { tabId: number; sessionId?: string },
        method: string,
        params?: unknown,
      ) => {
        calls.push(method);
        commands.push({
          tabId: target.tabId,
          sessionId: target.sessionId,
          method,
          params,
        });
        const dialog = dialogs.get(target.tabId);
        if (dialog && (dialog.open || method === dialog.from)) {
          dialog.open = true;
          return new Promise((resolve, reject) =>
            dialog.pending.push({
              answer: () => resolve(answer(target, method, params)),
              fail: reject,
            }),
          );
        }
        return answer(target, method, params);
      },
      onEvent: {
        addListener(fn: typeof cdpEvent) {
          cdpEvent = fn;
        },
      },
      onDetach: {
        addListener(fn: typeof debuggerDetached) {
          debuggerDetached = fn;
        },
      },
    },
  };
  function answer(
    target: { tabId: number },
    method: string,
    params?: unknown,
  ): Promise<unknown> {
    if (method === "Runtime.evaluate") return evaluation();
    if (method === "Page.setInterceptFileChooserDialog") {
      intercepted.push({ tabId: target.tabId, params });
      return chooser();
    }
    if (method === "Emulation.setFocusEmulationEnabled") {
      focused.push({ tabId: target.tabId, params });
      return focus();
    }
    if (method === "Runtime.runIfWaitingForDebugger") return resume();
    const made = madeTabs.get(target.tabId);
    if (method === "Target.getTargetInfo" && made)
      return Promise.resolve({
        targetInfo: {
          targetId: `target-${target.tabId}`,
          type: "page",
          url: made.url,
        },
      });
    return method === "Target.getTargetInfo"
      ? targetInfo(target.tabId)
      : Promise.resolve({});
  }
  const timers = new Map<number, () => void>();
  const delays = new Map<number, number | undefined>();
  let timerId = 0;
  runInNewContext(source, {
    chrome,
    navigator: { language: "en" },
    WebSocket: FakeSocket,
    URL,
    crypto,
    queueMicrotask,
    setTimeout: (fn: () => void, ms?: number) => {
      timers.set(++timerId, fn);
      delays.set(timerId, ms);
      return timerId;
    },
    clearTimeout: (id: number) => timers.delete(id),
    fetch: async (url: string) => {
      if (url !== "chrome-extension://fixture-id/manifest.json")
        throw new Error("Unexpected fetch " + url);
      diskReads++;
      const version = disk ?? opts.extensionVersion ?? manifest.version;
      if (version === "fail") throw new TypeError("Failed to fetch");
      return new Response(
        version === "bad" ? "{" : JSON.stringify({ ...manifest, version }),
      );
    },
  });
  // The fixture office's socket; other stored offices open their own.
  const fixture = () =>
    sockets.find((s) => s.url.startsWith("ws://127.0.0.1/"));
  // A slow getSelf holds the first socket back (about 20 ms).
  for (let i = 0; i < 100 && !fixture(); i++) await settle();
  if (opts.slowSelf)
    for (let i = 0; i < 100 && !fixture(); i++)
      await new Promise((resolve) => setTimeout(resolve, 1));
  // A test's calls start at its first connection: the worker's start-up
  // release of leftover debugger sessions is not one of them.
  calls.length = 0;
  detachedTabs.length = 0;
  const socket = fixture();
  if (!socket) throw new Error("The stored fixture office opened no socket");
  socket.onopen?.();
  socket.receive(
    opts.oldestOffice
      ? { kind: "ready", version: 4, generation: "generation-1" }
      : {
          kind: "ready",
          version: 4,
          generation: "generation-1",
          debuggerRecovery,
          ...(opts.offerResume ? { offerResume: true } : {}),
          ...(opts.officeScope ? { officeScope: true } : {}),
          ...(opts.officePackage ? { package: opts.officePackage } : {}),
          ...(opts.agentTabs ? { agentTabs: true } : {}),
          ...(opts.access ? { access: true } : {}),
          ...(opts.reload ? { reload: true } : {}),
          ...opts.ready,
        },
  );
  socket.receive({
    kind: "metadata",
    generation: "generation-1",
    member: { id: "m", name: "Member" },
    agents: [
      { id: "a", name: "Agent" },
      { id: "b", name: "Other" },
    ],
    assignments: [],
  });
  // The popup names the office it shows; a test may name another, or none.
  const ui = (message: unknown) =>
    new Promise<Record<string, unknown>>((resolve) =>
      runtimeMessage(
        {
          tabId: selected.id,
          windowId: 1,
          office: OFFICE,
          ...(message as object),
        },
        {
          id: "fixture-id",
          url: "chrome-extension://fixture-id/connection.html",
        },
        (value) => resolve(value as Record<string, unknown>),
      ),
    );
  return {
    socket,
    selected: (id: number, url = "https://example.com/") => {
      selected = { id, url, active: true, windowId: 1 };
    },
    assignment: () => assignment,
    startOffer: async () => {
      const result = ui({
        action: "offer",
        generation: "generation-1",
        tabId: selected.id,
      });
      await settle();
      assignment = String(
        socket.sent.findLast((m) => m.kind === "offer")!.assignment,
      );
      return { result, assignment };
    },
    offer: async () => {
      const result = ui({
        action: "offer",
        generation: "generation-1",
        tabId: selected.id,
      });
      await settle();
      assignment = String(
        socket.sent.findLast((m) => m.kind === "offer")!.assignment,
      );
      socket.receive({
        kind: "command",
        assignment,
        id: 1,
        generation: "generation-1",
        method: "attach",
        params: {},
      });
      await settle();
      return result;
    },
    sockets,
    badges,
    updated: (id: number, status = "complete") => updated(id, { status }),
    delayBadge: (fn: () => Promise<void>) => {
      badgeDelay = fn;
    },
    config: () =>
      (local.get(CONNECTION) ?? null) as Record<string, unknown> | null,
    session,
    ui,
    foreign: (sender: { id?: string; url?: string }) =>
      runtimeMessage({ action: "state" }, sender, () => {
        throw new Error("Foreign reply");
      }),
    calls,
    commands,
    debuggerDetached: (reason: string, tabId = 7) =>
      debuggerDetached({ tabId }, reason),
    targets: (value: typeof targets) => {
      targets = value;
    },
    holdEvaluation: () => {
      let finish!: () => void;
      evaluation = () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        });
      return () => finish();
    },
    // Every next attach fails; the returned function lets them succeed again.
    failAttach: (message = "attach failed") => {
      attach = async () => {
        throw new Error(message);
      };
      return () => {
        attach = async () => {};
      };
    },
    // Chrome's answer to the next Runtime.evaluate commands.
    answerEvaluation: (value: unknown) => {
      evaluation = async () => value;
    },
    cdpEvent: (
      tabId: number,
      method: string,
      params: Fields,
      sessionId?: string,
    ) => cdpEvent(sessionId ? { tabId, sessionId } : { tabId }, method, params),
    // Chrome's answer to Runtime.runIfWaitingForDebugger waits until the
    // returned function runs; with fail, it rejects then.
    holdResume: (fail = false) => {
      let finish: (() => void) | undefined;
      resume = () =>
        new Promise<unknown>((resolve, reject) => {
          finish = () =>
            fail ? reject(new Error("No target with given id")) : resolve({});
        });
      return () => finish?.();
    },
    frames,
    removeTab: () => {
      getTab = async () => {
        throw new Error("tab closed");
      };
    },
    focused,
    intercepted,
    delayChooser: () => {
      let finish!: () => void;
      chooser = () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        });
      return () => finish();
    },
    failFocus: () => {
      focus = async () => {
        throw new Error("focus failed");
      };
    },
    timers,
    setDisk: (version: string | undefined) => {
      disk = version;
    },
    diskReads: () => diskReads,
    reloads: () => reloads,
    // Runs every pending timer set for `ms`; returns how many ran.
    fire: (ms: number) => {
      const due = [...timers].filter(([id]) => delays.get(id) === ms);
      for (const [id, run] of due) {
        timers.delete(id);
        run();
      }
      return due.length;
    },
    pendingTimers: (ms: number) =>
      [...timers.keys()].filter((id) => delays.get(id) === ms).length,
    dialog: (tabId: number, from: string) =>
      dialogs.set(tabId, { from, open: false, pending: [] }),
    // A tab a site opened, which chrome.tabs.get finds.
    siteTab: (tabId: number) => siteTabs.set(tabId, () => {}),
    // Chrome detaches its debugger from the tab: the commands pending on it
    // fail ("Detached while handling command.") and onDetach names the
    // reason. A PDF that loads gives target_closed (task 2d5e9bc6). With
    // detachFirst false the failures come first, and onDetach arrives while
    // the extension's next lookup of the tab waits for its answer.
    chromeDetach: (tabId: number, reason: string, detachFirst = true) => {
      const fail = () => {
        const dialog = dialogs.get(tabId);
        dialogs.delete(tabId);
        for (const command of dialog?.pending.splice(0) ?? [])
          command.fail(new Error("Detached while handling command."));
      };
      if (detachFirst) {
        debuggerDetached({ tabId }, reason);
        fail();
        return;
      }
      const site = siteTabs.get(tabId);
      siteTabs.set(tabId, () => {
        siteTabs.set(tabId, site ?? (() => {}));
        debuggerDetached({ tabId }, reason);
      });
      fail();
    },
    // Chrome answers the commands that waited when the member closes it.
    closeDialog: (tabId: number) => {
      for (const command of dialogs.get(tabId)?.pending ?? []) command.answer();
      dialogs.delete(tabId);
    },
    detachedTabs,
    navigation: (sourceTabId: number, tabId: number) =>
      navigation({ sourceTabId, tabId }),
    delayDetach: (tabId: number) => {
      let reached = false;
      let finish!: () => void;
      const pending = new Promise<void>((resolve) => {
        finish = resolve;
      });
      detach = async (id) => {
        if (id !== tabId) return;
        reached = true;
        await pending;
      };
      return { reached: () => reached, finish };
    },
    delayPopup: (stage: "attach" | "target" | "focus") => {
      let resolve!: () => void;
      if (stage === "attach")
        attach = () =>
          new Promise<void>((done) => {
            resolve = done;
          });
      else if (stage === "focus")
        focus = () => {
          focus = async () => ({});
          return new Promise<void>((done) => {
            resolve = done;
          });
        };
      else
        targetInfo = (tabId) =>
          new Promise((done) => {
            resolve = () =>
              done({
                targetInfo: { targetId: `target-${tabId}`, type: "page" },
              });
          });
      return () => resolve();
    },
    reconnect: async () => {
      changed(
        {
          [CONNECTION]: {
            oldValue: local.get(CONNECTION),
            newValue: local.get(CONNECTION),
          },
        },
        "local",
      );
      await settle();
      return sockets.at(-1)!;
    },
    delayCreate: () => {
      let resolve!: (value: {
        id: number;
        url: string;
        active: boolean;
        windowId: number;
      }) => void;
      getTab = () =>
        new Promise((done) => {
          resolve = done;
        });
      return () =>
        resolve({
          id: 7,
          url: "https://example.com/",
          active: true,
          windowId: 1,
        });
    },
    local,
    // Chrome tells the worker about its writes only when the returned
    // function runs.
    holdChanges: () => {
      const held: Array<() => void> = [];
      heldChanges = held;
      return () => {
        heldChanges = undefined;
        for (const tell of held) tell();
      };
    },
    failConnectionWrite: () => {
      failConnectionWrite = true;
    },
    madeTabs,
    windows,
    tabUpdates,
    mutedInfo,
    mutes,
    // The member mutes or unmutes the tab in Chrome.
    memberMute: (tabId: number, muted: boolean) => {
      mutes.set(tabId, { muted, reason: "user" });
    },
    removedTabs,
    createdWindows,
    windowCalls,
    lastFocused: (window: Record<string, unknown> | null) => {
      lastFocused = window;
    },
    refuseBounds: (which: "placed" | "all") => {
      refuseBounds = which;
    },
    refuseUpdate: () => {
      refuseUpdate = true;
    },
    // Holds the next windows.create until the returned function runs.
    delayWindow: () => {
      let finish!: () => void;
      windowCreate = () => {
        windowCreate = async () => {};
        return new Promise<void>((resolve) => {
          finish = resolve;
        });
      };
      return () => finish();
    },
    // The member closes a window: Chrome removes it and its tabs.
    closeWindow: (id: number) => {
      windows.delete(id);
      for (const [tabId, tab] of madeTabs)
        if (tab.windowId === id) {
          madeTabs.delete(tabId);
          removedTabs.push(tabId);
        }
    },
    installed: (reason: string) => installed({ reason }),
    startup: () => startup(),
    // The office asks for a tab that the agent opens (an open command).
    open: (
      id: number,
      openAssignment: string,
      params: Fields = {
        agentId: "a",
        agentName: "Agent",
        scope: { kind: "opened", agentId: "a", via: "all" },
      },
    ) => {
      assignment = openAssignment;
      socket.receive({
        kind: "command",
        assignment: openAssignment,
        id,
        generation: "generation-1",
        method: "open",
        params,
      });
    },
    command: (
      id: number,
      method: string,
      params: Fields = {},
      generation = "generation-1",
    ) =>
      socket.receive({
        kind: "command",
        assignment,
        id,
        generation,
        method,
        params,
      }),
  };
}

test("built worker does not dispatch stale-generation or disconnected commands", async () => {
  const h = await harness();
  await h.offer();
  const evaluate = { method: "Runtime.evaluate", params: {} };
  h.command(2, "cdp", evaluate);
  await settle();
  // The enabling condition: a current-generation command reaches the page.
  expect(h.calls.filter((call) => call === "Runtime.evaluate")).toHaveLength(1);
  h.command(3, "cdp", evaluate, "old-generation");
  await settle();
  expect(h.calls.filter((call) => call === "Runtime.evaluate")).toHaveLength(1);
  expect(h.socket.sent.some((m) => m.kind === "result" && m.id === 3)).toBe(
    false,
  );
  h.socket.close();
  h.command(4, "cdp", evaluate);
  await settle();
  expect(h.calls.filter((call) => call === "Runtime.evaluate")).toHaveLength(1);
  expect(h.calls).toContain("detach");
});

// Chrome starts a dedicated worker paused when auto-attach waits for the
// debugger, also when the filter excludes workers, and then sends no attach
// for it (task 53425c48). So the filter takes workers, and the extension
// resumes each one and detaches from it; the office never sees it.
const AUTO_ATTACH = {
  autoAttach: true,
  waitForDebuggerOnStart: true,
  flatten: true,
  filter: [
    { type: "iframe", exclude: false },
    { type: "worker", exclude: false },
    { exclude: true },
  ],
};

test("a client's setAutoAttach reaches Chrome with the extension's filter, which takes workers", async () => {
  const h = await harness();
  await h.offer();
  const sends = [
    { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
    {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: false,
      filter: [{ exclude: false }],
    },
  ];
  sends.forEach((params, i) =>
    h.command(2 + i, "cdp", { method: "Target.setAutoAttach", params }),
  );
  await settle();
  expect(
    h.commands
      .filter((c) => c.method === "Target.setAutoAttach")
      .map((c) => c.params),
  ).toEqual([AUTO_ATTACH, AUTO_ATTACH]);
  h.socket.close();
});

test("a worker attach is resumed, then detached from its parent session, on the tab, a frame and a popup; the office gets nothing and the connection stays", async () => {
  const h = await harness();
  await h.offer();
  h.navigation(7, 8);
  await settle();
  h.cdpEvent(7, "Target.attachedToTarget", {
    sessionId: "frame-1",
    targetInfo: { type: "iframe", targetId: "frame-target" },
    waitingForDebugger: true,
  });
  await settle();
  const forwarded = () =>
    h.socket.sent.filter(
      (m) => m.kind === "event" && m.method === "Target.attachedToTarget",
    ).length;
  // The enabling condition: an iframe attach still reaches the office.
  expect(forwarded()).toBe(1);
  const workers: Array<[tabId: number, parent?: string]> = [
    [7, undefined],
    [7, "frame-1"],
    [8, undefined],
  ];
  for (const [i, [tabId, parent]] of workers.entries()) {
    const finish = h.holdResume();
    const worker = `worker-${i}`;
    h.cdpEvent(
      tabId,
      "Target.attachedToTarget",
      {
        sessionId: worker,
        targetInfo: { type: "worker", targetId: `worker-target-${i}` },
        waitingForDebugger: true,
      },
      parent,
    );
    for (let n = 0; n < 3; n++) await settle();
    const mine = () =>
      h.commands
        .filter(
          (c) =>
            c.method === "Runtime.runIfWaitingForDebugger" ||
            (c.method === "Target.detachFromTarget" &&
              fields(c.params).sessionId === worker),
        )
        .map((c) => ({
          tabId: c.tabId,
          sessionId: c.sessionId,
          method: c.method,
          params: c.params,
        }));
    const run = {
      tabId,
      sessionId: worker,
      method: "Runtime.runIfWaitingForDebugger",
      params: undefined,
    };
    // The detach waits for the resume's answer.
    expect(mine()).toEqual([run]);
    finish();
    for (let n = 0; n < 3; n++) await settle();
    expect(mine()).toEqual([
      run,
      {
        tabId,
        sessionId: parent,
        method: "Target.detachFromTarget",
        params: { sessionId: worker },
      },
    ]);
    h.commands.length = 0;
    // Chrome reports the detach of the worker; the office gets nothing.
    h.cdpEvent(
      tabId,
      "Target.detachedFromTarget",
      { sessionId: worker, targetId: `worker-target-${i}` },
      parent,
    );
    await settle();
  }
  expect(forwarded()).toBe(1);
  expect(
    h.socket.sent.filter(
      (m) =>
        m.kind === "event" &&
        JSON.stringify(m.params).includes("worker-target"),
    ),
  ).toEqual([]);
  // The connection stays, and the frame session still takes commands.
  expect(h.socket.readyState).toBe(1);
  h.command(9, "cdp", {
    method: "Runtime.evaluate",
    sessionId: "frame-1",
    params: {},
  });
  await settle();
  expect(result(h.socket, 9)?.error).toBeUndefined();
  expect(result(h.socket, 9)).toBeDefined();
  h.socket.close();
});

test("a worker whose resume fails is still detached, and the connection stays", async () => {
  const h = await harness();
  await h.offer();
  const finish = h.holdResume(true);
  h.cdpEvent(7, "Target.attachedToTarget", {
    sessionId: "worker-gone",
    targetInfo: { type: "worker", targetId: "worker-target" },
    waitingForDebugger: true,
  });
  await settle();
  expect(
    h.commands.filter((c) => c.method === "Runtime.runIfWaitingForDebugger"),
  ).toHaveLength(1);
  finish();
  for (let n = 0; n < 3; n++) await settle();
  expect(
    h.commands
      .filter((c) => c.method === "Target.detachFromTarget")
      .map((c) => ({
        tabId: c.tabId,
        sessionId: c.sessionId,
        params: c.params,
      })),
  ).toEqual([
    { tabId: 7, sessionId: undefined, params: { sessionId: "worker-gone" } },
  ]);
  expect(h.socket.readyState).toBe(1);
  h.socket.close();
});

for (const type of ["page", "service_worker", "shared_worker"])
  test(`an attach of a ${type} still ends the connection, with no resume`, async () => {
    const h = await harness();
    await h.offer();
    expect(h.socket.readyState).toBe(1);
    h.cdpEvent(7, "Target.attachedToTarget", {
      sessionId: "other-1",
      targetInfo: { type, targetId: "other-target" },
      waitingForDebugger: true,
    });
    for (let n = 0; n < 3; n++) await settle();
    expect(h.socket.readyState).toBe(3);
    expect(
      h.commands.filter(
        (c) =>
          c.method === "Runtime.runIfWaitingForDebugger" ||
          c.method === "Target.detachFromTarget",
      ),
    ).toEqual([]);
  });

test("Off while the tab lookup is pending prevents debugger attachment", async () => {
  const h = await harness();
  const offer = await h.startOffer();
  const finish = h.delayCreate();
  h.command(1, "attach");
  await settle();
  h.command(2, "detach");
  finish();
  await settle();
  expect(h.calls).not.toContain("attach");
  await offer.result;
  h.socket.close();
});

// The command filter's full table is pinned at the server bridge
// (server/browser-extension-bridge.test.ts); here the worker must apply it.
test("built worker permits owned frame hit testing but refuses foreign sessions and profile commands", async () => {
  const h = await harness();
  await h.offer();
  h.command(2, "cdp", {
    method: "DOM.getFrameOwner",
    params: { frameId: "child" },
  });
  await settle();
  const count = h.calls.length;
  expect(h.calls.at(-1)).toBe("DOM.getFrameOwner");
  h.command(3, "cdp", {
    method: "DOM.getFrameOwner",
    sessionId: "foreign",
    params: { frameId: "child" },
  });
  h.command(4, "cdp", { method: "Storage.getCookies", params: {} });
  h.command(5, "cdp", {
    method: "DOM.getFrameOwner",
    params: { frameId: "child", targetId: "foreign" },
  });
  await settle();
  expect(h.calls).toHaveLength(count);
  for (const id of [3, 4, 5])
    expect(
      h.socket.sent.find((m) => m.kind === "result" && m.id === id)?.error,
    ).toBeTruthy();
  h.socket.close();
});

// The office's kick for a stuck capture (task f6dc01e6). The bridge refuses
// these commands from a client (server/browser-extension-bridge.test.ts), so
// only the office sends them.
test("built worker sends the office's screencast kick at a fixed tiny size, on the tab and its popups only", async () => {
  const h = await harness();
  await h.offer();
  h.navigation(7, 8);
  await settle();
  const popup = fields(
    h.socket.sent.find((message) => message.method === "popup")!.params,
  ).sessionId as string;
  h.cdpEvent(7, "Target.attachedToTarget", {
    sessionId: "frame-1",
    targetInfo: { type: "iframe", targetId: "frame-target" },
    waitingForDebugger: false,
  });
  await settle();
  const greedy = {
    format: "png",
    quality: 100,
    maxWidth: 4000,
    maxHeight: 4000,
    everyNthFrame: 1,
  };
  h.command(2, "cdp", { method: "Page.startScreencast", params: greedy });
  h.command(3, "cdp", { method: "Page.stopScreencast", params: {} });
  h.command(4, "cdp", {
    method: "Page.startScreencast",
    sessionId: popup,
    params: greedy,
  });
  h.command(5, "cdp", {
    method: "Page.stopScreencast",
    sessionId: popup,
    params: {},
  });
  h.command(6, "cdp", {
    method: "Page.startScreencast",
    sessionId: "frame-1",
    params: greedy,
  });
  h.command(7, "cdp", {
    method: "Page.stopScreencast",
    sessionId: "frame-1",
    params: {},
  });
  // Without an ack Chrome sends one frame at most.
  h.command(8, "cdp", {
    method: "Page.screencastFrameAck",
    params: { sessionId: 1 },
  });
  // The enabling condition: the frame session takes other commands.
  h.command(9, "cdp", {
    method: "Runtime.evaluate",
    sessionId: "frame-1",
    params: {},
  });
  await settle();
  expect(typeof popup).toBe("string");
  expect(
    h.commands.some(
      (c) => c.method === "Runtime.evaluate" && c.sessionId === "frame-1",
    ),
  ).toBe(true);
  const tiny = { format: "jpeg", quality: 1, maxWidth: 16, maxHeight: 16 };
  const screencast = h.commands.filter((c) => c.method.includes("creencast"));
  expect(screencast).toHaveLength(4);
  expect(screencast).toEqual(
    expect.arrayContaining([
      { tabId: 7, method: "Page.startScreencast", params: tiny },
      { tabId: 7, method: "Page.stopScreencast", params: {} },
      { tabId: 8, method: "Page.startScreencast", params: tiny },
      { tabId: 8, method: "Page.stopScreencast", params: {} },
    ]),
  );
  for (const c of screencast) expect(c.sessionId).toBeUndefined();
  const result = (id: number) =>
    h.socket.sent.find((m) => m.kind === "result" && m.id === id);
  for (const id of [2, 3, 4, 5]) {
    expect(result(id)).toBeDefined();
    expect(result(id)?.error).toBeUndefined();
  }
  for (const id of [6, 7, 8]) expect(result(id)?.error).toBeTruthy();
  h.socket.close();
});

test("transient loss schedules reconnect but refusal stays terminal", async () => {
  const h = await harness();
  h.socket.close();
  expect(h.timers.size).toBe(1);
  const reconnect = [...h.timers.values()][0];
  reconnect();
  await settle();
  expect(h.sockets).toHaveLength(2);
  const fresh = h.sockets[1];
  fresh.onopen?.();
  fresh.receive({ kind: "ready", version: 4, generation: "fresh" });
  fresh.receive({ kind: "refused" });
  expect(fresh.readyState).toBe(3);
  expect(h.timers.size).toBe(0);
});

test("navigation ownership uses only an assigned source and admits one leaf chain", async () => {
  const h = await harness();
  await h.offer();
  const attached = h.calls.filter((call) => call === "attach").length;
  expect(h.focused).toEqual([{ tabId: 7, params: { enabled: true } }]);
  expect(h.intercepted).toEqual([{ tabId: 7, params: { enabled: true } }]);
  expect(h.calls).toEqual([
    "attach",
    "Page.enable",
    "Page.setInterceptFileChooserDialog",
    "Emulation.setFocusEmulationEnabled",
    "Target.getTargetInfo",
  ]);
  h.navigation(900, 901);
  await settle();
  expect(h.calls.filter((call) => call === "attach")).toHaveLength(attached);
  h.navigation(7, 8);
  await settle();
  expect(
    h.socket.sent.filter((message) => message.method === "popup"),
  ).toHaveLength(1);
  expect(h.focused).toEqual([
    { tabId: 7, params: { enabled: true } },
    { tabId: 8, params: { enabled: true } },
  ]);
  expect(h.intercepted).toEqual([
    { tabId: 7, params: { enabled: true } },
    { tabId: 8, params: { enabled: true } },
  ]);
  expect(h.calls.slice(-5)).toEqual([
    "attach",
    "Page.enable",
    "Page.setInterceptFileChooserDialog",
    "Emulation.setFocusEmulationEnabled",
    "Target.getTargetInfo",
  ]);
  const event = h.socket.sent.find((message) => message.method === "popup")!;
  expect(fields(fields(event.params).targetInfo).openerId).toBe("owned");
  h.navigation(7, 9);
  await settle();
  expect(h.calls.filter((call) => call === "attach")).toHaveLength(
    attached + 1,
  );
  h.navigation(8, 10);
  await settle();
  expect(
    h.socket.sent.filter((message) => message.method === "popup"),
  ).toHaveLength(2);
  expect(fields(fields(h.socket.sent.at(-1)!.params).targetInfo).openerId).toBe(
    "target-8",
  );
  h.socket.receive({ kind: "refused" });
});

for (const stage of ["attach", "target", "focus"] as const) {
  test(`popup ownership lost during ${stage} never publishes the popup`, async () => {
    const h = await harness();
    await h.offer();
    const finish = h.delayPopup(stage);
    h.navigation(7, 8);
    await settle();
    expect(h.calls.filter((call) => call === "attach")).toHaveLength(2);
    h.command(2, "detach");
    finish();
    await settle();
    expect(h.socket.sent.some((message) => message.method === "popup")).toBe(
      false,
    );
    expect(h.calls).toContain("detach");
    h.socket.receive({ kind: "refused" });
  });
}

test("popup is exact-extension-only, does not disclose credentials, and stops a grant only in its generation", async () => {
  const h = await harness();
  expect(
    h.foreign({ id: "fixture-id", url: "https://example.com/" }),
  ).toBeUndefined();
  expect(
    h.foreign({
      id: "foreign",
      url: "chrome-extension://fixture-id/connection.html",
    }),
  ).toBeUndefined();
  await h.offer();
  const state = await h.ui({ action: "state" });
  expect(state.member).toEqual({ id: "m", name: "Member" });
  expect(state).not.toHaveProperty("credential");
  expect(state).not.toHaveProperty("code");
  expect(state.assignments).toHaveLength(1);
  expect(h.badges).toContainEqual({ tabId: 7, text: "ON" });
  expect(
    h.badges
      .filter((badge) => badge.tabId === undefined)
      .every((badge) => badge.text === ""),
  ).toBe(true);
  expect(
    await h.ui({
      action: "stop",
      generation: "old",
      assignment: h.assignment(),
    }),
  ).toHaveProperty("error");
  expect((await h.ui({ action: "state" })).assignments).toHaveLength(1);
  await h.ui({
    action: "stop",
    generation: "generation-1",
    assignment: h.assignment(),
  });
  expect((await h.ui({ action: "state" })).assignments).toHaveLength(0);
  expect(h.calls).toContain("detach");
  expect(h.socket.sent).toContainEqual({
    kind: "event",
    generation: "generation-1",
    assignment: h.assignment(),
    method: "detached",
    params: { cause: "off" },
  });
  h.socket.close();
});

test("deliberate disconnect survives retries; terminal refusal cannot reconnect", async () => {
  const h = await harness();
  await h.ui({ action: "disconnect" });
  await settle();
  expect(h.config()?.disabled).toBe(true);
  const before = h.sockets.length;
  await h.reconnect();
  expect(h.sockets).toHaveLength(before);
  await h.ui({ action: "reconnect" });
  await settle();
  expect(h.sockets).toHaveLength(before + 1);
  h.sockets.at(-1)!.receive({ kind: "refused" });
  await settle();
  expect(h.config()?.blocked).toBe(true);
  expect(await h.ui({ action: "reconnect" })).toHaveProperty("error");
  expect(h.sockets).toHaveLength(before + 1);
});

test("unpair claims success only after generation-bound acknowledgement", async () => {
  const h = await harness();
  const pending = h.ui({ action: "unpair", generation: "generation-1" });
  await settle();
  expect(h.socket.sent.at(-1)).toEqual({
    kind: "unpair",
    generation: "generation-1",
  });
  h.socket.receive({ kind: "unpaired", generation: "old" });
  await settle();
  expect(h.socket.readyState).toBe(1);
  expect(h.config()?.credential).toBe("fixture");
  h.socket.receive({ kind: "unpaired", generation: "generation-1" });
  expect((await pending).state).toBe("unpaired");
  expect(h.config()).toBeNull();
  const lost = await harness();
  const unknown = lost.ui({ action: "unpair", generation: "generation-1" });
  await settle();
  lost.socket.close();
  expect((await unknown).state).toBe("unknown");
  expect(await lost.ui({ action: "reconnect" })).toHaveProperty("error");
});

for (const popup of [false, true]) {
  test(`failed ${popup ? "popup" : "root"} focus setup detaches without publishing a target`, async () => {
    // A root offer stays unacknowledged, so only the failed setup can detach.
    const h = await harness(popup);
    if (popup) {
      await h.offer();
    }
    h.failFocus();
    if (popup) h.navigation(7, 8);
    else void h.offer();
    await settle();
    expect(h.focused.at(-1)?.tabId).toBe(popup ? 8 : 7);
    expect(h.calls).toContain("detach");
    expect(h.socket.sent.some((m) => m.method === "popup")).toBe(false);
    if (!popup)
      expect(
        h.socket.sent.find((m) => m.kind === "result" && m.id === 1)?.error,
      ).toBeTruthy();
    h.socket.close();
  });
}

for (const stage of ["chooser", "focus"] as const) {
  test(`root ownership lost during ${stage} setup cannot publish its target`, async () => {
    const h = await harness();
    const finish =
      stage === "chooser" ? h.delayChooser() : h.delayPopup("focus");
    const offering = h.offer();
    await settle();
    await settle();
    expect((stage === "chooser" ? h.intercepted : h.focused).length).toBe(1);
    h.command(2, "detach");
    finish();
    await settle();
    expect(
      h.socket.sent.find((m) => m.kind === "result" && m.id === 1)?.error,
    ).toBeTruthy();
    await offering;
    // No setup step after the held one runs: cleanup only turns focus off.
    expect(
      h.focused.filter((value) => fields(value.params).enabled === true),
    ).toHaveLength(stage === "focus" ? 1 : 0);
    expect(h.calls).not.toContain("Target.getTargetInfo");
    expect(h.calls).toContain("detach");
    h.socket.close();
  });
}

test("detach restores focus on only the root and its owned popup", async () => {
  const h = await harness();
  await h.offer();
  h.navigation(7, 8);
  await settle();
  h.navigation(900, 901);
  h.command(2, "detach");
  await settle();
  expect(h.focused).toEqual([
    { tabId: 7, params: { enabled: true } },
    { tabId: 8, params: { enabled: true } },
    { tabId: 8, params: { enabled: false } },
    { tabId: 7, params: { enabled: false } },
  ]);
  expect(h.calls.filter((c) => c === "detach")).toHaveLength(2);
  expect(h.calls.slice(-4)).toEqual([
    "Emulation.setFocusEmulationEnabled",
    "detach",
    "Emulation.setFocusEmulationEnabled",
    "detach",
  ]);
  h.socket.close();
});

for (const conflict of ["tab", "popup"] as const) {
  test(`explicit offer rejects an owned ${conflict} without a transfer`, async () => {
    const h = await harness();
    await h.offer();
    if (conflict === "popup") {
      h.navigation(7, 8);
      await settle();
      h.selected(8);
    }
    const before = h.socket.sent.filter((m) => m.kind === "offer").length;
    // Not awaited: an accepted offer would wait for an acknowledgement.
    const result = h.ui({
      action: "offer",
      generation: "generation-1",
    });
    await settle();
    expect(h.socket.sent.filter((m) => m.kind === "offer")).toHaveLength(
      before,
    );
    expect(await result).toHaveProperty("error");
    expect((await h.ui({ action: "state" })).assignments).toHaveLength(1);
    h.socket.close();
  });
}

test("a pending offer reserves its tab; Off prevents late acceptance and CDP", async () => {
  const h = await harness();
  const pending = await h.startOffer();
  expect(
    await h.ui({
      action: "offer",
      generation: "generation-1",
      tabId: 7,
    }),
  ).toHaveProperty("error");
  await h.ui({
    action: "stop",
    generation: "generation-1",
    assignment: pending.assignment,
  });
  h.socket.receive({
    kind: "offered",
    scope: OFFERED,
    generation: "generation-1",
    assignment: pending.assignment,
  });
  h.command(1, "attach");
  h.command(2, "cdp", { method: "Runtime.evaluate", params: {} });
  await pending.result;
  await settle();
  expect(h.calls).not.toContain("attach");
  expect(h.calls).not.toContain("Runtime.evaluate");
  expect((await h.ui({ action: "state" })).assignments).toHaveLength(0);
  h.socket.close();
});

for (const url of [
  "chrome://settings",
  "chrome-extension://fixture-id/connection.html",
  "file:///tmp/test",
]) {
  test(`offer rejects ineligible current tab ${new URL(url).protocol}`, async () => {
    const h = await harness();
    h.selected(7, url);
    const pending = h.ui({
      action: "offer",
      generation: "generation-1",
      tabId: 7,
    });
    await settle();
    const sentOffer = h.socket.sent.some((m) => m.kind === "offer");
    const messages = JSON.stringify(h.socket.sent);
    h.socket.close();
    const result = await pending;
    expect(sentOffer).toBe(false);
    expect(result).toHaveProperty("error");
    expect(messages).not.toContain(url);
  });
}

test("changed current tab and unoffered attach cannot expose a page", async () => {
  const h = await harness();
  h.selected(8);
  expect(
    await h.ui({
      action: "offer",
      generation: "generation-1",
      tabId: 7,
    }),
  ).toHaveProperty("error");
  h.command(1, "attach");
  await settle();
  expect(h.calls).toHaveLength(0);
  expect(h.socket.sent.some((m) => m.kind === "offer")).toBe(false);
  h.socket.close();
});

// The store pushes the newest extension to every office back to v2026.9.22,
// so the extension takes any protocol from EXTENSION_MIN_PROTOCOL to its own
// (task 328ef745). Both ends of the range come from the constants, so a bump
// of BROWSER_EXTENSION_PROTOCOL that refuses the old offices fails here.
const SPOKEN = Array.from(
  { length: BROWSER_EXTENSION_PROTOCOL - EXTENSION_MIN_PROTOCOL + 1 },
  (_, i) => EXTENSION_MIN_PROTOCOL + i,
);
const UNSPOKEN = [
  EXTENSION_MIN_PROTOCOL - 1,
  BROWSER_EXTENSION_PROTOCOL + 1,
  String(EXTENSION_MIN_PROTOCOL),
  EXTENSION_MIN_PROTOCOL + 0.5,
  undefined,
];

test("ready in each protocol from the minimum to the extension's own connects", async () => {
  for (const version of SPOKEN) {
    const h = await harness();
    h.socket.close();
    const fresh = await h.reconnect();
    fresh.onopen?.();
    fresh.receive({ kind: "ready", version, generation: "fresh" });
    await settle();
    expect((await h.ui({ action: "state" })).state).toBe("connected");
  }
});

test("ready outside the protocol range fails closed without a tab grant", async () => {
  for (const version of UNSPOKEN) {
    const h = await harness();
    h.socket.close();
    const fresh = await h.reconnect();
    fresh.onopen?.();
    fresh.receive({ kind: "ready", version, generation: "obsolete" });
    await settle();
    expect(fresh.readyState).toBe(3);
    expect(h.config()?.blocked).toBe(true);
    expect(h.calls).toHaveLength(0);
  }
});

test("paired takes the same protocol range: inside it keeps the credential, outside it blocks", async () => {
  for (const version of [...SPOKEN, ...UNSPOKEN]) {
    const h = await harness();
    await h.ui({
      action: "pair",
      office: "http://127.0.0.1",
      code: "a".repeat(43),
    });
    await settle();
    const socket = h.sockets.at(-1)!;
    socket.onopen?.();
    socket.receive({ kind: "paired", version, credential: "issued" });
    await settle();
    const spoken = SPOKEN.includes(version as number);
    expect(h.config()?.credential).toBe(spoken ? "issued" : undefined);
    expect(h.config()?.blocked).toBe(spoken ? undefined : true);
  }
});

test("a failed popup cleanup retains its tab reservation until detach finishes", async () => {
  const h = await harness();
  await h.offer();
  const finishTarget = h.delayPopup("target");
  h.navigation(7, 8);
  await settle();
  const oldDetach = h.delayDetach(8);
  const stopping = h.ui({
    action: "stop",
    generation: "generation-1",
    assignment: h.assignment(),
  });
  finishTarget();
  await settle();
  expect(oldDetach.reached()).toBe(true);
  h.selected(8);
  const conflicting = h.ui({
    action: "offer",
    generation: "generation-1",
  });
  await settle();
  expect(
    h.socket.sent.filter((message) => message.kind === "offer"),
  ).toHaveLength(1);
  expect(await conflicting).toHaveProperty("error");
  oldDetach.finish();
  await stopping;
  expect(h.calls.filter((call) => call === "detach")).toHaveLength(2);
  const next = h.ui({
    action: "offer",
    generation: "generation-1",
  });
  await settle();
  const offers = h.socket.sent.filter((message) => message.kind === "offer");
  expect(offers).toHaveLength(2);
  expect(offers[1].scope).toEqual(OFFERED);
  h.socket.close();
  await next;
});

for (const mismatch of [false, true]) {
  test(`authoritative metadata revokes an ON grant with ${mismatch ? "another scope" : "no assignment"}`, async () => {
    const h = await harness();
    await h.offer();
    h.navigation(7, 8);
    await settle();
    const metadata = {
      kind: "metadata",
      generation: "generation-1",
      member: { id: "m", name: "Member" },
      agents: [
        { id: "a", name: "Agent" },
        { id: "b", name: "Other" },
      ],
      assignments: mismatch
        ? [
            {
              id: h.assignment(),
              scope: { kind: "office" },
              durationMinutes: 0,
              expiresAt: null,
            },
          ]
        : [],
    };
    h.socket.receive({ ...metadata, generation: "old" });
    expect((await h.ui({ action: "state" })).assignments).toMatchObject([
      { phase: "on" },
    ]);
    expect(h.calls.filter((call) => call === "detach")).toHaveLength(0);
    const cleanup = h.delayDetach(7);
    h.socket.receive(metadata);
    const state = await h.ui({ action: "state" });
    const calls = h.calls.length;
    h.command(9, "cdp", { method: "Runtime.evaluate", params: {} });
    await settle();
    const revoking = state.assignments;
    const blocked = h.socket.sent.find(
      (message) => message.kind === "result" && message.id === 9,
    );
    const badge = (tabId: number) =>
      h.badges.findLast((value) => value.tabId === tabId)?.text;
    const rootBadge = badge(7),
      popupBadge = badge(8);
    const reached = cleanup.reached();
    const detached = h.socket.sent.filter(
      (message) => message.method === "detached",
    );
    h.socket.receive(metadata);
    h.command(10, "detach");
    cleanup.finish();
    await settle();
    expect(revoking).toMatchObject([{ phase: "revoking" }]);
    expect(blocked?.error).toBeTruthy();
    expect(h.calls.slice(calls)).not.toContain("Runtime.evaluate");
    expect(rootBadge).not.toBe("ON");
    expect(popupBadge).not.toBe("ON");
    expect(reached).toBe(true);
    expect(detached).toMatchObject([
      { generation: "generation-1", assignment: h.assignment() },
    ]);
    expect(detached).toHaveLength(1);
    expect((await h.ui({ action: "state" })).assignments).toHaveLength(0);
    expect(h.calls.filter((call) => call === "detach")).toHaveLength(2);
    expect(
      h.focused
        .filter((value) => fields(value.params).enabled === false)
        .map((value) => value.tabId),
    ).toEqual([8, 7]);
    h.socket.close();
  });
}

test("metadata before offer acknowledgement preserves the pending attachment", async () => {
  const h = await harness();
  const pending = await h.startOffer();
  const finish = h.delayPopup("focus");
  h.command(1, "attach");
  await settle();
  h.socket.receive({
    kind: "metadata",
    generation: "generation-1",
    member: { id: "m", name: "Member" },
    agents: [{ id: "a", name: "Agent" }],
    assignments: [],
  });
  const state = await h.ui({ action: "state" });
  const detached = h.socket.sent.some(
    (message) => message.method === "detached",
  );
  finish();
  const result = await pending.result;
  expect(state.assignments).toMatchObject([{ phase: "offering" }]);
  expect(detached).toBe(false);
  expect(result.assignments).toMatchObject([{ phase: "on" }]);
  h.socket.receive({
    kind: "metadata",
    generation: "generation-1",
    member: { id: "m", name: "Member" },
    agents: [{ id: "a", name: "Agent" }],
    assignments: [
      {
        id: h.assignment(),
        scope: OFFERED,
        durationMinutes: 0,
        expiresAt: null,
      },
    ],
  });
  await settle();
  expect((await h.ui({ action: "state" })).assignments).toMatchObject([
    { phase: "on" },
  ]);
  expect(h.calls.filter((call) => call === "detach")).toHaveLength(0);
  h.socket.close();
});

// The pair table is pinned on validGrantExpiry in
// shared/browser-extension-protocol.test.ts; here both paths must apply it.
test("an invalid expiry pair fails closed in the acknowledgement and in metadata", async () => {
  const pendingHarness = await harness(false);
  const pending = await pendingHarness.startOffer();
  pendingHarness.command(1, "attach");
  await settle();
  pendingHarness.socket.receive({
    kind: "offered",
    scope: OFFERED,
    generation: "generation-1",
    assignment: pending.assignment,
    durationMinutes: 0,
    expiresAt: Date.now() + 60_000,
  });
  expect((await pending.result).error).toBeDefined();
  expect(pendingHarness.socket.readyState).toBe(3);
  const active = await harness();
  await active.offer();
  active.socket.receive({
    kind: "metadata",
    generation: "generation-1",
    member: { id: "m", name: "Member" },
    agents: [{ id: "a", name: "Agent" }],
    assignments: [
      {
        id: active.assignment(),
        scope: OFFERED,
        durationMinutes: 15,
        expiresAt: null,
      },
    ],
  });
  await settle();
  expect(active.socket.readyState).toBe(3);
  expect((await active.ui({ action: "state" })).assignments).toHaveLength(0);
});

test("offers reserve exact tabs, permit multiple roots, and metadata with another scope ends one", async () => {
  const h = await harness();
  try {
    expect(await h.offer()).not.toHaveProperty("error");
    const first = h.assignment();
    expect(h.badges.some((b) => b.tabId === 7 && b.text === "ON")).toBe(true);
    expect(
      await h.ui({
        action: "offer",
        generation: "generation-1",
      }),
    ).toHaveProperty("error");
    h.selected(8);
    expect(await h.offer()).not.toHaveProperty("error");
    const second = h.assignment();
    expect(second).not.toBe(first);
    expect(h.socket.sent.filter((m) => m.kind === "offer")).toHaveLength(2);
    const state = await h.ui({ action: "state" });
    expect(state.assignments).toHaveLength(2);
    expect(
      (state.assignments as Fields[]).every(
        (a) => fields(a.scope).kind === "all",
      ),
    ).toBe(true);
    h.socket.receive({
      kind: "metadata",
      generation: "generation-1",
      member: { id: "m", name: "Member" },
      agents: [],
      assignments: [first, second].map((id) => ({
        id,
        scope: { kind: "all" },
        durationMinutes: 0,
        expiresAt: null,
      })),
    });
    await settle();
    expect((await h.ui({ action: "state" })).assignments).toHaveLength(2);
    await h.ui({
      action: "stop",
      generation: "generation-1",
      assignment: first,
    });
    expect((await h.ui({ action: "state" })).assignments).toHaveLength(1);
    h.socket.receive({
      kind: "metadata",
      generation: "generation-1",
      member: { id: "m", name: "Member" },
      agents: [{ id: "b", name: "Other" }],
      assignments: [
        {
          id: second,
          scope: { kind: "office" },
          durationMinutes: 0,
          expiresAt: null,
        },
      ],
    });
    await settle();
    expect((await h.ui({ action: "state" })).assignments).toHaveLength(0);
  } finally {
    h.socket.close();
  }
});

test("navigation restores only owned root/popup badges and Off wins delayed refresh", async () => {
  const h = await harness();
  try {
    await h.offer();
    const before = h.badges.length;
    h.updated(99);
    await settle();
    expect(h.badges).toHaveLength(before);
    h.updated(7);
    await settle();
    expect(h.badges.slice(before)).toContainEqual({ tabId: 7, text: "ON" });
    h.navigation(7, 8);
    await settle();
    expect(h.socket.sent.some((m) => m.method === "popup")).toBe(true);
    const popupBoundary = h.badges.length;
    h.updated(8);
    await settle();
    expect(h.badges.slice(popupBoundary)).toContainEqual({
      tabId: 8,
      text: "ON",
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.delayBadge(() => held);
    h.updated(7);
    await settle();
    const off = h.ui({
      action: "stop",
      generation: "generation-1",
      assignment: h.assignment(),
    });
    await settle();
    const boundary = h.badges.length;
    h.delayBadge(async () => {});
    release();
    await off;
    await settle();
    expect(h.badges.slice(boundary).some((b) => b.text === "ON")).toBe(false);
    expect((await h.ui({ action: "state" })).assignments).toHaveLength(0);
  } finally {
    h.socket.close();
  }
});

test("confirmed pairing records its code and never writes the popup's draft", async () => {
  const code = "a".repeat(43);
  const h = await harness();
  const draft = { office: "http://127.0.0.1", code: "typed-since" };
  h.session.set("pairingDraft", draft);
  await h.ui({ action: "pair", office: "http://127.0.0.1", code });
  await settle();
  const socket = h.sockets.at(-1)!;
  socket.onopen?.();
  expect(socket.sent.at(-1)).toMatchObject({ kind: "hello", code });
  // Submitting is not pairing: nothing is confirmed before the office answers.
  expect(h.session.has("pairedCode")).toBe(false);
  socket.receive({ kind: "paired", version: 4, credential: "issued" });
  await settle();
  expect(h.config()?.credential).toBe("issued");
  expect(h.session.get("pairedCode")).toBe(code);
  expect(h.session.get("pairingDraft")).toBe(draft);
  socket.close();
});

const recoveryEvents = (h: Awaited<ReturnType<typeof harness>>) =>
  h.socket.sent.filter((m) => m.kind === "event").map((m) => m.method);

test("target_closed reattaches once only when the same tab and page target survive", async () => {
  const h = await harness();
  await h.offer();
  h.debuggerDetached("target_closed");
  await settle();
  expect(h.calls.filter((call) => call === "attach")).toHaveLength(2);
  expect(recoveryEvents(h)).toEqual(["recovering", "recovered"]);
  // The tab's own recovery names no popup.
  expect(h.socket.sent.find((m) => m.method === "recovering")?.params).toEqual(
    {},
  );
  expect((await h.ui({ action: "state" })).assignments).toHaveLength(1);
});

test("a detach other than target_closed releases without a recovery attempt", async () => {
  const h = await harness();
  await h.offer();
  h.debuggerDetached("canceled_by_user");
  await settle();
  expect(h.calls.filter((call) => call === "attach")).toHaveLength(1);
  expect(recoveryEvents(h)).toEqual(["detached"]);
  expect((await h.ui({ action: "state" })).assignments).toHaveLength(0);
});

for (const failure of [
  "closed tab",
  "different target",
  "different tab",
  "non-page target",
  "attach failure",
] as const) {
  test(`target_closed releases on ${failure}`, async () => {
    const h = await harness();
    await h.offer();
    if (failure === "closed tab") h.removeTab();
    if (failure === "different target")
      h.targets([{ id: "replacement", tabId: 7, type: "page" }]);
    if (failure === "different tab")
      h.targets([{ id: "owned", tabId: 8, type: "page" }]);
    if (failure === "non-page target")
      h.targets([{ id: "owned", tabId: 7, type: "iframe" }]);
    if (failure === "attach failure") h.failAttach();
    h.debuggerDetached("target_closed");
    await settle();
    expect(recoveryEvents(h)).toEqual(
      failure === "attach failure" ? ["recovering", "detached"] : ["detached"],
    );
    expect(h.calls.filter((call) => call === "attach")).toHaveLength(
      failure === "attach failure" ? 2 : 1,
    );
    expect((await h.ui({ action: "state" })).assignments).toHaveLength(0);
  });
}

test("recovery timeout releases and a late tab lookup cannot attach", async () => {
  const h = await harness();
  await h.offer();
  const finish = h.delayCreate();
  const priorTimers = new Set(h.timers.keys());
  h.debuggerDetached("target_closed");
  await settle();
  const timers = [...h.timers].filter(([id]) => !priorTimers.has(id));
  expect(timers).toHaveLength(1);
  timers[0][1]();
  await settle();
  finish();
  await settle();
  expect(recoveryEvents(h)).toEqual(["detached"]);
  expect(h.calls.filter((call) => call === "attach")).toHaveLength(1);
});

test("a bridge without recovery capability keeps detach-and-release behavior", async () => {
  // Simulates the old bridge ready message, with no supported capability.
  const h = await harness(true, false);
  await h.offer();
  h.debuggerDetached("target_closed");
  await settle();
  expect(recoveryEvents(h)).toEqual(["detached"]);
  expect(h.calls.filter((call) => call === "attach")).toHaveLength(1);
});

test("a command spanning detach fails even if Chrome returns a late success", async () => {
  const h = await harness();
  await h.offer();
  const finish = h.holdEvaluation();
  h.socket.receive({
    kind: "command",
    generation: "generation-1",
    assignment: h.assignment(),
    id: 99,
    method: "cdp",
    params: { method: "Runtime.evaluate", params: { expression: "1" } },
  });
  await settle();
  h.debuggerDetached("target_closed");
  await settle();
  expect(recoveryEvents(h)).toEqual(["recovering", "recovered"]);
  finish();
  await settle();
  const reply = h.socket.sent.find((m) => m.kind === "result" && m.id === 99);
  expect(typeof reply?.error).toBe("string");
  expect(reply?.result).toBeUndefined();
});

// Without the capability no recovery runs, so what is missing cannot matter.
for (const [capability, missing] of [
  [false, "tab"],
  [true, "tab"],
  [true, "target"],
] as const) {
  test(`closing an owned popup keeps the root grant (recovery=${capability}, missing ${missing})`, async () => {
    const h = await harness(true, capability);
    await h.offer();
    h.navigation(7, 8);
    await settle();
    if (missing === "tab") h.removeTab();
    else h.selected(8);
    h.debuggerDetached("target_closed", 8);
    await settle();
    expect(recoveryEvents(h)).toEqual(["popup", "popupDetached"]);
    expect((await h.ui({ action: "state" })).assignments).toHaveLength(1);
  });
}

test("popup retirement during the identity check cannot later release the root", async () => {
  const h = await harness();
  await h.offer();
  h.navigation(7, 8);
  await settle();
  const finish = h.delayCreate();
  h.debuggerDetached("target_closed", 8);
  await settle();
  h.debuggerDetached("canceled_by_user", 8);
  finish();
  await settle();
  expect(recoveryEvents(h)).toEqual(["popup", "popupDetached"]);
  expect(h.calls.filter((call) => call === "attach")).toHaveLength(2);
});

test("commands cannot dispatch while detached target identity is being checked", async () => {
  const h = await harness();
  await h.offer();
  const finish = h.delayCreate();
  h.debuggerDetached("target_closed");
  h.socket.receive({
    kind: "command",
    generation: "generation-1",
    assignment: h.assignment(),
    id: 98,
    method: "cdp",
    params: { method: "Runtime.evaluate", params: { expression: "1" } },
  });
  await settle();
  expect(h.calls.includes("Runtime.evaluate")).toBe(false);
  expect(
    typeof h.socket.sent.find((m) => m.kind === "result" && m.id === 98)?.error,
  ).toBe("string");
  finish();
  await settle();
  expect(recoveryEvents(h)).toEqual(["recovering", "recovered"]);
  expect(h.calls.includes("Runtime.evaluate")).toBe(false);
});

// Offer resume (task 2c1c81ff): an office restart closes the socket without a
// terminal reason. The worker keeps each ON offer and sends it again, with the
// same id, the office's deadline (none since task 7355640c) and the pinned
// origin, to an office that advertises offerResume. The office decides
// whether it still holds.
const ORIGIN = "https://example.com";
type Harness = Awaited<ReturnType<typeof harness>>;

// Task cab1be8b: a popup's debugger recovery is the popup's, not the tab's.
// The recovering event names the popup. A recovery that fails drops the
// popup and the pages under it and, once recovering went out, ends the
// recovery at the office; the tab's grant stays.
const POPUP_PAGES = [
  { id: "owned", tabId: 7, type: "page" },
  { id: "target-8", tabId: 8, type: "page" },
  { id: "target-10", tabId: 10, type: "page" },
];
const popupKeys = (h: Harness) =>
  h.socket.sent
    .filter((m) => m.method === "popup")
    .map((m) => fields(m.params).sessionId);
const detachedKeys = (h: Harness) =>
  h.socket.sent
    .filter((m) => m.method === "popupDetached")
    .map((m) => fields(m.params).sessionId);
// The tab 7 opens the popup 8, which Chrome finds and the extension sets up.
const popupOn = async (h: Harness, from: number, to: number) => {
  h.siteTab(to);
  h.navigation(from, to);
  await settle();
};

test("a popup whose recovery fails is dropped and ends the recovery, and the tab's grant stays", async () => {
  const h = await harness();
  await h.offer();
  h.targets(POPUP_PAGES);
  await popupOn(h, 7, 8);
  const [key] = popupKeys(h);
  const attachWorks = h.failAttach();
  h.debuggerDetached("target_closed", 8);
  await settle();
  attachWorks();
  expect(recoveryEvents(h)).toEqual([
    "popup",
    "recovering",
    "popupDetached",
    "recovered",
  ]);
  expect(h.socket.sent.find((m) => m.method === "recovering")?.params).toEqual({
    sessionId: key,
  });
  expect(detachedKeys(h)).toEqual([key]);
  expect((await h.ui({ action: "state" })).assignments).toHaveLength(1);
  // The recovery ended: the tab takes commands again.
  h.command(50, "cdp", {
    method: "Runtime.evaluate",
    params: { expression: "1" },
  });
  await settle();
  const reply = h.socket.sent.find((m) => m.kind === "result" && m.id === 50);
  expect(reply).toBeDefined();
  expect(reply?.error).toBeUndefined();
  // The leaf is the tab again: a page it opens is the next popup.
  h.targets([...POPUP_PAGES, { id: "target-9", tabId: 9, type: "page" }]);
  await popupOn(h, 7, 9);
  const popups = h.socket.sent.filter((m) => m.method === "popup");
  expect(popups).toHaveLength(2);
  expect(fields(fields(popups[1].params).targetInfo).openerId).toBe("owned");
});

test("a popup's recovery that outlasts BROWSER_REATTACH_MS drops the popup and ends the recovery, and a late attach changes nothing", async () => {
  const h = await harness();
  await h.offer();
  h.targets(POPUP_PAGES);
  await popupOn(h, 7, 8);
  const finish = h.delayPopup("attach");
  h.debuggerDetached("target_closed", 8);
  await settle();
  expect(recoveryEvents(h)).toEqual(["popup", "recovering"]);
  expect(h.fire(BROWSER_REATTACH_MS)).toBe(1);
  await settle();
  const ended = ["popup", "recovering", "popupDetached", "recovered"];
  expect(recoveryEvents(h)).toEqual(ended);
  finish();
  await settle();
  expect(recoveryEvents(h)).toEqual(ended);
  expect((await h.ui({ action: "state" })).assignments).toHaveLength(1);
});

test("a popup's recovery that ends before recovering went out sends no recovered", async () => {
  const h = await harness();
  await h.offer();
  h.navigation(7, 8);
  await settle();
  // The recovery's tab lookup waits.
  const finish = h.delayCreate();
  h.debuggerDetached("target_closed", 8);
  await settle();
  expect(h.fire(BROWSER_REATTACH_MS)).toBe(1);
  await settle();
  finish();
  await settle();
  expect(recoveryEvents(h)).toEqual(["popup", "popupDetached"]);
});

test("the opener of a recovering popup closes: both leave, deepest first, then one recovered", async () => {
  const h = await harness();
  await h.offer();
  h.targets(POPUP_PAGES);
  await popupOn(h, 7, 8);
  await popupOn(h, 8, 10);
  const [outer, inner] = popupKeys(h);
  expect(inner).toBeDefined();
  const finish = h.delayPopup("attach");
  h.debuggerDetached("target_closed", 10);
  await settle();
  expect(h.socket.sent.find((m) => m.method === "recovering")?.params).toEqual({
    sessionId: inner,
  });
  h.removedTabs.push(8);
  h.debuggerDetached("target_closed", 8);
  const ended = [
    "popup",
    "popup",
    "recovering",
    "popupDetached",
    "popupDetached",
    "recovered",
  ];
  // At once, so no later recovering can reach the office before it.
  expect(recoveryEvents(h)).toEqual(ended);
  expect(detachedKeys(h)).toEqual([inner, outer]);
  finish();
  await settle();
  h.fire(BROWSER_REATTACH_MS);
  await settle();
  expect(recoveryEvents(h)).toEqual(ended);
  expect((await h.ui({ action: "state" })).assignments).toHaveLength(1);
});

async function onOffer(h: Harness) {
  const { result, assignment } = await h.startOffer();
  h.command(1, "attach");
  await settle();
  h.socket.receive({
    kind: "offered",
    generation: "generation-1",
    assignment,
    // The scope the extension offered.
    scope: offers(h.socket).at(-1)!.scope,
    durationMinutes: 0,
    expiresAt: null,
    offerOrigin: ORIGIN,
  });
  await settle();
  expect((await result).error).toBeUndefined();
  return assignment;
}
// The office goes away (its socket closes) and comes back as generation n.
// ready: more fields of the new office's ready, for example agentTabs.
async function restart(
  h: Harness,
  n: number,
  offerResume = true,
  ready: Fields = {},
) {
  h.sockets.at(-1)!.close();
  const backoff = Math.max(...h.timers.keys());
  await settle();
  const run = h.timers.get(backoff)!;
  h.timers.delete(backoff);
  run();
  await settle();
  const ws = h.sockets.at(-1)!;
  expect(h.sockets).toHaveLength(n);
  ws.onopen?.();
  ws.receive({
    kind: "ready",
    version: 4,
    generation: `generation-${n}`,
    debuggerRecovery: true,
    ...(offerResume ? { offerResume: true } : {}),
    ...ready,
  });
  ws.receive({
    kind: "metadata",
    generation: `generation-${n}`,
    member: { id: "m", name: "Member" },
    agents: [
      { id: "a", name: "Agent" },
      { id: "b", name: "Other" },
    ],
    assignments: [],
  });
  await settle();
  return ws;
}
const offers = (ws: { sent: Fields[] }) =>
  ws.sent.filter((m) => m.kind === "offer");
const listed = async (h: Harness) =>
  ((await h.ui({ action: "state" })).assignments as Fields[]).map((a) => ({
    id: a.id,
    phase: a.phase,
  }));

test("an office restart resumes each ON offer with its id, no deadline and its pinned origin; a pending offer is not resumed", async () => {
  const h = await harness(false, true, { offerResume: true });
  const id = await onOffer(h);
  // A second offer, still waiting for its attach at the restart.
  h.selected(8);
  void h.ui({
    action: "offer",
    generation: "generation-1",
  });
  await settle();
  expect(offers(h.socket)).toHaveLength(2);
  const detaches = h.calls.filter((c) => c === "detach").length;

  const ws = await restart(h, 2);
  // No tab stays half controlled while the office is away.
  expect(h.calls.filter((c) => c === "detach").length).toBeGreaterThan(
    detaches,
  );
  expect(offers(ws)).toEqual([
    {
      kind: "offer",
      generation: "generation-2",
      assignment: id,
      scope: OFFERED,
      durationMinutes: 0,
      expiresAt: null,
      offerOrigin: ORIGIN,
    },
  ]);
  const attaches = h.calls.filter((c) => c === "attach").length;
  ws.receive({
    kind: "command",
    assignment: id,
    id: 1,
    generation: "generation-2",
    method: "attach",
    params: {},
  });
  await settle();
  expect(h.calls.filter((c) => c === "attach")).toHaveLength(attaches + 1);
  expect(ws.sent.find((m) => m.kind === "result" && m.id === 1)?.error).toBe(
    undefined,
  );
  ws.receive({
    kind: "offered",
    generation: "generation-2",
    assignment: id,
    scope: OFFERED,
    durationMinutes: 0,
    expiresAt: null,
    offerOrigin: ORIGIN,
  });
  await settle();
  h.selected(7);
  expect(await listed(h)).toEqual([{ id, phase: "on" }]);
});

test("a connection loss during a resume keeps the offer; only the office's answer settles it", async () => {
  const h = await harness(false, true, { offerResume: true });
  const id = await onOffer(h);
  const second = await restart(h, 2);
  expect(offers(second).map((m) => m.assignment)).toEqual([id]);
  // The office goes away again before it answers.
  const third = await restart(h, 3);
  expect(offers(third)).toEqual([
    expect.objectContaining({
      generation: "generation-3",
      assignment: id,
      expiresAt: null,
      offerOrigin: ORIGIN,
    }),
  ]);
  third.receive({
    kind: "offered",
    generation: "generation-3",
    assignment: id,
    error: true,
  });
  await settle();
  third.close();
  await settle();
  expect(await listed(h)).toEqual([]);
  const fourth = await restart(h, 4);
  expect(offers(fourth)).toEqual([]);
});

test("while the office is away the popup lists the offer as offering, and Off removes it", async () => {
  const h = await harness(false, true, { offerResume: true });
  const id = await onOffer(h);
  h.socket.close();
  await settle();
  const state = await h.ui({ action: "state" });
  expect(state.state).not.toBe("connected");
  expect(state.assignments).toEqual([
    expect.objectContaining({
      id,
      phase: "offering",
      tabId: 7,
      current: true,
      scope: OFFERED,
      durationMinutes: 0,
      expiresAt: null,
    }),
  ]);
  // The popup sends the generation of its last state: none while offline.
  const off = await h.ui({
    action: "stop",
    assignment: id,
    generation: state.generation,
  });
  expect(off.error).toBeUndefined();
  expect(off.assignments).toEqual([]);
  // A worker restart reads the same session storage.
  const later = await harness(false, true, {
    offerResume: true,
    session: h.session,
  });
  expect(offers(later.socket)).toEqual([]);
  expect(await listed(later)).toEqual([]);
});

test("a worker restart during the outage keeps the offers to resume", async () => {
  const h = await harness(false, true, { offerResume: true });
  const id = await onOffer(h);
  h.socket.close();
  await settle();
  // Chrome stops an idle worker; the next one starts with empty memory, and
  // its session storage answers after it could already connect.
  const later = await harness(false, true, {
    offerResume: true,
    session: h.session,
    slowSession: true,
  });
  expect(offers(later.socket)).toEqual([
    {
      kind: "offer",
      generation: "generation-1",
      assignment: id,
      scope: OFFERED,
      durationMinutes: 0,
      expiresAt: null,
      offerOrigin: ORIGIN,
    },
  ]);
});

test("an office without offerResume clears the offers to resume", async () => {
  const h = await harness(false, true, { offerResume: true });
  const id = await onOffer(h);
  h.socket.close();
  await settle();
  // The enabling state: the offer waits to resume.
  expect(await listed(h)).toEqual([{ id, phase: "offering" }]);
  const old = await restart(h, 2, false);
  expect(offers(old)).toEqual([]);
  old.close();
  await settle();
  expect(await listed(h)).toEqual([]);
  expect(offers(await restart(h, 3))).toEqual([]);
});

for (const when of ["online", "offline"] as const)
  test(`Disconnect ${when} ends the offers to resume`, async () => {
    const h = await harness(false, true, { offerResume: true });
    const id = await onOffer(h);
    if (when === "offline") {
      h.socket.close();
      await settle();
      expect(await listed(h)).toEqual([{ id, phase: "offering" }]);
    } else expect(await listed(h)).toEqual([{ id, phase: "on" }]);
    await h.ui({ action: "disconnect" });
    await settle();
    expect(await listed(h)).toEqual([]);
    await h.ui({ action: "reconnect" });
    await settle();
    const ws = h.sockets.at(-1)!;
    ws.onopen?.();
    ws.receive({
      kind: "ready",
      version: 4,
      generation: "generation-2",
      debuggerRecovery: true,
      offerResume: true,
    });
    await settle();
    expect(h.sockets.length).toBeGreaterThan(1);
    expect(offers(ws)).toEqual([]);
  });

test("a resumed tab is reserved from ready on: a popup offer cannot take the tab before the resume settles", async () => {
  const h = await harness(false, true, { offerResume: true });
  const id = await onOffer(h);
  const ws = await restart(h, 2);
  expect(offers(ws).map((m) => m.assignment)).toEqual([id]);
  const taken = await h.ui({
    action: "offer",
    generation: "generation-2",
  });
  expect(taken.error).toBeDefined();
  // The same popup offer on another tab goes out.
  h.selected(8);
  void h.ui({
    action: "offer",
    generation: "generation-2",
  });
  await settle();
  expect(offers(ws)).toHaveLength(2);
  expect(offers(ws)[1]).toMatchObject({
    scope: OFFERED,
  });
});

// Task 416df5d8: Chrome can stop the worker (a crash, a forced kill) with
// tabs attached and without close(). The offers to resume are kept from the
// moment each turns ON, and the next worker first releases the debugger
// sessions its predecessor left, which still belong to this extension.
async function onOfferOf(
  h: Harness,
  tabId: number,
  generation = "generation-1",
) {
  h.selected(tabId);
  const result = h.ui({
    action: "offer",
    generation,
  });
  await settle();
  const ws = h.sockets.at(-1)!;
  const assignment = String(offers(ws).at(-1)!.assignment);
  ws.receive({
    kind: "command",
    assignment,
    id: 100 + tabId,
    generation,
    method: "attach",
    params: {},
  });
  await settle();
  ws.receive({
    kind: "offered",
    generation,
    assignment,
    scope: OFFERED,
    durationMinutes: 0,
    expiresAt: null,
    offerOrigin: ORIGIN,
  });
  await settle();
  expect((await result).error).toBeUndefined();
  return assignment;
}
// The next worker after Chrome stopped this one with no close().
const nextWorker = (h: Harness, leftover: number[]) =>
  harness(false, true, { offerResume: true, session: h.session, leftover });
const lastBadge = (h: Harness, tabId: number) =>
  h.badges.findLast((b) => b.tabId === tabId)?.text;
// The answer to command id: "attached", or the reason the attach failed.
async function attachAnswer(ws: { sent: Fields[] }, id: number) {
  for (let i = 0; i < 20; i++) {
    const answer = ws.sent.find((m) => m.kind === "result" && m.id === id);
    if (answer) return answer.error === undefined ? "attached" : answer.reason;
    await settle();
  }
  return "no answer";
}

test("a worker stopped without a close leaves its ON offer to the next worker, which resumes it on the same tab", async () => {
  const h = await harness(false, true, { offerResume: true });
  const id = await onOffer(h);
  const later = await nextWorker(h, [7]);
  expect(offers(later.socket)).toEqual([
    {
      kind: "offer",
      generation: "generation-1",
      assignment: id,
      scope: OFFERED,
      durationMinutes: 0,
      expiresAt: null,
      offerOrigin: ORIGIN,
    },
  ]);
  later.socket.receive({
    kind: "command",
    assignment: id,
    id: 1,
    generation: "generation-1",
    method: "attach",
    params: {},
  });
  expect(await attachAnswer(later.socket, 1)).toBe("attached");
  later.socket.receive({
    kind: "offered",
    generation: "generation-1",
    assignment: id,
    scope: OFFERED,
    durationMinutes: 0,
    expiresAt: null,
    offerOrigin: ORIGIN,
  });
  await settle();
  expect(await listed(later)).toEqual([{ id, phase: "on" }]);
  expect(lastBadge(later, 7)).toBe("ON");
});

test("a resumed offer the office accepts stays to resume", async () => {
  const h = await harness(false, true, { offerResume: true });
  const id = await onOffer(h);
  const ws = await restart(h, 2);
  expect(offers(ws).map((m) => m.assignment)).toEqual([id]);
  ws.receive({
    kind: "offered",
    generation: "generation-2",
    assignment: id,
    scope: OFFERED,
    durationMinutes: 0,
    expiresAt: null,
    offerOrigin: ORIGIN,
  });
  await settle();
  expect(await listed(h)).toEqual([{ id, phase: "on" }]);
  const later = await nextWorker(h, [7]);
  expect(offers(later.socket)).toEqual([
    expect.objectContaining({ assignment: id, expiresAt: null }),
  ]);
});

for (const end of ["off", "metadata"] as const)
  test(`an ON offer ended by ${end === "off" ? "the member's Off" : "the office's metadata"} is not resumed by the next worker; the other ON offer is`, async () => {
    const h = await harness(false, true, { offerResume: true });
    const ended = await onOfferOf(h, 7);
    const kept = await onOfferOf(h, 8);
    expect(await listed(h)).toEqual([
      { id: ended, phase: "on" },
      { id: kept, phase: "on" },
    ]);
    if (end === "off")
      await h.ui({
        action: "stop",
        assignment: ended,
        generation: "generation-1",
      });
    else
      h.socket.receive({
        kind: "metadata",
        generation: "generation-1",
        member: { id: "m", name: "Member" },
        agents: [
          { id: "a", name: "Agent" },
          { id: "b", name: "Other" },
        ],
        assignments: [
          {
            id: kept,
            scope: OFFERED,
            durationMinutes: 0,
            expiresAt: null,
          },
        ],
      });
    await settle();
    expect(await listed(h)).toEqual([{ id: kept, phase: "on" }]);
    const later = await nextWorker(h, [8]);
    expect(offers(later.socket).map((m) => m.assignment)).toEqual([kept]);
  });

test("Reconnect ends the ON offers: neither its new connection nor a later worker resumes them", async () => {
  const h = await harness(false, true, { offerResume: true });
  const id = await onOfferOf(h, 7);
  // The enabling state: before Reconnect, a next worker would resume it.
  const before = await nextWorker(h, [7]);
  expect(offers(before.socket).map((m) => m.assignment)).toEqual([id]);
  const ws = await h.reconnect();
  expect(h.sockets).toHaveLength(2);
  ws.onopen?.();
  ws.receive({
    kind: "ready",
    version: 4,
    generation: "generation-2",
    debuggerRecovery: true,
    offerResume: true,
  });
  await settle();
  expect((await h.ui({ action: "state" })).state).toBe("connected");
  expect(offers(ws)).toEqual([]);
  expect(await listed(h)).toEqual([]);
  const later = await nextWorker(h, [7]);
  expect(offers(later.socket)).toEqual([]);
});

test("a new worker releases the debugger sessions its predecessor left before its first attach, and clears a leftover ON badge", async () => {
  const h = await harness(false, true, { offerResume: true });
  const resumed = await onOfferOf(h, 7);
  // Tab 8 was attached for an offer the office had not answered yet.
  h.selected(8);
  void h.ui({
    action: "offer",
    generation: "generation-1",
  });
  await settle();
  h.socket.receive({
    kind: "command",
    assignment: String(offers(h.socket).at(-1)!.assignment),
    id: 9,
    generation: "generation-1",
    method: "attach",
    params: {},
  });
  await settle();
  expect(lastBadge(h, 7)).toBe("ON");
  const later = await nextWorker(h, [7, 8]);
  // The member offers tab 8 again, and Chrome lets this worker attach it.
  later.selected(8);
  const result = later.ui({
    action: "offer",
    generation: "generation-1",
  });
  await settle();
  const fresh = String(offers(later.socket).at(-1)!.assignment);
  later.socket.receive({
    kind: "command",
    assignment: fresh,
    id: 1,
    generation: "generation-1",
    method: "attach",
    params: {},
  });
  expect(await attachAnswer(later.socket, 1)).toBe("attached");
  later.socket.receive({
    kind: "offered",
    generation: "generation-1",
    assignment: fresh,
    scope: OFFERED,
    durationMinutes: 0,
    expiresAt: null,
    offerOrigin: ORIGIN,
  });
  await settle();
  expect((await result).error).toBeUndefined();
  expect(lastBadge(later, 8)).toBe("ON");
  // The offer on tab 7 was resumed, and the office no longer holds it.
  expect(offers(later.socket)[0]?.assignment).toBe(resumed);
  later.socket.receive({
    kind: "offered",
    generation: "generation-1",
    assignment: resumed,
    error: true,
  });
  await settle();
  expect(lastBadge(later, 7)).toBe(null);
});

// Task 825bb286: the hello reports this extension's package, and the popup
// learns when the office has a newer one.
test("the hello reports the extension's package; a newer office package offers an update", async () => {
  // Not the real manifest version, so a hard-coded one fails.
  const fresh = await harness(true, true, {
    extensionVersion: "0.4.3",
    officePackage: "0.4.10",
  });
  // An office takes the hello in the minimum protocol; maxVersion tells a
  // newer office the highest one this extension speaks.
  expect(fresh.socket.sent[0]).toMatchObject({
    kind: "hello",
    version: EXTENSION_MIN_PROTOCOL,
    maxVersion: BROWSER_EXTENSION_PROTOCOL,
    package: "0.4.3",
  });
  // Precondition: ready was accepted.
  expect((await fresh.ui({ action: "state" })).state).toBe("connected");
  expect((await fresh.ui({ action: "state" })).update).toEqual({
    latest: "0.4.10",
  });
  for (const officePackage of ["0.4.3", "0.4.2", undefined]) {
    const h = await harness(true, true, {
      extensionVersion: "0.4.3",
      officePackage,
    });
    const state = await h.ui({ action: "state" });
    expect(state.state).toBe("connected");
    expect(state.update).toBeUndefined();
  }
});

// What a v2026.9.22 office takes from the extension after the hello, from
// git show v2026.9.22:server/browser-extension-bridge.ts and
// browser-extension-service.ts. Any other frame closes the connection there,
// and an invalid one refuses it.
const OLDEST_OFFICE_KINDS = [
  "offer",
  "agents",
  "result",
  "event",
  "pong",
  "unpair",
];
const oldestOfficeTakesOffer = (offer: Fields) => {
  const scope = offer.scope as Fields;
  return (
    typeof offer.assignment === "string" &&
    /^[a-f0-9-]{36}$/.test(offer.assignment) &&
    ((scope?.kind === "all" && Object.keys(scope).length === 1) ||
      (scope?.kind === "agent" &&
        typeof scope.agentId === "string" &&
        Object.keys(scope).length === 2)) &&
    [0, 15, 60, 240].includes(offer.durationMinutes as number)
  );
};

test("the newest extension offers a tab to a v2026.9.22 office and runs an action in it", async () => {
  const h = await harness(false, true, { oldestOffice: true });
  expect((await h.ui({ action: "state" })).state).toBe("connected");
  const { result, assignment } = await h.startOffer();
  const offer = offers(h.socket).at(-1)!;
  expect(oldestOfficeTakesOffer(offer)).toBe(true);
  h.command(1, "attach");
  await settle();
  const attached = h.socket.sent.findLast(
    (m) => m.kind === "result" && m.id === 1,
  )!;
  expect(attached.error).toBeUndefined();
  expect((attached.result as Fields).targetInfo).toMatchObject({
    type: "page",
    url: "https://example.com/",
  });
  // The v2026.9.22 frames: no offerOrigin, and metadata assignments carry
  // no agent for an all-agents scope.
  h.socket.receive({
    kind: "offered",
    generation: "generation-1",
    assignment,
    scope: offer.scope,
    durationMinutes: offer.durationMinutes,
    expiresAt: null,
  });
  await settle();
  expect((await result).error).toBeUndefined();
  h.socket.receive({
    kind: "metadata",
    generation: "generation-1",
    member: { id: "m", name: "Member" },
    agents: [{ id: "a", name: "Agent" }],
    assignments: [
      {
        id: assignment,
        scope: offer.scope,
        durationMinutes: offer.durationMinutes,
        expiresAt: null,
      },
    ],
  });
  await settle();
  expect(await listed(h)).toEqual([{ id: assignment, phase: "on" }]);
  h.command(2, "cdp", {
    method: "Runtime.evaluate",
    params: { expression: "1" },
  });
  await settle();
  expect(h.calls).toContain("Runtime.evaluate");
  const answer = h.socket.sent.findLast(
    (m) => m.kind === "result" && m.id === 2,
  )!;
  expect(answer.error).toBeUndefined();
  // The old office's heartbeat.
  h.socket.receive({ kind: "ping", generation: "generation-1" });
  await settle();
  expect(h.socket.sent.at(-1)).toEqual({
    kind: "pong",
    generation: "generation-1",
  });
  // Every frame after the hello is one the old office takes, in its
  // generation.
  const after = h.socket.sent.slice(1);
  expect(
    after
      .map((m) => m.kind)
      .filter((k) => !OLDEST_OFFICE_KINDS.includes(k as string)),
  ).toEqual([]);
  expect(after.filter((m) => m.generation !== "generation-1")).toEqual([]);
  expect(h.socket.readyState).toBe(1);
});

// Task 328ef745: the hello tells the office whether Chrome updates this
// extension, so the office does not ask the member to update it by hand.
test("the hello says install store exactly when Chrome updates the extension, also when getSelf answers late", async () => {
  for (const [installType, slowSelf, store] of [
    ["normal", false, true],
    ["admin", false, true],
    ["normal", true, true],
    ["development", false, false],
    ["development", true, false],
    ["reject", false, false],
  ] as const) {
    const h = await harness(true, true, { installType, slowSelf });
    const hello = h.socket.sent[0];
    // Precondition: the first frame is the hello, and ready was accepted.
    expect(hello.kind).toBe("hello");
    const state = await h.ui({ action: "state" });
    expect(state.state).toBe("connected");
    expect([installType, slowSelf, hello.install]).toEqual([
      installType,
      slowSelf,
      store ? "store" : undefined,
    ]);
    expect([installType, slowSelf, state.store === true]).toEqual([
      installType,
      slowSelf,
      store,
    ]);
  }
});

const LISTING =
  "https://chromewebstore.google.com/detail/isomux-browser/abcdefghijklmnopabcdefghijklmnop";
test("the popup state takes the office's store URL only when it is a store listing; any other value is ignored, not refused", async () => {
  const valid = await harness(true, true, { ready: { storeUrl: LISTING } });
  const state = await valid.ui({ action: "state" });
  expect(state.state).toBe("connected");
  expect(state.storeUrl).toBe(LISTING);
  for (const storeUrl of [
    LISTING.replace("https:", "http:"),
    LISTING.replace(
      "chromewebstore.google.com",
      "chromewebstore.google.com.evil.example",
    ),
    "https://evil.example/detail/x",
    5,
    undefined,
  ]) {
    const h = await harness(true, true, { ready: { storeUrl } });
    const s = await h.ui({ action: "state" });
    expect(s.state).toBe("connected");
    expect(h.socket.readyState).toBe(1);
    // Without a valid one, only the built-in listing (none today).
    expect([storeUrl, s.storeUrl]).toEqual([
      storeUrl,
      CHROME_WEB_STORE_URL ?? undefined,
    ]);
  }
});

// Task 2f43d351: while the office has a newer package, the extension reports
// newer files on disk, so the member can reload it from the office.
const filesSent = (socket: { sent: Fields[] }) =>
  socket.sent.filter((m) => m.kind === "files");
const ping = async (
  socket: { receive(m: Fields): void },
  generation: string,
) => {
  socket.receive({ kind: "ping", generation });
  for (let i = 0; i < 10; i++) await settle();
};
test("the extension reports newer files on disk once per version and connection", async () => {
  const h = await harness(true, true, {
    extensionVersion: "0.6.0",
    officePackage: "0.7.0",
    reload: true,
    disk: "0.6.0",
  });
  await ping(h.socket, "generation-1");
  // Precondition: the disk was read; it has no newer files yet.
  expect(h.diskReads()).toBeGreaterThan(0);
  expect(filesSent(h.socket)).toEqual([]);
  h.setDisk("0.7.0");
  await ping(h.socket, "generation-1");
  await ping(h.socket, "generation-1");
  expect(filesSent(h.socket)).toEqual([
    { kind: "files", generation: "generation-1", package: "0.7.0" },
  ]);
  h.setDisk("0.7.1");
  await ping(h.socket, "generation-1");
  expect(filesSent(h.socket).map((m) => m.package)).toEqual(["0.7.0", "0.7.1"]);
  expect(h.reloads()).toBe(0);
  // A new connection reports them again, from ready.
  const next = await h.reconnect();
  next.onopen?.();
  next.receive({
    kind: "ready",
    version: 4,
    generation: "generation-2",
    debuggerRecovery: true,
    package: "0.7.0",
    reload: true,
  });
  for (let i = 0; i < 10; i++) await settle();
  expect(filesSent(next)).toEqual([
    { kind: "files", generation: "generation-2", package: "0.7.1" },
  ]);
});

test("the extension reports no files when the office does not want them or the disk has none newer", async () => {
  const cases: Array<{
    name: string;
    officePackage: string;
    reload: boolean;
    disk: string;
    reads: boolean;
  }> = [
    // An office without the reload flag would refuse the message.
    {
      name: "no reload flag",
      officePackage: "0.7.0",
      reload: false,
      disk: "0.7.0",
      reads: false,
    },
    // Up to date with the office: no read every ping.
    {
      name: "office not newer",
      officePackage: "0.6.0",
      reload: true,
      disk: "0.7.0",
      reads: false,
    },
    {
      name: "read fails",
      officePackage: "0.7.0",
      reload: true,
      disk: "fail",
      reads: true,
    },
    {
      name: "not JSON",
      officePackage: "0.7.0",
      reload: true,
      disk: "bad",
      reads: true,
    },
    // Five parts: Chrome refuses it, though it compares newer.
    {
      name: "invalid version",
      officePackage: "0.7.0",
      reload: true,
      disk: "1.0.0.0.0",
      reads: true,
    },
    {
      name: "older on disk",
      officePackage: "0.7.0",
      reload: true,
      disk: "0.5.9",
      reads: true,
    },
  ];
  for (const c of cases) {
    const h = await harness(true, true, {
      extensionVersion: "0.6.0",
      officePackage: c.officePackage,
      reload: c.reload,
      disk: c.disk,
    });
    await ping(h.socket, "generation-1");
    await ping(h.socket, "generation-1");
    expect({ name: c.name, read: h.diskReads() > 0 }).toEqual({
      name: c.name,
      read: c.reads,
    });
    expect({ name: c.name, files: filesSent(h.socket) }).toEqual({
      name: c.name,
      files: [],
    });
    // The connection stays.
    expect((await h.ui({ action: "state" })).state).toBe("connected");
    expect(h.sockets.length).toBe(1);
  }
});

test("a reload from the office reloads the extension only while newer files are on disk", async () => {
  const h = await harness(true, true, {
    extensionVersion: "0.6.0",
    officePackage: "0.7.0",
    reload: true,
    disk: "0.7.0",
  });
  await ping(h.socket, "generation-1");
  // Precondition: the newer files were reported.
  expect(filesSent(h.socket)).toHaveLength(1);
  const reload = async (generation: string) => {
    h.socket.receive({ kind: "reload", generation });
    for (let i = 0; i < 10; i++) await settle();
  };
  // The member put the running version back before the click arrived.
  h.setDisk("0.6.0");
  await reload("generation-1");
  expect(h.reloads()).toBe(0);
  h.setDisk("fail");
  await reload("generation-1");
  expect(h.reloads()).toBe(0);
  h.setDisk("0.7.0");
  await reload("generation-0");
  expect(h.reloads()).toBe(0);
  await reload("generation-1");
  expect(h.reloads()).toBe(1);
});

// A tab that shows a JavaScript dialog answers no command from a debugger
// session that attached after the dialog opened.
const settled = async () => {
  for (let i = 0; i < 10; i++) await settle();
};
for (const from of [
  "Page.enable",
  "Page.setInterceptFileChooserDialog",
  "Emulation.setFocusEmulationEnabled",
  "Target.getTargetInfo",
] as const) {
  test(`an offer whose tab stops answering at ${from} fails at the attach bound with its reason, and the connection stays`, async () => {
    const h = await harness();
    h.dialog(7, from);
    let replied = false;
    const reply = h.offer().finally(() => {
      replied = true;
    });
    await settled();
    // The enabling condition: the tab got the command and gave no answer.
    expect(h.calls).toContain(from);
    expect(replied).toBe(false);
    expect(h.socket.sent.some((m) => m.kind === "result" && m.id === 1)).toBe(
      false,
    );
    expect(h.fire(ATTACH_ANSWER_MS)).toBeGreaterThan(0);
    await settled();
    // One bound: the reason does not wait for a second timer.
    expect(replied).toBe(true);
    expect(h.pendingTimers(ATTACH_ANSWER_MS)).toBe(0);
    const failed = h.socket.sent.find((m) => m.kind === "result" && m.id === 1);
    expect(failed?.error).toBeDefined();
    // The office logs why the offer failed (task 694e958e).
    expect(failed?.reason).toBe("unanswered");
    expect(h.detachedTabs).toContain(7);
    expect(await reply).toMatchObject({
      error: expect.any(String),
      reason: "unanswered",
    });
    // The extension's connection, and so every other offered tab, stays.
    expect(h.sockets).toHaveLength(1);
    expect(h.socket.readyState).toBe(1);
    const state = await h.ui({ action: "state" });
    expect(state.state).toBe("connected");
    expect(state.assignments).toEqual([]);
  });
}

test("a tab that answers the attach late but inside the bound is offered", async () => {
  const h = await harness();
  h.dialog(7, "Page.enable");
  const reply = h.offer();
  await settled();
  // The enabling condition: the bound is armed on a command with no answer.
  expect(h.pendingTimers(ATTACH_ANSWER_MS)).toBeGreaterThan(0);
  h.closeDialog(7);
  await settled();
  expect((await reply).error).toBeUndefined();
  // A bound that outlives its answer ends nothing.
  h.fire(ATTACH_ANSWER_MS);
  await settled();
  expect(h.detachedTabs).toEqual([]);
  expect(await listed(h)).toEqual([{ id: h.assignment(), phase: "on" }]);
});

// The office logs the reason the extension sends (task 694e958e); the popup
// shows only the dialog reason.
for (const [message, sent] of [
  ["attach failed", "attach_failed"],
  [
    "Another debugger is already attached to the tab with id: 7.",
    "already_attached",
  ],
] as const)
  test(`an attach that fails with "${message}" gives no dialog reason and tells the office ${sent}`, async () => {
    const h = await harness();
    h.failAttach(message);
    const reply = await h.offer();
    expect(reply.error).toBeDefined();
    expect(reply.reason).toBeUndefined();
    const failed = h.socket.sent.find((m) => m.kind === "result" && m.id === 1);
    expect(failed?.error).toBeDefined();
    expect(failed?.reason).toBe(sent);
  });

test("a site-opened popup that gives no answer is dropped at the bound; a later popup attaches and Stop completes", async () => {
  const h = await harness();
  await h.offer();
  h.dialog(8, "Page.enable");
  h.navigation(7, 8);
  await settled();
  // The enabling condition: the popup got Page.enable and gave no answer.
  expect(h.calls.filter((call) => call === "Page.enable")).toHaveLength(2);
  expect(h.fire(ATTACH_ANSWER_MS)).toBeGreaterThan(0);
  await settled();
  expect(h.detachedTabs).toEqual([8]);
  expect(h.socket.sent.some((m) => m.method === "popup")).toBe(false);
  h.navigation(7, 9);
  await settled();
  const popups = h.socket.sent.filter((m) => m.method === "popup");
  expect(popups).toHaveLength(1);
  expect(fields(fields(popups[0].params).targetInfo).targetId).toBe("target-9");
  h.command(2, "detach");
  await settled();
  expect(h.detachedTabs).toContain(7);
  expect(h.socket.sent).toContainEqual({
    kind: "event",
    generation: "generation-1",
    assignment: h.assignment(),
    method: "detached",
    params: { cause: "office" },
  });
});

// Task 694e958e: the office's socket closes on a frame over its payload limit,
// which ends every offered tab at once. The extension sends no frame over
// EXTENSION_MAX_BYTES.
const largest = (h: Harness) => Math.max(...h.frames);
const detachCauses = (h: Harness) =>
  h.socket.sent
    .filter((m) => m.kind === "event" && m.method === "detached")
    .map((m) => [m.assignment, fields(m.params).cause]);

test("an answer over the size cap fails only its command, with its size; the tab and the connection stay, and the next answer goes out whole", async () => {
  const h = await harness();
  await h.offer();
  // Two UTF-8 bytes per character: under the cap in characters, over it in
  // bytes.
  const value = "é".repeat(EXTENSION_MAX_BYTES / 2 + 1024);
  h.answerEvaluation({ result: { type: "string", value } });
  h.command(2, "cdp", { method: "Runtime.evaluate", params: {} });
  await settled();
  // The enabling condition: Chrome gave the answer.
  expect(h.calls.filter((call) => call === "Runtime.evaluate")).toHaveLength(1);
  const failed = h.socket.sent.find((m) => m.kind === "result" && m.id === 2)!;
  // Scalars only: a failure must not print the 8 MiB value.
  expect("result" in failed).toBe(false);
  expect(failed.error).toBeDefined();
  expect(Number.isSafeInteger(failed.tooLarge)).toBe(true);
  expect(failed.tooLarge).toBeGreaterThan(EXTENSION_MAX_BYTES);
  expect(largest(h)).toBeLessThanOrEqual(EXTENSION_MAX_BYTES);
  expect(h.sockets).toHaveLength(1);
  expect(h.socket.readyState).toBe(1);
  expect(await listed(h)).toEqual([{ id: h.assignment(), phase: "on" }]);
  expect(detachCauses(h)).toEqual([]);

  h.answerEvaluation({ result: { type: "string", value: "small" } });
  h.command(3, "cdp", { method: "Runtime.evaluate", params: {} });
  await settled();
  const next = h.socket.sent.find((m) => m.kind === "result" && m.id === 3)!;
  expect(next).not.toHaveProperty("tooLarge");
  expect(next.result).toEqual({ result: { type: "string", value: "small" } });
});

test("an event over the size cap goes out without its request body and with its URL whole; the grant stays", async () => {
  const h = await harness();
  await h.offer();
  const url = "https://example.com/upload?q=1";
  h.cdpEvent(7, "Network.requestWillBeSent", {
    requestId: "r1",
    type: "Document",
    request: {
      url,
      method: "POST",
      hasPostData: true,
      postData: "x".repeat(EXTENSION_MAX_BYTES + 10),
    },
  });
  await settled();
  const sent = h.socket.sent.filter(
    (m) => m.method === "Network.requestWillBeSent",
  );
  expect(sent).toHaveLength(1);
  const request = fields(fields(sent[0].params).request);
  // Scalars only: a failure must not print the 8 MiB body.
  expect("postData" in request).toBe(false);
  expect([request.url, request.method, request.hasPostData]).toEqual([
    url,
    "POST",
    true,
  ]);
  expect(fields(sent[0].params).requestId).toBe("r1");
  expect(sent[0].assignment).toBe(h.assignment());
  expect(largest(h)).toBeLessThanOrEqual(EXTENSION_MAX_BYTES);
  expect(await listed(h)).toEqual([{ id: h.assignment(), phase: "on" }]);
  expect(detachCauses(h)).toEqual([]);
});

// Task 42b421d9: almost all the bytes of a heavy page are events of requests
// the office does not read, and the answers to commands wait behind them.
// Each case is one page's events in order, as [method, params, session], and
// the indexes of those the office gets.
const REQUEST = "Network.requestWillBeSent";
const RESPONSE = "Network.responseReceived";
const FINISHED = "Network.loadingFinished";
const FAILED = "Network.loadingFailed";
const pageRequest = { requestId: "page", type: "Document" };
const dataRequest = { requestId: "data", type: "Fetch" };
for (const [name, events, kept] of [
  [
    "a document's request, response and end go on; those of a fetch do not",
    [
      [REQUEST, pageRequest],
      [REQUEST, dataRequest],
      [RESPONSE, dataRequest],
      [RESPONSE, pageRequest],
      [FINISHED, { requestId: "data" }],
      [FINISHED, { requestId: "page" }],
    ],
    [0, 3, 5],
  ],
  [
    "a document that fails goes on; a fetch that fails does not",
    [
      [REQUEST, pageRequest],
      [REQUEST, dataRequest],
      [FAILED, dataRequest],
      [FAILED, pageRequest],
    ],
    [0, 3],
  ],
  [
    // A frame in its own process: its parent's session starts the load.
    "a document that starts in one session and ends in another goes on",
    [
      [REQUEST, pageRequest],
      [RESPONSE, pageRequest, "frame"],
      [FINISHED, { requestId: "page" }, "frame"],
    ],
    [0, 1, 2],
  ],
  [
    "events that hold cookies, bodies or socket data stay in the browser, also for a document",
    [
      [REQUEST, pageRequest],
      ["Network.requestWillBeSentExtraInfo", { requestId: "page" }],
      ["Network.responseReceivedExtraInfo", { requestId: "page" }],
      ["Network.dataReceived", { requestId: "page" }],
      ["Network.webSocketFrameReceived", { requestId: "socket" }],
      ["Log.entryAdded", { entry: { text: "x" } }],
      ["Runtime.consoleAPICalled", { type: "log", args: [] }],
      ["Page.frameNavigated", { frame: { id: "f" } }],
      ["Runtime.executionContextCreated", { context: { id: 1 } }],
    ],
    [0, 7, 8],
  ],
  [
    // How the office learns the address of another office.
    "a response with the office marker goes on, whatever asked for it",
    [
      [
        RESPONSE,
        { ...dataRequest, response: { headers: { "X-Isomux-Office": "1" } } },
      ],
      [RESPONSE, { ...dataRequest, response: { headers: { Server: "x" } } }],
    ],
    [0],
  ],
] as [string, [string, Fields, string?][], number[]][])
  test(`page events: ${name}`, async () => {
    const h = await harness();
    await h.offer();
    h.cdpEvent(7, "Target.attachedToTarget", {
      sessionId: "frame",
      targetInfo: { type: "iframe", targetId: "frame-target" },
    });
    const from = h.socket.sent.length;
    events.forEach(([method, params, session], i) =>
      h.cdpEvent(7, method, { ...params, mark: i }, session),
    );
    await settled();
    const got = h.socket.sent.slice(from).filter((m) => m.kind === "event");
    expect(got.map((m) => fields(m.params).mark)).toEqual(kept);
    expect(got.map((m) => m.sessionId)).toEqual(kept.map((i) => events[i][2]));
  });

test("a document's events say that no extra info follows and carry no call stack, and Chrome's own object stays as it was", async () => {
  const h = await harness();
  await h.offer();
  // On a heavy page the stack is most of the event.
  const initiator = {
    type: "script",
    url: "https://a.test/app.js",
    stack: { callFrames: [{ functionName: "go" }] },
  };
  const redirect = {
    ...pageRequest,
    initiator,
    redirectHasExtraInfo: true,
    redirectResponse: { status: 302 },
  };
  const response = { ...pageRequest, hasExtraInfo: true };
  h.cdpEvent(7, REQUEST, redirect);
  h.cdpEvent(7, RESPONSE, response);
  await settled();
  const sent = (method: string) =>
    fields(h.socket.sent.find((m) => m.method === method)!.params);
  expect(sent(REQUEST)).toEqual({
    ...redirect,
    initiator: { type: "script" },
    redirectHasExtraInfo: false,
  });
  expect(sent(RESPONSE)).toEqual({ ...response, hasExtraInfo: false });
  // Another office's connection reads the same object.
  expect(redirect.redirectHasExtraInfo).toBe(true);
  expect(redirect.initiator.stack.callFrames).toHaveLength(1);
  expect(response.hasExtraInfo).toBe(true);
});

// Chrome keeps each logged object until its handle is released, and the
// office, which gets no console event, cannot release it.
test("the objects a page logs are released in the session that logged them", async () => {
  const h = await harness();
  await h.offer();
  h.cdpEvent(7, "Target.attachedToTarget", {
    sessionId: "frame",
    targetInfo: { type: "iframe", targetId: "frame-target" },
  });
  h.cdpEvent(7, "Runtime.consoleAPICalled", {
    type: "log",
    args: [
      { type: "string", value: "text" },
      { type: "object", objectId: "one" },
      { type: "object", objectId: "two" },
    ],
  });
  h.cdpEvent(
    7,
    "Log.entryAdded",
    { entry: { text: "x", args: [{ type: "object", objectId: "three" }] } },
    "frame",
  );
  await settled();
  expect(
    h.commands
      .filter((c) => c.method === "Runtime.releaseObject")
      .map((c) => [c.tabId, c.sessionId, fields(c.params).objectId]),
  ).toEqual([
    [7, undefined, "one"],
    [7, undefined, "two"],
    [7, "frame", "three"],
  ]);
});

test("an event still over the size cap after the cut ends only its own tab's grant, with cause too_large; the other tab and the connection stay", async () => {
  const h = await harness();
  expect(await h.offer()).not.toHaveProperty("error");
  const first = h.assignment();
  h.selected(8);
  expect(await h.offer()).not.toHaveProperty("error");
  const second = h.assignment();
  // Each string is at the cut length, so the cut keeps every one.
  const piece = "y".repeat(64 * 1024);
  const count = Math.ceil(EXTENSION_MAX_BYTES / piece.length) + 4;
  h.cdpEvent(7, "Runtime.bindingCalled", {
    name: "fixture",
    payload: Array.from({ length: count }, () => piece),
  });
  await settled();
  expect(largest(h)).toBeLessThanOrEqual(EXTENSION_MAX_BYTES);
  expect(
    h.socket.sent.filter((m) => m.method === "Runtime.bindingCalled").length,
  ).toBe(0);
  expect(detachCauses(h)).toEqual([[first, "too_large"]]);
  expect(h.detachedTabs).toContain(7);
  expect(h.detachedTabs).not.toContain(8);
  expect(await listed(h)).toEqual([{ id: second, phase: "on" }]);
  expect(h.sockets).toHaveLength(1);
  expect(h.socket.readyState).toBe(1);
});

// Each way the extension ends an offer names itself in its "detached" event,
// so the office log tells them apart.
for (const cause of [
  "off",
  "office",
  "metadata",
  "debugger_detached",
  "recovery_failed",
  "offer_refused",
] as const) {
  test(`an offer the extension ends at ${cause} sends that cause`, async () => {
    const h = await harness(cause !== "offer_refused");
    if (cause === "offer_refused") {
      // No office answer yet: the popup's reply waits for it.
      const reply = h.offer();
      await settled();
      // The enabling condition: the extension attached and answered.
      const attached = h.socket.sent.find(
        (m) => m.kind === "result" && m.id === 1,
      );
      expect(attached).toBeDefined();
      expect(attached!.error).toBeUndefined();
      h.socket.receive({
        kind: "offered",
        generation: "generation-1",
        assignment: h.assignment(),
        error: true,
      });
      expect(await reply).toHaveProperty("error");
    } else {
      await h.offer();
      expect(await listed(h)).toEqual([{ id: h.assignment(), phase: "on" }]);
      if (cause === "off")
        await h.ui({
          action: "stop",
          generation: "generation-1",
          assignment: h.assignment(),
        });
      else if (cause === "office") h.command(2, "detach");
      else if (cause === "metadata")
        h.socket.receive({
          kind: "metadata",
          generation: "generation-1",
          member: { id: "m", name: "Member" },
          agents: [{ id: "a", name: "Agent" }],
          assignments: [],
        });
      else if (cause === "debugger_detached")
        h.debuggerDetached("canceled_by_user");
      else {
        h.delayCreate();
        const prior = new Set(h.timers.keys());
        h.debuggerDetached("target_closed");
        await settle();
        const timers = [...h.timers].filter(([id]) => !prior.has(id));
        expect(timers).toHaveLength(1);
        timers[0][1]();
      }
    }
    await settled();
    expect(detachCauses(h)).toEqual([[h.assignment(), cause]]);
  });
}

// Agent tabs (task 73a9fb57): with the member's setting on, the office's open
// command makes a tab for an agent in one Agents window. Task 9361ce1b: when
// its grant ends, the tab stays open as the member's plain tab. Only the
// popup's Close tab, the agent's own close (an office detach with close) and
// a failed open close it.
const OPENED = { kind: "opened", agentId: "a", via: "all" };
// The member's access setting (task 7355640c), as the extension stores it.
const MINE_OFF = { agents: "mine", members: [], openTabs: false };
const MINE_ON = { agents: "mine", members: [], openTabs: true };
const MEMBERS_ON = { agents: "members", members: ["bob"], openTabs: true };
const OFFICE_ON = { agents: "office", members: [], openTabs: true };
const SHARED = { kind: "shared" };
type AgentTabsSetting = "all" | "office" | null;
const ON_ALL = () => new Map<string, unknown>([[ACCESS, MINE_ON]]);
const ON_OFFICE = () => new Map<string, unknown>([[ACCESS, OFFICE_ON]]);
// An office that takes the access setting.
async function agentTabs(local = ON_ALL(), extra: object = {}) {
  return harness(false, true, {
    offerResume: true,
    officeScope: true,
    agentTabs: true,
    access: true,
    local,
    ...extra,
  });
}
// An office from before the access setting: it takes agent tabs only.
async function olderOffice(local = ON_ALL()) {
  return harness(false, true, {
    offerResume: true,
    officeScope: true,
    agentTabs: true,
    local,
  });
}
const result = (ws: { sent: Fields[] }, id: number) =>
  ws.sent.findLast((m) => m.kind === "result" && m.id === id);
const agentTabsSent = (ws: { sent: Fields[] }) =>
  ws.sent.filter((m) => m.kind === "agentTabs").map((m) => m.scope);
const accessSent = (ws: { sent: Fields[] }) =>
  ws.sent.filter((m) => m.kind === "access").map((m) => m.access);
// The tab of each listed grant, by grant id.
const tabOf = async (h: Harness, id: string) =>
  ((await h.ui({ action: "state" })).assignments as Fields[]).find(
    (a) => a.id === id,
  )?.tabId as number | undefined;
// The last autoDiscardable the extension set on a tab: an open sets false, so
// Chrome does not discard the agent's tab; a kept tab gets true back.
const discardable = (h: Harness, tabId: number) =>
  h.tabUpdates
    .filter((u) => u.tabId === tabId && "autoDiscardable" in u.options)
    .at(-1)?.options.autoDiscardable;
// The tab is still open, and the extension did not close it.
const stillOpen = (h: Harness, tabId: number) =>
  h.madeTabs.has(tabId) && !h.removedTabs.includes(tabId);
// The office's open for agent "a" (or params), answered with offered.
async function opened(
  h: Harness,
  id: number,
  params?: Fields,
  ws = h.socket,
  generation = "generation-1",
) {
  const assignment = crypto.randomUUID();
  h.open(id, assignment, params);
  await settle();
  await settle();
  expect(result(ws, id)?.error).toBeUndefined();
  ws.receive({
    kind: "offered",
    generation,
    assignment,
    scope: params?.scope ?? OPENED,
    durationMinutes: 0,
    expiresAt: null,
  });
  await settle();
  const tabId = await tabOf(h, assignment);
  expect(tabId).toBeNumber();
  return { assignment, tabId: tabId! };
}

test("the access setting is kept, sent to an office that takes it, and does not reconnect; an office that takes neither access nor agent tabs gets nothing", async () => {
  const old = await harness(false, true, {
    offerResume: true,
    officeScope: true,
  });
  expect((await old.ui({ action: "state" })).sharedAccess).toBeFalsy();
  // The member can still choose; it is kept, and nothing goes out.
  expect(
    (await old.ui({ action: "access", access: MEMBERS_ON })).error,
  ).toBeUndefined();
  await settle();
  expect(old.local.get(ACCESS)).toEqual(MEMBERS_ON);
  expect([...accessSent(old.socket), ...agentTabsSent(old.socket)]).toEqual([]);

  const h = await agentTabs(new Map());
  await settle();
  const first = await h.ui({ action: "state" });
  expect([first.sharedAccess, first.access]).toEqual([true, MINE_OFF]);
  expect(accessSent(h.socket)).toEqual([MINE_OFF]);
  // The office lists the members to pick.
  h.socket.receive({
    kind: "metadata",
    generation: "generation-1",
    member: { id: "m", name: "Member" },
    agents: [],
    members: [{ id: "bob", name: "Bob" }],
    assignments: [],
  });
  await settle();
  expect((await h.ui({ action: "state" })).members).toEqual([
    { id: "bob", name: "Bob" },
  ]);
  const sockets = h.sockets.length;
  await h.ui({ action: "access", access: MEMBERS_ON });
  await settle();
  expect(h.local.get(ACCESS)).toEqual(MEMBERS_ON);
  expect((await h.ui({ action: "state" })).access).toEqual(MEMBERS_ON);
  // An invalid setting changes nothing.
  expect(
    (
      await h.ui({
        action: "access",
        access: { agents: "everyone", members: [], openTabs: true },
      })
    ).error,
  ).toBeDefined();
  expect(h.local.get(ACCESS)).toEqual(MEMBERS_ON);
  expect(accessSent(h.socket)).toEqual([MINE_OFF, MEMBERS_ON]);
  // An office that takes access gets no agent tabs message.
  expect(agentTabsSent(h.socket)).toEqual([]);
  expect(h.sockets).toHaveLength(sockets);
  expect(h.socket.readyState).toBe(1);

  // A new worker with the stored setting sends it after ready.
  const kept = await agentTabs(new Map([[ACCESS, MEMBERS_ON]]));
  await settle();
  expect(accessSent(kept.socket)).toEqual([MEMBERS_ON]);
});

test("a stored agent tabs setting from an earlier version becomes the access setting, and an invalid stored setting is My agents with tabs off", async () => {
  const rows: Array<[string, Map<string, unknown>, Fields]> = [
    [
      "Only my agents",
      new Map([["agentTabs", { scope: "all" }]]),
      { agents: "mine", members: [], openTabs: true },
    ],
    [
      "All agents",
      new Map([["agentTabs", { scope: "office" }]]),
      { agents: "office", members: [], openTabs: true },
    ],
    [
      "invalid access",
      new Map([[ACCESS, { agents: "everyone", members: [], openTabs: true }]]),
      MINE_OFF,
    ],
  ];
  for (const [name, local, access] of rows) {
    // An agent tabs setting is from 0.8.x, which stored one connection.
    const legacy = local.has("agentTabs");
    const h = await agentTabs(local, { legacy });
    await settle();
    expect({ name, sent: accessSent(h.socket) }).toEqual({
      name,
      sent: [access],
    });
    expect({ name, state: (await h.ui({ action: "state" })).access }).toEqual({
      name,
      state: access,
    });
    expect({ name, old: h.local.has("agentTabs") }).toEqual({
      name,
      old: false,
    });
    // The setting moved to its office's key (task 811ed3de).
    if (legacy)
      expect({ name, stored: h.local.get(ACCESS) }).toEqual({
        name,
        stored: access,
      });
  }
});

test("the popup's offer is shared on an office that takes access, else the narrower old scope; it never expires, and the stored setting stays", async () => {
  // [name, ready, stored access, offer scope, agent tabs message]
  const rows: Array<
    [string, Fields, Fields, Fields, AgentTabsSetting | undefined]
  > = [
    [
      "access",
      { access: true, agentTabs: true },
      MEMBERS_ON,
      SHARED,
      undefined,
    ],
    [
      "access, office",
      { access: true, agentTabs: true },
      OFFICE_ON,
      SHARED,
      undefined,
    ],
    ["older, mine", { agentTabs: true }, MINE_ON, { kind: "all" }, "all"],
    ["older, members", { agentTabs: true }, MEMBERS_ON, { kind: "all" }, "all"],
    [
      "older, office",
      { agentTabs: true },
      OFFICE_ON,
      { kind: "office" },
      "office",
    ],
    [
      "older, office, tabs off",
      { agentTabs: true },
      { ...OFFICE_ON, openTabs: false },
      { kind: "office" },
      null,
    ],
    // An office that takes neither All agents offers nor agent tabs.
    ["oldest, office", {}, OFFICE_ON, { kind: "all" }, undefined],
  ];
  for (const [name, ready, access, scope, legacy] of rows) {
    const h = await harness(true, true, {
      offerResume: true,
      officeScope: name !== "oldest, office",
      ...ready,
      local: new Map([[ACCESS, access]]),
    });
    await settle();
    expect({ name, legacy: agentTabsSent(h.socket) }).toEqual({
      name,
      legacy: legacy === undefined ? [] : [legacy],
    });
    expect({ name, error: (await h.offer()).error }).toEqual({
      name,
      error: undefined,
    });
    const offer = h.socket.sent.findLast((m) => m.kind === "offer");
    expect({
      name,
      scope: offer?.scope,
      minutes: offer?.durationMinutes,
    }).toEqual({ name, scope, minutes: 0 });
    expect({ name, stored: h.local.get(ACCESS) }).toEqual({
      name,
      stored: access,
    });
    h.socket.close();
  }
  // A change on an older office goes out as the old setting.
  const h = await olderOffice(ON_ALL());
  await settle();
  await h.ui({ action: "access", access: OFFICE_ON });
  await h.ui({ action: "access", access: { ...OFFICE_ON, openTabs: false } });
  await settle();
  expect(agentTabsSent(h.socket)).toEqual(["all", "office", null]);
  expect(accessSent(h.socket)).toEqual([]);
});

test("open makes an about:blank tab in one unfocused Agents window, kept from discard, and answers its target; the next open uses the same window", async () => {
  const h = await agentTabs();
  const first = await opened(h, 5);
  expect(h.createdWindows).toHaveLength(1);
  expect(h.createdWindows[0].focused).toBe(false);
  expect(h.calls).toContain("attach");
  expect(fields(result(h.socket, 5)!.result).targetInfo).toMatchObject({
    type: "page",
    url: "about:blank",
  });
  const second = await opened(h, 6);
  expect(h.createdWindows).toHaveLength(1);
  const [window] = [...h.windows.keys()];
  // The Agents window holds the agents' tabs and nothing else.
  expect(
    [...h.madeTabs.values()].map((t) => [t.id, t.windowId]).sort(),
  ).toEqual(
    [
      [first.tabId, window],
      [second.tabId, window],
    ].sort(),
  );
  for (const { tabId } of [first, second])
    expect(
      h.tabUpdates.some(
        (u) => u.tabId === tabId && u.options.autoDiscardable === false,
      ),
    ).toBe(true);
  // The popup lists each one as the agent's tab.
  const rows = (await h.ui({ action: "state" })).assignments as Fields[];
  expect(
    rows.map((r) => [r.id, r.phase, (r.scope as Fields).kind]).sort(),
  ).toEqual(
    [
      [first.assignment, "on", "opened"],
      [second.assignment, "on", "opened"],
    ].sort(),
  );
});

test("an open for another member's agent shows that agent and its manager in the popup", async () => {
  const h = await agentTabs(ON_OFFICE());
  const { assignment } = await opened(h, 5, {
    agentId: "visitor",
    agentName: "Visitor",
    managerName: "Bob",
    scope: { kind: "opened", agentId: "visitor", via: "office" },
  });
  const row = ((await h.ui({ action: "state" })).assignments as Fields[]).find(
    (a) => a.id === assignment,
  );
  expect(row).toMatchObject({
    agent: { name: "Visitor" },
    manager: { name: "Bob" },
  });
});

test("open is refused with agent_tabs_off, and makes no tab, when the setting is off or does not reach the agent", async () => {
  const cases: Array<[string, () => Promise<Harness>, Fields]> = [
    ["off", () => agentTabs(new Map()), OPENED],
    [
      "older office, Only my agents, via All agents",
      () => olderOffice(ON_ALL()),
      { ...OPENED, via: "office" },
    ],
  ];
  for (const [name, start, scope] of cases) {
    const h = await start();
    h.open(5, crypto.randomUUID(), { agentId: "a", agentName: "Agent", scope });
    await settle();
    await settle();
    expect({ name, answer: result(h.socket, 5) }).toMatchObject({
      name,
      answer: { error: expect.anything(), reason: "agent_tabs_off" },
    });
    expect({
      name,
      windows: h.createdWindows.length,
      tabs: h.madeTabs.size,
    }).toEqual({ name, windows: 0, tabs: 0 });
    expect({ name, attached: h.calls.includes("attach") }).toEqual({
      name,
      attached: false,
    });
  }
  // The enabling case: the same open with the setting on succeeds.
  const h = await agentTabs();
  await opened(h, 5);
});

test("two opens at once with no Agents window make one window", async () => {
  const h = await agentTabs();
  const finish = h.delayWindow();
  const a = crypto.randomUUID();
  const b = crypto.randomUUID();
  h.open(5, a);
  await settle();
  h.open(6, b);
  await settle();
  finish();
  for (let i = 0; i < 5; i++) await settle();
  expect(result(h.socket, 5)?.error).toBeUndefined();
  expect(result(h.socket, 6)?.error).toBeUndefined();
  expect(h.createdWindows).toHaveLength(1);
  expect(new Set([...h.madeTabs.values()].map((t) => t.windowId)).size).toBe(1);
  expect(h.madeTabs.size).toBe(2);
});

test("after the member closes the Agents window, the next open makes a new one", async () => {
  const h = await agentTabs();
  const first = await opened(h, 5);
  const [window] = [...h.windows.keys()];
  h.closeWindow(window);
  h.debuggerDetached("target_closed", first.tabId);
  for (let i = 0; i < 5; i++) await settle();
  const second = await opened(h, 6);
  expect(h.createdWindows).toHaveLength(2);
  expect(h.madeTabs.get(second.tabId)?.windowId).not.toBe(window);
});

// The member's window that a new Agents window takes its size from.
const MEMBER_WINDOW = {
  id: 3,
  focused: true,
  state: "normal",
  left: 30,
  top: 40,
  width: 1500,
  height: 900,
};
const boundsOf = (options: Record<string, unknown>) =>
  Object.fromEntries(
    (["left", "top", "width", "height"] as const)
      .filter((key) => key in options)
      .map((key) => [key, options[key]]),
  );
const windowUpdates = (h: Harness) =>
  h.windowCalls.filter((c) => c.call === "update").map((c) => c.arg);

test("a new Agents window takes the bounds of the member's last focused normal window, also a maximized one, and opens unfocused as a normal window; an open into it reads no window", async () => {
  const cases: Array<[string, typeof MEMBER_WINDOW]> = [
    ["normal", MEMBER_WINDOW],
    [
      "maximized",
      {
        ...MEMBER_WINDOW,
        state: "maximized",
        left: -8,
        top: -8,
        width: 1936,
        height: 1056,
      },
    ],
  ];
  for (const [name, window] of cases) {
    const h = await agentTabs();
    h.lastFocused(window);
    await opened(h, 5);
    expect({
      name,
      asked: h.windowCalls
        .filter((c) => c.call === "getLastFocused")
        .map((c) => c.arg),
    }).toEqual({
      name,
      asked: [expect.objectContaining({ windowTypes: ["normal"] })],
    });
    expect({ name, created: h.createdWindows.length }).toEqual({
      name,
      created: 1,
    });
    const made = h.createdWindows[0];
    expect({
      name,
      bounds: boundsOf(made),
      focused: made.focused,
      state: made.state ?? "normal",
    }).toEqual({
      name,
      bounds: {
        left: window.left,
        top: window.top,
        width: window.width,
        height: window.height,
      },
      focused: false,
      state: "normal",
    });
    // The next open uses that window and reads, sizes and focuses none.
    const before = h.windowCalls.length;
    await opened(h, 6);
    expect({ name, calls: h.windowCalls.slice(before) }).toEqual({
      name,
      calls: [],
    });
    h.socket.close();
  }
});

test("without a usable last focused window, a new Agents window gets a usable default size and no position", async () => {
  const cases: Array<[string, Record<string, unknown> | null]> = [
    ["none", null],
    // Windows reports a minimized window at -32000 with the size of its
    // taskbar button.
    [
      "minimized",
      {
        ...MEMBER_WINDOW,
        focused: false,
        state: "minimized",
        left: -32000,
        top: -32000,
        width: 160,
        height: 28,
      },
    ],
    ["fullscreen", { ...MEMBER_WINDOW, state: "fullscreen" }],
    ["no size", { id: 3, focused: true, state: "normal", left: 30, top: 40 }],
  ];
  for (const [name, window] of cases) {
    const h = await agentTabs();
    h.lastFocused(window);
    await opened(h, 5);
    expect({ name, created: h.createdWindows.length }).toEqual({
      name,
      created: 1,
    });
    const made = h.createdWindows[0];
    const { width, height } = made as { width?: number; height?: number };
    expect({
      name,
      position: [made.left, made.top],
      usable:
        Number.isInteger(width) &&
        width! >= 800 &&
        Number.isInteger(height) &&
        height! >= 600,
      focused: made.focused,
      state: made.state ?? "normal",
    }).toEqual({
      name,
      position: [undefined, undefined],
      usable: true,
      focused: false,
      state: "normal",
    });
    h.socket.close();
  }
});

test("the member's window is focused again after a new Agents window is made when it had focus; an unfocused one or none is left alone, and a refused focus does not fail the open", async () => {
  const focused = await agentTabs();
  focused.lastFocused(MEMBER_WINDOW);
  await opened(focused, 5);
  expect(
    focused.windowCalls.map((c) => (c.call === "update" ? c : c.call)),
  ).toEqual([
    "getLastFocused",
    "create",
    "made",
    { call: "update", arg: { id: MEMBER_WINDOW.id, focused: true } },
  ]);
  focused.socket.close();
  // Chrome was not the focused app, or had no normal window.
  for (const [name, window] of [
    ["unfocused", { ...MEMBER_WINDOW, focused: false }],
    ["none", null],
  ] as const) {
    const h = await agentTabs();
    h.lastFocused(window);
    await opened(h, 5);
    expect({ name, created: h.createdWindows.length }).toEqual({
      name,
      created: 1,
    });
    expect({ name, updates: windowUpdates(h) }).toEqual({ name, updates: [] });
    h.socket.close();
  }
  const refused = await agentTabs();
  refused.lastFocused(MEMBER_WINDOW);
  refused.refuseUpdate();
  const { tabId } = await opened(refused, 5);
  expect(windowUpdates(refused)).toHaveLength(1);
  expect(stillOpen(refused, tabId)).toBe(true);
  expect(refused.calls).toContain("attach");
});

// Each create as "placed" (a position), "sized" (a size alone) or "plain".
const createKinds = (h: Harness) =>
  h.createdWindows.map((options) =>
    "left" in options || "top" in options
      ? "placed"
      : "width" in options || "height" in options
        ? "sized"
        : "plain",
  );

test("when Chrome refuses the bounds, the Agents window is made again with the size alone, then without bounds, and the open answers; the member's window is focused again and the next open uses that window", async () => {
  // Chrome refuses a position mostly off screen (a monitor that is gone), and
  // can also refuse a size larger than the screen. A plain create on Windows
  // can give a strip, so the size alone comes first. The default size has no
  // position, so it is not tried twice.
  for (const [name, window, refuse, kinds] of [
    ["position refused", MEMBER_WINDOW, "placed", ["placed", "sized"]],
    ["size refused", MEMBER_WINDOW, "all", ["placed", "sized", "plain"]],
    ["default size refused", null, "all", ["sized", "plain"]],
  ] as const) {
    const h = await agentTabs();
    h.lastFocused(window);
    h.refuseBounds(refuse);
    const first = await opened(h, 5);
    expect({
      name,
      kinds: createKinds(h),
      focused: h.createdWindows.map((options) => options.focused),
    }).toEqual({ name, kinds: [...kinds], focused: kinds.map(() => false) });
    // The size alone after a refused position is the member's size.
    if (window)
      expect({ name, sized: boundsOf(h.createdWindows[1]) }).toEqual({
        name,
        sized: { width: window.width, height: window.height },
      });
    expect({ name, updates: windowUpdates(h) }).toEqual({
      name,
      updates: window ? [{ id: window.id, focused: true }] : [],
    });
    const second = await opened(h, 6);
    expect({ name, created: h.createdWindows.length }).toEqual({
      name,
      created: kinds.length,
    });
    expect({
      name,
      same: h.madeTabs.get(second.tabId)?.windowId,
    }).toEqual({ name, same: h.madeTabs.get(first.tabId)?.windowId });
    h.socket.close();
  }
});

test("Open their own tabs off ends the agents' access to their tabs and leaves the tabs open as plain tabs; the member's offered tab stays offered", async () => {
  const h = await agentTabs(ON_OFFICE());
  const own = await onOffer(h);
  const mine = await opened(h, 5);
  const visitor = await opened(h, 6, {
    agentId: "visitor",
    agentName: "Visitor",
    scope: { kind: "opened", agentId: "visitor", via: "office" },
  });
  // The enabling state: the open kept both tabs from discard.
  expect([mine, visitor].map((t) => discardable(h, t.tabId))).toEqual([
    false,
    false,
  ]);
  await h.ui({ action: "access", access: { ...OFFICE_ON, openTabs: false } });
  for (let i = 0; i < 3; i++) await settle();
  expect(detachCauses(h).sort()).toEqual(
    [
      [mine.assignment, "off"],
      [visitor.assignment, "off"],
    ].sort(),
  );
  expect(h.removedTabs).toEqual([]);
  expect([mine, visitor].map((t) => stillOpen(h, t.tabId))).toEqual([
    true,
    true,
  ]);
  expect([mine, visitor].map((t) => discardable(h, t.tabId))).toEqual([
    true,
    true,
  ]);
  expect(await listed(h)).toEqual([{ id: own, phase: "on" }]);
});

test("Open their own tabs off while the office is away forgets the opened tab's resume and leaves the tab open", async () => {
  const h = await agentTabs();
  const { assignment, tabId } = await opened(h, 5);
  h.socket.close();
  await settle();
  // The enabling state: the tab waits to resume, still kept from discard.
  expect(await listed(h)).toEqual([{ id: assignment, phase: "offering" }]);
  expect(discardable(h, tabId)).toBe(false);
  await h.ui({ action: "access", access: MINE_OFF });
  for (let i = 0; i < 3; i++) await settle();
  expect(await listed(h)).toEqual([]);
  expect(stillOpen(h, tabId)).toBe(true);
  expect(discardable(h, tabId)).toBe(true);
});

test("on an older office, narrowing to My agents ends only the tabs opened via All agents, and leaves them open", async () => {
  const h = await olderOffice(ON_OFFICE());
  const mine = await opened(h, 5);
  const visitor = await opened(h, 6, {
    agentId: "visitor",
    agentName: "Visitor",
    scope: { kind: "opened", agentId: "visitor", via: "office" },
  });
  await h.ui({ action: "access", access: MINE_ON });
  for (let i = 0; i < 3; i++) await settle();
  expect(detachCauses(h)).toEqual([[visitor.assignment, "off"]]);
  expect(h.removedTabs).toEqual([]);
  expect(stillOpen(h, visitor.tabId)).toBe(true);
  expect(await listed(h)).toEqual([{ id: mine.assignment, phase: "on" }]);
});

test("Off while an open waits for its attach leaves no tab", async () => {
  const h = await agentTabs();
  const release = h.delayPopup("attach");
  h.open(5, crypto.randomUUID());
  for (let i = 0; i < 3; i++) await settle();
  // The enabling state: the tab exists and its attach waits.
  expect(h.madeTabs.size).toBe(1);
  await h.ui({ action: "access", access: MINE_OFF });
  await settle();
  release();
  for (let i = 0; i < 5; i++) await settle();
  expect(result(h.socket, 5)?.error).toBeDefined();
  expect(h.madeTabs.size).toBe(0);
  expect(await listed(h)).toEqual([]);
});

test("the office's detach ends an opened tab's access and leaves the tab open when it says close:false; with close, or from an older office with no params, it closes the tab; the member's offer is never closed", async () => {
  const h = await agentTabs();
  const kept = await opened(h, 5);
  h.command(20, "detach", { close: false });
  for (let i = 0; i < 3; i++) await settle();
  expect(detachCauses(h)).toEqual([[kept.assignment, "office"]]);
  expect(await listed(h)).toEqual([]);
  expect(h.removedTabs).toEqual([]);
  expect(stillOpen(h, kept.tabId)).toBe(true);
  expect(discardable(h, kept.tabId)).toBe(true);

  // The agent's own close.
  const closed = await opened(h, 6);
  h.command(21, "detach", { close: true });
  for (let i = 0; i < 3; i++) await settle();
  expect(h.removedTabs).toEqual([closed.tabId]);

  // An office from before close: every detach closes, as it did.
  const older = await opened(h, 7);
  h.command(22, "detach");
  for (let i = 0; i < 3; i++) await settle();
  expect(h.removedTabs).toEqual([closed.tabId, older.tabId]);

  // The member's own offer: the office's detach ends control only.
  await onOffer(h);
  h.command(23, "detach", { close: true });
  for (let i = 0; i < 3; i++) await settle();
  expect(h.removedTabs).not.toContain(7);
});

test("a tab whose open has not finished closes when the office ends it, also with close:false", async () => {
  const h = await agentTabs();
  const release = h.delayPopup("attach");
  h.open(7, crypto.randomUUID());
  for (let i = 0; i < 3; i++) await settle();
  // The enabling state: the tab exists and its attach waits.
  expect(h.madeTabs.size).toBe(1);
  h.command(21, "detach", { close: false });
  await settle();
  release();
  for (let i = 0; i < 5; i++) await settle();
  expect(h.madeTabs.size).toBe(0);
  expect(await listed(h)).toEqual([]);

  // The attach answered, but the office has not accepted the open yet: its
  // detach, or its refusal, closes the tab.
  for (const end of ["detach", "refusal"] as const) {
    const g = await agentTabs();
    const id = crypto.randomUUID();
    g.open(8, id);
    for (let i = 0; i < 3; i++) await settle();
    // The enabling state: the open answered, and the tab waits for offered.
    expect({ end, answered: !!result(g.socket, 8) }).toEqual({
      end,
      answered: true,
    });
    expect({ end, rows: await listed(g) }).toEqual({
      end,
      rows: [{ id, phase: "offering" }],
    });
    if (end === "detach") g.command(20, "detach", { close: false });
    else
      g.socket.receive({
        kind: "offered",
        generation: "generation-1",
        assignment: id,
        error: true,
      });
    for (let i = 0; i < 5; i++) await settle();
    expect({ end, tabs: g.madeTabs.size }).toEqual({ end, tabs: 0 });
  }
});

test("the popup's Off ends the agent's access and leaves its opened tab open; Close tab closes the tab and the pages its sites opened", async () => {
  const h = await agentTabs();
  const off = await opened(h, 5);
  const stopped = await h.ui({
    action: "stop",
    generation: "generation-1",
    assignment: off.assignment,
  });
  for (let i = 0; i < 3; i++) await settle();
  expect(stopped.error).toBeUndefined();
  expect(detachCauses(h)).toEqual([[off.assignment, "off"]]);
  expect(await listed(h)).toEqual([]);
  expect(h.removedTabs).toEqual([]);
  expect(stillOpen(h, off.tabId)).toBe(true);
  expect(discardable(h, off.tabId)).toBe(true);

  const closed = await opened(h, 6);
  // A page that the tab's site opened, which the agent controls with it.
  h.navigation(closed.tabId, 300);
  for (let i = 0; i < 3; i++) await settle();
  const answer = await h.ui({
    action: "close",
    generation: "generation-1",
    assignment: closed.assignment,
  });
  for (let i = 0; i < 3; i++) await settle();
  expect(answer.error).toBeUndefined();
  expect(detachCauses(h).map(([id]) => id)).toContain(closed.assignment);
  // The enabling state: the popup page was the agent's, so its debugger
  // session ended with the tab.
  expect(h.detachedTabs).toContain(300);
  expect([...h.removedTabs].sort()).toEqual([closed.tabId, 300].sort());
  expect(await listed(h)).toEqual([]);
});

test("a close that comes while an Off still detaches the tab closes it: the popup's Close tab, or the agent's own close", async () => {
  const h = await agentTabs();
  for (const via of ["popup", "agent"] as const) {
    const tab = await opened(h, via === "popup" ? 5 : 6);
    const held = h.delayDetach(tab.tabId);
    const stopped = h.ui({
      action: "stop",
      generation: "generation-1",
      assignment: tab.assignment,
    });
    for (let i = 0; i < 3; i++) await settle();
    // The enabling state: the Off waits on the detach, and the popup still
    // lists the tab.
    expect({ via, reached: held.reached() }).toEqual({ via, reached: true });
    expect({ via, rows: await listed(h) }).toEqual({
      via,
      rows: [{ id: tab.assignment, phase: "revoking" }],
    });
    const closing =
      via === "popup"
        ? h.ui({
            action: "close",
            generation: "generation-1",
            assignment: tab.assignment,
          })
        : h.command(30, "detach", { close: true });
    await settle();
    held.finish();
    await stopped;
    await closing;
    for (let i = 0; i < 3; i++) await settle();
    expect({ via, closed: h.removedTabs.includes(tab.tabId) }).toEqual({
      via,
      closed: true,
    });
  }
});

test("a connection loss keeps an opened tab, and it resumes after the access setting, with no deadline and no origin", async () => {
  const h = await agentTabs();
  const { assignment, tabId } = await opened(h, 5);
  const ws = await restart(h, 2, true, { agentTabs: true, access: true });
  expect(h.removedTabs).toEqual([]);
  // It waits to resume: still kept from discard.
  expect(discardable(h, tabId)).toBe(false);
  const order = ws.sent.map((m) => m.kind);
  expect(order.indexOf("access")).toBeGreaterThanOrEqual(0);
  expect(order.indexOf("access")).toBeLessThan(order.indexOf("offer"));
  expect(offers(ws)).toEqual([
    {
      kind: "offer",
      generation: "generation-2",
      assignment,
      scope: OPENED,
      durationMinutes: 0,
      expiresAt: null,
    },
  ]);
  // The office refuses it: the tab stays open as the member's.
  ws.receive({
    kind: "offered",
    generation: "generation-2",
    assignment,
    error: true,
  });
  for (let i = 0; i < 3; i++) await settle();
  expect(await listed(h)).toEqual([]);
  expect(h.removedTabs).toEqual([]);
  expect(stillOpen(h, tabId)).toBe(true);
  expect(discardable(h, tabId)).toBe(true);
});

test("Off in the popup while the office is away forgets the opened tab's resume and leaves the tab open", async () => {
  const h = await agentTabs();
  const { assignment, tabId } = await opened(h, 5);
  h.socket.close();
  await settle();
  expect(await listed(h)).toEqual([{ id: assignment, phase: "offering" }]);
  await h.ui({ action: "stop", assignment });
  for (let i = 0; i < 3; i++) await settle();
  expect(await listed(h)).toEqual([]);
  expect(h.removedTabs).toEqual([]);
  expect(stillOpen(h, tabId)).toBe(true);
  expect(discardable(h, tabId)).toBe(true);
});

test("an office without agent tabs gets no opened tab to resume, and the tab stays open", async () => {
  const h = await agentTabs();
  const { tabId } = await opened(h, 5);
  const ws = await restart(h, 2, true);
  for (let i = 0; i < 3; i++) await settle();
  expect(offers(ws)).toEqual([]);
  expect([...agentTabsSent(ws), ...accessSent(ws)]).toEqual([]);
  expect(h.removedTabs).toEqual([]);
  expect(stillOpen(h, tabId)).toBe(true);
  expect(discardable(h, tabId)).toBe(true);
});

for (const end of ["Disconnect", "Disconnect while away", "a refusal"] as const)
  test(`${end} ends an opened tab's access and leaves the tab open`, async () => {
    const h = await agentTabs();
    const { tabId } = await opened(h, 5);
    if (end === "Disconnect while away") {
      h.socket.close();
      await settle();
    }
    if (end === "a refusal") h.socket.receive({ kind: "refused" });
    else await h.ui({ action: "disconnect" });
    for (let i = 0; i < 3; i++) await settle();
    expect(await listed(h)).toEqual([]);
    expect(h.removedTabs).toEqual([]);
    expect(stillOpen(h, tabId)).toBe(true);
    expect(discardable(h, tabId)).toBe(true);
  });

test("no extension update, Chrome update or Chrome start closes a tab; the opened tab list an earlier version kept is dropped", async () => {
  for (const reason of ["update", "chrome_update", "startup"] as const) {
    const local = ON_ALL();
    local.set("openedTabs", [{ tabId: 41, targetId: "kept-41" }]);
    const h = await agentTabs(local);
    // Tab 41 still shows the page target an earlier version kept.
    h.targets([
      { id: "kept-41", tabId: 41, type: "page" },
      { id: "owned", tabId: 7, type: "page" },
    ]);
    if (reason === "startup") h.startup();
    else h.installed(reason);
    for (let i = 0; i < 3; i++) await settle();
    expect({ reason, removed: h.removedTabs }).toEqual({ reason, removed: [] });
    expect({ reason, kept: h.local.has("openedTabs") }).toEqual({
      reason,
      kept: false,
    });
    // The setting itself stays.
    expect({ reason, setting: h.local.get(ACCESS) }).toEqual({
      reason,
      setting: MINE_ON,
    });
  }
});

test("unpair, a terminal refusal and a new pairing turn agent tabs off", async () => {
  const unpaired = await agentTabs();
  const pending = unpaired.ui({ action: "unpair", generation: "generation-1" });
  await settle();
  unpaired.socket.receive({ kind: "unpaired", generation: "generation-1" });
  await pending;
  expect(unpaired.local.has(ACCESS)).toBe(false);

  const refused = await agentTabs();
  refused.socket.receive({ kind: "refused" });
  await settle();
  expect(refused.local.has(ACCESS)).toBe(false);

  const paired = await agentTabs();
  await paired.ui({
    action: "pair",
    office: "http://127.0.0.1",
    code: "a".repeat(43),
  });
  await settle();
  const socket = paired.sockets.at(-1)!;
  socket.onopen?.();
  socket.receive({ kind: "paired", version: 4, credential: "issued" });
  await settle();
  expect(paired.local.has(ACCESS)).toBe(false);

  // The enabling case: a reconnect keeps it.
  const kept = await agentTabs();
  await kept.reconnect();
  expect(kept.local.get(ACCESS)).toEqual(MINE_ON);
});

// Task ded3ae49: a tab an agent opens starts muted, and the agent's mute
// command mutes or unmutes every page of its grant. A page a site opens is
// muted while its grant is. A member's offered tab gets its sound back when
// the grant ends, unless the member muted it.
const muted = (h: Harness, tabId: number) => h.mutedInfo(tabId).muted;
const popupSent = (h: Harness, assignment: string, tabId: number) =>
  h.sockets
    .at(-1)!
    .sent.some(
      (m) =>
        m.kind === "event" &&
        m.method === "popup" &&
        m.assignment === assignment &&
        fields(fields(m.params).targetInfo).targetId === `target-${tabId}`,
    );
const mutes = (h: Harness) =>
  h.tabUpdates
    .filter((u) => "muted" in u.options)
    .map((u) => [u.tabId, u.options.muted]);

test("an opened tab is muted before its debugger attaches", async () => {
  const h = await agentTabs();
  const release = h.delayPopup("attach");
  h.open(5, crypto.randomUUID());
  for (let i = 0; i < 3; i++) await settle();
  // The enabling state: the tab exists and its attach waits.
  expect(h.calls).toContain("attach");
  expect(h.madeTabs.size).toBe(1);
  const [tabId] = [...h.madeTabs.keys()];
  expect(muted(h, tabId)).toBe(true);
  release();
  for (let i = 0; i < 3; i++) await settle();
  expect(result(h.socket, 5)?.error).toBeUndefined();
  expect(muted(h, tabId)).toBe(true);
});

for (const end of ["the office's detach", "Off"] as const)
  test(`an opened tab kept after ${end} stays muted, with the pages its sites opened`, async () => {
    const h = await agentTabs();
    const { assignment, tabId } = await opened(h, 5);
    h.navigation(tabId, 300);
    for (let i = 0; i < 3; i++) await settle();
    expect(popupSent(h, assignment, 300)).toBe(true);
    if (end === "Off")
      await h.ui({ action: "stop", generation: "generation-1", assignment });
    else h.command(20, "detach", { close: false });
    for (let i = 0; i < 3; i++) await settle();
    // The enabling state: the grant ended and the tab was kept.
    expect(await listed(h)).toEqual([]);
    expect(stillOpen(h, tabId)).toBe(true);
    expect([muted(h, tabId), muted(h, 300)]).toEqual([true, true]);
  });

test("a page a site opens is muted while its grant is: always for an opened tab, for an offered tab only after the agent's mute", async () => {
  const h = await agentTabs();
  const own = await opened(h, 5);
  h.navigation(own.tabId, 300);
  for (let i = 0; i < 3; i++) await settle();
  expect(popupSent(h, own.assignment, 300)).toBe(true);
  expect(muted(h, 300)).toBe(true);

  const offered = await onOffer(h);
  h.navigation(7, 301);
  for (let i = 0; i < 3; i++) await settle();
  expect(popupSent(h, offered, 301)).toBe(true);
  // The member's tab and its pages are not muted at the offer.
  expect([muted(h, 7), muted(h, 301)]).toEqual([false, false]);
  h.command(20, "mute", { muted: true });
  for (let i = 0; i < 3; i++) await settle();
  expect(result(h.socket, 20)?.result).toEqual({ muted: true });
  h.navigation(301, 302);
  for (let i = 0; i < 3; i++) await settle();
  expect(popupSent(h, offered, 302)).toBe(true);
  expect(muted(h, 302)).toBe(true);
});

test("the agent's mute sets its tab and the pages its sites opened, answers the grant's state, and refuses a value that is not a boolean", async () => {
  const h = await agentTabs();
  const { assignment, tabId } = await opened(h, 5);
  h.navigation(tabId, 300);
  for (let i = 0; i < 3; i++) await settle();
  expect(popupSent(h, assignment, 300)).toBe(true);
  h.command(20, "mute", { muted: false });
  for (let i = 0; i < 3; i++) await settle();
  expect(result(h.socket, 20)?.result).toEqual({ muted: false });
  expect([muted(h, tabId), muted(h, 300)]).toEqual([false, false]);
  // A page opened while the grant is not muted is not muted either.
  h.navigation(300, 301);
  for (let i = 0; i < 3; i++) await settle();
  expect(popupSent(h, assignment, 301)).toBe(true);
  expect(muted(h, 301)).toBe(false);
  h.command(21, "mute", { muted: true });
  for (let i = 0; i < 3; i++) await settle();
  expect(result(h.socket, 21)?.result).toEqual({ muted: true });
  expect([tabId, 300, 301].map((id) => muted(h, id))).toEqual([
    true,
    true,
    true,
  ]);
  const before = h.tabUpdates.length;
  for (const value of [undefined, "false", 0]) {
    h.command(22, "mute", value === undefined ? {} : { muted: value });
    for (let i = 0; i < 3; i++) await settle();
    expect({ value, error: !!result(h.socket, 22)?.error }).toEqual({
      value,
      error: true,
    });
  }
  expect(h.tabUpdates.length).toBe(before);
});

for (const end of ["Off", "the office's detach", "Disconnect"] as const)
  test(`${end} gives an offered tab its sound back after the agent's mute, unless the member muted it`, async () => {
    // [case, the member's mute before the offer, the agent mutes, the
    // member's mute after the agent's, muted at the end: root, popup]
    const rows: Array<
      [string, boolean | undefined, boolean, boolean | undefined, boolean[]]
    > = [
      ["the agent's mute", undefined, true, undefined, [false, false]],
      ["muted before the offer", true, true, undefined, [true, true]],
      ["muted by the member after", undefined, true, true, [true, true]],
      ["no agent mute", true, false, undefined, [true, false]],
    ];
    for (const [name, before, agentMute, after, expected] of rows) {
      const h = await agentTabs();
      if (before !== undefined) h.memberMute(7, before);
      const assignment = await onOffer(h);
      h.navigation(7, 301);
      for (let i = 0; i < 3; i++) await settle();
      expect({ name, popup: popupSent(h, assignment, 301) }).toEqual({
        name,
        popup: true,
      });
      if (agentMute) {
        h.command(20, "mute", { muted: true });
        for (let i = 0; i < 3; i++) await settle();
        // The enabling state: the agent's mute reached both pages.
        expect({ name, muted: [muted(h, 7), muted(h, 301)] }).toEqual({
          name,
          muted: [true, true],
        });
      }
      if (after !== undefined) h.memberMute(7, after);
      if (end === "Off")
        await h.ui({ action: "stop", generation: "generation-1", assignment });
      else if (end === "Disconnect") await h.ui({ action: "disconnect" });
      else h.command(21, "detach", { close: false });
      for (let i = 0; i < 3; i++) await settle();
      expect({ name, listed: await listed(h) }).toEqual({ name, listed: [] });
      expect({ name, muted: [muted(h, 7), muted(h, 301)] }).toEqual({
        name,
        muted: expected,
      });
      if (!agentMute)
        expect({ name, mutes: mutes(h) }).toEqual({ name, mutes: [] });
    }
  });

test("an offered tab the agent muted stays muted while its offer waits to resume after a connection loss", async () => {
  const h = await agentTabs();
  const assignment = await onOffer(h);
  h.command(20, "mute", { muted: true });
  for (let i = 0; i < 3; i++) await settle();
  expect(muted(h, 7)).toBe(true);
  const ws = await restart(h, 2, true, { agentTabs: true, access: true });
  // The enabling state: the offer goes out again to resume.
  expect(offers(ws).map((m) => m.assignment)).toEqual([assignment]);
  expect(muted(h, 7)).toBe(true);
});

// The office takes a resumed offer: its attach, then offered.
async function resumed(
  ws: { receive(message: Fields): void; sent: Fields[] },
  id: number,
  assignment: string,
  scope: Fields,
  generation = "generation-2",
) {
  ws.receive({
    kind: "command",
    assignment,
    id,
    generation,
    method: "attach",
    params: {},
  });
  await settle();
  expect(result(ws, id)?.error).toBeUndefined();
  ws.receive({
    kind: "offered",
    generation,
    assignment,
    scope,
    durationMinutes: 0,
    expiresAt: null,
    ...(scope.kind === "opened" ? {} : { offerOrigin: ORIGIN }),
  });
  await settle();
}

test("a grant resumed after an office restart keeps its mute: a page an opened tab's site opens is muted, and an offered tab the agent muted gets its sound back at Off", async () => {
  const h = await agentTabs();
  const own = await opened(h, 5);
  const offered = await onOffer(h);
  h.command(20, "mute", { muted: true });
  for (let i = 0; i < 3; i++) await settle();
  expect(muted(h, 7)).toBe(true);
  const ws = await restart(h, 2, true, { agentTabs: true, access: true });
  await resumed(ws, 1, own.assignment, OPENED);
  await resumed(ws, 2, offered, SHARED);
  // The enabling state: both grants are on again.
  expect((await listed(h)).map((r) => r.phase)).toEqual(["on", "on"]);
  h.navigation(own.tabId, 300);
  for (let i = 0; i < 3; i++) await settle();
  expect(popupSent(h, own.assignment, 300)).toBe(true);
  expect(muted(h, 300)).toBe(true);
  await h.ui({
    action: "stop",
    generation: "generation-2",
    assignment: offered,
  });
  for (let i = 0; i < 3; i++) await settle();
  expect(await listed(h)).toEqual([{ id: own.assignment, phase: "on" }]);
  expect(muted(h, 7)).toBe(false);
});

for (const end of ["Off", "Disconnect"] as const)
  test(`${end} while the office is away gives an offered tab the agent muted its sound back`, async () => {
    const h = await agentTabs();
    const assignment = await onOffer(h);
    h.command(20, "mute", { muted: true });
    for (let i = 0; i < 3; i++) await settle();
    h.socket.close();
    await settle();
    // The enabling state: the offer waits to resume, still muted.
    expect(await listed(h)).toEqual([{ id: assignment, phase: "offering" }]);
    expect(muted(h, 7)).toBe(true);
    if (end === "Off") await h.ui({ action: "stop", assignment });
    else await h.ui({ action: "disconnect" });
    for (let i = 0; i < 3; i++) await settle();
    expect(await listed(h)).toEqual([]);
    expect(muted(h, 7)).toBe(false);
  });

test("an offered tab the agent muted gets its sound back at Off also after a worker restart during the outage", async () => {
  const h = await agentTabs();
  const assignment = await onOffer(h);
  h.command(20, "mute", { muted: true });
  for (let i = 0; i < 3; i++) await settle();
  h.socket.close();
  await settle();
  const later = await harness(false, true, {
    offerResume: true,
    officeScope: true,
    agentTabs: true,
    access: true,
    local: h.local,
    session: h.session,
    mutes: h.mutes,
  });
  await settle();
  // The enabling state: the next worker offers the tab again, still muted.
  expect(offers(later.socket).map((m) => m.assignment)).toEqual([assignment]);
  expect(muted(later, 7)).toBe(true);
  await resumed(later.socket, 1, assignment, SHARED, "generation-1");
  expect(await listed(later)).toEqual([{ id: assignment, phase: "on" }]);
  await later.ui({ action: "stop", generation: "generation-1", assignment });
  for (let i = 0; i < 3; i++) await settle();
  expect(muted(later, 7)).toBe(false);
});

test("an offered tab the agent muted gets its sound back at Off after Chrome stopped the worker without a close", async () => {
  const h = await agentTabs();
  const assignment = await onOffer(h);
  h.command(20, "mute", { muted: true });
  for (let i = 0; i < 3; i++) await settle();
  expect(muted(h, 7)).toBe(true);
  // Chrome stops the idle worker: no socket close, and the debugger session
  // on tab 7 stays until the next worker releases it.
  const later = await harness(false, true, {
    offerResume: true,
    officeScope: true,
    agentTabs: true,
    access: true,
    local: h.local,
    session: h.session,
    mutes: h.mutes,
    leftover: [7],
  });
  await settle();
  // The enabling state: the next worker offers the tab again, still muted.
  expect(offers(later.socket).map((m) => m.assignment)).toEqual([assignment]);
  expect(muted(later, 7)).toBe(true);
  await resumed(later.socket, 1, assignment, SHARED, "generation-1");
  expect(await listed(later)).toEqual([{ id: assignment, phase: "on" }]);
  await later.ui({ action: "stop", generation: "generation-1", assignment });
  for (let i = 0; i < 3; i++) await settle();
  expect(muted(later, 7)).toBe(false);
});

// Share page with agent (task 68da3968): the popup hands the page to the
// background, which sends it on an office whose ready offers share and
// answers the popup with the office's answer.
const SHARE = {
  action: "share",
  agentId: "a",
  url: "https://example.com/post",
  title: "A post",
  selection: "Read this",
};
const SHARE_AGENTS = [
  { id: "a", name: "Agent", room: "Room" },
  { id: "b", name: "Other", room: "Room" },
];
async function shareHarness() {
  const h = await harness(true, true, { access: true, ready: { share: true } });
  h.socket.receive({
    kind: "metadata",
    generation: "generation-1",
    member: { id: "m", name: "Member" },
    agents: [],
    shareAgents: SHARE_AGENTS,
    assignments: [],
  });
  await settle();
  // Sends a share from the popup; returns its frame and the popup's answer.
  const share = async () => {
    let answered: Record<string, unknown> | undefined;
    const reply = h.ui(SHARE).then((value) => (answered = value));
    await settle();
    const frame = h.socket.sent.findLast((m) => m.kind === "share");
    return { frame, reply, answered: () => answered };
  };
  return { ...h, share };
}

test("the background sends a share on an office that takes it and answers the popup with the office's answer", async () => {
  const h = await shareHarness();
  const state = await h.ui({ action: "state" });
  expect(state.share).toBe(true);
  expect(state.shareAgents).toEqual(SHARE_AGENTS);

  const sent = await h.share();
  expect(sent.frame).toMatchObject({
    kind: "share",
    generation: "generation-1",
    agentId: "a",
    url: SHARE.url,
    title: SHARE.title,
    selection: SHARE.selection,
  });
  expect(typeof sent.frame!.id).toBe("string");
  // An answer to another share, or from another generation, settles nothing.
  h.socket.receive({
    kind: "shareResult",
    generation: "generation-1",
    id: "x",
  });
  h.socket.receive({
    kind: "shareResult",
    generation: "generation-0",
    id: sent.frame!.id,
  });
  await settle();
  expect(sent.answered()).toBeUndefined();
  h.socket.receive({
    kind: "shareResult",
    generation: "generation-1",
    id: sent.frame!.id,
  });
  expect((await sent.reply).shareResult).toBe("sent");

  const refused = await h.share();
  expect(refused.frame!.id).not.toBe(sent.frame!.id);
  h.socket.receive({
    kind: "shareResult",
    generation: "generation-1",
    id: refused.frame!.id,
    error: "awaits_member_answer",
  });
  expect((await refused.reply).shareResult).toBe("awaits_member_answer");
});

test("a share the office does not answer settles at the deadline, and at once when the socket closes", async () => {
  const h = await shareHarness();
  const late = await h.share();
  expect(late.frame).toBeDefined();
  // The enabling condition: the share waits on its own 10 s deadline.
  expect(h.pendingTimers(10_000)).toBe(1);
  await settle();
  expect(late.answered()).toBeUndefined();
  h.fire(10_000);
  expect((await late.reply).shareResult).toBe("unanswered");
  // A late answer changes nothing and throws nothing.
  h.socket.receive({
    kind: "shareResult",
    generation: "generation-1",
    id: late.frame!.id,
  });
  await settle();

  const cut = await h.share();
  expect(cut.frame).toBeDefined();
  h.socket.close();
  await settle();
  expect(cut.answered()?.shareResult).toBe("unanswered");
});

test("an office without share gets no share frame, and the popup hears that the share was not sent", async () => {
  const h = await harness(true, true, { access: true });
  const state = await h.ui({ action: "state" });
  expect(state.share).toBeFalsy();
  const answer = await h.ui(SHARE);
  expect(typeof answer.shareResult).toBe("string");
  expect(answer.shareResult).not.toBe("sent");
  expect(answer.shareResult).not.toBe("unanswered");
  expect(h.socket.sent.filter((m) => m.kind === "share")).toEqual([]);
  // The enabling condition: the socket is up and took the access setting.
  expect(h.socket.sent.some((m) => m.kind === "access")).toBe(true);
});

test("a selection over the frame cap goes out cut, long enough for the office to mark the cut", async () => {
  const h = await shareHarness();
  // Select-all on a long page: over EXTENSION_MAX_BYTES as UTF-8.
  const huge = "\u{1F600}".repeat(EXTENSION_MAX_BYTES / 4 + 1);
  let answered: Record<string, unknown> | undefined;
  void h.ui({ ...SHARE, selection: huge }).then((value) => (answered = value));
  await settle();
  const frame = h.socket.sent.findLast((m) => m.kind === "share")!;
  expect(frame).toBeDefined();
  expect(Math.max(...h.frames)).toBeLessThanOrEqual(EXTENSION_MAX_BYTES);
  const sent = String(frame.selection);
  // Whole characters from the start, and more than the office keeps (4000).
  expect(huge.startsWith(sent)).toBe(true);
  // No half of a surrogate pair at the end.
  expect(sent.length % 2).toBe(0);
  expect([...sent].length).toBeGreaterThan(4000);
  expect([...sent].length).toBeLessThan(10_000);
  h.socket.receive({
    kind: "shareResult",
    generation: "generation-1",
    id: frame.id,
  });
  await settle();
  expect(answered?.shareResult).toBe("sent");
});

// Task 811ed3de: the extension holds a pairing per office at once. Each
// office has its own socket, storage keys, access setting and offers; a tab
// belongs to at most one office.
const TWO = "https://two.example";
const TWO_CONNECTION = `connection:${TWO}`;
const TWO_ACCESS = `access:${TWO}`;
const TWO_URL = "wss://two.example/browser-extension/ws";
// The fixture office and the second office, both paired.
const bothPaired = (more: Array<[string, unknown]> = []) =>
  new Map<string, unknown>([
    [CONNECTION, { url: "ws://127.0.0.1/extension", credential: "fixture" }],
    [TWO_CONNECTION, { url: TWO_URL, credential: "two-credential" }],
    ...more,
  ]);
const twoSockets = (h: Harness) =>
  h.sockets.filter((s) => s.url.startsWith("wss://two.example/"));
// The second office's newest socket, opened, ready and with its metadata.
async function readyTwo(h: Harness, ready: Fields = {}, generation = "two-1") {
  for (let i = 0; i < 100 && !twoSockets(h).length; i++) await settle();
  const ws = twoSockets(h).at(-1);
  if (!ws) throw new Error("The second office opened no socket");
  ws.onopen?.();
  ws.receive({
    kind: "ready",
    version: 4,
    generation,
    debuggerRecovery: true,
    ...ready,
  });
  ws.receive({
    kind: "metadata",
    generation,
    member: { id: "m2", name: "Member Two" },
    agents: [{ id: "c", name: "Agent Two" }],
    assignments: [],
  });
  await settle();
  return ws;
}
// The member offers tab tabId to the second office, which takes it.
async function onOfferTwo(
  h: Harness,
  ws: Harness["socket"],
  tabId: number,
  generation = "two-1",
) {
  h.selected(tabId);
  const result = h.ui({ action: "offer", office: TWO, generation, tabId });
  await settle();
  const offer = offers(ws).at(-1);
  if (!offer) throw new Error("The second office got no offer");
  const assignment = String(offer.assignment);
  ws.receive({
    kind: "command",
    assignment,
    id: 1,
    generation,
    method: "attach",
    params: {},
  });
  for (let i = 0; i < 3; i++) await settle();
  ws.receive({
    kind: "offered",
    generation,
    assignment,
    scope: offer.scope,
    durationMinutes: 0,
    expiresAt: null,
    offerOrigin: ORIGIN,
  });
  await settle();
  expect((await result).error).toBeUndefined();
  return assignment;
}
const byOffice = (list: unknown) =>
  [...(list as Fields[])].sort((a, b) =>
    String(a.office).localeCompare(String(b.office)),
  );

test("an earlier version's one connection and access setting move to the office's own keys at the worker start, and the office connects with them", async () => {
  const h = await harness(false, true, {
    access: true,
    agentTabs: true,
    legacy: true,
    local: new Map([["access", MEMBERS_ON]]),
  });
  await settle();
  expect({
    connection: h.local.get(CONNECTION),
    access: h.local.get(ACCESS),
    legacyConnection: h.local.has("connection"),
    legacyAccess: h.local.has("access"),
  }).toEqual({
    connection: { url: "ws://127.0.0.1/extension", credential: "fixture" },
    access: MEMBERS_ON,
    legacyConnection: false,
    legacyAccess: false,
  });
  expect(h.socket.sent[0]).toMatchObject({
    kind: "hello",
    credential: "fixture",
  });
  expect(accessSent(h.socket)).toEqual([MEMBERS_ON]);
  // The move's removal of the old key closes nothing and opens nothing.
  expect(h.sockets).toHaveLength(1);
  expect(h.socket.readyState).toBe(1);
  expect((await h.ui({ action: "state" })).offices).toEqual([
    { office: OFFICE, state: "connected" },
  ]);
});

test("two paired offices connect at once, each with its own credential; the popup lists both with their state and answers for the office it names", async () => {
  const h = await harness(false, true, { local: bothPaired() });
  const two = await readyTwo(h);
  expect(h.socket.sent[0]).toMatchObject({
    kind: "hello",
    credential: "fixture",
  });
  expect(two.sent[0]).toMatchObject({
    kind: "hello",
    credential: "two-credential",
  });
  expect(byOffice((await h.ui({ action: "state" })).offices)).toEqual([
    { office: OFFICE, state: "connected" },
    { office: TWO, state: "connected" },
  ]);
  const answer = async (office: string) => {
    const s = await h.ui({ action: "state", office });
    return {
      office: s.office,
      generation: s.generation,
      member: s.member,
      agents: s.agents,
    };
  };
  expect(await answer(TWO)).toEqual({
    office: TWO,
    generation: "two-1",
    member: { id: "m2", name: "Member Two" },
    agents: [{ id: "c", name: "Agent Two" }],
  });
  expect(await answer(OFFICE)).toEqual({
    office: OFFICE,
    generation: "generation-1",
    member: { id: "m", name: "Member" },
    agents: [
      { id: "a", name: "Agent" },
      { id: "b", name: "Other" },
    ],
  });
  // One office goes away; the other stays connected.
  two.close();
  await settle();
  expect(byOffice((await h.ui({ action: "state" })).offices)).toEqual([
    { office: OFFICE, state: "connected" },
    { office: TWO, state: "offline" },
  ]);
});

test("Disconnect, Reconnect and a refusal of one office act on its socket and record only", async () => {
  const h = await harness(false, true, { local: bothPaired() });
  const two = await readyTwo(h);
  const before = h.sockets.length;
  await h.ui({ action: "disconnect", office: TWO });
  await settle();
  expect(two.readyState).toBe(3);
  expect(h.local.get(TWO_CONNECTION)).toMatchObject({ disabled: true });
  expect(h.config()?.disabled).toBeFalsy();
  expect(h.socket.readyState).toBe(1);
  expect(h.sockets).toHaveLength(before);
  expect((await h.ui({ action: "state", office: OFFICE })).state).toBe(
    "connected",
  );
  await h.ui({ action: "reconnect", office: TWO });
  await settle();
  expect(h.sockets).toHaveLength(before + 1);
  expect(twoSockets(h)).toHaveLength(2);
  const again = await readyTwo(h, {}, "two-2");
  again.receive({ kind: "refused" });
  await settle();
  expect(h.local.get(TWO_CONNECTION)).toMatchObject({ blocked: true });
  expect(h.config()?.blocked).toBeFalsy();
  expect(h.socket.readyState).toBe(1);
  expect(h.sockets).toHaveLength(before + 1);
});

test("a tab one office holds, while offered, on or as its popup, cannot be offered to another office", async () => {
  const h = await harness(false, true, { local: bothPaired() });
  const two = await readyTwo(h);
  const offerToTwo = (tabId: number) =>
    h.ui({ action: "offer", office: TWO, generation: "two-1", tabId });
  // The offer goes nowhere and the popup gets an error. An offer that went
  // out would wait for the office's answer, so check that first.
  const refused = async (tabId: number) => {
    const reply = offerToTwo(tabId);
    await settle();
    expect(offers(two).map((m) => m.assignment)).toEqual([]);
    expect((await reply).error).toBeDefined();
  };
  // Offered: the fixture office has not answered yet.
  const { result, assignment } = await h.startOffer();
  await refused(7);
  // On.
  h.command(1, "attach");
  await settle();
  h.socket.receive({
    kind: "offered",
    generation: "generation-1",
    assignment,
    scope: offers(h.socket).at(-1)!.scope,
    durationMinutes: 0,
    expiresAt: null,
    offerOrigin: ORIGIN,
  });
  await settle();
  expect((await result).error).toBeUndefined();
  await refused(7);
  // A page the held tab opened.
  h.navigation(7, 12);
  for (let i = 0; i < 5; i++) await settle();
  expect(h.calls.filter((c) => c === "attach")).toHaveLength(2);
  h.selected(12);
  await refused(12);
  // The enabling condition: a tab nobody holds goes to the second office.
  h.selected(9);
  void offerToTwo(9);
  await settle();
  expect(offers(two)).toHaveLength(1);
});

test("debugger events and a detach of a tab reach only the office that holds it", async () => {
  const h = await harness(false, true, { local: bothPaired() });
  const two = await readyTwo(h);
  const mine = await onOffer(h);
  const theirs = await onOfferTwo(h, two, 9);
  const events = (ws: Harness["socket"], method: string) =>
    ws.sent
      .filter((m) => m.kind === "event" && m.method === method)
      .map((m) => m.assignment);
  h.cdpEvent(7, "Page.loadEventFired", { timestamp: 1 });
  h.cdpEvent(9, "Page.domContentEventFired", { timestamp: 2 });
  await settle();
  expect([
    events(h.socket, "Page.loadEventFired"),
    events(two, "Page.loadEventFired"),
    events(two, "Page.domContentEventFired"),
    events(h.socket, "Page.domContentEventFired"),
  ]).toEqual([[mine], [], [theirs], []]);
  h.debuggerDetached("canceled_by_user", 9);
  for (let i = 0; i < 3; i++) await settle();
  expect([events(two, "detached"), events(h.socket, "detached")]).toEqual([
    [theirs],
    [],
  ]);
  expect(await listed(h)).toEqual([{ id: mine, phase: "on" }]);
});

// Task 8abe3d0d: a tab stays held while the release of a closed or revoking
// grant still acts on it (a detach, endOpened, restoreSound), so another
// office cannot take it in that window. Chrome fires no onDetach for an
// extension's own detach: a late detach of the old grant would end the new
// office's attachment with no signal.
// The second office's offer of tabId: refused (no offer went out, the popup
// got an error) or out. An offer that went out is completed to ON.
async function tryOfferTwo(
  h: Harness,
  two: Harness["socket"],
  tabId: number,
): Promise<"refused" | "on"> {
  const before = offers(two).length;
  h.selected(tabId);
  const reply = h.ui({
    action: "offer",
    office: TWO,
    generation: "two-1",
    tabId,
  });
  await settle();
  const offer = offers(two).at(before);
  if (!offer) {
    expect((await reply).error).toBeDefined();
    return "refused";
  }
  const assignment = String(offer.assignment);
  two.receive({
    kind: "command",
    assignment,
    id: 100 + before,
    generation: "two-1",
    method: "attach",
    params: {},
  });
  for (let i = 0; i < 3; i++) await settle();
  two.receive({
    kind: "offered",
    generation: "two-1",
    assignment,
    scope: offer.scope,
    durationMinutes: 0,
    expiresAt: null,
    offerOrigin: ORIGIN,
  });
  await settle();
  expect((await reply).error).toBeUndefined();
  return "on";
}
for (const end of ["Disconnect", "a loss before the offer is on"] as const)
  test(`after ${end}, the closed office's tab is held until its cleanup detached it; then another office takes it`, async () => {
    const h = await harness(false, true, { local: bothPaired() });
    const two = await readyTwo(h);
    const cleanup = h.delayDetach(7);
    if (end === "Disconnect") {
      await onOffer(h);
      await h.ui({ action: "disconnect", office: OFFICE });
    } else {
      // Attached, but the office has not answered the offer: not ON, so not
      // kept to resume.
      await h.startOffer();
      h.command(1, "attach");
      await settle();
      h.socket.close();
    }
    for (let i = 0; i < 3; i++) await settle();
    // The enabling state: the closed office's cleanup waits in its detach,
    // and nothing keeps the tab to resume.
    expect(cleanup.reached()).toBe(true);
    expect(h.socket.readyState).toBe(3);
    expect(await tryOfferTwo(h, two, 7)).toBe("refused");
    cleanup.finish();
    for (let i = 0; i < 5; i++) await settle();
    expect(await tryOfferTwo(h, two, 7)).toBe("on");
  });

test("a closed office's late cleanup never resets focus on or detaches a tab another office attached", async () => {
  const h = await harness(false, true, { local: bothPaired() });
  const two = await readyTwo(h);
  await onOffer(h);
  // The cleanup's focus reset gets no answer yet: it waits before its
  // debugger detach, as a slow tab or a debugger recovery would.
  const answerFocus = h.delayPopup("focus");
  await h.ui({ action: "disconnect", office: OFFICE });
  for (let i = 0; i < 3; i++) await settle();
  const off = (f: { tabId: number; params?: unknown }) =>
    f.tabId === 7 && (f.params as Fields)?.enabled === false;
  // The enabling state: the cleanup sent its reset and has not detached.
  expect(h.focused.filter(off)).toHaveLength(1);
  expect(h.calls.filter((c) => c === "detach")).toHaveLength(0);
  // The member offers the tab to the other office during the cleanup, and
  // again after it if that was refused.
  const early = await tryOfferTwo(h, two, 7);
  answerFocus();
  for (let i = 0; i < 5; i++) await settle();
  if (early === "refused") expect(await tryOfferTwo(h, two, 7)).toBe("on");
  // The other office's attach is the last debugger change of the tab: no
  // detach and no focus reset after it.
  expect(h.calls.lastIndexOf("attach")).toBeGreaterThan(
    h.calls.lastIndexOf("detach"),
  );
  const last = h.focused.filter((f) => f.tabId === 7).at(-1);
  expect((last?.params as Fields)?.enabled).toBe(true);
  expect(h.focused.filter(off)).toHaveLength(1);
});

// The pages a grant's site opened are released after their own detach, by
// endOpened and restoreSound, which act on them by tab id. They stay held to
// the end of the release, for a close and for an Off.
for (const end of ["Disconnect", "Off"] as const)
  for (const waiting of [12, 7])
    test(`${end}: a page the tab opened stays held while the release waits in the detach of ${waiting === 12 ? "the page" : "the root"}, through the unmute`, async () => {
      const h = await harness(false, true, { local: bothPaired() });
      const two = await readyTwo(h);
      const assignment = await onOffer(h);
      h.navigation(7, 12);
      for (let i = 0; i < 5; i++) await settle();
      h.command(20, "mute", { muted: true });
      for (let i = 0; i < 3; i++) await settle();
      // The enabling state: the page is the grant's, and the agent muted
      // both, so the release gives their sound back.
      expect(h.calls.filter((c) => c === "attach")).toHaveLength(2);
      expect([muted(h, 7), muted(h, 12)]).toEqual([true, true]);
      const release = h.delayDetach(waiting);
      const ended =
        end === "Disconnect"
          ? h.ui({ action: "disconnect", office: OFFICE })
          : h.ui({ action: "stop", generation: "generation-1", assignment });
      for (let i = 0; i < 3; i++) await settle();
      expect(release.reached()).toBe(true);
      // The release has not given the sound back yet.
      expect(muted(h, 12)).toBe(true);
      expect(await tryOfferTwo(h, two, 12)).toBe("refused");
      expect(await tryOfferTwo(h, two, 7)).toBe("refused");
      release.finish();
      await ended;
      for (let i = 0; i < 5; i++) await settle();
      // The release ended: the sound is back, and the page is free.
      expect([muted(h, 7), muted(h, 12)]).toEqual([false, false]);
      expect(await tryOfferTwo(h, two, 12)).toBe("on");
    });

test("an office resumes only its own offers, and another office cannot end them by naming their id", async () => {
  const h = await harness(false, true, {
    offerResume: true,
    local: bothPaired([[TWO_ACCESS, MINE_ON]]),
  });
  const ready = { offerResume: true, access: true, agentTabs: true };
  const two = await readyTwo(h, ready);
  const id = await onOffer(h);
  h.socket.close();
  await settle();
  // The second office names the waiting offer's id in an open, and refuses it.
  two.receive({
    kind: "command",
    assignment: id,
    id: 5,
    generation: "two-1",
    method: "open",
    params: {
      agentId: "c",
      agentName: "Agent Two",
      scope: { kind: "opened", agentId: "c", via: "all" },
    },
  });
  for (let i = 0; i < 3; i++) await settle();
  two.receive({
    kind: "offered",
    generation: "two-1",
    assignment: id,
    error: "refused",
  });
  for (let i = 0; i < 3; i++) await settle();
  // The second office comes back: nothing of the first office's resumes there.
  two.close();
  await settle();
  await h.ui({ action: "reconnect", office: TWO });
  const twoAgain = await readyTwo(h, ready, "two-2");
  expect(offers(twoAgain)).toEqual([]);
  // The first office comes back: its offer resumes.
  const back = await h.reconnect();
  back.onopen?.();
  back.receive({
    kind: "ready",
    version: 4,
    generation: "generation-2",
    debuggerRecovery: true,
    offerResume: true,
  });
  await settle();
  expect(offers(back).map((m) => m.assignment)).toEqual([id]);
});

test("the access setting is per office, and Unpair of one office removes only its own pairing and setting", async () => {
  const h = await harness(false, true, {
    access: true,
    agentTabs: true,
    local: bothPaired([
      [ACCESS, MINE_ON],
      [TWO_ACCESS, OFFICE_ON],
    ]),
  });
  const two = await readyTwo(h, { access: true, agentTabs: true });
  expect([accessSent(h.socket), accessSent(two)]).toEqual([
    [MINE_ON],
    [OFFICE_ON],
  ]);
  expect((await h.ui({ action: "state", office: TWO })).access).toEqual(
    OFFICE_ON,
  );
  await h.ui({ action: "access", office: TWO, access: MEMBERS_ON });
  await settle();
  expect([h.local.get(ACCESS), h.local.get(TWO_ACCESS)]).toEqual([
    MINE_ON,
    MEMBERS_ON,
  ]);
  expect([accessSent(h.socket), accessSent(two)]).toEqual([
    [MINE_ON],
    [OFFICE_ON, MEMBERS_ON],
  ]);
  const pending = h.ui({ action: "unpair", office: TWO, generation: "two-1" });
  await settle();
  expect(two.sent.at(-1)).toEqual({ kind: "unpair", generation: "two-1" });
  expect(h.socket.sent.some((m) => m.kind === "unpair")).toBe(false);
  two.receive({ kind: "unpaired", generation: "two-1" });
  await pending;
  await settle();
  expect({
    two: h.local.has(TWO_CONNECTION),
    twoAccess: h.local.has(TWO_ACCESS),
    access: h.local.get(ACCESS),
    credential: h.config()?.credential,
  }).toEqual({
    two: false,
    twoAccess: false,
    access: MINE_ON,
    credential: "fixture",
  });
  expect(h.socket.readyState).toBe(1);
  expect((await h.ui({ action: "state", office: undefined })).offices).toEqual([
    { office: OFFICE, state: "connected" },
  ]);
});

test("a pairing to a new office adds it; a pairing to a paired office replaces only that office", async () => {
  const h = await harness(false, true, {
    access: true,
    agentTabs: true,
    local: new Map([[ACCESS, MINE_ON]]),
  });
  const code = "b".repeat(43);
  await h.ui({ action: "pair", office: TWO, code });
  await settle();
  expect(h.local.get(TWO_CONNECTION)).toEqual({ url: TWO_URL, code });
  expect([h.config()?.credential, h.local.get(ACCESS)]).toEqual([
    "fixture",
    MINE_ON,
  ]);
  expect(h.socket.readyState).toBe(1);
  for (let i = 0; i < 100 && !twoSockets(h).length; i++) await settle();
  const ws = twoSockets(h)[0];
  ws.onopen?.();
  expect(ws.sent.at(-1)).toMatchObject({ kind: "hello", code });
  // The credential of another office stays out of it.
  expect(ws.sent.at(-1)).not.toHaveProperty("previous");
  ws.receive({ kind: "paired", version: 4, credential: "issued-two" });
  await settle();
  expect(h.local.get(TWO_CONNECTION)).toEqual({
    url: TWO_URL,
    credential: "issued-two",
  });
  // The save of its own credential does not reopen the office.
  expect([twoSockets(h).length, ws.readyState]).toEqual([1, 1]);
  // A new pairing of the fixture office replaces its record and socket only.
  await h.ui({ action: "pair", office: OFFICE, code: "c".repeat(43) });
  await settle();
  expect(h.config()).toEqual({
    url: "ws://127.0.0.1/browser-extension/ws",
    code: "c".repeat(43),
    previous: "fixture",
  });
  expect(h.socket.readyState).toBe(3);
  expect(h.local.has(ACCESS)).toBe(false);
  expect([ws.readyState, h.local.get(TWO_CONNECTION)]).toEqual([
    1,
    { url: TWO_URL, credential: "issued-two" },
  ]);
});

// Task 3f42f02e: the office renews the browser's row when the extension
// proves which one it was.
const PAIR_URL = "ws://127.0.0.1/browser-extension/ws";
// Pairs the fixture office with the code; the socket it opens says hello.
async function pairAgain(h: Harness, code: string) {
  const before = h.sockets.length;
  await h.ui({ action: "pair", office: OFFICE, code });
  for (let i = 0; i < 100 && h.sockets.length === before; i++) await settle();
  if (h.sockets.length !== before + 1)
    throw new Error("The pairing opened no socket");
  const ws = h.sockets.at(-1)!;
  ws.onopen?.();
  return ws;
}
const [CODE_1, CODE_2, CODE_3] = ["b", "c", "d"].map((c) => c.repeat(43));

test("a new pairing sends the office the credential it held, from a blocked, disabled or unknown record too, and through a refused code, until one is paired", async () => {
  for (const flags of [
    { blocked: true },
    { disabled: true },
    { disabled: true, unknown: true },
  ]) {
    const h = await harness();
    h.local.set(CONNECTION, { ...h.config(), ...flags });
    const first = await pairAgain(h, CODE_1);
    expect(first.sent).toMatchObject([
      { kind: "hello", code: CODE_1, previous: "fixture" },
    ]);
    expect(first.sent[0]).not.toHaveProperty("credential");
    first.receive({ kind: "refused" });
    await settle();
    expect(h.config()?.blocked).toBe(true);
    const second = await pairAgain(h, CODE_2);
    expect(second.sent).toMatchObject([
      { kind: "hello", code: CODE_2, previous: "fixture" },
    ]);
    second.receive({ kind: "paired", version: 4, credential: "issued" });
    await settle();
    expect(h.config()).toEqual({ url: PAIR_URL, credential: "issued" });
    const third = await pairAgain(h, CODE_3);
    expect(third.sent).toMatchObject([
      { kind: "hello", code: CODE_3, previous: "issued" },
    ]);
  }
});

test("a refusal on the connection that paired keeps the credential it got", async () => {
  const h = await harness();
  const ws = await pairAgain(h, CODE_1);
  ws.receive({ kind: "paired", version: 4, credential: "issued" });
  await settle();
  ws.receive({ kind: "refused" });
  await settle();
  expect(h.config()).toEqual({
    url: PAIR_URL,
    credential: "issued",
    blocked: true,
  });
});

test("a refusal of the connection before a new pairing does not write over the new code", async () => {
  // While Chrome has not told the worker of the new record yet.
  const h = await harness();
  const record = (code: string) => ({
    url: PAIR_URL,
    code,
    previous: "fixture",
  });
  const tell = h.holdChanges();
  await h.ui({ action: "pair", office: OFFICE, code: CODE_1 });
  h.socket.receive({ kind: "refused" });
  h.socket.onclose?.({ code: 4003 });
  await settle();
  expect(h.config()).toEqual(record(CODE_1));
  const before = h.sockets.length;
  tell();
  for (let i = 0; i < 100 && h.sockets.length === before; i++) await settle();
  const ws = h.sockets.at(-1)!;
  ws.onopen?.();
  expect(ws.sent).toMatchObject([{ kind: "hello", code: CODE_1 }]);
  // The refused frame came, and the close with 4003 only after the member
  // paired again.
  ws.receive({ kind: "refused" });
  await settle();
  expect(h.config()?.blocked).toBe(true);
  const next = await pairAgain(h, CODE_2);
  ws.onclose?.({ code: 4003 });
  await settle();
  expect(h.config()).toEqual(record(CODE_2));
  expect(next.readyState).toBe(1);
});

test("the same code sent again while the office is away connects at once", async () => {
  const h = await harness();
  const first = await pairAgain(h, CODE_1);
  first.close();
  await settle();
  const record = h.config();
  const second = await pairAgain(h, CODE_1);
  expect(h.config()).toEqual(record);
  expect(second.sent).toMatchObject([
    { kind: "hello", code: CODE_1, previous: "fixture" },
  ]);
});

test("a pairing that cannot be stored leaves the office connected with its old record", async () => {
  const h = await harness();
  const record = h.config();
  h.failConnectionWrite();
  expect(
    await h.ui({ action: "pair", office: OFFICE, code: CODE_1 }),
  ).toHaveProperty("error");
  for (let i = 0; i < 100 && h.sockets.at(-1)!.readyState !== 1; i++)
    await settle();
  expect(h.config()).toEqual(record);
  const ws = h.sockets.at(-1)!;
  expect(ws.readyState).toBe(1);
  ws.onopen?.();
  expect(ws.sent.find((m) => m.kind === "hello")).toMatchObject({
    credential: "fixture",
  });
});

test("a popup command with no office answers for the office that holds the popup's tab, else the last office named; one that names an unpaired office fails; Share goes to the named office", async () => {
  const h = await harness(false, true, {
    local: bothPaired(),
    ready: { share: true },
  });
  const two = await readyTwo(h, { share: true });
  const pick = async (office?: string) => {
    const s = await h.ui({ action: "state", office });
    return [s.office, s.generation];
  };
  expect(await pick(TWO)).toEqual([TWO, "two-1"]);
  // Tab 7 is held by no office: the last office named.
  expect(await pick()).toEqual([TWO, "two-1"]);
  await onOffer(h);
  // The fixture office holds tab 7: it wins over the last office named.
  expect(await pick(TWO)).toEqual([TWO, "two-1"]);
  expect(await pick()).toEqual([OFFICE, "generation-1"]);
  const THREE = "https://three.example";
  expect(
    (await h.ui({ action: "access", office: THREE, access: MINE_ON })).error,
  ).toBeDefined();
  expect(
    (await h.ui({ action: "disconnect", office: THREE })).error,
  ).toBeDefined();
  expect(
    [...h.local.keys()].filter((key) => key.includes("three.example")),
  ).toEqual([]);
  // Share.
  const reply = h.ui({ ...SHARE, office: TWO });
  await settle();
  const frame = two.sent.findLast((m) => m.kind === "share");
  expect(frame).toMatchObject({ kind: "share", agentId: "a" });
  expect(h.socket.sent.filter((m) => m.kind === "share")).toEqual([]);
  two.receive({ kind: "shareResult", generation: "two-1", id: frame!.id });
  expect((await reply).shareResult).toBe("sent");
});

// Task 2d5e9bc6: Chrome detaches its debugger when a tab loads a PDF (the
// viewer swaps the renderer) and keeps the page target. A popup that opens
// on a PDF is detached while the extension sets it up; the extension sets it
// up again instead of dropping it.
for (const detachFirst of [true, false]) {
  test(`a popup that Chrome detaches for a PDF during its setup is set up again and published once (${detachFirst ? "detach event first" : "command failure first"})`, async () => {
    const h = await harness();
    await h.offer();
    h.siteTab(8);
    // The setup waits at Page.enable when the swap comes.
    h.dialog(8, "Page.enable");
    h.navigation(7, 8);
    await settle();
    expect(h.calls.filter((call) => call === "attach")).toHaveLength(2);
    h.chromeDetach(8, "target_closed", detachFirst);
    await settle();
    expect(recoveryEvents(h)).toEqual(["popup"]);
    const popup = h.socket.sent.find((m) => m.method === "popup")!;
    expect(fields(fields(popup.params).targetInfo)).toMatchObject({
      targetId: "target-8",
      openerId: "owned",
    });
    // The second setup ran whole on the popup's tab.
    expect(
      h.commands
        .filter((c) => c.tabId === 8)
        .map((c) => c.method)
        .filter((m) => m === "Target.getTargetInfo"),
    ).toHaveLength(1);
    expect(h.calls.filter((call) => call === "attach")).toHaveLength(3);
    expect((await h.ui({ action: "state" })).assignments).toHaveLength(1);
  });
}

for (const end of ["the member's Cancel", "a closed popup"] as const) {
  test(`${end} during a popup's setup drops the popup, sets nothing up again and keeps the root grant`, async () => {
    const h = await harness();
    await h.offer();
    h.siteTab(8);
    h.dialog(8, "Page.enable");
    h.navigation(7, 8);
    await settle();
    if (end === "a closed popup") h.removedTabs.push(8);
    h.chromeDetach(
      8,
      end === "a closed popup" ? "target_closed" : "canceled_by_user",
    );
    await settle();
    const events = recoveryEvents(h);
    expect(events).not.toContain("popup");
    expect(events).not.toContain("recovering");
    expect(h.calls.filter((call) => call === "attach")).toHaveLength(2);
    expect((await h.ui({ action: "state" })).assignments).toHaveLength(1);
  });
}

// Task 09e2ea81: the office sets the access setting from an ask card's Apply
// (setAccess). The extension sets it only while its stored setting for that
// office still equals `from`, as the popup does, and answers setAccessResult;
// a set also tells the office the new value. A setAccess of an older
// generation, or with an invalid access, changes nothing.
const setAccessResults = (ws: { sent: Fields[] }) =>
  ws.sent
    .filter((m) => m.kind === "setAccessResult")
    .map(({ id, ok, error }) => ({ id, ok, ...(error ? { error } : {}) }));
test("the office's setAccess sets the access only while the stored setting equals from, and answers", async () => {
  const h = await agentTabs(new Map([[ACCESS, MINE_OFF]]));
  await settle();
  expect(accessSent(h.socket)).toEqual([MINE_OFF]);

  h.socket.receive({
    kind: "setAccess",
    generation: "generation-1",
    id: "s1",
    from: MINE_OFF,
    access: MEMBERS_ON,
  });
  await settle();
  await settle();
  expect(h.local.get(ACCESS)).toEqual(MEMBERS_ON);
  expect((await h.ui({ action: "state" })).access).toEqual(MEMBERS_ON);
  expect(setAccessResults(h.socket)).toEqual([{ id: "s1", ok: true }]);
  expect(accessSent(h.socket)).toEqual([MINE_OFF, MEMBERS_ON]);

  // The stored setting is no longer `from`: nothing changes.
  h.socket.receive({
    kind: "setAccess",
    generation: "generation-1",
    id: "s2",
    from: MINE_OFF,
    access: OFFICE_ON,
  });
  await settle();
  await settle();
  expect(h.local.get(ACCESS)).toEqual(MEMBERS_ON);
  expect(setAccessResults(h.socket)).toEqual([
    { id: "s1", ok: true },
    { id: "s2", ok: false, error: "changed" },
  ]);
  expect(accessSent(h.socket)).toEqual([MINE_OFF, MEMBERS_ON]);

  // An older generation, and an invalid access, change nothing.
  for (const frame of [
    { generation: "old", id: "s3", from: MEMBERS_ON, access: OFFICE_ON },
    {
      generation: "generation-1",
      id: "s4",
      from: MEMBERS_ON,
      access: { agents: "everyone", members: [], openTabs: true },
    },
  ])
    h.socket.receive({ kind: "setAccess", ...frame });
  await settle();
  await settle();
  expect(h.local.get(ACCESS)).toEqual(MEMBERS_ON);
  expect(
    setAccessResults(h.socket)
      .filter((r) => r.ok)
      .map((r) => r.id),
  ).toEqual(["s1"]);
  expect(accessSent(h.socket)).toEqual([MINE_OFF, MEMBERS_ON]);
});

test("a setAccess that narrows the setting ends the grants of the agent tabs it no longer allows and leaves the tabs open, as the popup does", async () => {
  const h = await agentTabs(new Map([[ACCESS, MINE_ON]]));
  await settle();
  const { assignment, tabId } = await opened(h, 7);
  expect(await tabOf(h, assignment)).toBe(tabId);
  h.socket.receive({
    kind: "setAccess",
    generation: "generation-1",
    id: "s1",
    from: MINE_ON,
    access: MINE_OFF,
  });
  for (let i = 0; i < 3; i++) await settle();
  expect(h.local.get(ACCESS)).toEqual(MINE_OFF);
  expect(setAccessResults(h.socket)).toEqual([{ id: "s1", ok: true }]);
  // The grant ends, and the tab stays as the member's plain tab.
  expect(await tabOf(h, assignment)).toBeUndefined();
  expect(stillOpen(h, tabId)).toBe(true);
});
