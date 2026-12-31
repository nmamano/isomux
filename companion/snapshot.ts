// What the companion keeps of a get_window_state read: its rows, their places
// and roles, and the texts and rectangles made from them.
import type { ToolResult } from "./mcp";
import { pngSize, type PixelRect } from "./png-crop";
import { PAGE_MIN, type ShownPage } from "./web-pages";
import type { ScreenRect } from "./windows-desktop";

// Each row of a snapshot, with its rectangle in pixels of that read's
// screenshot when the driver gave one, and whether that read took a
// screenshot (without one, the rectangles point to pixels that do not exist).
export type Snapshot = {
  window: number;
  rows: Map<number, PixelRect | undefined>;
  // A larger read: the rows the agent got of it. Only those have an id.
  given?: Set<number>;
  screenshot: boolean;
  // Each row's role and place in screen points, from the structured
  // elements: a select finds its dropdown again by them. centre: of its
  // frame, also in screen points.
  kinds?: Map<
    number,
    {
      role: string;
      at?: { x: number; y: number };
      centre?: { x: number; y: number };
      // Its whole frame, in screen points, also the part that does not show.
      frame?: PixelRect;
      // Windows: it has UI Automation's scroll pattern.
      scrolls?: boolean;
      // The row it is in.
      parent?: number;
      // Mac: it is in a web page.
      web?: boolean;
      // A field's text, and whether it is a password field (the driver gives
      // no text for those).
      value?: string;
      password?: boolean;
      // Other rows or texts are in it: Chrome shows those of a rich editor
      // and hides those of an input or a textarea.
      inside?: boolean;
    }
  >;
  // Windows, a Chromium window: the web pages it showed.
  shown?: ShownPage[];
  // The window's place at that read, in screen points. None for a minimized
  // window: its rectangle says nothing.
  bounds?: PixelRect;
  // Windows. The size of that read's screenshot.
  size?: { width: number; height: number };
  // Windows, a popup: its place at that read.
  popup?: ScreenRect;
  // Windows: the rows that lay in an open popup of the app at that read
  // (Chrome has the rows of its login list in the main window's tree too).
  inPopup?: Set<number>;
};

// Mac: Chrome makes two rows for each entry of its saved-login list, one in
// the other, with the same place and maybe other text. Only the outer one
// takes a click; the inner one ignores it and answers ok.
export const LIST_ROW_ROLE = "AXStaticText";

// The outermost row of a text row that is in other text rows.
export function outerRow(
  kinds: NonNullable<Snapshot["kinds"]>,
  row: number,
): number {
  if (kinds.get(row)?.role !== LIST_ROW_ROLE) return row;
  for (;;) {
    const parent = kinds.get(row)?.parent;
    // A parent comes before its rows.
    if (
      parent === undefined ||
      parent >= row ||
      kinds.get(parent)?.role !== LIST_ROW_ROLE
    )
      return row;
    row = parent;
  }
}

// Whether a row is the outer row of such a list entry.
export const isListRow = (kinds: NonNullable<Snapshot["kinds"]>, row: number) =>
  kinds.get(row)?.role === LIST_ROW_ROLE &&
  [...kinds.values()].some((k) => k.parent === row && k.role === LIST_ROW_ROLE);

// The deepest row at a pixel of the read's screenshot: rows are in tree
// order.
export function rowAt(
  rows: Snapshot["rows"],
  p: { x: number; y: number },
): number | undefined {
  let found: number | undefined;
  for (const [row, r] of rows)
    if (r && p.x >= r.x && p.y >= r.y && p.x < r.x + r.w && p.y < r.y + r.h)
      found = row;
  return found;
}

// The centre of a row's frame, in pixels of its read's screenshot. inside:
// whether it is in that image (kept); undefined when the image is no longer
// kept.
export function pictureCentre(
  read: Snapshot | undefined,
  row: number,
  kept: string | undefined,
): { x: number; y: number; inside: boolean | undefined } | undefined {
  const frame = read?.screenshot ? read.rows.get(row) : undefined;
  if (!frame) return undefined;
  const x = frame.x + frame.w / 2;
  const y = frame.y + frame.h / 2;
  const size = kept ? pngSize(kept) : undefined;
  const inside =
    x < 0 || y < 0 ? false : size && x < size.width && y < size.height;
  return { x, y, inside };
}

