// The extension's worker: offers, popups and debugger attachments of a tab,
// and the commands it lets through.

import { beforeAll, test, expect } from "bun:test";
import { fields, type Fields } from "../shared/browser-extension-protocol";
import {
  OFFERED,
  buildWorker,
  harness,
  recoveryEvents,
  result,
  settle,
} from "./background-fixture.ts";

beforeAll(buildWorker);

test("built worker does not dispatch stale-generation or disconnected commands", async () => {
  const h = await harness();
  await h.offer();
  const evaluate = { method: "Runtime.evaluate", params: {} };
  h.command(2, "cdp", evaluate);
  await settle();
  // The enabling condition: a current-generation command reaches the page.
  expect(h.calls.filter((call) => call === "Runtime.evaluate")).toHaveLength(1);
  h.command(3, "cdp", evaluate, "old-generation");
  await settle();
  expect(h.calls.filter((call) => call === "Runtime.evaluate")).toHaveLength(1);
  expect(h.socket.sent.some((m) => m.kind === "result" && m.id === 3)).toBe(
    false,
  );
  h.socket.close();
  h.command(4, "cdp", evaluate);
  await settle();
  expect(h.calls.filter((call) => call === "Runtime.evaluate")).toHaveLength(1);
  expect(h.calls).toContain("detach");
});

// Chrome starts a dedicated worker paused when auto-attach waits for the
// debugger, also when the filter excludes workers, and then sends no attach
// for it (task 53425c48). So the filter takes workers, and the extension
// resumes each one and detaches from it; the office never sees it.
const AUTO_ATTACH = {
  autoAttach: true,
  waitForDebuggerOnStart: true,
  flatten: true,
  filter: [
    { type: "iframe", exclude: false },
    { type: "worker", exclude: false },
    { exclude: true },
  ],
};

