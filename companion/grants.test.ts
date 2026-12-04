// The grant rule: one rule for every app, keyed on the window's own app
// (AUMID for packaged apps, the exe full path otherwise). Only the companion
// and its driver are on the never list; every other app is the member's
// choice, and the prompt warns for apps that reach the whole computer.
import { test, expect, afterAll } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  NEVER_LIST,
  GrantStore,
  appKey,
  decide,
  reachesWholeComputer,
  type AppIdentity,
  type Grants,
} from "./grants";
import {
  calculator,
  charmap,
  desktop,
  mac,
  messages,
  packaged,
  photos,
  settings,
} from "./test-fixtures/apps";

const terminal = packaged(
  "Microsoft.WindowsTerminal_8wekyb3d8bbwe!App",
  "Terminal",
  "C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminal_1.21_x64__8wekyb3d8bbwe\\WindowsTerminal.exe",
);
const startMenu = packaged(
  "Microsoft.Windows.StartMenuExperienceHost_cw5n1h2txyewy!App",
  "Start",
  "C:\\Windows\\SystemApps\\Microsoft.Windows.StartMenuExperienceHost_cw5n1h2txyewy\\StartMenuExperienceHost.exe",
);
const search = packaged(
  "MicrosoftWindows.Client.CBS_cw5n1h2txyewy!CortanaUI",
  "Search",
  "C:\\Windows\\SystemApps\\MicrosoftWindows.Client.CBS_cw5n1h2txyewy\\SearchHost.exe",
);
const vscode = desktop(
  "C:\\Users\\mom\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe",
);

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
  expect(decide(settings, grants, NEVER_LIST)).toBe("ask");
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

// Every class that used to be on the never list: the member decides now.
// Shells and tools are told by exe name, packaged system apps by AUMID (their
// exe is a shared host), so each row keeps the field the old list matched.
const formerlyNever: [string, AppIdentity][] = [
  ["cmd", desktop("C:\\Windows\\System32\\cmd.exe")],
  [
    "powershell",
    desktop("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"),
  ],
  ["pwsh", desktop("C:\\Program Files\\PowerShell\\7\\pwsh.exe")],
  ["conhost", desktop("C:\\Windows\\System32\\conhost.exe")],
  ["wsl", desktop("C:\\Windows\\System32\\wsl.exe")],
  ["terminal", terminal],
  ["python", desktop("C:\\Python312\\python3.12.exe")],
  ["explorer", desktop("C:\\Windows\\explorer.exe")],
  ["settings", settings],
  ["task manager", desktop("C:\\Windows\\System32\\Taskmgr.exe")],
  ["regedit", desktop("C:\\Windows\\regedit.exe")],
  ["mmc", desktop("C:\\Windows\\System32\\mmc.exe")],
  ["msiexec", desktop("C:\\Windows\\System32\\msiexec.exe")],
  ["setup", desktop("C:\\Users\\mom\\Downloads\\setup-photoshop.exe")],
  [
    "app installer",
    packaged(
      "Microsoft.DesktopAppInstaller_8wekyb3d8bbwe!App",
      "App Installer",
    ),
  ],
  ["uac consent", desktop("C:\\Windows\\System32\\consent.exe")],
  ["credential ui", desktop("C:\\Windows\\System32\\CredentialUIBroker.exe")],
  [
    "windows security",
    packaged(
      "Microsoft.SecHealthUI_8wekyb3d8bbwe!SecHealthUI",
      "Windows Security",
    ),
  ],
  ["start", startMenu],
  ["search", search],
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
  ["vs code", vscode],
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
];

test.each(formerlyNever)(
  "grantable: %s asks first, then a grant allows it",
  (_label, app) => {
    expect(decide(app, none, NEVER_LIST)).toBe("ask");
    expect(
      decide(
        app,
        { session: new Set([appKey(app)]), always: new Set() },
        NEVER_LIST,
      ),
    ).toBe("allowed");
  },
);

