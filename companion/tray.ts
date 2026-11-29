// The companion's icon in the notification area (Windows; the Mac companion
// puts the same protocol behind a menu bar helper). A helper child shows the
// icon and its menu; the companion sends it status lines and it sends back
// what the member picked. The helper is the member's stop control, so the
// companion does not run without it (onFailed).
//
// Protocol, one line each way:
// - companion -> helper: JSON {"tip": string, "lines": string[]} (the hover
//   text and the status lines at the top of the menu), or {"balloon": string}.
// - helper -> companion: "ready" once the icon shows, then "stop", "unpair"
//   or "open-log".
// The helper exits on end of stdin, and removes its icon first.
import { plainLine } from "./core";
import {
  pipeDone,
  powershellCommand,
  type UiProcess,
  type UiRunner,
} from "./ui-runner";

export type TrayCommand = "stop" | "unpair" | "open-log";

export interface TrayStatus {
  // Hover text.
  tip: string;
  // Status lines at the top of the menu.
  lines: string[];
}

export type TrayMessage = { status: TrayStatus } | { balloon: string };

export interface TrayState {
  origin: string;
  connection: "connecting" | "connected";
  // Agents that used an app in the last ACTIVE_MS (createActivity).
  activity: { agent: string; app: string }[];
}

// Platform-neutral: the text of the hover tip and the status lines, control
// characters replaced.
export function trayStatus(state: TrayState): TrayStatus {
  const connected = state.connection === "connected";
  return {
    tip: connected
      ? "Isomux companion: connected"
      : "Isomux companion: connecting",
    lines: [
      `Paired with ${plainLine(state.origin)}`,
      connected ? "Connected to the office" : "Connecting to the office...",
      ...(state.activity.length
        ? state.activity.map(
            (a) => `${plainLine(a.agent)} uses ${plainLine(a.app)}`,
          )
        : ["No agent uses an app now"]),
    ],
  };
}

// NotifyIcon.Text throws above 63 UTF-16 units on .NET Framework.
export const WINDOWS_TIP_MAX = 63;

// One protocol line (no line break) for the Windows helper: the tip cut to
// WINDOWS_TIP_MAX, and "&" doubled in menu lines (ToolStrip mnemonics), not
// in the tip or a balloon.
export function encodeWindowsTray(message: TrayMessage): string {
  if ("balloon" in message) return JSON.stringify({ balloon: message.balloon });
  let tip = message.status.tip;
  if (tip.length > WINDOWS_TIP_MAX) {
    tip = tip.slice(0, WINDOWS_TIP_MAX);
    // Not half a character.
    if (/[\uD800-\uDBFF]$/.test(tip)) tip = tip.slice(0, -1);
  }
  return JSON.stringify({
    tip,
    lines: message.status.lines.map((line) => line.replaceAll("&", "&&")),
  });
}

