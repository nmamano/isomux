// Child frames on the extension bridge: a client that comes later, and the
// commands of a frame or popup that ends.

import { describe, test, expect, spyOn } from "bun:test";
import { FENCE_CEILING_MS } from "./browser-extension-connection";
import { fields, type Fields } from "../shared/browser-extension-protocol";
import {
  autoAttachBrowser,
  create,
  fakeTimeline,
  harness,
  peer,
} from "./test-support/browser-extension-bridge-fixture.ts";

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
