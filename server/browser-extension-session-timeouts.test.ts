// A browser action that times out or fails: what it reports, and when the
// next action runs.

import { expect, spyOn, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  chromium,
  type Browser,
  type ConnectOverCDPTransport,
} from "playwright-core";
import { BrowserExtensionStore } from "./browser-extension-store";
import { BrowserExtensionService } from "./browser-extension-service";
import { ExtensionBrowserSessions } from "./browser-extension-session";
import {
  NOT_SENT_ERROR,
  STILL_SETTLING_ERROR,
  TIMED_OUT_ERROR,
} from "./browser-extension-failures";
import { noPasswordFacts } from "./test-support/password-frame-fixture";
import {
  SETTLEMENT_GRACE_MS,
  timeoutSessionFixture,
} from "./test-support/browser-extension-session-fixture.ts";

const closedError = () =>
  new Error("Target page, context or browser has been closed");

for (const phase of [
  "metadata",
  "metadata-late-close",
  "input",
  "before-input",
  "mouse-down",
  "read-error",
  "late-success",
  "close-error-without-event",
] as const) {
  test(`popup close during ${phase} preserves the action outcome`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "browser-closed-page-"));
    const store = new BrowserExtensionStore(join(dir, "connections.json"));
    const service = new BrowserExtensionService(store, {
      memberExists: () => true,
      mayUse: () => true,
    });
    const actionMs =
      phase === "late-success" || phase === "close-error-without-event"
        ? 100
        : 5000;
    const sessions = new ExtensionBrowserSessions(
      service,
      () => "member",
      () => true,
      () => actionMs,
      undefined,
      undefined,
      undefined,
      () => SETTLEMENT_GRACE_MS,
    );
    let now = performance.now();
    const initialNow = now;
    const clock =
      phase === "late-success"
        ? spyOn(performance, "now").mockImplementation(() => now)
        : undefined;
    let transport!: ConnectOverCDPTransport;
    let sessionId: string | undefined;
    let clicks = 0,
      releases = 0,
      moves = 0,
      presses = 0,
      closedReads = 0,
      parentTitles = 0;
    const frame = {
      isDetached: () => false,
      childFrames: () => [],
      evaluate: async () => noPasswordFacts(),
    };
    const popupClosed = Promise.withResolvers<void>();
    const inputAnswered = Promise.withResolvers<void>();
    class Page extends EventEmitter {
      closed = false;
      constructor(readonly popup: boolean) {
        super();
      }
      isClosed() {
        return this.closed;
      }
      mainFrame() {
        return frame;
      }
      frames() {
        return [];
      }
      async opener() {
        return root;
      }
      close() {
        this.closed = true;
        this.emit("close");
        if (this.popup) popupClosed.resolve();
      }
      url() {
        if (this.closed) {
          closedReads++;
          throw closedError();
        }
        return this.popup
          ? "https://example.test/popup"
          : "https://example.test/main";
      }
      async title() {
        if (this.closed) {
          closedReads++;
          throw closedError();
        }
        if (!this.popup) {
          parentTitles++;
          return "Main";
        }
        if (phase === "late-success") return "Popup";
        // The input completed; close at the exact asynchronous metadata read.
        expect(releases).toBe(1);
        if (phase === "metadata-late-close") setImmediate(() => this.close());
        else this.close();
        if (phase === "read-error")
          throw new Error("Unrelated title read failure");
        throw closedError();
      }
      async click() {
        clicks++;
        const type =
          phase === "before-input"
            ? "mouseMoved"
            : phase === "mouse-down"
              ? "mousePressed"
              : "mouseReleased";
        transport.send({
          id: 2,
          method: "Input.dispatchMouseEvent",
          sessionId,
          params: { type, x: 1, y: 1, button: "left" },
        });
        // As Playwright: the page closes only after Chrome took the input.
        await inputAnswered.promise;
        if (type === "mouseReleased") releases++;
        else if (type === "mouseMoved") moves++;
        else presses++;
        if (phase === "late-success") now += actionMs + 1;
        if (phase === "close-error-without-event") throw closedError();
        if (
          phase === "input" ||
          phase === "before-input" ||
          phase === "mouse-down"
        ) {
          this.close();
          throw closedError();
        }
      }
    }
    const root = new Page(false),
      popup = new Page(true);
    const context = Object.assign(new EventEmitter(), {
      pages: () => [root, popup],
    });
    const connect = spyOn(chromium, "connectOverCDP").mockImplementation(
      async (wire) => {
        transport = wire as ConnectOverCDPTransport;
        transport.onmessage = (message) => {
          const event = message as {
            id?: number;
            method?: string;
            params?: { sessionId: string };
          };
          if (event.id === 2) inputAnswered.resolve();
          if (event.method === "Target.attachedToTarget")
            sessionId = event.params?.sessionId;
        };
        transport.send({
          id: 1,
          method: "Target.setAutoAttach",
          params: { autoAttach: true },
        });
        // The bridge announces the tab once it has the main frame id.
        for (let i = 0; i < 50 && sessionId === undefined; i++)
          await Promise.resolve();
        expect(sessionId).toBeString();
        return Object.assign(new EventEmitter(), {
          contexts: () => [context],
          isConnected: () => true,
          close: async () => transport.close(),
        }) as unknown as Browser;
      },
    );
    try {
      const { code } = store.pair("member");
      const { credential } = store.redeem(
        code,
        "chrome-extension://" + "a".repeat(32),
        () => true,
      );
      const offered = Promise.withResolvers<void>();
      const connection = service.bridge.connect(credential, {
        send(message) {
          if (message.kind === "offered") offered.resolve();
          if (message.kind !== "command") return;
          queueMicrotask(() =>
            connection.receive({
              kind: "result",
              generation: connection.generation,
              id: message.id,
              result:
                message.method === "attach"
                  ? {
                      targetInfo: {
                        targetId: "root",
                        type: "page",
                        url: "https://example.test/main",
                      },
                    }
                  : {},
            }),
          );
        },
        close() {},
      });
      const grant = crypto.randomUUID();
      connection.receive({
        kind: "offer",
        generation: connection.generation,
        assignment: grant,
        durationMinutes: 0,
        scope: { kind: "agent", agentId: "agent" },
      });
      await offered.promise;
      const result = await sessions.run("agent", {
        action: "click",
        selector: "button",
      });
      const shouldClose =
        phase !== "late-success" && phase !== "close-error-without-event";
      if (shouldClose) await popupClosed.promise;
      // Assert the enabling events before the outcome, including in mutants.
      expect(popup.closed).toBe(shouldClose);
      expect(clicks).toBe(1);
      expect(releases).toBe(
        phase === "before-input" || phase === "mouse-down" ? 0 : 1,
      );
      expect(moves).toBe(phase === "before-input" ? 1 : 0);
      expect(presses).toBe(phase === "mouse-down" ? 1 : 0);
      if (phase === "late-success")
        expect(now).toBeGreaterThan(initialNow + actionMs);
      if (
        phase === "metadata" ||
        phase === "metadata-late-close" ||
        phase === "input"
      ) {
        expect(result).toMatchObject({
          ok: true,
          title: "Main",
          url: "https://example.test/main",
        });
        expect(parentTitles).toBe(1);
      } else if (phase === "late-success") {
        expect(result).toMatchObject({
          ok: true,
          title: "Popup",
          url: "https://example.test/popup",
        });
        expect(parentTitles).toBe(0);
      } else {
        expect(result).toMatchObject({ ok: false, code: "action_failed" });
        expect(parentTitles).toBe(0);
      }
      expect(closedReads).toBe(0);
      expect(connection.offered("agent")).toBe(grant);
    } finally {
      sessions.stop();
      service.stop();
      connect.mockRestore();
      clock?.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("settled selector timeout retains the same grant/session and queued different action runs", async () => {
  const h = await timeoutSessionFixture();
  const diagnostics = spyOn(console, "info").mockImplementation(() => {});
  try {
    const timeout = h.sessions.run("agent", {
      action: "fill",
      selector: "#fixture",
      text: "private fixture",
    });
    const next = h.sessions.run("agent", { action: "text" });
    // Its own timeout, settled within the grace.
    expect(await timeout).toMatchObject({
      ok: false,
      code: "action_timeout",
      error: TIMED_OUT_ERROR,
    });
    expect(await next).toMatchObject({ ok: true, text: "fixture" });
    expect(
      await h.sessions.run("agent", { action: "click", selector: "button" }),
    ).toMatchObject({ ok: true });
    expect(h.connection.offered("agent")).toBe(h.grant);
    expect(h.connect).toHaveBeenCalledTimes(1);
    expect(h.messages.some((m) => m.method === "detach")).toBe(false);
    const log = diagnostics.mock.calls.flat().join(" ");
    expect(log).toContain("operation_timeout");
    expect(log).not.toContain("watchdog_timeout");
    expect(log).not.toContain("private fixture");
    expect(log).not.toContain("#fixture");
  } finally {
    diagnostics.mockRestore();
    h.stop();
  }
});

test("unsettled command keeps ON and fences later work until the real late response", async () => {
  const h = await timeoutSessionFixture(true);
  const diagnostics = spyOn(console, "info").mockImplementation(() => {});
  try {
    const sent = await h.sessions.run("agent", {
      action: "fill",
      selector: "#fixture",
      text: "fixture",
    });
    // Its own timeout, with its command still pending: not the fence copy.
    expect(sent).toMatchObject({
      code: "action_timeout",
      error: STILL_SETTLING_ERROR,
    });
    const command = h.messages.find((m) => m.method === "cdp")!;
    expect(command).toBeDefined();
    // The enabling condition: a screencast went out and gets no answer.
    expect(h.screencasts.length).toBeGreaterThan(0);
    expect(h.connection.pendingCount(h.grant)).toBe(1);
    expect(h.connection.offered("agent")).toBe(h.grant);
    expect(await h.sessions.run("agent", { action: "text" })).toMatchObject({
      code: "action_timeout",
      error: NOT_SENT_ERROR,
    });
    expect(h.calls()).toBe(0);
    h.connection.receive({
      kind: "result",
      generation: h.connection.generation,
      id: command.id,
      result: {},
    });
    await Bun.sleep(0);
    expect(await h.sessions.run("agent", { action: "text" })).toMatchObject({
      ok: true,
    });
    expect(h.connect).toHaveBeenCalledTimes(1);
    expect(h.messages.filter((m) => m.method === "cdp")).toHaveLength(1);
    expect(h.messages.some((m) => m.method === "detach")).toBe(false);
  } finally {
    diagnostics.mockRestore();
    h.stop();
  }
});

test("a client that closes during its own action gets that action's timeout", async () => {
  const h = await timeoutSessionFixture(true);
  const diagnostics = spyOn(console, "info").mockImplementation(() => {});
  try {
    const work = h.sessions.run("agent", {
      action: "fill",
      selector: "#fixture",
      text: "fixture",
    });
    for (let i = 0; i < 100 && !h.messages.some((m) => m.method === "cdp"); i++)
      await Bun.sleep(2);
    expect(h.connection.pendingCount(h.grant)).toBe(1);
    h.closeTransport();
    expect(await work).toMatchObject({
      code: "action_timeout",
      error: STILL_SETTLING_ERROR,
    });
    expect(diagnostics.mock.calls.flat().join(" ")).toContain("client_closed");
    expect(h.connection.offered("agent")).toBe(h.grant);
  } finally {
    diagnostics.mockRestore();
    h.stop();
  }
});

test("watchdog response waits for old operation settlement without releasing the grant", async () => {
  const h = await timeoutSessionFixture("watchdog");
  const diagnostics = spyOn(console, "info").mockImplementation(() => {});
  try {
    const pending = h.sessions.run("agent", {
      action: "fill",
      selector: "#fixture",
      text: "fixture",
    });
    const next = h.sessions.run("agent", { action: "text" });
    expect(await pending).toMatchObject({
      code: "action_timeout",
      error: TIMED_OUT_ERROR,
    });
    expect(await next).toMatchObject({ ok: true });
    expect(h.connection.offered("agent")).toBe(h.grant);
    // A wait that outlived its own timeout marks the client as stuck: the
    // next action gets a fresh one.
    expect(h.retired()).toBe(1);
    expect(h.connect).toHaveBeenCalledTimes(2);
    expect(diagnostics.mock.calls.flat().join(" ")).toContain(
      "watchdog_timeout",
    );
    expect(h.messages.some((m) => m.method === "detach")).toBe(false);
  } finally {
    diagnostics.mockRestore();
    h.stop();
  }
});

// Task f499efba, hold A: a Playwright wait with no timeout of its own (a
// title or a Locator.count) left the fence on until the member's toggle.
// After an input the new document can still be on its way, so its title read
// keeps the deadline (task 6950c897).
test("a title read that never answers after a click ends as a timeout and the next action gets a fresh client", async () => {
  const h = await timeoutSessionFixture(false, false, 0, {
    hangTitle: true,
    pageAnswer: 1,
  });
  const diagnostics = spyOn(console, "info").mockImplementation(() => {});
  try {
    expect(
      await h.sessions.run("agent", { action: "click", selector: "button" }),
    ).toMatchObject({
      code: "action_timeout",
      error: TIMED_OUT_ERROR,
    });
    expect(await h.sessions.run("agent", { action: "text" })).toMatchObject({
      ok: true,
      title: "Fixture",
      text: "fixture",
    });
    expect(h.retired()).toBe(1);
    expect(h.connect).toHaveBeenCalledTimes(2);
    expect(h.connection.offered("agent")).toBe(h.grant);
    // The bound ended it, not the watchdog or the ceiling.
    const log = diagnostics.mock.calls.flat().join(" ");
    expect(log).toContain("operation_timeout");
    expect(log).not.toContain("watchdog_timeout");
    expect(log).not.toContain("fence_ceiling");
  } finally {
    diagnostics.mockRestore();
    h.stop();
  }
});

const diagnosticsOf = (info: { mock: { calls: unknown[][] } }) =>
  info.mock.calls
    .map((call) => String(call[0]))
    .filter((line) => line.startsWith("[browser-extension] "))
    .map(
      (line) =>
        JSON.parse(line.slice("[browser-extension] ".length)) as Record<
          string,
          unknown
        >,
    );

// The failure that an unclassified error gives, read from the office itself
// so that no test matches its copy.
async function genericFailure() {
  const h = await timeoutSessionFixture(false, false, 0, {
    failWith: new Error("fixture failure"),
  });
  const diagnostics = spyOn(console, "info").mockImplementation(() => {});
  try {
    const result = await h.sessions.run("agent", {
      action: "fill",
      selector: "#fixture",
      text: "fixture",
    });
    expect(result).toMatchObject({ ok: false, code: "action_failed" });
    return (result as { error: string }).error;
  } finally {
    diagnostics.mockRestore();
    h.stop();
  }
}

// Task 6950c897: on a logged-in facebook.com tab every read stalled in the
// title read with no CDP command in flight (Playwright never got a script
// context) and timed out after 30 s with no reason.
for (const body of [
  { action: "text" },
  { action: "snapshot" },
  { action: "screenshot" },
  { action: "goto", url: "https://example.com/next" },
] as const)
  test(`a ${body.action} whose page gives no answer fails at the page-answer bound with a reason, and the next action gets a fresh client`, async () => {
    const generic = await genericFailure();
    const h = await timeoutSessionFixture(false, false, 0, {
      hangTitle: true,
      pageAnswer: 50,
      deadline: 4000,
      gotoOk: true,
    });
    const diagnostics = spyOn(console, "info").mockImplementation(() => {});
    try {
      const started = performance.now();
      const result = await h.sessions.run("agent", body);
      const elapsed = performance.now() - started;
      // The fast path is for a wait with nothing in flight.
      expect(h.connection.pendingCount(h.grant)).toBe(0);
      expect(result).toMatchObject({ ok: false, code: "action_failed" });
      const reason = (result as { error: string }).error;
      expect(reason.length).toBeGreaterThan(0);
      expect(reason).not.toBe(generic);
      // Well before the 4 s deadline.
      expect(elapsed).toBeLessThan(2000);
      // Not fenced: the next action runs at once on a fresh client.
      expect(await h.sessions.run("agent", { action: "text" })).toMatchObject({
        ok: true,
        title: "Fixture",
        text: "fixture",
      });
      expect(h.connect).toHaveBeenCalledTimes(2);
      expect(h.connection.offered("agent")).toBe(h.grant);
      const logs = diagnosticsOf(diagnostics);
      expect(
        logs.filter(
          (l) => l.reason === "client_retired" && l.cause === "page_unanswered",
        ),
      ).toHaveLength(1);
      const reasons = logs.map((l) => l.reason);
      for (const fence of ["not_sent", "fence_ceiling", "watchdog_timeout"])
        expect(reasons).not.toContain(fence);
    } finally {
      diagnostics.mockRestore();
      h.stop();
    }
  }, 15_000);

test("a read whose title wait has a command in flight keeps the deadline", async () => {
  const h = await timeoutSessionFixture(false, false, 0, {
    hangTitle: true,
    titlePending: true,
    pageAnswer: 50,
    deadline: 600,
  });
  const diagnostics = spyOn(console, "info").mockImplementation(() => {});
  try {
    const started = performance.now();
    const result = await h.sessions.run("agent", { action: "text" });
    const elapsed = performance.now() - started;
    expect(result).toMatchObject({ ok: false, code: "action_timeout" });
    // The title wait had a command in flight.
    expect(h.connection.pendingCount(h.grant)).toBe(1);
    expect(elapsed).toBeGreaterThanOrEqual(550);
    expect(
      diagnosticsOf(diagnostics).filter((l) => l.cause === "page_unanswered"),
    ).toHaveLength(0);
  } finally {
    diagnostics.mockRestore();
    h.stop();
  }
}, 10_000);

test("a goto that fails with a network error names the error code and not the URL", async () => {
  const h = await timeoutSessionFixture(false, false, 0, {
    failWith: new Error(
      'page.goto: net::ERR_NAME_NOT_RESOLVED at https://example.com/private-sentinel\nCall log:\n  - navigating to "https://example.com/private-sentinel", waiting until "load"',
    ),
  });
  const diagnostics = spyOn(console, "info").mockImplementation(() => {});
  try {
    const result = await h.sessions.run("agent", {
      action: "goto",
      url: "https://example.com/private-sentinel",
    });
    expect(result).toMatchObject({ ok: false, code: "action_failed" });
    expect((result as { error: string }).error).toContain(
      "net::ERR_NAME_NOT_RESOLVED",
    );
    expect(JSON.stringify(result)).not.toContain("private-sentinel");
    expect(diagnostics.mock.calls.flat().join(" ")).not.toContain(
      "private-sentinel",
    );
  } finally {
    diagnostics.mockRestore();
    h.stop();
  }
});

test("an unclassified failure is logged by name and class, never by its message", async () => {
  const h = await timeoutSessionFixture(false, false, 0, {
    failWith: new Error("private-sentinel page text"),
  });
  const diagnostics = spyOn(console, "info").mockImplementation(() => {});
  try {
    expect(
      await h.sessions.run("agent", {
        action: "fill",
        selector: "#fixture",
        text: "fixture",
      }),
    ).toMatchObject({ ok: false, code: "action_failed" });
    const lines = diagnosticsOf(diagnostics).filter(
      (l) => l.reason === "action_failed",
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ action: "fill", errorName: "Error" });
    expect(typeof lines[0].errorClass).toBe("string");
    expect(diagnostics.mock.calls.flat().join(" ")).not.toContain(
      "private-sentinel",
    );
  } finally {
    diagnostics.mockRestore();
    h.stop();
  }
});

