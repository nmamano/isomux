// The tabs agents open through the extension: the access setting, the Agents
// window, and when such a tab stays open or closes.

import { beforeAll, test, expect } from "bun:test";
import { fields, type Fields } from "../shared/browser-extension-protocol";
import {
  ACCESS,
  type Harness,
  MEMBERS_ON,
  MINE_ON,
  OFFICE_ON,
  ON_ALL,
  OPENED,
  SHARED,
  accessSent,
  agentTabs,
  buildWorker,
  detachCauses,
  harness,
  listed,
  offers,
  onOffer,
  opened,
  restart,
  result,
  settle,
  stillOpen,
  tabOf,
} from "./background-fixture.ts";

beforeAll(buildWorker);

// The member's access setting (task 7355640c), as the extension stores it.
const MINE_OFF = { agents: "mine", members: [], openTabs: false };

type AgentTabsSetting = "all" | "office" | null;

const ON_OFFICE = () => new Map<string, unknown>([[ACCESS, OFFICE_ON]]);

// An office from before the access setting: it takes agent tabs only.
async function olderOffice(local = ON_ALL()) {
  return harness(false, true, {
    offerResume: true,
    officeScope: true,
    agentTabs: true,
    local,
  });
}

const agentTabsSent = (ws: { sent: Fields[] }) =>
  ws.sent.filter((m) => m.kind === "agentTabs").map((m) => m.scope);

// The last autoDiscardable the extension set on a tab: an open sets false, so
// Chrome does not discard the agent's tab; a kept tab gets true back.
const discardable = (h: Harness, tabId: number) =>
  h.tabUpdates
    .filter((u) => u.tabId === tabId && "autoDiscardable" in u.options)
    .at(-1)?.options.autoDiscardable;

test("the access setting is kept, sent to an office that takes it, and does not reconnect; an office that takes neither access nor agent tabs gets nothing", async () => {
  const old = await harness(false, true, {
    offerResume: true,
    officeScope: true,
  });
  expect((await old.ui({ action: "state" })).sharedAccess).toBeFalsy();
  // The member can still choose; it is kept, and nothing goes out.
  expect(
    (await old.ui({ action: "access", access: MEMBERS_ON })).error,
  ).toBeUndefined();
  await settle();
  expect(old.local.get(ACCESS)).toEqual(MEMBERS_ON);
  expect([...accessSent(old.socket), ...agentTabsSent(old.socket)]).toEqual([]);

  const h = await agentTabs(new Map());
  await settle();
  const first = await h.ui({ action: "state" });
  expect([first.sharedAccess, first.access]).toEqual([true, MINE_OFF]);
  expect(accessSent(h.socket)).toEqual([MINE_OFF]);
  // The office lists the members to pick.
  h.socket.receive({
    kind: "metadata",
    generation: "generation-1",
    member: { id: "m", name: "Member" },
    agents: [],
    members: [{ id: "bob", name: "Bob" }],
    assignments: [],
  });
  await settle();
  expect((await h.ui({ action: "state" })).members).toEqual([
    { id: "bob", name: "Bob" },
  ]);
  const sockets = h.sockets.length;
  await h.ui({ action: "access", access: MEMBERS_ON });
  await settle();
  expect(h.local.get(ACCESS)).toEqual(MEMBERS_ON);
  expect((await h.ui({ action: "state" })).access).toEqual(MEMBERS_ON);
  // An invalid setting changes nothing.
  expect(
    (
      await h.ui({
        action: "access",
        access: { agents: "everyone", members: [], openTabs: true },
      })
    ).error,
  ).toBeDefined();
  expect(h.local.get(ACCESS)).toEqual(MEMBERS_ON);
  expect(accessSent(h.socket)).toEqual([MINE_OFF, MEMBERS_ON]);
  // An office that takes access gets no agent tabs message.
  expect(agentTabsSent(h.socket)).toEqual([]);
  expect(h.sockets).toHaveLength(sockets);
  expect(h.socket.readyState).toBe(1);

  // A new worker with the stored setting sends it after ready.
  const kept = await agentTabs(new Map([[ACCESS, MEMBERS_ON]]));
  await settle();
  expect(accessSent(kept.socket)).toEqual([MEMBERS_ON]);
});

