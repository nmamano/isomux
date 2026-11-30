// A fake Cua Driver for companion tests. Its answers copy the text shapes the
// real 0.68.0 Windows build gave in the experiment of 2026-11-28
// (get_window_state header and rows, list_windows records); it decides
// nothing, it only records the calls it got.
import type { ToolResult } from "../mcp";

export interface FakeWindow {
  pid: number;
  title: string;
  // Tree rows as the driver prints them, without the snapshot header.
  rows: string[];
  // The delivered screenshot (base64 PNG); PNG_BASE64 when not given.
  png?: string;
  // structuredContent.elements, given only for tree_format "elements" or
  // "both", as the 0.68.0 driver does: {element_index, frame (screen
  // coordinates, points on a Mac), screenshot_frame (pixels of the delivered
  // screenshot)} (element_frame.rs).
  elements?: Record<string, unknown>[];
}

// The 8-byte PNG signature plus a little body: enough to be "a PNG".
export const PNG_BASE64 = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
]).toString("base64");

export const INPUT_TOOLS = new Set([
  "click",
  "double_click",
  "right_click",
  "type_text",
  "set_value",
  "press_key",
  "hotkey",
  "scroll",
  "launch_app",
]);

// list_apps records in the shape Cua Driver 0.68.0 gave on Windows
// (read-only probe on Nil's PC, 2026-11-28, reported by Isomux Worker 2).
export const INSTALLED_APPS: Record<string, unknown>[] = [
  {
    kind: "uwp",
    bundle_id: "Microsoft.WindowsCalculator_8wekyb3d8bbwe",
    launch_path:
      "shell:appsFolder\\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App",
    name: "Windows Calculator",
    running: false,
    pid: 0,
  },
  {
    kind: "desktop",
    bundle_id: "C:\\Windows\\System32\\charmap.exe",
    launch_path: "C:\\Windows\\System32\\charmap.exe",
    name: "Character Map",
    running: false,
    pid: 0,
  },
];

export function fakeDriver(
  windows: Map<number, FakeWindow>,
  installed: Record<string, unknown>[] = [],
) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  let snapshot = 0;
  const ok = (
    text: string,
    structured?: Record<string, unknown>,
  ): ToolResult => ({
    isError: false,
    text,
    structured,
    images: [],
  });
  return {
    calls,
    inputCalls: () => calls.filter((c) => INPUT_TOOLS.has(c.name)),
    async call(
      name: string,
      args: Record<string, unknown>,
    ): Promise<ToolResult> {
      calls.push({ name, args: structuredClone(args) });
      if (name === "get_window_state") {
        const w = windows.get(Number(args.window_id));
        if (!w || w.pid !== args.pid)
          return {
            isError: true,
            text: `window_id ${String(args.window_id)} belongs to another pid.`,
            images: [],
          };
        const id = "s" + (++snapshot).toString(16).padStart(8, "0");
        const format = args.tree_format ?? "markdown";
        const text = [
          `window_id=${String(args.window_id)} pid=${w.pid} elements=${w.rows.length} snapshot_id=${id} ui_tree_revision=1`,
          // The driver prints the token hint only for the markdown format.
          ...(format === "both"
            ? []
            : [`element_token for row [N] = ${id}:N (row [1] is "${id}:1")`]),
          "",
          `- Window "${w.title}"`,
          ...w.rows.map((r) => "  - " + r),
        ].join("\n");
        return {
          ...ok(text, {
            snapshot_id: id,
            window_id: args.window_id,
            pid: w.pid,
            ...(format === "both" || format === "elements"
              ? { elements: structuredClone(w.elements ?? []) }
              : {}),
          }),
          images:
            args.include_screenshot === false
              ? []
              : [{ mimeType: "image/png", data: w.png ?? PNG_BASE64 }],
        };
      }
      if (name === "list_windows") {
        const records = [...windows].map(([window_id, w]) => ({
          window_id,
          pid: w.pid,
          app_name: w.title,
          title: w.title,
        }));
        return ok(
          records
            .map(
              (r) => `- "${r.title}" [window_id: ${r.window_id}] pid ${r.pid}`,
            )
            .join("\n"),
          { windows: records },
        );
      }
      if (name === "list_apps")
        return ok(`${installed.length} apps`, { apps: installed });
      if (name === "launch_app")
        return ok("Launched (pid 4242) in background.", {
          pid: 4242,
          windows: [],
        });
      return ok("Sent, effect not verified.");
    },
  };
}