// Task 6950c897: a dialog that no client answered blocks every command on its
// page. Task 2088b38d: the member may have opened it, so the office leaves it
// open and an action fails at once with the dialog listed, before it creates
// or sends anything.
for (const attached of [false, true])
  test(`a dialog open on the tab fails each page action at once and sends nothing (client ${attached ? "attached" : "not attached"}); after the member answers it the next action runs`, async () => {
    const h = await timeoutSessionFixture(false, false, 0, {
      dialogAnswer: "ok",
    });
    const diagnostics = spyOn(console, "info").mockImplementation(() => {});
    try {
      const event = (method: string, params: Record<string, unknown>) =>
        h.connection.receive({
          kind: "event",
          generation: h.connection.generation,
          assignment: h.grant,
          method,
          params,
        });
      if (attached)
        expect(await h.sessions.run("agent", { action: "text" })).toMatchObject(
          { ok: true },
        );
      const message = "Unsaved draft " + "x".repeat(2100);
      event("Page.javascriptDialogOpening", {
        url: "https://example.com/",
        message,
        type: "alert",
        hasBrowserHandler: true,
        defaultPrompt: "",
      });
      const sent = h.messages.length;
      const connects = h.connect.mock.calls.length;
      const retired = h.retired();
      const calls = h.calls();
      for (const body of [
        { action: "text" },
        { action: "click", selector: "button" },
        { action: "goto", url: "https://example.com/next" },
        { action: "screenshot" },
      ]) {
        const result = await h.sessions.run("agent", body);
        expect({ body, result }).toMatchObject({
          body,
          result: { ok: false, code: "action_failed" },
        });
        expect((result as { dialogs?: unknown }).dialogs).toEqual([
          { type: "alert", message: message.slice(0, 2000), accepted: false },
        ]);
      }
      // No command, no answer, no client connected or retired, no fence.
      expect(h.messages.slice(sent)).toEqual([]);
      expect(h.connect.mock.calls.length).toBe(connects);
      expect(h.retired()).toBe(retired);
      expect(h.calls()).toBe(calls);
      expect(h.connection.pendingCount(h.grant)).toBe(0);
      expect(h.connection.offered("agent")).toBe(h.grant);

      // The member answers it in Chrome.
      event("Page.javascriptDialogClosed", { result: false, userInput: "" });
      const result = await h.sessions.run("agent", { action: "text" });
      expect(result).toMatchObject({ ok: true, text: "fixture" });
      expect((result as { dialogs?: unknown }).dialogs).toBeUndefined();
      expect(
        h.messages.filter(
          (m) =>
            (m.params as { method?: string } | undefined)?.method ===
            "Page.handleJavaScriptDialog",
        ),
      ).toEqual([]);
      expect(diagnostics.mock.calls.flat().join(" ")).not.toContain(
        "Unsaved draft",
      );
    } finally {
      diagnostics.mockRestore();
      h.stop();
    }
  });

