/**
 * What each program reads and writes, by its options: copy commands, the file
 * readers (grep, rg, ag, sed, awk), curl, find, openssl, rsync, perl,
 * apply_patch texts, sed scripts and the variables that make a program write.
 */

import { basename, isAbsolute } from "path";
import { awkProgramEffects } from "./awk-script.ts";
import { CURL_LONG_OPTIONS, CURL_VALUE_OPTIONS } from "./curl-options.ts";
import { longReadings } from "./getopt.ts";
import { AWK_COMMANDS, WRAPPERS } from "./shell-wrappers.ts";
import {
  longOptions,
  SED_LONG_OPTIONS,
  sedScriptEffects,
  sedInputFiles,
  sedOptionsEnd,
  sedScriptParts,
  type SedHole,
} from "./sed-script.ts";
import { denyMessage, type PolicyDecision } from "./safety-policy-core.ts";
import {
  ASSIGNMENT,
  commandCandidates,
  callOnLine,
  type EffectiveCommand,
  type Payload,
  type ShellWord,
  wrapperParse,
} from "./safety-policy-shell.ts";
import { expandWord } from "./safety-policy-expansion.ts";
import { literalTilde } from "./safety-policy-quoting.ts";
import {
  writerCode,
  writerGrammar,
  writerReads,
  writerWrites,
} from "./safety-policy-writers.ts";
import {
  gitCall,
  graphPieces,
  teeOutputs,
  interpreterCall,
  lavfi,
  optionKind,
  optionValues,
  readOnlyCall,
  readOperand,
  unlistedEnd,
  unlistedParts,
  embeddedPaths,
} from "./safety-policy-unlisted.ts";
import { runnerLineWords } from "./safety-policy-runners.ts";
import {
  isRemoteOperand,
  localOperand,
  remoteHost,
  remotePath,
  removesSources,
} from "./safety-policy-remote.ts";
import { mountWrites } from "./safety-policy-mounts.ts";
import { gitApplyWrites } from "./safety-policy-scripted.ts";
import {
  belowDirectory,
  CODE_OPTIONS,
  layoutWith,
  literalPrefix,
  OPTION_DIRECTORY_WRITES,
  OPTION_WRITES,
  type OptionLayout,
  type OptionTable,
  SHUF_TABLE,
  SORT_TABLE,
  WGET_TABLE,
  WGET_NAMING_OPTIONS,
  WGET_TREE_OPTIONS,
} from "./safety-policy-options.ts";

// Variables that name a file a program writes: a key log, a history, a
// trace, an index, or a config file a subcommand changes. A folder a program
// writes below is not in this class. Each value a line gives one of these to
// a command is a write target of that command, and a value the hook does not
// know passes. "absolute": the program writes only an absolute value (git
// writes 1, 2 and true to stderr). "list": a colon list of files.
// "rehash": a colon list of directories that only rehash and c_rehash with
// no directory operand write names in (every TLS client reads it).
export const FILE_WRITE_VARIABLES: Readonly<
  Record<string, "any" | "absolute" | "list" | "rehash">
> = {
  SSLKEYLOGFILE: "any",
  HISTFILE: "any",
  LESSHISTFILE: "any",
  GIT_INDEX_FILE: "any",
  LD_DEBUG_OUTPUT: "any",
  NODE_REPL_HISTORY: "any",
  PYTHON_HISTORY: "any",
  PSQL_HISTORY: "any",
  MYSQL_HISTFILE: "any",
  SQLITE_HISTORY: "any",
  REDISCLI_HISTFILE: "any",
  GDBHISTFILE: "any",
  CCACHE_LOGFILE: "any",
  GIT_CONFIG_GLOBAL: "any",
  GIT_CONFIG_SYSTEM: "any",
  GIT_CONFIG: "any",
  AWS_CONFIG_FILE: "any",
  AWS_SHARED_CREDENTIALS_FILE: "any",
  KUBECONFIG: "list",
  GIT_TRACE: "absolute",
  GIT_TRACE2: "absolute",
  GIT_TRACE2_EVENT: "absolute",
  GIT_TRACE2_PERF: "absolute",
  GIT_TRACE_PACKET: "absolute",
  GIT_TRACE_PACK_ACCESS: "absolute",
  GIT_TRACE_PERFORMANCE: "absolute",
  GIT_TRACE_SETUP: "absolute",
  GIT_TRACE_SHALLOW: "absolute",
  GIT_TRACE_CURL: "absolute",
  GIT_TRACE_REFS: "absolute",
  GIT_TRACE_FSMONITOR: "absolute",
  SSL_CERT_DIR: "rehash",
};

// The NAME=value assignments of a listed name a word passes to a command, as
// the name and the value's offsets in the word: NAME=value as env and sudo
// take it, and systemd-run's -E NAME=value, -ENAME=value, --setenv=NAME=value
// and -p Environment=NAME=value ... (several, split on spaces).
export function passedAssignments(
  text: string,
): { name: string; start: number; end: number }[] {
  const option =
    /^(?:--setenv=|-E|(?:--property=|-p)?Environment=)/.exec(text)?.[0] ?? "";
  const found: { name: string; start: number; end: number }[] = [];
  const parts = option.endsWith("Environment=")
    ? text.slice(option.length).matchAll(/\S+/g)
    : [Object.assign([text.slice(option.length)], { index: 0 })];
  for (const part of parts) {
    const match = ASSIGNMENT.exec(part[0]);
    if (!match || !Object.hasOwn(FILE_WRITE_VARIABLES, match[1])) continue;
    const at = option.length + part.index;
    found.push({
      name: match[1],
      start: at + match[0].length,
      end: at + part[0].length,
    });
  }
  return found;
}

/** The files a value of `name` makes a program write, as written. */
export function fileWriteValues(
  name: string,
  text: string,
  command?: EffectiveCommand,
): string[] {
  if (!Object.hasOwn(FILE_WRITE_VARIABLES, name)) return [];
  const rule = FILE_WRITE_VARIABLES[name];
  if (rule === "rehash")
    return command && rehashesCertDirectories(command)
      ? text
          .split(":")
          .filter((part) => part !== "")
          .map((part) => `${part}/*`)
      : [];
  // bash expands a ~ after each : of an assignment too.
  const parts = rule === "list" ? text.split(":") : [text];
  return parts.filter(
    (part) => part !== "" && (rule !== "absolute" || /^[/~]/.test(part)),
  );
}

// Copy-like commands: only the destination (copyOperands) is a write target.
// Reading from ~/.isomux/ via these is fine; only writing to it should be
// blocked. A source that is a sensitive file is a read of it, as `cat` is.
export const COPY_COMMANDS = ["cp", "rsync", "scp", "install"];

// Per command, the flags that take the next word as their value, so the value
// is not taken for a source. A flag in no set takes nothing, which can only
// over-block. Optional-argument long options (`--backup`, `--preserve`) take
// a value only with `=`, so they stay out. mv and ln give a file a new name
// the way a copy does: their sources are reads too.
const SAME_NAME_FLAGS = ["-S", "--suffix", "-t", "--target-directory"];
export const COPY_VALUE_FLAGS: Record<string, Set<string>> = {
  cp: new Set([...SAME_NAME_FLAGS, "--sparse", "--no-preserve"]),
  mv: new Set(SAME_NAME_FLAGS),
  ln: new Set(SAME_NAME_FLAGS),
  install: new Set([
    ...SAME_NAME_FLAGS,
    "-m",
    "--mode",
    "-o",
    "--owner",
    "-g",
    "--group",
    "--strip-program",
  ]),
  scp: new Set(["-c", "-F", "-i", "-J", "-l", "-o", "-P", "-S", "-D", "-X"]),
  rsync: new Set([
    "-e",
    "--rsh",
    "-f",
    "--filter",
    "-T",
    "--temp-dir",
    "-B",
    "--block-size",
    "-M",
    "--remote-option",
    "-@",
    "--modify-window",
    "--exclude",
    "--include",
    "--exclude-from",
    "--include-from",
    "--files-from",
    "--rsync-path",
    "--partial-dir",
    "--backup-dir",
    "--suffix",
    "--compare-dest",
    "--copy-dest",
    "--link-dest",
    "--chmod",
    "--chown",
    "--usermap",
    "--groupmap",
    "--port",
    "--password-file",
    "--log-file",
    "--log-file-format",
    "--out-format",
    "--bwlimit",
    "--timeout",
    "--contimeout",
    "--max-size",
    "--min-size",
    "--max-delete",
    "--info",
    "--debug",
    "--iconv",
    "--address",
    "--sockopts",
    "--outbuf",
    "--skip-compress",
    "--compress-level",
    "--compress-choice",
    "--checksum-choice",
    "--stop-after",
    "--stop-at",
    "--write-batch",
    "--only-write-batch",
    "--read-batch",
    "--max-alloc",
    "--copy-as",
    "--early-input",
    "--protocol",
    "--checksum-seed",
    "--stderr",
    "--cc",
    "--zc",
    "--zl",
  ]),
};
const TARGET_DIRECTORY_FLAGS = new Set(["-t", "--target-directory"]);

// GNU cp, mv, ln and install take any unambiguous prefix of a long option
// (`cp --targ=dir`), so a name is resolved against the full list of each
// (coreutils 9.4 `--help`). rsync and scp take no prefixes.
const GNU_LONG_OPTIONS: Record<string, string[]> = {
  cp: [
    "archive",
    "attributes-only",
    "backup",
    "context",
    "copy-contents",
    "debug",
    "dereference",
    "force",
    "help",
    "interactive",
    "link",
    "no-clobber",
    "no-dereference",
    "no-preserve",
    "no-target-directory",
    "one-file-system",
    "parents",
    "preserve",
    "recursive",
    "reflink",
    "remove-destination",
    "sparse",
    "strip-trailing-slashes",
    "suffix",
    "symbolic-link",
    "target-directory",
    "update",
    "verbose",
    "version",
  ],
  mv: [
    "backup",
    "context",
    "debug",
    "force",
    "help",
    "interactive",
    "no-clobber",
    "no-copy",
    "no-target-directory",
    "strip-trailing-slashes",
    "suffix",
    "target-directory",
    "update",
    "verbose",
    "version",
  ],
  ln: [
    "backup",
    "directory",
    "force",
    "help",
    "interactive",
    "logical",
    "no-dereference",
    "no-target-directory",
    "physical",
    "relative",
    "suffix",
    "symbolic",
    "target-directory",
    "verbose",
    "version",
  ],
  install: [
    "backup",
    "compare",
    "context",
    "debug",
    "directory",
    "group",
    "help",
    "mode",
    "no-target-directory",
    "owner",
    "preserve-context",
    "preserve-timestamps",
    "strip",
    "strip-program",
    "suffix",
    "target-directory",
    "verbose",
    "version",
  ],
};

/** The long option a word names: an exact name, else the one option it is a
 *  prefix of. An ambiguous or unknown prefix makes the program exit with an
 *  error, so it names nothing. */
