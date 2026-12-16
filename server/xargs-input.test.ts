// The xargs input reader (task 071e809f): the runs xargs makes from the text
// it reads. Each expected value is written by hand. When the box has GNU
// xargs, each row whose reading is known is also run through it, with a
// shell that only prints its arguments, to show the table is how GNU reads.

import { describe, expect, it } from "bun:test";
import { spawnSync } from "bun";

import { type XargsOption, type XargsRun, xargsRuns } from "./xargs-input.ts";

const opt = (name: string, value?: string): XargsOption =>
  value === undefined ? { name } : { name, value };
const append = (...items: (string | null)[]): XargsRun => ({ items });
const replace = (r: string, item: string | null): XargsRun => ({
  items: [item],
  replace: r,
});
const UNKNOWN = [append(null)];

type Row = {
  name: string;
  options: XargsOption[];
  input: string | null;
  runs: XargsRun[];
  // The options leave more than one reading open: GNU makes the runs of
  // one of them, so each of its runs is in the list.
  union?: boolean;
};

const rows: Row[] = [
  // Default: blanks and newlines end an item; quotes group; \ escapes.
  {
    name: "blanks and newlines",
    options: [],
    input: "  a\t b  \n\nc\n",
    runs: [append("a", "b", "c")],
  },
  {
    name: "an empty quoted item",
    options: [],
    input: "a '' b\n",
    runs: [append("a", "", "b")],
  },
  {
    name: "quotes inside a word",
    options: [],
    input: `a"b c"d 'e "f'\n`,
    runs: [append("ab cd", 'e "f')],
  },
  {
    name: "a backslash escapes a blank and a newline",
    options: [],
    input: "a\\ b c\\\nd\n",
    runs: [append("a b", "c\nd")],
  },
  {
    name: "no newline at the end",
    options: [],
    input: "a b",
    runs: [append("a", "b")],
  },
  // GNU stops at an unmatched quote and runs the items before it.
  {
    name: "an unmatched quote",
    options: [],
    input: "a 'b\nc\n",
    runs: [append("a")],
  },
  // xargs runs the command once, with no items, unless -r.
  { name: "empty input", options: [], input: "", runs: [append()] },
  { name: "empty input with -r", options: [opt("-r")], input: "", runs: [] },
  {
    name: "flags that do not change the reading",
    options: [opt("-t"), opt("-x"), opt("-P", "4"), opt("--verbose")],
    input: "a b\n",
    runs: [append("a", "b")],
  },
  // -e without a value only turns the end-of-file string off.
  {
    name: "-e alone",
    options: [opt("-e")],
    input: "a b",
    runs: [append("a", "b")],
  },
  // -0 and -d: the delimiter only; quotes and backslashes are text.
  {
    name: "-0",
    options: [opt("-0")],
    input: "a b\0'c\\\0\0d\0",
    runs: [append("a b", "'c\\", "", "d")],
  },
  {
    name: "--null",
    options: [opt("--null")],
    input: "a\0b",
    runs: [append("a", "b")],
  },
  {
    name: "-d ,",
    options: [opt("-d", ",")],
    input: "a,b c,,'d'\n",
    runs: [append("a", "b c", "", "'d'\n")],
  },
  // A word ends at a NUL: exec takes each word as a C string.
  {
    name: "-d , with a NUL in an item",
    options: [opt("-d", ",")],
    input: "a,b\0c,d",
    runs: [append("a", "b", "d")],
  },
  {
    name: "-d \\n",
    options: [opt("-d", "\\n")],
    input: "a b\n c\n",
    runs: [append("a b", " c")],
  },
  {
    name: "-d \\x2c",
    options: [opt("-d", "\\x2c")],
    input: "a,b",
    runs: [append("a", "b")],
  },
  {
    name: "-d \\054",
    options: [opt("-d", "\\054")],
    input: "a,b",
    runs: [append("a", "b")],
  },
  {
    name: "--delimiter=:",
    options: [opt("--delimiter", ":")],
    input: "a:b",
    runs: [append("a", "b")],
  },
  // -n: runs of N items.
  {
    name: "-n 2",
    options: [opt("-n", "2")],
    input: "a b c\n",
    runs: [append("a", "b"), append("c")],
  },
  {
    name: "--max-args=1 with -0",
    options: [opt("--max-args", "1"), opt("-0")],
    input: "a b\0c",
    runs: [append("a b"), append("c")],
  },
  // -L: runs of N lines; a line that ends in a blank goes on.
  {
    name: "-L 1",
    options: [opt("-L", "1")],
    input: "a b\nc\n",
    runs: [append("a", "b"), append("c")],
  },
  {
    name: "-L 1 with a trailing blank",
    options: [opt("-L", "1")],
    input: "a \nb\nc\n",
    runs: [append("a", "b"), append("c")],
  },
  {
    name: "-l alone is -L 1",
    options: [opt("-l")],
    input: "a\nb\n",
    runs: [append("a"), append("b")],
  },
  {
    name: "-L 2",
    options: [opt("-L", "2")],
    input: "a\nb\nc\n",
    runs: [append("a", "b"), append("c")],
  },
  // -I: one run per line; leading blanks go, trailing blanks stay, quotes
  // are read.
  {
    name: "-I {}",
    options: [opt("-I", "{}")],
    input: "  a  b  \nc\n",
    runs: [replace("{}", "a  b  "), replace("{}", "c")],
  },
  {
    name: "-I with quotes",
    options: [opt("-I", "@")],
    input: "'x y' z\n",
    runs: [replace("@", "x y z")],
  },
  {
    name: "-i alone is -I {}",
    options: [opt("-i")],
    input: "a\n",
    runs: [replace("{}", "a")],
  },
  {
    name: "-iR",
    options: [opt("-i", "R")],
    input: "a\n",
    runs: [replace("R", "a")],
  },
  {
    name: "--replace alone",
    options: [opt("--replace")],
    input: "a\n",
    runs: [replace("{}", "a")],
  },
  {
    name: "--replace=@",
    options: [opt("--replace", "@")],
    input: "a\n",
    runs: [replace("@", "a")],
  },
  {
    name: "-I with empty input",
    options: [opt("-I", "{}")],
    input: "",
    runs: [],
  },
  {
    name: "-I with -0: one run per item, blanks kept",
    options: [opt("-I", "{}"), opt("-0")],
    input: "a b\0  c\0",
    runs: [replace("{}", "a b"), replace("{}", "  c")],
  },
  // More than one reading: the runs of each.
  {
    name: "-n 1 and -I",
    options: [opt("-n", "1"), opt("-I", "{}")],
    input: "a b\n",
    runs: [append("a"), append("b"), replace("{}", "a b")],
    union: true,
  },
  {
    name: "-0 and -d ,",
    options: [opt("-0"), opt("-d", ",")],
    input: "a,b\0c",
    runs: [append("a,b", "c"), append("a", "b")],
    union: true,
  },
  // The text the hook cannot read.
  { name: "unknown input", options: [], input: null, runs: UNKNOWN },
  {
    name: "unknown input with -I",
    options: [opt("-I", "{}")],
    input: null,
    runs: [replace("{}", null)],
  },
  {
    name: "-a reads a file",
    options: [opt("-a", "list")],
    input: "a",
    runs: UNKNOWN,
  },
  {
    name: "--arg-file with -I",
    options: [opt("--arg-file", "list"), opt("-I", "{}")],
    input: "a",
    runs: [replace("{}", null)],
  },
  {
    name: "-E stops at a word",
    options: [opt("-E", "END")],
    input: "a END b",
    runs: UNKNOWN,
  },
  {
    name: "-eEND",
    options: [opt("-e", "END")],
    input: "a END b",
    runs: UNKNOWN,
  },
  {
    name: "-s cuts by size",
    options: [opt("-s", "100")],
    input: "a b",
    runs: UNKNOWN,
  },
  {
    name: "a NUL in default mode",
    options: [],
    input: "a\0b",
    runs: UNKNOWN,
  },
  {
    name: "-d with two characters",
    options: [opt("-d", "ab")],
    input: "a",
    runs: UNKNOWN,
  },
  {
    name: "-n that is not a number",
    options: [opt("-n", "x")],
    input: "a",
    runs: UNKNOWN,
  },
  {
    name: "-L 0",
    options: [opt("-L", "0")],
    input: "a",
    runs: UNKNOWN,
  },
  {
    name: "an option the grammar does not know",
    options: [opt("--frobnicate")],
    input: "a",
    runs: UNKNOWN,
  },
];