test("a dialog that opens on an attached client while no action runs gets no answer", async () => {
  const h = await timeoutSessionFixture(false, false, 0, {
    dialogAnswer: "ok",
  });
  const diagnostics = spyOn(console, "info").mockImplementation(() => {});
  try {
    expect(await h.sessions.run("agent", { action: "text" })).toMatchObject({
      ok: true,
    });
    const answered: string[] = [];
    h.openDialog({
      type: () => "alert",
      message: () => "Saved",
      accept: () => {
        answered.push("accept");
        return Promise.resolve();
      },
      dismiss: () => {
        answered.push("dismiss");
        return Promise.resolve();
      },
    });
    await Bun.sleep(0);
    expect(answered).toEqual([]);
    // The member answered it (the bridge lists nothing). Playwright never
    // forgets a dialog it did not answer, so the next action runs on a fresh
    // client.
    expect(h.connection.openDialogs(h.grant)).toEqual([]);
    expect(h.connect).toHaveBeenCalledTimes(1);
    expect(await h.sessions.run("agent", { action: "text" })).toMatchObject({
      ok: true,
      text: "fixture",
    });
    expect(h.retired()).toBe(1);
    expect(h.connect).toHaveBeenCalledTimes(2);
    // A client that answered nothing is kept.
    expect(await h.sessions.run("agent", { action: "text" })).toMatchObject({
      ok: true,
    });
    expect(h.connect).toHaveBeenCalledTimes(2);
  } finally {
    diagnostics.mockRestore();
    h.stop();
  }
});