function longOptionName(command: string, name: string): string | null {
  const options = GNU_LONG_OPTIONS[command];
  if (!options) return name;
  const bare = name.slice(2);
  if (options.includes(bare)) return name;
  const matches = options.filter((option) => option.startsWith(bare));
  return matches.length === 1 ? `--${matches[0]}` : null;
}

/** What one copy-like command reads and writes. Only `--` ends the options:
 *  these programs parse options after the shell removed the quotes, so
 *  `cp '-t' dir file` is a -t. An input redirection is read; an output
 *  redirection is neither (writeTargets adds it on its own). */
export function copyOperands(command: EffectiveCommand): {
  sources: ShellWord[];
  destinations: ShellWord[];
} {
  const valueFlags = COPY_VALUE_FLAGS[command.name] ?? new Set<string>();
  const args = command.args;
  const host = remoteHostName(command);
  const inputs: ShellWord[] = [];
  const operands: ShellWord[] = [];
  let target: ShellWord | undefined;
  let directories = false;
  let endOfOptions = false;
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word.redirect) {
      if (word.redirect === "input") inputs.push(word);
      continue;
    }
    const tok = word.text;
    if (endOfOptions || tok.length < 2 || !tok.startsWith("-")) {
      operands.push(localOperand(command.name, word, host)?.word ?? word);
      continue;
    }
    if (tok === "--") {
      endOfOptions = true;
      continue;
    }
    if (tok.startsWith("--")) {
      const eq = tok.indexOf("=");
      const name = longOptionName(
        command.name,
        eq === -1 ? tok : tok.slice(0, eq),
      );
      if (name === null) continue;
      if (command.name === "install" && name === "--directory")
        directories = true;
      let value: ShellWord | undefined;
      if (eq !== -1) value = { ...word, text: tok.slice(eq + 1) };
      else if (valueFlags.has(name)) value = args[++i];
      if (value && TARGET_DIRECTORY_FLAGS.has(name)) target = value;
      continue;
    }
    // A cluster's first value letter takes the rest of it, or the next word.
    for (let j = 1; j < tok.length; j++) {
      const flag = `-${tok[j]}`;
      if (command.name === "install" && flag === "-d") directories = true;
      if (!valueFlags.has(flag)) continue;
      const attached = tok.slice(j + 1);
      const value = attached ? { ...word, text: attached } : args[++i];
      if (value && TARGET_DIRECTORY_FLAGS.has(flag)) target = value;
      break;
    }
  }
  // install -d creates every operand as a directory and reads nothing.
  if (directories) return { sources: inputs, destinations: operands };
  if (target)
    return { sources: [...inputs, ...operands], destinations: [target] };
  // With one operand ln links it into the cwd, so it is read; for the others
  // it stays the write target it always was.
  if (operands.length === 1 && command.name === "ln")
    return { sources: [...inputs, ...operands], destinations: [] };
  return {
    sources: [...inputs, ...operands.slice(0, -1)],
    destinations: operands.slice(-1),
  };
}

/** The host scp's or rsync's ssh connects to whatever the operand names
 *  (remoteHost): rsync's -e and --rsh lines, or RSYNC_RSH's. */
export function remoteHostName(
  command: EffectiveCommand,
): ShellWord | undefined {
  const lines = (optionLayout(command.name, command.args)?.options ?? [])
    .filter((option) => option.names.some((n) => ["-e", "--rsh"].includes(n)))
    .flatMap((option) => (option.value ? [option.value.text] : []));
  return remoteHost(
    command.name,
    command.args,
    lines.length ? lines : (command.remoteShell ?? []),
  );
}

// Commands whose positional operands are write targets. Interpreters, text
// processors, dd and truncate need command-specific handling in writeTargets:
// their operands are programs, input files or option values, not destinations.
export const WRITE_COMMANDS = [
  "cp",
  "mv",
  "rm",
  "mkdir",
  "rmdir",
  "touch",
  "chmod",
  "chown",
  "tee",
  "install",
  "rsync",
  "scp",
  "ln",
];

