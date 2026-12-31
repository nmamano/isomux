// Mac, a Chromium browser: a click by element on a text field of a web page.
// An accessibility press on the field can open no saved-login list, a mouse
// click at its place does (task ad8d5ce2). A mouse click hits whatever is
// there, so it is sent only when a fresh read shows the field alone at that
// place; in every other case the press goes out as before.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHECK_SESSION, createCore, type CoreDeps } from "./core";
import { appKey, GrantStore, type AppIdentity } from "./grants";
import type {
  ComputerAction,
  ComputerCall,
  ComputerResult,
} from "../shared/computer-protocol";
import { fakeDriver, type FakeRead } from "./test-fixtures/driver";
import { encodePng, placePng } from "./test-fixtures/png";
import { charmap, mac, messages } from "./test-fixtures/apps";

const dir = mkdtempSync(join(tmpdir(), "companion-field-click-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const PID = 7200;
const WINDOW = 501;
const chrome = mac("/Applications/Google Chrome.app", "Google Chrome");

// The window in screen points, and its screenshot at 1.6 pixels per point: a
// Retina picture that the driver made smaller.
const BOUNDS = { x: 300, y: 200, width: 500, height: 400 };
const SCALE = 1.6;
const SHOT = encodePng(placePng(800, 640, 1));
// The driver places x,y on the last screenshot it took, so an older read of
// the window with another picture size gives a wrong place.
const SMALLER_SHOT = encodePng(placePng(600, 480, 1));

// A box in points from the window's corner.
type Box = [x: number, y: number, w: number, h: number];
type Element = Record<string, unknown> & { element_index: number };
const element = (
  element_index: number,
  parent_index: number | undefined,
  role: string,
  label: string,
  [x, y, w, h]: Box,
  web = true,
): Element => ({
  element_index,
  role,
  depth: 1,
  label,
  ...(parent_index === undefined ? {} : { parent_index }),
  ...(web ? { in_web_content: true } : {}),
  frame: { x: BOUNDS.x + x, y: BOUNDS.y + y, w, h },
  screenshot_frame: {
    x: x * SCALE,
    y: y * SCALE,
    w: w * SCALE,
    h: h * SCALE,
  },
});

const ADDRESS = 2;
const PASS = 5;
const COMBO = 7;
const AREA = 8;
const SIGN_IN = 9;
const EDITOR = 10;
const PASS_BOX: Box = [60, 150, 300, 30];
const PASS_CENTRE = { x: 210 * SCALE, y: 165 * SCALE };
const page = (passBox = PASS_BOX): Element[] => [
  element(0, undefined, "AXWindow", "", [0, 0, 500, 400], false),
  element(1, 0, "AXToolbar", "", [0, 0, 500, 60], false),
  element(ADDRESS, 1, "AXTextField", "Address", [100, 10, 300, 30], false),
  element(3, 0, "AXGroup", "Sign in", [40, 80, 420, 310]),
  element(4, 3, "AXTextField", "User", [60, 100, 300, 30]),
  element(PASS, 3, "AXTextField", "Pass", passBox),
  // On the field, but not on its middle.
  element(6, 3, "AXButton", "Show", [330, 150, 30, 30]),
  element(COMBO, 3, "AXComboBox", "Office", [60, 200, 300, 30]),
  element(AREA, 3, "AXTextArea", "Note", [60, 240, 300, 60]),
  element(SIGN_IN, 3, "AXButton", "Sign in", [60, 310, 100, 30]),
  // A rich editor: Chrome shows what is in it.
  element(EDITOR, 3, "AXTextField", "Reply", [60, 350, 300, 30]),
  element(11, EDITOR, "AXStaticText", "Hello", [60, 350, 300, 30]),
];
const OVER: Box = [180, 150, 60, 30];

// truncated: the driver stopped the read early.
type Read = FakeRead & { truncated?: boolean };
type ClickAnswer = "ok" | "times out" | { code?: string };

let seq = 0;
function setup(
  options: {
    platform?: NodeJS.Platform;
    app?: AppIdentity;
    popup?: boolean;
    // The reads of the window in order; the last one repeats.
    reads?: Read[];
    // The driver stops a read at this many elements by default.
    cutAt?: number;
    // The answers to the clicks in order; ok after them.
    answers?: ClickAnswer[];
    // The next type waits for this.
    typing?: Promise<void>;
  } = {},
) {
  const reads = [...(options.reads ?? [{}])];
  const window = {
    pid: PID,
    title: "Sign in",
    rows: [] as string[],
    png: SHOT,
    reads: [] as FakeRead[],
  };
  const fake = fakeDriver(new Map([[WINDOW, window]]));
  const answers = [...(options.answers ?? [])];
  const done: string[] = [];
  const driver: CoreDeps["driver"] = {
    async call(name, args, timeoutMs) {
      if (name === "get_window_state") {
        const read = reads.length > 1 ? reads.shift()! : reads[0];
        const all = (read.elements ?? page()) as Element[];
        const cut =
          options.cutAt !== undefined &&
          args.max_elements === undefined &&
          all.length > options.cutAt;
        // A read with no picture has no pixel frames and does not say where
        // the window is (Cua Driver 0.85.0, get_window_state.rs).
        const picture = args.include_screenshot !== false && !read.noScreenshot;
        const elements = (cut ? all.slice(0, options.cutAt) : all).map((e) =>
          picture ? e : { ...e, screenshot_frame: undefined },
        );
        window.rows = elements.map(
          (e) => `[${e.element_index}] ${String(e.role)} "${String(e.label)}"`,
        );
        window.reads = [{ ...read, elements }];
        const result = await fake.call(name, args, timeoutMs);
        done.push(`read ${String(args.session ?? "agent")}`);
        if (result.structured) {
          if (picture) result.structured.window_bounds = BOUNDS;
          if (cut || read.truncated) result.structured.truncated = true;
        }
        return result;
      }
      const result = await fake.call(name, args, timeoutMs);
      if (name === "type_text") {
        await options.typing;
        done.push("type");
      }
      if (name !== "click") return result;
      done.push("click");
      const answer = answers.shift() ?? "ok";
      if (answer === "ok") return result;
      if (answer === "times out") throw new Error("timed out");
      return {
        isError: true,
        text: "refused",
        images: [],
        ...(answer.code ? { structured: { code: answer.code } } : {}),
      };
    },
  };
  const app = options.app ?? chrome;
  const store = new GrantStore(join(dir, `grants-${++seq}.json`));
  store.allowAlways(appKey(app));
  const core = createCore({
    platform: options.platform ?? "darwin",
    driver,
    resolveWindow: (id) =>
      Promise.resolve(
        id === WINDOW
          ? {
              pid: PID,
              identity: app,
              ...(options.popup ? { popup: true } : {}),
            }
          : null,
      ),
    prompt: () => Promise.resolve("deny"),
    grants: store,
    log: () => {},
    ownProcess: () => false,
    scrollSettle: { firstMs: 0, nextMs: 0 },
    popupCloseMs: 0,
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
      args: { window: WINDOW, ...args },
    } satisfies ComputerCall);
  const read = async (args: Record<string, unknown> = {}) => {
    const result = await call("state", args);
    if (!result.ok || !result.snapshot) throw new Error("state failed");
    return result.snapshot;
  };
  return { call, read, calls: fake.calls, done };
}

// The clicks the driver got, each as a point or a press on an element.
const clicks = (
  t: ReturnType<typeof setup>,
): ({ x: number; y: number } | { press: string })[] =>
  t.calls
    .filter((c) => c.name === "click")
    .map(({ args: { x, y, element_token } }) =>
      element_token === undefined
        ? { x: x as number, y: y as number }
        : { press: element_token as string },
    );
const expectPoint = (
  got: { x: number; y: number } | { press: string },
  want: { x: number; y: number },
) => {
  if (!("x" in got)) throw new Error(`a press on ${got.press}`);
  // Whole pixels or not is the companion's own choice.
  expect(Math.abs(got.x - want.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(got.y - want.y)).toBeLessThanOrEqual(1);
};
const ok = (result: ComputerResult) => {
  if (!result.ok) throw new Error(`${result.code}: ${result.error}`);
};
// The agent reads the window, then clicks the row of that read.
async function clickRow(
  row: number,
  options: Parameters<typeof setup>[0] = {},
  how: Record<string, unknown> = {},
) {
  const t = setup(options);
  const s = await t.read();
  const from = t.calls.length;
  const result = await t.call("click", { element: `${s}:${row}`, ...how });
  return {
    t,
    result,
    pressed: { press: `${s}:${row}` },
    // The driver calls of the click itself.
    names: t.calls.slice(from).map((c) => c.name),
  };
}

test.each<[string, number, { x: number; y: number }]>([
  ["a text field", PASS, PASS_CENTRE],
  ["a field with suggestions", COMBO, { x: 210 * SCALE, y: 215 * SCALE }],
])(
  "a click by element on %s of a page is one click at its middle",
  async (_label, row, want) => {
    const { t, result } = await clickRow(row);
    ok(result);
    expect(clicks(t)).toHaveLength(1);
    expectPoint(clicks(t)[0], want);
    // The companion's own read leaves the agent's element ids and the picture
    // that x,y is placed on alone.
    const check = t.calls.filter((c) => c.name === "get_window_state").slice(1);
    expect(check).toHaveLength(1);
    expect(check[0].args.session).toBe(CHECK_SESSION);
  },
);

// On a long page the agent's read stops before the field, and find gives it.
test("a field that only find gave is clicked at its place, on a page longer than the driver's default read", async () => {
  const t = setup({ cutAt: 4 });
  await t.read();
  const found = await t.call("state", { find: "Pass" });
  if (!found.ok) throw new Error(found.error);
  ok(await t.call("click", { element: `${found.snapshot}:${PASS}` }));
  expect(clicks(t)).toHaveLength(1);
  expectPoint(clicks(t)[0], PASS_CENTRE);
});

test("a text drawn over the field does not stop the click at its place", async () => {
  const label = element(12, 3, "AXStaticText", "Password", OVER);
  const { t, result } = await clickRow(PASS, {
    reads: [{ elements: [...page(), label] }],
  });
  ok(result);
  expect(clicks(t)).toHaveLength(1);
  expectPoint(clicks(t)[0], PASS_CENTRE);
});

const moved = page([60, 190, 300, 30]);
// Its middle is below the window's lower edge.
const outside = page([60, 390, 300, 30]);
// A page can scroll a field up past the window's upper edge.
const above = page([60, -40, 300, 30]);
test.each<[string, Read[]]>([
  ["the agent's read took no picture", [{ noScreenshot: true }, {}]],
  ["the field moved since", [{}, { elements: moved }]],
  [
    "the field is gone",
    [{}, { elements: page().filter((e) => e.element_index !== PASS) }],
  ],
  ["its middle is below the window", [{ elements: outside }]],
  ["its middle is above the window", [{ elements: above }]],
  [
    "a button of the page is over its middle",
    [{}, { elements: [...page(), element(12, 3, "AXButton", "OK", OVER)] }],
  ],
  [
    "the browser's own bar is over its middle",
    [
      {},
      {
        elements: [...page(), element(12, 0, "AXToolbar", "Find", OVER, false)],
      },
    ],
  ],
  [
    "a link with a text in it is over its middle",
    [
      {},
      {
        elements: [
          ...page(),
          element(12, 3, "AXLink", "Help", OVER),
          element(13, 12, "AXStaticText", "Help", OVER),
        ],
      },
    ],
  ],
  ["the read before the click stopped early", [{}, { truncated: true }]],
  ["the read before the click failed", [{}, { error: true }]],
  ["the read before the click is degraded", [{}, { degraded: "locked" }]],
])("the field gets one press and no click when %s", async (_label, reads) => {
  const { t, result, pressed } = await clickRow(PASS, { reads });
  ok(result);
  expect(clicks(t)).toEqual([pressed]);
});

test("a field of an older read gets the press: the driver places x,y on the last picture", async () => {
  const t = setup({ reads: [{ png: SMALLER_SHOT }, {}] });
  const old = await t.read();
  await t.read();
  ok(await t.call("click", { element: `${old}:${PASS}` }));
  expect(clicks(t)).toEqual([{ press: `${old}:${PASS}` }]);
});

test.each<
  [
    string,
    number,
    Parameters<typeof setup>[0],
    Record<string, unknown> | undefined,
  ]
>([
  ["the browser's address bar", ADDRESS, {}, undefined],
  ["a text area", AREA, {}, undefined],
  ["a rich editor", EDITOR, {}, undefined],
  ["a button", SIGN_IN, {}, undefined],
  ["a right click", PASS, {}, { button: "right" }],
  ["a middle click", PASS, {}, { button: "middle" }],
  ["a double click", PASS, {}, { double: true }],
  ["an app that is no Chromium browser", PASS, { app: messages }, undefined],
  ["Windows", PASS, { platform: "win32", app: charmap }, undefined],
])(
  "the click goes to the element with no read before it: %s",
  async (_label, row, options, how) => {
    const { t, result, pressed, names } = await clickRow(row, options, how);
    ok(result);
    expect(names).toEqual(["click"]);
    expect(clicks(t)).toEqual([pressed]);
  },
);

test("a field in a popup gets the popup's own click", async () => {
  const { t, result, pressed } = await clickRow(PASS, { popup: true });
  ok(result);
  expect(clicks(t)).toEqual([pressed]);
});

// Cua Driver 0.85.0 refuses these before any input, and presses an element
// there (background_input.rs, tools/mod.rs).
test.each(["minimized_or_hidden_window", "target_occluded"])(
  "the press follows a click that the driver refused with %s",
  async (code) => {
    const { t, result, pressed } = await clickRow(PASS, {
      answers: [{ code }],
    });
    ok(result);
    expect(clicks(t)).toHaveLength(2);
    expectPoint(clicks(t)[0], PASS_CENTRE);
    expect(clicks(t)[1]).toEqual(pressed);
  },
);

// The click may have reached the page: a press after it would be a second one.
test.each<[string, ClickAnswer]>([
  ["another code", { code: "app_unresponsive" }],
  ["no code", {}],
  ["no answer in time", "times out"],
])("no press follows a click that failed with %s", async (_label, answer) => {
  const { t, result } = await clickRow(PASS, { answers: [answer] });
  expect(result.ok).toBe(false);
  expect(clicks(t)).toHaveLength(1);
  expectPoint(clicks(t)[0], PASS_CENTRE);
});

test("the read before the click comes after a type that is still on its way: the page can move until then", async () => {
  const typing = Promise.withResolvers<void>();
  const t = setup({ typing: typing.promise });
  const s = await t.read();
  const typed = t.call("type", { element: `${s}:4`, text: "user" });
  while (!t.calls.some((c) => c.name === "type_text")) await Bun.sleep(1);
  const clicked = t.call("click", { element: `${s}:${PASS}` });
  // Time for a read that does not wait.
  await Bun.sleep(20);
  typing.resolve();
  ok(await typed);
  ok(await clicked);
  expect(t.done.slice(1)).toEqual(["type", `read ${CHECK_SESSION}`, "click"]);
});
