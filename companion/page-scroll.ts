// Windows: one scroll of an agent (task aab05015). An app that takes a scroll
// in the background gets it as the agent sent it. Chrome takes one only by the
// element that scrolls, so the companion names that element, one screen at a
// time, and looks at the page after each. internal-docs/computer-use.md,
// "Scroll on Windows".
import type { ComputerResult } from "../shared/computer-protocol";
import {
  rowsInside,
  sameRows,
  scrollEffect,
  type ScrollDirection,
  type ScrollRow,
} from "./scroll-check";
import {
  sameScroller,
  SCROLL_TIME,
  scrollersAt,
  scrollersOf,
  scrollersOfPage,
  viewExtent,
  type Frame,
} from "./scroll-target";
import type { Snapshot } from "./snapshot";
import type { ShownPage } from "./web-pages";

type Kinds = NonNullable<Snapshot["kinds"]>;
type Effect = ReturnType<typeof scrollEffect>;

export interface ScrollView {
  rows: ScrollRow[];
  kinds: Kinds;
  snapshot?: string;
  window?: Frame;
  shown: ShownPage[];
}

export interface Refused {
  code: string;
  error: string;
}

export interface ScrollDeps {
  // The read before the scroll. Its ids work until the next scroll.
  read(): Promise<ScrollView | undefined>;
  // The last of the reads after a scroll, when two agree or no more follow.
  settled(
    same: (a: ScrollView, b: ScrollView) => boolean,
  ): Promise<ScrollView | undefined>;
  // Refuses a scroll at a place that a popup covers.
  checkPlace(): void;
  // unavailable: the driver sent nothing, since the app or that element takes
  // no scroll in the background.
  send(
    where: Record<string, unknown>,
    amount: number,
    timeoutMs: number,
  ): Promise<{ result: ComputerResult; unavailable: boolean }>;
  // Why nothing more may go out now: a prompt, or the grant is gone.
  stopped(): Refused | undefined;
}

export interface Wish {
  direction: ScrollDirection;
  // As the agent gave it.
  amount?: number;
  // The place, as the driver takes it.
  where: Record<string, unknown>;
  element?: { snapshot: string; row: number; kinds: Kinds };
  // The place on the screen, when the agent gave x and y.
  point?: () => { x: number; y: number } | undefined;
}

export const SCROLL_DETAIL = {
  moved: "The view moved.",
  jumped:
    "The view moved, and nothing that was in view stays in view: content between may be skipped. Scroll back by a smaller amount to see it.",
  still:
    "The view did not move: it is at the end in that direction, or that place does not scroll.",
};
const REPLACED = "The view moved, and nothing that was in view stays in view.";
const UNSURE =
  "The view moved, and content may be skipped. Read the window to see where it is.";
const PAGE_STILL =
  "The page did not move: it is at the end in that direction, or only a part of it scrolls. To scroll a part, give an element or x and y in it.";
const UNCHECKED =
  "The scroll was sent, but it could not be checked. Read the window to see what it did.";
const MAIN_PART = "The page itself did not move, so its main part did.";
export const SCROLL_TIMED_OUT = {
  code: "scroll_timeout",
  error:
    "The computer did not answer in time. The window may have scrolled: read it before you scroll again.",
};
export const SCROLL_TOO_LATE = {
  code: "scroll_timeout",
  error: "The time of this call is over. Nothing was sent. Try again.",
};

const KEYS = { down: "pagedown", up: "pageup", left: "left", right: "right" };
// The keys go to the part that was clicked last. For a part with no row there is
// no other way: Chrome gives one only to a box with a role, a name or the focus.
const byKeys = (direction: ScrollDirection) =>
  `the window, click an empty place in the part to scroll, then press ${KEYS[direction]} with key.`;
export const keysInstead = (direction: ScrollDirection) =>
  `Raise ${byKeys(direction)}`;
const orKeys = (direction: ScrollDirection) =>
  `For a part that did not move: raise ${byKeys(direction)}`;

// What moved, when it is not the row that the agent named. The name is the
// page's own text: quoted, on one line, and cut.
const NAME_MAX = 80;
function whatMoved(role: string, label: string, direction: ScrollDirection) {
  const name = label.replace(/[\s\p{C}]+/gu, " ").trim();
  const cut = [...name].slice(0, NAME_MAX).join("");
  const what =
    role === "Document"
      ? "the page itself"
      : `the part ${role}${cut ? ` ${JSON.stringify(cut)}` : ""}`;
  return `What moved is ${what}. ${orKeys(direction)}`;
}

const done = (fields: {
  moved?: boolean;
  overlap?: boolean;
  detail: string;
}): ComputerResult => ({ kind: "result", id: "", ok: true, ...fields });
const refused = (why: Refused): ComputerResult => ({
  kind: "result",
  id: "",
  ok: false,
  ...why,
});

// The answer to a scroll that the driver took by itself.
export const scrolled = (effect: NonNullable<Effect>): ComputerResult =>
  done({
    ...effect,
    detail: !effect.moved
      ? SCROLL_DETAIL.still
      : effect.overlap
        ? SCROLL_DETAIL.moved
        : SCROLL_DETAIL.jumped,
  });

