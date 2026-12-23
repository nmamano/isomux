// The session that runs agents' browser actions: how it finds the target, and
// the queue it shares between agents, offers and debugger recovery.

import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium, errors } from "playwright-core";
import { BrowserExtensionStore } from "./browser-extension-store";
import type { ServerWebSocket } from "bun";
import {
  BrowserExtensionService,
  type ExtensionWsData,
} from "./browser-extension-service";
import { ExtensionBrowserSessions } from "./browser-extension-session";
import { NOT_SENT_ERROR } from "./browser-extension-failures";
import {
  SETTLEMENT_GRACE_MS,
  origin,
  timeoutSessionFixture,
} from "./test-support/browser-extension-session-fixture.ts";

test("queued browser work cannot cross Off into a replacement tab offer", async () => {
  const dir = mkdtempSync(join(tmpdir(), "browser-off-queue-"));
  const store = new BrowserExtensionStore(join(dir, "connections.json"));
  const service = new BrowserExtensionService(store, {
    memberExists: () => true,
    mayUse: () => true,
  });
  const sessions = new ExtensionBrowserSessions(
    service,
    () => "member",
    () => true,
    () => 500,
    undefined,
    undefined,
    undefined,
    () => SETTLEMENT_GRACE_MS,
  );
  try {
    const { code } = store.pair("member");
    const { credential } = store.redeem(
      code,
      "chrome-extension://" + "a".repeat(32),
      () => true,
    );
    const messages: Record<string, unknown>[] = [];
    const connection = service.bridge.connect(credential, {
      send: (m) => {
        messages.push(m);
      },
      close() {},
    });
    const offer = async (targetId: string) => {
      const assignment = crypto.randomUUID();
      connection.receive({
        kind: "offer",
        durationMinutes: 0,
        generation: connection.generation,
        assignment,
        scope: { kind: "agent", agentId: "agent" },
      });
      const attach = messages.at(-1)!;
      connection.receive({
        kind: "result",
        generation: connection.generation,
        id: attach.id,
        result: {
          targetInfo: {
            targetId,
            browserContextId: "context",
            type: "page",
            url: "https://example.com/",
          },
        },
      });
      await Promise.resolve();
      return assignment;
    };
    await offer("old");
    const first = sessions.run("agent", { action: "snapshot" });
    for (let i = 0; i < 100 && !messages.some((m) => m.method === "cdp"); i++)
      await Bun.sleep(2);
    expect(messages.some((m) => m.method === "cdp")).toBe(true);
    const queued = sessions.run("agent", {
      action: "goto",
      url: "https://example.com/queued",
    });
    connection.revoke("agent");
    const replacement = await offer("new");
    const count = messages.filter((m) => m.method === "cdp").length;
    expect(connection.offered("agent")).toBe(replacement);
    expect(await first).toMatchObject({
      ok: false,
      code: "browser_control_ended",
    });
    expect(await queued).toMatchObject({
      ok: false,
      code: "browser_control_ended",
    });
    expect(messages.filter((m) => m.method === "cdp")).toHaveLength(count);
    connection.close();
  } finally {
    sessions.stop();
    service.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("connected extension without an offered tab rejects agent actions without commands", async () => {
  const dir = mkdtempSync(join(tmpdir(), "browser-no-offer-"));
  const store = new BrowserExtensionStore(join(dir, "connections.json"));
  const service = new BrowserExtensionService(store, {
    memberExists: () => true,
    mayUse: () => true,
  });
  const sessions = new ExtensionBrowserSessions(
    service,
    () => "member",
    () => true,
    () => 500,
    undefined,
    undefined,
    undefined,
    () => SETTLEMENT_GRACE_MS,
  );
  try {
    const { code } = store.pair("member");
    const { credential } = store.redeem(code, origin, () => true);
    const messages: Record<string, unknown>[] = [];
    const connection = service.bridge.connect(credential, {
      send: (m) => {
        messages.push(m);
      },
      close() {},
    });
    expect(service.bridge.connections("member")[0]).toBe(connection);
    expect(connection.offered("agent")).toBeUndefined();
    for (const body of [
      { action: "snapshot" },
      { action: "goto", url: "https://example.com/" },
      {
        action: "upload",
        selector: "#attachment",
        path: "/missing-fixture.png",
      },
    ]) {
      const result = await sessions.run("agent", body);
      expect(messages.filter((m) => m.kind === "command")).toHaveLength(0);
      expect(result).toMatchObject({
        ok: false,
        code: "browser_control_ended",
      });
    }
  } finally {
    sessions.stop();
    service.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

// Task 825bb286: an extension from before 0.4.5 cannot resume offers after an
// office restart. The agent learns which of its manager's browsers is out of
// date, so it asks the manager to update instead of waiting for offers.
test("agents learn which of their manager's browsers is out of date", async () => {
  const dir = mkdtempSync(join(tmpdir(), "browser-outdated-"));
  const store = new BrowserExtensionStore(join(dir, "connections.json"));
  const service = new BrowserExtensionService(store, {
    memberExists: () => true,
    mayUse: () => true,
  });
  const owners: Record<string, string> = {
    agent: "member",
    visitor: "third",
  };
  const sessions = new ExtensionBrowserSessions(
    service,
    (agent) => owners[agent],
    () => true,
    () => 500,
    undefined,
    undefined,
    undefined,
    () => SETTLEMENT_GRACE_MS,
  );
  // An extension socket as the server opens one, paired by its hello.
  const connect = (member: string, name: string, extra: object) => {
    const ws = {
      data: { kind: "extension", origin } as ExtensionWsData,
      send() {},
      close: () => service.close(typed),
    };
    const typed = ws as unknown as ServerWebSocket<ExtensionWsData>;
    service.open(typed);
    service.message(
      typed,
      JSON.stringify({
        kind: "hello",
        version: 4,
        code: store.pair(member, name).code,
        ...extra,
      }),
    );
    expect(typed.data.connection).toBeDefined();
    return typed;
  };
  type Answer = { ok: boolean; code?: string; error: string };
  const run = async (agent: string, body: object) =>
    (await sessions.run(agent, body)) as unknown as Answer;
  const untargeted = () => run("agent", { action: "snapshot" });
  const targeted = () =>
    run("agent", { action: "snapshot", target: crypto.randomUUID() });
  try {
    const latest = service.status("member").version;
    const laptop = connect("member", "Laptop", { package: latest });
    connect("other", "Elsewhere", {});
    // Only another member's browser is out of date: nothing to report.
    const tabs = await run("agent", { action: "tabs" });
    expect(tabs).toMatchObject({ ok: true, tabs: [] });
    expect(
      (tabs as unknown as { outdatedBrowsers?: unknown }).outdatedBrowsers,
    ).toBeUndefined();
    const before = [await untargeted(), await targeted()];
    for (const answer of before) {
      expect(answer.code).toBe("browser_control_ended");
      expect(answer.error).not.toContain("Laptop");
    }
    expect(before[0].error).not.toBe(before[1].error);

    const desk = connect("member", "Desk", {});
    expect(await run("agent", { action: "tabs" })).toMatchObject({
      ok: true,
      tabs: [],
      outdatedBrowsers: ["Desk"],
    });
    // Both no-offer answers keep their guidance and name the old browser.
    const after = [await untargeted(), await targeted()];
    after.forEach((answer, i) => {
      expect(answer.code).toBe("browser_control_ended");
      expect(answer.error).toContain(before[i].error);
      expect(answer.error).toContain("Desk");
      expect(answer.error).not.toContain("Laptop");
    });

    // The offline answer of a member with no out-of-date browser.
    service.close(connect("third", "Current", { package: latest }));
    const baseline = await run("visitor", { action: "tabs" });
    expect(baseline.code).toBe("browser_offline");
    expect(baseline.error).not.toContain("Desk");
    // Its promise that offers come back with the same targets.
    const promise = baseline.error.slice(baseline.error.indexOf(". ") + 2);
    expect(promise.length).toBeGreaterThan(0);

    service.close(laptop);
    service.close(desk);
    for (const offline of [
      await run("agent", { action: "tabs" }),
      await untargeted(),
    ]) {
      expect(offline.code).toBe("browser_offline");
      expect(offline.error).toContain("Desk");
      expect(offline.error).not.toContain("Laptop");
      // An old extension cannot resume offers: the answer does not promise it.
      expect(offline.error).not.toContain(promise);
    }
  } finally {
    sessions.stop();
    service.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

// Task 328ef745: Chrome updates a store install by itself, so the agent line
// for it does not send the manager to the update steps; an unpacked one keeps
// them. The test compares the answers with the browser names taken out, so it
// does not fix the copy.
test("the out-of-date line for a store browser differs from the unpacked one, and a mix gives each its own", async () => {
  const dir = mkdtempSync(join(tmpdir(), "browser-outdated-store-"));
  const store = new BrowserExtensionStore(join(dir, "connections.json"));
  const service = new BrowserExtensionService(store, {
    memberExists: () => true,
    mayUse: () => true,
  });
  // One member per mix; each agent belongs to one of them.
  const sessions = new ExtensionBrowserSessions(
    service,
    (agent) => `member-${agent}`,
    () => true,
    () => 500,
    undefined,
    undefined,
    undefined,
    () => SETTLEMENT_GRACE_MS,
  );
  const connect = (member: string, name: string, extra: object) => {
    const ws = {
      data: { kind: "extension", origin } as ExtensionWsData,
      send() {},
      close: () => service.close(typed),
    };
    const typed = ws as unknown as ServerWebSocket<ExtensionWsData>;
    service.open(typed);
    service.message(
      typed,
      JSON.stringify({
        kind: "hello",
        version: 4,
        code: store.pair(member, name).code,
        ...extra,
      }),
    );
    expect(typed.data.connection).toBeDefined();
    return typed;
  };
  type Answer = { ok: boolean; code?: string; error: string };
  const old = { package: "0.0.1" };
  const unpacked = { ...old };
  const fromStore = { ...old, install: "store" };
  try {
    connect("member-a", "Desk", unpacked);
    connect("member-b", "Kiosk", fromStore);
    connect("member-c", "Desk", unpacked);
    connect("member-c", "Kiosk", fromStore);
    const answer = async (agent: string) =>
      (await sessions.run(agent, { action: "snapshot" })) as unknown as Answer;
    const [a, b, c] = [await answer("a"), await answer("b"), await answer("c")];
    for (const x of [a, b, c]) expect(x.code).toBe("browser_control_ended");
    expect(a.error).toContain("Desk");
    expect(b.error).toContain("Kiosk");
    const unnamed = (error: string) =>
      error.replaceAll("Desk", "<browser>").replaceAll("Kiosk", "<browser>");
    expect(unnamed(b.error)).not.toBe(unnamed(a.error));
    // What the unpacked line says after its name: the store one says none of it.
    const unpackedTail = unnamed(a.error).slice(
      unnamed(a.error).indexOf("<browser>") + "<browser>".length,
    );
    expect(unnamed(b.error)).not.toContain(unpackedTail);
    // Both kinds: each name in its own line, not one list.
    expect(c.error).toContain("Desk");
    expect(c.error).toContain("Kiosk");
    expect(c.error).not.toMatch(/Desk, Kiosk|Kiosk, Desk/);
    expect(c.error).toContain(unpackedTail);
    // The tabs answer still lists the names only.
    expect(await sessions.run("c", { action: "tabs" })).toMatchObject({
      ok: true,
      outdatedBrowsers: ["Desk", "Kiosk"],
    });
  } finally {
    sessions.stop();
    service.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Playwright initialization timeout retains the offer while outstanding initialization drains", async () => {
  const dir = mkdtempSync(join(tmpdir(), "browser-init-timeout-"));
  const store = new BrowserExtensionStore(join(dir, "connections.json"));
  const service = new BrowserExtensionService(store, {
    memberExists: () => true,
    mayUse: () => true,
  });
  const sessions = new ExtensionBrowserSessions(
    service,
    () => "member",
    () => true,
    () => 20,
    undefined,
    undefined,
    undefined,
    () => SETTLEMENT_GRACE_MS,
  );
  const diagnostics = spyOn(console, "info").mockImplementation(() => {});
  // Model Playwright's initialization failure only after a real CDP command
  // reaches the bridge. Real Playwright startup is covered by
  // browser-extension-interactions.live.test.ts through browserExtensionTransport.
  const dispatched = Promise.withResolvers<void>();
  const connect = spyOn(chromium, "connectOverCDP").mockImplementation(
    async (wire) => {
      const transport =
        wire as import("playwright-core").ConnectOverCDPTransport;
      let sessionId: string | undefined;
      transport.onmessage = (message) => {
        const event = message as {
          method?: string;
          params?: { sessionId: string };
        };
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
      transport.send({
        id: 2,
        method: "Runtime.enable",
        params: {},
        sessionId,
      });
      await dispatched.promise;
      throw new errors.TimeoutError("Initialization timed out");
    },
  );
  try {
    const { code } = store.pair("member");
    const { credential } = store.redeem(code, origin, () => true);
    const messages: Record<string, unknown>[] = [];
    const connection = service.bridge.connect(credential, {
      send: (m) => {
        messages.push(m);
        // The tab's frame tree, which the bridge reads before it announces
        // the tab, is answered; every later command hangs.
        if (
          (m.params as { method?: string } | undefined)?.method ===
          "Page.getFrameTree"
        ) {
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
        if (m.method === "cdp") {
          expect(connection.pendingCount(grant)).toBeGreaterThan(0);
          dispatched.resolve();
        }
      },
      close() {},
    });
    const grant = crypto.randomUUID();
    connection.receive({
      kind: "offer",
      durationMinutes: 0,
      generation: connection.generation,
      assignment: grant,
      scope: { kind: "agent", agentId: "agent" },
    });
    connection.receive({
      kind: "result",
      generation: connection.generation,
      id: messages.at(-1)!.id,
      result: {
        targetInfo: {
          targetId: "owned",
          browserContextId: "context",
          type: "page",
          url: "https://example.com/",
        },
      },
    });
    await Promise.resolve();
    expect(await sessions.run("agent", { action: "snapshot" })).toMatchObject({
      code: "action_timeout",
    });
    const reasons = diagnostics.mock.calls.flat().join(" ");
    expect(reasons).toContain("operation_timeout");
    expect(reasons).not.toContain("watchdog_timeout");
    expect(connection.pendingCount(grant)).toBeGreaterThan(0);
    expect(connection.offered("agent")).toBe(grant);
    expect(service.bridge.connections("member")[0]).toBe(connection);
    expect(messages.some((m) => m.method === "detach")).toBe(false);
    const count = messages.length;
    expect(await sessions.run("agent", { action: "text" })).toMatchObject({
      code: "action_timeout",
    });
    expect(messages).toHaveLength(count);
    connection.revoke("agent");
    await Bun.sleep(0);
    expect(connection.offered("agent")).toBeUndefined();
  } finally {
    connect.mockRestore();
    sessions.stop();
    service.stop();
    diagnostics.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("navigation timeout sends owned stop and drains before the queued inspection", async () => {
  const h = await timeoutSessionFixture("navigation");
  const diagnostics = spyOn(console, "info").mockImplementation(() => {});
  try {
    const timeout = h.sessions.run("agent", {
      action: "goto",
      url: "https://example.com/next",
    });
    const next = h.sessions.run("agent", { action: "text" });
    expect(await timeout).toMatchObject({ code: "action_timeout" });
    expect(await next).toMatchObject({ ok: true });
    expect(h.connection.offered("agent")).toBe(h.grant);
    expect(h.connection.pendingCount(h.grant)).toBe(0);
    expect(
      h.messages
        .filter((m) => m.method === "cdp")
        .map((m) => (m.params as { method: string }).method),
    ).toEqual(["Page.navigate", "Page.stopLoading"]);
    expect(h.messages.some((m) => m.method === "detach")).toBe(false);
    expect(h.connect).toHaveBeenCalledTimes(1);
  } finally {
    diagnostics.mockRestore();
    h.stop();
  }
});

for (const held of [false, true])
  test(`All shares one queue and timeout fence across callers (held=${held})`, async () => {
    const h = await timeoutSessionFixture(held, true);
    try {
      expect(h.connection.offered("second")).toBe(h.grant);
      const first = h.sessions.run("agent", {
        action: "fill",
        selector: "#fixture",
        text: "fixture",
      });
      const next = h.sessions.run("second", { action: "text" });
      expect(await first).toMatchObject({ code: "action_timeout" });
      if (held) {
        expect(h.connection.pendingCount(h.grant)).toBe(1);
        expect(await next).toMatchObject({
          code: "action_timeout",
          error: NOT_SENT_ERROR,
        });
        expect(h.calls()).toBe(0);
        const command = h.messages.find((m) => m.method === "cdp")!;
        h.connection.receive({
          kind: "result",
          generation: h.connection.generation,
          id: command.id,
          result: {},
        });
        await Bun.sleep(0);
        expect(
          await h.sessions.run("second", { action: "text" }),
        ).toMatchObject({ ok: true });
        expect(h.messages.filter((m) => m.method === "cdp")).toHaveLength(1);
      } else expect(await next).toMatchObject({ ok: true });
      expect(h.connect).toHaveBeenCalledTimes(2);
      expect(h.messages.some((m) => m.method === "detach")).toBe(false);
      expect(
        await h.sessions.run("agent", { action: "click", selector: "button" }),
      ).toMatchObject({ ok: true });
      expect(h.connect).toHaveBeenCalledTimes(3);
      h.allowed.delete("agent");
      h.connection.revalidate();
      expect(await h.sessions.run("agent", { action: "text" })).toMatchObject({
        code: "browser_control_ended",
      });
      expect(h.connection.offered("second")).toBe(h.grant);
      expect(
        await h.sessions.run("second", { action: "click", selector: "button" }),
      ).toMatchObject({ ok: true });
      expect(await h.sessions.run("foreign", { action: "tabs" })).toMatchObject(
        { code: "browser_control_ended" },
      );
      expect(await h.sessions.run("second", { action: "close" })).toMatchObject(
        { ok: true },
      );
      expect(h.connection.offered("second")).toBeUndefined();
    } finally {
      h.stop();
    }
  });

test("target discovery resolves ambiguity without creating a session and rechecks queued callers", async () => {
  const h = await timeoutSessionFixture(true, true);
  const add = async (
    scope: { kind: "all" } | { kind: "agent"; agentId: string },
  ) => {
    const assignment = crypto.randomUUID();
    h.connection.receive({
      kind: "offer",
      generation: h.connection.generation,
      assignment,
      scope,
      durationMinutes: 0,
    });
    h.connection.receive({
      kind: "result",
      generation: h.connection.generation,
      id: h.messages.at(-1)!.id,
      result: {
        targetInfo: {
          targetId: crypto.randomUUID(),
          type: "page",
          title: "Second fixture",
          url: "https://example.com/second",
        },
      },
    });
    await Promise.resolve();
    return assignment;
  };
  try {
    const target = h.connection.targets("agent")[0].target;
    await add({ kind: "all" });
    const count = h.messages.length;
    const ambiguous = await h.sessions.run("agent", { action: "text" });
    expect(ambiguous).toMatchObject({ code: "browser_target_required" });
    expect(JSON.stringify(ambiguous)).not.toContain("https://");
    expect(h.connect).toHaveBeenCalledTimes(0);
    expect(h.messages).toHaveLength(count);
    expect(await h.sessions.run("agent", { action: "tabs" })).toMatchObject({
      ok: true,
      tabs: expect.arrayContaining([
        {
          target,
          scope: { kind: "all" },
          browser: "Browser 1",
          member: "",
          title: "",
          url: "https://example.com/",
        },
      ]),
    });
    expect(h.messages).toHaveLength(count);
    const first = h.sessions.run("agent", {
      action: "fill",
      selector: "#fixture",
      text: "fixture",
      target,
    });
    const next = h.sessions.run("second", { action: "text", target });
    await Bun.sleep(0);
    expect(h.connection.pendingCount(h.grant)).toBe(1);
    h.allowed.delete("second");
    expect(await first).toMatchObject({ code: "action_timeout" });
    expect(await next).toMatchObject({ code: "browser_control_ended" });
    expect(h.calls()).toBe(0);
    expect((await h.sessions.run("agent", { action: "tabs" })).ok).toBe(true);
    expect(
      await h.sessions.run("agent", {
        action: "text",
        target: crypto.randomUUID(),
      }),
    ).toMatchObject({ code: "browser_control_ended" });
    expect(h.connect).toHaveBeenCalledTimes(1);
  } finally {
    h.stop();
  }
});

// Task 7355640c: the revalidation cuts the client of an agent that lost access
// at once, so no page event reaches it while its command waits.
test("access loss after dispatch cuts that caller's client at once: an unknown outcome, no replay, and the next agent gets a new client", async () => {
  const h = await timeoutSessionFixture(true, true);
  try {
    const action = h.sessions.run("agent", {
      action: "fill",
      selector: "#fixture",
      text: "fixture",
    });
    await Bun.sleep(0);
    const command = h.messages.find((m) => m.method === "cdp")!;
    expect(command).toBeDefined();
    expect(h.connection.pendingCount(h.grant)).toBe(1);
    h.allowed.delete("agent");
    h.connection.revalidate();
    // The cut drops the pending command before Chrome answers it.
    expect(h.connection.pendingCount(h.grant)).toBe(0);
    h.connection.receive({
      kind: "result",
      generation: h.connection.generation,
      id: command.id,
      result: {},
    });
    const result = await action;
    expect(result).toMatchObject({ code: "browser_control_ended" });
    if (!result.ok) expect(result.error).toMatch(/unknown/i);
    expect(h.connection.offered("second")).toBe(h.grant);
    // The old operation unwinds on the cut client; then the next agent acts.
    for (let i = 0; i < 200 && !h.settled(); i++) await Bun.sleep(1);
    expect(h.settled()).toBe(true);
    expect(
      await h.sessions.run("second", { action: "click", selector: "button" }),
    ).toMatchObject({ ok: true });
    expect(h.connect).toHaveBeenCalledTimes(2);
    expect(h.messages.filter((m) => m.method === "cdp")).toHaveLength(1);
    expect(h.messages.some((m) => m.method === "detach")).toBe(false);
  } finally {
    h.stop();
  }
});

for (const held of [false, true])
  test(`actor switch drains successful prior action cleanup before retiring its client (held=${held})`, async () => {
    const h = await timeoutSessionFixture(false, true);
    try {
      expect(
        await h.sessions.run("agent", {
          action: "fill",
          selector: "#fixture",
          text: "fixture",
        }),
      ).toMatchObject({ code: "action_timeout" });
      h.backgroundOnNextClick();
      const first = h.sessions.run("agent", {
        action: "click",
        selector: "button",
      });
      const second = h.sessions.run("second", { action: "text" });
      expect(await first).toMatchObject({ ok: true });
      expect(h.connection.pendingCount(h.grant)).toBe(1);
      expect(h.retired()).toBe(0);
      expect(h.connect).toHaveBeenCalledTimes(1);
      const cleanup = h.messages.findLast((m) => m.method === "cdp")!;
      expect((cleanup.params as { method: string }).method).toBe(
        "Runtime.releaseObject",
      );
      if (held) {
        expect(await second).toMatchObject({
          code: "action_timeout",
          error: NOT_SENT_ERROR,
        });
        expect(h.retired()).toBe(0);
        expect(h.connection.targets("second")).toHaveLength(1);
      }
      h.connection.receive({
        kind: "result",
        generation: h.connection.generation,
        id: cleanup.id,
        result: {},
      });
      expect(h.connection.pendingCount(h.grant)).toBe(0);
      expect(
        await (held ? h.sessions.run("second", { action: "text" }) : second),
      ).toMatchObject({ ok: true });
      expect(h.retired()).toBe(1);
      expect(h.connect).toHaveBeenCalledTimes(2);
      expect(h.messages.filter((m) => m.method === "cdp")).toHaveLength(1);
      expect(h.connection.offered("second")).toBe(h.grant);
    } finally {
      h.stop();
    }
  });

test("an actor switch whose retiring client leaves a command pending sends nothing", async () => {
  const h = await timeoutSessionFixture(false, true);
  try {
    expect(
      await h.sessions.run("agent", {
        action: "fill",
        selector: "#fixture",
        text: "fixture",
      }),
    ).toMatchObject({ code: "action_timeout" });
    expect(
      await h.sessions.run("agent", { action: "click", selector: "button" }),
    ).toMatchObject({ ok: true });
    expect(h.connection.pendingCount(h.grant)).toBe(0);
    h.sendOnNextClose();
    expect(await h.sessions.run("second", { action: "text" })).toMatchObject({
      code: "action_timeout",
      error: NOT_SENT_ERROR,
    });
    expect(h.retired()).toBe(1);
    expect(h.calls()).toBe(1);
    expect(h.connect).toHaveBeenCalledTimes(1);
  } finally {
    h.stop();
  }
});

test("an actor switch whose old client never finishes closing still runs the next caller", async () => {
  const h = await timeoutSessionFixture(false, true, 0, { hangClose: true });
  try {
    expect(
      await h.sessions.run("agent", { action: "click", selector: "button" }),
    ).toMatchObject({ ok: true });
    const outcome = await Promise.race([
      h.sessions.run("second", { action: "text" }),
      Bun.sleep(4000).then(() => ({ outcome: "no answer in 4 s" })),
    ]);
    expect(outcome).toMatchObject({ ok: true, text: "fixture" });
    expect(h.retired()).toBe(1);
    expect(h.connect).toHaveBeenCalledTimes(2);
    expect(h.connection.offered("second")).toBe(h.grant);
  } finally {
    h.stop();
  }
}, 10_000);

for (const expiry of [false, true])
  test(`All release interrupts both active and queued callers (expiry=${expiry})`, async () => {
    let now = 1_800_000_000_000;
    const clock = spyOn(Date, "now").mockImplementation(() => now);
    const h = await timeoutSessionFixture(true, true, expiry ? 15 : 0);
    try {
      const first = h.sessions.run("agent", {
        action: "fill",
        selector: "#fixture",
        text: "fixture",
      });
      const second = h.sessions.run("second", { action: "text" });
      await Bun.sleep(0);
      expect(h.connection.pendingCount(h.grant)).toBe(1);
      if (expiry) {
        now += 15 * 60_000;
        expect(h.connection.offered("second")).toBeUndefined();
      } else h.connection.revoke("second");
      const result = await first;
      expect(result).toMatchObject({ code: "browser_control_ended" });
      if (!result.ok) expect(result.error).toMatch(/unknown/i);
      expect(await second).toMatchObject({ code: "browser_control_ended" });
      expect(h.connection.targets("agent")).toEqual([]);
      expect(h.connection.targets("second")).toEqual([]);
      expect(
        await h.sessions.run("agent", { action: "snapshot" }),
      ).toMatchObject({ code: "browser_control_ended" });
      expect(
        await h.sessions.run("second", { action: "snapshot" }),
      ).toMatchObject({ code: "browser_control_ended" });
      expect(h.pageClosed()).toBe(false);
      expect(h.messages.filter((m) => m.method === "detach")).toHaveLength(1);
      await Bun.sleep(30);
      expect(h.messages.filter((m) => m.method === "cdp")).toHaveLength(1);
    } finally {
      h.stop();
      clock.mockRestore();
    }
  });

test("a queued action stays bound to its browser and grant when another browser's offer takes precedence", async () => {
  const h = await timeoutSessionFixture(true, true);
  const { code } = h.store.pair("member", "Desk");
  const { credential } = h.store.redeem(code, origin, () => true);
  const deskWire: Record<string, unknown>[] = [];
  const desk = h.service.bridge.connect(credential, {
    send: (m) => deskWire.push(m),
    close() {},
  });
  try {
    expect(await h.sessions.run("agent", { action: "tabs" })).toMatchObject({
      ok: true,
      tabs: [{ browser: "Browser 1", scope: { kind: "all" } }],
    });
    const first = h.sessions.run("agent", {
      action: "fill",
      selector: "#fixture",
      text: "fixture",
    });
    const queued = h.sessions.run("agent", { action: "text" });
    await Bun.sleep(0);
    expect(h.connection.pendingCount(h.grant)).toBe(1);
    desk.receive({
      kind: "offer",
      generation: desk.generation,
      assignment: crypto.randomUUID(),
      scope: { kind: "agent", agentId: "agent" },
      durationMinutes: 0,
    });
    desk.receive({
      kind: "result",
      generation: desk.generation,
      id: deskWire.at(-1)!.id,
      result: {
        targetInfo: {
          targetId: "desk-owned",
          type: "page",
          url: "https://example.com/desk",
        },
      },
    });
    await Promise.resolve();
    const sent = deskWire.length;
    // As with one browser, a newly preferred offer ends unqualified work on
    // the old grant; neither action moves to the other browser.
    expect(await first).toMatchObject({ code: "browser_control_ended" });
    expect(await queued).toMatchObject({ code: "browser_control_ended" });
    expect(h.calls()).toBe(0);
    expect(deskWire.slice(sent).filter((m) => m.kind === "command")).toEqual(
      [],
    );
    expect(await h.sessions.run("agent", { action: "tabs" })).toMatchObject({
      ok: true,
      tabs: [
        { browser: "Browser 1", scope: { kind: "all" } },
        { browser: "Desk", scope: { kind: "agent", agentId: "agent" } },
      ],
    });
  } finally {
    desk.close();
    h.stop();
  }
});

// The grant half of the binding: one connection, so only the grant tells the
// old All offer from the agent's own offer that now takes precedence.
test("a queued action stays bound to its grant when an individual offer on the same browser takes precedence", async () => {
  const h = await timeoutSessionFixture(true, true);
  try {
    const first = h.sessions.run("agent", {
      action: "fill",
      selector: "#fixture",
      text: "fixture",
    });
    const queued = h.sessions.run("agent", { action: "text" });
    await Bun.sleep(0);
    expect(h.connection.pendingCount(h.grant)).toBe(1);
    const own = crypto.randomUUID();
    h.connection.receive({
      kind: "offer",
      generation: h.connection.generation,
      assignment: own,
      scope: { kind: "agent", agentId: "agent" },
      durationMinutes: 0,
    });
    h.connection.receive({
      kind: "result",
      generation: h.connection.generation,
      id: h.messages.at(-1)!.id,
      result: {
        targetInfo: {
          targetId: "own-tab",
          type: "page",
          url: "https://example.com/own",
        },
      },
    });
    await Promise.resolve();
    // The condition this test needs: the same connection now prefers the
    // individual grant, and the All grant is still offered to the agent.
    expect(h.service.bridge.resolve("member", "agent")).toMatchObject({
      connection: h.connection,
      grant: own,
    });
    expect(h.connection.targets("agent")).toHaveLength(2);
    expect(await first).toMatchObject({ code: "browser_control_ended" });
    expect(await queued).toMatchObject({ code: "browser_control_ended" });
    expect(h.calls()).toBe(0);
    expect(h.messages.filter((m) => m.method === "cdp")).toHaveLength(1);
  } finally {
    h.stop();
  }
});

test("an action that outwaits debugger recovery is not sent", async () => {
  const h = await timeoutSessionFixture();
  try {
    expect(
      await h.sessions.run("agent", {
        action: "fill",
        selector: "input",
        text: "fixture",
      }),
    ).toMatchObject({ code: "action_timeout" });
    h.connection.receive({
      kind: "event",
      generation: h.connection.generation,
      assignment: h.grant,
      method: "recovering",
      params: {},
    });
    expect(await h.sessions.run("agent", { action: "text" })).toMatchObject({
      code: "action_timeout",
      error: NOT_SENT_ERROR,
    });
    expect(h.calls()).toBe(0);
    expect(h.connection.offered("agent")).toBe(h.grant);
  } finally {
    h.stop();
  }
});

for (const outcome of ["recovered", "detached"] as const) {
  test(`an action during debugger recovery waits and follows ${outcome}`, async () => {
    const h = await timeoutSessionFixture();
    try {
      // Complete the existing fixture's selector timeout before detaching.
      expect(
        await h.sessions.run("agent", {
          action: "fill",
          selector: "input",
          text: "fixture",
        }),
      ).toMatchObject({ code: "action_timeout" });
      const event = (method: string) =>
        h.connection.receive({
          kind: "event",
          generation: h.connection.generation,
          assignment: h.grant,
          method,
          params: {},
        });
      event("recovering");
      let finished = false;
      const started = performance.now();
      const waiting = h.sessions
        .run("agent", { action: "text" })
        .then((result) => {
          finished = true;
          return result;
        });
      await Bun.sleep(5);
      expect(finished).toBe(false);
      expect(h.calls()).toBe(0);
      event(outcome);
      expect(await waiting).toMatchObject(
        outcome === "recovered"
          ? { ok: true, text: "fixture" }
          : { ok: false, code: "browser_control_ended" },
      );
      expect(performance.now() - started).toBeLessThan(3000);
      expect(h.connect).toHaveBeenCalledTimes(outcome === "recovered" ? 2 : 1);
    } finally {
      h.stop();
    }
  });
}
