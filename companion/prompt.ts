// The first-use prompt on the member's screen, in a child process so the
// companion keeps answering pings and other calls while it waits. The agent
// and app names reach the child only in environment variables; the script
// text is fixed.
import type { ComputerAgent } from "../shared/computer-protocol";
import { plainLine, type PromptAnswer } from "./core";
import { reachesWholeComputer, type AppIdentity } from "./grants";
import {
  FORM_PRELUDE,
  createUiRunner,
  pipeDone,
  powershellCommand,
  type UiRunner,
} from "./ui-runner";

// A WinForms dialog with three named buttons. It reads the names from
// $env:ISOMUX_AGENT and $env:ISOMUX_APP as data; nothing is interpolated
// into this text. $env:ISOMUX_WHOLE = '1' adds the whole-computer line.
// It stays until the member clicks; closing it is Deny.
export const WINDOWS_PROMPT_SCRIPT = `${FORM_PRELUDE}
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$script:answer = 'deny'
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Isomux'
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
$label = New-Object System.Windows.Forms.Label
$label.AutoSize = $true
$label.UseMnemonic = $false
$label.MaximumSize = New-Object System.Drawing.Size(460, 0)
$label.Font = New-Object System.Drawing.Font('Segoe UI', 11)
$label.Text = 'Agent ' + [string]$env:ISOMUX_AGENT + ' wants to use ' + [string]$env:ISOMUX_APP + ' on this computer.'
$panel.Controls.Add($label)
$hint = New-Object System.Windows.Forms.Label
$hint.AutoSize = $true
$hint.UseMnemonic = $false
$hint.MaximumSize = New-Object System.Drawing.Size(460, 0)
$hint.Text = 'The agent can read this app''s windows, and click and type in them.'
$panel.Controls.Add($hint)
if ($env:ISOMUX_WHOLE -eq '1') {
  $whole = New-Object System.Windows.Forms.Label
  $whole.AutoSize = $true
  $whole.UseMnemonic = $false
  $whole.MaximumSize = New-Object System.Drawing.Size(460, 0)
  $whole.Font = New-Object System.Drawing.Font('Segoe UI', 9, [System.Drawing.FontStyle]::Bold)
  $whole.Text = 'With this app, the agent can also use every other app and file on this computer.'
  $panel.Controls.Add($whole)
}
$buttons = New-Object System.Windows.Forms.FlowLayoutPanel
$buttons.AutoSize = $true
function Add-Answer($text, $value) {
  $b = New-Object System.Windows.Forms.Button
  $b.Text = $text
  $b.AutoSize = $true
  $b.UseMnemonic = $false
  $b.Tag = $value
  $b.Add_Click({ param($s, $e) $script:answer = $s.Tag; $form.Close() })
  $buttons.Controls.Add($b)
  return $b
}
$null = Add-Answer 'Allow until restart' 'session'
$null = Add-Answer 'Always allow' 'always'
$deny = Add-Answer 'Deny' 'deny'
$form.CancelButton = $deny
$form.AcceptButton = $deny
$panel.Controls.Add($buttons)
$form.Controls.Add($panel)
$form.Add_Shown({ $deny.Focus() })
Show-IsomuxForm $form
[void]$form.ShowDialog()
[Console]::Out.WriteLine($script:answer)
`;

// Mac: a plain `display dialog` run by /usr/bin/osascript, with no `tell`
// block, so the dialog is a window of the osascript child itself (the pid
// rule in core.ts refuses it). It reads the names with `system attribute`
// as data; the script maps the button to session, always or deny. It has
// no time limit: `with timeout` keeps an Apple event timeout (2 minutes by
// default) from ending a dialog the member has not answered yet as deny.
export const MAC_PROMPT_SCRIPT = `set agentName to system attribute "ISOMUX_AGENT"
set appName to system attribute "ISOMUX_APP"
set msg to "Agent " & agentName & " wants to use " & appName & " on this computer." & return & return & "The agent can read this app's windows, and click and type in them."
if (system attribute "ISOMUX_WHOLE") is "1" then set msg to msg & return & return & "With this app, the agent can also use every other app and file on this computer."
try
  with timeout of 31536000 seconds
    set r to display dialog msg with title "Isomux" buttons {"Deny", "Always allow", "Allow until restart"} default button "Deny" cancel button "Deny"
  end timeout
on error
  return "deny"
end try
set b to button returned of r
if b is "Always allow" then return "always"
if b is "Allow until restart" then return "session"
return "deny"
`;

export function macCommand(): string[] {
  return ["/usr/bin/osascript", "-e", MAC_PROMPT_SCRIPT];
}

const ANSWERS: readonly PromptAnswer[] = ["session", "always", "deny"];

export function createPrompt(options: {
  platform: NodeJS.Platform;
  // Tests only: the command that shows the prompt; it reads ISOMUX_AGENT and
  // ISOMUX_APP and prints session, always or deny.
  command?: string[];
  // Starts the prompt window (main.ts passes the companion's one runner, so
  // the prompt counts as the companion's own window while it shows).
  runner?: UiRunner;
}): (
  agent: ComputerAgent,
  app: AppIdentity,
  signal?: AbortSignal,
) => Promise<PromptAnswer> {
  const command =
    options.command ??
    (options.platform === "win32"
      ? powershellCommand(WINDOWS_PROMPT_SCRIPT)
      : options.platform === "darwin"
        ? macCommand()
        : undefined);
  const runner = options.runner ?? createUiRunner();
  return async (agent, app, signal) => {
    // No way to ask on this computer: nobody can allow it. Answered on the
    // card already: nothing to show.
    if (!command || signal?.aborted) return "deny";
    try {
      const child = runner.spawn(command, {
        env: {
          // One line each: a line break would let a name push the app out
          // of view.
          ISOMUX_AGENT: plainLine(agent.name),
          ISOMUX_APP: plainLine(app.name || app.exeName),
          // Always set, so the companion's own environment never decides.
          ISOMUX_WHOLE: reachesWholeComputer(app) ? "1" : "",
        },
      });
      pipeDone(child.stdin.end());
      // The member answered on the card: the window closes.
      signal?.addEventListener("abort", () => child.kill(), { once: true });
      // No time limit: the prompt ends when the member answers or closes
      // it, or when the companion exits (runner.killAll).
      const output = new Response(child.stdout).text();
      await child.exited;
      if (child.exitCode !== 0) return "deny";
      const answer = (await output).trim() as PromptAnswer;
      return ANSWERS.includes(answer) ? answer : "deny";
    } catch {
      return "deny";
    }
  };
}
