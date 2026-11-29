// First run: asks the member for the pairing key from Integrations >
// Computer Use. On Windows and the Mac a dialog (the companion has no
// console or Terminal window); elsewhere a line on stdin, so dev runs still
// pair.
import {
  FORM_PRELUDE,
  pipeDone,
  powershellCommand,
  type UiRunner,
} from "./ui-runner";

// Returns the text the member entered, or null when they cancel. `error` is
// shown above the field (the last key did not parse); it reaches the dialog
// in the ISOMUX_ERROR environment variable.
export type PairDialog = (error?: string) => Promise<string | null>;

const INTRO =
  "Isomux companion: lets your Isomux agents use apps on this computer.";
const HOW =
  "In Isomux, open Integrations > Computer Use, select Create pairing key and copy the key.";

// The texts reach it in environment variables, as data. Pair prints the key
// and exits 0; Cancel or closing the window exits 1.
export const PAIR_SCRIPT = `${FORM_PRELUDE}
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$script:key = $null
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Isomux companion'
$form.TopMost = $true
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.AutoSize = $true
$form.AutoSizeMode = 'GrowAndShrink'
$form.Padding = New-Object System.Windows.Forms.Padding(12)
$panel = New-Object System.Windows.Forms.FlowLayoutPanel
$panel.FlowDirection = 'TopDown'
$panel.AutoSize = $true
function Add-Text($text, $big) {
  $l = New-Object System.Windows.Forms.Label
  $l.AutoSize = $true
  $l.UseMnemonic = $false
  $l.MaximumSize = New-Object System.Drawing.Size(460, 0)
  if ($big) { $l.Font = New-Object System.Drawing.Font('Segoe UI', 11) }
  $l.Text = $text
  $panel.Controls.Add($l)
  return $l
}
$null = Add-Text ([string]$env:ISOMUX_INTRO) $true
$null = Add-Text ([string]$env:ISOMUX_HOW) $false
if ([string]$env:ISOMUX_ERROR) {
  $e = Add-Text ([string]$env:ISOMUX_ERROR) $false
  $e.ForeColor = [System.Drawing.Color]::Firebrick
}
$null = Add-Text 'Pairing key' $false
$box = New-Object System.Windows.Forms.TextBox
$box.Width = 460
$panel.Controls.Add($box)
$buttons = New-Object System.Windows.Forms.FlowLayoutPanel
$buttons.AutoSize = $true
$pair = New-Object System.Windows.Forms.Button
$pair.Text = 'Pair'
$pair.AutoSize = $true
$pair.Add_Click({ $script:key = $box.Text; $form.Close() })
$cancel = New-Object System.Windows.Forms.Button
$cancel.Text = 'Cancel'
$cancel.AutoSize = $true
$cancel.Add_Click({ $form.Close() })
$buttons.Controls.Add($pair)
$buttons.Controls.Add($cancel)
$panel.Controls.Add($buttons)
$form.Controls.Add($panel)
$form.AcceptButton = $pair
$form.CancelButton = $cancel
$form.Add_Shown({ $form.Activate(); $box.Focus() })
Show-IsomuxForm $form
[void]$form.ShowDialog()
if ($null -eq $script:key) { exit 1 }
[Console]::Out.WriteLine($script:key)
`;

// Mac: a plain `display dialog` with a text field, run by /usr/bin/osascript
// (no `tell`, so the window is the osascript child's own). The texts come
// with `system attribute` as data. Pair prints the key; Cancel is an error
// (-128), so osascript exits 1.
export const MAC_PAIR_SCRIPT = `set msg to (system attribute "ISOMUX_INTRO") & return & return & (system attribute "ISOMUX_HOW")
set err to system attribute "ISOMUX_ERROR"
if err is not "" then set msg to err & return & return & msg
set r to display dialog msg with title "Isomux companion" default answer "" buttons {"Cancel", "Pair"} default button "Pair" cancel button "Cancel"
return text returned of r
`;

export function createPairDialog(options: {
  platform: NodeJS.Platform;
  runner: UiRunner;
  // Tests only: prints the key, or exits non-zero for Cancel.
  command?: string[];
}): PairDialog {
  const command =
    options.command ??
    (options.platform === "win32"
      ? powershellCommand(PAIR_SCRIPT)
      : options.platform === "darwin"
        ? ["/usr/bin/osascript", "-e", MAC_PAIR_SCRIPT]
        : null);
  if (!command)
    return (error) => {
      console.log(error ?? `${INTRO}\n${HOW}`);
      return Promise.resolve(prompt("Paste the pairing key here:"));
    };
  return async (error) => {
    try {
      const child = options.runner.spawn(command, {
        env: {
          ISOMUX_INTRO: INTRO,
          ISOMUX_HOW: HOW,
          ISOMUX_ERROR: error ?? "",
        },
      });
      pipeDone(child.stdin.end());
      const [text, code] = await Promise.all([
        new Response(child.stdout).text(),
        child.exited,
      ]);
      return code === 0 ? text.trim() : null;
    } catch {
      return null;
    }
  };
}
