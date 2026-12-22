// The card of a browser-access ask (task 09e2ea81): the browser by name, each
// key the step sets with its value now and the value asked for, and who
// would get in. Apply sends the access the card shows as now ({from}), so
// the browser refuses a change over a value the member did not see; the card
// then reads the browser again. No Apply runs before the value is known, nor
// for a browser that is offline or gone. Only the ask's member reads their
// browsers and applies.
import { afterAll, afterEach, beforeEach, expect, it, jest } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { fireEvent, waitFor, act } = await import("@testing-library/react");
const { setApiShim, ApiError } = await import("../api.ts");
const { setShim, connect } = await import("../ws.ts");
const { memberAsk, mount, seeded } =
  await import("../test-support/ask-action-fixture.tsx");
type BrowserAccess =
  import("../../shared/browser-extension-protocol.ts").BrowserAccess;

setShim(() => {});
afterAll(() => {
  connect(
    () => {},
    () => {},
  );
  setShim(null);
  setApiShim(null);
});

// u2 is Casey and u3 is Dana in the fixture's office.
const MINE_OFF: BrowserAccess = {
  agents: "mine",
  members: [],
  openTabs: false,
};
const ID = "brow0001";

let reads = 0;
let posts: { path: string; body: unknown }[] = [];
let browsers: Record<string, unknown>[] = [];
let status: () => Promise<unknown>;
let answer: () => Promise<unknown>;
afterEach(() => {
  jest.useRealTimers();
});
beforeEach(() => {
  reads = 0;
  posts = [];
  laptop(MINE_OFF);
  status = async () => ({ paired: true, online: true, browsers });
  answer = async () => undefined;
  setApiShim(async (method, path, body) => {
    if (method === "POST") {
      posts.push({ path, body });
      return answer();
    }
    if (path === "/api/me/browser") {
      reads++;
      return status();
    }
    return undefined;
  });
});

// The member's browsers: another one first, then the Laptop the asks name.
function laptop(access: BrowserAccess | undefined, online = true) {
  const row = { pairedAt: 1, agentTabs: null, outdated: false };
  browsers = [
    {
      ...row,
      id: "b0",
      name: "Desk",
      online: true,
      access: { agents: "office", members: [], openTabs: true },
    },
    { ...row, id: "b1", name: "Laptop", online, ...(access ? { access } : {}) },
  ];
}

// The viewer signs in once the card is up: u1 is the ask's member.
const signIn = (userId: string) =>
  act(async () => {
    seeded({
      type: "session_context",
      context: {
        userId,
        username: userId,
        role: "owner",
        currentSessionPrefix: "abcd1234",
      } as never,
    });
  });
const show = async (
  set: Partial<BrowserAccess>,
  browserId = "b1",
  viewer = "u1",
) => {
  const m = await mount([
    memberAsk(ID, { kind: "browser-access", browserId, set }),
  ]);
  if (viewer) await signIn(viewer);
  return {
    ...m,
    text: () => m.block(ID)!.textContent ?? "",
    // The enabled Apply, or null.
    ready: () => {
      const b = m.apply(ID);
      return b && !b.disabled ? b : null;
    },
    row: (key: string) =>
      m.block(ID)!.querySelector<HTMLElement>(`[data-ask-action-key="${key}"]`),
  };
};
const values = (row: HTMLElement | null) =>
  row && {
    now: row.dataset.askActionCurrent,
    asked: row.dataset.askActionRequested,
  };

it("shows the browser and only the keys the step sets, now and asked; Apply waits for the value now and sends it whole", async () => {
  let release = () => {};
  status = () =>
    new Promise((resolve) => {
      release = () => resolve({ paired: true, online: true, browsers });
    });
  const m = await show({ openTabs: true });
  // The value now is not known: nothing to send as from.
  expect(m.ready() === null).toBe(true);
  await act(async () => release());
  await waitFor(() => expect(m.ready() !== null).toBe(true));
  expect(m.text()).toContain("Laptop");
  expect(m.text()).not.toContain("Desk");
  expect(values(m.row("openTabs"))).toEqual({ now: "false", asked: "true" });
  expect(m.row("agents") === null).toBe(true);
  fireEvent.click(m.ready()!);
  await waitFor(() => expect(posts.length).toBe(1));
  expect(posts).toEqual([
    { path: `/api/asks/${ID}/action`, body: { from: MINE_OFF } },
  ]);
  m.view.unmount();
});