test("a stored agent tabs setting from an earlier version becomes the access setting, and an invalid stored setting is My agents with tabs off", async () => {
  const rows: Array<[string, Map<string, unknown>, Fields]> = [
    [
      "Only my agents",
      new Map([["agentTabs", { scope: "all" }]]),
      { agents: "mine", members: [], openTabs: true },
    ],
    [
      "All agents",
      new Map([["agentTabs", { scope: "office" }]]),
      { agents: "office", members: [], openTabs: true },
    ],
    [
      "invalid access",
      new Map([[ACCESS, { agents: "everyone", members: [], openTabs: true }]]),
      MINE_OFF,
    ],
  ];
  for (const [name, local, access] of rows) {
    // An agent tabs setting is from 0.8.x, which stored one connection.
    const legacy = local.has("agentTabs");
    const h = await agentTabs(local, { legacy });
    await settle();
    expect({ name, sent: accessSent(h.socket) }).toEqual({
      name,
      sent: [access],
    });
    expect({ name, state: (await h.ui({ action: "state" })).access }).toEqual({
      name,
      state: access,
    });
    expect({ name, old: h.local.has("agentTabs") }).toEqual({
      name,
      old: false,
    });
    // The setting moved to its office's key (task 811ed3de).
    if (legacy)
      expect({ name, stored: h.local.get(ACCESS) }).toEqual({
        name,
        stored: access,
      });
  }
});

test("the popup's offer is shared on an office that takes access, else the narrower old scope; it never expires, and the stored setting stays", async () => {
  // [name, ready, stored access, offer scope, agent tabs message]
  const rows: Array<
    [string, Fields, Fields, Fields, AgentTabsSetting | undefined]
  > = [
    [
      "access",
      { access: true, agentTabs: true },
      MEMBERS_ON,
      SHARED,
      undefined,
    ],
    [
      "access, office",
      { access: true, agentTabs: true },
      OFFICE_ON,
      SHARED,
      undefined,
    ],
    ["older, mine", { agentTabs: true }, MINE_ON, { kind: "all" }, "all"],
    ["older, members", { agentTabs: true }, MEMBERS_ON, { kind: "all" }, "all"],
    [
      "older, office",
      { agentTabs: true },
      OFFICE_ON,
      { kind: "office" },
      "office",
    ],
    [
      "older, office, tabs off",
      { agentTabs: true },
      { ...OFFICE_ON, openTabs: false },
      { kind: "office" },
      null,
    ],
    // An office that takes neither All agents offers nor agent tabs.
    ["oldest, office", {}, OFFICE_ON, { kind: "all" }, undefined],
  ];
  for (const [name, ready, access, scope, legacy] of rows) {
    const h = await harness(true, true, {
      offerResume: true,
      officeScope: name !== "oldest, office",
      ...ready,
      local: new Map([[ACCESS, access]]),
    });
    await settle();
    expect({ name, legacy: agentTabsSent(h.socket) }).toEqual({
      name,
      legacy: legacy === undefined ? [] : [legacy],
    });
    expect({ name, error: (await h.offer()).error }).toEqual({
      name,
      error: undefined,
    });
    const offer = h.socket.sent.findLast((m) => m.kind === "offer");
    expect({
      name,
      scope: offer?.scope,
      minutes: offer?.durationMinutes,
    }).toEqual({ name, scope, minutes: 0 });
    expect({ name, stored: h.local.get(ACCESS) }).toEqual({
      name,
      stored: access,
    });
    h.socket.close();
  }
  // A change on an older office goes out as the old setting.
  const h = await olderOffice(ON_ALL());
  await settle();
  await h.ui({ action: "access", access: OFFICE_ON });
  await h.ui({ action: "access", access: { ...OFFICE_ON, openTabs: false } });
  await settle();
  expect(agentTabsSent(h.socket)).toEqual(["all", "office", null]);
  expect(accessSent(h.socket)).toEqual([]);
});

test("open makes an about:blank tab in one unfocused Agents window, kept from discard, and answers its target; the next open uses the same window", async () => {
  const h = await agentTabs();
  const first = await opened(h, 5);
  expect(h.createdWindows).toHaveLength(1);
  expect(h.createdWindows[0].focused).toBe(false);
  expect(h.calls).toContain("attach");
  expect(fields(result(h.socket, 5)!.result).targetInfo).toMatchObject({
    type: "page",
    url: "about:blank",
  });
  const second = await opened(h, 6);
  expect(h.createdWindows).toHaveLength(1);
  const [window] = [...h.windows.keys()];
  // The Agents window holds the agents' tabs and nothing else.
  expect(
    [...h.madeTabs.values()].map((t) => [t.id, t.windowId]).sort(),
  ).toEqual(
    [
      [first.tabId, window],
      [second.tabId, window],
    ].sort(),
  );
  for (const { tabId } of [first, second])
    expect(
      h.tabUpdates.some(
        (u) => u.tabId === tabId && u.options.autoDiscardable === false,
      ),
    ).toBe(true);
  // The popup lists each one as the agent's tab.
  const rows = (await h.ui({ action: "state" })).assignments as Fields[];
  expect(
    rows.map((r) => [r.id, r.phase, (r.scope as Fields).kind]).sort(),
  ).toEqual(
    [
      [first.assignment, "on", "opened"],
      [second.assignment, "on", "opened"],
    ].sort(),
  );
});

