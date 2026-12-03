// The grant rule: one rule for every app, keyed on the window's own app
// (AUMID for packaged apps, the exe full path otherwise), with a never list
// that no grant reaches.
import { test, expect, afterAll } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  NEVER_LIST,
  GrantStore,
  appKey,
  decide,
  type AppIdentity,
  type Grants,
} from "./grants";
import {
  calculator,
  charmap,
  desktop,
  packaged,
  photos,
  settings,
} from "./test-fixtures/apps";

const dir = mkdtempSync(join(tmpdir(), "companion-grants-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const none: Grants = { session: new Set(), always: new Set() };

test("calculator and settings share one process but not one grant", () => {
  // Finding (b) of the Windows experiment: both windows belong to
  // ApplicationFrameHost.exe. A grant keyed on the process would reach Settings.
  expect(appKey(calculator)).not.toBe(appKey(settings));
  const grants: Grants = {
    session: new Set([appKey(calculator)]),
    always: new Set(),
  };
  expect(decide(calculator, grants, NEVER_LIST)).toBe("allowed");
  expect(decide(settings, grants, NEVER_LIST)).toBe("never");
  // An ordinary packaged app on the same host process is not reached either.
  expect(decide(photos, grants, NEVER_LIST)).toBe("ask");
});

test("a desktop app's grant is its full path, not its file name", () => {
  const real = desktop("C:\\Program Files\\Tool\\tool.exe");
  const copy = desktop("C:\\Users\\mom\\Downloads\\tool.exe");
  expect(appKey(real)).not.toBe(appKey(copy));
  // Case differences in a Windows path are the same file.
  expect(appKey(desktop("C:\\PROGRAM FILES\\Tool\\TOOL.EXE"))).toBe(
    appKey(real),
  );
  const grants: Grants = {
    session: new Set(),
    always: new Set([appKey(real)]),
  };
  expect(decide(real, grants, NEVER_LIST)).toBe("allowed");
  expect(decide(copy, grants, NEVER_LIST)).toBe("ask");
});

test("an app with no grant asks; session and always grants allow", () => {
  expect(decide(charmap, none, NEVER_LIST)).toBe("ask");
  expect(
    decide(
      charmap,
      { session: new Set([appKey(charmap)]), always: new Set() },
      NEVER_LIST,
    ),
  ).toBe("allowed");
  expect(
    decide(
      charmap,
      { session: new Set(), always: new Set([appKey(charmap)]) },
      NEVER_LIST,
    ),
  ).toBe("allowed");
});

// One row per class of the agreed never list. Each is matched by the field
// the class can be told by: shells and tools by exe name (wherever they are),
// packaged system apps by AUMID (their exe is a shared host).
const neverRows: [string, AppIdentity][] = [
  ["cmd", desktop("C:\\Windows\\System32\\cmd.exe")],
  [
    "powershell",
    desktop("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"),
  ],
  ["pwsh", desktop("C:\\Program Files\\PowerShell\\7\\pwsh.exe")],
  ["conhost", desktop("C:\\Windows\\System32\\conhost.exe")],
  ["wsl", desktop("C:\\Windows\\System32\\wsl.exe")],
  [
    "terminal",
    packaged(
      "Microsoft.WindowsTerminal_8wekyb3d8bbwe!App",
      "Terminal",
      "C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminal_1.21_x64__8wekyb3d8bbwe\\WindowsTerminal.exe",
    ),
  ],
  ["explorer", desktop("C:\\Windows\\explorer.exe")],
  ["settings", settings],
  ["task manager", desktop("C:\\Windows\\System32\\Taskmgr.exe")],
  ["regedit", desktop("C:\\Windows\\regedit.exe")],
  ["mmc", desktop("C:\\Windows\\System32\\mmc.exe")],
  ["msiexec", desktop("C:\\Windows\\System32\\msiexec.exe")],
  ["uac consent", desktop("C:\\Windows\\System32\\consent.exe")],
  ["credential ui", desktop("C:\\Windows\\System32\\CredentialUIBroker.exe")],
  [
    "chrome",
    desktop("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"),
  ],
  [
    "edge",
    desktop(
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    ),
  ],
  ["firefox", desktop("C:\\Program Files\\Mozilla Firefox\\firefox.exe")],
  [
    "vs code",
    desktop(
      "C:\\Users\\mom\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe",
    ),
  ],
  ["mshta", desktop("C:\\Windows\\System32\\mshta.exe")],
  ["wscript", desktop("C:\\Windows\\System32\\wscript.exe")],
  ["rundll32", desktop("C:\\Windows\\System32\\rundll32.exe")],
  ["remote desktop", desktop("C:\\Windows\\System32\\mstsc.exe")],
  ["quick assist", desktop("C:\\Windows\\System32\\quickassist.exe")],
  [
    "keepass",
    desktop("C:\\Program Files\\KeePass Password Safe 2\\KeePass.exe"),
  ],
  [
    "1password",
    desktop("C:\\Users\\mom\\AppData\\Local\\1Password\\app\\8\\1Password.exe"),
  ],
  [
    "cua driver",
    desktop(
      "C:\\Users\\mom\\AppData\\Local\\Isomux\\companion\\cua-driver-0.68.0\\cua-driver.exe",
    ),
  ],
  [
    "cua driver uia",
    desktop(
      "C:\\Users\\mom\\AppData\\Local\\Isomux\\companion\\cua-driver-0.68.0\\cua-driver-uia.exe",
    ),
  ],
];

test.each(neverRows)("never: %s, even with a saved grant", (_label, app) => {
  expect(decide(app, none, NEVER_LIST)).toBe("never");
  // The never list wins over a session and an always grant for the same key.
  const both: Grants = {
    session: new Set([appKey(app)]),
    always: new Set([appKey(app)]),
  };
  expect(decide(app, both, NEVER_LIST)).toBe("never");
});

test("the never list matches a packaged app's AUMID in any case", () => {
  const upper = packaged(settings.aumid!.toUpperCase(), "Settings");
  expect(decide(upper, none, NEVER_LIST)).toBe("never");
});

test("the companion's own folder is never grantable, whatever the exe is called", () => {
  // A file in the companion's folder (the companion itself, the driver, a
  // helper) is matched by path, not by a name the list happens to hold.
  const own = desktop(
    "C:\\Users\\mom\\AppData\\Local\\Isomux\\companion\\isomux-companion.exe",
  );
  const custom = {
    ...NEVER_LIST,
    pathPrefixes: ["C:\\Users\\mom\\AppData\\Local\\Isomux\\companion\\"],
  };
  expect(decide(own, none, custom)).toBe("never");
  expect(
    decide(
      desktop("c:\\users\\MOM\\appdata\\local\\isomux\\COMPANION\\x.exe"),
      none,
      custom,
    ),
  ).toBe("never");
  // A sibling folder with the same prefix text is not the companion's folder.
  expect(
    decide(
      desktop("C:\\Users\\mom\\AppData\\Local\\Isomux\\companion-old\\x.exe"),
      none,
      custom,
    ),
  ).toBe("ask");
});

test("always grants persist in the file; session grants and clear() do not survive", () => {
  const path = join(dir, "grants.json");
  const store = new GrantStore(path);
  expect(store.grants().always.size).toBe(0);
  store.allowAlways(appKey(calculator));
  store.allowForSession(appKey(charmap));
  expect(store.grants().always.has(appKey(calculator))).toBe(true);
  expect(store.grants().session.has(appKey(charmap))).toBe(true);
  const reopened = new GrantStore(path);
  expect(reopened.grants().always.has(appKey(calculator))).toBe(true);
  expect(reopened.grants().session.has(appKey(charmap))).toBe(false);
  // Unpair: no grant survives, also in a later start of the companion.
  reopened.clear();
  expect(reopened.grants().always.size).toBe(0);
  expect(reopened.grants().session.size).toBe(0);
  expect(new GrantStore(path).grants().always.size).toBe(0);
});

test("a damaged grants file grants nothing", () => {
  const path = join(dir, "damaged.json");
  for (const body of [
    "{not json",
    JSON.stringify({ always: "C:\\x.exe" }),
    JSON.stringify([appKey(calculator)]),
  ]) {
    writeFileSync(path, body);
    const store = new GrantStore(path);
    expect(store.grants().always.size).toBe(0);
    // It can still be written after.
    store.allowAlways(appKey(charmap));
    expect(new GrantStore(path).grants().always.has(appKey(charmap))).toBe(
      true,
    );
  }
  expect(existsSync(path)).toBe(true);
});

test("a window's own AUMID keys a grant only for a packaged app; a desktop app keeps its path", () => {
  // Any desktop program can put an AppUserModelID on its windows, also
  // another app's. A packaged app's AUMID comes from its package identity.
  const chat = {
    ...desktop("C:\\Users\\mom\\AppData\\Local\\Chat\\chat.exe"),
    aumid: "com.squirrel.chat.chat",
  };
  const updater = {
    ...desktop("C:\\Users\\mom\\AppData\\Local\\Chat\\Update.exe"),
    aumid: "com.squirrel.chat.chat",
  };
  const posing = {
    ...desktop("C:\\Users\\mom\\Downloads\\tool.exe"),
    aumid: calculator.aumid,
  };
  expect(appKey(chat)).not.toBe(appKey(updater));
  expect(appKey(posing)).not.toBe(appKey(calculator));
  const grants: Grants = {
    session: new Set(),
    always: new Set([appKey(calculator), appKey(chat)]),
  };
  expect(decide(posing, grants, NEVER_LIST)).toBe("ask");
  expect(decide(updater, grants, NEVER_LIST)).toBe("ask");
  // A packaged app keeps its grant across an update that moves its exe.
  const v1 = packaged(
    "Microsoft.Paint_8wekyb3d8bbwe!App",
    "Paint",
    "C:\\Program Files\\WindowsApps\\Microsoft.Paint_11.1_x64__8wekyb3d8bbwe\\PaintApp\\mspaint.exe",
  );
  const v2 = packaged(
    "Microsoft.Paint_8wekyb3d8bbwe!App",
    "Paint",
    "C:\\Program Files\\WindowsApps\\Microsoft.Paint_11.2_x64__8wekyb3d8bbwe\\PaintApp\\mspaint.exe",
  );
  expect(appKey(v1)).toBe(appKey(v2));
  // The never list still reads a desktop window's AUMID: claiming Settings'
  // AUMID makes a window never grantable, not grantable.
  const claimsSettings = {
    ...desktop("C:\\Users\\mom\\x.exe"),
    aumid: settings.aumid,
  };
  expect(
    decide(
      claimsSettings,
      { session: new Set(), always: new Set() },
      NEVER_LIST,
    ),
  ).toBe("never");
});
