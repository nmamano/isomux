// The extension's worker with one office or more: protocol versions, pairing,
// and which office holds a tab.

import { beforeAll, test, expect } from "bun:test";
import {
  BROWSER_EXTENSION_PROTOCOL,
  EXTENSION_MIN_PROTOCOL,
  type Fields,
} from "../shared/browser-extension-protocol";
import {
  ACCESS,
  CONNECTION,
  type Harness,
  MEMBERS_ON,
  MINE_ON,
  OFFICE,
  OFFICE_ON,
  ORIGIN,
  SHARE,
  accessSent,
  buildWorker,
  harness,
  listed,
  muted,
  offers,
  onOffer,
  settle,
} from "./background-fixture.ts";

beforeAll(buildWorker);

// The store pushes the newest extension to every office back to v2026.9.22,
// so the extension takes any protocol from EXTENSION_MIN_PROTOCOL to its own
// (task 328ef745). Both ends of the range come from the constants, so a bump
// of BROWSER_EXTENSION_PROTOCOL that refuses the old offices fails here.
const SPOKEN = Array.from(
  { length: BROWSER_EXTENSION_PROTOCOL - EXTENSION_MIN_PROTOCOL + 1 },
  (_, i) => EXTENSION_MIN_PROTOCOL + i,
);
const UNSPOKEN = [
  EXTENSION_MIN_PROTOCOL - 1,
  BROWSER_EXTENSION_PROTOCOL + 1,
  String(EXTENSION_MIN_PROTOCOL),
  EXTENSION_MIN_PROTOCOL + 0.5,
  undefined,
];

test("ready in each protocol from the minimum to the extension's own connects", async () => {
  for (const version of SPOKEN) {
    const h = await harness();
    h.socket.close();
    const fresh = await h.reconnect();
    fresh.onopen?.();
    fresh.receive({ kind: "ready", version, generation: "fresh" });
    await settle();
    expect((await h.ui({ action: "state" })).state).toBe("connected");
  }
});

test("ready outside the protocol range fails closed without a tab grant", async () => {
  for (const version of UNSPOKEN) {
    const h = await harness();
    h.socket.close();
    const fresh = await h.reconnect();
    fresh.onopen?.();
    fresh.receive({ kind: "ready", version, generation: "obsolete" });
    await settle();
    expect(fresh.readyState).toBe(3);
    expect(h.config()?.blocked).toBe(true);
    expect(h.calls).toHaveLength(0);
  }
});

test("paired takes the same protocol range: inside it keeps the credential, outside it blocks", async () => {
  for (const version of [...SPOKEN, ...UNSPOKEN]) {
    const h = await harness();
    await h.ui({
      action: "pair",
      office: "http://127.0.0.1",
      code: "a".repeat(43),
    });
    await settle();
    const socket = h.sockets.at(-1)!;
    socket.onopen?.();
    socket.receive({ kind: "paired", version, credential: "issued" });
    await settle();
    const spoken = SPOKEN.includes(version as number);
    expect(h.config()?.credential).toBe(spoken ? "issued" : undefined);
    expect(h.config()?.blocked).toBe(spoken ? undefined : true);
  }
});

test("confirmed pairing records its code and never writes the popup's draft", async () => {
  const code = "a".repeat(43);
  const h = await harness();
  const draft = { office: "http://127.0.0.1", code: "typed-since" };
  h.session.set("pairingDraft", draft);
  await h.ui({ action: "pair", office: "http://127.0.0.1", code });
  await settle();
  const socket = h.sockets.at(-1)!;
  socket.onopen?.();
  expect(socket.sent.at(-1)).toMatchObject({ kind: "hello", code });
  // Submitting is not pairing: nothing is confirmed before the office answers.
  expect(h.session.has("pairedCode")).toBe(false);
  socket.receive({ kind: "paired", version: 4, credential: "issued" });
  await settle();
  expect(h.config()?.credential).toBe("issued");
  expect(h.session.get("pairedCode")).toBe(code);
  expect(h.session.get("pairingDraft")).toBe(draft);
  socket.close();
});

