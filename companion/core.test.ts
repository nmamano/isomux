// The companion's checks, through its one entry point: an office call in, at
// most one driver input call out. The office is untrusted here: every case
// sends what a buggy or hostile office could send.
import { test, expect, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { COMPUTER_CALL_MS } from "../server/computer-service";
import { appId, installedIdentity } from "./app-list";
import {
  CLICK_FOCUS_MS,
  PROMPT_WAIT_MS,
  SCROLL_SETTLE,
  createCore,
  type CoreDeps,
  type PromptAnswer,
} from "./core";
import { GrantStore, appKey, type AppIdentity } from "./grants";
import type { ToolResult } from "./mcp";
import type {
  ComputerAction,
  ComputerCall,
  ComputerResult,
} from "../shared/computer-protocol";
import {
  INSTALLED_APPS,
  PNG_BASE64,
  fakeDriver,
  type FakeRead,
  type FakeWindow,
} from "./test-fixtures/driver";
import { decodePng, encodePng, placeCrop, placePng } from "./test-fixtures/png";
import {
  calculator,
  charmap,
  cmd,
  desktop,
  mac,
  MAC_MESSAGES_RECORD,
  photos,
  settings,
} from "./test-fixtures/apps";

// Still never grantable: the companion's driver.
const driverApp = desktop(
  "C:\\Users\\mom\\AppData\\Local\\Isomux\\companion\\cua-driver-0.68.0\\cua-driver.exe",
  "Cua Driver",
);
// The grant prompt is a window of the system PowerShell, the same app a
// member can grant.
const powershell = desktop(
  "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
  "Windows PowerShell",
);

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
const DRIVER = 106;
const SHELL = 107;
const PROMPT = 108;
const PROMPT_PID = 5150;

// reject: the resolver fails on this window.
type Win = FakeWindow & { identity: AppIdentity; reject?: true };
const charmapRows = [
  '[0] Edit "Characters to copy :" [id=104 actions=[set_value,text]]',
  '[1] Button "Select" [id=103 actions=[invoke]]',
];
// Row 1 is a field the driver marks as a password field.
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
    // Pids of the companion's own processes (the grant prompt).
    own?: number[];
    never?: CoreDeps["never"];
    platform?: NodeJS.Platform;
    promptWaitMs?: number;
    scrollSettle?: CoreDeps["scrollSettle"];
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
    [DRIVER, { pid: 61, title: "Cua", rows: [], identity: driverApp }],
    [
      SHELL,
      {
        pid: 3300,
        title: "Windows PowerShell",
        rows: ['[0] Edit "Console" [actions=[set_value]]'],
        identity: powershell,
      },
    ],
    [
      PROMPT,
      {
        pid: PROMPT_PID,
        title: "Isomux",
        rows: ['[0] Button "Always allow" [actions=[invoke]]'],
        identity: powershell,
      },
    ],
  ]);
  const driver = fakeDriver(windows);
  const prompts: { agent: string; app: AppIdentity }[] = [];
  const resolved: number[] = [];
  const store = new GrantStore(join(dir, `grants-${++seq}.json`));
  for (const app of options.always ?? []) store.allowAlways(appKey(app));
  const log: string[] = [];
  const used: { agent: { id: string; name: string }; app: string }[] = [];
  const apps = new Map<string, AppIdentity>(
    [calculator, charmap, cmd, photos, settings, driverApp].map((a) => [
      a.aumid ?? a.exePath,
      a,
    ]),
  );
  const deps: Deps = {
    driver,
    resolveWindow: (id) => {
      resolved.push(id);
      const w = windows.get(id);
      if (w?.reject) return Promise.reject(new Error("no such window"));
      return Promise.resolve(w ? { pid: w.pid, identity: w.identity } : null);
    },
    resolveApp: (app) => Promise.resolve(apps.get(app) ?? null),
    prompt: (agent, app) => {
      prompts.push({ agent: agent.name, app });
      return options.answer ? options.answer(app) : Promise.resolve("deny");
    },
    grants: store,
    log: (line) => log.push(line),
    used: (agent, app) => used.push({ agent, app }),
    ownProcess: (pid) => (options.own ?? []).includes(pid),
    ...(options.never ? { never: options.never } : {}),
    ...(options.platform ? { platform: options.platform } : {}),
    ...(options.promptWaitMs !== undefined
      ? { promptWaitMs: options.promptWaitMs }
      : {}),
    // No real waits between the reads after a scroll.
    scrollSettle: options.scrollSettle ?? { firstMs: 0, nextMs: 0 },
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
  return {
    core,
    call,
    read,
    driver,
    windows,
    prompts,
    resolved,
    store,
    log,
    used,
  };
}

// The driver refuses this tool from now on; the call is still recorded.
function refuses(
  driver: ReturnType<typeof fakeDriver>,
  tool: string,
  code: string,
) {
  const real = driver.call;
  driver.call = async (name, args, timeoutMs): Promise<ToolResult> => {
    const result = await real(name, args, timeoutMs);
    return name === tool
      ? {
          isError: true,
          text: `The driver's own words: ${code}`,
          structured: { code },
          images: [],
        }
      : result;
  };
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
    await t.call("type", { window: CHARMAP, x: 10, y: 20, text: "hello" }),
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
  expect(failed(await t.call("state", { window: DRIVER })).code).toBe(
    "app_never_allowed",
  );
  failed(await t.call("key", { window: DRIVER, keys: "return" }));
  expect(t.prompts).toHaveLength(0);
  expect(t.driver.calls).toHaveLength(0);
});

test("a terminal is the member's choice: it asks, and an allowed one takes input", async () => {
  const t = setup({ answer: () => Promise.resolve("session") });
  expect((await t.call("key", { window: CMD, keys: "return" })).ok).toBe(true);
  expect(t.prompts.map((p) => p.app)).toEqual([cmd]);
  expect(t.driver.inputCalls()).toHaveLength(1);
});

test("the grant prompt's own window is refused without a prompt, even when its app is allowed", async () => {
  // PowerShell is allowed, so the refusal comes from the prompt's pid, not
  // from the grant: another PowerShell window works.
  const t = setup({ always: [powershell], own: [PROMPT_PID] });
  expect((await t.call("state", { window: SHELL })).ok).toBe(true);
  const before = t.driver.calls.length;
  expect(failed(await t.call("state", { window: PROMPT })).code).toBe(
    "app_never_allowed",
  );
  expect(
    failed(await t.call("click", { window: PROMPT, x: 10, y: 10 })).code,
  ).toBe("app_never_allowed");
  expect(t.driver.calls.length).toBe(before);
  expect(t.prompts).toHaveLength(0);
});

test("the grant prompt's own window does not open a prompt of its own", async () => {
  // Not allowed yet: a member who would answer Always allow is never asked
  // about the prompt window, and nothing is saved.
  const t = setup({
    answer: () => Promise.resolve("always"),
    own: [PROMPT_PID],
  });
  expect(failed(await t.call("state", { window: PROMPT })).code).toBe(
    "app_never_allowed",
  );
  expect(t.prompts).toHaveLength(0);
  expect(t.store.grants().always.size).toBe(0);
  expect(t.driver.calls).toHaveLength(0);
});