/** Bash commands that read file contents. Every bare operand is a path. */
const FILE_READ_COMMANDS = [
  "cat",
  "head",
  "tail",
  "less",
  "more",
  "bat",
  "batcat",
  "strings",
  "xxd",
  "hexdump",
  "od",
  "base64",
  "nl",
  "tac",
  "cut",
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

const SED_GRAMMAR: ReaderGrammar = {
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
const GAWK_LONG_OPTIONS = [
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

const AWK_GRAMMAR: ReaderGrammar = {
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

export const READER_GRAMMAR: Record<string, ReaderGrammar> = {
  ...Object.fromEntries(FILE_READ_COMMANDS.map((c) => [c, plainReader()])),
  grep: GREP_GRAMMAR,
  egrep: GREP_GRAMMAR,
  fgrep: GREP_GRAMMAR,
  rgrep: GREP_GRAMMAR,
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
    return g.value.has(name) || g.patternFlags.has(name) ? [name] : [];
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

/**
 * An awk call's program words, its file operands, and whether gawk's inplace
 * extension (`-i inplace`) edits those files. The program is each -e or
 * --source value, or else the first operand; a -f file is not read, as a
 * script file of bash is not. A program word that holds an expansion is not
 * read: bash computes it.
 */
function awkCall(args: ShellWord[]): {
  programs: { word: ShellWord; at: number }[];
  files: ShellWord[];
  inplace: boolean;
  /** The operands after options have ended: after `--` or after the
   *  first operand. awk reads options up to its first operand. */
  ended: Set<ShellWord>;
} {
  const programs: { word: ShellWord; at: number }[] = [];
  const operands: { word: ShellWord; at: number }[] = [];
  const ended = new Set<ShellWord>();
  let fromFile = false;
  let inplace = false;
  let endOfOptions = false;
  let optionsEnded = false;
  const takeValue = (names: string[], value: ShellWord, at: number) => {
    if (names.some((n) => ["-e", "--source"].includes(n)))
      programs.push({ word: value, at });
    if (names.some((n) => ["-f", "--file", "-E", "--exec"].includes(n)))
      fromFile = true;
    if (
      names.some((n) => ["-i", "--include"].includes(n)) &&
      /^inplace(?:\.awk)?$/.test(value.text)
    )
      inplace = true;
  };
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word.redirect) continue;
    const text = word.text;
    if (endOfOptions || text.length < 2 || !text.startsWith("-")) {
      operands.push({ word, at: i });
      if (optionsEnded) ended.add(word);
      optionsEnded = true;
      // Options end at the first operand.
      endOfOptions = true;
      continue;
    }
    if (text === "--") {
      endOfOptions = true;
      optionsEnded = true;
      continue;
    }
    if (text.startsWith("--")) {
      const eq = text.indexOf("=");
      const names = longReadings(
        text.slice(2, eq === -1 ? undefined : eq),
        GAWK_LONG_OPTIONS,
      ).map((name) => `--${name}`);
      const value =
        eq !== -1
          ? { ...word, text: text.slice(eq + 1) }
          : names.some((n) => AWK_GRAMMAR.value.has(n))
            ? args[++i]
            : undefined;
      if (value) takeValue(names, value, eq !== -1 ? i : i);
      continue;
    }
    for (let j = 1; j < text.length; j++) {
      const flag = `-${text[j]}`;
      if (!AWK_GRAMMAR.value.has(flag)) continue;
      const rest = text.slice(j + 1);
      const at = rest ? i : i + 1;
      const value = rest ? { ...word, text: rest } : args[++i];
      if (value) takeValue([flag], value, at);
      break;
    }
  }
  if (!programs.length && !fromFile && operands.length)
    programs.push(operands.shift()!);
  const literal = programs.filter(
    ({ word }) => !word.refs?.length && !word.outputAt?.length,
  );
  // `@include "inplace"` in the program edits in place too.
  if (literal.some(({ word }) => awkProgramEffects(word.text).inplace))
    inplace = true;
  return {
    programs: literal,
    files: operands
      .map(({ word }) => word)
      .filter((word) => word.text !== "-" && !ASSIGNMENT.test(word.text)),
    inplace,
    ended,
  };
}

/** The command lines an awk program runs (system, print |, | getline). */
export function awkPayloads(args: ShellWord[]): Payload[] {
  return awkCall(args).programs.flatMap(({ word, at }) =>
    awkProgramEffects(word.text).commands.map((text) => ({ text, at: [at] })),
  );
}

type CurlValue = {
  name: string;
  value: ShellWord;
  /** The argument word that holds the value, and where the value starts in
   *  its text: 0 for a word of its own, after the = or the option letter
   *  for an attached value. */
  word: ShellWord;
  from: number;
  /** curl takes the word as this value under every reading. */
  sure: boolean;
  /** Read through --expand-<option>. */
  expand: boolean;
};

/**
 * A curl call as getopt reads it (getopt.ts): each option value under every
 * option it can belong to, the options that take no value, and the operands
 * (URLs). A word an ambiguous option may take is still read as a word of its
 * own, so the scan stays on every reading. --expand-<option> (curl 8.3) reads
 * as <option>; a value that holds {{name}} is filled in from --variable, a
 * value the hook does not know.
 */
function curlParse(args: ShellWord[]): {
  values: CurlValue[];
  flags: string[];
  operands: ShellWord[];
  /** The operands after a `--` that ends the options. */
  ended: Set<ShellWord>;
} {
  const values: CurlValue[] = [];
  const flags: string[] = [];
  const operands: ShellWord[] = [];
  const ended = new Set<ShellWord>();
  const unknownExpansion = (value: ShellWord): ShellWord =>
    value.text.includes("{{")
      ? { ...value, dynamic: true, outputAt: [{ at: 0, quoted: true }] }
      : value;
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word.redirect) continue;
    const text = word.text;
    if (text === "--") {
      for (const rest of args.slice(i + 1).filter((w) => !w.redirect)) {
        operands.push(rest);
        ended.add(rest);
      }
      break;
    }
    if (text.startsWith("--")) {
      const eq = text.indexOf("=");
      let name = text.slice(2, eq === -1 ? undefined : eq);
      const expand = name.startsWith("expand-");
      if (expand) name = name.slice("expand-".length);
      const names = longReadings(name, CURL_LONG_OPTIONS);
      const takes = names
        .filter((name) => CURL_VALUE_OPTIONS.includes(name))
        .map((name) => `--${name}`);
      flags.push(
        ...names
          .filter((name) => !CURL_VALUE_OPTIONS.includes(name))
          .map((name) => `--${name}`),
      );
      const sure = takes.length > 0 && takes.length === names.length;
      if (eq !== -1) {
        const value = { ...word, text: text.slice(eq + 1) };
        for (const name of takes)
          values.push({
            name,
            value: expand ? unknownExpansion(value) : value,
            word,
            from: eq + 1,
            sure,
            expand,
          });
        continue;
      }
      const next = args[i + 1];
      if (!takes.length || !next) continue;
      for (const name of takes)
        values.push({
          name,
          value: expand ? unknownExpansion(next) : next,
          word: next,
          from: 0,
          sure,
          expand,
        });
      if (sure) i++;
      continue;
    }
    if (text.length < 2 || !text.startsWith("-")) {
      if (text !== "-") operands.push(word);
      continue;
    }
    for (let j = 1; j < text.length; j++) {
      if (!CURL_VALUE_SHORT.has(text[j])) {
        flags.push(`-${text[j]}`);
        continue;
      }
      const rest = text.slice(j + 1);
      const value = rest ? { ...word, text: rest } : args[++i];
      if (value)
        values.push({
          name: `-${text[j]}`,
          value,
          word: rest ? word : value,
          from: rest ? j + 1 : 0,
          sure: true,
          expand: false,
        });
      break;
    }
  }
  return { values, flags, operands, ended };
}

export function curlValues(
  args: ShellWord[],
): { name: string; value: ShellWord }[] {
  return curlParse(args).values;
}

// Values that are a file curl sends, or whose text it prints.
const CURL_DATA_OPTIONS = [
  "-d",
  "--data",
  "--data-ascii",
  "--data-binary",
  "--json",
  "-H",
  "--header",
  "--proxy-header",
  "-w",
  "--write-out",
];
const CURL_FILE_OPTIONS = [
  "-T",
  "--upload-file",
  "-K",
  "--config",
  "--etag-compare",
];
// `[name]@file`: an = before the @ makes the rest content.
const CURL_NAMED_FILE_OPTIONS = [
  "--data-urlencode",
  "--url-query",
  "--variable",
];
const CURL_WRITE_OPTIONS = [
  "-o",
  "--output",
  "--output-dir",
  "-D",
  "--dump-header",
  "-c",
  "--cookie-jar",
  "--trace",
  "--trace-ascii",
  "--stderr",
  "--libcurl",
  "--etag-save",
  "--hsts",
  "--alt-svc",
  "--ssl-sessions",
];

/** The files a curl call sends, or prints (-w @file). */
function curlReads(args: ShellWord[]): string[] {
  const files: string[] = [];
  for (const { name, value } of curlValues(args)) {
    const text = value.text;
    if (CURL_FILE_OPTIONS.includes(name)) files.push(text);
    else if (CURL_DATA_OPTIONS.includes(name)) {
      if (text.startsWith("@")) files.push(text.slice(1));
    } else if (CURL_NAMED_FILE_OPTIONS.includes(name)) {
      const at = text.indexOf("@");
      if (at !== -1 && !text.slice(0, at).includes("="))
        files.push(text.slice(at + 1));
    } else if (name === "-b" || name === "--cookie") {
      // A value without = is a cookie file.
      if (!text.includes("=")) files.push(text);
    } else if (name === "-F" || name === "--form") {
      // name=@file or name=<file, with ;type= and the like after it.
      const content = text.slice(text.indexOf("=") + 1);
      if (text.includes("=") && /^[@<]/.test(content))
        files.push(content.slice(1).split(";")[0]);
    }
  }
  return files;
}

/** The files a curl call writes, -w's %output{FILE} and %output{>>FILE}
 *  included, the file -O names in its directory, and an upload's file:
 *  URL. */
function curlWrites(args: ShellWord[]): ShellWord[] {
  const out: ShellWord[] = [];
  const { values, flags, operands } = curlParse(args);
  for (const { name, value } of values) {
    // #1 in -o is the text a URL glob ({a,b}, [1-3]) matched, which may hold
    // a / and ..: a name the hook does not know.
    if ((name === "-o" || name === "--output") && /#\d/.test(value.text))
      out.push({
        ...value,
        dynamic: true,
        outputAt: [{ at: 0, quoted: true }],
      });
    else if (CURL_WRITE_OPTIONS.includes(name) && value.text !== "-")
      out.push(value);
    if (name === "-w" || name === "--write-out")
      for (const match of value.text.matchAll(/%output\{(?:>>)?([^}]*)\}/g))
        out.push({
          ...value,
          text: match[1],
          dynamic: /[$`*?[\]{}]/.test(match[1]),
          ...(value.outputAt ? { outputAt: value.outputAt } : {}),
        });
  }
  const urls = [
    ...operands,
    ...values.filter(({ name }) => name === "--url").map((v) => v.value),
  ];
  // An upload to a file: URL writes that file; a URL that ends in / gets
  // the uploaded file's name. Every URL is taken as an upload target.
  const uploads = values
    .filter(({ name }) => name === "-T" || name === "--upload-file")
    .map((v) => v.value);
  for (const url of uploads.length ? urls : [])
    out.push(...curlFileUploads(url, uploads));
  // -O saves each URL under its last path segment, -J under a name the
  // server picks, in --output-dir or the current directory. Every URL is
  // taken as saved, whatever -O it pairs with.
  if (!flags.some((flag) => CURL_REMOTE_NAME_OPTIONS.includes(flag)))
    return out;
  const headerName = flags.some((flag) =>
    ["-J", "--remote-header-name"].includes(flag),
  );
  const directories = values
    .filter(({ name }) => name === "--output-dir")
    .map((v) => v.value);
  for (const url of urls) {
    const name = headerName ? null : curlRemoteName(url);
    // An unknown name is any name in the directory.
    const file = name ?? "*";
    if (!directories.length)
      out.push({ text: `./${file}`, quoted: true, dynamic: name === null });
    for (const directory of directories)
      out.push({
        ...directory,
        text: `${directory.text}/${file}`,
        raw: `${directory.raw ?? directory.text}/${file}`,
        dynamic: Boolean(directory.dynamic) || name === null,
      });
  }
  return out;
}

/** The files an upload to `url` writes: its path when it is a file: URL
 *  (with the uploaded file's name after a trailing /), an unknown target
 *  when the hook cannot tell its scheme or path, else none. */
function curlFileUploads(url: ShellWord, uploads: ShellWord[]): ShellWord[] {
  const unknown: ShellWord = {
    ...url,
    dynamic: true,
    outputAt: [{ at: 0, quoted: true }],
  };
  const expansions = [
    ...(url.refs ?? []).map((ref) => ref.at),
    ...(url.outputAt ?? []).map((output) => output.at),
  ];
  const first = expansions.length ? Math.min(...expansions) : url.text.length;
  // The scheme is the text before the first :. An expansion before it can
  // make it file:, unless the text before the expansion already rules that
  // out.
  const known = url.text.slice(0, first);
  const colon = known.indexOf(":");
  if (colon === -1)
    return first < url.text.length && "file:".startsWith(known.toLowerCase())
      ? [unknown]
      : [];
  if (known.slice(0, colon).toLowerCase() !== "file") return [];
  // A URL glob ({a,b}, [1-3]) can name any file, .. included.
  if (expansions.length || /[{}[\]]/.test(url.text)) return [unknown];
  // file:/path or file://[host]/path; curl decodes %XX in the path.
  let rest = url.text.slice(colon + 1);
  if (rest.startsWith("//")) {
    const slash = rest.indexOf("/", 2);
    rest = slash === -1 ? "" : rest.slice(slash);
  }
  if (!rest.startsWith("/")) return [unknown];
  let path: string;
  try {
    path = decodeURIComponent(rest.split(/[?#]/)[0]);
  } catch {
    return [unknown];
  }
  if (!path.endsWith("/")) return [{ text: path, quoted: true }];
  return uploads.map((upload) => {
    const name = upload.text.split("/").pop() ?? "";
    const literal =
      name &&
      name !== "-" &&
      name !== "." &&
      name !== ".." &&
      !/[$`*?[\]{}]/.test(name);
    return literal
      ? { text: path + name, quoted: true }
      : { text: `${path}*`, quoted: true, dynamic: true };
  });
}

const CURL_REMOTE_NAME_OPTIONS = ["-O", "--remote-name", "--remote-name-all"];

/** The file name -O gives a URL: its last path segment, or null when the
 *  hook does not know it (an expansion, a URL glob, no segment). */
function curlRemoteName(url: ShellWord): string | null {
  if (url.refs?.length || url.outputAt?.length) return null;
  const path = url.text
    .split("#")[0]
    .split("?")[0]
    .replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, "");
  if (/[{}[\]]/.test(path)) return null;
  const slash = path.indexOf("/");
  if (slash === -1) return null;
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name && name !== "." && name !== ".." ? name : null;
}

// curl options whose value is text curl sends, or a file it reads; never a
// file it writes. An unknown value of one adds no write.
const CURL_SENT_OPTIONS = [
  "-d",
  "--data",
  "--data-ascii",
  "--data-binary",
  "--data-raw",
  "--data-urlencode",
  "--json",
  "-H",
  "--header",
  "--proxy-header",
  "-F",
  "--form",
  "--form-string",
  "--url-query",
];

/**
 * The argument words curl takes, under every reading, as the value of an
 * option in CURL_SENT_OPTIONS (not through --expand-, whose value can name a
 * variable), or as a URL. A URL whose first character is an expansion, and
 * a --url value, count only with no -O, -T or -K. Each maps to the offset
 * where quotedThroughout starts to read it.
 */
function curlInertWords(args: ShellWord[]): Map<ShellWord, ReadWord> {
  const words = new Map<ShellWord, ReadWord>();
  const { values, flags, operands, ended } = curlParse(args);
  // -O and -T make a file name from each URL, and a config file can set
  // them: there a URL is no plain read.
  const urlsRead = !(
    flags.some((flag) => CURL_REMOTE_NAME_OPTIONS.includes(flag)) ||
    values.some(({ name }) =>
      ["-T", "--upload-file", "-K", "--config"].includes(name),
    )
  );
  const unsure = new Set<ShellWord>();
  for (const { name, word, from, sure, expand } of values) {
    if (
      sure &&
      !expand &&
      (CURL_SENT_OPTIONS.includes(name) || (name === "--url" && urlsRead))
    )
      words.set(word, { from, ended: true });
    else unsure.add(word);
  }
  for (const word of unsure) words.delete(word);
  for (const word of operands) {
    const expansionFirst =
      word.refs?.some((ref) => ref.at === 0) ||
      word.outputAt?.some((output) => output.at === 0);
    if (
      unsure.has(word) ||
      words.has(word) ||
      !word.text ||
      (expansionFirst && !urlsRead)
    )
      continue;
    words.set(word, { from: literalPrefix(word), ended: ended.has(word) });
  }
  return words;
}

// The offset of the first quote, $, backtick or escape in a word as
// written: the literal text before it is the same in the word's text.
/**
 * The files a command reads that are not its operands: a wrapper's own
 * (xargs -a), a sed script's r and R files, an awk program's getline and
 * @include files, dd's if= and the files curl sends.
 */
export function commandReads(cmd: EffectiveCommand): string[] {
  if (cmd.wrapper) {
    const spec = WRAPPERS[cmd.name];
    return wrapperParse(cmd.name, cmd.args)
      .options.filter((o) => spec?.reads?.includes(o.name) && o.value)
      .map((o) => o.value!.text);
  }
  if (cmd.name === "sed") {
    const script = sedScript(cmd.args);
    return script
      ? (sedScriptEffects(script.text, script.holes)?.reads ?? [])
      : [];
  }
  if (AWK_COMMANDS.includes(cmd.name))
    return awkCall(cmd.args).programs.flatMap(
      ({ word }) => awkProgramEffects(word.text).reads,
    );
  if (cmd.name === "dd")
    return cmd.args
      .filter((word) => !word.redirect && word.text.startsWith("if="))
      .map((word) => word.text.slice("if=".length));
  if (cmd.name === "curl") return curlReads(cmd.args);
  return [];
}

// curl short options that take the next word as their value (curl 8.5.0
// `--help all`). The long ones are in server/curl-options.ts.
const CURL_VALUE_SHORT = new Set("EKCbcdDFPHmoxUQreXYytzTuAw");

const FIND_EXEC_ACTIONS = new Set(["-exec", "-execdir", "-ok", "-okdir"]);
const FIND_FILE_ACTIONS = new Set(["-fprint", "-fprint0", "-fls", "-fprintf"]);
const FIND_EXPRESSION_START = new Set(["(", "!", ","]);

/**
 * What a find invocation names: its start paths (`.` when it names none), the
 * command lists its -exec family runs, whether it has -delete, and the files
 * the -fprint family creates or truncates. A list ends at `;`, or at `+`
 * right after `{}`; with no end it runs to the last word.
 */
export function findExpression(args: ShellWord[]): {
  starts: ShellWord[];
  lists: { words: ShellWord[]; inDirectory: boolean }[];
  deletes: boolean;
  files: ShellWord[];
} {
  const words = args.filter((word) => !word.redirect);
  let i = 0;
  while (i < words.length) {
    const text = words[i].text;
    if (["-H", "-L", "-P"].includes(text) || /^-O\d*$/.test(text)) i++;
    else if (text === "-D") i += 2;
    else break;
  }
  const starts: ShellWord[] = [];
  for (; i < words.length; i++) {
    const text = words[i].text;
    if (text.startsWith("-") || FIND_EXPRESSION_START.has(text)) break;
    starts.push(words[i]);
  }
  if (starts.length === 0) starts.push({ text: ".", quoted: false });
  const lists: { words: ShellWord[]; inDirectory: boolean }[] = [];
  const files: ShellWord[] = [];
  let deletes = false;
  for (; i < words.length; i++) {
    const text = words[i].text;
    if (text === "-delete") deletes = true;
    else if (FIND_FILE_ACTIONS.has(text)) {
      if (words[i + 1]) files.push(words[i + 1]);
      i += text === "-fprintf" ? 2 : 1;
    } else if (FIND_EXEC_ACTIONS.has(text)) {
      const list: ShellWord[] = [];
      for (i++; i < words.length; i++) {
        const word = words[i].text;
        if (word === ";" || (word === "+" && list.at(-1)?.text === "{}")) break;
        list.push(words[i]);
      }
      lists.push({ words: list, inDirectory: text.endsWith("dir") });
    }
  }
  return { starts, lists, deletes, files };
}

// Whitespace an engine may strip around a patch line: JS \s, plus U+0085,
// which Rust's str::trim (Codex's parser) strips and JS does not. To find a
// line's kind, stripping more than an engine only adds paths or accepts a
// patch it then rejects; a path itself is read both ways (patchHeaderPaths).
const PATCH_TRIM = /^[\s\u0085]+|[\s\u0085]+$/g;
const patchTrim = (text: string) => text.replace(PATCH_TRIM, "");
// The file a header names, as each engine reads it: OpenCode trims the path
// with JS trim, Codex with Rust's. Both are checked when they differ, for
// example around a U+0085. Null when one is empty or holds a NUL.
function patchHeaderPaths(rest: string): string[] | null {
  const paths = [...new Set([rest.trim(), patchTrim(rest)])];
  return paths.every((path) => path && !path.includes("\0")) ? paths : null;
}
// OpenCode's heredoc wrapper: `<<'EOF'` or `cat <<EOF` around the patch.
const PATCH_HEREDOC = /^(?:cat\s+)?<<(['"]?)(\w+)\1\s*\n([\s\S]*?)\n\2\s*$/;

/**
 * Paths named by a patch: Codex's apply_patch envelope and OpenCode's patch
 * tool.
 *
 * Patch content is data, not shell text. The text is read as the engines
 * read it: trimmed, unwrapped from a heredoc, one "\r" dropped per line, and
 * each control line matched after its leading whitespace is stripped, so an
 * indented header cannot hide a file. A move touches both its Update source and
 * destination. Null means the envelope does not identify a complete,
 * supported path set; the caller denies that as unverifiable rather than
 * treating it as a runtime checker fault.
 */
export function extractApplyPatchPaths(patch: unknown): string[] | null {
  if (typeof patch !== "string") return null;
  const text = patchTrim(patch);
  const lines = (text.match(PATCH_HEREDOC)?.[3] ?? text)
    .split("\n")
    .map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  if (patchTrim(lines[0]) !== "*** Begin Patch") return null;
  if (lines.length < 2 || patchTrim(lines.at(-1)!) !== "*** End Patch")
    return null;
  const paths: string[] = [];
  let section: "add" | "delete" | "update" | null = null;
  let movedCurrentUpdate = false;
  for (const raw of lines.slice(1, -1)) {
    const line = raw.replace(/^[\s\u0085]+/, "");
    const header = line.match(/^\*\*\* (Add|Delete|Update) File: ([^]+)$/);
    if (header) {
      const named = patchHeaderPaths(header[2]);
      if (!named) return null;
      const operation = header[1];
      if (operation === "Add") section = "add";
      else if (operation === "Delete") section = "delete";
      else if (operation === "Update") section = "update";
      else return null;
      movedCurrentUpdate = false;
      paths.push(...named);
      continue;
    }
    const move = line.match(/^\*\*\* Move to: ([^]+)$/);
    if (move) {
      const named = patchHeaderPaths(move[1]);
      if (section !== "update" || movedCurrentUpdate || !named) return null;
      movedCurrentUpdate = true;
      paths.push(...named);
      continue;
    }
    const control = raw.trimEnd();
    if (control.startsWith("*** ") && control !== "*** End of File")
      return null;
  }
  return paths.length > 0 ? paths : null;
}

// openssl options that name a file openssl writes. Every subcommand, and
// each cipher and digest name, parses its options with one parser, and an
// option a subcommand does not take ends the run before it writes, so the
// list holds for every subcommand.
const OPENSSL_WRITE_OPTIONS = [
  "out",
  "keyout",
  "keylogfile",
  "sess_out",
  "msgfile",
  "writerand",
  "outdir",
  "certsout",
  "CAserial",
  "srpvfile",
  "outpubkey",
  "reqout",
  "respout",
  "certout",
  "chainout",
  "extracertsout",
  "cacertsout",
  "newkeyout",
  "srvcertout",
  "newwithnew",
  "newwithold",
  "oldwithnew",
  "crlout",
  "template",
  "keyspec",
  "reqout_only",
  "rspout",
];
// The options that write stdout for the value `-`; every other option opens
// a file named `-`.
const OPENSSL_STDOUT_OPTIONS = ["out", "keyout"];
// cmp's options that take a list of files, split on commas and whitespace.
const OPENSSL_LIST_OPTIONS = ["reqout", "rspout"];

/** The part of a word from start to end, with its references. */
function wordPart(word: ShellWord, start: number, end: number): ShellWord {
  const inside = (at: number) => at >= start && at < end;
  return {
    text: word.text.slice(start, end),
    quoted: word.quoted,
    ...(word.dynamic ? { dynamic: true } : {}),
    ...(word.refs
      ? {
          refs: word.refs
            .filter((ref) => inside(ref.at))
            .map((ref) => ({
              ...ref,
              at: ref.at - start,
              ...(ref.end === undefined ? {} : { end: ref.end - start }),
            })),
        }
      : {}),
    ...(word.quotedAt
      ? { quotedAt: word.quotedAt.filter(inside).map((at) => at - start) }
      : {}),
    ...(word.outputAt
      ? {
          outputAt: word.outputAt
            .filter((o) => inside(o.at))
            .map((o) => ({ ...o, at: o.at - start })),
        }
      : {}),
  };
}

/** Each option of an openssl call (`-name v`, `-name=v`, `--name v`,
 *  `--name=v`) with its value. Every word is read: options after an operand
 *  or `--` make openssl fail, so reading them only over-reads. */
function opensslOptions(
  args: ShellWord[],
): { name: string; value: ShellWord | undefined }[] {
  const found: { name: string; value: ShellWord | undefined }[] = [];
  args.forEach((word, i) => {
    const match = /^--?([A-Za-z0-9_-]+)(=?)/.exec(word.text);
    if (!match) return;
    const next = args[i + 1];
    const value = match[2]
      ? wordPart(word, match[0].length, word.text.length)
      : next && !next.redirect
        ? next
        : undefined;
    found.push({ name: match[1], value });
  });
  return found;
}

/**
 * The files an openssl call writes from its words: each write option's
 * value, x509's serial file named from -CA, cms and smime -signer under
 * -verify, and the names rehash makes in each directory it is given.
 */
function opensslWrites(args: ShellWord[]): ShellWord[] {
  const plain = args.filter((word) => !word.redirect);
  const subcommand = plain[0]?.text;
  if (subcommand === "rehash") return rehashWrites(plain.slice(1));
  const options = opensslOptions(plain);
  const out: ShellWord[] = [];
  const value = (name: string) =>
    options.filter((o) => o.name === name && o.value).map((o) => o.value!);
  for (const { name, value: word } of options) {
    if (!word || !OPENSSL_WRITE_OPTIONS.includes(name)) continue;
    if (word.text === "-" && OPENSSL_STDOUT_OPTIONS.includes(name)) continue;
    if (!OPENSSL_LIST_OPTIONS.includes(name)) {
      out.push(word);
      continue;
    }
    for (const part of word.text.matchAll(/[^,\s]+/g))
      out.push(wordPart(word, part.index, part.index + part[0].length));
  }
  // x509 -CA keeps its serial in a file named from the CA's: openssl cuts
  // the name at its last `.`, anywhere in the path, and adds `.srl`.
  if (subcommand === "x509" && !value("CAserial").length)
    for (const ca of value("CA")) {
      const dot = ca.text.lastIndexOf(".");
      const stem = wordPart(ca, 0, dot === -1 ? ca.text.length : dot);
      out.push({ ...stem, text: `${stem.text}.srl` });
    }
  // Under -verify, -signer names the file the signer certificates go to.
  if (
    (subcommand === "cms" || subcommand === "smime") &&
    options.some((o) => o.name === "verify")
  )
    out.push(...value("signer"));
  return out;
}

/** rehash and c_rehash make names in each directory operand. */
function rehashWrites(args: ShellWord[]): ShellWord[] {
  return args
    .filter((word) => !word.redirect && !word.text.startsWith("-"))
    .map((directory) => ({
      ...directory,
      text: `${directory.text}/*`,
      ...(directory.raw ? { raw: `${directory.raw}/*` } : {}),
      dynamic: true,
    }));
}

/** rehash or c_rehash with no directory operand: it links into each
 *  directory of SSL_CERT_DIR. */
function rehashesCertDirectories(command: EffectiveCommand): boolean {
  const plain = command.args.filter((word) => !word.redirect);
  if (command.name === "openssl") {
    if (plain[0]?.text !== "rehash") return false;
    plain.shift();
  } else if (command.name !== "c_rehash") return false;
  return rehashWrites(plain).length === 0;
}

/** The programs whose writes writeTargets reads through a model of their
 *  own (the writer registry aside). */
const OWN_MODELS = [
  "mv",
  "ln",
  "sed",
  "perl",
  "dd",
  "truncate",
  "find",
  "curl",
  "openssl",
  "c_rehash",
];

/**
 * A program the check has no model of, and does not know to only read
 * (task 024ad5ad): it counts as one that can write through any of its
 * words. Its literal operands are possible write targets (unlistedTargets),
 * and a word the check cannot read is refused where it may be an option.
 */
export function unlistedWriter(command: EffectiveCommand): boolean {
  const name = command.name;
  // A name with an expansion is checked as any command (bash.ts).
  // A name a shell's parse leaves from its own options (+x, -) is no
  // program.
  if (
    command.wrapper ||
    /[$`]/.test(name) ||
    /^[-+]/.test(name) ||
    readOnlyCall(command) ||
    callOnLine(command) ||
    command.call
  )
    return false;
  return !(
    WRITE_COMMANDS.includes(name) ||
    COPY_COMMANDS.includes(name) ||
    AWK_COMMANDS.includes(name) ||
    OWN_MODELS.includes(name) ||
    OPTION_WRITERS.includes(name) ||
    writerGrammar(name) !== undefined ||
    Object.hasOwn(WRAPPERS, name) ||
    SHELL_NAMES.includes(name)
  );
}

const SHELL_NAMES = [
  "bash",
  "sh",
  "zsh",
  "dash",
  "ksh",
  "ash",
  "mksh",
  "rbash",
  "posh",
  "yash",
  "fish",
  "csh",
  "tcsh",
];

/** Where an unlisted call's words stand: each word's index in args
 *  (without redirects), the end of its options, and the script data an
 *  interpreter passes on. */
function unlistedLayout(command: EffectiveCommand) {
  const args = command.args.filter((word) => !word.redirect);
  const end = unlistedEnd(command.name, args);
  const script = interpreterCall(command.name, args);
  const git = command.name === "git" ? gitCall(args) : null;
  // The script's data, and the code of -c / -e: no option, no target.
  const data = (k: number) =>
    script !== null &&
    (k >= script.data || (k === script.code && script.value));
  // The values of the options that take one: no option. A read value is
  // no target either.
  const values = optionValues(command.name, args);
  const reads = new Set(
    [...values].filter(([, kind]) => kind === "read").map(([k]) => k),
  );
  // git rev-parse only prints the words after it.
  const sub = git ? args[git.subcommand] : undefined;
  const printed = (k: number) =>
    git !== null &&
    sub?.text === "rev-parse" &&
    !sub.dynamic &&
    k > git.subcommand;
  const ended = (k: number) => (end !== -1 && k > end) || data(k) || printed(k);
  return { args, end, data, ended, git, reads, values };
}

const holds = (word: ShellWord) =>
  Boolean(word.refs?.length || word.outputAt?.length);

/**
 * The words an unlisted call may write: each part of a word where it may
 * name a file (unlistedParts), and a glob. A part with a value the check
 * does not know is checked by its known text. Each is a new word marked
 * possible, so readOnlyWords keeps the word as written.
 */
function unlistedTargets(command: EffectiveCommand): ShellWord[] {
  const { args, end, data, ended, reads, values } = unlistedLayout(command);
  const out: ShellWord[] = [];
  // The words a runner runs as a whole line: the check reads the line.
  const lines = runnerLineWords(command);
  args.forEach((word, k) => {
    if (k === end || data(k) || reads.has(k)) return;
    // A revision or a path a git command that only reads takes, ffprobe's
    // input.
    if (readOperand(command.name, args, k)) return;
    // A path inside the word's text, which the program may give a shell
    // (task 00dfd2b1).
    if (!lines.has(command.args.indexOf(word)))
      for (const piece of embeddedPaths(word.text))
        out.push({
          text: piece,
          quoted: true,
          possible: "part",
          ended: true,
          // A glob piece may match any name it fits.
          ...(piece.startsWith("$") || /[*?[\]]/.test(piece)
            ? { dynamic: true }
            : {}),
        });
    // Each piece of a filter graph may name a file. A graph with a value
    // the check does not know is refused as a word it cannot read
    // (unlistedGraph); a known value is read in each word list.
    if (values.get(k) === "graph" || lavfiOperand(command, args, k)) {
      if (holds(word)) return;
      for (const piece of graphPieces(word.text))
        out.push({
          // A leading ~ may come from a value bash expanded: home.
          text: piece,
          quoted: true,
          possible: "word",
          ended: true,
          ...(/[*?[\]{}]/.test(piece) ? { dynamic: true } : {}),
        });
      return;
    }
    // Each output an ffmpeg tee word names (task 33781106). A part the
    // check cannot read is refused (unreadTeeOutput).
    if (!values.has(k) && !holds(word))
      for (const part of teeOutputs(command.name, args, word) ?? [])
        out.push({
          text: part,
          quoted: true,
          possible: "word",
          ended: true,
          ...(/[*?[\]{}]/.test(part) ? { dynamic: true } : {}),
        });
    // The value of an option the program writes to: on its own, or joined
    // as --opt=VALUE.
    const eq = word.text.indexOf("=");
    const written =
      values.get(k) === "write" ||
      (word.text.startsWith("--") &&
        eq !== -1 &&
        !/[$`]/.test(word.text.slice(0, eq)) &&
        optionKind(command.name, args, word.text.slice(0, eq)) === "write");
    for (const part of unlistedParts(word, ended(k) || values.has(k))) {
      const value: ShellWord = {
        ...part,
        possible: "word",
        ...(written ? { written: true as const } : {}),
      };
      // A word of an expanded list holds a known value: a $ in it is text.
      if (!holds(part) && part.dynamic && !/[*?[\]{}]/.test(part.text))
        value.dynamic = false;
      if (part.text) out.push(value);
    }
  });
  return [
    ...out,
    ...mountWrites(command.name, args),
    ...gitApplyWrites(command),
  ];
}

/** Whether the word at k of an ffprobe or ffplay call with `-f lavfi` is
 *  its input, a filter graph: no option and no option's value. */
function lavfiOperand(
  command: EffectiveCommand,
  args: ShellWord[],
  k: number,
): boolean {
  if (
    !["ffprobe", "ffplay"].includes(command.name) ||
    !lavfi(command.name, args)
  )
    return false;
  const word = args[k];
  if (word.text.startsWith("-") && !word.dynamic) return false;
  return !optionValues(command.name, args).has(k);
}

/** Whether a word of an unlisted call is an ffmpeg filter graph (task
 *  84e05fad): a word with a value the check does not know there may add a
 *  filter that writes, so no rewrite makes it pass. */
export function unlistedGraph(
  command: EffectiveCommand,
  word: ShellWord,
): boolean {
  if (!unlistedWriter(command)) return false;
  const { args, values } = unlistedLayout(command);
  const k = args.indexOf(word);
  return (
    k !== -1 && (values.get(k) === "graph" || lavfiOperand(command, args, k))
  );
}

/** The words of an unlisted call it only reads whatever their value: the
 *  value of a read option and an operand it only reads (readOperand). */
export function unlistedReadOnce(command: EffectiveCommand): Set<ShellWord> {
  const out = new Set<ShellWord>();
  if (!unlistedWriter(command)) return out;
  const { args, reads } = unlistedLayout(command);
  args.forEach((word, k) => {
    if (reads.has(k) || readOperand(command.name, args, k)) out.add(word);
  });
  return out;
}

/** The words an unlisted call only reads as an option: each word with a
 *  value the check does not know, ended after the end of its options or as
 *  script data. A git global option's value is a value, never an option. */
function unlistedReads(command: EffectiveCommand): Map<ShellWord, ReadWord> {
  const { args, ended, git, values } = unlistedLayout(command);
  const words = new Map<ShellWord, ReadWord>();
  args.forEach((word, k) => {
    if (!holds(word)) return;
    // An option's value is no option: a git global option's, an input,
    // the value of an option that takes one (optionValues).
    const value = Boolean(git?.values.has(word)) || values.has(k);
    words.set(word, {
      from: value ? 0 : literalPrefix(word),
      ended: ended(k) || value,
    });
  });
  return words;
}

/** Whether a word of an unlisted call comes where its options have ended
 *  for certain (optionPlace). */
export function unlistedPlace(
  command: EffectiveCommand,
  word: ShellWord,
): { value: boolean; ended: boolean } {
  const { args, ended, git, values } = unlistedLayout(command);
  const k = args.indexOf(word);
  return {
    value: Boolean(git?.values.has(word)) || values.has(k),
    ended: k !== -1 && ended(k),
  };
}

/** Whether writeTargets reads a write from this command's words, so an
 *  expansion there can add one (`x=-o; curl $x u`). */
export function writesFromWords(command: EffectiveCommand): boolean {
  return (
    (Boolean(command.wrapper) &&
      (Boolean(WRAPPERS[command.name]?.writes?.length) ||
        command.name === "flock" ||
        command.name === "lckdo")) ||
    WRITE_COMMANDS.includes(command.name) ||
    COPY_COMMANDS.includes(command.name) ||
    AWK_COMMANDS.includes(command.name) ||
    [
      "mv",
      "ln",
      "sed",
      "perl",
      "dd",
      "truncate",
      "find",
      "curl",
      "openssl",
      "c_rehash",
      ...OPTION_WRITERS,
    ].includes(command.name) ||
    writerGrammar(command.name) !== undefined ||
    unlistedWriter(command)
  );
}

/** Writers whose options the hook reads from optionLayout (task
 *  fbfeac7f). The programs with a grammar of their own are in
 *  safety-policy-writers.ts. */
const OPTION_WRITERS = ["sort", "shuf", "wget"];

export function writeTargets(command: EffectiveCommand): ShellWord[] {
  const redirects = command.args.filter((word) => word.redirect === "output");
  const args = command.args.filter((word) => !word.redirect);
  if (command.name === "dd") {
    const outputs = args.filter((word) => word.text.startsWith("of="));
    return [
      ...redirects,
      ...outputs.map((output) => ({
        ...output,
        text: output.text.slice("of=".length),
      })),
    ];
  }
  if (command.name === "truncate")
    return [...redirects, ...truncateFileOperands(args)];
  // -delete removes each start path and what is below it.
  if (command.name === "find") {
    const { starts, deletes, files } = findExpression(args);
    return [...redirects, ...files, ...(deletes ? starts : [])];
  }
  if (command.wrapper) return [...redirects, ...wrapperWrites(command)];
  if (command.name === "curl") return [...redirects, ...curlWrites(args)];
  if (command.name === "openssl") return [...redirects, ...opensslWrites(args)];
  if (command.name === "c_rehash") return [...redirects, ...rehashWrites(args)];
  if (AWK_COMMANDS.includes(command.name)) {
    const { programs, files, inplace } = awkCall(args);
    // awk opens a literal name as written: no ~ or glob expansion.
    const literal = (text: string): ShellWord => ({
      text,
      quoted: true,
      dynamic: text.includes("$"),
    });
    return [
      ...redirects,
      ...programs.flatMap(({ word }) =>
        awkProgramEffects(word.text).writes.map(literal),
      ),
      ...(inplace ? files : []),
    ];
  }
  if (writerGrammar(command.name))
    return [...redirects, ...writerWrites(command)];
  if (OPTION_WRITERS.includes(command.name))
    return [...redirects, ...optionWrites({ ...command, args })];
  if (COPY_COMMANDS.includes(command.name))
    return [
      ...redirects,
      ...[
        ...copyOperands({ ...command, args }).destinations,
        ...namesInDirectory({ ...command, args }),
        ...(command.name === "rsync" ? rsyncWrites(args) : []),
        // rsync --remove-source-files removes each source it sent.
        ...(removesSources({ ...command, args })
          ? copyOperands({ ...command, args }).sources.filter(
              (word) => !word.redirect,
            )
          : []),
      ].filter((word) => !isRemoteOperand(command.name, word)),
    ];
  if (command.name === "mv" || command.name === "ln")
    return [
      ...redirects,
      ...args.filter((word) => !word.text.startsWith("-")),
      ...namesInDirectory({ ...command, args }),
    ];
  // A program parses its options after the shell removed the quotes, so a
  // quoted flag (`sed '-i'`) is still a flag.
  if (command.name === "sed") {
    return sedInPlace(args)
      ? [
          ...redirects,
          ...readerPathOperands(args, SED_GRAMMAR).map(
            (text) =>
              args.find((word) => word.text === text) ?? {
                text,
                quoted: false,
              },
          ),
        ]
      : redirects;
  }
  if (command.name === "perl") {
    const { inPlace, files } = perlSwitches(args);
    return [...redirects, ...(inPlace ? files : perlOpens(args).writes)];
  }
  if (unlistedWriter(command))
    return [...redirects, ...unlistedTargets(command)];
  if (!WRITE_COMMANDS.includes(command.name)) return redirects;
  return [...redirects, ...args.filter((word) => !word.text.startsWith("-"))];
}

/** Whether a sed call edits its files in place: an -i in any short-option
 *  cluster, or a long option that reads as --in-place. */
function sedInPlace(args: ShellWord[]): boolean {
  return args.some(
    (word) =>
      !word.redirect &&
      (/^-[^-]*i/.test(word.text) ||
        (word.text.startsWith("--") &&
          longOptions(word.text.slice(2).split("=")[0]).includes("in-place"))),
  );
}

// dd's operands that name no file it writes (GNU coreutils dd).
const DD_READ_KEYS = [
  "if",
  "ibs",
  "obs",
  "bs",
  "cbs",
  "skip",
  "iseek",
  "seek",
  "oseek",
  "count",
  "status",
  "conv",
  "iflag",
  "oflag",
];
// openssl options whose value is a file openssl only reads.
const OPENSSL_READ_OPTIONS = ["in", "inkey", "CAfile", "untrusted"];

/**
 * The index in a wrapper's args where the command it runs may start, the
 * farthest one, past env's NAME=VALUE words: the words before it are the
 * wrapper's own. args.length when it runs no command.
 */
export function wrapperOwnEnd(command: EffectiveCommand): number {
  const { starts } = wrapperParse(command.name, command.args);
  if (!starts.length) return command.args.length;
  let end = starts[starts.length - 1];
  if (command.name === "env")
    while (
      end < command.args.length &&
      (command.args[end].redirect || ASSIGNMENT.test(command.args[end].text))
    )
      end++;
  return end;
}

/** A word a command only reads: the offset where quotedThroughout starts
 *  to read it, and whether the command's options have ended for certain
 *  before it. An option's value has, whatever its text. */
export type ReadWord = { from: number; ended: boolean };

/**
 * The argument words a command only reads under every reading of its
 * options: a value it sends, an input file, a URL. A word with an unknown
 * value there adds no write. The parsers read a word as written, so they
 * read a word that starts with an expansion as an operand or an option's
 * value. An operand where options have not ended is an option when its
 * value starts with -, so the caller reads it only when its first
 * character is known (curl -K-, sed -i, find -delete; task 8a808f7d). A
 * write target of the command is never one.
 */
export function readOnlyWords(
  command: EffectiveCommand,
): Map<ShellWord, ReadWord> {
  const args = command.args.filter((word) => !word.redirect);
  const name = command.name;
  const words =
    name === "curl" ? curlInertWords(args) : new Map<ShellWord, ReadWord>();
  const add = (word: ShellWord | undefined, from: number, ended = true) => {
    if (word) words.set(word, { from, ended });
  };
  if (command.wrapper) {
    // A wrapper's own option values, and env's NAME=VALUE words. A payload
    // value is code, not a value it reads.
    const spec = WRAPPERS[name];
    const parse = wrapperParse(name, command.args);
    const payloads = new Set(
      parse.options
        .filter((option) => spec?.payload?.includes(option.name))
        .map((option) => option.value),
    );
    const own = command.args.slice(0, wrapperOwnEnd(command));
    for (const word of parse.held)
      if (own.includes(word) && !payloads.has(word)) add(word, 0);
    if (name === "env")
      for (const word of own)
        if (!word.redirect && ASSIGNMENT.test(word.text))
          add(word, word.text.indexOf("=") + 1);
  } else if (unlistedWriter(command)) {
    for (const [word, read] of unlistedReads(command)) words.set(word, read);
  } else if (writerGrammar(name)) {
    for (const [word, read] of writerReads(command)) words.set(word, read);
  } else if (OPTION_WRITERS.includes(name)) {
    for (const [word, read] of optionReads({ ...command, args }))
      words.set(word, read);
  } else if (COPY_COMMANDS.includes(name)) {
    // A copy reads its sources; rsync --remove-source-files removes them.
    // A source's name is a write below a directory (namesInDirectory).
    const layout = optionLayout(name, args);
    const removes = removesSources({ ...command, args });
    if (layout && !removes)
      for (const source of copyOperands({ ...command, args }).sources)
        add(source, literalPrefix(source), layout.ended.has(source));
  } else if (name === "sed") {
    const end = sedOptionsEnd(args);
    if (!sedInPlace(args))
      for (const i of sedInputFiles(args))
        add(args[i], literalPrefix(args[i]), end !== -1 && i > end);
  } else if (AWK_COMMANDS.includes(name)) {
    const { files, inplace, ended } = awkCall(args);
    if (!inplace)
      for (const file of files) add(file, literalPrefix(file), ended.has(file));
  } else if (name === "find") {
    // An -exec family {} names a file below the start. find reads a start
    // that starts with - as its expression.
    const { starts, lists } = findExpression(args);
    if (!lists.length)
      for (const start of starts) add(start, literalPrefix(start), false);
  } else if (name === "dd") {
    for (const word of args) {
      const eq = word.text.indexOf("=");
      if (eq > 0 && DD_READ_KEYS.includes(word.text.slice(0, eq)))
        add(word, eq + 1);
    }
  } else if (name === "truncate") {
    for (let i = 0; i < args.length; i++) {
      const text = args[i].text;
      if (["-r", "-s", "--reference", "--size"].includes(text))
        add(args[++i], 0);
      else if (/^--(?:reference|size)=/.test(text))
        add(args[i], text.indexOf("=") + 1);
      else if (/^-[rs]./.test(text)) add(args[i], 2);
      else if (text === "--") break;
    }
  } else if (name === "openssl") {
    for (let i = 0; i < args.length; i++) {
      const match = /^--?([A-Za-z0-9_-]+)(=?)/.exec(args[i].text);
      if (!match || !OPENSSL_READ_OPTIONS.includes(match[1])) continue;
      if (match[2]) add(args[i], match[0].length);
      else add(args[++i], 0);
    }
  }
  for (const target of writeTargets(command)) words.delete(target);
  return words;
}

// rsync's options that name a file or directory it writes (rsync takes
// only full long names). A relative backup, partial or temp directory is
// below the destination, so it counts there as well as in the cwd.
const RSYNC_WRITE_OPTIONS = [
  "--backup-dir",
  "--log-file",
  "-T",
  "--temp-dir",
  "--partial-dir",
  "--write-batch",
  "--only-write-batch",
];
const RSYNC_DESTINATION_RELATIVE = [
  "--backup-dir",
  "-T",
  "--temp-dir",
  "--partial-dir",
];

function rsyncOptionWrites(
  args: ShellWord[],
): { name: string; value: ShellWord }[] {
  const found: { name: string; value: ShellWord }[] = [];
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word.redirect) continue;
    const text = word.text;
    if (text === "--") break;
    if (text.startsWith("--")) {
      const eq = text.indexOf("=");
      const name = eq === -1 ? text : text.slice(0, eq);
      if (!RSYNC_WRITE_OPTIONS.includes(name)) continue;
      const value =
        eq !== -1 ? { ...word, text: text.slice(eq + 1) } : args[i + 1];
      if (value) found.push({ name, value });
      continue;
    }
    if (text.length < 2 || !text.startsWith("-")) continue;
    // A cluster: -T takes the rest of the word or the next word; the other
    // value letters end the cluster too (COPY_VALUE_FLAGS).
    for (let j = 1; j < text.length; j++) {
      const flag = `-${text[j]}`;
      if (!COPY_VALUE_FLAGS.rsync.has(flag)) continue;
      const rest = text.slice(j + 1);
      if (flag === "-T") {
        const value = rest ? { ...word, text: rest } : args[i + 1];
        if (value) found.push({ name: flag, value });
      }
      break;
    }
  }
  return found;
}