test("a client's setAutoAttach reaches Chrome with the extension's filter, which takes workers", async () => {
  const h = await harness();
  await h.offer();
  const sends = [
    { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
    {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: false,
      filter: [{ exclude: false }],
    },
  ];
  sends.forEach((params, i) =>
    h.command(2 + i, "cdp", { method: "Target.setAutoAttach", params }),
  );
  await settle();
  expect(
    h.commands
      .filter((c) => c.method === "Target.setAutoAttach")
      .map((c) => c.params),
  ).toEqual([AUTO_ATTACH, AUTO_ATTACH]);
  h.socket.close();
});

test("a worker attach is resumed, then detached from its parent session, on the tab, a frame and a popup; the office gets nothing and the connection stays", async () => {
  const h = await harness();
  await h.offer();
  h.navigation(7, 8);
  await settle();
  h.cdpEvent(7, "Target.attachedToTarget", {
    sessionId: "frame-1",
    targetInfo: { type: "iframe", targetId: "frame-target" },
    waitingForDebugger: true,
  });
  await settle();
  const forwarded = () =>
    h.socket.sent.filter(
      (m) => m.kind === "event" && m.method === "Target.attachedToTarget",
    ).length;
  // The enabling condition: an iframe attach still reaches the office.
  expect(forwarded()).toBe(1);
  const workers: Array<[tabId: number, parent?: string]> = [
    [7, undefined],
    [7, "frame-1"],
    [8, undefined],
  ];
  for (const [i, [tabId, parent]] of workers.entries()) {
    const finish = h.holdResume();
    const worker = `worker-${i}`;
    h.cdpEvent(
      tabId,
      "Target.attachedToTarget",
      {
        sessionId: worker,
        targetInfo: { type: "worker", targetId: `worker-target-${i}` },
        waitingForDebugger: true,
      },
      parent,
    );
    for (let n = 0; n < 3; n++) await settle();
    const mine = () =>
      h.commands
        .filter(
          (c) =>
            c.method === "Runtime.runIfWaitingForDebugger" ||
            (c.method === "Target.detachFromTarget" &&
              fields(c.params).sessionId === worker),
        )
        .map((c) => ({
          tabId: c.tabId,
          sessionId: c.sessionId,
          method: c.method,
          params: c.params,
        }));
    const run = {
      tabId,
      sessionId: worker,
      method: "Runtime.runIfWaitingForDebugger",
      params: undefined,
    };
    // The detach waits for the resume's answer.
    expect(mine()).toEqual([run]);
    finish();
    for (let n = 0; n < 3; n++) await settle();
    expect(mine()).toEqual([
      run,
      {
        tabId,
        sessionId: parent,
        method: "Target.detachFromTarget",
        params: { sessionId: worker },
      },
    ]);
    h.commands.length = 0;
    // Chrome reports the detach of the worker; the office gets nothing.
    h.cdpEvent(
      tabId,
      "Target.detachedFromTarget",
      { sessionId: worker, targetId: `worker-target-${i}` },
      parent,
    );
    await settle();
  }
  expect(forwarded()).toBe(1);
  expect(
    h.socket.sent.filter(
      (m) =>
        m.kind === "event" &&
        JSON.stringify(m.params).includes("worker-target"),
    ),
  ).toEqual([]);
  // The connection stays, and the frame session still takes commands.
  expect(h.socket.readyState).toBe(1);
  h.command(9, "cdp", {
    method: "Runtime.evaluate",
    sessionId: "frame-1",
    params: {},
  });
  await settle();
  expect(result(h.socket, 9)?.error).toBeUndefined();
  expect(result(h.socket, 9)).toBeDefined();
  h.socket.close();
});

test("a worker whose resume fails is still detached, and the connection stays", async () => {
  const h = await harness();
  await h.offer();
  const finish = h.holdResume(true);
  h.cdpEvent(7, "Target.attachedToTarget", {
    sessionId: "worker-gone",
    targetInfo: { type: "worker", targetId: "worker-target" },
    waitingForDebugger: true,
  });
  await settle();
  expect(
    h.commands.filter((c) => c.method === "Runtime.runIfWaitingForDebugger"),
  ).toHaveLength(1);
  finish();
  for (let n = 0; n < 3; n++) await settle();
  expect(
    h.commands
      .filter((c) => c.method === "Target.detachFromTarget")
      .map((c) => ({
        tabId: c.tabId,
        sessionId: c.sessionId,
        params: c.params,
      })),
  ).toEqual([
    { tabId: 7, sessionId: undefined, params: { sessionId: "worker-gone" } },
  ]);
  expect(h.socket.readyState).toBe(1);
  h.socket.close();
});

for (const type of ["page", "service_worker", "shared_worker"])
  test(`an attach of a ${type} still ends the connection, with no resume`, async () => {
    const h = await harness();
    await h.offer();
    expect(h.socket.readyState).toBe(1);
    h.cdpEvent(7, "Target.attachedToTarget", {
      sessionId: "other-1",
      targetInfo: { type, targetId: "other-target" },
      waitingForDebugger: true,
    });
    for (let n = 0; n < 3; n++) await settle();
    expect(h.socket.readyState).toBe(3);
    expect(
      h.commands.filter(
        (c) =>
          c.method === "Runtime.runIfWaitingForDebugger" ||
          c.method === "Target.detachFromTarget",
      ),
    ).toEqual([]);
  });

test("Off while the tab lookup is pending prevents debugger attachment", async () => {
  const h = await harness();
  const offer = await h.startOffer();
  const finish = h.delayCreate();
  h.command(1, "attach");
  await settle();
  h.command(2, "detach");
  finish();
  await settle();
  expect(h.calls).not.toContain("attach");
  await offer.result;
  h.socket.close();
});

// The command filter's full table is pinned at the server bridge
// (server/browser-extension-bridge.test.ts); here the worker must apply it.
test("built worker permits owned frame hit testing but refuses foreign sessions and profile commands", async () => {
  const h = await harness();
  await h.offer();
  h.command(2, "cdp", {
    method: "DOM.getFrameOwner",
    params: { frameId: "child" },
  });
  await settle();
  const count = h.calls.length;
  expect(h.calls.at(-1)).toBe("DOM.getFrameOwner");
  h.command(3, "cdp", {
    method: "DOM.getFrameOwner",
    sessionId: "foreign",
    params: { frameId: "child" },
  });
  h.command(4, "cdp", { method: "Storage.getCookies", params: {} });
  h.command(5, "cdp", {
    method: "DOM.getFrameOwner",
    params: { frameId: "child", targetId: "foreign" },
  });
  await settle();
  expect(h.calls).toHaveLength(count);
  for (const id of [3, 4, 5])
    expect(
      h.socket.sent.find((m) => m.kind === "result" && m.id === id)?.error,
    ).toBeTruthy();
  h.socket.close();
});

// The office's kick for a stuck capture (task f6dc01e6). The bridge refuses
// these commands from a client
// (server/browser-extension-bridge-screenshots.test.ts), so only the office
// sends them.
test("built worker sends the office's screencast kick at a fixed tiny size, on the tab and its popups only", async () => {
  const h = await harness();
  await h.offer();
  h.navigation(7, 8);
  await settle();
  const popup = fields(
    h.socket.sent.find((message) => message.method === "popup")!.params,
  ).sessionId as string;
  h.cdpEvent(7, "Target.attachedToTarget", {
    sessionId: "frame-1",
    targetInfo: { type: "iframe", targetId: "frame-target" },
    waitingForDebugger: false,
  });
  await settle();
  const greedy = {
    format: "png",
    quality: 100,
    maxWidth: 4000,
    maxHeight: 4000,
    everyNthFrame: 1,
  };
  h.command(2, "cdp", { method: "Page.startScreencast", params: greedy });
  h.command(3, "cdp", { method: "Page.stopScreencast", params: {} });
  h.command(4, "cdp", {
    method: "Page.startScreencast",
    sessionId: popup,
    params: greedy,
  });
  h.command(5, "cdp", {
    method: "Page.stopScreencast",
    sessionId: popup,
    params: {},
  });
  h.command(6, "cdp", {
    method: "Page.startScreencast",
    sessionId: "frame-1",
    params: greedy,
  });
  h.command(7, "cdp", {
    method: "Page.stopScreencast",
    sessionId: "frame-1",
    params: {},
  });
  // Without an ack Chrome sends one frame at most.
  h.command(8, "cdp", {
    method: "Page.screencastFrameAck",
    params: { sessionId: 1 },
  });
  // The enabling condition: the frame session takes other commands.
  h.command(9, "cdp", {
    method: "Runtime.evaluate",
    sessionId: "frame-1",
    params: {},
  });
  await settle();
  expect(typeof popup).toBe("string");
  expect(
    h.commands.some(
      (c) => c.method === "Runtime.evaluate" && c.sessionId === "frame-1",
    ),
  ).toBe(true);
  const tiny = { format: "jpeg", quality: 1, maxWidth: 16, maxHeight: 16 };
  const screencast = h.commands.filter((c) => c.method.includes("creencast"));
  expect(screencast).toHaveLength(4);
  expect(screencast).toEqual(
    expect.arrayContaining([
      { tabId: 7, method: "Page.startScreencast", params: tiny },
      { tabId: 7, method: "Page.stopScreencast", params: {} },
      { tabId: 8, method: "Page.startScreencast", params: tiny },
      { tabId: 8, method: "Page.stopScreencast", params: {} },
    ]),
  );
  for (const c of screencast) expect(c.sessionId).toBeUndefined();
  const result = (id: number) =>
    h.socket.sent.find((m) => m.kind === "result" && m.id === id);
  for (const id of [2, 3, 4, 5]) {
    expect(result(id)).toBeDefined();
    expect(result(id)?.error).toBeUndefined();
  }
  for (const id of [6, 7, 8]) expect(result(id)?.error).toBeTruthy();
  h.socket.close();
});

test("transient loss schedules reconnect but refusal stays terminal", async () => {
  const h = await harness();
  h.socket.close();
  expect(h.timers.size).toBe(1);
  const reconnect = [...h.timers.values()][0];
  reconnect();
  await settle();
  expect(h.sockets).toHaveLength(2);
  const fresh = h.sockets[1];
  fresh.onopen?.();
  fresh.receive({ kind: "ready", version: 4, generation: "fresh" });
  fresh.receive({ kind: "refused" });
  expect(fresh.readyState).toBe(3);
  expect(h.timers.size).toBe(0);
});

test("navigation ownership uses only an assigned source and admits one leaf chain", async () => {
  const h = await harness();
  await h.offer();
  const attached = h.calls.filter((call) => call === "attach").length;
  expect(h.focused).toEqual([{ tabId: 7, params: { enabled: true } }]);
  expect(h.intercepted).toEqual([{ tabId: 7, params: { enabled: true } }]);
  expect(h.calls).toEqual([
    "attach",
    "Page.enable",
    "Page.setInterceptFileChooserDialog",
    "Emulation.setFocusEmulationEnabled",
    "Target.getTargetInfo",
  ]);
  h.navigation(900, 901);
  await settle();
  expect(h.calls.filter((call) => call === "attach")).toHaveLength(attached);
  h.navigation(7, 8);
  await settle();
  expect(
    h.socket.sent.filter((message) => message.method === "popup"),
  ).toHaveLength(1);
  expect(h.focused).toEqual([
    { tabId: 7, params: { enabled: true } },
    { tabId: 8, params: { enabled: true } },
  ]);
  expect(h.intercepted).toEqual([
    { tabId: 7, params: { enabled: true } },
    { tabId: 8, params: { enabled: true } },
  ]);
  expect(h.calls.slice(-5)).toEqual([
    "attach",
    "Page.enable",
    "Page.setInterceptFileChooserDialog",
    "Emulation.setFocusEmulationEnabled",
    "Target.getTargetInfo",
  ]);
  const event = h.socket.sent.find((message) => message.method === "popup")!;
  expect(fields(fields(event.params).targetInfo).openerId).toBe("owned");
  h.navigation(7, 9);
  await settle();
  expect(h.calls.filter((call) => call === "attach")).toHaveLength(
    attached + 1,
  );
  h.navigation(8, 10);
  await settle();
  expect(
    h.socket.sent.filter((message) => message.method === "popup"),
  ).toHaveLength(2);
  expect(fields(fields(h.socket.sent.at(-1)!.params).targetInfo).openerId).toBe(
    "target-8",
  );
  h.socket.receive({ kind: "refused" });
});

for (const stage of ["attach", "target", "focus"] as const) {
  test(`popup ownership lost during ${stage} never publishes the popup`, async () => {
    const h = await harness();
    await h.offer();
    const finish = h.delayPopup(stage);
    h.navigation(7, 8);
    await settle();
    expect(h.calls.filter((call) => call === "attach")).toHaveLength(2);
    h.command(2, "detach");
    finish();
    await settle();
    expect(h.socket.sent.some((message) => message.method === "popup")).toBe(
      false,
    );
    expect(h.calls).toContain("detach");
    h.socket.receive({ kind: "refused" });
  });
}

test("popup is exact-extension-only, does not disclose credentials, and stops a grant only in its generation", async () => {
  const h = await harness();
  expect(
    h.foreign({ id: "fixture-id", url: "https://example.com/" }),
  ).toBeUndefined();
  expect(
    h.foreign({
      id: "foreign",
      url: "chrome-extension://fixture-id/connection.html",
    }),
  ).toBeUndefined();
  await h.offer();
  const state = await h.ui({ action: "state" });
  expect(state.member).toEqual({ id: "m", name: "Member" });
  expect(state).not.toHaveProperty("credential");
  expect(state).not.toHaveProperty("code");
  expect(state.assignments).toHaveLength(1);
  expect(h.badges).toContainEqual({ tabId: 7, text: "ON" });
  expect(
    h.badges
      .filter((badge) => badge.tabId === undefined)
      .every((badge) => badge.text === ""),
  ).toBe(true);
  expect(
    await h.ui({
      action: "stop",
      generation: "old",
      assignment: h.assignment(),
    }),
  ).toHaveProperty("error");
  expect((await h.ui({ action: "state" })).assignments).toHaveLength(1);
  await h.ui({
    action: "stop",
    generation: "generation-1",
    assignment: h.assignment(),
  });
  expect((await h.ui({ action: "state" })).assignments).toHaveLength(0);
  expect(h.calls).toContain("detach");
  expect(h.socket.sent).toContainEqual({
    kind: "event",
    generation: "generation-1",
    assignment: h.assignment(),
    method: "detached",
    params: { cause: "off" },
  });
  h.socket.close();
});

test("deliberate disconnect survives retries; terminal refusal cannot reconnect", async () => {
  const h = await harness();
  await h.ui({ action: "disconnect" });
  await settle();
  expect(h.config()?.disabled).toBe(true);
  const before = h.sockets.length;
  await h.reconnect();
  expect(h.sockets).toHaveLength(before);
  await h.ui({ action: "reconnect" });
  await settle();
  expect(h.sockets).toHaveLength(before + 1);
  h.sockets.at(-1)!.receive({ kind: "refused" });
  await settle();
  expect(h.config()?.blocked).toBe(true);
  expect(await h.ui({ action: "reconnect" })).toHaveProperty("error");
  expect(h.sockets).toHaveLength(before + 1);
});

test("unpair claims success only after generation-bound acknowledgement", async () => {
  const h = await harness();
  const pending = h.ui({ action: "unpair", generation: "generation-1" });
  await settle();
  expect(h.socket.sent.at(-1)).toEqual({
    kind: "unpair",
    generation: "generation-1",
  });
  h.socket.receive({ kind: "unpaired", generation: "old" });
  await settle();
  expect(h.socket.readyState).toBe(1);
  expect(h.config()?.credential).toBe("fixture");
  h.socket.receive({ kind: "unpaired", generation: "generation-1" });
  expect((await pending).state).toBe("unpaired");
  expect(h.config()).toBeNull();
  const lost = await harness();
  const unknown = lost.ui({ action: "unpair", generation: "generation-1" });
  await settle();
  lost.socket.close();
  expect((await unknown).state).toBe("unknown");
  expect(await lost.ui({ action: "reconnect" })).toHaveProperty("error");
});

for (const popup of [false, true]) {
  test(`failed ${popup ? "popup" : "root"} focus setup detaches without publishing a target`, async () => {
    // A root offer stays unacknowledged, so only the failed setup can detach.
    const h = await harness(popup);
    if (popup) {
      await h.offer();
    }
    h.failFocus();
    if (popup) h.navigation(7, 8);
    else void h.offer();
    await settle();
    expect(h.focused.at(-1)?.tabId).toBe(popup ? 8 : 7);
    expect(h.calls).toContain("detach");
    expect(h.socket.sent.some((m) => m.method === "popup")).toBe(false);
    if (!popup)
      expect(
        h.socket.sent.find((m) => m.kind === "result" && m.id === 1)?.error,
      ).toBeTruthy();
    h.socket.close();
  });
}

for (const stage of ["chooser", "focus"] as const) {
  test(`root ownership lost during ${stage} setup cannot publish its target`, async () => {
    const h = await harness();
    const finish =
      stage === "chooser" ? h.delayChooser() : h.delayPopup("focus");
    const offering = h.offer();
    await settle();
    await settle();
    expect((stage === "chooser" ? h.intercepted : h.focused).length).toBe(1);
    h.command(2, "detach");
    finish();
    await settle();
    expect(
      h.socket.sent.find((m) => m.kind === "result" && m.id === 1)?.error,
    ).toBeTruthy();
    await offering;
    // No setup step after the held one runs: cleanup only turns focus off.
    expect(
      h.focused.filter((value) => fields(value.params).enabled === true),
    ).toHaveLength(stage === "focus" ? 1 : 0);
    expect(h.calls).not.toContain("Target.getTargetInfo");
    expect(h.calls).toContain("detach");
    h.socket.close();
  });
}

test("detach restores focus on only the root and its owned popup", async () => {
  const h = await harness();
  await h.offer();
  h.navigation(7, 8);
  await settle();
  h.navigation(900, 901);
  h.command(2, "detach");
  await settle();
  expect(h.focused).toEqual([
    { tabId: 7, params: { enabled: true } },
    { tabId: 8, params: { enabled: true } },
    { tabId: 8, params: { enabled: false } },
    { tabId: 7, params: { enabled: false } },
  ]);
  expect(h.calls.filter((c) => c === "detach")).toHaveLength(2);
  expect(h.calls.slice(-4)).toEqual([
    "Emulation.setFocusEmulationEnabled",
    "detach",
    "Emulation.setFocusEmulationEnabled",
    "detach",
  ]);
  h.socket.close();
});

for (const conflict of ["tab", "popup"] as const) {
  test(`explicit offer rejects an owned ${conflict} without a transfer`, async () => {
    const h = await harness();
    await h.offer();
    if (conflict === "popup") {
      h.navigation(7, 8);
      await settle();
      h.selected(8);
    }
    const before = h.socket.sent.filter((m) => m.kind === "offer").length;
    // Not awaited: an accepted offer would wait for an acknowledgement.
    const result = h.ui({
      action: "offer",
      generation: "generation-1",
    });
    await settle();
    expect(h.socket.sent.filter((m) => m.kind === "offer")).toHaveLength(
      before,
    );
    expect(await result).toHaveProperty("error");
    expect((await h.ui({ action: "state" })).assignments).toHaveLength(1);
    h.socket.close();
  });
}

test("a pending offer reserves its tab; Off prevents late acceptance and CDP", async () => {
  const h = await harness();
  const pending = await h.startOffer();
  expect(
    await h.ui({
      action: "offer",
      generation: "generation-1",
      tabId: 7,
    }),
  ).toHaveProperty("error");
  await h.ui({
    action: "stop",
    generation: "generation-1",
    assignment: pending.assignment,
  });
  h.socket.receive({
    kind: "offered",
    scope: OFFERED,
    generation: "generation-1",
    assignment: pending.assignment,
  });
  h.command(1, "attach");
  h.command(2, "cdp", { method: "Runtime.evaluate", params: {} });
  await pending.result;
  await settle();
  expect(h.calls).not.toContain("attach");
  expect(h.calls).not.toContain("Runtime.evaluate");
  expect((await h.ui({ action: "state" })).assignments).toHaveLength(0);
  h.socket.close();
});

for (const url of [
  "chrome://settings",
  "chrome-extension://fixture-id/connection.html",
  "file:///tmp/test",
]) {
  test(`offer rejects ineligible current tab ${new URL(url).protocol}`, async () => {
    const h = await harness();
    h.selected(7, url);
    const pending = h.ui({
      action: "offer",
      generation: "generation-1",
      tabId: 7,
    });
    await settle();
    const sentOffer = h.socket.sent.some((m) => m.kind === "offer");
    const messages = JSON.stringify(h.socket.sent);
    h.socket.close();
    const result = await pending;
    expect(sentOffer).toBe(false);
    expect(result).toHaveProperty("error");
    expect(messages).not.toContain(url);
  });
}

test("changed current tab and unoffered attach cannot expose a page", async () => {
  const h = await harness();
  h.selected(8);
  expect(
    await h.ui({
      action: "offer",
      generation: "generation-1",
      tabId: 7,
    }),
  ).toHaveProperty("error");
  h.command(1, "attach");
  await settle();
  expect(h.calls).toHaveLength(0);
  expect(h.socket.sent.some((m) => m.kind === "offer")).toBe(false);
  h.socket.close();
});

test("a failed popup cleanup retains its tab reservation until detach finishes", async () => {
  const h = await harness();
  await h.offer();
  const finishTarget = h.delayPopup("target");
  h.navigation(7, 8);
  await settle();
  const oldDetach = h.delayDetach(8);
  const stopping = h.ui({
    action: "stop",
    generation: "generation-1",
    assignment: h.assignment(),
  });
  finishTarget();
  await settle();
  expect(oldDetach.reached()).toBe(true);
  h.selected(8);
  const conflicting = h.ui({
    action: "offer",
    generation: "generation-1",
  });
  await settle();
  expect(
    h.socket.sent.filter((message) => message.kind === "offer"),
  ).toHaveLength(1);
  expect(await conflicting).toHaveProperty("error");
  oldDetach.finish();
  await stopping;
  expect(h.calls.filter((call) => call === "detach")).toHaveLength(2);
  const next = h.ui({
    action: "offer",
    generation: "generation-1",
  });
  await settle();
  const offers = h.socket.sent.filter((message) => message.kind === "offer");
  expect(offers).toHaveLength(2);
  expect(offers[1].scope).toEqual(OFFERED);
  h.socket.close();
  await next;
});

for (const mismatch of [false, true]) {
  test(`authoritative metadata revokes an ON grant with ${mismatch ? "another scope" : "no assignment"}`, async () => {
    const h = await harness();
    await h.offer();
    h.navigation(7, 8);
    await settle();
    const metadata = {
      kind: "metadata",
      generation: "generation-1",
      member: { id: "m", name: "Member" },
      agents: [
        { id: "a", name: "Agent" },
        { id: "b", name: "Other" },
      ],
      assignments: mismatch
        ? [
            {
              id: h.assignment(),
              scope: { kind: "office" },
              durationMinutes: 0,
              expiresAt: null,
            },
          ]
        : [],
    };
    h.socket.receive({ ...metadata, generation: "old" });
    expect((await h.ui({ action: "state" })).assignments).toMatchObject([
      { phase: "on" },
    ]);
    expect(h.calls.filter((call) => call === "detach")).toHaveLength(0);
    const cleanup = h.delayDetach(7);
    h.socket.receive(metadata);
    const state = await h.ui({ action: "state" });
    const calls = h.calls.length;
    h.command(9, "cdp", { method: "Runtime.evaluate", params: {} });
    await settle();
    const revoking = state.assignments;
    const blocked = h.socket.sent.find(
      (message) => message.kind === "result" && message.id === 9,
    );
    const badge = (tabId: number) =>
      h.badges.findLast((value) => value.tabId === tabId)?.text;
    const rootBadge = badge(7),
      popupBadge = badge(8);
    const reached = cleanup.reached();
    const detached = h.socket.sent.filter(
      (message) => message.method === "detached",
    );
    h.socket.receive(metadata);
    h.command(10, "detach");
    cleanup.finish();
    await settle();
    expect(revoking).toMatchObject([{ phase: "revoking" }]);
    expect(blocked?.error).toBeTruthy();
    expect(h.calls.slice(calls)).not.toContain("Runtime.evaluate");
    expect(rootBadge).not.toBe("ON");
    expect(popupBadge).not.toBe("ON");
    expect(reached).toBe(true);
    expect(detached).toMatchObject([
      { generation: "generation-1", assignment: h.assignment() },
    ]);
    expect(detached).toHaveLength(1);
    expect((await h.ui({ action: "state" })).assignments).toHaveLength(0);
    expect(h.calls.filter((call) => call === "detach")).toHaveLength(2);
    expect(
      h.focused
        .filter((value) => fields(value.params).enabled === false)
        .map((value) => value.tabId),
    ).toEqual([8, 7]);
    h.socket.close();
  });
}

test("metadata before offer acknowledgement preserves the pending attachment", async () => {
  const h = await harness();
  const pending = await h.startOffer();
  const finish = h.delayPopup("focus");
  h.command(1, "attach");
  await settle();
  h.socket.receive({
    kind: "metadata",
    generation: "generation-1",
    member: { id: "m", name: "Member" },
    agents: [{ id: "a", name: "Agent" }],
    assignments: [],
  });
  const state = await h.ui({ action: "state" });
  const detached = h.socket.sent.some(
    (message) => message.method === "detached",
  );
  finish();
  const result = await pending.result;
  expect(state.assignments).toMatchObject([{ phase: "offering" }]);
  expect(detached).toBe(false);
  expect(result.assignments).toMatchObject([{ phase: "on" }]);
  h.socket.receive({
    kind: "metadata",
    generation: "generation-1",
    member: { id: "m", name: "Member" },
    agents: [{ id: "a", name: "Agent" }],
    assignments: [
      {
        id: h.assignment(),
        scope: OFFERED,
        durationMinutes: 0,
        expiresAt: null,
      },
    ],
  });
  await settle();
  expect((await h.ui({ action: "state" })).assignments).toMatchObject([
    { phase: "on" },
  ]);
  expect(h.calls.filter((call) => call === "detach")).toHaveLength(0);
  h.socket.close();
});

// The pair table is pinned on validGrantExpiry in
// shared/browser-extension-protocol.test.ts; here both paths must apply it.
test("an invalid expiry pair fails closed in the acknowledgement and in metadata", async () => {
  const pendingHarness = await harness(false);
  const pending = await pendingHarness.startOffer();
  pendingHarness.command(1, "attach");
  await settle();
  pendingHarness.socket.receive({
    kind: "offered",
    scope: OFFERED,
    generation: "generation-1",
    assignment: pending.assignment,
    durationMinutes: 0,
    expiresAt: Date.now() + 60_000,
  });
  expect((await pending.result).error).toBeDefined();
  expect(pendingHarness.socket.readyState).toBe(3);
  const active = await harness();
  await active.offer();
  active.socket.receive({
    kind: "metadata",
    generation: "generation-1",
    member: { id: "m", name: "Member" },
    agents: [{ id: "a", name: "Agent" }],
    assignments: [
      {
        id: active.assignment(),
        scope: OFFERED,
        durationMinutes: 15,
        expiresAt: null,
      },
    ],
  });
  await settle();
  expect(active.socket.readyState).toBe(3);
  expect((await active.ui({ action: "state" })).assignments).toHaveLength(0);
});

test("offers reserve exact tabs, permit multiple roots, and metadata with another scope ends one", async () => {
  const h = await harness();
  try {
    expect(await h.offer()).not.toHaveProperty("error");
    const first = h.assignment();
    expect(h.badges.some((b) => b.tabId === 7 && b.text === "ON")).toBe(true);
    expect(
      await h.ui({
        action: "offer",
        generation: "generation-1",
      }),
    ).toHaveProperty("error");
    h.selected(8);
    expect(await h.offer()).not.toHaveProperty("error");
    const second = h.assignment();
    expect(second).not.toBe(first);
    expect(h.socket.sent.filter((m) => m.kind === "offer")).toHaveLength(2);
    const state = await h.ui({ action: "state" });
    expect(state.assignments).toHaveLength(2);
    expect(
      (state.assignments as Fields[]).every(
        (a) => fields(a.scope).kind === "all",
      ),
    ).toBe(true);
    h.socket.receive({
      kind: "metadata",
      generation: "generation-1",
      member: { id: "m", name: "Member" },
      agents: [],
      assignments: [first, second].map((id) => ({
        id,
        scope: { kind: "all" },
        durationMinutes: 0,
        expiresAt: null,
      })),
    });
    await settle();
    expect((await h.ui({ action: "state" })).assignments).toHaveLength(2);
    await h.ui({
      action: "stop",
      generation: "generation-1",
      assignment: first,
    });
    expect((await h.ui({ action: "state" })).assignments).toHaveLength(1);
    h.socket.receive({
      kind: "metadata",
      generation: "generation-1",
      member: { id: "m", name: "Member" },
      agents: [{ id: "b", name: "Other" }],
      assignments: [
        {
          id: second,
          scope: { kind: "office" },
          durationMinutes: 0,
          expiresAt: null,
        },
      ],
    });
    await settle();
    expect((await h.ui({ action: "state" })).assignments).toHaveLength(0);
  } finally {
    h.socket.close();
  }
});

test("navigation restores only owned root/popup badges and Off wins delayed refresh", async () => {
  const h = await harness();
  try {
    await h.offer();
    const before = h.badges.length;
    h.updated(99);
    await settle();
    expect(h.badges).toHaveLength(before);
    h.updated(7);
    await settle();
    expect(h.badges.slice(before)).toContainEqual({ tabId: 7, text: "ON" });
    h.navigation(7, 8);
    await settle();
    expect(h.socket.sent.some((m) => m.method === "popup")).toBe(true);
    const popupBoundary = h.badges.length;
    h.updated(8);
    await settle();
    expect(h.badges.slice(popupBoundary)).toContainEqual({
      tabId: 8,
      text: "ON",
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.delayBadge(() => held);
    h.updated(7);
    await settle();
    const off = h.ui({
      action: "stop",
      generation: "generation-1",
      assignment: h.assignment(),
    });
    await settle();
    const boundary = h.badges.length;
    h.delayBadge(async () => {});
    release();
    await off;
    await settle();
    expect(h.badges.slice(boundary).some((b) => b.text === "ON")).toBe(false);
    expect((await h.ui({ action: "state" })).assignments).toHaveLength(0);
  } finally {
    h.socket.close();
  }
});

// Task 2d5e9bc6: Chrome detaches its debugger when a tab loads a PDF (the
// viewer swaps the renderer) and keeps the page target. A popup that opens
// on a PDF is detached while the extension sets it up; the extension sets it
// up again instead of dropping it.
for (const detachFirst of [true, false]) {
  test(`a popup that Chrome detaches for a PDF during its setup is set up again and published once (${detachFirst ? "detach event first" : "command failure first"})`, async () => {
    const h = await harness();
    await h.offer();
    h.siteTab(8);
    // The setup waits at Page.enable when the swap comes.
    h.dialog(8, "Page.enable");
    h.navigation(7, 8);
    await settle();
    expect(h.calls.filter((call) => call === "attach")).toHaveLength(2);
    h.chromeDetach(8, "target_closed", detachFirst);
    await settle();
    expect(recoveryEvents(h)).toEqual(["popup"]);
    const popup = h.socket.sent.find((m) => m.method === "popup")!;
    expect(fields(fields(popup.params).targetInfo)).toMatchObject({
      targetId: "target-8",
      openerId: "owned",
    });
    // The second setup ran whole on the popup's tab.
    expect(
      h.commands
        .filter((c) => c.tabId === 8)
        .map((c) => c.method)
        .filter((m) => m === "Target.getTargetInfo"),
    ).toHaveLength(1);
    expect(h.calls.filter((call) => call === "attach")).toHaveLength(3);
    expect((await h.ui({ action: "state" })).assignments).toHaveLength(1);
  });
}

for (const end of ["the member's Cancel", "a closed popup"] as const) {
  test(`${end} during a popup's setup drops the popup, sets nothing up again and keeps the root grant`, async () => {
    const h = await harness();
    await h.offer();
    h.siteTab(8);
    h.dialog(8, "Page.enable");
    h.navigation(7, 8);
    await settle();
    if (end === "a closed popup") h.removedTabs.push(8);
    h.chromeDetach(
      8,
      end === "a closed popup" ? "target_closed" : "canceled_by_user",
    );
    await settle();
    const events = recoveryEvents(h);
    expect(events).not.toContain("popup");
    expect(events).not.toContain("recovering");
    expect(h.calls.filter((call) => call === "attach")).toHaveLength(2);
    expect((await h.ui({ action: "state" })).assignments).toHaveLength(1);
  });
}
