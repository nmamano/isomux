/**
 * The programs that print the files they name, and which of their words are
 * those files (task ea403755).
 */

import { longReadings } from "./getopt.ts";
import { SHUF_TABLE, SORT_TABLE } from "./safety-policy-options.ts";
import { CONTENT_READERS } from "./safety-policy-read-only.ts";
import type { ShellWord } from "./safety-policy-words.ts";
import { SED_LONG_OPTIONS } from "./sed-script.ts";

/** Bash commands that print the files they name. Every bare operand is a
 *  path, but for those with a grammar of their own in READER_GRAMMAR. */
const FILE_READ_COMMANDS = [
  ...CONTENT_READERS,
  // They can also write a file or run a program, or no check lists them.
  "less",
  "more",
  "bat",
  "batcat",
  "xxd",
  "base32",
  "base64",
  "basenc",
  "diff3",
  "fmt",
  "iconv",
  "join",
  "pr",
  "ptx",
  "sdiff",
  "tsort",
  "uniq",
  // Every operand counts, SQL included: a statement is never a sensitive name.
  "sqlite3",
];

// Per-command grammar for the Bash-side readers.
// `cat .env` is easy: every bare operand is a path. `grep`, `rg`, `sed` and
// `awk` are not - their FIRST bare operand is the pattern or the script, so the
// naive "check every non-flag word" rule denies `grep id_rsa ~/.ssh/config` for
// something the agent was searching FOR, not reading.
//
// Telling the two apart needs to know, per command, which flags eat the next
// token: `rg -r id_rsa KEY notes.txt` names no path at all (`-r` is rg's
// --replace), while `grep -r id_rsa notes.txt` does (grep's -r is boolean
// --recursive). The same letter, opposite arity, which is why this is keyed by
// command name - the same reasoning as WRAPPERS in shell-wrappers.ts.
//
// A flag in no set is UNKNOWN and treated as consuming NOTHING. That direction
// is deliberate: guessing "consumes a value" would step over a real path and
// miss a secret read, while guessing "stands alone" at worst checks a flag's
// value as if it were a path, which can only over-block.
type ReaderGrammar = {
  /** Flags that consume the next token as their value. */
  value: Set<string>;
  /** Value flags whose value names a file the command reads - a pattern file
   *  (`grep -f patterns`) or a file SELECTOR (`grep --include=.env`, which is
   *  the same request as naming the file, and the same thing isSensitiveFile
   *  already checks for the Grep tool's `glob` field). */
  pathValue: Set<string>;
  /** True when the first bare operand is a pattern/script rather than a path. */
  firstOperandIsPattern: boolean;
  /** Flags that SUPPLY the pattern/script, so every bare operand is a path. */
  patternFlags: Set<string>;
  /** pathValue flags whose value is a GLOB with rg's negation grammar, where a
   *  leading `!` means "exclude". Only these: everywhere else a leading `!` is
   *  an ordinary first character of a filename (`grep -f '!patterns.pem'`). */
  negatableGlobs: Set<string>;
  /** Flags that take two words, a name and its value (jq --arg). With one
   *  in pathValue, the value is a file. */
  pairs?: Set<string>;
  /** Every long option name of the program, for its prefixes (getopt.ts).
   *  Absent: the program reads only the full names. */
  long?: readonly string[];
};

function plainReader(): ReaderGrammar {
  // Deliberately empty flag sets: with no first-operand ambiguity to resolve,
  // every non-flag token is a path candidate, exactly as it was before this
  // table existed. A value that is not a path (`head -n 5 .env`: the `5`) gets
  // checked and simply isn't sensitive.
  return {
    value: new Set(),
    pathValue: new Set(),
    firstOperandIsPattern: false,
    patternFlags: new Set(),
    negatableGlobs: new Set(),
  };
}

