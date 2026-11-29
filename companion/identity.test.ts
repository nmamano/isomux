// The Mac window resolver (task 545c377a): the driver's list_windows pid, the
// process's executable (proc_pidpath, injected here), and the app bundle
// around it. The key it gives a window must be the key `open` asked about
// for the same app, or a grant from open would not reach its windows.
import { test, expect } from "bun:test";
import { createResolver } from "./identity";
import { installedIdentity } from "./core";
import { appKey } from "./grants";
import { MAC_MESSAGES_RECORD } from "./test-fixtures/apps";

type Rec = { window_id: number; pid: number; app_name?: string };

function macResolver(records: Rec[], paths: Record<number, string>) {
  const asked: number[] = [];
  const resolver = createResolver({
    platform: "darwin",
    listWindows: () => Promise.resolve(records),
    pidPath: (pid) => {
      asked.push(pid);
      return paths[pid] ?? null;
    },
  });
  return { resolver, asked };
}

const MESSAGES_EXE =
  "/System/Applications/Messages.app/Contents/MacOS/Messages";

test.each([
  [
    "an app's main executable: its bundle",
    MESSAGES_EXE,
    "/System/Applications/Messages.app",
    "messages.app",
  ],
  [
    "an app inside another app's bundle: the innermost bundle",
    "/Applications/Xcode.app/Contents/Developer/Applications/Simulator.app/Contents/MacOS/Simulator",
    "/Applications/Xcode.app/Contents/Developer/Applications/Simulator.app",
    "simulator.app",
  ],
  [
    "a helper app inside its parent: the helper, not the parent",
    "/Applications/Foo.app/Contents/Frameworks/Foo Helper.app/Contents/MacOS/Foo Helper",
    "/Applications/Foo.app/Contents/Frameworks/Foo Helper.app",
    "foo helper.app",
  ],
  [
    "an executable in no bundle: the executable",
    "/usr/bin/osascript",
    "/usr/bin/osascript",
    "osascript",
  ],
  [
    "a folder whose name only contains .app: no bundle",
    "/Users/mom/my.app.backup/bin/tool",
    "/Users/mom/my.app.backup/bin/tool",
    "tool",
  ],
])("Mac window of %s", async (_label, exe, exePath, exeName) => {
  const { resolver, asked } = macResolver(
    [{ window_id: 4470, pid: 2315, app_name: "Some App" }],
    { 2315: exe },
  );
  const found = await resolver.resolveWindow(4470);
  expect(asked).toEqual([2315]);
  expect(found?.pid).toBe(2315);
  expect(found?.identity.exePath).toBe(exePath);
  expect(found?.identity.exeName).toBe(exeName);
  // The driver's name is for display only.
  expect(found?.identity.name).toBe("Some App");
  expect(found?.identity.aumid).toBeUndefined();
});

test("a Mac window with no driver name is named after its bundle", async () => {
  const { resolver } = macResolver([{ window_id: 1, pid: 2315 }], {
    2315: MESSAGES_EXE,
  });
  const found = await resolver.resolveWindow(1);
  expect(found?.identity.exePath).toBe("/System/Applications/Messages.app");
  expect(found?.identity.name).toContain("Messages");
});

test.each([
  ["a window the driver does not list", [{ window_id: 2, pid: 2315 }], 1],
  ["a process that is gone", [{ window_id: 1, pid: 999 }], 1],
  ["a pid of 0", [{ window_id: 1, pid: 0 }], 1],
  ["a negative pid", [{ window_id: 1, pid: -5 }], 1],
] as const)("Mac: %s resolves to nothing", async (_label, records, id) => {
  const { resolver, asked } = macResolver([...records], { 2315: MESSAGES_EXE });
  expect(await resolver.resolveWindow(id)).toBeNull();
  // An invalid pid never reaches proc_pidpath.
  for (const pid of asked) expect(pid).toBeGreaterThan(0);
});

test("on the Mac, a window and the installed record of the same app have one grant key", async () => {
  const { resolver } = macResolver(
    [{ window_id: 4470, pid: 2315, app_name: "Messages" }],
    { 2315: MESSAGES_EXE },
  );
  const window = await resolver.resolveWindow(4470);
  const installed = installedIdentity(MAC_MESSAGES_RECORD);
  expect(installed).not.toBeNull();
  expect(window).not.toBeNull();
  expect(appKey(window!.identity)).toBe(appKey(installed!));
  // The never and whole-computer lists match on exeName: both paths agree.
  expect(window!.identity.exeName).toBe(installed!.exeName);
});
