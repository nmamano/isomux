// Every window the companion shows itself (the grant prompt, the pairing
// dialog, message boxes, the tray helper, the activity log window)
// starts here, so one place knows their live pids: an agent must never use
// a window of the companion (CoreDeps.ownProcess, task 1ce4b376).
// PowerShell children get `windowsHide`: the companion has no console, and
// a console child started without it opens a console window of its own.
import type { Subprocess } from "bun";
import { ICON_PNG_BASE64 } from "./icon";
import { POWERSHELL } from "./windows-system";

// The companion's AppUserModelID. Every window it shows carries it, so
// Windows names them "Isomux companion" (the DisplayName platform.ts registers
// under HKCU\Software\Classes\AppUserModelId), not "Windows PowerShell":
// the header of the notification after pairing, for one.
export const COMPANION_AUMID = "Isomux.Companion";

export interface UiSpawnOptions {
  env?: Record<string, string>;
}

// A write, flush or end on a child's stdin returns a promise when it cannot
// finish at once; if the child exits first it rejects (EPIPE), and an
// unhandled rejection ends the companion. The child's exit is handled where
// it is awaited.
export function pipeDone(result: unknown): void {
  if (result instanceof Promise) result.catch(() => {});
}

export type UiProcess = Subprocess<"pipe", "pipe", "ignore">;

export interface UiRunner {
  spawn(cmd: string[], options?: UiSpawnOptions): UiProcess;
  // True while a process this runner started runs.
  owns(pid: number): boolean;
  // Ends every process it started that still runs (on the way out).
  killAll(): void;
}

export function createUiRunner(): UiRunner {
  const live = new Map<number, UiProcess>();
  return {
    spawn(cmd, options = {}) {
      const child = Bun.spawn(cmd, {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "ignore",
        env: {
          ...process.env,
          ISOMUX_AUMID: COMPANION_AUMID,
          ISOMUX_ICON: ICON_PNG_BASE64,
          ...options.env,
        },
        // No console window: the companion has none to share.
        windowsHide: true,
      });
      live.set(child.pid, child);
      void child.exited.then(() => live.delete(child.pid));
      return child;
    },
    owns: (pid) => live.has(pid),
    killAll() {
      for (const child of live.values()) child.kill("SIGKILL");
    },
  };
}

// For a script that shows a WinForms form. A child started with windowsHide
// carries "hidden" in its start info, and WinForms shows the form with it:
// the form exists but nobody sees it (checked on Windows 11, 11-29; message
// boxes are not affected). Show-IsomuxForm shows the form again once it is
// up. Call it before ShowDialog.
export const FORM_PRELUDE = `
Add-Type -Namespace IsomuxUi -Name Window -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int c);'
function Show-IsomuxForm($form) {
  if ([string]$env:ISOMUX_ICON) {
    $png = [Convert]::FromBase64String([string]$env:ISOMUX_ICON)
    $form.Icon = [System.Drawing.Icon]::FromHandle((New-Object System.Drawing.Bitmap((New-Object System.IO.MemoryStream(,$png)))).GetHicon())
  }
  $form.Add_Shown({ param($s, $e) [void][IsomuxUi.Window]::ShowWindow($s.Handle, 5); $s.Activate() })
}
`;

// Every script first takes the companion's AppUserModelID from
// $env:ISOMUX_AUMID (the runner sets it).
const IDENTITY = `
if ([string]$env:ISOMUX_AUMID) {
  Add-Type -Namespace IsomuxUi -Name Identity -MemberDefinition '[DllImport("shell32.dll")] public static extern int SetCurrentProcessExplicitAppUserModelID([MarshalAs(UnmanagedType.LPWStr)] string id);'
  [void][IsomuxUi.Identity]::SetCurrentProcessExplicitAppUserModelID([string]$env:ISOMUX_AUMID)
}
`;

// powershell.exe (System32) running the fixed script text; data goes in by
// environment variables or stdin, never into the script.
export function powershellCommand(script: string): string[] {
  return [
    POWERSHELL(),
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-EncodedCommand",
    Buffer.from(IDENTITY + script, "utf16le").toString("base64"),
  ];
}