const GREP_GRAMMAR: ReaderGrammar = {
  value: new Set([
    "-e",
    "--regexp",
    "-f",
    "--file",
    "-m",
    "--max-count",
    "-A",
    "--after-context",
    "-B",
    "--before-context",
    "-C",
    "--context",
    "-d",
    "--directories",
    "-D",
    "--devices",
    "--include",
    "--exclude",
    "--exclude-from",
    "--exclude-dir",
    "--label",
    "--binary-files",
    "--group-separator",
  ]),
  pathValue: new Set(["-f", "--file", "--exclude-from", "--include"]),
  firstOperandIsPattern: true,
  patternFlags: new Set(["-e", "--regexp", "-f", "--file"]),
  // grep's --include has no negation grammar; --exclude is the negative form
  // and is not a pathValue at all.
  negatableGlobs: new Set(),
  // GNU grep 3.11 --help.
  long: [
    "after-context",
    "basic-regexp",
    "before-context",
    "binary",
    "binary-files",
    "byte-offset",
    "color",
    "colour",
    "context",
    "count",
    "dereference-recursive",
    "devices",
    "directories",
    "exclude",
    "exclude-dir",
    "exclude-from",
    "extended-regexp",
    "file",
    "files-with-matches",
    "files-without-match",
    "fixed-strings",
    "group-separator",
    "help",
    "ignore-case",
    "include",
    "initial-tab",
    "invert-match",
    "label",
    "line-buffered",
    "line-number",
    "line-regexp",
    "max-count",
    "no-filename",
    "no-group-separator",
    "no-ignore-case",
    "no-messages",
    "null",
    "null-data",
    "only-matching",
    "perl-regexp",
    "quiet",
    "recursive",
    "regexp",
    "silent",
    "text",
    "version",
    "with-filename",
    "word-regexp",
  ],
};

const RG_GRAMMAR: ReaderGrammar = {
  value: new Set([
    "-e",
    "--regexp",
    "-f",
    "--file",
    "-g",
    "--glob",
    "--iglob",
    "-t",
    "--type",
    "-T",
    "--type-not",
    "--type-add",
    "-m",
    "--max-count",
    "-A",
    "--after-context",
    "-B",
    "--before-context",
    "-C",
    "--context",
    "-M",
    "--max-columns",
    // rg's -r is --replace and takes a value; grep's -r is boolean --recursive.
    "-r",
    "--replace",
    "-d",
    "--max-depth",
    "--max-filesize",
    "--ignore-file",
    "--path-separator",
    "--sort",
    "--sortr",
    "--pre",
    "--colors",
    "-j",
    "--threads",
    "-E",
    "--encoding",
    "--context-separator",
    "--field-match-separator",
  ]),
  pathValue: new Set([
    "-f",
    "--file",
    "--ignore-file",
    "-g",
    "--glob",
    "--iglob",
  ]),
  firstOperandIsPattern: true,
  patternFlags: new Set(["-e", "--regexp", "-f", "--file"]),
  negatableGlobs: new Set(["-g", "--glob", "--iglob"]),
};

const AG_GRAMMAR: ReaderGrammar = {
  value: new Set([
    "-A",
    "--after",
    "-B",
    "--before",
    "-C",
    "--context",
    "-m",
    "--max-count",
    "-G",
    "--file-search-regex",
    "--ignore",
    "--path-to-ignore",
    "--workers",
  ]),
  pathValue: new Set(["--path-to-ignore"]),
  firstOperandIsPattern: true,
  patternFlags: new Set(),
  negatableGlobs: new Set(),
  // ag 2.2 (getopt_long).
  long: [
    "ackmate",
    "after",
    "all-text",
    "all-types",
    "before",
    "break",
    "case-sensitive",
    "color",
    "color-line-number",
    "color-match",
    "color-path",
    "column",
    "context",
    "count",
    "debug",
    "depth",
    "file-search-regex",
    "filename",
    "filename-pattern",
    "files-with-matches",
    "files-without-matches",
    "fixed-strings",
    "follow",
    "group",
    "heading",
    "help",
    "hidden",
    "ignore",
    "ignore-case",
    "ignore-dir",
    "invert-match",
    "line-numbers",
    "list-file-types",
    "literal",
    "max-count",
    "multiline",
    "nobreak",
    "nocolor",
    "nofilename",
    "nogroup",
    "noheading",
    "nomultiline",
    "nopager",
    "norecurse",
    "one-device",
    "only-matching",
    "pager",
    "parallel",
    "passthrough",
    "passthru",
    "path-to-ignore",
    "print-long-lines",
    "print0",
    "recurse",
    "search-binary",
    "search-files",
    "search-zip",
    "silent",
    "skip-vcs-ignores",
    "smart-case",
    "stats",
    "unrestricted",
    "version",
    "vimgrep",
    "width",
    "word-regexp",
    "workers",
  ],
};

