/**
 * Where a line uses $PWD: the commands that give a name a value from it, and
 * the moves that can change it.
 */

import { collectCommands } from "./safety-policy-payloads.ts";
import {
  ASSIGNMENT,
  type EffectiveCommand,
  lineFunction,
  type ShellSyntax,
  type ShellWord,
  type Variable,
} from "./safety-policy-words.ts";
import { namesProtectedFolder } from "./safety-policy-state-glob.ts";

/** PWD where the check does not know the folder. */
export const UNKNOWN_PWD: Variable = {
  values: [],
  state: false,
  unresolvable: false,
  unknown: true,
};

export type PwdFolders = ReadonlySet<string | null> | undefined;

/**
 * True when a cd or pushd of the line, also in a loop, a function, a
 * subshell or a line it runs, names a protected folder: as written, or in a
 * value the line gives. A positional parameter may be any argument of a
 * call of a function of the line, or of set.
 */
export function movesToProtected(line: string): boolean {
  if (!namesProtectedFolder(line)) return false;
  const commands = collectCommands(line);
  const names = ({ args }: EffectiveCommand) =>
    args.some((word) => namesProtectedFolder(word.raw ?? word.text));
  const moves = commands.filter(({ name }) => ["cd", "pushd"].includes(name));
  return (
    moves.some(names) ||
    (moves.some(({ args }) =>
      args.some((word) => /\$\{?[0-9@*]/.test(word.text)),
    ) &&
      commands.some(
        (command) =>
          (command.name === "set" ||
            (command.written !== undefined && lineFunction(command.written))) &&
          names(command),
      ))
  );
}

/** The elements of each NAME=( ... ) of the line: the command after its (. */
export function arrayElements(syntax: ShellSyntax[]): Set<ShellSyntax> {
  const found = new Set<ShellSyntax>();
  const visit = (nodes: ShellSyntax[]) =>
    nodes.forEach((node, k) => {
      if (!("words" in node)) return;
      node.substitutions.forEach(visit);
      const next = nodes[k + 1];
      if (!next || !("operator" in next) || next.operator !== "(") return;
      const name = node.words.at(-1)?.text;
      if (name && ASSIGNMENT.exec(name)?.[0] === name && nodes[k + 2])
        found.add(nodes[k + 2]);
    });
  visit(syntax);
  return found;
}

/** Each command of the line, in one order for each parse of it. */
export function commandNodes(syntax: ShellSyntax[]): ShellSyntax[] {
  return syntax.flatMap((node) =>
    "words" in node ? [node, ...node.substitutions.flatMap(commandNodes)] : [],
  );
}

/** True for a word that may give a name a value: NAME=w (also of export and
 *  its kin), ${NAME:=w}, for and select. */
export function givesValue(word: ShellWord): boolean {
  return (
    ASSIGNMENT.test(word.text) ||
    /\$\{[^}]*=/.test(word.text) ||
    ["for", "select"].includes(word.text)
  );
}
