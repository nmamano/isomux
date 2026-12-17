// The programs the safety check knows only read, and how it reads the words
// of every other program (task 024ad5ad): a program off the read list and
// with no grammar of its own counts as one that can write (unlistedWriter in
// safety-policy-programs.ts). This module holds the list and the parts of
// such a call the check can still read: where its options end, where an
// interpreter's script data starts, and the git words it knows.

import {
  ASSIGNMENT,
  commandCandidates,
  parseCommands,
  type EffectiveCommand,
  type ShellSyntax,
  type ShellWord,
} from "./safety-policy-shell.ts";
import { COMMAND_KEYWORDS } from "./shell-wrappers.ts";

/**
 * Programs that write no file and run no other program through their words,
 * on GNU, BSD (macOS) and busybox, so a word the check cannot read adds no
 * write there. Left out on purpose: less (-o, --log-file), bat (--pager,
 * `bat cache --build --target`), base64 (macOS -o), file (-C), tree (-o),
 * hostname (sets the name), hash (-p binds a name to any program), history
 * (-w FILE), enable (-f LIB) and fc (runs an editor). rg is on it only
 * without the options that run a program (readerRuns).
 */
export const READ_ONLY_PROGRAMS: ReadonlySet<string> = new Set([
  // Builtins that write no file. eval, trap, source, command, builtin,
  // exec, mapfile -C, compgen -C and complete -C keep their own checks of
  // the lines they run.
  "cd",
  "pushd",
  "popd",
  "dirs",
  "echo",
  "printf",
  "test",
  "[",
  "[[",
  "true",
  "false",
  ":",
  "export",
  "declare",
  "local",
  "readonly",
  "typeset",
  "unset",
  "set",
  "shift",
  "return",
  "exit",
  "break",
  "continue",
  "wait",
  "jobs",
  "read",
  "mapfile",
  "readarray",
  "getopts",
  "let",
  "shopt",
  "umask",
  "ulimit",
  "type",
  "alias",
  "unalias",
  "disown",
  "bg",
  "fg",
  "times",
  "caller",
  "help",
  "compgen",
  "complete",
  "kill",
  "eval",
  "trap",
  "source",
  ".",
  // Keywords the parser reads as a command name: their words are a loop's
  // list, a case word or a name, none of them written.
  "for",
  "select",
  "case",
  "function",
  "coproc",
  // Readers.
  "cat",
  "head",
  "tail",
  "tac",
  "nl",
  "cut",
  "od",
  "hexdump",
  "strings",
  "grep",
  "egrep",
  "fgrep",
  "rgrep",
  "zgrep",
  "zegrep",
  "zfgrep",
  "zcat",
  "gzcat",
  "bzcat",
  "xzcat",
  "lzcat",
  "zstdcat",
  "rg",
  "ag",
  "ls",
  "wc",
  "jq",
  "stat",
  "du",
  "df",
  "diff",
  "cmp",
  "comm",
  "basename",
  "dirname",
  "realpath",
  "readlink",
  "pwd",
  "tr",
  "column",
  "paste",
  "fold",
  "expand",
  "unexpand",
  "rev",
  "seq",
  "sleep",
  "date",
  "id",
  "whoami",
  "uname",
  "nproc",
  "printenv",
  "tty",
  "yes",
  "ps",
  "pgrep",
  "pidof",
  "lsof",
  "free",
  "uptime",
  "which",
  "md5sum",
  "sha1sum",
  "sha224sum",
  "sha256sum",
  "sha384sum",
  "sha512sum",
  "b2sum",
  "cksum",
]);

/** The folders a program named by a path may be in and still be the
 *  program the read list means: `./cat` or `/tmp/x/cat` can be anything. */
const SYSTEM_BIN_FOLDERS = [
  "/bin",
  "/sbin",
  "/usr/bin",
  "/usr/sbin",
  "/usr/local/bin",
  "/usr/local/sbin",
  "/opt/homebrew/bin",
  "/opt/homebrew/sbin",
];

/** The options whose value is a program the reader runs: rg's
 *  preprocessor and hostname program, the pager of ag and bat. */
const RUN_OPTIONS: Record<string, readonly string[]> = {
  rg: ["--pre", "--hostname-bin"],
  ag: ["--pager"],
  bat: ["--pager"],
  batcat: ["--pager"],
};

/** The program values of a reader's run options (RUN_OPTIONS), as the
 *  words that hold them. Each is checked as a command line the line runs. */
