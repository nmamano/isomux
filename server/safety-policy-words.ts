/**
 * What the Bash check knows of a word and a command: their shapes, the
 * per-line evaluation memo, and the readings of one word or argument list.
 */

import type { SedHole } from "./sed-script.ts";
import type { MountKind } from "./safety-policy-mounts.ts";

/** One shell word, plus whether any of it arrived inside quotes.
 *
 *  `redirect` marks the target of an input redirection (`< file`), which is a
 *  file the command READS but never a positional operand. Only produced when a
 *  caller opts in (see parseCommands' `keepInputTargets`); the process-kill
 *  guard has no use for it and keeps the default. */
export type ShellWord = {
  text: string;
  quoted: boolean;
  /** The word comes after a redirect of its command: bash reads no reserved
   *  word there (`> f time` runs the program). */
  afterRedirect?: true;
  /** `string`: a here-string or heredoc body (stdin data, or a shell's
   *  script), or the literal text piped into the command (parseCommands). */
  redirect?: "input" | "output" | "string";
  /** An output target after `->` or `=>`: in a line that is only a guess
   *  (Payload.unseen), the arrow is more likely text (task 4f6404e4). */
  arrow?: true;
  /** The string word that is the command's stdin: its last fd-0 here-string
   *  or heredoc, else the piped text when no fd-0 redirect replaces it
   *  (xargs reads it, task 071e809f). */
  stdin?: true;
  dynamic?: boolean;
  /** The word as written, with its quotes and substitution bodies. */
  raw?: string;
  /** The text before the shell folder replaced $PWD or $(pwd) in it
   *  (inShellFolder). */
  beforeFolder?: string;
  /** Where raw sits in the text the parse read: [start, end) offsets
   *  (task fbfeac7f). */
  span?: [number, number];
  /** A `<dest>/**` target of a tree copy, move or link (the command named)
   *  that makes the destination the copy only when it is not an existing
   *  directory: checked unless it is one, and the line cannot remove or
   *  rename it first (task ef364f13). */
  newTreeBy?: string;
  /** With newTreeBy: the command replaces a link to a directory (ln -n), so
   *  only a real directory counts as existing. */
  replacesLink?: true;
  /** A write target the hook made from a word whose name it does not know,
   *  as a refusal names it: `~/<"$f">` for a copy of "$f" into ~. Or the
   *  selector as written, for the - it can match (attributeSelector). */
  shown?: string;
  /** A write target that may be any path because of one option or mode
   *  (task 62ca8f2b): the refusal names it and tells how to write below a
   *  known folder instead. */
  anyPath?: { option: string; fix: string };
  /** A word an unlisted program may write (task 024ad5ad): a relative one
   *  under a folder the check does not know passes unless it names a
   *  .isomux segment, and an unknown part is read by the known text around
   *  it (checkTarget). */
  possible?: "word" | "part";
  /** With possible: the command line the word may hold. A refusal of the
   *  target goes when that line writes nothing (safety-policy-line-words.ts). */
  line?: LineWord;
  /** With possible: the word comes where its program's options have ended
   *  for certain. */
  ended?: true;
  /** With possible: the value of an option its program writes to (task
   *  84e05fad), so an unknown start is any path, not a name in the
   *  folder. */
  written?: true;
  /** With possible: the program only reads the paths this word names, so a
   *  systemd unit there is no write (gitReadsPath). */
  onlyRead?: true;
  /** With possible: a word of a git search, and the exclusions of the call.
   *  In a folder where the search reaches the secret store, they decide.
   *  path: the word names what git searches; else git searches the folder
   *  itself. */
  search?: { exclusions: Pathspec[]; path: boolean };
  /** With possible: the word is a mount option's value (task a28a1539),
   *  read as these kinds: each host path it names after expansion is a
   *  write target with the folder rule (mountTargets). */
  mount?: MountKind[];
  /**
   * Each `$` bash expands (in bare text or in "..."), as its offset in text,
   * and whether it was inside quotes. A `$` from '...', $'...' or \$ is none.
   * end: for a bare $NAME, the offset where the name ends; a quote or an
   * escape can end it where the text does not show it ("$C"t, $C\t).
   */
  refs?: { at: number; quoted: boolean; end?: number }[];
  /** The offset in text where each quoted part starts, empty ones too. */
  quotedAt?: number[];
  /**
   * The ranges of text that stand for a value the hook does not know, each
   * one character long. Only a sed script word has them (sedHoledWord).
   */
  holes?: SedHole[];
  /** In a word of an expanded list: the offset in text where a value the
   *  hook does not know starts. The text before it is known. */
  open?: number;
  /**
   * Each command substitution ($(...) or `...`, not $((...))), as its offset
   * in text, and whether it was inside double quotes.
   */
  outputAt?: { at: number; quoted: boolean }[];
  /** The word is in a backtick body: bash removes a backslash before a
   *  backslash, a backtick or $ there before it parses the body (task
   *  974db8ae). */
  backquoted?: true;
};

