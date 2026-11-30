// What differs per operating system in installing the companion: its
// folder, how it starts at every sign-in, and how an unpair removes that.
// Windows: %LOCALAPPDATA%\Isomux\companion, an HKCU Run entry (its start
// is the watchdog that starts the companion again after a crash,
// supervise.ts), and the name and icon Windows shows for the companion's
// windows. Mac:
// ~/Library/Application Support/Isomux/companion and a LaunchAgent that
// starts the companion with no window (its icon is in the menu bar), and
// again after a crash.

import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { ICON_PNG_BASE64 } from "./icon";
import { COMPANION_AUMID } from "./ui-runner";
import { REG } from "./windows-system";

export const LAUNCH_AGENT_LABEL = "com.isomux.companion";

export interface PlatformDeps {
  platform: NodeJS.Platform;
  // The companion's folder (companionHome).
  home: string;
  // Mac: the folder of the LaunchAgent plist (~/Library/LaunchAgents).
  launchAgents?: string;
  // The running program (process.execPath).
  execPath: string;
  // Runs a system command; resolves to its exit code.
  run(cmd: string[]): Promise<number>;
}

export interface Platform {
  // The installed companion program.
  installedExe: string;
  // Mac: the LaunchAgent plist that starts it.
  launchAgentPlist?: string;
  // Copies the running program to installedExe (unless it runs from
  // there, or it is bun itself) and makes it start at every sign-in.
  install(): Promise<void>;
  // Removes the start at sign-in.
  uninstall(): Promise<void>;
}

const EXE_NAME = { win32: "isomux-companion.exe", other: "isomux-companion" };
const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const RUN_VALUE = "IsomuxCompanion";
// The name and icon Windows shows for the companion's windows and its
// notification (COMPANION_AUMID).
const AUMID_KEY = `HKCU\\Software\\Classes\\AppUserModelId\\${COMPANION_AUMID}`;

// The companion's folder for this platform.
export function companionHome(
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
  homedir: string,
): string {
  if (platform === "win32")
    return join(
      env.LOCALAPPDATA ?? join(homedir, "AppData", "Local"),
      "Isomux",
      "companion",
    );
  if (platform === "darwin")
    return join(
      homedir,
      "Library",
      "Application Support",
      "Isomux",
      "companion",
    );
  return join(homedir, ".local", "share", "isomux-companion");
}

const xml = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

// The LaunchAgent plist that starts exe at every login, in the member's
// window session (Aqua: the menu bar icon and the prompts need it).
// Interactive: launchd does not throttle it like a background job, since it
// answers agents live. KeepAlive with SuccessfulExit false: launchd starts
// it again after a crash (a non-zero exit or a signal), never after an exit
// 0, so Stop agent use and Unpair stay stopped until the next login.
export function launchAgentPlist(exe: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCH_AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(exe)}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>LimitLoadToSessionType</key>
  <string>Aqua</string>
</dict>
</plist>
`;
}

// bun itself in development: nothing to install.
export const isBun = (execPath: string) => /[\\/]bun(\.exe)?$/i.test(execPath);

// Mac: a bare program opened from Finder runs in a Terminal window. A plain
// start there (no flag) starts the program again with no Terminal, and
// exits: the command for that start, or null. Not for bun itself (a run
// from source).
export function terminalHandOver(run: {
  platform: NodeJS.Platform;
  argv: string[];
  isTTY: boolean;
  execPath: string;
}): string[] | null {
  if (run.platform !== "darwin" || !run.isTTY || isBun(run.execPath))
    return null;
  // A compiled program's argv: ["bun", "/$bunfs/root/<name>", ...args].
  if (run.argv.length > 2) return null;
  return [run.execPath];
}

// Copies the running program to target; a running installed copy is kept.
// The copy goes to a new file renamed over target, never into target
// itself: macOS keeps a signed program's code signature per file and kills
// a program rewritten in place at its next start. The rename also never
// leaves a half program at target.
function copySelf(execPath: string, target: string): void {
  if (execPath.toLowerCase() === target.toLowerCase()) return;
  mkdirSync(dirname(target), { recursive: true });
  const temp = join(dirname(target), `.${basename(target)}.${process.pid}.tmp`);
  try {
    copyFileSync(execPath, temp);
    chmodSync(temp, 0o755);
    renameSync(temp, target);
  } catch {
    // Windows: the installed copy is running and cannot be replaced: keep it.
    rmSync(temp, { force: true });
  }
}

export function createPlatform(deps: PlatformDeps): Platform {
  if (deps.platform === "darwin") {
    const installedExe = join(deps.home, EXE_NAME.other);
    const plist = join(
      deps.launchAgents ?? join(homedir(), "Library", "LaunchAgents"),
      `${LAUNCH_AGENT_LABEL}.plist`,
    );
    return {
      installedExe,
      launchAgentPlist: plist,
      async install() {
        if (isBun(deps.execPath)) return;
        copySelf(deps.execPath, installedExe);
        // copyfile keeps the download's quarantine mark; the member already
        // opened this program once.
        await deps.run([
          "/usr/bin/xattr",
          "-d",
          "com.apple.quarantine",
          installedExe,
        ]);
        mkdirSync(dirname(plist), { recursive: true });
        writeFileSync(plist, launchAgentPlist(installedExe));
        chmodSync(plist, 0o644);
      },
      async uninstall() {
        rmSync(plist, { force: true });
      },
    };
  }
  if (deps.platform === "win32") {
    const installedExe = join(deps.home, EXE_NAME.win32);
    return {
      installedExe,
      async install() {
        if (!deps.execPath.toLowerCase().endsWith(".exe")) return;
        if (isBun(deps.execPath)) return;
        copySelf(deps.execPath, installedExe);
        await deps.run([
          REG(),
          "add",
          RUN_KEY,
          "/v",
          RUN_VALUE,
          "/t",
          "REG_SZ",
          "/d",
          `"${installedExe}"`,
          "/f",
        ]);
        // The name and icon are cosmetic: a failed write never stops the
        // companion (the shell may hold the icon open).
        const icon = join(deps.home, "isomux.png");
        let iconOk = existsSync(icon);
        if (!iconOk)
          try {
            writeFileSync(icon, Buffer.from(ICON_PNG_BASE64, "base64"));
            iconOk = true;
          } catch {
            // registered without an icon
          }
        for (const [name, value] of [
          ["DisplayName", "Isomux companion"],
          ...(iconOk ? [["IconUri", icon]] : []),
        ])
          await deps.run([
            REG(),
            "add",
            AUMID_KEY,
            "/v",
            name,
            "/t",
            "REG_SZ",
            "/d",
            value,
            "/f",
          ]);
      },
      async uninstall() {
        await deps.run([REG(), "delete", RUN_KEY, "/v", RUN_VALUE, "/f"]);
        await deps.run([REG(), "delete", AUMID_KEY, "/f"]);
      },
    };
  }
  // Linux runs the companion only in tests and development.
  return {
    installedExe: join(deps.home, EXE_NAME.other),
    async install() {},
    async uninstall() {},
  };
}
