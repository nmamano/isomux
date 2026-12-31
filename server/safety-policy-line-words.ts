/**
 * A word of a program the check does not know, read as the command line it
 * may hold (task 428e99f4): `/x/remote.sh 'cat F'`, `ssh box 'cat F'`,
 * `docker exec c sh -c 'cat F'`. Each path in such a word counts as one the
 * program may write (unlistedTargets). Where that refuses the word, the write
 * check asks here which lines the word may be, and drops the refusal when
 * none of them writes (lineMayWrite in safety-policy-write-commands.ts).
 *
 * The program may read the word as another language than shell (an editor, a
 * plotter, a database client). So the refusal goes only when the shell reading
 * accounts for each protected path in the text: as a word that a known command
 * only reads, or whose writes the check knows.
 */

import { VARIABLE_VALUE_CAP } from "./safety-policy-expansion.ts";
import { optionReaderCall } from "./safety-policy-option-readers.ts";
import { modelledWriter, unlistedWriter } from "./safety-policy-programs.ts";
import { CONTENT_READERS, PLAIN_READERS } from "./safety-policy-read-only.ts";
import { singleQuoted } from "./safety-policy-runners.ts";
import { stripHeredocBodies } from "./safety-policy-scan.ts";
import { parseCommands } from "./safety-policy-shell.ts";
import {
  readOnlyCall,
  systemFolder,
  textPaths,
  textPieces,
} from "./safety-policy-unlisted.ts";
import type {
  EffectiveCommand,
  LineWord,
  ShellSyntax,
  ShellWord,
} from "./safety-policy-words.ts";
import { commandCandidates } from "./safety-policy-wrappers.ts";

/** A line a word may be run as. shell: a shell is sure to read it, so no path
 *  in it needs an account (unreadPaths). */
export type LineReading = { text: string; shell: boolean };

/**
 * Each line a program may run from a word: the word alone, and the word joined
 * with the words after it, as a script's "$*" is. A word before it starts one
 * more line where it names a program the check knows (`remote.sh rm 'cat F'`);
 * any other is more likely a host. ssh and mosh run their remote words as one
 * line. values: the texts a word may have. null: a word has a text the check
 * does not know, or this one holds no line.
 */
export function lineReadings(
  line: LineWord,
  values: (word: ShellWord) => string[] | null,
): LineReading[] | null {
  let lists: string[][] = [[]];
  for (const word of line.args) {
    const texts = values(word);
    if (!texts || lists.length * texts.length > VARIABLE_VALUE_CAP) return null;
    lists = lists.flatMap((list) => texts.map((text) => [...list, text]));
  }
  const readings: LineReading[] = [];
  for (const texts of lists) {
    if (line.remote) {
      const words = line.remote === "argv" ? texts.map(singleQuoted) : texts;
      readings.push({ text: words.join(" "), shell: true });
      continue;
    }
    const text = texts[line.at];
    if (!/\s/.test(text) || /^[-+]/.test(text)) return null;
    readings.push({ text, shell: false });
    for (let from = 0; from <= line.at; from++) {
      const joined = texts.slice(from).join(" ");
      if (joined !== text && (from === line.at || startsKnownProgram(joined)))
        readings.push({ text: joined, shell: true });
    }
  }
  return readings;
}

function startsKnownProgram(line: string): boolean {
  const syntax: ShellSyntax[] = [];
  parseCommands(line, false, false, syntax);
  const [first] = syntax;
  return (
    first !== undefined &&
    "words" in first &&
    !commandCandidates(first.words).some(unlistedWriter)
  );
}

/** The builtins that write no file their words name. Left out: each one that
 *  sets a name or that another language spells the same (set, select), and
 *  cd, pushd and popd: a program that keeps the folder for its next word may
 *  write there (`vim -c 'cd F' -c 'w x'`). */
const WORD_BUILTINS = ["echo", "printf", "test", "[", "[["];

/** Whether the check knows what a call does with each path in its words: the
 *  program only reads them, or writeTargets reads its writes through a model.
 *  perl's words hold code of another language. */
function knownCall(command: EffectiveCommand): boolean {
  const { name, folder } = command;
  // One that only may start at a data word of a shell or a function.
  if (command.wrapper || command.call || command.dataOf) return false;
  if (folder !== undefined && !systemFolder(folder)) return false;
  if (CONTENT_READERS.includes(name) || PLAIN_READERS.includes(name))
    return readOnlyCall(command);
  return (
    WORD_BUILTINS.includes(name) ||
    optionReaderCall(name, command.args) ||
    (modelledWriter(name) && name !== "perl")
  );
}

/** The words of a node whose paths the check accounts for: those of a known
 *  call, an input file, and the list of `for NAME in ...`. */
function knownWords(node: WordsNode): Set<ShellWord> {
  const known = new Set(node.words.filter((word) => word.redirect === "input"));
  for (const command of commandCandidates(
    node.words.filter((word) => !word.redirect),
  )) {
    const { name, args } = command;
    if (name === "for") {
      if (/^[A-Za-z_]\w*$/.test(args[0]?.raw ?? "") && args[1]?.raw === "in")
        for (const word of args.slice(2)) known.add(word);
    } else if (knownCall(command)) for (const word of args) known.add(word);
  }
  return known;
}

type WordsNode = Extract<ShellSyntax, { words: ShellWord[] }>;

/** The path a word starts with, or the value of its --opt=VALUE. A path
 *  further on (`a,~/x`) is part of a file name for a shell only. ~user counts
 *  as home (embeddedPaths), but the shell reading of it depends on the users
 *  of the machine. */
function startPaths(text: string): string[] {
  const [first] = textPieces(text.replace(/^['"]*--?[\w-]+=/, ""));
  return first === undefined || /^~[^/]/.test(first) ? [] : textPaths(first);
}

const END_MARK = "isomux-line-end";

/**
 * The paths in a line's text that the check does not account for: a path that
 * stands more often in the text than in the words of known commands
 * (knownWords). So a path in a comment, a heredoc body, an assignment, a
 * command's name or an unknown program's words is one. All of them when a
 * quote or a substitution never closes.
 */
export function unreadPaths(line: string): string[] {
  const paths = textPaths(line);
  const syntax: ShellSyntax[] = [];
  // The mark is a command of its own only where the line is complete.
  parseCommands(
    `${stripHeredocBodies(line)}\n: ${END_MARK}`,
    true,
    true,
    syntax,
  );
  const last = syntax.at(-1);
  if (!last || !("words" in last) || last.words[1]?.raw !== END_MARK)
    return paths;
  const counts = new Map<string, number>();
  for (const path of paths) counts.set(path, (counts.get(path) ?? 0) + 1);
  const account = (nodes: ShellSyntax[]) => {
    for (const node of nodes) {
      if (!("words" in node)) continue;
      for (const word of knownWords(node)) {
        // The raw text of a substitution holds its body, whose commands are
        // nodes of their own.
        const body = word.outputAt?.length || /[<>]\(/.test(word.raw ?? "");
        for (const path of startPaths(body ? word.text : (word.raw ?? "")))
          counts.set(path, (counts.get(path) ?? 0) - 1);
      }
      node.substitutions.forEach(account);
    }
  };
  account(syntax);
  return [...counts].filter(([, count]) => count > 0).map(([path]) => path);
}