it("names each member who would get in, also members the browser already holds that the step does not list", async () => {
  const named = await show({ agents: "members", members: ["u2", "u3"] });
  await waitFor(() => expect(named.ready() !== null).toBe(true));
  expect(values(named.row("agents"))).toEqual({
    now: "mine",
    asked: "members",
  });
  for (const name of ["Casey", "Dana"]) expect(named.text()).toContain(name);
  named.view.unmount();

  // The step only turns the picked members on: Dana was picked before.
  laptop({ agents: "mine", members: ["u3"], openTabs: false });
  const kept = await show({ agents: "members" });
  await waitFor(() => expect(kept.ready() !== null).toBe(true));
  expect(kept.text()).toContain("Dana");
  expect(kept.text()).not.toContain("Casey");
  kept.view.unmount();
});

it("warns when the change lets every agent in or lets agents open tabs, and not when it narrows", async () => {
  const wide: BrowserAccess = { agents: "office", members: [], openTabs: true };
  const rows: [string, BrowserAccess, Partial<BrowserAccess>, boolean[]][] = [
    ["every agent", MINE_OFF, { agents: "office" }, [true, false]],
    ["own tabs", MINE_OFF, { openTabs: true }, [false, true]],
    ["both", MINE_OFF, { agents: "office", openTabs: true }, [true, true]],
    ["narrower", wide, { agents: "mine", openTabs: false }, [false, false]],
  ];
  for (const [name, now, set, marks] of rows) {
    laptop(now);
    const m = await show(set);
    await waitFor(() => expect(m.ready() !== null).toBe(true));
    const b = m.block(ID)!;
    expect({
      name,
      marks: [
        b.hasAttribute("data-ask-action-browser-office"),
        b.hasAttribute("data-ask-action-browser-tabs"),
      ],
    }).toEqual({ name, marks });
    m.view.unmount();
  }
});

it("a refused Apply shows why and reads the browser again: the next Apply sends the new value", async () => {
  const m = await show({ openTabs: true });
  await waitFor(() => expect(m.ready() !== null).toBe(true));
  // The member picked every agent in the popup since the card was drawn.
  const now: BrowserAccess = { agents: "office", members: [], openTabs: false };
  laptop(now);
  answer = async () => {
    throw new ApiError(409, "access_changed", "The setting changed.");
  };
  fireEvent.click(m.ready()!);
  await waitFor(() =>
    expect(m.block(ID)!.querySelectorAll('[role="alert"]').length).toBe(1),
  );
  answer = async () => undefined;
  await waitFor(() => {
    if (posts.length < 2 && m.ready()) fireEvent.click(m.ready()!);
    expect(posts.at(-1)!.body).toEqual({ from: now });
  });
  m.view.unmount();
});

it("a browser that is offline or no longer paired has no Apply to run, and only the unpaired one is marked gone", async () => {
  for (const [name, browserId, gone] of [
    ["offline", "b1", false],
    ["unpaired", "b9", true],
  ] as const) {
    laptop(undefined, false);
    reads = 0;
    const m = await show({ openTabs: true }, browserId);
    await waitFor(() =>
      expect(
        m.block(ID)!.querySelectorAll("[data-ask-action-loading]").length,
      ).toBe(0),
    );
    expect({
      name,
      read: reads > 0,
      ready: m.ready() !== null,
      gone: m.block(ID)!.hasAttribute("data-ask-action-gone"),
    }).toEqual({ name, read: true, ready: false, gone });
    m.view.unmount();
  }
});

