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
  // The shown pages are right under the window, and the browser's own rows
  // have none: a read that stopped early can have missed the shown page.
  guessed: boolean;
}

// Smaller Documents are icons of the browser's toolbar.
export const PAGE_MIN = 100;
// A page behind is at the window's corner and does not fit the window: it is
// too short, or it kept the size of a larger window. The window's rectangle
// has hidden edges of up to 16 px on each side (240 dpi), so a page that
// fills its window can be 32 px shorter. A minimized window's rectangle is
// smaller than any page and says nothing.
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

// Whether a read has a page of Chromium, from its structured rows.
export const hasWebPage = (result: ToolResult) =>
  elementsOf(result).some(
    (e) => e.role === "Document" && e.automation_id === "RootWebArea",
  );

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
    finite(window.width) &&
    finite(window.height) &&
    window.height >= PAGE_MIN &&
    Math.abs(p.x - window.x) <= CORNER &&
    Math.abs(p.y - window.y) <= CORNER &&
    (window.height - p.h >= SHORTER ||
      p.h - window.height > CORNER ||
      p.w - window.width > CORNER);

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
  return { shown, behind, guessed: shown.length > inBrowser.length };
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

// A row of a read's text: its own line, then the other lines of its text.
export interface TreeRow {
  // Only a numbered row has it.
  index?: number;
  depth: number;
  // Without the lines that only look like a numbered row.
  lines: string[];
  // All its text as the app gives it, without the row number and the actions.
  text: string;
}

// The text of a read: the driver's header, the rows, and what the driver
// writes after them. tree_markdown is the rows alone; without it, all from the
// first row on.
function parts({ text, structured }: ToolResult) {
  const markdown = structured?.tree_markdown;
  const tree = typeof markdown === "string" ? markdown : undefined;
  const at = tree ? text.indexOf(tree) : text.search(/^ *- /m);
  if (at < 0) return { head: tree ? "" : text, tree: tree ?? "", after: "" };
  const end = tree ? at + tree.length : text.length;
  return {
    head: text.slice(0, at),
    tree: text.slice(at, end),
    after: text.slice(end),
  };
}

// The rows of a read, none of a page behind, and the driver's header. Names
// and values are raw in the text, line breaks included, so the rows to leave
// out come from the structured elements; a line is a numbered row only when it
// starts as the driver writes that row.
export function treeRows(
  result: ToolResult,
  pages?: WebPages,
): { header: string; rows: TreeRow[] } {
  const start = new Map(
    elementsOf(result).map((e) => [
      e.element_index as number,
      `${"  ".repeat(Number(e.depth))}- [${String(e.element_index)}] ${String(e.role)}`,
    ]),
  );
  const { head, tree } = parts(result);
  const rows: TreeRow[] = [];
  // The last row of the page being left out, until its line went by; then
  // the page ends at the next line right under the window.
  let last: number | undefined;
  let leaving = false;
  for (const line of tree.replace(/\n$/, "").split("\n")) {
    const n = Number(/^ *- \[(\d+)\] /.exec(line)?.[1]);
    const index = line.startsWith(start.get(n) ?? "\n") ? n : undefined;
    const page = pages?.behind.find((b) => b.first === index);
    if (page) {
      leaving = true;
      last = page.last;
    }
    if (leaving) {
      if (index !== undefined && index === last) last = undefined;
      if (page || last !== undefined || !/^ {2}- /.test(line)) continue;
      leaving = false;
    }
    const lookalike = index === undefined && !Number.isNaN(n);
    if (!lookalike && /^ *- /.test(line))
      rows.push({
        ...(index === undefined ? {} : { index }),
        depth: line.search(/[^ ]/) / 2,
        lines: [line],
        text: line.replace(/^ *- (\[\d+\] )?/, ""),
      });
    else if (rows.length) {
      const row = rows.at(-1)!;
      row.text += `\n${line}`;
      if (!lookalike) row.lines.push(line);
    }
  }
  for (const row of rows)
    row.text = row.text.replace(/\bactions=\[[^[\]]*\]\]\s*$/, "");
  return { header: head, rows };
}

