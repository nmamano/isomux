// Popup windows of an allowed app on a Mac (task 456fed84), through the
// companion's one entry point. `apps` lists an allowed app's on-screen
// windows above the normal layer (Chrome's saved-login list, a context menu)
// as windows of that app, read per pid with a short limit; an app the member
// did not allow shows none. The driver's refusal of a background click at a
// point that a popup of the same app covers becomes popup_covers, naming the
// popup's window so the agent can read and click it; any other cover stays
// driver_refused.
import { test, expect, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createCore, type CoreDeps } from "./core";
import { GrantStore, appKey, type AppIdentity } from "./grants";
import type { ToolResult } from "./mcp";
import type {
  ComputerAction,
  ComputerCall,
  ComputerResult,
} from "../shared/computer-protocol";
import { mac } from "./test-fixtures/apps";

const dir = mkdtempSync(join(tmpdir(), "companion-popup-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const CHROME = 6100;
const SAFARI = 6200;
const NOTES = 7000;
const chrome = mac("/Applications/Google Chrome.app", "Google Chrome");
const safari = mac("/Applications/Safari.app", "Safari");
const notes = mac("/System/Applications/Notes.app", "Notes");
const APP_OF: Record<number, AppIdentity> = {
  [CHROME]: chrome,
  [SAFARI]: safari,
  [NOTES]: notes,
};

type Rec = {
  window_id: number;
  pid: number;
  app_name?: string;
  title?: string;
  layer?: number;
  is_on_screen?: boolean;
};
const win = (
  window_id: number,
  pid: number,
  layer: number,
  title = "",
  is_on_screen = true,
): Rec => ({ window_id, pid, app_name: "App", title, layer, is_on_screen });

const ok = (
  text: string,
  structured?: Record<string, unknown>,
): ToolResult => ({
  isError: false,
  text,
  structured,
  images: [],
});

let seq = 0;
function setup(options: {
  // The layer-0 list (list_windows with no pid).
  layer0: Rec[];
  // list_windows {pid}: the pid's windows on every layer, or a failure.
  perPid?: Record<number, Rec[] | "fail" | "error">;
  allowed?: AppIdentity[];
  // The driver's answer to an input tool.
  answer?: ToolResult;
}) {
  const calls: {
    name: string;
    args: Record<string, unknown>;
    timeoutMs?: number;
  }[] = [];
  const driver: CoreDeps["driver"] = {
    call(name, args, timeoutMs) {
      calls.push({ name, args: structuredClone(args), timeoutMs });
      if (name === "list_windows") {
        if (args.pid === undefined)
          return Promise.resolve(ok("windows", { windows: options.layer0 }));
        const answer = options.perPid?.[args.pid as number] ?? [];
        if (answer === "fail") return Promise.reject(new Error("timed out"));
        if (answer === "error")
          return Promise.resolve({
            isError: true,
            text: "no such pid",
            images: [],
          });
        return Promise.resolve(ok("windows", { windows: answer }));
      }
      if (name === "list_apps")
        return Promise.resolve(ok("apps", { apps: [] }));
      if (name === "get_window_state")
        return Promise.resolve({ isError: true, text: "no read", images: [] });
      return Promise.resolve(options.answer ?? ok("Sent."));
    },
  };
  const store = new GrantStore(join(dir, `grants-${++seq}.json`));
  for (const app of options.allowed ?? [chrome]) store.allowAlways(appKey(app));
  // Every window this test knows, layer 0 or not, resolves to its pid's app.
  const all = [
    ...options.layer0,
    ...Object.values(options.perPid ?? {}).flatMap((a) =>
      Array.isArray(a) ? a : [],
    ),
  ];
  const core = createCore({
    platform: "darwin",
    driver,
    resolveWindow: (id) => {
      const r = all.find((w) => w.window_id === id);
      return Promise.resolve(
        r && APP_OF[r.pid] ? { pid: r.pid, identity: APP_OF[r.pid] } : null,
      );
    },
    prompt: () => Promise.resolve("deny"),
    grants: store,
    log: () => {},
    ownProcess: () => false,
    scrollSettle: { firstMs: 0, nextMs: 0 },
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
  const perPidCalls = () =>
    calls.filter((c) => c.name === "list_windows" && c.args.pid !== undefined);
  return { call, calls, perPidCalls };
}

const appsOf = async (t: ReturnType<typeof setup>) => {
  const result: ComputerResult = await t.call("apps");
  if (!result.ok) throw new Error(`${result.code}: ${result.error}`);
  const byName = new Map<string, number[] | undefined>();
  for (const app of result.apps ?? [])
    byName.set(
      app.name,
      app.windows?.map((w) => w.window).sort((a, b) => a - b),
    );
  return byName;
};

test("apps lists an allowed app's on-screen popup under it, and no popup of an app that is not allowed", async () => {
  const t = setup({
    layer0: [
      win(401, CHROME, 0, "Sign in"),
      win(405, CHROME, 0, "Docs"),
      win(501, NOTES, 0, "Notes"),
    ],
    perPid: {
      [CHROME]: [
        win(401, CHROME, 0, "Sign in"),
        win(405, CHROME, 0, "Docs"),
        // Chrome's saved-login list.
        win(402, CHROME, 101),
        // Not on screen, no layer, another pid's record: not Chrome's popups.
        win(403, CHROME, 3, "", false),
        { window_id: 404, pid: CHROME, title: "", is_on_screen: true },
        win(406, NOTES, 101),
      ],
      [NOTES]: [win(501, NOTES, 0, "Notes"), win(502, NOTES, 101)],
    },
  });
  const apps = await appsOf(t);
  // Each window once: the layer-0 ones from the first list, the popup added
  // (in id order here; the order is not the point).
  expect(apps.get("Google Chrome")).toEqual([401, 402, 405]);
  expect(apps.get("Notes")).toBeUndefined();
  // One per-pid read of the allowed app (two windows, one pid), on screen
  // only, with a short limit; none of the app that is not allowed.
  const reads = t.perPidCalls();
  expect(reads.map((c) => c.args.pid)).toEqual([CHROME]);
  expect(reads[0].args.on_screen_only).toBe(true);
  expect(typeof reads[0].timeoutMs).toBe("number");
  expect(reads[0].timeoutMs!).toBeLessThanOrEqual(5000);
});

test.each([["fail"], ["error"]] as const)(
  "apps keeps the other apps' popups when one per-pid read is a %s",
  async (failure) => {
    const t = setup({
      layer0: [win(401, CHROME, 0, "Sign in"), win(601, SAFARI, 0, "Start")],
      perPid: {
        [CHROME]: failure,
        [SAFARI]: [win(601, SAFARI, 0, "Start"), win(602, SAFARI, 101)],
      },
      allowed: [chrome, safari],
    });
    const apps = await appsOf(t);
    expect(apps.get("Google Chrome")).toEqual([401]);
    expect(apps.get("Safari")).toEqual([601, 602]);
  },
);

// The Mac driver's refusal of a background press under a popup of the same
// app (tools/mod.rs own_popup_refusal, 0.68.0).
const occluded = (covering: Record<string, unknown>): ToolResult => ({
  isError: true,
  text: "Background pointer press refused at screen (10.0, 20.0): window 402 of pid 6100 is drawn over window 401 there. A popup or menu of this app (window 402) covers that point, so a background click would land on window 401 under it.",
  structured: {
    code: "target_occluded",
    effect: "refused",
    pid: CHROME,
    target_window: 401,
    covering_layer: 101,
    ...covering,
  },
  images: [],
});

const INPUTS: [string, ComputerAction, Record<string, unknown>][] = [
  ["click", "click", { x: 20, y: 40 }],
  ["right click", "click", { x: 20, y: 40, button: "right" }],
  ["double click", "click", { x: 20, y: 40, double: true }],
  ["drag", "drag", { x: 20, y: 40, toX: 60, toY: 40 }],
];

test.each(INPUTS)(
  "a %s under a popup of the same app answers popup_covers, naming the popup's window",
  async (_label, action, args) => {
    const t = setup({
      layer0: [win(401, CHROME, 0, "Sign in")],
      answer: occluded({ covering_window: 402, covering_pid: CHROME }),
    });
    const result = await t.call(action, { window: 401, ...args });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("popup_covers");
    expect(result.error).toContain("402");
  },
);

test.each<[string, Record<string, unknown>]>([
  ["another app's window", { covering_window: 402, covering_pid: NOTES }],
  ["a cover with no pid", { covering_window: 402 }],
  ["a cover with no window", { covering_pid: CHROME }],
])("a click under %s stays driver_refused", async (_label, covering) => {
  const t = setup({
    layer0: [win(401, CHROME, 0, "Sign in")],
    answer: occluded(covering),
  });
  const result = await t.call("click", { window: 401, x: 20, y: 40 });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.code).toBe("driver_refused");
});