// The Windows helper: a NotifyIcon with its menu. Status lines and balloons
// come on stdin as JSON data; nothing is interpolated into this text. It
// reads stdin without blocking the window thread (a StreamReader task that a
// timer checks), and on the end of stdin it removes the icon and exits. The
// icon is a PNG in $env:ISOMUX_ICON (the runner sets it).
export const TRAY_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
function Send($line) { [Console]::Out.WriteLine($line); [Console]::Out.Flush() }
$png = [Convert]::FromBase64String([string]$env:ISOMUX_ICON)
$bitmap = New-Object System.Drawing.Bitmap((New-Object System.IO.MemoryStream(,$png)))
$icon = New-Object System.Windows.Forms.NotifyIcon
$icon.Icon = [System.Drawing.Icon]::FromHandle($bitmap.GetHicon())
$icon.Text = 'Isomux companion'
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$menu.ShowImageMargin = $false
$script:status = @()
function Set-Status($lines) {
  foreach ($old in $script:status) { $menu.Items.Remove($old); $old.Dispose() }
  $script:status = @()
  $n = 0
  foreach ($line in $lines) {
    $item = New-Object System.Windows.Forms.ToolStripMenuItem
    $item.Text = [string]$line
    $item.Enabled = $false
    $menu.Items.Insert($n, $item)
    $script:status += $item
    $n++
  }
}
function Add-Pick($text, $command) {
  $item = New-Object System.Windows.Forms.ToolStripMenuItem
  $item.Text = $text
  $item.Tag = $command
  $item.Add_Click({ param($s, $e) Send $s.Tag })
  [void]$menu.Items.Add($item)
}
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
Add-Pick 'Open activity log' 'open-log'
Add-Pick 'Stop agent use' 'stop'
$unpair = New-Object System.Windows.Forms.ToolStripMenuItem
$unpair.Text = 'Unpair this computer...'
$unpair.Add_Click({
  $answer = [System.Windows.Forms.MessageBox]::Show('Unpair this computer? Agents can no longer use it, and the companion forgets every app you allowed.', 'Isomux companion', 'YesNo', 'Warning', 'Button2')
  if ($answer -eq 'Yes') { Send 'unpair' }
})
[void]$menu.Items.Add($unpair)
$icon.ContextMenuStrip = $menu
# A left click opens the same menu.
$showMenu = [System.Windows.Forms.NotifyIcon].GetMethod('ShowContextMenu', [System.Reflection.BindingFlags]'Instance,NonPublic')
$icon.Add_MouseClick({ param($s, $e) if ($e.Button -eq 'Left') { $showMenu.Invoke($icon, $null) } })
$stdin = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), (New-Object System.Text.UTF8Encoding($false)))
$script:pending = $stdin.ReadLineAsync()
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 200
$timer.Add_Tick({
  while ($script:pending.IsCompleted) {
    $line = $null
    try { $line = $script:pending.Result } catch { }
    if ($null -eq $line) {
      $timer.Stop()
      $icon.Visible = $false
      $icon.Dispose()
      [System.Windows.Forms.Application]::Exit()
      return
    }
    try {
      $m = $line | ConvertFrom-Json
      if ($null -ne $m.balloon) { $icon.ShowBalloonTip(10000, 'Isomux companion', [string]$m.balloon, 'Info') }
      if ($null -ne $m.tip) { $icon.Text = [string]$m.tip; Set-Status $m.lines }
    } catch { }
    $script:pending = $stdin.ReadLineAsync()
  }
})
$icon.Visible = $true
$timer.Start()
Send 'ready'
[System.Windows.Forms.Application]::Run()
`;

// Starts of the helper that fail in a row (it exits before "ready", or
// cannot start) before the tray gives up.
export const MAX_TRAY_FAILURES = 5;
// Cap of the delay before the helper starts again.
export const MAX_TRAY_RESTART_MS = 30_000;

export interface TrayOptions {
  platform: NodeJS.Platform;
  runner: UiRunner;
  // Tests only: the helper command; it speaks the protocol above. Off
  // Windows with no command, the tray does nothing.
  command?: string[];
  // Tests only: the first restart delay (doubles up to MAX_TRAY_RESTART_MS).
  restartMs?: number;
  onCommand(command: TrayCommand): void;
  // The helper could not start the first time, or failed MAX_TRAY_FAILURES
  // times in a row: the member has no stop control, so the companion stops.
  onFailed(): void;
}

export interface Tray {
  // Sent now, and again after each restart of the helper.
  update(status: TrayStatus): void;
  balloon(text: string): void;
  // Ends the helper's stdin and waits for it to exit (bounded), so the icon
  // is gone.
  close(): Promise<void>;
}

// How long close() waits for the helper to remove its icon and exit before
// it kills it.
const CLOSE_WAIT_MS = 2000;

const COMMANDS: readonly TrayCommand[] = ["stop", "unpair", "open-log"];

export function createTray(options: TrayOptions): Tray {
  const command =
    options.command ??
    (options.platform === "win32" ? powershellCommand(TRAY_SCRIPT) : null);
  if (!command)
    return { update() {}, balloon() {}, close: () => Promise.resolve() };
  const restartMs = options.restartMs ?? 1000;
  let current: UiProcess | undefined;
  let shown = false;
  let everShown = false;
  let failures = 0;
  let closed = false;
  let restartTimer: ReturnType<typeof setTimeout> | undefined;
  let last: TrayStatus | undefined;
  const balloons: string[] = [];

  const send = (message: TrayMessage) => {
    if (!current || !shown) return false;
    try {
      pipeDone(current.stdin.write(encodeWindowsTray(message) + "\n"));
      pipeDone(current.stdin.flush());
      return true;
    } catch {
      return false;
    }
  };

  const fail = () => {
    if (closed) return;
    closed = true;
    try {
      options.onFailed();
    } catch {
      // nothing left to tell
    }
  };

  // A start that never showed the icon.
  const failedStart = () => {
    failures++;
    if (!everShown || failures >= MAX_TRAY_FAILURES) fail();
    else schedule();
  };

  const schedule = () => {
    if (closed) return;
    const delay = Math.min(
      restartMs * 2 ** Math.max(failures - 1, 0),
      MAX_TRAY_RESTART_MS,
    );
    restartTimer = setTimeout(start, delay);
  };

  const onLine = (line: string) => {
    if (line === "ready") {
      if (shown) return;
      shown = true;
      everShown = true;
      failures = 0;
      if (last) send({ status: last });
      while (balloons.length && send({ balloon: balloons[0] }))
        balloons.shift();
      return;
    }
    if (!COMMANDS.includes(line as TrayCommand)) return;
    try {
      options.onCommand(line as TrayCommand);
    } catch {
      // One pick that fails does not end the menu.
    }
  };

  const read = async (child: UiProcess) => {
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for await (const chunk of child.stdout) {
        buffer += decoder.decode(chunk, { stream: true });
        let end: number;
        while ((end = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, end).trim();
          buffer = buffer.slice(end + 1);
          if (current === child) onLine(line);
        }
      }
    } catch {
      // The helper is gone; its exit decides what follows.
    }
  };

  function start() {
    if (closed) return;
    let child: UiProcess;
    try {
      // The runner gives it the icon in ISOMUX_ICON.
      child = options.runner.spawn(command!);
    } catch {
      current = undefined;
      failedStart();
      return;
    }
    current = child;
    shown = false;
    const reading = read(child);
    void child.exited.then(async () => {
      await reading;
      if (current !== child) return;
      current = undefined;
      if (closed) return;
      if (shown) {
        shown = false;
        schedule();
      } else failedStart();
    });
  }

  // A failure at the first start reaches onFailed after createTray returns.
  queueMicrotask(start);

  return {
    update(status) {
      last = status;
      send({ status });
    },
    balloon(text) {
      if (!send({ balloon: text })) balloons.push(text);
    },
    async close() {
      closed = true;
      clearTimeout(restartTimer);
      const child = current;
      current = undefined;
      if (!child) return;
      try {
        pipeDone(child.stdin.end());
      } catch {
        // already gone
      }
      const exited = await Promise.race([
        child.exited.then(() => true),
        Bun.sleep(CLOSE_WAIT_MS).then(() => false),
      ]);
      if (!exited) {
        child.kill("SIGKILL");
        await child.exited;
      }
    },
  };
}
