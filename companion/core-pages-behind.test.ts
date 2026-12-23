// Windows: a web page behind the shown one (task 28f4fdd8). Chrome can keep
// the page of another tab in the window's tree, at frames that belong to no
// place on the screen, and a click on one of its elements lands on the shown
// page and answers ok. The companion leaves such a page out of a read, and
// refuses an input when the shown page moved or changed since the read.
// internal-docs/computer-use.md, "Pages behind".
import { test, expect, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CHECK_SESSION, createCore, type CoreDeps } from "./core";
import { GrantStore, appKey, type AppIdentity } from "./grants";
import type { ToolResult } from "./mcp";
import type {
  ComputerAction,
  ComputerCall,
  ComputerResult,
} from "../shared/computer-protocol";
import { fakeDriver } from "./test-fixtures/driver";
import { encodePng, placePng } from "./test-fixtures/png";
import { charmap, desktop, mac } from "./test-fixtures/apps";

const dir = mkdtempSync(join(tmpdir(), "companion-pages-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const WINDOW = 701;
const PID = 6000;
const chrome = desktop(
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "Google Chrome",
);

// ---------------------------------------------------------------------------
// A window as UI Automation sees it, and Cua Driver 0.68.0's read of it.

type Box = [x: number, y: number, w: number, h: number];
interface Node {
  role: string;
  name?: string;
  value?: string;
  id?: string;
  at?: Box;
  // No element_index: a pane, or display-only text (an observation).
  plain?: boolean;
  kids?: Node[];
}
interface View {
  // window_bounds; "none": the read does not give it.
  bounds: Box | "none";
  root: Node;
}

// The numbers of the measurement: Chrome maximized on a 1920x1080 monitor at
// 96 dpi. The window's rectangle has 8 hidden pixels on each side, and the
// page behind is higher than the shown one by the height of Chrome's bars.
const BOUNDS: Box = [908, -1088, 1936, 1096];
const SHOWN: Box = [916, -993, 1920, 993];
const BEHIND: Box = [916, -1080, 1920, 993];
// The same page under an information bar.
const UNDER_BAR: Box = [916, -937, 1920, 937];

const button = (name: string, at: Box = [956, -953, 160, 40]): Node => ({
  role: "Button",
  name,
  at,
});
const text = (name: string): Node => ({ role: "Text", name, plain: true });
const buttons = (prefix: string, count: number, top = -950): Node[] =>
  Array.from({ length: count }, (_, i) =>
    button(`${prefix} ${i}`, [956, top + i * 20, 160, 18]),
  );
const page = (name: string, at: Box, kids: Node[], url?: string): Node => ({
  role: "Document",
  name,
  value: url ?? `https://${name.replaceAll(" ", "-")}.example/page`,
  id: "RootWebArea",
  at,
  kids,
});

// Chrome's own part of the window: the toolbar, and the shown pages at the
// depth where Chrome has them (7).
const browser = (shown: Node[], toolbar: Node[] = [button("Reload")]): Node => {
  let node: Node = { role: "Pane", plain: true, kids: shown };
  for (let i = 0; i < 4; i++)
    node = { role: "Pane", plain: true, kids: [node] };
  return {
    role: "Pane",
    name: "Google Chrome",
    plain: true,
    kids: [...toolbar, node],
  };
};
const chromeWindow = (
  behind: Node[],
  shown: Node[],
  options: { bounds?: Box | "none"; toolbar?: Node[] } = {},
): View => ({
  bounds: options.bounds ?? BOUNDS,
  root: {
    role: "Window",
    name: "Google Chrome",
    plain: true,
    kids: [...behind, browser(shown, options.toolbar)],
  },
});

interface Walked {
  index?: number;
  depth: number;
  web: boolean;
  node: Node;
}
// The driver's walk: depth first, cut at max_elements nodes (250 by default)
// or at timeout_ms (1000 by default).
function walk(root: Node, max: number, timeoutMs: number, nodeMs: number) {
  const seen: Walked[] = [];
  let reason: string | undefined;
  let index = 0;
  const visit = (node: Node, depth: number, web: boolean) => {
    if (reason) return;
    if (seen.length >= max) return void (reason = "node_budget");
    if ((seen.length + 1) * nodeMs > timeoutMs)
      return void (reason = "timeout");
    seen.push({
      ...(node.plain ? {} : { index: index++ }),
      depth,
      web,
      node,
    });
    for (const kid of node.kids ?? [])
      visit(kid, depth + 1, web || node.role === "Document");
  };
  visit(root, 0, false);
  return { seen, reason };
}

// format_node_line: names and values are raw, line breaks included.
const line = ({ index, depth, node }: Walked): string => {
  const name = node.name !== undefined ? ` "${node.name}"` : "";
  if (index === undefined) return `${"  ".repeat(depth)}- ${node.role}${name}`;
  const attrs = [
    ...(node.value !== undefined ? [`value="${node.value}"`] : []),
    ...(node.id ? [`id=${node.id}`] : []),
    "actions=[invoke]",
  ];
  return `${"  ".repeat(depth)}- [${index}] ${node.role}${name} [${attrs.join(" ")}]`;
};

type Fault = "error" | "throw" | "degraded" | "empty";
interface Read {
  args: Record<string, unknown>;
  check: boolean;
  snapshot: string;
  text: string;
  png: string;
}

let seq = 0;
function setup(
  first: View,
  options: { identity?: AppIdentity; platform?: NodeJS.Platform } = {},
) {
  const identity = options.identity ?? chrome;
  // The other tools answer as the shared fake driver does.
  const fake = fakeDriver(new Map());
  let view: View | ((read: number) => View) = first;
  let nodeMs = 1;
  const faults: (Fault | undefined)[] = [];
  const reads: Read[] = [];
  // Every driver call in order: "read", "check", or the input tool.
  const order: string[] = [];

  function windowState(args: Record<string, unknown>): ToolResult {
    const n = reads.length;
    const now = typeof view === "function" ? view(n) : view;
    const snapshot = "s" + (n + 1).toString(16).padStart(8, "0");
    const check = args.session === CHECK_SESSION;
    // Each read of the agent has its own picture; the check reads see equal
    // pixels, so only the rows can tell a change.
    const png = encodePng(placePng(200, 100, check ? 99 : n + 1));
    const fault = faults.shift();
    const { seen, reason } = walk(
      fault === "empty" || fault === "degraded"
        ? { role: "Window", name: "Google Chrome", plain: true }
        : now.root,
      Number(args.max_elements ?? 250),
      Number(args.timeout_ms ?? 1000),
      nodeMs,
    );
    const rows = seen.filter((w) => w.index !== undefined);
    const tree = [
      `window_id=${WINDOW} pid=${PID} elements=${rows.length} snapshot_id=${snapshot}`,
      ...(reason
        ? [`⚠️ PARTIAL TREE: ${reason} after ${seen.length} node(s)`]
        : []),
      "",
      ...seen.map(line),
    ].join("\n");
    reads.push({
      args: structuredClone(args),
      check,
      snapshot,
      text: tree,
      png,
    });
    order.push(check ? "check" : "read");
    if (fault === "throw") throw new Error("the driver did not answer in time");
    if (fault === "error")
      return { isError: true, text: "The tree could not be read.", images: [] };
    const [ox, oy] = now.bounds === "none" ? [0, 0] : now.bounds;
    return {
      isError: false,
      text: tree,
      images:
        args.include_screenshot === false
          ? []
          : [{ mimeType: "image/png", data: png }],
      structured: {
        snapshot_id: snapshot,
        window_id: WINDOW,
        pid: PID,
        ...(now.bounds === "none"
          ? {}
          : {
              window_bounds: {
                x: now.bounds[0],
                y: now.bounds[1],
                width: now.bounds[2],
                height: now.bounds[3],
              },
            }),
        ...(reason ? { truncated: true, truncation_reason: reason } : {}),
        ...(fault === "degraded"
          ? { degraded: true, degraded_reason: "The tree is not available." }
          : {}),
        elements: rows.map(({ index, depth, web, node }) => ({
          element_index: index,
          element_token: `${snapshot}:${index}`,
          role: node.role,
          depth,
          ...(web ? { in_web_content: true } : {}),
          label: node.name ?? node.value ?? "",
          ...(node.value ? { value: node.value } : {}),
          ...(node.at
            ? {
                frame: box(node.at),
                screenshot_frame: box([
                  node.at[0] - ox,
                  node.at[1] - oy,
                  node.at[2],
                  node.at[3],
                ]),
              }
            : {}),
        })),
        // No index, and no frame on Windows.
        observations: seen
          .filter((w) => w.index === undefined && w.node.name !== undefined)
          .map(({ depth, node }) => ({
            role: node.role,
            label: node.name,
            depth,
          })),
      },
    };
  }

  const driver: CoreDeps["driver"] = {
    async call(name, args, timeoutMs) {
      if (name === "get_window_state") return windowState(args);
      order.push(name);
      return fake.call(name, args, timeoutMs);
    },
  };
  const store = new GrantStore(join(dir, `grants-${++seq}.json`));
  store.allowAlways(appKey(identity));
  const core = createCore({
    platform: options.platform ?? "win32",
    driver,
    resolveWindow: () => Promise.resolve({ pid: PID, identity }),
    prompt: () => Promise.resolve("deny"),
    grants: store,
    log: () => {},
    ownProcess: () => false,
    scrollSettle: { firstMs: 0, nextMs: 0 },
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

  // The agent reads the window.
  const state = async (args: Record<string, unknown> = {}) => {
    const result = ok(await call("state", args));
    const tree = result.tree ?? "";
    return {
      result,
      tree,
      // What the agent is told: the tree and the detail.
      told: `${tree}\n${result.detail ?? ""}`,
      // The element id of the row the agent sees with this name.
      id: (name: string): string => {
        const row = tree
          .split("\n")
          .find((l) => l.includes(`"${name}"`) && ROW.test(l));
        if (!row) throw new Error(`the agent sees no row "${name}"`);
        return `${result.snapshot}:${ROW.exec(row)![1]}`;
      },
    };
  };
  return {
    call,
    state,
    reads,
    order,
    faults,
    inputs: () => fake.inputCalls().map((c) => c.name),
    show: (next: View | ((read: number) => View)) => void (view = next),
    slow: (ms: number) => void (nodeMs = ms),
  };
}

const ROW = /^\s*- \[(\d+)\]\s/;
const box = ([x, y, w, h]: Box) => ({ x, y, w, h });
const rowsOf = (tree: string) => tree.split("\n").filter((l) => ROW.test(l));
const ok = (result: ComputerResult) => {
  if (!result.ok) throw new Error(`${result.code}: ${result.error}`);
  return result;
};
const codeOf = (result: ComputerResult) => (result.ok ? "ok" : result.code);
// The id the driver gave a row of a read, also a row the agent did not see.
const driverId = (read: Read, name: string): string => {
  const row = read.text
    .split("\n")
    .find((l) => l.includes(`"${name}"`) && ROW.test(l));
  if (!row) throw new Error(`the driver gave no row "${name}"`);
  return `${read.snapshot}:${ROW.exec(row)![1]}`;
};

// The lines the agent is told that are not from the driver's read (its
// header, with the driver's count, may change).
const added = (told: string, read: Read): string[] => {
  const strip = (l: string) => l.replace(/ frame=[-\d,]+/, "").trim();
  const driver = new Set(read.text.split("\n").map(strip));
  return told
    .split("\n")
    .filter((l) => !l.startsWith("window_id=") && !driver.has(strip(l)));
};

// ---------------------------------------------------------------------------
// What a read shows.

const mail = (kids: Node[] = [button("Send mail")], at: Box = BEHIND) =>
  page("mail", at, kids);
const shop = (kids: Node[] = [button("Buy")], at: Box = SHOWN) =>
  page("shop", at, kids);
const SAME = () => chromeWindow([mail()], [shop()]);

test("a page behind is not in the read, its elements cannot be clicked, and the shown page works", async () => {
  const t = setup(
    chromeWindow(
      [mail(), page("news", BEHIND, [button("Subscribe")])],
      [shop([text("Two items in the cart"), button("Buy")])],
    ),
  );
  const seen = await t.state();
  for (const name of ["mail", "Send mail", "news", "Subscribe"]) {
    expect(seen.tree).not.toContain(name);
    const result = await t.call("click", {
      element: driverId(t.reads[0], name),
    });
    expect(codeOf(result)).toBe("element_unknown");
  }
  expect(t.inputs()).toEqual([]);

  // The shown page and Chrome's own rows are all there.
  expect(seen.tree).toContain("Two items in the cart");
  for (const name of ["shop", "Buy", "Reload"]) seen.id(name);
  ok(await t.call("click", { element: seen.id("Buy") }));
  expect(t.inputs()).toEqual(["click"]);

  // One line says that two pages are left out.
  const lines = added(seen.told, t.reads[0]);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(/\b(2|two)\b/i);
});

// Which Documents are a page behind. The rows of every other page stay.
const nested = page("embedded", [1000, -800, 600, 400], [button("Play")]);
const searchIcon: Node = {
  role: "Document",
  name: "Search icon",
  id: "RootWebArea",
  at: [1078, -1029, 24, 24],
};
const topPage = (at: Box, bounds: Box | "none", rest: Node[] = []): View => ({
  bounds,
  root: {
    role: "Window",
    name: "App",
    plain: true,
    kids: [mail([button("Send mail"), nested], at), ...rest],
  },
});
test.each<[string, "left out" | "kept", View]>([
  [
    "another page is shown, and the window gives no size",
    "left out",
    chromeWindow([mail()], [shop()], { bounds: "none" }),
  ],
  [
    "another page is shown, and its place is not the window's corner",
    "left out",
    chromeWindow([mail(undefined, [960, -1040, 1920, 993])], [shop()]),
  ],
  [
    "two narrow pages of a split view are shown",
    "left out",
    chromeWindow(
      [mail()],
      [
        shop(undefined, [929, -989, 320, 976]),
        page("notes", [1260, -989, 1570, 976], [button("Save")]),
      ],
    ),
  ],
  [
    "no other page, but it is too short for its window",
    "left out",
    topPage(BEHIND, BOUNDS),
  ],
  [
    "it fills its window, with a page inside it",
    "kept",
    topPage([916, -1080, 1920, 1080], BOUNDS),
  ],
  [
    "it fills its window, next to a small icon page",
    "kept",
    topPage([916, -1080, 1920, 1080], BOUNDS, [
      { role: "Pane", plain: true, kids: [searchIcon] },
    ]),
  ],
  [
    "it fills a maximized window with no frame at 240 dpi",
    "kept",
    topPage([0, 0, 3840, 2064], [-16, -16, 3872, 2096]),
  ],
  [
    "it is short, and not at the window's corner",
    "kept",
    topPage([1300, -700, 900, 400], BOUNDS),
  ],
])("a page right under the window: %s: %s", async (_label, verdict, view) => {
  const t = setup(view);
  const seen = await t.state();
  const sent = driverId(t.reads[0], "Send mail");
  if (verdict === "left out") {
    expect(seen.tree).not.toContain("Send mail");
    expect(codeOf(await t.call("click", { element: sent }))).toBe(
      "element_unknown",
    );
  } else {
    expect(seen.id("Send mail")).toBe(sent);
    expect(seen.id("Play")).toBe(driverId(t.reads[0], "Play"));
    ok(await t.call("click", { element: sent }));
    expect(t.inputs()).toEqual(["click"]);
  }
  // Every page deeper in the window stays.
  for (const name of ["shop", "Buy", "notes", "Save"])
    if (t.reads[0].text.includes(`"${name}"`)) seen.id(name);
});

// The rule is for Chromium on Windows: the same shape in another app, or on
// a Mac, keeps its rows, and its inputs cost no more reads.
test.each<[string, AppIdentity, NodeJS.Platform, string | undefined]>([
  ["a Windows app with text documents", charmap, "win32", undefined],
  [
    "a Mac browser",
    mac("/Applications/Google Chrome.app", "Google Chrome"),
    "darwin",
    "RootWebArea",
  ],
])(
  "%s: a document right under the window stays, and a click makes no check read",
  async (_label, identity, platform, id) => {
    const t = setup(chromeWindow([{ ...mail(), id }], [{ ...shop(), id }]), {
      identity,
      platform,
    });
    const seen = await t.state();
    seen.id("Buy");
    ok(await t.call("click", { element: seen.id("Send mail") }));
    expect(t.order).toEqual(["read", "click"]);
  },
);

test("line breaks and look-alike rows in the text of a page do not break the cut", async () => {
  const draft = [
    "Dear all,",
    "- a line that starts like a row",
    '  - [1] Button "Fake row"',
    "[2] not a row",
    "",
    "Regards",
  ].join("\n");
  const t = setup(
    chromeWindow(
      [
        mail([
          { role: "Edit", name: "Draft", value: draft },
          button("Send mail"),
        ]),
      ],
      [
        shop([
          // The shown page quotes the row of a hidden element.
          { role: "Edit", name: "Note", value: 'Hello\n- [2] Button "Quote"' },
          button("Buy"),
        ]),
      ],
    ),
  );
  const seen = await t.state();
  for (const part of [...draft.split("\n").filter(Boolean), "Send mail"])
    expect(seen.tree).not.toContain(part);
  // Draft and Send mail, the hidden rows 1 and 2.
  for (const row of [1, 2])
    expect(
      codeOf(
        await t.call("click", { element: `${seen.result.snapshot}:${row}` }),
      ),
    ).toBe("element_unknown");
  expect(t.inputs()).toEqual([]);
  seen.id("Note");
  ok(await t.call("click", { element: seen.id("Buy") }));
});

// ---------------------------------------------------------------------------
// A page behind that fills the driver's 250 rows.

const longMail = (count = 1200) => mail(buttons("Mail", count, -1040));
const longView = () => chromeWindow([longMail()], [shop()]);

test("a long page behind: the read goes past it, and rows, ids and picture come from that read", async () => {
  const t = setup(longView());
  const seen = await t.state({ screenshot: true });
  // The first read never reached the shown page.
  expect(t.reads[0].text).not.toContain('"Buy"');
  // Both in the agent's session: the driver takes its input by the last one.
  expect(t.order).toEqual(["read", "read"]);
  expect(seen.tree).not.toContain('"Mail ');
  expect(seen.result.snapshot).toBe(t.reads[1].snapshot);
  expect(seen.result.png).toBe(t.reads[1].png);
  for (const read of t.reads)
    expect(
      codeOf(await t.call("click", { element: driverId(read, "Mail 7") })),
    ).toBe("element_unknown");
  expect(t.inputs()).toEqual([]);
  ok(await t.call("click", { element: seen.id("Buy") }));
  expect(t.inputs()).toEqual(["click"]);
});

test("a long shown page after a long page behind: the agent gets a normal read, and only the rows it sees are usable", async () => {
  const t = setup(chromeWindow([longMail()], [shop(buttons("Item", 900))]));
  const seen = await t.state();
  const rows = rowsOf(seen.tree);
  expect(rows.length).toBeLessThanOrEqual(250);
  expect(rows.length).toBeGreaterThan(200);
  // One line about the page behind, one about the rows left out: the
  // driver's read is complete, so it does not say it.
  expect(added(seen.told, t.reads[1])).toHaveLength(2);
  const items = rows.filter((l) => l.includes('"Item ')).length;
  // The first items, with none left out between them.
  for (const i of [0, items - 1]) seen.id(`Item ${i}`);
  const next = driverId(t.reads.at(-1)!, `Item ${items}`);
  expect(codeOf(await t.call("click", { element: next }))).toBe(
    "element_unknown",
  );
  expect(t.inputs()).toEqual([]);
  ok(await t.call("click", { element: seen.id(`Item ${items - 1}`) }));
});

test("a long shown page with no page behind is read once, as before", async () => {
  const t = setup(chromeWindow([], [shop(buttons("Item", 900))]));
  const seen = await t.state();
  seen.id("Item 100");
  expect(t.order).toEqual(["read"]);
});

// No shown page in the read: the agent gets no row of the page behind, is
// told something, and can still use the picture.
test.each<[string, (t: ReturnType<typeof setup>) => void, View]>([
  [
    "the second read fails",
    (t) => t.faults.push(undefined, "error"),
    longView(),
  ],
  [
    "the second read throws",
    (t) => t.faults.push(undefined, "throw"),
    longView(),
  ],
  [
    "the second read is degraded",
    (t) => t.faults.push(undefined, "degraded"),
    longView(),
  ],
  [
    "the second read is empty",
    (t) => t.faults.push(undefined, "empty"),
    longView(),
  ],
  [
    "the second read is too slow",
    (t) => t.slow(3),
    chromeWindow([longMail(4000)], [shop()]),
  ],
  [
    "the window has only the page behind",
    () => {},
    chromeWindow([longMail(9)], []),
  ],
  [
    "the only other page is an icon of the toolbar",
    () => {},
    chromeWindow([longMail(9)], [], {
      toolbar: [button("Reload"), searchIcon],
    }),
  ],
])(
  "no shown page is found (%s): no row of the page behind, a picture, and a click by place works",
  async (_label, arrange, view) => {
    const t = setup(view);
    arrange(t);
    const seen = await t.state({ screenshot: true });
    expect(seen.tree).not.toContain("mail");
    expect(seen.tree).not.toContain('"Mail ');
    // Not only the line a read with a shown page has.
    const normal = await setup(SAME()).state();
    expect(seen.result.detail).toBeTruthy();
    expect(seen.result.detail).not.toBe(normal.result.detail);
    expect(seen.result.png).toBeDefined();
    for (const read of t.reads)
      expect(
        codeOf(await t.call("click", { element: `${read.snapshot}:3` })),
      ).toBe("element_unknown");
    expect(t.inputs()).toEqual([]);
    // Nothing to compare with: the place in the picture is what the agent
    // was told to use.
    ok(await t.call("click", { x: 50, y: 60 }));
    expect(t.inputs()).toEqual(["click"]);
  },
);

// ---------------------------------------------------------------------------
// The shown page moved or changed between the read and the input.

const INPUTS: [
  ComputerAction,
  string,
  (id: string) => Record<string, unknown>,
][] = [
  ["click", "click", (id) => ({ element: id })],
  ["click", "click", () => ({ x: 50, y: 60 })],
  ["type", "type_text", () => ({ x: 50, y: 60, text: "hi" })],
  ["drag", "drag", () => ({ x: 50, y: 60, toX: 90, toY: 60 })],
];

test.each<[string, View, View]>([
  [
    "an information bar pushed it down",
    SAME(),
    chromeWindow([mail()], [shop(undefined, UNDER_BAR)]),
  ],
  [
    "another tab is shown at the same place",
    SAME(),
    chromeWindow([page("shop", BEHIND, [])], [mail(undefined, SHOWN)]),
  ],
  ["it is gone", SAME(), chromeWindow([mail()], [])],
  [
    "a bar pushed it down, behind a long page",
    longView(),
    chromeWindow([longMail()], [shop(undefined, UNDER_BAR)]),
  ],
])(
  "the shown page changed (%s): click, type and drag are refused until the agent reads again",
  async (_label, before, after) => {
    for (const [action, tool, args] of INPUTS) {
      const t = setup(before);
      const seen = await t.state();
      const id = seen.id("Buy");
      t.show(after);
      // Twice: the refusal does not make the new place the known one.
      for (let i = 0; i < 2; i++)
        expect(codeOf(await t.call(action, args(id)))).toBe("page_moved");
      expect(t.inputs()).toEqual([]);
      const again = await t.state();
      ok(await t.call(action, args(again.id("Reload"))));
      expect(t.inputs()).toEqual([tool]);
    }
  },
);

const split = (): View =>
  chromeWindow(
    [],
    [
      shop(buttons("Item", 400), [929, -989, 937, 976]),
      page("notes", [1886, -989, 937, 976], [button("Save")]),
    ],
  );
const at = (url: string, kids?: Node[]) =>
  chromeWindow([mail()], [page("shop", SHOWN, kids ?? [button("Buy")], url)]);
test.each<[string, View, View]>([
  ["nothing", SAME(), SAME()],
  [
    "only its title, its query and its hash",
    at("https://shop.example/cart?step=1#top"),
    chromeWindow(
      [mail()],
      [
        page(
          "(1) shop",
          SHOWN,
          [button("Buy")],
          "https://shop.example/cart?step=2#end",
        ),
      ],
    ),
  ],
  [
    "only what is on it",
    at("https://shop.example/"),
    at("https://shop.example/", [button("Buy"), button("More")]),
  ],
  [
    "only the page behind",
    SAME(),
    chromeWindow([page("news", BEHIND, [button("Subscribe")])], [shop()]),
  ],
  [
    "only an icon of the toolbar",
    chromeWindow([mail()], [shop()], { toolbar: [searchIcon] }),
    chromeWindow([mail()], [shop()], {
      toolbar: [{ ...searchIcon, at: [1200, -1029, 24, 24] }],
    }),
  ],
  ["nothing, behind a long page", longView(), longView()],
  // The agent's read stops at 250 rows in the first page of a split view:
  // the second page, which the check read finds, is not a new one.
  ["nothing, in a split view longer than a read", split(), split()],
])(
  "what changed: %s: click, type and drag go through, after one check read",
  async (_label, before, after) => {
    for (const [action, tool, args] of INPUTS) {
      const t = setup(before);
      const seen = await t.state();
      const id = seen.id(seen.tree.includes('"Buy"') ? "Buy" : "Item 3");
      t.show(after);
      const reads = t.order.length;
      ok(await t.call(action, args(id)));
      expect(t.order.slice(reads, reads + 2)).toEqual(["check", tool]);
      expect(t.inputs()).toEqual([tool]);
    }
  },
);

// A check read that says nothing does not stop the agent, even when the page
// did move.
test.each<[string, (t: ReturnType<typeof setup>) => void]>([
  ["fails", (t) => t.faults.push("error")],
  ["throws", (t) => t.faults.push("throw")],
  ["is degraded", (t) => t.faults.push("degraded")],
  ["is cut by its time limit", (t) => t.slow(1000)],
])(
  "the check read %s: click, type and drag go through",
  async (_label, arrange) => {
    for (const [action, tool, args] of INPUTS) {
      const t = setup(SAME());
      const seen = await t.state();
      t.show(chromeWindow([mail()], [shop(undefined, UNDER_BAR)]));
      arrange(t);
      ok(await t.call(action, args(seen.id("Buy"))));
      expect(t.order.slice(0, 3)).toEqual(["read", "check", tool]);
    }
  },
);

test("a click by place in a window that was never read goes through", async () => {
  const t = setup(SAME());
  ok(await t.call("click", { x: 50, y: 60 }));
  expect(t.inputs()).toEqual(["click"]);
});

// ---------------------------------------------------------------------------
// The checks after a drag and a scroll look at the shown page only.

const ticker = (n: number) =>
  mail(["a", "b", "c", "d"].map((k) => button(`Price ${k} ${n}`)));

test("a page behind that changes by itself is not a change after a drag, or a move after a scroll", async () => {
  const t = setup(SAME());
  t.show((n) => chromeWindow([ticker(n)], [shop(buttons("Item", 5))]));
  await t.state();
  const drag = ok(await t.call("drag", { x: 50, y: 60, toX: 90, toY: 60 }));
  expect((drag as { changed?: boolean }).changed).toBe(false);
  const scroll = ok(await t.call("scroll", { direction: "down" }));
  expect((scroll as { moved?: boolean }).moved).toBe(false);
});

test("a scroll of the shown page is seen behind a long page", async () => {
  const t = setup(longView());
  t.show(() =>
    chromeWindow(
      [longMail()],
      [shop(buttons("Item", 20, t.inputs().includes("scroll") ? -1010 : -950))],
    ),
  );
  await t.state();
  const result = ok(await t.call("scroll", { direction: "down" }));
  expect(result as Record<string, unknown>).toMatchObject({
    moved: true,
    overlap: true,
  });
});
