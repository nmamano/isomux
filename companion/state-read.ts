// The agent's read of a window: what `state` answers with neither `more` nor
// `find`. core.ts keeps what the companion knows of it.
// internal-docs/computer-use.md, "Pages behind".
import { NO_PAGE_DETAIL, pagesDetail } from "./details";
import type { ToolResult } from "./mcp";
import {
  MORE_DETAIL,
  NO_ANSWER_DETAIL,
  noAnswer,
  rowKey,
  type Tail,
  TREE_ROWS,
} from "./more-rows";
import { pngSize } from "./png-crop";
import {
  cutTree,
  type ShownPage,
  type TreeRow,
  treeRows,
  webPages,
  withoutHints,
} from "./web-pages";

// The window a driver call is for.
export type Base = { pid: number; window_id: number };

// The driver stops a read at 250 elements and 1000 ms by default, and the
// pages behind come first. These limits reach the shown page; the time is
// below CHECK_READ_MS (core.ts).
export const PAST_PAGES = { max_elements: 5000, timeout_ms: 4000 };
// The driver session of the agent's second read: in the agent's own session
// it would end the ids of the first one, and the first one can still be the
// answer. A click takes ids of any session.
const PAST_PAGES_SESSION = "isomux-past-pages";

const pictureSize = (result: ToolResult | undefined) => {
  const png = result?.images.find((i) => i.mimeType === "image/png")?.data;
  return png ? pngSize(png) : undefined;
};

// The agent's read. On Windows a web page behind the shown one is left
// out, and a read that such a page used up is done again with more room.
// details: what the agent is told about it. pastPages: the answer is that
// second read. readWindow: core.ts, which gives a popup a title for the read.
export async function stateRead(
  base: Base,
  win32: boolean,
  readWindow: (args: Base & Record<string, unknown>) => Promise<ToolResult>,
): Promise<{
  result: ToolResult;
  shown?: ShownPage[];
  details: string[];
  tail?: Tail;
  pastPages?: boolean;
}> {
  // "both" adds each element's frame to the markdown tree.
  const args = { ...base, tree_format: "both" };
  // rows: of the read, `cut` when others were left out.
  const answer = (
    result: ToolResult,
    rows: TreeRow[],
    shown: ShownPage[] | undefined,
    details: string[],
    cut = false,
  ) => {
    const stopped = cut || result.structured?.truncated === true;
    const numbered = rows.some((r) => r.index !== undefined);
    return {
      result,
      shown,
      details: [
        ...details,
        ...(noAnswer(result)
          ? [NO_ANSWER_DETAIL]
          : stopped && numbered
            ? [MORE_DETAIL]
            : []),
      ],
      ...(numbered
        ? {
            tail: {
              keys: rows.map(rowKey),
              whole: !stopped && result.structured?.degraded !== true,
            },
          }
        : {}),
    };
  };
  const first = withoutHints(await readWindow(args));
  if (first.isError) return { result: first, details: [] };
  const pages = win32 ? webPages(first) : undefined;
  const cut = first.structured?.truncated === true;
  if (!pages || (!pages.behind.length && !(cut && pages.guessed)))
    return answer(first, treeRows(first).rows, pages?.shown, []);
  let read = first;
  let found = pages;
  if (cut) {
    let second = await readWindow({
      ...args,
      ...PAST_PAGES,
      session: PAST_PAGES_SESSION,
    }).catch(() => undefined);
    // The driver places x,y on the picture of the agent's own session, the
    // first one. After a resize the second one has other places.
    const [own, other] = [first, second].map(pictureSize);
    if (
      own &&
      other &&
      (own.width !== other.width || own.height !== other.height)
    )
      second = undefined;
    // The second read did not find a shown page: the guess stays.
    if (
      !pages.behind.length &&
      (!second || !webPages(second, true)?.shown.length)
    )
      return answer(first, treeRows(first).rows, pages.shown, []);
    if (!second || second.isError)
      // The first read has only a part of the pages behind. Its picture is
      // still good.
      return {
        result: {
          ...first,
          text: "",
          structured: { ...first.structured, elements: [] },
        },
        shown: [],
        details: [NO_PAGE_DETAIL],
      };
    read = withoutHints(second);
    found = webPages(second, true)!;
  }
  const { result, rows, more } = cutTree(read, found, TREE_ROWS);
  return {
    ...answer(
      result,
      rows,
      found.shown,
      [
        ...(found.shown.length ? [] : [NO_PAGE_DETAIL]),
        ...(found.behind.length ? [pagesDetail(found.behind.length)] : []),
      ],
      more,
    ),
    pastPages: cut,
  };
}
