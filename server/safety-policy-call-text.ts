/**
 * Whether the line can run the text of an argument it gives its own function
 * (task 9767e455). A function may run eval "$1" or eval "$*", so linePayloads
 * reads the arguments of a call as lines, without their quotes. This module
 * proves for some lines that nothing on them runs text as a command: there an
 * argument is only the word the function's body reads.
 *
 * The proof is a list of what may stand anywhere on the line. Anything else
 * leaves the reading of linePayloads.
 */

import { CONTENT_READERS, PLAIN_READERS } from "./safety-policy-read-only.ts";
import { stripHeredocBodies } from "./safety-policy-scan.ts";
import { parseCommands } from "./safety-policy-shell.ts";
import {
  expands,
  readOnlyCall,
  systemFolder,
} from "./safety-policy-unlisted.ts";
import {
  ASSIGNMENT,
  type EffectiveCommand,
  type ShellSyntax,
  type ShellWord,
} from "./safety-policy-words.ts";
import { COMMAND_KEYWORDS } from "./shell-wrappers.ts";

/** An argument that holds shell syntax: as a line, it may run more than the
 *  one word it is. */
export const FUNCTION_LINE = /[\s;&|<>()$`'"\\]/;

/** The programs that run no text they get. Not the gzip z*grep scripts,
 *  which use eval, not ag, whose --pager may be shortened, and not zstdcat,
 *  whose -o writes a file. */
const TEXT_READERS = new Set(
  [...CONTENT_READERS, ...PLAIN_READERS].filter(
    (name) => !["zgrep", "zegrep", "zfgrep", "ag", "zstdcat"].includes(name),
  ),
);

/** The builtins that run no text they get. Left out: printf, test and [
 *  (-v evaluates a subscript), and each builtin that sets a name. */
const TEXT_BUILTINS = ["cd", "echo", "true", "false", ":"];

/** The git commands that run no text they get as a word of its own. */
const GIT_TEXT_READERS = [
  "grep",
  "log",
  "show",
  "diff",
  "status",
  "ls-files",
  "ls-tree",
  "rev-parse",
  "rev-list",
  "blame",
  "cat-file",
];

// The reserved words before a command, and those that close a block.
const RESERVED = [...COMMAND_KEYWORDS, "fi", "done"];

// One positional parameter, or all of them from a literal place on
// (${@:2}).
const POSITIONAL = String.raw`\$(?:[0-9@*]|\{(?:[0-9]+|[@*](?::[0-9]+)?)\})`;
// A word that is one of them in double quotes.
const WHOLE_POSITIONAL = new RegExp(`^"${POSITIONAL}"$`);
const STARTS_POSITIONAL = new RegExp(`^${POSITIONAL}`);
// A reference whose value stays text in a longer word: a positional or a
// plain name other than $_. Before a [, zsh reads a subscript.
const TEXT_REFERENCE = String.raw`(?:${POSITIONAL}|\$(?!_\b)[A-Za-z_]\w*\b|\$\{(?!_\})[A-Za-z_]\w*\})(?!\[)`;
// A word that is one pair of double quotes around text and such references.
// The references it starts with (the group) may be empty or hold a dash, so
// a dash after them, or at the start, could make the word an option.
const QUOTED_TEXT = new RegExp(
  String.raw`^"((?:${TEXT_REFERENCE})*)(?![-$])(?:${TEXT_REFERENCE}|[^"\\$\x60]|\\[^\n])*"$`,
);
// A plain name at the start of a reference, with no operator or subscript.
const PLAIN_NAME = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/;

// The name of a loop that changes nothing a command reads: PATH and IFS can
// make a listed command run text, and zsh ties path to PATH.
const LOOP_NAME = /^(?!path$)[a-z][a-z0-9_]*$/;

/** The match of a word that holds a positional parameter in quoted text
 *  (QUOTED_TEXT). */
function quotedText(word: ShellWord): RegExpExecArray | null {
  return holdsPositional(word) && !word.outputAt?.length
    ? QUOTED_TEXT.exec(word.raw ?? "")
    : null;
}

