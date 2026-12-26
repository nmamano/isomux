// An agent marks a part of its answer that a voice call does not read, such as
// a link, a list, code or a table (task 392b4644). The server takes the mark
// out before the text becomes a chat entry, so no chat, copy or log has it.
// This runs on the server's main thread: each step takes linear time.

export const CHAT_ONLY_OPEN = "<chat-only>";
export const CHAT_ONLY_CLOSE = "</chat-only>";

const TAG = new RegExp(`${CHAT_ONLY_OPEN}|${CHAT_ONLY_CLOSE}`, "gi");

// text: the reply with no mark. metadata: only when a part was marked. A tag
// with no partner hides nothing, and a tag in code is text.
export function splitChatOnly(reply: string): {
  text: string;
  metadata?: { callText: string };
} {
  const tags = tagsOutsideCode(reply);
  if (tags.length === 0) return { text: reply };
  // The text before, between and after the tags. A marked part is the piece
  // between a start and the end right after it.
  const pieces = [...tags, null].map((tag, i): Piece => {
    const before = tags[i - 1];
    const text = reply.slice(before?.end ?? 0, tag?.start);
    const marked =
      before?.opens === true && tag?.opens === false && text.trim() !== "";
    return { text, marked, block: marked && text.includes("\n") };
  });
  const text = joined(pieces, false);
  return pieces.some(({ marked }) => marked)
    ? { text, metadata: { callText: joined(pieces, true).trim() } }
    : { text };
}

interface Piece {
  text: string;
  marked: boolean;
  // Marked, with a line break in it: a paragraph of its own.
  block: boolean;
}

// The pieces as one text. Where a block or a line with only a tag was, it has
// one paragraph break, so a table or a list still renders.
function joined(pieces: Piece[], forCall: boolean): string {
  const out: string[] = [];
  // The last line of the text so far is blank.
  let atLineStart = true;
  let breaks = false;
  pieces.forEach(({ text, marked, block }, i) => {
    breaks ||= block || pieces[i - 1]?.block === true;
    if (text === "" || (forCall && marked)) return;
    let next = text;
    if (i > 0 && (breaks || (atLineStart && /^[ \t\r]*\n/.test(text)))) {
      // Its first line with words keeps its indentation.
      next = text.replace(/^(?:[ \t\r]*\n)+/, "");
      breaks = next.trim() === "";
      if (breaks) return;
      trimEnd(out);
      if (out.length > 0) out.push("\n\n");
    }
    out.push(next);
    const line = next.lastIndexOf("\n") + 1;
    atLineStart = (line > 0 || atLineStart) && next.slice(line).trim() === "";
  });
  if (breaks) trimEnd(out);
  return out.join("");
}

function trimEnd(texts: string[]): void {
  while (texts.length > 0 && texts[texts.length - 1].trim() === "") texts.pop();
  if (texts.length > 0) texts.push(texts.pop()!.trimEnd());
}

interface Tag {
  start: number;
  end: number;
  opens: boolean;
}

function tagsOutsideCode(text: string): Tag[] {
  const tags = [...text.matchAll(TAG)].map(({ index, 0: tag }): Tag => ({
    start: index,
    end: index + tag.length,
    opens: tag.length === CHAT_ONLY_OPEN.length,
  }));
  if (tags.length === 0) return tags;
  const code = codeRanges(text);
  let at = 0;
  return tags.filter(({ start }) => {
    while (at < code.length && code[at].end <= start) at++;
    return at === code.length || start < code[at].start;
  });
}

interface Range {
  start: number;
  end: number;
}

// A line that can start or end a code block, also in a list or a quote.
const FENCE_LINE =
  /^(?:[ \t>]|[-*+][ \t]|\d{1,9}[.)][ \t])*(`{3,}|~{3,})([^\n]*)$/gm;

// The code blocks and code spans that have an end, in order.
function codeRanges(text: string): Range[] {
  const lines = [...text.matchAll(FENCE_LINE)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    char: m[1][0],
    length: m[1].length,
    ends: m[2].trim() === "",
    // "```x```" on one line is a code span.
    starts: m[1][0] === "~" || !m[2].includes("`"),
    // The longest line after this one that ends a block with these characters.
    longestEnd: 0,
  }));
  const longest: Record<string, number> = {};
  for (const line of lines.toReversed()) {
    line.longestEnd = longest[line.char] ?? 0;
    if (line.ends) longest[line.char] = Math.max(line.longestEnd, line.length);
  }
  const ranges: Range[] = [];
  let from = 0;
  for (let i = 0; i < lines.length; i++) {
    const { start, char, length, starts, longestEnd } = lines[i];
    if (!starts || longestEnd < length) continue;
    do i++;
    while (
      !lines[i].ends ||
      lines[i].char !== char ||
      lines[i].length < length
    );
    ranges.push(...codeSpans(text, from, start), {
      start,
      end: lines[i].end,
    });
    from = lines[i].end;
  }
  ranges.push(...codeSpans(text, from, text.length));
  return ranges;
}

// A code span ends at the next run of as many backticks in its paragraph.
function codeSpans(text: string, from: number, to: number): Range[] {
  const spans: Range[] = [];
  let runs: Range[] = [];
  const endParagraph = () => {
    const partner: number[] = [];
    const nextOf = new Map<number, number>();
    for (let i = runs.length - 1; i >= 0; i--) {
      const length = runs[i].end - runs[i].start;
      partner[i] = nextOf.get(length) ?? -1;
      nextOf.set(length, i);
    }
    for (let i = 0; i < runs.length; i++) {
      if (partner[i] === -1) continue;
      spans.push({ start: runs[i].start, end: runs[partner[i]].end });
      i = partner[i];
    }
    runs = [];
  };
  for (const m of text.slice(from, to).matchAll(/`+|\n[ \t\r]*(?=\n)/g)) {
    const start = from + m.index;
    if (m[0][0] === "`") runs.push({ start, end: start + m[0].length });
    else endParagraph();
  }
  endParagraph();
  return spans;
}