/** The word at `at` of a call's words (args), which may hold a command line
 *  (task 428e99f4). remote: args are the words ssh joins with spaces, or mosh
 *  runs as an argv, on its host. */
export type LineWord = {
  args: ShellWord[];
  at: number;
  remote?: "joined" | "argv";
};

/** A git pathspec: its magic words and the pattern after them. */
export type Pathspec = { magic: string[]; pattern: string };

/** Optional control-flow view; other policy checks keep their flat command
 *  list. `arithmetic` holds the arithmetic bodies on the command
 *  (spanSubstitutions): they assign names (collectVariables). */
export type ShellSyntax =
  | {
      words: ShellWord[];
      substitutions: ShellSyntax[][];
      arithmetic?: string[];
      /** What the last fd-0 redirect gives: the here-string, heredoc or
       *  file word, or other (a descriptor, a file open to write too). */
      stdin?: ShellWord | "other";
    }
  | { operator: string };

/** A command of a parsed line: a node with words. */
export type CommandSyntax = Extract<ShellSyntax, { words: ShellWord[] }>;

/**
 * The list NAME=( ... ) that the command at nodes[k] opens: its name, and the
 * element words of each of its lines, up to the ). The parse gives the words
 * of each line as a command of their own. `end` is the last node read. null:
 * it opens none.
 */
export function arrayList(
  nodes: ShellSyntax[],
  k: number,
): { name: string; lines: CommandSyntax[]; end: number } | null {
  const node = nodes[k];
  const open = nodes[k + 1];
  if (!("words" in node) || !open || !("operator" in open)) return null;
  const last = node.words.findLast((word) => !word.redirect);
  const match = last && !last.quoted ? ASSIGNMENT.exec(last.text) : null;
  if (open.operator !== "(" || !match || match[0] !== last!.text) return null;
  const lines: CommandSyntax[] = [];
  let end = k + 1;
  for (; end + 1 < nodes.length; end++) {
    const next = nodes[end + 1];
    if ("words" in next) lines.push(next);
    else if (next.operator !== "\n") break;
  }
  return { name: match[1], lines, end };
}

/**
 * A resolved command: the program being run, and the words after it.
 * `wrapper` marks a wrapper listed for its own payloads and writes (the
 * command it runs is listed too). `cwd` holds the directory changes its
 * wrappers make before it runs, in order.
 */
