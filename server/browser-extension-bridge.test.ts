import { describe, test, expect, spyOn } from "bun:test";
import {
  BrowserExtensionBridge,
  browserCredentialHash,
  FENCE_CEILING_MS,
  LIFT_LINGER_MS,
} from "./browser-extension-bridge";
import {
  BROWSER_REATTACH_MS,
  browserSocketURL,
  EXTENSION_MAX_BYTES,
  fields,
  type Fields,
} from "../shared/browser-extension-protocol";

function peer() {
  return {
    messages: [] as Fields[],
    closed: false,
    send(message: Fields) {
      this.messages.push(message);
    },
    close() {
      this.closed = true;
    },
  };
}
async function harness(
  retainGrant = false,
  clock?: ConstructorParameters<typeof BrowserExtensionBridge>[1],
) {
  let authorized = true;
  const credential = "test-browser-credential";
  const extension = peer();
  const bridge = new BrowserExtensionBridge(
    {
      memberForCredentialHash: (hash) =>
        hash === browserCredentialHash(credential) && authorized
          ? "member"
          : undefined,
      mayUse: (member, agent) =>
        authorized &&
        member === "member" &&
        ["agent", "other-agent"].includes(agent),
    },
    clock,
  );
  const connection = bridge.connect(credential, extension);
  const client = peer();
  await offer(connection, extension.messages, "agent", "owned");
  const agent = connection.assign("agent", client, retainGrant);
  return {
    bridge,
    connection,
    client,
    agent,
    extension,
    credential,
    revoke: () => {
      authorized = false;
    },
  };
}
async function offer(
  connection: import("./browser-extension-bridge").ExtensionConnection,
  messages: Fields[],
  agent: string,
  targetId: string,
  url = "https://example.com/",
) {
  const assignment = crypto.randomUUID();
  connection.receive({
    kind: "offer",
    durationMinutes: 0,
    generation: connection.generation,
    assignment,
    scope: { kind: "agent", agentId: agent },
  });
  const command = messages.at(-1)!;
  connection.receive({
    kind: "result",
    generation: connection.generation,
    id: command.id,
    result: {
      targetInfo: { targetId, type: "page", url },
    },
  });
  await Promise.resolve();
  return assignment;
}
// The tab's Page.getFrameTree command that the bridge sends, once it is sent.
async function frameTreeCommand(extension: Fields[], from = 0) {
  for (let i = 0; i < 50; i++) {
    const sent = extension
      .slice(from)
      .find(
        (m) =>
          m.kind === "command" &&
          m.method === "cdp" &&
          fields(m.params).method === "Page.getFrameTree",
      );
    if (sent) return sent;
    await Promise.resolve();
  }
  throw new Error("Page.getFrameTree did not reach the extension");
}
// Chrome's frame tree of the tab: its main frame id, or an error.
function answerFrameTree(
  connection: import("./browser-extension-bridge").ExtensionConnection,
  command: Fields,
  mainFrame: string | { error: string },
  url = "https://example.com/",
) {
  connection.receive({
    kind: "result",
    generation: connection.generation,
    id: command.id,
    ...(typeof mainFrame === "string"
      ? {
          result: {
            frameTree: {
              frame: {
                id: mainFrame,
                loaderId: "loader",
                url,
                securityOrigin: new URL(url).origin,
                mimeType: "text/html",
              },
            },
          },
        }
      : { error: { code: -32000, message: mainFrame.error } }),
  });
}
// Playwright's first command on the browser session. Chrome announces the
// tab only once the bridge has its main frame id, which this answers. The
// main frame id of a tab Chrome did not activate from a prerender is its
// target id.
async function autoAttachBrowser(
  connection: import("./browser-extension-bridge").ExtensionConnection,
  extension: Fields[],
  agent: { receive(message: unknown): Promise<void> },
  mainFrame: string | { error: string },
  id = 1,
  url?: string,
) {
  const from = extension.length;
  let settled = false;
  const work = agent
    .receive({
      id,
      method: "Target.setAutoAttach",
      params: { autoAttach: true },
    })
    .finally(() => {
      settled = true;
    });
  for (let i = 0; i < 50 && !settled; i++) {
    const sent = extension
      .slice(from)
      .find(
        (m) =>
          m.kind === "command" &&
          m.method === "cdp" &&
          fields(m.params).method === "Page.getFrameTree",
      );
    if (sent) {
      answerFrameTree(connection, sent, mainFrame, url);
      break;
    }
    await Promise.resolve();
  }
  await work;
}
// The CDP commands sent for a client's actions: all but the frame tree that
// the bridge reads when a client connects and the screencasts that keep the
// page drawing.
function actionCommands(extension: Fields[]) {
  return extension.filter(
    (m) =>
      m.method === "cdp" &&
      ![
        "Page.getFrameTree",
        "Page.startScreencast",
        "Page.stopScreencast",
      ].includes(fields(m.params).method as string),
  );
}
async function create(
  h: Awaited<ReturnType<typeof harness>>,
  mainFrame: string | { error: string } = "owned",
) {
  await autoAttachBrowser(
    h.connection,
    h.extension.messages,
    h.agent,
    mainFrame,
  );
  const attached = h.client.messages.find(
    (msg) => msg.method === "Target.attachedToTarget",
  )!;
  return {
    sessionId: fields(attached.params).sessionId,
    assignment: h.connection.offered("agent")!,
  };
}

// A second offered tab, "other-owned", with its own agent client attached.
async function secondTab(h: Awaited<ReturnType<typeof harness>>) {
  const assignment = await offer(
    h.connection,
    h.extension.messages,
    "other-agent",
    "other-owned",
  );
  const client = peer();
  const agent = h.connection.assign("other-agent", client);
  await autoAttachBrowser(
    h.connection,
    h.extension.messages,
    agent,
    "other-owned",
  );
  const attached = client.messages.find(
    (msg) => msg.method === "Target.attachedToTarget",
  )!;
  return {
    assignment,
    client,
    agent,
    sessionId: fields(attached.params).sessionId,
  };
}
// The [browser-extension] lines logged while run() runs.
async function bridgeLog(run: () => unknown) {
  const lines: Fields[] = [];
  const info = spyOn(console, "info").mockImplementation((text) => {
    const line = String(text);
    if (line.startsWith("[browser-extension] "))
      lines.push(JSON.parse(line.slice("[browser-extension] ".length)));
  });
  try {
    await run();
  } finally {
    info.mockRestore();
  }
  return lines;
}

describe("browser extension isolation", () => {
  test("structural transport URL checks", () => {
    for (const url of [
      "ws://127.0.0.1:123/extension",
      "ws://[::1]/extension",
      "ws://localhost/extension",
      "wss://office.example/extension",
    ])
      expect(browserSocketURL(url)).toBe(url);
    for (const url of [
      "ws://office.example/extension",
      "ws://127.0.0.1.evil.test/",
      "https://office.example/",
      "file:///tmp/x",
      "wss://user:secret@office.example/",
      "wss://office.example/?credential=x",
      "wss://office.example/#x",
    ])
      expect(() => browserSocketURL(url)).toThrow();
  });
  test("credential and member authorization gate assignment", async () => {
    const h = await harness();
    expect(() => h.bridge.connect("wrong", peer())).toThrow();
    expect(() => h.connection.assign("foreign-agent", peer())).toThrow();
    expect(() => h.connection.assign("agent", peer())).toThrow();
    h.connection.close();
  });
  test("target discovery filters and profile commands never leave the adapter", async () => {
    const h = await harness();
    const { sessionId } = await create(h);
    const before = h.extension.messages.length;
    await h.agent.receive({ id: 2, method: "Target.getTargets" });
    expect(fields(h.client.messages.at(-1)!.result).targetInfos).toEqual([
      { targetId: "owned", type: "page", url: "https://example.com/" },
    ]);
    const rejected = [
      { method: "Target.createTarget", params: { url: "about:blank" } },
      { method: "Target.getTargetInfo", params: { targetId: "foreign" } },
      { method: "Target.attachToTarget", params: { targetId: "foreign" } },
      { method: "Target.createBrowserContext" },
      { method: "Storage.getCookies" },
      { method: "Browser.close" },
      { method: "Runtime.evaluate", sessionId: "foreign" },
      { method: "Network.getAllCookies", sessionId },
      { method: "Storage.clearDataForOrigin", sessionId },
      { method: "Target.getTargets", sessionId },
    ];
    for (const command of rejected) {
      await h.agent.receive({ id: 3, ...command });
      expect(h.client.messages.at(-1)!.error).toBeDefined();
    }
    expect(h.extension.messages.length).toBe(before);
    h.connection.close();
  });
  test("cross-agent session and event routing stays assigned", async () => {
    const h = await harness();
    const { sessionId, assignment } = await create(h);
    const other = peer();
    await offer(
      h.connection,
      h.extension.messages,
      "other-agent",
      "other-owned",
    );
    const otherAgent = h.connection.assign("other-agent", other);
    await otherAgent.receive({ id: 1, method: "Runtime.evaluate", sessionId });
    expect(other.messages.at(-1)!.error).toBeDefined();
    const count = h.client.messages.length;
    h.connection.receive({
      kind: "event",
      generation: h.connection.generation,
      assignment: "foreign",
      method: "Runtime.consoleAPICalled",
      params: {},
    });
    h.connection.receive({
      kind: "event",
      generation: h.connection.generation,
      assignment,
      sessionId: "foreign",
      method: "Runtime.consoleAPICalled",
      params: {},
    });
    expect(h.client.messages.length).toBe(count);
    h.connection.close();
  });
  test("frame owner lookup uses only the authorized page session", async () => {
    const h = await harness();
    try {
      const { sessionId } = await create(h);
      const before = h.extension.messages.length;
      for (const command of [
        { sessionId: "foreign", params: { frameId: "child" } },
        { sessionId, params: { frameId: "child", targetId: "foreign" } },
        { sessionId, params: { frameId: "" } },
        { sessionId, params: {} },
      ]) {
        await h.agent.receive({
          id: 41,
          method: "DOM.getFrameOwner",
          ...command,
        });
        expect(h.client.messages.at(-1)!.error).toBeDefined();
      }
      expect(h.extension.messages).toHaveLength(before);
      h.connection.receive({
        kind: "event",
        generation: h.connection.generation,
        assignment: h.connection.offered("agent"),
        method: "Target.attachedToTarget",
        params: {
          sessionId: "child-session",
          targetInfo: { targetId: "child-target", type: "iframe" },
        },
      });
      for (const ownedSession of [sessionId, "child-session"]) {
        const work = h.agent.receive({
          id: 42,
          method: "DOM.getFrameOwner",
          sessionId: ownedSession,
          params: { frameId: "child" },
        });
        const command = h.extension.messages.at(-1)!;
        expect(command.method).toBe("cdp");
        h.connection.receive({
          kind: "result",
          generation: h.connection.generation,
          id: command.id,
          result: { backendNodeId: 7 },
        });
        await work;
        expect(h.client.messages.at(-1)!.result).toEqual({ backendNodeId: 7 });
      }
      h.revoke();
      await h.agent.receive({
        id: 43,
        method: "DOM.getFrameOwner",
        sessionId,
        params: { frameId: "child" },
      });
      expect(h.client.closed).toBe(true);
      expect(actionCommands(h.extension.messages)).toHaveLength(2);
    } finally {
      h.connection.close();
    }
  });
  test("frame lookup cannot admit a non-iframe target as a child", async () => {
    const h = await harness();
    try {
      const { assignment } = await create(h);
      h.connection.receive({
        kind: "event",
        generation: h.connection.generation,
        assignment,
        method: "Target.attachedToTarget",
        params: {
          sessionId: "fake-child",
          targetInfo: { targetId: "foreign-page", type: "page" },
        },
      });
      expect(h.client.closed).toBe(true);
      expect(h.connection.offered("agent")).toBeUndefined();
    } finally {
      h.connection.close();
    }
  });
  test("disconnect rejects pending work and old generations cannot replay", async () => {
    const h = await harness();
    const { sessionId } = await create(h);
    const work = h.agent.receive({
      id: 5,
      method: "Runtime.evaluate",
      sessionId,
      params: { expression: "sideEffect()" },
    });
    const sent = h.extension.messages.at(-1)!;
    expect(sent.method).toBe("cdp");
    h.connection.close();
    await work;
    expect(h.client.closed).toBe(true);
    const count = h.extension.messages.length;
    await h.agent.receive({
      id: 6,
      method: "Runtime.evaluate",
      sessionId,
      params: {},
    });
    expect(h.extension.messages.length).toBe(count);
    const nextPeer = peer();
    const fresh = h.bridge.connect(h.credential, nextPeer);
    const assignment = crypto.randomUUID();
    fresh.receive({
      kind: "offer",
      durationMinutes: 0,
      generation: fresh.generation,
      assignment,
      scope: { kind: "agent", agentId: "agent" },
    });
    const freshSent = nextPeer.messages.at(-1)!;
    fresh.receive({
      kind: "result",
      generation: h.connection.generation,
      id: freshSent.id,
      result: {
        targetInfo: {
          targetId: "old",
          type: "page",
          url: "https://example.com/",
        },
      },
    });
    await Promise.resolve();
    expect(fresh.offered("agent")).toBeUndefined();
    expect(() => fresh.assign("agent", peer())).toThrow();
    expect(
      nextPeer.messages.filter((msg) => msg.method === "cdp"),
    ).toHaveLength(0);
    fresh.close();
  });
  test("authorization is rechecked before dispatch", async () => {
    const h = await harness();
    const { sessionId } = await create(h);
    h.revoke();
    await h.agent.receive({ id: 8, method: "Runtime.evaluate", sessionId });
    expect(h.client.closed).toBe(true);
    expect(h.extension.messages.at(-1)!.method).toBe("detach");
    h.connection.close();
  });
  test("release and malformed responses settle in-flight work", async () => {
    for (const action of ["release", "malformed"]) {
      const h = await harness();
      const { sessionId } = await create(h);
      const work = h.agent.receive({
        id: 5,
        method: "Runtime.evaluate",
        sessionId,
        params: {},
      });
      if (action === "release") h.agent.close();
      else
        h.connection.receive({
          kind: "result",
          generation: h.connection.generation,
          id: h.extension.messages.at(-1)!.id,
          result: null,
        });
      await work;
      expect(h.client.closed).toBe(true);
      h.connection.close();
    }
  });
  // Task f63edd81: the refused event ends only the grant that sent it. It
  // used to end the whole browser connection.
  for (const [claim, targetId] of [
    ["its own", "owned"],
    ["another assignment's", "other-owned"],
  ])
    test(`a child target cannot claim ${claim} target; only its grant ends`, async () => {
      const h = await harness();
      const { assignment } = await create(h);
      const second = await secondTab(h);
      const lines = await bridgeLog(() =>
        h.connection.receive({
          kind: "event",
          generation: h.connection.generation,
          assignment,
          method: "Target.attachedToTarget",
          params: {
            sessionId: "child",
            targetInfo: { targetId, type: "iframe" },
          },
        }),
      );
      // The other tab and the browser connection stay.
      expect(h.extension.closed).toBe(false);
      expect(second.client.closed).toBe(false);
      expect(h.connection.offered("other-agent")).toBe(second.assignment);
      expect(lines.some((l) => l.assignment === second.assignment)).toBe(false);
      expect(h.client.closed).toBe(true);
      expect(h.connection.offered("agent")).toBeUndefined();
      expect(
        lines.find(
          (l) => l.reason === "grant_released" && l.assignment === assignment,
        )!.cause,
      ).toBeString();
      // A message that names no grant still ends the connection.
      h.connection.receive({
        kind: "event",
        generation: h.connection.generation,
        method: "Runtime.consoleAPICalled",
        params: {},
      });
      expect(h.extension.closed).toBe(true);
      expect(second.client.closed).toBe(true);
    });
});

test("owned popup chain is visible only to its assignment and rejects a foreign opener", async () => {
  const h = await harness();
  const { assignment } = await create(h);
  const other = peer();
  await offer(h.connection, h.extension.messages, "other-agent", "other-owned");
  const otherAssignment = h.connection.assign("other-agent", other);
  h.connection.receive({
    kind: "event",
    generation: h.connection.generation,
    assignment,
    method: "popup",
    params: {
      sessionId: "popup-session",
      targetInfo: { type: "page", targetId: "popup", openerId: "owned" },
    },
  });
  expect(
    h.client.messages.some(
      (m) =>
        m.method === "Target.attachedToTarget" &&
        fields(m.params).sessionId === "popup-session",
    ),
  ).toBe(true);
  await otherAssignment.receive({
    id: 20,
    method: "Target.getTargets",
    params: {},
  });
  expect(fields(other.messages.at(-1)!.result).targetInfos).toEqual([
    { targetId: "other-owned", type: "page", url: "https://example.com/" },
  ]);
  h.connection.receive({
    kind: "event",
    generation: h.connection.generation,
    assignment,
    method: "popupDetached",
    params: { sessionId: "popup-session" },
  });
  expect(h.client.messages.at(-1)!.method).toBe("Target.detachedFromTarget");
  h.connection.receive({
    kind: "event",
    generation: h.connection.generation,
    assignment,
    method: "popup",
    params: {
      sessionId: "foreign-session",
      targetInfo: {
        type: "page",
        targetId: "foreign-popup",
        openerId: "foreign-tab",
      },
    },
  });
  // Task f63edd81: the refused popup ends its own grant, not the connection
  // or the other agent's tab.
  expect(h.extension.closed).toBe(false);
  expect(h.client.closed).toBe(true);
  expect(h.connection.offered("agent")).toBeUndefined();
  expect(other.closed).toBe(false);
  expect(
    h.client.messages.some(
      (m) =>
        m.method === "Target.attachedToTarget" &&
        fields(m.params).sessionId === "foreign-session",
    ),
  ).toBe(false);
});

test("active authorization loss rejects pending work before a result is delivered", async () => {
  const h = await harness();
  const { sessionId } = await create(h);
  const work = h.agent.receive({
    id: 4,
    sessionId,
    method: "Runtime.evaluate",
    params: { expression: "1" },
  });
  const sent = h.extension.messages.at(-1)!;
  expect(sent.method).toBe("cdp");
  h.revoke();
  h.connection.revalidate();
  expect(h.client.closed).toBe(true);
  h.connection.receive({
    kind: "result",
    generation: h.connection.generation,
    id: sent.id,
    result: { result: { value: 1 } },
  });
  await work;
  expect(
    h.client.messages.some((message) => message.id === 4 && message.result),
  ).toBe(false);
  h.connection.close();
});