test("an open for another member's agent shows that agent and its manager in the popup", async () => {
  const h = await agentTabs(ON_OFFICE());
  const { assignment } = await opened(h, 5, {
    agentId: "visitor",
    agentName: "Visitor",
    managerName: "Bob",
    scope: { kind: "opened", agentId: "visitor", via: "office" },
  });
  const row = ((await h.ui({ action: "state" })).assignments as Fields[]).find(
    (a) => a.id === assignment,
  );
  expect(row).toMatchObject({
    agent: { name: "Visitor" },
    manager: { name: "Bob" },
  });
});

test("open is refused with agent_tabs_off, and makes no tab, when the setting is off or does not reach the agent", async () => {
  const cases: Array<[string, () => Promise<Harness>, Fields]> = [
    ["off", () => agentTabs(new Map()), OPENED],
    [
      "older office, Only my agents, via All agents",
      () => olderOffice(ON_ALL()),
      { ...OPENED, via: "office" },
    ],
  ];
  for (const [name, start, scope] of cases) {
    const h = await start();
    h.open(5, crypto.randomUUID(), { agentId: "a", agentName: "Agent", scope });
    await settle();
    await settle();
    expect({ name, answer: result(h.socket, 5) }).toMatchObject({
      name,
      answer: { error: expect.anything(), reason: "agent_tabs_off" },
    });
    expect({
      name,
      windows: h.createdWindows.length,
      tabs: h.madeTabs.size,
    }).toEqual({ name, windows: 0, tabs: 0 });
    expect({ name, attached: h.calls.includes("attach") }).toEqual({
      name,
      attached: false,
    });
  }
  // The enabling case: the same open with the setting on succeeds.
  const h = await agentTabs();
  await opened(h, 5);
});

test("two opens at once with no Agents window make one window", async () => {
  const h = await agentTabs();
  const finish = h.delayWindow();
  const a = crypto.randomUUID();
  const b = crypto.randomUUID();
  h.open(5, a);
  await settle();
  h.open(6, b);
  await settle();
  finish();
  for (let i = 0; i < 5; i++) await settle();
  expect(result(h.socket, 5)?.error).toBeUndefined();
  expect(result(h.socket, 6)?.error).toBeUndefined();
  expect(h.createdWindows).toHaveLength(1);
  expect(new Set([...h.madeTabs.values()].map((t) => t.windowId)).size).toBe(1);
  expect(h.madeTabs.size).toBe(2);
});

test("after the member closes the Agents window, the next open makes a new one", async () => {
  const h = await agentTabs();
  const first = await opened(h, 5);
  const [window] = [...h.windows.keys()];
  h.closeWindow(window);
  h.debuggerDetached("target_closed", first.tabId);
  for (let i = 0; i < 5; i++) await settle();
  const second = await opened(h, 6);
  expect(h.createdWindows).toHaveLength(2);
  expect(h.madeTabs.get(second.tabId)?.windowId).not.toBe(window);
});

// The member's window that a new Agents window takes its size from.
const MEMBER_WINDOW = {
  id: 3,
  focused: true,
  state: "normal",
  left: 30,
  top: 40,
  width: 1500,
  height: 900,
};
const boundsOf = (options: Record<string, unknown>) =>
  Object.fromEntries(
    (["left", "top", "width", "height"] as const)
      .filter((key) => key in options)
      .map((key) => [key, options[key]]),
  );
const windowUpdates = (h: Harness) =>
  h.windowCalls.filter((c) => c.call === "update").map((c) => c.arg);

test("a new Agents window takes the bounds of the member's last focused normal window, also a maximized one, and opens unfocused as a normal window; an open into it reads no window", async () => {
  const cases: Array<[string, typeof MEMBER_WINDOW]> = [
    ["normal", MEMBER_WINDOW],
    [
      "maximized",
      {
        ...MEMBER_WINDOW,
        state: "maximized",
        left: -8,
        top: -8,
        width: 1936,
        height: 1056,
      },
    ],
  ];
  for (const [name, window] of cases) {
    const h = await agentTabs();
    h.lastFocused(window);
    await opened(h, 5);
    expect({
      name,
      asked: h.windowCalls
        .filter((c) => c.call === "getLastFocused")
        .map((c) => c.arg),
    }).toEqual({
      name,
      asked: [expect.objectContaining({ windowTypes: ["normal"] })],
    });
    expect({ name, created: h.createdWindows.length }).toEqual({
      name,
      created: 1,
    });
    const made = h.createdWindows[0];
    expect({
      name,
      bounds: boundsOf(made),
      focused: made.focused,
      state: made.state ?? "normal",
    }).toEqual({
      name,
      bounds: {
        left: window.left,
        top: window.top,
        width: window.width,
        height: window.height,
      },
      focused: false,
      state: "normal",
    });
    // The next open uses that window and reads, sizes and focuses none.
    const before = h.windowCalls.length;
    await opened(h, 6);
    expect({ name, calls: h.windowCalls.slice(before) }).toEqual({
      name,
      calls: [],
    });
    h.socket.close();
  }
});