export function readerRuns(name: string, args: ShellWord[]): ShellWord[] {
  const options = Object.hasOwn(RUN_OPTIONS, name) ? RUN_OPTIONS[name] : [];
  const out: ShellWord[] = [];
  if (!options.length) return out;
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word.redirect) continue;
    if (word.text === "--") break;
    const eq = word.text.indexOf("=");
    const name = eq === -1 ? word.text : word.text.slice(0, eq);
    if (!options.includes(name)) continue;
    if (eq !== -1)
      out.push({
        text: word.text.slice(eq + 1),
        quoted: word.quoted,
        ...(word.dynamic ? { dynamic: true } : {}),
      });
    else if (args[i + 1]) out.push(args[++i]);
  }
  return out;
}

/** Whether a call only reads through its words: the program is on the read
 *  list, named by its name or from a system folder, and uses no option
 *  that runs a program. */
export function readOnlyCall(command: EffectiveCommand): boolean {
  if (!READ_ONLY_PROGRAMS.has(command.name)) return false;
  if (command.folder !== undefined && !systemFolder(command.folder))
    return false;
  return readerRuns(command.name, command.args).length === 0;
}

function systemFolder(folder: string): boolean {
  const clean = folder.replace(/\/+$/, "") || "/";
  return SYSTEM_BIN_FOLDERS.includes(clean);
}

/** Variables that add options to a program the read list holds, so a line
 *  that names one makes it run a program (rg --pre in a config file). */
export const READER_OPTION_VARIABLES: Record<string, readonly string[]> = {
  rg: ["RIPGREP_CONFIG_PATH"],
  // gzip's z*grep scripts run the program GREP names through eval.
  zgrep: ["GREP"],
  zegrep: ["GREP"],
  zfgrep: ["GREP"],
};

const GIT_MESSAGE = ["-m", "--message"];

/** Options whose value a program only reads, whatever its text: ffmpeg and
 *  ffprobe take every -i value as an input, and a message (git commit -m,
 *  gh --body) is text. A git subcommand is keyed as `git <subcommand>`. */
const READ_VALUE_OPTIONS: Record<string, readonly string[]> = {
  ffmpeg: ["-i"],
  ffprobe: ["-i"],
  "git commit": [...GIT_MESSAGE, "-am", "-F", "--file"],
  "git tag": [...GIT_MESSAGE, "-F", "--file"],
  "git merge": GIT_MESSAGE,
  "git stash": GIT_MESSAGE,
  "git notes": GIT_MESSAGE,
  gh: ["--body", "--title"],
};

/** The words an unlisted program reads as an option's input
 *  (READ_VALUE_OPTIONS), by their index in args. */
export function readValues(name: string, args: ShellWord[]): Set<number> {
  const from = name === "git" ? gitCall(args).subcommand : 0;
  const key = name === "git" ? `git ${args[from]?.text}` : name;
  const options = Object.hasOwn(READ_VALUE_OPTIONS, key)
    ? READ_VALUE_OPTIONS[key]
    : [];
  const out = new Set<number>();
  for (let k = from; k + 1 < args.length; k++)
    if (options.includes(args[k].text) && !args[k].dynamic) out.add(++k);
  return out;
}

/** Options of common programs that take no value (probed on each
 *  program), so an unknown word after one is an operand: its fix is the
 *  end of options, not a join (task 024ad5ad). Picked from the agent lines
 *  the check refuses most. */
const KNOWN_FLAGS: Record<string, readonly string[]> = {
  prettier: ["--write", "--check", "--list-different", "--ignore-unknown"],
  git: [
    "--oneline",
    "--stat",
    "--name-only",
    "--name-status",
    "--no-merges",
    "--reverse",
    "--graph",
    "--cached",
    "--staged",
  ],
};

/** The program whose options a call's words are: the package bunx and npx
 *  run, or the program itself. */
function optionProgram(name: string, args: ShellWord[]): string {
  if (name !== "bunx" && name !== "npx") return name;
  const first = args.find(
    (word) => !word.redirect && !word.text.startsWith("-"),
  );
  return first ? first.text.replace(/@[^/]*$/, "") : name;
}

/** Whether an option word is a flag that takes no value (KNOWN_FLAGS). */
export function knownFlag(
  name: string,
  args: ShellWord[],
  option: ShellWord,
): boolean {
  const program = optionProgram(name, args);
  return (
    Object.hasOwn(KNOWN_FLAGS, program) &&
    !option.dynamic &&
    KNOWN_FLAGS[program].includes(option.text)
  );
}

