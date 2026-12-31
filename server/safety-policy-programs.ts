/**
 * What each program reads and writes, by its options: copy commands, the file
 * readers (grep, rg, ag, sed, awk), find, rsync, perl, apply_patch texts, sed
 * scripts and the variables that make a program write. curl and openssl are in
 * safety-policy-curl.ts and safety-policy-openssl.ts.
 */

import { basename, isAbsolute } from "path";
import { awkProgramEffects } from "./awk-script.ts";
import { longReadings } from "./getopt.ts";
import { AWK_COMMANDS, SHELL_COMMANDS, WRAPPERS } from "./shell-wrappers.ts";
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
  callOnLine,
  type EffectiveCommand,
  type Payload,
  type ShellWord,
} from "./safety-policy-words.ts";
import {
  GAWK_LONG_OPTIONS,
  AWK_GRAMMAR,
  SED_GRAMMAR,
  readerPathOperands,
} from "./safety-policy-readers.ts";
import { commandCandidates, wrapperParse } from "./safety-policy-wrappers.ts";
import { expandWord } from "./safety-policy-expansion.ts";
import { literalTilde } from "./safety-policy-quoting.ts";
import {
  WRITE_COMMANDS,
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
  gitReadsPath,
  readOperand,
  unlistedEnd,
  unlistedParts,
  embeddedPaths,
} from "./safety-policy-unlisted.ts";
import { remoteLine, runnerLineWords } from "./safety-policy-runners.ts";
import {
  isRemoteOperand,
  localOperand,
  remoteHost,
  remotePath,
  removesSources,
} from "./safety-policy-remote.ts";
import { mountWrites } from "./safety-policy-mounts.ts";
import { gitGrepWords } from "./safety-policy-diff-grep.ts";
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
import {
  curlReads,
  curlWrites,
  curlInertWords,
  curlParse,
} from "./safety-policy-curl.ts";
import {
  rehashesCertDirectories,
  opensslWrites,
  rehashWrites,
} from "./safety-policy-openssl.ts";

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
    modelledWriter(name) ||
    Object.hasOwn(WRAPPERS, name) ||
    SHELL_COMMANDS.includes(name)
  );
}

/** Whether writeTargets reads the program's writes from a model of it. */
export function modelledWriter(name: string): boolean {
  return (
    WRITE_COMMANDS.includes(name) ||
    COPY_COMMANDS.includes(name) ||
    AWK_COMMANDS.includes(name) ||
    OWN_MODELS.includes(name) ||
    OPTION_WRITERS.includes(name) ||
    writerGrammar(name) !== undefined
  );
}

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
  Boolean(
    word.refs?.length || word.outputAt?.length || word.open !== undefined,
  );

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
  const grepWord = gitGrepWords(command, args);
  const remote = remoteLine(command);
  args.forEach((word, k) => {
    if (k === end || data(k) || reads.has(k)) return;
    // A revision or a path a git command that only reads takes, ffprobe's
    // input.
    if (readOperand(command.name, args, k)) return;
    const search = grepWord(k);
    if (search === true) return;
    const onlyRead = gitReadsPath(command, args, k);
    const line = remote?.args.includes(word)
      ? remote
      : mayHoldLine(command, word, values.get(k))
        ? { args, at: k }
        : null;
    const add = (target: ShellWord) =>
      out.push({
        ...target,
        ...(line ? { line } : {}),
        ...(onlyRead ? { onlyRead } : {}),
        ...(search ? { search } : {}),
      });
    // A path inside the word's text, which the program may give a shell
    // (task 00dfd2b1).
    if (!lines.has(command.args.indexOf(word)))
      for (const piece of embeddedPaths(word.text))
        add({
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
        add({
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
        add({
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
      if (part.text) add(value);
    }
  });
  return [
    ...out,
    ...mountWrites(command.name, args),
    ...gitApplyWrites(command),
  ];
}

/** Whether an unlisted call's word may be a command line it hands to a shell
 *  (task 428e99f4). The ffmpeg family reads its words as file names and
 *  filter graphs. */
function mayHoldLine(
  command: EffectiveCommand,
  word: ShellWord,
  kind: string | undefined,
): boolean {
  return (
    kind !== "write" &&
    !["ffmpeg", "ffprobe", "ffplay"].includes(command.name) &&
    (/\s/.test(word.text) || Boolean(word.refs?.length))
  );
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
