// What `open` answers, from the driver's launch_app result.
import type { ComputerResult } from "../shared/computer-protocol";
import { appKey, type AppIdentity } from "./grants";
import type { ToolResult } from "./mcp";

const NO_WINDOW =
  "No window of this app found. Check apps: the window can open later, or be listed under another app.";
const NO_WINDOW_WIN32 =
  " The app may wait for a Windows administrator prompt: ask the member to look at the computer.";
export const OPEN_BLOCKED =
  "The app did not start in time. Windows may wait for an answer at the computer, such as an administrator prompt: ask the member to look, then check apps.";

// Windows: a dialog, such as the administrator prompt, held the launch. The
// driver (0.85.0) gives no code for it, and its text blames the file type.
export const launchBlocked = (launched: ToolResult) =>
  launched.isError && launched.text.includes("blocking shell dialog");

// Only windows of the opened app. The driver picks them by process: a child
// of the app, or a process whose old parent had the same pid, can be another
// app. It is compared by app, because an app can show its window from another
// process. The driver's own text repeats every title, so it is never used.
export async function openedWindows(
  launched: ToolResult,
  opened: AppIdentity,
  windowApp: (window: unknown) => Promise<{ identity: AppIdentity } | null>,
  win32: boolean,
): Promise<Pick<Extract<ComputerResult, { ok: true }>, "windows" | "detail">> {
  const records = Array.isArray(launched.structured?.windows)
    ? (launched.structured.windows as Record<string, unknown>[])
    : [];
  const key = appKey(opened);
  const owners = await Promise.all(records.map((r) => windowApp(r.window_id)));
  const windows = records
    .filter((_, i) => owners[i] && appKey(owners[i].identity) === key)
    .map((r) => ({
      window: r.window_id as number,
      title: typeof r.title === "string" ? r.title.slice(0, 200) : "",
    }));
  if (windows.length) return { windows };
  return { windows, detail: NO_WINDOW + (win32 ? NO_WINDOW_WIN32 : "") };
}