test("an action that never settles fences its grant until the ceiling, then a fresh client runs the next action", async () => {
  // The stuck client's close also waits on Chrome: only the bridge's retire
  // frees the grant for the next client.
  const h = await timeoutSessionFixture("hang", false, 0, {
    fenceCeiling: 200,
    hangClose: true,
  });
  const diagnostics = spyOn(console, "info").mockImplementation(() => {});
  try {
    expect(
      await h.sessions.run("agent", {
        action: "fill",
        selector: "#fixture",
        text: "fixture",
      }),
    ).toMatchObject({ code: "action_timeout", error: STILL_SETTLING_ERROR });
    expect(await h.sessions.run("agent", { action: "text" })).toMatchObject({
      code: "action_timeout",
      error: NOT_SENT_ERROR,
    });
    expect(h.calls()).toBe(0);
    await Bun.sleep(400);
    expect(await h.sessions.run("agent", { action: "text" })).toMatchObject({
      ok: true,
      text: "fixture",
    });
    expect(h.connect).toHaveBeenCalledTimes(2);
    expect(h.connection.offered("agent")).toBe(h.grant);
    expect(h.messages.some((m) => m.method === "detach")).toBe(false);
    const logs = diagnosticsOf(diagnostics);
    const reasons = logs.map((l) => l.reason);
    expect(reasons).toContain("watchdog_timeout");
    expect(reasons).toContain("fence_ceiling");
    // Each refusal is logged with the fence that refused it.
    const refusals = logs.filter((l) => l.reason === "not_sent");
    expect(refusals).toHaveLength(1);
    expect(Object.values(refusals[0])).toContain("settling");
    expect(JSON.stringify(logs)).not.toContain("#fixture");
  } finally {
    diagnostics.mockRestore();
    h.stop();
  }
}, 10_000);

