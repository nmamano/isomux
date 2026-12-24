// The select and raise actions through the companion's one entry point
// (task 0ecdd8dc), and a click on a web dropdown that the driver refuses.
// select: the element must be a dropdown of the window's last read; the
// driver's set_value chooses the option; a read in the check session then
// finds the same dropdown (same role, same place) and reports what it shows.
// raise: the Mac driver's bring_to_front, or on Windows the companion's own
// raiseWindow (the driver's Windows tool may send a key).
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
import {
  fakeDriver,
  type FakeRead,
  type FakeWindow,
} from "./test-fixtures/driver";
import { desktop, mac } from "./test-fixtures/apps";

const dir = mkdtempSync(join(tmpdir(), "companion-select-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const PAGE = 401;
const PID = 6100;
const chromeMac = mac("/Applications/Google Chrome.app", "Google Chrome");
const chromeWin = desktop(
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "Google Chrome",
);
const safari = mac("/Applications/Safari.app", "Safari");
// Safari on macOS 13 and later lives in a cryptex, not in /Applications.
const safariCryptex = mac(
  "/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app",
  "Safari",
);

// The dropdown role each platform's driver gives a web <select>.
const DROPDOWN = { darwin: "AXPopUpButton", win32: "ComboBox" } as const;
const FIELD = { darwin: "AXTextField", win32: "Edit" } as const;
type Platform = keyof typeof DROPDOWN;

const METHOD_AT = { x: 100, y: 200, w: 150, h: 20 };
const rows = [
  '[0] PopUpButton "Verification Method" [actions=[press]]',
  '[1] TextField "Name" [actions=[set_value]]',
  '[2] PopUpButton "Country" [actions=[press]]',
];

// One read of the page: the Verification Method dropdown shows `method`
// (absent: the row has no value field), at `at` in screen points.
function page(
  platform: Platform,
  method: string | undefined,
  at: { x: number; y: number; w: number; h: number } = METHOD_AT,
  extra: Record<string, unknown>[] = [],
): FakeRead {
  return {
    elements: [
      {
        element_index: 0,
        role: DROPDOWN[platform],
        label: "Verification Method",
        ...(method !== undefined ? { value: method } : {}),
        frame: at,
        screenshot_frame: {
          x: at.x * 2,
          y: at.y * 2,
          w: at.w * 2,
          h: at.h * 2,
        },
      },
      {
        element_index: 1,
        role: FIELD[platform],
        label: "Name",
        value: "",
        frame: { x: 100, y: 230, w: 150, h: 20 },
        screenshot_frame: { x: 200, y: 460, w: 300, h: 40 },
      },
      {
        element_index: 2,
        role: DROPDOWN[platform],
        label: "Country",
        value: "France",
        frame: { x: 100, y: 260, w: 150, h: 20 },
        screenshot_frame: { x: 200, y: 520, w: 300, h: 40 },
      },
      ...extra,
    ],
  };
}

let seq = 0;
function setup(
  options: {
    platform?: Platform;
    identity?: AppIdentity;
    // What successive reads of the page see: the agent's read first, then
    // the check reads (the last one repeats).
    reads?: FakeRead[];
    allowed?: boolean;
    own?: boolean;
    raiseWindow?: CoreDeps["raiseWindow"];
  } = {},
) {
  const platform = options.platform ?? "darwin";
  const identity =
    options.identity ?? (platform === "darwin" ? chromeMac : chromeWin);
  const windows = new Map<number, FakeWindow & { identity: AppIdentity }>();
  windows.set(PAGE, {
    pid: PID,
    title: "Verify",
    rows,
    reads: options.reads ?? [page(platform, "Email")],
    identity,
  });
  const fake = fakeDriver(windows);
  // The driver's own answers to the tools under test, as the real driver
  // gives them.
  const answers: Record<string, ToolResult> = {};
  const driver: CoreDeps["driver"] = {
    async call(name, args, timeoutMs) {
      const result = await fake.call(name, args, timeoutMs);
      return answers[name] ?? result;
    },
  };
  const store = new GrantStore(join(dir, `grants-${++seq}.json`));
  if (options.allowed !== false) store.allowAlways(appKey(identity));
  const log: string[] = [];
  const prompts: string[] = [];
  const core = createCore({
    platform,
    driver,
    resolveWindow: (id) => {
      const w = windows.get(id);
      return Promise.resolve(w ? { pid: w.pid, identity: w.identity } : null);
    },
    prompt: (_agent, app) => {
      prompts.push(app.name);
      return Promise.resolve("deny");
    },
    grants: store,
    log: (line) => log.push(line),
    ownProcess: () => options.own === true,
    ...(options.raiseWindow ? { raiseWindow: options.raiseWindow } : {}),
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
      args,
    } satisfies ComputerCall);
  // Reads the page as the agent does and returns the element id of row n.
  const read = async (row: number) => {
    const result = await call("state", { window: PAGE });
    if (!result.ok) throw new Error("state failed: " + result.error);
    expect(result.snapshot).toBeDefined();
    return `${result.snapshot}:${row}`;
  };
  const named = (tool: string) => fake.calls.filter((c) => c.name === tool);
  const checkReads = () =>
    named("get_window_state").filter((c) => c.args.session === CHECK_SESSION);
  return { call, read, fake, answers, named, checkReads, log, prompts };
}

const ok = (result: ComputerResult) => {
  if (!result.ok) throw new Error(`${result.code}: ${result.error}`);
  return result;
};
const failed = (result: ComputerResult) => {
  expect(result.ok).toBe(false);
  return result as Extract<ComputerResult, { ok: false }>;
};
const refused = (text: string, code?: string): ToolResult => ({
  isError: true,
  text,
  ...(code ? { structured: { code } } : {}),
  images: [],
});

test("select on the Mac: set_value gets the companion's pid and window, the element and the option, and no delivery mode", async () => {
  const t = setup({ reads: [page("darwin", "Email"), page("darwin", "SMS")] });
  const element = await t.read(0);
  ok(await t.call("select", { window: PAGE, element, option: "SMS" }));
  const calls = t.named("set_value");
  expect(calls).toHaveLength(1);
  // The Mac driver's set_value takes no delivery_mode and refuses fields it
  // does not know.
  expect(calls[0].args).toEqual({
    pid: PID,
    window_id: PAGE,
    element_token: element,
    value: "SMS",
  });
  // No other input reaches the driver: no click, no key.
  expect(t.fake.inputCalls().map((c) => c.name)).toEqual(["set_value"]);
  expect(
    t.log.some((l) => l.includes("Helper") && l.includes("Google Chrome")),
  ).toBe(true);
});

test("select on Windows: set_value is in the background, with the companion's pid and window", async () => {
  const t = setup({
    platform: "win32",
    reads: [page("win32", "Email"), page("win32", "SMS")],
  });
  const element = await t.read(0);
  ok(await t.call("select", { window: PAGE, element, option: "SMS" }));
  expect(t.named("set_value").map((c) => c.args)).toEqual([
    {
      pid: PID,
      window_id: PAGE,
      element_token: element,
      value: "SMS",
      delivery_mode: "background",
    },
  ]);
  expect(t.fake.inputCalls().map((c) => c.name)).toEqual(["set_value"]);
});

// The read-back: after the driver's answer, reads in the check session find
// the same dropdown by role and place and compare what it shows with the
// option, the way the driver matches (case and outer spaces ignored).
test.each([
  ["the option as asked", "SMS", "SMS", METHOD_AT],
  ["another case and outer spaces", "  sms ", "SMS", METHOD_AT],
  [
    "the dropdown 1.5 points from where it was",
    "SMS",
    "SMS",
    { ...METHOD_AT, x: 101.5, y: 198.5 },
  ],
] as const)(
  "select reads the dropdown back in the check session and reports what it shows: %s",
  async (_label, option, shows, at) => {
    for (const platform of ["darwin", "win32"] as const) {
      const t = setup({
        platform,
        reads: [page(platform, "Email"), page(platform, shows, at)],
      });
      const element = await t.read(0);
      const result = ok(
        await t.call("select", { window: PAGE, element, option }),
      );
      expect(result.detail).toContain(shows);
      expect(t.checkReads().length).toBeGreaterThan(0);
      // The check reads leave the agent's element id working.
      ok(await t.call("click", { window: PAGE, element }));
    }
  },
);

test("select: the driver said yes but the dropdown shows another option: option_not_selected, naming what it shows", async () => {
  const errors: string[] = [];
  for (const platform of ["darwin", "win32"] as const) {
    // A static text at the dropdown's place that reads the option does not
    // count: only a row with the dropdown's role is the dropdown.
    const text = {
      element_index: 9,
      role: platform === "darwin" ? "AXStaticText" : "Text",
      label: "SMS",
      value: "SMS",
      frame: METHOD_AT,
    };
    const t = setup({
      platform,
      reads: [
        page(platform, "Email"),
        page(platform, "Email", METHOD_AT, [text]),
      ],
    });
    const element = await t.read(0);
    const result = failed(
      await t.call("select", { window: PAGE, element, option: "SMS" }),
    );
    expect(result.code).toBe("option_not_selected");
    expect(result.error).toContain("Email");
    errors.push(result.error);
  }
  // The way out differs: a click on a web dropdown is what the Mac driver
  // refuses.
  expect(errors[0]).not.toBe(errors[1]);
});

// Nothing to compare: the call did what the driver said, and the agent hears
// that it was not checked, never a wrong option and never a confirmation.
test("select: when the dropdown cannot be read back, the result is ok and says it was not checked", async () => {
  const confirmed = await (async () => {
    const t = setup({
      reads: [page("darwin", "Email"), page("darwin", "SMS")],
    });
    const element = await t.read(0);
    return ok(await t.call("select", { window: PAGE, element, option: "SMS" }))
      .detail;
  })();
  const twin = {
    element_index: 8,
    role: "AXPopUpButton",
    label: "Verification Method",
    value: "SMS",
    frame: { ...METHOD_AT, x: 101 },
  };
  const cases: [string, FakeRead][] = [
    ["the row has no value", page("darwin", undefined)],
    [
      "no dropdown at that place",
      page("darwin", "SMS", { ...METHOD_AT, y: 205 }),
    ],
    ["two dropdowns at that place", page("darwin", "Email", METHOD_AT, [twin])],
    ["the read fails", { error: true }],
    [
      "the read is degraded",
      { ...page("darwin", "Email"), degraded: "locked" },
    ],
  ];
  const details: (string | undefined)[] = [];
  for (const [label, after] of cases) {
    const t = setup({ reads: [page("darwin", "Email"), after] });
    const element = await t.read(0);
    const result = await t.call("select", {
      window: PAGE,
      element,
      option: "SMS",
    });
    if (!result.ok) throw new Error(`${label}: ${result.code}`);
    expect(t.named("set_value")).toHaveLength(1);
    expect(t.checkReads().length).toBeGreaterThan(0);
    details.push(result.detail);
  }
  // One answer for every case, and not the confirmation.
  expect(details[0]).toBeDefined();
  expect(new Set(details).size).toBe(1);
  expect(details[0]).not.toBe(confirmed);
});

test("select: a driver refusal is the answer, with no read-back", async () => {
  const t = setup();
  t.answers.set_value = refused(
    'No option matching \'Fax\'. Available: ["Email", "SMS"]',
  );
  const element = await t.read(0);
  const result = failed(
    await t.call("select", { window: PAGE, element, option: "Fax" }),
  );
  expect(result.code).toBe("driver_refused");
  expect(result.error).toContain("Available");
  expect(t.checkReads()).toHaveLength(0);
});

test("select: the element must be a dropdown of the window's last read", async () => {
  for (const platform of ["darwin", "win32"] as const) {
    const t = setup({ platform, reads: [page(platform, "Email")] });
    const field = await t.read(1);
    expect(
      failed(
        await t.call("select", { window: PAGE, element: field, option: "x" }),
      ).code,
    ).toBe("not_a_dropdown");
    // A dropdown of an earlier read: its place may be another control now.
    const old = await t.read(0);
    await t.read(0);
    expect(
      failed(
        await t.call("select", { window: PAGE, element: old, option: "x" }),
      ).code,
    ).toBe("element_unknown");
    expect(t.named("set_value")).toHaveLength(0);
    // The same call with a dropdown of the last read goes through.
    const element = await t.read(2);
    ok(await t.call("select", { window: PAGE, element, option: "France" }));
    expect(t.named("set_value")).toHaveLength(1);
  }
});

test("select: the option is 1 to 1000 characters with no control character", async () => {
  const long = "a".repeat(1000);
  const t = setup({ reads: [page("darwin", "Email"), page("darwin", long)] });
  const element = await t.read(0);
  for (const option of [
    undefined,
    "",
    7,
    "a".repeat(1001),
    "SMS\n",
    "S\tMS",
    "SMS\r",
    "SM\u001bS",
    "SMS\u007f",
    "SMS\u0085",
  ]) {
    const result = failed(
      await t.call("select", {
        window: PAGE,
        element,
        ...(option !== undefined ? { option } : {}),
      }),
    );
    expect(result.code).toBe("bad_field");
  }
  expect(t.named("set_value")).toHaveLength(0);
  ok(await t.call("select", { window: PAGE, element, option: long }));
  expect(t.named("set_value")).toHaveLength(1);
});

// Cua Driver sets a Safari <select> with JavaScript in the front document:
// the first <select> there with a matching option, which may not be the
// element named, nor in the window named.
test("select in Safari is refused before the driver, wherever Safari is installed", async () => {
  for (const identity of [safari, safariCryptex]) {
    const t = setup({ identity });
    const element = await t.read(0);
    const result = failed(
      await t.call("select", { window: PAGE, element, option: "SMS" }),
    );
    expect(result.code).toBe("select_unsupported");
    expect(t.fake.inputCalls()).toHaveLength(0);
    // Other actions in Safari work as before.
    ok(await t.call("click", { window: PAGE, element }));
  }
});

test("a click the driver refuses because it would open a web dropdown's menu points to select", async () => {
  const t = setup();
  const element = await t.read(0);
  t.answers.click = refused(
    'Not opened: [0] AXPopUpButton "Verification Method" is a web dropdown. Use set_value or delivery_mode:"foreground".',
    "select_menu_would_raise_window",
  );
  const result = failed(await t.call("click", { window: PAGE, element }));
  expect(result.code).toBe("use_select");
  // Not the driver's advice: agents have neither set_value nor a foreground
  // option.
  expect(result.error).not.toContain("set_value");
  expect(result.error).not.toContain("foreground");
  // Any other refusal stays the driver's.
  t.answers.click = refused("The element is disabled.", "element_disabled");
  const other = failed(await t.call("click", { window: PAGE, element }));
  expect(other.code).toBe("driver_refused");
  expect(other.error).toBe("The element is disabled.");
});

// A write by element has no point: the driver refuses it when the whole
// Chrome window is covered or minimized (since 0.83). For type, see
// core-keys.test.ts.
test("select in a covered window points to raise", async () => {
  const t = setup({ platform: "win32" });
  t.answers.set_value = refused(
    "Background set_value refused: target Chromium window class 'Chrome_WidgetWin_1' is occluded (covered, minimized, hidden, or off-monitor), so Chromium would silently drop the UIA write. No input was sent. Uncover the target window, then retry.",
    "background_occluded",
  );
  const element = await t.read(0);
  const result = failed(
    await t.call("select", { window: PAGE, element, option: "SMS" }),
  );
  expect(result.code).toBe("window_covered");
  expect(result.error).toContain("raise");
});

// The Windows driver refuses a background input at a point another window
// covers (the grant prompt, or any window over the field) rather than click
// the window on top, and its text says to retry with foreground delivery,
// which agents cannot ask for. raise brings the window up with no focus move.
test("an input at a point another window covers points to raise, for click and type alike", async () => {
  const t = setup({ platform: "win32" });
  const covered = refused(
    "Background delivery is not available for target window class 'Chrome_WidgetWin_1' on this event kind (mouse): background coordinate injection cannot reach this target at (210,470) — it is occluded by another window. Retry this action with delivery_mode:\"foreground\"; Cua Driver will activate the target for the action and restore the previous foreground afterward.",
    "background_occluded",
  );
  t.answers.click = covered;
  t.answers.type_text = covered;
  for (const [action, args] of [
    ["click", { window: PAGE, x: 210, y: 470 }],
    ["type", { window: PAGE, x: 210, y: 470, text: "hello" }],
  ] as const) {
    const result = failed(await t.call(action, args));
    expect(result.code).toBe("window_covered");
    // The action that helps, never the driver's advice.
    expect(result.error).toContain("raise");
    expect(result.error).not.toContain("foreground");
    expect(result.error).not.toContain("delivery_mode");
  }
  // Another background refusal stays the driver's.
  const other = refused(
    "Background delivery is not available for target window class 'HwndWrapper' on this event kind (text).",
    "background_unavailable",
  );
  t.answers.type_text = other;
  const kept = failed(
    await t.call("type", { window: PAGE, x: 210, y: 470, text: "hello" }),
  );
  expect(kept.code).toBe("driver_refused");
  expect(kept.error).toBe(other.text);
});

test("raise on the Mac: bring_to_front with the companion's pid and window, and nothing else", async () => {
  const raised: number[] = [];
  const t = setup({
    raiseWindow: (w) => {
      raised.push(w);
      return Promise.resolve(true);
    },
  });
  ok(await t.call("raise", { window: PAGE }));
  expect(t.named("bring_to_front").map((c) => c.args)).toEqual([
    { pid: PID, window_id: PAGE },
  ]);
  expect(t.fake.inputCalls()).toHaveLength(0);
  expect(raised).toHaveLength(0);
  expect(
    t.log.some((l) => l.includes("Helper") && l.includes("Google Chrome")),
  ).toBe(true);
  // A window the driver could not verify in front is a refusal.
  t.answers.bring_to_front = refused(
    "bring_to_front: exact window was not verified as the frontmost process's focused window.",
    "bring_to_front_exact_window_unverified",
  );
  expect(failed(await t.call("raise", { window: PAGE })).code).toBe(
    "driver_refused",
  );
});

test("raise on Windows: the companion's own raiseWindow, never the driver", async () => {
  let answer = true;
  const raised: number[] = [];
  const t = setup({
    platform: "win32",
    raiseWindow: (w) => {
      raised.push(w);
      return Promise.resolve(answer);
    },
  });
  ok(await t.call("raise", { window: PAGE }));
  expect(raised).toEqual([PAGE]);
  answer = false;
  expect(failed(await t.call("raise", { window: PAGE })).code).toBe(
    "raise_failed",
  );
  expect(raised).toEqual([PAGE, PAGE]);
  // The driver's Windows bring_to_front may send a key: it is never called.
  expect(t.named("bring_to_front")).toHaveLength(0);
  expect(t.fake.inputCalls()).toHaveLength(0);
});

test("raise and select need the app's grant, and never reach the companion's own windows", async () => {
  for (const options of [{ allowed: false }, { own: true }]) {
    for (const platform of ["darwin", "win32"] as const) {
      const raised: number[] = [];
      const t = setup({
        platform,
        ...options,
        raiseWindow: (w) => {
          raised.push(w);
          return Promise.resolve(true);
        },
      });
      const code = options.own ? "app_never_allowed" : "app_denied";
      expect(failed(await t.call("raise", { window: PAGE })).code).toBe(code);
      expect(
        failed(
          await t.call("select", {
            window: PAGE,
            element: "s00000001:0",
            option: "SMS",
          }),
        ).code,
      ).toBe(code);
      expect(raised).toHaveLength(0);
      expect(t.named("bring_to_front")).toHaveLength(0);
      expect(t.named("set_value")).toHaveLength(0);
    }
  }
});

test("select and raise refuse the driver's own fields: no foreground delivery, no raw value or pid", async () => {
  const t = setup();
  const element = await t.read(0);
  for (const [action, args] of [
    ["raise", { window: PAGE, delivery_mode: "foreground" }],
    ["raise", { window: PAGE, pid: 1 }],
    [
      "select",
      { window: PAGE, element, option: "SMS", delivery_mode: "foreground" },
    ],
    ["select", { window: PAGE, element, value: "SMS" }],
  ] as const)
    expect(failed(await t.call(action, args)).code).toBe("unknown_field");
  expect(t.named("set_value")).toHaveLength(0);
  expect(t.named("bring_to_front")).toHaveLength(0);
});
