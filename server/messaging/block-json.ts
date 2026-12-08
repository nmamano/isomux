// The JSON rules of a messaging delivery block (WhatsApp, Discord and
// Telegram): the JSON escapes <, >, & and the two Unicode line separators,
// so the block has exactly one opening and one closing tag on lines of their
// own, and a text that does not fit is cut a whole code point at a time,
// with a marker.

const ANGLE_ESCAPES: Record<string, string> = {
  "<": "\\u003c",
  ">": "\\u003e",
  "&": "\\u0026",
  "\u2028": "\\u2028",
  "\u2029": "\\u2029",
};

// JSON with every <, > and & as a \u escape: still valid, with the same values.
// JSON.stringify keeps U+2028 and U+2029 as they are, and a reader may take
// them as line breaks, so they are escaped too: the JSON stays one line.
export function escapedJson(value: unknown): string {
  return JSON.stringify(value).replace(
    /[<>&\u2028\u2029]/g,
    (c) => ANGLE_ESCAPES[c],
  );
}

// The escaped length of a string between its quotes.
export function escapedLength(text: string): number {
  return escapedJson(text).length - 2;
}

export const CUT_MARKER = "…[cut]";
const MARKER_COST = escapedLength(CUT_MARKER);

// The longest whole-code-point prefix whose escaped text, with the marker,
// fits `share`.
export function cutTo(text: string, share: number): string {
  let used = MARKER_COST;
  let units = 0;
  for (const codePoint of text) {
    used += escapedLength(codePoint);
    if (used > share) break;
    units += codePoint.length;
  }
  return text.slice(0, units) + CUT_MARKER;
}
