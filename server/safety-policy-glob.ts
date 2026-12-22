// Whether a glob segment (*, ?, [...]) can match a name, as bash reads it.
// The text has lost its quotes, and nocaseglob and globasciiranges may be set
// either way, so where bash could read a bracket in more than one way, each
// reading counts (task 813e0ab1).

/** True when a glob segment can match all of `name`, with case or without. */
export function globMatches(segment: string, name: string): boolean {
  return (
    matchesAs(segment, name, false) ||
    matchesAs(segment.toLowerCase(), name.toLowerCase(), true)
  );
}

/** The segment without its brackets, each up to where bash ends it. */
export function withoutBrackets(segment: string): string {
  let text = "";
  const last = segment.lastIndexOf("]");
  for (let i = 0; i < segment.length; i++) {
    const [end] =
      segment[i] === "[" && i < last
        ? bracketEnds(segment, i, "", false, null)
        : [];
    if (end) i = end.at;
    else text += segment[i];
  }
  return text;
}

function matchesAs(segment: string, name: string, folded: boolean): boolean {
  // The offsets in segment that a match of the name so far can reach.
  let reached = new Set<number>();
  const reach = (set: Set<number>, at: number) => {
    // A * can match nothing.
    while (!set.has(at)) {
      set.add(at);
      if (segment[at] !== "*") return;
      at++;
    }
  };
  reach(reached, 0);
  const last = segment.lastIndexOf("]");
  const readings = readingsOf(segment, folded);
  for (const char of name.split("")) {
    const next = new Set<number>();
    for (const at of reached) {
      const c = segment[at];
      if (c === "*") {
        reach(next, at);
        continue;
      }
      let ends: BracketEnd[] = [];
      if (c === "[" && at < last) {
        const key = char + at;
        ends =
          readings.get(key) ?? bracketEnds(segment, at, char, folded, last);
        readings.set(key, ends);
      }
      if (ends.length) {
        for (const end of ends) if (end.takes) reach(next, end.at + 1);
      } else if (c === "?" || c === char) reach(next, at + 1);
    }
    reached = next;
    if (reached.size === 0) return false;
  }
  return reached.has(segment.length);
}

// One segment is asked for many names in a row, and names share characters:
// the readings of the last segment's brackets, by character and offset, so a
// long segment is scanned once per character.
type Readings = { segment: string; ends: Map<string, BracketEnd[]> };
const lastReadings: (Readings | undefined)[] = [];

function readingsOf(segment: string, folded: boolean): Readings["ends"] {
  let known = lastReadings[Number(folded)];
  if (known?.segment !== segment) {
    known = { segment, ends: new Map() };
    lastReadings[Number(folded)] = known;
  }
  return known.ends;
}

