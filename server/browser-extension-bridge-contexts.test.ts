// What a page has open when a client connects to the extension bridge:
// dialogs, script contexts, and a main frame id that moved.

import { describe, test, expect, spyOn } from "bun:test";
import { fields, type Fields } from "../shared/browser-extension-protocol";
import {
  answerFrameTree,
  autoAttachBrowser,
  create,
  harness,
  peer,
} from "./test-support/browser-extension-bridge-fixture.ts";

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