export const rowLines = (rows: TreeRow[]) => rows.flatMap((r) => r.lines);

// The read with no row of a page behind, in the text too, and with at most
// maxRows rows of the tree. `more`: rows were left out for that limit.
export function cutTree(
  result: ToolResult,
  pages: WebPages,
  maxRows: number,
): { result: ToolResult; rows: TreeRow[]; more: boolean } {
  const { header, rows } = treeRows(result, pages);
  const shown = rows.slice(0, maxRows);
  const printed = new Set(shown.map((r) => r.index));
  const cut = withoutBehind(result, pages);
  const tree = rowLines(shown).join("\n");
  return {
    result: {
      ...cut,
      // What comes after the rows can say why there is no picture.
      text: header + tree + parts(result).after,
      structured: {
        ...cut.structured,
        tree_markdown: tree,
        elements: elementsOf(cut).filter((e) =>
          printed.has(e.element_index as number),
        ),
      },
    },
    rows: shown,
    more: rows.length > maxRows,
  };
}

// The driver's words about a read that stopped early name fields that agents
// do not have.
const HINT = /^\W*PARTIAL TREE: |^Tree truncated at max_elements=/;
export const isDriverHint = (text: string) => HINT.test(text);

// The read without those words. They are in the header, or on the Mac after
// the last row. An app's text can have the same words: it stays. The line that
// the ids of an earlier read are stale goes too: the companion knows it.
export function withoutHints(result: ToolResult): ToolResult {
  let { head, tree, after } = parts(result);
  after = after.replace(/^Invalidated snapshots .*$/m, "").trimEnd();
  if (result.structured?.truncated === true) {
    const lines = head.split("\n");
    const kept = lines.filter((l) => !isDriverHint(l));
    head = kept.join("\n");
    const rest = tree.trimEnd().split("\n");
    if (kept.length === lines.length && isDriverHint(rest.at(-1)!))
      tree = rest.slice(0, -1).join("\n");
  }
  return {
    ...result,
    text: head + tree + after,
    structured: { ...result.structured, tree_markdown: tree },
  };
}

// The rows that have the text, in any case, each with the rows it is in: at
// most `max` of them. `more`: others have it too. parents: the row that each
// numbered row is in.
export function findRows(
  rows: TreeRow[],
  parents: Map<number, number | undefined>,
  find: string,
  max: number,
): { rows: TreeRow[]; more: boolean } {
  const at = new Map<number, number>();
  rows.forEach((r, i) => {
    if (r.index !== undefined) at.set(r.index, i);
  });
  const parentOf = (index: number) => at.get(parents.get(index) ?? -1);
  const wanted = find.toLowerCase();
  const kept = new Set<number>();
  let count = 0;
  let more = false;
  for (const [i, row] of rows.entries()) {
    if (!row.text.toLowerCase().includes(wanted)) continue;
    if (count === max) {
      more = true;
      break;
    }
    count++;
    kept.add(i);
    let parent: number | undefined;
    if (row.index !== undefined) parent = parentOf(row.index);
    else {
      // The driver gives no parent for a row with no number, so its place in
      // the text says it: going up, each row less deep than the last such one
      // has it.
      let { depth } = row;
      for (parent = i - 1; parent >= 0; parent--) {
        if (rows[parent].depth >= depth) continue;
        depth = rows[parent].depth;
        if (rows[parent].index !== undefined) break;
      }
    }
    // A parent comes before its rows.
    let below = i;
    while (parent !== undefined && parent >= 0 && parent < below) {
      kept.add(parent);
      below = parent;
      parent = parentOf(rows[parent].index!);
    }
  }
  return { rows: rows.filter((_, i) => kept.has(i)), more };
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
