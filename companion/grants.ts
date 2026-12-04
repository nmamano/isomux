// Which apps agents may use on this computer. Pure decisions, plus the file
// that keeps the member's "Always allow" choices.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// The app a window belongs to, resolved by the companion itself
// (identity.ts), never taken from the office.
export interface AppIdentity {
  // The window's AppUserModelID, when it has one (packaged apps, and desktop
  // apps that set their own).
  aumid?: string;
  // True when aumid comes from the app's package identity (or from the
  // ApplicationFrameHost window that hosts a packaged app). A desktop program
  // can put any AUMID on its windows, also another app's, so only a packaged
  // app's AUMID keys a grant.
  packaged?: boolean;
  // Full path of the window's process image.
  exePath: string;
  // File name of exePath, lower case.
  exeName: string;
  // A display name for prompts and logs (from the app, so untrusted).
  name: string;
}

export type Decision = "allowed" | "ask" | "never";

// A list of apps, matched by exe name, by AUMID prefix, and by path prefix,
// so a copied or renamed exe is still caught by one of them.
export interface AppList {
  // Exe names without ".exe", lower case; a trailing "*" matches a prefix.
  names: readonly string[];
  aumidPrefixes: readonly string[];
  pathPrefixes: readonly string[];
}

export interface Grants {
  // App keys allowed until the companion restarts.
  session: ReadonlySet<string>;
  // App keys the member chose "Always allow" for.
  always: ReadonlySet<string>;
}

// Apps no grant reaches: the companion and its driver. An agent that could
// click the companion's windows could allow itself any app. main.ts adds the
// companion's folder by path; core.ts adds the grant prompt by its pid.
export const NEVER_LIST: AppList = {
  names: [
    "isomux-companion",
    "cua-driver",
    "cua-driver-uia",
    "cua-cursor-theme",
    // Mac: the grant prompt's host. core.ts refuses the prompt by its pid;
    // osascript shows nothing else agents need.
    "osascript",
  ],
  aumidPrefixes: [],
  pathPrefixes: [],
};

// Apps whose grant reaches everything on the computer: they run commands or
// open any file and program. The grant prompt says so for them. Matching
// any AUMID here only adds the warning, so a desktop window that claims one
// gets the line and never loses it.
export const WHOLE_COMPUTER: AppList = {
  names: [
    // terminals, shells, script hosts and interpreters
    "cmd",
    "powershell",
    "powershell_ise",
    "pwsh",
    "conhost",
    "openconsole",
    "windowsterminal",
    "wt",
    "wsl",
    "wslhost",
    "bash",
    "sh",
    "mintty",
    "mshta",
    "wscript",
    "cscript",
    "rundll32",
    "regsvr32",
    "python*",
    "pythonw*",
    "py",
    "pyw",
    "node",
    "bun",
    "deno",
    "java",
    "javaw",
    // File Explorer, Start and Search (each can run a typed command)
    "explorer",
    "startmenuexperiencehost",
    "searchhost",
    "searchapp",
    // system tools
    "taskmgr",
    "regedit",
    "regedt32",
    "mmc",
    "control",
    "msconfig",
    "services",
    "eventvwr",
    "compmgmt",
    "gpedit",
    "secpol",
    "schtasks",
    "taskschd",
    "sc",
    "net",
    "netsh",
    // the UAC prompt: a grant on it is administrator rights
    "consent",
    // code editors and IDEs (each has a terminal)
    "code",
    "code - insiders",
    "cursor",
    "devenv",
    "idea64",
    "pycharm64",
    "webstorm64",
    "rider64",
    "clion64",
    "notepad++",
    "sublime_text",
    "windsurf",
    // Mac: terminals, Finder, Spotlight, scripting and automation, system
    // tools, editors (an app is its bundle name, ".app" stripped)
    "terminal",
    "iterm*",
    "ghostty",
    "warp",
    "alacritty",
    "kitty",
    "wezterm*",
    "finder",
    "spotlight",
    "script editor",
    "automator",
    "shortcuts",
    "activity monitor",
    "visual studio code",
    "xcode",
    "zed",
    "sublime text",
    "screen sharing",
    // remote access
    "mstsc",
    "quickassist",
    "msra",
    "teamviewer",
    "anydesk",
  ],
  aumidPrefixes: [
    "microsoft.windowsterminal",
    "microsoft.powershell_",
    "microsoft.windows.explorer",
    "microsoft.windows.startmenuexperiencehost",
    "microsoftwindows.client.cbs",
    "microsoft.windows.search",
    "microsoft.vscode",
    "microsoft.remotedesktop",
    "microsoftcorporationii.quickassist",
  ],
  pathPrefixes: [],
};

