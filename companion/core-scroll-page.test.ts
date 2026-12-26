// Windows: a scroll of a web page in the background (task aab05015), through
// the companion's one entry point. Cua Driver refuses it unless the call names
// the element that scrolls, so the companion finds that element and moves it
// one screen at a time. internal-docs/computer-use.md, "Scroll on Windows".
//
// The page here really scrolls: a step that the driver takes moves the content
// of one scroller by the height it shows, at most to its end, and the next
// read has the rows at their new places. As in Chrome, rows out of view keep
// their real place, and a scroller with nothing left to scroll answers ok.
import {
  test,
  expect,
  afterAll,
  beforeAll,
  beforeEach,
  mock,
  spyOn,
} from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { COMPUTER_CALL_MS } from "../server/computer-service";
import { SCROLL_SETTLE } from "./core";
import type { ToolResult } from "./mcp";
import { SCROLL_TIME } from "./scroll-target";
import { charmap, mac } from "./test-fixtures/apps";
import {
  BEHIND,
  BOUNDS,
  OTHER,
  SHOWN,
  button,
  chromeWindow,
  ok,
  treeSetup,
  type Box,
  type Node,
} from "./test-fixtures/window-tree";

const dir = mkdtempSync(join(tmpdir(), "companion-scroll-page-"));
// The clock of the companion and of the driver, moved forward by a test.
let skew = 0;
beforeAll(() => {
  const now = performance.now.bind(performance);
  spyOn(performance, "now").mockImplementation(() => now() + skew);
});
beforeEach(() => void (skew = 0));
afterAll(() => {
  mock.restore();
  rmSync(dir, { recursive: true, force: true });
});

// A row with a name of its own. down, right: how far its content can go.
interface Area extends Node {
  down?: number;
  right?: number;
  kids?: Area[];
}
const doc = (name: string, down: number, kids: Area[], at = SHOWN): Area => ({
  role: "Document",
  name,
  id: "RootWebArea",
  value: `https://${name}.example/`,
  at,
  // Chrome gives every page the pattern, also one with nothing to scroll.
  scrolls: true,
  down,
  kids,
});
const pane = (
  name: string,
  at: Box,
  size: { down?: number; right?: number },
  kids: Area[],
): Area => ({ role: "Group", name, at, scrolls: true, ...size, kids });
const lines = (name: string, count: number, [x, y]: Box): Area[] =>
  Array.from({ length: count }, (_, i) =>
    button(`${name} ${i}`, [x, y + 10 + i * 50, 200, 30]),
  );

const SCREEN = SHOWN[3];
const LONG = 3000;
const longPage = (...more: Area[]) =>
  doc("shop", LONG, [...lines("Line", 79, SHOWN), ...more]);

const CHAT: Box = [1300, -900, 600, 400];
// A list in the page, two of its screens long and a half.
const chat = () => pane("Chat", CHAT, { down: 600 }, lines("Note", 20, CHAT));

const refusal = (code: string): ToolResult => ({
  isError: true,
  text: "Background delivery is not available for target window class 'Chrome_WidgetWin_1' on this event kind (mouse_scroll). Retry this action with delivery_mode:\"foreground\".",
  structured: { code, event_kind: "mouse_scroll" },
  images: [],
});

const cut = (a: Box, b: Box): Box => {
  const [x, y] = [Math.max(a[0], b[0]), Math.max(a[1], b[1])];
  return [
    x,
    y,
    Math.min(a[0] + a[2], b[0] + b[2]) - x,
    Math.min(a[1] + a[3], b[1] + b[3]) - y,
  ];
};

