// The xargs input reader (task 071e809f): the runs xargs makes from the text
// it reads, as GNU findutils xargs reads it (xargs.c read_line and
// read_string). The safety hook checks each run as a command of its own
// (takeXargsRuns in safety-policy-payloads.ts).

/** One xargs option as the wrapper grammar reads it (`-I`, `--null`), and
 *  its value when it has one. unread: the hook cannot read the value. */
export type XargsOption = { name: string; value?: string; unread?: true };

/**
 * One command run xargs makes. Without `replace`, `items` are appended to
 * the command's words. With `replace`, the run has one item, and xargs puts
 * it in place of each `replace` string in the command's words; a null
 * `replace` is a string the hook cannot read, which any word may hold. A
 * null item stands for words the hook cannot read: any number of words, or
 * none.
 */
export type XargsRun = { items: (string | null)[]; replace?: string | null };

// Options that do not change the runs xargs makes. Any other option the
// hook does not know may.
const PLAIN_OPTIONS = [
  "-t",
  "--verbose",
  "-x",
  "--exit",
  "-P",
  "--max-procs",
  "-p",
  "--interactive",
  "-o",
  "--open-tty",
  "--process-slot-var",
  "--show-limits",
  "--help",
  "--version",
];

/** How xargs groups its items into runs: -I, -L, -n, or all in one. */
type Grouping =
  | { replace: string | null }
  | { lines: number }
  | { args: number }
  | { all: true };

/**
 * The runs xargs makes from `input` under `options`. input null: the hook
 * cannot read the text xargs reads. When the options leave more than one
 * reading open (-I with -L or -n, -0 with -d), the runs of each reading are
 * listed: GNU lets the last of them win, other versions differ.
 */
export function xargsRuns(
  options: readonly XargsOption[],
  input: string | null,
): XargsRun[] {
  const groupings: Grouping[] = [];
  const delimiters: (string | null)[] = [];
  let unknown = input === null;
  let skipEmpty = false;
  const count = (value: string | undefined, fallback?: number) => {
    if (value === undefined && fallback !== undefined) return fallback;
    if (value === undefined || !/^\d+$/.test(value) || Number(value) < 1) {
      unknown = true;
      return 1;
    }
    return Number(value);
  };
  for (const { name, value, unread } of options) {
    // A value the hook cannot read changes only what its option changes.
    if (unread) {
      if (["-I", "-i", "--replace"].includes(name))
        groupings.push({ replace: null });
      if (!PLAIN_OPTIONS.includes(name)) unknown = true;
      continue;
    }
    switch (name) {
      case "-I":
      case "-i":
      case "--replace": {
        const pattern = value ?? (name === "-I" ? undefined : "{}");
        if (!pattern) unknown = true;
        else groupings.push({ replace: pattern });
        break;
      }
      case "-L":
      case "-l":
      case "--max-lines":
        groupings.push({ lines: count(value, name === "-L" ? undefined : 1) });
        break;
      case "-n":
      case "--max-args":
        groupings.push({ args: count(value) });
        break;
      case "-0":
      case "--null":
        delimiters.push("\0");
        break;
      case "-d":
      case "--delimiter": {
        const delimiter = value === undefined ? null : readDelimiter(value);
        if (delimiter === null) unknown = true;
        else delimiters.push(delimiter);
        break;
      }
      case "-r":
      case "--no-run-if-empty":
        skipEmpty = true;
        break;
      // An end-of-file string, a size limit and a file of items: the hook
      // does not read where the input stops or how it splits.
      case "-E":
      case "-e":
      case "--eof":
        if (value) unknown = true;
        break;
      case "-s":
      case "--max-chars":
      case "-a":
      case "--arg-file":
        unknown = true;
        break;
      default:
        if (!PLAIN_OPTIONS.includes(name)) unknown = true;
    }
  }
  if (!groupings.length) groupings.push({ all: true });
  if (!delimiters.length) delimiters.push(null);
  const runs: XargsRun[] = [];
  const seen = new Set<string>();
  const add = (run: XargsRun) => {
    const key = JSON.stringify(run);
    if (seen.has(key)) return;
    seen.add(key);
    runs.push(run);
  };
  for (const grouping of groupings) {
    const replace = "replace" in grouping ? grouping.replace : undefined;
    if (unknown) {
      add({ items: [null], ...(replace === undefined ? {} : { replace }) });
      continue;
    }
    for (const delimiter of delimiters) {
      const read = readItems(input!, delimiter, replace !== undefined);
      if (!read) {
        add({ items: [null], ...(replace === undefined ? {} : { replace }) });
        continue;
      }
      for (const run of group(read, grouping, skipEmpty)) add(run);
    }
  }
  return runs;
}

