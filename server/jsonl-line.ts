// The values in one line of an append-only JSONL log. A short write (a full
// disk) can cut an entry, or leave out its newline so the next entry follows
// on the same line. Such a line is torn: every whole object in it is kept, in
// order, and only the cut part is lost.
//
// A line that does not parse is read from left to right. Each `{"` is a
// start; at a start, the value is the object that JSON.parse reads from it,
// when that object ends at end of line or right before the next `{"`. A start
// inside a value already taken is skipped; a start that gives no value is part
// of the cut part. When the cut falls right after a nested object and the next
// entry follows, that nested object is a value: no reader can tell it from an
// entry, so the caller's shape check drops it.
//
// Cost: one string-aware scan and at most one JSON.parse per start, so at
// most (starts in the line) x (line length), and only for a torn line. A whole
// line costs one JSON.parse.
export function jsonlLineValues(line: string): {
  values: unknown[];
  torn: boolean;
} {
  if (!line.trim()) return { values: [], torn: false };
  try {
    return { values: [JSON.parse(line)], torn: false };
  } catch {
    // Torn: read its whole objects below.
  }
  const values: unknown[] = [];
  let start = line.indexOf('{"');
  while (start !== -1) {
    const end = objectEnd(line, start);
    const next = end + 1;
    if (end !== -1 && (next === line.length || line.startsWith('{"', next))) {
      try {
        const value: unknown = JSON.parse(line.slice(start, next));
        if (value && typeof value === "object" && !Array.isArray(value)) {
          values.push(value);
          start = next === line.length ? -1 : next;
          continue;
        }
      } catch {
        // Not a whole object: this start is in the cut part.
      }
    }
    start = line.indexOf('{"', start + 1);
  }
  return { values, torn: true };
}

// The index of the `}` that closes the object at `start`, read with JSON's
// string and escape rules; -1 when the line ends first.
function objectEnd(line: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < line.length; i++) {
    const c = line[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") {
      depth--;
      if (depth === 0) return c === "}" ? i : -1;
    }
  }
  return -1;
}

// The values of every line of a JSONL text, torn lines included.
export function jsonlValues(text: string): unknown[] {
  return text.split("\n").flatMap((line) => jsonlLineValues(line).values);
}

// The entries of a transcript text (an agent's or a scheduled run's): the
// values with a string id. A value from a torn line also needs a string kind,
// which drops most nested objects a torn line gives as values. A read that
// meets torn lines logs the file and their count, never content.
export function transcriptEntries<T>(text: string, file: string): T[] {
  const entries: T[] = [];
  let tornLines = 0;
  for (const line of text.split("\n")) {
    const { values, torn } = jsonlLineValues(line);
    if (torn) tornLines++;
    for (const value of values) {
      const v = value as { id?: unknown; kind?: unknown } | null;
      if (typeof v?.id === "string" && (!torn || typeof v.kind === "string"))
        entries.push(value as T);
    }
  }
  if (tornLines > 0)
    console.warn(
      `${file}: ${tornLines} torn line(s); kept their whole entries`,
    );
  return entries;
}
