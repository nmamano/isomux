// Windows: a click or a drag by an element that is out of view in Chrome
// (task 0a06f152), through the companion's one entry point. The driver posts
// the click at the middle of the element's frame, wherever that is, and
// answers ok: nothing is pressed, or another button is. So the companion
// refuses it. internal-docs/computer-use.md, "Click out of view on Windows".
import { test, expect, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { charmap, mac } from "./test-fixtures/apps";
import {
  BOUNDS,
  SHOWN,
  button,
  buttons,
  chrome,
  chromeWindow,
  codeOf,
  ok,
  page,
  treeSetup,
  type Box,
  type Node,
  type View,
} from "./test-fixtures/window-tree";

const dir = mkdtempSync(join(tmpdir(), "companion-click-view-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const CHROME = { identity: chrome, desktop: true } as const;
const setup = (view: View, options: Parameters<typeof treeSetup>[2] = CHROME) =>
  treeSetup(dir, view, options);

const pane = (name: string, at: Box, kids: Node[], scrolls = true): Node => ({
  role: "Group",
  name,
  at,
  scrolls,
  kids,
});

// The window is 908..2844 by -1088..8 on the screen, the page in it 916..2836
// by -993..0. As in Chrome, a row out of view keeps its real place, and the
// driver gives no frame to a row with no width or no height.
const content = (): Node[] => [
  button("Here", [956, -953, 160, 40]),
  button("Mostly here", [956, -40, 160, 60]),
  button("Mostly below", [956, -20, 160, 60]),
  button("Below", [956, 1000, 160, 40]),
  button("Right", [2900, -500, 160, 40]),
  button("Under the toolbar", [956, -1060, 160, 40]),
  { role: "Hyperlink", name: "Flat" },
  pane(
    "List",
    [1300, -900, 600, 400],
    [
      button("Listed", [1310, -800, 160, 40]),
      button("Past the list", [1310, -300, 160, 40]),
      // An inner list that itself goes past the end of the list.
      pane(
        "Inner",
        [1500, -600, 300, 400],
        [
          button("Inner listed", [1510, -580, 160, 40]),
          button("Inner past", [1510, -400, 160, 40]),
        ],
      ),
    ],
  ),
  // Its content shows outside of it.
  pane(
    "Menu",
    [2000, -900, 160, 40],
    [button("Menu entry", [2000, -800, 160, 40])],
    false,
  ),
];
const doc = (kids: Node[], at = SHOWN): Node => ({
  ...page("shop", at, kids),
  // Chrome gives every page the pattern.
  scrolls: true,
});
// Two rows of the browser itself: only the window can cut the second one.
const TOOLBAR = [
  button("Reload", [956, -1040, 40, 30]),
  button("Past the window", [2900, -1040, 40, 30]),
];
const shop = (at?: Box) =>
  chromeWindow([], [doc(content(), at)], { toolbar: TOOLBAR });

const HIDDEN = [
  "Mostly below",
  "Below",
  "Right",
  "Under the toolbar",
  "Past the window",
  "Past the list",
  "Inner past",
];
const SHOWS = [
  "Here",
  "Mostly here",
  "Listed",
  "Inner listed",
  "Menu entry",
  "Reload",
  // The page itself.
  "shop",
];

// One pixel for each of the screen, from the window's corner: "Here" and all
// of "List" are in it, so a drag is not refused for the picture.
const PICTURE = [1000, 900] as const;

const refused = async (
  t: ReturnType<typeof setup>,
  ...call: Parameters<typeof t.call>
) => {
  const before = t.inputs().length;
  const result = await t.call(...call);
  expect(codeOf(result)).toBe("element_unplaced");
  expect(t.inputs()).toHaveLength(before);
  return result.ok ? "" : (result.error ?? "");
};
const clicks = async (
  t: ReturnType<typeof setup>,
  element: string,
  how: Record<string, unknown> = {},
) => {
  const before = t.inputs().length;
  ok(await t.call("click", { element, ...how }));
  expect(t.inputs().slice(before)).toEqual(["click"]);
  expect(t.inputCalls().at(-1)!.args.element_token).toBe(element);
};

test("a click on an element whose middle does not show is refused, and says to scroll; one that shows is sent", async () => {
  const t = setup(shop());
  const seen = await t.state();
  for (const name of HIDDEN)
    expect(await refused(t, "click", { element: seen.id(name) })).toMatch(
      /\bscroll\b/i,
    );
  for (const name of SHOWS) await clicks(t, seen.id(name));
});

// The driver would click at 0,0 of the screen.
test("a click on an element with no frame is refused, and does not say to scroll", async () => {
  const t = setup(shop());
  const seen = await t.state();
  expect(await refused(t, "click", { element: seen.id("Flat") })).not.toMatch(
    /\bscroll\b/i,
  );
});

test.each<[string, Record<string, unknown>]>([
  ["right", { button: "right" }],
  ["middle", { button: "middle" }],
  ["double", { double: true }],
])("a %s click has the same rule", async (_label, how) => {
  const t = setup(shop());
  const seen = await t.state();
  for (const name of ["Below", "Past the list", "Flat"])
    await refused(t, "click", { element: seen.id(name), ...how });
  await clicks(t, seen.id("Listed"), how);
});

test("a read with no picture has the same rule", async () => {
  const t = setup(shop());
  t.faults.push("no picture");
  const seen = await t.state();
  expect(seen.tree).not.toContain("frame=");
  for (const name of ["Below", "Past the list", "Flat"])
    await refused(t, "click", { element: seen.id(name) });
  await clicks(t, seen.id("Listed"));
});

test.each<[string, Record<string, unknown>]>([
  ["more", { more: true }],
  ["find", { find: "list" }],
])("a row of %s has the same rule", async (_label, args) => {
  const t = setup(
    chromeWindow([], [doc([...buttons("Item", 300, -980), ...content()])]),
  );
  await t.state();
  const seen = await t.state(args);
  await refused(t, "click", { element: seen.id("Past the list") });
  await clicks(t, seen.id("Listed"));
});

test.each([["Chrome_WidgetWin_0"], ["CefBrowserWindow"]])(
  "a window of class %s has the same rule",
  async (className) => {
    const t = setup(shop(), { ...CHROME, className });
    const seen = await t.state();
    await refused(t, "click", { element: seen.id("Below") });
    await clicks(t, seen.id("Here"));
  },
);

// These can press an element with no point.
test.each<[string, Parameters<typeof treeSetup>[2]]>([
  [
    "another window class",
    { identity: charmap, desktop: true, className: "MozillaWindowClass" },
  ],
  [
    "a Mac",
    {
      identity: mac("/Applications/Google Chrome.app", "Google Chrome"),
      platform: "darwin",
    },
  ],
])("%s: every element is sent to the driver", async (_label, options) => {
  const t = setup(shop(), options);
  const seen = await t.state();
  for (const name of ["Below", "Past the list", "Flat"])
    await clicks(t, seen.id(name));
});

// The places of such a read say nothing, and the driver has its own refusal.
test.each<[string, View["bounds"]]>([
  ["of a minimized window", [-32000, -32000, 160, 28]],
  ["with no window rectangle", "none"],
])("a read %s: every element is sent to the driver", async (_label, bounds) => {
  const t = setup(shop());
  // The window is back at its place after the read.
  t.show((read) => ({ ...shop(), bounds: read ? BOUNDS : bounds }));
  const seen = await t.state();
  for (const name of ["Here", "Below", "Past the list", "Flat"])
    await clicks(t, seen.id(name));
});

test("text goes into a field out of view: it needs no point", async () => {
  const t = setup(shop());
  const seen = await t.state();
  ok(await t.call("type", { element: seen.id("Below"), text: "hi" }));
  expect(t.inputs()).toEqual(["type_text"]);
});

test("a drag from or to an element that a list hides is refused; between two that show it is sent", async () => {
  const t = setup(shop());
  t.resize(...PICTURE);
  const seen = await t.state();
  const [here, listed, past] = ["Here", "Listed", "Past the list"].map(seen.id);
  for (const [element, toElement] of [
    [past, here],
    [here, past],
  ])
    expect(await refused(t, "drag", { element, toElement })).toMatch(
      /\bscroll\b/i,
    );
  ok(await t.call("drag", { element: here, toElement: listed }));
  expect(t.inputs()).toEqual(["drag"]);
});

test("a page that moved since the read is page_moved, also for an element out of view", async () => {
  const t = setup(shop());
  t.resize(...PICTURE);
  const seen = await t.state();
  const [here, past] = ["Here", "Past the list"].map(seen.id);
  t.show(shop([916, -937, 1920, 937]));
  for (const [action, args] of [
    ["click", { element: past }],
    ["drag", { element: here, toElement: past }],
  ] as const)
    expect(codeOf(await t.call(action, args))).toBe("page_moved");
  expect(t.inputs()).toEqual([]);
});