// Task 811ed3de: the extension holds a pairing per office at once. Each
// office has its own socket, storage keys, access setting and offers; a tab
// belongs to at most one office.
const TWO = "https://two.example";
const TWO_CONNECTION = `connection:${TWO}`;
const TWO_ACCESS = `access:${TWO}`;
const TWO_URL = "wss://two.example/browser-extension/ws";
// The fixture office and the second office, both paired.
const bothPaired = (more: Array<[string, unknown]> = []) =>
  new Map<string, unknown>([
    [CONNECTION, { url: "ws://127.0.0.1/extension", credential: "fixture" }],
    [TWO_CONNECTION, { url: TWO_URL, credential: "two-credential" }],
    ...more,
  ]);
const twoSockets = (h: Harness) =>
  h.sockets.filter((s) => s.url.startsWith("wss://two.example/"));
// The second office's newest socket, opened, ready and with its metadata.
async function readyTwo(h: Harness, ready: Fields = {}, generation = "two-1") {
  for (let i = 0; i < 100 && !twoSockets(h).length; i++) await settle();
  const ws = twoSockets(h).at(-1);
  if (!ws) throw new Error("The second office opened no socket");
  ws.onopen?.();
  ws.receive({
    kind: "ready",
    version: 4,
    generation,
    debuggerRecovery: true,
    ...ready,
  });
  ws.receive({
    kind: "metadata",
    generation,
    member: { id: "m2", name: "Member Two" },
    agents: [{ id: "c", name: "Agent Two" }],
    assignments: [],
  });
  await settle();
  return ws;
}
// The member offers tab tabId to the second office, which takes it.
async function onOfferTwo(
  h: Harness,
  ws: Harness["socket"],
  tabId: number,
  generation = "two-1",
) {
  h.selected(tabId);
  const result = h.ui({ action: "offer", office: TWO, generation, tabId });
  await settle();
  const offer = offers(ws).at(-1);
  if (!offer) throw new Error("The second office got no offer");
  const assignment = String(offer.assignment);
  ws.receive({
    kind: "command",
    assignment,
    id: 1,
    generation,
    method: "attach",
    params: {},
  });
  for (let i = 0; i < 3; i++) await settle();
  ws.receive({
    kind: "offered",
    generation,
    assignment,
    scope: offer.scope,
    durationMinutes: 0,
    expiresAt: null,
    offerOrigin: ORIGIN,
  });
  await settle();
  expect((await result).error).toBeUndefined();
  return assignment;
}
const byOffice = (list: unknown) =>
  [...(list as Fields[])].sort((a, b) =>
    String(a.office).localeCompare(String(b.office)),
  );

test("an earlier version's one connection and access setting move to the office's own keys at the worker start, and the office connects with them", async () => {
  const h = await harness(false, true, {
    access: true,
    agentTabs: true,
    legacy: true,
    local: new Map([["access", MEMBERS_ON]]),
  });
  await settle();
  expect({
    connection: h.local.get(CONNECTION),
    access: h.local.get(ACCESS),
    legacyConnection: h.local.has("connection"),
    legacyAccess: h.local.has("access"),
  }).toEqual({
    connection: { url: "ws://127.0.0.1/extension", credential: "fixture" },
    access: MEMBERS_ON,
    legacyConnection: false,
    legacyAccess: false,
  });
  expect(h.socket.sent[0]).toMatchObject({
    kind: "hello",
    credential: "fixture",
  });
  expect(accessSent(h.socket)).toEqual([MEMBERS_ON]);
  // The move's removal of the old key closes nothing and opens nothing.
  expect(h.sockets).toHaveLength(1);
  expect(h.socket.readyState).toBe(1);
  expect((await h.ui({ action: "state" })).offices).toEqual([
    { office: OFFICE, state: "connected" },
  ]);
});