for (const outcome of [
  "off",
  "access",
  "error",
  "invalid-target",
  "disconnect",
] as const) {
  test(`provisional offer cannot bind after ${outcome}`, async () => {
    const h = await harness();
    h.connection.revoke("agent");
    const assignment = crypto.randomUUID();
    h.connection.receive({
      kind: "offer",
      durationMinutes: 0,
      generation: h.connection.generation,
      assignment,
      scope: { kind: "agent", agentId: "agent" },
    });
    const pending = h.extension.messages.at(-1)!;
    expect(pending.method).toBe("attach");
    expect(() => h.connection.assign("agent", peer())).toThrow();
    if (outcome === "off")
      h.connection.receive({
        kind: "event",
        generation: h.connection.generation,
        assignment,
        method: "detached",
        params: {},
      });
    if (outcome === "access") h.revoke();
    if (outcome === "disconnect") h.connection.close();
    h.connection.receive({
      kind: "result",
      generation: h.connection.generation,
      id: pending.id,
      ...(outcome === "error"
        ? { error: true }
        : {
            result: {
              targetInfo: {
                type: "page",
                targetId: "late",
                url:
                  outcome === "invalid-target"
                    ? "chrome://settings"
                    : "https://example.com/",
              },
            },
          }),
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(h.connection.offered("agent")).toBeUndefined();
    expect(() => h.connection.assign("agent", peer())).toThrow();
    h.connection.close();
  });
}

test("offer rechecks access and reserves one agent before attachment completes", async () => {
  const h = await harness();
  h.connection.revoke("agent");
  const send = (agent: string) =>
    h.connection.receive({
      kind: "offer",
      durationMinutes: 0,
      generation: h.connection.generation,
      assignment: crypto.randomUUID(),
      scope: { kind: "agent", agentId: agent },
    });
  send("foreign-agent");
  expect(h.extension.messages.at(-1)!.error).toBe(true);
  send("agent");
  const count = h.extension.messages.filter(
    (m) => m.method === "attach",
  ).length;
  send("agent");
  expect(h.extension.messages.at(-1)!.error).toBe(true);
  expect(
    h.extension.messages.filter((m) => m.method === "attach"),
  ).toHaveLength(count);
  h.connection.close();
});

function expiryHarness() {
  let now = 1_800_000_000_000;
  const timers: Array<{
    callback: () => void;
    at: number;
    cancelled: boolean;
  }> = [];
  const extension = peer();
  const bridge = new BrowserExtensionBridge(
    {
      memberForCredentialHash: () => "member",
      mayUse: () => true,
      memberDisplay: () => ({ id: "member", name: "Member" }),
      agentDisplay: (id) => ({ id, name: id }),
      agents: () => ["agent"],
    },
    {
      now: () => now,
      schedule: (callback, delayMs) => {
        const timer = { callback, at: now + delayMs, cancelled: false };
        timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
    },
  );
  const connection = bridge.connect("credential", extension);
  const start = (
    durationMinutes: unknown,
    assignment = crypto.randomUUID(),
  ) => {
    connection.receive({
      kind: "offer",
      generation: connection.generation,
      assignment,
      scope: { kind: "agent", agentId: "agent" },
      durationMinutes,
    });
    return assignment;
  };
  let target = "";
  const accept = async () => {
    const attach = extension.messages.findLast((m) => m.method === "attach")!;
    target = crypto.randomUUID();
    connection.receive({
      kind: "result",
      generation: connection.generation,
      id: attach.id,
      result: {
        targetInfo: {
          targetId: target,
          type: "page",
          url: "https://example.com/",
        },
      },
    });
    await Promise.resolve();
    return extension.messages.findLast((m) => m.kind === "offered")!;
  };
  return {
    connection,
    extension,
    timers,
    start,
    accept,
    target: () => target,
    now: () => now,
    advance: (ms: number, fire = true) => {
      now += ms;
      if (fire)
        for (const timer of [...timers])
          if (!timer.cancelled && timer.at <= now) timer.callback();
    },
  };
}

test("grant deadline starts after attachment, expires before any action and cannot revoke a replacement", async () => {
  const h = expiryHarness();
  try {
    const original = h.start(15);
    h.advance(5 * 60_000);
    expect(h.timers).toHaveLength(0);
    const ack = await h.accept();
    expect(ack).toMatchObject({
      assignment: original,
      durationMinutes: 15,
      expiresAt: h.now() + 15 * 60_000,
    });
    expect(h.connection.offered("agent")).toBe(original);
    expect(h.timers).toHaveLength(1);
    const oldTimer = h.timers[0];
    h.advance(15 * 60_000);
    expect(h.connection.offered("agent")).toBeUndefined();
    expect(h.extension.messages).toContainEqual(
      expect.objectContaining({ method: "detach", assignment: original }),
    );
    expect(oldTimer.cancelled).toBe(true);
    const replacement = h.start(0);
    await h.accept();
    expect(replacement).not.toBe(original);
    expect(h.connection.offered("agent")).toBe(replacement);
    oldTimer.callback();
    h.advance(4 * 60 * 60_000);
    expect(h.connection.offered("agent")).toBe(replacement);
    expect(h.timers).toHaveLength(1);
    expect(
      h.extension.messages.findLast((m) => m.kind === "metadata")?.assignments,
    ).toMatchObject([{ id: replacement, durationMinutes: 0, expiresAt: null }]);
  } finally {
    h.connection.close();
  }
});

test("actions do not extend a grant; deadline interrupts held commands without replay", async () => {
  const h = expiryHarness();
  try {
    const id = h.start(60);
    const ack = await h.accept();
    const client = peer();
    const agent = h.connection.assign("agent", client);
    await autoAttachBrowser(
      h.connection,
      h.extension.messages,
      agent,
      h.target(),
      1,
    );
    const sessionId = fields(
      client.messages.find((m) => m.method === "Target.attachedToTarget")!
        .params,
    ).sessionId;
    h.advance(30 * 60_000);
    const pending = agent.receive({
      id: 2,
      sessionId,
      method: "Runtime.evaluate",
      params: { expression: "1" },
    });
    const command = h.extension.messages.findLast((m) => m.method === "cdp")!;
    expect(fields(command.params).method).toBe("Runtime.evaluate");
    expect(command.assignment).toBe(id);
    expect(h.connection.offered("agent")).toBe(id);
    h.connection.sendMetadata();
    expect(
      h.extension.messages.findLast((m) => m.kind === "metadata")?.assignments,
    ).toMatchObject([{ expiresAt: ack.expiresAt }]);
    expect(h.timers).toHaveLength(1);
    h.advance(30 * 60_000);
    await pending;
    expect(client.closed).toBe(true);
    expect(client.messages.find((m) => m.id === 2)).toBeUndefined();
    expect(h.connection.offered("agent")).toBeUndefined();
    const replacement = h.start(15);
    await h.accept();
    expect(replacement).not.toBe(id);
    h.connection.receive({
      kind: "result",
      generation: h.connection.generation,
      id: command.id,
      result: {},
    });
    expect(h.connection.offered("agent")).toBe(replacement);
    expect(actionCommands(h.extension.messages)).toHaveLength(1);
  } finally {
    h.connection.close();
  }
});

test("ownership checks enforce elapsed deadlines even before the timer callback runs", async () => {
  for (const boundary of [
    "offered",
    "assign",
    "command",
    "revalidate",
  ] as const) {
    const h = expiryHarness();
    try {
      h.start(15);
      await h.accept();
      const client = peer();
      const agent =
        boundary === "command"
          ? h.connection.assign("agent", client)
          : undefined;
      h.advance(15 * 60_000, false);
      if (boundary === "assign")
        expect(() => h.connection.assign("agent", client)).toThrow();
      else if (boundary === "command")
        await agent!.receive({ id: 1, method: "Browser.getVersion" });
      else if (boundary === "revalidate") h.connection.revalidate();
      else expect(h.connection.offered("agent")).toBeUndefined();
      expect(h.timers[0].cancelled).toBe(true);
      expect(h.connection.offered("agent")).toBeUndefined();
    } finally {
      h.connection.close();
    }
  }
});

test("offer rejects missing or non-member durations without attaching", () => {
  for (const value of [undefined, null, "15", -1, 1, 15.5, Infinity, NaN]) {
    const h = expiryHarness();
    try {
      h.start(value);
      expect(h.extension.closed).toBe(true);
      expect(h.extension.messages.some((m) => m.method === "attach")).toBe(
        false,
      );
    } finally {
      h.connection.close();
    }
  }
});

test("a result arriving after expiry releases only its grant when the timer is delayed", async () => {
  const h = expiryHarness();
  try {
    h.start(15);
    await h.accept();
    const client = peer();
    const agent = h.connection.assign("agent", client);
    await autoAttachBrowser(
      h.connection,
      h.extension.messages,
      agent,
      h.target(),
      1,
    );
    const sessionId = fields(
      client.messages.find((m) => m.method === "Target.attachedToTarget")!
        .params,
    ).sessionId;
    const pending = agent.receive({
      id: 2,
      sessionId,
      method: "Runtime.evaluate",
      params: { expression: "1" },
    });
    const command = h.extension.messages.findLast((m) => m.method === "cdp")!;
    expect(command).toBeDefined();
    const other = crypto.randomUUID();
    h.connection.receive({
      kind: "offer",
      generation: h.connection.generation,
      assignment: other,
      scope: { kind: "agent", agentId: "other" },
      durationMinutes: 0,
    });
    await h.accept();
    expect(h.connection.offered("other")).toBe(other);
    h.advance(15 * 60_000, false);
    h.connection.receive({
      kind: "result",
      generation: h.connection.generation,
      id: command.id,
      result: {},
    });
    await pending;
    expect(client.closed).toBe(true);
    expect(client.messages.find((m) => m.id === 2)).toBeUndefined();
    expect(h.extension.closed).toBe(false);
    expect(h.connection.offered("other")).toBe(other);
  } finally {
    h.connection.close();
  }
});

test("timed-out CDP keeps a settlement tombstone and the offered grant", async () => {
  const h = await harness();
  const { sessionId, assignment } = await create(h);
  const native = globalThis.setTimeout;
  let expire!: () => void;
  // Only accelerate the real bridge command timeout, not a separate test clock.
  const spy = (await import("bun:test"))
    .spyOn(globalThis, "setTimeout")
    .mockImplementation(((callback: () => void, ms: number) => {
      if (ms === 30_000) expire = callback;
      return native(callback, ms);
    }) as typeof setTimeout);
  try {
    const action = h.agent.receive({
      id: 9,
      sessionId,
      method: "Input.insertText",
      params: { text: "fixture" },
    });
    const command = h.extension.messages.at(-1)!;
    expect(command.method).toBe("cdp");
    expect(h.connection.pendingCount(assignment)).toBe(1);
    expire();
    await action;
    expect(h.connection.pendingTimedOut(assignment)).toBe(true);
    expect(h.connection.offered("agent")).toBe(assignment);
    expect(h.extension.closed).toBe(false);
    let settled = false;
    const drained = h.connection.drain(assignment).then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    const replies = h.client.messages.filter((m) => m.id === 9).length;
    h.connection.receive({
      kind: "result",
      generation: h.connection.generation,
      id: command.id,
      result: {},
    });
    await drained;
    expect(h.connection.pendingCount(assignment)).toBe(0);
    expect(h.client.messages.filter((m) => m.id === 9)).toHaveLength(replies);
    expect(actionCommands(h.extension.messages)).toHaveLength(1);
  } finally {
    spy.mockRestore();
    h.connection.close();
  }
});

test("navigation stop is assignment-scoped and foreign page sessions remain refused", async () => {
  const h = await harness();
  const { assignment } = await create(h);
  try {
    const before = h.extension.messages.length;
    await h.agent.receive({
      id: 8,
      sessionId: "foreign",
      method: "Page.stopLoading",
      params: {},
    });
    expect(h.extension.messages).toHaveLength(before);
    expect(h.client.messages.at(-1)?.error).toBeDefined();
    expect(
      await h.connection.stopLoading("foreign").then(
        () => false,
        () => true,
      ),
    ).toBe(true);
    const stopped = h.connection.stopLoading(assignment);
    const command = h.extension.messages.at(-1)!;
    expect(command).toMatchObject({
      assignment,
      method: "cdp",
      params: { method: "Page.stopLoading" },
    });
    h.connection.receive({
      kind: "result",
      generation: h.connection.generation,
      id: command.id,
      result: {},
    });
    await stopped;
    expect(h.connection.offered("agent")).toBe(assignment);
  } finally {
    h.connection.close();
  }
});

test("retired client cannot release a replacement client or deliver its old reply", async () => {
  const h = await harness(true);
  const { sessionId, assignment } = await create(h);
  try {
    const action = h.agent.receive({
      id: 9,
      sessionId,
      method: "Runtime.evaluate",
      params: { expression: "1" },
    });
    const command = h.extension.messages.at(-1)!;
    h.agent.close();
    expect(h.connection.offered("agent")).toBe(assignment);
    const nextPeer = peer();
    expect(() => h.connection.assign("agent", nextPeer, true)).toThrow();
    h.connection.receive({
      kind: "result",
      generation: h.connection.generation,
      id: command.id,
      result: {},
    });
    const next = h.connection.assign("agent", nextPeer, true);
    await action;
    expect(nextPeer.messages.some((m) => m.id === 9)).toBe(false);
    h.agent.close();
    await autoAttachBrowser(
      h.connection,
      h.extension.messages,
      next,
      "owned",
      10,
    );
    expect(
      nextPeer.messages.some((m) => m.method === "Target.attachedToTarget"),
    ).toBe(true);
    expect(h.connection.offered("agent")).toBe(assignment);
    expect(h.extension.messages.some((m) => m.method === "detach")).toBe(false);
  } finally {
    h.connection.close();
  }
});

test("All discovery and explicit targets preserve precedence, access and grant identity", async () => {
  const allowed = new Set(["a", "b"]);
  const wire = peer();
  const bridge = new BrowserExtensionBridge({
    memberForCredentialHash: () => "m",
    mayUse: (_m, agent) => allowed.has(agent),
  });
  const c = bridge.connect("fixture", wire);
  const add = async (
    scope: { kind: "all" } | { kind: "agent"; agentId: string },
  ) => {
    const id = crypto.randomUUID();
    c.receive({
      kind: "offer",
      generation: c.generation,
      assignment: id,
      scope,
      durationMinutes: 0,
    });
    const attach = wire.messages.at(-1)!;
    expect(attach.method).toBe("attach");
    c.receive({
      kind: "result",
      generation: c.generation,
      id: attach.id,
      result: {
        targetInfo: {
          type: "page",
          targetId: crypto.randomUUID(),
          url: "https://example.com/",
          title: "Fixture",
        },
      },
    });
    await Promise.resolve();
    return id;
  };
  try {
    const one = await add({ kind: "all" });
    expect(c.offered("a")).toBe(one);
    expect(c.offered("b")).toBe(one);
    const first = c.targets("a")[0].target;
    expect(first).not.toBe(one);
    await add({ kind: "all" });
    expect(c.ambiguous("a")).toBe(true);
    expect(c.offered("a")).toBeUndefined();
    expect(c.offered("a", first)).toBe(one);
    const individual = await add({ kind: "agent", agentId: "a" });
    expect(c.offered("a")).toBe(individual);
    expect(c.ambiguous("a")).toBe(false);
    expect(c.targets("a")).toHaveLength(3);
    expect(c.targets("b")).toHaveLength(2);
    const own = c.targets("a").find((t) => t.scope.kind === "agent")!.target;
    expect(c.offered("b", own)).toBeUndefined();
    c.revoke("a");
    expect(c.ambiguous("a")).toBe(true);
    expect(c.offered("a", own)).toBeUndefined();
    const replacement = await add({ kind: "agent", agentId: "a" });
    expect(c.offered("a")).toBe(replacement);
    expect(c.offered("a", own)).toBeUndefined();
    allowed.delete("a");
    c.revalidate();
    expect(c.targets("a")).toEqual([]);
    expect(c.targets("foreign")).toEqual([]);
    expect(c.offered("b", first)).toBe(one);
    c.revoke("b", first);
    expect(c.offered("b", first)).toBeUndefined();
  } finally {
    c.close();
  }
});

test("All client epochs bind each command to its actor and ignore retired peer traffic", async () => {
  const allowed = new Set(["a", "b"]),
    checks: string[] = [];
  // The actors the access checks asked about, not how often: the bridge may
  // check a command's actor again before each send.
  const actors = () => [...new Set(checks)];
  const wire = peer();
  const bridge = new BrowserExtensionBridge({
    memberForCredentialHash: () => "m",
    mayUse: (_m, actor) => {
      checks.push(actor);
      return allowed.has(actor);
    },
  });
  const c = bridge.connect("fixture", wire);
  const id = crypto.randomUUID();
  c.receive({
    kind: "offer",
    generation: c.generation,
    assignment: id,
    scope: { kind: "all" },
    durationMinutes: 0,
  });
  c.receive({
    kind: "result",
    generation: c.generation,
    id: wire.messages.at(-1)!.id,
    result: {
      targetInfo: {
        type: "page",
        targetId: "root",
        url: "https://example.com/",
      },
    },
  });
  await Promise.resolve();
  try {
    const handle = c.targets("a")[0].target;
    c.receive({
      kind: "event",
      generation: c.generation,
      assignment: id,
      method: "popup",
      params: {
        sessionId: "popup-session",
        targetInfo: {
          type: "page",
          targetId: "popup",
          openerId: "root",
          title: "Popup",
          url: "https://example.com/popup",
        },
      },
    });
    expect(c.targets("b")).toEqual([
      {
        target: handle,
        scope: { kind: "all" },
        title: "Popup",
        url: "https://example.com/popup",
      },
    ]);
    c.receive({
      kind: "event",
      generation: c.generation,
      assignment: id,
      method: "popupDetached",
      params: { sessionId: "popup-session" },
    });
    expect(c.targets("b")[0].target).toBe(handle);
    expect(c.targets("b")).toHaveLength(1);
    const a = peer(),
      b = peer();
    const old = c.assign("a", a, true);
    await autoAttachBrowser(c, wire.messages, old, "root");
    const sessionId = fields(
      a.messages.find((m) => m.method === "Target.attachedToTarget")!.params,
    ).sessionId;
    checks.length = 0;
    const pending = old.receive({
      id: 2,
      method: "Input.insertText",
      sessionId,
      params: { text: "fixture" },
    });
    const command = wire.messages.at(-1)!;
    expect(command.method).toBe("cdp");
    expect(actors()).toEqual(["a"]);
    allowed.delete("a");
    c.receive({
      kind: "result",
      generation: c.generation,
      id: command.id,
      result: {},
    });
    await pending;
    expect(actors()).toEqual(["a"]);
    // The answer checks a again: a lost its access, so it gets an error.
    expect(a.messages.at(-1)).toHaveProperty("error");
    expect(c.offered("b")).toBe(id);
    old.close();
    const current = c.assign("b", b, true);
    await autoAttachBrowser(c, wire.messages, current, "root", 3);
    const count = wire.messages.length,
      responses = b.messages.length;
    checks.length = 0;
    allowed.add("a"); // Authorization alone cannot reject a retired peer.
    const late = old.receive({
      id: 4,
      method: "Input.insertText",
      sessionId,
      params: { text: "stale" },
    });
    await Promise.resolve();
    const afterLate = wire.messages.length;
    // Settle even a wrong implementation before asserting, avoiding a timeout.
    if (afterLate > count)
      c.receive({
        kind: "result",
        generation: c.generation,
        id: wire.messages.at(-1)!.id,
        result: {},
      });
    await late;
    expect(afterLate).toBe(count);
    old.close();
    c.receive({
      kind: "result",
      generation: c.generation,
      id: command.id,
      result: {},
    });
    expect(wire.messages).toHaveLength(count);
    expect(b.messages).toHaveLength(responses);
    expect(checks).toEqual([]);
    const next = current.receive({
      id: 5,
      method: "Runtime.evaluate",
      sessionId,
      params: { expression: "1" },
    });
    expect(actors()).toEqual(["b"]);
    c.receive({
      kind: "result",
      generation: c.generation,
      id: wire.messages.at(-1)!.id,
      result: {},
    });
    await next;
    expect(actors()).toEqual(["b"]);
    expect(b.messages.at(-1)).toMatchObject({ id: 5, result: {} });
    expect(actionCommands(wire.messages)).toHaveLength(2);
  } finally {
    c.close();
  }
});

test("All timed expiry releases every caller before first action and Never has no timer", async () => {
  let now = 1_800_000_000_000;
  const timers: (() => void)[] = [];
  const wire = peer();
  const bridge = new BrowserExtensionBridge(
    { memberForCredentialHash: () => "m", mayUse: () => true },
    {
      now: () => now,
      schedule: (callback) => {
        timers.push(callback);
        return () => {};
      },
    },
  );
  const c = bridge.connect("fixture", wire);
  const add = async (durationMinutes: number) => {
    const assignment = crypto.randomUUID();
    c.receive({
      kind: "offer",
      generation: c.generation,
      assignment,
      durationMinutes,
      scope: { kind: "all" },
    });
    c.receive({
      kind: "result",
      generation: c.generation,
      id: wire.messages.at(-1)!.id,
      result: {
        targetInfo: {
          targetId: crypto.randomUUID(),
          type: "page",
          url: "https://example.com/",
        },
      },
    });
    await Promise.resolve();
    return assignment;
  };
  try {
    const timed = await add(15);
    expect(c.offered("a")).toBe(timed);
    expect(c.offered("b")).toBe(timed);
    expect(timers).toHaveLength(1);
    now += 15 * 60_000;
    timers[0]();
    expect(c.offered("a")).toBeUndefined();
    expect(c.offered("b")).toBeUndefined();
    expect(wire.messages.filter((m) => m.method === "detach")).toHaveLength(1);
    const never = await add(0);
    now += 24 * 60 * 60_000;
    expect(timers).toHaveLength(1);
    timers[0]();
    expect(c.offered("a")).toBe(never);
    expect(c.offered("b")).toBe(never);
  } finally {
    c.close();
  }
});

test("offers from several browsers of one member resolve as one set", async () => {
  const names: Record<string, string> = {
    [browserCredentialHash("laptop")]: "Laptop",
    [browserCredentialHash("desk")]: "Desk",
  };
  const bridge = new BrowserExtensionBridge({
    memberForCredentialHash: (hash) => (hash in names ? "member" : undefined),
    browserName: (hash) => names[hash],
    mayUse: () => true,
  });
  const laptopWire = peer(),
    deskWire = peer();
  const laptop = bridge.connect("laptop", laptopWire);
  const desk = bridge.connect("desk", deskWire);
  const offer = (
    connection: typeof laptop,
    wire: typeof laptopWire,
    scope: { kind: "all" } | { kind: "agent"; agentId: string },
    targetId?: string,
  ) => {
    const assignment = crypto.randomUUID();
    connection.receive({
      kind: "offer",
      durationMinutes: 0,
      generation: connection.generation,
      assignment,
      scope,
    });
    const attach = wire.messages.at(-1)!;
    if (targetId && attach.method === "attach")
      connection.receive({
        kind: "result",
        generation: connection.generation,
        id: attach.id,
        result: {
          targetInfo: { targetId, type: "page", url: "https://example.com/" },
        },
      });
    return assignment;
  };
  try {
    expect(bridge.connections("member")).toEqual([laptop, desk]);
    offer(laptop, laptopWire, { kind: "all" }, "laptop-all");
    await Promise.resolve();
    const sole = bridge.resolve("member", "agent")!;
    expect(sole.connection).toBe(laptop);
    expect(sole.grant).toBe(laptop.offered("agent")!);
    offer(desk, deskWire, { kind: "all" }, "desk-all");
    await Promise.resolve();
    expect(bridge.ambiguous("member", "agent")).toBe(true);
    expect(bridge.resolve("member", "agent")).toBeUndefined();
    const tabs = bridge.targets("member", "agent");
    expect(tabs.map((t) => [t.browser, t.scope.kind])).toEqual([
      ["Laptop", "all"],
      ["Desk", "all"],
    ]);
    expect(bridge.resolve("member", "agent", tabs[1].target)).toMatchObject({
      connection: desk,
      target: tabs[1].target,
    });
    const own = offer(
      desk,
      deskWire,
      { kind: "agent", agentId: "agent" },
      "desk-own",
    );
    await Promise.resolve();
    expect(bridge.ambiguous("member", "agent")).toBe(false);
    expect(bridge.resolve("member", "agent")).toMatchObject({
      connection: desk,
      grant: own,
    });
    // One individual offer per agent across browsers, also while the first
    // one is still attaching.
    const sent = laptopWire.messages.length;
    offer(laptop, laptopWire, { kind: "agent", agentId: "agent" });
    expect(laptopWire.messages.slice(sent)).toEqual([
      expect.objectContaining({ kind: "offered", error: true }),
    ]);
    offer(desk, deskWire, { kind: "agent", agentId: "other" });
    const refused = laptopWire.messages.length;
    offer(laptop, laptopWire, { kind: "agent", agentId: "other" });
    expect(laptopWire.messages.slice(refused)).toEqual([
      expect.objectContaining({ kind: "offered", error: true }),
    ]);
    // Closing one browser leaves the other's offers in place.
    desk.close();
    expect(bridge.connections("member")).toEqual([laptop]);
    expect(bridge.resolve("member", "agent")?.connection).toBe(laptop);
  } finally {
    laptop.close();
    desk.close();
  }
});

test("recovery retires pending commands and the client while keeping the grant", async () => {
  const h = await harness(true);
  try {
    const { assignment, sessionId } = await create(h);
    expect(
      h.extension.messages.find((m) => m.kind === "ready")?.debuggerRecovery,
    ).toBe(true);
    const work = h.agent.receive({
      id: 2,
      sessionId,
      method: "Runtime.evaluate",
      params: { expression: "1" },
    });
    expect(h.connection.pendingCount(assignment)).toBe(1);
    const command = h.extension.messages.at(-1)!;
    h.connection.receive({
      kind: "event",
      generation: h.connection.generation,
      assignment,
      method: "recovering",
      params: {},
    });
    await work;
    expect(h.client.closed).toBe(true);
    expect(h.connection.pendingCount(assignment)).toBe(0);
    expect(h.connection.offered("agent")).toBe(assignment);
    expect(h.client.messages.some((m) => m.id === 2 && m.result)).toBe(false);
    expect(() => h.connection.assign("agent", peer(), true)).toThrow();
    let ready = false;
    const waiting = h.connection
      .waitForRecovery(assignment, 3000)
      .then((value) => {
        ready = value;
      });
    await Promise.resolve();
    expect(ready).toBe(false);
    h.connection.receive({
      kind: "event",
      generation: h.connection.generation,
      assignment,
      method: "recovered",
      params: {},
    });
    await waiting;
    expect(ready).toBe(true);
    const fresh = peer();
    h.connection.assign("agent", fresh, true);
    // The old client's close and its late result cannot revoke or reach fresh.
    h.agent.close();
    h.connection.receive({
      kind: "result",
      generation: h.connection.generation,
      id: command.id,
      result: {},
    });
    expect(fresh.messages).toHaveLength(0);
    expect(h.connection.offered("agent")).toBe(assignment);
  } finally {
    h.connection.close();
  }
});

test("an old extension detached event releases immediately without waiting for recovery", async () => {
  const h = await harness(true);
  const assignment = h.connection.offered("agent")!;
  // Old extensions send only detached, never recovering/recovered.
  h.connection.receive({
    kind: "event",
    generation: h.connection.generation,
    assignment,
    method: "detached",
    params: {},
  });
  expect(h.connection.offered("agent")).toBeUndefined();
  expect(h.connection.isRecovering(assignment)).toBe(false);
  expect(await h.connection.waitForRecovery(assignment, 3000)).toBe(false);
  expect(h.client.closed).toBe(true);
  h.connection.close();
});

test("a missing recovery completion releases the grant and bounded waiters", async () => {
  const h = await harness(true);
  const native = globalThis.setTimeout;
  let expire!: () => void;
  const spy = (await import("bun:test"))
    .spyOn(globalThis, "setTimeout")
    .mockImplementation(((callback: () => void, ms: number) => {
      if (ms === BROWSER_REATTACH_MS) expire = callback;
      return native(callback, ms);
    }) as typeof setTimeout);
  try {
    const assignment = h.connection.offered("agent")!;
    h.connection.receive({
      kind: "event",
      generation: h.connection.generation,
      assignment,
      method: "recovering",
      params: {},
    });
    const waiting = h.connection.waitForRecovery(assignment, 4000);
    expect(typeof expire).toBe("function");
    expire();
    expect(await waiting).toBe(false);
    expect(h.connection.offered("agent")).toBeUndefined();
  } finally {
    spy.mockRestore();
    h.connection.close();
  }
});

// Task cab1be8b: a popup's debugger recovery is the popup's, not the tab's.
// The recovering event names the popup; the extension's own timer ends it
// (popupDetached, then recovered), so the office waits past
// BROWSER_REATTACH_MS and keeps only a longer backstop. Popup bookkeeping
// goes on during any recovery, so the office's leaf stays the extension's.
describe("a popup's debugger recovery", () => {
  type H = Awaited<ReturnType<typeof harness>>;
  const lifecycle = (h: H, method: string, params: Fields) =>
    h.connection.receive({
      kind: "event",
      generation: h.connection.generation,
      assignment: h.connection.offered("agent"),
      method,
      params,
    });
  const popup = (h: H, key: string, opener: string) =>
    lifecycle(h, "popup", {
      sessionId: key,
      targetInfo: {
        type: "page",
        targetId: `${key}-target`,
        openerId: opener,
        url: `https://example.com/${key}`,
      },
    });
  // The session of the page the grant's leaf commands go to: stopLoading
  // targets the leaf, and an offered grant sends it to the extension.
  const leafSession = (h: H, assignment: string) => {
    const from = h.extension.messages.length;
    void h.connection.stopLoading(assignment).catch(() => {});
    const sent = h.extension.messages
      .slice(from)
      .find(
        (m) =>
          m.method === "cdp" && fields(m.params).method === "Page.stopLoading",
      );
    expect(sent).toBeDefined();
    return fields(sent!.params).sessionId;
  };
  // The timers that run() sets, by delay.
  const timersOf = (run: () => void) => {
    const native = globalThis.setTimeout;
    const set: { ms: number; callback: () => void }[] = [];
    const spy = spyOn(globalThis, "setTimeout").mockImplementation(((
      callback: () => void,
      ms: number,
    ) => {
      set.push({ ms, callback });
      return native(() => {}, ms);
    }) as typeof setTimeout);
    try {
      run();
    } finally {
      spy.mockRestore();
    }
    return set;
  };

  test("the office waits for the extension past BROWSER_REATTACH_MS, and a longer backstop ends a stuck one", async () => {
    const h = await harness(true);
    try {
      const assignment = h.connection.offered("agent")!;
      popup(h, "p1", "owned");
      const timers = timersOf(() =>
        lifecycle(h, "recovering", { sessionId: "p1" }),
      );
      // The whole grant waits, as for the tab's own recovery.
      expect(h.connection.isRecovering(assignment)).toBe(true);
      expect(h.client.closed).toBe(true);
      for (const t of timers.filter((t) => t.ms <= BROWSER_REATTACH_MS))
        t.callback();
      expect(h.connection.isRecovering(assignment)).toBe(true);
      expect(h.connection.offered("agent")).toBe(assignment);
      const backstop = timers.filter((t) => t.ms > BROWSER_REATTACH_MS);
      expect(backstop.length).toBeGreaterThan(0);
      // A bound, not a wait without end: a few times the extension's timer.
      for (const t of backstop)
        expect(t.ms).toBeLessThanOrEqual(4 * BROWSER_REATTACH_MS);
      for (const t of backstop) t.callback();
      expect(h.connection.offered("agent")).toBeUndefined();
      expect(h.connection.isRecovering(assignment)).toBe(false);
    } finally {
      h.connection.close();
    }
  });

  // The tab's own recovery, an old extension's (no session) and one that
  // names no popup the office knows keep the BROWSER_REATTACH_MS timer.
  for (const params of [{}, { sessionId: "unknown" }] as Fields[])
    test(`a recovery that names no known popup (${JSON.stringify(params)}) still ends at BROWSER_REATTACH_MS`, async () => {
      const h = await harness(true);
      try {
        const assignment = h.connection.offered("agent")!;
        popup(h, "p1", "owned");
        const timers = timersOf(() => lifecycle(h, "recovering", params));
        expect(h.connection.isRecovering(assignment)).toBe(true);
        for (const t of timers.filter((t) => t.ms <= BROWSER_REATTACH_MS))
          t.callback();
        expect(h.connection.offered("agent")).toBeUndefined();
      } finally {
        h.connection.close();
      }
    });

  test("a popup set up during a recovery is the leaf after it, and the next popup opens from it", async () => {
    const h = await harness(true);
    try {
      const assignment = h.connection.offered("agent")!;
      popup(h, "p1", "owned");
      lifecycle(h, "recovering", { sessionId: "p1" });
      popup(h, "p2", "p1-target");
      lifecycle(h, "recovered", {});
      expect(h.connection.offered("agent")).toBe(assignment);
      expect(leafSession(h, assignment)).toBe("p2");
      popup(h, "p3", "p2-target");
      expect(h.connection.offered("agent")).toBe(assignment);
      expect(leafSession(h, assignment)).toBe("p3");
    } finally {
      h.connection.close();
    }
  });

  test("a popup that leaves during a recovery moves the leaf back to its opener", async () => {
    const h = await harness(true);
    try {
      const assignment = h.connection.offered("agent")!;
      popup(h, "p1", "owned");
      popup(h, "p2", "p1-target");
      // p2's recovery fails: the extension drops it, then ends the recovery.
      lifecycle(h, "recovering", { sessionId: "p2" });
      lifecycle(h, "popupDetached", { sessionId: "p2" });
      lifecycle(h, "recovered", {});
      expect(h.connection.offered("agent")).toBe(assignment);
      expect(leafSession(h, assignment)).toBe("p1");
      popup(h, "p4", "p1-target");
      expect(h.connection.offered("agent")).toBe(assignment);
      expect(leafSession(h, assignment)).toBe("p4");
    } finally {
      h.connection.close();
    }
  });
});

// One fake timeline for the bridge clock (the kicks) and the bridge's bare
// 30 s command timeout, so a test can run both in order.
function fakeTimeline() {
  const native = globalThis.setTimeout;
  let now = 0;
  const timers: { at: number; callback: () => void; done: boolean }[] = [];
  const add = (callback: () => void, ms: number) => {
    const timer = { at: now + ms, callback, done: false };
    timers.push(timer);
    return timer;
  };
  const spy = spyOn(globalThis, "setTimeout").mockImplementation(((
    callback: () => void,
    ms: number,
  ) => {
    // The timeout callback is a no-op once its command settled.
    if (ms === 30_000) add(callback, ms);
    return native(ms === 30_000 ? () => {} : callback, ms);
  }) as typeof setTimeout);
  const flush = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  return {
    clock: {
      now: () => now,
      schedule: (callback: () => void, ms: number) => {
        const timer = add(callback, ms);
        return () => {
          timer.done = true;
        };
      },
    },
    flush,
    async advanceTo(end: number) {
      for (;;) {
        const next = timers
          .filter((t) => !t.done && t.at <= end)
          .sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        now = next.at;
        next.done = true;
        next.callback();
        await flush();
      }
      now = end;
    },
    restore: () => spy.mockRestore(),
  };
}

// Chrome can leave a capture of a background tab unanswered while no other
// tab draws (task c04479de). A second capture of the tab frees it, but two
// captures in flight leave the member's view of the tab broken (task
// f6dc01e6), so the bridge frees it with a screencast instead: the one every
// client command holds on its page (task 9db104c5,
// browser-extension-draw-lease.test.ts).
describe("screenshot kicks", () => {
  const sent = (h: Awaited<ReturnType<typeof harness>>, method: string) =>
    h.extension.messages.filter(
      (m) => m.method === "cdp" && fields(m.params).method === method,
    );
  const answer = (
    h: Awaited<ReturnType<typeof harness>>,
    command: Fields,
    reply: { result: Fields } | { error: Fields },
  ) =>
    h.connection.receive({
      kind: "result",
      generation: h.connection.generation,
      id: command.id,
      ...reply,
    });
  const reply = (h: Awaited<ReturnType<typeof harness>>, id: number) =>
    h.client.messages.find((m) => m.id === id);
  // The bridge's diagnostic lines for kicks.
  const kickLines = (log: { mock: { calls: unknown[][] } }) =>
    log.mock.calls
      .map((call) => String(call[0]))
      .filter(
        (line) =>
          line.includes('"capture_slow"') ||
          line.includes('"draw_kick_failed"'),
      )
      .map((line) => JSON.parse(line.slice(line.indexOf("{"))) as Fields);
  const popup = (h: Awaited<ReturnType<typeof harness>>, assignment: string) =>
    h.connection.receive({
      kind: "event",
      generation: h.connection.generation,
      assignment,
      method: "popup",
      params: {
        sessionId: "popup-session",
        targetInfo: { type: "page", targetId: "popup", openerId: "owned" },
      },
    });

  for (const shape of [
    { name: "viewport", params: { format: "png" }, popup: false },
    {
      name: "full-page",
      params: { format: "png", captureBeyondViewport: true },
      popup: false,
    },
    {
      name: "popup",
      params: { format: "jpeg", quality: 40 },
      popup: true,
    },
  ])
    test(`a stuck ${shape.name} capture is drawn by one screencast on its session until after its answer, and gets no second capture`, async () => {
      const time = fakeTimeline();
      const log = spyOn(console, "info");
      const h = await harness(false, time.clock);
      try {
        const { assignment, sessionId: main } = await create(h);
        if (shape.popup) popup(h, assignment);
        const sessionId = shape.popup ? "popup-session" : main;
        const shot = h.agent.receive({
          id: 4,
          sessionId,
          method: "Page.captureScreenshot",
          params: shape.params,
        });
        const [capture] = sent(h, "Page.captureScreenshot");
        expect(fields(capture.params).params).toEqual(shape.params);
        const target = fields(capture.params).sessionId;
        // The screencast goes out with the capture, before it.
        const starts = sent(h, "Page.startScreencast");
        expect(starts).toHaveLength(1);
        expect(fields(starts[0].params).sessionId).toBe(target);
        expect(h.extension.messages.indexOf(starts[0])).toBeLessThan(
          h.extension.messages.indexOf(capture),
        );
        await time.advanceTo(200);
        expect(kickLines(log)).toHaveLength(0);
        await time.advanceTo(1_000);
        expect(sent(h, "Page.startScreencast")).toHaveLength(1);
        // The screencast is outside the action fence.
        expect(h.connection.pendingCount(assignment)).toBe(1);
        // A capture still unanswered gets a diagnostic line.
        const lines = kickLines(log);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatchObject({
          reason: "capture_slow",
          generation: h.connection.generation,
          assignment,
          session: shape.popup ? "popup" : "main",
          fullPage: shape.name === "full-page",
        });

        await time.advanceTo(20_000);
        expect(sent(h, "Page.captureScreenshot")).toHaveLength(1);
        expect(sent(h, "Page.startScreencast")).toHaveLength(1);
        expect(sent(h, "Page.stopScreencast")).toHaveLength(0);
        answer(h, capture, { result: { data: "capture" } });
        await shot;
        expect(reply(h, 4)?.result).toEqual({ data: "capture" });
        expect(h.connection.pendingCount(assignment)).toBe(0);
        await time.advanceTo(20_000 + LIFT_LINGER_MS - 1);
        expect(sent(h, "Page.stopScreencast")).toHaveLength(0);
        await time.advanceTo(20_000 + LIFT_LINGER_MS);
        const stops = sent(h, "Page.stopScreencast");
        expect(stops).toHaveLength(1);
        expect(fields(stops[0].params).sessionId).toBe(target);

        // Late kick answers reach no client.
        const heard = h.client.messages.length;
        answer(h, starts[0], { result: {} });
        answer(h, stops[0], { result: {} });
        await time.flush();
        expect(h.client.messages).toHaveLength(heard);
        expect(h.extension.closed).toBe(false);
        await time.advanceTo(120_000);
        expect(sent(h, "Page.captureScreenshot")).toHaveLength(1);
        expect(sent(h, "Page.startScreencast")).toHaveLength(1);
        expect(sent(h, "Page.stopScreencast")).toHaveLength(1);
      } finally {
        log.mockRestore();
        time.restore();
        h.connection.close();
      }
    });

  for (const end of ["error", "late answer", "retirement"] as const)
    test(`a capture's screencast stops LIFT_LINGER_MS after it settles by ${end}, and not before`, async () => {
      const time = fakeTimeline();
      const log = spyOn(console, "info");
      const h = await harness(false, time.clock);
      try {
        const { assignment, sessionId } = await create(h);
        const shot = h.agent.receive({
          id: 5,
          sessionId,
          method: "Page.captureScreenshot",
          params: { format: "png" },
        });
        const [capture] = sent(h, "Page.captureScreenshot");
        await time.advanceTo(1_000);
        const [start] = sent(h, "Page.startScreencast");
        expect(start).toBeDefined();
        const stops = () => sent(h, "Page.stopScreencast").length;
        let settled: number;
        if (end === "error") {
          // A refused start is logged once and changes nothing.
          answer(h, start, {
            error: { message: "Browser control ended or debugger detached" },
          });
          await time.flush();
          expect(
            kickLines(log).filter((l) => l.reason === "draw_kick_failed"),
          ).toHaveLength(1);
          expect(stops()).toBe(0);
          answer(h, capture, { error: { message: "failed" } });
          await shot;
          expect(reply(h, 5)?.error).toBeDefined();
          settled = 1_000;
        } else {
          await time.advanceTo(30_000);
          await shot;
          // The client has its timeout; the capture still runs in Chrome.
          expect(reply(h, 5)?.error).toBeDefined();
          expect(h.connection.pendingTimedOut(assignment)).toBe(true);
          await time.advanceTo(40_000);
          expect(stops()).toBe(0);
          if (end === "late answer") {
            answer(h, capture, { result: { data: "late" } });
            await time.flush();
            settled = 40_000;
          } else {
            // The ceiling counts from the client's timeout.
            settled = 30_000 + FENCE_CEILING_MS;
            await time.advanceTo(settled);
            expect(h.client.closed).toBe(true);
          }
        }
        expect(h.connection.pendingCount(assignment)).toBe(0);
        await time.advanceTo(settled + LIFT_LINGER_MS - 1);
        expect(stops()).toBe(0);
        await time.advanceTo(settled + LIFT_LINGER_MS);
        expect(stops()).toBe(1);
        expect(fields(sent(h, "Page.stopScreencast")[0].params).sessionId).toBe(
          fields(capture.params).sessionId,
        );
        await time.advanceTo(120_000);
        expect(sent(h, "Page.captureScreenshot")).toHaveLength(1);
        expect(sent(h, "Page.startScreencast")).toHaveLength(1);
        expect(stops()).toBe(1);
      } finally {
        log.mockRestore();
        time.restore();
        h.connection.close();
      }
    });

  test("a capture answered in time gets no diagnostic line and one screencast", async () => {
    const time = fakeTimeline();
    const log = spyOn(console, "info");
    const h = await harness(false, time.clock);
    try {
      const { assignment, sessionId } = await create(h);
      await time.advanceTo(5_000);
      const shot = h.agent.receive({
        id: 7,
        sessionId,
        method: "Page.captureScreenshot",
        params: { format: "png" },
      });
      await time.advanceTo(5_100);
      answer(h, sent(h, "Page.captureScreenshot")[0], {
        result: { data: "capture" },
      });
      await shot;
      expect(reply(h, 7)?.result).toEqual({ data: "capture" });
      await time.advanceTo(120_000);
      expect(h.connection.pendingCount(assignment)).toBe(0);
      expect(sent(h, "Page.captureScreenshot")).toHaveLength(1);
      // A capture with no clip goes out as it came.
      expect(sent(h, "Page.getLayoutMetrics")).toHaveLength(0);
      expect(sent(h, "Page.startScreencast")).toHaveLength(1);
      expect(sent(h, "Page.stopScreencast")).toHaveLength(1);
      expect(kickLines(log)).toHaveLength(0);
    } finally {
      log.mockRestore();
      time.restore();
      h.connection.close();
    }
  });

  test("screencast events reach no client, and a client cannot send screencast commands", async () => {
    const h = await harness();
    try {
      const { assignment, sessionId } = await create(h);
      const event = (method: string, params: Fields) =>
        h.connection.receive({
          kind: "event",
          generation: h.connection.generation,
          assignment,
          method,
          params,
        });
      const heard = h.client.messages.length;
      event("Page.screencastFrame", {
        data: "frame",
        metadata: {},
        sessionId: 1,
      });
      event("Page.screencastVisibilityChanged", { visible: true });
      expect(h.client.messages).toHaveLength(heard);
      // The enabling condition: another page event reaches the client.
      event("Runtime.consoleAPICalled", {});
      expect(h.client.messages).toHaveLength(heard + 1);

      const methods = [
        "Page.startScreencast",
        "Page.stopScreencast",
        "Page.screencastFrameAck",
      ];
      for (const [i, method] of methods.entries()) {
        await h.agent.receive({
          id: 30 + i,
          sessionId,
          method,
          params: method === "Page.screencastFrameAck" ? { sessionId: 1 } : {},
        });
        expect(reply(h, 30 + i)?.error).toBeDefined();
        expect(sent(h, method)).toHaveLength(0);
      }
    } finally {
      h.connection.close();
    }
  });

  // Task 03cc142c. Playwright sends the clip in CSS px and Chrome reads it in
  // DIPs, so in a tab with page zoom (Cmd +) a shot showed only part of the
  // view. The bridge scales the clip by the zoom of the capture's session.
  const CLIP = { x: 10, y: 400, width: 800, height: 600, scale: 2 };
  for (const shape of [
    {
      name: "zoom 1.5",
      zoom: 1.5,
      popup: false,
      clip: { x: 15, y: 600, width: 1200, height: 900, scale: 2 },
    },
    {
      name: "zoom 0.75 in a popup",
      zoom: 0.75,
      popup: true,
      clip: { x: 7.5, y: 300, width: 600, height: 450, scale: 2 },
    },
    { name: "zoom 1", zoom: 1, popup: false, clip: CLIP },
    { name: "no zoom", zoom: undefined, popup: false, clip: CLIP },
  ])
    test(`a clipped capture at ${shape.name} goes out after its session's layout metrics, with the clip in DIPs, and is drawn`, async () => {
      const time = fakeTimeline();
      const h = await harness(false, time.clock);
      try {
        const { assignment, sessionId: main } = await create(h);
        if (shape.popup) popup(h, assignment);
        const sessionId = shape.popup ? "popup-session" : main;
        const params = {
          format: "png",
          captureBeyondViewport: true,
          clip: CLIP,
        };
        const shot = h.agent.receive({
          id: 8,
          sessionId,
          method: "Page.captureScreenshot",
          params,
        });
        await time.flush();
        expect(sent(h, "Page.captureScreenshot")).toHaveLength(0);
        const metrics = sent(h, "Page.getLayoutMetrics");
        expect(metrics).toHaveLength(1);
        // On the capture's own session: a popup has its own zoom.
        expect(fields(metrics[0].params).sessionId).toBe(
          shape.popup ? "popup-session" : undefined,
        );
        answer(h, metrics[0], {
          result: {
            cssVisualViewport: {
              pageX: 10,
              pageY: 400,
              clientWidth: 800,
              clientHeight: 600,
              scale: 1,
              ...(shape.zoom === undefined ? {} : { zoom: shape.zoom }),
            },
          },
        });
        await time.flush();
        const captures = sent(h, "Page.captureScreenshot");
        expect(captures).toHaveLength(1);
        expect(fields(captures[0].params).sessionId).toBe(
          fields(metrics[0].params).sessionId,
        );
        expect(fields(captures[0].params).params).toEqual({
          ...params,
          clip: shape.clip,
        });
        // One screencast from the layout metrics to after the capture.
        await time.advanceTo(1_000);
        const starts = sent(h, "Page.startScreencast");
        expect(starts).toHaveLength(1);
        expect(fields(starts[0].params).sessionId).toBe(
          fields(captures[0].params).sessionId,
        );
        expect(h.extension.messages.indexOf(starts[0])).toBeLessThan(
          h.extension.messages.indexOf(metrics[0]),
        );
        answer(h, captures[0], { result: { data: "capture" } });
        await shot;
        expect(reply(h, 8)?.result).toEqual({ data: "capture" });
        await time.advanceTo(1_000 + LIFT_LINGER_MS);
        expect(sent(h, "Page.startScreencast")).toHaveLength(1);
        expect(sent(h, "Page.stopScreencast")).toHaveLength(1);
        expect(h.connection.pendingCount(assignment)).toBe(0);
      } finally {
        time.restore();
        h.connection.close();
      }
    });

  // An unscaled capture would return the wrong picture with no error.
  test("a clipped capture fails, and no capture goes out, when its layout metrics fail", async () => {
    const time = fakeTimeline();
    const h = await harness(false, time.clock);
    try {
      const { assignment, sessionId } = await create(h);
      const shot = h.agent.receive({
        id: 9,
        sessionId,
        method: "Page.captureScreenshot",
        params: { format: "png", clip: CLIP },
      });
      await time.flush();
      const metrics = sent(h, "Page.getLayoutMetrics");
      expect(metrics).toHaveLength(1);
      answer(h, metrics[0], { error: { message: "metrics failed" } });
      await time.flush();
      expect(sent(h, "Page.captureScreenshot")).toHaveLength(0);
      await shot;
      expect(reply(h, 9)?.error).toBeDefined();
      expect(reply(h, 9)?.result).toBeUndefined();
      await time.advanceTo(120_000);
      expect(sent(h, "Page.captureScreenshot")).toHaveLength(0);
      // Drawn for the layout metrics only.
      expect(sent(h, "Page.startScreencast")).toHaveLength(1);
      expect(sent(h, "Page.stopScreencast")).toHaveLength(1);
      expect(h.connection.pendingCount(assignment)).toBe(0);
    } finally {
      time.restore();
      h.connection.close();
    }
  });
});

// The office gate (task 2a3b5645). An agent may not reach an Isomux office page
// that the member did not offer. The bridge sees every relayed CDP event before
// Playwright and every page command before Chrome, so the gate lives here: a
// check at action boundaries would let an auto-waiting click land on an office
// that commits during the wait.
describe("office gate", () => {
  const OFFICE = "https://office.test";
  const SITE = "https://site.test";
  const credentials = ["gate-credential-a", "gate-credential-b"];
  type Gate = Awaited<ReturnType<typeof gateHarness>>;
  async function gateHarness(
    opts: {
      offerUrl?: string;
      offices?: () => string[];
      retainGrant?: boolean;
      mainFrame?: string | { error: string };
    } = {},
  ) {
    const extension = peer();
    const seed = opts.offices ?? (() => [OFFICE]);
    const bridge = new BrowserExtensionBridge({
      memberForCredentialHash: (hash) =>
        credentials.map(browserCredentialHash).includes(hash)
          ? "member"
          : undefined,
      mayUse: (member, agent) =>
        member === "member" && ["agent", "agent-2"].includes(agent),
      officeOrigins: seed,
    });
    const connection = bridge.connect(credentials[0], extension);
    const assignment = await offer(
      connection,
      extension.messages,
      "agent",
      "owned",
      opts.offerUrl ?? `${SITE}/start`,
    );
    const h = {
      bridge,
      connection,
      extension,
      assignment,
      client: peer(),
      agent: undefined as unknown as ReturnType<typeof connection.assign>,
      sessionId: "",
      ids: 100,
      mainFrame: opts.mainFrame ?? "owned",
      url: opts.offerUrl ?? `${SITE}/start`,
      // Ids of the gate's own commands that answer() answered.
      answered: new Set<unknown>(),
    };
    await attach(h, opts.retainGrant ?? false);
    return h;
  }
  // url is the page the tab shows now, as Chrome's frame tree reports it.
  async function attach(h: Gate, retainGrant: boolean, url = h.url) {
    h.client = peer();
    h.agent = h.connection.assign("agent", h.client, retainGrant);
    await autoAttachBrowser(
      h.connection,
      h.extension.messages,
      h.agent,
      h.mainFrame,
      1,
      url,
    );
    h.sessionId = fields(
      h.client.messages.find((m) => m.method === "Target.attachedToTarget")!
        .params,
    ).sessionId as string;
  }
  const event = (
    h: Gate,
    [method, params]: [string, Fields],
    sessionId?: string,
  ) =>
    h.connection.receive({
      kind: "event",
      generation: h.connection.generation,
      assignment: h.assignment,
      method,
      params,
      ...(sessionId ? { sessionId } : {}),
    });
  // CDP event shapes as Chrome sends them. The main frame id of a page target
  // is its target id.
  const request = (
    url: string,
    opts: { frameId?: string; type?: string; redirectedFrom?: string } = {},
  ): [string, Fields] => [
    "Network.requestWillBeSent",
    {
      requestId: "req",
      loaderId: "req",
      frameId: opts.frameId ?? "owned",
      type: opts.type ?? "Document",
      documentURL: url,
      request: { url, method: "GET", headers: {} },
      ...(opts.redirectedFrom
        ? {
            redirectResponse: {
              url: opts.redirectedFrom,
              status: 302,
              headers: { location: url },
            },
          }
        : {}),
    },
  ];
  const commit = (
    url: string,
    frameId = "owned",
    loaderId = "loader",
  ): [string, Fields] => [
    "Page.frameNavigated",
    {
      frame: {
        id: frameId,
        loaderId,
        url,
        securityOrigin: new URL(url).origin,
        mimeType: "text/html",
      },
      type: "Navigation",
    },
  ];
  const response = (
    url: string,
    headers: Record<string, string>,
    opts: { frameId?: string; type?: string } = {},
  ): [string, Fields] => [
    "Network.responseReceived",
    {
      requestId: "res",
      loaderId: "res",
      frameId: opts.frameId ?? "owned",
      type: opts.type ?? "Document",
      response: { url, status: 200, headers, mimeType: "text/html" },
    },
  ];
  const marked = { "X-Isomux-Office": "1" };
  // Sends one page command as Playwright would and answers it if it reaches
  // the extension.
  async function command(
    h: Gate,
    method: string,
    params: Fields = {},
    sessionId: string = h.sessionId,
    reply: Fields = {},
  ) {
    const id = ++h.ids;
    const before = h.extension.messages.length;
    const work = h.agent.receive({ id, method, params, sessionId });
    for (
      let i = 0;
      i < 50 &&
      h.extension.messages.length === before &&
      !h.client.messages.some((m) => m.id === id);
      i++
    )
      await Promise.resolve();
    const sent = h.extension.messages
      .slice(before)
      .find(
        (m) =>
          m.kind === "command" &&
          m.method === "cdp" &&
          fields(m.params).method === method,
      );
    if (sent) {
      h.answered.add(sent.id);
      h.connection.receive({
        kind: "result",
        generation: h.connection.generation,
        id: sent.id,
        result: reply,
      });
    }
    await work;
    const answer = h.client.messages.find((m) => m.id === id);
    return { forwarded: !!sent, refused: !!answer?.error };
  }
  const passes = { forwarded: true, refused: false };
  const refused = { forwarded: false, refused: true };
  // The CDP session of each Page.stopLoading the gate sent: "tab" is the
  // offered tab itself. Not undefined: toEqual takes [undefined] for [].
  const stops = (h: Gate) =>
    h.extension.messages
      .filter(
        (m) =>
          m.kind === "command" &&
          m.method === "cdp" &&
          fields(m.params).method === "Page.stopLoading",
      )
      .map((m) => fields(m.params).sessionId ?? "tab");
  // Every command class an action uses: reads, input, upload, capture, reload.
  const PAGE_COMMANDS: [string, Fields][] = [
    ["Runtime.evaluate", { expression: "document.title" }],
    ["Runtime.callFunctionOn", { functionDeclaration: "() => 1" }],
    ["DOM.getDocument", {}],
    ["Input.dispatchMouseEvent", { type: "mousePressed", x: 1, y: 1 }],
    ["Input.dispatchKeyEvent", { type: "keyDown", key: "Enter" }],
    ["Input.insertText", { text: "hello" }],
    ["DOM.setFileInputFiles", { files: [], backendNodeId: 1 }],
    ["Page.captureScreenshot", {}],
    ["Page.reload", {}],
  ];
  async function expectGated(h: Gate, sessionId = h.sessionId) {
    const start = h.connection.officeRefusals(h.assignment);
    for (const [method, params] of PAGE_COMMANDS)
      expect({
        method,
        ...(await command(h, method, params, sessionId)),
      }).toEqual({ method, ...refused });
    expect(h.connection.officeRefusals(h.assignment)).toBe(
      start + PAGE_COMMANDS.length,
    );
  }
  const read = (h: Gate, sessionId = h.sessionId) =>
    command(h, "Runtime.evaluate", { expression: "1" }, sessionId);

  // Task a42c729b: an event over the size cap is cut and then checked like
  // any event. The cut must not change the origin the gate reads.
  const oversized = (h: Gate, [method, params]: [string, Fields]) => {
    const message = {
      kind: "event",
      generation: h.connection.generation,
      assignment: h.assignment,
      method,
      params,
    };
    h.connection.receiveOversized(
      message,
      Buffer.byteLength(JSON.stringify(message)),
    );
  };
  const big = 9 * 1024 * 1024;

  test("an oversized event toward an office, cut to size, still closes the gate", async () => {
    const h = await gateHarness();
    try {
      expect(h.connection.officeGated(h.assignment)).toBe(false);
      // A long query string: the cut keeps the origin.
      oversized(h, request(`${OFFICE}/settings?q=${"x".repeat(big)}`));
      expect(h.connection.officeGated(h.assignment)).toBe(true);
      expect(h.connection.offered("agent")).toBe(h.assignment);
      expect(h.client.closed).toBe(false);
      await expectGated(h);
    } finally {
      h.connection.close();
    }
  });

  test("an oversized commit to an office whose URL a cut would move elsewhere still closes the gate", async () => {
    const h = await gateHarness();
    try {
      // Cut to its first 64 KiB, this URL loses the @ and names another
      // host. Its frame name brings the event over the cap.
      const url = `https://${"u".repeat(70 * 1024)}@office.test/`;
      expect(new URL(url).origin).toBe(OFFICE);
      const [method, params] = commit(url);
      fields(params.frame).name = "n".repeat(big);
      oversized(h, [method, params]);
      expect(h.connection.officeGated(h.assignment)).toBe(true);
      await expectGated(h);
    } finally {
      h.connection.close();
    }
  });

  test("a main-frame navigation toward a known office closes the page gate until a commit elsewhere", async () => {
    const h = await gateHarness();
    try {
      expect(await read(h)).toEqual(passes);
      expect(h.connection.officeGated(h.assignment)).toBe(false);
      expect(h.connection.offerOrigin(h.assignment)).toBe(SITE);

      event(h, request(`${OFFICE}/settings?tab=tokens`));
      // The gate stops the load. The stop is tracked like an action's command
      // (task f13e0bfb): the next action waits for it.
      expect(stops(h)).toEqual(["tab"]);
      expect(h.connection.pendingCount(h.assignment)).toBe(1);
      expect(h.connection.officeGated(h.assignment)).toBe(true);
      await expectGated(h);

      // Only a stop, or a navigation that leaves for a page that is not
      // refused, passes.
      expect(await command(h, "Page.stopLoading")).toEqual(passes);
      expect(await command(h, "Page.navigate", { url: `${OFFICE}/` })).toEqual(
        refused,
      );
      // A navigation that would run in the office document is no way out.
      for (const url of ["javascript:alert(1)", "data:text/html,x"])
        expect({
          url,
          ...(await command(h, "Page.navigate", { url })),
        }).toEqual({ url, ...refused });
      expect(
        await command(h, "Page.navigate", { url: `${SITE}/next` }),
      ).toEqual(passes);
      // A request is not a commit: the gate stays closed until one.
      event(h, request(`${SITE}/next`));
      expect(await read(h)).toEqual(refused);
      event(h, commit(`${SITE}/next`));
      expect(h.connection.officeGated(h.assignment)).toBe(false);
      expect(await read(h)).toEqual(passes);

      // A late answer to the gate's own stop, and a history read that shows
      // an office page, do not close the gate again.
      await drainGate(h, history(0, `${OFFICE}/`));
      expect(h.extension.closed).toBe(false);
      expect(gated(h)).toBe(false);
      expect(await read(h)).toEqual(passes);
    } finally {
      h.connection.close();
    }
  });

  // A tab Chrome activated from a prerender (task 69602671): its main
  // documents carry the main frame id, not the target id.
  test("on a tab whose main frame id moved, a main document toward an office closes the gate", async () => {
    const MOVED = "main-frame";
    // Learned from the frame tree when a client connects.
    const h = await gateHarness({ mainFrame: MOVED, retainGrant: true });
    try {
      event(h, request(`${OFFICE}/settings`, { frameId: MOVED }));
      expect(h.connection.officeGated(h.assignment)).toBe(true);
      event(h, commit(`${SITE}/next`, MOVED));
      expect(h.connection.officeGated(h.assignment)).toBe(false);
      event(h, response(`${OFFICE}/`, {}, { frameId: MOVED }));
      expect(h.connection.officeGated(h.assignment)).toBe(true);
      // A closed gate does not keep the next client from the id, and the
      // bridge's own look at the frame tree is no refused command.
      const refusals = h.connection.officeRefusals(h.assignment);
      // A client attaches once the gate's stops have answered.
      await drainGate(h, history(0, `${OFFICE}/`));
      h.agent.close();
      await attach(h, true, `${OFFICE}/`);
      expect(h.connection.officeRefusals(h.assignment)).toBe(refusals);
      expect(
        fields(
          fields(
            h.client.messages.find(
              (m) => m.method === "Target.attachedToTarget",
            )!.params,
          ).targetInfo,
        ).targetId,
      ).toBe(MOVED);
    } finally {
      h.connection.close();
    }
    // Learned from the main frame's commit on the tab, while no client is
    // connected and the frame tree fails. A child frame's commit and a
    // popup's main frame commit do not change it.
    const g = await gateHarness({
      mainFrame: { error: "No frame tree" },
      retainGrant: true,
    });
    try {
      g.agent.close();
      event(g, commit(`${SITE}/moved`, MOVED));
      event(g, [
        "Page.frameNavigated",
        {
          frame: {
            id: "child-frame",
            parentId: MOVED,
            loaderId: "child-loader",
            url: `${SITE}/child`,
            securityOrigin: SITE,
            mimeType: "text/html",
          },
          type: "Navigation",
        },
      ]);
      event(g, [
        "popup",
        {
          sessionId: "popup-session",
          targetInfo: {
            type: "page",
            targetId: "popup",
            openerId: "owned",
            url: `${SITE}/popup`,
          },
        },
      ]);
      event(g, commit(`${SITE}/popup`, "popup-frame"), "popup-session");
      // officeGated reads the leaf page: with the popup gone, the tab.
      event(g, ["popupDetached", { sessionId: "popup-session" }]);
      event(g, request(`${OFFICE}/`, { frameId: MOVED }));
      expect(g.connection.officeGated(g.assignment)).toBe(true);
      await drainGate(g, history(0, `${OFFICE}/`));
      await attach(g, true, `${OFFICE}/`);
      expect(
        g.client.messages
          .filter((m) => m.method === "Target.attachedToTarget")
          .map((m) => fields(fields(m.params).targetInfo).targetId),
      ).toStrictEqual([MOVED]);
    } finally {
      g.connection.close();
    }
  });

  test("a navigation to a known office is refused at the bridge with the gate open", async () => {
    const h = await gateHarness();
    try {
      for (const url of [
        `${OFFICE}/`,
        `${OFFICE}/api/tokens`,
        "HTTPS://OFFICE.TEST:443/x",
      ])
        expect(await command(h, "Page.navigate", { url })).toEqual(refused);
      expect(h.connection.officeRefusals(h.assignment)).toBe(3);
      expect(
        await command(h, "Page.navigate", { url: `${SITE}/other` }),
      ).toEqual(passes);
      expect(h.connection.officeGated(h.assignment)).toBe(false);
      expect(await read(h)).toEqual(passes);
    } finally {
      h.connection.close();
    }
  });

  const triggers: {
    name: string;
    events: [string, Fields][];
    closes: boolean;
  }[] = [
    {
      name: "a main-frame document request",
      events: [request(`${OFFICE}/`)],
      closes: true,
    },
    {
      name: "a redirect hop to the office",
      events: [
        request(`${SITE}/hop`),
        request(`${OFFICE}/`, { redirectedFrom: `${SITE}/hop` }),
      ],
      closes: true,
    },
    {
      name: "a main-frame commit",
      events: [commit(`${OFFICE}/tasks`)],
      closes: true,
    },
    {
      name: "a marked document response from an unknown origin",
      events: [response("https://unknown.test/", marked)],
      closes: true,
    },
    {
      // HTTP/2 sends header names in lower case.
      name: "a lower-case marker",
      events: [response("https://unknown.test/", { "x-isomux-office": "1" })],
      closes: true,
    },
    {
      name: "a document request elsewhere",
      events: [request("https://elsewhere.test/")],
      closes: false,
    },
    {
      name: "a subresource request to the office",
      events: [request(`${OFFICE}/icon.png`, { type: "Image" })],
      closes: false,
    },
    {
      name: "an iframe document request to the office",
      events: [request(`${OFFICE}/`, { frameId: "child-frame" })],
      closes: false,
    },
    {
      name: "an unmarked document response from an unknown origin",
      events: [response("https://unknown.test/", {})],
      closes: false,
    },
    {
      name: "a marked document response from the offer's own origin",
      events: [response(`${SITE}/page`, marked)],
      closes: false,
    },
    {
      name: "a marked subresource while the page is elsewhere",
      events: [
        commit(`${SITE}/page`),
        response("https://unknown.test/api", marked, { type: "XHR" }),
      ],
      closes: false,
    },
  ];
  for (const { name, events, closes } of triggers)
    test(`${name} ${closes ? "closes" : "leaves open"} the gate`, async () => {
      const h = await gateHarness();
      try {
        for (const e of events) event(h, e);
        expect(h.connection.officeGated(h.assignment)).toBe(closes);
        expect(stops(h)).toEqual(closes ? ["tab"] : []);
        expect(await read(h)).toEqual(closes ? refused : passes);
      } finally {
        h.connection.close();
      }
    });

  // Task f13e0bfb. The gate's own commands, answered as Chrome would: the
  // oldest unanswered one of method. A stop's answer leads to a history read.
  const sentGate = (h: Gate, method: string) =>
    h.extension.messages.filter(
      (m) =>
        m.kind === "command" &&
        m.method === "cdp" &&
        fields(m.params).method === method,
    );
  async function answer(
    h: Gate,
    method: string,
    result: Fields | Error = {},
  ): Promise<unknown> {
    const sent = sentGate(h, method).find((m) => !h.answered.has(m.id));
    if (!sent) throw new Error(`No unanswered ${method}`);
    h.answered.add(sent.id);
    h.connection.receive({
      kind: "result",
      generation: h.connection.generation,
      id: sent.id,
      ...(result instanceof Error
        ? { error: true, reason: result.message }
        : { result }),
    });
    // The bridge sends its next command after an await.
    await Bun.sleep(0);
    return fields(sent.params).sessionId;
  }
  const unanswered = (h: Gate, method: string) =>
    sentGate(h, method).filter((m) => !h.answered.has(m.id)).length;
  // Chrome's Page.getNavigationHistory answer: url of each entry, and the
  // entry the tab shows.
  const history = (currentIndex: number, ...urls: string[]): Fields => ({
    currentIndex,
    entries: urls.map((url, id) => ({
      id,
      url,
      userTypedURL: url,
      title: "",
      transitionType: "link",
    })),
  });
  // Answers every unanswered stop and history read; each read shows shown.
  async function drainGate(h: Gate, shown: Fields) {
    for (;;)
      if (unanswered(h, "Page.stopLoading"))
        await answer(h, "Page.stopLoading");
      else if (unanswered(h, "Page.getNavigationHistory"))
        await answer(h, "Page.getNavigationHistory", shown);
      else return;
  }
  // After a stop: answers it, then the history read with the tab's page.
  async function settleStop(h: Gate, shown: Fields) {
    const stop = await answer(h, "Page.stopLoading");
    expect(await answer(h, "Page.getNavigationHistory", shown)).toBe(stop);
  }
  const gated = (h: Gate) => h.connection.officeGated(h.assignment);
  const APP = "https://verisys.office.test";
  // The app host sends a visitor with no app cookie to its office's
  // /auth/app, which sends it back with a code (app-auth.ts).
  const hop = (office: string, app: string): [string, Fields][] => {
    const mint = `${office}/auth/app?app=verisys&r=%2Fdash`;
    const back = `${app}/__isomux/auth?code=c`;
    return [
      request(`${app}/dash`),
      request(mint, { redirectedFrom: `${app}/dash` }),
      request(back, { redirectedFrom: mint }),
      request(`${app}/dash`, { redirectedFrom: back }),
    ];
  };

  test("an app's sign-in hop through a known office keeps the gate open", async () => {
    const h = await gateHarness();
    try {
      // A learned office's apps sign in the same way as the seed's.
      event(
        h,
        response("https://learned.test/app.js", marked, { type: "Script" }),
      );
      for (const [office, app] of [
        [OFFICE, APP],
        ["https://learned.test", "https://verisys.learned.test"],
      ]) {
        expect(
          await command(h, "Page.navigate", { url: `${app}/dash` }),
        ).toEqual(passes);
        for (const e of hop(office, app)) event(h, e);
        expect({ office, gated: gated(h) }).toEqual({ office, gated: false });
        event(h, response(`${app}/dash`, {}));
        event(h, commit(`${app}/dash`));
        expect({ office, gated: gated(h) }).toEqual({ office, gated: false });
        expect(await read(h)).toEqual(passes);
      }
      expect(stops(h)).toEqual([]);
      expect(h.connection.officeRefusals(h.assignment)).toBe(0);
      // A navigation straight to the hop is still one to an office page.
      expect(
        await command(h, "Page.navigate", {
          url: `${OFFICE}/auth/app?app=verisys&r=%2F`,
        }),
      ).toEqual(refused);
    } finally {
      h.connection.close();
    }
  });

  test("a page that /auth/app answers itself closes the gate", async () => {
    const h = await gateHarness();
    try {
      const [first, mint] = hop(OFFICE, APP);
      event(h, first);
      event(h, mint);
      expect(gated(h)).toBe(false);
      // A signed-out member's login page, or an error page, on the office.
      const url = fields(fields(mint[1]).request).url as string;
      event(h, response(url, marked));
      expect(gated(h)).toBe(true);
      expect(stops(h)).toEqual(["tab"]);
      await expectGated(h);
    } finally {
      h.connection.close();
    }
  });

  // Near misses of the hop's path are office pages like any other.
  for (const path of [
    "/auth/app/",
    "/auth/apps",
    "/AUTH/app",
    "/auth/app%2f",
    "/x/auth/app",
  ])
    test(`a redirect hop to the office's ${path} closes the gate`, async () => {
      const h = await gateHarness();
      try {
        event(h, request(`${APP}/dash`));
        event(
          h,
          request(`${OFFICE}${path}?app=verisys`, {
            redirectedFrom: `${APP}/dash`,
          }),
        );
        expect(gated(h)).toBe(true);
        expect(stops(h)).toEqual(["tab"]);
      } finally {
        h.connection.close();
      }
    });

  test("a redirect through a refused office page reopens the gate on the page the tab still shows", async () => {
    const h = await gateHarness();
    const closes: number[] = [];
    h.connection.onGateClose(h.assignment, () => closes.push(1));
    try {
      const [first, mint] = hop(OFFICE, APP);
      event(h, first);
      event(h, mint);
      // A signed-out member: /auth/app sends the tab on to the login page.
      const login = `${OFFICE}/login?next=x`;
      event(
        h,
        request(login, {
          redirectedFrom: fields(fields(mint[1]).request).url as string,
        }),
      );
      expect(gated(h)).toBe(true);
      expect(stops(h)).toEqual(["tab"]);
      // The stop is an action like any other: the next one waits for it.
      expect(h.connection.pendingCount(h.assignment)).toBe(1);
      expect(closes).toEqual([1]);
      // The bridge asks the tab what it shows once the stop answers, and not
      // before.
      expect(unanswered(h, "Page.getNavigationHistory")).toBe(0);
      await answer(h, "Page.stopLoading");
      expect(gated(h)).toBe(true);
      expect(unanswered(h, "Page.getNavigationHistory")).toBe(1);
      // The entry the tab shows, not the newest one.
      await answer(
        h,
        "Page.getNavigationHistory",
        history(0, `${SITE}/start`, `${OFFICE}/forward`),
      );
      expect(gated(h)).toBe(false);
      expect(h.connection.pendingCount(h.assignment)).toBe(0);
      expect(await read(h)).toEqual(passes);
      expect(closes).toEqual([1]);
    } finally {
      h.connection.close();
    }
  });

  test("the gate reopens on the URL the tab reports, not the one the bridge last saw", async () => {
    const h = await gateHarness();
    try {
      // The bridge last saw the offered page; the tab shows an office page.
      event(h, request(`${OFFICE}/settings`));
      await settleStop(h, history(0, `${OFFICE}/settings`, `${SITE}/start`));
      expect(gated(h)).toBe(true);
      await expectGated(h);
      event(h, commit(`${SITE}/next`));
      expect(gated(h)).toBe(false);

      // A reopen keeps the URL it read: an office learned later finds the
      // page on it.
      event(h, request(`${OFFICE}/x`));
      await settleStop(h, history(0, "https://later.test/page"));
      expect(gated(h)).toBe(false);
      event(
        h,
        response("https://later.test/app.js", marked, { type: "Script" }),
      );
      expect(gated(h)).toBe(true);
    } finally {
      h.connection.close();
    }
  });

  test("a refused request after a stop keeps the gate closed and stops again", async () => {
    const h = await gateHarness();
    const closes: number[] = [];
    h.connection.onGateClose(h.assignment, () => closes.push(1));
    try {
      event(h, request(`${OFFICE}/a`));
      await answer(h, "Page.stopLoading");
      // Already closed: the page loads an office page again before the
      // bridge reads what the tab shows.
      event(h, request(`${OFFICE}/b`));
      expect(stops(h)).toEqual(["tab", "tab"]);
      expect(closes).toEqual([1]);
      // The first stop's read is out of date: no reopen.
      await answer(h, "Page.getNavigationHistory", history(0, `${SITE}/start`));
      expect(gated(h)).toBe(true);
      expect(await read(h)).toEqual(refused);
      // The second stop's read is current.
      await settleStop(h, history(0, `${SITE}/start`));
      expect(gated(h)).toBe(false);
      expect(await read(h)).toEqual(passes);
    } finally {
      h.connection.close();
    }
  });

  test("a gate stays closed when its stop or history read fails or names no page", async () => {
    const h = await gateHarness();
    try {
      event(h, request(`${OFFICE}/a`));
      await answer(h, "Page.stopLoading", new Error("No target"));
      expect(gated(h)).toBe(true);
      // Chrome answers a later stop; the history read fails.
      event(h, request(`${OFFICE}/b`));
      await answer(h, "Page.stopLoading");
      await answer(h, "Page.getNavigationHistory", new Error("No target"));
      expect(gated(h)).toBe(true);
      // A history with no entry at its index names no page.
      event(h, request(`${OFFICE}/c`));
      await settleStop(h, { currentIndex: 3, entries: [] });
      expect(gated(h)).toBe(true);
      expect(await read(h)).toEqual(refused);
      expect(h.connection.pendingCount(h.assignment)).toBe(0);
    } finally {
      h.connection.close();
    }
  });

  test("a popup's gate reads its own history to reopen", async () => {
    const h = await gateHarness();
    try {
      event(h, [
        "popup",
        {
          sessionId: "popup-session",
          targetInfo: {
            type: "page",
            targetId: "popup",
            openerId: "owned",
            url: `${SITE}/popup`,
          },
        },
      ]);
      event(
        h,
        request(`${OFFICE}/login`, { frameId: "popup" }),
        "popup-session",
      );
      expect(stops(h)).toEqual(["popup-session"]);
      expect(gated(h)).toBe(true);
      await settleStop(h, history(0, `${SITE}/popup`));
      expect(gated(h)).toBe(false);
    } finally {
      h.connection.close();
    }
  });

  test("a marked response teaches its origin to every connection of the process", async () => {
    const h = await gateHarness();
    const other = peer();
    const second = h.bridge.connect(credentials[1], other);
    try {
      // A subresource is enough to learn; it does not close the gate.
      event(
        h,
        response("https://learned.test/app.js", marked, { type: "Script" }),
      );
      expect(h.connection.officeGated(h.assignment)).toBe(false);
      await offer(second, other.messages, "agent-2", "second-tab", `${SITE}/b`);
      const client = peer();
      const agent = second.assign("agent-2", client);
      await autoAttachBrowser(
        second,
        other.messages,
        agent,
        "second-tab",
        1,
        `${SITE}/b`,
      );
      const sessionId = fields(
        client.messages.find((m) => m.method === "Target.attachedToTarget")!
          .params,
      ).sessionId;
      const before = other.messages.length;
      const work = agent.receive({
        id: 2,
        method: "Page.navigate",
        params: { url: "https://learned.test/" },
        sessionId,
      });
      for (let i = 0; i < 50 && other.messages.length === before; i++)
        await Promise.resolve();
      const forwarded = other.messages.slice(before);
      for (const sent of forwarded)
        second.receive({
          kind: "result",
          generation: second.generation,
          id: sent.id,
          result: {},
        });
      await work;
      expect(forwarded).toHaveLength(0);
      expect(client.messages.find((m) => m.id === 2)?.error).toBeDefined();
    } finally {
      second.close();
      h.connection.close();
    }
  });

  test("the seed is read at each check, normalized, and a bad value is skipped", async () => {
    const seed = ["HTTPS://Office.Test:443/some/path", "not a url"];
    const h = await gateHarness({ offices: () => seed });
    try {
      expect(await read(h)).toEqual(passes);
      expect(await command(h, "Page.navigate", { url: `${OFFICE}/x` })).toEqual(
        refused,
      );
      // The public origin changed after the bridge was built.
      seed.push("https://moved.test");
      expect(
        await command(h, "Page.navigate", { url: "https://moved.test/" }),
      ).toEqual(refused);
    } finally {
      h.connection.close();
    }
  });

  test("an office page that committed unseen is gated once its origin is known", async () => {
    // A commit to an origin the process has not learned yet leaves the gate
    // open; the first marked response from that origin closes it.
    const seen = await gateHarness();
    try {
      event(seen, commit("https://late.test/"));
      expect(await read(seen)).toEqual(passes);
      event(
        seen,
        response("https://late.test/assets/main.js", marked, {
          type: "Script",
        }),
      );
      expect(seen.connection.officeGated(seen.assignment)).toBe(true);
      expect(stops(seen)).toEqual(["tab"]);
      expect(await read(seen)).toEqual(refused);
    } finally {
      seen.connection.close();
    }
    // A new client's first frame tree read is the only sight of a page that
    // committed while no client watched: a known office closes the gate, and
    // an unknown one is checked again when its origin is learned.
    for (const [url, closesAtOnce] of [
      [`${OFFICE}/`, true],
      ["https://later.test/", false],
    ] as const) {
      const h = await gateHarness();
      try {
        expect(
          await command(h, "Page.getFrameTree", {}, h.sessionId, {
            frameTree: { frame: { id: "owned", loaderId: "l", url } },
          }),
        ).toEqual(passes);
        expect({ url, gated: h.connection.officeGated(h.assignment) }).toEqual({
          url,
          gated: closesAtOnce,
        });
        if (!closesAtOnce) {
          event(h, response(`${url}api/state`, marked, { type: "Fetch" }));
          expect(h.connection.officeGated(h.assignment)).toBe(true);
        }
        expect(await read(h)).toEqual(refused);
      } finally {
        h.connection.close();
      }
    }
  });

  // Task 753795a9. A client's first frame tree read is the gate's own sight of
  // the page, so the gate closes on it even when the client left before the
  // answer: the next client must not find the office page open.
  test("a frame tree read that finds an office closes the gate after its client left", async () => {
    const h = await gateHarness({ retainGrant: true });
    try {
      const before = h.extension.messages.length;
      const work = h.agent.receive({
        id: ++h.ids,
        method: "Page.getFrameTree",
        params: {},
        sessionId: h.sessionId,
      });
      for (let i = 0; i < 50 && h.extension.messages.length === before; i++)
        await Promise.resolve();
      const read = h.extension.messages
        .slice(before)
        .find(
          (m) =>
            m.method === "cdp" &&
            fields(m.params).method === "Page.getFrameTree",
        );
      expect(read).toBeDefined();
      h.agent.close();
      expect(h.connection.pendingCount(h.assignment)).toBe(1);
      expect(stops(h)).toEqual([]);
      h.connection.receive({
        kind: "result",
        generation: h.connection.generation,
        id: read!.id,
        result: {
          frameTree: {
            frame: { id: "owned", loaderId: "l", url: `${OFFICE}/` },
          },
        },
      });
      await work;
      expect(h.connection.officeGated(h.assignment)).toBe(true);
      expect(stops(h)).toEqual(["tab"]);
    } finally {
      h.connection.close();
    }
  });

  test("a tab the member offered on an office stays usable on that office only", async () => {
    const h = await gateHarness({
      offerUrl: `${OFFICE}/tasks`,
      offices: () => [OFFICE, "https://second.test"],
    });
    try {
      expect(h.connection.offerOrigin(h.assignment)).toBe(OFFICE);
      event(h, request(`${OFFICE}/settings`));
      event(h, response(`${OFFICE}/settings`, marked));
      event(h, commit(`${OFFICE}/settings`));
      expect(h.connection.officeGated(h.assignment)).toBe(false);
      expect(await read(h)).toEqual(passes);
      expect(
        await command(h, "Page.navigate", { url: `${OFFICE}/integrations` }),
      ).toEqual(passes);
      expect(
        await command(h, "Page.navigate", { url: "https://second.test/" }),
      ).toEqual(refused);
      event(h, request("https://second.test/"));
      expect(h.connection.officeGated(h.assignment)).toBe(true);
      expect(await read(h)).toEqual(refused);
    } finally {
      h.connection.close();
    }
  });

  test("a popup has its own gate, and the leaf page decides officeGated", async () => {
    const h = await gateHarness();
    try {
      event(h, [
        "popup",
        {
          sessionId: "popup-session",
          targetInfo: {
            type: "page",
            targetId: "popup",
            openerId: "owned",
            url: `${SITE}/popup`,
          },
        },
      ]);
      expect(await read(h, "popup-session")).toEqual(passes);
      // The popup's main frame id is the popup's target id.
      event(h, request(`${OFFICE}/`, { frameId: "popup" }), "popup-session");
      expect(stops(h)).toEqual(["popup-session"]);
      expect(h.connection.officeGated(h.assignment)).toBe(true);
      await expectGated(h, "popup-session");
      // The opener tab is not gated by its popup.
      expect(await read(h)).toEqual(passes);
      event(h, ["popupDetached", { sessionId: "popup-session" }]);
      expect(h.connection.officeGated(h.assignment)).toBe(false);
      expect(await read(h)).toEqual(passes);
    } finally {
      h.connection.close();
    }
  });

  // leafUnset (task d5623ac5): a client whose setup of a page the gate
  // refused never set that page up, and hangs there once the gate opens.
  // Playwright's setup commands are Page.enable, sent first, and
  // Page.createIsolatedWorld, sent after the frame tree answers.
  const popupOn = (url: string): [string, Fields] => [
    "popup",
    {
      sessionId: "popup-session",
      targetInfo: { type: "page", targetId: "popup", openerId: "owned", url },
    },
  ];
  test("leafUnset names the leaf page whose setup the gate refused for the current client", async () => {
    const h = await gateHarness({ retainGrant: true });
    try {
      event(h, popupOn(`${SITE}/popup`));
      event(h, commit(`${OFFICE}/`));
      // The tab still shows the office: the gate stays closed.
      await answer(h, "Page.stopLoading");
      await answer(h, "Page.getNavigationHistory", history(0, `${OFFICE}/`));
      h.agent.close();
      await attach(h, true, `${OFFICE}/`);
      // The condition: the new client's setup of the tab is refused.
      expect(await command(h, "Page.enable")).toEqual(refused);
      // The popup is the leaf, and its setup passed.
      expect(await command(h, "Page.enable", {}, "popup-session")).toEqual(
        passes,
      );
      expect(h.connection.leafUnset(h.assignment)).toBe(false);
      event(h, ["popupDetached", { sessionId: "popup-session" }]);
      expect(h.connection.leafUnset(h.assignment)).toBe(true);
      event(h, commit(`${SITE}/next`));
      expect(h.connection.officeGated(h.assignment)).toBe(false);
      expect(h.connection.leafUnset(h.assignment)).toBe(true);
      // The next client sets the page up.
      h.agent.close();
      await attach(h, true, `${SITE}/next`);
      expect(h.connection.leafUnset(h.assignment)).toBe(false);
    } finally {
      h.connection.close();
    }
  });

  test("leafUnset counts the page's own setup commands only", async () => {
    const h = await gateHarness();
    try {
      event(h, [
        "Target.attachedToTarget",
        {
          sessionId: "child-session",
          targetInfo: { targetId: "child-target", type: "iframe" },
        },
      ]);
      event(h, commit(`${OFFICE}/`));
      // The condition for each: the gate refused it.
      expect(await command(h, "Page.enable", {}, "child-session")).toEqual(
        refused,
      );
      expect(await read(h)).toEqual(refused);
      expect(await command(h, "DOM.getDocument")).toEqual(refused);
      event(h, commit(`${SITE}/next`));
      expect(h.connection.leafUnset(h.assignment)).toBe(false);
      event(h, commit(`${OFFICE}/`));
      expect(
        await command(h, "Page.createIsolatedWorld", {
          frameId: "owned",
          worldName: "utility",
        }),
      ).toEqual(refused);
      event(h, commit(`${SITE}/again`));
      expect(h.connection.leafUnset(h.assignment)).toBe(true);
    } finally {
      h.connection.close();
    }
  });

  test("leafUnset names a popup announced on an office that its own script then left", async () => {
    const h = await gateHarness();
    try {
      event(h, popupOn(`${OFFICE}/`));
      expect(await command(h, "Page.enable", {}, "popup-session")).toEqual(
        refused,
      );
      expect(h.connection.leafUnset(h.assignment)).toBe(true);
      event(h, commit(`${SITE}/popup`, "popup"), "popup-session");
      expect(h.connection.officeGated(h.assignment)).toBe(false);
      expect(h.connection.leafUnset(h.assignment)).toBe(true);
      // The tab, now the leaf again, was set up.
      event(h, ["popupDetached", { sessionId: "popup-session" }]);
      expect(h.connection.leafUnset(h.assignment)).toBe(false);
    } finally {
      h.connection.close();
    }
  });

  // tabs (task 34659f31): an entry whose leaf page is gated says so and
  // carries nothing read from that page; once the leaf leaves the office, no
  // field carries the office page it was on. Both leaf kinds: the offered tab
  // itself, and a popup opened on the office (an owner-invite link, whose URL
  // carries a token).
  for (const leaf of ["offered tab", "popup"] as const)
    test(`tabs flags a ${leaf} on a refused office page and keeps its url and title out`, async () => {
      const h = await gateHarness();
      try {
        const invite = `${OFFICE}/i/invite-token-secret`;
        const session = leaf === "popup" ? "popup-session" : undefined;
        const frameId = leaf === "popup" ? "popup" : "owned";
        if (leaf === "popup")
          // Chrome reports the popup's pending URL when it attaches.
          event(h, [
            "popup",
            {
              sessionId: "popup-session",
              targetInfo: {
                type: "page",
                targetId: "popup",
                openerId: "owned",
                title: "Office invite",
                url: invite,
              },
            },
          ]);
        else event(h, commit(invite));
        // The condition: the leaf's gate is closed.
        expect(h.connection.officeGated(h.assignment)).toBe(true);
        const [gated] = h.bridge.targets("member", "agent");
        expect(gated).toEqual({
          target: expect.any(String) as string,
          scope: { kind: "agent", agentId: "agent" },
          browser: "",
          member: "",
          title: "",
          url: "",
          officePageRefused: true,
        });
        event(h, commit(`${SITE}/after`, frameId), session);
        expect(h.connection.officeGated(h.assignment)).toBe(false);
        const tabs = h.bridge.targets("member", "agent");
        expect(tabs).toHaveLength(1);
        // Same target: the offer did not change.
        expect(tabs[0].target).toBe(gated.target);
        expect("officePageRefused" in tabs[0]).toBe(false);
        expect(tabs[0].url).toBe(`${SITE}/after`);
        expect(JSON.stringify(tabs[0])).not.toMatch(/invite|office\.test/i);
      } finally {
        h.connection.close();
      }
    });

  test("iframe sessions follow the gate of their page and never close it", async () => {
    const h = await gateHarness();
    try {
      event(h, [
        "Target.attachedToTarget",
        {
          sessionId: "child-session",
          targetInfo: { targetId: "child-target", type: "iframe" },
        },
      ]);
      // An office document inside an iframe session does not close the page
      // gate: Chrome refuses to frame an office.
      event(h, commit(`${OFFICE}/`, "child-target"), "child-session");
      event(
        h,
        response(`${OFFICE}/`, marked, { frameId: "child-target" }),
        "child-session",
      );
      expect(h.connection.officeGated(h.assignment)).toBe(false);
      expect(await read(h, "child-session")).toEqual(passes);
      expect(await read(h)).toEqual(passes);
      event(h, commit(`${OFFICE}/`));
      expect(await read(h)).toEqual(refused);
      expect(await read(h, "child-session")).toEqual(refused);
    } finally {
      h.connection.close();
    }
  });

  test("debugger recovery keeps a closed gate and the pinned offer origin", async () => {
    const h = await gateHarness({ retainGrant: true });
    try {
      event(h, commit(`${OFFICE}/`));
      expect(h.connection.officeGated(h.assignment)).toBe(true);
      event(h, ["recovering", {}]);
      event(h, ["recovered", {}]);
      expect(h.client.closed).toBe(true);
      await attach(h, true, `${OFFICE}/`);
      expect(h.connection.offerOrigin(h.assignment)).toBe(SITE);
      expect(h.connection.officeGated(h.assignment)).toBe(true);
      expect(await read(h)).toEqual(refused);
      event(h, commit(`${SITE}/back`));
      expect(await read(h)).toEqual(passes);
    } finally {
      h.connection.close();
    }
  });

  // leaveOffice (task 662ed08b): a goto that starts on a gated page leaves
  // through the bridge, because a new client cannot attach there. It settles
  // on the commit of its own navigation only.
  const navigations = (h: Gate) =>
    h.extension.messages.filter(
      (m) =>
        m.kind === "command" &&
        m.method === "cdp" &&
        fields(m.params).method === "Page.navigate",
    );
  // Starts a leave and waits until its Page.navigate reached the extension.
  async function leave(
    h: Gate,
    url: string,
    deadline = performance.now() + 5000,
  ) {
    const before = navigations(h).length;
    let state: "pending" | "resolved" | "rejected" = "pending";
    let error: unknown;
    const done = h.connection.leaveOffice(h.assignment, url, deadline).then(
      () => {
        state = "resolved";
      },
      (reason: unknown) => {
        state = "rejected";
        error = reason;
      },
    );
    for (let i = 0; i < 50 && navigations(h).length === before; i++)
      await Promise.resolve();
    const sent = navigations(h).slice(before);
    return {
      sent,
      done,
      state: async () => {
        await Bun.sleep(1);
        return state;
      },
      error: () => error,
      answer: (result: Fields) =>
        h.connection.receive({
          kind: "result",
          generation: h.connection.generation,
          id: sent[0].id,
          result,
        }),
    };
  }

  for (const order of ["answer first", "commit first"] as const)
    test(`leaveOffice navigates a gated page once and settles on its own commit, ${order}`, async () => {
      const h = await gateHarness();
      try {
        event(h, commit(`${OFFICE}/`));
        expect(h.connection.officeGated(h.assignment)).toBe(true);
        const l = await leave(h, `${SITE}/away`);
        expect(l.sent.map((m) => fields(m.params))).toEqual([
          {
            method: "Page.navigate",
            params: { url: `${SITE}/away` },
          },
        ]);
        const answer = { frameId: "owned", loaderId: "away" };
        if (order === "answer first") l.answer(answer);
        // A late commit of the office load the gate stopped is not this
        // navigation's.
        event(h, commit(`${OFFICE}/late`, "owned", "office"));
        expect(await l.state()).toBe("pending");
        event(h, commit(`${SITE}/away`, "owned", "away"));
        if (order === "commit first") l.answer(answer);
        expect(await l.state()).toBe("resolved");
        expect(h.connection.officeGated(h.assignment)).toBe(false);
        expect(navigations(h)).toHaveLength(1);
      } finally {
        h.connection.close();
      }
    });

  test("leaveOffice rejects at once when its navigation commits a refused page", async () => {
    const h = await gateHarness();
    try {
      event(h, commit(`${OFFICE}/`));
      const l = await leave(h, `${SITE}/hop`);
      expect(l.sent).toHaveLength(1);
      l.answer({ frameId: "owned", loaderId: "hop" });
      // The site redirects back to the office.
      event(h, request(`${SITE}/hop`));
      event(h, request(`${OFFICE}/`, { redirectedFrom: `${SITE}/hop` }));
      event(h, commit(`${OFFICE}/`, "owned", "hop"));
      expect(await l.state()).toBe("rejected");
      expect(h.connection.officeGated(h.assignment)).toBe(true);
    } finally {
      h.connection.close();
    }
  });

  // Task 6bc36bc6: a navigation that failed with a network error commits
  // Chrome's error page under its loader after Page.navigate answers, and a
  // goto sent at once met that commit. The leave rejects after the commit,
  // or at a bound. ERR_ABORTED and a download commit no error page.
  const ERROR_PAGE = "chrome-error://chromewebdata/";
  const failed = (errorText: string) => ({
    frameId: "owned",
    loaderId: "fail",
    errorText,
  });
  const connRefused = failed("net::ERR_CONNECTION_REFUSED");
  const download = { frameId: "owned", loaderId: "file", isDownload: true };
  // How long from the answer to the rejection, at most: never the deadline.
  const within = { none: 500, first: 500, later: 800, never: 3000 };
  for (const [name, result, errorPage] of [
    ["an aborted navigation at once", failed("net::ERR_ABORTED"), "none"],
    ["a download at once", download, "none"],
    ["a network error once its error page commits", connRefused, "later"],
    [
      "a network error whose error page came first at once",
      connRefused,
      "first",
    ],
    [
      "a network error that gets no error page at a bound",
      connRefused,
      "never",
    ],
  ] as const)
    test(`leaveOffice rejects ${name}`, async () => {
      const h = await gateHarness();
      try {
        event(h, commit(`${OFFICE}/`));
        const l = await leave(h, `${SITE}/file`);
        expect(l.sent).toHaveLength(1);
        if (errorPage === "first")
          event(h, commit(ERROR_PAGE, "owned", "fail"));
        const answered = performance.now();
        l.answer(result);
        if (errorPage === "later" || errorPage === "never") {
          // Another loader's commit is not this navigation's error page.
          event(h, commit(ERROR_PAGE, "owned", "other"));
          await Bun.sleep(300);
          expect(await l.state()).toBe("pending");
        }
        if (errorPage === "later")
          event(h, commit(ERROR_PAGE, "owned", "fail"));
        await Promise.race([l.done, Bun.sleep(3000)]);
        expect(await l.state()).toBe("rejected");
        expect(performance.now() - answered).toBeLessThan(within[errorPage]);
        if (errorPage === "none")
          expect(h.connection.officeGated(h.assignment)).toBe(true);
        else expect(String(l.error())).toContain(connRefused.errorText);
      } finally {
        h.connection.close();
      }
    });

  test("leaveOffice rejects at its deadline when the navigation never commits, and a later leave works", async () => {
    const h = await gateHarness();
    try {
      event(h, commit(`${OFFICE}/`));
      const first = await leave(h, `${SITE}/slow`, performance.now() + 50);
      expect(first.sent).toHaveLength(1);
      first.answer({ frameId: "owned", loaderId: "slow" });
      expect(await first.state()).toBe("pending");
      await Promise.race([first.done, Bun.sleep(1000)]);
      expect(await first.state()).toBe("rejected");
      const second = await leave(h, `${SITE}/after`);
      expect(second.sent).toHaveLength(1);
      second.answer({ frameId: "owned", loaderId: "after" });
      event(h, commit(`${SITE}/after`, "owned", "after"));
      expect(await second.state()).toBe("resolved");
    } finally {
      h.connection.close();
    }
  });

  test("leaveOffice rejects when the gated popup it navigates goes away", async () => {
    const h = await gateHarness();
    try {
      event(h, [
        "popup",
        {
          sessionId: "popup-session",
          targetInfo: {
            type: "page",
            targetId: "popup",
            openerId: "owned",
            url: `${SITE}/popup`,
          },
        },
      ]);
      event(h, commit(`${OFFICE}/`, "popup"), "popup-session");
      expect(h.connection.officeGated(h.assignment)).toBe(true);
      const l = await leave(h, `${SITE}/away`);
      // The popup is the leaf: the leave navigates it, not the tab.
      expect(l.sent.map((m) => fields(m.params).sessionId)).toEqual([
        "popup-session",
      ]);
      l.answer({ frameId: "popup", loaderId: "away" });
      event(h, ["popupDetached", { sessionId: "popup-session" }]);
      expect(await l.state()).toBe("rejected");
    } finally {
      h.connection.close();
    }
  });

  test("leaveOffice rejects when the grant ends while it waits", async () => {
    const h = await gateHarness();
    try {
      event(h, commit(`${OFFICE}/`));
      const l = await leave(h, `${SITE}/away`);
      expect(l.sent).toHaveLength(1);
      l.answer({ frameId: "owned", loaderId: "away" });
      expect(await l.state()).toBe("pending");
      h.connection.close();
      expect(await l.state()).toBe("rejected");
    } finally {
      h.connection.close();
    }
  });

  test("leaveOffice sends nothing toward an office or a URL that is not http(s)", async () => {
    const h = await gateHarness();
    try {
      event(h, commit(`${OFFICE}/`));
      for (const url of [
        `${OFFICE}/settings`,
        "javascript:alert(1)",
        "data:text/html,x",
      ]) {
        const l = await leave(h, url);
        expect({ url, state: await l.state() }).toEqual({
          url,
          state: "rejected",
        });
      }
      expect(navigations(h)).toEqual([]);
    } finally {
      h.connection.close();
    }
  });
});

// Chrome keeps auto-attach on (waitForDebuggerOnStart) after a retained
// client leaves, and it announces an auto-attached frame only once per
// debugger session. The bridge resumes the frames nobody else will resume
// and announces earlier frames to each client, as Chrome does for a new one.
describe("child frames across clients", () => {
  type H = Awaited<ReturnType<typeof harness>>;
  type Client = ReturnType<H["connection"]["assign"]>;
  const frameInfo = (targetId: string) => ({
    targetId,
    type: "iframe",
    parentFrameId: "owned",
    parentId: "owned",
    url: "",
    title: "",
    attached: true,
  });
  const attachChild = (
    h: H,
    child: string,
    waiting: boolean,
    parent?: string,
  ) =>
    h.connection.receive({
      kind: "event",
      generation: h.connection.generation,
      assignment: h.connection.offered("agent"),
      method: "Target.attachedToTarget",
      ...(parent ? { sessionId: parent } : {}),
      params: {
        sessionId: child,
        targetInfo: frameInfo(`${child}-target`),
        waitingForDebugger: waiting,
      },
    });
  const detachChild = (h: H, child: string) =>
    h.connection.receive({
      kind: "event",
      generation: h.connection.generation,
      assignment: h.connection.offered("agent"),
      method: "Target.detachedFromTarget",
      params: { sessionId: child, targetId: `${child}-target` },
    });
  // Bridge-side resumes and client resumes both reach the extension.
  const resumes = (h: H) =>
    h.extension.messages
      .filter(
        (m) =>
          m.method === "cdp" &&
          fields(m.params).method === "Runtime.runIfWaitingForDebugger",
      )
      .map((m) => fields(m.params).sessionId);
  const announced = (client: ReturnType<typeof peer>) =>
    client.messages
      .filter(
        (m) =>
          m.method === "Target.attachedToTarget" &&
          fields(fields(m.params).targetInfo).type === "iframe",
      )
      .map((m) => ({
        parent: m.sessionId,
        child: fields(m.params).sessionId,
        targetInfo: fields(m.params).targetInfo,
        waiting: fields(m.params).waitingForDebugger,
      }));
  const lastCdp = async (h: H, method: string) => {
    for (let i = 0; i < 20; i++) {
      const command = h.extension.messages.at(-1);
      if (command?.method === "cdp" && fields(command.params).method === method)
        return command;
      await Promise.resolve();
    }
    throw new Error(`${method} did not reach the extension`);
  };
  const result = (h: H, command: Fields) =>
    h.connection.receive({
      kind: "result",
      generation: h.connection.generation,
      id: command.id,
      result: {},
    });
  // Playwright turns auto-attach on for each frame session it opens. The
  // optional hooks deliver extension traffic before the result (Chrome
  // announces existing frames first) and right after it.
  const autoAttach = async (
    h: H,
    client: Client,
    sessionId: unknown,
    hooks: { before?: () => void; after?: () => void } = {},
  ) => {
    const work = client.receive({
      id: 900,
      sessionId,
      method: "Target.setAutoAttach",
      params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
    });
    const command = await lastCdp(h, "Target.setAutoAttach");
    expect(fields(command.params).sessionId ?? sessionId).toBe(sessionId);
    hooks.before?.();
    result(h, command);
    hooks.after?.();
    await work;
  };

  test("a frame that starts while no client is connected is resumed when it waits", async () => {
    const h = await harness(true);
    try {
      const { sessionId, assignment } = await create(h);
      await autoAttach(h, h.agent, sessionId);
      h.agent.close();
      expect(h.connection.offered("agent")).toBe(assignment);
      attachChild(h, "waiting", true);
      attachChild(h, "running", false);
      attachChild(h, "nested", true, "waiting");
      expect(resumes(h)).toEqual(["waiting", "nested"]);
      expect(h.client.messages.some((m) => m.method === "cdp")).toBe(false);
      // The resume is outside the action fence: an unanswered one does not
      // block the next client, and its late result changes nothing.
      expect(h.connection.pendingCount(assignment)).toBe(0);
      const nextPeer = peer();
      h.connection.assign("agent", nextPeer, true);
      const [first] = h.extension.messages.filter(
        (m) =>
          m.method === "cdp" &&
          fields(m.params).method === "Runtime.runIfWaitingForDebugger",
      );
      result(h, first);
      expect(nextPeer.closed).toBe(false);
      expect(nextPeer.messages).toEqual([]);
      expect(h.connection.offered("agent")).toBe(assignment);
    } finally {
      h.connection.close();
    }
  });

  test("a retained client's close resumes only the frames it left waiting", async () => {
    const h = await harness(true);
    try {
      const { sessionId } = await create(h);
      await autoAttach(h, h.agent, sessionId);
      attachChild(h, "left", true);
      attachChild(h, "resumed", true);
      attachChild(h, "running", false);
      expect(announced(h.client).map((a) => a.child)).toEqual([
        "left",
        "resumed",
        "running",
      ]);
      // A connected client resumes its own frames.
      expect(resumes(h)).toEqual([]);
      const work = h.agent.receive({
        id: 5,
        sessionId: "resumed",
        method: "Runtime.runIfWaitingForDebugger",
        params: {},
      });
      result(h, await lastCdp(h, "Runtime.runIfWaitingForDebugger"));
      await work;
      expect(resumes(h)).toEqual(["resumed"]);
      h.agent.close();
      expect(resumes(h)).toEqual(["resumed", "left"]);
      h.agent.close();
      expect(resumes(h)).toEqual(["resumed", "left"]);
    } finally {
      h.connection.close();
    }
  });

  test("a later client learns each earlier frame once, on auto-attach of its parent", async () => {
    const h = await harness(true);
    try {
      const { sessionId } = await create(h);
      await autoAttach(h, h.agent, sessionId);
      attachChild(h, "frame", true);
      await autoAttach(h, h.agent, "frame");
      attachChild(h, "nested", false, "frame");
      h.agent.close();
      attachChild(h, "gone", false);
      detachChild(h, "gone");

      const nextPeer = peer();
      const next = h.connection.assign("agent", nextPeer, true);
      await autoAttachBrowser(
        h.connection,
        h.extension.messages,
        next,
        "owned",
        1,
      );
      expect(
        nextPeer.messages.some((m) => m.method === "Target.attachedToTarget"),
      ).toBe(true);
      expect(announced(nextPeer)).toEqual([]);

      await autoAttach(h, next, sessionId);
      // Chrome's own targetInfo, with the parentFrameId Playwright places the
      // frame by, and the frame's waiting state now: the close resumed it.
      expect(announced(nextPeer)).toEqual([
        {
          parent: sessionId,
          child: "frame",
          targetInfo: frameInfo("frame-target"),
          waiting: false,
        },
      ]);
      await autoAttach(h, next, sessionId);
      expect(announced(nextPeer)).toHaveLength(1);

      await autoAttach(h, next, "frame");
      await autoAttach(h, next, "frame");
      expect(announced(nextPeer).map((a) => [a.parent, a.child])).toEqual([
        [sessionId, "frame"],
        ["frame", "nested"],
      ]);
    } finally {
      h.connection.close();
    }
  });

  test("a frame that attaches before the client turns on auto-attach is held, then announced once", async () => {
    const h = await harness();
    try {
      const { sessionId } = await create(h);
      attachChild(h, "early", true);
      expect(announced(h.client)).toEqual([]);
      // The client is connected, so the frame is its to resume.
      expect(resumes(h)).toEqual([]);
      await autoAttach(h, h.agent, sessionId, {
        before: () => attachChild(h, "existing", false),
        after: () => attachChild(h, "racing", false),
      });
      const first = announced(h.client);
      expect(first.map((a) => a.child).sort()).toEqual([
        "early",
        "existing",
        "racing",
      ]);
      expect(first.every((a) => a.parent === sessionId)).toBe(true);
      expect(first.find((a) => a.child === "early")!.waiting).toBe(true);
      attachChild(h, "live", true);
      expect(announced(h.client).map((a) => a.child)).toHaveLength(4);
      expect(announced(h.client).at(-1)!.child).toBe("live");
      await autoAttach(h, h.agent, sessionId);
      expect(announced(h.client)).toHaveLength(4);
      expect(resumes(h)).toEqual([]);
    } finally {
      h.connection.close();
    }
  });

  // Task 42b421d9: Chrome puts a body of up to 64 KB twice in a request
  // event. It reads maxPostDataSize 0 as that default.
  test("Chrome is asked for request events without bodies, on the page and in its frames", async () => {
    const h = await harness();
    try {
      const { sessionId } = await create(h);
      await autoAttach(h, h.agent, sessionId);
      attachChild(h, "frame", false);
      for (const [id, session] of [
        [21, sessionId],
        [22, "frame"],
      ]) {
        const work = h.agent.receive({
          id,
          sessionId: session,
          method: "Network.enable",
          params: {},
        });
        const sent = await lastCdp(h, "Network.enable");
        expect(fields(sent.params).params).toEqual({ maxPostDataSize: 1 });
        result(h, sent);
        await work;
        expect(h.client.messages.find((m) => m.id === id)?.result).toEqual({});
      }
    } finally {
      h.connection.close();
    }
  });

  // A command that Chrome never answers fences its grant until a ceiling
  // after its own timeout. Then the office retires the CDP client, as a
  // debugger detach does, and keeps the grant (task f499efba, hold B).
  const PREFIX = "[browser-extension] ";
  const logged = (info: { mock: { calls: unknown[][] } }) =>
    info.mock.calls
      .map((call) => String(call[0]))
      .filter((line) => line.startsWith(PREFIX))
      .map((line) => JSON.parse(line.slice(PREFIX.length)) as Fields);

  test("an unanswered command fences its grant only until the ceiling; then its client retires and the grant stays", async () => {
    const time = fakeTimeline();
    const info = spyOn(console, "info").mockImplementation(() => {});
    const h = await harness(true, time.clock);
    try {
      const { sessionId, assignment } = await create(h);
      await autoAttach(h, h.agent, sessionId);
      attachChild(h, "child", false);
      attachChild(h, "left", true);
      const main = h.agent.receive({
        id: 7,
        sessionId,
        method: "Input.insertText",
        params: { text: "private fixture" },
      });
      const mainCommand = await lastCdp(h, "Input.insertText");
      const child = h.agent.receive({
        id: 8,
        sessionId: "child",
        method: "Runtime.evaluate",
        params: { expression: "1" },
      });
      const childCommand = await lastCdp(h, "Runtime.evaluate");
      h.connection.receive(
        {
          kind: "event",
          generation: h.connection.generation,
          assignment,
          method: "Page.loadEventFired",
          params: {},
        },
        1234,
      );
      await time.advanceTo(30_000);
      await Promise.all([main, child]);
      expect(h.connection.pendingCount(assignment)).toBe(2);
      expect(h.connection.pendingTimedOut(assignment)).toBe(true);
      // The ceiling counts from the command timeout, not from the send.
      await time.advanceTo(30_000 + FENCE_CEILING_MS - 1);
      expect(h.connection.pendingCount(assignment)).toBe(2);
      expect(h.client.closed).toBe(false);
      expect(resumes(h)).toEqual([]);
      expect(() => h.connection.assign("agent", peer(), true)).toThrow();
      await time.advanceTo(30_000 + FENCE_CEILING_MS);
      expect(h.connection.pendingCount(assignment)).toBe(0);
      expect(h.client.closed).toBe(true);
      // The debugger stays attached: the frame the client left waiting is
      // resumed, as at a retained close.
      expect(resumes(h)).toEqual(["left"]);
      expect(h.connection.offered("agent")).toBe(assignment);
      expect(h.connection.targets("agent")).toHaveLength(1);
      expect(h.extension.closed).toBe(false);
      expect(h.extension.messages.some((m) => m.method === "detach")).toBe(
        false,
      );

      // The next client attaches; late results of the old commands reach
      // nobody and do not fence it.
      const next = peer();
      const nextAgent = h.connection.assign("agent", next, true);
      const oldMessages = h.client.messages.length;
      result(h, mainCommand);
      result(h, childCommand);
      expect(h.client.messages).toHaveLength(oldMessages);
      expect(next.messages).toEqual([]);
      expect(h.connection.pendingCount(assignment)).toBe(0);
      await autoAttachBrowser(
        h.connection,
        h.extension.messages,
        nextAgent,
        "owned",
        1,
      );
      const attached = next.messages.find(
        (m) => m.method === "Target.attachedToTarget",
      )!;
      const insert = nextAgent.receive({
        id: 2,
        sessionId: fields(attached.params).sessionId,
        method: "Input.insertText",
        params: { text: "next" },
      });
      result(h, await lastCdp(h, "Input.insertText"));
      await insert;
      expect(next.messages.find((m) => m.id === 2)?.result).toEqual({});
      expect(h.connection.offered("agent")).toBe(assignment);

      // Each timed-out command and the retire name the CDP method and the
      // session, never a payload.
      const logs = logged(info);
      const generation = h.connection.generation;
      const timedOut = logs.filter((l) => l.reason === "command_timed_out");
      expect(timedOut).toHaveLength(2);
      expect(timedOut).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            generation,
            assignment,
            method: "Input.insertText",
            session: "main",
            receivedBytes: 1234,
          }),
          expect.objectContaining({
            generation,
            assignment,
            method: "Runtime.evaluate",
            session: "child",
          }),
        ]),
      );
      const retired = logs.filter((l) => l.reason === "client_retired");
      expect(retired).toHaveLength(1);
      expect(retired[0]).toMatchObject({ generation, assignment });
      expect(typeof retired[0].cause).toBe("string");
      expect(retired[0].pending).toHaveLength(2);
      expect(retired[0].pending).toEqual(
        expect.arrayContaining([
          { method: "Input.insertText", session: "main" },
          { method: "Runtime.evaluate", session: "child" },
        ]),
      );
      expect(JSON.stringify(logs)).not.toContain("private fixture");
    } finally {
      h.connection.close();
      info.mockRestore();
      time.restore();
    }
  });

  test("a timed-out command answered before the ceiling keeps its client", async () => {
    const time = fakeTimeline();
    const info = spyOn(console, "info").mockImplementation(() => {});
    const h = await harness(true, time.clock);
    try {
      const { sessionId, assignment } = await create(h);
      const work = h.agent.receive({
        id: 7,
        sessionId,
        method: "Input.insertText",
        params: { text: "fixture" },
      });
      const command = await lastCdp(h, "Input.insertText");
      await time.advanceTo(30_000);
      await work;
      expect(h.connection.pendingTimedOut(assignment)).toBe(true);
      await time.advanceTo(30_000 + FENCE_CEILING_MS / 2);
      result(h, command);
      expect(h.connection.pendingCount(assignment)).toBe(0);
      await time.advanceTo(30_000 + 2 * FENCE_CEILING_MS);
      expect(h.client.closed).toBe(false);
      expect(logged(info).filter((l) => l.reason === "client_retired")).toEqual(
        [],
      );
      expect(h.connection.offered("agent")).toBe(assignment);
    } finally {
      h.connection.close();
      info.mockRestore();
      time.restore();
    }
  });

  test("retireClient drops a gone client's pending commands and leaves debugger recovery and unknown grants alone", async () => {
    const info = spyOn(console, "info").mockImplementation(() => {});
    const h = await harness(true);
    try {
      h.connection.retireClient(crypto.randomUUID(), "fence_ceiling");
      const { sessionId, assignment } = await create(h);
      const work = h.agent.receive({
        id: 4,
        sessionId,
        method: "Input.insertText",
        params: { text: "fixture" },
      });
      await lastCdp(h, "Input.insertText");
      // A retained close leaves the command pending with no client: no new
      // client can attach over it.
      h.agent.close();
      expect(h.connection.pendingCount(assignment)).toBe(1);
      expect(() => h.connection.assign("agent", peer(), true)).toThrow();
      h.connection.retireClient(assignment, "fence_ceiling");
      await work;
      expect(h.connection.pendingCount(assignment)).toBe(0);
      expect(h.connection.offered("agent")).toBe(assignment);
      const next = peer();
      h.connection.assign("agent", next, true);
      expect(next.closed).toBe(false);

      h.connection.receive({
        kind: "event",
        generation: h.connection.generation,
        assignment,
        method: "recovering",
        params: {},
      });
      expect(h.connection.isRecovering(assignment)).toBe(true);
      h.connection.retireClient(assignment, "fence_ceiling");
      expect(h.connection.isRecovering(assignment)).toBe(true);
      const ready = h.connection.waitForRecovery(assignment, 3000);
      h.connection.receive({
        kind: "event",
        generation: h.connection.generation,
        assignment,
        method: "recovered",
        params: {},
      });
      expect(await ready).toBe(true);
      expect(h.connection.offered("agent")).toBe(assignment);
    } finally {
      h.connection.close();
      info.mockRestore();
    }
  });

  // Chrome leaves some commands of a frame or popup session unanswered when
  // that session detaches. A pending command to a session that ended would
  // refuse every next action of the grant until the fence ceiling, so the
  // bridge drops it with the session (task bb64ddbd).
  describe("commands of a session that ends", () => {
    const send = (
      client: Client,
      id: number,
      sessionId: unknown,
      method: string,
      params: Fields = {},
    ) => client.receive({ id, sessionId, method, params });
    const replies = (h: H, id: number) =>
      h.client.messages.filter((m) => m.id === id);
    const failedOnce = (h: H, id: number, sessionId: unknown) => {
      const got = replies(h, id);
      expect(got.length).toBe(1);
      expect(got[0].sessionId).toBe(sessionId);
      expect(got[0].error).toBeDefined();
      expect(got[0].result).toBeUndefined();
    };
    const detachOn = (h: H, child: string, on?: string) =>
      h.connection.receive({
        kind: "event",
        generation: h.connection.generation,
        assignment: h.connection.offered("agent"),
        method: "Target.detachedFromTarget",
        ...(on ? { sessionId: on } : {}),
        params: { sessionId: child, targetId: `${child}-target` },
      });
    const popupEvent = (h: H, method: "popup" | "popupDetached") =>
      h.connection.receive({
        kind: "event",
        generation: h.connection.generation,
        assignment: h.connection.offered("agent"),
        method,
        params: {
          sessionId: "popup-session",
          targetInfo: { type: "page", targetId: "popup", openerId: "owned" },
        },
      });
    // A command to a session the bridge no longer knows is refused before
    // it reaches the extension.
    const refusedUnsent = async (h: H, id: number, sessionId: string) => {
      const sent = h.extension.messages.length;
      const work = send(h.agent, id, sessionId, "Runtime.evaluate", {
        expression: "1",
      });
      for (let i = 0; i < 20; i++) await Promise.resolve();
      // Checked before the await: a command that went out would never settle.
      expect(h.extension.messages.length).toBe(sent);
      await work;
      await Promise.resolve();
      failedOnce(h, id, sessionId);
    };

    test("a frame's detach drops its unanswered commands: one error each, a late answer reaches nobody, and the next client can attach", async () => {
      const info = spyOn(console, "info").mockImplementation(() => {});
      const h = await harness(true);
      try {
        const { sessionId, assignment } = await create(h);
        await autoAttach(h, h.agent, sessionId);
        attachChild(h, "frame", true);
        const enable = send(h.agent, 11, "frame", "Page.enable");
        const enableSent = await lastCdp(h, "Page.enable");
        expect(fields(enableSent.params).sessionId).toBe("frame");
        const evaluate = send(h.agent, 12, "frame", "Runtime.evaluate", {
          expression: "private fixture",
        });
        const evaluateSent = await lastCdp(h, "Runtime.evaluate");
        expect(h.connection.pendingCount(assignment)).toBe(2);

        detachChild(h, "frame");
        expect(h.connection.pendingCount(assignment)).toBe(0);
        await h.connection.drain(assignment);
        await Promise.all([enable, evaluate]);
        await Promise.resolve();
        failedOnce(h, 11, "frame");
        failedOnce(h, 12, "frame");

        // Chrome's late answers find no command.
        result(h, enableSent);
        result(h, evaluateSent);
        await Promise.resolve();
        expect(replies(h, 11).length).toBe(1);
        expect(replies(h, 12).length).toBe(1);
        expect(h.client.closed).toBe(false);
        expect(h.connection.offered("agent")).toBe(assignment);

        // Nothing holds the grant: a retained close lets the next client in.
        h.agent.close();
        const next = peer();
        h.connection.assign("agent", next, true);
        expect(next.closed).toBe(false);

        // One line names what was dropped, never a payload.
        const lines = logged(info).filter(
          (l) => l.reason === "session_detached",
        );
        expect(lines.length).toBe(1);
        expect(lines[0].assignment).toBe(assignment);
        expect(lines[0].pending).toEqual(
          expect.arrayContaining([
            { method: "Page.enable", session: "child" },
            { method: "Runtime.evaluate", session: "child" },
          ]),
        );
        expect((lines[0].pending as unknown[]).length).toBe(2);
        expect(JSON.stringify(logged(info))).not.toContain("private fixture");
      } finally {
        h.connection.close();
        info.mockRestore();
      }
    });

    test("a frame's detach leaves the commands of the tab and of a sibling frame pending", async () => {
      const info = spyOn(console, "info").mockImplementation(() => {});
      const h = await harness(true);
      try {
        const { sessionId, assignment } = await create(h);
        await autoAttach(h, h.agent, sessionId);
        attachChild(h, "frame", false);
        attachChild(h, "sibling", false);
        const main = send(h.agent, 21, sessionId, "Input.insertText", {
          text: "fixture",
        });
        const mainSent = await lastCdp(h, "Input.insertText");
        const sibling = send(h.agent, 22, "sibling", "Runtime.evaluate", {
          expression: "1",
        });
        const siblingSent = await lastCdp(h, "Runtime.evaluate");
        void send(h.agent, 23, "frame", "Page.enable");
        await lastCdp(h, "Page.enable");
        expect(h.connection.pendingCount(assignment)).toBe(3);

        detachChild(h, "frame");
        expect(h.connection.pendingCount(assignment)).toBe(2);
        result(h, mainSent);
        result(h, siblingSent);
        await Promise.all([main, sibling]);
        expect(h.connection.pendingCount(assignment)).toBe(0);
        expect(replies(h, 21).map((m) => m.result)).toEqual([{}]);
        expect(replies(h, 22).map((m) => m.result)).toEqual([{}]);
      } finally {
        h.connection.close();
        info.mockRestore();
      }
    });

    test("a frame's detach also ends the frames nested in it, which Chrome may never report", async () => {
      const info = spyOn(console, "info").mockImplementation(() => {});
      const h = await harness(true);
      try {
        const { sessionId, assignment } = await create(h);
        await autoAttach(h, h.agent, sessionId);
        attachChild(h, "outer", false);
        await autoAttach(h, h.agent, "outer");
        attachChild(h, "inner", true, "outer");
        await autoAttach(h, h.agent, "inner");
        attachChild(h, "innermost", true, "inner");
        const inner = send(h.agent, 31, "inner", "Page.enable");
        await lastCdp(h, "Page.enable");
        const innermost = send(
          h.agent,
          32,
          "innermost",
          "Page.createIsolatedWorld",
          { frameId: "innermost-target", worldName: "w" },
        );
        await lastCdp(h, "Page.createIsolatedWorld");
        expect(h.connection.pendingCount(assignment)).toBe(2);

        // The outer frame goes first; the nested detaches never arrive.
        detachOn(h, "outer");
        expect(h.connection.pendingCount(assignment)).toBe(0);
        await Promise.all([inner, innermost]);
        await Promise.resolve();
        failedOnce(h, 31, "inner");
        failedOnce(h, 32, "innermost");
        await refusedUnsent(h, 33, "inner");
        await refusedUnsent(h, 34, "innermost");

        // A nested detach that comes late, on its gone parent, changes
        // nothing.
        detachOn(h, "inner", "outer");
        expect(h.client.closed).toBe(false);
        expect(h.connection.offered("agent")).toBe(assignment);
      } finally {
        h.connection.close();
        info.mockRestore();
      }
    });

    test("a frame the client was not yet told about drops its commands at its detach too", async () => {
      const info = spyOn(console, "info").mockImplementation(() => {});
      const h = await harness(true);
      try {
        const { sessionId, assignment } = await create(h);
        await autoAttach(h, h.agent, sessionId);
        attachChild(h, "outer", false);
        // The client has not turned auto-attach on for "outer", so the
        // bridge holds "held" back from it.
        attachChild(h, "held", true, "outer");
        expect(announced(h.client).map((a) => a.child)).toEqual(["outer"]);
        const work = send(h.agent, 41, "held", "Page.enable");
        await lastCdp(h, "Page.enable");
        expect(h.connection.pendingCount(assignment)).toBe(1);

        detachOn(h, "held", "outer");
        expect(h.connection.pendingCount(assignment)).toBe(0);
        await work;
        await Promise.resolve();
        failedOnce(h, 41, "held");
      } finally {
        h.connection.close();
        info.mockRestore();
      }
    });

    test("a popup's close drops the commands of the popup and of its frames, and leaves the tab's", async () => {
      const info = spyOn(console, "info").mockImplementation(() => {});
      const h = await harness(true);
      try {
        const { sessionId, assignment } = await create(h);
        await autoAttach(h, h.agent, sessionId);
        popupEvent(h, "popup");
        attachChild(h, "popup-frame", true, "popup-session");
        const main = send(h.agent, 51, sessionId, "Input.insertText", {
          text: "fixture",
        });
        const mainSent = await lastCdp(h, "Input.insertText");
        const popup = send(h.agent, 52, "popup-session", "Runtime.evaluate", {
          expression: "1",
        });
        const popupSent = await lastCdp(h, "Runtime.evaluate");
        expect(fields(popupSent.params).sessionId).toBe("popup-session");
        const frame = send(h.agent, 53, "popup-frame", "Page.enable");
        await lastCdp(h, "Page.enable");
        expect(h.connection.pendingCount(assignment)).toBe(3);

        popupEvent(h, "popupDetached");
        expect(h.connection.pendingCount(assignment)).toBe(1);
        await Promise.all([popup, frame]);
        await Promise.resolve();
        failedOnce(h, 52, "popup-session");
        failedOnce(h, 53, "popup-frame");
        await refusedUnsent(h, 54, "popup-frame");

        result(h, mainSent);
        await main;
        expect(replies(h, 51).map((m) => m.result)).toEqual([{}]);
        expect(h.connection.pendingCount(assignment)).toBe(0);
        const lines = logged(info).filter(
          (l) => l.reason === "session_detached",
        );
        expect(lines.length).toBe(1);
        expect(lines[0].pending).toEqual(
          expect.arrayContaining([
            { method: "Runtime.evaluate", session: "popup" },
            { method: "Page.enable", session: "child" },
          ]),
        );
      } finally {
        h.connection.close();
        info.mockRestore();
      }
    });

    test("a timed-out command whose frame detaches stops fencing at once, and its ceiling retires nothing", async () => {
      const time = fakeTimeline();
      const info = spyOn(console, "info").mockImplementation(() => {});
      const h = await harness(true, time.clock);
      try {
        const { sessionId, assignment } = await create(h);
        await autoAttach(h, h.agent, sessionId);
        attachChild(h, "frame", true);
        const work = send(h.agent, 61, "frame", "Page.enable");
        await lastCdp(h, "Page.enable");
        await time.advanceTo(30_000);
        await work;
        await time.flush();
        expect(h.connection.pendingTimedOut(assignment)).toBe(true);
        failedOnce(h, 61, "frame");

        detachChild(h, "frame");
        expect(h.connection.pendingCount(assignment)).toBe(0);
        await time.advanceTo(30_000 + 2 * FENCE_CEILING_MS);
        expect(h.client.closed).toBe(false);
        expect(
          logged(info).filter((l) => l.reason === "client_retired"),
        ).toEqual([]);
        expect(replies(h, 61).length).toBe(1);
        expect(h.connection.offered("agent")).toBe(assignment);
      } finally {
        h.connection.close();
        info.mockRestore();
        time.restore();
      }
    });
  });
});

