// The parts of `state` with `more` and `find`: the larger read, its rows, and
// what the agent is told (task df47f9b5). core.ts reads and answers.
// internal-docs/computer-use.md, "More rows".
import type { ToolResult } from "./mcp";
import type { PixelRect } from "./png-crop";
import { isDriverHint, type TreeRow } from "./web-pages";

// The rows of one answer: the driver's normal size.
export const TREE_ROWS = 250;

// The larger read of `more` and `find`. The Mac driver can take twice the
// limit and 5 s for the rows; the call must end before the office stops
// waiting (COMPUTER_CALL_MS), a prompt before it (PROMPT_WAIT_MS) included.
export const LARGE_READ = { max_elements: 5000, timeout_ms: 10_000 };
export const LARGE_READ_MS = 45_000;
// A driver session for each: an element id works in every session, and a read
// ends only the ids of its own session (snapshot_store.rs). So the ids of the
// agent's read, of `more` and of `find` stay good together.
export const MORE_SESSION = "isomux-more";
export const FIND_SESSION = "isomux-find";
// `more` gives the next rows of one larger read for this long. Below the
// 300 s after which a driver with no DRIVER_ENV ends the session, and the
// ids with it.
export const MORE_KEPT_MS = 240_000;
export const FIND_MAX = 200;
export const MORE_DETAIL =
  "More rows follow. Get the next ones with more:true, or look for a text with find.";
export const NO_ANSWER_DETAIL =
  "Rows are missing: the app did not answer in time. Read the window again in a moment.";
export const MORE_END = "These are the last rows of the window.";
export const MORE_NONE = "There are no more rows.";
export const MORE_CUT =
  "The window may have more rows, but they cannot be read. Scroll there and take a screenshot.";
export const LARGE_FAILED =
  "The rows could not be read. Try again in a moment.";
export const FIND_NONE = "No row has this text.";
export const FIND_MANY = `More than ${TREE_ROWS} rows have this text; these are the first. Use a longer text.`;
export const FIND_CUT =
  "The search may have stopped before the end of the window. To look further, scroll there and take a screenshot.";

// What `more` goes on from.
export type Tail = {
  // The rows the agent had before `read`, in order, as rowKey gives them.
  keys: string[];
  // They are all the rows of the window.
  whole: boolean;
  // The larger read that has the next ones, and when it started. rest: its
  // rows that the agent did not have; the ones before `next` are given.
  read?: LargeRead & { at: number; rest: TreeRow[]; next: number };
};

// A larger read of a window: its rows, none of a page behind.
export type LargeRead = {
  snapshot: string;
  rows: TreeRow[];
  // The row that each numbered row is in.
  parents: Map<number, number | undefined>;
  given: Set<number>;
  // Each row's place, when the read has the size of the agent's screenshot.
  places?: Map<number, PixelRect | undefined>;
  // It has every row of the window.
  complete: boolean;
  details: string[];
};

// A row in two reads: the driver numbers the rows of each read anew.
export const rowKey = (row: TreeRow) => `${row.depth} ${row.text.trimEnd()}`;

// The driver's reason for a read it could not do in full, in words for the
// agent.
export function degradedReason(result: ToolResult): string | undefined {
  const reason = result.structured?.degraded_reason;
  if (result.structured?.degraded !== true || typeof reason !== "string")
    return undefined;
  return isDriverHint(reason) ||
    result.structured.truncation_reason === "app_lookup_timeout"
    ? NO_ANSWER_DETAIL
    : reason;
}

// The app did not answer the driver: more rows of the same read do not help.
export const noAnswer = (result: ToolResult) =>
  ["app_unresponsive", "app_lookup_timeout"].includes(
    result.structured?.truncation_reason as string,
  );

// The rows of a new read that the agent does not have. A window changes
// between two reads, and the Mac driver keeps rows for later branches, so
// the new ones are not always the last ones. The agent has a row when it
// follows one that the agent has, as in the agent's read, or when both reads
// have it only once. Else it is new: a row can come again, but a button with
// the same text as another one does not get lost.
export function newRows(keys: string[], rows: TreeRow[]): TreeRow[] {
  // The place of each key; -1 for one that is there more than once.
  const places = (all: string[]) => {
    const at = new Map<string, number>();
    all.forEach((key, i) => at.set(key, at.has(key) ? -1 : i));
    return at;
  };
  const read = rows.map(rowKey);
  const had = places(keys);
  const once = places(read);
  // The place in keys of the row before; undefined after a new row.
  let at: number | undefined = -1;
  return rows.filter((_, i) => {
    const key = read[i];
    if (at !== undefined && keys[at + 1] === key) at++;
    else {
      const place = had.get(key) ?? -1;
      at = place >= 0 && once.get(key) !== -1 ? place : undefined;
    }
    return at === undefined;
  });
}
