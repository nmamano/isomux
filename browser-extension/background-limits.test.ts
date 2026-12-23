// The bounds of the extension's worker: a tab that stops answering, and
// answers and events over the size cap.

import { beforeAll, test, expect } from "bun:test";
import {
  ATTACH_ANSWER_MS,
  EXTENSION_MAX_BYTES,
  fields,
  type Fields,
} from "../shared/browser-extension-protocol";
import {
  type Harness,
  buildWorker,
  detachCauses,
  harness,
  listed,
  settle,
} from "./background-fixture.ts";

beforeAll(buildWorker);

// A tab that shows a JavaScript dialog answers no command from a debugger
// session that attached after the dialog opened.
const settled = async () => {
  for (let i = 0; i < 10; i++) await settle();
};
for (const from of [
  "Page.enable",
  "Page.setInterceptFileChooserDialog",
  "Emulation.setFocusEmulationEnabled",
  "Target.getTargetInfo",
] as const) {
  test(`an offer whose tab stops answering at ${from} fails at the attach bound with its reason, and the connection stays`, async () => {
    const h = await harness();
    h.dialog(7, from);
    let replied = false;
    const reply = h.offer().finally(() => {
      replied = true;
    });
    await settled();
    // The enabling condition: the tab got the command and gave no answer.
    expect(h.calls).toContain(from);
    expect(replied).toBe(false);
    expect(h.socket.sent.some((m) => m.kind === "result" && m.id === 1)).toBe(
      false,
    );
    expect(h.fire(ATTACH_ANSWER_MS)).toBeGreaterThan(0);
    await settled();
    // One bound: the reason does not wait for a second timer.
    expect(replied).toBe(true);
    expect(h.pendingTimers(ATTACH_ANSWER_MS)).toBe(0);
    const failed = h.socket.sent.find((m) => m.kind === "result" && m.id === 1);
    expect(failed?.error).toBeDefined();
    // The office logs why the offer failed (task 694e958e).
    expect(failed?.reason).toBe("unanswered");
    expect(h.detachedTabs).toContain(7);
    expect(await reply).toMatchObject({
      error: expect.any(String),
      reason: "unanswered",
    });
    // The extension's connection, and so every other offered tab, stays.
    expect(h.sockets).toHaveLength(1);
    expect(h.socket.readyState).toBe(1);
    const state = await h.ui({ action: "state" });
    expect(state.state).toBe("connected");
    expect(state.assignments).toEqual([]);
  });
}

test("a tab that answers the attach late but inside the bound is offered", async () => {
  const h = await harness();
  h.dialog(7, "Page.enable");
  const reply = h.offer();
  await settled();
  // The enabling condition: the bound is armed on a command with no answer.
  expect(h.pendingTimers(ATTACH_ANSWER_MS)).toBeGreaterThan(0);
  h.closeDialog(7);
  await settled();
  expect((await reply).error).toBeUndefined();
  // A bound that outlives its answer ends nothing.
  h.fire(ATTACH_ANSWER_MS);
  await settled();
  expect(h.detachedTabs).toEqual([]);
  expect(await listed(h)).toEqual([{ id: h.assignment(), phase: "on" }]);
});

// The office logs the reason the extension sends (task 694e958e); the popup
// shows only the dialog reason.
for (const [message, sent] of [
  ["attach failed", "attach_failed"],
  [
    "Another debugger is already attached to the tab with id: 7.",
    "already_attached",
  ],
] as const)
  test(`an attach that fails with "${message}" gives no dialog reason and tells the office ${sent}`, async () => {
    const h = await harness();
    h.failAttach(message);
    const reply = await h.offer();
    expect(reply.error).toBeDefined();
    expect(reply.reason).toBeUndefined();
    const failed = h.socket.sent.find((m) => m.kind === "result" && m.id === 1);
    expect(failed?.error).toBeDefined();
    expect(failed?.reason).toBe(sent);
  });