// A timed-out action's work in flight fences the grant's attached client
// (ExtensionConnection.fence). The fence belongs to that client: each way
// the client leaves drops it with its ceiling, so no exit leaves the tab
// locked (task 701607e8).
describe("action fence", () => {
  type H = Awaited<ReturnType<typeof harness>>;
  // A clock that runs only when the test moves it. A callback that throws
  // throws out of advance(), as it would out of a real timer.
  const manualClock = () => {
    let now = 0;
    const timers: { at: number; callback: () => void; done: boolean }[] = [];
    return {
      now: () => now,
      schedule(callback: () => void, delayMs: number) {
        const timer = { at: now + delayMs, callback, done: false };
        timers.push(timer);
        return () => {
          timer.done = true;
        };
      },
      advance(ms: number) {
        const end = now + ms;
        for (;;) {
          const next = timers
            .filter((t) => !t.done && t.at <= end)
            .sort((a, b) => a.at - b.at)[0];
          if (!next) break;
          now = next.at;
          next.done = true;
          next.callback();
        }
        now = end;
      },
    };
  };
  const event = (h: H, grant: string, method: string) =>
    h.connection.receive({
      kind: "event",
      generation: h.connection.generation,
      assignment: grant,
      method,
      params: {},
    });
  const counter = () => {
    const calls = { count: 0 };
    return { calls, onCeiling: () => void calls.count++ };
  };

  test("a fence holds the attached client until the ceiling, which runs once after the fence is lifted", async () => {
    const clock = manualClock();
    const h = await harness(true, clock);
    try {
      const grant = h.connection.offered("agent")!;
      let fencedAtCeiling: boolean | undefined;
      let calls = 0;
      const fence = h.connection.fence(grant, 500, () => {
        calls++;
        fencedAtCeiling = h.connection.fenced(grant);
      });
      expect(fence.held()).toBe(true);
      expect(h.connection.fenced(grant)).toBe(true);
      clock.advance(499);
      expect(fence.held()).toBe(true);
      expect(calls).toBe(0);
      clock.advance(1);
      expect(calls).toBe(1);
      expect(fencedAtCeiling).toBe(false);
      expect(fence.held()).toBe(false);
      expect(h.connection.fenced(grant)).toBe(false);
      clock.advance(10_000);
      expect(calls).toBe(1);
      // The client stays: the bridge only lifts the fence, and onCeiling
      // decides the rest.
      expect(h.client.closed).toBe(false);

      // lift() ends a fence before its ceiling, and the ceiling never runs.
      const next = counter();
      const lifted = h.connection.fence(grant, 500, next.onCeiling);
      expect(lifted.held()).toBe(true);
      lifted.lift();
      expect(lifted.held()).toBe(false);
      expect(h.connection.fenced(grant)).toBe(false);
      clock.advance(1000);
      expect(next.calls.count).toBe(0);
    } finally {
      h.connection.close();
    }
  });

  // Each way the client leaves "attached". release: the grant ends, so no
  // assign follows.
  const exits: [string, (h: H, grant: string) => void, boolean][] = [
    ["retained close", (h) => h.agent.close(), true],
    ["retire", (h, grant) => h.connection.retireClient(grant, "test"), true],
    [
      "debugger recovery",
      (h, grant) => {
        event(h, grant, "recovering");
        expect(h.connection.fenced(grant)).toBe(false);
        expect(() => h.connection.assign("agent", peer(), true)).toThrow();
        event(h, grant, "recovered");
      },
      true,
    ],
    ["release", (h, grant) => event(h, grant, "detached"), false],
  ];
  for (const [name, exit, assignAfter] of exits)
    test(`${name} lifts the fence and cancels its ceiling; the next client starts unfenced`, async () => {
      const clock = manualClock();
      const info = spyOn(console, "info").mockImplementation(() => {});
      const h = await harness(true, clock);
      try {
        const grant = h.connection.offered("agent")!;
        const { calls, onCeiling } = counter();
        const fence = h.connection.fence(grant, 500, onCeiling);
        expect(fence.held()).toBe(true);
        exit(h, grant);
        expect(fence.held()).toBe(false);
        expect(h.connection.fenced(grant)).toBe(false);
        clock.advance(1000);
        expect(calls.count).toBe(0);
        if (!assignAfter) {
          expect(h.connection.offered("agent")).toBeUndefined();
          return;
        }
        const next = peer();
        h.connection.assign("agent", next, true);
        expect(next.closed).toBe(false);
        expect(h.connection.fenced(grant)).toBe(false);
        expect(fence.held()).toBe(false);
      } finally {
        h.connection.close();
        info.mockRestore();
      }
    });

  // Leaving attached resets the grant's client to none, so Chrome's events
  // on the tab reach no client that left.
  for (const [name, exit] of [
    ["retained close", (h: H) => h.agent.close()],
    [
      "retire",
      (h: H) =>
        h.connection.retireClient(h.connection.offered("agent")!, "test"),
    ],
  ] as const)
    test(`after a ${name}, the tab's events reach no old client`, async () => {
      const info = spyOn(console, "info").mockImplementation(() => {});
      const h = await harness(true);
      try {
        const grant = h.connection.offered("agent")!;
        const consoleEvent = () =>
          h.connection.receive({
            kind: "event",
            generation: h.connection.generation,
            assignment: grant,
            method: "Runtime.consoleAPICalled",
            params: {},
          });
        consoleEvent();
        const delivered = () =>
          h.client.messages.filter(
            (m) => m.method === "Runtime.consoleAPICalled",
          ).length;
        expect(delivered()).toBe(1);
        exit(h);
        consoleEvent();
        expect(delivered()).toBe(1);
        const next = peer();
        h.connection.assign("agent", next, true);
        consoleEvent();
        expect(
          next.messages.filter((m) => m.method === "Runtime.consoleAPICalled"),
        ).toHaveLength(1);
        expect(delivered()).toBe(1);
      } finally {
        h.connection.close();
        info.mockRestore();
      }
    });

  test("closing the connection drops a fence and its ceiling", async () => {
    const clock = manualClock();
    const info = spyOn(console, "info").mockImplementation(() => {});
    const h = await harness(true, clock);
    try {
      const grant = h.connection.offered("agent")!;
      const { calls, onCeiling } = counter();
      const fence = h.connection.fence(grant, 500, onCeiling);
      expect(fence.held()).toBe(true);
      h.connection.close();
      expect(fence.held()).toBe(false);
      clock.advance(1000);
      expect(calls.count).toBe(0);
    } finally {
      info.mockRestore();
    }
  });

  test("a grant with no client gets no fence and no ceiling", async () => {
    const clock = manualClock();
    const info = spyOn(console, "info").mockImplementation(() => {});
    const h = await harness(true, clock);
    try {
      const grant = h.connection.offered("agent")!;
      // The same call holds while the client is attached.
      const attached = h.connection.fence(grant, 500, () => {});
      expect(attached.held()).toBe(true);
      attached.lift();
      h.agent.close();
      const offered = counter();
      const idle = h.connection.fence(grant, 500, offered.onCeiling);
      expect(idle.held()).toBe(false);
      expect(h.connection.fenced(grant)).toBe(false);
      event(h, grant, "recovering");
      const recovering = counter();
      const during = h.connection.fence(grant, 500, recovering.onCeiling);
      expect(during.held()).toBe(false);
      expect(h.connection.fenced(grant)).toBe(false);
      clock.advance(1000);
      expect(offered.calls.count).toBe(0);
      expect(recovering.calls.count).toBe(0);
      event(h, grant, "recovered");
      h.connection.assign("agent", peer(), true);
      expect(h.connection.fenced(grant)).toBe(false);
    } finally {
      h.connection.close();
      info.mockRestore();
    }
  });

  test("a new fence replaces the old one, and an old handle never lifts or reports a later fence", async () => {
    const clock = manualClock();
    const info = spyOn(console, "info").mockImplementation(() => {});
    const h = await harness(true, clock);
    try {
      const grant = h.connection.offered("agent")!;
      const first = counter();
      const second = counter();
      const old = h.connection.fence(grant, 500, first.onCeiling);
      const current = h.connection.fence(grant, 800, second.onCeiling);
      expect(old.held()).toBe(false);
      expect(current.held()).toBe(true);
      old.lift();
      expect(current.held()).toBe(true);
      expect(h.connection.fenced(grant)).toBe(true);
      clock.advance(600);
      expect(first.calls.count).toBe(0);
      expect(current.held()).toBe(true);
      clock.advance(200);
      expect(second.calls.count).toBe(1);
      expect(h.connection.fenced(grant)).toBe(false);

      // Across clients: a fence of the retired client cannot touch the next
      // client's fence.
      const before = counter();
      const after = counter();
      const retired = h.connection.fence(grant, 500, before.onCeiling);
      h.connection.retireClient(grant, "test");
      h.connection.assign("agent", peer(), true);
      const live = h.connection.fence(grant, 700, after.onCeiling);
      expect(retired.held()).toBe(false);
      retired.lift();
      expect(live.held()).toBe(true);
      expect(h.connection.fenced(grant)).toBe(true);
      clock.advance(700);
      expect(before.calls.count).toBe(0);
      expect(after.calls.count).toBe(1);
    } finally {
      h.connection.close();
      info.mockRestore();
    }
  });

  test("an onCeiling that throws stays inside the timer, and the fence is lifted", async () => {
    const clock = manualClock();
    const quiet = [
      spyOn(console, "info").mockImplementation(() => {}),
      spyOn(console, "warn").mockImplementation(() => {}),
      spyOn(console, "error").mockImplementation(() => {}),
    ];
    const h = await harness(true, clock);
    try {
      const grant = h.connection.offered("agent")!;
      let calls = 0;
      const fence = h.connection.fence(grant, 500, () => {
        calls++;
        throw new Error("fixture");
      });
      expect(fence.held()).toBe(true);
      // A throw out of the timer fails the test here.
      clock.advance(500);
      expect(calls).toBe(1);
      expect(h.connection.fenced(grant)).toBe(false);
      h.connection.retireClient(grant, "test");
      h.connection.assign("agent", peer(), true);
    } finally {
      h.connection.close();
      for (const spy of quiet) spy.mockRestore();
    }
  });
});