/** git(1) options before the subcommand that take the next word as a
 *  value. */
export const GIT_GLOBAL_VALUE_OPTIONS = [
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--config-env",
  "--attr-source",
  "--super-prefix",
];

/** The git subcommands that read `--end-of-options` as the end of their
 *  options and keep reading revisions after it (probed on git 2.43): -- would
 *  start pathspecs there. rev-parse prints it, checkout and branch refuse
 *  it. */
const GIT_END_OF_OPTIONS = [
  "log",
  "diff",
  "show",
  "rev-list",
  "merge-base",
  "cat-file",
];

/** The words of a git call the check knows: the values of its global
 *  options (a value is never an option) and its subcommand. */
export function gitCall(args: ShellWord[]): {
  values: Set<ShellWord>;
  subcommand: number;
} {
  const values = new Set<ShellWord>();
  let i = 0;
  for (; i < args.length; i++) {
    const word = args[i];
    if (word.redirect) continue;
    if (GIT_GLOBAL_VALUE_OPTIONS.includes(word.text)) {
      if (args[i + 1]) values.add(args[++i]);
      continue;
    }
    if (word.text.startsWith("-") && !word.dynamic) continue;
    break;
  }
  return { values, subcommand: i };
}

/** The word that ends an unlisted program's options for certain, as its
 *  index in args (without redirects), or -1: a literal `--`, and for the
 *  git subcommands that read revisions after it, `--end-of-options`. */
export function unlistedEnd(name: string, args: ShellWord[]): number {
  let from = 0;
  let marker = "--";
  if (name === "git") {
    const { subcommand } = gitCall(args);
    if (GIT_END_OF_OPTIONS.includes(args[subcommand]?.text ?? ""))
      marker = "--end-of-options";
    from = subcommand + 1;
  }
  for (let k = from; k < args.length; k++) {
    const word = args[k];
    if (word.dynamic || word.refs || word.outputAt) continue;
    if (word.text === "--" || word.text === marker) return k;
  }
  return -1;
}

/** The word a refusal puts before an unknown word to end the options, or
 *  null when the program has none the check knows: git subcommands outside
 *  GIT_END_OF_OPTIONS read `--` as the start of pathspecs. */
export function unlistedEndMarker(
  name: string,
  args: ShellWord[],
): string | null {
  if (name !== "git") return "--";
  const { subcommand } = gitCall(args);
  return GIT_END_OF_OPTIONS.includes(args[subcommand]?.text ?? "")
    ? "--end-of-options"
    : null;
}

/** Interpreters whose script's words are its data. */
type InterpreterGrammar = {
  /** Short options that take a value. */
  shortValue: string;
  /** Short options whose value is the code or module to run. */
  shortCode: string;
  longValue: readonly string[];
  longCode: readonly string[];
  /** Words before the options: `run` for deno. */
  verb?: string;
};

const PYTHON: InterpreterGrammar = {
  shortValue: "WX",
  shortCode: "cm",
  longValue: ["--check-hash-based-pycs"],
  longCode: [],
};

const INTERPRETERS: Record<string, InterpreterGrammar> = {
  python: PYTHON,
  python2: PYTHON,
  python3: PYTHON,
  node: {
    shortValue: "rC",
    shortCode: "ep",
    longValue: [
      "--require",
      "--import",
      "--loader",
      "--experimental-loader",
      "--conditions",
      "--input-type",
      "--env-file",
      "--title",
    ],
    longCode: ["--eval", "--print"],
  },
  bun: {
    shortValue: "rcdl",
    shortCode: "e",
    longValue: [
      "--cwd",
      "--preload",
      "--env-file",
      "--config",
      "--define",
      "--loader",
      "--tsconfig-override",
    ],
    longCode: ["--eval", "--print"],
  },
  // ruby 3: -e code, -r LIB, -I DIR, -C DIR, -E ENC, -F SEP.
  ruby: {
    shortValue: "rICEF",
    shortCode: "e",
    longValue: ["--encoding", "--external-encoding", "--internal-encoding"],
    longCode: [],
  },
  deno: {
    shortValue: "rcL",
    shortCode: "",
    longValue: ["--config", "--import-map", "--location", "--reload"],
    longCode: [],
    verb: "run",
  },
};