// The companion and its driver stay out of reach: an agent that could click
// the companion would press Always allow on its own prompt.
const neverRows: [string, AppIdentity][] = [
  [
    "the companion, wherever it is",
    desktop("C:\\Users\\mom\\Downloads\\isomux-companion.exe"),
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
  [
    "cua cursor theme",
    desktop("C:\\Users\\mom\\AppData\\Local\\Temp\\cua-cursor-theme.exe"),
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

// The prompt adds one warning line for these: a grant on them reaches
// everything else on the computer (they run commands or open any file).
const wholeRows: [string, AppIdentity, boolean][] = [
  ["cmd", desktop("C:\\Windows\\System32\\cmd.exe"), true],
  [
    "powershell",
    desktop("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"),
    true,
  ],
  ["pwsh", desktop("C:\\Program Files\\PowerShell\\7\\pwsh.exe"), true],
  ["conhost", desktop("C:\\Windows\\System32\\conhost.exe"), true],
  ["wsl", desktop("C:\\Windows\\System32\\wsl.exe"), true],
  ["terminal (packaged)", terminal, true],
  [
    "terminal, by its exe",
    desktop("C:\\Users\\mom\\Apps\\terminal\\WindowsTerminal.exe"),
    true,
  ],
  ["python, by name prefix", desktop("C:\\Python312\\python3.12.exe"), true],
  ["mshta", desktop("C:\\Windows\\System32\\mshta.exe"), true],
  ["wscript", desktop("C:\\Windows\\System32\\wscript.exe"), true],
  ["rundll32", desktop("C:\\Windows\\System32\\rundll32.exe"), true],
  ["explorer", desktop("C:\\Windows\\explorer.exe"), true],
  ["task manager", desktop("C:\\Windows\\System32\\Taskmgr.exe"), true],
  ["regedit", desktop("C:\\Windows\\regedit.exe"), true],
  ["mmc", desktop("C:\\Windows\\System32\\mmc.exe"), true],
  ["vs code", vscode, true],
  ["remote desktop", desktop("C:\\Windows\\System32\\mstsc.exe"), true],
  ["quick assist", desktop("C:\\Windows\\System32\\quickassist.exe"), true],
  ["anydesk", desktop("C:\\Program Files (x86)\\AnyDesk\\AnyDesk.exe"), true],
  ["start", startMenu, true],
  ["search", search, true],
  // Start and Search told by AUMID alone, on a host exe the list cannot name.
  ["start, by its AUMID", packaged(startMenu.aumid!, "Start"), true],
  ["search, by its AUMID", packaged(search.aumid!, "Search"), true],
  ["uac consent", desktop("C:\\Windows\\System32\\consent.exe"), true],
  [
    "chrome",
    desktop("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"),
    false,
  ],
  [
    "edge",
    desktop(
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    ),
    false,
  ],
  ["settings", settings, false],
  ["msiexec", desktop("C:\\Windows\\System32\\msiexec.exe"), false],
  [
    "keepass",
    desktop("C:\\Program Files\\KeePass Password Safe 2\\KeePass.exe"),
    false,
  ],
  ["calculator", calculator, false],
  ["character map", charmap, false],
  ["photos", photos, false],
];

test.each(wholeRows)(
  "reaches the whole computer, or not: %s",
  (_label, app, whole) => {
    expect(reachesWholeComputer(app)).toBe(whole);
  },
);

test("the whole-computer match reads an AUMID in any case, also one a desktop window sets", () => {
  // Reading any AUMID only adds the warning: a desktop program that claims
  // Terminal's AUMID gets the line, never loses it.
  expect(
    reachesWholeComputer(packaged(terminal.aumid!.toUpperCase(), "Terminal")),
  ).toBe(true);
  expect(
    reachesWholeComputer({
      ...desktop("C:\\Users\\mom\\x.exe"),
      aumid: terminal.aumid,
    }),
  ).toBe(true);
  expect(reachesWholeComputer(desktop("C:\\Users\\mom\\x.exe"))).toBe(false);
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

// F3: a stopping or unpaired companion takes no grant, in memory or in the
// file.
test("a closed store takes no grant, and closing twice is harmless", () => {
  const path = join(dir, "closed.json");
  const store = new GrantStore(path);
  store.allowAlways(appKey(calculator));
  store.close();
  store.close();
  store.allowAlways(appKey(charmap));
  store.allowForSession(appKey(settings));
  expect([...store.grants().always]).toEqual([appKey(calculator)]);
  expect(store.grants().session.size).toBe(0);
  expect([...new GrantStore(path).grants().always]).toEqual([
    appKey(calculator),
  ]);
});

// F3: the running companion's store holds its Always allow apps in memory,
// and allowAlways writes them all. After the Unpair's clear, an answer must
// not write them back.
test("after clear(), an Always allow answer writes no grant back", () => {
  const path = join(dir, "cleared.json");
  const store = new GrantStore(path);
  store.allowAlways(appKey(calculator));
  store.clear();
  store.allowAlways(appKey(charmap));
  store.allowForSession(appKey(settings));
  expect(store.grants().always.size).toBe(0);
  expect(store.grants().session.size).toBe(0);
  expect(new GrantStore(path).grants().always.size).toBe(0);
});

// The refused path clears the store, and the Unpair clears it again.
test("clear() on a closed store still empties the file", () => {
  const path = join(dir, "closed-then-cleared.json");
  const store = new GrantStore(path);
  store.allowAlways(appKey(calculator));
  store.close();
  store.clear();
  expect(store.grants().always.size).toBe(0);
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
});

// The Mac (task 545c377a): an app is its bundle ("terminal.app"), so the
// lists match a name with ".app" stripped as they strip ".exe".
const MAC_HOME = "/Users/mom/Library/Application Support/Isomux/companion";

const macNeverRows: [string, AppIdentity][] = [
  // The grant prompt's host: a plain display dialog is a window of osascript.
  ["osascript", mac("/usr/bin/osascript")],
  [
    "the companion as a bundle, wherever it is",
    mac("/Users/mom/Downloads/isomux-companion.app"),
  ],
  [
    "cua driver in the companion's folder, by path",
    mac(MAC_HOME + "/cua-driver-0.68.0/CuaDriver.app"),
  ],
  ["the installed companion, by path", mac(MAC_HOME + "/isomux-companion")],
];

test.each(macNeverRows)(
  "never on the Mac: %s, even with a saved grant",
  (_label, app) => {
    const never = { ...NEVER_LIST, pathPrefixes: [MAC_HOME] };
    const both: Grants = {
      session: new Set([appKey(app)]),
      always: new Set([appKey(app)]),
    };
    expect(decide(app, none, never)).toBe("never");
    expect(decide(app, both, never)).toBe("never");
  },
);

test("on the Mac, a sibling of the companion's folder and an ordinary app are grantable", () => {
  const never = { ...NEVER_LIST, pathPrefixes: [MAC_HOME] };
  expect(decide(mac(MAC_HOME + "-old/CuaDriver.app"), none, never)).toBe("ask");
  expect(decide(messages, none, never)).toBe("ask");
  expect(
    decide(
      messages,
      { session: new Set(), always: new Set([appKey(messages)]) },
      never,
    ),
  ).toBe("allowed");
});

const macWholeRows: [string, AppIdentity, boolean][] = [
  ["terminal", mac("/System/Applications/Utilities/Terminal.app"), true],
  ["iterm", mac("/Applications/iTerm.app"), true],
  ["finder", mac("/System/Library/CoreServices/Finder.app"), true],
  [
    "script editor",
    mac("/System/Applications/Utilities/Script Editor.app"),
    true,
  ],
  ["automator", mac("/System/Applications/Automator.app"), true],
  ["shortcuts", mac("/System/Applications/Shortcuts.app"), true],
  ["spotlight", mac("/System/Library/CoreServices/Spotlight.app"), true],
  ["vs code", mac("/Applications/Visual Studio Code.app"), true],
  ["cursor", mac("/Applications/Cursor.app"), true],
  ["xcode", mac("/Applications/Xcode.app"), true],
  [
    "screen sharing",
    mac("/System/Library/CoreServices/Applications/Screen Sharing.app"),
    true,
  ],
  [
    "activity monitor",
    mac("/System/Applications/Utilities/Activity Monitor.app"),
    true,
  ],
  ["anydesk", mac("/Applications/AnyDesk.app"), true],
  ["teamviewer", mac("/Applications/TeamViewer.app"), true],
  ["messages", messages, false],
  ["notes", mac("/System/Applications/Notes.app"), false],
  ["safari", mac("/Applications/Safari.app"), false],
  ["system settings", mac("/System/Applications/System Settings.app"), false],
];

test.each(macWholeRows)(
  "on the Mac, reaches the whole computer, or not: %s",
  (_label, app, whole) => {
    expect(reachesWholeComputer(app)).toBe(whole);
  },
);