const LETTER = /^[A-Za-z]$/;
// The ASCII characters of each class. Asked for an ASCII character only.
const CLASSES: Record<string, RegExp> = {
  alnum: /^[A-Za-z0-9]$/,
  alpha: LETTER,
  ascii: /^[\0-\x7f]$/,
  blank: /^[ \t]$/,
  cntrl: /^[^ -~]$/,
  digit: /^[0-9]$/,
  graph: /^[!-~]$/,
  lower: /^[a-z]$/,
  print: /^[ -~]$/,
  punct: /^[!-/:-@[-`{-~]$/,
  space: /^[ \t-\r]$/,
  upper: /^[A-Z]$/,
  word: /^\w$/,
  xdigit: /^[A-Fa-f0-9]$/,
};

type BracketEnd = { at: number; takes: boolean };

/**
 * The offsets where the bracket that opens at `open` can end, and whether it
 * then takes `char`. The first is where bash ends it: not at a ] that comes
 * first, or that closes a class. The text does not show a quoted ], which is
 * a member, so each ] up to the next [ can be the end too, and `last`, the
 * last ] of the segment; with null, the first end only. Empty: no end, and
 * the [ is text. Not read: a quoted ! or ^ that comes first, and a quoted -
 * in a negated bracket; the text cannot show either.
 */
function bracketEnds(
  segment: string,
  open: number,
  char: string,
  folded: boolean,
  last: number | null,
  classes = true,
): BracketEnd[] {
  const ends: BracketEnd[] = [];
  const negated = segment[open + 1] === "!" || segment[open + 1] === "^";
  const first = open + (negated ? 2 : 1);
  // may: some reading of the members holds char. must: each reading does.
  let may = false;
  let must = false;
  const add = (canHold: boolean, holds = canHold) => {
    may ||= canHold;
    must ||= holds;
  };
  // null: an element the check does not know, so any character. A locale can
  // sort punctuation before digits and letters (globasciiranges off), so a
  // range from or to punctuation can hold any character (it can also be a
  // quoted - before a range or a class: [9"-"-z]), and only a range inside
  // a-z, A-Z or 0-9 surely holds what ASCII puts in it. A backward range
  // matches nothing. The ends and the - count: a quoted - is a member.
  const addRange = (from: string | null, to: string | null) => {
    if (from === null || to === null || !/^[A-Za-z0-9]{2}$/.test(from + to))
      return add(true, false);
    const inside = from <= char && char <= to;
    const sure = /^(?:[a-z]{2}|[A-Z]{2}|[0-9]{2})$/.test(from + to);
    add(inside || [from, to, "-"].includes(char), inside && sure);
  };
  // The [:class:], [=c=] or [.c.] at `at`.
  const unclosed = new Set<string>();
  let anyElement = false;
  const element = (at: number) => {
    const kind = segment[at + 1];
    if (!classes || segment[at] !== "[" || !/^[:=.]$/.test(kind ?? ""))
      return null;
    if (unclosed.has(kind)) return null;
    const close = segment.indexOf(`${kind}]`, at + 2);
    if (close === -1) {
      unclosed.add(kind);
      return null;
    }
    anyElement = true;
    const name = segment.slice(at + 2, close);
    return { kind, name, next: close + 2 };
  };
  const single = (name: string) => (/^[\0-\x7f]$/.test(name) ? name : null);

  // Past this offset only `last` can be an end.
  let limit = Infinity;
  let rangeFrom: string | null | undefined;
  for (let at = first; at < segment.length;) {
    if (segment[at] === "]" && at > first) {
      if (at < limit || at === last)
        ends.push({ at, takes: negated ? !must : may });
      if (ends.length === 1 && limit === Infinity) {
        const following = segment.indexOf("[", at);
        limit = following === -1 ? segment.length : following;
      }
      if (last === null || at >= last) break;
      // Not the end, so the ] of a range [a-\]].
      if (rangeFrom !== undefined) {
        addRange(rangeFrom, "]");
        rangeFrom = undefined;
        at++;
        continue;
      }
    }
    let from: string | null = segment[at];
    let next = at + 1;
    const found = element(at);
    if (found) {
      next = found.next;
      if (found.kind === ":") {
        const known = Object.hasOwn(CLASSES, found.name)
          ? folded && /^(?:upper|lower)$/.test(found.name)
            ? LETTER
            : CLASSES[found.name]
          : null;
        const ascii = single(char) !== null;
        add(!known || !ascii || known.test(char), known?.test(char) ?? false);
        at = next;
        continue;
      }
      from = single(found.name);
    }
    if (found?.kind === "=" || segment[next] !== "-") {
      add(from === null || from === char, from === char);
      at = next;
      continue;
    }
    if (segment[next + 1] === "]") {
      add(
        from === null || from === char || char === "-",
        from === char || char === "-",
      );
      rangeFrom = from;
      at = next + 1;
      continue;
    }
    const end = element(next + 1);
    if (end?.kind === ".") {
      addRange(from, single(end.name));
      at = end.next;
    } else {
      addRange(from, segment[next + 1] ?? null);
      at = next + 2;
    }
  }
  // No end past a class: its own ] is the end.
  return ends.length === 0 && anyElement
    ? bracketEnds(segment, open, char, folded, last, false)
    : ends;
}