function holdsPositional(word: ShellWord): boolean {
  return Boolean(
    word.refs?.some(({ at }) => STARTS_POSITIONAL.test(word.text.slice(at))),
  );
}

/** Whether quoted text may start with the text of an argument and go on
 *  with other text: an argument "-O" then makes it an option with a value.
 *  "x $@ y" ends one of the arguments. */
function joinsText(word: ShellWord): boolean {
  if (WHOLE_POSITIONAL.test(word.raw ?? "")) return false;
  const match = quotedText(word);
  return (
    match !== null &&
    (/\$\{?[0-9@*]/.test(match[1]) || /\$\{?[@*]/.test(match[0]))
  );
}

/** Whether each value the word reads stays a value: it is one whole quoted
 *  positional parameter, its references are plain names, or it is quoted
 *  text that is no option (QUOTED_TEXT). An operator, a subscript and ! can
 *  evaluate text, and $_ holds the argument of another command. */
function plainReferences(word: ShellWord): boolean {
  if (!word.refs?.length || WHOLE_POSITIONAL.test(word.raw ?? "")) return true;
  if (quotedText(word)) return true;
  return word.refs.every(({ at, end }) => {
    const match = PLAIN_NAME.exec(word.text.slice(at, end));
    return match !== null && (match[1] ?? match[2]) !== "_";
  });
}

/** Whether the word may be git's --output, which writes a file a later
 *  command may run text from: the name in any place (an unquoted loop value
 *  splits), or a name an expansion or a brace may complete. */
function mayNameOutput(word: ShellWord): boolean {
  return (
    /--ou|--[\w-]*[$`{]/.test(word.text) ||
    Boolean(word.dynamic && /^(?:-[\w-]*)?\{./.test(word.text))
  );
}

/** Whether a git call runs no text it gets: a listed subcommand by its
 *  literal name, after -C with a literal folder and --no-pager only. */
function gitReadsText(args: ShellWord[]): boolean {
  let k = 0;
  while (args[k]?.text === "--no-pager" || args[k]?.text === "-C") {
    if (args[k].text === "-C" && (!args[++k] || expands(args[k]))) return false;
    k++;
  }
  const sub = args[k];
  return (
    sub !== undefined &&
    !expands(sub) &&
    GIT_TEXT_READERS.includes(sub.text) &&
    !args.some((word) => word.outputAt?.length)
  );
}

/** Whether a node's own command runs no text it gets. defined: the
 *  functions of the line, whose bodies are nodes of the line too. */
function runsNoText(words: ShellWord[], defined: Set<string>): boolean {
  let k = 0;
  while (words[k] && words[k].raw === words[k].text) {
    if (words[k].text === "function") k += 2;
    else if (RESERVED.includes(words[k].text)) k++;
    else break;
  }
  const [word, ...args] = words.slice(k);
  if (!word) return true;
  if (expands(word)) return false;
  const written = word.text;
  if (defined.has(written)) return true;
  if (TEXT_BUILTINS.includes(written)) return true;
  // The name of a loop holds no text of an argument: no list word reads a
  // parameter or a command's output. Without a list, it reads "$@". A list
  // word with an option could be the start of one that writes (--output).
  if (written === "for" && word.raw === "for")
    return (
      LOOP_NAME.test(args[0]?.raw ?? "") &&
      args[1]?.raw === "in" &&
      !args.some(
        (one) =>
          one.outputAt?.length ||
          holdsPositional(one) ||
          /(?:^|\s)-(?![>\s])/.test(one.text),
      )
    );
  if (written === "return" || written === "exit")
    return (
      args.length === 0 || (args.length === 1 && /^[0-9]+$/.test(args[0].text))
    );
  const slash = written.lastIndexOf("/");
  const name = written.slice(slash + 1);
  const folder = slash === -1 ? undefined : written.slice(0, slash) || "/";
  if (name === "git")
    return (folder === undefined || systemFolder(folder)) && gitReadsText(args);
  return TEXT_READERS.has(name) && readOnlyCall({ name, args, folder });
}

// The words that may stand before a definition.
const BEFORE_DEFINITION = [...RESERVED, "time", "-p"];

/** The names of the functions a list of nodes defines (NAME() and function
 *  NAME), in any place: each body is nodes of the list, so runsNoText reads
 *  it. An array (A=()) has the shape of a definition. "any": a name with an
 *  expansion. Each name is sure, since runsNoText takes a call of it as no
 *  program. every: also the names only zsh (`a b() …`, `function a b { …`)
 *  or a coproc's shell defines, for a reader that must miss none. */
export function definedNames(
  syntax: ShellSyntax[],
  every = false,
): Set<string> | "any" {
  const names = new Set<string>();
  let any = false;
  const operator = (k: number) => {
    const node = syntax[k];
    return node && "operator" in node ? node.operator : undefined;
  };
  syntax.forEach((node, k) => {
    if (!("words" in node)) return;
    const words = node.words.filter((word) => !word.redirect);
    let at = 0;
    while (
      BEFORE_DEFINITION.includes(words[at]?.raw ?? "") ||
      (every && words[at]?.raw === "coproc")
    )
      at++;
    const keyword = words[at]?.raw === "function";
    if (!keyword && !(operator(k + 1) === "(" && operator(k + 2) === ")"))
      return;
    if (keyword) at++;
    const brace = keyword ? words.findIndex((word) => word.raw === "{") : -1;
    // The words that may be names: up to the { of a body, or the ( ). A
    // body of another kind (function a if …) starts after the first.
    const end = brace !== -1 ? brace : keyword ? at + 1 : words.length;
    const found = words.slice(at, end);
    if (!every && !keyword && found.length > 1) return;
    // An array, not a definition.
    if (!keyword && found.some((word) => ASSIGNMENT.test(word.text))) return;
    for (const word of every ? found : found.slice(0, 1))
      if (expands(word)) any = true;
      else names.add(word.text);
  });
  return any ? "any" : names;
}

const NO_CALL = () => false;

/**
 * A judge of the calls of a line's own functions: true when no text of the
 * call's arguments can run as a command. It is false for each call when the
 * line holds anything that may run text, or that the check does not know.
 * Only for the whole command: in a payload line, a function may be one of
 * the line outside it.
 */
export function callTextNeverRuns(
  line: string,
): (call: EffectiveCommand) => boolean {
  // A heredoc body may hold a substitution, and its text is no word.
  if (stripHeredocBodies(line) !== line) return NO_CALL;
  const syntax: ShellSyntax[] = [];
  parseCommands(line, true, true, syntax);
  const defined = definedNames(syntax);
  if (defined === "any") return NO_CALL;
  let joins = false;
  let textJoined = false;
  // A call that passes on a value also gives a word that may start with a
  // dash: joined to that value, it is an option (textJoined). A call of
  // literal words is judged by itself (option, below).
  let givesDash = false;
  const inert = (nodes: ShellSyntax[]): boolean =>
    nodes.every((node) => {
      if (!("words" in node)) return true;
      if (node.arithmetic?.length) return false;
      for (const word of node.words) {
        if (!plainReferences(word) || mayNameOutput(word)) return false;
        // A file the line writes may be one a later command runs text from
        // (.git/config).
        if (word.redirect === "output" && word.raw !== "/dev/null")
          return false;
        if (/^"\$(?:\*|\{\*(?::[0-9]+)?\})"$/.test(word.raw ?? ""))
          joins = true;
        if (joinsText(word)) joins = textJoined = true;
      }
      const words = node.words.filter((word) => !word.redirect);
      if (
        words.some((word) => defined.has(word.text)) &&
        words.some(expands) &&
        words.some(
          (word) =>
            word.text.startsWith("-") ||
            (word.dynamic && /[*?[{]/.test(word.text)),
        )
      )
        givesDash = true;
      return runsNoText(words, defined) && node.substitutions.every(inert);
    });
  if (!inert(syntax) || (textJoined && givesDash)) return NO_CALL;
  // Joined to other text, as "$*" does too, any argument with a dash is an
  // option with a value.
  const option = joins ? /^-/ : new RegExp(`^-.*${FUNCTION_LINE.source}`, "s");
  return (call) =>
    call.written !== undefined &&
    defined.has(call.written) &&
    call.args.every(
      (word) => word.redirect || (!expands(word) && !option.test(word.text)),
    );
}