test("two paired offices connect at once, each with its own credential; the popup lists both with their state and answers for the office it names", async () => {
  const h = await harness(false, true, { local: bothPaired() });
  const two = await readyTwo(h);
  expect(h.socket.sent[0]).toMatchObject({
    kind: "hello",
    credential: "fixture",
  });
  expect(two.sent[0]).toMatchObject({
    kind: "hello",
    credential: "two-credential",
  });
  expect(byOffice((await h.ui({ action: "state" })).offices)).toEqual([
    { office: OFFICE, state: "connected" },
    { office: TWO, state: "connected" },
  ]);
  const answer = async (office: string) => {
    const s = await h.ui({ action: "state", office });
    return {
      office: s.office,
      generation: s.generation,
      member: s.member,
      agents: s.agents,
    };
  };
  expect(await answer(TWO)).toEqual({
    office: TWO,
    generation: "two-1",
    member: { id: "m2", name: "Member Two" },
    agents: [{ id: "c", name: "Agent Two" }],
  });
  expect(await answer(OFFICE)).toEqual({
    office: OFFICE,
    generation: "generation-1",
    member: { id: "m", name: "Member" },
    agents: [
      { id: "a", name: "Agent" },
      { id: "b", name: "Other" },
    ],
  });
  // One office goes away; the other stays connected.
  two.close();
  await settle();
  expect(byOffice((await h.ui({ action: "state" })).offices)).toEqual([
    { office: OFFICE, state: "connected" },
    { office: TWO, state: "offline" },
  ]);
});

test("Disconnect, Reconnect and a refusal of one office act on its socket and record only", async () => {
  const h = await harness(false, true, { local: bothPaired() });
  const two = await readyTwo(h);
  const before = h.sockets.length;
  await h.ui({ action: "disconnect", office: TWO });
  await settle();
  expect(two.readyState).toBe(3);
  expect(h.local.get(TWO_CONNECTION)).toMatchObject({ disabled: true });
  expect(h.config()?.disabled).toBeFalsy();
  expect(h.socket.readyState).toBe(1);
  expect(h.sockets).toHaveLength(before);
  expect((await h.ui({ action: "state", office: OFFICE })).state).toBe(
    "connected",
  );
  await h.ui({ action: "reconnect", office: TWO });
  await settle();
  expect(h.sockets).toHaveLength(before + 1);
  expect(twoSockets(h)).toHaveLength(2);
  const again = await readyTwo(h, {}, "two-2");
  again.receive({ kind: "refused" });
  await settle();
  expect(h.local.get(TWO_CONNECTION)).toMatchObject({ blocked: true });
  expect(h.config()?.blocked).toBeFalsy();
  expect(h.socket.readyState).toBe(1);
  expect(h.sockets).toHaveLength(before + 1);
});

test("a tab one office holds, while offered, on or as its popup, cannot be offered to another office", async () => {
  const h = await harness(false, true, { local: bothPaired() });
  const two = await readyTwo(h);
  const offerToTwo = (tabId: number) =>
    h.ui({ action: "offer", office: TWO, generation: "two-1", tabId });
  // The offer goes nowhere and the popup gets an error. An offer that went
  // out would wait for the office's answer, so check that first.
  const refused = async (tabId: number) => {
    const reply = offerToTwo(tabId);
    await settle();
    expect(offers(two).map((m) => m.assignment)).toEqual([]);
    expect((await reply).error).toBeDefined();
  };
  // Offered: the fixture office has not answered yet.
  const { result, assignment } = await h.startOffer();
  await refused(7);
  // On.
  h.command(1, "attach");
  await settle();
  h.socket.receive({
    kind: "offered",
    generation: "generation-1",
    assignment,
    scope: offers(h.socket).at(-1)!.scope,
    durationMinutes: 0,
    expiresAt: null,
    offerOrigin: ORIGIN,
  });
  await settle();
  expect((await result).error).toBeUndefined();
  await refused(7);
  // A page the held tab opened.
  h.navigation(7, 12);
  for (let i = 0; i < 5; i++) await settle();
  expect(h.calls.filter((c) => c === "attach")).toHaveLength(2);
  h.selected(12);
  await refused(12);
  // The enabling condition: a tab nobody holds goes to the second office.
  h.selected(9);
  void offerToTwo(9);
  await settle();
  expect(offers(two)).toHaveLength(1);
});

