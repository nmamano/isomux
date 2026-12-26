// Whether a scroll moved the view (internal-docs/computer-use.md, Scroll
// check). The companion reads the window's tree before and after the scroll
// and compares the rows whose key (role, label, value) occurs once: such a
// row that shifted along the scroll axis, in the direction content moves,
// means the view moved and kept some content in view; a band of them
// replaced as a whole means it jumped past content.
import type { ToolResult } from "./mcp";

export type ScrollDirection = "up" | "down" | "left" | "right";

// One row of a tree read: an element or an observation (static text) of a
// get_window_state "elements" read. `frame` is in the read's screen space.
export interface ScrollRow {
  role: string;
  label: string;
  value: string;
  frame: { x: number; y: number; w: number; h: number };
  // Its number in the read, and the nearest row with a frame that it is in.
  index?: number;
  parent?: number;
}

// The rows that are in a row of the same read, at any depth.
export function rowsInside(rows: ScrollRow[], row: number): ScrollRow[] {
  const parents = new Map(rows.map((r) => [r.index, r.parent]));
  return rows.filter((r) => {
    let { parent } = r;
    // A row comes after the one it is in.
    while (parent !== undefined && parent > row) {
      const next = parents.get(parent);
      if (next === undefined || next >= parent) return false;
      parent = next;
    }
    return parent === row;
  });
}

// Points. A smaller difference between two reads is jitter, not a move.
const TOLERANCE = 2;
// Fewer replaced rows than this, with nothing shifted, is a change in place.
const JUMP_ROWS = 3;

const words = (v: unknown): string =>
  typeof v === "string"
    ? v
    : typeof v === "number" || typeof v === "boolean"
      ? String(v)
      : "";
const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

// The rows of a read, or undefined when the read cannot be compared (an
// error, a degraded read, no structured rows).
export function scrollRows(result: ToolResult): ScrollRow[] | undefined {
  const s = result.structured;
  if (result.isError || !s || s.degraded === true) return undefined;
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const raw = [...list(s.elements), ...list(s.observations)];
  const rows: ScrollRow[] = [];
  // The row that a row with no frame is in.
  const unplaced = new Map<number, unknown>();
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const e = r as Record<string, unknown>;
    const f = e.frame as Record<string, unknown> | undefined;
    if (!f || !finite(f.x) || !finite(f.y) || !finite(f.w) || !finite(f.h)) {
      if (finite(e.element_index))
        unplaced.set(e.element_index, e.parent_index);
      continue;
    }
    let parent = e.parent_index;
    while (finite(parent) && unplaced.has(parent)) {
      const next = unplaced.get(parent);
      // A row comes after the one it is in.
      parent = finite(next) && next < parent ? next : undefined;
    }
    rows.push({
      role: words(e.role),
      label: words(e.label),
      value: words(e.value),
      frame: { x: f.x, y: f.y, w: f.w, h: f.h },
      ...(finite(e.element_index) ? { index: e.element_index } : {}),
      ...(finite(parent) ? { parent } : {}),
    });
  }
  return rows.length ? rows : undefined;
}

// The same rows in the same places: the view did not change between two
// reads.
export function sameRows(a: ScrollRow[], b: ScrollRow[]): boolean {
  const seen = (rows: ScrollRow[]) =>
    JSON.stringify(rows.map((r) => [r.role, r.label, r.value, r.frame]));
  return seen(a) === seen(b);
}

const keyOf = (r: ScrollRow) => JSON.stringify([r.role, r.label, r.value]);

function byKey(rows: ScrollRow[]): Map<string, ScrollRow[]> {
  const map = new Map<string, ScrollRow[]>();
  for (const r of rows) {
    const list = map.get(keyOf(r));
    if (list) list.push(r);
    else map.set(keyOf(r), [r]);
  }
  return map;
}

// How far most rows went; of two such distances the larger one. A heading that
// sticks goes less far, and a row below an image that loaded goes elsewhere.
function usualShift(shifts: number[]): number {
  const alike = (d: number) =>
    shifts.filter((s) => Math.abs(s - d) < TOLERANCE).length;
  return shifts.reduce((best, d) => {
    const more = alike(d) - alike(best);
    return more > 0 || (more === 0 && d > best) ? d : best;
  });
}

// What a scroll did, from the rows before it and the settled rows after it.
// Undefined when the rows give no evidence either way.
export function scrollEffect(
  before: ScrollRow[],
  after: ScrollRow[],
  direction: ScrollDirection,
  // The length of the view on the scroll's axis, for a read that also has the
  // rows out of view: overlap is then a move of at most this.
  extent?: number,
): { moved: true; overlap: boolean } | { moved: false } | undefined {
  const vertical = direction === "up" || direction === "down";
  // Scrolling up or left moves content down or right: y or x grows.
  const sign = direction === "up" || direction === "left" ? 1 : -1;
  const later = byKey(after);
  let evidence = 0;
  const shifts: number[] = [];
  const gone: ScrollRow[] = [];
  const kept: ScrollRow[] = [];
  // Evidence: a row with words whose key occurs once before. A repeated key
  // (a sender name, "Delivered") can pair with the wrong row.
  for (const [key, rows] of byKey(before)) {
    const row = rows[0];
    if (rows.length !== 1 || (!row.label && !row.value)) continue;
    evidence++;
    const partners = later.get(key) ?? [];
    if (!partners.length) {
      gone.push(row);
      continue;
    }
    if (partners.length !== 1) continue;
    const dx = partners[0].frame.x - row.frame.x;
    const dy = partners[0].frame.y - row.frame.y;
    const [along, across] = vertical ? [dy, dx] : [dx, dy];
    if (Math.abs(across) >= TOLERANCE) continue;
    if (Math.abs(along) < TOLERANCE) kept.push(row);
    else if (along * sign > 0) shifts.push(Math.abs(along));
  }
  if (!evidence) return undefined;
  if (shifts.length)
    return {
      moved: true,
      overlap: extent === undefined || usualShift(shifts) <= extent + TOLERANCE,
    };
  if (gone.length >= JUMP_ROWS) {
    // A jump replaced every row in the band the gone rows covered; a row
    // still in its place inside that band means a change in place.
    const x0 = Math.min(...gone.map((r) => r.frame.x));
    const y0 = Math.min(...gone.map((r) => r.frame.y));
    const x1 = Math.max(...gone.map((r) => r.frame.x + r.frame.w));
    const y1 = Math.max(...gone.map((r) => r.frame.y + r.frame.h));
    const inside = kept.some((r) => {
      const cx = r.frame.x + r.frame.w / 2;
      const cy = r.frame.y + r.frame.h / 2;
      return cx > x0 && cx < x1 && cy > y0 && cy < y1;
    });
    if (!inside) return { moved: true, overlap: false };
  }
  return { moved: false };
}