export type EffectiveCommand = {
  name: string;
  args: ShellWord[];
  wrapper?: true;
  cwd?: CwdStep[];
  /** Run as a coproc. */
  coproc?: true;
  /** Run outside this shell: a coproc, or by a wrapper program (env,
   *  timeout, sudo), find or xargs; builtin, command and the keyword time
   *  run the shell's own builtins. */
  child?: true;
  /** The words before the name that a wrapper takes for certain as the
   *  value of an option that takes the next word (WrapperParse.held). */
  held?: ShellWord[];
  /** A wrapper before it reads stdin first (sudo -S). */
  stdinRead?: true;
  /** The folder of a name word with a `/` (`./cat`, `/usr/bin/cat`), as
   *  written before its last `/`; the read list holds only a system folder
   *  (task 024ad5ad). */
  folder?: string;
  /** The name word as the parse gave it (task 024ad5ad). */
  written?: string;
  /** The name word, when it holds an expansion: a value the hook may not
   *  know makes the command any command (task 52b95e34). */
  named?: ShellWord;
  /** The shells whose data word ($0 or a positional parameter) it starts
   *  at ("$@"), from the outermost: it runs where their lines run it (task
   *  52b95e34). */
  dataOf?: ShellCall[];
  /** rsync: each RSYNC_RSH value the line gives it (task 33781106). */
  remoteShell?: string[];
  /** A command a function of the line may start at a word after the
   *  call's name: read for what the check knows of the program, not as a
   *  program that may write; the call itself is (task d6c358b2). */
  call?: true;
};

/** A shell as a line calls it: its name and its words. */
export type ShellCall = { name: string; args: ShellWord[] };

/** A wrapper's directory change: a directory word, a user's home, or unknown. */
export type CwdStep = ShellWord | "home" | "unknown";

/**
 * Results shared by the checks of one checkBashSafety call. Each check parses
 * and resolves the line itself, so without this one call parses it about 25
 * times. The memoized functions read only their string and flags: a function
 * that starts to read another input (cwd, shell, home, env) adds it to the
 * key or leaves the memo. Callers must not change a cached result.
 */
export type EvaluationMemo = {
  /** Indexed by keepInputTargets + 2 * keepOutputTargets + 4 for the whole
   *  command's own text. */
  parses: Map<string, ShellWord[][]>[];
  lines: Map<string, string[]>;
  /** Indexed by keepInputTargets. */
  commands: Map<string, EffectiveCommand[]>[];
  /** lineVariables, by line. */
  variables: Map<string, Variables>;
  /** commandCandidates, by the words of the list: callers pass new arrays of
   *  the same words. Under each first word, the lists that start with it. */
  candidates: WeakMap<
    ShellWord,
    { words: ShellWord[]; found: EffectiveCommand[] }[]
  >;
  /** linePayloads, by line. */
  linePayloads: Map<string, LinePayloads>;
  /** Set when a word list's walk passed WRAPPER_STEP_CAP or
   *  CANDIDATE_WORD_CAP (commandCandidates). */
  pastWalkCap: boolean;
  /** The payloads and payload text the line has left (spendPayload). */
  payloads: FindBudget;
  /** What is left of WORD_READING_CAP (spendWordReading). */
  wordReadingLeft: number;
  /** What is left of DOT_READING_CAP (takeDotReadings). */
  dotReadingsLeft: number;
  /** What is left of ALIAS_WORK_CAP (spendAliasWork). */
  aliasWorkLeft: number;
  /** The words of the line's calls of its own functions and its array
   *  elements, each to the name it is called by (lineCalls). */
  calls?: WeakMap<ShellWord, string>;
  /** The names the line may define as functions (commandFunctions). */
  functions?: Set<string> | "any";
  /** The whole command, as the check got it. */
  command?: string;
  /** The whole command with its heredocs as here-strings. */
  stripped?: string;
  /** Read [[ in a line the command runs as a shell with no [[ does: each &&
   *  and || in it ends a command (task 704de0c3). The command itself is
   *  bash's. */
  splitTests?: true;
  /** Set when a line the command runs was read with a [[ ]] in it. */
  sawTest?: true;
  /** Set when a program that may have no [[ runs a line (commandPayloads,
   *  commandVariablePayloads). */
  otherShell?: true;
};
export let memo: EvaluationMemo | null = null;