/**
 * Where a script call's data starts (task 024ad5ad): the words after the
 * script file, `-` (stdin), or the code of -c / -e / -m are the script's
 * argv, never the interpreter's options or write targets, as for a
 * shell's data words (task 2ecda2ce). code: the index of the script word,
 * which stays a word of the interpreter unless it is an option's code
 * value (value). Null when any word before it is not literal, since then
 * an expansion can move the script.
 */
export function interpreterCall(
  name: string,
  args: ShellWord[],
): { code: number; data: number; value: boolean } | null {
  const base = /^python\d+(?:\.\d+)*$/.test(name) ? "python3" : name;
  const grammar = Object.hasOwn(INTERPRETERS, base) ? INTERPRETERS[base] : null;
  if (!grammar) return null;
  const words = args.filter((word) => !word.redirect);
  let k = 0;
  if (grammar.verb) {
    if (words[0]?.text !== grammar.verb) return null;
    k = 1;
  } else if (base === "bun") {
    // bun runs a file, or `bun run` a file or a package script; its other
    // subcommands (test, x, build, install) are programs of their own.
    const first = words[0];
    if (first?.text === "run") k = 1;
    else if (!first || first.dynamic || !/[./]/.test(first.text)) return null;
  }
  for (; k < words.length; k++) {
    const word = words[k];
    if (word.dynamic || word.refs || word.outputAt) return null;
    const text = word.text;
    if (text === "--")
      return k + 1 < words.length
        ? { code: k + 1, data: k + 2, value: false }
        : null;
    if (text === "-") return { code: k, data: k + 1, value: false };
    if (text.startsWith("--")) {
      const option = text.split("=")[0];
      if (grammar.longCode.includes(option))
        return text.includes("=")
          ? { code: k, data: k + 1, value: true }
          : { code: k + 1, data: k + 2, value: true };
      if (grammar.longValue.includes(option) && !text.includes("=")) k++;
      continue;
    }
    if (text.startsWith("-")) {
      for (let i = 1; i < text.length; i++) {
        if (grammar.shortCode.includes(text[i]))
          return i + 1 < text.length
            ? { code: k, data: k + 1, value: true }
            : { code: k + 1, data: k + 2, value: true };
        if (grammar.shortValue.includes(text[i])) {
          if (i + 1 === text.length) k++;
          break;
        }
      }
      continue;
    }
    return { code: k, data: k + 1, value: false };
  }
  return null;
}

/** The part of a word from offset `start`, with its references, after
 *  `prefix` (literal text). Its raw is kept where the word is written as
 *  its text up to `start`. */
export function wordFrom(
  word: ShellWord,
  start: number,
  prefix = "",
): ShellWord {
  const at = (n: number) => n - start + prefix.length;
  const head = word.text.slice(0, start);
  const part: ShellWord = {
    text: prefix + word.text.slice(start),
    quoted: word.quoted,
    ...(word.dynamic ? { dynamic: true } : {}),
    ...(word.raw?.startsWith(head)
      ? { raw: prefix + word.raw.slice(start) }
      : {}),
  };
  const refs = word.refs?.filter((ref) => ref.at >= start);
  if (refs?.length)
    part.refs = refs.map((ref) => ({
      ...ref,
      at: at(ref.at),
      ...(ref.end === undefined ? {} : { end: at(ref.end) }),
    }));
  const quotes = word.quotedAt?.filter((n) => n >= start);
  if (quotes?.length) part.quotedAt = quotes.map(at);
  const outputs = word.outputAt?.filter((output) => output.at >= start);
  if (outputs?.length)
    part.outputAt = outputs.map((output) => ({ ...output, at: at(output.at) }));
  return part;
}

/**
 * The parts of a word in which an unlisted program may name a file (task
 * 024ad5ad): the word, the value of NAME=VALUE, the value of --opt=VALUE
 * (bash keeps a ~ there as written), and the value of a short option
 * joined to it. A short option word may be a cluster of flags, so its value
 * may start after each letter. Where the word has an unknown part before
 * the value can start, the value may start there. An option's value is no
 * option: its part is marked ended. ended: the program's options have
 * ended before the word.
 */
