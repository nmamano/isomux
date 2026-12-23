// The extension's worker after a lost debugger, connection or worker: what it
// attaches or resumes, and what it drops.

import { beforeAll, test, expect } from "bun:test";
import {
  BROWSER_REATTACH_MS,
  fields,
  type Fields,
} from "../shared/browser-extension-protocol";
import {
  type Harness,
  OFFERED,
  ORIGIN,
  buildWorker,
  harness,
  listed,
  offers,
  onOffer,
  recoveryEvents,
  restart,
  settle,
} from "./background-fixture.ts";

beforeAll(buildWorker);

test("target_closed reattaches once only when the same tab and page target survive", async () => {
  const h = await harness();
  await h.offer();
  h.debuggerDetached("target_closed");
  await settle();
  expect(h.calls.filter((call) => call === "attach")).toHaveLength(2);
  expect(recoveryEvents(h)).toEqual(["recovering", "recovered"]);
  // The tab's own recovery names no popup.
  expect(h.socket.sent.find((m) => m.method === "recovering")?.params).toEqual(
    {},
  );
  expect((await h.ui({ action: "state" })).assignments).toHaveLength(1);
});

test("a detach other than target_closed releases without a recovery attempt", async () => {
  const h = await harness();
  await h.offer();
  h.debuggerDetached("canceled_by_user");
  await settle();
  expect(h.calls.filter((call) => call === "attach")).toHaveLength(1);
  expect(recoveryEvents(h)).toEqual(["detached"]);
  expect((await h.ui({ action: "state" })).assignments).toHaveLength(0);
});

for (const failure of [
  "closed tab",
  "different target",
  "different tab",
  "non-page target",
  "attach failure",
] as const) {
  test(`target_closed releases on ${failure}`, async () => {
    const h = await harness();
    await h.offer();
    if (failure === "closed tab") h.removeTab();
    if (failure === "different target")
      h.targets([{ id: "replacement", tabId: 7, type: "page" }]);
    if (failure === "different tab")
      h.targets([{ id: "owned", tabId: 8, type: "page" }]);
    if (failure === "non-page target")
      h.targets([{ id: "owned", tabId: 7, type: "iframe" }]);
    if (failure === "attach failure") h.failAttach();
    h.debuggerDetached("target_closed");
    await settle();
    expect(recoveryEvents(h)).toEqual(
      failure === "attach failure" ? ["recovering", "detached"] : ["detached"],
    );
    expect(h.calls.filter((call) => call === "attach")).toHaveLength(
      failure === "attach failure" ? 2 : 1,
    );
    expect((await h.ui({ action: "state" })).assignments).toHaveLength(0);
  });
}

test("recovery timeout releases and a late tab lookup cannot attach", async () => {
  const h = await harness();
  await h.offer();
  const finish = h.delayCreate();
  const priorTimers = new Set(h.timers.keys());
  h.debuggerDetached("target_closed");
  await settle();
  const timers = [...h.timers].filter(([id]) => !priorTimers.has(id));
  expect(timers).toHaveLength(1);
  timers[0][1]();
  await settle();
  finish();
  await settle();
  expect(recoveryEvents(h)).toEqual(["detached"]);
  expect(h.calls.filter((call) => call === "attach")).toHaveLength(1);
});

test("a bridge without recovery capability keeps detach-and-release behavior", async () => {
  // Simulates the old bridge ready message, with no supported capability.
  const h = await harness(true, false);
  await h.offer();
  h.debuggerDetached("target_closed");
  await settle();
  expect(recoveryEvents(h)).toEqual(["detached"]);
  expect(h.calls.filter((call) => call === "attach")).toHaveLength(1);
});

test("a command spanning detach fails even if Chrome returns a late success", async () => {
  const h = await harness();
  await h.offer();
  const finish = h.holdEvaluation();
  h.socket.receive({
    kind: "command",
    generation: "generation-1",
    assignment: h.assignment(),
    id: 99,
    method: "cdp",
    params: { method: "Runtime.evaluate", params: { expression: "1" } },
  });
  await settle();
  h.debuggerDetached("target_closed");
  await settle();
  expect(recoveryEvents(h)).toEqual(["recovering", "recovered"]);
  finish();
  await settle();
  const reply = h.socket.sent.find((m) => m.kind === "result" && m.id === 99);
  expect(typeof reply?.error).toBe("string");
  expect(reply?.result).toBeUndefined();
});