/** Whether a line is the whole command, not a line it runs. */
export function wholeLine(line: string): boolean {
  return memo !== null && (line === memo.command || line === memo.stripped);
}

/** The functions the whole command may define, when the line is that
 *  command (commandFunctions); undefined for a line it runs. */
export function wholeLineFunctions(
  line: string,
): Set<string> | "any" | undefined {
  return wholeLine(line) ? memo?.functions : undefined;
}

/** Whether a name word, as written, may call a function of the line
 *  (commandFunctions). */
export function lineFunction(written: string): boolean {
  const functions = memo?.functions;
  return functions === "any" || Boolean(functions?.has(written));
}

/**
 * Where set's operands, the positional parameters it gives, start in its
 * words (task ad6eac41): after `--` or `-`, at the first word that is no
 * option, or at the first word with an expansion, which can be `--`. Each
 * o of an option word takes the next word as an option name when that word
 * exists, has no expansion and starts with neither - nor +. args.length:
 * no operands.
 */
export function setOperands(args: ShellWord[]): number {
  const known = (word: ShellWord) =>
    !word.dynamic && !word.refs?.length && !word.outputAt?.length;
  let names = 0;
  for (let k = 0; k < args.length; k++) {
    const word = args[k];
    if (word.redirect) continue;
    if (!known(word)) return k;
    const text = word.text;
    if (names > 0 && !/^[-+]/.test(text)) {
      names--;
      continue;
    }
    names = 0;
    if (text === "--" || text === "-") return k + 1;
    if (!/^[-+]/.test(text)) return k;
    names = text.split("o").length - 1;
  }
  return args.length;
}

/** Whether a command is a call of a function the line defines, or an
 *  array's elements (lineCalls): it runs no program of its own. */
export function callOnLine(command: EffectiveCommand): boolean {
  const calls = memo?.calls;
  return Boolean(
    calls &&
    command.args.length &&
    command.args.every((word) => calls.get(word) === command.name),
  );
}

/** checkBashSafety's memo for one call, restored when it returns. */
export function setEvaluationMemo(next: EvaluationMemo | null): void {
  memo = next;
}

export function memoized<T>(
  map: Map<string, T>,
  key: string,
  compute: () => T,
): T {
  let value = map.get(key);
  if (value === undefined) {
    value = compute();
    map.set(key, value);
  }
  return value;
}

/** A command line a command runs, and the indices of the args that hold it. */
export type Payload = {
  text: string;
  at: number[];
  /** A line a runner runs from its words (task 00dfd2b1): tmux, ssh, at
   *  and their kin. Its words are no code words, so an unknown one stays
   *  refused as a word of the runner. */
  runner?: true;
  /** The folders the line runs in: the shell's, home, a folder word
   *  (tmux -c DIR) or one the check does not know. Default: the shell's. */
  folders?: readonly PayloadFolder[];
  /** The line is the whole text of args[at[0]] as written: a fixed line
   *  of the line goes back into that word (task 00dfd2b1). */
  whole?: true;
  /** The line is an argument, or the arguments joined, of a script the line
   *  above does not show: only a guess that anything runs it. */
  unseen?: true;
};

/** unread: the shell's folder, unless a script the check cannot read moves
 *  first (DataMove). */
export type PayloadFolder = "shell" | "home" | "unknown" | "unread" | ShellWord;

/** `trap LINE SIGNAL…` runs LINE; `trap - SIGNAL` and `trap SIGNAL` reset. */
export function trapPayload(args: ShellWord[]): Payload[] {
  const operands: number[] = [];
  let endOfOptions = false;
  args.forEach((word, i) => {
    if (word.redirect) return;
    if (!endOfOptions && word.text === "--") {
      endOfOptions = true;
      return;
    }
    if (!endOfOptions && operands.length === 0 && /^-[lp]+$/.test(word.text))
      return;
    operands.push(i);
  });
  if (operands.length < 2 || args[operands[0]].text === "-") return [];
  return [{ text: args[operands[0]].text, at: [operands[0]] }];
}