/** The files and directories rsync's options write, as written. */
function rsyncWrites(args: ShellWord[]): ShellWord[] {
  return rsyncOptionWrites(args).map(({ value }) => value);
}

/** A relative backup, partial or temp directory, with each destination it
 *  can be below. */
export function rsyncDestinationWrites(
  command: EffectiveCommand,
): { target: ShellWord; directory: ShellWord }[] {
  const { args } = command;
  const destinations = copyOperands(command).destinations;
  return rsyncOptionWrites(args)
    .filter(
      ({ name, value }) =>
        RSYNC_DESTINATION_RELATIVE.includes(name) &&
        !isAbsolute(value.text) &&
        (!value.text.startsWith("~") || literalTilde(value)),
    )
    .flatMap(({ value }) =>
      destinations
        .filter((d) => !isRemoteOperand("rsync", d))
        .map((directory) => ({ target: value, directory })),
    );
}

/**
 * The files a wrapper writes itself: an option's file (strace -o, time -o,
 * script -O), flock's lock file, and script's typescript (./typescript when
 * it names none).
 */
function wrapperWrites(command: EffectiveCommand): ShellWord[] {
  const spec = WRAPPERS[command.name];
  if (!spec) return [];
  const parse = wrapperParse(command.name, command.args);
  const out = parse.options
    .filter((option) => spec.writes?.includes(option.name) && option.value)
    .map((option) => option.value!);
  const operand = parse.operands[0];
  if (command.name === "flock" && operand && !/^\d+$/.test(operand.text))
    out.push(operand);
  if (command.name === "lckdo" && operand) out.push(operand);
  if (
    command.name === "script" &&
    !parse.options.some((o) =>
      ["-h", "-V", "--help", "--version"].includes(o.name),
    )
  )
    out.push(
      operand ?? { text: "typescript", quoted: false, raw: "typescript" },
    );
  return out;
}