// The text comes from $env:ISOMUX_MESSAGE as data. The owner form keeps the
// box above other windows: the companion has no window of its own.
export const MESSAGE_SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
[void][System.Windows.Forms.MessageBox]::Show($owner, [string]$env:ISOMUX_MESSAGE, 'Isomux companion')
`;

// Mac: a plain `display alert` run by /usr/bin/osascript (no `tell`, so the
// window is the osascript child's own). The text comes from
// $ISOMUX_MESSAGE as data.
export const MAC_MESSAGE_SCRIPT = `display alert "Isomux companion" message (system attribute "ISOMUX_MESSAGE")
`;

const OSASCRIPT = "/usr/bin/osascript";

// A message box on Windows, an alert on the Mac; console.log elsewhere.
// Resolves when closed,
// and never rejects: it runs on the way out of a failed start too.
export async function showMessage(
  text: string,
  options: { platform: NodeJS.Platform; runner: UiRunner; command?: string[] },
): Promise<void> {
  const command =
    options.command ??
    (options.platform === "win32"
      ? powershellCommand(MESSAGE_SCRIPT)
      : options.platform === "darwin"
        ? [OSASCRIPT, "-e", MAC_MESSAGE_SCRIPT]
        : null);
  if (!command) {
    console.log(text);
    return;
  }
  try {
    const child = options.runner.spawn(command, {
      env: { ISOMUX_MESSAGE: text },
    });
    pipeDone(child.stdin.end());
    await child.exited;
  } catch {
    // No window to show it in.
  }
}

// The activity log, read only, refreshed every 2 s: what the console window
// showed before. A window of the companion, so no agent can use it, and no
// one edits the record in it. The paths come in environment variables.
export const LOG_SCRIPT = `${FORM_PRELUDE}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Isomux companion: activity log'
$form.Size = New-Object System.Drawing.Size(760, 480)
$form.StartPosition = 'CenterScreen'
$box = New-Object System.Windows.Forms.TextBox
$box.Multiline = $true
$box.ReadOnly = $true
$box.WordWrap = $false
$box.ScrollBars = 'Both'
$box.Dock = 'Fill'
$box.Font = New-Object System.Drawing.Font('Consolas', 10)
$form.Controls.Add($box)
function Read-Log($path) {
  try {
    $stream = New-Object System.IO.FileStream($path, 'Open', 'Read', 'ReadWrite,Delete')
    try { return (New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8)).ReadToEnd() } finally { $stream.Dispose() }
  } catch { return '' }
}
function Update-Log {
  $text = (Read-Log ([string]$env:ISOMUX_LOG_OLD)) + (Read-Log ([string]$env:ISOMUX_LOG))
  $text = $text -replace "\`r?\`n", "\`r\`n"
  if ($text -ne $box.Text) {
    $box.Text = $text
    $box.SelectionStart = $box.TextLength
    $box.ScrollToCaret()
  }
}
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 2000
$timer.Add_Tick({ Update-Log })
$form.Add_Shown({ Update-Log; $form.Activate() })
Show-IsomuxForm $form
$timer.Start()
[void]$form.ShowDialog()
`;

// The same window on the Mac: JavaScript for Automation on the ObjC bridge,
// an Accessory app (no Dock icon) with one read-only text view. Closing the
// window ends the osascript child. The paths come in environment variables.
export const MAC_LOG_SCRIPT = `
ObjC.import('Cocoa');
const env = $.NSProcessInfo.processInfo.environment;
const getenv = (name) => {
  const v = env.objectForKey(name);
  return v.isNil() ? '' : ObjC.unwrap(v);
};
const app = $.NSApplication.sharedApplication;
// NSApplicationActivationPolicyAccessory. The numbers are the ABI values:
// a constant missing from the bridge would be undefined, with no error.
app.setActivationPolicy(1);
const window = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(
  $.NSMakeRect(0, 0, 760, 480),
  // Titled | Closable | Miniaturizable | Resizable
  1 | 2 | 4 | 8,
  2 /* NSBackingStoreBuffered */,
  false,
);
window.setReleasedWhenClosed(false);
window.setTitle('Isomux companion: activity log');
const scroll = $.NSTextView.scrollableTextView;
const view = scroll.documentView;
view.setEditable(false);
view.setRichText(false);
view.setFont($.NSFont.monospacedSystemFontOfSizeWeight(12, 0));
window.setContentView(scroll);
// The text of one file; null when it cannot be read or decoded yet (a line
// half written), so the old text stays.
const readFile = (path) => {
  if (!path) return '';
  const data = $.NSData.dataWithContentsOfFile(path);
  if (data.isNil()) return '';
  const text = $.NSString.alloc.initWithDataEncoding(data, 4 /* NSUTF8StringEncoding */);
  return text.isNil() ? null : ObjC.unwrap(text);
};
let shown = null;
const update = () => {
  const old = readFile(getenv('ISOMUX_LOG_OLD'));
  const current = readFile(getenv('ISOMUX_LOG'));
  if (old === null || current === null) return;
  const text = old + current;
  if (text === shown) return;
  shown = text;
  view.setString($(text));
  view.scrollRangeToVisible($.NSMakeRange(text.length, 0));
};
ObjC.registerSubclass({
  name: 'IsomuxLog',
  protocols: ['NSWindowDelegate'],
  methods: {
    'tick:': { types: ['void', ['id']], implementation: () => update() },
    'windowWillClose:': { types: ['void', ['id']], implementation: () => app.terminate(null) },
  },
});
const handler = $.IsomuxLog.alloc.init;
window.setDelegate(handler);
update();
$.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(2, handler, 'tick:', null, true);
window.center;
app.activateIgnoringOtherApps(true);
window.makeKeyAndOrderFront(null);
app.run;
`;

// Shows the activity log (Windows and the Mac; elsewhere it is a file to
// read).
export function showLog(options: {
  platform: NodeJS.Platform;
  runner: UiRunner;
  path: string;
  oldPath: string;
}): void {
  const command =
    options.platform === "win32"
      ? powershellCommand(LOG_SCRIPT)
      : options.platform === "darwin"
        ? [OSASCRIPT, "-l", "JavaScript", "-e", MAC_LOG_SCRIPT]
        : null;
  if (!command) return;
  const child = options.runner.spawn(command, {
    env: { ISOMUX_LOG: options.path, ISOMUX_LOG_OLD: options.oldPath },
  });
  pipeDone(child.stdin.end());
}