describe("xargsRuns", () => {
  it.each(rows.map((row) => [row.name, row] as const))("%s", (_, row) => {
    expect(xargsRuns(row.options, row.input)).toStrictEqual(row.runs);
  });
});

// GNU xargs on this box, or null.
const gnu = (() => {
  try {
    const version = spawnSync(["xargs", "--version"]);
    return version.stdout.toString().includes("GNU findutils");
  } catch {
    return false;
  }
})();

// Each run prints its arguments, each one ended by NUL, and then \x01.
const PRINT = 'for a; do printf "%s\\0" "$a"; done; printf "\\001"';

function argv(option: XargsOption): string[] {
  if (option.value === undefined) return [option.name];
  if (option.name.startsWith("--")) return [`${option.name}=${option.value}`];
  if (["-i", "-l", "-e"].includes(option.name))
    return [option.name + option.value];
  return [option.name, option.value];
}

function gnuRuns(row: Row): XargsRun[] {
  const r = row.runs.find((run) => run.replace)?.replace;
  const result = spawnSync({
    cmd: [
      "xargs",
      ...row.options.flatMap(argv),
      "sh",
      "-c",
      PRINT,
      "sh",
      ...(r ? [r] : []),
    ],
    stdin: Buffer.from(row.input ?? ""),
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LC_ALL: "C" },
  });
  const out = result.stdout.toString();
  return out
    .split("\x01")
    .slice(0, -1)
    .map((run) => {
      const items = run.split("\0").slice(0, -1);
      return r ? replace(r, items[0]) : append(...items);
    });
}

describe.skipIf(!gnu)("the table is how GNU xargs reads", () => {
  const known = rows.filter(
    (row) =>
      row.input !== null && row.runs.every((run) => !run.items.includes(null)),
  );
  it.each(known.map((row) => [row.name, row] as const))("%s", (_, row) => {
    const runs = gnuRuns(row);
    if (row.union) {
      expect(runs.length).toBeGreaterThan(0);
      for (const run of runs) expect(row.runs).toContainEqual(run);
    } else {
      expect(runs).toStrictEqual(row.runs);
    }
  });
});
