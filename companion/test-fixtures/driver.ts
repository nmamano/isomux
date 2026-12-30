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
  // What successive get_window_state reads of this window see, one entry per
  // read, the last one repeated: the app's view changing between reads (a
  // scroll). Overrides `elements` and adds structuredContent.observations
  // (the display-only rows), the read's degraded reason, or an error.
  reads?: FakeRead[];
}

export interface FakeRead {
  elements?: Record<string, unknown>[];
  observations?: Record<string, unknown>[];
  degraded?: string;
  error?: boolean;
  // The screenshot this read delivers (base64 PNG), instead of the window's.
  png?: string;
  // This read delivers no screenshot (Screen Recording off).
  noScreenshot?: boolean;
}

// What launch_app answers. The driver picks the windows by process, so they can
// be of another app than the one started. On Windows it answers an error when
// a dialog blocks the launch.
export interface FakeLaunch {
  windows?: { window_id: number; title: string }[];
  error?: string;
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
  "drag",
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
  // timeoutMs: how long the caller waits for this call (McpClient's limit).
  const calls: {
    name: string;
    args: Record<string, unknown>;
    timeoutMs?: number;
  }[] = [];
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
  // Set by a test before `open`, through setLaunch.
  let launch: FakeLaunch = {};
  return {
    calls,
    setLaunch: (next: FakeLaunch) => void (launch = next),
    inputCalls: () => calls.filter((c) => INPUT_TOOLS.has(c.name)),
    async call(
      name: string,
      args: Record<string, unknown>,
      timeoutMs?: number,
    ): Promise<ToolResult> {
      calls.push({
        name,
        args: structuredClone(args),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      });
      if (name === "get_window_state") {
        const w = windows.get(Number(args.window_id));
        if (!w || w.pid !== args.pid)
          return {
            isError: true,
            text: `window_id ${String(args.window_id)} belongs to another pid.`,
            images: [],
          };
        const read = w.reads?.length
          ? w.reads.length > 1
            ? w.reads.shift()!
            : w.reads[0]
          : undefined;
        if (read?.error)
          return {
            isError: true,
            text: "The window's accessibility tree could not be read.",
            images: [],
          };
        const id = "s" + (++snapshot).toString(16).padStart(8, "0");
        const format = args.tree_format ?? "markdown";
        const structuredRows = format === "both" || format === "elements";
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
            ...(structuredRows
              ? {
                  // Each read's tokens carry its own snapshot id.
                  elements: structuredClone(
                    read?.elements ?? w.elements ?? [],
                  ).map((e) =>
                    typeof e.element_index === "number"
                      ? { ...e, element_token: `${id}:${e.element_index}` }
                      : e,
                  ),
                }
              : {}),
            ...(structuredRows && read?.observations
              ? { observations: structuredClone(read.observations) }
              : {}),
            ...(read?.degraded
              ? { degraded: true, degraded_reason: read.degraded }
              : {}),
          }),
          images:
            args.include_screenshot === false || read?.noScreenshot
              ? []
              : [
                  {
                    mimeType: "image/png",
                    data: read?.png ?? w.png ?? PNG_BASE64,
                  },
                ],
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
      if (name === "launch_app") {
        const { windows: shown = [], error } = launch;
        if (error) return { isError: true, text: error, images: [] };
        // The real text (0.85.0, Windows and Mac) repeats every title.
        const lines = shown.map(
          (w) => `- "${w.title}" [window_id: ${w.window_id}]`,
        );
        return ok(
          [
            "Launched (pid 4242) in background.",
            ...(shown.length
              ? [
                  "",
                  "Windows:",
                  ...lines,
                  "→ Call get_window_state(pid: 4242, window_id) to inspect.",
                ]
              : []),
          ].join("\n"),
          { pid: 4242, windows: shown },
        );
      }
      return ok("Sent, effect not verified.");
    },
  };
}
