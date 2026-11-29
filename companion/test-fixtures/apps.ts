// App identities for companion tests, shaped as identity.ts resolves them on
// Windows.
import type { AppIdentity } from "../grants";

export const AFH = "C:\\Windows\\System32\\ApplicationFrameHost.exe";
export const desktop = (exePath: string, name = "App"): AppIdentity => ({
  exePath,
  exeName: exePath.split("\\").pop()!.toLowerCase(),
  name,
});
// A packaged app: its AUMID comes from its package identity (or from the
// ApplicationFrameHost window that hosts it), not from what a program sets.
export const packaged = (
  aumid: string,
  name: string,
  exePath = AFH,
): AppIdentity => ({ ...desktop(exePath, name), aumid, packaged: true });
export const calculator = packaged(
  "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App",
  "Calculator",
);
export const settings = packaged(
  "windows.immersivecontrolpanel_cw5n1h2txyewy!microsoft.windows.immersivecontrolpanel",
  "Settings",
);
export const photos = packaged(
  "Microsoft.Windows.Photos_8wekyb3d8bbwe!App",
  "Photos",
);
export const charmap = desktop(
  "C:\\Windows\\System32\\charmap.exe",
  "Character Map",
);
export const cmd = desktop("C:\\Windows\\System32\\cmd.exe", "Command Prompt");

// A Mac app, shaped as identity.ts resolves it: the app bundle around the
// process's executable, or the executable when it is in no bundle. Its
// exeName is the bundle folder's base name ("messages.app").
export const mac = (path: string, name = "App"): AppIdentity => ({
  exePath: path,
  exeName: path.split("/").pop()!.toLowerCase(),
  name,
});
export const messages = mac("/System/Applications/Messages.app", "Messages");
// The Mac list_apps record of Messages, as Cua Driver 0.68.0 gave it on
// Nil's MacBook (2026-11-29, Isomux Worker 3).
export const MAC_MESSAGES_RECORD: Record<string, unknown> = {
  kind: "desktop",
  bundle_id: "com.apple.MobileSMS",
  launch_path: "/System/Applications/Messages.app",
  name: "Messages",
  running: true,
  pid: 2315,
};
