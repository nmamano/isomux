// The fake Chrome and office sockets of the extension worker's tests
// (background*.test.ts). Each test file passes buildWorker to its own
// beforeAll.

import { expect } from "bun:test";
import { runInNewContext } from "node:vm";
import { fields, type Fields } from "../shared/browser-extension-protocol";
import manifest from "./manifest.json";
import { extensionCatalogs } from "../scripts/build-browser-extension";

// The scope of the member's offer from the popup on an office that does not
// take access messages, with the default setting (My agents): the popup names
// no agent and no expiry (task 7355640c).
export const OFFERED = { kind: "all" } as const;

// The fixture office, and its keys in chrome.storage.local: one connection
// and one access setting per office (task 811ed3de).
export const OFFICE = "http://127.0.0.1";
export const CONNECTION = `connection:${OFFICE}`;
export const ACCESS = `access:${OFFICE}`;

let source: string;
// Each test file passes this to its own beforeAll.
export async function buildWorker(): Promise<void> {
  const build = await Bun.build({
    entrypoints: ["browser-extension/background.ts"],
    target: "browser",
    plugins: [extensionCatalogs()],
  });
  if (!build.success) throw new Error("Extension build failed");
  source = await build.outputs[0].text();
}

export const settle = () =>
  new Promise<void>((resolve) => setTimeout(resolve, 0));

export async function harness(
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
  // What a write or a removal of an office's access setting waits for; a
  // rejection fails it (task 566543a5).
  let accessGate: (() => Promise<void>) | undefined;
  const accessWrite = async (keys: string[]) => {
    if (keys.some((key) => key.startsWith("access:"))) await accessGate?.();
  };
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
          await accessWrite(Object.keys(value));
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
          await accessWrite([keys].flat());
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
        get: async (keys: string | string[] | null) => {
          if (opts.slowSession)
            await new Promise((resolve) => setTimeout(resolve, 20));
          return Object.fromEntries(
            [...session].filter(
              ([key]) => keys === null || [keys].flat().includes(key),
            ),
          );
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
    // Every next save of an access setting fails; the returned function lets
    // them work again.
    failAccessWrites: () => {
      accessGate = async () => {
        throw new Error("storage write failed");
      };
      return () => {
        accessGate = undefined;
      };
    },
    // Every next save of an access setting waits. The returned function ends
    // the oldest one, as Chrome does: it works, or the disk refuses it.
    holdAccessWrites: () => {
      const held: Array<(works: boolean) => void> = [];
      accessGate = () =>
        new Promise<void>((resolve, reject) =>
          held.push((works) =>
            works ? resolve() : reject(new Error("storage write failed")),
          ),
        );
      return async (works: boolean) => {
        const end = held.shift();
        if (!end) throw new Error("No save of an access setting waits");
        end(works);
        for (let i = 0; i < 3; i++) await settle();
      };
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

export const recoveryEvents = (h: Awaited<ReturnType<typeof harness>>) =>
  h.socket.sent.filter((m) => m.kind === "event").map((m) => m.method);

// Offer resume (task 2c1c81ff): an office restart closes the socket without a
// terminal reason. The worker keeps each ON offer and sends it again, with the
// same id, the office's deadline (none since task 7355640c) and the pinned
// origin, to an office that advertises offerResume. The office decides
// whether it still holds.
export const ORIGIN = "https://example.com";
export type Harness = Awaited<ReturnType<typeof harness>>;

export async function onOffer(h: Harness) {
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
export async function restart(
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
export const offers = (ws: { sent: Fields[] }) =>
  ws.sent.filter((m) => m.kind === "offer");
export const listed = async (h: Harness) =>
  ((await h.ui({ action: "state" })).assignments as Fields[]).map((a) => ({
    id: a.id,
    phase: a.phase,
  }));

export const detachCauses = (h: Harness) =>
  h.socket.sent
    .filter((m) => m.kind === "event" && m.method === "detached")
    .map((m) => [m.assignment, fields(m.params).cause]);

// Agent tabs (task 73a9fb57): with the member's setting on, the office's open
// command makes a tab for an agent in one Agents window. Task 9361ce1b: when
// its grant ends, the tab stays open as the member's plain tab. Only the
// popup's Close tab, the agent's own close (an office detach with close) and
// a failed open close it.
export const OPENED = { kind: "opened", agentId: "a", via: "all" };

export const MINE_ON = { agents: "mine", members: [], openTabs: true };
export const MEMBERS_ON = {
  agents: "members",
  members: ["bob"],
  openTabs: true,
};
export const OFFICE_ON = { agents: "office", members: [], openTabs: true };
export const SHARED = { kind: "shared" };

export const ON_ALL = () => new Map<string, unknown>([[ACCESS, MINE_ON]]);

// An office that takes the access setting.
export async function agentTabs(local = ON_ALL(), extra: object = {}) {
  return harness(false, true, {
    offerResume: true,
    officeScope: true,
    agentTabs: true,
    access: true,
    local,
    ...extra,
  });
}

export const result = (ws: { sent: Fields[] }, id: number) =>
  ws.sent.findLast((m) => m.kind === "result" && m.id === id);

export const accessSent = (ws: { sent: Fields[] }) =>
  ws.sent.filter((m) => m.kind === "access").map((m) => m.access);
// The tab of each listed grant, by grant id.
export const tabOf = async (h: Harness, id: string) =>
  ((await h.ui({ action: "state" })).assignments as Fields[]).find(
    (a) => a.id === id,
  )?.tabId as number | undefined;

// The tab is still open, and the extension did not close it.
export const stillOpen = (h: Harness, tabId: number) =>
  h.madeTabs.has(tabId) && !h.removedTabs.includes(tabId);
// The office's open for agent "a" (or params), answered with offered.
export async function opened(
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

// Task ded3ae49: a tab an agent opens starts muted, and the agent's mute
// command mutes or unmutes every page of its grant. A page a site opens is
// muted while its grant is. A member's offered tab gets its sound back when
// the grant ends, unless the member muted it.
export const muted = (h: Harness, tabId: number) => h.mutedInfo(tabId).muted;

// Share page with agent (task 68da3968): the popup hands the page to the
// background, which sends it on an office whose ready offers share and
// answers the popup with the office's answer.
export const SHARE = {
  action: "share",
  agentId: "a",
  url: "https://example.com/post",
  title: "A post",
  selection: "Read this",
};