function setup(
  shown: Area,
  options: {
    behind?: Area[];
    // Chrome's own bar at each read of the window.
    toolbar?: (read: number) => Node[];
    // An app that is not Chrome: it takes a scroll with no place.
    classic?: boolean;
  } = {},
) {
  const behind = options.behind ?? [];
  // How far each scroller's content went.
  const gone = new Map<string, { x: number; y: number }>();
  const far = (name: string) => gone.get(name) ?? { x: 0, y: 0 };
  const draw = (area: Area, dx = 0, dy = 0): Node => {
    const { x, y } = area.scrolls ? far(area.name ?? "") : { x: 0, y: 0 };
    return {
      ...area,
      ...(area.at
        ? { at: [area.at[0] - dx, area.at[1] - dy, area.at[2], area.at[3]] }
        : {}),
      kids: area.kids?.map((k) => draw(k, dx + x, dy + y)),
    };
  };
  const view = (read: number) =>
    options.classic
      ? {
          bounds: BOUNDS,
          root: {
            role: "Window",
            name: "App",
            plain: true,
            kids: [draw(shown)],
          },
        }
      : chromeWindow(
          behind.map((b) => draw(b)),
          [draw(shown)],
          options.toolbar ? { toolbar: options.toolbar(read) } : {},
        );
  const t = treeSetup(dir, view(0), {
    desktop: true,
    ...(options.classic ? { identity: charmap } : {}),
  });
  t.show(view);

  // The scroller with this name, and what shows of it.
  const find = (
    name: string,
    area: Area,
    shows: Box = BOUNDS,
  ): { area: Area; shows: Box } | undefined => {
    const inside = area.scrolls && area.at ? cut(area.at, shows) : shows;
    if (area.name === name) return { area, shows: inside };
    for (const kid of area.kids ?? []) {
      const found = find(name, kid, inside);
      if (found) return found;
    }
    return undefined;
  };
  // The scrolls that named an element, by its name. "" named none.
  const asked: string[] = [];
  const hooks = {
    // Before the driver takes a step; an answer here is the driver's.
    step: undefined as
      undefined | ((step: number, name: string) => ToolResult | void),
  };
  t.respond((tool, args) => {
    if (tool !== "scroll") return undefined;
    const [snapshot, row] = String(args.element_token ?? ":").split(":");
    const line = t.reads
      .find((r) => r.snapshot === snapshot)
      ?.text.split("\n")
      .find((l) => l.trimStart().startsWith(`- [${row}] `));
    const name = /"([^"]*)"/.exec(line ?? "")?.[1] ?? "";
    asked.push(name);
    const answer = hooks.step?.(asked.filter(Boolean).length, name);
    if (answer) return answer;
    const found = [shown, ...behind].flatMap((a) => find(name, a) ?? [])[0];
    if (!found?.area.scrolls)
      return options.classic && !("x" in args)
        ? undefined
        : refusal("background_unavailable");
    // Two increments with no wait between them count as one (Chrome).
    const { x, y } = far(name);
    const side = args.direction === "left" || args.direction === "right";
    const sign = args.direction === "up" || args.direction === "left" ? -1 : 1;
    const go = (from: number, end = 0, by = 0) =>
      Math.min(end, Math.max(0, from + sign * by));
    gone.set(name, {
      x: side ? go(x, found.area.right, found.shows[2]) : x,
      y: side ? y : go(y, found.area.down, found.shows[3]),
    });
    return undefined;
  });
  return Object.assign(t, {
    asked,
    hooks,
    // A step went to these scrollers, in order.
    steps: () => asked.filter(Boolean),
    down: (name: string) => far(name).y,
    right: (name: string) => far(name).x,
    // The page or the member scrolled it.
    put: (name: string, y: number) => void gone.set(name, { x: 0, y }),
    scroll: (args: Record<string, unknown> = {}) =>
      t.call("scroll", { direction: "down", ...args }),
  });
}

// What an agent gets of a scroll that went well.
const answer = async (
  result: ReturnType<ReturnType<typeof setup>["scroll"]>,
) => {
  const { moved, overlap, detail } = ok(await result);
  // Words of the driver that agents cannot use.
  expect(detail ?? "").not.toMatch(/delivery_mode|foreground/i);
  return { moved, overlap, detail };
};

// What an agent can do for a part that takes no scroll in the background, in
// this order: these keys go to the part that was clicked last.
const wayOut = (keys: string) =>
  new RegExp(`raise.*click.*\\b${keys}\\b`, "is");

// ---------------------------------------------------------------------------
// No place

test.each([["after a read"], ["in a window it never read"]])(
  "a scroll with no place moves the shown page one screen, %s, and never a page behind",
  async (when) => {
    // The page behind uses up the rows of a usual read.
    const t = setup(longPage(), {
      behind: [doc("mail", LONG, lines("Mail", 400, BEHIND), BEHIND)],
    });
    if (when === "after a read") await t.state();
    expect(await answer(t.scroll())).toMatchObject({
      moved: true,
      overlap: true,
    });
    expect(t.down("shop")).toBe(SCREEN);
    expect(await answer(t.scroll({ direction: "up" }))).toMatchObject({
      moved: true,
      overlap: true,
    });
    expect([t.down("shop"), t.down("mail")]).toEqual([0, 0]);
  },
);