/** An item, and the line count xargs has reached when it returns it. */
type Item = { text: string | null; lines: number };

/** The items, and whether xargs stops at an unmatched quote: it then runs
 *  what it has read and exits, with no empty run. */
type Read = { items: Item[]; stopped: boolean };

/**
 * The items xargs reads, with the line count after each. delimiter null:
 * blanks and newlines end an item, and quotes and backslashes are read;
 * replace mode reads one item per line. null: a NUL in that mode.
 */
function readItems(
  text: string,
  delimiter: string | null,
  replaceMode: boolean,
): Read | null {
  const items: Item[] = [];
  let lines = 0;
  if (delimiter !== null) {
    const pieces = text.split(delimiter);
    // The text after the last delimiter is an item only when not empty.
    if (pieces[pieces.length - 1] === "") pieces.pop();
    pieces.forEach((piece, i) => {
      if (i < pieces.length - 1 || text.endsWith(delimiter)) lines++;
      // A NUL ends the C string exec takes. With -I it would also end the
      // word the item is put in, which a run does not show: unknown.
      const nul = piece.indexOf("\0");
      items.push({
        text: nul === -1 ? piece : replaceMode ? null : piece.slice(0, nul),
        lines,
      });
    });
    return { items, stopped: false };
  }
  if (text.includes("\0")) return null;
  const blank = (c: string | undefined) => c === " " || c === "\t";
  const space = (c: string) => /^[ \t\n\v\f\r]$/.test(c);
  type State = "space" | "norm" | "quote" | "backslash";
  let state: State = "space";
  let quote = "";
  let current = "";
  let previous: string | undefined;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const prev = previous;
    previous = c;
    if (state === "space") {
      if (space(c)) continue;
      state = "norm";
    }
    if (state === "norm") {
      if (c === "\n") {
        if (!blank(prev)) lines++;
        // Only a quote leaves the item empty here: `''` is an item.
        items.push({ text: current, lines });
        current = "";
        state = "space";
        continue;
      }
      if (!replaceMode && blank(c)) {
        items.push({ text: current, lines });
        current = "";
        state = "space";
        continue;
      }
      if (c === "\\") {
        state = "backslash";
        continue;
      }
      if (c === "'" || c === '"') {
        state = "quote";
        quote = c;
        continue;
      }
      current += c;
      continue;
    }
    if (state === "quote") {
      // A newline in a quote: xargs runs what it has read and stops.
      if (c === "\n") return { items, stopped: true };
      if (c === quote) {
        state = "norm";
        continue;
      }
      current += c;
      continue;
    }
    state = "norm";
    current += c;
  }
  // At the end, an empty item is no item, even an unmatched quote.
  if (current === "") return { items, stopped: false };
  if (state === "quote") return { items, stopped: true };
  items.push({ text: current, lines });
  return { items, stopped: false };
}

/** The runs xargs makes of its items under one grouping. */
function group(
  { items, stopped }: Read,
  grouping: Grouping,
  skipEmpty: boolean,
): XargsRun[] {
  skipEmpty ||= stopped;
  if ("replace" in grouping)
    return items.map((item) => ({
      items: [item.text],
      replace: grouping.replace,
    }));
  if ("all" in grouping)
    return items.length || !skipEmpty
      ? [{ items: items.map((item) => item.text) }]
      : [];
  const runs: XargsRun[] = [];
  let pending: (string | null)[] = [];
  let base = 0;
  for (const item of items) {
    pending.push(item.text);
    const full =
      "args" in grouping
        ? pending.length >= grouping.args
        : item.lines - base >= grouping.lines;
    if (full) {
      runs.push({ items: pending });
      pending = [];
      base = item.lines;
    }
  }
  if (pending.length || (!runs.length && !skipEmpty))
    runs.push({ items: pending });
  return runs;
}

/** The delimiter -d names: one character, or an escape. null: xargs
 *  refuses it, or the hook does not read it. */
function readDelimiter(value: string): string | null {
  if (value.length === 1) return value.charCodeAt(0) < 0x80 ? value : null;
  const simple: Record<string, string> = {
    a: "\x07",
    b: "\b",
    f: "\f",
    n: "\n",
    r: "\r",
    t: "\t",
    v: "\v",
    "\\": "\\",
  };
  if (value.length === 2 && value[0] === "\\" && simple[value[1]])
    return simple[value[1]];
  const hex = /^\\x([0-9a-fA-F]{1,2})$/.exec(value);
  if (hex) return String.fromCharCode(parseInt(hex[1], 16));
  const octal = /^\\([0-7]{1,3})$/.exec(value);
  if (octal && parseInt(octal[1], 8) <= 0xff)
    return String.fromCharCode(parseInt(octal[1], 8));
  return null;
}
