// The extension bridge: which commands and events each agent's client gets,
// how a tab offer, its deadline and its access end, and debugger recovery.

import { describe, test, expect, spyOn } from "bun:test";
import {
  BrowserExtensionBridge,
  browserCredentialHash,
} from "./browser-extension-bridge";
import {
  BROWSER_REATTACH_MS,
  browserSocketURL,
  fields,
  type Fields,
} from "../shared/browser-extension-protocol";
import {
  autoAttachBrowser,
  bridgeLog,
  create,
  harness,
  offer,
  peer,
  secondTab,
} from "./test-support/browser-extension-bridge-fixture.ts";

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
  test("a release settles in-flight work", async () => {
    const h = await harness();
    const { sessionId } = await create(h);
    const work = h.agent.receive({
      id: 5,
      method: "Runtime.evaluate",
      sessionId,
      params: {},
    });
    h.agent.close();
    await work;
    expect(h.client.closed).toBe(true);
    h.connection.close();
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