test("without a usable last focused window, a new Agents window gets a usable default size and no position", async () => {
  const cases: Array<[string, Record<string, unknown> | null]> = [
    ["none", null],
    // Windows reports a minimized window at -32000 with the size of its
    // taskbar button.
    [
      "minimized",
      {
        ...MEMBER_WINDOW,
        focused: false,
        state: "minimized",
        left: -32000,
        top: -32000,
        width: 160,
        height: 28,
      },
    ],
    ["fullscreen", { ...MEMBER_WINDOW, state: "fullscreen" }],
    ["no size", { id: 3, focused: true, state: "normal", left: 30, top: 40 }],
  ];
  for (const [name, window] of cases) {
    const h = await agentTabs();
    h.lastFocused(window);
    await opened(h, 5);
    expect({ name, created: h.createdWindows.length }).toEqual({
      name,
      created: 1,
    });
    const made = h.createdWindows[0];
    const { width, height } = made as { width?: number; height?: number };
    expect({
      name,
      position: [made.left, made.top],
      usable:
        Number.isInteger(width) &&
        width! >= 800 &&
        Number.isInteger(height) &&
        height! >= 600,
      focused: made.focused,
      state: made.state ?? "normal",
    }).toEqual({
      name,
      position: [undefined, undefined],
      usable: true,
      focused: false,
      state: "normal",
    });
    h.socket.close();
  }
});

test("the member's window is focused again after a new Agents window is made when it had focus; an unfocused one or none is left alone, and a refused focus does not fail the open", async () => {
  const focused = await agentTabs();
  focused.lastFocused(MEMBER_WINDOW);
  await opened(focused, 5);
  expect(
    focused.windowCalls.map((c) => (c.call === "update" ? c : c.call)),
  ).toEqual([
    "getLastFocused",
    "create",
    "made",
    { call: "update", arg: { id: MEMBER_WINDOW.id, focused: true } },
  ]);
  focused.socket.close();
  // Chrome was not the focused app, or had no normal window.
  for (const [name, window] of [
    ["unfocused", { ...MEMBER_WINDOW, focused: false }],
    ["none", null],
  ] as const) {
    const h = await agentTabs();
    h.lastFocused(window);
    await opened(h, 5);
    expect({ name, created: h.createdWindows.length }).toEqual({
      name,
      created: 1,
    });
    expect({ name, updates: windowUpdates(h) }).toEqual({ name, updates: [] });
    h.socket.close();
  }
  const refused = await agentTabs();
  refused.lastFocused(MEMBER_WINDOW);
  refused.refuseUpdate();
  const { tabId } = await opened(refused, 5);
  expect(windowUpdates(refused)).toHaveLength(1);
  expect(stillOpen(refused, tabId)).toBe(true);
  expect(refused.calls).toContain("attach");
});

// Each create as "placed" (a position), "sized" (a size alone) or "plain".
const createKinds = (h: Harness) =>
  h.createdWindows.map((options) =>
    "left" in options || "top" in options
      ? "placed"
      : "width" in options || "height" in options
        ? "sized"
        : "plain",
  );

test("when Chrome refuses the bounds, the Agents window is made again with the size alone, then without bounds, and the open answers; the member's window is focused again and the next open uses that window", async () => {
  // Chrome refuses a position mostly off screen (a monitor that is gone), and
  // can also refuse a size larger than the screen. A plain create on Windows
  // can give a strip, so the size alone comes first. The default size has no
  // position, so it is not tried twice.
  for (const [name, window, refuse, kinds] of [
    ["position refused", MEMBER_WINDOW, "placed", ["placed", "sized"]],
    ["size refused", MEMBER_WINDOW, "all", ["placed", "sized", "plain"]],
    ["default size refused", null, "all", ["sized", "plain"]],
  ] as const) {
    const h = await agentTabs();
    h.lastFocused(window);
    h.refuseBounds(refuse);
    const first = await opened(h, 5);
    expect({
      name,
      kinds: createKinds(h),
      focused: h.createdWindows.map((options) => options.focused),
    }).toEqual({ name, kinds: [...kinds], focused: kinds.map(() => false) });
    // The size alone after a refused position is the member's size.
    if (window)
      expect({ name, sized: boundsOf(h.createdWindows[1]) }).toEqual({
        name,
        sized: { width: window.width, height: window.height },
      });
    expect({ name, updates: windowUpdates(h) }).toEqual({
      name,
      updates: window ? [{ id: window.id, focused: true }] : [],
    });
    const second = await opened(h, 6);
    expect({ name, created: h.createdWindows.length }).toEqual({
      name,
      created: kinds.length,
    });
    expect({
      name,
      same: h.madeTabs.get(second.tabId)?.windowId,
    }).toEqual({ name, same: h.madeTabs.get(first.tabId)?.windowId });
    h.socket.close();
  }
});

