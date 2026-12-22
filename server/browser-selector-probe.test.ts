// Task dcf57ceb: a selector wait that timed out leaves the same call log on a
// page that never answered it and on one with no such element. The session
// asks the page once more before it says that nothing matches.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  chromium,
  errors,
  type Browser,
  type ConnectOverCDPTransport,
} from "playwright-core";
import { BrowserExtensionStore } from "./browser-extension-store";
import { BrowserExtensionService } from "./browser-extension-service";
import { ExtensionBrowserSessions } from "./browser-extension-session";
import { CLICK_REASON } from "./browser-input";

const origin = "chrome-extension://" + "a".repeat(32);
// Each action runs in its own tab, as its own agent, so that they run at once.
const ACTIONS = {
  click: { action: "click", selector: "#x" },
  fill: { action: "fill", selector: "#x", text: "text" },
  press: { action: "press", selector: "#x", key: "a" },
  select: { action: "select", selector: "#x", value: "a" },
  check: { action: "check", selector: "#x" },
  "click in a frame": { action: "click", selector: "#x", framePath: [0] },
  "text of a frame": { action: "text", selector: "#x", framePath: [0] },
} as const;
type Name = keyof typeof ACTIONS;
const names = Object.keys(ACTIONS) as Name[];
const FRAMED = names.filter((name) => "framePath" in ACTIONS[name]);

// What the page answers to a count of the selector. held: Chrome has the
// command and does not answer. stuck: Playwright waits with no command sent.
type Count = 0 | 1 | "held" | "stuck";

type Command = { id: number; assignment: string; params: unknown };
let dir: string;
let service: BrowserExtensionService;
let sessions: ExtensionBrowserSessions;
let diagnostics: ReturnType<typeof spyOn<Console, "info">>;
let connect: ReturnType<typeof spyOn<typeof chromium, "connectOverCDP">>;
let count: Count;
let clients: Map<string, number>;
let held: Command[];
let grants: Map<Name, string>;
let connection: ReturnType<BrowserExtensionService["bridge"]["connect"]>;

const unresolved = () =>
  new errors.TimeoutError(
    "Timeout 700ms exceeded.\nCall log:\n  - waiting for locator('#x')",
  );

// The first client's selector waits never resolve; a later one is fresh.
function fakeBrowser(
  tab: string,
  sessionId: string,
  transport: ConnectOverCDPTransport,
): Browser {
  const wait = async () => {
    throw unresolved();
  };
  const locator = (answer: () => Promise<number>) => ({
    first() {
      return this;
    },
    count: answer,
    waitFor: wait,
    evaluate: wait,
    isEnabled: wait,
    click: wait,
    press: wait,
    innerText: async () => "fixture",
  });
  const answer = (selector: string) => async (): Promise<number> => {
    // The password scan's own counts.
    if (selector !== "#x") return 0;
    if (count === "held")
      transport.send({
        id: 50,
        method: "Runtime.evaluate",
        sessionId,
        params: { expression: "count" },
      });
    return typeof count === "number" ? count : new Promise(() => {});
  };
  const child = {
    childFrames: () => [],
    isDetached: () => false,
    locator: (selector: string) => locator(answer(selector)),
  };
  const mainFrame = { ...child, childFrames: () => [child] };
  const page = {
    on() {},
    off() {},
    close: async () => {},
    isClosed: () => false,
    url: () => "https://example.com/",
    title: async () => "Fixture",
    mainFrame: () => mainFrame,
    frames: () => [],
    // The main page has no match for a selector meant for the frame.
    locator: (selector: string) =>
      locator(FRAMED.includes(tab as Name) ? async () => 0 : answer(selector)),
    click: wait,
    press: wait,
  };
  return {
    contexts: () => [{ pages: () => [page], on() {} }],
    isConnected: () => true,
    on() {},
    close: async () => transport.close(),
  } as unknown as Browser;
}