test("first use asks the member; Deny refuses and keeps nothing", async () => {
  const t = setup({ answer: () => Promise.resolve("deny") });
  expect(failed(await t.call("state", { window: CALC })).code).toBe(
    "app_denied",
  );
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

// The prompt stays open until the member answers (task 157aed42); the
// call does not: past the wait it tells the agent the member has not
// answered yet, and the answer still applies when it comes.
test("an unanswered prompt: the call answers app_unanswered, the prompt stays, and a later answer applies", async () => {
  let release!: (answer: PromptAnswer) => void;
  const pending = new Promise<PromptAnswer>((resolve) => (release = resolve));
  const t = setup({ answer: () => pending, promptWaitMs: 50 });
  const within = <T>(p: Promise<T>) =>
    Promise.race([p, Bun.sleep(2000).then(() => "still waiting" as const)]);
  const first = await within(t.call("state", { window: CALC }));
  expect(first).not.toBe("still waiting");
  expect(failed(first as ComputerResult).code).toBe("app_unanswered");
  // A retry while the prompt is open joins it: no second prompt.
  const retry = await within(t.call("state", { window: CALC }));
  expect(retry).not.toBe("still waiting");
  expect(failed(retry as ComputerResult).code).toBe("app_unanswered");
  expect(t.prompts).toHaveLength(1);
  expect(t.driver.calls).toHaveLength(0);
  // The member answers after both calls gave up waiting.
  release("session");
  await pending;
  await Bun.sleep(0);
  expect(t.store.grants().session.has(appKey(calculator))).toBe(true);
  expect((await t.call("state", { window: CALC })).ok).toBe(true);
  expect(t.prompts).toHaveLength(1);
});

// The office cuts a call at COMPUTER_CALL_MS with computer_timeout: the wait
// must end first, so the agent gets app_unanswered and time is left for the
// action after an answer that comes at the end of the wait.
test("the companion stops waiting for the member well before the office stops waiting for the companion", () => {
  expect(PROMPT_WAIT_MS).toBeGreaterThan(0);
  expect(PROMPT_WAIT_MS * 2).toBeLessThanOrEqual(COMPUTER_CALL_MS);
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

test("a password field takes text and keys like any other field", async () => {
  // The member chose to allow the app; what the agent types there is theirs
  // to allow too (for example a password from the office secrets).
  const t = setup({ always: [charmap] });
  const plain = await t.read(FORM, 0);
  const secret = plain.replace(/:0$/, ":1");
  expect(
    (await t.call("type", { window: FORM, element: secret, text: "1234" })).ok,
  ).toBe(true);
  expect(
    (await t.call("key", { window: FORM, element: secret, keys: "return" })).ok,
  ).toBe(true);
  const [typed, pressed] = t.driver.inputCalls();
  expect(typed.name).toBe("type_text");
  expect(typed.args).toMatchObject({
    element_token: secret,
    text: "1234",
    delivery_mode: "background",
  });
  expect(pressed.args).toMatchObject({ element_token: secret });
});

test("type at a point: the driver clicks there and types, in the background, with no element", async () => {
  // A field the app leaves out of its tree has no element: the point says
  // where the text goes. No read of the window is needed first, as for a
  // click at a point.
  const t = setup({ always: [charmap] });
  const result = await t.call("type", {
    window: CHARMAP,
    x: 120,
    y: 45.5,
    text: "hello",
  });
  expect(result.ok).toBe(true);
  const inputs = t.driver.inputCalls();
  expect(inputs).toHaveLength(1);
  expect(inputs[0].name).toBe("type_text");
  // Exactly these fields: no element token, no scope, no zoom rescale.
  expect(inputs[0].args).toEqual({
    pid: 34688,
    window_id: CHARMAP,
    x: 120,
    y: 45.5,
    text: "hello",
    delivery_mode: "background",
  });
});

// Chrome on a Mac can answer the driver's look for the element at a point with
// the whole page. The driver's own form then takes the focus from the field,
// and the keys go to the page (task c213f1e5). So the companion clicks first.
const WEB = 110;
const macChrome = mac("/Applications/Google Chrome.app", "Google Chrome");
const AT = { x: 120, y: 45.5 };

function webSetup(
  identity: AppIdentity = macChrome,
  platform: NodeJS.Platform = "darwin",
) {
  const t = setup({ always: [identity], platform });
  t.windows.set(WEB, { pid: 5200, title: "Form", rows: formRows, identity });
  // When each driver call came, in the order of driver.calls.
  const times: number[] = [];
  const real = t.driver.call;
  t.driver.call = (...call) => {
    times.push(performance.now());
    return real(...call);
  };
  return { ...t, times };
}

test.each<[string, AppIdentity, NodeJS.Platform, boolean]>([
  ["Chrome on a Mac", macChrome, "darwin", true],
  [
    "Edge on a Mac",
    mac("/Applications/Microsoft Edge.app", "Microsoft Edge"),
    "darwin",
    true,
  ],
  [
    "Brave on a Mac",
    mac("/Applications/Brave Browser.app", "Brave Browser"),
    "darwin",
    true,
  ],
  ["Safari", mac("/Applications/Safari.app", "Safari"), "darwin", false],
  // One word of the name, not a part of a word.
  [
    "a Mac app with a similar name",
    mac("/Applications/Knowledge.app", "Knowledge"),
    "darwin",
    false,
  ],
  [
    "Chrome on Windows",
    desktop(
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "Google Chrome",
    ),
    "win32",
    false,
  ],
])(
  "type at a point in %s: who clicks",
  async (_label, identity, platform, companionClicks) => {
    const t = webSetup(identity, platform);
    const result = await t.call("type", { window: WEB, ...AT, text: "hello" });
    expect(result.ok).toBe(true);
    const base = { pid: 5200, window_id: WEB, delivery_mode: "background" };
    const calls = t.driver.calls.map(({ name, args }) => ({ name, args }));
    expect(calls).toEqual(
      companionClicks
        ? [
            { name: "click", args: { ...base, ...AT } },
            // No point: with one, the driver would move the focus again.
            { name: "type_text", args: { ...base, text: "hello" } },
          ]
        : [{ name: "type_text", args: { ...base, ...AT, text: "hello" } }],
    );
    // The page needs a moment to give the field the focus. A timer can be a
    // little early.
    if (companionClicks)
      expect(t.times[1] - t.times[0]).toBeGreaterThan(CLICK_FOCUS_MS - 5);
  },
);

test("type at a point in Chrome on a Mac: a refused click ends the call, and no text goes out", async () => {
  const t = webSetup();
  refuses(t.driver, "click", "select_menu_would_raise_window");
  const result = await t.call("type", { window: WEB, ...AT, text: "hello" });
  expect(failed(result).code).toBe("use_select");
  expect(t.driver.inputCalls().map((c) => c.name)).toEqual(["click"]);
});

test.each([
  ["no_focused_text_input", "text_not_entered", false],
  ["window_not_key", "driver_refused", true],
])(
  "type at a point in Chrome on a Mac: the driver sends no text because of %s",
  async (code, want, driversWords) => {
    const t = webSetup();
    refuses(t.driver, "type_text", code);
    const result = failed(
      await t.call("type", { window: WEB, ...AT, text: "hello" }),
    );
    expect(result.code).toBe(want);
    // The driver's words for the first one name tools agents do not have.
    expect(result.error.includes(code)).toBe(driversWords);
    // The text is not tried again in another way.
    expect(t.driver.inputCalls().map((c) => c.name)).toEqual([
      "click",
      "type_text",
    ]);
  },
);

test.each<[string, ComputerAction, Record<string, unknown>, string[]]>([
  [
    "a type at another point",
    "type",
    { x: 7, y: 7, text: "second" },
    ["click 7", "type_text second"],
  ],
  [
    "a type into an element",
    "type",
    { element: true, text: "second" },
    ["type_text second"],
  ],
  ["a click", "click", { x: 7, y: 7 }, ["click 7"]],
  ["a key", "key", { keys: "tab" }, ["press_key tab"]],
])(
  "on the Mac, %s waits until the text of the call before it is out",
  async (_label, action, args, second) => {
    const t = webSetup();
    const element = await t.read(WEB, 1);
    await Promise.all([
      t.call("type", { window: WEB, ...AT, text: "first" }),
      t.call(action, {
        window: WEB,
        ...args,
        ...(args.element ? { element } : {}),
      }),
    ]);
    expect(
      t.driver
        .inputCalls()
        .map(
          (c) => `${c.name} ${String(c.args.text ?? c.args.key ?? c.args.x)}`,
        ),
    ).toEqual(["click 120", "type_text first", ...second]);
  },
);

test.each([
  ["no target", {}, "bad_target"],
  ["an element and a point", { x: 10, y: 10 }, "bad_target"],
  ["only x", { x: 10 }, "bad_point"],
  ["only y", { y: 10 }, "bad_point"],
  ["a coordinate that is not a number", { x: "10", y: 10 }, "bad_point"],
  ["a negative coordinate", { x: 10, y: -1 }, "bad_point"],
] as const)(
  "type with %s is refused before any driver call",
  async (label, target, code) => {
    const t = setup({ always: [charmap] });
    const element = await t.read(CHARMAP, 0);
    const withElement = label === "an element and a point" ? { element } : {};
    expect(
      failed(
        await t.call("type", {
          window: CHARMAP,
          ...withElement,
          ...target,
          text: "hi",
        }),
      ).code,
    ).toBe(code);
    expect(t.driver.inputCalls()).toHaveLength(0);
  },
);

test("type at a point in an app the member did not allow: refused before any driver call", async () => {
  const t = setup({ answer: () => Promise.resolve("deny") });
  expect(
    failed(await t.call("type", { window: CALC, x: 10, y: 10, text: "hi" }))
      .code,
  ).toBe("app_denied");
  expect(t.prompts).toHaveLength(1);
  expect(t.driver.calls).toHaveLength(0);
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
  failed(await t.call("open", { app: driverApp.exePath }));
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

test.each(["win32", "darwin"] as const)(
  "open on %s returns the windows of the opened app only, and no other window's title",
  async (platform) => {
    const t = setup({
      // Photos is allowed too: its window is still not of the opened app.
      always: [charmap, photos],
      own: [PROMPT_PID],
      never: { names: [], aumidPrefixes: ["never.app"], pathPrefixes: [] },
      platform,
    });
    const base = t.windows.get(CHARMAP)!;
    // The opened app's own exe in all three: only the companion's process,
    // the never list and the failed lookup keep them out.
    const [OWN, NEVER, REJECTS, GONE] = [201, 202, 203, 204];
    t.windows.set(OWN, { ...base, pid: PROMPT_PID });
    t.windows.set(NEVER, {
      ...base,
      identity: { ...charmap, aumid: "Never.App" },
    });
    t.windows.set(REJECTS, { ...base, reject: true });
    const secret = (window_id: number) => ({ window_id, title: "private" });
    // No window has the launched pid (4242): a launcher's app shows its
    // window from another process.
    t.driver.setLaunch({
      windows: [
        secret(CMD),
        { window_id: FORM, title: "Form" },
        secret(PHOTOS),
        secret(OWN),
        secret(NEVER),
        secret(REJECTS),
        secret(GONE),
        { window_id: CHARMAP, title: "Character Map" },
      ],
    });
    const result = await t.call("open", { app: charmap.exePath });
    if (!result.ok) throw new Error(result.error);
    expect(result.windows).toEqual([
      { window: FORM, title: "Form" },
      { window: CHARMAP, title: "Character Map" },
    ]);
    // The driver's text names every window, and tools agents do not have.
    expect(result.detail).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain("private");
  },
);

test("open with no window of the app says so, the same with and without another app's window", async () => {
  const details = new Map<string, string>();
  for (const platform of ["win32", "darwin"] as const) {
    const t = setup({ always: [charmap], platform });
    const none = await t.call("open", { app: charmap.exePath });
    t.driver.setLaunch({ windows: [{ window_id: CMD, title: "private" }] });
    const other = await t.call("open", { app: charmap.exePath });
    if (!none.ok || !other.ok) throw new Error("open failed");
    expect(other.windows).toEqual([]);
    expect(other.detail).toBeTruthy();
    expect(other.detail).not.toContain("private");
    expect(other.detail).toBe(none.detail!);
    details.set(platform, other.detail!);
    // The window's number gives nothing either: its app is not allowed.
    expect(failed(await t.call("state", { window: CMD })).code).toBe(
      "app_denied",
    );
    expect(t.prompts.map((p) => p.app)).toEqual([cmd]);
    expect(t.driver.calls.map((c) => c.name)).not.toContain("get_window_state");
  }
  // Only Windows has an administrator prompt the app may wait for.
  expect(details.get("win32")).not.toBe(details.get("darwin"));
});

// The two texts of the 0.85.0 Windows driver when a dialog blocks the launch,
// such as the administrator prompt. They blame the app's file type.
const BLOCKED = [
  'Launch of "C:\\Windows\\System32\\charmap.exe" timed out after 15s — the target likely has no registered handler and a blocking shell dialog appeared on the session desktop; aborted to keep the daemon responsive.',
  "Failed to launch: the standard-user launch helper did not finish within 12s; a blocking shell dialog likely appeared on the session desktop",
];
test.each([
  ["a dialog blocks the launch: our words", "win32", BLOCKED[0], false],
  ["a dialog blocks the helper: our words", "win32", BLOCKED[1], false],
  ["another error: the driver's", "win32", "Access is denied.", true],
  ["another error on the Mac: the driver's", "darwin", "Not found.", true],
] as const)(
  "open, a failed launch, %s",
  async (_label, platform, error, passed) => {
    const t = setup({ always: [charmap], platform });
    t.driver.setLaunch({ error });
    const result = failed(await t.call("open", { app: charmap.exePath }));
    expect(result.code).toBe("driver_refused");
    expect(result.error).toBeTruthy();
    if (passed) expect(result.error).toBe(error);
    else expect(result.error).not.toMatch(/registered handler|shell dialog/);
  },
);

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

test("apps never lists the grant prompt's window, also when its app is allowed", async () => {
  const t = setup({ always: [powershell], own: [PROMPT_PID] });
  const result = await t.call("apps");
  if (!result.ok) throw new Error(result.error);
  const windows = result.apps!.flatMap((a) =>
    (a.windows ?? []).map((w) => w.window),
  );
  // The other PowerShell window is listed, so PowerShell itself is allowed.
  expect(windows).toContain(SHELL);
  expect(windows).not.toContain(PROMPT);
  // The driver is not listed at all.
  expect(result.apps!.map((a) => a.name)).not.toContain(driverApp.name);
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
    ownProcess: () => false,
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
    ownProcess: () => false,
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

test("the tray hears of each allowed action, by agent and app; a refused one is not use", async () => {
  const t = setup({
    always: [charmap, powershell],
    own: [PROMPT_PID],
    answer: () => Promise.resolve("deny"),
  });
  const helper = { id: "agent-1", name: "Helper" };
  const element = await t.read(CHARMAP, 1);
  expect((await t.call("click", { window: CHARMAP, element })).ok).toBe(true);
  expect(t.used).toEqual([
    { agent: helper, app: "Character Map" },
    { agent: helper, app: "Character Map" },
  ]);
  // Denied at the prompt, a never app, a window of the companion's own and
  // an unknown window: no use.
  failed(await t.call("state", { window: CALC }));
  failed(await t.call("state", { window: DRIVER }));
  failed(await t.call("state", { window: PROMPT }));
  failed(await t.call("state", { window: 999 }));
  failed(await t.call("open", { app: calculator.aumid }));
  expect(t.prompts.map((p) => p.app)).toEqual([calculator, calculator]);
  expect(t.used).toHaveLength(2);
  // open of an allowed app is use too.
  expect((await t.call("open", { app: charmap.exePath })).ok).toBe(true);
  expect(t.used.at(-1)).toEqual({ agent: helper, app: "Character Map" });
  expect(t.used).toHaveLength(3);
});

// Keys per platform (task 545c377a). On Windows "cmd" would be the Win key,
// which reaches the shell. On the Mac, Cmd+letter is how apps take
// shortcuts; paste and the app and Spotlight switchers stay out.
test.each(["cmd+c", "cmd+left", "cmd+return", "cmd"])(
  "on Windows, key %p is refused: cmd is the Win key",
  async (keys) => {
    const t = setup({ always: [charmap], platform: "win32" });
    expect(failed(await t.call("key", { window: CHARMAP, keys })).code).toBe(
      "bad_keys",
    );
    expect(t.driver.inputCalls()).toHaveLength(0);
  },
);

test("a core given no platform keeps the Windows key rule", async () => {
  const t = setup({ always: [charmap] });
  expect(
    failed(await t.call("key", { window: CHARMAP, keys: "cmd+c" })).code,
  ).toBe("bad_keys");
  expect((await t.call("key", { window: CHARMAP, keys: "ctrl+c" })).ok).toBe(
    true,
  );
});

test.each([
  "cmd+f",
  "cmd+c",
  "cmd+z",
  "cmd+shift+z",
  "cmd+1",
  "CMD+F",
  "cmd+left",
  "cmd+down",
  "cmd+return",
  "cmd+delete",
  "return",
  "ctrl+a",
  "shift+tab",
])("on the Mac, key %p reaches the driver", async (keys) => {
  const t = setup({ always: [charmap], platform: "darwin" });
  expect((await t.call("key", { window: CHARMAP, keys })).ok).toBe(true);
  const inputs = t.driver.inputCalls();
  expect(inputs).toHaveLength(1);
  expect(["press_key", "hotkey"]).toContain(inputs[0].name);
});

test.each([
  // paste, in every form: a clipboard read
  "cmd+v",
  "cmd+shift+v",
  "cmd+alt+v",
  "cmd+alt+shift+v",
  "ctrl+v",
  // the system's app switcher and Spotlight
  "cmd+tab",
  "cmd+shift+tab",
  "cmd+space",
  // cmd with ctrl, and cmd with alt+shift: system shortcuts (lock, log out)
  "ctrl+cmd+q",
  "cmd+ctrl+f",
  "cmd+alt+shift+q",
  // no key, a repeated modifier, a typed character, the Win key names
  "cmd",
  "cmd+cmd+c",
  "a",
  "shift+a",
  "win+r",
  "meta+r",
])("on the Mac, key %p is refused", async (keys) => {
  const t = setup({ always: [charmap], platform: "darwin" });
  expect(failed(await t.call("key", { window: CHARMAP, keys })).code).toBe(
    "bad_keys",
  );
  expect(t.driver.inputCalls()).toHaveLength(0);
});

test.each([
  [
    "with arguments",
    { ...MAC_MESSAGES_RECORD, launch_path: "/Applications/Foo.app --args x" },
  ],
  [
    "a relative bundle",
    { ...MAC_MESSAGES_RECORD, launch_path: "Messages.app" },
  ],
  [
    "an absolute path that is no bundle",
    { ...MAC_MESSAGES_RECORD, launch_path: "/usr/local/bin/tool" },
  ],
  ["no launch_path", { ...MAC_MESSAGES_RECORD, launch_path: undefined }],
])(
  "installed apps from the driver: a Mac record %s is no app",
  (_l, record) => {
    expect(installedIdentity(record)).toBeNull();
  },
);

test("on the Mac, an app id from apps opens that app: the driver gets its bundle path as the name", async () => {
  // The record as the Mac driver lists it: its bundle_id is no path, its
  // launch_path is the bundle.
  const driver = fakeDriver(new Map(), [MAC_MESSAGES_RECORD]);
  const prompts: AppIdentity[] = [];
  const core = createCore({
    platform: "darwin",
    driver,
    resolveWindow: () => Promise.resolve(null),
    resolveApp: (app) => {
      const found = installedIdentity(MAC_MESSAGES_RECORD);
      return Promise.resolve(
        found && appId(found).toLowerCase() === app.toLowerCase()
          ? found
          : null,
      );
    },
    prompt: (_agent, app) => {
      prompts.push(app);
      return Promise.resolve("session");
    },
    grants: new GrantStore(join(dir, "grants-open-mac.json")),
    log: () => {},
    ownProcess: () => false,
  });
  const listed = await core.handleCall({
    kind: "call",
    id: "1",
    agent: { id: "a", name: "H" },
    action: "apps",
    args: {},
  });
  if (!listed.ok) throw new Error(listed.error);
  const app = listed.apps!.find((a) => a.name === "Messages");
  expect(app?.app).toBe("/System/Applications/Messages.app");
  const opened = await core.handleCall({
    kind: "call",
    id: "2",
    agent: { id: "a", name: "H" },
    action: "open",
    args: { app: app!.app },
  });
  expect(opened.ok).toBe(true);
  // Asked about Messages itself, then started by its bundle.
  expect(prompts.map((p) => [p.exePath, p.exeName])).toEqual([
    ["/System/Applications/Messages.app", "messages.app"],
  ]);
  expect(
    driver.inputCalls().find((c) => c.name === "launch_app")!.args,
  ).toEqual({ name: "/System/Applications/Messages.app" });
});

test("a read the driver could only do in part gives its reason as detail; a full read gives none", async () => {
  // Found on the Mac (task 545c377a): with the screen locked, the driver
  // returns an empty tree and says why only in degraded_reason.
  const t = setup({ always: [charmap] });
  const real = t.driver.call.bind(t.driver);
  let degraded: Record<string, unknown> | undefined;
  t.driver.call = async (name, args) => {
    const result = await real(name, args);
    return name === "get_window_state" && degraded
      ? { ...result, structured: { ...result.structured, ...degraded } }
      : result;
  };
  const full = await t.call("state", { window: CHARMAP });
  if (!full.ok) throw new Error(full.error);
  expect(full.detail).toBeUndefined();

  degraded = {
    degraded: true,
    degraded_reason: "screen_locked: the screen is locked",
  };
  const locked = await t.call("state", { window: CHARMAP });
  if (!locked.ok) throw new Error(locked.error);
  expect(locked.detail).toContain("screen_locked");

  // A reason without the degraded flag is not reported.
  degraded = { degraded: false, degraded_reason: "stale" };
  const notDegraded = await t.call("state", { window: CHARMAP });
  if (!notDegraded.ok) throw new Error(notDegraded.error);
  expect(notDegraded.detail).toBeUndefined();
});

test("a screenshot asked for and not taken gives the driver's reason as detail, after a degraded reason; the member hears it once", async () => {
  // Found on the Mac (task 545c377a, S1): before macOS's capture consent,
  // get_window_state returns no image and says why in screenshot_error.
  const t = setup({ always: [charmap] });
  const real = t.driver.call.bind(t.driver);
  let extra: Record<string, unknown> = {};
  let noImage = false;
  t.driver.call = async (name, args) => {
    const result = await real(name, args);
    if (name !== "get_window_state") return result;
    return {
      ...result,
      structured: { ...result.structured, ...extra },
      ...(noImage ? { images: [] } : {}),
    };
  };
  const shotError = {
    screenshot_error: {
      code: "px_capture_unavailable",
      reason: "direct_capture_consent_required: not asked yet",
    },
  };

  noImage = true;
  extra = shotError;
  const failed1 = await t.call("state", { window: CHARMAP, screenshot: true });
  if (!failed1.ok) throw new Error(failed1.error);
  expect(failed1.png).toBeUndefined();
  expect(failed1.detail).toContain("direct_capture_consent_required");
  const logged = t.log.filter((l) =>
    l.includes("direct_capture_consent_required"),
  );
  expect(logged).toHaveLength(1);

  // Not asked for a screenshot: the error is not the agent's concern.
  const plain = await t.call("state", { window: CHARMAP });
  if (!plain.ok) throw new Error(plain.error);
  expect(plain.detail).toBeUndefined();

  // Both a degraded read and a missing screenshot: both reasons, the
  // degraded one first.
  extra = {
    ...shotError,
    degraded: true,
    degraded_reason: "screen_locked: the screen is locked",
  };
  const both = await t.call("state", { window: CHARMAP, screenshot: true });
  if (!both.ok) throw new Error(both.error);
  const detail = both.detail ?? "";
  expect(detail.indexOf("screen_locked")).toBeGreaterThanOrEqual(0);
  expect(detail.indexOf("direct_capture_consent_required")).toBeGreaterThan(
    detail.indexOf("screen_locked"),
  );
  // Once per run, also after more failures.
  expect(
    t.log.filter((l) => l.includes("direct_capture_consent_required")),
  ).toHaveLength(1);

  // A screenshot that was taken: a stale error field is not reported.
  noImage = false;
  extra = shotError;
  const shot = await t.call("state", { window: CHARMAP, screenshot: true });
  if (!shot.ok) throw new Error(shot.error);
  expect(shot.png).toBeDefined();
  expect(shot.detail).toBeUndefined();
});

// --- Screenshots of one element or one region (task ef284bd3) ---

// A window like a Messages conversation on a Mac Retina screen: the window
// sits at screen point (0, 0), is 20x10 points, and the driver delivers a
// 40x20 pixel screenshot (2 pixels per point). Each element carries its
// `frame` in screen points and its `screenshot_frame` in delivered pixels,
// as Cua Driver 0.68.0 computes them (element_frame.rs). Row 1's frame in
// points also lies inside the image, so a crop by `frame` gives a wrong
// image rather than none.
const PICS = 120;
const picsRows = [
  "[0] AXImage",
  "[1] AXImage",
  '[2] AXStaticText "no bounds"',
  "[3] AXImage",
];
const picsElements = [
  {
    element_index: 0,
    frame: { x: 0.75, y: 0.6, w: 3, h: 2.2 },
    // Not whole pixels: rounded outward to x 1..8, y 1..6.
    screenshot_frame: { x: 1.5, y: 1.2, w: 6, h: 4.4 },
  },
  {
    element_index: 1,
    frame: { x: 5, y: 3, w: 6, h: 4 },
    screenshot_frame: { x: 10, y: 6, w: 12, h: 8 },
  },
  // No accessibility bounds: no frame, no screenshot_frame.
  { element_index: 2 },
  // Scrolled out of the window: outside the screenshot.
  {
    element_index: 3,
    frame: { x: 30, y: 0, w: 5, h: 5 },
    screenshot_frame: { x: 60, y: 0, w: 10, h: 10 },
  },
];

function addPics(t: ReturnType<typeof setup>, seed = 7) {
  const w: Win = {
    pid: 4400,
    title: "Messages",
    rows: [...picsRows],
    elements: structuredClone(picsElements),
    png: encodePng(placePng(40, 20, seed), { filters: [0, 1, 2, 3, 4] }),
    identity: charmap,
  };
  t.windows.set(PICS, w);
  return w;
}

const reads = (t: ReturnType<typeof setup>) =>
  t.driver.calls.filter((c) => c.name === "get_window_state").length;

const ok = (result: ComputerResult) => {
  if (!result.ok) throw new Error(`${result.code}: ${result.error}`);
  return result;
};

const pixels = (png: string | undefined) => {
  expect(png).toBeDefined();
  const p = decodePng(png!);
  return { size: [p.width, p.height], data: Buffer.from(p.data) };
};

test("an element screenshot is cut from the read the element came from, by its screenshot pixels, not its screen points", async () => {
  const t = setup({ always: [charmap] });
  const w = addPics(t, 7);
  const element = await t.read(PICS, 1);
  const snapshot = element.split(":")[0];
  // Every read asks for the elements with their frames.
  expect(
    t.driver.calls.find((c) => c.name === "get_window_state")!.args.tree_format,
  ).toBe("both");
  // The window changes after the read: the crop still shows what the agent
  // read, so a crop from a new capture shows the wrong seed.
  w.png = encodePng(placePng(40, 20, 99));
  const readsBefore = reads(t);
  const logBefore = t.log.length;

  const crop = ok(
    await t.call("state", { window: PICS, screenshot: true, element }),
  );
  // 12x8 at (10, 6): the screenshot_frame. A crop by frame would be 6x4.
  const got = pixels(crop.png);
  expect(got.size).toEqual([12, 8]);
  expect(got.data.equals(Buffer.from(placeCrop(10, 6, 12, 8, 7)))).toBe(true);
  // No new read: the same snapshot and no tree come back.
  expect(reads(t)).toBe(readsBefore);
  expect(crop.snapshot).toBe(snapshot);
  expect(crop.tree).toBeUndefined();
  // The member's log still says the agent read the app.
  expect(
    t.log.slice(logBefore).filter((l) => l.includes("Helper")),
  ).toHaveLength(1);

  // A frame in fractions of a pixel is rounded outward.
  const fraction = pixels(
    ok(
      await t.call("state", {
        window: PICS,
        screenshot: true,
        element: `${snapshot}:0`,
      }),
    ).png,
  );
  expect(fraction.size).toEqual([7, 5]);
  expect(fraction.data.equals(Buffer.from(placeCrop(1, 1, 7, 5, 7)))).toBe(
    true,
  );
});

test("an element screenshot needs a snapshot from the window's last read; the last read's image and frames are used", async () => {
  const t = setup({ always: [charmap] });
  const w = addPics(t, 7);
  const first = await t.read(PICS, 1);
  // A row comes in at the top: every index moves down by one, the picture
  // of old row 1 is now row 2, and the window shows a new image.
  w.rows = ['[0] AXImage "new"', ...picsRows];
  w.elements = [
    {
      element_index: 0,
      frame: { x: 0, y: 0, w: 2, h: 2 },
      screenshot_frame: { x: 0, y: 0, w: 4, h: 4 },
    },
    ...picsElements.map((e) => ({
      ...structuredClone(e),
      element_index: e.element_index + 1,
      ...(e.screenshot_frame
        ? {
            screenshot_frame: {
              ...e.screenshot_frame,
              y: e.screenshot_frame.y + 4,
            },
          }
        : {}),
    })),
  ];
  w.png = encodePng(placePng(40, 20, 2));
  const second = await t.read(PICS, 2);
  const readsBefore = reads(t);

  // The element of the first read: refused, no image, no read.
  const stale = failed(
    await t.call("state", { window: PICS, screenshot: true, element: first }),
  );
  expect(stale.code).toBe("element_unknown");
  expect(reads(t)).toBe(readsBefore);

  // The same picture named from the second read: its frame and image.
  const got = pixels(
    ok(
      await t.call("state", {
        window: PICS,
        screenshot: true,
        element: second,
      }),
    ).png,
  );
  expect(got.size).toEqual([12, 8]);
  expect(got.data.equals(Buffer.from(placeCrop(10, 10, 12, 8, 2)))).toBe(true);
});

test("each window keeps the image of its own last read, for the last four windows read", async () => {
  // Four windows read after PICS (PICS among the last four): its crop works.
  const kept = setup({ always: [charmap, calculator] });
  addPics(kept);
  const element = await kept.read(PICS, 1);
  for (const window of [CHARMAP, FORM, CALC]) await kept.read(window, 0);
  expect(
    pixels(
      ok(await kept.call("state", { window: PICS, screenshot: true, element }))
        .png,
    ).size,
  ).toEqual([12, 8]);

  // A fifth window read: PICS's image is gone. Its snapshot is still known,
  // so the answer is ok, with no image and a detail.
  const evicted = setup({ always: [charmap, calculator, photos] });
  addPics(evicted);
  const old = await evicted.read(PICS, 1);
  for (const window of [CHARMAP, FORM, CALC, PHOTOS])
    await evicted.read(window, 0);
  const gone = ok(
    await evicted.call("state", {
      window: PICS,
      screenshot: true,
      element: old,
    }),
  );
  expect(gone.png).toBeUndefined();
  expect(gone.detail).toBeDefined();
});

test("an element screenshot that cannot be cut sends no image, never the whole window", async () => {
  const t = setup({ always: [charmap] });
  const w = addPics(t);
  const snapshot = (await t.read(PICS, 0)).split(":")[0];
  const shot = (row: number) =>
    t
      .call("state", {
        window: PICS,
        screenshot: true,
        element: `${snapshot}:${row}`,
      })
      .then(ok);
  // The control: row 1 of the same read crops.
  expect((await shot(1)).png).toBeDefined();
  // No bounds, and bounds outside the screenshot.
  for (const row of [2, 3]) {
    const none = await shot(row);
    expect(none.png).toBeUndefined();
    expect(none.detail).toBeDefined();
  }

  // A delivered image the crop cannot read.
  w.png = PNG_BASE64;
  const unreadable = (await t.read(PICS, 1)).split(":")[0];
  const bad = ok(
    await t.call("state", {
      window: PICS,
      screenshot: true,
      element: `${unreadable}:1`,
    }),
  );
  expect(bad.png).toBeUndefined();
  expect(bad.detail).toBeDefined();

  // A read that took no screenshot (Screen Recording off).
  w.png = encodePng(placePng(40, 20, 7));
  const real = t.driver.call.bind(t.driver);
  t.driver.call = async (name, args) => {
    const result = await real(name, args);
    return name === "get_window_state"
      ? {
          ...result,
          images: [],
          structured: {
            ...result.structured,
            screenshot_error: { code: "px_capture_unavailable", reason: "off" },
          },
        }
      : result;
  };
  const blind = (await t.read(PICS, 1)).split(":")[0];
  const noImage = ok(
    await t.call("state", {
      window: PICS,
      screenshot: true,
      element: `${blind}:1`,
    }),
  );
  expect(noImage.png).toBeUndefined();
  expect(noImage.detail).toBeDefined();
});

test("an element screenshot needs the app's grant at the time of the crop", async () => {
  const t = setup({ always: [charmap] });
  addPics(t);
  const element = await t.read(PICS, 1);
  t.store.clear();
  const refused = failed(
    await t.call("state", { window: PICS, screenshot: true, element }),
  );
  expect(refused.code).toBe("app_denied");
  expect(t.prompts).toHaveLength(1);
});

test("a region screenshot is cut from a new read, in the screenshot's pixels, and cut to the image", async () => {
  const t = setup({ always: [charmap] });
  const w = addPics(t, 3);
  const readsBefore = reads(t);
  const region = ok(
    await t.call("state", {
      window: PICS,
      screenshot: true,
      x: 30,
      y: 15,
      width: 20,
      height: 10,
    }),
  );
  expect(reads(t)).toBe(readsBefore + 1);
  expect(region.tree).toContain("AXImage");
  expect(region.snapshot).toBeDefined();
  const got = pixels(region.png);
  expect(got.size).toEqual([10, 5]);
  expect(got.data.equals(Buffer.from(placeCrop(30, 15, 10, 5, 3)))).toBe(true);

  // Outside the screenshot: the read still comes back, with no image.
  const outside = ok(
    await t.call("state", {
      window: PICS,
      screenshot: true,
      x: 40,
      y: 0,
      width: 5,
      height: 5,
    }),
  );
  expect(outside.tree).toContain("AXImage");
  expect(outside.png).toBeUndefined();
  expect(outside.detail).toBeDefined();

  // An image the crop cannot read: no image, never the whole window.
  w.png = PNG_BASE64;
  const bad = ok(
    await t.call("state", {
      window: PICS,
      screenshot: true,
      x: 0,
      y: 0,
      width: 5,
      height: 5,
    }),
  );
  expect(bad.png).toBeUndefined();
  expect(bad.detail).toBeDefined();
});

test("element and region fields that do not fit a screenshot are refused before any read", async () => {
  const t = setup({ always: [charmap] });
  addPics(t);
  const element = await t.read(PICS, 1);
  const other = await t.read(CHARMAP, 0);
  const region = { x: 1, y: 1, width: 5, height: 5 };
  const readsBefore = reads(t);
  const shapes: Record<string, unknown>[] = [
    { element },
    { screenshot: false, element },
    { ...region },
    { screenshot: false, ...region },
    { screenshot: true, element, ...region },
    { screenshot: true, x: 1, y: 1, width: 5 },
    { screenshot: true, width: 5, height: 5 },
    { screenshot: true, ...region, width: 0 },
    { screenshot: true, ...region, height: -2 },
    { screenshot: true, ...region, x: -1 },
    { screenshot: true, ...region, width: "5" },
    { screenshot: true, ...region, height: 100_000 },
  ];
  for (const args of shapes) {
    const refused = failed(await t.call("state", { window: PICS, ...args }));
    expect([JSON.stringify(args), refused.code]).toEqual([
      JSON.stringify(args),
      expect.stringMatching(/^bad_(field|target)$/),
    ]);
  }
  // An element of another window, and of no snapshot.
  for (const e of [other, "s7fffffff:1"])
    expect(
      failed(
        await t.call("state", { window: PICS, screenshot: true, element: e }),
      ).code,
    ).toBe("element_unknown");
  expect(reads(t)).toBe(readsBefore);
});

// The tree shows each row's position in pixels of that read's screenshot,
// the space of click x,y, so an agent can click without a whole-window
// screenshot. The companion's value comes right after [N], before any app
// text, so a label cannot put a position of its own first.
test("a read's tree gives each row with a position its frame in screenshot pixels, right after [N]; other lines stay as they are", async () => {
  const t = setup({ always: [charmap] });
  const w = addPics(t);
  // A label that carries frame text, with and without a position.
  w.rows.push(
    '[4] AXButton "see frame=9,9,9,9"',
    '[5] AXStaticText "frame=8,8,8,8"',
  );
  w.elements!.push({
    element_index: 4,
    frame: { x: 1, y: 1, w: 2, h: 2 },
    screenshot_frame: { x: 2, y: 2, w: 4, h: 4 },
  });
  const expected = (snapshot: string) =>
    [
      `window_id=${PICS} pid=4400 elements=6 snapshot_id=${snapshot} ui_tree_revision=1`,
      "",
      '- Window "Messages"',
      // Rounded outward: 1.5,1.2,6,4.4 covers x 1..8, y 1..6.
      "  - [0] frame=1,1,7,5 AXImage",
      // screenshot_frame, not frame (5,3,6,4 in points).
      "  - [1] frame=10,6,12,8 AXImage",
      '  - [2] AXStaticText "no bounds"',
      // Outside the screenshot (scrolled away): given as the driver says.
      "  - [3] frame=60,0,10,10 AXImage",
      '  - [4] frame=2,2,4,4 AXButton "see frame=9,9,9,9"',
      '  - [5] AXStaticText "frame=8,8,8,8"',
    ].join("\n");

  const plain = ok(await t.call("state", { window: PICS }));
  expect(plain.tree).toBe(expected(plain.snapshot!));
  // The element ids of that tree still work.
  expect(
    ok(
      await t.call("state", {
        window: PICS,
        screenshot: true,
        element: `${plain.snapshot}:1`,
      }),
    ).png,
  ).toBeDefined();

  // A region read gives the same tree.
  const region = ok(
    await t.call("state", {
      window: PICS,
      screenshot: true,
      x: 0,
      y: 0,
      width: 5,
      height: 5,
    }),
  );
  expect(region.tree).toBe(expected(region.snapshot!));
});

test("a read that took no screenshot gives no frames: there are no screenshot pixels to click by", async () => {
  const t = setup({ always: [charmap] });
  addPics(t);
  const real = t.driver.call.bind(t.driver);
  let framed = 0;
  t.driver.call = async (name, args) => {
    const result = await real(name, args);
    if (name !== "get_window_state") return result;
    // The enabling state: the driver's answer still carries frames.
    framed = (
      result.structured?.elements as { screenshot_frame?: unknown }[]
    ).filter((e) => e.screenshot_frame).length;
    return { ...result, images: [] };
  };
  const plain = ok(await t.call("state", { window: PICS }));
  expect(framed).toBe(3);
  const rows = plain.tree!.split("\n").filter((l) => /^\s*- \[\d+\]/.test(l));
  expect(rows).toEqual(picsRows.map((r) => "  - " + r));
});

// The scroll check (internal-docs/computer-use.md): the companion reads the
// window before and after a scroll and tells the agent whether the view
// moved. A row is evidence only when its key (role, label, value) occurs
// once in the before read and has a non-empty label or value.
const LIST = 109;
type Row = Record<string, unknown>;
let rowIndex = 0;
// An element row (it has an element_index; the fake driver gives it a token
// of its read) or an observation row (display-only text), in screen points.
const elementRow = (
  role: string,
  label: string,
  x: number,
  y: number,
): Row => ({
  element_index: ++rowIndex,
  role,
  label,
  depth: 2,
  frame: { x, y, w: 300, h: 24 },
});
const textRow = (
  label: string,
  x: number,
  y: number,
  value?: string,
  w = 300,
): Row => ({
  role: "AXStaticText",
  label,
  ...(value !== undefined ? { value } : {}),
  depth: 4,
  frame: { x, y, w, h: 24 },
});
// Window chrome that never moves: a toolbar button and a sidebar of chats.
const chrome = (): Row[] => [
  elementRow("AXButton", "Back", 10, 8),
  elementRow("AXButton", "Compose", 60, 8),
];
const sidebar = (): Row[] =>
  // Left of the transcript (x 200 on).
  ["Chat A", "Chat B", "Chat C"].map((c, i) =>
    textRow(c, 0, 100 + 40 * i, undefined, 150),
  );
// Messages `from`..`to` of a chat transcript at x 200, 30 points apart,
// the first at y `top`.
const messages = (from: number, to: number, top = 100): Row[] =>
  Array.from({ length: to - from + 1 }, (_, i) =>
    textRow(`Message number ${from + i}`, 200, top + 30 * i),
  );
const view = (...parts: Row[][]): FakeRead => {
  const all = parts.flat();
  return {
    elements: all.filter((r) => typeof r.element_index === "number"),
    observations: all.filter((r) => typeof r.element_index !== "number"),
  };
};

function scrollSetup(reads: FakeRead[], platform?: NodeJS.Platform) {
  const t = setup({ always: [charmap], ...(platform ? { platform } : {}) });
  t.windows.set(LIST, {
    pid: 4400,
    title: "Messages",
    rows: ['[0] Button "Back" [actions=[invoke]]'],
    identity: charmap,
    reads,
  });
  // The companion's own reads for the check.
  const checkReads = () =>
    t.driver.calls.filter(
      (c) =>
        c.name === "get_window_state" &&
        c.args.session === "isomux-scroll-check",
    );
  return { ...t, checkReads };
}

test("scroll: the companion tells whether the view moved, from rows that occur once", async () => {
  const cases: {
    name: string;
    direction: string;
    before: FakeRead;
    after: FakeRead;
    want: { moved: boolean; overlap?: boolean };
  }[] = [
    {
      // Scrolling up moves content down: message 10 goes from y 100 to 160.
      name: "rows shifted in the scroll direction",
      direction: "up",
      before: view(chrome(), sidebar(), messages(10, 15)),
      after: view(chrome(), sidebar(), messages(8, 13)),
      want: { moved: true, overlap: true },
    },
    {
      name: "the same for down",
      direction: "down",
      before: view(chrome(), sidebar(), messages(10, 15)),
      after: view(chrome(), sidebar(), messages(12, 17)),
      want: { moved: true, overlap: true },
    },
    {
      // Every message in view replaced, chrome and sidebar where they were.
      // Unnamed groups that shifted are no evidence of overlap.
      name: "a page jump with static chrome",
      direction: "up",
      before: view(chrome(), sidebar(), messages(20, 25), [
        elementRow("AXGroup", "", 200, 100),
      ]),
      after: view(chrome(), sidebar(), messages(1, 6), [
        elementRow("AXGroup", "", 200, 160),
      ]),
      want: { moved: true, overlap: false },
    },
    {
      // At the top of the chat: nothing moves, a message is appended and a
      // relative time changes in place.
      name: "rows added or changed in place",
      direction: "up",
      before: view(chrome(), sidebar(), messages(1, 5), [
        textRow("Sent", 200, 260, "2 min ago"),
      ]),
      after: view(chrome(), sidebar(), messages(1, 6), [
        textRow("Sent", 200, 260, "3 min ago"),
      ]),
      want: { moved: false },
    },
    {
      // A new message pushes the transcript up while the agent scrolls up:
      // rows moved against the scroll are not the scroll.
      name: "rows moved against the scroll direction",
      direction: "up",
      before: view(chrome(), sidebar(), messages(1, 6)),
      after: view(chrome(), sidebar(), messages(2, 7)),
      want: { moved: false },
    },
    {
      // Sub-point jitter between two reads of a view that did not move, in
      // the direction content moves for a scroll down (y falls).
      name: "frames that differ by less than a point",
      direction: "down",
      before: view(chrome(), sidebar(), messages(1, 6)),
      after: view(
        chrome(),
        sidebar(),
        messages(1, 6).map((r) => ({
          ...r,
          frame: {
            ...(r.frame as object),
            y: (r.frame as { y: number }).y - 0.6,
          },
        })),
      ),
      want: { moved: false },
    },
    {
      // Three or more rows changed in place, between messages that stayed
      // where they were: not a jump.
      name: "several rows changed in place between rows that stayed",
      direction: "up",
      before: view(
        chrome(),
        sidebar(),
        [1, 2, 3, 4].flatMap((k) => [
          textRow(`Message number ${k}`, 200, 40 + 60 * k),
          textRow(`Read ${k}`, 200, 70 + 60 * k, "2 min ago"),
        ]),
      ),
      after: view(
        chrome(),
        sidebar(),
        [1, 2, 3, 4].flatMap((k) => [
          textRow(`Message number ${k}`, 200, 40 + 60 * k),
          textRow(`Read ${k}`, 200, 70 + 60 * k, "3 min ago"),
        ]),
      ),
      want: { moved: false },
    },
    {
      // Repeated sender names are not evidence: one moved in the scroll
      // direction, one stayed on its old y in the band of the replaced
      // messages. The view still jumped.
      name: "a page jump where repeated labels shift or stay",
      direction: "up",
      before: view(chrome(), sidebar(), messages(20, 25, 130), [
        textRow("Nil", 200, 100),
        textRow("Nil", 200, 220),
      ]),
      after: view(chrome(), sidebar(), messages(1, 6, 130), [
        textRow("Nil", 200, 160),
        textRow("Nil", 200, 220),
      ]),
      want: { moved: true, overlap: false },
    },
    {
      // A horizontal list: scrolling right moves content left.
      name: "rows shifted on x for right",
      direction: "right",
      before: view(
        chrome(),
        ["Col A", "Col B", "Col C", "Col D"].map((c, i) =>
          textRow(c, 100 + 100 * i, 300),
        ),
      ),
      after: view(
        chrome(),
        ["Col C", "Col D", "Col E", "Col F"].map((c, i) =>
          textRow(c, 100 + 100 * i, 300),
        ),
      ),
      want: { moved: true, overlap: true },
    },
  ];
  for (const c of cases) {
    const t = scrollSetup([c.before, c.after]);
    const result = ok(
      await t.call("scroll", { window: LIST, direction: c.direction }),
    );
    // The scroll itself went out once, between the reads.
    expect([c.name, t.driver.inputCalls().map((i) => i.name)]).toEqual([
      c.name,
      ["scroll"],
    ]);
    expect([c.name, result.moved, result.overlap]).toEqual([
      c.name,
      c.want.moved,
      c.want.overlap,
    ]);
    // When the companion knows, the detail is its own, not the driver's
    // "not verified".
    expect([c.name, result.detail]).not.toEqual([
      c.name,
      "Sent, effect not verified.",
    ]);
    expect(typeof result.detail).toBe("string");
  }
});

test("scroll: the companion reads until the view settles, at most three times, and decides on the last read", async () => {
  const before = view(chrome(), sidebar(), messages(20, 25));
  // Mid-motion the view kept rows in view; it ended on a jump.
  const midway = view(chrome(), sidebar(), messages(18, 23));
  const jumped = view(chrome(), sidebar(), messages(1, 6));
  const t = scrollSetup([before, midway, jumped, jumped]);
  const settled = ok(await t.call("scroll", { window: LIST, direction: "up" }));
  expect([settled.moved, settled.overlap]).toEqual([true, false]);
  expect(t.checkReads()).toHaveLength(4);
  // The motion starts late: the first read after the scroll sees the old
  // view.
  const late = scrollSetup([before, before, midway, midway]);
  const started = ok(
    await late.call("scroll", { window: LIST, direction: "up" }),
  );
  expect([started.moved, started.overlap]).toEqual([true, true]);
  // The view never settles: the third read after the scroll decides.
  const moving = scrollSetup([
    before,
    view(chrome(), sidebar(), messages(19, 24)),
    midway,
    jumped,
    view(chrome(), sidebar(), messages(30, 35)),
  ]);
  const capped = ok(
    await moving.call("scroll", { window: LIST, direction: "up" }),
  );
  expect(moving.checkReads()).toHaveLength(4);
  expect([capped.moved, capped.overlap]).toEqual([true, false]);
});

test("scroll: the check's reads use their own driver session and no screenshot, and leave the agent's element ids working", async () => {
  const before = view(chrome(), sidebar(), messages(10, 15));
  const t = scrollSetup([
    // The agent's own read first.
    before,
    before,
    view(chrome(), sidebar(), messages(8, 13)),
  ]);
  const element = await t.read(LIST, 0);
  const logged = t.log.length;
  const result = ok(
    await t.call("scroll", { window: LIST, element, direction: "up" }),
  );
  expect(result.moved).toBe(true);
  // The scroll call itself carries the agent's element.
  expect(t.driver.inputCalls()[0].args.element_token).toBe(element);
  const reads = t.checkReads();
  expect(reads.length).toBeGreaterThanOrEqual(3);
  for (const r of reads)
    expect(r.args).toMatchObject({
      pid: 4400,
      window_id: LIST,
      tree_format: "elements",
      include_screenshot: false,
      session: "isomux-scroll-check",
    });
  // The agent reads only once; every other read is the check's.
  expect(
    t.driver.calls.filter((c) => c.name === "get_window_state"),
  ).toHaveLength(reads.length + 1);
  // One log line for the member: the scroll.
  expect(t.log.length - logged).toBe(1);
  // The element id from before the scroll still clicks.
  ok(await t.call("click", { window: LIST, element }));
  expect(t.driver.inputCalls()[1]).toMatchObject({
    name: "click",
    args: { element_token: element },
  });
});

test("scroll: the check fits in the office's wait after the scroll's own driver wait, so a delivered scroll is never reported as timed out", async () => {
  const before = view(chrome(), sidebar(), messages(20, 25));
  const t = scrollSetup([
    before,
    view(chrome(), sidebar(), messages(19, 24)),
    view(chrome(), sidebar(), messages(18, 23)),
    view(chrome(), sidebar(), messages(1, 6)),
  ]);
  ok(await t.call("scroll", { window: LIST, direction: "up" }));
  // The most reads a check makes: one before, three after.
  const reads = t.checkReads();
  expect(reads).toHaveLength(4);
  // The scroll itself may take the driver's whole default wait (McpClient,
  // 60 s); each check read has its own, shorter limit.
  const SCROLL_CALL_MS = 60_000;
  expect(t.driver.inputCalls()[0].timeoutMs).toBeUndefined();
  const limits = reads.map((r) => r.timeoutMs);
  for (const limit of limits) expect(typeof limit).toBe("number");
  const worst =
    reads.length * Math.max(...(limits as number[])) +
    SCROLL_SETTLE.firstMs +
    (reads.length - 2) * SCROLL_SETTLE.nextMs;
  expect(SCROLL_CALL_MS + worst).toBeLessThan(COMPUTER_CALL_MS);
});

test("scroll: a read that fails, is degraded or has no rows still scrolls and says nothing about movement", async () => {
  const good = view(chrome(), sidebar(), messages(10, 15));
  const moved = view(chrome(), sidebar(), messages(8, 13));
  const cases: { name: string; reads: FakeRead[] }[] = [
    { name: "before read fails", reads: [{ error: true }, moved] },
    { name: "after read fails", reads: [good, { error: true }] },
    {
      name: "before read degraded",
      reads: [
        { ...good, degraded: "screen_locked: the screen is locked" },
        moved,
      ],
    },
    {
      name: "after read degraded",
      reads: [
        good,
        { ...moved, degraded: "screen_locked: the screen is locked" },
      ],
    },
    { name: "no rows", reads: [{}, {}] },
  ];
  for (const c of cases) {
    const t = scrollSetup(c.reads);
    const result = ok(
      await t.call("scroll", { window: LIST, direction: "up" }),
    );
    expect([c.name, t.driver.inputCalls().map((i) => i.name)]).toEqual([
      c.name,
      ["scroll"],
    ]);
    // The precondition: the check did read.
    expect([c.name, t.checkReads().length > 0]).toEqual([c.name, true]);
    expect([c.name, result.moved, result.overlap]).toEqual([
      c.name,
      undefined,
      undefined,
    ]);
    // The driver's own words, as before the check existed.
    expect([c.name, result.detail]).toEqual([
      c.name,
      "Sent, effect not verified.",
    ]);
  }
});

// With an element, the Mac driver first scrolls that element into view. When
// nothing is left to scroll after that, it answers refused (task c213f1e5).
test.each<[string, NodeJS.Platform, string, boolean, string]>([
  ["a Mac view that moved", "darwin", "background_unavailable", true, "ok"],
  [
    "a Mac view that did not move",
    "darwin",
    "background_unavailable",
    false,
    "driver_refused",
  ],
  // Refused before the driver did anything: a move is a change of the page.
  [
    "a covered Mac window",
    "darwin",
    "background_occluded",
    true,
    "window_covered",
  ],
  ["a Windows view", "win32", "background_unavailable", true, "driver_refused"],
])("scroll: a refusal for %s", async (_label, platform, code, moves, want) => {
  const before = view(chrome(), sidebar(), messages(10, 15));
  const after = view(chrome(), sidebar(), messages(8, 13));
  const t = scrollSetup([before, moves ? after : before], platform);
  refuses(t.driver, "scroll", code);
  const result = await t.call("scroll", { window: LIST, direction: "up" });
  if (want === "ok") {
    expect(ok(result)).toMatchObject({ moved: true, overlap: true });
    // Not the refusal's words: the agent would scroll again.
    expect(ok(result).detail).not.toContain(code);
  } else {
    const refusal = failed(result);
    expect(refusal.code).toBe(want);
    expect(refusal.error.includes(code)).toBe(want === "driver_refused");
  }
  expect(t.driver.inputCalls().map((c) => c.name)).toEqual(["scroll"]);
});