test("Open their own tabs off ends the agents' access to their tabs and leaves the tabs open as plain tabs; the member's offered tab stays offered", async () => {
  const h = await agentTabs(ON_OFFICE());
  const own = await onOffer(h);
  const mine = await opened(h, 5);
  const visitor = await opened(h, 6, {
    agentId: "visitor",
    agentName: "Visitor",
    scope: { kind: "opened", agentId: "visitor", via: "office" },
  });
  // The enabling state: the open kept both tabs from discard.
  expect([mine, visitor].map((t) => discardable(h, t.tabId))).toEqual([
    false,
    false,
  ]);
  await h.ui({ action: "access", access: { ...OFFICE_ON, openTabs: false } });
  for (let i = 0; i < 3; i++) await settle();
  expect(detachCauses(h).sort()).toEqual(
    [
      [mine.assignment, "off"],
      [visitor.assignment, "off"],
    ].sort(),
  );
  expect(h.removedTabs).toEqual([]);
  expect([mine, visitor].map((t) => stillOpen(h, t.tabId))).toEqual([
    true,
    true,
  ]);
  expect([mine, visitor].map((t) => discardable(h, t.tabId))).toEqual([
    true,
    true,
  ]);
  expect(await listed(h)).toEqual([{ id: own, phase: "on" }]);
});

test("Open their own tabs off while the office is away forgets the opened tab's resume and leaves the tab open", async () => {
  const h = await agentTabs();
  const { assignment, tabId } = await opened(h, 5);
  h.socket.close();
  await settle();
  // The enabling state: the tab waits to resume, still kept from discard.
  expect(await listed(h)).toEqual([{ id: assignment, phase: "offering" }]);
  expect(discardable(h, tabId)).toBe(false);
  await h.ui({ action: "access", access: MINE_OFF });
  for (let i = 0; i < 3; i++) await settle();
  expect(await listed(h)).toEqual([]);
  expect(stillOpen(h, tabId)).toBe(true);
  expect(discardable(h, tabId)).toBe(true);
});

test("on an older office, narrowing to My agents ends only the tabs opened via All agents, and leaves them open", async () => {
  const h = await olderOffice(ON_OFFICE());
  const mine = await opened(h, 5);
  const visitor = await opened(h, 6, {
    agentId: "visitor",
    agentName: "Visitor",
    scope: { kind: "opened", agentId: "visitor", via: "office" },
  });
  await h.ui({ action: "access", access: MINE_ON });
  for (let i = 0; i < 3; i++) await settle();
  expect(detachCauses(h)).toEqual([[visitor.assignment, "off"]]);
  expect(h.removedTabs).toEqual([]);
  expect(stillOpen(h, visitor.tabId)).toBe(true);
  expect(await listed(h)).toEqual([{ id: mine.assignment, phase: "on" }]);
});

test("Off while an open waits for its attach leaves no tab", async () => {
  const h = await agentTabs();
  const release = h.delayPopup("attach");
  h.open(5, crypto.randomUUID());
  for (let i = 0; i < 3; i++) await settle();
  // The enabling state: the tab exists and its attach waits.
  expect(h.madeTabs.size).toBe(1);
  await h.ui({ action: "access", access: MINE_OFF });
  await settle();
  release();
  for (let i = 0; i < 5; i++) await settle();
  expect(result(h.socket, 5)?.error).toBeDefined();
  expect(h.madeTabs.size).toBe(0);
  expect(await listed(h)).toEqual([]);
});