test("amount is a number of screens: content between is skipped, and it stops at the end of the page", async () => {
  const t = setup(longPage());
  await t.state();
  expect(await answer(t.scroll({ amount: 2 }))).toMatchObject({
    moved: true,
    overlap: false,
  });
  expect(t.down("shop")).toBe(2 * SCREEN);

  t.put("shop", LONG - 500);
  const before = t.steps().length;
  expect(await answer(t.scroll({ amount: 40 }))).toMatchObject({
    moved: true,
    overlap: true,
  });
  expect(t.down("shop")).toBe(LONG);
  // One step to the end, and at most one more that shows it.
  expect(t.steps().length - before).toBeLessThanOrEqual(2);
  expect(await answer(t.scroll())).toMatchObject({ moved: false });
});

const SIDE: Box = [916, -900, 300, 900];
const MAIN: Box = [1216, -900, 1620, 900];
const side = () => pane("Rooms", SIDE, { down: 500 }, lines("Room", 28, SIDE));
const main = () => pane("Feed", MAIN, { down: 2000 }, lines("Post", 58, MAIN));

test("a fixed page: a scroll with no place moves its main pane, and a side pane never", async () => {
  const app = setup(doc("app", 0, [side(), main()]));
  await app.state();
  expect(await answer(app.scroll())).toMatchObject({ moved: true });
  expect([app.down("Feed"), app.down("Rooms")]).toEqual([MAIN[3], 0]);

  const small = setup(doc("app", 0, [side(), button("Settings")]));
  await small.state();
  expect(await answer(small.scroll())).toMatchObject({ moved: false });
  expect(small.down("Rooms")).toBe(0);
});

test("the end of the page is the end, also while something outside the page moves", async () => {
  const t = setup(longPage(), {
    toolbar: (read) => [
      button("Reload"),
      button("Ticker", [956, -1000 - 30 * read, 160, 18]),
    ],
  });
  await t.state();
  t.put("shop", LONG);
  expect(await answer(t.scroll())).toMatchObject({ moved: false });
});

// ---------------------------------------------------------------------------
// An element, or a point

// A point of the screen as a pixel of the window's 200x100 picture.
const pixel = (x: number, y: number) => ({
  x: ((x - BOUNDS[0]) * 200) / BOUNDS[2],
  y: ((y - BOUNDS[1]) * 100) / BOUNDS[3],
});
const CARD: Box = [1000, -400, 280, 60];
const CODE: Box = [1000, -300, 280, 200];

test.each<[string, string | { x: number; y: number }, string, object]>([
  ["a row of a list", "Note 2", "down", { Chat: CHAT[3] }],
  ["a point in a list", pixel(1500, -700), "down", { Chat: CHAT[3] }],
  ["a point beside the list", pixel(2500, -700), "down", { shop: SCREEN }],
  ["a text in a card that is cut", "Card text", "down", { shop: SCREEN }],
  ["a point in that card", pixel(1050, -380), "down", { shop: SCREEN }],
  ["that card itself", "Card", "down", { Card: CARD[3] }],
  ["a code block, down", "Code line", "down", { shop: SCREEN }],
  ["a code block, right", "Code line", "right", { Code: 150 }],
])(
  "a scroll by %s goes to the right part",
  async (_label, at, direction, want) => {
    const t = setup(
      longPage(
        chat(),
        pane("Card", CARD, { down: 90 }, [
          button("Card text", [1010, -390, 90, 20]),
        ]),
        pane("Code", CODE, { right: 150 }, [
          button("Code line", [1010, -290, 90, 20]),
        ]),
      ),
    );
    const seen = await t.state({ screenshot: true });
    const result = await answer(
      t.scroll({
        direction,
        ...(typeof at === "string" ? { element: seen.id(at) } : at),
      }),
    );
    expect(result).toMatchObject({ moved: true, overlap: true });
    const went = ["shop", "Chat", "Card", "Code"].flatMap((name) => {
      const by = t.down(name) + t.right(name);
      return by ? [[name, by]] : [];
    });
    expect(Object.fromEntries(went)).toEqual(want);
  },
);

