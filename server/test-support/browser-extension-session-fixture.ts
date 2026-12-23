// The fake browser, page and bridge of the extension session tests
// (../browser-extension-session*.test.ts).

import { expect, spyOn } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  chromium,
  type Browser,
  type ConnectOverCDPTransport,
} from "playwright-core";
import { BrowserExtensionStore } from "../browser-extension-store";
import { BrowserExtensionService } from "../browser-extension-service";
import { ExtensionBrowserSessions } from "../browser-extension-session";
import { type PageDownload } from "../browser-download";
import { noPasswordFacts } from "./password-frame-fixture";

export const origin = "chrome-extension://" + "a".repeat(32);
// The sessions here wait 200 ms for work to settle (1 s in the office): ten
// times the 20 ms a fixture's late work takes.
export const SETTLEMENT_GRACE_MS = 200;

// The office gate (task 2a3b5645), seen from the action result. The bridge
// refuses page commands on an office page the member did not offer; the
// session turns that into 403 office_page_refused and returns nothing read
// from the page. Playwright is a stand-in that sends the CDP commands the real
// one sends for each step, through the real transport and bridge.
export const OFFICE = "https://office.test";
export const SITE = "https://site.test";
// opened: the tab is not offered; the member allows agent tabs and the
// stand-in extension answers each open command with an about:blank tab
// (task 73a9fb57).
export async function gateSession(
  actionMs = 5000,
  opened = false,
  // Replaces the office's page-answer bound.
  pageAnswer?: number,
) {
  const dir = mkdtempSync(join(tmpdir(), "browser-office-gate-"));
  const store = new BrowserExtensionStore(join(dir, "connections.json"));
  const service = new BrowserExtensionService(store, {
    memberExists: () => true,
    mayUse: () => true,
    officeOrigins: () => [OFFICE],
  });
  const sessions = new ExtensionBrowserSessions(
    service,
    () => "member",
    () => true,
    () => actionMs,
    undefined,
    pageAnswer === undefined ? undefined : () => pageAnswer,
    // No wait between page loads: these tests are about the gate.
    { gapMs: () => 0 },
    () => SETTLEMENT_GRACE_MS,
  );
  // Page commands that reached the extension, by CDP method.
  const reached: string[] = [];
  let transport!: ConnectOverCDPTransport;
  let sessionId: string | undefined;
  let nextId = 1000;
  const answers = new Map<number, (message: { error?: unknown }) => void>();
  // One CDP command as Playwright sends it; resolves with Chrome's answer or
  // the bridge's refusal.
  const cdp = (
    method: string,
    params: Record<string, unknown> = {},
    // The client and page session to send on; by default the current ones.
    via = { wire: transport, session: sessionId },
  ) =>
    new Promise<{ error?: unknown }>((resolve) => {
      const id = ++nextId;
      answers.set(id, resolve);
      via.wire.send({ id, method, sessionId: via.session, params });
    });
  const playwrightCall = async (
    method: string,
    params: Record<string, unknown> = {},
    via?: { wire: ConnectOverCDPTransport; session: string | undefined },
  ) => {
    const answer = await cdp(method, params, via);
    if (answer.error)
      throw new Error(`Protocol error (${method}): Browser command refused`);
  };
  let grant = "";
  const connection = {
    current: undefined as unknown as ReturnType<typeof service.bridge.connect>,
  };
  const event = (
    method: string,
    params: Record<string, unknown>,
    sessionId?: string,
  ) =>
    connection.current.receive({
      kind: "event",
      generation: connection.current.generation,
      assignment: grant,
      method,
      params,
      ...(sessionId ? { sessionId } : {}),
    });
  // The stand-in Chrome's clients, in attach order. refused: the targets
  // ("root" for the tab, "pop" for the popup) whose setup the gate refused;
  // Playwright never sets such a page up, and an action there hangs.
  const clients: {
    wire: ConnectOverCDPTransport;
    sessions: Map<string, string>;
    refused: Set<string>;
  }[] = [];
  class Page extends EventEmitter {
    current = opened ? "about:blank" : `${SITE}/start`;
    closed = false;
    constructor(readonly targetId = "root") {
      super();
    }
    via() {
      return {
        wire: transport,
        session:
          this.targetId === "root"
            ? sessionId
            : clients.at(-1)?.sessions.get(this.targetId),
      };
    }
    // False: the page has no execution context, as a main frame that never
    // commits; Playwright waits for one and sends no command.
    answers = true;
    // A page the current client never set up does not answer.
    async ready() {
      if (!this.answers || clients.at(-1)?.refused.has(this.targetId))
        await new Promise(() => {});
    }
    // What a page.evaluate of innerWidth, innerHeight and visibilityState
    // reads: the viewport check of a tab the agent opened.
    viewport = { width: 1280, height: 720, visibilityState: "visible" };
    // Set: the evaluate fails, as one that a navigation cuts.
    evaluateError: Error | undefined;
    // A goto in the page (location.assign) runs onAssign with its URL.
    assigned: string[] = [];
    onAssign: (url: string) => void = () => {};
    async evaluate(_fn?: unknown, arg?: unknown) {
      if (typeof arg === "string") {
        this.assigned.push(arg);
        await Bun.sleep(0);
        this.onAssign(arg);
        return;
      }
      this.calls.push("evaluate");
      await this.ready();
      if (this.evaluateError) throw this.evaluateError;
      await playwrightCall(
        "Runtime.evaluate",
        { expression: "innerWidth" },
        this.via(),
      );
      return { ...this.viewport };
    }
    async setViewportSize(size: { width: number; height: number }) {
      this.calls.push("setViewportSize");
      this.viewport = { ...this.viewport, ...size };
    }
    gotos: string[] = [];
    // Playwright page methods the session called, in order.
    calls: string[] = [];
    onClick: () => Promise<void> = async () => {};
    onGoto: (url: string) => Promise<void> = async () => {};
    isClosed() {
      return this.closed;
    }
    // One main frame, as Playwright's, at the page's URL.
    // The main frame's next navigation, which the test ends: a goto in the
    // page waits for it.
    navigation = Promise.withResolvers<void>();
    readonly frame = {
      url: () => this.current,
      waitForNavigation: () => {
        this.navigation = Promise.withResolvers<void>();
        return this.navigation.promise;
      },
      // The password reads (task 5a6b5acb): a page with no password field.
      isDetached: () => false,
      childFrames: () => [],
      evaluate: async () => {
        await this.ready();
        return noPasswordFacts();
      },
      // The boxes of a screenshot.
      locator: () => ({}),
    };
    mainFrame() {
      return this.frame;
    }
    // Frames under the main frame, as Playwright's page.frames() lists them.
    childFrames: unknown[] = [];
    frames() {
      return [this.frame, ...this.childFrames];
    }
    async opener() {
      return null;
    }
    url() {
      return this.current;
    }
    async title() {
      this.calls.push("title");
      await this.ready();
      await playwrightCall(
        "Runtime.evaluate",
        { expression: "document.title" },
        this.via(),
      );
      return `Title of ${this.current}`;
    }
    async click() {
      this.calls.push("click");
      await this.onClick();
    }
    async goto(url: string) {
      this.calls.push("goto");
      this.gotos.push(url);
      await this.onGoto(url);
      // The stand-in extension commits the navigation (navigated below).
      await playwrightCall("Page.navigate", { url });
    }
    async waitForLoadState() {
      this.calls.push("waitForLoadState");
    }
    async screenshot() {
      this.calls.push("screenshot");
      await this.ready();
      await playwrightCall("Page.captureScreenshot", {}, this.via());
      return Buffer.from("png");
    }
    // The download action (task 2d5e9bc6). What the page's fetch keeps, in
    // fetchPageDownload's shape, or the error that fetch throws. The handle
    // runs the real page functions on it; chunkAnswer replaces a chunk's
    // answer, as a page that lies does.
    download: PageDownload | Error | undefined;
    fetches: { url: string | null; cap: number }[] = [];
    chunks: { offset: number; length: number }[] = [];
    chunkAnswer:
      ((range: { offset: number; length: number }) => Uint8Array) | undefined;
    disposed = 0;
    async evaluateHandle(
      _fetch: unknown,
      arg: { url: string | null; cap: number },
    ) {
      this.calls.push("evaluateHandle");
      await this.ready();
      this.fetches.push(arg);
      const kept = this.download;
      if (kept instanceof Error) throw kept;
      if (!kept) throw new Error("No download fixture");
      return {
        evaluate: async (
          fn: (download: PageDownload, arg?: unknown) => unknown,
          range?: { offset: number; length: number },
        ) => {
          if (range && typeof range.offset === "number") {
            this.chunks.push({ ...range });
            if (this.chunkAnswer) return this.chunkAnswer(range);
          }
          return fn(kept, range);
        },
        dispose: async () => {
          this.disposed++;
        },
      };
    }
  }
  const page = new Page();
  // A popup the tab opened (task d5623ac5); in the context while open.
  const popup = Object.assign(new Page("pop"), { current: `${SITE}/pop` });
  let popupOpen = false;
  // Chrome's events for a main-frame navigation, in order; the stand-in page
  // follows the commit as Playwright's page.url() does.
  const navigate = (url: string, commit = true) => {
    event("Network.requestWillBeSent", {
      requestId: url,
      loaderId: url,
      frameId: "root",
      type: "Document",
      documentURL: url,
      request: { url, method: "GET", headers: {} },
    });
    if (!commit) return;
    event("Page.frameNavigated", {
      frame: { id: "root", loaderId: url, url, mimeType: "text/html" },
      type: "Navigation",
    });
    page.current = url;
  };
  // Each Page.navigate that reached the extension, by URL. Chrome answers
  // with the navigation's loader and commits it, unless commits is off.
  const navigated: string[] = [];
  const chrome = { commits: true };
  const extensionNavigate = (url: string, sessionId?: string) => {
    navigated.push(url);
    const loaderId = `loader-${navigated.length}`;
    const frameId = "root";
    event(
      "Network.requestWillBeSent",
      {
        requestId: loaderId,
        loaderId,
        frameId,
        type: "Document",
        documentURL: url,
        request: { url, method: "GET", headers: {} },
      },
      sessionId,
    );
    return {
      result: { frameId, loaderId },
      commit: () => {
        if (!chrome.commits) return;
        event(
          "Page.frameNavigated",
          {
            frame: { id: frameId, loaderId, url, mimeType: "text/html" },
            type: "Navigation",
          },
          sessionId,
        );
        page.current = url;
      },
    };
  };
  const context = Object.assign(new EventEmitter(), {
    pages: () => (popupOpen ? [page, popup] : [page]),
  });
  const connect = spyOn(chromium, "connectOverCDP").mockImplementation(
    async (wire) => {
      transport = wire as ConnectOverCDPTransport;
      const client = {
        wire: transport,
        sessions: new Map<string, string>(),
        refused: new Set<string>(),
      };
      clients.push(client);
      transport.onmessage = (message) => {
        const m = message as {
          id?: number;
          method?: string;
          error?: unknown;
          params?: { sessionId: string; targetInfo?: { targetId?: string } };
        };
        if (m.method === "Target.attachedToTarget" && m.params) {
          const target = m.params.targetInfo?.targetId ?? "root";
          client.sessions.set(target, m.params.sessionId);
          if (target === "root") sessionId = m.params.sessionId;
        }
        if (m.id !== undefined) answers.get(m.id)?.(m);
      };
      await cdp(
        "Target.setAutoAttach",
        { autoAttach: true },
        { wire: transport, session: undefined },
      );
      // Playwright's first commands on each page, as connectOverCDP sends
      // them. A refused one leaves that page not set up. It fails the attach
      // only on a lone page: beside a popup, real Chrome attaches (task
      // d5623ac5).
      for (const [target, session] of client.sessions)
        for (const method of [
          "Page.enable",
          "Page.getFrameTree",
          "Runtime.enable",
        ])
          if ((await cdp(method, {}, { wire: transport, session })).error) {
            client.refused.add(target);
            break;
          }
      if (client.refused.has("root") && client.sessions.size === 1)
        throw new Error(
          "Protocol error (Page.enable): Browser command refused",
        );
      return Object.assign(new EventEmitter(), {
        contexts: () => [context],
        isConnected: () => true,
        // Playwright's close ends its own client's transport, later: the
        // caller does not wait for it.
        close: async () => {
          await Bun.sleep(0);
          client.wire.close();
        },
      }) as unknown as Browser;
    },
  );
  const { code } = store.pair("member");
  const { credential } = store.redeem(
    code,
    "chrome-extension://" + "a".repeat(32),
    () => true,
  );
  const offered = Promise.withResolvers<void>();
  // Every command that reached the extension.
  const commands: Record<string, unknown>[] = [];
  connection.current = service.bridge.connect(credential, {
    send(message) {
      if (message.kind === "offered") offered.resolve();
      if (message.kind !== "command") return;
      commands.push(message);
      if (message.method === "open") {
        grant = String(message.assignment);
        queueMicrotask(() =>
          connection.current.receive({
            kind: "result",
            generation: connection.current.generation,
            id: message.id,
            result: {
              targetInfo: {
                targetId: "root",
                type: "page",
                url: "about:blank",
              },
            },
          }),
        );
        return;
      }
      const params = message.params as
        | { method?: string; params?: { url?: string }; sessionId?: string }
        | undefined;
      if (message.method === "cdp" && params?.method)
        reached.push(params.method);
      if (message.method === "cdp" && params?.method === "Page.navigate") {
        const nav = extensionNavigate(
          params.params?.url ?? "",
          params.sessionId,
        );
        queueMicrotask(() => {
          connection.current.receive({
            kind: "result",
            generation: connection.current.generation,
            id: message.id,
            result: nav.result,
          });
          queueMicrotask(nav.commit);
        });
        return;
      }
      queueMicrotask(() =>
        connection.current.receive({
          kind: "result",
          generation: connection.current.generation,
          id: message.id,
          result:
            message.method === "attach"
              ? {
                  targetInfo: {
                    targetId: "root",
                    type: "page",
                    url: `${SITE}/start`,
                  },
                }
              : {},
        }),
      );
    },
    close() {},
  });
  if (opened)
    connection.current.receive({
      kind: "agentTabs",
      generation: connection.current.generation,
      scope: "all",
    });
  else {
    grant = crypto.randomUUID();
    connection.current.receive({
      kind: "offer",
      generation: connection.current.generation,
      assignment: grant,
      durationMinutes: 0,
      scope: { kind: "agent", agentId: "agent" },
    });
    await offered.promise;
  }
  return {
    sessions,
    service,
    page,
    popup,
    commands,
    grant: () => grant,
    reached,
    navigate,
    navigated,
    chrome,
    cdp,
    via: () => ({ wire: transport, session: sessionId }),
    clients,
    // The tab opens a popup, which becomes the leaf page.
    openPopup: () => {
      event("popup", {
        sessionId: "popup-session",
        targetInfo: {
          type: "page",
          targetId: "pop",
          openerId: "root",
          url: popup.current,
        },
      });
      popupOpen = true;
      context.emit("page", popup);
    },
    // The member closes the popup.
    closePopup: () => {
      event("popupDetached", { sessionId: "popup-session" });
      popupOpen = false;
      popup.closed = true;
      popup.emit("close");
    },
    // Attach the client with a harmless first action, as an agent's first
    // call would.
    warm: async () =>
      expect(
        await sessions.run("agent", { action: "screenshot" }),
      ).toMatchObject({ ok: true }),
    stop: () => {
      sessions.stop();
      service.stop();
      connect.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

// "hang": the action never settles, even when its client closes (a wait that
// nothing bounds). hangTitle: the first client's title read never answers.
// hangClose: the first client's close never returns. titlePending: the
// hanging title read has a CDP command in flight. pageAnswer and deadline
// replace the office bounds. gotoOk: the goto loads. failWith: the error that
// goto and fill throw. dialogAnswer: Chrome's answer to the office's
// Page.handleJavaScriptDialog.
export async function timeoutSessionFixture(
  held: boolean | "watchdog" | "navigation" | "hang" = false,
  all = false,
  durationMinutes = 0,
  opts: {
    fenceCeiling?: number;
    hangTitle?: boolean;
    hangClose?: boolean;
    titlePending?: boolean;
    pageAnswer?: number;
    deadline?: number;
    gotoOk?: boolean;
    failWith?: Error;
    dialogAnswer?: "ok" | "error";
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "browser-timeout-"));
  const store = new BrowserExtensionStore(join(dir, "connections.json"));
  const allowed = new Set(["agent", "second"]);
  const mayUse = () => true;
  const access = (_member: string, agent: string) =>
    all ? allowed.has(agent) : mayUse();
  const service = new BrowserExtensionService(store, {
    memberExists: () => true,
    mayUse: access,
  });
  const sessions = new ExtensionBrowserSessions(
    service,
    () => "member",
    access,
    () => opts.deadline ?? 20,
    opts.fenceCeiling === undefined ? undefined : () => opts.fenceCeiling!,
    opts.pageAnswer === undefined ? undefined : () => opts.pageAnswer!,
    // No wait between page loads: these tests are about timeouts.
    { gapMs: () => 0 },
    // The watchdog case is about the office's grace: its work settles at
    // 1.2 s, after the watchdog and within the grace.
    () => (held === "watchdog" ? 1000 : SETTLEMENT_GRACE_MS),
  );
  const { code } = store.pair("member");
  const { credential } = store.redeem(code, origin, () => true);
  const messages: Record<string, unknown>[] = [];
  // The bridge's screencast commands (draw leases), kept out of messages and
  // never answered: they are outside every action's fence.
  const screencasts: Record<string, unknown>[] = [];
  const connection = service.bridge.connect(credential, {
    send: (m) => {
      const sent = m.params as { method?: string } | undefined;
      if (
        sent?.method === "Page.startScreencast" ||
        sent?.method === "Page.stopScreencast"
      ) {
        screencasts.push(m);
        return;
      }
      // The tab's frame tree, which the bridge reads when a client connects,
      // is answered at once and kept out of messages: the tests count and
      // hold the commands of actions.
      if (sent?.method === "Page.getFrameTree") {
        queueMicrotask(() =>
          connection.receive({
            kind: "result",
            generation: connection.generation,
            id: m.id,
            result: {
              frameTree: {
                frame: { id: "owned", url: "https://example.com/" },
              },
            },
          }),
        );
        return;
      }
      messages.push(m);
      if (sent?.method === "Page.handleJavaScriptDialog")
        queueMicrotask(() =>
          connection.receive({
            kind: "result",
            generation: connection.generation,
            id: m.id,
            ...(opts.dialogAnswer === "error"
              ? { error: { code: -32602, message: "No dialog is showing" } }
              : { result: {} }),
          }),
        );
      if (
        (m.params as { method?: string } | undefined)?.method ===
        "Page.stopLoading"
      )
        queueMicrotask(() => {
          for (const command of messages.filter(
            (message) => message.method === "cdp",
          ))
            connection.receive({
              kind: "result",
              generation: connection.generation,
              id: command.id,
              result: {},
            });
        });
    },
    close() {},
  });
  const grant = crypto.randomUUID();
  connection.receive({
    kind: "offer",
    durationMinutes,
    generation: connection.generation,
    assignment: grant,
    scope: all ? { kind: "all" } : { kind: "agent", agentId: "agent" },
  });
  connection.receive({
    kind: "result",
    generation: connection.generation,
    id: messages.at(-1)!.id,
    result: {
      targetInfo: {
        targetId: "owned",
        type: "page",
        url: "https://example.com/",
      },
    },
  });
  await Promise.resolve();
  let calls = 0,
    retired = 0,
    background = false,
    sendOnClose = false,
    pageClosed = false;
  // A hang that only a ceiling or a fresh client ends lets the next action run
  // before the old one settles.
  // A dialog fixture holds no work.
  let settled =
    held === "hang" ||
    !!opts.hangTitle ||
    !!opts.hangClose ||
    opts.dialogAnswer !== undefined;
  let clients = 0;
  // The Playwright dialog listeners the session put on the page.
  const dialogListeners: ((dialog: unknown) => void)[] = [];
  let transport!: import("playwright-core").ConnectOverCDPTransport;
  let sessionId: unknown;
  const connect = spyOn(chromium, "connectOverCDP").mockImplementation(
    async (wire) => {
      const client = ++clients;
      transport = wire as import("playwright-core").ConnectOverCDPTransport;
      transport.onmessage = (message) => {
        const m = message as {
          method?: string;
          params?: { sessionId: string };
        };
        if (m.method === "Target.attachedToTarget")
          sessionId = m.params?.sessionId;
      };
      transport.send({
        id: 1,
        method: "Target.setAutoAttach",
        params: { autoAttach: true },
      });
      await Promise.resolve();
      // The bridge announces the tab once it has the main frame id.
      for (let i = 0; i < 50 && sessionId === undefined; i++)
        await Promise.resolve();
      const timeout = async () => {
        if (opts.failWith) throw opts.failWith;
        if (held === "hang") return new Promise<never>(() => {});
        if (held === true || held === "navigation")
          transport.send({
            id: 2,
            method:
              held === "navigation" ? "Page.navigate" : "Input.insertText",
            sessionId: sessionId as string,
            params:
              held === "navigation"
                ? { url: "https://example.com/next" }
                : { text: "fixture" },
          });
        await Bun.sleep(held === "watchdog" ? 1200 : 20);
        settled = true;
        throw Object.assign(new Error("fixture timeout"), {
          name: "TimeoutError",
        });
      };
      const mainFrame = {
        childFrames: () => [],
        isDetached: () => false,
        evaluate: async () => noPasswordFacts(),
        locator: () => ({
          innerText: async () => {
            calls++;
            expect(settled).toBe(true);
            return "fixture";
          },
        }),
      };
      const page = {
        on(name: string, listener: (dialog: unknown) => void) {
          if (name === "dialog") dialogListeners.push(listener);
        },
        off() {},
        close: async () => {
          pageClosed = true;
        },
        isClosed: () => pageClosed,
        // Another origin than the gotos', so a goto takes page.goto.
        url: () => "https://fixture.example/",
        title: () => {
          if (!opts.hangTitle || client !== 1)
            return Promise.resolve("Fixture");
          if (opts.titlePending)
            transport.send({
              id: 44,
              method: "Runtime.evaluate",
              sessionId: sessionId as string,
              params: { expression: "document.title" },
            });
          return new Promise<string>(() => {});
        },
        mainFrame: () => mainFrame,
        frames: () => [],
        // A field that fill does not type key by key (it takes the focus,
        // and the field check says no): one fill, the hook.
        locator: () => ({
          first: () => ({
            focus: async () => {},
            evaluate: async () => false,
            fill: timeout,
          }),
        }),
        goto: opts.gotoOk ? async () => null : timeout,
        click: async () => {
          calls++;
          expect(settled).toBe(true);
          if (background) {
            background = false;
            transport.send({
              id: 42,
              method: "Runtime.releaseObject",
              sessionId: sessionId as string,
              params: { objectId: "fixture" },
            });
          }
        },
      };
      return {
        contexts: () => [{ pages: () => [page], on() {} }],
        isConnected: () => true,
        on() {},
        close: async () => {
          retired++;
          if (opts.hangClose && client === 1)
            return new Promise<void>(() => {});
          // Cleanup that the old client sends while it closes.
          if (sendOnClose)
            transport.send({
              id: 43,
              method: "Runtime.releaseObject",
              sessionId: sessionId as string,
              params: { objectId: "fixture" },
            });
          transport.close();
        },
      } as unknown as Browser;
    },
  );
  return {
    sessions,
    connection,
    messages,
    screencasts,
    grant,
    allowed,
    store,
    service,
    pageClosed: () => pageClosed,
    openDialog: (dialog: unknown) => {
      // The session listens: Playwright's own auto-close does not run.
      expect(dialogListeners.length).toBeGreaterThan(0);
      for (const listener of dialogListeners) listener(dialog);
    },
    backgroundOnNextClick: () => {
      background = true;
    },
    sendOnNextClose: () => {
      sendOnClose = true;
    },
    closeTransport: () => transport.close(),
    // The fixture's held operation has finished.
    settled: () => settled,
    retired: () => retired,
    calls: () => calls,
    connect,
    stop: () => {
      sessions.stop();
      service.stop();
      // service.stop() closes only sockets, and this connection has none. Its
      // pending commands would otherwise time out 30 s later and log into
      // whatever test file runs then. close() logs one line of its own; keep
      // it out of the output. Not spyOn: a nested spy on a spied console.info
      // is the same mock, and its restore drops the outer spy's calls.
      const info = console.info;
      console.info = () => {};
      try {
        connection.close();
      } finally {
        console.info = info;
      }
      connect.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