test("the office's detach ends an opened tab's access and leaves the tab open when it says close:false; with close, or from an older office with no params, it closes the tab; the member's offer is never closed", async () => {
  const h = await agentTabs();
  const kept = await opened(h, 5);
  h.command(20, "detach", { close: false });
  for (let i = 0; i < 3; i++) await settle();
  expect(detachCauses(h)).toEqual([[kept.assignment, "office"]]);
  expect(await listed(h)).toEqual([]);
  expect(h.removedTabs).toEqual([]);
  expect(stillOpen(h, kept.tabId)).toBe(true);
  expect(discardable(h, kept.tabId)).toBe(true);

  // The agent's own close.
  const closed = await opened(h, 6);
  h.command(21, "detach", { close: true });
  for (let i = 0; i < 3; i++) await settle();
  expect(h.removedTabs).toEqual([closed.tabId]);

  // An office from before close: every detach closes, as it did.
  const older = await opened(h, 7);
  h.command(22, "detach");
  for (let i = 0; i < 3; i++) await settle();
  expect(h.removedTabs).toEqual([closed.tabId, older.tabId]);

  // The member's own offer: the office's detach ends control only.
  await onOffer(h);
  h.command(23, "detach", { close: true });
  for (let i = 0; i < 3; i++) await settle();
  expect(h.removedTabs).not.toContain(7);
});

test("a tab whose open has not finished closes when the office ends it, also with close:false", async () => {
  const h = await agentTabs();
  const release = h.delayPopup("attach");
  h.open(7, crypto.randomUUID());
  for (let i = 0; i < 3; i++) await settle();
  // The enabling state: the tab exists and its attach waits.
  expect(h.madeTabs.size).toBe(1);
  h.command(21, "detach", { close: false });
  await settle();
  release();
  for (let i = 0; i < 5; i++) await settle();
  expect(h.madeTabs.size).toBe(0);
  expect(await listed(h)).toEqual([]);

  // The attach answered, but the office has not accepted the open yet: its
  // detach, or its refusal, closes the tab.
  for (const end of ["detach", "refusal"] as const) {
    const g = await agentTabs();
    const id = crypto.randomUUID();
    g.open(8, id);
    for (let i = 0; i < 3; i++) await settle();
    // The enabling state: the open answered, and the tab waits for offered.
    expect({ end, answered: !!result(g.socket, 8) }).toEqual({
      end,
      answered: true,
    });
    expect({ end, rows: await listed(g) }).toEqual({
      end,
      rows: [{ id, phase: "offering" }],
    });
    if (end === "detach") g.command(20, "detach", { close: false });
    else
      g.socket.receive({
        kind: "offered",
        generation: "generation-1",
        assignment: id,
        error: true,
      });
    for (let i = 0; i < 5; i++) await settle();
    expect({ end, tabs: g.madeTabs.size }).toEqual({ end, tabs: 0 });
  }
});

test("the popup's Off ends the agent's access and leaves its opened tab open; Close tab closes the tab and the pages its sites opened", async () => {
  const h = await agentTabs();
  const off = await opened(h, 5);
  const stopped = await h.ui({
    action: "stop",
    generation: "generation-1",
    assignment: off.assignment,
  });
  for (let i = 0; i < 3; i++) await settle();
  expect(stopped.error).toBeUndefined();
  expect(detachCauses(h)).toEqual([[off.assignment, "off"]]);
  expect(await listed(h)).toEqual([]);
  expect(h.removedTabs).toEqual([]);
  expect(stillOpen(h, off.tabId)).toBe(true);
  expect(discardable(h, off.tabId)).toBe(true);

  const closed = await opened(h, 6);
  // A page that the tab's site opened, which the agent controls with it.
  h.navigation(closed.tabId, 300);
  for (let i = 0; i < 3; i++) await settle();
  const answer = await h.ui({
    action: "close",
    generation: "generation-1",
    assignment: closed.assignment,
  });
  for (let i = 0; i < 3; i++) await settle();
  expect(answer.error).toBeUndefined();
  expect(detachCauses(h).map(([id]) => id)).toContain(closed.assignment);
  // The enabling state: the popup page was the agent's, so its debugger
  // session ended with the tab.
  expect(h.detachedTabs).toContain(300);
  expect([...h.removedTabs].sort()).toEqual([closed.tabId, 300].sort());
  expect(await listed(h)).toEqual([]);
});

test("a close that comes while an Off still detaches the tab closes it: the popup's Close tab, or the agent's own close", async () => {
  const h = await agentTabs();
  for (const via of ["popup", "agent"] as const) {
    const tab = await opened(h, via === "popup" ? 5 : 6);
    const held = h.delayDetach(tab.tabId);
    const stopped = h.ui({
      action: "stop",
      generation: "generation-1",
      assignment: tab.assignment,
    });
    for (let i = 0; i < 3; i++) await settle();
    // The enabling state: the Off waits on the detach, and the popup still
    // lists the tab.
    expect({ via, reached: held.reached() }).toEqual({ via, reached: true });
    expect({ via, rows: await listed(h) }).toEqual({
      via,
      rows: [{ id: tab.assignment, phase: "revoking" }],
    });
    const closing =
      via === "popup"
        ? h.ui({
            action: "close",
            generation: "generation-1",
            assignment: tab.assignment,
          })
        : h.command(30, "detach", { close: true });
    await settle();
    held.finish();
    await stopped;
    await closing;
    for (let i = 0; i < 3; i++) await settle();
    expect({ via, closed: h.removedTabs.includes(tab.tabId) }).toEqual({
      via,
      closed: true,
    });
  }
});

