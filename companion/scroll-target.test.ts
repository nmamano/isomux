// The geometry of a scroll on Windows: which scroller a point or a page has,
// what of it shows, and how far its rows went. The flow around it is in
// core-scroll-page.test.ts. Chrome gives each row its whole frame, also the
// part that another scroller or the window cuts off.
import { test, expect } from "bun:test";
import { scrollEffect, type ScrollRow } from "./scroll-check";
import {
  sameScroller,
  scrollersAt,
  scrollersOf,
  scrollersOfPage,
  visibleFrame,
  type Frame,
} from "./scroll-target";

type Kinds = Parameters<typeof visibleFrame>[0];
const at = (x: number, y: number, w: number, h: number): Frame => ({
  x,
  y,
  w,
  h,
});
// Rows by number: the frame, the row it is in, and whether it scrolls.
const kindsOf = (
  rows: Record<
    number,
    [Frame, parent?: number, still?: "still", role?: string]
  >,
): Kinds =>
  new Map(
    Object.entries(rows).map(([row, [frame, parent, still, role]]) => [
      Number(row),
      {
        role: role ?? "Group",
        frame,
        at: { x: frame.x, y: frame.y },
        ...(parent === undefined ? {} : { parent }),
        ...(still ? {} : { scrolls: true }),
      },
    ]),
  );
const WINDOW = at(0, 0, 1000, 800);

// A page (1) with a pane (2) and a list (3) in it that is longer than the
// pane, and a box (4) over the page's other half, last in the tree.
const nested = kindsOf({
  1: [at(0, 100, 1000, 900), undefined, undefined, "Document"],
  2: [at(100, 200, 300, 300), 1],
  3: [at(150, 250, 200, 500), 2],
  4: [at(500, 200, 300, 300), 1],
  5: [at(160, 260, 50, 20), 3, "still"],
  6: [at(150, 600, 200, 50), 1, "still"],
});

test("what shows of a scroller is cut by the window and by each scroller around it", () => {
  expect(visibleFrame(nested, 1, WINDOW)).toEqual(at(0, 100, 1000, 700));
  expect(visibleFrame(nested, 3, WINDOW)).toEqual(at(150, 250, 200, 250));
  // A row that does not scroll cuts nothing.
  const inRow = kindsOf({
    1: [at(0, 0, 50, 50), undefined, "still"],
    2: [at(10, 10, 400, 300), 1],
  });
  expect(visibleFrame(inRow, 2, WINDOW)).toEqual(at(10, 10, 400, 300));
  const gone = kindsOf({
    1: [at(0, 100, 1000, 300)],
    2: [at(0, 500, 200, 200), 1],
  });
  expect(visibleFrame(gone, 2, WINDOW)).toBeUndefined();
});

test.each<[string, { x: number; y: number }, number[]]>([
  ["in the list", { x: 200, y: 300 }, [3, 2, 1]],
  // The list's own frame has it, but the pane cuts the list off there.
  ["under the pane, where the list would go on", { x: 200, y: 620 }, [1]],
  ["in the box", { x: 600, y: 300 }, [4, 1]],
  ["outside the page", { x: 200, y: 50 }, []],
])("the scrollers at a point %s, from the inside out", (_label, p, want) => {
  expect(scrollersAt(nested, p, "down", WINDOW)).toEqual(want);
});

test("of two scrollers at a point, the later one in the tree is on top", () => {
  const over = kindsOf({
    1: [at(0, 100, 1000, 700)],
    2: [at(100, 200, 400, 400), 1],
    3: [at(200, 300, 400, 400), 1],
  });
  expect(scrollersAt(over, { x: 300, y: 400 }, "down", WINDOW)).toEqual([3, 1]);
});