test("debugger events and a detach of a tab reach only the office that holds it", async () => {
  const h = await harness(false, true, { local: bothPaired() });
  const two = await readyTwo(h);
  const mine = await onOffer(h);
  const theirs = await onOfferTwo(h, two, 9);
  const events = (ws: Harness["socket"], method: string) =>
    ws.sent
      .filter((m) => m.kind === "event" && m.method === method)
      .map((m) => m.assignment);
  h.cdpEvent(7, "Page.loadEventFired", { timestamp: 1 });
  h.cdpEvent(9, "Page.domContentEventFired", { timestamp: 2 });
  await settle();
  expect([
    events(h.socket, "Page.loadEventFired"),
    events(two, "Page.loadEventFired"),
    events(two, "Page.domContentEventFired"),
    events(h.socket, "Page.domContentEventFired"),
  ]).toEqual([[mine], [], [theirs], []]);
  h.debuggerDetached("canceled_by_user", 9);
  for (let i = 0; i < 3; i++) await settle();
  expect([events(two, "detached"), events(h.socket, "detached")]).toEqual([
    [theirs],
    [],
  ]);
  expect(await listed(h)).toEqual([{ id: mine, phase: "on" }]);
});

// Task 8abe3d0d: a tab stays held while the release of a closed or revoking
// grant still acts on it (a detach, endOpened, restoreSound), so another
// office cannot take it in that window. Chrome fires no onDetach for an
// extension's own detach: a late detach of the old grant would end the new
// office's attachment with no signal.
// The second office's offer of tabId: refused (no offer went out, the popup
// got an error) or out. An offer that went out is completed to ON.
async function tryOfferTwo(
  h: Harness,
  two: Harness["socket"],
  tabId: number,
): Promise<"refused" | "on"> {
  const before = offers(two).length;
  h.selected(tabId);
  const reply = h.ui({
    action: "offer",
    office: TWO,
    generation: "two-1",
    tabId,
  });
  await settle();
  const offer = offers(two).at(before);
  if (!offer) {
    expect((await reply).error).toBeDefined();
    return "refused";
  }
  const assignment = String(offer.assignment);
  two.receive({
    kind: "command",
    assignment,
    id: 100 + before,
    generation: "two-1",
    method: "attach",
    params: {},
  });
  for (let i = 0; i < 3; i++) await settle();
  two.receive({
    kind: "offered",
    generation: "two-1",
    assignment,
    scope: offer.scope,
    durationMinutes: 0,
    expiresAt: null,
    offerOrigin: ORIGIN,
  });
  await settle();
  expect((await reply).error).toBeUndefined();
  return "on";
}
for (const end of ["Disconnect", "a loss before the offer is on"] as const)
  test(`after ${end}, the closed office's tab is held until its cleanup detached it; then another office takes it`, async () => {
    const h = await harness(false, true, { local: bothPaired() });
    const two = await readyTwo(h);
    const cleanup = h.delayDetach(7);
    if (end === "Disconnect") {
      await onOffer(h);
      await h.ui({ action: "disconnect", office: OFFICE });
    } else {
      // Attached, but the office has not answered the offer: not ON, so not
      // kept to resume.
      await h.startOffer();
      h.command(1, "attach");
      await settle();
      h.socket.close();
    }
    for (let i = 0; i < 3; i++) await settle();
    // The enabling state: the closed office's cleanup waits in its detach,
    // and nothing keeps the tab to resume.
    expect(cleanup.reached()).toBe(true);
    expect(h.socket.readyState).toBe(3);
    expect(await tryOfferTwo(h, two, 7)).toBe("refused");
    cleanup.finish();
    for (let i = 0; i < 5; i++) await settle();
    expect(await tryOfferTwo(h, two, 7)).toBe("on");
  });