const lower = (s: string) => s.toLowerCase();
// A Windows exe name without ".exe", a Mac bundle name without ".app".
const baseName = (exeName: string) =>
  lower(exeName).replace(/\.(exe|app)$/, "");

// The key a grant is saved under: a packaged app's AUMID, else the exe full
// path, lower case. The app lists read any AUMID (listed).
export function appKey(identity: AppIdentity): string {
  return identity.aumid && identity.packaged
    ? "aumid:" + lower(identity.aumid)
    : "path:" + lower(identity.exePath);
}

function withSeparator(prefix: string): string {
  return /[\\/]$/.test(prefix) ? prefix : prefix + "\\";
}

function listed(identity: AppIdentity, list: AppList): boolean {
  const name = baseName(identity.exeName);
  for (const n of list.names) {
    if (n.endsWith("*") ? name.startsWith(n.slice(0, -1)) : name === n)
      return true;
  }
  const aumid = identity.aumid ? lower(identity.aumid) : undefined;
  if (aumid && list.aumidPrefixes.some((p) => aumid.startsWith(lower(p))))
    return true;
  const path = lower(identity.exePath).replace(/\//g, "\\");
  return list.pathPrefixes.some((p) =>
    path.startsWith(lower(withSeparator(p)).replace(/\//g, "\\")),
  );
}

export function neverGrantable(identity: AppIdentity, never: AppList): boolean {
  return listed(identity, never);
}

export function reachesWholeComputer(identity: AppIdentity): boolean {
  return listed(identity, WHOLE_COMPUTER);
}

// The never list wins over a saved grant.
export function decide(
  identity: AppIdentity,
  grants: Grants,
  never: AppList,
): Decision {
  if (neverGrantable(identity, never)) return "never";
  const key = appKey(identity);
  return grants.session.has(key) || grants.always.has(key) ? "allowed" : "ask";
}

// The "Always allow" file. clear() runs on unpair.
export class GrantStore {
  private session = new Set<string>();
  private always = new Set<string>();
  // Set when the companion stops or is unpaired: a prompt answered after
  // that writes no grant, so an Unpair's clear stays clear
  // (formal/companion F3).
  private closed = false;
  constructor(readonly path: string) {
    try {
      const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
      const list =
        raw && typeof raw === "object" && !Array.isArray(raw)
          ? (raw as { always?: unknown }).always
          : undefined;
      if (Array.isArray(list))
        for (const key of list)
          if (typeof key === "string" && /^(aumid|path):/.test(key))
            this.always.add(key);
    } catch {
      // Absent or damaged: no grants.
    }
  }
  grants(): Grants {
    return { session: new Set(this.session), always: new Set(this.always) };
  }
  // From now on no grant is taken: the companion is stopping or unpaired.
  close(): void {
    this.closed = true;
  }
  allowForSession(key: string): void {
    if (this.closed) return;
    this.session.add(key);
  }
  allowAlways(key: string): void {
    if (this.closed) return;
    this.always.add(key);
    this.write();
  }
  // Empties the memory and the file, and closes the store.
  clear(): void {
    this.closed = true;
    this.session.clear();
    this.always.clear();
    this.write();
  }
  private write(): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(
      tmp,
      JSON.stringify({ version: 1, always: [...this.always] }),
      { mode: 0o600 },
    );
    renameSync(tmp, this.path);
  }
}