// The rows of a get_window_state read: the indexes of its markdown tree
// ("[N] Role ..." lines), and each one's `screenshot_frame` from the
// structured elements (tree_format "both"). That frame is in pixels of the
// delivered screenshot, so the Retina scale and any downsizing are already
// in it; `frame` is in screen points and is not used.
// Each row's role, its place in screen points (`frame`) and its text, from
// the structured elements of a read.
export function parseKinds(result: ToolResult): NonNullable<Snapshot["kinds"]> {
  const kinds: NonNullable<Snapshot["kinds"]> = new Map();
  const elements = result.structured?.elements;
  for (const e of Array.isArray(elements)
    ? (elements as Record<string, unknown>[])
    : []) {
    const index = e?.element_index;
    if (typeof index !== "number" || typeof e.role !== "string") continue;
    const f = e.frame as Record<string, unknown> | undefined;
    const n = (v: unknown): v is number =>
      typeof v === "number" && Number.isFinite(v);
    kinds.set(index, {
      role: e.role,
      ...(f && n(f.x) && n(f.y) ? { at: { x: f.x, y: f.y } } : {}),
      ...(f && n(f.x) && n(f.y) && n(f.w) && n(f.h)
        ? {
            centre: { x: f.x + f.w / 2, y: f.y + f.h / 2 },
            frame: { x: f.x, y: f.y, w: f.w, h: f.h },
          }
        : {}),
      ...(Array.isArray(e.actions) && e.actions.includes("scroll")
        ? { scrolls: true }
        : {}),
      ...(typeof e.parent_index === "number" ? { parent: e.parent_index } : {}),
      ...(e.in_web_content === true ? { web: true } : {}),
      ...(typeof e.value === "string" ? { value: e.value } : {}),
      ...(e.is_password === true ? { password: true } : {}),
    });
  }
  const texts = result.structured?.observations;
  for (const parent of [
    ...[...kinds.values()].map((k) => k.parent),
    ...(Array.isArray(texts) ? (texts as Record<string, unknown>[]) : []).map(
      (o) => o?.parent_index,
    ),
  ]) {
    const kind = kinds.get(parent as number);
    if (kind) kind.inside = true;
  }
  return kinds;
}

// The window's place in a read (see Snapshot.bounds).
export function windowBounds(result: ToolResult): PixelRect | undefined {
  const b = result.structured?.window_bounds as
    Record<string, unknown> | undefined;
  const n = (v: unknown): v is number =>
    typeof v === "number" && Number.isFinite(v);
  return b &&
    n(b.x) &&
    n(b.y) &&
    n(b.width) &&
    n(b.height) &&
    b.height >= PAGE_MIN
    ? { x: b.x, y: b.y, w: b.width, h: b.height }
    : undefined;
}

export function parseRows(result: ToolResult): Snapshot["rows"] {
  const rows: Snapshot["rows"] = new Map();
  for (const line of result.text.split("\n")) {
    const m = /^\s*(?:-\s*)?\[(\d+)\]\s/.exec(line);
    if (m) rows.set(Number(m[1]), undefined);
  }
  const elements = result.structured?.elements;
  for (const e of Array.isArray(elements)
    ? (elements as Record<string, unknown>[])
    : []) {
    const index = e?.element_index;
    if (typeof index !== "number" || !rows.has(index)) continue;
    const f = e.screenshot_frame as Record<string, unknown> | undefined;
    const n = (v: unknown) => typeof v === "number" && Number.isFinite(v);
    if (f && n(f.x) && n(f.y) && n(f.w) && n(f.h))
      rows.set(index, {
        x: f.x as number,
        y: f.y as number,
        w: f.w as number,
        h: f.h as number,
      });
  }
  return rows;
}

// The markdown tree with "frame=x,y,w,h" right after the "[N]" of each row
// that has a position, in whole pixels of the read's screenshot (the space
// of click x,y). Right after [N], so the companion's value comes before any
// app text, which can itself contain "frame=". Other lines stay as they are.
export function withFrames(tree: string, rows: Snapshot["rows"]): string {
  return tree
    .split("\n")
    .map((line) => {
      const m = /^(\s*(?:-\s*)?\[(\d+)\])(\s)/.exec(line);
      const frame = m ? rows.get(Number(m[2])) : undefined;
      if (!m || !frame) return line;
      const r = wholePixels(frame);
      return `${m[1]} frame=${r.x},${r.y},${r.w},${r.h}${line.slice(m[1].length)}`;
    })
    .join("\n");
}

// A rectangle grown to whole pixels: its edges are rounded outward, so the
// crop never cuts off part of the element.
export function wholePixels(r: PixelRect): PixelRect {
  const x = Math.floor(r.x);
  const y = Math.floor(r.y);
  return { x, y, w: Math.ceil(r.x + r.w) - x, h: Math.ceil(r.y + r.h) - y };
}

// True when rect has at least one pixel of the image in it.
export function meetsImage(png: string, r: PixelRect): boolean {
  const size = pngSize(png);
  return (
    !size ||
    (r.w > 0 &&
      r.h > 0 &&
      r.x < size.width &&
      r.y < size.height &&
      r.x + r.w > 0 &&
      r.y + r.h > 0)
  );
}

export function snapshotId(result: ToolResult): string | undefined {
  const s = result.structured?.snapshot_id;
  if (typeof s === "string" && /^s[0-9a-f]{8}$/.test(s)) return s;
  return /snapshot_id=(s[0-9a-f]{8})\b/.exec(result.text)?.[1];
}