// An office restart drops every bridge object. The extension keeps the offers
// that were on and sends each again with the deadline and the pinned origin
// the office answered at the first offer (task 2c1c81ff).
describe("offer resume after a restart", () => {
  const SITE = "https://site.test";
  const OFFICE = "https://office.test";
  function restartHarness(offices: string[] = []) {
    let now = 1_800_000_000_000;
    const timers: Array<{
      callback: () => void;
      at: number;
      cancelled: boolean;
    }> = [];
    const clock = {
      now: () => now,
      schedule: (callback: () => void, delayMs: number) => {
        const timer = { callback, at: now + delayMs, cancelled: false };
        timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
    };
    // A fresh bridge per boot, as a new office process builds one.
    const boot = () => {
      const bridge = new BrowserExtensionBridge(
        {
          memberForCredentialHash: (hash) =>
            hash === browserCredentialHash("restart-credential")
              ? "member"
              : undefined,
          mayUse: (member, agent) => member === "member" && agent === "agent",
          officeOrigins: () => offices,
        },
        clock,
      );
      const extension = peer();
      const connection = bridge.connect("restart-credential", extension);
      return { bridge, extension, connection };
    };
    const offer = async (
      b: ReturnType<typeof boot>,
      assignment: string,
      durationMinutes: number,
      url: string,
      resume?: { expiresAt: unknown; offerOrigin: unknown },
    ) => {
      const before = b.extension.messages.length;
      b.connection.receive({
        kind: "offer",
        generation: b.connection.generation,
        assignment,
        scope: { kind: "agent", agentId: "agent" },
        durationMinutes,
        ...resume,
      });
      const attach = b.extension.messages
        .slice(before)
        .find((m) => m.method === "attach");
      if (attach)
        b.connection.receive({
          kind: "result",
          generation: b.connection.generation,
          id: attach.id,
          result: {
            targetInfo: { targetId: crypto.randomUUID(), type: "page", url },
          },
        });
      await Promise.resolve();
      return {
        attached: !!attach,
        answer: b.extension.messages
          .slice(before)
          .findLast((m) => m.kind === "offered" && m.assignment === assignment),
      };
    };
    return {
      boot,
      offer,
      timers,
      now: () => now,
      advance: (ms: number) => {
        now += ms;
        for (const timer of [...timers])
          if (!timer.cancelled && timer.at <= now) timer.callback();
      },
    };
  }

  test("a resumed offer keeps its target, its deadline and its pinned origin; a new offer gets a new target", async () => {
    const h = restartHarness();
    const first = h.boot();
    expect(first.extension.messages[0]).toMatchObject({
      kind: "ready",
      offerResume: true,
    });
    const id = crypto.randomUUID();
    const { answer: original } = await h.offer(first, id, 15, `${SITE}/start`);
    expect(original).toMatchObject({
      durationMinutes: 15,
      expiresAt: h.now() + 15 * 60_000,
      offerOrigin: SITE,
    });
    const [before] = first.bridge.targets("member", "agent");
    first.connection.close();

    h.advance(5 * 60_000);
    const second = h.boot();
    // The tab moved to another site while the office was away.
    const { answer: resumed } = await h.offer(
      second,
      id,
      15,
      "https://elsewhere.test/page",
      { expiresAt: original!.expiresAt, offerOrigin: SITE },
    );
    expect(resumed).toMatchObject({
      durationMinutes: 15,
      expiresAt: original!.expiresAt,
      offerOrigin: SITE,
    });
    expect(resumed!.error).toBeUndefined();
    const after = second.bridge.targets("member", "agent");
    expect(after.map((t) => t.target)).toEqual([before.target]);
    expect(after[0].url).toBe("https://elsewhere.test/page");
    expect(
      second.bridge.resolve("member", "agent", before.target),
    ).toMatchObject({ grant: id, offerOrigin: SITE });

    // The deadline is the first offer's, not a fresh 15 minutes.
    h.advance(10 * 60_000 - 1);
    expect(second.connection.offered("agent")).toBe(id);
    h.advance(1);
    expect(second.connection.offered("agent")).toBeUndefined();

    const fresh = crypto.randomUUID();
    await h.offer(second, fresh, 0, `${SITE}/start`);
    const [renewed] = second.bridge.targets("member", "agent");
    expect(second.connection.offered("agent")).toBe(fresh);
    expect(renewed.target).not.toBe(before.target);
    second.connection.close();
  });

  test("a resume that the office cannot honor is refused with an answer and the connection stays open", async () => {
    const h = restartHarness();
    const minute = 60_000;
    // [durationMinutes, resume fields] relative to the clock at the resume.
    const cases: Array<[string, number, Record<string, unknown>]> = [
      ["expired", 15, { expiresAt: 0, offerOrigin: SITE }],
      ["expires now", 15, { expiresAt: "now", offerOrigin: SITE }],
      ["beyond its duration", 15, { expiresAt: 16, offerOrigin: SITE }],
      ["Never with a deadline", 0, { expiresAt: 5, offerOrigin: SITE }],
      ["a deadline without one", 15, { expiresAt: null, offerOrigin: SITE }],
      [
        "a deadline that is not a number",
        15,
        { expiresAt: "5", offerOrigin: SITE },
      ],
      [
        "an origin with a path",
        0,
        { expiresAt: null, offerOrigin: `${SITE}/start` },
      ],
      [
        "an origin that is not http",
        0,
        { expiresAt: null, offerOrigin: "file://" },
      ],
      ["no origin", 0, { expiresAt: null }],
      ["no deadline", 0, { offerOrigin: SITE }],
    ];
    for (const [name, duration, extra] of cases) {
      const b = h.boot();
      try {
        const resume = { ...extra };
        if (typeof resume.expiresAt === "number")
          resume.expiresAt = h.now() + resume.expiresAt * minute;
        if (resume.expiresAt === "now") resume.expiresAt = h.now();
        const id = crypto.randomUUID();
        const result = await h.offer(
          b,
          id,
          duration,
          `${SITE}/start`,
          resume as { expiresAt: unknown; offerOrigin: unknown },
        );
        expect({ name, attached: result.attached }).toEqual({
          name,
          attached: false,
        });
        expect({ name, error: result.answer?.error }).toEqual({
          name,
          error: true,
        });
        expect({ name, closed: b.extension.closed }).toEqual({
          name,
          closed: false,
        });
        expect(b.connection.offered("agent")).toBeUndefined();
      } finally {
        b.connection.close();
      }
    }
    // The enabling case: the same harness honors a valid resume.
    const b = h.boot();
    const id = crypto.randomUUID();
    const valid = await h.offer(b, id, 15, `${SITE}/start`, {
      expiresAt: h.now() + 15 * minute,
      offerOrigin: SITE,
    });
    expect(valid.attached).toBe(true);
    expect(valid.answer?.error).toBeUndefined();
    expect(b.connection.offered("agent")).toBe(id);
    b.connection.close();
  });

  test("a resumed tab on an office page keeps the pin: refused against another origin, usable on its own office", async () => {
    const h = restartHarness([OFFICE]);
    for (const [pin, gated] of [
      [SITE, true],
      [OFFICE, false],
    ] as const) {
      const b = h.boot();
      try {
        const id = crypto.randomUUID();
        const { answer } = await h.offer(b, id, 0, `${OFFICE}/tasks`, {
          expiresAt: null,
          offerOrigin: pin,
        });
        expect({ pin, error: answer?.error }).toEqual({
          pin,
          error: undefined,
        });
        expect({ pin, origin: b.connection.offerOrigin(id) }).toEqual({
          pin,
          origin: pin,
        });
        expect({ pin, gated: b.connection.officeGated(id) }).toEqual({
          pin,
          gated,
        });
        const [tab] = b.bridge.targets("member", "agent");
        expect({ pin, refused: tab.officePageRefused === true }).toEqual({
          pin,
          refused: gated,
        });
      } finally {
        b.connection.close();
      }
    }
  });
});

// Task 6950c897: a JavaScript dialog blocks every command on its page. Task
// 2088b38d: the office never answers a dialog that opened while no action ran
// (the member may have opened it); it tracks it so the session can refuse an
// action at once instead of wedging on it.
describe("open dialogs", () => {
  type H = Awaited<ReturnType<typeof harness>>;
  const cdp = (h: H, from = 0) =>
    h.extension.messages
      .slice(from)
      .filter((m) => m.method === "cdp")
      .map((m): Fields => ({ ...fields(m.params), id: m.id }));
  const answers = (h: H, from = 0) =>
    cdp(h, from).filter((c) => c.method === "Page.handleJavaScriptDialog");
  const event = (h: H, method: string, params: Fields, sessionId?: string) =>
    h.connection.receive({
      kind: "event",
      generation: h.connection.generation,
      assignment: h.connection.offered("agent"),
      method,
      params,
      ...(sessionId ? { sessionId } : {}),
    });
  const opening = (h: H, type: string, message: string, sessionId?: string) =>
    event(
      h,
      "Page.javascriptDialogOpening",
      {
        url: "https://example.com/",
        message,
        type,
        hasBrowserHandler: true,
        defaultPrompt: "",
      },
      sessionId,
    );
  const closed = (h: H, sessionId?: string) =>
    event(
      h,
      "Page.javascriptDialogClosed",
      { result: false, userInput: "" },
      sessionId,
    );
  const lifecycle = (h: H, method: string, params: Fields = {}) =>
    h.connection.receive({
      kind: "event",
      generation: h.connection.generation,
      assignment: h.connection.offered("agent"),
      method,
      params,
    });
  const addPopup = (h: H) =>
    lifecycle(h, "popup", {
      sessionId: "popup-session",
      targetInfo: {
        targetId: "popup-target",
        type: "page",
        openerId: "owned",
        url: "https://example.com/popup",
      },
    });

  test("a dialog is listed until Chrome reports it closed, and no client connect answers it", async () => {
    const h = await harness(true);
    try {
      const { assignment } = await create(h);
      // Opened with the client attached: listed, and the office sends nothing.
      opening(h, "alert", "Saved");
      expect(h.connection.openDialogs(assignment)).toEqual([
        { type: "alert", message: "Saved" },
      ]);
      closed(h);
      expect(h.connection.openDialogs(assignment)).toEqual([]);

      // Opened while no client is attached: a new client's connect leaves it
      // open for the member.
      h.agent.close();
      opening(h, "beforeunload", "Unsaved draft");
      const next = h.connection.assign("agent", peer(), true);
      await autoAttachBrowser(
        h.connection,
        h.extension.messages,
        next,
        "owned",
        1,
      );
      for (let i = 0; i < 20; i++) await Promise.resolve();
      expect(answers(h)).toEqual([]);
      expect(h.connection.openDialogs(assignment)).toEqual([
        { type: "beforeunload", message: "Unsaved draft" },
      ]);
      // A copy: the caller cannot change what the bridge tracks.
      h.connection.openDialogs(assignment).pop();
      expect(h.connection.openDialogs(assignment)).toHaveLength(1);
      closed(h);
      expect(h.connection.openDialogs(assignment)).toEqual([]);
      expect(answers(h)).toEqual([]);
    } finally {
      h.connection.close();
    }
  });

  test("a popup's dialog is listed for the grant and drops with the popup; a debugger reattach drops the tab's", async () => {
    const h = await harness(true);
    try {
      const { assignment } = await create(h);
      addPopup(h);
      opening(h, "confirm", "Leave?", "popup-session");
      expect(h.connection.openDialogs(assignment)).toEqual([
        { type: "confirm", message: "Leave?" },
      ]);
      lifecycle(h, "popupDetached", { sessionId: "popup-session" });
      expect(h.connection.openDialogs(assignment)).toEqual([]);

      // Only the debugger session that saw a dialog open can answer it, so a
      // reattach forgets it.
      opening(h, "alert", "Saved");
      expect(h.connection.openDialogs(assignment)).toHaveLength(1);
      lifecycle(h, "recovering");
      lifecycle(h, "recovered");
      expect(h.connection.openDialogs(assignment)).toEqual([]);
      expect(answers(h)).toEqual([]);
    } finally {
      h.connection.close();
    }
  });

  // The client's answer and Chrome's close event reach the bridge on two
  // channels in either order. An action returns after its answer, so the next
  // action must not see that dialog as still open.
  for (const where of ["tab", "popup"] as const)
    test(`a client's answer on the ${where} drops its dialog before Chrome reports it closed; a failed answer keeps it`, async () => {
      const h = await harness(true);
      try {
        const { assignment, sessionId } = await create(h);
        if (where === "popup") addPopup(h);
        const key = where === "popup" ? "popup-session" : undefined;
        const clientSession = where === "popup" ? "popup-session" : sessionId;
        opening(h, "alert", "Saved", key);
        const answer = async (
          id: number,
          reply: Fields,
          beforeReply?: () => void,
        ) => {
          const from = h.extension.messages.length;
          const work = h.agent.receive({
            id,
            sessionId: clientSession,
            method: "Page.handleJavaScriptDialog",
            params: { accept: false },
          });
          let sent: Fields | undefined;
          for (let i = 0; i < 20 && !sent; i++) {
            await Promise.resolve();
            sent = answers(h, from)[0];
          }
          expect(sent).toBeDefined();
          expect(sent!.sessionId).toBe(key);
          beforeReply?.();
          h.connection.receive({
            kind: "result",
            generation: h.connection.generation,
            id: sent!.id,
            ...reply,
          });
          await work;
        };
        await answer(7, {
          error: { code: -32602, message: "No dialog is showing" },
        });
        expect(h.connection.openDialogs(assignment)).toEqual([
          { type: "alert", message: "Saved" },
        ]);
        await answer(8, { result: {} });
        expect(h.connection.openDialogs(assignment)).toEqual([]);

        // The page opens its next dialog before the answer's result arrives:
        // the result drops only the dialog it answered.
        opening(h, "alert", "First", key);
        await answer(9, { result: {} }, () => {
          closed(h, key);
          opening(h, "confirm", "Second", key);
        });
        expect(h.connection.openDialogs(assignment)).toEqual([
          { type: "confirm", message: "Second" },
        ]);
      } finally {
        h.connection.close();
      }
    });
});

// Task 6950c897: Playwright reads a title in its own isolated world, and it
// drops a failed Page.createIsolatedWorld. The retire line tells which
// script contexts the client got for the tab's main frame (frame id = the
// tab's target id).
describe("script contexts on the retire line", () => {
  type H = Awaited<ReturnType<typeof harness>>;
  const PREFIX = "[browser-extension] ";
  const retireLines = (info: { mock: { calls: unknown[][] } }) =>
    info.mock.calls
      .map((call) => String(call[0]))
      .filter((line) => line.startsWith(PREFIX))
      .map((line) => JSON.parse(line.slice(PREFIX.length)) as Fields)
      .filter((l) => l.reason === "client_retired");
  const command = async (
    h: H,
    agent: H["agent"],
    sessionId: unknown,
    method: string,
    params: Fields,
    answer: { result: Fields } | { error: Fields },
  ) => {
    const work = agent.receive({ id: 9, sessionId, method, params });
    let sent: Fields | undefined;
    for (let i = 0; i < 20 && !sent; i++) {
      sent = h.extension.messages.find(
        (m) =>
          m.method === "cdp" &&
          fields(m.params).method === method &&
          JSON.stringify(fields(m.params).params) === JSON.stringify(params),
      );
      if (!sent) await Promise.resolve();
    }
    h.connection.receive({
      kind: "result",
      generation: h.connection.generation,
      id: sent!.id,
      ...answer,
    });
    await work;
  };
  const context = (h: H, id: number, frameId: string, name = "") =>
    h.connection.receive({
      kind: "event",
      generation: h.connection.generation,
      assignment: h.connection.offered("agent"),
      method: "Runtime.executionContextCreated",
      params: {
        context: {
          id,
          origin: "https://example.com",
          name,
          uniqueId: `u${id}`,
          auxData: {
            isDefault: name === "",
            type: name ? "isolated" : "default",
            frameId,
          },
        },
      },
    });
  const WORLD = "__playwright_utility_world_fixture";

  test("a failed isolated world for the main frame is logged; a child frame's world does not count", async () => {
    const info = spyOn(console, "info").mockImplementation(() => {});
    const h = await harness(true);
    try {
      const { sessionId, assignment } = await create(h);
      await command(
        h,
        h.agent,
        sessionId,
        "Page.createIsolatedWorld",
        { frameId: "owned", worldName: WORLD, grantUniveralAccess: true },
        { error: { code: -32000, message: "Could not create isolated world" } },
      );
      await command(
        h,
        h.agent,
        sessionId,
        "Page.createIsolatedWorld",
        { frameId: "child-frame", worldName: WORLD, grantUniveralAccess: true },
        { result: { executionContextId: 8 } },
      );
      context(h, 7, "owned");
      context(h, 8, "child-frame", WORLD);
      h.connection.retireClient(assignment, "page_unanswered");
      const [line] = retireLines(info);
      expect(line).toMatchObject({
        cause: "page_unanswered",
        isolatedWorld: "error",
        utilityContext: false,
        mainContext: true,
        mainFrameMoved: false,
      });
      expect(JSON.stringify(line)).not.toContain(WORLD);
    } finally {
      h.connection.close();
      info.mockRestore();
    }
  });

  // A tab Chrome activated from a prerender (task 69602671): the main
  // frame's worlds carry the main frame id, not the target id.
  test("on a tab whose main frame id moved, its worlds count and the line says it moved", async () => {
    const info = spyOn(console, "info").mockImplementation(() => {});
    const h = await harness(true);
    try {
      const { sessionId, assignment } = await create(h, "main-frame");
      await command(
        h,
        h.agent,
        sessionId,
        "Page.createIsolatedWorld",
        { frameId: "main-frame", worldName: WORLD, grantUniveralAccess: true },
        { result: { executionContextId: 3 } },
      );
      context(h, 2, "main-frame");
      context(h, 3, "main-frame", WORLD);
      h.connection.retireClient(assignment, "page_unanswered");
      const [line] = retireLines(info);
      expect(line).toMatchObject({
        isolatedWorld: "ok",
        utilityContext: true,
        mainContext: true,
        mainFrameMoved: true,
      });
      // No frame or target id on the line.
      expect(JSON.stringify(line)).not.toContain("main-frame");
      expect(JSON.stringify(line)).not.toContain("owned");
    } finally {
      h.connection.close();
      info.mockRestore();
    }
  });

  test("the contexts are per client and a cleared page drops them", async () => {
    const info = spyOn(console, "info").mockImplementation(() => {});
    const h = await harness(true);
    try {
      const { sessionId, assignment } = await create(h);
      await command(
        h,
        h.agent,
        sessionId,
        "Page.createIsolatedWorld",
        { frameId: "owned", worldName: WORLD, grantUniveralAccess: true },
        { result: { executionContextId: 3 } },
      );
      context(h, 2, "owned");
      context(h, 3, "owned", WORLD);
      h.connection.retireClient(assignment, "page_unanswered");
      // A second client that got nothing yet.
      h.connection.assign("agent", peer(), true);
      h.connection.retireClient(assignment, "page_unanswered");
      // A third whose page cleared its contexts.
      const third = h.connection.assign("agent", peer(), true);
      await command(
        h,
        third,
        sessionId,
        "Page.createIsolatedWorld",
        { frameId: "owned", worldName: WORLD + "3", grantUniveralAccess: true },
        { result: { executionContextId: 5 } },
      );
      context(h, 4, "owned");
      context(h, 5, "owned", WORLD + "3");
      h.connection.receive({
        kind: "event",
        generation: h.connection.generation,
        assignment,
        method: "Runtime.executionContextsCleared",
        params: {},
      });
      h.connection.retireClient(assignment, "page_unanswered");
      expect(
        retireLines(info).map((l) => [
          l.isolatedWorld,
          l.utilityContext,
          l.mainContext,
        ]),
      ).toEqual([
        ["ok", true, true],
        ["none", false, false],
        ["ok", false, false],
      ]);
    } finally {
      h.connection.close();
      info.mockRestore();
    }
  });
});

// Chrome reports the existing script contexts only to the first Runtime.enable
// of a debugger session. A later client of the same grant gets the live
// default contexts from the bridge, so its main-world evaluations do not wait
// forever (task 62effb76).
describe("default script contexts for a later client", () => {
  type H = Awaited<ReturnType<typeof harness>>;
  type Client = ReturnType<typeof peer>;
  const WORLD = "__playwright_utility_world_fixture";
  const contextParams = (id: number, frameId: string, name = "") => ({
    context: {
      id,
      origin: "https://example.com",
      name,
      uniqueId: `u${id}`,
      auxData: {
        isDefault: name === "",
        type: name ? "isolated" : "default",
        frameId,
      },
    },
  });
  const chromeEvent = (
    h: H,
    method: string,
    params: Fields,
    sessionId?: string,
  ) =>
    h.connection.receive({
      kind: "event",
      generation: h.connection.generation,
      assignment: h.connection.offered("agent"),
      method,
      params,
      ...(sessionId ? { sessionId } : {}),
    });
  const created = (
    h: H,
    id: number,
    frameId: string,
    name = "",
    sessionId?: string,
  ) =>
    chromeEvent(
      h,
      "Runtime.executionContextCreated",
      contextParams(id, frameId, name),
      sessionId,
    );
  // A client's Runtime.enable: Chrome runs during() before it answers.
  const enable = async (
    h: H,
    agent: H["agent"],
    sessionId: unknown,
    answer: { result: Fields } | { error: Fields },
    during: () => void = () => {},
    id = 70,
  ) => {
    const from = h.extension.messages.length;
    const work = agent.receive({
      id,
      sessionId,
      method: "Runtime.enable",
      params: {},
    });
    let sent: Fields | undefined;
    for (let i = 0; i < 50 && !sent; i++) {
      sent = h.extension.messages
        .slice(from)
        .find(
          (m) =>
            m.method === "cdp" && fields(m.params).method === "Runtime.enable",
        );
      if (!sent) await Promise.resolve();
    }
    expect(sent).toBeDefined();
    during();
    h.connection.receive({
      kind: "result",
      generation: h.connection.generation,
      id: sent!.id,
      ...answer,
    });
    await work;
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  // The executionContextCreated events a client got: [sessionId, params].
  const announced = (client: Client) =>
    client.messages
      .filter((m) => m.method === "Runtime.executionContextCreated")
      .map((m) => [m.sessionId, m.params] as const);
  const ids = (client: Client) =>
    announced(client)
      .map(([, params]) => fields(fields(params).context).id as number)
      .sort((x, y) => x - y);
  const nextClient = async (h: H) => {
    const client = peer();
    const agent = h.connection.assign("agent", client, true);
    await autoAttachBrowser(h.connection, h.extension.messages, agent, "owned");
    const attached = client.messages.find(
      (msg) => msg.method === "Target.attachedToTarget",
    )!;
    return { client, agent, sessionId: fields(attached.params).sessionId };
  };

  test("a later client gets each live default context once, exactly as Chrome sent it", async () => {
    const h = await harness(true);
    try {
      const { sessionId, assignment } = await create(h);
      // The first client: Chrome itself reports the contexts during enable.
      await enable(h, h.agent, sessionId, { result: {} }, () => {
        created(h, 1, "owned");
        created(h, 2, "owned", WORLD);
        created(h, 3, "same-process-child");
      });
      expect(ids(h.client)).toEqual([1, 2, 3]);
      h.connection.retireClient(assignment, "page_unanswered");
      // With no client: the main frame navigates.
      chromeEvent(h, "Runtime.executionContextDestroyed", {
        executionContextId: 1,
      });
      created(h, 4, "owned");
      const second = await nextClient(h);
      expect(ids(second.client)).toEqual([]);
      // Chrome reports nothing again; one frame gets a context during enable.
      await enable(h, second.agent, second.sessionId, { result: {} }, () =>
        created(h, 5, "late-child"),
      );
      // 3 and 4 from the bridge, 5 live from Chrome; not the destroyed 1, not
      // the first client's utility world 2, and each once.
      expect(ids(second.client)).toEqual([3, 4, 5]);
      const byId = new Map(
        announced(second.client).map(([session, params]) => [
          fields(fields(params).context).id,
          { session, params },
        ]),
      );
      for (const [id, frame] of [
        [3, "same-process-child"],
        [4, "owned"],
      ] as const)
        expect(byId.get(id)).toEqual({
          session: second.sessionId,
          params: contextParams(id, frame),
        });
      // The answer to the enable still reaches the client.
      expect(second.client.messages.some((m) => m.id === 70 && m.result)).toBe(
        true,
      );
      // A third client after the page cleared its contexts gets none.
      h.connection.retireClient(assignment, "page_unanswered");
      chromeEvent(h, "Runtime.executionContextsCleared", {});
      const third = await nextClient(h);
      await enable(h, third.agent, third.sessionId, { result: {} });
      expect(ids(third.client)).toEqual([]);
    } finally {
      h.connection.close();
    }
  });

  test("a failed enable gets no contexts, and a reattached debugger leaves the reports to Chrome", async () => {
    const h = await harness(true);
    try {
      const { sessionId, assignment } = await create(h);
      await enable(h, h.agent, sessionId, { result: {} }, () =>
        created(h, 1, "owned"),
      );
      h.connection.retireClient(assignment, "page_unanswered");
      const second = await nextClient(h);
      await enable(h, second.agent, second.sessionId, {
        error: { code: -32000, message: "Enable failed" },
      });
      expect(ids(second.client)).toEqual([]);
      // The control: the same client's next successful enable gets context 1.
      await enable(
        h,
        second.agent,
        second.sessionId,
        { result: {} },
        () => {},
        71,
      );
      expect(ids(second.client)).toEqual([1]);
      // Debugger recovery: Chrome's new debugger session reports its own
      // contexts at the first enable, and nothing is replayed on top.
      chromeEvent(h, "recovering", {});
      chromeEvent(h, "recovered", {});
      const third = await nextClient(h);
      await enable(h, third.agent, third.sessionId, { result: {} }, () =>
        created(h, 9, "owned"),
      );
      expect(ids(third.client)).toEqual([9]);
    } finally {
      h.connection.close();
    }
  });

  test("an iframe session's default context reaches a later client on that session", async () => {
    const h = await harness(true);
    try {
      const { sessionId, assignment } = await create(h);
      chromeEvent(h, "Target.attachedToTarget", {
        sessionId: "child-session",
        targetInfo: { targetId: "child-target", type: "iframe" },
        waitingForDebugger: false,
      });
      await enable(h, h.agent, sessionId, { result: {} }, () =>
        created(h, 1, "owned"),
      );
      await enable(
        h,
        h.agent,
        "child-session",
        { result: {} },
        () => created(h, 11, "child-target", "", "child-session"),
        72,
      );
      // The setup: the first client got both from Chrome.
      expect(ids(h.client)).toEqual([1, 11]);
      h.connection.retireClient(assignment, "page_unanswered");
      const second = await nextClient(h);
      await enable(
        h,
        second.agent,
        "child-session",
        { result: {} },
        () => {},
        73,
      );
      expect(announced(second.client)).toEqual([
        ["child-session", contextParams(11, "child-target")],
      ]);
    } finally {
      h.connection.close();
    }
  });
});

// After Chrome activates a prerendered page in a tab, the tab's main frame id
// is no longer its target id. Playwright keys the page by the target id the
// bridge announces and looks its main frame up by that id, so the bridge
// announces the main frame id (task 69602671; microsoft/playwright#41397).
describe("a tab whose main frame id is not its target id", () => {
  type H = Awaited<ReturnType<typeof harness>>;
  const MOVED = "main-frame";
  const popup = (h: H, sessionId: string, targetId: string, openerId: string) =>
    h.connection.receive({
      kind: "event",
      generation: h.connection.generation,
      assignment: h.connection.offered("agent"),
      method: "popup",
      params: {
        sessionId,
        targetInfo: {
          type: "page",
          targetId,
          openerId,
          url: "https://example.com/" + targetId,
        },
      },
    });
  // Each target the client was told about, as [targetId, openerId].
  const attaches = (client: { messages: Fields[] }) =>
    client.messages
      .filter((m) => m.method === "Target.attachedToTarget")
      .map((m) => {
        const info = fields(fields(m.params).targetInfo);
        return [info.targetId, info.openerId];
      });
  const answer = (client: { messages: Fields[] }, id: number) =>
    client.messages.find((m) => m.id === id)!;

  test("the client knows the tab and its popups' opener by the main frame id", async () => {
    const h = await harness();
    try {
      const { sessionId } = await create(h, MOVED);
      expect(attaches(h.client)).toEqual([[MOVED, undefined]]);
      await h.agent.receive({ id: 2, method: "Target.getTargets" });
      expect(
        fields(answer(h.client, 2).result).targetInfos as Fields[],
      ).toEqual([
        { targetId: MOVED, type: "page", url: "https://example.com/" },
      ]);
      // getTargetInfo on the browser and on the tab session takes and gives
      // the id the client knows, never Chrome's target id.
      await h.agent.receive({
        id: 3,
        method: "Target.getTargetInfo",
        params: { targetId: MOVED },
      });
      expect(
        fields(fields(answer(h.client, 3).result).targetInfo).targetId,
      ).toBe(MOVED);
      await h.agent.receive({
        id: 4,
        method: "Target.getTargetInfo",
        params: { targetId: "owned" },
      });
      expect(answer(h.client, 4)).toHaveProperty("error");
      await h.agent.receive({
        id: 5,
        sessionId,
        method: "Target.getTargetInfo",
        params: { targetId: MOVED },
      });
      expect(
        fields(fields(answer(h.client, 5).result).targetInfo).targetId,
      ).toBe(MOVED);
      await h.agent.receive({
        id: 6,
        sessionId,
        method: "Target.getTargetInfo",
        params: { targetId: "owned" },
      });
      expect(answer(h.client, 6)).toHaveProperty("error");
      // Chrome names the tab as opener by its target id; the client gets the
      // id it knows. A popup's popup keeps its opener's own id.
      popup(h, "popup-session", "popup", "owned");
      popup(h, "popup-2-session", "popup-2", "popup");
      expect(h.extension.closed).toBe(false);
      expect(attaches(h.client)).toEqual([
        [MOVED, undefined],
        ["popup", MOVED],
        ["popup-2", "popup"],
      ]);
      await h.agent.receive({ id: 7, method: "Target.getTargets" });
      expect(
        (fields(answer(h.client, 7).result).targetInfos as Fields[]).map(
          (t) => [t.targetId, t.openerId],
        ),
      ).toEqual([
        [MOVED, undefined],
        ["popup", MOVED],
        ["popup-2", "popup"],
      ]);
      await h.agent.receive({
        id: 8,
        sessionId: "popup-session",
        method: "Target.getTargetInfo",
        params: {},
      });
      const info = fields(fields(answer(h.client, 8).result).targetInfo);
      expect([info.targetId, info.openerId]).toEqual(["popup", MOVED]);
    } finally {
      h.connection.close();
    }
  });

  test("the tab is announced once its main frame id is known, and a popup that opens meanwhile reaches the client once, after the tab", async () => {
    const h = await harness();
    try {
      const first = h.agent.receive({
        id: 1,
        method: "Target.setAutoAttach",
        params: { autoAttach: true },
      });
      const tree = await frameTreeCommand(h.extension.messages);
      // The tab's own session.
      expect(fields(tree.params).sessionId).toBeUndefined();
      const second = h.agent.receive({
        id: 2,
        method: "Target.setAutoAttach",
        params: { autoAttach: true },
      });
      popup(h, "popup-session", "popup", "owned");
      for (let i = 0; i < 20; i++) await Promise.resolve();
      // No announce and no result before the id is known.
      expect(h.client.messages).toEqual([]);
      answerFrameTree(h.connection, tree, MOVED);
      await Promise.all([first, second]);
      // One frame tree for both commands.
      expect(
        h.extension.messages.filter(
          (m) =>
            m.method === "cdp" &&
            fields(m.params).method === "Page.getFrameTree",
        ),
      ).toHaveLength(1);
      expect(attaches(h.client)).toEqual([
        [MOVED, undefined],
        ["popup", MOVED],
      ]);
      // Both results come after the announce, as Chrome sends them.
      const order = h.client.messages.map((m) =>
        m.method === "Target.attachedToTarget" ? "attach" : m.id,
      );
      expect(order.slice(0, 2)).toEqual(["attach", "attach"]);
      expect(order.slice(2).sort()).toEqual([1, 2]);
      expect(answer(h.client, 1)).not.toHaveProperty("error");
      expect(answer(h.client, 2)).not.toHaveProperty("error");
    } finally {
      h.connection.close();
    }
  });

  test("a client that goes during the announce is told nothing, and the next client gets the tab", async () => {
    const h = await harness(true);
    try {
      const work = h.agent.receive({
        id: 1,
        method: "Target.setAutoAttach",
        params: { autoAttach: true },
      });
      const tree = await frameTreeCommand(h.extension.messages);
      h.agent.close();
      answerFrameTree(h.connection, tree, MOVED);
      await work;
      expect(attaches(h.client)).toEqual([]);
      const next = peer();
      const agent = h.connection.assign("agent", next, true);
      await autoAttachBrowser(h.connection, h.extension.messages, agent, MOVED);
      expect(attaches(next)).toEqual([[MOVED, undefined]]);
      // The other order: the office retires a client whose announce waits,
      // and the next client connects before the frame tree's rejection
      // settles. The stale announce reaches nobody, and the next client gets
      // its own.
      const assignment = h.connection.offered("agent")!;
      h.connection.retireClient(assignment, "page_unanswered");
      const third = peer();
      const thirdAgent = h.connection.assign("agent", third, true);
      const from = h.extension.messages.length;
      const waiting = thirdAgent.receive({
        id: 1,
        method: "Target.setAutoAttach",
        params: { autoAttach: true },
      });
      await frameTreeCommand(h.extension.messages, from);
      h.connection.retireClient(assignment, "page_unanswered");
      const fourth = peer();
      const fourthAgent = h.connection.assign("agent", fourth, true);
      await waiting;
      expect(attaches(third)).toEqual([]);
      expect(attaches(fourth)).toEqual([]);
      await autoAttachBrowser(
        h.connection,
        h.extension.messages,
        fourthAgent,
        MOVED,
      );
      expect(attaches(fourth)).toStrictEqual([[MOVED, undefined]]);
    } finally {
      h.connection.close();
    }
  });
});

// Task f63edd81: one tab's fault ended every tab of the browser.
describe("a fault in one tab stays in that tab", () => {
  test("a malformed answer ends only the grant of its command", async () => {
    const h = await harness();
    const { sessionId, assignment } = await create(h);
    const second = await secondTab(h);
    try {
      const work = h.agent.receive({
        id: 5,
        method: "Runtime.evaluate",
        sessionId,
        params: {},
      });
      const command = h.extension.messages.at(-1)!;
      expect(command.assignment).toBe(assignment);
      const lines = await bridgeLog(() =>
        h.connection.receive({
          kind: "result",
          generation: h.connection.generation,
          id: command.id,
          result: null,
        }),
      );
      await work;
      expect(h.extension.closed).toBe(false);
      expect(second.client.closed).toBe(false);
      expect(h.client.closed).toBe(true);
      expect(h.connection.offered("agent")).toBeUndefined();
      expect(
        lines.find(
          (l) => l.reason === "grant_released" && l.assignment === assignment,
        )!.cause,
      ).toBeString();
      // The other tab still runs commands.
      const other = second.agent.receive({
        id: 6,
        method: "Runtime.evaluate",
        sessionId: second.sessionId,
        params: {},
      });
      const next = h.extension.messages.at(-1)!;
      expect(next.assignment).toBe(second.assignment);
      h.connection.receive({
        kind: "result",
        generation: h.connection.generation,
        id: next.id,
        result: { result: { value: 1 } },
      });
      await other;
      expect(second.client.messages.find((m) => m.id === 6)).toMatchObject({
        result: { result: { value: 1 } },
      });
    } finally {
      h.connection.close();
    }
  });

  test("a command the socket did not take fails alone and fences nothing", async () => {
    const h = await harness();
    const { sessionId, assignment } = await create(h);
    const second = await secondTab(h);
    try {
      let refuse = true;
      h.extension.send = function (message: Fields) {
        if (
          refuse &&
          message.kind === "command" &&
          fields(message.params).method === "Runtime.evaluate"
        ) {
          refuse = false;
          throw new Error("socket gone");
        }
        this.messages.push(message);
      };
      await h.agent.receive({
        id: 5,
        method: "Runtime.evaluate",
        sessionId,
        params: {},
      });
      // Precondition: the send was refused.
      expect(refuse).toBe(false);
      expect(h.extension.closed).toBe(false);
      expect(h.client.messages.find((m) => m.id === 5)?.error).toBeDefined();
      expect(h.connection.pendingCount(assignment)).toBe(0);
      expect(h.connection.offered("agent")).toBe(assignment);
      expect(h.connection.offered("other-agent")).toBe(second.assignment);
      // The next command on the same tab goes out.
      void h.agent.receive({
        id: 6,
        method: "Runtime.evaluate",
        sessionId,
        params: {},
      });
      expect(h.extension.messages.at(-1)).toMatchObject({
        kind: "command",
        assignment,
      });
    } finally {
      h.connection.close();
    }
  });
});

// Task f63edd81: the session's too-large listener runs inside the
// extension's message; a throw there must not end the browser connection.
test("a too-large listener that throws fails only its command; the connection and the other tab stay", async () => {
  const h = await harness();
  const { sessionId, assignment } = await create(h);
  const second = await secondTab(h);
  const stop = h.connection.onAnswerTooLarge(assignment, () => {
    throw new Error("listener fault");
  });
  try {
    const work = h.agent.receive({
      id: 5,
      method: "Runtime.evaluate",
      sessionId,
      params: {},
    });
    const command = h.extension.messages.at(-1)!;
    expect(command.assignment).toBe(assignment);
    h.connection.receiveOversized(
      {
        kind: "result",
        generation: h.connection.generation,
        id: command.id,
        result: {},
      },
      9 * 1024 * 1024,
    );
    await work;
    expect(h.extension.closed).toBe(false);
    expect(h.client.messages.find((m) => m.id === 5)?.error).toBeDefined();
    expect(h.connection.pendingCount(assignment)).toBe(0);
    expect(second.client.closed).toBe(false);
    expect(h.connection.offered("other-agent")).toBe(second.assignment);
  } finally {
    stop();
    h.connection.close();
  }
});

// Task 694e958e: the extension never sends a frame over EXTENSION_MAX_BYTES,
// because Bun ends the whole socket for a frame over its payload limit. For
// an answer over the cap it sends a small failed result with the size, and
// every grant that ends logs why, so a resumed grant that ends can be read.
describe("an answer the extension reports as too large, and why a grant ends", () => {
  const tooLarge = EXTENSION_MAX_BYTES + 1024;
  // A command from the agent and the extension's failed result for it.
  async function answerWith(
    h: Awaited<ReturnType<typeof harness>>,
    sessionId: unknown,
    extra: Fields,
  ) {
    const work = h.agent.receive({
      id: 5,
      method: "Runtime.evaluate",
      sessionId,
      params: {},
    });
    const command = h.extension.messages.at(-1)!;
    expect(command.kind).toBe("command");
    const lines = await bridgeLog(() =>
      h.connection.receive({
        kind: "result",
        generation: h.connection.generation,
        id: command.id,
        error: "Browser command failed",
        ...extra,
      }),
    );
    await work;
    return { lines, command };
  }

  test("an answer reported as too large fails only its command as too large; the grant, the other tab and the connection stay", async () => {
    const h = await harness();
    const { sessionId, assignment } = await create(h);
    const second = await secondTab(h);
    let fired = 0;
    const stop = h.connection.onAnswerTooLarge(assignment, () => fired++);
    try {
      const { lines, command } = await answerWith(h, sessionId, { tooLarge });
      // The session's too-large listener gives the agent the too-large
      // error, not a plain failure.
      expect(fired).toBe(1);
      expect(h.client.messages.find((m) => m.id === 5)?.error).toBeDefined();
      expect(h.connection.pendingCount(assignment)).toBe(0);
      expect(lines.find((l) => l.reason === "too_large")).toMatchObject({
        id: command.id,
        bytes: tooLarge,
        source: "extension",
      });
      expect(
        lines.filter(
          (l) =>
            l.reason === "connection_ended" || l.reason === "grant_released",
        ),
      ).toEqual([]);
      expect(h.extension.closed).toBe(false);
      expect(h.connection.offered("agent")).toBe(assignment);
      expect(h.connection.offered("other-agent")).toBe(second.assignment);
      expect(second.client.closed).toBe(false);
    } finally {
      stop();
      h.connection.close();
    }
  });

  // tooLarge goes into a log line, which never carries page content.
  for (const value of [
    "secret page text",
    EXTENSION_MAX_BYTES,
    1024,
    2 ** 60,
    tooLarge + 0.5,
  ])
    test(`a tooLarge of ${JSON.stringify(value)} is a plain failure and does not reach the log`, async () => {
      const h = await harness();
      const { sessionId, assignment } = await create(h);
      let fired = 0;
      const stop = h.connection.onAnswerTooLarge(assignment, () => fired++);
      try {
        const { lines } = await answerWith(h, sessionId, { tooLarge: value });
        expect(fired).toBe(0);
        expect(h.client.messages.find((m) => m.id === 5)?.error).toBeDefined();
        expect(lines.filter((l) => l.reason === "too_large")).toEqual([]);
        expect(JSON.stringify(lines)).not.toContain("secret page text");
        expect(h.connection.offered("agent")).toBe(assignment);
        expect(h.extension.closed).toBe(false);
      } finally {
        stop();
        h.connection.close();
      }
    });

  // The grant_released lines that run() logs.
  async function released(run: () => unknown) {
    return (await bridgeLog(run)).filter((l) => l.reason === "grant_released");
  }
  const detached = (
    h: Awaited<ReturnType<typeof harness>>,
    assignment: string,
    params: Fields,
  ) =>
    h.connection.receive({
      kind: "event",
      generation: h.connection.generation,
      assignment,
      method: "detached",
      params,
    });

  test("a grant the extension ends logs extension_detached with the extension's cause from its list, and nothing else it sent", async () => {
    for (const [params, extensionCause] of [
      [{ cause: "metadata" }, "metadata"],
      [{ cause: "too_large" }, "too_large"],
      [{ cause: "debugger_detached" }, "debugger_detached"],
      [{ cause: "secret page text" }, undefined],
      [{ cause: 7 }, undefined],
      // An extension older than 0.4.6 sends no cause.
      [{}, undefined],
    ] as const) {
      const h = await harness();
      const assignment = h.connection.offered("agent")!;
      const lines = await released(() => detached(h, assignment, params));
      expect(lines).toHaveLength(1);
      expect(lines[0].assignment).toBe(assignment);
      expect(lines[0].cause).toBe("extension_detached");
      if (extensionCause === undefined)
        expect(lines[0]).not.toHaveProperty("extensionCause");
      else expect(lines[0].extensionCause).toBe(extensionCause);
      expect(JSON.stringify(lines)).not.toContain("secret page text");
      h.connection.close();
    }
  });

  test("a grant that ends at a revalidation the member no longer passes, or at the connection's end, names that cause", async () => {
    const h = await harness();
    const second = await secondTab(h);
    const first = h.connection.offered("agent")!;
    h.revoke();
    const revalidated = await released(() => h.connection.revalidate());
    expect(revalidated.map((l) => [l.assignment, l.cause])).toEqual([
      [first, "revalidate_unauthorized"],
      [second.assignment, "revalidate_unauthorized"],
    ]);

    const g = await harness();
    const other = await secondTab(g);
    const own = g.connection.offered("agent")!;
    const ended = await released(() => g.connection.close());
    expect(ended.map((l) => [l.assignment, l.cause])).toEqual([
      [own, "connection_closed"],
      [other.assignment, "connection_closed"],
    ]);
  });

  // An offer whose attach the extension could not make.
  async function failedOffer(reason: unknown) {
    const extension = peer();
    const bridge = new BrowserExtensionBridge({
      memberForCredentialHash: (hash) =>
        hash === browserCredentialHash("attach-credential")
          ? "member"
          : undefined,
      mayUse: (member, agent) => member === "member" && agent === "agent",
    });
    const connection = bridge.connect("attach-credential", extension);
    const assignment = crypto.randomUUID();
    const lines = await bridgeLog(async () => {
      connection.receive({
        kind: "offer",
        durationMinutes: 0,
        generation: connection.generation,
        assignment,
        scope: { kind: "agent", agentId: "agent" },
      });
      const attach = extension.messages.findLast((m) => m.method === "attach");
      // The enabling condition: the office asked the extension to attach.
      expect(attach).toBeDefined();
      connection.receive({
        kind: "result",
        generation: connection.generation,
        id: attach!.id,
        error: "Browser command failed",
        ...(reason === undefined ? {} : { reason }),
      });
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    connection.close();
    return { lines, assignment };
  }

  test("an offer whose attach fails logs offer_failed at the attach stage with the extension's reason from its list", async () => {
    for (const [reason, logged] of [
      ["already_attached", "already_attached"],
      ["unanswered", "unanswered"],
      ["secret page text", undefined],
      [undefined, undefined],
    ] as const) {
      const { lines, assignment } = await failedOffer(reason);
      const line = lines.find(
        (l) => l.reason === "grant_released" && l.assignment === assignment,
      );
      expect(line).toMatchObject({ cause: "offer_failed", stage: "attach" });
      if (logged === undefined) expect(line).not.toHaveProperty("attachReason");
      else expect(line!.attachReason).toBe(logged);
      // A grant that never started logs no start.
      expect(lines.filter((l) => l.reason === "grant_started")).toEqual([]);
      expect(JSON.stringify(lines)).not.toContain("secret page text");
    }
  });

  test("a grant logs its start once it is made, with resumed for an offer the extension sends again, and its release names the same control session", async () => {
    const extension = peer();
    const bridge = new BrowserExtensionBridge({
      memberForCredentialHash: (hash) =>
        hash === browserCredentialHash("start-credential")
          ? "member"
          : undefined,
      mayUse: (member, agent) => member === "member" && agent === "agent",
    });
    const connection = bridge.connect("start-credential", extension);
    const start = async (assignment: string, resume: Fields) => {
      const lines = await bridgeLog(async () => {
        connection.receive({
          kind: "offer",
          durationMinutes: 0,
          generation: connection.generation,
          assignment,
          scope: { kind: "all" },
          ...resume,
        });
        const attach = extension.messages.findLast(
          (m) => m.method === "attach",
        )!;
        connection.receive({
          kind: "result",
          generation: connection.generation,
          id: attach.id,
          result: {
            targetInfo: {
              targetId: crypto.randomUUID(),
              type: "page",
              url: "https://example.com/",
            },
          },
        });
        for (let i = 0; i < 5; i++) await Promise.resolve();
      });
      return lines.filter((l) => l.reason === "grant_started");
    };
    const fresh = crypto.randomUUID();
    const resumed = crypto.randomUUID();
    const freshLines = await start(fresh, {});
    const resumedLines = await start(resumed, {
      expiresAt: null,
      offerOrigin: "https://example.com",
    });
    expect(freshLines).toEqual([
      {
        reason: "grant_started",
        generation: connection.generation,
        assignment: fresh,
        controlSession: expect.any(String),
        resumed: false,
      },
    ]);
    expect(resumedLines).toEqual([
      {
        reason: "grant_started",
        generation: connection.generation,
        assignment: resumed,
        controlSession: expect.any(String),
        resumed: true,
      },
    ]);
    const ended = await released(() => connection.close());
    expect(
      Object.fromEntries(ended.map((l) => [l.assignment, l.controlSession])),
    ).toEqual({
      [fresh]: freshLines[0].controlSession,
      [resumed]: resumedLines[0].controlSession,
    });
  });
});

// Task 753795a9 (TLA+ model formal/browser-grants, invariant DriveAuthorized).
// A command that waits on one answer and then sends again sends its second
// part only while the client that sent it is still the grant's live client
// and the member still admits its agent. Otherwise the office would run a
// command in the member's tab for an agent the member no longer admits.
describe("a command's second part needs its client live", () => {
  type Tab = Awaited<ReturnType<typeof sharedTab>>;
  // A shared tab whose member admits the agents of member m2. far-agent, an
  // agent of m2, uses it through the member's reach, and that reach can end
  // with no message to the bridge (the member leaves the agent's room).
  async function sharedTab(clock: ReturnType<typeof fakeTimeline>["clock"]) {
    let reach = true;
    const credential = "second-part-credential";
    const extension = peer();
    const bridge = new BrowserExtensionBridge(
      {
        memberForCredentialHash: (hash) =>
          hash === browserCredentialHash(credential) ? "member" : undefined,
        mayUse: (member, agent) => member === "member" && agent === "agent",
        mayReach: (member, agent) =>
          reach && member === "member" && agent === "far-agent",
        managerOf: (agent) =>
          agent === "far-agent"
            ? "m2"
            : agent === "agent"
              ? "member"
              : undefined,
      },
      clock,
    );
    const connection = bridge.connect(credential, extension);
    connection.receive({
      kind: "access",
      generation: connection.generation,
      access: { agents: "members", members: ["m2"], openTabs: false },
    });
    const assignment = crypto.randomUUID();
    connection.receive({
      kind: "offer",
      durationMinutes: 0,
      generation: connection.generation,
      assignment,
      scope: { kind: "shared" },
    });
    connection.receive({
      kind: "result",
      generation: connection.generation,
      id: extension.messages.at(-1)!.id,
      result: {
        targetInfo: {
          targetId: "owned",
          type: "page",
          url: "https://example.com/",
        },
      },
    });
    await Promise.resolve();
    const client = peer();
    const agent = connection.assign("far-agent", client, true);
    await autoAttachBrowser(connection, extension.messages, agent, "owned");
    const sessionId = fields(
      client.messages.find((m) => m.method === "Target.attachedToTarget")!
        .params,
    ).sessionId as string;
    return {
      connection,
      extension,
      assignment,
      client,
      agent,
      sessionId,
      dropReach: () => {
        reach = false;
      },
    };
  }
  const sent = (h: Tab, method: string) =>
    h.extension.messages.filter(
      (m) => m.method === "cdp" && fields(m.params).method === method,
    );
  const answer = (h: Tab, command: Fields, result: Fields = {}) =>
    h.connection.receive({
      kind: "result",
      generation: h.connection.generation,
      id: command.id,
      result,
    });
  // The grant is still live and authorized: the member's own agent still
  // sees it. Only the client check can then hold the second part back.
  const grantLive = (h: Tab) =>
    expect(h.connection.offered("agent")).toBe(h.assignment);

  // Each case changes the client while the first part runs: before its
  // answer, or in the same step as it (a new client can attach only once
  // nothing is pending).
  for (const change of [
    { name: "stays live", sends: true },
    {
      name: "closes and the grant stays offered",
      sends: false,
      before: (h: Tab) => {
        h.agent.close();
        // The model's trace: the first part stays pending on the offered grant.
        expect(h.connection.pendingCount(h.assignment)).toBe(1);
      },
    },
    {
      name: "is replaced by a new client of the same agent",
      sends: false,
      after: (h: Tab) => {
        h.agent.close();
        h.connection.assign("far-agent", peer(), true);
      },
    },
    {
      name: "loses the member's reach",
      sends: false,
      before: (h: Tab) => {
        h.dropReach();
        expect(h.connection.admits("far-agent")).toBe(false);
      },
    },
  ])
    test(`a clipped capture whose client ${change.name} while its layout metrics run ${change.sends ? "goes out" : "sends no capture"}`, async () => {
      const time = fakeTimeline();
      const h = await sharedTab(time.clock);
      try {
        const shot = h.agent.receive({
          id: 8,
          sessionId: h.sessionId,
          method: "Page.captureScreenshot",
          params: {
            format: "png",
            clip: { x: 0, y: 0, width: 100, height: 100, scale: 1 },
          },
        });
        await time.flush();
        const [metrics] = sent(h, "Page.getLayoutMetrics");
        expect(metrics).toBeDefined();
        change.before?.(h);
        answer(h, metrics, {
          cssVisualViewport: {
            pageX: 0,
            pageY: 0,
            clientWidth: 800,
            clientHeight: 600,
            scale: 1,
          },
        });
        change.after?.(h);
        await time.flush();
        await time.advanceTo(1_000);
        grantLive(h);
        expect(sent(h, "Page.captureScreenshot")).toHaveLength(
          change.sends ? 1 : 0,
        );
        if (change.sends)
          answer(h, sent(h, "Page.captureScreenshot")[0], { data: "x" });
        await shot;
        expect(h.connection.pendingCount(h.assignment)).toBe(0);
      } finally {
        time.restore();
        h.connection.close();
      }
    });

  // Chrome announces a frame session's existing child frames before its
  // auto-attach result; the bridge passes them on with the result.
  for (const reach of [true, false])
    test(`a frame's auto-attach announces its child frames ${reach ? "to a client the member admits" : "to no client once the member stops admitting its agent"}`, async () => {
      const time = fakeTimeline();
      const h = await sharedTab(time.clock);
      try {
        const work = h.agent.receive({
          id: 9,
          sessionId: h.sessionId,
          method: "Target.setAutoAttach",
          params: {
            autoAttach: true,
            waitForDebuggerOnStart: true,
            flatten: true,
          },
        });
        await time.flush();
        const [command] = sent(h, "Target.setAutoAttach");
        expect(command).toBeDefined();
        h.connection.receive({
          kind: "event",
          generation: h.connection.generation,
          assignment: h.assignment,
          method: "Target.attachedToTarget",
          params: {
            sessionId: "child",
            targetInfo: {
              targetId: "child-target",
              type: "iframe",
              parentFrameId: "owned",
              parentId: "owned",
              url: "",
              title: "",
              attached: true,
            },
            waitingForDebugger: true,
          },
        });
        if (!reach) h.dropReach();
        answer(h, command);
        await work;
        grantLive(h);
        expect(
          h.client.messages.some(
            (m) =>
              m.method === "Target.attachedToTarget" &&
              fields(m.params).sessionId === "child",
          ),
        ).toBe(reach);
      } finally {
        time.restore();
        h.connection.close();
      }
    });
});