// Without the capability no recovery runs, so what is missing cannot matter.
for (const [capability, missing] of [
  [false, "tab"],
  [true, "tab"],
  [true, "target"],
] as const) {
  test(`closing an owned popup keeps the root grant (recovery=${capability}, missing ${missing})`, async () => {
    const h = await harness(true, capability);
    await h.offer();
    h.navigation(7, 8);
    await settle();
    if (missing === "tab") h.removeTab();
    else h.selected(8);
    h.debuggerDetached("target_closed", 8);
    await settle();
    expect(recoveryEvents(h)).toEqual(["popup", "popupDetached"]);
    expect((await h.ui({ action: "state" })).assignments).toHaveLength(1);
  });
}

test("popup retirement during the identity check cannot later release the root", async () => {
  const h = await harness();
  await h.offer();
  h.navigation(7, 8);
  await settle();
  const finish = h.delayCreate();
  h.debuggerDetached("target_closed", 8);
  await settle();
  h.debuggerDetached("canceled_by_user", 8);
  finish();
  await settle();
  expect(recoveryEvents(h)).toEqual(["popup", "popupDetached"]);
  expect(h.calls.filter((call) => call === "attach")).toHaveLength(2);
});

test("commands cannot dispatch while detached target identity is being checked", async () => {
  const h = await harness();
  await h.offer();
  const finish = h.delayCreate();
  h.debuggerDetached("target_closed");
  h.socket.receive({
    kind: "command",
    generation: "generation-1",
    assignment: h.assignment(),
    id: 98,
    method: "cdp",
    params: { method: "Runtime.evaluate", params: { expression: "1" } },
  });
  await settle();
  expect(h.calls.includes("Runtime.evaluate")).toBe(false);
  expect(
    typeof h.socket.sent.find((m) => m.kind === "result" && m.id === 98)?.error,
  ).toBe("string");
  finish();
  await settle();
  expect(recoveryEvents(h)).toEqual(["recovering", "recovered"]);
  expect(h.calls.includes("Runtime.evaluate")).toBe(false);
});

// Task cab1be8b: a popup's debugger recovery is the popup's, not the tab's.
// The recovering event names the popup. A recovery that fails drops the
// popup and the pages under it and, once recovering went out, ends the
// recovery at the office; the tab's grant stays.
const POPUP_PAGES = [
  { id: "owned", tabId: 7, type: "page" },
  { id: "target-8", tabId: 8, type: "page" },
  { id: "target-10", tabId: 10, type: "page" },
];
const popupKeys = (h: Harness) =>
  h.socket.sent
    .filter((m) => m.method === "popup")
    .map((m) => fields(m.params).sessionId);
const detachedKeys = (h: Harness) =>
  h.socket.sent
    .filter((m) => m.method === "popupDetached")
    .map((m) => fields(m.params).sessionId);
// The tab 7 opens the popup 8, which Chrome finds and the extension sets up.
const popupOn = async (h: Harness, from: number, to: number) => {
  h.siteTab(to);
  h.navigation(from, to);
  await settle();
};

test("a popup whose recovery fails is dropped and ends the recovery, and the tab's grant stays", async () => {
  const h = await harness();
  await h.offer();
  h.targets(POPUP_PAGES);
  await popupOn(h, 7, 8);
  const [key] = popupKeys(h);
  const attachWorks = h.failAttach();
  h.debuggerDetached("target_closed", 8);
  await settle();
  attachWorks();
  expect(recoveryEvents(h)).toEqual([
    "popup",
    "recovering",
    "popupDetached",
    "recovered",
  ]);
  expect(h.socket.sent.find((m) => m.method === "recovering")?.params).toEqual({
    sessionId: key,
  });
  expect(detachedKeys(h)).toEqual([key]);
  expect((await h.ui({ action: "state" })).assignments).toHaveLength(1);
  // The recovery ended: the tab takes commands again.
  h.command(50, "cdp", {
    method: "Runtime.evaluate",
    params: { expression: "1" },
  });
  await settle();
  const reply = h.socket.sent.find((m) => m.kind === "result" && m.id === 50);
  expect(reply).toBeDefined();
  expect(reply?.error).toBeUndefined();
  // The leaf is the tab again: a page it opens is the next popup.
  h.targets([...POPUP_PAGES, { id: "target-9", tabId: 9, type: "page" }]);
  await popupOn(h, 7, 9);
  const popups = h.socket.sent.filter((m) => m.method === "popup");
  expect(popups).toHaveLength(2);
  expect(fields(fields(popups[1].params).targetInfo).openerId).toBe("owned");
});