// The paths a copy, move or link makes when its destination is a directory:
// each source's name below it. A name can be what makes a write protected
// (a systemd unit, protectedSystemdWrite). A source whose name the hook
// does not know names any file there, .isomux too, and a recursive copy
// everything below that name: a glob target (task fbfeac7f). A tree copy, a
// move and a link write every path below the name (a moved or linked
// directory brings its tree), and below the destination itself when it
// becomes the copy: always with -T, and with one source when it is not an
// existing directory (newTreeBy; task ef364f13).
function namesInDirectory(command: EffectiveCommand): ShellWord[] {
  const { sources, destinations } = copyOperands(command);
  const out: ShellWord[] = [];
  const trees = copiesTrees(command);
  const below = trees ? "/**" : "";
  if (trees && command.name !== "rsync") {
    const layout = optionLayout(command.name, command.args);
    const has = (names: string[]) =>
      Boolean(
        layout?.options.some((option) =>
          option.names.some((one) => names.includes(one)),
        ),
      );
    // scp has no target options: its -T and -t mean other things.
    const gnu = command.name !== "scp";
    const noTarget = gnu && has(["-T", "--no-target-directory"]);
    const intoTarget = gnu && has(["-t", "--target-directory"]);
    const reads = sources.filter((source) => !source.redirect);
    for (const destination of destinations)
      if (isRemoteOperand(command.name, destination)) continue;
      else if (noTarget) out.push(belowDirectory(destination, "**"));
      else if (!intoTarget && reads.length === 1)
        out.push({
          ...belowDirectory(destination, "**"),
          newTreeBy: command.name,
          // ln -n replaces a link to a directory instead of entering it.
          ...(command.name === "ln" &&
            has(["-n", "--no-dereference"]) && { replacesLink: true as const }),
        });
  }
  for (const destination of destinations)
    for (const source of sources) {
      if (source.redirect) continue;
      if (source.dynamic || /[$`*?[\]{}]/.test(source.text)) {
        // Each expansion in the name may be any text; a name with none is
        // checked in each word list bash makes (checkExpandedWords).
        const name = basename(source.text);
        if (!/[$`*?[\]{}]/.test(name)) continue;
        const pattern = /[{}]/.test(name)
          ? "*"
          : name.replace(
              /\$\{[^}]*\}|\$\([^)]*\)|`[^`]*`|\$(?:[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-])/g,
              "*",
            );
        out.push({
          ...belowDirectory(destination, `${pattern}${below}`),
          shown: `${(destination.raw ?? destination.text).replace(/\/+$/, "")}/<${source.raw ?? source.text}>`,
        });
        continue;
      }
      // A remote source keeps its name on the path after the host part.
      const path = isRemoteOperand(command.name, source)
        ? remotePath(source.text)
        : source.text;
      const name = basename(path);
      // A tree copy of a folder's contents (cp -r d/. ~, rsync -a d/ ~)
      // writes every name below the destination.
      if (
        below &&
        (name === "." || (command.name === "rsync" && /\/$/.test(path)))
      ) {
        out.push({
          ...belowDirectory(destination, "**"),
          shown: `${(destination.raw ?? destination.text).replace(/\/+$/, "")}/<${source.raw ?? source.text}>`,
        });
        continue;
      }
      if (!name || name === "." || name === "..") continue;
      const named = {
        ...destination,
        text: `${destination.text.replace(/\/+$/, "")}/${name}`,
      };
      // The tree first: the check reports the last refusal, which is then
      // the one of the name itself.
      if (below && !isRemoteOperand(command.name, destination))
        out.push(belowDirectory(named, "**"));
      out.push(named);
    }
  return out;
}

/** Whether a copy copies a directory tree: cp -r, -R or -a, scp -r, and
 *  rsync, which recurses with -a or -r and can with an options file. A move
 *  and a link carry a directory's tree. */
function copiesTrees(command: EffectiveCommand): boolean {
  if (["rsync", "mv", "ln"].includes(command.name)) return true;
  if (!["cp", "scp"].includes(command.name)) return false;
  const layout = optionLayout(command.name, command.args);
  return Boolean(
    layout?.options.some((option) =>
      option.names.some((name) =>
        (command.name === "cp"
          ? ["-r", "-R", "-a", "--recursive", "--archive"]
          : ["-r"]
        ).includes(name),
      ),
    ),
  );
}

/** Output operands of truncate, excluding option values that are only read. */
function truncateFileOperands(args: ShellWord[]): ShellWord[] {
  const operands: ShellWord[] = [];
  let endOfOptions = false;
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (!endOfOptions && word.text === "--") {
      endOfOptions = true;
      continue;
    }
    if (
      !endOfOptions &&
      ["-r", "--reference", "-s", "--size"].includes(word.text)
    ) {
      i++;
      continue;
    }
    if (!endOfOptions && word.text.startsWith("-")) continue;
    operands.push(word);
  }
  return operands;
}

/**
 * Perl's switch walk: whether the one-liner edits in place, whether it runs
 * the -n loop (-n, -p, and -a and -F, which turn it on), and its input files
 * without the program text. A switch that takes the rest of its cluster as a
 * value ends the cluster, so `-MList::Util` and the program after `-e` never
 * read as `-i`. The walk ends at the first word that is not a switch, as
 * perl's does: a later `-i` is a file name.
 */
function perlSwitches(args: ShellWord[]): {
  inPlace: boolean;
  loop: boolean;
  files: ShellWord[];
} {
  const files: ShellWord[] = [];
  let inPlace = false;
  let loop = false;
  let programFromFlag = false;
  let endOfOptions = false;
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    const text = word.text;
    if (!endOfOptions && text === "--") {
      endOfOptions = true;
      continue;
    }
    if (endOfOptions || !/^-[^-]/.test(text)) {
      endOfOptions = true;
      files.push(word);
      continue;
    }
    for (let j = 1; j < text.length; j++) {
      const flag = text[j];
      const rest = text.slice(j + 1);
      if ("npa".includes(flag)) loop = true;
      if (flag === "e" || flag === "E") {
        programFromFlag = true;
        if (!rest) i++;
        break;
      }
      // The rest of the cluster is the backup extension (`-pi.bak`).
      if (flag === "i") {
        inPlace = true;
        break;
      }
      if (flag === "I") {
        if (!rest) i++;
        break;
      }
      // The rest of the cluster is the field pattern.
      if (flag === "F") {
        loop = true;
        break;
      }
      if ("MmxDV".includes(flag)) break;
      if (flag === "d" && /^[t:]/.test(rest)) break;
      if (flag === "0") j += /^(?:x[0-9a-fA-F]*|[0-7]*)/.exec(rest)![0].length;
      else if (flag === "l") j += /^[0-7]*/.exec(rest)![0].length;
      else if (flag === "C")
        j += /^(?:\d+|[IOEioeSDALa]*)/.exec(rest)![0].length;
    }
  }
  if (!programFromFlag) files.shift();
  return { inPlace, loop, files };
}

/**
 * What perl's -n loop opens: <> reads each file operand with the 2-arg open,
 * so an operand can name a file perl writes (`>x`, `>>x`, `+<x`) or a command
 * it runs (`cmd|`, `|cmd`). -i opens its operands raw. Only a literal word is
 * read; a word with an expansion is read again with its values (commandLines,
 * checkExpandedWords), or denied when the hook does not know them.
 */
export function perlOpens(args: ShellWord[]): {
  writes: ShellWord[];
  commands: Payload[];
} {
  const plain = args.filter((word) => !word.redirect);
  const { inPlace, loop, files } = perlSwitches(plain);
  const writes: ShellWord[] = [];
  const commands: Payload[] = [];
  if (!loop || inPlace) return { writes, commands };
  for (const word of files) {
    if (word.refs?.length || word.outputAt?.length) continue;
    // perl trims whitespace at both ends; \s also takes more than perl's.
    const name = word.text.trim();
    const mode = /^\+?(?:>>|>|<)/.exec(name)?.[0];
    if (mode && mode !== "<") {
      // A '&' right after the mode is a dup and a lone '-' is stdout; the
      // whitespace after the mode goes only after that check.
      if (name[mode.length] === "&") continue;
      const path = name.slice(mode.length).trimStart();
      if (path === "-") continue;
      // perl opens the name as written: no ~ or glob expansion.
      writes.push({ text: path, quoted: true, dynamic: path.includes("$") });
    } else if (mode) continue;
    else if (name.startsWith("|"))
      commands.push({ text: name.slice(1), at: [args.indexOf(word)] });
    else if (name.length > 1 && name.endsWith("|"))
      commands.push({ text: name.slice(0, -1), at: [args.indexOf(word)] });
  }
  return { writes, commands };
}

export function dynamicDirectoryTarget(target: ShellWord | undefined): boolean {
  return (
    !target ||
    target.dynamic ||
    target.text.includes("$") ||
    target.text.includes("``")
  );
}

/**
 * The script of a sed command and its holes: the script words joined with
 * newlines. null when there is none, or a script word still holds a
 * reference: checkExpandedWords reads that one after expansion. An
 * arithmetic $(( )) stands as $() in a word; it is a number, read as 1.
 */
export function sedScript(
  args: ShellWord[],
): { text: string; holes: SedHole[] } | null {
  const parts = sedScriptParts(args);
  if (
    parts.length === 0 ||
    parts.some(
      ({ index }) => args[index].refs?.length || args[index].outputAt?.length,
    )
  )
    return null;
  let text = "";
  const holes: SedHole[] = [];
  parts.forEach(({ index, offset }, n) => {
    if (n > 0) text += "\n";
    const word = args[index];
    const starts = new Set((word.holes ?? []).map((hole) => hole.start));
    for (let k = offset; k < word.text.length;) {
      if (starts.has(k)) {
        holes.push({ start: text.length, end: text.length + 1 });
        text += word.text[k++];
      } else if (word.text.startsWith("$()", k)) {
        text += "1";
        k += 3;
      } else text += word.text[k++];
    }
  });
  return { text, holes };
}

/**
 * The indices of the words that hold a sed script, for each sed the words
 * name as written. A name from a value can be any command: its words get no
 * sed reading.
 */
export function sedScriptWords(words: ShellWord[]): Set<number> {
  const indices = new Set<number>();
  for (const candidate of commandCandidates(words)) {
    if (candidate.name !== "sed") continue;
    const start = words.length - candidate.args.length;
    for (const { index } of sedScriptParts(candidate.args))
      indices.add(start + index);
  }
  return indices;
}

/**
 * The words bash may give a sed script word that holds an unknown value,
 * each hole as one character, or null when the value can be more than text:
 * a reference or output not in double quotes (bash splits it, and a word
 * can be -i), "$@", or a value the hook cannot follow.
 */
export function sedHoledWords(
  word: ShellWord,
  expansion: ReturnType<typeof expandWord>,
): ShellWord[] | null {
  if (expansion.unresolvable) return null;
  // A known value outside quotes is split by bash: "s/a/$P/"$K with
  // K="g -i" gives -i a word of its own.
  if (word.refs?.some((ref) => !ref.quoted)) return null;
  const out: ShellWord[] = [];
  for (const pieces of expansion.results) {
    let text = "";
    const holes: SedHole[] = [];
    for (const piece of pieces) {
      if (piece.hole) {
        if (!piece.hole.quoted) return null;
        holes.push({ start: text.length, end: text.length + 1 });
        text += "1";
      } else text += piece.text;
    }
    out.push({
      text,
      quoted: word.quoted,
      dynamic: /[$`*?[\]{}]/.test(text),
      raw: word.raw ?? word.text,
      holes,
    });
  }
  return out;
}

