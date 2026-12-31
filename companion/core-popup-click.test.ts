// A click in a popup window on a Mac (task 00258b0a), through the companion's
// one entry point. Chrome shows each login of its saved-login list as two
// nested text rows with the same place. Only the outer row takes a pick; a
// press on the inner one does nothing and still answers success. So a click
// on either row, or on a point in it, presses the outer row, and the
// companion then looks at the popup: a list that is still open with nothing
// changed is click_ignored, never ok. Any other target in a popup (a palette
// button can change the document and leave the palette as it was) stays ok.
// Clicks that are not a single left click in a popup do no more than before.
import { test, expect, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CHECK_SESSION, createCore, type CoreDeps } from "./core";
import { GrantStore, appKey } from "./grants";
import type { ToolResult } from "./mcp";
import type {
  ComputerAction,
  ComputerCall,
  ComputerResult,
} from "../shared/computer-protocol";
import {
  fakeDriver,
  type FakeRead,
  type FakeWindow,
} from "./test-fixtures/driver";
import { encodePng, placePng } from "./test-fixtures/png";
import { charmap, mac } from "./test-fixtures/apps";

const dir = mkdtempSync(join(tmpdir(), "companion-popup-click-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const PID = 6100;
const MAIN = 401;
const LIST = 402;
const chrome = mac("/Applications/Google Chrome.app", "Google Chrome");
const SHOT_A = encodePng(placePng(450, 320, 1));
const SHOT_B = encodePng(placePng(450, 320, 2));

// The popup in screen points. The screenshot has two pixels per point.
const BOUNDS = { x: 300, y: 200, width: 225, height: 160 };
const OUTSIDE = { x: 50, y: 50 };
const INSIDE = { x: 510, y: 350 };

type Box = [x: number, y: number, w: number, h: number];
// Boxes in screenshot pixels.
const element = (
  element_index: number,
  parent_index: number | undefined,
  role: string,
  value: string,
  [x, y, w, h]: Box,
) => ({
  element_index,
  role,
  // fakeDriver prints every row at this depth.
  depth: 1,
  label: value,
  value,
  ...(parent_index === undefined ? {} : { parent_index }),
  frame: { x: 300 + x / 2, y: 200 + y / 2, w: w / 2, h: h / 2 },
  screenshot_frame: { x, y, w, h },
});
const ONE: Box = [16, 24, 418, 60];
const TWO: Box = [16, 90, 418, 60];
// The rows as the field test of 2026-12-22 read them (rows 0 to 5), plus a
// button inside a login, a text row that is no list row, and a menu item.
// `second` is the text of the second login's outer row: Chrome can give the
// two rows of one entry different texts.
const elements = (second = "Password for probe-user-two") => [
  element(0, undefined, "AXWindow", "", [0, 0, 450, 320]),
  element(1, 0, "AXList", "Autofill", [8, 16, 434, 300]),
  element(2, 1, "AXStaticText", "Password for probe-user-one", ONE),
  element(3, 2, "AXStaticText", "Password for probe-user-one", ONE),
  element(4, 1, "AXStaticText", second, TWO),
  element(5, 4, "AXStaticText", "Password for probe-user-two. Fill", TWO),
  element(6, 5, "AXButton", "Remove", [400, 100, 24, 24]),
  element(7, 1, "AXStaticText", "Label", [16, 156, 418, 30]),
  element(8, 1, "AXMenuItem", "Copy", [16, 200, 418, 30]),
];
const ROWS = elements().map((e) =>
  e.element_index === 0
    ? "[0] AXWindow [actions=[raise]]"
    : `[${e.element_index}] ${e.role} = "${e.value}" [actions=[press]]`,
);
const shown = (over: Partial<FakeRead> = {}): FakeRead => ({
  elements: elements(),
  png: SHOT_A,
  ...over,
});

// How list_windows {pid} answers a look after the click.
type Look = "open" | "gone" | "off screen" | "error" | "throws" | "no list";

let seq = 0;
function setup(
  options: {
    platform?: NodeJS.Platform;
    // The reads of the list: the agent's, then the companion's before and
    // after the click. The last one repeats.
    reads?: FakeRead[];
    // The rows of the list as the driver prints them.
    rows?: string[];
    // The looks after the click; the last one repeats.
    looks?: Look[];
    pointer?: { x: number; y: number } | "fails";
    refuse?: string;
    popupCloseMs?: number;
  } = {},
) {
  const window = (over: Partial<FakeWindow>): FakeWindow => ({
    pid: PID,
    title: "",
    rows: ROWS,
    elements: elements(),
    png: SHOT_A,
    ...over,
  });
  const fake = fakeDriver(
    new Map([
      [MAIN, window({ title: "Sign in" })],
      [
        LIST,
        window({
          ...(options.reads ? { reads: options.reads } : {}),
          ...(options.rows ? { rows: options.rows } : {}),
        }),
      ],
    ]),
  );
  const looks = [...(options.looks ?? ["open"])];
  const answer = (structured?: Record<string, unknown>): ToolResult => ({
    isError: false,
    text: "done",
    structured,
    images: [],
  });
  const failure = (text: string): ToolResult => ({
    isError: true,
    text,
    images: [],
  });
  const record = (window_id: number, layer: number, is_on_screen = true) => ({
    window_id,
    pid: PID,
    app_name: "Google Chrome",
    title: "",
    bounds: BOUNDS,
    layer,
    is_on_screen,
  });
  const driver: CoreDeps["driver"] = {
    async call(name, args, timeoutMs) {
      const result = await fake.call(name, args, timeoutMs);
      if (name === "click" && options.refuse) return failure(options.refuse);
      if (name === "get_cursor_position") {
        const at = options.pointer ?? OUTSIDE;
        return at === "fails" ? failure("no pointer") : answer({ ...at });
      }
      if (name !== "list_windows" || args.pid !== PID) return result;
      const look = looks.length > 1 ? looks.shift()! : looks[0];
      if (look === "error") return failure("no such pid");
      if (look === "throws") throw new Error("timed out");
      if (look === "no list") return answer({});
      return answer({
        windows: [
          record(MAIN, 0),
          ...(look === "gone" ? [] : [record(LIST, 101, look === "open")]),
        ],
      });
    },
  };
  const app = options.platform === "win32" ? charmap : chrome;
  const store = new GrantStore(join(dir, `grants-${++seq}.json`));
  store.allowAlways(appKey(app));
  const core = createCore({
    platform: options.platform ?? "darwin",
    driver,
    resolveWindow: (id) =>
      Promise.resolve(
        id === MAIN
          ? { pid: PID, identity: app }
          : id === LIST
            ? { pid: PID, identity: app, popup: true }
            : null,
      ),
    prompt: () => Promise.resolve("deny"),
    grants: store,
    log: () => {},
    ownProcess: () => false,
    scrollSettle: { firstMs: 0, nextMs: 0 },
    popupCloseMs: options.popupCloseMs ?? 0,
  });
  let id = 0;
  const call = (
    action: ComputerAction,
    args: Record<string, unknown> = {},
  ): Promise<ComputerResult> =>
    core.handleCall({
      kind: "call",
      id: String(++id),
      agent: { id: "agent-1", name: "Helper" },
      action,
      args,
    } satisfies ComputerCall);
  const read = async (window = LIST) => {
    const result = await call("state", { window });
    if (!result.ok || !result.snapshot) throw new Error("state failed");
    return result.snapshot;
  };
  const named = (name: string) => fake.calls.filter((c) => c.name === name);
  return { call, read, named, calls: fake.calls };
}

const sent = (t: ReturnType<typeof setup>) => {
  const clicks = t.named("click");
  expect(clicks).toHaveLength(1);
  return clicks[0].args;
};
const okDetail = (result: ComputerResult) => {
  if (!result.ok) throw new Error(`${result.code}: ${result.error}`);
  return result.detail ?? "";
};
const failed = (result: ComputerResult) => {
  if (result.ok) throw new Error(`ok: ${result.detail ?? ""}`);
  return { code: result.code, error: result.error };
};
// One click on a row of the list's last read.
async function clickRow(row: number, options: Parameters<typeof setup>[0]) {
  const t = setup(options);
  const s = await t.read();
  return {
    t,
    result: await t.call("click", { window: LIST, element: `${s}:${row}` }),
  };
}
// What the agent hears when the list closed.
const closedDetail = async () =>
  okDetail((await clickRow(4, { looks: ["gone"] })).result);

test.each<[string, number, number]>([
  ["the inner row of a login", 3, 2],
  ["the outer row of a login", 2, 2],
  ["an inner row whose text is not the outer one's", 5, 4],
  ["a button inside a login", 6, 6],
  ["a text row alone", 7, 7],
])(
  "a click by element on %s presses row %i -> %i",
  async (_label, row, want) => {
    const t = setup({ looks: ["gone"] });
    const s = await t.read();
    // A later read does not move the row to another snapshot.
    await t.read();
    okDetail(await t.call("click", { window: LIST, element: `${s}:${row}` }));
    expect(sent(t)).toEqual({
      pid: PID,
      window_id: LIST,
      element_token: `${s}:${want}`,
      delivery_mode: "background",
    });
  },
);

test.each<[string, { x: number; y: number }, number | "pixel"]>([
  ["the first login", { x: 100, y: 50 }, 2],
  ["the second login", { x: 100, y: 120 }, 4],
  // Deepest first: the button lies in both rows of the login.
  ["a button inside a login", { x: 410, y: 110 }, "pixel"],
  ["a text row alone", { x: 100, y: 170 }, "pixel"],
  ["a menu item", { x: 100, y: 215 }, "pixel"],
  ["no row", { x: 100, y: 300 }, "pixel"],
])("a click by x,y on %s presses %o -> %p", async (_label, at, want) => {
  const t = setup({ looks: ["gone"] });
  const s = await t.read();
  okDetail(await t.call("click", { window: LIST, ...at }));
  expect(sent(t)).toEqual({
    pid: PID,
    window_id: LIST,
    ...(want === "pixel" ? at : { element_token: `${s}:${want}` }),
    delivery_mode: "background",
  });
});

test("a click by x,y stays a pixel click when no read placed the rows in a screenshot", async () => {
  const at = { x: 100, y: 50 };
  const unread = setup({ looks: ["gone"] });
  okDetail(await unread.call("click", { window: LIST, ...at }));
  expect(sent(unread)).toMatchObject(at);
  const blind = setup({
    looks: ["gone"],
    reads: [shown({ noScreenshot: true })],
  });
  await blind.read();
  okDetail(await blind.call("click", { window: LIST, ...at }));
  expect(sent(blind)).toMatchObject(at);
});

test.each<[string, Look[]]>([
  ["is gone", ["gone"]],
  ["is off the screen", ["off screen"]],
  // The app needs a moment; a failed look on the way decides nothing.
  ["closes a little later", ["open", "error", "gone"]],
])("a pick is ok when the list %s", async (_label, looks) => {
  const { t, result } = await clickRow(4, { looks, popupCloseMs: 5000 });
  expect(okDetail(result)).toBe(await closedDetail());
  expect(t.named("get_cursor_position")).toHaveLength(0);
  const asked = t.named("list_windows");
  expect(asked).toHaveLength(looks.length);
  for (const c of asked) {
    expect(c.args).toEqual({ pid: PID, on_screen_only: true });
    expect(c.timeoutMs).toBeLessThanOrEqual(5000);
  }
});

test.each<[string, Record<string, unknown>]>([
  ["the inner row", { row: 5 }],
  // The field test pressed the outer row itself, and nothing was filled.
  ["the outer row", { row: 4 }],
  ["a point", { x: 100, y: 120 }],
])(
  "a pick by %s that leaves the list open and the same is click_ignored",
  async (_label, { row, ...at }) => {
    const t = setup();
    const s = await t.read();
    const target = row === undefined ? at : { element: `${s}:${String(row)}` };
    const { code } = failed(await t.call("click", { window: LIST, ...target }));
    expect(code).toBe("click_ignored");
    // The companion's own reads leave the agent's element ids alone.
    const reads = t.named("get_window_state").slice(1);
    expect(reads).toHaveLength(2);
    for (const r of reads) expect(r.args.session).toBe(CHECK_SESSION);
  },
);

// find shows the outer row only, and the row is still one of a login: the
// companion knows the rows that find left out (task df47f9b5).
test("a pick of a login that find gave is checked as any other pick", async () => {
  const t = setup({
    rows: ROWS.with(4, '[4] AXStaticText = "Second login" [actions=[press]]'),
  });
  const seen = await t.call("state", { window: LIST, find: "second login" });
  if (!seen.ok) throw new Error(seen.error);
  expect(seen.tree).toContain("[4]");
  expect(seen.tree).not.toContain("[5]");
  const element = `${seen.snapshot}:4`;
  const { code } = failed(await t.call("click", { window: LIST, element }));
  expect(code).toBe("click_ignored");
});

test("the last look that worked decides: a list seen open is still open after a failed look", async () => {
  const { t, result } = await clickRow(4, {
    looks: ["open", "error"],
    popupCloseMs: 50,
  });
  expect(failed(result).code).toBe("click_ignored");
  expect(t.named("list_windows").length).toBeGreaterThan(1);
});

test("click_ignored names the member's pointer only when it is over the popup", async () => {
  const away = failed((await clickRow(4, { pointer: OUTSIDE })).result);
  const over = failed((await clickRow(4, { pointer: INSIDE })).result);
  const unknown = failed((await clickRow(4, { pointer: "fails" })).result);
  expect([away.code, over.code, unknown.code]).toEqual(
    Array(3).fill("click_ignored"),
  );
  expect(over.error).not.toBe(away.error);
  expect(unknown.error).toBe(away.error);
});

test.each<[string, number, Parameters<typeof setup>[0]]>([
  // A palette: a good click can leave it the same.
  ["a button in it was clicked", 6, {}],
  ["a menu item in it was clicked", 8, {}],
  ["a text row alone was clicked", 7, {}],
  [
    "its rows changed",
    4,
    { reads: [shown(), shown(), shown({ elements: elements("Loading") })] },
  ],
  [
    "only its picture changed",
    4,
    { reads: [shown(), shown(), shown({ png: SHOT_B })] },
  ],
  [
    "the read after took no screenshot",
    4,
    { reads: [shown(), shown(), shown({ noScreenshot: true })] },
  ],
  ["the read before failed", 4, { reads: [shown(), { error: true }, shown()] }],
  ["the read after failed", 4, { reads: [shown(), shown(), { error: true }] }],
  ["no look could tell (an error)", 4, { looks: ["error"] }],
  ["no look could tell (a timeout)", 4, { looks: ["throws"] }],
  ["no look could tell (no list)", 4, { looks: ["no list"] }],
])(
  "with the popup not seen to close, the click is ok but not a closed popup: %s",
  async (_label, row, options) => {
    const { t, result } = await clickRow(row, options);
    const detail = okDetail(result);
    expect(detail).not.toBe(await closedDetail());
    // More than the driver's own words, which say nothing about the popup.
    const plain = setup();
    const s = await plain.read(MAIN);
    expect(detail).not.toBe(
      okDetail(await plain.call("click", { window: MAIN, element: `${s}:6` })),
    );
    expect(t.named("get_cursor_position")).toHaveLength(0);
  },
);

test("a list that closes while the companion reads it again counts as closed", async () => {
  const { result } = await clickRow(4, {
    looks: ["open", "gone"],
    reads: [shown(), shown(), { error: true }],
  });
  expect(okDetail(result)).toBe(await closedDetail());
});

// After a pick the browser can wait for the member to confirm, so an empty
// field is no failed click. That is so for a login only.
test("a closed list says more after a click on a login than after any other click", async () => {
  const other = async (options: Parameters<typeof setup>[0]) =>
    okDetail((await clickRow(6, options)).result);
  const closed = await other({ looks: ["gone"] });
  const late = await other({
    looks: ["open", "gone"],
    reads: [shown(), shown(), { error: true }],
  });
  expect(late).toBe(closed);
  expect((await closedDetail()).length).toBeGreaterThan(closed.length);
});

test("a refused click in a popup passes through, with no look after it", async () => {
  const { t, result } = await clickRow(5, { refuse: "Stale element token." });
  expect(failed(result)).toEqual({
    code: "driver_refused",
    error: "Stale element token.",
  });
  expect(t.calls.at(-1)!.name).toBe("click");
});

test.each<[string, NodeJS.Platform, number, Record<string, unknown>]>([
  ["a right click in a popup", "darwin", LIST, { button: "right" }],
  ["a middle click in a popup", "darwin", LIST, { button: "middle" }],
  ["a double click in a popup", "darwin", LIST, { double: true }],
  ["a click in an ordinary Mac window", "darwin", MAIN, {}],
  ["a click on Windows", "win32", MAIN, {}],
])(
  "%s goes to the row it names, with no other driver call",
  async (_label, platform, window, how) => {
    const t = setup({ platform });
    const s = await t.read(window);
    const before = t.calls.length;
    okDetail(await t.call("click", { window, element: `${s}:3`, ...how }));
    expect(t.calls.slice(before).map((c) => c.name)).toEqual(["click"]);
    expect(sent(t).element_token).toBe(`${s}:3`);
  },
);