test("a popup's recovery that outlasts BROWSER_REATTACH_MS drops the popup and ends the recovery, and a late attach changes nothing", async () => {
  const h = await harness();
  await h.offer();
  h.targets(POPUP_PAGES);
  await popupOn(h, 7, 8);
  const finish = h.delayPopup("attach");
  h.debuggerDetached("target_closed", 8);
  await settle();
  expect(recoveryEvents(h)).toEqual(["popup", "recovering"]);
  expect(h.fire(BROWSER_REATTACH_MS)).toBe(1);
  await settle();
  const ended = ["popup", "recovering", "popupDetached", "recovered"];
  expect(recoveryEvents(h)).toEqual(ended);
  finish();
  await settle();
  expect(recoveryEvents(h)).toEqual(ended);
  expect((await h.ui({ action: "state" })).assignments).toHaveLength(1);
});

test("a popup's recovery that ends before recovering went out sends no recovered", async () => {
  const h = await harness();
  await h.offer();
  h.navigation(7, 8);
  await settle();
  // The recovery's tab lookup waits.
  const finish = h.delayCreate();
  h.debuggerDetached("target_closed", 8);
  await settle();
  expect(h.fire(BROWSER_REATTACH_MS)).toBe(1);
  await settle();
  finish();
  await settle();
  expect(recoveryEvents(h)).toEqual(["popup", "popupDetached"]);
});

test("the opener of a recovering popup closes: both leave, deepest first, then one recovered", async () => {
  const h = await harness();
  await h.offer();
  h.targets(POPUP_PAGES);
  await popupOn(h, 7, 8);
  await popupOn(h, 8, 10);
  const [outer, inner] = popupKeys(h);
  expect(inner).toBeDefined();
  const finish = h.delayPopup("attach");
  h.debuggerDetached("target_closed", 10);
  await settle();
  expect(h.socket.sent.find((m) => m.method === "recovering")?.params).toEqual({
    sessionId: inner,
  });
  h.removedTabs.push(8);
  h.debuggerDetached("target_closed", 8);
  const ended = [
    "popup",
    "popup",
    "recovering",
    "popupDetached",
    "popupDetached",
    "recovered",
  ];
  // At once, so no later recovering can reach the office before it.
  expect(recoveryEvents(h)).toEqual(ended);
  expect(detachedKeys(h)).toEqual([inner, outer]);
  finish();
  await settle();
  h.fire(BROWSER_REATTACH_MS);
  await settle();
  expect(recoveryEvents(h)).toEqual(ended);
  expect((await h.ui({ action: "state" })).assignments).toHaveLength(1);
});

test("an office restart resumes each ON offer with its id, no deadline and its pinned origin; a pending offer is not resumed", async () => {
  const h = await harness(false, true, { offerResume: true });
  const id = await onOffer(h);
  // A second offer, still waiting for its attach at the restart.
  h.selected(8);
  void h.ui({
    action: "offer",
    generation: "generation-1",
  });
  await settle();
  expect(offers(h.socket)).toHaveLength(2);
  const detaches = h.calls.filter((c) => c === "detach").length;

  const ws = await restart(h, 2);
  // No tab stays half controlled while the office is away.
  expect(h.calls.filter((c) => c === "detach").length).toBeGreaterThan(
    detaches,
  );
  expect(offers(ws)).toEqual([
    {
      kind: "offer",
      generation: "generation-2",
      assignment: id,
      scope: OFFERED,
      durationMinutes: 0,
      expiresAt: null,
      offerOrigin: ORIGIN,
    },
  ]);
  const attaches = h.calls.filter((c) => c === "attach").length;
  ws.receive({
    kind: "command",
    assignment: id,
    id: 1,
    generation: "generation-2",
    method: "attach",
    params: {},
  });
  await settle();
  expect(h.calls.filter((c) => c === "attach")).toHaveLength(attaches + 1);
  expect(ws.sent.find((m) => m.kind === "result" && m.id === 1)?.error).toBe(
    undefined,
  );
  ws.receive({
    kind: "offered",
    generation: "generation-2",
    assignment: id,
    scope: OFFERED,
    durationMinutes: 0,
    expiresAt: null,
    offerOrigin: ORIGIN,
  });
  await settle();
  h.selected(7);
  expect(await listed(h)).toEqual([{ id, phase: "on" }]);
});