/**
 * A word with holes that no sed of the list reads as its script, from its
 * start: after expansion it is an operand or an option, where the value is
 * unknown.
 */
export function strayHoledWord(list: ShellWord[]): ShellWord | null {
  const read = new Set<ShellWord>();
  for (const candidate of commandCandidates(list)) {
    if (candidate.name !== "sed") continue;
    for (const { index, offset } of sedScriptParts(candidate.args)) {
      const word = candidate.args[index];
      if ((word.holes ?? []).every((hole) => hole.start >= offset))
        read.add(word);
    }
  }
  return list.find((word) => word.holes && !read.has(word)) ?? null;
}

/** A value bash runs as code (linePayloads) that the hook cannot read. */
export function denyUnreadValue(command: string): PolicyDecision {
  return denyMessage(
    "Isomux could not read a command that bash runs from a value (a prompt " +
      "variable such as PS4, ${NAME@P}, or an alias) because the value or its " +
      "name is not literal. Set both to literal text on the same command.",
    command,
  );
}

/** The value options of the writers whose operands the hook reads. */
function optionTable(name: string): OptionTable | null {
  if (name === "sort") return SORT_TABLE;
  if (name === "shuf") return SHUF_TABLE;
  if (name === "wget") return WGET_TABLE;
  if (name === "sed")
    return { value: SED_GRAMMAR.value, long: SED_LONG_OPTIONS };
  if (AWK_COMMANDS.includes(name))
    return {
      value: AWK_GRAMMAR.value,
      long: GAWK_LONG_OPTIONS,
      firstOperandEnds: true,
    };
  if (COPY_VALUE_FLAGS[name])
    return { value: COPY_VALUE_FLAGS[name], long: GNU_LONG_OPTIONS[name] };
  if (name === "touch")
    return {
      value: new Set(["-d", "--date", "-r", "--reference", "-t"]),
    };
  if (name === "chown") return { value: new Set(["--from", "--reference"]) };
  if (name === "chmod") return { value: new Set(["--reference"]) };
  if (name === "mkdir") return { value: new Set(["-m", "--mode"]) };
  if (name === "truncate")
    return { value: new Set(["-r", "--reference", "-s", "--size"]) };
  if (["rm", "rmdir", "tee"].includes(name)) return { value: new Set() };
  return null;
}