export async function scrollOnWindows(
  deps: ScrollDeps,
  wish: Wish,
): Promise<ComputerResult> {
  const started = performance.now();
  const { direction, element } = wish;
  const before = await deps.read();
  deps.checkPlace();
  const named = element
    ? scrollersOf(element.kinds, element.row, direction, before?.window)
    : [];
  if (!named.length) {
    const { result, unavailable } = await deps.send(
      wish.where,
      wish.amount ?? 3,
      SCROLL_TIME.askMs,
    );
    if (!unavailable) {
      if (!result.ok || !before?.rows.length) return result;
      const after = await deps.settled((a, b) => sameRows(a.rows, b.rows));
      const effect = after && scrollEffect(before.rows, after.rows, direction);
      return effect ? scrolled(effect) : result;
    }
  }

  const inRead = (rows: number[]) =>
    before?.snapshot === undefined
      ? []
      : rows.map((row) => ({ row, token: `${before.snapshot}:${row}` }));
  let scrollers: { row?: number; token: string }[] = [];
  if (element && named.length) {
    // The agent's read can be old: a part that is not there any more gets one
    // screen, and nothing around it moves in its place.
    const row = before && sameScroller(element.kinds, named[0], before.kinds);
    scrollers =
      row === undefined
        ? [{ token: `${element.snapshot}:${named[0]}` }]
        : inRead(scrollersOf(before!.kinds, row, direction, before!.window));
  } else if (before && wish.point) {
    const p = wish.point();
    scrollers = inRead(
      p ? scrollersAt(before.kinds, p, direction, before.window) : [],
    );
  } else if (before && !element)
    scrollers = inRead(
      scrollersOfPage(before.kinds, before.shown, direction, before.window),
    );

  const stop = (): Refused | undefined =>
    performance.now() - started >= SCROLL_TIME.moreMs
      ? {
          code: "scroll_timeout",
          error: "The time of this call is over. Scroll again to go on.",
        }
      : deps.stopped();
  const step = (token: string) =>
    deps.send({ element_token: token }, 1, SCROLL_TIME.stepMs);

  // The rows in a scroller of the read before, now. Undefined when it is not
  // at its place.
  const inside = (view: ScrollView, row: number) => {
    const now = sameScroller(before!.kinds, row, view.kinds);
    return now === undefined ? undefined : rowsInside(view.rows, now);
  };
  const look = async (row: number) => {
    const view = await deps.settled((a, b) =>
      sameRows(inside(a, row) ?? [], inside(b, row) ?? []),
    );
    return view && inside(view, row);
  };

  // The screens after the first one, in the same scroller.
  async function onward(
    { row, token }: { row: number; token: string },
    first: ScrollRow[],
    second: ScrollRow[],
    // What moved, when that needs a word.
    what: string | undefined,
  ): Promise<ComputerResult> {
    const extent = viewExtent(before!.kinds, row, direction, before!.window);
    const effect = (a: ScrollRow[], b: ScrollRow[]) =>
      scrollEffect(a, b, direction, extent);
    const want = wish.amount ?? 1;
    let last = second;
    let screens = 1;
    let why: string | undefined;
    // One more screen went out, and `last` can be the view before it.
    let unsure = false;
    while (screens < want) {
      why = stop()?.error;
      if (why) break;
      const { result, unavailable } = await step(token);
      if (!result.ok) {
        unsure = result.code === SCROLL_TIMED_OUT.code;
        why = unavailable
          ? "The app took no further scroll."
          : unsure
            ? "The computer did not answer in time, so one more screen may have moved."
            : result.error;
        break;
      }
      const next = await look(row);
      const now = next && effect(last, next);
      if (!now) {
        unsure = true;
        why = "One more was sent, but it could not be checked.";
        break;
      }
      if (!now.moved) {
        why = "That is the end in that direction.";
        break;
      }
      last = next!;
      screens++;
    }
    // What the agent saw against what it sees now.
    const all = effect(first, last);
    const overlap = !unsure && all?.moved ? all.overlap : false;
    return done({
      moved: true,
      overlap,
      detail: [
        unsure
          ? UNSURE
          : overlap
            ? SCROLL_DETAIL.moved
            : screens > 1
              ? SCROLL_DETAIL.jumped
              : REPLACED,
        ...(what ? [what] : []),
        ...(why ? [`It moved ${screens} of ${want} screens. ${why}`] : []),
      ].join(" "),
    });
  }

  const placed = element !== undefined || wish.point !== undefined;
  const moved = (i: number, row: number) => {
    if (!placed) return i ? MAIN_PART : undefined;
    if (!i && element && named[0] === element.row) return undefined;
    const label = before!.rows.find((r) => r.index === row)?.label ?? "";
    return whatMoved(before!.kinds.get(row)!.role, label, direction);
  };

  // A scroller that takes no scroll, or did not move, gives it to the next
  // one out.
  let still = false;
  for (const [i, { row, token }] of scrollers.entries()) {
    const why = i ? stop() : undefined;
    if (why) return refused(why);
    const { result, unavailable } = await step(token);
    if (unavailable) continue;
    if (!result.ok) return result;
    const first = row === undefined ? [] : rowsInside(before!.rows, row);
    const second = row === undefined ? undefined : await look(row);
    const effect =
      second &&
      scrollEffect(
        first,
        second,
        direction,
        viewExtent(before!.kinds, row!, direction, before!.window),
      );
    if (!effect) return done({ detail: UNCHECKED });
    if (effect.moved)
      return onward({ row: row!, token }, first, second, moved(i, row!));
    still = true;
  }
  if (still)
    return done({
      moved: false,
      detail: `${placed ? SCROLL_DETAIL.still : PAGE_STILL} ${orKeys(direction)}`,
    });
  return refused({
    code: "scroll_unavailable",
    error: `This window takes no scroll in the background, and no part that scrolls was found ${placed ? "at that place" : "in it"}. ${keysInstead(direction)}`,
  });
}
