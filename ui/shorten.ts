// The one cut for display text (task 5c470482). Recording mode swaps hidden
// words for stand-ins in the DOM after React commits, so a label cut before
// that could end inside a hidden word, and the piece no longer matches the
// word rule. shorten swaps first and cuts the shown text.
//
// No imports but types: server/usage-split.ts reaches this module through
// ui/log-view/isomux-curl.ts, and must not load React or the DOM layer. On
// the server the redactor stays null, and shorten is a plain cut.

import type { Redactor } from "../shared/recording-redact.ts";

let shownRedactor: Redactor | null = null;

// Recording mode (ui/recording-mode.ts) sets the redactor in force, or null
// while the mode is off.
export function setShownRedactor(redact: Redactor | null): void {
  shownRedactor = redact;
}

export interface ShortenOptions {
  // `max` counts words, not code points; the mark is not counted.
  words?: boolean;
  // A cut by code points backs off to the last space past this point, and
  // drops the spaces it ends on.
  breakAfter?: number;
  // Ends a cut text; "…" by default, "" for a plain cut. A cut by code
  // points counts it in `max`.
  mark?: string;
}

// The text as recording mode shows it, cut to `max`.
export function shorten(
  text: string,
  max: number,
  opts: ShortenOptions = {},
): string {
  const shown = shownRedactor?.(text) ?? text;
  if (opts.words) return cutWords(shown, max, opts.mark ?? "…");
  return cutPoints(Array.from(shown), max, opts, []);
}

// For text that is data, not a label (a chat draft): no swap, and a cut that
// falls inside a hidden word moves to its end, so the text holds only whole
// real words and the draft field's blur rule sees them.
export function shortenKeepingWords(
  text: string,
  max: number,
  opts: ShortenOptions = {},
): string {
  const points = Array.from(text);
  const spans = (shownRedactor?.spans?.(text) ?? []).map((span) => ({
    from: pointIndex(text, span.from),
    to: pointIndex(text, span.to),
  }));
  return cutPoints(points, max, opts, spans);
}

// The code point index of a UTF-16 offset.
function pointIndex(text: string, offset: number): number {
  return Array.from(text.slice(0, offset)).length;
}

function cutWords(text: string, max: number, mark: string): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const head = words.slice(0, max).join(" ");
  return words.length > max ? head + mark : head;
}

// `spans`: hidden words, in code points, that the cut must not split.
function cutPoints(
  points: string[],
  max: number,
  opts: ShortenOptions,
  spans: { from: number; to: number }[],
): string {
  if (points.length <= max) return points.join("");
  const mark = opts.mark ?? "…";
  let cut = Math.max(0, max - Array.from(mark).length);
  const inside = (at: number) =>
    spans.find((span) => span.from < at && at < span.to);
  const split = inside(cut);
  if (split) {
    cut = split.to;
    if (cut >= points.length) return points.join("");
  } else if (opts.breakAfter !== undefined && points[cut] !== " ") {
    // When the next point is a space, the head already ends at a word. A
    // break inside a hidden phrase keeps the hard cut.
    const space = points.lastIndexOf(" ", cut - 1);
    if (space > opts.breakAfter && !inside(space)) cut = space;
  }
  let head = points.slice(0, cut).join("");
  if (opts.breakAfter !== undefined) head = head.trimEnd();
  return head + mark;
}