/**
 * A command's words as getopt reads them, or null for a command whose
 * options the hook does not lay out (task fbfeac7f).
 */
export function optionLayout(
  name: string,
  args: ShellWord[],
): OptionLayout | null {
  const grammar = writerGrammar(name);
  if (grammar) return grammar.layout(args.filter((word) => !word.redirect));
  const table = optionTable(name);
  return table ? layoutWith(table, args) : null;
}

/** The option of a command that runs a program, or sets a write the hook
 *  does not read: sort --compress-program, wget -e. */
export function codeOption(command: EffectiveCommand): string | null {
  if (writerGrammar(command.name)) return writerCode(command);
  const names = CODE_OPTIONS[command.name];
  const layout = names && optionLayout(command.name, command.args);
  if (!layout) return null;
  const option = layout.options.find((o) =>
    o.names.some((n) => names.includes(n)),
  );
  return option ? (command.args[option.at]?.raw ?? option.names[0]) : null;
}

/** What sort, shuf and wget write (task fbfeac7f): each write option's
 *  file, a temp directory's files, a WARC file's names, and for wget with
 *  no -O each file it saves below -P or the working folder. `-` is stdout.
 *  A directory comes after the files below it, so that a refusal of the
 *  directory itself is the one the check gives. */
function optionWrites(command: EffectiveCommand): ShellWord[] {
  const layout = optionLayout(command.name, command.args);
  if (!layout) return [];
  const has = (names: string[]) =>
    layout.options.filter((o) => o.names.some((n) => names.includes(n)));
  const out: ShellWord[] = [];
  for (const { value } of has(OPTION_WRITES[command.name] ?? []))
    if (value && value.text !== "-") out.push(value);
  for (const { value } of has(OPTION_DIRECTORY_WRITES[command.name] ?? []))
    if (value) out.push(belowDirectory(value, "*"), value);
  if (command.name !== "wget") return out;
  for (const { value } of has(["--warc-file"]))
    if (value) out.push({ ...value, text: `${value.text}*`, dynamic: true });
  // wget saves each URL under its name in -P or the working folder. A
  // recursive or -x download makes folders named by the URL below it, and
  // a name from the server, a URL list or an unknown URL is any name.
  const documents = has(["-O", "--output-document"]);
  if (!documents.length) {
    const prefix = has(["-P", "--directory-prefix"]).at(-1)?.value ?? {
      text: ".",
      quoted: false,
      raw: ".",
    };
    const tree = has(WGET_TREE_OPTIONS).length > 0;
    const page = has(["--default-page"]).at(-1)?.value;
    const names = layout.operands.map((url) => wgetRemoteName(url, page));
    if (
      tree ||
      has(WGET_NAMING_OPTIONS).length ||
      names.some((name) => name === null)
    )
      out.push(belowDirectory(prefix, tree ? "**" : "*"));
    else
      for (const name of names)
        out.push({
          ...prefix,
          text: `${prefix.text.replace(/\/+$/, "")}/${name}`,
          raw: `${(prefix.raw ?? prefix.text).replace(/\/+$/, "")}/${name}`,
          quoted: true,
        });
    out.push(prefix);
  }
  if (
    has(["-b", "--background"]).length &&
    !has(["-o", "--output-file", "-a", "--append-output"]).length
  )
    out.push({ text: "wget-log*", quoted: false, dynamic: true });
  return out;
}

