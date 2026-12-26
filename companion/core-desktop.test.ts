// Windows: popups of an allowed app and the keyboard focus (task f25c0a80),
// through the companion's one entry point. Chrome's saved-login list is an
// untitled window of its own. Cua Driver lists and reads no untitled window,
// and posts a click to a window by its handle, also under a popup. So the
// companion lists the popups itself, gives one a title for the time of a
// read, and refuses an input at a point that a popup covers.
//
// The fake desktop holds the windows front to back, as Windows gives them;
// the fake driver knows a window only by that desktop. Styles, classes and
// sizes are from the runs on a Windows 11 computer with Chrome 159.
import { test, expect, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createCore, type CoreDeps, type PromptAnswer } from "./core";
import { GrantStore, appKey, type AppIdentity } from "./grants";
import type { ToolResult } from "./mcp";
import type { DesktopCalls, TopWindow } from "./windows-desktop";
import type {
  ComputerAction,
  ComputerCall,
  ComputerResult,
} from "../shared/computer-protocol";
import { INPUT_TOOLS } from "./test-fixtures/driver";
import { encodePng, placePng } from "./test-fixtures/png";
import { charmap, desktop as app } from "./test-fixtures/apps";

const dir = mkdtempSync(join(tmpdir(), "companion-desktop-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const chrome = app(
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "Google Chrome",
);
const explorer = app("C:\\Windows\\explorer.exe", "Windows Explorer");
const CHROME = 6100;
const EXPLORER = 6200;
const NOTES = 6300;
const OWN = 6400;
const APP_OF: Record<number, AppIdentity> = {
  [CHROME]: chrome,
  [EXPLORER]: explorer,
  [NOTES]: charmap,
  [OWN]: charmap,
};

// Extended styles, as Windows gives them.
const APP_STYLE = 0x200100;
const LIST_STYLE = 0x8200088;
const DESKTOP_STYLE = 0x200080;
const WS_EX_TRANSPARENT = 0x20;

type Box = [left: number, top: number, right: number, bottom: number];
const win = (
  window: number,
  pid: number,
  title: string,
  box: Box,
  more: Partial<TopWindow> = {},
): TopWindow => ({
  window,
  pid,
  className: "Chrome_WidgetWin_1",
  title,
  visible: true,
  cloaked: false,
  minimized: false,
  exStyle: title ? APP_STYLE : LIST_STYLE,
  rect: { left: box[0], top: box[1], right: box[2], bottom: box[3] },
  ...more,
});

const MAIN = 401;
const LIST = 402;
const MEMO = 501;
const SCREEN: Box = [0, 0, 1920, 1080];
const MAIN_BOX: Box = [200, 100, 1200, 900];
const LIST_BOX: Box = [400, 300, 600, 500];
// The screenshot of the main window is half its size on the screen: the
// driver makes a large one smaller.
const SHOT = { width: 500, height: 400 };
const main = () => win(MAIN, CHROME, "Sign in", MAIN_BOX);
const list = (more: Partial<TopWindow> = {}) =>
  win(LIST, CHROME, "", LIST_BOX, more);
const memo = (more: Partial<TopWindow> = {}) =>
  win(MEMO, NOTES, "Notes", [900, 0, 1900, 700], more);

interface Item {
  role: string;
  label: string;
  // On the screen.
  box: Box;
}
const USER: Item = { role: "Edit", label: "User", box: [400, 200, 600, 240] };
// Under the open list.
const PASS: Item = { role: "Edit", label: "Pass", box: [450, 380, 550, 420] };
const NEXT: Item = { role: "Button", label: "Next", box: [700, 600, 900, 700] };
const LOGIN: Item = {
  role: "ListItem",
  label: "Password for user-two",
  box: [410, 400, 590, 440],
};

// Encoded once for each size.
const pngs = new Map<string, string>();
const pngOf = (width: number, height: number) => {
  const key = `${width}x${height}`;
  const png = pngs.get(key) ?? encodePng(placePng(width, height, 1));
  pngs.set(key, png);
  return png;
};

let seq = 0;
function setup(options: {
  windows: TopWindow[];
  allowed?: AppIdentity[];
  own?: number[];
  // A window whose app is not its process's usual one.
  identities?: Record<number, AppIdentity>;
  prompt?: CoreDeps["prompt"];
  deps?: Partial<CoreDeps>;
  // Windows gives the focus to another program's window; false refuses.
  focus?: boolean;
  owners?: Record<number, number>;
}) {
  const t = {
    // Front to back.
    windows: options.windows,
    foreground: options.windows.find((w) => w.title)?.window ?? 0,
    pointer: { x: 1900, y: 1000 } as { x: number; y: number } | null,
    // What a read of each window finds; `fault` answers instead of it.
    trees: new Map<number, Item[]>([
      [MAIN, [USER, PASS, NEXT]],
      [LIST, [LOGIN]],
    ]),
    fault: undefined as undefined | (() => ToolResult),
    // Runs while the driver reads a window.
    during: undefined as undefined | (() => void),
    // After Windows put the window in front.
    raised: undefined as undefined | (() => void | Promise<void>),
    // Every title set, and every call that moves a window or the focus or
    // tells other programs about it.
    titles: [] as [number, string][],
    moves: [] as [string, number][],
    inputs: [] as {
      name: string;
      args: Record<string, unknown>;
      at: number;
      // The target's title when the input came.
      title?: string;
    }[],
    reads: [] as number[],
  };
  const find = (window: unknown) => t.windows.find((w) => w.window === window);

  const answer = (
    text: string,
    structured?: Record<string, unknown>,
    images: ToolResult["images"] = [],
  ): ToolResult => ({ isError: false, text, structured, images });
  const error = (text: string): ToolResult => ({
    isError: true,
    text,
    images: [],
  });
  let snapshot = 0;
  // Cua Driver 0.68.0 on Windows: no window without a title.
  const driver: CoreDeps["driver"] = {
    call(name, args) {
      const w = find(args.window_id);
      if (name === "list_windows")
        return Promise.resolve(
          answer("windows", {
            windows: t.windows
              .filter((x) => x.visible && x.title)
              .map((x) => ({
                window_id: x.window,
                pid: x.pid,
                title: x.title,
              })),
          }),
        );
      if (name === "list_apps")
        return Promise.resolve(answer("apps", { apps: [] }));
      if (name === "get_window_state") {
        t.reads.push(args.window_id as number);
        if (!w?.title) return Promise.resolve(error("No such window."));
        if (t.fault) {
          try {
            return Promise.resolve(t.fault());
          } catch (e) {
            return Promise.reject(e as Error);
          }
        }
        t.during?.();
        const id = "s" + (++snapshot).toString(16).padStart(8, "0");
        const items = t.trees.get(w.window) ?? [];
        const scale = w.window === MAIN ? 0.5 : 1;
        const size =
          w.window === MAIN
            ? SHOT
            : {
                width: w.rect.right - w.rect.left,
                height: w.rect.bottom - w.rect.top,
              };
        return Promise.resolve(
          answer(
            [
              `window_id=${w.window} pid=${w.pid} elements=${items.length} snapshot_id=${id}`,
              "",
              ...items.map(
                (r, i) => `- [${i}] ${r.role} "${r.label}" [actions=[invoke]]`,
              ),
            ].join("\n"),
            {
              snapshot_id: id,
              window_bounds: {
                x: w.rect.left,
                y: w.rect.top,
                width: w.rect.right - w.rect.left,
                height: w.rect.bottom - w.rect.top,
              },
              elements: items.map((r, i) => {
                const [l, top, right, bottom] = r.box;
                return {
                  element_index: i,
                  element_token: `${id}:${i}`,
                  role: r.role,
                  label: r.label,
                  frame: { x: l, y: top, w: right - l, h: bottom - top },
                  screenshot_frame: {
                    x: (l - w.rect.left) * scale,
                    y: (top - w.rect.top) * scale,
                    w: (right - l) * scale,
                    h: (bottom - top) * scale,
                  },
                };
              }),
            },
            [
              {
                mimeType: "image/png",
                data: pngOf(size.width, size.height),
              },
            ],
          ),
        );
      }
      if (INPUT_TOOLS.has(name))
        t.inputs.push({
          name,
          args: structuredClone(args),
          at: performance.now(),
          title: w?.title,
        });
      return Promise.resolve(answer("Sent, effect not verified."));
    },
  };

  const desktop: DesktopCalls = {
    topWindows: () => structuredClone(t.windows),
    setTitle(window, title) {
      t.titles.push([window, title]);
      const w = find(window);
      if (w) w.title = title;
      return w !== undefined;
    },
    foreground: () => t.foreground,
    setForeground(window) {
      t.moves.push(["focus", window]);
      if (options.focus) t.foreground = window;
      return { joined: true, accepted: options.focus === true };
    },
    announce: (window) => void t.moves.push(["announce", window]),
    cursor: () => t.pointer,
    rootOwner: (window) =>
      find(window) ? (options.owners?.[window] ?? window) : 0,
    modifierHeld: () => false,
    sendKeys() {
      throw new Error("a real key press");
    },
  };
  const store = new GrantStore(join(dir, `grants-${++seq}.json`));
  for (const a of options.allowed ?? [chrome]) store.allowAlways(appKey(a));
  const core = createCore({
    platform: "win32",
    driver,
    desktop,
    resolveWindow: (id) => {
      const w = find(id);
      const identity = w && (options.identities?.[id] ?? APP_OF[w.pid]);
      return Promise.resolve(w && identity ? { pid: w.pid, identity } : null);
    },
    async raiseWindow(id) {
      t.moves.push(["front", id]);
      const w = find(id);
      if (!w) return false;
      t.windows = [w, ...t.windows.filter((x) => x !== w)];
      await t.raised?.();
      return true;
    },
    prompt: options.prompt ?? (() => Promise.resolve("deny")),
    grants: store,
    log: () => {},
    ownProcess: (pid) => (options.own ?? []).includes(pid),
    scrollSettle: { firstMs: 0, nextMs: 0 },
    popupReadyMs: 0,
    raisePollMs: 20,
    ...options.deps,
  });
  let id = 0;
  const call = (action: ComputerAction, args: Record<string, unknown> = {}) =>
    core.handleCall({
      kind: "call",
      id: String(++id),
      agent: { id: "agent-1", name: "Helper" },
      action,
      args,
    } satisfies ComputerCall);
  // Reads the window as the agent does; the element id of a row by its label.
  const read = async (window: number) => {
    const result = ok(await call("state", { window }));
    expect(result.snapshot).toBeDefined();
    const items = [...(t.trees.get(window) ?? [])];
    return (item: Item) => `${result.snapshot}:${items.indexOf(item)}`;
  };
  return Object.assign(t, { call, read, find });
}
type Setup = ReturnType<typeof setup>;

const ok = (result: ComputerResult) => {
  if (!result.ok) throw new Error(`${result.code}: ${result.error}`);
  return result;
};
const failed = (result: ComputerResult) => {
  expect(result.ok).toBe(false);
  return result as Extract<ComputerResult, { ok: false }>;
};
const windowsOf = async (t: Setup, identity: AppIdentity) =>
  ok(await t.call("apps")).apps?.find((a) => a.name === identity.name)?.windows;

// ---------------------------------------------------------------------------
// The popup in apps and state.

test("apps lists an allowed app's popup after its windows, with no title, and does not touch it", async () => {
  const t = setup({ windows: [list(), memo(), main()] });
  expect(await windowsOf(t, chrome)).toEqual([
    { window: MAIN, title: "Sign in" },
    { window: LIST, title: "" },
  ]);
  expect(t.titles).toEqual([]);
});

const taskbar = (className: string, more: Partial<TopWindow> = {}) =>
  win(LIST, EXPLORER, "", [0, 1040, 1920, 1080], { className, ...more });
test.each<[string, TopWindow, number?]>([
  ["a hidden window", list({ visible: false })],
  ["a cloaked window", list({ cloaked: true })],
  ["a minimized window", list({ minimized: true })],
  [
    "a window with no size",
    list({ rect: { left: 400, top: 300, right: 400, bottom: 300 } }),
  ],
  [
    "a window that clicks go through",
    list({ exStyle: LIST_STYLE | WS_EX_TRANSPARENT }),
  ],
  ["a popup of an app that is not allowed", list({ pid: NOTES })],
  ["a tooltip", list({ className: "tooltips_class32" })],
  ["the taskbar", taskbar("Shell_TrayWnd")],
  ["the taskbar of a second screen", taskbar("Shell_SecondaryTrayWnd")],
  ["the desktop", taskbar("Progman")],
  ["the desktop's worker window", taskbar("WorkerW")],
])("%s is no popup: not listed, and never given a title", async (_what, w) => {
  const t = setup({
    windows: [w, win(601, EXPLORER, "Files", [0, 0, 800, 600]), memo(), main()],
    allowed: [chrome, explorer],
  });
  const listed = ok(await t.call("apps")).apps!.flatMap((a) =>
    (a.windows ?? []).map((x) => x.window),
  );
  expect(listed.sort()).toEqual([MAIN, 601]);
  await t.call("state", { window: LIST });
  expect(t.titles).toEqual([]);
});

// Several packaged apps can share one process, and the companion's own
// windows can belong to an allowed program.
test("a popup counts for its own app: another app's in the same process, or the companion's own, is neither listed nor read", async () => {
  const other = setup({
    windows: [list(), main()],
    identities: { [LIST]: charmap },
  });
  expect(await windowsOf(other, chrome)).toEqual([
    { window: MAIN, title: "Sign in" },
  ]);
  expect(failed(await other.call("state", { window: LIST })).code).toBe(
    "app_denied",
  );
  expect(other.titles).toEqual([]);

  const own = setup({
    windows: [win(LIST, OWN, "", LIST_BOX), memo()],
    allowed: [charmap],
    own: [OWN],
  });
  expect(await windowsOf(own, charmap)).toEqual([
    { window: MEMO, title: "Notes" },
  ]);
  expect(failed(await own.call("state", { window: LIST })).code).toBe(
    "app_never_allowed",
  );
  expect(own.titles).toEqual([]);
});

test("state reads a popup: it has a title only during the read", async () => {
  const t = setup({ windows: [list(), memo(), main()] });
  const result = ok(await t.call("state", { window: LIST }));
  expect(result.tree).toContain(LOGIN.label);
  expect(t.reads).toEqual([LIST]);
  expect(t.titles).toHaveLength(2);
  expect(t.titles[0]).toEqual([LIST, expect.stringMatching(/./)]);
  expect(t.titles[1]).toEqual([LIST, ""]);
  // A window with a title keeps it.
  ok(await t.call("state", { window: MAIN }));
  expect(t.titles).toHaveLength(2);
});

test.each<[string, () => ToolResult]>([
  [
    "throws",
    () => {
      throw new Error("timed out");
    },
  ],
  ["fails", () => ({ isError: true, text: "No tree.", images: [] })],
])(
  "a read of a popup that %s takes the title off again",
  async (_how, fault) => {
    const t = setup({ windows: [list(), memo(), main()] });
    t.fault = fault;
    failed(await t.call("state", { window: LIST }));
    expect(t.reads).toEqual([LIST]);
    expect(t.find(LIST)!.title).toBe("");
  },
);

test("a scroll in a popup: its check reads work too, and the input finds no title", async () => {
  const t = setup({ windows: [list(), memo(), main()] });
  const result = ok(
    await t.call("scroll", { window: LIST, direction: "down" }),
  );
  // The rows did not move: only a read before and one after can tell.
  expect(result.moved).toBe(false);
  expect(t.inputs.map((i) => [i.name, i.title])).toEqual([["scroll", ""]]);
  expect(t.find(LIST)!.title).toBe("");
});

// ---------------------------------------------------------------------------
// Inputs in the main window under an open popup.

// In pixels of the screenshot. UNDER is (500, 400) on the screen: inside the
// list. BESIDE is (800, 700): outside it, but inside when the screenshot's
// scale is forgotten.
const UNDER = { x: 150, y: 150 };
const BESIDE = { x: 300, y: 300 };
type At = (item: Item) => string;
const INPUTS: [string, string, ComputerAction, (at: At) => object][] = [
  ["a click on an element", "click", "click", (at) => ({ element: at(PASS) })],
  ["a click at a point", "click", "click", () => UNDER],
  ["a right click", "click", "click", () => ({ ...UNDER, button: "right" })],
  ["a double click", "click", "click", () => ({ ...UNDER, double: true })],
  ["type at a point", "type_text", "type", () => ({ ...UNDER, text: "a" })],
  [
    "a drag from under it",
    "drag",
    "drag",
    () => ({ ...UNDER, toX: BESIDE.x, toY: BESIDE.y }),
  ],
  [
    "a drag to under it",
    "drag",
    "drag",
    (at) => ({ element: at(NEXT), toElement: at(PASS) }),
  ],
  [
    "a scroll on an element",
    "scroll",
    "scroll",
    (at) => ({ element: at(PASS), direction: "down" }),
  ],
  [
    "a scroll at a point",
    "scroll",
    "scroll",
    () => ({ ...UNDER, direction: "down" }),
  ],
];

test.each(INPUTS)(
  "%s under an open popup answers popup_covers and sends nothing; without the popup it is sent",
  async (_what, tool, action, args) => {
    const t = setup({ windows: [memo(), main()] });
    const at = await t.read(MAIN);
    const input = { window: MAIN, ...args(at) };
    ok(await t.call(action, input));
    expect(t.inputs.map((i) => i.name)).toEqual([tool]);

    t.windows.unshift(list());
    const refused = failed(await t.call(action, input));
    expect(refused.code).toBe("popup_covers");
    // The agent can go on: it reads that window.
    expect(refused.error).toContain(String(LIST));
    expect(t.inputs).toHaveLength(1);

    // Closed again: these places were read with no popup over them.
    t.windows.shift();
    ok(await t.call(action, input));
    expect(t.inputs).toHaveLength(2);
  },
);

test.each<[string, ComputerAction, (at: At) => object]>([
  ["a click beside the popup", "click", () => BESIDE],
  ["a click on an element beside it", "click", (at) => ({ element: at(NEXT) })],
  // Typing goes to the field, not to a point: it filters the list.
  ["type in an element", "type", (at) => ({ element: at(PASS), text: "a" })],
  ["a key", "key", () => ({ keys: "down" })],
  ["a scroll with no place", "scroll", () => ({ direction: "down" })],
])("%s is sent while a popup is open", async (_what, action, args) => {
  const t = setup({ windows: [list(), memo(), main()] });
  const at = await t.read(MAIN);
  ok(await t.call(action, { window: MAIN, ...args(at) }));
  expect(t.inputs).toHaveLength(1);
});

test.each<[string, TopWindow[]]>([
  ["a popup behind the window", [main(), list()]],
  ["another app's popup", [list({ pid: NOTES }), main()]],
  ["a hidden popup", [list({ visible: false }), main()]],
  [
    "a popup that clicks go through",
    [list({ exStyle: LIST_STYLE | WS_EX_TRANSPARENT }), main()],
  ],
])("%s covers nothing", async (_what, windows) => {
  const t = setup({ windows: [...windows, memo()] });
  await t.read(MAIN);
  ok(await t.call("click", { window: MAIN, ...UNDER }));
  expect(t.inputs).toHaveLength(1);
});

// Chrome's tree of the main window holds the rows of the open list. A click
// on one goes to the page under it.
test.each<[string, Box, Item]>([
  ["over the window", LIST_BOX, LOGIN],
  // A row there is out of view in the main window: no scroll shows it.
  [
    "past the window's lower edge",
    [400, 800, 600, 1000],
    { ...LOGIN, box: [410, 940, 590, 980] },
  ],
])(
  "a row of a popup %s, in the main window's tree, is never clicked there: popup_covers while it is open, an unknown element after it closed",
  async (_where, box, login) => {
    const popup = win(LIST, CHROME, "", box);
    const t = setup({ windows: [popup, memo(), main()] });
    t.trees.set(MAIN, [USER, PASS, NEXT, login]);
    const at = await t.read(MAIN);
    const row = { window: MAIN, element: at(login) };
    expect(failed(await t.call("click", row)).code).toBe("popup_covers");

    t.windows.shift();
    expect(failed(await t.call("click", row)).code).toBe("element_unknown");
    expect(t.inputs).toHaveLength(0);
    // The rest of that read is still good.
    ok(await t.call("click", { window: MAIN, element: at(NEXT) }));
    expect(t.inputs).toHaveLength(1);
  },
);

test.each<[string, boolean]>([
  ["opens", false],
  ["closes", true],
])(
  "a popup that %s while the main window is read: its rows are not clicked after it closed",
  async (_what, open) => {
    const t = setup({ windows: [...(open ? [list()] : []), memo(), main()] });
    t.trees.set(MAIN, [USER, LOGIN]);
    t.during = () => {
      if (open) t.windows.shift();
      else t.windows.unshift(list());
    };
    const at = await t.read(MAIN);
    t.during = undefined;
    t.windows = [memo(), main()];
    expect(
      failed(await t.call("click", { window: MAIN, element: at(LOGIN) })).code,
    ).toBe("element_unknown");
    expect(t.inputs).toHaveLength(0);
  },
);

// ---------------------------------------------------------------------------
// A click in the popup.

test("a click in a popup is one background click to the popup's own window, with another program in front and no title on it", async () => {
  const t = setup({ windows: [list(), memo(), main()] });
  expect(t.foreground).toBe(MEMO);
  const at = await t.read(LIST);
  ok(await t.call("click", { window: LIST, element: at(LOGIN) }));
  expect(
    t.inputs.map(({ name, args, title }) => ({ name, args, title })),
  ).toEqual([
    {
      name: "click",
      args: {
        pid: CHROME,
        window_id: LIST,
        element_token: at(LOGIN),
        delivery_mode: "background",
      },
      title: "",
    },
  ]);
  expect(t.moves).toEqual([]);
});

// Chrome ignores a click on a list that has just opened, and answers ok.
test("a click in a popup waits until the companion has known the popup for popupReadyMs", async () => {
  const t = setup({ windows: [memo(), main()], deps: { popupReadyMs: 150 } });
  await t.read(MAIN);
  t.windows.unshift(list());
  const before = performance.now();
  const at = await t.read(LIST);
  ok(await t.call("click", { window: LIST, element: at(LOGIN) }));
  expect(t.inputs).toHaveLength(1);
  // A timer may fire a little early.
  expect(t.inputs[0].at - before).toBeGreaterThanOrEqual(145);
});

test("a click in a popup that moved since its read, or on a row outside it, is refused", async () => {
  const t = setup({ windows: [list(), memo(), main()] });
  // The last row of a long list: scrolled out of its view.
  const below: Item = { ...LOGIN, label: "Last", box: [410, 520, 590, 560] };
  t.trees.set(LIST, [LOGIN, below]);
  const at = await t.read(LIST);
  expect(
    failed(await t.call("click", { window: LIST, element: at(below) })).code,
  ).toBe("popup_moved");

  t.find(LIST)!.rect.top += 40;
  t.find(LIST)!.rect.bottom += 40;
  for (const target of [{ element: at(LOGIN) }, { x: 50, y: 50 }])
    expect(
      failed(await t.call("click", { window: LIST, ...target })).code,
    ).toBe("popup_moved");
  expect(t.inputs).toHaveLength(0);
  // A new read is enough.
  const again = await t.read(LIST);
  ok(await t.call("click", { window: LIST, element: again(LOGIN) }));
  expect(t.inputs).toHaveLength(1);
});

test("a click at a point of a popup that was never read is refused", async () => {
  const t = setup({ windows: [list(), memo(), main()] });
  expect(
    failed(await t.call("click", { window: LIST, x: 50, y: 50 })).code,
  ).toBe("popup_moved");
  expect(t.inputs).toHaveLength(0);
});

// An app can hide a closed popup and keep its window for the next time. The
// driver posts a click to it by its handle and answers ok.
test("a click in a popup that closed since its read, but whose window still exists, is refused", async () => {
  for (const target of ["row", "point"]) {
    const t = setup({ windows: [list(), memo(), main()] });
    const at = await t.read(LIST);
    t.find(LIST)!.visible = false;
    const result = await t.call("click", {
      window: LIST,
      ...(target === "row" ? { element: at(LOGIN) } : { x: 50, y: 50 }),
    });
    expect(failed(result).code).toBe("window_unavailable");
    expect(t.inputs).toHaveLength(0);
  }
});

test("a click in a popup under the member's pointer is sent, and the answer says that it may do nothing", async () => {
  const clickWith = async (pointer: { x: number; y: number } | null) => {
    const t = setup({ windows: [list(), memo(), main()] });
    t.pointer = pointer;
    const at = await t.read(LIST);
    const result = ok(
      await t.call("click", { window: LIST, element: at(LOGIN) }),
    );
    expect(t.inputs).toHaveLength(1);
    return result.detail;
  };
  const away = await clickWith({ x: 610, y: 400 });
  expect(await clickWith(null)).toBe(away);
  expect(await clickWith({ x: 500, y: 320 })).not.toBe(away);
});

// ---------------------------------------------------------------------------
// raise.

const raise = (t: Setup, window = MAIN) => t.call("raise", { window });

// Chrome sees that its window shows only when it is told: Windows sends no
// event for a window that came to the front without the focus.
test("raise puts the window in front, gives it the focus, tells other programs of it also when Windows kept the focus, and says which", async () => {
  const moved = setup({ windows: [memo(), main()], focus: true });
  const kept = setup({ windows: [memo(), main()], focus: false });
  const yes = ok(await raise(moved));
  const no = ok(await raise(kept));
  for (const t of [moved, kept])
    expect(t.moves).toEqual([
      ["front", MAIN],
      ["focus", MAIN],
      ["announce", MAIN],
    ]);
  expect(yes.detail).toContain("focus");
  expect(yes.detail).not.toMatch(/\bnot\b/);
  expect(no.detail).toContain("focus");
  expect(no.detail).toMatch(/\bnot\b/);
});

test.each<[string, (t: Setup) => void, (t: Setup) => void]>([
  ["the focus comes", () => {}, (t) => void (t.foreground = MAIN)],
  [
    "the window shows",
    (t) => {
      t.foreground = MAIN;
      t.find(MAIN)!.cloaked = true;
    },
    (t) => void (t.find(MAIN)!.cloaked = false),
  ],
])(
  "raise waits for its effect: %s a moment later",
  async (_what, first, then) => {
    const at = ok(
      await raise(setup({ windows: [memo(), main()], focus: true })),
    ).detail;
    const t = setup({
      windows: [memo(), main()],
      deps: { raisePollMs: 2000 },
    });
    t.raised = () => {
      first(t);
      setTimeout(() => then(t), 30);
    };
    expect(ok(await raise(t)).detail).toBe(at);
  },
);

test.each<[string, Partial<TopWindow>]>([
  ["hidden", { visible: false }],
  ["cloaked", { cloaked: true }],
  ["minimized", { minimized: true }],
])("raise fails when the window stays %s", async (_state, state) => {
  const t = setup({ windows: [memo(), main()], focus: true });
  t.raised = () => void Object.assign(t.find(MAIN)!, state);
  expect(failed(await raise(t)).code).toBe("raise_failed");
});

// Another window that stays in front of the raised one.
const over = (className: string, exStyle: number, more = {}) =>
  win(700, NOTES, "", SCREEN, { className, exStyle, ...more });
const raiseUnder = async (cover?: TopWindow) => {
  const t = setup({ windows: [memo(), main()] });
  if (cover) t.raised = () => void t.windows.unshift(cover);
  return raise(t);
};

test.each(["Progman", "WorkerW"])(
  "raise fails when the desktop (%s) stays over the window",
  async (className) => {
    // A tool window: the class decides before the style.
    expect(failed(await raiseUnder(over(className, DESKTOP_STYLE))).code).toBe(
      "raise_failed",
    );
  },
);

test("raise tells that another window still covers it, and is no error", async () => {
  const free = ok(await raiseUnder()).detail;
  const covered = ok(await raiseUnder(over("Game", APP_STYLE))).detail;
  expect(covered).toBeDefined();
  expect(covered).not.toBe(free);
});

test.each<[string, TopWindow]>([
  // The overlays seen over a whole screen.
  ["a layered tool window", over("CEF-OSC-WIDGET", 0x8080080)],
  ["the driver's own overlay", over("Cua.AgentCursorOverlay", 0x80800a0)],
  ["a tool window", over("Bar", 0x80)],
  ["a layered window", over("Glass", 0x80000)],
  ["a window that clicks go through", over("Glass", WS_EX_TRANSPARENT)],
  ["a hidden window", over("Game", APP_STYLE, { visible: false })],
  ["a cloaked window", over("Game", APP_STYLE, { cloaked: true })],
  ["a minimized window", over("Game", APP_STYLE, { minimized: true })],
  [
    "a window over a part of it",
    over("Game", APP_STYLE, {
      rect: { left: 0, top: 0, right: 1199, bottom: 1080 },
    }),
  ],
])("raise does not count %s as a cover", async (_what, cover) => {
  expect(ok(await raiseUnder(cover)).detail).toBe(
    ok(await raiseUnder()).detail,
  );
});

test("raise on a popup raises the window it belongs to, never the popup", async () => {
  const t = setup({
    windows: [memo(), list(), main()],
    owners: { [LIST]: MAIN },
    focus: true,
  });
  ok(await raise(t, LIST));
  expect(t.moves).toEqual([
    ["front", MAIN],
    ["focus", MAIN],
    ["announce", MAIN],
  ]);
});

test.each<[string, Record<number, number>]>([
  ["no owner", {}],
  ["an owner that is gone", { [LIST]: 0 }],
  // No grant and no prompt for that app came before.
  ["an owner of another program", { [LIST]: MEMO }],
])("raise on a popup with %s moves nothing", async (_what, owners) => {
  const t = setup({ windows: [memo(), list(), main()], owners, focus: true });
  expect(failed(await raise(t, LIST)).code).toBe("raise_failed");
  expect(t.moves).toEqual([]);
});

// The member's next key would go to the raised window, not to the prompt.
test("raise is refused while any prompt waits at the computer, also after its card expired; the member's answer ends that", async () => {
  let answer!: (a: PromptAnswer) => void;
  const t = setup({
    windows: [memo(), main()],
    focus: true,
    prompt: () => new Promise((resolve) => (answer = resolve)),
    deps: { promptWaitMs: 5, promptRemoteMs: 1 },
  });
  expect(failed(await t.call("state", { window: MEMO })).code).toBe(
    "app_unanswered",
  );
  expect(failed(await raise(t)).code).toBe("prompt_open");
  expect(t.moves).toEqual([]);
  answer("deny");
  await Bun.sleep(0);
  ok(await raise(t));
  expect(t.moves).toContainEqual(["focus", MAIN]);
});

test("a prompt that opens while raise works keeps the focus", async () => {
  const t = setup({
    windows: [memo(), main()],
    focus: true,
    prompt: () => new Promise(() => {}),
    deps: { promptWaitMs: 5 },
  });
  t.raised = async () => void (await t.call("state", { window: MEMO }));
  expect(failed(await raise(t)).code).toBe("prompt_open");
  expect(t.moves).toEqual([["front", MAIN]]);
  expect(t.foreground).toBe(MEMO);
});