test("a closed office's late cleanup never resets focus on or detaches a tab another office attached", async () => {
  const h = await harness(false, true, { local: bothPaired() });
  const two = await readyTwo(h);
  await onOffer(h);
  // The cleanup's focus reset gets no answer yet: it waits before its
  // debugger detach, as a slow tab or a debugger recovery would.
  const answerFocus = h.delayPopup("focus");
  await h.ui({ action: "disconnect", office: OFFICE });
  for (let i = 0; i < 3; i++) await settle();
  const off = (f: { tabId: number; params?: unknown }) =>
    f.tabId === 7 && (f.params as Fields)?.enabled === false;
  // The enabling state: the cleanup sent its reset and has not detached.
  expect(h.focused.filter(off)).toHaveLength(1);
  expect(h.calls.filter((c) => c === "detach")).toHaveLength(0);
  // The member offers the tab to the other office during the cleanup, and
  // again after it if that was refused.
  const early = await tryOfferTwo(h, two, 7);
  answerFocus();
  for (let i = 0; i < 5; i++) await settle();
  if (early === "refused") expect(await tryOfferTwo(h, two, 7)).toBe("on");
  // The other office's attach is the last debugger change of the tab: no
  // detach and no focus reset after it.
  expect(h.calls.lastIndexOf("attach")).toBeGreaterThan(
    h.calls.lastIndexOf("detach"),
  );
  const last = h.focused.filter((f) => f.tabId === 7).at(-1);
  expect((last?.params as Fields)?.enabled).toBe(true);
  expect(h.focused.filter(off)).toHaveLength(1);
});

// The pages a grant's site opened are released after their own detach, by
// endOpened and restoreSound, which act on them by tab id. They stay held to
// the end of the release, for a close and for an Off.
for (const end of ["Disconnect", "Off"] as const)
  for (const waiting of [12, 7])
    test(`${end}: a page the tab opened stays held while the release waits in the detach of ${waiting === 12 ? "the page" : "the root"}, through the unmute`, async () => {
      const h = await harness(false, true, { local: bothPaired() });
      const two = await readyTwo(h);
      const assignment = await onOffer(h);
      h.navigation(7, 12);
      for (let i = 0; i < 5; i++) await settle();
      h.command(20, "mute", { muted: true });
      for (let i = 0; i < 3; i++) await settle();
      // The enabling state: the page is the grant's, and the agent muted
      // both, so the release gives their sound back.
      expect(h.calls.filter((c) => c === "attach")).toHaveLength(2);
      expect([muted(h, 7), muted(h, 12)]).toEqual([true, true]);
      const release = h.delayDetach(waiting);
      const ended =
        end === "Disconnect"
          ? h.ui({ action: "disconnect", office: OFFICE })
          : h.ui({ action: "stop", generation: "generation-1", assignment });
      for (let i = 0; i < 3; i++) await settle();
      expect(release.reached()).toBe(true);
      // The release has not given the sound back yet.
      expect(muted(h, 12)).toBe(true);
      expect(await tryOfferTwo(h, two, 12)).toBe("refused");
      expect(await tryOfferTwo(h, two, 7)).toBe("refused");
      release.finish();
      await ended;
      for (let i = 0; i < 5; i++) await settle();
      // The release ended: the sound is back, and the page is free.
      expect([muted(h, 7), muted(h, 12)]).toEqual([false, false]);
      expect(await tryOfferTwo(h, two, 12)).toBe("on");
    });

