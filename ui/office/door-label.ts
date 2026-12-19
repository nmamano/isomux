// A door's room-name label, wrapped into lines centred over the door. Each
// line is at most DOOR_LABEL_WIDTH wide, so it never runs off the wall end.
// Lines break only between words. The label shrinks down to
// DOOR_LABEL_MIN_SIZE so that its widest word fits on one line; a word too
// wide even then is cut with an ellipsis, alone on its line, and the next
// words wrap on. Past DOOR_LABEL_MAX_LINES the last line ends in an ellipsis.
// The door's title and aria-label keep the full name.

export const DOOR_LABEL_SIZE = 12;
export const DOOR_LABEL_MIN_SIZE = DOOR_LABEL_SIZE / 2;
/** The widest line: the door's width plus a small margin. */
export const DOOR_LABEL_WIDTH = 72;
export const DOOR_LABEL_MAX_LINES = 3;

// Room names have no length cap, and in WallDoor each measure is a DOM write
// and a layout. Only this many leading code points are fitted, far more than
// three lines can show; a label cut here always ends in an ellipsis.
const DOOR_LABEL_MAX_CODE_POINTS = 120;
// A word that sets the size measures exactly a line at that size, give or
// take float rounding.
const FIT_EPSILON = 1e-9;

export interface DoorLabelFit {
  lines: string[];
  size: number;
}

/** The box a label is fitted into. The door's is the default; the room-name
 *  plate on the right wall fits the same string into a wider box. */
export interface LabelBox {
  size: number;
  /** fitLabelWhole's floor: the smallest size at which it looks for a fit
   *  that shows the whole label. fitDoorLabel does not read it. */
  minSize: number;
  /** fitDoorLabel's floor: the label shrinks down to it so that its widest
   *  word fits on one line. */
  wordMinSize: number;
  width: number;
  maxLines: number;
}

export const DOOR_LABEL_BOX: LabelBox = {
  size: DOOR_LABEL_SIZE,
  minSize: DOOR_LABEL_MIN_SIZE,
  wordMinSize: DOOR_LABEL_MIN_SIZE,
  width: DOOR_LABEL_WIDTH,
  maxLines: DOOR_LABEL_MAX_LINES,
};

/**
 * `measure(text)` is the drawn width of `text` at `box.size`.
 */
export function fitDoorLabel(
  label: string,
  measure: (text: string) => number,
  box: LabelBox = DOOR_LABEL_BOX,
): DoorLabelFit {
  const trimmed = label.trim();
  const head: string[] = [];
  for (const cp of trimmed) {
    if (head.length === DOOR_LABEL_MAX_CODE_POINTS) break;
    head.push(cp);
  }
  const cutShort = head.join("").length < trimmed.length;
  const words = head
    .join("")
    .split(/\s+/)
    .filter((word) => word !== "");
  if (words.length === 0) return { lines: [], size: box.size };

  const widths = new Map<string, number>();
  const width = (text: string) => {
    let w = widths.get(text);
    if (w === undefined) {
      w = measure(text);
      widths.set(text, w);
    }
    return w;
  };
  const widest = Math.max(...words.map(width));
  const size = Math.max(
    box.wordMinSize,
    Math.min(box.size, (box.size * box.width) / widest),
  );
  // The widest line, measured at box.size.
  const limit = (box.width * box.size) / size;
  const fits = (text: string) => width(text) <= limit + FIT_EPSILON;

  // Lines are spans [start, end) of code points of the words joined by
  // single spaces; a cut line is a word too wide even at this size, drawn
  // as its span and an ellipsis. The wrap stops at the first word that finds
  // every line taken.
  const cps = [...words.join(" ")];
  const text = (start: number, end: number) => cps.slice(start, end).join("");
  // The longest start of the text from `start` that fits with an ellipsis.
  const cutEnd = (start: number) => {
    let stop = start;
    while (stop < cps.length && fits(`${text(start, stop + 1)}…`)) stop++;
    return stop;
  };
  type Line = { start: number; end: number; cut?: true };
  const lines: Line[] = [];
  let line: Line | null = null;
  // Set when a word is left over because every line is taken.
  let overflow = false;
  let at = 0;
  for (const word of words) {
    const start = at;
    const end = start + [...word].length;
    at = end + 1;
    const wide = !fits(word);
    if (!wide && line && fits(text(line.start, end))) {
      line.end = end;
      continue;
    }
    if (line) lines.push(line);
    line = null;
    if (lines.length === box.maxLines) {
      overflow = true;
      break;
    }
    if (!wide) {
      line = { start, end };
      continue;
    }
    // Too wide even at the floor: cut it alone on its line, never breaking
    // a piece onto the next.
    lines.push({ start, end: Math.min(cutEnd(start), end), cut: true });
  }
  if (line) lines.push(line);
  const draw = ({ start, end, cut }: Line) =>
    cut ? `${text(start, end)}…` : text(start, end);
  if (!overflow && !cutShort) return { lines: lines.map(draw), size };

  // The last line is the rest of the text, cut to the longest start that
  // fits with an ellipsis.
  const rest = lines.pop()!.start;
  return {
    lines: [...lines.map(draw), `${text(rest, cutEnd(rest)).trimEnd()}…`],
    size,
  };
}

/**
 * The largest size from `box.size` down to `box.minSize` at which the whole
 * label shows on `box.maxLines` lines. `fitDoorLabel` alone shrinks only
 * until the widest word fits, so it can cut a name that a smaller size still
 * shows whole. When even `box.minSize` cannot show it, the fit is
 * `fitDoorLabel`'s at `box.minSize`: a word too wide there shrinks the label
 * on down to `box.wordMinSize`, and what is still left over is cut with an
 * ellipsis. `measure` is as for `fitDoorLabel`.
 */
export function fitLabelWhole(
  label: string,
  measure: (text: string) => number,
  box: LabelBox,
): DoorLabelFit {
  const whole = label.trim().split(/\s+/).join(" ");
  const at = (size: number, wordMinSize: number) => {
    const scale = size / box.size;
    return fitDoorLabel(label, (text) => measure(text) * scale, {
      ...box,
      size,
      wordMinSize,
    });
  };
  for (let size = box.size; size > box.minSize; size--) {
    const fit = at(size, size);
    if (fit.lines.join(" ") === whole) return fit;
  }
  return at(box.minSize, box.wordMinSize);
}