export const SED_GRAMMAR: ReaderGrammar = {
  // `-i` takes an OPTIONAL suffix that GNU sed only accepts attached (`-i.bak`),
  // so on its own it consumes nothing and stays out of `value`.
  value: new Set(["-e", "--expression", "-f", "--file", "-l", "--line-length"]),
  pathValue: new Set(["-f", "--file"]),
  firstOperandIsPattern: true,
  patternFlags: new Set(["-e", "--expression", "-f", "--file"]),
  negatableGlobs: new Set(),
  long: SED_LONG_OPTIONS,
};

// GNU awk 5.2 --help.
export const GAWK_LONG_OPTIONS = [
  "assign",
  "bignum",
  "characters-as-bytes",
  "copyright",
  "debug",
  "dump-variables",
  "exec",
  "field-separator",
  "file",
  "gen-pot",
  "help",
  "include",
  "lint",
  "lint-old",
  "load",
  "no-optimize",
  "non-decimal-data",
  "optimize",
  "posix",
  "pretty-print",
  "profile",
  "re-interval",
  "sandbox",
  "source",
  "trace",
  "traditional",
  "use-lc-numeric",
  "version",
];

export const AWK_GRAMMAR: ReaderGrammar = {
  value: new Set([
    "-F",
    "--field-separator",
    "-v",
    "--assign",
    "-f",
    "--file",
    "--source",
    "-e",
    "--include",
    "-i",
    "-E",
    "--exec",
    "-l",
    "--load",
  ]),
  pathValue: new Set(["-f", "--file", "--include", "-i", "-E", "--exec"]),
  firstOperandIsPattern: true,
  patternFlags: new Set(["-f", "--file", "--source", "-e", "-E", "--exec"]),
  negatableGlobs: new Set(),
  long: GAWK_LONG_OPTIONS,
};

// sort 9 and shuf 9: the file -o names is written, not read.
const SORT_GRAMMAR: ReaderGrammar = {
  ...plainReader(),
  value: new Set(SORT_TABLE.value),
  pathValue: new Set(["--files0-from", "--random-source"]),
  long: SORT_TABLE.long,
};
const SHUF_GRAMMAR: ReaderGrammar = {
  ...plainReader(),
  value: new Set(SHUF_TABLE.value),
  pathValue: new Set(["--random-source"]),
  long: SHUF_TABLE.long,
};

// jq 1.8. The first operand is the filter, unless -f gives it: then each
// operand is a file (before 1.8 the first one is the program file).
const JQ_GRAMMAR: ReaderGrammar = {
  value: new Set(["-L", "--library-path", "--indent"]),
  pairs: new Set([
    "--arg",
    "--argjson",
    "--slurpfile",
    "--rawfile",
    "--argfile",
  ]),
  pathValue: new Set(["--slurpfile", "--rawfile", "--argfile"]),
  firstOperandIsPattern: true,
  patternFlags: new Set(["-f", "--from-file"]),
  negatableGlobs: new Set(),
};

export const READER_GRAMMAR: Record<string, ReaderGrammar> = {
  ...Object.fromEntries(FILE_READ_COMMANDS.map((c) => [c, plainReader()])),
  grep: GREP_GRAMMAR,
  egrep: GREP_GRAMMAR,
  fgrep: GREP_GRAMMAR,
  rgrep: GREP_GRAMMAR,
  zgrep: GREP_GRAMMAR,
  zegrep: GREP_GRAMMAR,
  zfgrep: GREP_GRAMMAR,
  sort: SORT_GRAMMAR,
  shuf: SHUF_GRAMMAR,
  jq: JQ_GRAMMAR,
  rg: RG_GRAMMAR,
  ag: AG_GRAMMAR,
  sed: SED_GRAMMAR,
  awk: AWK_GRAMMAR,
  gawk: AWK_GRAMMAR,
  mawk: AWK_GRAMMAR,
  nawk: AWK_GRAMMAR,
};

/**
 * The path-valued arguments of one reader invocation.
 *
 * `args` comes from the shared shell parser (parseCommands -> commandCandidates),
 * so quoting, wrappers, assignment prefixes, command substitutions and `bash -c`
 * payloads are already resolved before we get here.
 *
 * One left-to-right pass collects operands and notes whether a pattern-supplying
 * flag appeared; the first-operand drop happens at the END so it survives GNU's
 * option permutation (`grep .env -e KEY` really does read .env).
 */
