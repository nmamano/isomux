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

// A word that is one positional parameter, or all of them from a literal
// place on ("${@:2}"), in double quotes.
const WHOLE_POSITIONAL = /^"\$(?:[0-9@*]|\{(?:[0-9]+|[@*](?::[0-9]+)?)\})"$/;
// A plain name at the start of a reference, with no operator or subscript.
const PLAIN_NAME = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/;

// The name of a loop that changes nothing a command reads: PATH and IFS can
// make a listed command run text, and zsh ties path to PATH.
const LOOP_NAME = /^(?!path$)[a-z][a-z0-9_]*$/;

/** Whether each value the word reads stays a value: it is one whole quoted
 *  positional parameter, or its references are plain names. An operator, a
 *  subscript and ! can evaluate text, and $_ holds the argument of another
 *  command. */
function plainReferences(word: ShellWord): boolean {
  if (!word.refs?.length || WHOLE_POSITIONAL.test(word.raw ?? "")) return true;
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
          WHOLE_POSITIONAL.test(one.raw ?? "") ||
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

/** The names of the functions the line defines (NAME() and function NAME),
 *  in any place: each body is nodes of the line, so runsNoText reads it. An
 *  array (A=()) has the shape of a definition. */
function definedNames(syntax: ShellSyntax[]): Set<string> {
  const names = new Set<string>();
  const operator = (k: number) => {
    const node = syntax[k];
    return node && "operator" in node ? node.operator : undefined;
  };
  syntax.forEach((node, k) => {
    if (!("words" in node)) return;
    let at = 0;
    while (RESERVED.includes(node.words[at]?.raw ?? "")) at++;
    const keyword = node.words[at]?.raw === "function";
    const name = node.words[keyword ? at + 1 : at];
    if (!name || expands(name) || ASSIGNMENT.test(name.text)) return;
    if (
      keyword ||
      (at === node.words.length - 1 &&
        operator(k + 1) === "(" &&
        operator(k + 2) === ")")
    )
      names.add(name.text);
  });
  return names;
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
  let joins = false;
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
      }
      return (
        runsNoText(
          node.words.filter((word) => !word.redirect),
          defined,
        ) && node.substitutions.every(inert)
      );
    });
  if (!inert(syntax)) return NO_CALL;
  // "$*" joins the arguments to one word: an option with a value.
  const option = joins ? /^-/ : new RegExp(`^-.*${FUNCTION_LINE.source}`, "s");
  return (call) =>
    call.written !== undefined &&
    defined.has(call.written) &&
    call.args.every(
      (word) => word.redirect || (!expands(word) && !option.test(word.text)),
    );
}