// The fence's ceiling runs from the moment the fence is on. Before task
// 701607e8 it was armed only after the grace, so an action whose agent lost
// the tab during the grace left a fence with no ceiling, and the tab answered
// "not sent" for good once the agent got it back.
test("an action that loses its tab during the settle grace still gets the fence ceiling", async () => {
  const h = await timeoutSessionFixture("hang", true, 0, { fenceCeiling: 200 });
  // The agent loses the tab as the watchdog fires, before the grace ends.
  const diagnostics = spyOn(console, "info").mockImplementation(
    (line: unknown) => {
      if (String(line).includes('"watchdog_timeout"'))
        h.allowed.delete("agent");
    },
  );
  try {
    const first = await h.sessions.run("agent", {
      action: "fill",
      selector: "#fixture",
      text: "fixture",
    });
    expect(first.ok).toBe(false);
    expect(h.allowed.has("agent")).toBe(false);
    h.allowed.add("agent");
    expect(h.connection.offered("agent")).toBe(h.grant);
    // The old work never settles: the fence holds until its ceiling.
    expect(await h.sessions.run("agent", { action: "text" })).toMatchObject({
      code: "action_timeout",
      error: NOT_SENT_ERROR,
    });
    await Bun.sleep(400);
    expect(await h.sessions.run("agent", { action: "text" })).toMatchObject({
      ok: true,
      text: "fixture",
    });
    expect(h.connect).toHaveBeenCalledTimes(2);
    expect(diagnosticsOf(diagnostics).map((l) => l.reason)).toContain(
      "fence_ceiling",
    );
  } finally {
    diagnostics.mockRestore();
    h.stop();
  }
}, 10_000);