test("a connection loss keeps an opened tab, and it resumes after the access setting, with no deadline and no origin", async () => {
  const h = await agentTabs();
  const { assignment, tabId } = await opened(h, 5);
  const ws = await restart(h, 2, true, { agentTabs: true, access: true });
  expect(h.removedTabs).toEqual([]);
  // It waits to resume: still kept from discard.
  expect(discardable(h, tabId)).toBe(false);
  const order = ws.sent.map((m) => m.kind);
  expect(order.indexOf("access")).toBeGreaterThanOrEqual(0);
  expect(order.indexOf("access")).toBeLessThan(order.indexOf("offer"));
  expect(offers(ws)).toEqual([
    {
      kind: "offer",
      generation: "generation-2",
      assignment,
      scope: OPENED,
      durationMinutes: 0,
      expiresAt: null,
    },
  ]);
  // The office refuses it: the tab stays open as the member's.
  ws.receive({
    kind: "offered",
    generation: "generation-2",
    assignment,
    error: true,
  });
  for (let i = 0; i < 3; i++) await settle();
  expect(await listed(h)).toEqual([]);
  expect(h.removedTabs).toEqual([]);
  expect(stillOpen(h, tabId)).toBe(true);
  expect(discardable(h, tabId)).toBe(true);
});

test("Off in the popup while the office is away forgets the opened tab's resume and leaves the tab open", async () => {
  const h = await agentTabs();
  const { assignment, tabId } = await opened(h, 5);
  h.socket.close();
  await settle();
  expect(await listed(h)).toEqual([{ id: assignment, phase: "offering" }]);
  await h.ui({ action: "stop", assignment });
  for (let i = 0; i < 3; i++) await settle();
  expect(await listed(h)).toEqual([]);
  expect(h.removedTabs).toEqual([]);
  expect(stillOpen(h, tabId)).toBe(true);
  expect(discardable(h, tabId)).toBe(true);
});

test("an office without agent tabs gets no opened tab to resume, and the tab stays open", async () => {
  const h = await agentTabs();
  const { tabId } = await opened(h, 5);
  const ws = await restart(h, 2, true);
  for (let i = 0; i < 3; i++) await settle();
  expect(offers(ws)).toEqual([]);
  expect([...agentTabsSent(ws), ...accessSent(ws)]).toEqual([]);
  expect(h.removedTabs).toEqual([]);
  expect(stillOpen(h, tabId)).toBe(true);
  expect(discardable(h, tabId)).toBe(true);
});

for (const end of ["Disconnect", "Disconnect while away", "a refusal"] as const)
  test(`${end} ends an opened tab's access and leaves the tab open`, async () => {
    const h = await agentTabs();
    const { tabId } = await opened(h, 5);
    if (end === "Disconnect while away") {
      h.socket.close();
      await settle();
    }
    if (end === "a refusal") h.socket.receive({ kind: "refused" });
    else await h.ui({ action: "disconnect" });
    for (let i = 0; i < 3; i++) await settle();
    expect(await listed(h)).toEqual([]);
    expect(h.removedTabs).toEqual([]);
    expect(stillOpen(h, tabId)).toBe(true);
    expect(discardable(h, tabId)).toBe(true);
  });

test("no extension update, Chrome update or Chrome start closes a tab; the opened tab list an earlier version kept is dropped", async () => {
  for (const reason of ["update", "chrome_update", "startup"] as const) {
    const local = ON_ALL();
    local.set("openedTabs", [{ tabId: 41, targetId: "kept-41" }]);
    const h = await agentTabs(local);
    // Tab 41 still shows the page target an earlier version kept.
    h.targets([
      { id: "kept-41", tabId: 41, type: "page" },
      { id: "owned", tabId: 7, type: "page" },
    ]);
    if (reason === "startup") h.startup();
    else h.installed(reason);
    for (let i = 0; i < 3; i++) await settle();
    expect({ reason, removed: h.removedTabs }).toEqual({ reason, removed: [] });
    expect({ reason, kept: h.local.has("openedTabs") }).toEqual({
      reason,
      kept: false,
    });
    // The setting itself stays.
    expect({ reason, setting: h.local.get(ACCESS) }).toEqual({
      reason,
      setting: MINE_ON,
    });
  }
});