test("a list at its end gives the scroll to the page around it, and the answer says so", async () => {
  const t = setup(longPage(chat()));
  const plain = await answer(t.scroll());
  t.put("shop", 0);
  t.put("Chat", 600);
  const seen = await t.state();
  const over = await answer(t.scroll({ element: seen.id("Note 14") }));
  expect(over).toMatchObject({ moved: true, overlap: true });
  expect([t.down("Chat"), t.down("shop")]).toEqual([600, SCREEN]);
  expect(over.detail).not.toBe(plain.detail);

  // Only the first screen goes over: a list that ends on the way stops there.
  const u = setup(longPage(chat()));
  const id = (await u.state()).id("Note 2");
  await answer(u.scroll({ element: id, amount: 9 }));
  expect([u.down("Chat"), u.down("shop")]).toEqual([600, 0]);
});

test("a list whose move cannot be seen: one step, no word about a move, and the page stays", async () => {
  const images: Area[] = Array.from({ length: 12 }, (_, i) => ({
    role: "Image",
    at: [CHAT[0], CHAT[1] + i * 90, 80, 80],
  }));
  const t = setup(longPage(pane("Photos", CHAT, { down: 600 }, images)));
  const seen = await t.state();
  const result = await answer(
    t.scroll({ element: seen.id("Photos"), amount: 3 }),
  );
  expect(result.moved).toBeUndefined();
  expect([t.down("Photos"), t.down("shop")]).toEqual([CHAT[3], 0]);
});

test("a list that is not where the agent read it: one step, and the page stays", async () => {
  const t = setup(longPage(chat()));
  t.put("Chat", 600);
  const element = (await t.state()).id("Note 14");
  t.put("shop", 200);
  const result = await answer(t.scroll({ element, amount: 3 }));
  expect(result.moved).toBeUndefined();
  expect(t.steps()).toEqual(["Chat"]);
  expect(t.down("shop")).toBe(200);
});

// ---------------------------------------------------------------------------
// A part with no row. Chrome gives a row only to a box with a role, a name or
// the focus, so the companion cannot see that a plain box scrolls: it moves
// what is around it, and the answer must not pass for a scroll of the box.

const plainBox = (...kids: Area[]): Area => ({
  role: "Group",
  plain: true,
  kids,
});
const PLAIN: Box = [1300, -700, 600, 400];
const plainList = () => plainBox(...lines("Hidden", 20, PLAIN));
const inPlain = pixel(1350, -500);

test.each([["an element"], ["a point"]])(
  "%s in a plain list: the page moves, and the answer says so and gives the way out",
  async (by) => {
    const t = setup(longPage(plainList()));
    const plain = await answer(t.scroll());
    t.put("shop", 0);
    const seen = await t.state({ screenshot: true });
    const result = await answer(
      t.scroll(by === "a point" ? inPlain : { element: seen.id("Hidden 2") }),
    );
    expect(result).toMatchObject({ moved: true, overlap: true });
    expect(t.down("shop")).toBe(SCREEN);
    expect(result.detail).not.toBe(plain.detail);
    expect(result.detail).toMatch(/\bpage\b/);
    expect(result.detail).toMatch(wayOut("pagedown"));
  },
);

test.each([
  ["a name", "Feed"],
  ["no name", ""],
  ["a very long name", "F".repeat(300)],
])(
  "a plain list in a part with %s that scrolls: the answer says which part moved",
  async (_label, name) => {
    const t = setup(
      doc("app", 0, [
        pane(name, MAIN, { down: 2000 }, [
          ...lines("Post", 58, MAIN),
          plainList(),
        ]),
      ]),
    );
    const seen = await t.state({ screenshot: true });
    const { moved, detail = "" } = await answer(
      t.scroll({ element: seen.id("Hidden 2") }),
    );
    expect(moved).toBe(true);
    expect([t.down(name), t.down("app")]).toEqual([MAIN[3], 0]);
    expect(detail).toContain("Group");
    expect(detail).toContain(name.slice(0, 40));
    expect(detail).not.toContain("F".repeat(81));
    expect(detail).toMatch(wayOut("pagedown"));
  },
);

