// The terminal and the editor beside the chat (over it on a phone).
import { lazyComponent } from "../lazy-component.tsx";

// The terminal and editor libraries load when a panel first opens, not with
// the office.
export const TerminalPanel = lazyComponent(() =>
  import("./TerminalPanel.tsx").then((m) => m.TerminalPanel),
);
export const EditorPanel = lazyComponent(() =>
  import("./EditorPanel.tsx").then((m) => m.EditorPanel),
);

// Side panel size constraints. Mins below differ between terminal and editor
// because the editor's tab strip + line numbers need more horizontal room
// before content starts wrapping uselessly.
export const PANEL_MIN = { terminal: 300, editor: 380 } as const;
export const PANEL_MAX = { terminal: 1000, editor: 1200 } as const;
// The chat column always keeps at least this many pixels regardless of how
// far the member drags the panel. Window-resize clamping shrinks the panel
// rather than letting the chat dip below this floor.
export const CHAT_COLUMN_FLOOR = 300;

export function readPanelWidth(
  kind: "terminal" | "editor",
  fallback: number,
): number {
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(`isomux:panel-width:${kind}`);
    if (raw === null) return fallback;
    const n = parseInt(raw, 10);
    if (!Number.isFinite(n) || n <= 0) return fallback;
    return Math.max(PANEL_MIN[kind], Math.min(PANEL_MAX[kind], n));
  } catch {
    return fallback;
  }
}

export function writePanelWidth(
  kind: "terminal" | "editor",
  width: number,
): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(
      `isomux:panel-width:${kind}`,
      String(Math.round(width)),
    );
  } catch {}
}