export function readerPathOperands(
  args: ShellWord[],
  g: ReaderGrammar,
): string[] {
  const out = new Set<string>();
  let branches = 0;
  // rg spells an EXCLUSION as `-g '!*.pem'`. Excluding a file is not reading
  // it, and treating it as a path would deny the safest form of the command.
  // Scoped to the flags that actually have that grammar: for anything else a
  // leading `!` is just the first character of a filename, and a redirect
  // target (no flag) is never a glob.
  type State = { operands: string[]; paths: string[]; saw: boolean };
  const pushPath = (state: State, v: string, flag?: string) => {
    if (flag && g.negatableGlobs.has(flag) && v.startsWith("!")) return;
    state.paths.push(v);
  };
  // A long option names each option it is a prefix of (getopt.ts). Readings
  // that act alike walk on together; each other way to act walks on its own.
  const readings = (name: string): string[] => {
    const bare = name.slice(2);
    const options = g.long ?? [];
    const found = g.long ? longReadings(bare, options) : [];
    if (found.length) return found.map((r) => `--${r}`);
    return g.value.has(name) || g.patternFlags.has(name) || g.pairs?.has(name)
      ? [name]
      : [];
  };
  const walk = (from: number, state: State, endOfOptions: boolean) => {
    if (++branches > 64) {
      // Past the bound, every word may be a path.
      for (const arg of args) out.add(arg.text);
      return;
    }
    for (let i = from; i < args.length; i++) {
      const arg = args[i];
      // `cat < .env`: a file the command reads, but never a positional
      // operand, so it must not be mistaken for the pattern slot.
      if (arg.redirect) {
        if (arg.redirect === "input") pushPath(state, arg.text);
        continue;
      }
      const tok = arg.text;
      if (!endOfOptions && tok === "--") {
        endOfOptions = true;
        continue;
      }
      // A quoted word is data the shell handed over whole, never option
      // syntax: `grep -- '-v'` and `sed 's/-x/y/'` are operands even though
      // they start with a dash.
      if (
        !endOfOptions &&
        !arg.quoted &&
        tok.length > 1 &&
        tok.startsWith("-")
      ) {
        if (tok.startsWith("--")) {
          const eq = tok.indexOf("=");
          const names = readings(eq === -1 ? tok : tok.slice(0, eq));
          const ways = new Map<string, string>();
          for (const name of names) {
            const key = [
              g.value.has(name),
              g.pathValue.has(name),
              g.patternFlags.has(name),
            ].join();
            if (!ways.has(key)) ways.set(key, name);
          }
          const [first, ...others] = [...ways.values()];
          const apply = (name: string | undefined, s: State): number => {
            if (name === undefined) return 0;
            if (g.patternFlags.has(name)) s.saw = true;
            if (eq !== -1) {
              if (g.pathValue.has(name)) pushPath(s, tok.slice(eq + 1), name);
              return 0;
            }
            if (g.pairs?.has(name)) {
              const v = args[i + 2];
              if (v !== undefined && g.pathValue.has(name)) pushPath(s, v.text);
              return 2;
            }
            if (!g.value.has(name)) return 0;
            const v = args[i + 1];
            if (v !== undefined && g.pathValue.has(name))
              pushPath(s, v.text, name);
            return 1;
          };
          for (const name of others) {
            const copy = {
              operands: [...state.operands],
              paths: [...state.paths],
              saw: state.saw,
            };
            walk(i + 1 + apply(name, copy), copy, endOfOptions);
          }
          i += apply(first, state);
          continue;
        }
        // Short-option cluster: `-rn`, `-ie`, `-A3`. The first value-taking
        // letter takes the rest of the cluster if non-empty, else the next
        // token - GNU behaviour, and what makes `-ne PATTERN` read PATTERN as
        // -e's value.
        for (let j = 1; j < tok.length; j++) {
          const f = `-${tok[j]}`;
          if (g.patternFlags.has(f)) state.saw = true;
          if (!g.value.has(f)) continue;
          const attached = tok.slice(j + 1);
          const v = attached.length ? attached : args[++i]?.text;
          if (v !== undefined && g.pathValue.has(f)) pushPath(state, v, f);
          break;
        }
        continue;
      }
      state.operands.push(tok);
    }
    const operands = [...state.operands];
    if (g.firstOperandIsPattern && !state.saw) operands.shift();
    for (const path of [...state.paths, ...operands]) out.add(path);
  };
  walk(0, { operands: [], paths: [], saw: false }, false);
  return [...out];
}