/** The name wget saves a URL under: its last path segment with the query,
 *  the --default-page name (index.html by default) for none, or null when
 *  the hook does not know it (an expansion, a %-escape wget decodes). A
 *  `.N` wget adds on a clash names no other folder. */
function wgetRemoteName(url: ShellWord, page?: ShellWord): string | null {
  const unknown = (word: ShellWord) =>
    Boolean(word.refs?.length || word.outputAt?.length);
  if (unknown(url) || url.text.includes("%")) return null;
  if (page && (unknown(page) || page.dynamic)) return null;
  const rest = url.text
    .split("#")[0]
    .replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, "");
  const query = rest.indexOf("?");
  const path = query === -1 ? rest : rest.slice(0, query);
  const slash = path.indexOf("/");
  const segment = slash === -1 ? "" : path.slice(path.lastIndexOf("/") + 1);
  const name =
    (segment || page?.text || "index.html") +
    (query === -1 ? "" : rest.slice(query));
  return name.includes("/") || name === "." || name === ".." ? null : name;
}

/** The words sort, shuf and wget only read: operands (input files, URLs)
 *  and option values that are not a write or a program. */
function optionReads(command: EffectiveCommand): Map<ShellWord, ReadWord> {
  const words = new Map<ShellWord, ReadWord>();
  const layout = optionLayout(command.name, command.args);
  if (!layout) return words;
  for (const operand of layout.operands)
    words.set(operand, {
      from: literalPrefix(operand),
      ended: layout.ended.has(operand),
    });
  const skip = [
    ...(OPTION_WRITES[command.name] ?? []),
    ...(OPTION_DIRECTORY_WRITES[command.name] ?? []),
    ...(CODE_OPTIONS[command.name] ?? []),
    "-P",
    "--directory-prefix",
    "--warc-file",
  ];
  for (const option of layout.options)
    if (
      option.value &&
      layout.values.has(option.value) &&
      !option.names.some((n) => skip.includes(n))
    )
      words.set(option.value, { from: 0, ended: true });
  return words;
}

/** The program rsync runs to reach a remote host (-e, --rsh) and the one
 *  it runs there (--rsync-path): each a command line of its own. */
export function rsyncPayloads(args: ShellWord[]): Payload[] {
  const layout = optionLayout("rsync", args);
  if (!layout) return [];
  return layout.options
    .filter(
      (option) =>
        option.value &&
        option.names.some((name) =>
          ["-e", "--rsh", "--rsync-path"].includes(name),
        ),
    )
    .map((option) => ({ text: option.value!.text, at: [option.at] }));
}

/** Whether a word of a command is an option's value as written (a value
 *  is never an option), and whether a `--` that ends the options comes
 *  before it. null where the hook does not lay out the command's options. */
export function optionPlace(
  command: EffectiveCommand,
  word: ShellWord,
): { value: boolean; ended: boolean } | null {
  // find reads each word after its start paths as its expression, never
  // as an option; a glob there gives its later matches as tests or actions.
  if (command.name === "find")
    return {
      value: !findExpression(command.args).starts.includes(word),
      ended: false,
    };
  if (command.name === "curl") {
    const parse = curlParse(command.args);
    return {
      value: parse.values.some((option) => option.value === word),
      ended: parse.ended.has(word),
    };
  }
  if (unlistedWriter(command)) return unlistedPlace(command, word);
  const layout = optionLayout(command.name, command.args);
  return layout
    ? { value: layout.values.has(word), ended: layout.ended.has(word) }
    : null;
}