test("a scroller that shows too little on the scroll's axis is left out, unless it is the named row", () => {
  // A wide strip, 60 high, with a row in it.
  const strip = kindsOf({
    1: [at(0, 100, 1000, 700)],
    2: [at(0, 200, 800, 60), 1],
    3: [at(10, 210, 40, 20), 2, "still"],
  });
  expect(scrollersOf(strip, 3, "down", WINDOW)).toEqual([1]);
  expect(scrollersOf(strip, 3, "right", WINDOW)).toEqual([2, 1]);
  expect(scrollersOf(strip, 2, "down", WINDOW)).toEqual([2, 1]);
  // Only what shows counts: 300 high, and the page ends 50 below its top.
  const low = kindsOf({
    1: [at(0, 100, 1000, 700)],
    2: [at(0, 750, 800, 300), 1],
    3: [at(10, 760, 40, 20), 2, "still"],
  });
  expect(scrollersOf(low, 3, "down", WINDOW)).toEqual([1]);
});

test("no place: the largest shown page, then its largest part that shows half of it", () => {
  const app = (width: number) =>
    kindsOf({
      1: [at(0, 100, 300, 700), undefined, undefined, "Document"],
      2: [at(300, 100, 700, 700), undefined, undefined, "Document"],
      3: [at(300, 100, 200, 700), 2],
      4: [at(500, 100, width, 700), 2],
    });
  const shown = [
    { ...at(0, 100, 300, 700), address: "https://side.example/" },
    { ...at(300, 100, 700, 700), address: "https://app.example/" },
  ];
  expect(scrollersOfPage(app(400), shown, "down", WINDOW)).toEqual([2, 4]);
  expect(scrollersOfPage(app(300), shown, "down", WINDOW)).toEqual([2]);

  // A box with overflow:hidden around the pane has the pattern too.
  const wrapped = kindsOf({
    1: [at(0, 100, 1000, 700), undefined, undefined, "Document"],
    2: [at(0, 100, 1000, 700), 1],
    3: [at(0, 100, 1000, 700), 2],
  });
  const page = [{ ...at(0, 100, 1000, 700), address: "https://a.example/" }];
  expect(scrollersOfPage(wrapped, page, "down", WINDOW)).toEqual([1, 3]);
});

test("the same scroller in another read, whatever its number", () => {
  const later = kindsOf({
    1: [at(0, 0, 40, 40), undefined, "still"],
    2: [at(0, 100, 1000, 900), undefined, undefined, "Document"],
    3: [at(100, 201, 300, 300), 2],
    // The same place as 3, one row deeper.
    4: [at(100, 201, 300, 300), 3],
  });
  expect(sameScroller(nested, 2, later)).toBe(3);
  expect(sameScroller(nested, 1, later)).toBe(2);
  expect(sameScroller(nested, 4, later)).toBeUndefined();
  const moved = kindsOf({
    1: [at(0, 100, 1000, 900), undefined, undefined, "Document"],
    2: [at(100, 150, 300, 300), 1],
  });
  expect(sameScroller(nested, 2, moved)).toBeUndefined();
});

// Rows by name, at these heights.
const rows = (places: Record<string, number>): ScrollRow[] =>
  Object.entries(places).map(([label, y]) => ({
    role: "Text",
    label,
    value: "",
    frame: at(0, y, 100, 20),
  }));
test.each<[string, Record<string, number>, Record<string, number>, boolean]>([
  ["one view", { a: 0, b: 50, c: 100 }, { a: -500, b: -450, c: -400 }, true],
  ["more than one view", { a: 0, b: 50 }, { a: -510, b: -460 }, false],
  [
    // The heading stuck to the top on its way; an image grew over the last.
    "rows that went less far or further than most",
    { head: 100, a: 200, b: 250, c: 300, last: 900 },
    { head: 0, a: -290, b: -240, c: -190, last: 200 },
    true,
  ],
  [
    "as many rows went less than one view as more",
    { a: 0, b: 50, c: 100, d: 150 },
    { a: -300, b: -250, c: -600, d: -550 },
    false,
  ],
])(
  "rows that keep their place out of view, view of 500: %s",
  (_label, before, after, overlap) => {
    expect(scrollEffect(rows(before), rows(after), "down", 500)).toEqual({
      moved: true,
      overlap,
    });
  },
);