test("the row that the agent named moves: the answer adds nothing", async () => {
  const t = setup(longPage(chat()));
  const plain = await answer(t.scroll());
  t.put("shop", 0);
  const seen = await t.state();
  for (const name of ["Chat", "shop"]) {
    const { detail } = await answer(t.scroll({ element: seen.id(name) }));
    expect([name, detail]).toEqual([name, plain.detail]);
  }
  expect([t.down("Chat"), t.down("shop")]).toEqual([CHAT[3], SCREEN]);
});

test("a fixed page whose panes have no row: nothing moves, and the answer gives the way out", async () => {
  const t = setup(
    doc("app", 0, [
      plainBox(...lines("Room", 28, SIDE)),
      plainBox(...lines("Post", 58, MAIN)),
    ]),
  );
  const seen = await t.state({ screenshot: true });
  for (const [direction, keys] of [
    ["down", "pagedown"],
    ["up", "pageup"],
  ])
    for (const at of [{}, { element: seen.id("Room 1") }, inPlain]) {
      const result = await answer(t.scroll({ direction, ...at }));
      expect(result.moved).toBe(false);
      expect(result.detail).toMatch(wayOut(keys));
    }
});

// ---------------------------------------------------------------------------
// Refusals

test.each([
  ["down", "pagedown"],
  ["right", "right"],
])(
  "nothing to scroll %s: the refusal is in our words and says what to do",
  async (direction, keys) => {
    const page = doc("form", 0, [button("Send")]);
    const t = setup({ ...page, scrolls: false });
    await t.state();
    const result = await t.scroll({ direction });
    if (result.ok) throw new Error("the scroll went well");
    expect(result.code).toBe("scroll_unavailable");
    expect(result.error).not.toMatch(/delivery_mode|foreground/i);
    expect(result.error).toMatch(wayOut(keys));
    // These keys do not scroll sideways.
    expect(/pagedown/.test(result.error)).toBe(direction === "down");
    expect(t.steps()).toEqual([]);
  },
);

test("a list that the driver cannot scroll gives the scroll to the page; any other refusal ends the call", async () => {
  const t = setup(longPage(chat()));
  const element = (await t.state()).id("Note 2");
  let code = "background_unavailable";
  t.hooks.step = (_step, name) => (name === "Chat" ? refusal(code) : undefined);
  expect(await answer(t.scroll({ element }))).toMatchObject({ moved: true });
  expect(t.down("shop")).toBe(SCREEN);

  t.put("shop", 0);
  code = "background_occluded";
  expect(await t.scroll({ element })).toMatchObject({
    ok: false,
    code: "window_covered",
  });
  expect(t.down("shop")).toBe(0);
});

// Something stops the call after its first screen: the move still counts, and
// no more goes out.
test.each<[string, (t: ReturnType<typeof setup>) => ToolResult | void]>([
  ["another window covers it", () => refusal("background_occluded")],
  ["the member takes the grant back", (t) => t.revoke()],
  ["a prompt opens", (t) => void t.call("state", { window: OTHER })],
])(
  "%s after the first screen: the answer has the move and the reason",
  async (label, stop) => {
    const t = setup(longPage());
    const element = (await t.state()).id("shop");
    const plain = await answer(t.scroll({ element }));
    t.put("shop", 0);
    t.asked.length = 0;
    // A cover is the driver's answer to the second step; the others happen
    // while the first one runs.
    t.hooks.step = (step) =>
      step === (label.startsWith("another") ? 2 : 1) ? stop(t) : undefined;
    const result = await answer(t.scroll({ element, amount: 3 }));
    expect(result).toMatchObject({ moved: true, overlap: true });
    expect(result.detail).not.toBe(plain.detail);
    expect(t.down("shop")).toBe(SCREEN);
  },
);

// The agent sees only the last view: a second screen that went out and may have
// moved the page skipped content for it.
test.each([["gets no answer"], ["cannot be checked"]])(
  "a second screen that %s: the answer has the move, and does not promise that nothing was skipped",
  async (what) => {
    const t = setup(longPage());
    const element = (await t.state()).id("shop");
    const plain = await answer(t.scroll({ element }));
    t.put("shop", 0);
    t.asked.length = 0;
    t.hooks.step = (step) => {
      if (step !== 2) return;
      if (what === "cannot be checked") return void t.faults.push("error");
      // The page moves, and the answer comes too late.
      t.put("shop", 2 * SCREEN);
      throw new Error("tools/call timed out");
    };
    const result = await answer(t.scroll({ element, amount: 3 }));
    expect(t.down("shop")).toBe(2 * SCREEN);
    expect(t.steps()).toHaveLength(2);
    expect(result).toMatchObject({ moved: true, overlap: false });
    expect(result.detail).not.toBe(plain.detail);
  },
);