test("a site-opened popup that gives no answer is dropped at the bound; a later popup attaches and Stop completes", async () => {
  const h = await harness();
  await h.offer();
  h.dialog(8, "Page.enable");
  h.navigation(7, 8);
  await settled();
  // The enabling condition: the popup got Page.enable and gave no answer.
  expect(h.calls.filter((call) => call === "Page.enable")).toHaveLength(2);
  expect(h.fire(ATTACH_ANSWER_MS)).toBeGreaterThan(0);
  await settled();
  expect(h.detachedTabs).toEqual([8]);
  expect(h.socket.sent.some((m) => m.method === "popup")).toBe(false);
  h.navigation(7, 9);
  await settled();
  const popups = h.socket.sent.filter((m) => m.method === "popup");
  expect(popups).toHaveLength(1);
  expect(fields(fields(popups[0].params).targetInfo).targetId).toBe("target-9");
  h.command(2, "detach");
  await settled();
  expect(h.detachedTabs).toContain(7);
  expect(h.socket.sent).toContainEqual({
    kind: "event",
    generation: "generation-1",
    assignment: h.assignment(),
    method: "detached",
    params: { cause: "office" },
  });
});

// Task 694e958e: the office's socket closes on a frame over its payload limit,
// which ends every offered tab at once. The extension sends no frame over
// EXTENSION_MAX_BYTES.
const largest = (h: Harness) => Math.max(...h.frames);

test("an answer over the size cap fails only its command, with its size; the tab and the connection stay, and the next answer goes out whole", async () => {
  const h = await harness();
  await h.offer();
  // Two UTF-8 bytes per character: under the cap in characters, over it in
  // bytes.
  const value = "é".repeat(EXTENSION_MAX_BYTES / 2 + 1024);
  h.answerEvaluation({ result: { type: "string", value } });
  h.command(2, "cdp", { method: "Runtime.evaluate", params: {} });
  await settled();
  // The enabling condition: Chrome gave the answer.
  expect(h.calls.filter((call) => call === "Runtime.evaluate")).toHaveLength(1);
  const failed = h.socket.sent.find((m) => m.kind === "result" && m.id === 2)!;
  // Scalars only: a failure must not print the 8 MiB value.
  expect("result" in failed).toBe(false);
  expect(failed.error).toBeDefined();
  expect(Number.isSafeInteger(failed.tooLarge)).toBe(true);
  expect(failed.tooLarge).toBeGreaterThan(EXTENSION_MAX_BYTES);
  expect(largest(h)).toBeLessThanOrEqual(EXTENSION_MAX_BYTES);
  expect(h.sockets).toHaveLength(1);
  expect(h.socket.readyState).toBe(1);
  expect(await listed(h)).toEqual([{ id: h.assignment(), phase: "on" }]);
  expect(detachCauses(h)).toEqual([]);

  h.answerEvaluation({ result: { type: "string", value: "small" } });
  h.command(3, "cdp", { method: "Runtime.evaluate", params: {} });
  await settled();
  const next = h.socket.sent.find((m) => m.kind === "result" && m.id === 3)!;
  expect(next).not.toHaveProperty("tooLarge");
  expect(next.result).toEqual({ result: { type: "string", value: "small" } });
});

test("an event over the size cap goes out without its request body and with its URL whole; the grant stays", async () => {
  const h = await harness();
  await h.offer();
  const url = "https://example.com/upload?q=1";
  h.cdpEvent(7, "Network.requestWillBeSent", {
    requestId: "r1",
    type: "Document",
    request: {
      url,
      method: "POST",
      hasPostData: true,
      postData: "x".repeat(EXTENSION_MAX_BYTES + 10),
    },
  });
  await settled();
  const sent = h.socket.sent.filter(
    (m) => m.method === "Network.requestWillBeSent",
  );
  expect(sent).toHaveLength(1);
  const request = fields(fields(sent[0].params).request);
  // Scalars only: a failure must not print the 8 MiB body.
  expect("postData" in request).toBe(false);
  expect([request.url, request.method, request.hasPostData]).toEqual([
    url,
    "POST",
    true,
  ]);
  expect(fields(sent[0].params).requestId).toBe("r1");
  expect(sent[0].assignment).toBe(h.assignment());
  expect(largest(h)).toBeLessThanOrEqual(EXTENSION_MAX_BYTES);
  expect(await listed(h)).toEqual([{ id: h.assignment(), phase: "on" }]);
  expect(detachCauses(h)).toEqual([]);
});