it("a card on an offline browser reads again, and can apply once the browser is back, with no reload", async () => {
  laptop(undefined, false);
  const m = await show({ openTabs: true }, "b1", "");
  jest.useFakeTimers();
  await signIn("u1");
  expect({ reads, ready: m.ready() !== null }).toEqual({
    reads: 1,
    ready: false,
  });
  laptop(MINE_OFF);
  await act(async () => {
    jest.advanceTimersByTime(5000);
  });
  expect({ reads, ready: m.ready() !== null }).toEqual({
    reads: 2,
    ready: true,
  });
  // The setting is known: no more reads.
  await act(async () => {
    jest.advanceTimersByTime(20_000);
  });
  expect(reads).toBe(2);
  m.view.unmount();
});

it("a viewer who is not the ask's member gets no Apply, and the card does not read the viewer's own browsers", async () => {
  const m = await show({ openTabs: true }, "b1", "u2");
  await act(async () => {
    await Bun.sleep(20);
  });
  expect({
    reads,
    apply: m.apply(ID) !== null,
    gone: m.block(ID)!.hasAttribute("data-ask-action-gone"),
  }).toEqual({ reads: 0, apply: false, gone: false });
  // The enabling condition: the same card reads and can apply for the member.
  await signIn("u1");
  await waitFor(() => expect(m.ready() !== null).toBe(true));
  expect(reads).toBe(1);
  m.view.unmount();
});

it("the card has the same lines before and after the browser's setting arrives, so Apply does not move", async () => {
  const sets: Partial<BrowserAccess>[] = [
    { openTabs: true },
    { agents: "office" },
    { agents: "office", openTabs: true },
    { agents: "members", members: ["u2"] },
  ];
  for (const set of sets) {
    let release = () => {};
    status = () =>
      new Promise((resolve) => {
        release = () => resolve({ paired: true, online: true, browsers });
      });
    const m = await show(set);
    const loading = m.block(ID)!.childElementCount;
    // The enabling condition: the setting is not known yet.
    expect(m.ready() === null).toBe(true);
    await act(async () => release());
    await waitFor(() => expect(m.ready() !== null).toBe(true));
    expect({ set, lines: m.block(ID)!.childElementCount }).toEqual({
      set,
      lines: loading,
    });
    m.view.unmount();
  }
});

it("after a refused Apply, Apply waits for the new read, and comes back also when that read fails", async () => {
  for (const [name, fails, from] of [
    ["read", false, { ...MINE_OFF, agents: "office" }],
    ["failed read", true, MINE_OFF],
  ] as const) {
    posts = [];
    laptop(MINE_OFF);
    status = async () => ({ paired: true, online: true, browsers });
    const m = await show({ openTabs: true });
    await waitFor(() => expect(m.ready() !== null).toBe(true));
    let settle = () => {};
    status = () =>
      new Promise((resolve, reject) => {
        settle = () =>
          fails
            ? reject(new Error("offline"))
            : resolve({ paired: true, online: true, browsers });
      });
    laptop({ ...MINE_OFF, agents: "office" });
    answer = async () => {
      throw new ApiError(409, "access_changed", "The setting changed.");
    };
    await act(async () => {
      fireEvent.click(m.ready()!);
    });
    // The refusal shows, and the value on the card may be old.
    expect({
      name,
      alerts: m.block(ID)!.querySelectorAll('[role="alert"]').length,
      ready: m.ready() !== null,
    }).toEqual({ name, alerts: 1, ready: false });
    answer = async () => undefined;
    await act(async () => settle());
    expect({ name, ready: m.ready() !== null }).toEqual({ name, ready: true });
    await act(async () => {
      fireEvent.click(m.ready()!);
    });
    expect({ name, body: posts.at(-1)!.body }).toEqual({
      name,
      body: { from },
    });
    m.view.unmount();
  }
});

it("a change from one picked member to another shows both, once each", async () => {
  laptop({ agents: "members", members: ["u3"], openTabs: false });
  const m = await show({ agents: "members", members: ["u2"] });
  await waitFor(() => expect(m.ready() !== null).toBe(true));
  const text = m.text();
  expect([text.split("Dana").length, text.split("Casey").length]).toEqual([
    2, 2,
  ]);
  m.view.unmount();
});