test("a connection loss during a resume keeps the offer; only the office's answer settles it", async () => {
  const h = await harness(false, true, { offerResume: true });
  const id = await onOffer(h);
  const second = await restart(h, 2);
  expect(offers(second).map((m) => m.assignment)).toEqual([id]);
  // The office goes away again before it answers.
  const third = await restart(h, 3);
  expect(offers(third)).toEqual([
    expect.objectContaining({
      generation: "generation-3",
      assignment: id,
      expiresAt: null,
      offerOrigin: ORIGIN,
    }),
  ]);
  third.receive({
    kind: "offered",
    generation: "generation-3",
    assignment: id,
    error: true,
  });
  await settle();
  third.close();
  await settle();
  expect(await listed(h)).toEqual([]);
  const fourth = await restart(h, 4);
  expect(offers(fourth)).toEqual([]);
});

test("while the office is away the popup lists the offer as offering, and Off removes it", async () => {
  const h = await harness(false, true, { offerResume: true });
  const id = await onOffer(h);
  h.socket.close();
  await settle();
  const state = await h.ui({ action: "state" });
  expect(state.state).not.toBe("connected");
  expect(state.assignments).toEqual([
    expect.objectContaining({
      id,
      phase: "offering",
      tabId: 7,
      current: true,
      scope: OFFERED,
      durationMinutes: 0,
      expiresAt: null,
    }),
  ]);
  // The popup sends the generation of its last state: none while offline.
  const off = await h.ui({
    action: "stop",
    assignment: id,
    generation: state.generation,
  });
  expect(off.error).toBeUndefined();
  expect(off.assignments).toEqual([]);
  // A worker restart reads the same session storage.
  const later = await harness(false, true, {
    offerResume: true,
    session: h.session,
  });
  expect(offers(later.socket)).toEqual([]);
  expect(await listed(later)).toEqual([]);
});

test("a worker restart during the outage keeps the offers to resume", async () => {
  const h = await harness(false, true, { offerResume: true });
  const id = await onOffer(h);
  h.socket.close();
  await settle();
  // Chrome stops an idle worker; the next one starts with empty memory, and
  // its session storage answers after it could already connect.
  const later = await harness(false, true, {
    offerResume: true,
    session: h.session,
    slowSession: true,
  });
  expect(offers(later.socket)).toEqual([
    {
      kind: "offer",
      generation: "generation-1",
      assignment: id,
      scope: OFFERED,
      durationMinutes: 0,
      expiresAt: null,
      offerOrigin: ORIGIN,
    },
  ]);
});

test("an office without offerResume clears the offers to resume", async () => {
  const h = await harness(false, true, { offerResume: true });
  const id = await onOffer(h);
  h.socket.close();
  await settle();
  // The enabling state: the offer waits to resume.
  expect(await listed(h)).toEqual([{ id, phase: "offering" }]);
  const old = await restart(h, 2, false);
  expect(offers(old)).toEqual([]);
  old.close();
  await settle();
  expect(await listed(h)).toEqual([]);
  expect(offers(await restart(h, 3))).toEqual([]);
});

for (const when of ["online", "offline"] as const)
  test(`Disconnect ${when} ends the offers to resume`, async () => {
    const h = await harness(false, true, { offerResume: true });
    const id = await onOffer(h);
    if (when === "offline") {
      h.socket.close();
      await settle();
      expect(await listed(h)).toEqual([{ id, phase: "offering" }]);
    } else expect(await listed(h)).toEqual([{ id, phase: "on" }]);
    await h.ui({ action: "disconnect" });
    await settle();
    expect(await listed(h)).toEqual([]);
    await h.ui({ action: "reconnect" });
    await settle();
    const ws = h.sockets.at(-1)!;
    ws.onopen?.();
    ws.receive({
      kind: "ready",
      version: 4,
      generation: "generation-2",
      debuggerRecovery: true,
      offerResume: true,
    });
    await settle();
    expect(h.sockets.length).toBeGreaterThan(1);
    expect(offers(ws)).toEqual([]);
  });

