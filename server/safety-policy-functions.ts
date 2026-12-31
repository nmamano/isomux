/**
 * The functions a whole command may define (task d3ee7d1c).
 *
 * lineFunctions reads a definition in any text of a line, also in data: a
 * quoted word or a heredoc body. Data defines a function only where
 * something runs it as shell text. This module looks for a sign that the
 * line may do so. With none, only the line's own code counts.
 */

import { definedNames } from "./safety-policy-call-text.ts";
import {
  commandLines,
  shellDataStart,
  shellInvocations,
} from "./safety-policy-payloads.ts";
import { referenceAt, stripHeredocBodies } from "./safety-policy-scan.ts";
import { lineFunctions, parseCommands } from "./safety-policy-shell.ts";
import {
  memo,
  setEvaluationMemo,
  type EvaluationMemo,
  type ShellSyntax,
  type ShellWord,
} from "./safety-policy-words.ts";
import { commandCandidates } from "./safety-policy-wrappers.ts";
import { programName, SHELL_COMMANDS } from "./shell-wrappers.ts";

type WordsNode = Extract<ShellSyntax, { words: ShellWord[] }>;

/** The builtins that run text or a file in this shell, and the shells. A
 *  line that names one in any word may run its data. Any other program is a
 *  child, which cannot define a function of this shell. */
const TEXT_RUNNERS = new Set([
  "eval",
  "source",
  "trap",
  "alias",
  "mapfile",
  "readarray",
  "complete",
  "compgen",
  "bind",
  "fc",
  "enable",
  "jobs",
  ...SHELL_COMMANDS,
]);

// The words of zsh that stand before a command, which no wrapper model
// holds.
const ZSH_MODIFIERS = ["noglob", "nocorrect", "-"];

// bash 5.3 runs ${ cmd; } and ${| cmd; } in this shell.
const SHELL_SUBSTITUTION = /\$\{[\s|]/;

/** Each command of the parsed lines, those of substitutions too. */
function wordsNodes(nodes: ShellSyntax[]): WordsNode[] {
  return nodes.flatMap((node) =>
    "words" in node ? [node, ...node.substitutions.flatMap(wordsNodes)] : [],
  );
}

/** The functions the code of a line defines, those of substitutions too. */
function codeFunctions(syntax: ShellSyntax[]): Set<string> | "any" {
  const names = new Set<string>();
  const levels = [
    syntax,
    ...wordsNodes(syntax).flatMap((node) => node.substitutions),
  ];
  for (const level of levels) {
    const found = definedNames(level, true);
    if (found === "any") return "any";
    found.forEach((name) => names.add(name));
  }
  return names;
}

/** Whether the words after a shell's name give it a script file (task
 *  3a4e2b4c). That shell is a child, so nothing it runs defines a function
 *  of this shell. */
function runsScriptFile(name: string, args: ShellWord[]): boolean {
  const start = shellDataStart(name, args);
  if (start === null) return false;
  const [call] = shellInvocations(args);
  return (
    !call.command &&
    !call.stdin &&
    call.first !== -1 &&
    call.first === start - 1
  );
}

/** Whether a word names a command that runs text. A `.` is mostly a folder
 *  (git add .), so it counts only as a command's name. */
function namesRunner(node: WordsNode): boolean {
  return node.words.some((word, k) => {
    if (word.redirect) return false;
    if (word.text === ".")
      return ZSH_MODIFIERS.includes(node.words[k - 1]?.text);
    const name = programName(word.text.slice(word.text.lastIndexOf("/") + 1));
    return (
      TEXT_RUNNERS.has(name) && !runsScriptFile(name, node.words.slice(k + 1))
    );
  });
}

/** Whether a command of the line is source by its name `.`, or has a name
 *  that bash expands, by a value, a glob or braces: it can be eval. Not one
 *  a wrapper or a shell runs as a child. A coproc is a child too, but its
 *  body can define a function and call it there. */
function mayBeRunner(node: WordsNode): boolean {
  const words = node.words.filter((word) => word.redirect !== "output");
  return commandCandidates(words).some((candidate) => {
    if (candidate.name === ".") return true;
    if (candidate.child && !candidate.coproc) return false;
    const word = words[words.length - candidate.args.length - 1];
    return Boolean(word?.dynamic) && !["[", "[["].includes(word.text);
  });
}

/** Whether the code of a command holds a ${ cmd; }. A quoted heredoc body
 *  is a word with no reference; an unquoted one gives a line of its own
 *  (stripHeredocBodies). */
function runsInReference(node: WordsNode): boolean {
  return (
    (node.arithmetic ?? []).some((body) => SHELL_SUBSTITUTION.test(body)) ||
    node.words.some((word) =>
      word.refs?.some((ref) =>
        SHELL_SUBSTITUTION.test(referenceAt(word.text, ref.at) ?? ""),
      ),
    )
  );
}

/** Whether a command of the line may run text in a shell, by the names of
 *  its words. The words of the line only: not a program that runs a line of
 *  its own (su -c). */
export function runsShellText(command: string): boolean {
  const syntax: ShellSyntax[] = [];
  parseCommands(stripHeredocBodies(command), true, true, syntax);
  return mayRunText(syntax);
}

function mayRunText(syntax: ShellSyntax[]): boolean {
  return wordsNodes(syntax).some(
    (node) => namesRunner(node) || mayBeRunner(node) || runsInReference(node),
  );
}

/**
 * The names a whole command may call as functions: those lineFunctions
 * reads in all its text, or only those its code defines when nothing on the
 * line may run text. "any": a definition whose name the hook cannot read.
 * fresh: an empty memo. The signs are read in it, since what the checks keep
 * depends on this answer. Its budgets are its own.
 */
export function commandFunctions(
  command: string,
  fresh: () => EvaluationMemo,
): Set<string> | "any" {
  const written = lineFunctions(command);
  if (written !== "any" && !written.size) return written;
  const outer = memo;
  setEvaluationMemo(fresh());
  try {
    const syntax: ShellSyntax[] = [];
    parseCommands(stripHeredocBodies(command), true, true, syntax);
    // Set first: a call of the line's own function may run its argument.
    const code = codeFunctions(syntax);
    memo!.functions = code;
    const runsText = mayRunText(syntax) || commandLines(command).length > 1;
    return runsText ? written : code;
  } finally {
    setEvaluationMemo(outer);
  }
}
