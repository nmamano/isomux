// Task 9a36ee35: what an input whose page gave no answer to the password read
// leaves for the actions after it, through the real session, transport and
// bridge. Playwright and Chrome are stand-ins. The states of the read itself
// are in browser-passwords.test.ts.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { EventEmitter } from "node:events";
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
import {
  BOTH_MASKED,
  clientClosed,
  PASSWORD_MASKED,
  PasswordDocument,
  shownIn,
} from "./test-support/password-frame-fixture";

const origin = "chrome-extension://" + "a".repeat(32);
const INPUT_MS = 1000;

let dir: string;
let service: BrowserExtensionService;
let sessions: ExtensionBrowserSessions;
let connection: ReturnType<BrowserExtensionService["bridge"]["connect"]>;
let connect: ReturnType<typeof spyOn<typeof chromium, "connectOverCDP">>;
let diagnostics: ReturnType<typeof spyOn<Console, "info">>;
// The tab's document as the current client sees it.
let root: PasswordDocument;
let clients: number;
// Input commands that reached Chrome, by event type.
let inputs: string[];
// What the page does at a click, once its command got an answer.
let onClick: (page: FakePage) => void;
// Set: Playwright gives up this long after it sent the click.
let clickTimeout: number | undefined;

class FakePage extends EventEmitter {
  constructor(
    readonly document: PasswordDocument,
    readonly send: (method: string, params: object) => Promise<void>,
    readonly context: EventEmitter,
  ) {
    super();
  }
  isClosed = () => false;
  url = () => "https://example.com/";
  title = async () => "Fixture";
  mainFrame = () => this.document.frame;
  frames = () => [this.document.frame];
  opener = async () => null;
  close = async () => {};
  async click() {
    const sent = this.send("Input.dispatchMouseEvent", { type: "mouseMoved" });
    if (clickTimeout !== undefined) {
      sent.catch(() => {});
      await Bun.sleep(clickTimeout);
      throw new errors.TimeoutError("Timeout exceeded.");
    }
    await sent;
    onClick(this);
  }
}

async function offer() {
  connection.receive({
    kind: "offer",
    durationMinutes: 0,
    generation: connection.generation,
    assignment: crypto.randomUUID(),
    scope: { kind: "agent", agentId: "agent" },
  });
  while (!connection.offered("agent")) await Bun.sleep(1);
}
const act = (body: object) => sessions.run("agent", body);
const click = () => act({ action: "click", selector: "#eye" });
const seen = async () => {
  const result = await act({ action: "snapshot" });
  expect(result).toMatchObject({ ok: true });
  return shownIn((result as { snapshot: string }).snapshot);
};
// The client goes, and Playwright rejects its reads.
const retire = async () => {
  connection.retireClient(connection.offered("agent")!, "test");
  for (const read of root.waiting.splice(0)) read.fail(clientClosed());
  root = root.forNextClient();
  await Bun.sleep(0);
};

