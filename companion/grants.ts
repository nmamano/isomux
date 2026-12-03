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

// Apps no grant reaches. Matched by exe name, by AUMID prefix, and by path
// prefix, so a copied or renamed exe is still caught by one of them.
export interface NeverList {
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

// One generic list: programs that reach everything else on the computer
// (shells, script hosts, file and system tools, remote access), the web
// (which stays with the browser extension), secrets, and the companion and
// its driver themselves.
export const NEVER_LIST: NeverList = {
  names: [
    // the companion and its driver
    "isomux-companion",
    "cua-driver",
    "cua-driver-uia",
    "cua-cursor-theme",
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
    // file manager and system tools
    "explorer",
    "systemsettings",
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
    // installers
    "msiexec",
    "setup*",
    "install*",
    "appinstaller",
    "winget",
    // sign-in, elevation and credential UI
    "consent",
    "credentialuibroker",
    "logonui",
    "lsass",
    "securityhealthsystray",
    "securityhealthhost",
    // browsers
    "chrome",
    "msedge",
    "msedgewebview2",
    "firefox",
    "brave",
    "opera",
    "opera_gx",
    "vivaldi",
    "arc",
    "iexplore",
    "chromium",
    // remote access
    "mstsc",
    "quickassist",
    "msra",
    "teamviewer",
    "anydesk",
    // password managers
    "1password",
    "bitwarden",
    "keepass*",
    "dashlane",
    "lastpass",
    "nordpass",
    // code editors and IDEs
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
  ],
  aumidPrefixes: [
    "windows.immersivecontrolpanel_",
    "microsoft.windowsterminal",
    "microsoft.windows.explorer",
    "microsoft.windows.shellexperiencehost",
    "microsoft.windows.startmenuexperiencehost",
    "microsoftwindows.client.cbs",
    "microsoft.windows.search",
    "microsoft.sechealthui_",
    "microsoft.desktopappinstaller_",
    "microsoft.windowsstore_",
    "microsoft.powershell_",
    "msedge",
    "chrome",
    "firefox",
    "microsoft.vscode",
    "microsoft.remotedesktop",
    "microsoftcorporationii.quickassist",
    "microsoft.credentialdialoghost",
    "microsoft.lockapp",
  ],
  pathPrefixes: [],
};

const lower = (s: string) => s.toLowerCase();
const baseName = (exeName: string) => lower(exeName).replace(/\.exe$/, "");

// The key a grant is saved under: a packaged app's AUMID, else the exe full
// path, lower case. The never list reads any AUMID (neverGrantable).
export function appKey(identity: AppIdentity): string {
  return identity.aumid && identity.packaged
    ? "aumid:" + lower(identity.aumid)
    : "path:" + lower(identity.exePath);
}

function withSeparator(prefix: string): string {
  return /[\\/]$/.test(prefix) ? prefix : prefix + "\\";
}

export function neverGrantable(
  identity: AppIdentity,
  never: NeverList,
): boolean {
  const name = baseName(identity.exeName);
  for (const n of never.names) {
    if (n.endsWith("*") ? name.startsWith(n.slice(0, -1)) : name === n)
      return true;
  }
  const aumid = identity.aumid ? lower(identity.aumid) : undefined;
  if (aumid && never.aumidPrefixes.some((p) => aumid.startsWith(lower(p))))
    return true;
  const path = lower(identity.exePath).replace(/\//g, "\\");
  return never.pathPrefixes.some((p) =>
    path.startsWith(lower(withSeparator(p)).replace(/\//g, "\\")),
  );
}

// The never list wins over a saved grant.
export function decide(
  identity: AppIdentity,
  grants: Grants,
  never: NeverList,
): Decision {
  if (neverGrantable(identity, never)) return "never";
  const key = appKey(identity);
  return grants.session.has(key) || grants.always.has(key) ? "allowed" : "ask";
}

// The "Always allow" file. clear() runs on unpair.
export class GrantStore {
  private session = new Set<string>();
  private always = new Set<string>();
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
  allowForSession(key: string): void {
    this.session.add(key);
  }
  allowAlways(key: string): void {
    this.always.add(key);
    this.write();
  }
  clear(): void {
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