test("on a Mac a refused scroll has none of the driver's words either", async () => {
  const t = treeSetup(dir, chromeWindow([], [longPage()]), {
    platform: "darwin",
    identity: mac("/Applications/Google Chrome.app"),
  });
  t.respond((tool) =>
    tool === "scroll" ? refusal("background_unavailable") : undefined,
  );
  await t.state();
  const result = await t.call("scroll", { direction: "down" });
  expect(result).toMatchObject({ ok: false, code: "driver_refused" });
  expect(t.inputs()).toEqual(["scroll"]);
  expect(JSON.stringify(result)).not.toMatch(/delivery_mode|foreground/i);
});

// ---------------------------------------------------------------------------
// Time

test("two scrolls of one window at once both do their part", async () => {
  const t = setup(longPage());
  await t.state();
  const both = await Promise.all([answer(t.scroll()), answer(t.scroll())]);
  for (const one of both)
    expect(one).toMatchObject({ moved: true, overlap: true });
  expect(t.down("shop")).toBe(2 * SCREEN);
});

test("no further screen after the time of a scroll, and no scroll after the time of a call", async () => {
  const t = setup(longPage());
  const element = (await t.state()).id("shop");
  t.hooks.step = () => void (skew += SCROLL_TIME.moreMs * 0.6);
  expect(await answer(t.scroll({ element, amount: 3 }))).toMatchObject({
    moved: true,
  });
  expect(t.down("shop")).toBe(2 * SCREEN);

  // The second one waits behind the first until its own time is over.
  t.put("shop", 0);
  t.hooks.step = () => void (skew += SCROLL_TIME.startMs + 1);
  const [first, second] = await Promise.all([
    t.scroll({ element }),
    t.scroll({ element }),
  ]);
  expect(first.ok).toBe(true);
  expect(second).toMatchObject({ ok: false, code: "scroll_timeout" });
  expect(t.down("shop")).toBe(SCREEN);
});

test.each([["the first ask"], ["a screen"]])(
  "the driver gives no answer to %s in time: nothing more is sent",
  async (what) => {
    const t = setup(longPage(chat()));
    const element = (await t.state()).id("Note 2");
    t.hooks.step = () => {
      throw new Error("tools/call timed out");
    };
    const result = await t.scroll(what === "a screen" ? { element } : {});
    expect(result).toMatchObject({ ok: false, code: "scroll_timeout" });
    expect(t.asked).toHaveLength(1);
  },
);

test("a scroll answers before the office stops waiting, at its slowest", async () => {
  const t = setup(longPage());
  await t.state();
  const reads = t.reads.length;
  await answer(t.scroll());
  const waits = t.reads.slice(reads).map((r) => r.timeoutMs ?? NaN);
  const [ask, step] = t.inputCalls().map((c) => c.timeoutMs ?? NaN);
  const read = Math.max(...waits);
  // At most three reads after an input (SCROLL_READS).
  const check = 3 * read + SCROLL_SETTLE.firstMs + 2 * SCROLL_SETTLE.nextMs;
  // A scroll that the app takes; and the last step of one that it refuses.
  for (const slowest of [
    SCROLL_TIME.startMs + read + ask + check,
    SCROLL_TIME.startMs + SCROLL_TIME.moreMs + step + check,
  ])
    expect(slowest).toBeLessThan(COMPUTER_CALL_MS);
});

// ---------------------------------------------------------------------------
// Another app

test("an app that takes the scroll gets it once, as the agent sent it; a point in it goes to the list there", async () => {
  const t = setup(chat(), { classic: true });
  await t.state({ screenshot: true });
  await answer(t.scroll());
  await answer(t.scroll({ amount: 7 }));
  expect(
    t.inputCalls().map((c) => [c.args.amount, c.args.element_token]),
  ).toEqual([
    [3, undefined],
    [7, undefined],
  ]);
  expect(await answer(t.scroll(pixel(1500, -700)))).toMatchObject({
    moved: true,
    overlap: true,
  });
  expect(t.down("Chat")).toBe(CHAT[3]);
});
