// Windows: which part of a window a scroll goes to (task aab05015). In the
// background Cua Driver scrolls a page only when the call names the element
// that scrolls, so the companion finds it. internal-docs/computer-use.md,
// "Scroll on Windows".
import type { ScrollDirection } from "./scroll-check";
import type { Snapshot } from "./snapshot";
import type { ShownPage } from "./web-pages";

type Kinds = NonNullable<Snapshot["kinds"]>;
export interface Frame {
  x: number;
  y: number;
  w: number;
  h: number;
}

// Pixels of the screen. A box that shows less than this on the scroll's axis is
// not a view: a clipped text card has the scroll pattern too, and a member
// cannot scroll it.
export const VIEW_MIN = 100;

export const SCROLL_TIME = {
  // The latest start of a scroll, from the start of the call: the member's
  // prompt and the scroll before it in the same window can take time.
  startMs: 35_000,
  // The driver's wait for a scroll that names no scroller of the window.
  askMs: 30_000,
  // The driver's wait for one screen.
  stepMs: 10_000,
  // From the start of the scroll: no further screen after it.
  moreMs: 10_000,
};

const vertical = (d: ScrollDirection) => d === "up" || d === "down";

// The rows around a row, from the inside out. A row comes after the one it is
// in.
export function around(kinds: Kinds, row: number): number[] {
  const rows: number[] = [];
  let parent = kinds.get(row)?.parent;
  while (parent !== undefined && parent < (rows.at(-1) ?? row)) {
    rows.push(parent);
    parent = kinds.get(parent)?.parent;
  }
  return rows;
}

// What cuts a row: the frame of each scroller it is in, then the window.
function cutsOf(kinds: Kinds, row: number, window: Frame | undefined): Frame[] {
  const cuts = around(kinds, row).flatMap((r) => {
    const kind = kinds.get(r);
    return kind?.scrolls && kind.frame ? [kind.frame] : [];
  });
  return window ? [...cuts, window] : cuts;
}

// Whether the middle of a row shows, where the driver sends a click by element.
// False with no frame. A box that scrolls and has no row cannot be seen here.
export function centreShows(kinds: Kinds, row: number, window: Frame): boolean {
  const at = kinds.get(row)?.centre;
  return (
    at !== undefined &&
    cutsOf(kinds, row, window).every(
      (f) => at.x >= f.x && at.y >= f.y && at.x < f.x + f.w && at.y < f.y + f.h,
    )
  );
}

// The visible part of a row: its frame, cut by the window and by the frame of
// each scroller it is in. Undefined when nothing of it shows.
export function visibleFrame(
  kinds: Kinds,
  row: number,
  window: Frame | undefined,
): Frame | undefined {
  let shows = kinds.get(row)?.frame;
  if (!shows) return undefined;
  for (const cut of cutsOf(kinds, row, window)) {
    const x = Math.max(shows.x, cut.x);
    const y = Math.max(shows.y, cut.y);
    shows = {
      x,
      y,
      w: Math.min(shows.x + shows.w, cut.x + cut.w) - x,
      h: Math.min(shows.y + shows.h, cut.y + cut.h) - y,
    };
  }
  return shows.w > 0 && shows.h > 0 ? shows : undefined;
}

// How much of a row shows on the scroll's axis.
export function viewExtent(
  kinds: Kinds,
  row: number,
  direction: ScrollDirection,
  window: Frame | undefined,
): number {
  const shows = visibleFrame(kinds, row, window);
  return shows ? (vertical(direction) ? shows.h : shows.w) : 0;
}

const views = (
  kinds: Kinds,
  rows: number[],
  direction: ScrollDirection,
  window: Frame | undefined,
) =>
  rows.filter(
    (r) =>
      kinds.get(r)?.scrolls &&
      viewExtent(kinds, r, direction, window) >= VIEW_MIN,
  );

// The scrollers for an element, from the inside out: the row itself when it
// scrolls, whatever its size, then each row around it that scrolls and shows
// at least VIEW_MIN on the scroll's axis.
export function scrollersOf(
  kinds: Kinds,
  row: number,
  direction: ScrollDirection,
  window: Frame | undefined,
): number[] {
  return [
    ...(kinds.get(row)?.scrolls ? [row] : []),
    ...views(kinds, around(kinds, row), direction, window),
  ];
}

// The scrollers for a point on the screen, from the inside out: those whose
// visible part has the point, from the last such row in tree order.
export function scrollersAt(
  kinds: Kinds,
  p: { x: number; y: number },
  direction: ScrollDirection,
  window: Frame | undefined,
): number[] {
  let top: number | undefined;
  for (const [row, { scrolls }] of kinds) {
    const f = scrolls ? visibleFrame(kinds, row, window) : undefined;
    if (f && p.x >= f.x && p.y >= f.y && p.x < f.x + f.w && p.y < f.y + f.h)
      top = row;
  }
  return top === undefined
    ? []
    : views(kinds, [top, ...around(kinds, top)], direction, window);
}

// The scrollers for a scroll with no place: the Document of the largest shown
// page, then the largest scroller in it that shows at least half of the
// page's visible area (many web apps have a fixed page and scroll a pane).
export function scrollersOfPage(
  kinds: Kinds,
  shown: ShownPage[],
  direction: ScrollDirection,
  window: Frame | undefined,
): number[] {
  const area = (row: number) => {
    const f = visibleFrame(kinds, row, window);
    return f ? f.w * f.h : 0;
  };
  let page: number | undefined;
  for (const [row, { role, frame, scrolls }] of kinds)
    if (
      role === "Document" &&
      scrolls &&
      shown.some((s) => near(s, frame)) &&
      (page === undefined || area(row) > area(page))
    )
      page = row;
  if (page === undefined) return [];
  let pane: number | undefined;
  const panes = [...kinds.keys()].filter((r) =>
    around(kinds, r).includes(page),
  );
  for (const row of views(kinds, panes, direction, window))
    // Of two with the same area, the inner one.
    if (
      area(row) * 2 >= area(page) &&
      (pane === undefined || area(row) >= area(pane))
    )
      pane = row;
  return pane === undefined ? [page] : [page, pane];
}

// Points. The same place in two reads.
const NEAR = 2;
const near = (a: Frame, b: Frame | undefined) =>
  b !== undefined &&
  Math.abs(a.x - b.x) <= NEAR &&
  Math.abs(a.y - b.y) <= NEAR &&
  Math.abs(a.w - b.w) <= NEAR &&
  Math.abs(a.h - b.h) <= NEAR;

// The row of a scroller in another read: the same role, the same frame
// (2 points) and as many rows around it.
export function sameScroller(
  from: Kinds,
  row: number,
  to: Kinds,
): number | undefined {
  const mine = from.get(row);
  if (!mine?.frame) return undefined;
  const depth = around(from, row).length;
  for (const [other, { role, frame, scrolls }] of to)
    if (
      scrolls &&
      role === mine.role &&
      near(mine.frame, frame) &&
      around(to, other).length === depth
    )
      return other;
  return undefined;
}