export function unlistedParts(word: ShellWord, ended: boolean): ShellWord[] {
  const text = word.text;
  const hole = Math.min(
    text.length,
    ...(word.refs ?? []).map((ref) => ref.at),
    ...(word.outputAt ?? []).map((output) => output.at),
  );
  const value = (start: number, prefix = ""): ShellWord => ({
    ...wordFrom(word, start, prefix),
    ended: true,
  });
  if (ended || !text.startsWith("-")) {
    const name = ASSIGNMENT.exec(text)?.[0].length;
    if (name !== undefined && name <= hole) return [value(name)];
    return [ended ? { ...word, ended: true } : word];
  }
  if (text.startsWith("--")) {
    const eq = text.indexOf("=");
    if (eq !== -1 && eq < hole)
      return [value(eq + 1, text[eq + 1] === "~" ? "./" : "")];
    return hole < text.length ? [value(hole)] : [];
  }
  const parts: ShellWord[] = [];
  for (let k = 2; k < text.length; k++) {
    parts.push(value(k));
    if (k >= hole || !/[A-Za-z0-9]/.test(text[k])) break;
  }
  return parts;
}

/**
 * A word with each $(pwd) and `pwd` in it replaced by the shell folder,
 * which the caller knows (task 024ad5ad), and each $PWD and ${PWD} when
 * `pwd` is set: the line leaves PWD as bash sets it. Else the word as it
 * is, as for a redirect, a word with other command output, and a folder
 * that is not plain text. pwd prints the folder whatever PWD holds.
 */
export function inShellFolder(
  word: ShellWord,
  folder: string,
  pwd: boolean,
): ShellWord {
  const raw = word.raw;
  if (
    raw === undefined ||
    word.redirect ||
    !(word.refs?.length || word.outputAt?.length) ||
    !/^\/[\w/.,+@%:-]*$/.test(folder)
  )
    return word;
  let text = "";
  let changed = false;
  let single = false;
  let double = false;
  for (let k = 0; k < raw.length;) {
    const ch = raw[k];
    if (single) {
      single = ch !== "'";
    } else if (ch === "\\") {
      text += raw.slice(k, k + 2);
      k += 2;
      continue;
    } else if (ch === "'" && !double) single = true;
    else if (ch === '"') double = !double;
    else if (ch === "$" || ch === "`") {
      const found = (
        pwd
          ? /^(?:\$PWD(?![A-Za-z0-9_])|\$\{PWD\}|\$\(pwd\)|`pwd`)/
          : /^(?:\$\(pwd\)|`pwd`)/
      ).exec(raw.slice(k));
      if (found) {
        text += folder;
        k += found[0].length;
        changed = true;
        continue;
      }
      if (ch === "`" || raw[k + 1] === "(") return word;
    }
    text += ch;
    k++;
  }
  if (!changed) return word;
  const words = parseCommands(`: ${text}`, false, true)[0];
  return words?.length === 2 ? words[1] : word;
}

type WordsNode = Extract<ShellSyntax, { words: ShellWord[] }>;

/** An unquoted literal word's text, else null. A lone brace is one. */
const literalText = (word: ShellWord | undefined) =>
  word &&
  (word.raw ?? word.text) === word.text &&
  (!word.dynamic || word.text === "{" || word.text === "}")
    ? word.text
    : null;

/** The first word of a node that names a command: after redirects,
 *  assignments and reserved words. */
function nameWord(node: WordsNode): ShellWord | undefined {
  return node.words.find(
    (word) =>
      !word.redirect &&
      !ASSIGNMENT.test(word.raw ?? word.text) &&
      !COMMAND_KEYWORDS.includes(literalText(word) ?? ""),
  );
}

/**
 * The calls of a line's own functions, and its array elements (task
 * 024ad5ad): each maps the words after the name to the name. A program
 * named in one runs no program of its own. A function counts when its
 * definition (`NAME() BODY`, `function NAME BODY`) runs for certain: it
 * starts the line or follows a ; or a newline, outside any group, and its
 * body is followed by the end, ;, a newline or &&. A call is a later
 * command whose name is NAME, not through a runner (sudo, command, env,
 * xargs, a child shell). A line with any unset, eval, source, . or trap,
 * or a command named by an expansion, has no calls.
 * The parse reads an array (`A=(x y)`) as a command in parentheses.
 */
