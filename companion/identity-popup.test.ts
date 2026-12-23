// The Mac resolver and a popup window of an app (task 456fed84): Chrome's
// saved-login list, a context menu or a dropdown is its own window above the
// normal window layer. list_windows without a pid lists only layer-0
// windows, so the resolver finds a popup through list_windows {pid} of the
// apps that have windows. The pid of the record that lists the popup decides
// its app; an off-screen window or a record that is not the asked pid's is
// not a popup of that app. The scan has a fixed time budget, whatever the
// number of apps, and a remembered pid is a hint only, never an answer.
import { test, expect } from "bun:test";
import { createResolver } from "./identity";

type Rec = {
  window_id: number;
  pid: number;
  app_name?: string;
  title?: string;
  layer?: number;
  is_on_screen?: boolean;
};
type PidAnswer = Rec[] | "hang" | "fail";

const FINDER = 500;
const CHROME = 6100;
const CHROME_MAIN = 401;
const FINDER_MAIN = 77;
const POPUP = 9001;

const PATHS: Record<number, string> = {
  [FINDER]: "/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder",
  [CHROME]: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
};

const finderMain: Rec = {
  window_id: FINDER_MAIN,
  pid: FINDER,
  app_name: "Finder",
  title: "Downloads",
  layer: 0,
  is_on_screen: true,
};
const chromeMain: Rec = {
  window_id: CHROME_MAIN,
  pid: CHROME,
  app_name: "Google Chrome",
  title: "Sign in",
  layer: 0,
  is_on_screen: true,
};
// Chrome's saved-login list: untitled, above the normal window layer.
const popup = (over: Partial<Rec> = {}): Rec => ({
  window_id: POPUP,
  pid: CHROME,
  app_name: "Google Chrome",
  title: "",
  layer: 101,
  is_on_screen: true,
  ...over,
});

function setup(
  perPid: Record<number, PidAnswer>,
  scanMs?: number,
  windows: Rec[] = [finderMain, chromeMain],
) {
  // Every list_windows the resolver made: pid undefined is the layer-0
  // list of every app.
  const calls: { pid?: number; timeoutMs?: number }[] = [];
  const resolver = createResolver({
    platform: "darwin",
    listWindows: (pid?: number, timeoutMs?: number) => {
      calls.push({ pid, timeoutMs });
      if (pid === undefined) return Promise.resolve(windows);
      const answer = perPid[pid] ?? [];
      if (answer === "hang") return new Promise<Rec[]>(() => {});
      if (answer === "fail") return Promise.reject(new Error("driver down"));
      return Promise.resolve(answer);
    },
    pidPath: (pid) => PATHS[pid] ?? null,
    ...(scanMs !== undefined ? { scanMs } : {}),
  });
  const perPidCalls = () => calls.filter((c) => c.pid !== undefined);
  return { resolver, calls, perPidCalls, perPid };
}

// The resolve, or "timed out" when it takes longer than `ms`: a scan with
// no budget would otherwise hang the test with no red line.
const within = <T>(promise: Promise<T>, ms = 2000) =>
  Promise.race([
    promise,
    new Promise<"timed out">((resolve) =>
      setTimeout(() => resolve("timed out"), ms),
    ),
  ]);

test("a popup listed only under its pid resolves to that pid's app, through short per-pid calls", async () => {
  const t = setup({
    [FINDER]: [finderMain],
    [CHROME]: [chromeMain, popup()],
  });
  const found = await t.resolver.resolveWindow(POPUP);
  expect(found?.pid).toBe(CHROME);
  expect(found?.identity.exePath).toBe("/Applications/Google Chrome.app");
  expect(found?.identity.exeName).toBe("google chrome.app");
  // A click in it is checked (core-popup-click.test.ts).
  expect(found?.popup).toBe(true);
  // The layer-0 list first, then per-pid lists of the apps it names.
  expect(t.calls[0].pid).toBeUndefined();
  expect(t.perPidCalls().length).toBeGreaterThan(0);
  for (const c of t.perPidCalls()) {
    expect([FINDER, CHROME]).toContain(c.pid!);
    // Each per-pid call has its own short limit, not the client's 60 s.
    expect(typeof c.timeoutMs).toBe("number");
    expect(c.timeoutMs!).toBeLessThanOrEqual(5000);
  }
});