// Task 42b421d9: almost all the bytes of a heavy page are events of requests
// the office does not read, and the answers to commands wait behind them.
// Each case is one page's events in order, as [method, params, session], and
// the indexes of those the office gets.
const REQUEST = "Network.requestWillBeSent";
const RESPONSE = "Network.responseReceived";
const FINISHED = "Network.loadingFinished";
const FAILED = "Network.loadingFailed";
const pageRequest = { requestId: "page", type: "Document" };
const dataRequest = { requestId: "data", type: "Fetch" };
for (const [name, events, kept] of [
  [
    "a document's request, response and end go on; those of a fetch do not",
    [
      [REQUEST, pageRequest],
      [REQUEST, dataRequest],
      [RESPONSE, dataRequest],
      [RESPONSE, pageRequest],
      [FINISHED, { requestId: "data" }],
      [FINISHED, { requestId: "page" }],
    ],
    [0, 3, 5],
  ],
  [
    "a document that fails goes on; a fetch that fails does not",
    [
      [REQUEST, pageRequest],
      [REQUEST, dataRequest],
      [FAILED, dataRequest],
      [FAILED, pageRequest],
    ],
    [0, 3],
  ],
  [
    // A frame in its own process: its parent's session starts the load.
    "a document that starts in one session and ends in another goes on",
    [
      [REQUEST, pageRequest],
      [RESPONSE, pageRequest, "frame"],
      [FINISHED, { requestId: "page" }, "frame"],
    ],
    [0, 1, 2],
  ],
  [
    "events that hold cookies, bodies or socket data stay in the browser, also for a document",
    [
      [REQUEST, pageRequest],
      ["Network.requestWillBeSentExtraInfo", { requestId: "page" }],
      ["Network.responseReceivedExtraInfo", { requestId: "page" }],
      ["Network.dataReceived", { requestId: "page" }],
      ["Network.webSocketFrameReceived", { requestId: "socket" }],
      ["Log.entryAdded", { entry: { text: "x" } }],
      ["Runtime.consoleAPICalled", { type: "log", args: [] }],
      ["Page.frameNavigated", { frame: { id: "f" } }],
      ["Runtime.executionContextCreated", { context: { id: 1 } }],
    ],
    [0, 7, 8],
  ],
  [
    // How the office learns the address of another office.
    "a response with the office marker goes on, whatever asked for it",
    [
      [
        RESPONSE,
        { ...dataRequest, response: { headers: { "X-Isomux-Office": "1" } } },
      ],
      [RESPONSE, { ...dataRequest, response: { headers: { Server: "x" } } }],
    ],
    [0],
  ],
] as [string, [string, Fields, string?][], number[]][])
  test(`page events: ${name}`, async () => {
    const h = await harness();
    await h.offer();
    h.cdpEvent(7, "Target.attachedToTarget", {
      sessionId: "frame",
      targetInfo: { type: "iframe", targetId: "frame-target" },
    });
    const from = h.socket.sent.length;
    events.forEach(([method, params, session], i) =>
      h.cdpEvent(7, method, { ...params, mark: i }, session),
    );
    await settled();
    const got = h.socket.sent.slice(from).filter((m) => m.kind === "event");
    expect(got.map((m) => fields(m.params).mark)).toEqual(kept);
    expect(got.map((m) => m.sessionId)).toEqual(kept.map((i) => events[i][2]));
  });

test("a document's events say that no extra info follows and carry no call stack, and Chrome's own object stays as it was", async () => {
  const h = await harness();
  await h.offer();
  // On a heavy page the stack is most of the event.
  const initiator = {
    type: "script",
    url: "https://a.test/app.js",
    stack: { callFrames: [{ functionName: "go" }] },
  };
  const redirect = {
    ...pageRequest,
    initiator,
    redirectHasExtraInfo: true,
    redirectResponse: { status: 302 },
  };
  const response = { ...pageRequest, hasExtraInfo: true };
  h.cdpEvent(7, REQUEST, redirect);
  h.cdpEvent(7, RESPONSE, response);
  await settled();
  const sent = (method: string) =>
    fields(h.socket.sent.find((m) => m.method === method)!.params);
  expect(sent(REQUEST)).toEqual({
    ...redirect,
    initiator: { type: "script" },
    redirectHasExtraInfo: false,
  });
  expect(sent(RESPONSE)).toEqual({ ...response, hasExtraInfo: false });
  // Another office's connection reads the same object.
  expect(redirect.redirectHasExtraInfo).toBe(true);
  expect(redirect.initiator.stack.callFrames).toHaveLength(1);
  expect(response.hasExtraInfo).toBe(true);
});