test("an office resumes only its own offers, and another office cannot end them by naming their id", async () => {
  const h = await harness(false, true, {
    offerResume: true,
    local: bothPaired([[TWO_ACCESS, MINE_ON]]),
  });
  const ready = { offerResume: true, access: true, agentTabs: true };
  const two = await readyTwo(h, ready);
  const id = await onOffer(h);
  h.socket.close();
  await settle();
  // The second office names the waiting offer's id in an open, and refuses it.
  two.receive({
    kind: "command",
    assignment: id,
    id: 5,
    generation: "two-1",
    method: "open",
    params: {
      agentId: "c",
      agentName: "Agent Two",
      scope: { kind: "opened", agentId: "c", via: "all" },
    },
  });
  for (let i = 0; i < 3; i++) await settle();
  two.receive({
    kind: "offered",
    generation: "two-1",
    assignment: id,
    error: "refused",
  });
  for (let i = 0; i < 3; i++) await settle();
  // The second office comes back: nothing of the first office's resumes there.
  two.close();
  await settle();
  await h.ui({ action: "reconnect", office: TWO });
  const twoAgain = await readyTwo(h, ready, "two-2");
  expect(offers(twoAgain)).toEqual([]);
  // The first office comes back: its offer resumes.
  const back = await h.reconnect();
  back.onopen?.();
  back.receive({
    kind: "ready",
    version: 4,
    generation: "generation-2",
    debuggerRecovery: true,
    offerResume: true,
  });
  await settle();
  expect(offers(back).map((m) => m.assignment)).toEqual([id]);
});

test("the access setting is per office, and Unpair of one office removes only its own pairing and setting", async () => {
  const h = await harness(false, true, {
    access: true,
    agentTabs: true,
    local: bothPaired([
      [ACCESS, MINE_ON],
      [TWO_ACCESS, OFFICE_ON],
    ]),
  });
  const two = await readyTwo(h, { access: true, agentTabs: true });
  expect([accessSent(h.socket), accessSent(two)]).toEqual([
    [MINE_ON],
    [OFFICE_ON],
  ]);
  expect((await h.ui({ action: "state", office: TWO })).access).toEqual(
    OFFICE_ON,
  );
  await h.ui({ action: "access", office: TWO, access: MEMBERS_ON });
  await settle();
  expect([h.local.get(ACCESS), h.local.get(TWO_ACCESS)]).toEqual([
    MINE_ON,
    MEMBERS_ON,
  ]);
  expect([accessSent(h.socket), accessSent(two)]).toEqual([
    [MINE_ON],
    [OFFICE_ON, MEMBERS_ON],
  ]);
  const pending = h.ui({ action: "unpair", office: TWO, generation: "two-1" });
  await settle();
  expect(two.sent.at(-1)).toEqual({ kind: "unpair", generation: "two-1" });
  expect(h.socket.sent.some((m) => m.kind === "unpair")).toBe(false);
  two.receive({ kind: "unpaired", generation: "two-1" });
  await pending;
  await settle();
  expect({
    two: h.local.has(TWO_CONNECTION),
    twoAccess: h.local.has(TWO_ACCESS),
    access: h.local.get(ACCESS),
    credential: h.config()?.credential,
  }).toEqual({
    two: false,
    twoAccess: false,
    access: MINE_ON,
    credential: "fixture",
  });
  expect(h.socket.readyState).toBe(1);
  expect((await h.ui({ action: "state", office: undefined })).offices).toEqual([
    { office: OFFICE, state: "connected" },
  ]);
});

