// Windows: text and keys for an app that takes none in the background, such
// as Chrome (task 8f6abb9d), through the companion's one entry point. The
// driver refuses them there. The companion then writes a field through
// set_value, with no focus, and sends real keys only to a window that the
// agent brought forward and that has the keyboard focus at that moment.
//
// The fake driver answers as Cua Driver 0.68.0 does for a Chrome window: the
// refusal names the kind of input, and a type at a point clicks there first.
// The fake desktop records what was true at each real key press.
import { test, expect, afterAll, beforeAll, spyOn, mock } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  createCore,
  KEY_PIECE,
  REAL_KEYS,
  type CoreDeps,
  type PromptAnswer,
} from "./core";
import { GrantStore, appKey, type AppIdentity } from "./grants";
import type { ToolResult } from "./mcp";
import {
  keyEvents,
  releaseEvents,
  type DesktopCalls,
  type KeyStroke,
  type TopWindow,
} from "./windows-desktop";
import type {
  ComputerAction,
  ComputerCall,
  ComputerResult,
} from "../shared/computer-protocol";
import { INPUT_TOOLS } from "./test-fixtures/driver";
import { charmap, desktop as app } from "./test-fixtures/apps";

const dir = mkdtempSync(join(tmpdir(), "companion-keys-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// The clock of the companion, moved forward by a test.
let skew = 0;
beforeAll(() => {
  const now = performance.now.bind(performance);
  const date = Date.now.bind(Date);
  spyOn(performance, "now").mockImplementation(() => now() + skew);
  spyOn(Date, "now").mockImplementation(() => date() + skew);
});
afterAll(() => mock.restore());

const chrome = app(
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "Google Chrome",
);
const CHROME = 6100;
const NOTES = 6300;
const APP_OF: Record<number, AppIdentity> = {
  [CHROME]: chrome,
  [NOTES]: charmap,
};
const MAIN = 401;
const POPUP = 402;
const MEMO = 501;
const windowOf = (window: number, pid: number, title: string): TopWindow => ({
  window,
  pid,
  className: "Chrome_WidgetWin_1",
  title,
  visible: true,
  cloaked: false,
  minimized: false,
  exStyle: 0x200100,
  rect: { left: 0, top: 0, right: 1000, bottom: 800 },
});

// A row of the page. `inside`: the text rows in it, which Chrome shows for a
// rich editor and hides for an input or a textarea.
interface Field {
  role: string;
  label: string;
  value?: string;
  password?: boolean;
  inside?: string[];
  y?: number;
}

const refusal = (kind?: string, more = {}): ToolResult => ({
  isError: true,
  text: 'Background delivery is not available. Retry this action with delivery_mode:"foreground".',
  structured: {
    code: "background_unavailable",
    ...(kind ? { event_kind: kind } : {}),
    ...more,
  },
  images: [],
});
const sent = (text = "Sent, effect not verified."): ToolResult => ({
  isError: false,
  text,
  images: [],
});

interface Press {
  strokes: KeyStroke[];
  // The window that had the focus when the keys went out.
  focus: number;
}
type Step =
  { tool: string; args: Record<string, unknown>; front: number } | Press;

let seq = 0;
function setup(options: { deps?: Partial<CoreDeps> } = {}) {
  skew = 0;
  const t = {
    windows: [
      windowOf(MEMO, NOTES, "Notes"),
      windowOf(MAIN, CHROME, "Page"),
    ] as TopWindow[],
    foreground: MEMO,
    // Whether raise gets the focus.
    focus: true,
    held: false,
    fields: [{ role: "Edit", label: "Name" }] as Field[],
    // The driver's answer to type_text or press_key, instead of Chrome's.
    driver: undefined as undefined | ToolResult,
    // What set_value does to the field.
    write: ((field, value) => void (field.value = value)) as (
      field: Field,
      value: string,
    ) => ToolResult | void,
    // Runs in each read; its answer, if any, is the read's instead of the
    // page.
    fault: undefined as undefined | (() => ToolResult | void),
    // Runs at every look at the focus, after the answer is taken.
    looked: undefined as undefined | (() => void),
    // Runs after the driver's refusal.
    refused: undefined as undefined | (() => void),
    // Runs in each real key press; false: Windows took only a part.
    pressed: undefined as undefined | ((count: number) => boolean | void),
    // Every input, in order.
    steps: [] as Step[],
    focused: [] as number[],
  };
  const presses = () => t.steps.filter((s): s is Press => "strokes" in s);
  const find = (window: unknown) => t.windows.find((w) => w.window === window);
  let snapshot = 0;
  const readPage = (): ToolResult => {
    const id = "s" + (++snapshot).toString(16).padStart(8, "0");
    const frame = (i: number, f: Field) => ({
      x: 100,
      y: f.y ?? 100 + 50 * i,
      w: 200,
      h: 30,
    });
    return {
      isError: false,
      text: [
        `window_id=${MAIN} pid=${CHROME} elements=${t.fields.length} snapshot_id=${id}`,
        "",
        ...t.fields.map((f, i) => `- [${i}] ${f.role} "${f.label}"`),
      ].join("\n"),
      structured: {
        snapshot_id: id,
        elements: t.fields.map((f, i) => ({
          element_index: i,
          element_token: `${id}:${i}`,
          role: f.role,
          label: f.label,
          depth: 1,
          // The driver never gives a password field's value.
          ...(f.value && !f.password ? { value: f.value } : {}),
          ...(f.role === "Edit" ? { is_password: f.password === true } : {}),
          frame: frame(i, f),
        })),
        observations: t.fields.flatMap((f, i) =>
          (f.inside ?? []).map((label) => ({
            role: "Text",
            label,
            depth: 2,
            parent_index: i,
            frame: frame(i, f),
          })),
        ),
      },
      images: [],
    };
  };
  const driver: CoreDeps["driver"] = {
    call(name, args) {
      if (name === "get_window_state")
        return Promise.resolve(t.fault?.() ?? readPage());
      if (!INPUT_TOOLS.has(name)) return Promise.resolve(sent());
      t.steps.push({
        tool: name,
        args: structuredClone(args),
        front: t.foreground,
      });
      if (name === "set_value") {
        const row = Number((args.element_token as string).split(":")[1]);
        return Promise.resolve(
          t.write(t.fields[row], args.value as string) ?? sent(),
        );
      }
      const kind =
        name === "type_text"
          ? "text_input"
          : args.modifiers
            ? "key_combo"
            : "keystroke";
      t.refused?.();
      return Promise.resolve(t.driver ?? refusal(kind));
    },
  };
  const desktop: DesktopCalls = {
    topWindows: () => structuredClone(t.windows),
    setTitle: () => true,
    foreground() {
      const now = t.foreground;
      t.looked?.();
      return now;
    },
    setForeground(window) {
      t.focused.push(window);
      if (t.focus) t.foreground = window;
      return { joined: true, accepted: t.focus };
    },
    announce: () => {},
    cursor: () => null,
    rootOwner: (window) =>
      window === POPUP ? MAIN : find(window) ? window : 0,
    modifierHeld: () => t.held,
    sendKeys(strokes) {
      t.steps.push({
        strokes: structuredClone(strokes),
        focus: t.foreground,
      });
      return t.pressed?.(presses().length) !== false;
    },
  };
  const grants = new GrantStore(join(dir, `grants-${++seq}.json`));
  grants.allowAlways(appKey(chrome));
  const core = createCore({
    platform: "win32",
    driver,
    desktop,
    resolveWindow(id) {
      const w = find(id);
      return Promise.resolve(
        w ? { pid: w.pid, identity: APP_OF[w.pid] } : null,
      );
    },
    raiseWindow: (id) => {
      const w = find(id);
      if (w) t.windows = [w, ...t.windows.filter((x) => x !== w)];
      return Promise.resolve(w !== undefined);
    },
    // The app that is not allowed opens a prompt that stays open.
    prompt: () => new Promise(() => {}),
    grants,
    log: () => {},
    ownProcess: () => false,
    scrollSettle: { firstMs: 0, nextMs: 0 },
    popupReadyMs: 0,
    raisePollMs: 20,
    promptWaitMs: 5,
    ...options.deps,
  });
  let id = 0;
  const call = (
    action: ComputerAction,
    args: Record<string, unknown> = {},
    agent = "agent-1",
  ) =>
    core.handleCall({
      kind: "call",
      id: String(++id),
      agent: { id: agent, name: agent },
      action,
      args: { window: MAIN, ...args },
    } satisfies ComputerCall);
  const tools = (name: string) =>
    t.steps.flatMap((s) => ("tool" in s && s.tool === name ? [s.args] : []));
  // Types into a field, with the element id of the agent's own read.
  const fill = async (text: string, row = 0) => {
    const { snapshot } = ok(await call("state"));
    return call("type", { element: `${snapshot}:${row}`, text });
  };
  return Object.assign(t, { call, presses, tools, fill, grants });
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
// The agent raised the window, and it has the focus.
async function raised(options?: Parameters<typeof setup>[0]): Promise<Setup> {
  const t = setup(options);
  ok(await t.call("raise"));
  expect(t.foreground).toBe(MAIN);
  return t;
}
const POINT = { x: 150, y: 110 };
const typeAt = (t: Setup, text: string, agent?: string) =>
  t.call("type", { ...POINT, text }, agent);
// What the real keys wrote.
const typed = (presses: Press[]) =>
  presses
    .flatMap((p) => p.strokes)
    .map((s) =>
      "text" in s
        ? s.text
        : ({ return: "\n", tab: "\t" }[s.key] ?? `<${s.key}>`),
    )
    .join("");
const LONG = "abcdefghijklmnopqrstuvwxyz0123456789ABCD";
// Opens a prompt for the other app; the member does not answer it.
const openPrompt = (t: Setup) => void t.call("state", { window: MEMO });

// ---------------------------------------------------------------------------
// Real keys go only to the raised window, and only while it has the focus.

const STOPS: [string, string, (t: Setup) => void][] = [
  ["the focus moves", "focus_lost", (t) => void (t.foreground = MEMO)],
  ["a prompt opens", "prompt_open", openPrompt],
  ["the member holds a modifier key", "keys_held", (t) => void (t.held = true)],
  ["the member takes the grant away", "app_denied", (t) => t.grants.clear()],
  [
    "the call has no time left",
    "keys_timeout",
    () => void (skew += REAL_KEYS.callMs),
  ],
];

test.each(STOPS)(
  "real keys stop between two pieces when %s (%s): nothing more goes out, and the error says how much did",
  async (_what, code, stop) => {
    const t = await raised();
    t.pressed = (count) => void (count === 2 && stop(t));
    const result = failed(await typeAt(t, LONG));
    expect(result.code).toBe(code);
    expect(typed(t.presses())).toBe(LONG.slice(0, 2 * KEY_PIECE));
    expect(result.error).toMatch(new RegExp(`\\b${2 * KEY_PIECE}\\b`));
    await Bun.sleep(3 * REAL_KEYS.pauseMs);
    expect(t.presses()).toHaveLength(2);
  },
);

const INPUTS: [string, (t: Setup) => Promise<ComputerResult>][] = [
  ["type at a point", (t) => typeAt(t, "hello")],
  ["key", (t) => t.call("key", { keys: "return" })],
];

test.each(
  INPUTS.flatMap(([input, send]) =>
    STOPS.map(
      ([what, code, stop]) =>
        [
          input,
          what,
          code === "focus_lost" ? "focus_needed" : code,
          stop,
          send,
        ] as const,
    ),
  ),
)(
  "%s sends no real key when %s before the first one (%s)",
  async (_input, _what, code, stop, send) => {
    const t = await raised();
    t.refused = () => stop(t);
    // The prompt opens a moment later than the call that asks for it.
    if (code === "prompt_open") {
      t.refused = undefined;
      openPrompt(t);
      await Bun.sleep(0);
    }
    expect(failed(await send(t)).code).toBe(code);
    expect(t.presses()).toEqual([]);
  },
);

test("the check and the keys are one step: a focus that moves right after the look finds the piece sent, and no other piece", async () => {
  const t = await raised();
  t.looked = () => queueMicrotask(() => void (t.foreground = MEMO));
  expect(failed(await typeAt(t, LONG)).code).toBe("focus_lost");
  expect(t.presses().map((p) => p.focus)).toEqual([MAIN]);
});

test("a focus that moved during the last piece is an error too: the keys may have gone elsewhere", async () => {
  const t = await raised();
  t.pressed = () => void (t.foreground = MEMO);
  expect(failed(await typeAt(t, "hello")).code).toBe("focus_lost");
  expect(typed(t.presses())).toBe("hello");
});

test("keys that Windows took only in part end the call", async () => {
  const t = await raised();
  t.pressed = (count) => count < 2;
  expect(failed(await typeAt(t, LONG)).code).toBe("keys_blocked");
  expect(t.presses()).toHaveLength(2);
});

// ---------------------------------------------------------------------------
// "Only in a window they brought forward."

test.each<[string, boolean, (t: Setup) => Promise<unknown> | void]>([
  ["no raise: the member uses the window", false, () => {}],
  [
    "a raise by another agent only",
    false,
    (t) => t.call("raise", {}, "agent-2"),
  ],
  [
    "a raise of another agent after its own",
    false,
    async (t) => {
      ok(await t.call("raise"));
      ok(await t.call("raise", {}, "agent-2"));
    },
  ],
  [
    "a raise that failed",
    false,
    async (t) => {
      t.windows.find((w) => w.window === MAIN)!.minimized = true;
      expect(failed(await t.call("raise")).code).toBe("raise_failed");
      t.windows.find((w) => w.window === MAIN)!.minimized = false;
    },
  ],
  [
    "a raise too long ago",
    false,
    async (t) => {
      ok(await t.call("raise"));
      skew += REAL_KEYS.raisedMs;
    },
  ],
  [
    "a raise with a real key after it",
    true,
    async (t) => {
      ok(await t.call("raise"));
      skew += REAL_KEYS.raisedMs * 0.6;
      ok(await t.call("key", { keys: "tab" }));
      skew += REAL_KEYS.raisedMs * 0.6;
      t.steps = [];
    },
  ],
  [
    "a raise before the focus was lost in its real keys",
    false,
    async (t) => {
      ok(await t.call("raise"));
      t.pressed = () => void (t.foreground = MEMO);
      expect(failed(await typeAt(t, "x")).code).toBe("focus_lost");
      t.pressed = undefined;
      t.steps = [];
    },
  ],
  [
    "a raise that did not get the focus, then the member's click in the window",
    true,
    async (t) => {
      t.focus = false;
      ok(await t.call("raise"));
      // The agent tries once before the click.
      expect(failed(await typeAt(t, "x")).code).toBe("focus_needed");
      expect(t.presses()).toEqual([]);
    },
  ],
  [
    "a raise of the window's popup",
    true,
    async (t) => {
      const popup = { ...windowOf(POPUP, CHROME, ""), exStyle: 0x8200088 };
      t.windows.unshift(popup);
      ok(await t.call("raise", { window: POPUP }));
      t.windows = t.windows.filter((w) => w !== popup);
    },
  ],
])("%s: real keys go out: %p", async (_what, goes, before) => {
  const t = setup();
  await before(t);
  t.foreground = MAIN;
  const result = await t.call("key", { keys: "return" });
  if (goes) ok(result);
  else expect(failed(result).code).toBe("focus_needed");
  expect(typed(t.presses())).toBe(goes ? "\n" : "");
});

// Another agent's raise ends the typing, and that agent keeps its raise.
test("a raise by another agent while keys go out stops them, and the other agent can type then", async () => {
  const t = await raised();
  t.pressed = (count) => void (count === 1 && t.call("raise", {}, "agent-2"));
  expect(failed(await typeAt(t, LONG)).code).toBe("focus_lost");
  expect(typed(t.presses())).toBe(LONG.slice(0, KEY_PIECE));
  t.pressed = undefined;
  t.steps = [];
  ok(await typeAt(t, "hello", "agent-2"));
  expect(typed(t.presses())).toBe("hello");
});

// ctrl+n opens a window, return can close a dialog, ctrl+w closes the window.
const OTHER = 403;
test.each<[string, "key" | "type", (t: Setup) => void, string]>([
  [
    "another window of the app has the focus after a key",
    "key",
    (t) => {
      t.windows.unshift(windowOf(OTHER, CHROME, "New"));
      t.foreground = OTHER;
    },
    "ok",
  ],
  [
    "the window is closed after a key",
    "key",
    (t) => {
      t.windows = t.windows.filter((w) => w.window !== MAIN);
      t.foreground = MEMO;
    },
    "ok",
  ],
  [
    "the window is hidden after a key",
    "key",
    (t) => {
      t.windows.find((w) => w.window === MAIN)!.visible = false;
      t.foreground = MEMO;
    },
    "ok",
  ],
  // A text has more keys than the one that closed it.
  [
    "the window is closed after a text",
    "type",
    (t) => {
      t.windows = t.windows.filter((w) => w.window !== MAIN);
      t.foreground = MEMO;
    },
    "focus_lost",
  ],
  [
    "another program has the focus after a key",
    "key",
    (t) => void (t.foreground = MEMO),
    "focus_lost",
  ],
  [
    "another window of the app has the focus after a text",
    "type",
    (t) => {
      t.windows.unshift(windowOf(OTHER, CHROME, "New"));
      t.foreground = OTHER;
    },
    "focus_lost",
  ],
])("%s (%s)", async (_what, action, change, outcome) => {
  const t = await raised();
  const plain = ok(await t.call("key", { keys: "return" })).detail;
  t.pressed = () => change(t);
  const result =
    action === "key"
      ? await t.call("key", { keys: "return" })
      : await typeAt(t, "hello");
  expect(result.ok ? "ok" : result.code).toBe(outcome);
  // The agent learns that the window it knew is not the one in use.
  if (result.ok) expect(result.detail).not.toBe(plain);
});

// ---------------------------------------------------------------------------
// What the keys are.

test("text goes out in short pieces: a line break is one Enter, a tab is Tab, and no character is cut", async () => {
  const t = await raised();
  // The emoji is where a cut by UTF-16 units would split it.
  const text = `${"a".repeat(KEY_PIECE - 1)}\u{1f600}b\r\nc\td\n\u00e9`;
  ok(await typeAt(t, text));
  expect(typed(t.presses())).toBe(text.replace("\r\n", "\n"));
  for (const { strokes } of t.presses()) {
    expect(strokes.length).toBeLessThanOrEqual(KEY_PIECE);
    for (const s of strokes)
      if ("text" in s) {
        expect([...s.text]).toHaveLength(1);
        expect(s.text.isWellFormed()).toBe(true);
      }
  }
});

test.each<[string, string, string[]]>([
  ["return", "return", []],
  ["ctrl+a", "a", ["ctrl"]],
  ["ctrl+shift+left", "left", ["ctrl", "shift"]],
  ["alt+left", "left", ["alt"]],
  ["shift+tab", "tab", ["shift"]],
])("key %s is one real press", async (keys, key, modifiers) => {
  const t = await raised();
  ok(await t.call("key", { keys }));
  const strokes = t.presses().flatMap((p) => p.strokes);
  expect(strokes).toHaveLength(1);
  const [stroke] = strokes as { key: string; modifiers?: string[] }[];
  expect(stroke.key).toBe(key);
  expect(stroke.modifiers ?? []).toEqual(modifiers);
});

// A posted key stays in the app; a real one reaches Windows first.
const SYSTEM_CHORDS = [
  "alt+tab",
  "alt+shift+tab",
  "alt+escape",
  "alt+space",
  "ctrl+escape",
  "ctrl+shift+escape",
  "ctrl+alt+delete",
  "alt+ctrl+a",
];
test.each(SYSTEM_CHORDS)(
  "%s is never a real key, but the driver may still take it in the background",
  async (keys) => {
    const t = await raised();
    expect(failed(await t.call("key", { keys })).code).toBe("bad_keys");
    expect(t.presses()).toEqual([]);
    t.driver = sent();
    ok(await t.call("key", { keys }));
    expect(t.presses()).toEqual([]);
  },
);

test("key with an element is refused where only a real key works: a click for the focus could press a button", async () => {
  const t = await raised();
  const { snapshot } = ok(await t.call("state"));
  expect(
    failed(await t.call("key", { keys: "return", element: `${snapshot}:0` }))
      .code,
  ).toBe("bad_target");
  expect(t.presses()).toEqual([]);
});

// ---------------------------------------------------------------------------
// The driver comes first, and only its refusal of the typing itself counts.

test.each<[string, ToolResult, string]>([
  ["takes the input", sent(), "ok"],
  // The click for the focus did not land: the keys would go to another field.
  ["refused its click at the point", refusal("mouse_click"), "driver_refused"],
  [
    "got no answer to its click",
    refusal(undefined, { uia_status: "timeout", effect: "unverifiable" }),
    "driver_refused",
  ],
  [
    "failed for another reason",
    { isError: true, text: "The pipe closed.", images: [] },
    "driver_refused",
  ],
])(
  "the driver %s: no real key and no set_value",
  async (_what, driver, code) => {
    const t = await raised();
    t.driver = driver;
    for (const result of [
      await typeAt(t, "hello"),
      await t.call("key", { keys: "return" }),
      await t.fill("hello"),
    ])
      expect(result.ok ? "ok" : result.code).toBe(code);
    expect(t.steps.map((s) => ("tool" in s ? s.tool : "real keys"))).toEqual([
      "type_text",
      "press_key",
      "type_text",
    ]);
  },
);

test("two calls at the same time do not mix: the second one's click waits for the first one's last key", async () => {
  const t = await raised();
  const texts = [LONG, LONG.toUpperCase().slice(0, 26)];
  await Promise.all(
    texts.map(async (text, i) =>
      ok(await t.call("type", { x: 150 + i, y: 110, text })),
    ),
  );
  // One entry per call: its click, then all of its keys.
  const calls: string[] = [];
  for (const step of t.steps)
    if ("tool" in step) calls.push(`${String(step.args.x)}:`);
    else calls[calls.length - 1] += typed([step]);
  expect(calls).toEqual([`150:${texts[0]}`, `151:${texts[1]}`]);
});

test("a call that waited past its time for another one sends no click and no key", async () => {
  const t = await raised();
  t.pressed = (count) => void (count === 1 && (skew += REAL_KEYS.callMs));
  const results = await Promise.all([typeAt(t, LONG), typeAt(t, "second")]);
  expect(results.map((r) => failed(r).code)).toEqual([
    "keys_timeout",
    "keys_timeout",
  ]);
  expect(typed(t.presses())).toBe(LONG.slice(0, KEY_PIECE));
  // Nor a click: the agent was told that the call is over.
  expect(t.tools("type_text")).toHaveLength(1);
});

// The office's own limit runs from the start of the call too.
test("the wait for the member's answer to a prompt counts in the time of the call", async () => {
  let answer!: (a: PromptAnswer) => void;
  const t = await raised({
    deps: {
      prompt: () => new Promise((resolve) => (answer = resolve)),
      promptWaitMs: 5000,
    },
  });
  t.grants.clear();
  const result = typeAt(t, "hello");
  await Bun.sleep(0);
  skew += REAL_KEYS.callMs;
  answer("always");
  expect(failed(await result).code).toBe("keys_timeout");
  expect(t.presses()).toEqual([]);
});

// ---------------------------------------------------------------------------
// A field by its element: written with no focus and no key.

test("type into a field works behind another program: one background write that replaces the text, and no real key", async () => {
  const t = setup();
  t.fields = [
    { role: "Edit", label: "Mail", value: "old" },
    { role: "Edit", label: "Name", value: "kept" },
  ];
  const replaced = ok(await t.fill("new")).detail;
  const writes = t.tools("set_value");
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({
    pid: CHROME,
    window_id: MAIN,
    value: "new",
    delivery_mode: "background",
  });
  expect(t.fields.map((f) => f.value)).toEqual(["new", "kept"]);
  expect(t.presses()).toEqual([]);
  expect(t.focused).toEqual([]);
  expect(t.foreground).toBe(MEMO);
  // An agent that wanted to add text learns that the old one is gone.
  const empty = setup();
  expect(ok(await empty.fill("new")).detail).not.toBe(replaced);
});

const shows = (value: string) => (field: Field) => void (field.value = value);
test.each<
  [string, Partial<Field>, string, Setup["write"], "ok" | "text_not_entered"]
>([
  ["the text", {}, "new", shows("new"), "ok"],
  [
    "the text with Windows line breaks",
    { value: "a\r\nb" },
    "a\nb",
    shows("a\r\nb"),
    "ok",
  ],
  ["the same text as before", { value: "same" }, "same", shows("same"), "ok"],
  ["nothing after it was cleared", { value: "old" }, "", shows(""), "ok"],
  ["nothing", {}, "new", shows(""), "text_not_entered"],
  ["its old text", { value: "old" }, "new", shows("old"), "text_not_entered"],
  [
    "its old text with other line breaks",
    { value: "a\r\nb" },
    "new",
    shows("a\nb"),
    "text_not_entered",
  ],
  [
    "nothing, as every password field",
    { password: true },
    "new",
    (f, value) => void (f.value = value),
    "ok",
  ],
])(
  "type into a field that then shows %s",
  async (_what, field, text, write, outcome) => {
    const t = setup();
    t.fields = [{ role: "Edit", label: "Mail", ...field }];
    t.write = write;
    const result = await t.fill(text);
    expect(result.ok ? "ok" : result.code).toBe(outcome);
    expect(t.tools("set_value")).toHaveLength(1);
    expect(t.presses()).toEqual([]);
  },
);

test("the old text is the one right before the write, not the one of the agent's read", async () => {
  const t = setup();
  t.fields[0].value = "first";
  const { snapshot } = ok(await t.call("state"));
  t.fields[0].value = "second";
  t.write = shows("second");
  expect(
    failed(await t.call("type", { element: `${snapshot}:0`, text: "new" }))
      .code,
  ).toBe("text_not_entered");
});

test("a page that changes the text is no error, and the answer names what the field shows", async () => {
  const t = setup();
  t.write = shows("(555) 0100");
  expect(ok(await t.fill("5550100")).detail).toContain("(555) 0100");
});

test.each<[string, (t: Setup) => void]>([
  ["is a password field", (t) => void (t.fields[0].password = true)],
  [
    "moved",
    (t) => {
      t.write = (field, value) => {
        field.value = value;
        field.y = 700;
      };
    },
  ],
  [
    "has another one at its place",
    (t) => {
      t.write = (field, value) => {
        field.value = value;
        t.fields.push({ ...field, y: 100 });
      };
    },
  ],
  [
    "cannot be read again",
    (t) => {
      t.write = () => {
        t.fault = () => ({ isError: true, text: "Gone.", images: [] });
      };
    },
  ],
])(
  "a field that %s: the answer does not claim a check",
  async (_what, make) => {
    const checked = ok(await setup().fill("new")).detail;
    const t = setup();
    make(t);
    const { detail } = ok(await t.fill("new"));
    expect(detail).toBeDefined();
    expect(detail).not.toBe(checked);
  },
);

test("a write that the driver could not do gives its reason", async () => {
  const t = setup();
  t.write = () => ({
    isError: true,
    text: "element [0] does not implement ValuePattern",
    images: [],
  });
  const result = failed(await t.fill("new"));
  expect(result.code).toBe("text_not_entered");
  expect(result.error).toContain("does not implement ValuePattern");
});

// Chrome gives the page no event for a write in a rich editor, and the write
// replaces all of its content.
test("a rich editor with content is never overwritten; an empty one is written, and the answer says that the page may not know it", async () => {
  const full = setup();
  full.fields = [
    { role: "Edit", label: "Draft", value: "Dear", inside: ["Dear"] },
  ];
  expect(failed(await full.fill("new")).code).toBe("text_not_entered");
  expect(full.tools("set_value")).toEqual([]);

  // The member wrote in it after the agent's read.
  const late = setup();
  const { snapshot } = ok(await late.call("state"));
  Object.assign(late.fields[0], { value: "Dear", inside: ["Dear"] });
  expect(
    failed(await late.call("type", { element: `${snapshot}:0`, text: "new" }))
      .code,
  ).toBe("text_not_entered");
  expect(late.tools("set_value")).toEqual([]);

  const plain = ok(await setup().fill("new")).detail;
  const empty = setup();
  empty.write = (field, value) => {
    field.value = value;
    field.inside = [value];
  };
  expect(ok(await empty.fill("new")).detail).not.toBe(plain);
});

// The companion's calls around a write take the focus away from the window,
// and what the member types then goes to another program (writeField has the
// measurement). So a window with the focus is not written, whoever gave it the
// focus.
const FOCUSED: [string, (t: Setup) => Promise<unknown> | void][] = [
  ["the member uses the window", (t) => void (t.foreground = MAIN)],
  ["the agent raised the window", async (t) => ok(await t.call("raise"))],
  [
    "the window gets the focus during the last read before the write",
    (t) => {
      let reads = 0;
      // The agent's own read is the first one.
      t.fault = () => void (++reads === 2 && (t.foreground = MAIN));
    },
  ],
];
test.each(FOCUSED)(
  "a field is not written while its window has the focus: %s",
  async (_what, focus) => {
    const t = setup();
    t.fields[0].value = "old";
    await focus(t);
    t.focused = [];
    expect(failed(await t.fill("new")).code).toBe("text_not_entered");
    expect(t.foreground).toBe(MAIN);
    expect(t.tools("set_value")).toEqual([]);
    expect(t.fields[0].value).toBe("old");
    expect(t.focused).toEqual([]);
    expect(t.presses()).toEqual([]);
  },
);

test("the look at the focus and the write are one step", async () => {
  const t = setup();
  t.looked = () => queueMicrotask(() => void (t.foreground = MAIN));
  ok(await t.fill("new"));
  expect(
    t.steps.flatMap((s) =>
      "tool" in s && s.tool === "set_value" ? [s.front] : [],
    ),
  ).toEqual([MEMO]);
});

test.each([
  ["the member's program keeps the focus", MEMO, MEMO],
  ["no window has the focus", 0, 0],
  ["the member's program closes", MEMO, 0],
  // The member's own click, during the write.
  ["the member goes to the window", MEMO, MAIN],
])("a write never moves the focus itself: %s", async (_what, before, after) => {
  const t = setup();
  t.foreground = before;
  t.write = (field, value) => {
    field.value = value;
    t.foreground = after;
  };
  ok(await t.fill("new"));
  expect(t.fields[0].value).toBe("new");
  expect(t.focused).toEqual([]);
});

// ---------------------------------------------------------------------------
// The key events, as SendInput takes them. The numbers are Windows' own:
// virtual keys, and the flags EXTENDEDKEY 1, KEYUP 2, UNICODE 4.

const scanOf = (vk: number) => vk + 1000;
const down = (vk: number, flags = 0) => ({ vk, scan: scanOf(vk), flags });
const up = (vk: number, flags = 0) => down(vk, flags | 2);
const unit = (scan: number) => [
  { vk: 0, scan, flags: 4 },
  { vk: 0, scan, flags: 6 },
];
const CTRL = 0x11;
const SHIFT = 0x10;
const LEFT = 0x25;

test("a character is a Unicode key event for each UTF-16 unit, down and up", () => {
  expect(keyEvents([{ text: "a" }, { text: "\u{1f600}" }], scanOf)).toEqual([
    ...unit(0x61),
    ...unit(0xd83d),
    ...unit(0xde00),
  ]);
});

test.each<[string, number, number]>([
  ["return", 0x0d, 0],
  ["tab", 0x09, 0],
  ["escape", 0x1b, 0],
  ["space", 0x20, 0],
  ["f1", 0x70, 0],
  ["f12", 0x7b, 0],
  ["a", 0x41, 0],
  ["z", 0x5a, 0],
  ["7", 0x37, 0],
  // Without the flag these are keys of the number pad: with Num Lock on,
  // Windows drops Shift for them.
  ["delete", 0x2e, 1],
  ["home", 0x24, 1],
  ["end", 0x23, 1],
  ["pageup", 0x21, 1],
  ["pagedown", 0x22, 1],
  ["left", LEFT, 1],
  ["up", 0x26, 1],
  ["right", 0x27, 1],
  ["down", 0x28, 1],
])("the key %s has its virtual key, scan code and flags", (key, vk, flags) => {
  expect(keyEvents([{ key }], scanOf)).toEqual([
    down(vk, flags),
    up(vk, flags),
  ]);
});

const CHORD = [
  down(CTRL),
  down(SHIFT),
  down(LEFT, 1),
  up(LEFT, 1),
  up(SHIFT),
  up(CTRL),
];
test("modifiers go down in their order and up in the other one", () => {
  expect(
    keyEvents([{ key: "left", modifiers: ["ctrl", "shift"] }], scanOf),
  ).toEqual(CHORD);
  expect(keyEvents([{ key: "f4", modifiers: ["alt"] }], scanOf)).toEqual([
    down(0x12),
    down(0x73),
    up(0x73),
    up(0x12),
  ]);
});

test.each([
  [0, []],
  [1, [up(CTRL)]],
  [3, [up(LEFT, 1), up(SHIFT), up(CTRL)]],
  [4, [up(SHIFT), up(CTRL)]],
  [6, []],
])("after %d events of a chord, only what is still down goes up", (n, left) => {
  expect(releaseEvents(CHORD, n)).toEqual(left);
});