// Chrome keeps each logged object until its handle is released, and the
// office, which gets no console event, cannot release it.
test("the objects a page logs are released in the session that logged them", async () => {
  const h = await harness();
  await h.offer();
  h.cdpEvent(7, "Target.attachedToTarget", {
    sessionId: "frame",
    targetInfo: { type: "iframe", targetId: "frame-target" },
  });
  h.cdpEvent(7, "Runtime.consoleAPICalled", {
    type: "log",
    args: [
      { type: "string", value: "text" },
      { type: "object", objectId: "one" },
      { type: "object", objectId: "two" },
    ],
  });
  h.cdpEvent(
    7,
    "Log.entryAdded",
    { entry: { text: "x", args: [{ type: "object", objectId: "three" }] } },
    "frame",
  );
  await settled();
  expect(
    h.commands
      .filter((c) => c.method === "Runtime.releaseObject")
      .map((c) => [c.tabId, c.sessionId, fields(c.params).objectId]),
  ).toEqual([
    [7, undefined, "one"],
    [7, undefined, "two"],
    [7, "frame", "three"],
  ]);
});

test("an event still over the size cap after the cut ends only its own tab's grant, with cause too_large; the other tab and the connection stay", async () => {
  const h = await harness();
  expect(await h.offer()).not.toHaveProperty("error");
  const first = h.assignment();
  h.selected(8);
  expect(await h.offer()).not.toHaveProperty("error");
  const second = h.assignment();
  // Each string is at the cut length, so the cut keeps every one.
  const piece = "y".repeat(64 * 1024);
  const count = Math.ceil(EXTENSION_MAX_BYTES / piece.length) + 4;
  h.cdpEvent(7, "Runtime.bindingCalled", {
    name: "fixture",
    payload: Array.from({ length: count }, () => piece),
  });
  await settled();
  expect(largest(h)).toBeLessThanOrEqual(EXTENSION_MAX_BYTES);
  expect(
    h.socket.sent.filter((m) => m.method === "Runtime.bindingCalled").length,
  ).toBe(0);
  expect(detachCauses(h)).toEqual([[first, "too_large"]]);
  expect(h.detachedTabs).toContain(7);
  expect(h.detachedTabs).not.toContain(8);
  expect(await listed(h)).toEqual([{ id: second, phase: "on" }]);
  expect(h.sockets).toHaveLength(1);
  expect(h.socket.readyState).toBe(1);
});

// Each way the extension ends an offer names itself in its "detached" event,
// so the office log tells them apart.
for (const cause of [
  "off",
  "office",
  "metadata",
  "debugger_detached",
  "recovery_failed",
  "offer_refused",
] as const) {
  test(`an offer the extension ends at ${cause} sends that cause`, async () => {
    const h = await harness(cause !== "offer_refused");
    if (cause === "offer_refused") {
      // No office answer yet: the popup's reply waits for it.
      const reply = h.offer();
      await settled();
      // The enabling condition: the extension attached and answered.
      const attached = h.socket.sent.find(
        (m) => m.kind === "result" && m.id === 1,
      );
      expect(attached).toBeDefined();
      expect(attached!.error).toBeUndefined();
      h.socket.receive({
        kind: "offered",
        generation: "generation-1",
        assignment: h.assignment(),
        error: true,
      });
      expect(await reply).toHaveProperty("error");
    } else {
      await h.offer();
      expect(await listed(h)).toEqual([{ id: h.assignment(), phase: "on" }]);
      if (cause === "off")
        await h.ui({
          action: "stop",
          generation: "generation-1",
          assignment: h.assignment(),
        });
      else if (cause === "office") h.command(2, "detach");
      else if (cause === "metadata")
        h.socket.receive({
          kind: "metadata",
          generation: "generation-1",
          member: { id: "m", name: "Member" },
          agents: [{ id: "a", name: "Agent" }],
          assignments: [],
        });
      else if (cause === "debugger_detached")
        h.debuggerDetached("canceled_by_user");
      else {
        h.delayCreate();
        const prior = new Set(h.timers.keys());
        h.debuggerDetached("target_closed");
        await settle();
        const timers = [...h.timers].filter(([id]) => !prior.has(id));
        expect(timers).toHaveLength(1);
        timers[0][1]();
      }
    }
    await settled();
    expect(detachCauses(h)).toEqual([[h.assignment(), cause]]);
  });
}
