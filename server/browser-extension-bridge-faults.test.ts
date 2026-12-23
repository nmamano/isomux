// Faults on the extension bridge: the action fence, a bad or too large
// answer, why a grant ends, and a client that goes mid-command.

import { describe, test, expect, spyOn } from "bun:test";
import {
  BrowserExtensionBridge,
  browserCredentialHash,
} from "./browser-extension-bridge";
import {
  EXTENSION_MAX_BYTES,
  fields,
  type Fields,
} from "../shared/browser-extension-protocol";
import {
  autoAttachBrowser,
  bridgeLog,
  create,
  fakeTimeline,
  harness,
  peer,
  secondTab,
} from "./test-support/browser-extension-bridge-fixture.ts";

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