/**
 * A builtin's options as getopt reads them: a letter in `values` takes the
 * rest of its word, or the next word. The first operand or `--` ends them.
 */
export function builtinOptions(
  args: ShellWord[],
  values: string,
): {
  options: { letter: string; at: number; text: string }[];
  operands: number[];
} {
  const options: { letter: string; at: number; text: string }[] = [];
  const operands: number[] = [];
  let ended = false;
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word.redirect) continue;
    if (ended || !/^-./.test(word.text)) {
      ended = true;
      operands.push(i);
      continue;
    }
    if (word.text === "--") {
      ended = true;
      continue;
    }
    for (let k = 1; k < word.text.length; k++) {
      const letter = word.text[k];
      if (!values.includes(letter)) continue;
      const rest = word.text.slice(k + 1);
      if (rest) options.push({ letter, at: i, text: rest });
      else if (args[i + 1]) {
        i++;
        options.push({ letter, at: i, text: args[i].text });
      }
      break;
    }
  }
  return { options, operands };
}
// ${NAME@P}, ${NAME[i]@P}; an indirect or special name is never known.
export const PROMPT_REFERENCE =
  /^\$\{(!?)([A-Za-z_][A-Za-z0-9_]*|[0-9]+|[@*#?$!-])(?:\[[^\]]*\])?@P\}$/;

/** calls: the lines a call of the line's own function may run from its
 *  arguments, each after the values the line gives (linePayloads). */
export type LinePayloads = {
  texts: string[];
  unknown: boolean;
  calls: string[];
};

/** ${N=w}, ${N:=w}, ${!N=w} and ${!N:=w}: a reference that sets a name. */
export function assignsDefault(reference: string): boolean {
  const rest = BRACED_REFERENCE.exec(reference)?.[1] ?? "";
  return DEFAULT_OPERATOR.exec(rest)?.[1] === "=";
}

/** A declaration builtin's option words: those before its first operand
 *  or `--`. */
export function declarationOptions(args: ShellWord[]): string[] {
  const options: string[] = [];
  for (const word of args) {
    if (word.text === "--" || !/^[-+]./.test(word.text)) break;
    options.push(word.text);
  }
  return options;
}
export type FindBudget = { left: number; text: number };

/**
 * What a shell line may have put in each variable, so a write through `$D`
 * is checked like the path D holds. Scope is flat and assignments apply to
 * the whole line, so every value a name gets on the line counts: this fails
 * closed. `state` marks a name Isomux sets to a state path; `unresolvable`
 * one whose value the hook cannot follow (printf -v, a chain past the cap).
 * `unknown` marks a value the line gives that the hook does not compute
 * (read, command output, a positional parameter the line gives no known
 * value: linePositional): a write target through it
 * fails closed, and a quoted reference to it stays one word.
 * `untrackedUnknown` is set when the line holds a setter the hook does not
 * follow: then a name the line does not set may hold anything, too. A name
 * the line never sets otherwise holds what the office gave the shell, and
 * STATE_PATH_VARIABLES lists which of those are state paths.
 */
export type VariableValue = {
  text: string;
  raws: string[];
  /** A glob a for loop walks: the names it matches can start with -
   *  (leadingGlob). */
  glob?: true;
  /** The offset in text where a part the hook does not know starts; the
   *  text before it is known (task 4703ea64). */
  open?: number;
};
/** A word that gives a value: its text after NAME=, and the references bash
 *  expands in it (refs, offsets in text). */
export type ValueWord = {
  text: string;
  raw?: string;
  outputAt?: { at: number }[];
  refs?: { at: number; end?: number }[];
};
export type Variable = {
  values: VariableValue[];
  state: boolean;
  unresolvable: boolean;
  /** "tail": unknown only through values that start with known text
   *  (VariableValue.open), so a use of the name starts with one of its
   *  values up to there. true: the name may hold anything. */
  unknown?: boolean | "tail";
  /** Unknown only because eval or source may set the name: the values the
   *  line sets stay possible (withNamesExpanded). */
  evalMaySet?: boolean;
  /** A value the line gives is unknown through a reference bash expands
   *  (not one in '...'), command output or a setter the hook does not
   *  follow (linePayloads). */
  opaque?: boolean;
  /** eval or source may set the name. */
  evalTouched?: boolean;
  /** The line gives the name a value, or keeps bash from doing so. */
  lineSet?: boolean;
};
export type Variables = Map<string, Variable> & {
  untrackedUnknown?: boolean;
  anyName?: boolean;
  /** A ${!N:=w} bash expands may set a name the hook cannot read. */
  unreadNames?: boolean;
  /** Arithmetic may give any name a number. */
  numberAny?: boolean;
  /** The command lines arithmetic on the line may run (arithmeticTargets). */
  arithmeticPayloads?: Set<string>;
  /** The shell's home, for a ~ value that lands inside a word. */
  home?: string;
  /** Each list of values the positional parameters may hold at the command
   *  the check reads (linePositional, task dc5aeeec). Unset: they are
   *  unknown. A view of the names (childVariables and the like) does not
   *  copy it, nor linePositional. */
  positional?: string[][];
  /** The lists of each command: who reads one sets positional to its own
   *  (positionalAt). */
  linePositional?: LinePositional;
};
/** The lists of values the positional parameters may hold on a line level:
 *  at each command, also those in substitutions, and anywhere (all). */
export type LinePositional = {
  all?: string[][];
  at: ReadonlyMap<ShellSyntax, string[][] | undefined>;
};
/** The lists at one command. One the walk made from another (a find or
 *  xargs run) is not in the line: it reads those of the other. */
export function positionalAt(
  variables: Variables,
  node: ShellSyntax,
): string[][] | undefined {
  const at = variables.linePositional?.at;
  return at?.has(node) ? at.get(node) : variables.positional;
}
export const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?\+?=/;
/** A word that is a variable name. */
export const LITERAL_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** A declaration operand: NAME, NAME[i], NAME=w, NAME+=w, NAME[i]=w. */
export const DECLARATION_OPERAND =
  /^([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?(?:\+?=|$)/;

// The parts of a braced reference: ${!NAME[i]<rest>}.
export const BRACED_REFERENCE =
  /^\$\{!?[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?([^]*)\}$/;
// ${N-w} ${N:-w} ${N=w} ${N:=w} ${N?w} ${N:?w} ${N+w} ${N:+w}.
export const DEFAULT_OPERATOR = /^:?([-=?+])([^]*)$/;

/**
 * A word's text with each ${...} reference bash expands masked, nested ones
 * included. A quote or an escape inside one can hide a } from the text
 * (${c%\}/}, "${c%"}"/}"), so such a reference runs to the end of the word.
 */
export function maskBracedReferences(word: ShellWord): string {
  const text = word.text;
  const quotes = word.quotedAt ?? [];
  let masked = text;
  for (const ref of word.refs ?? []) {
    if (text[ref.at + 1] !== "{") continue;
    let depth = 1;
    let end = ref.at + 2;
    for (; end < text.length && depth > 0; end++) {
      if (text.startsWith("${", end)) {
        depth++;
        end++;
      } else if (text[end] === "}") depth--;
    }
    if (
      depth > 0 ||
      /[\\"']/.test(text.slice(ref.at, end)) ||
      quotes.some((at) => at > ref.at && at <= end)
    )
      end = text.length;
    masked =
      masked.slice(0, ref.at) + "_".repeat(end - ref.at) + masked.slice(end);
  }
  return masked;
}

/** True when a word has an expansion or a command output in it. */
export function expands(word: ShellWord): boolean {
  return Boolean(word.refs?.length || word.outputAt?.length);
}