test("a pairing to a new office adds it; a pairing to a paired office replaces only that office", async () => {
  const h = await harness(false, true, {
    access: true,
    agentTabs: true,
    local: new Map([[ACCESS, MINE_ON]]),
  });
  const code = "b".repeat(43);
  await h.ui({ action: "pair", office: TWO, code });
  await settle();
  expect(h.local.get(TWO_CONNECTION)).toEqual({ url: TWO_URL, code });
  expect([h.config()?.credential, h.local.get(ACCESS)]).toEqual([
    "fixture",
    MINE_ON,
  ]);
  expect(h.socket.readyState).toBe(1);
  for (let i = 0; i < 100 && !twoSockets(h).length; i++) await settle();
  const ws = twoSockets(h)[0];
  ws.onopen?.();
  expect(ws.sent.at(-1)).toMatchObject({ kind: "hello", code });
  // The credential of another office stays out of it.
  expect(ws.sent.at(-1)).not.toHaveProperty("previous");
  ws.receive({ kind: "paired", version: 4, credential: "issued-two" });
  await settle();
  expect(h.local.get(TWO_CONNECTION)).toEqual({
    url: TWO_URL,
    credential: "issued-two",
  });
  // The save of its own credential does not reopen the office.
  expect([twoSockets(h).length, ws.readyState]).toEqual([1, 1]);
  // A new pairing of the fixture office replaces its record and socket only.
  await h.ui({ action: "pair", office: OFFICE, code: "c".repeat(43) });
  await settle();
  expect(h.config()).toEqual({
    url: "ws://127.0.0.1/browser-extension/ws",
    code: "c".repeat(43),
    previous: "fixture",
  });
  expect(h.socket.readyState).toBe(3);
  expect(h.local.has(ACCESS)).toBe(false);
  expect([ws.readyState, h.local.get(TWO_CONNECTION)]).toEqual([
    1,
    { url: TWO_URL, credential: "issued-two" },
  ]);
});

// Task 3f42f02e: the office renews the browser's row when the extension
// proves which one it was.
const PAIR_URL = "ws://127.0.0.1/browser-extension/ws";
// Pairs the fixture office with the code; the socket it opens says hello.
async function pairAgain(h: Harness, code: string) {
  const before = h.sockets.length;
  await h.ui({ action: "pair", office: OFFICE, code });
  for (let i = 0; i < 100 && h.sockets.length === before; i++) await settle();
  if (h.sockets.length !== before + 1)
    throw new Error("The pairing opened no socket");
  const ws = h.sockets.at(-1)!;
  ws.onopen?.();
  return ws;
}
const [CODE_1, CODE_2, CODE_3] = ["b", "c", "d"].map((c) => c.repeat(43));

test("a new pairing sends the office the credential it held, from a blocked, disabled or unknown record too, and through a refused code, until one is paired", async () => {
  for (const flags of [
    { blocked: true },
    { disabled: true },
    { disabled: true, unknown: true },
  ]) {
    const h = await harness();
    h.local.set(CONNECTION, { ...h.config(), ...flags });
    const first = await pairAgain(h, CODE_1);
    expect(first.sent).toMatchObject([
      { kind: "hello", code: CODE_1, previous: "fixture" },
    ]);
    expect(first.sent[0]).not.toHaveProperty("credential");
    first.receive({ kind: "refused" });
    await settle();
    expect(h.config()?.blocked).toBe(true);
    const second = await pairAgain(h, CODE_2);
    expect(second.sent).toMatchObject([
      { kind: "hello", code: CODE_2, previous: "fixture" },
    ]);
    second.receive({ kind: "paired", version: 4, credential: "issued" });
    await settle();
    expect(h.config()).toEqual({ url: PAIR_URL, credential: "issued" });
    const third = await pairAgain(h, CODE_3);
    expect(third.sent).toMatchObject([
      { kind: "hello", code: CODE_3, previous: "issued" },
    ]);
  }
});

test("a refusal on the connection that paired keeps the credential it got", async () => {
  const h = await harness();
  const ws = await pairAgain(h, CODE_1);
  ws.receive({ kind: "paired", version: 4, credential: "issued" });
  await settle();
  ws.receive({ kind: "refused" });
  await settle();
  expect(h.config()).toEqual({
    url: PAIR_URL,
    credential: "issued",
    blocked: true,
  });
});