beforeEach(async () => {
  diagnostics = spyOn(console, "info").mockImplementation(() => {});
  dir = mkdtempSync(join(tmpdir(), "browser-password-input-"));
  root = new PasswordDocument(100);
  clients = 0;
  inputs = [];
  onClick = (page) => page.document.show();
  clickTimeout = undefined;
  const store = new BrowserExtensionStore(join(dir, "connections.json"));
  service = new BrowserExtensionService(store, {
    memberExists: () => true,
    mayUse: () => true,
  });
  sessions = new ExtensionBrowserSessions(
    service,
    () => "member",
    () => true,
    () => 10_000,
    undefined,
    undefined,
    { gapMs: () => 0 },
    () => 200,
    () => 20,
    () => INPUT_MS,
  );
  const { credential } = store.redeem(
    store.pair("member").code,
    origin,
    () => true,
  );
  connection = service.bridge.connect(credential, {
    send: (message) => {
      if (message.kind !== "command") return;
      const cdp = message.params as {
        method?: string;
        params?: { type?: string };
      };
      if (cdp?.method?.startsWith("Input.")) inputs.push(cdp.params!.type!);
      queueMicrotask(() =>
        connection.receive({
          kind: "result",
          generation: connection.generation,
          id: message.id,
          result:
            message.method === "attach"
              ? {
                  targetInfo: {
                    targetId: "chrome-tab",
                    type: "page",
                    url: "https://example.com/",
                  },
                }
              : {},
        }),
      );
    },
    close() {},
  });
  connect = spyOn(chromium, "connectOverCDP").mockImplementation(
    async (wire) => {
      clients++;
      const transport = wire as ConnectOverCDPTransport;
      const attached = Promise.withResolvers<string>();
      const answers = new Map<number, (message: { error?: unknown }) => void>();
      transport.onmessage = (message) => {
        const m = message as {
          id?: number;
          error?: unknown;
          method?: string;
          params?: { sessionId: string };
        };
        if (m.method === "Target.attachedToTarget")
          attached.resolve(m.params!.sessionId);
        if (m.id !== undefined) answers.get(m.id)?.(m);
      };
      transport.send({
        id: 1,
        method: "Target.setAutoAttach",
        params: { autoAttach: true },
      });
      const sessionId = await attached.promise;
      let id = 1;
      const send = (method: string, params: object) =>
        new Promise<void>((resolve, reject) => {
          answers.set(++id, (m) =>
            m.error ? reject(new Error("Protocol error")) : resolve(),
          );
          transport.send({ id, method, sessionId, params });
        });
      const context = new EventEmitter();
      const page = new FakePage(root, send, context);
      return Object.assign(new EventEmitter(), {
        contexts: () => [Object.assign(context, { pages: () => [page] })],
        isConnected: () => true,
        close: async () => transport.close(),
      }) as unknown as Browser;
    },
  );
  await offer();
});

afterEach(() => {
  sessions.stop();
  service.stop();
  connection.close();
  connect.mockRestore();
  diagnostics.mockRestore();
  rmSync(dir, { recursive: true, force: true });
});

test("a click that times out while its input waits for the read sends nothing, then or during the next action", async () => {
  root.answer = "never";
  clickTimeout = 20;
  const timedOut = await click();
  expect(timedOut).toMatchObject({ ok: false, code: "action_timeout" });
  // The input still waits: the next action does not overtake it.
  expect(await act({ action: "snapshot" })).toMatchObject({
    ok: false,
    code: "action_timeout",
  });
  root.answer = "at once";
  const deadline = Date.now() + 5 * INPUT_MS;
  let next = await act({ action: "snapshot" });
  while (!next.ok && Date.now() < deadline) {
    await Bun.sleep(20);
    next = await act({ action: "snapshot" });
  }
  expect(next).toMatchObject({ ok: true });
  await Bun.sleep(50);
  expect(inputs).toEqual([]);
  // The next click's input goes out.
  clickTimeout = undefined;
  expect(await click()).toMatchObject({ ok: true });
  expect(inputs).toEqual(["mouseMoved"]);
});

test("a tab that the member offers again keeps its unanswered page masked", async () => {
  root.answer = "never";
  expect(await click()).toMatchObject({ ok: true });
  expect(root.type).toBe("text");
  await retire();
  const first = connection.offered("agent");
  expect(await act({ action: "close" })).toMatchObject({ ok: true });
  await offer();
  expect(connection.offered("agent")).not.toBe(first);
  expect(await seen()).toEqual(BOTH_MASKED);
  expect(clients).toBe(2);
});

test("a popup that answers after the click does not clear the page that opened it", async () => {
  root.answer = "never";
  const popup = new PasswordDocument(200);
  onClick = (page) => {
    page.document.show();
    page.context.emit("page", new FakePage(popup, page.send, page.context));
  };
  expect(await click()).toMatchObject({ ok: true });
  // The condition: the scan after the click read the popup.
  expect(popup.reads).toBeGreaterThan(0);
  await seen();
  // The popup is gone, and the next client sees the opener.
  await retire();
  expect(await seen()).toEqual(BOTH_MASKED);
  expect(clients).toBe(2);
});

test("a page that answers before the click keeps its text fields readable", async () => {
  // Later than the scan waits, sooner than the read before an input.
  root.answer = 100;
  expect(await click()).toMatchObject({ ok: true });
  expect(inputs).toEqual(["mouseMoved"]);
  root.answer = "at once";
  expect(await seen()).toEqual(PASSWORD_MASKED);
});