test("a resumed tab is reserved from ready on: a popup offer cannot take the tab before the resume settles", async () => {
  const h = await harness(false, true, { offerResume: true });
  const id = await onOffer(h);
  const ws = await restart(h, 2);
  expect(offers(ws).map((m) => m.assignment)).toEqual([id]);
  const taken = await h.ui({
    action: "offer",
    generation: "generation-2",
  });
  expect(taken.error).toBeDefined();
  // The same popup offer on another tab goes out.
  h.selected(8);
  void h.ui({
    action: "offer",
    generation: "generation-2",
  });
  await settle();
  expect(offers(ws)).toHaveLength(2);
  expect(offers(ws)[1]).toMatchObject({
    scope: OFFERED,
  });
});

// Task 416df5d8: Chrome can stop the worker (a crash, a forced kill) with
// tabs attached and without close(). The offers to resume are kept from the
// moment each turns ON, and the next worker first releases the debugger
// sessions its predecessor left, which still belong to this extension.
async function onOfferOf(
  h: Harness,
  tabId: number,
  generation = "generation-1",
) {
  h.selected(tabId);
  const result = h.ui({
    action: "offer",
    generation,
  });
  await settle();
  const ws = h.sockets.at(-1)!;
  const assignment = String(offers(ws).at(-1)!.assignment);
  ws.receive({
    kind: "command",
    assignment,
    id: 100 + tabId,
    generation,
    method: "attach",
    params: {},
  });
  await settle();
  ws.receive({
    kind: "offered",
    generation,
    assignment,
    scope: OFFERED,
    durationMinutes: 0,
    expiresAt: null,
    offerOrigin: ORIGIN,
  });
  await settle();
  expect((await result).error).toBeUndefined();
  return assignment;
}
// The next worker after Chrome stopped this one with no close().
const nextWorker = (h: Harness, leftover: number[]) =>
  harness(false, true, { offerResume: true, session: h.session, leftover });
const lastBadge = (h: Harness, tabId: number) =>
  h.badges.findLast((b) => b.tabId === tabId)?.text;
// The answer to command id: "attached", or the reason the attach failed.
async function attachAnswer(ws: { sent: Fields[] }, id: number) {
  for (let i = 0; i < 20; i++) {
    const answer = ws.sent.find((m) => m.kind === "result" && m.id === id);
    if (answer) return answer.error === undefined ? "attached" : answer.reason;
    await settle();
  }
  return "no answer";
}

test("a worker stopped without a close leaves its ON offer to the next worker, which resumes it on the same tab", async () => {
  const h = await harness(false, true, { offerResume: true });
  const id = await onOffer(h);
  const later = await nextWorker(h, [7]);
  expect(offers(later.socket)).toEqual([
    {
      kind: "offer",
      generation: "generation-1",
      assignment: id,
      scope: OFFERED,
      durationMinutes: 0,
      expiresAt: null,
      offerOrigin: ORIGIN,
    },
  ]);
  later.socket.receive({
    kind: "command",
    assignment: id,
    id: 1,
    generation: "generation-1",
    method: "attach",
    params: {},
  });
  expect(await attachAnswer(later.socket, 1)).toBe("attached");
  later.socket.receive({
    kind: "offered",
    generation: "generation-1",
    assignment: id,
    scope: OFFERED,
    durationMinutes: 0,
    expiresAt: null,
    offerOrigin: ORIGIN,
  });
  await settle();
  expect(await listed(later)).toEqual([{ id, phase: "on" }]);
  expect(lastBadge(later, 7)).toBe("ON");
});

test("a resumed offer the office accepts stays to resume", async () => {
  const h = await harness(false, true, { offerResume: true });
  const id = await onOffer(h);
  const ws = await restart(h, 2);
  expect(offers(ws).map((m) => m.assignment)).toEqual([id]);
  ws.receive({
    kind: "offered",
    generation: "generation-2",
    assignment: id,
    scope: OFFERED,
    durationMinutes: 0,
    expiresAt: null,
    offerOrigin: ORIGIN,
  });
  await settle();
  expect(await listed(h)).toEqual([{ id, phase: "on" }]);
  const later = await nextWorker(h, [7]);
  expect(offers(later.socket)).toEqual([
    expect.objectContaining({ assignment: id, expiresAt: null }),
  ]);
});