test("a refusal of the connection before a new pairing does not write over the new code", async () => {
  // While Chrome has not told the worker of the new record yet.
  const h = await harness();
  const record = (code: string) => ({
    url: PAIR_URL,
    code,
    previous: "fixture",
  });
  const tell = h.holdChanges();
  await h.ui({ action: "pair", office: OFFICE, code: CODE_1 });
  h.socket.receive({ kind: "refused" });
  h.socket.onclose?.({ code: 4003 });
  await settle();
  expect(h.config()).toEqual(record(CODE_1));
  const before = h.sockets.length;
  tell();
  for (let i = 0; i < 100 && h.sockets.length === before; i++) await settle();
  const ws = h.sockets.at(-1)!;
  ws.onopen?.();
  expect(ws.sent).toMatchObject([{ kind: "hello", code: CODE_1 }]);
  // The refused frame came, and the close with 4003 only after the member
  // paired again.
  ws.receive({ kind: "refused" });
  await settle();
  expect(h.config()?.blocked).toBe(true);
  const next = await pairAgain(h, CODE_2);
  ws.onclose?.({ code: 4003 });
  await settle();
  expect(h.config()).toEqual(record(CODE_2));
  expect(next.readyState).toBe(1);
});

test("the same code sent again while the office is away connects at once", async () => {
  const h = await harness();
  const first = await pairAgain(h, CODE_1);
  first.close();
  await settle();
  const record = h.config();
  const second = await pairAgain(h, CODE_1);
  expect(h.config()).toEqual(record);
  expect(second.sent).toMatchObject([
    { kind: "hello", code: CODE_1, previous: "fixture" },
  ]);
});

test("a pairing that cannot be stored leaves the office connected with its old record", async () => {
  const h = await harness();
  const record = h.config();
  h.failConnectionWrite();
  expect(
    await h.ui({ action: "pair", office: OFFICE, code: CODE_1 }),
  ).toHaveProperty("error");
  for (let i = 0; i < 100 && h.sockets.at(-1)!.readyState !== 1; i++)
    await settle();
  expect(h.config()).toEqual(record);
  const ws = h.sockets.at(-1)!;
  expect(ws.readyState).toBe(1);
  ws.onopen?.();
  expect(ws.sent.find((m) => m.kind === "hello")).toMatchObject({
    credential: "fixture",
  });
});

test("a popup command with no office answers for the office that holds the popup's tab, else the last office named; one that names an unpaired office fails; Share goes to the named office", async () => {
  const h = await harness(false, true, {
    local: bothPaired(),
    ready: { share: true },
  });
  const two = await readyTwo(h, { share: true });
  const pick = async (office?: string) => {
    const s = await h.ui({ action: "state", office });
    return [s.office, s.generation];
  };
  expect(await pick(TWO)).toEqual([TWO, "two-1"]);
  // Tab 7 is held by no office: the last office named.
  expect(await pick()).toEqual([TWO, "two-1"]);
  await onOffer(h);
  // The fixture office holds tab 7: it wins over the last office named.
  expect(await pick(TWO)).toEqual([TWO, "two-1"]);
  expect(await pick()).toEqual([OFFICE, "generation-1"]);
  const THREE = "https://three.example";
  expect(
    (await h.ui({ action: "access", office: THREE, access: MINE_ON })).error,
  ).toBeDefined();
  expect(
    (await h.ui({ action: "disconnect", office: THREE })).error,
  ).toBeDefined();
  expect(
    [...h.local.keys()].filter((key) => key.includes("three.example")),
  ).toEqual([]);
  // Share.
  const reply = h.ui({ ...SHARE, office: TWO });
  await settle();
  const frame = two.sent.findLast((m) => m.kind === "share");
  expect(frame).toMatchObject({ kind: "share", agentId: "a" });
  expect(h.socket.sent.filter((m) => m.kind === "share")).toEqual([]);
  two.receive({ kind: "shareResult", generation: "two-1", id: frame!.id });
  expect((await reply).shareResult).toBe("sent");
});