export function lineCalls(
  nodes: ShellSyntax[],
  into: WeakMap<ShellWord, string>,
): void {
  const operator = (k: number) => {
    const node = nodes[k];
    return node && "operator" in node ? node.operator : null;
  };
  const words = (k: number) => {
    const node = nodes[k];
    return node && "words" in node ? node : null;
  };
  const mark = (node: WordsNode, name: string) => {
    const at = node.words.indexOf(nameWord(node)!);
    for (const word of node.words.slice(at + 1)) into.set(word, name);
  };
  // The array elements.
  nodes.forEach((node, k) => {
    if (!("words" in node)) return;
    const last = node.words.at(-1)?.text ?? "";
    if (
      !/^[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=$/.test(last) ||
      operator(k + 1) !== "("
    )
      return;
    for (let j = k + 2; j < nodes.length && operator(j) !== ")"; j++) {
      const element = words(j);
      const first = element?.words[0];
      if (element && first) {
        for (const word of element.words) into.set(word, first.text);
      }
    }
  });
  // Each words node, in substitutions too.
  const every = (list: ShellSyntax[]): WordsNode[] =>
    list.flatMap((node) =>
      "words" in node ? [node, ...node.substitutions.flatMap(every)] : [],
    );
  // A line that may remove or redefine a function through a command the
  // check reads as bash does (quotes removed, past runners such as builtin
  // and command), or through a command it cannot name, has no calls.
  for (const node of every(nodes))
    for (const candidate of commandCandidates(
      node.words.filter((word) => word.redirect !== "output"),
    ))
      if (
        /[$`]/.test(candidate.name) ||
        ["unset", "eval", "source", ".", "trap"].includes(candidate.name)
      )
        return;
  // The braces a node opens (+) and closes (-): those in its leading run
  // of reserved words. A brace word anywhere else leaves the line with no
  // function the check can follow.
  const BLOCK_ENDS = ["fi", "done", "esac"];
  let strayBrace = false;
  const braceCount = (node: WordsNode | null): number => {
    let count = 0;
    const all = node?.words ?? [];
    // `function NAME {` opens its body in the same node.
    const from = literalText(all[0]) === "function" ? 2 : 0;
    let leading = true;
    for (const word of all.slice(from)) {
      const text = literalText(word) ?? "";
      if (
        leading &&
        (COMMAND_KEYWORDS.includes(text) || BLOCK_ENDS.includes(text))
      ) {
        if (text === "{") count++;
        if (text === "}") count--;
        continue;
      }
      leading = false;
      if (text === "{" || text === "}") strayBrace = true;
    }
    return count;
  };
  nodes.forEach((_, k) => braceCount(words(k)));
  if (strayBrace) return;
  // The body of a definition that starts at k: the index of its last
  // token, or -1.
  const bodyEnd = (k: number, open: number): number => {
    if (operator(k) === "(") {
      let depth = 0;
      for (let j = k; j < nodes.length; j++) {
        if (operator(j) === "(") depth++;
        else if (operator(j) === ")" && --depth === 0) return j;
      }
      return -1;
    }
    if (open === 0 && literalText(words(k)?.words[0]) !== "{") return -1;
    let depth = open;
    for (let j = k; j < nodes.length; j++) {
      depth += braceCount(words(j));
      if (depth <= 0) return depth === 0 ? j : -1;
    }
    return -1;
  };
  // A definition that starts at node k, outside any group and after a ;
  // or a newline: its name and the index of its body's last token.
  const definition = (k: number): { name: string; end: number } | null => {
    const node = words(k)!;
    const first = literalText(node.words[0]);
    const parensAfter = operator(k + 1) === "(" && operator(k + 2) === ")";
    if (node.words.length === 1 && first !== null && parensAfter)
      return { name: first, end: bodyEnd(k + 3, 0) };
    const name = literalText(node.words[1]);
    if (first !== "function" || name === null) return null;
    if (node.words.length === 2)
      return { name, end: bodyEnd(parensAfter ? k + 3 : k + 1, 0) };
    if (literalText(node.words[2]) === "{")
      return { name, end: bodyEnd(k + 1, braceCount(node)) };
    return null;
  };
  let parens = 0;
  let braces = 0;
  let before: string | null = null;
  for (let k = 0; k < nodes.length; k++) {
    const op = operator(k);
    if (op !== null) {
      if (op === "(") parens++;
      else if (op === ")") parens--;
      else if (parens === 0 && braces === 0) before = op;
      continue;
    }
    const atTop =
      parens === 0 &&
      braces === 0 &&
      (before === null || before === ";" || before === "\n");
    braces += braceCount(words(k));
    const found = atTop ? definition(k) : null;
    if (!found || found.end === -1) continue;
    const after = operator(found.end + 1);
    if (
      found.end + 1 < nodes.length &&
      !(after === ";" || after === "\n" || after === "&&")
    )
      continue;
    // A substitution's shell has the line's functions too.
    for (const call of every(nodes.slice(found.end + 1)))
      if (literalText(nameWord(call)) === found.name) mark(call, found.name);
  }
}
