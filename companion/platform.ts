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
import { removeOrEmpty } from "./files";
import { ICON_PNG_BASE64 } from "./icon";
import { COMPANION_AUMID } from "./ui-runner";
import { REG, systemProgram } from "./windows-system";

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
  // The activity log, for a step that failed but does not stop the start.
  log?(line: string): void;
}

export interface Platform {
  // The installed companion program.
  installedExe: string;
  // Mac: the LaunchAgent plist that starts it.
  launchAgentPlist?: string;
  // Copies the running program to installedExe (unless it runs from
  // there, or it is bun itself) and makes it start at every sign-in.
  install(): Promise<void>;
  // Removes the start at sign-in. A part that fails is logged, and the others
  // still run.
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

// Windows: the Task Scheduler task that starts the companion again when its
// last run ended with no stop (the watchdog went with it), every
// RESTART_EVERY_MINUTES while the member is signed in.
export const RESTART_TASK_NAME = "Isomux companion";
// The flags of the Run entry's start and the task's start (supervise.ts).
export const SIGN_IN_FLAG = "--sign-in";
export const RESTART_FLAG = "--restart";
export const RESTART_EVERY_MINUTES = 5;

// The task's XML for schtasks /Create /XML: runs `exe --restart`.
// InteractiveToken: only while the member is signed in, in their session (the
// icon and the dialogs need it), with no stored password and no admin right
// (schtasks needs admin for a sign-in trigger, so the Run entry stays).
// IgnoreNew: no second check while a companion the task started runs.
// ExecutionTimeLimit PT0S: the default 72 h would end that companion.
// Priority 4: the default 7 runs it below normal priority. StartBoundary is
// fixed in the past, so the checks run on a 5-minute grid from it.
export function restartTaskXml(exe: string): string {
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Starts the Isomux companion again if it stopped unexpectedly.</Description>
  </RegistrationInfo>
  <Triggers>
    <TimeTrigger>
      <StartBoundary>2026-01-01T00:00:00</StartBoundary>
      <Repetition>
        <Interval>PT${RESTART_EVERY_MINUTES}M</Interval>
      </Repetition>
      <Enabled>true</Enabled>
    </TimeTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>false</StartWhenAvailable>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>4</Priority>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xml(exe)}</Command>
      <Arguments>${RESTART_FLAG}</Arguments>
    </Exec>
  </Actions>
</Task>
`;
}

const SCHTASKS = () => systemProgram("schtasks.exe");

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
        try {
          removeOrEmpty(plist);
        } catch (error) {
          deps.log?.(
            `Could not remove the start at login: ${(error as Error).message}`,
          );
        }
      },
    };
  }
  if (deps.platform === "win32") {
    const installedExe = join(deps.home, EXE_NAME.win32);
    // The scheduled task, created over any older one (the path may have
    // changed). schtasks reads the XML from a UTF-16 LE file with a BOM. A
    // failure leaves the watchdog and the Run entry, so the start goes on.
    const registerRestartTask = async (exe: string) => {
      const file = join(deps.home, "restart-task.xml");
      let result: string | undefined;
      try {
        writeFileSync(
          file,
          Buffer.concat([
            Buffer.from([0xff, 0xfe]),
            Buffer.from(restartTaskXml(exe).replace(/\n/g, "\r\n"), "utf16le"),
          ]),
        );
        const code = await deps.run([
          SCHTASKS(),
          "/Create",
          "/TN",
          RESTART_TASK_NAME,
          "/XML",
          file,
          "/F",
        ]);
        if (code !== 0) result = `exit code ${code}`;
      } catch (error) {
        result = (error as Error).message;
      } finally {
        rmSync(file, { force: true });
      }
      if (result)
        deps.log?.(
          `Could not create the scheduled task that starts the companion again after a crash (${result}).`,
        );
    };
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
          `"${installedExe}" ${SIGN_IN_FLAG}`,
          "/f",
        ]);
        await registerRestartTask(installedExe);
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
        const remove = async (what: string, cmd: string[]) => {
          try {
            const code = await deps.run(cmd);
            if (code !== 0)
              deps.log?.(
                `${what} was not there or could not be removed (exit code ${code}).`,
              );
          } catch (error) {
            deps.log?.(
              `${what} could not be removed: ${(error as Error).message}`,
            );
          }
        };
        await remove("The start at sign-in", [
          REG(),
          "delete",
          RUN_KEY,
          "/v",
          RUN_VALUE,
          "/f",
        ]);
        await remove("The scheduled task", [
          SCHTASKS(),
          "/Delete",
          "/TN",
          RESTART_TASK_NAME,
          "/F",
        ]);
        await remove("The companion's name in Windows", [
          REG(),
          "delete",
          AUMID_KEY,
          "/f",
        ]);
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