for (const end of ["off", "metadata"] as const)
  test(`an ON offer ended by ${end === "off" ? "the member's Off" : "the office's metadata"} is not resumed by the next worker; the other ON offer is`, async () => {
    const h = await harness(false, true, { offerResume: true });
    const ended = await onOfferOf(h, 7);
    const kept = await onOfferOf(h, 8);
    expect(await listed(h)).toEqual([
      { id: ended, phase: "on" },
      { id: kept, phase: "on" },
    ]);
    if (end === "off")
      await h.ui({
        action: "stop",
        assignment: ended,
        generation: "generation-1",
      });
    else
      h.socket.receive({
        kind: "metadata",
        generation: "generation-1",
        member: { id: "m", name: "Member" },
        agents: [
          { id: "a", name: "Agent" },
          { id: "b", name: "Other" },
        ],
        assignments: [
          {
            id: kept,
            scope: OFFERED,
            durationMinutes: 0,
            expiresAt: null,
          },
        ],
      });
    await settle();
    expect(await listed(h)).toEqual([{ id: kept, phase: "on" }]);
    const later = await nextWorker(h, [8]);
    expect(offers(later.socket).map((m) => m.assignment)).toEqual([kept]);
  });

test("Reconnect ends the ON offers: neither its new connection nor a later worker resumes them", async () => {
  const h = await harness(false, true, { offerResume: true });
  const id = await onOfferOf(h, 7);
  // The enabling state: before Reconnect, a next worker would resume it.
  const before = await nextWorker(h, [7]);
  expect(offers(before.socket).map((m) => m.assignment)).toEqual([id]);
  const ws = await h.reconnect();
  expect(h.sockets).toHaveLength(2);
  ws.onopen?.();
  ws.receive({
    kind: "ready",
    version: 4,
    generation: "generation-2",
    debuggerRecovery: true,
    offerResume: true,
  });
  await settle();
  expect((await h.ui({ action: "state" })).state).toBe("connected");
  expect(offers(ws)).toEqual([]);
  expect(await listed(h)).toEqual([]);
  const later = await nextWorker(h, [7]);
  expect(offers(later.socket)).toEqual([]);
});

test("a new worker releases the debugger sessions its predecessor left before its first attach, and clears a leftover ON badge", async () => {
  const h = await harness(false, true, { offerResume: true });
  const resumed = await onOfferOf(h, 7);
  // Tab 8 was attached for an offer the office had not answered yet.
  h.selected(8);
  void h.ui({
    action: "offer",
    generation: "generation-1",
  });
  await settle();
  h.socket.receive({
    kind: "command",
    assignment: String(offers(h.socket).at(-1)!.assignment),
    id: 9,
    generation: "generation-1",
    method: "attach",
    params: {},
  });
  await settle();
  expect(lastBadge(h, 7)).toBe("ON");
  const later = await nextWorker(h, [7, 8]);
  // The member offers tab 8 again, and Chrome lets this worker attach it.
  later.selected(8);
  const result = later.ui({
    action: "offer",
    generation: "generation-1",
  });
  await settle();
  const fresh = String(offers(later.socket).at(-1)!.assignment);
  later.socket.receive({
    kind: "command",
    assignment: fresh,
    id: 1,
    generation: "generation-1",
    method: "attach",
    params: {},
  });
  expect(await attachAnswer(later.socket, 1)).toBe("attached");
  later.socket.receive({
    kind: "offered",
    generation: "generation-1",
    assignment: fresh,
    scope: OFFERED,
    durationMinutes: 0,
    expiresAt: null,
    offerOrigin: ORIGIN,
  });
  await settle();
  expect((await result).error).toBeUndefined();
  expect(lastBadge(later, 8)).toBe("ON");
  // The offer on tab 7 was resumed, and the office no longer holds it.
  expect(offers(later.socket)[0]?.assignment).toBe(resumed);
  later.socket.receive({
    kind: "offered",
    generation: "generation-1",
    assignment: resumed,
    error: true,
  });
  await settle();
  expect(lastBadge(later, 7)).toBe(null);
});