test("unpair, a terminal refusal and a new pairing turn agent tabs off", async () => {
  const unpaired = await agentTabs();
  const pending = unpaired.ui({ action: "unpair", generation: "generation-1" });
  await settle();
  unpaired.socket.receive({ kind: "unpaired", generation: "generation-1" });
  await pending;
  expect(unpaired.local.has(ACCESS)).toBe(false);

  const refused = await agentTabs();
  refused.socket.receive({ kind: "refused" });
  await settle();
  expect(refused.local.has(ACCESS)).toBe(false);

  const paired = await agentTabs();
  await paired.ui({
    action: "pair",
    office: "http://127.0.0.1",
    code: "a".repeat(43),
  });
  await settle();
  const socket = paired.sockets.at(-1)!;
  socket.onopen?.();
  socket.receive({ kind: "paired", version: 4, credential: "issued" });
  await settle();
  expect(paired.local.has(ACCESS)).toBe(false);

  // The enabling case: a reconnect keeps it.
  const kept = await agentTabs();
  await kept.reconnect();
  expect(kept.local.get(ACCESS)).toEqual(MINE_ON);
});

// Task 09e2ea81: the office sets the access setting from an ask card's Apply
// (setAccess). The extension sets it only while its setting in force for that
// office still equals `from`, as the popup does, and answers setAccessResult;
// a set also tells the office the new value. A setAccess of an older
// generation, or with an invalid access, changes nothing.
const setAccessResults = (ws: { sent: Fields[] }) =>
  ws.sent
    .filter((m) => m.kind === "setAccessResult")
    .map(({ id, ok, error }) => ({ id, ok, ...(error ? { error } : {}) }));
test("the office's setAccess sets the access only while the setting in force equals from, and answers", async () => {
  const h = await agentTabs(new Map([[ACCESS, MINE_OFF]]));
  await settle();
  expect(accessSent(h.socket)).toEqual([MINE_OFF]);

  h.socket.receive({
    kind: "setAccess",
    generation: "generation-1",
    id: "s1",
    from: MINE_OFF,
    access: MEMBERS_ON,
  });
  await settle();
  await settle();
  expect(h.local.get(ACCESS)).toEqual(MEMBERS_ON);
  expect((await h.ui({ action: "state" })).access).toEqual(MEMBERS_ON);
  expect(setAccessResults(h.socket)).toEqual([{ id: "s1", ok: true }]);
  expect(accessSent(h.socket)).toEqual([MINE_OFF, MEMBERS_ON]);

  // The setting in force is no longer `from`: nothing changes.
  h.socket.receive({
    kind: "setAccess",
    generation: "generation-1",
    id: "s2",
    from: MINE_OFF,
    access: OFFICE_ON,
  });
  await settle();
  await settle();
  expect(h.local.get(ACCESS)).toEqual(MEMBERS_ON);
  expect(setAccessResults(h.socket)).toEqual([
    { id: "s1", ok: true },
    { id: "s2", ok: false, error: "changed" },
  ]);
  expect(accessSent(h.socket)).toEqual([MINE_OFF, MEMBERS_ON]);

  // An older generation, and an invalid access, change nothing.
  for (const frame of [
    { generation: "old", id: "s3", from: MEMBERS_ON, access: OFFICE_ON },
    {
      generation: "generation-1",
      id: "s4",
      from: MEMBERS_ON,
      access: { agents: "everyone", members: [], openTabs: true },
    },
  ])
    h.socket.receive({ kind: "setAccess", ...frame });
  await settle();
  await settle();
  expect(h.local.get(ACCESS)).toEqual(MEMBERS_ON);
  expect(
    setAccessResults(h.socket)
      .filter((r) => r.ok)
      .map((r) => r.id),
  ).toEqual(["s1"]);
  expect(accessSent(h.socket)).toEqual([MINE_OFF, MEMBERS_ON]);
});

test("a setAccess that narrows the setting ends the grants of the agent tabs it no longer allows and leaves the tabs open, as the popup does", async () => {
  const h = await agentTabs(new Map([[ACCESS, MINE_ON]]));
  await settle();
  const { assignment, tabId } = await opened(h, 7);
  expect(await tabOf(h, assignment)).toBe(tabId);
  h.socket.receive({
    kind: "setAccess",
    generation: "generation-1",
    id: "s1",
    from: MINE_ON,
    access: MINE_OFF,
  });
  for (let i = 0; i < 3; i++) await settle();
  expect(h.local.get(ACCESS)).toEqual(MINE_OFF);
  expect(setAccessResults(h.socket)).toEqual([{ id: "s1", ok: true }]);
  // The grant ends, and the tab stays as the member's plain tab.
  expect(await tabOf(h, assignment)).toBeUndefined();
  expect(stillOpen(h, tabId)).toBe(true);
});