beforeEach(async () => {
  diagnostics = spyOn(console, "info").mockImplementation(() => {});
  dir = mkdtempSync(join(tmpdir(), "browser-selector-probe-"));
  clients = new Map();
  held = [];
  grants = new Map();
  const store = new BrowserExtensionStore(join(dir, "connections.json"));
  service = new BrowserExtensionService(store, {
    memberExists: () => true,
    mayUse: () => true,
  });
  sessions = new ExtensionBrowserSessions(
    service,
    () => "member",
    () => true,
    // Longer than the attach wait of a scoped read.
    () => 10_000,
    undefined,
    undefined,
    { gapMs: () => 0 },
    () => 200,
  );
  const { credential } = store.redeem(
    store.pair("member").code,
    origin,
    () => true,
  );
  connection = service.bridge.connect(credential, {
    send: (message) => {
      const m = message as Command & { method?: string };
      const cdp = m.params as { method?: string } | undefined;
      const tab = names.find((name) => grants.get(name) === m.assignment);
      if (cdp?.method === "Runtime.evaluate") {
        held.push(m);
        return;
      }
      if (m.id === undefined || !tab) return;
      queueMicrotask(() =>
        connection.receive({
          kind: "result",
          generation: connection.generation,
          id: m.id,
          result:
            m.method === "attach"
              ? {
                  targetInfo: {
                    targetId: tab,
                    type: "page",
                    url: "https://example.com/",
                  },
                }
              : cdp?.method === "Page.getFrameTree"
                ? {
                    frameTree: {
                      frame: { id: tab, url: "https://example.com/" },
                    },
                  }
                : {},
        }),
      );
    },
    close() {},
  });
  for (const name of names) {
    const grant = crypto.randomUUID();
    grants.set(name, grant);
    connection.receive({
      kind: "offer",
      durationMinutes: 0,
      generation: connection.generation,
      assignment: grant,
      scope: { kind: "agent", agentId: name },
    });
  }
  while (names.some((name) => !connection.offered(name))) await Bun.sleep(1);
  connect = spyOn(chromium, "connectOverCDP").mockImplementation(
    async (wire) => {
      const transport = wire as ConnectOverCDPTransport;
      const attached = Promise.withResolvers<[string, string]>();
      transport.onmessage = (message) => {
        const m = message as {
          method?: string;
          params?: { sessionId: string; targetInfo: { targetId: string } };
        };
        if (m.method === "Target.attachedToTarget")
          attached.resolve([
            m.params!.targetInfo.targetId,
            m.params!.sessionId,
          ]);
      };
      transport.send({
        id: 1,
        method: "Target.setAutoAttach",
        params: { autoAttach: true },
      });
      const [tab, sessionId] = await attached.promise;
      clients.set(tab, (clients.get(tab) ?? 0) + 1);
      return fakeBrowser(tab, sessionId, transport);
    },
  );
});

afterEach(() => {
  sessions.stop();
  service.stop();
  connection.close();
  connect.mockRestore();
  diagnostics.mockRestore();
  rmSync(dir, { recursive: true, force: true });
});

const runAll = async () =>
  Object.fromEntries(
    await Promise.all(
      names.map(async (name) => {
        const result = await sessions.run(name, ACTIONS[name]);
        const error = result.ok ? "" : result.error;
        return [
          name,
          {
            code: result.ok ? "ok" : result.code,
            reason: error.includes(CLICK_REASON.missing)
              ? "missing"
              : error.includes(CLICK_REASON.unanswered)
                ? "unanswered"
                : error,
          },
        ] as const;
      }),
    ),
  );
const each = <T>(value: T) =>
  Object.fromEntries(names.map((name) => [name, value]));
// The grants whose client was retired, by the cause.
const retired = () =>
  diagnostics.mock.calls
    .map((call) => String(call[0]))
    .filter((line) => line.startsWith("[browser-extension] "))
    .map((line) => JSON.parse(line.slice("[browser-extension] ".length)))
    .filter((line) => line.reason === "client_retired")
    .map((line) => ({
      tab: names.find((name) => grants.get(name) === line.assignment)!,
      cause: line.cause as string,
    }))
    .sort((a, b) => names.indexOf(a.tab) - names.indexOf(b.tab));
// A plain read of each tab, and the clients each tab has had by then.
const readAfter = async () =>
  Object.fromEntries(
    await Promise.all(
      names.map(async (name) => {
        const read = await sessions.run(name, { action: "text" });
        return [
          name,
          { read: read.ok ? "ok" : read.error, clients: clients.get(name) },
        ] as const;
      }),
    ),
  );

test("an action whose selector the page counts as absent names the missing element", async () => {
  count = 0;
  expect(await runAll()).toEqual(
    each({ code: "action_failed", reason: "missing" }),
  );
  expect(retired()).toEqual([]);
  expect(await readAfter()).toEqual(each({ read: "ok", clients: 1 }));
});

test("an action whose selector matches only after its wait does not call the element missing", async () => {
  count = 1;
  expect(await runAll()).toEqual(
    each({ code: "action_failed", reason: "unanswered" }),
  );
  expect(retired()).toEqual([]);
  expect(await readAfter()).toEqual(each({ read: "ok", clients: 1 }));
});

test("an action on a busy page says that the page did not answer, and its client goes on once the page answers", async () => {
  count = "held";
  expect(await runAll()).toEqual(
    each({ code: "action_failed", reason: "unanswered" }),
  );
  expect(held).toHaveLength(names.length);
  expect(retired()).toEqual([]);
  // The page is free again.
  for (const { id } of held)
    connection.receive({
      kind: "result",
      generation: connection.generation,
      id,
      result: {},
    });
  expect(await readAfter()).toEqual(each({ read: "ok", clients: 1 }));
}, 15_000);

// Playwright without a script context for the page waits forever, and so would
// the second try on the same client (task 6950c897).
test("an action on a page that Playwright waits for with no command in flight gets a fresh client for the next try", async () => {
  count = "stuck";
  expect(await runAll()).toEqual(
    each({ code: "action_failed", reason: "unanswered" }),
  );
  expect(retired()).toEqual(
    names.map((tab) => ({ tab, cause: "page_unanswered" })),
  );
  expect(await readAfter()).toEqual(each({ read: "ok", clients: 2 }));
}, 15_000);
