// The companion's checks, through its one entry point: an office call in, at
// most one driver input call out. The office is untrusted here: every case
// sends what a buggy or hostile office could send.
import { test, expect, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  appId,
  createCore,
  installedIdentity,
  type CoreDeps,
  type PromptAnswer,
} from "./core";
import { GrantStore, appKey, type AppIdentity } from "./grants";
import type {
  ComputerAction,
  ComputerCall,
  ComputerResult,
} from "../shared/computer-protocol";
import {
  INSTALLED_APPS,
  fakeDriver,
  type FakeWindow,
} from "./test-fixtures/driver";
import {
  calculator,
  charmap,
  cmd,
  photos,
  settings,
} from "./test-fixtures/apps";

const dir = mkdtempSync(join(tmpdir(), "companion-core-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// `open {app}` resolves the app id to its identity on this computer before
// launch, as resolveWindow does for a window.
type Deps = CoreDeps & {
  resolveApp(app: string): Promise<AppIdentity | null>;
};

const CALC = 101;
const CHARMAP = 102;
const FORM = 103;
const CMD = 104;
const PHOTOS = 105;

type Win = FakeWindow & { identity: AppIdentity };
const charmapRows = [
  '[0] Edit "Characters to copy :" [id=104 actions=[set_value,text]]',
  '[1] Button "Select" [id=103 actions=[invoke]]',
];
// Row 1 is a password field whose label does not say so: the mark is the
// driver's `password` flag, not the name.
const formRows = [
  '[0] Edit "Plain field" [id=plain actions=[set_value]]',
  '[1] Edit "PIN" [id=secret password actions=[set_value]]',
  '[2] Button "Press me" [id=28641228 actions=[invoke]]',
];

let seq = 0;
function setup(
  options: {
    always?: AppIdentity[];
    answer?: (app: AppIdentity) => Promise<PromptAnswer>;
  } = {},
) {
  const windows = new Map<number, Win>([
    [
      CALC,
      {
        pid: 7140,
        title: "Calculator",
        rows: ['[0] Button "Two" [actions=[invoke]]'],
        identity: calculator,
      },
    ],
    [
      CHARMAP,
      {
        pid: 34688,
        title: "Character Map",
        rows: charmapRows,
        identity: charmap,
      },
    ],
    [FORM, { pid: 27564, title: "Form", rows: formRows, identity: charmap }],
    [CMD, { pid: 900, title: "Command Prompt", rows: [], identity: cmd }],
    [
      PHOTOS,
      {
        pid: 7140,
        title: "Photos",
        rows: ['[0] Button "Next" [actions=[invoke]]'],
        identity: photos,
      },
    ],
  ]);
  const driver = fakeDriver(windows);
  const prompts: { agent: string; app: AppIdentity }[] = [];
  const resolved: number[] = [];
  const store = new GrantStore(join(dir, `grants-${++seq}.json`));
  for (const app of options.always ?? []) store.allowAlways(appKey(app));
  const log: string[] = [];
  const apps = new Map<string, AppIdentity>(
    [calculator, charmap, cmd, photos, settings].map((a) => [
      a.aumid ?? a.exePath,
      a,
    ]),
  );
  const deps: Deps = {
    driver,
    resolveWindow: (id) => {
      resolved.push(id);
      const w = windows.get(id);
      return Promise.resolve(w ? { pid: w.pid, identity: w.identity } : null);
    },
    resolveApp: (app) => Promise.resolve(apps.get(app) ?? null),
    prompt: (agent, app) => {
      prompts.push({ agent: agent.name, app });
      return options.answer ? options.answer(app) : Promise.resolve("deny");
    },
    grants: store,
    log: (line) => log.push(line),
  };
  const core = createCore(deps);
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
  // Reads a window and returns the element id of row n in that snapshot.
  const read = async (window: number, row: number) => {
    const result = await call("state", { window });
    if (!result.ok) throw new Error("state failed: " + result.error);
    expect(result.snapshot).toBeDefined();
    return `${result.snapshot}:${row}`;
  };
  return { core, call, read, driver, windows, prompts, resolved, store, log };
}

const failed = (result: ComputerResult) => {
  expect(result.ok).toBe(false);
  return result as Extract<ComputerResult, { ok: false }>;
};

test("an allowed app: the driver gets the companion's own pid and window, in the background", async () => {
  const t = setup({ always: [charmap] });
  const element = await t.read(CHARMAP, 1);
  const state = t.driver.calls.find((c) => c.name === "get_window_state")!;
  expect(state.args).toMatchObject({ pid: 34688, window_id: CHARMAP });
  const result = await t.call("click", { window: CHARMAP, element });
  expect(result.ok).toBe(true);
  const [click] = t.driver.inputCalls();
  expect(click.name).toBe("click");
  expect(click.args).toMatchObject({
    pid: 34688,
    window_id: CHARMAP,
    element_token: element,
    delivery_mode: "background",
  });
  // Only fields the companion builds itself reach the driver.
  for (const key of Object.keys(click.args))
    expect([
      "pid",
      "window_id",
      "element_token",
      "delivery_mode",
      "button",
      "count",
    ]).toContain(key);
  expect(t.prompts).toHaveLength(0);
  // The member's watch: one log line names the agent and the app.
  expect(
    t.log.some((l) => l.includes("Helper") && l.includes("Character Map")),
  ).toBe(true);
});

test("every input action names background delivery", async () => {
  const t = setup({ always: [charmap] });
  const element = await t.read(CHARMAP, 0);
  const results = [
    await t.call("click", { window: CHARMAP, x: 10, y: 20 }),
    await t.call("click", { window: CHARMAP, element, double: true }),
    await t.call("click", { window: CHARMAP, element, button: "right" }),
    await t.call("type", { window: CHARMAP, element, text: "hello" }),
    await t.call("key", { window: CHARMAP, keys: "return" }),
    await t.call("key", { window: CHARMAP, keys: "ctrl+a" }),
    await t.call("scroll", { window: CHARMAP, direction: "down", amount: 3 }),
  ];
  for (const r of results) expect(r.ok).toBe(true);
  const inputs = t.driver.inputCalls();
  expect(inputs).toHaveLength(results.length);
  for (const c of inputs) {
    expect(c.args.delivery_mode).toBe("background");
    expect(c.args.pid).toBe(34688);
  }
});

test.each([
  ["a pid of another app", { pid: 7140 }],
  ["whole-screen scope", { scope: "desktop" }],
  ["foreground delivery", { delivery_mode: "foreground" }],
  ["a raw driver token field", { element_token: "s00000001:0" }],
])(
  "an office call with %s is refused, the same call without it works",
  async (_label, extra) => {
    const t = setup({ always: [charmap] });
    const element = await t.read(CHARMAP, 1);
    failed(await t.call("click", { window: CHARMAP, element, ...extra }));
    expect(t.driver.inputCalls()).toHaveLength(0);
    expect((await t.call("click", { window: CHARMAP, element })).ok).toBe(true);
    expect(t.driver.inputCalls()).toHaveLength(1);
  },
);

test("a window action without a window is refused", async () => {
  const t = setup({ always: [charmap] });
  const element = await t.read(CHARMAP, 1);
  failed(await t.call("click", { element }));
  failed(await t.call("click", { x: 1, y: 1 }));
  failed(await t.call("key", { keys: "return" }));
  failed(await t.call("state", {}));
  expect(t.driver.inputCalls()).toHaveLength(0);
});

test("a window whose app cannot be resolved is refused without a prompt or a driver call", async () => {
  const t = setup({ answer: () => Promise.resolve("always") });
  failed(await t.call("state", { window: 999 }));
  failed(await t.call("click", { window: 999, x: 1, y: 1 }));
  expect(t.resolved).toContain(999);
  expect(t.prompts).toHaveLength(0);
  expect(t.driver.calls).toHaveLength(0);
});

test("a never-grantable app is refused without a prompt, even when the member would allow it", async () => {
  const t = setup({ answer: () => Promise.resolve("always") });
  failed(await t.call("state", { window: CMD }));
  failed(await t.call("key", { window: CMD, keys: "return" }));
  expect(t.prompts).toHaveLength(0);
  expect(t.driver.calls).toHaveLength(0);
});

test("first use asks the member; Deny refuses and keeps nothing", async () => {
  const t = setup({ answer: () => Promise.resolve("deny") });
  failed(await t.call("state", { window: CALC }));
  expect(t.prompts).toEqual([{ agent: "Helper", app: calculator }]);
  expect(t.driver.calls).toHaveLength(0);
  expect(t.store.grants().session.size + t.store.grants().always.size).toBe(0);
  // A denied app asks again next time.
  failed(await t.call("state", { window: CALC }));
  expect(t.prompts).toHaveLength(2);
});

test("allow until restart keeps a session grant; always allow keeps a saved one", async () => {
  const session = setup({ answer: () => Promise.resolve("session") });
  expect((await session.call("state", { window: CALC })).ok).toBe(true);
  expect((await session.call("state", { window: CALC })).ok).toBe(true);
  expect(session.prompts).toHaveLength(1);
  expect(session.store.grants().session.has(appKey(calculator))).toBe(true);
  expect(session.store.grants().always.has(appKey(calculator))).toBe(false);
  expect(new GrantStore(session.store.path).grants().always.size).toBe(0);

  const always = setup({ answer: () => Promise.resolve("always") });
  expect((await always.call("state", { window: CALC })).ok).toBe(true);
  expect(
    new GrantStore(always.store.path).grants().always.has(appKey(calculator)),
  ).toBe(true);
});

test("a grant for one packaged app does not reach another app of the same process", async () => {
  // Calculator and Photos share pid 7140 (ApplicationFrameHost) in this fixture.
  const t = setup({ always: [calculator] });
  expect((await t.call("state", { window: CALC })).ok).toBe(true);
  failed(await t.call("state", { window: PHOTOS }));
  expect(t.prompts.map((p) => p.app)).toEqual([photos]);
});

test("the window's app is resolved again before every action", async () => {
  // A window handle reused by another app after the grant: the next action
  // asks for the new app and, on Deny, reaches nothing.
  const t = setup({ always: [charmap] });
  const element = await t.read(CHARMAP, 1);
  expect((await t.call("click", { window: CHARMAP, element })).ok).toBe(true);
  t.windows.set(CHARMAP, { ...t.windows.get(CHARMAP)!, identity: photos });
  failed(await t.call("click", { window: CHARMAP, element }));
  expect(t.prompts.map((p) => p.app)).toEqual([photos]);
  expect(t.driver.inputCalls()).toHaveLength(1);
  expect(t.resolved.filter((w) => w === CHARMAP).length).toBeGreaterThanOrEqual(
    3,
  );
});

test("a pending prompt does not hold up other apps; concurrent calls for one app share one prompt", async () => {
  let release!: (answer: PromptAnswer) => void;
  const pending = new Promise<PromptAnswer>((resolve) => (release = resolve));
  const t = setup({ always: [charmap], answer: () => pending });
  const first = t.call("state", { window: CALC });
  const second = t.call("state", { window: CALC });
  // Charmap is allowed: its call finishes while the Calculator prompt is open.
  const other = await Promise.race([
    t.call("state", { window: CHARMAP }),
    Bun.sleep(1000).then(() => "timed out" as const),
  ]);
  expect(other).not.toBe("timed out");
  expect((other as ComputerResult).ok).toBe(true);
  expect(t.prompts).toHaveLength(1);
  release("session");
  expect((await first).ok).toBe(true);
  expect((await second).ok).toBe(true);
  expect(t.prompts).toHaveLength(1);
});

test("an element must come from a snapshot this companion read of that same window", async () => {
  const t = setup({ always: [charmap, calculator] });
  const calcElement = await t.read(CALC, 0);
  await t.read(CHARMAP, 0);
  // A token of the Calculator window sent with the Character Map window.
  failed(await t.call("click", { window: CHARMAP, element: calcElement }));
  // A token from no snapshot the companion saw.
  failed(await t.call("click", { window: CHARMAP, element: "s7fffffff:0" }));
  expect(t.driver.inputCalls()).toHaveLength(0);
});

test("typing into a password field is refused; the plain field next to it works", async () => {
  const t = setup({ always: [charmap] });
  const plain = await t.read(FORM, 0);
  const secret = plain.replace(/:0$/, ":1");
  failed(await t.call("type", { window: FORM, element: secret, text: "1234" }));
  failed(
    await t.call("key", { window: FORM, element: secret, keys: "return" }),
  );
  expect(t.driver.inputCalls()).toHaveLength(0);
  expect(
    (await t.call("type", { window: FORM, element: plain, text: "hi" })).ok,
  ).toBe(true);
  const [typed] = t.driver.inputCalls();
  expect(typed.args).toMatchObject({
    element_token: plain,
    delivery_mode: "background",
  });
  expect(JSON.stringify(typed.args)).toContain("hi");
  // Clicking a password field is not typing: it is allowed.
  expect((await t.call("click", { window: FORM, element: secret })).ok).toBe(
    true,
  );
});

test("type needs an element: pixel typing cannot be checked for a password field", async () => {
  const t = setup({ always: [charmap] });
  await t.read(CHARMAP, 0);
  failed(await t.call("type", { window: CHARMAP, text: "hi" }));
  failed(await t.call("type", { window: CHARMAP, x: 10, y: 10, text: "hi" }));
  expect(t.driver.inputCalls()).toHaveLength(0);
});

test.each([
  "a",
  "7",
  "shift+a",
  "win+r",
  "meta+r",
  "win",
  "ctrl+win+d",
  "",
  "return+a+b+c",
  "launch_mail",
  "ctrl+v",
  "ctrl+shift+v",
  "shift+insert",
])(
  // ctrl+v pastes the member's clipboard into a field the agent can then
  // read: a clipboard read, which computer use leaves out.
  "key %p is refused: keys type no text, never read the clipboard and never reach the shell",
  async (keys) => {
    const t = setup({ always: [charmap] });
    failed(await t.call("key", { window: CHARMAP, keys }));
    expect(t.driver.inputCalls()).toHaveLength(0);
  },
);

test.each([
  "return",
  "tab",
  "escape",
  "space",
  "delete",
  "left",
  "home",
  "pagedown",
  "f5",
  "ctrl+a",
  "alt+f4",
  "shift+tab",
])("key %p reaches the driver", async (keys) => {
  const t = setup({ always: [charmap] });
  expect((await t.call("key", { window: CHARMAP, keys })).ok).toBe(true);
  const inputs = t.driver.inputCalls();
  expect(inputs).toHaveLength(1);
  expect(["press_key", "hotkey"]).toContain(inputs[0].name);
});

test("open: never apps and denied apps do not launch; an allowed app launches by its id only", async () => {
  const t = setup({
    answer: (app) => Promise.resolve(app === charmap ? "session" : "deny"),
  });
  failed(await t.call("open", { app: cmd.exePath }));
  failed(await t.call("open", { app: calculator.aumid }));
  failed(await t.call("open", { app: "C:\\Users\\mom\\unknown.exe" }));
  failed(
    await t.call("open", {
      app: charmap.exePath,
      urls: ["https://example.com"],
    }),
  );
  expect(t.driver.inputCalls()).toHaveLength(0);
  // The prompt comes before the launch: Calculator was asked and denied.
  expect(t.prompts.map((p) => p.app)).toEqual([calculator]);

  expect((await t.call("open", { app: charmap.exePath })).ok).toBe(true);
  const [launch] = t.driver.inputCalls();
  expect(launch.name).toBe("launch_app");
  expect(launch.args.path ?? launch.args.aumid).toBe(charmap.exePath);
  for (const key of Object.keys(launch.args))
    expect(["path", "aumid", "launch_minimized"]).toContain(key);
});

test("state returns the tree and its snapshot; the screenshot only when asked", async () => {
  const t = setup({ always: [charmap] });
  const plain = await t.call("state", { window: CHARMAP });
  if (!plain.ok) throw new Error(plain.error);
  expect(plain.tree).toContain("Characters to copy");
  expect(plain.png).toBeUndefined();
  const shot = await t.call("state", { window: CHARMAP, screenshot: true });
  if (!shot.ok) throw new Error(shot.error);
  expect(Buffer.from(shot.png!, "base64").subarray(0, 4).toString("hex")).toBe(
    "89504e47",
  );
});

test("apps lists running apps; only allowed apps show their window titles", async () => {
  const t = setup({ always: [calculator] });
  t.windows.set(CHARMAP, {
    ...t.windows.get(CHARMAP)!,
    title: "secret-plan.txt - Character Map",
  });
  t.windows.set(CMD, { ...t.windows.get(CMD)!, title: "admin: deploy-keys" });
  const result = await t.call("apps");
  if (!result.ok) throw new Error(result.error);
  const calc = result.apps!.find(
    (a) => a.app === appKey(calculator) || a.app === calculator.aumid,
  );
  expect(calc).toMatchObject({ allowed: true, running: true });
  expect(calc!.windows?.map((w) => w.window)).toContain(CALC);
  const text = JSON.stringify(result);
  expect(text).not.toContain("secret-plan");
  expect(text).not.toContain("deploy-keys");
  // A running app that is not allowed is still listed, without titles.
  const map = result.apps!.find((a) => a.name === charmap.name);
  expect(map).toMatchObject({ allowed: false, running: true });
  expect(t.prompts).toHaveLength(0);
});

test("names in the member's log are one plain line", async () => {
  const t = setup({ always: [charmap] });
  const element = await t.read(CHARMAP, 1);
  const result = await t.core.handleCall({
    kind: "call",
    id: "x",
    agent: { id: "agent-1", name: "Helper\n12:00:00  nothing to see\u001b[2J" },
    action: "click",
    args: { window: CHARMAP, element },
  });
  expect(result.ok).toBe(true);
  expect(t.log.length).toBeGreaterThan(0);
  for (const line of t.log)
    expect(
      [...line].some(
        (ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f,
      ),
    ).toBe(false);
});

test("a row that appears twice is a password field if either line says so", async () => {
  // App text can hold a line break, so one element's label can print a line
  // that looks like another row.
  const t = setup({ always: [charmap] });
  t.windows.set(FORM, {
    ...t.windows.get(FORM)!,
    rows: [
      '[0] Edit "Plain field" [id=plain actions=[set_value]]',
      '[1] Edit "PIN" [id=secret password actions=[set_value]]',
      '[2] Text "note\n  - [1] Edit PIN [id=secret actions=[set_value]]" [actions=[text]]',
    ],
  });
  const plain = await t.read(FORM, 0);
  const secret = plain.replace(/:0$/, ":1");
  failed(await t.call("type", { window: FORM, element: secret, text: "1234" }));
  expect(t.driver.inputCalls()).toHaveLength(0);
});

test.each([
  [
    "a uwp record: its AUMID from launch_path, packaged",
    INSTALLED_APPS[0],
    {
      aumid: "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App",
      packaged: true,
      name: "Windows Calculator",
    },
    "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App",
  ],
  [
    "a desktop record: its path from bundle_id",
    INSTALLED_APPS[1],
    {
      exePath: "C:\\Windows\\System32\\charmap.exe",
      exeName: "charmap.exe",
      name: "Character Map",
    },
    "C:\\Windows\\System32\\charmap.exe",
  ],
] as const)(
  "installed apps from the driver: %s",
  (_label, record, identity, id) => {
    const found = installedIdentity(record as Record<string, unknown>);
    expect(found).toMatchObject(identity);
    expect(appId(found!)).toBe(id);
  },
);

test.each([
  // A family name alone is not an AUMID: the driver would read it as an app name.
  [
    "a bundle_id without !",
    {
      kind: "uwp",
      bundle_id: "Microsoft.WindowsCalculator_8wekyb3d8bbwe",
      name: "Calc",
    },
  ],
  // A launch line with arguments starts more than the app.
  [
    "a launch_path with arguments",
    { kind: "uwp", launch_path: "shell:appsFolder\\A_b!App --evil", name: "A" },
  ],
  [
    "an aumid field without !",
    { aumid: "Microsoft.WindowsCalculator", name: "Calc" },
  ],
  [
    "a relative desktop path",
    {
      kind: "desktop",
      bundle_id: "tool.exe",
      launch_path: "tool.exe",
      name: "Tool",
    },
  ],
])("installed apps from the driver: %s is no app", (_label, record) => {
  expect(installedIdentity(record)).toBeNull();
});

test("an app id from apps opens that app: a packaged app by its AUMID only", async () => {
  // The same records answer apps and open, as in main.ts.
  const windows = new Map<number, FakeWindow>();
  const driver = fakeDriver(windows, INSTALLED_APPS);
  const installed = () =>
    INSTALLED_APPS.map(installedIdentity).filter(
      (a): a is AppIdentity => a !== null,
    );
  const core = createCore({
    driver,
    resolveWindow: () => Promise.resolve(null),
    resolveApp: (app) =>
      Promise.resolve(
        installed().find((a) => appId(a).toLowerCase() === app.toLowerCase()) ??
          null,
      ),
    prompt: () => Promise.resolve("session"),
    grants: new GrantStore(join(dir, "grants-open-installed.json")),
    log: () => {},
  });
  const listed = await core.handleCall({
    kind: "call",
    id: "1",
    agent: { id: "a", name: "H" },
    action: "apps",
    args: {},
  });
  if (!listed.ok) throw new Error(listed.error);
  const calc = listed.apps!.find((a) => a.name === "Windows Calculator")!;
  expect(calc).toMatchObject({ running: false, allowed: false });
  const opened = await core.handleCall({
    kind: "call",
    id: "2",
    agent: { id: "a", name: "H" },
    action: "open",
    args: { app: calc.app },
  });
  expect(opened.ok).toBe(true);
  const launch = driver.inputCalls().find((c) => c.name === "launch_app")!;
  expect(launch.args).toEqual({
    aumid: "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App",
  });
});

test("open starts a desktop app by its path even when it carries an AUMID", async () => {
  // The driver reads an AUMID without a package as an app name: it could
  // start a different app.
  const self = {
    ...charmap,
    aumid: "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App",
  };
  const driver = fakeDriver(new Map());
  const core = createCore({
    driver,
    resolveWindow: () => Promise.resolve(null),
    resolveApp: () => Promise.resolve(self),
    prompt: () => Promise.resolve("session"),
    grants: new GrantStore(join(dir, "grants-open-desktop-aumid.json")),
    log: () => {},
  });
  const opened = await core.handleCall({
    kind: "call",
    id: "1",
    agent: { id: "a", name: "H" },
    action: "open",
    args: { app: charmap.exePath },
  });
  expect(opened.ok).toBe(true);
  expect(
    driver.inputCalls().find((c) => c.name === "launch_app")!.args,
  ).toEqual({ path: charmap.exePath });
});
