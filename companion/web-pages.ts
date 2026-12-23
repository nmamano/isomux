// Windows: the web pages in a read of a Chromium window (task 28f4fdd8).
// Chrome can keep the page of another tab in the window's tree. That page
// comes first, right under the window, and its frames start at the window's
// corner, not where a page is shown: a click on one of its elements lands on
// the shown page. internal-docs/computer-use.md, "Pages behind".
import type { ToolResult } from "./mcp";

// A page the member can see: its place on the screen, and its address with
// no query and no hash (a page changes those, and its title, by itself).
export interface ShownPage {
  x: number;
  y: number;
  w: number;
  h: number;
  address: string;
}

export interface WebPages {
  shown: ShownPage[];
  // Each page behind: the indexes of its first and its last row.
  behind: { first: number; last: number }[];
}

// Smaller Documents are icons of the browser's toolbar.
const PAGE_MIN = 100;
// A page behind is at the window's corner and shorter than the window. The
// window's rectangle has hidden edges of up to 16 px on each side (240 dpi),
// so a page that fills its window can be 32 px shorter.
const CORNER = 20;
const SHORTER = 48;

type Row = Record<string, unknown>;
const list = (v: unknown): Row[] => (Array.isArray(v) ? (v as Row[]) : []);
const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

const elementsOf = (result: ToolResult) =>
  list(result.structured?.elements).filter((e) => finite(e?.element_index));

function pageOf(e: Row): ShownPage | undefined {
  const f = e.frame as Row | undefined;
  if (!f || !finite(f.x) || !finite(f.y) || !finite(f.w) || !finite(f.h))
    return undefined;
  const value = typeof e.value === "string" ? e.value : "";
  return {
    x: f.x,
    y: f.y,
    w: f.w,
    h: f.h,
    address: value.split(/[?#]/, 1)[0],
  };
}

// The pages of a read; undefined when its window has no Chromium page. Only
// the tree text tells Chromium's Documents from another app's, so a read
// without that text needs `chromium`, from an earlier read of the window.
export function webPages(
  result: ToolResult,
  chromium = false,
): WebPages | undefined {
  const elements = elementsOf(result);
  const documents = elements.filter(
    (e) => e.role === "Document" && e.in_web_content !== true,
  );
  if (!chromium) {
    const ids = new Set(documents.map((d) => d.element_index));
    const root = /^ *- \[(\d+)\] Document .*\bid=RootWebArea\b/;
    if (
      !result.text.split("\n").some((l) => ids.has(Number(root.exec(l)?.[1])))
    )
      return undefined;
  }
  const isShown = (p: ShownPage | undefined): p is ShownPage =>
    p !== undefined && p.w >= PAGE_MIN && p.h >= PAGE_MIN;
  const inBrowser = documents
    .filter((d) => d.depth !== 1)
    .map(pageOf)
    .filter(isShown);
  const window = result.structured?.window_bounds as Row | undefined;
  const misplaced = (p: ShownPage | undefined) =>
    p !== undefined &&
    window !== undefined &&
    finite(window.x) &&
    finite(window.y) &&
    finite(window.height) &&
    Math.abs(p.x - window.x) <= CORNER &&
    Math.abs(p.y - window.y) <= CORNER &&
    window.height - p.h >= SHORTER;

  const shown = [...inBrowser];
  const behind: WebPages["behind"] = [];
  for (const d of documents.filter((d) => d.depth === 1)) {
    const page = pageOf(d);
    if (inBrowser.length || misplaced(page)) {
      // Its rows follow it, up to the first one that is not in a page.
      const at = elements.indexOf(d);
      let end = at;
      while (elements[end + 1]?.in_web_content === true) end++;
      behind.push({
        first: d.element_index as number,
        last: elements[end].element_index as number,
      });
    } else if (isShown(page)) shown.push(page);
  }
  return { shown, behind };
}

const isBehind = (index: unknown, pages: WebPages) =>
  finite(index) &&
  pages.behind.some((b) => index >= b.first && index <= b.last);

// The read with no structured row of a page behind. Its text stays.
export function withoutBehind(result: ToolResult, pages: WebPages): ToolResult {
  if (!pages.behind.length) return result;
  return {
    ...result,
    structured: {
      ...result.structured,
      elements: elementsOf(result).filter(
        (e) => !isBehind(e.element_index, pages),
      ),
      observations: list(result.structured?.observations).filter(
        (o) => !isBehind(o?.parent_index, pages),
      ),
    },
  };
}

// The read with no row of a page behind, in the text too, and with at most
// maxRows lines of the tree. `more`: lines were left out for that limit.
// Names and values are raw in the text, line breaks included, so the rows to
// leave out come from the structured elements; a line is a row only when it
// starts as the driver writes that row.
export function cutTree(
  result: ToolResult,
  pages: WebPages,
  maxRows: number,
): { result: ToolResult; more: boolean } {
  const start = new Map(
    elementsOf(result).map((e) => [
      e.element_index as number,
      `${"  ".repeat(Number(e.depth))}- [${String(e.element_index)}] ${String(e.role)}`,
    ]),
  );
  const lines: string[] = [];
  const printed = new Set<number>();
  // The last row of the page being left out, until its line went by; then
  // the page ends at the next line right under the window.
  let last: number | undefined;
  let leaving = false;
  let count = 0;
  let more = false;
  for (const line of result.text.split("\n")) {
    const n = Number(/^ *- \[(\d+)\] /.exec(line)?.[1]);
    const row = line.startsWith(start.get(n) ?? "\n") ? n : undefined;
    const page = pages.behind.find((b) => b.first === row);
    if (page) {
      leaving = true;
      last = page.last;
    }
    if (leaving) {
      if (row !== undefined && row === last) last = undefined;
      if (page || last !== undefined || !/^ {2}- /.test(line)) continue;
      leaving = false;
    }
    if (/^ *- /.test(line)) {
      if (count === maxRows) {
        more = true;
        break;
      }
      count++;
      if (row !== undefined) printed.add(row);
    }
    lines.push(line);
  }
  const cut = withoutBehind(result, pages);
  return {
    result: {
      ...cut,
      // A page can quote the number of a row that is not here.
      text: lines
        .filter((l) => {
          const m = /^\s*(?:-\s*)?\[(\d+)\]\s/.exec(l);
          return !m || printed.has(Number(m[1]));
        })
        .join("\n"),
      structured: {
        ...cut.structured,
        elements: elementsOf(cut).filter((e) =>
          printed.has(e.element_index as number),
        ),
      },
    },
    more,
  };
}

// Whether a page of an earlier read is no longer where it was, from a later
// read. A page that is only new says nothing: the earlier read can have
// stopped before it. Neither does a read that stopped early.
export function pagesMoved(
  before: ShownPage[],
  later: { shown: ShownPage[]; complete: boolean },
): boolean {
  return (
    later.complete &&
    before.some(
      (b) =>
        !later.shown.some(
          (s) =>
            s.x === b.x &&
            s.y === b.y &&
            s.w === b.w &&
            s.h === b.h &&
            s.address === b.address,
        ),
    )
  );
}