test("a layer-0 window resolves from the first list, with no per-pid call", async () => {
  const t = setup({ [CHROME]: [chromeMain, popup()] });
  const found = await t.resolver.resolveWindow(CHROME_MAIN);
  expect(found?.pid).toBe(CHROME);
  expect(found).not.toHaveProperty("popup");
  expect(t.calls.length).toBe(1);
  expect(t.calls[0].pid).toBeUndefined();
});

test.each<[string, Record<number, PidAnswer>]>([
  [
    "an off-screen window of the pid",
    { [CHROME]: [popup({ is_on_screen: false })] },
  ],
  [
    "a record with no on-screen flag",
    { [CHROME]: [popup({ is_on_screen: undefined })] },
  ],
  ["a record with no layer", { [CHROME]: [popup({ layer: undefined })] }],
  // The driver filters by pid; a record it lists under Finder that claims
  // Chrome's pid is not trusted.
  ["a record listed under another pid", { [FINDER]: [popup()] }],
  ["an id no list holds", { [FINDER]: [finderMain], [CHROME]: [chromeMain] }],
  [
    "an id only a failed per-pid call could hold",
    { [FINDER]: "fail", [CHROME]: "fail" },
  ],
])("no app for %s", async (_label, perPid) => {
  const t = setup(perPid);
  expect(await within(t.resolver.resolveWindow(POPUP))).toBeNull();
});

test("a per-pid call that fails does not stop the others", async () => {
  const t = setup({ [FINDER]: "fail", [CHROME]: [popup()] });
  const found = await within(t.resolver.resolveWindow(POPUP));
  expect(found === "timed out" ? found : found?.pid).toBe(CHROME);
});

test("a per-pid call that never answers does not hold the resolve past its budget", async () => {
  // Found under another pid: the hung pid does not hold the answer.
  const t = setup({ [FINDER]: "hang", [CHROME]: [popup()] }, 50);
  const found = await within(t.resolver.resolveWindow(POPUP));
  expect(found === "timed out" ? found : found?.pid).toBe(CHROME);
  // Found nowhere: the budget ends the scan with no app.
  const none = setup({ [FINDER]: "hang", [CHROME]: [chromeMain] }, 50);
  expect(await within(none.resolver.resolveWindow(POPUP))).toBeNull();
});

test("the pid a popup was found under is asked first next time, and is only a hint", async () => {
  const t = setup({ [FINDER]: [finderMain], [CHROME]: [popup()] });
  expect((await t.resolver.resolveWindow(POPUP))?.pid).toBe(CHROME);
  // The next action on the same popup: one per-pid call.
  t.calls.length = 0;
  const again = await t.resolver.resolveWindow(POPUP);
  expect(again?.pid).toBe(CHROME);
  expect(again?.popup).toBe(true);
  expect(again?.identity.exePath).toBe("/Applications/Google Chrome.app");
  expect(t.perPidCalls().map((c) => c.pid)).toEqual([CHROME]);
  // The popup closed: the hint pid no longer lists it, the scan runs and
  // finds nothing. No remembered answer.
  t.perPid[CHROME] = [chromeMain];
  t.calls.length = 0;
  expect(await within(t.resolver.resolveWindow(POPUP))).toBeNull();
  expect(t.perPidCalls().some((c) => c.pid === FINDER)).toBe(true);
});

// Task ec5e6063: a scan with no pid to ask waited out its whole budget.
test("a scan with no app left to ask answers at once, not at the end of its budget", async () => {
  const offScreen = { ...chromeMain, is_on_screen: false };
  const none = setup({}, 60_000, [offScreen]);
  expect(await within(none.resolver.resolveWindow(POPUP))).toBeNull();
  expect(none.perPidCalls()).toEqual([]);
  // The hint pid is the only app, and it no longer lists the popup.
  const only = setup({ [CHROME]: [popup()] }, 60_000, [chromeMain]);
  expect((await only.resolver.resolveWindow(POPUP))?.pid).toBe(CHROME);
  only.perPid[CHROME] = [chromeMain];
  expect(await within(only.resolver.resolveWindow(POPUP))).toBeNull();
});
