/**
 * The folders that a word of a line names, and where a command of it runs.
 */

import { isAbsolute } from "path";
import { policyCwd, resolvePath } from "./safety-policy-core.ts";
import { type DataMove, shellDataMoves } from "./safety-policy-payloads.ts";
import type {
  EffectiveCommand,
  ShellCall,
  ShellWord,
} from "./safety-policy-words.ts";
import { expandTilde, expandWord } from "./safety-policy-expansion.ts";
import { literalTilde } from "./safety-policy-quoting.ts";
import { dynamicDirectoryTarget } from "./safety-policy-programs.ts";
import {
  UNKNOWN_DIRECTORY,
  type NamedMove,
  type UnreadMove,
  type ShellDirectory,
  type DirectorySet,
  directorySet,
  unreadFromOf,
  readFolderOf,
  type LineCheck,
} from "./safety-policy-write-line.ts";

/**
 * True when bash may look a relative cd target up through CDPATH or a
 * cdable_vars variable. It never does for an absolute, `~`, `.` or `..` target.
 */
export function cdMaySearch(target: string): boolean {
  return !(
    isAbsolute(target) ||
    target === "~" ||
    target.startsWith("~/") ||
    /^\.\.?(?:\/|$)/.test(target)
  );
}

/** The folders of one line. Call it once for a line: a folder of it is one
 *  object, so that sets dedupe. */
export function lineFolders(ctx: LineCheck) {
  const { shell, variables } = ctx;

  // The directory after a command named by expansion (as written), one per
  // word so sets dedupe. An unknown directory already in place stays.
  const namedMoves = new Map<string, NamedMove>();
  const unreadMoves = new Map<string, UnreadMove>();
  const namedMove = (word: string, from: DirectorySet): ShellDirectory => {
    for (const one of from)
      if (
        one === UNKNOWN_DIRECTORY ||
        (typeof one === "object" && one !== null && "reads" in one)
      )
        return UNKNOWN_DIRECTORY;
    let move = namedMoves.get(word);
    if (!move) namedMoves.set(word, (move = { movedBy: word }));
    return move;
  };

  // Where a literal directory operand leads from each directory, as cd goes:
  // ~ expands from HOME as the line sets it.
  // A ~ bash leaves as a name in the word is also that name in each folder.
  const resolveDirectory = (
    text: string,
    directories: DirectorySet,
    word?: ShellWord,
  ): ShellDirectory[] => {
    const texts = [
      { text, raws: [] },
      ...(word && literalTilde(word) ? [{ text: `./${text}`, raws: [] }] : []),
    ];
    const tilde = expandTilde(texts, variables);
    if (tilde.state || tilde.unresolvable) return [UNKNOWN_DIRECTORY];
    return [...directories].flatMap((directory) =>
      tilde.results.map(
        (result) =>
          resolvePath(result.text, directory, shell.home) ??
          unreadMove(resolvePath(result.text, unreadFromOf(directory))) ??
          readFolder(resolvePath(result.text, readFolderOf(directory))),
      ),
    );
  };
  const unreadMove = (path: string | null): UnreadMove | null => {
    if (path === null) return null;
    let move = unreadMoves.get(path);
    if (!move) unreadMoves.set(path, (move = { unreadFrom: path }));
    return move;
  };
  const unreadFolders = (directories: DirectorySet): DirectorySet =>
    new Set(
      [...directories].map(
        (directory) =>
          unreadMove(policyCwd(directory) ?? unreadFromOf(directory)) ??
          UNKNOWN_DIRECTORY,
      ),
    );
  const readFolder = (path: string | null): ShellDirectory => {
    if (path === null) return UNKNOWN_DIRECTORY;
    let folder = shell.readFolders.get(path);
    if (!folder) shell.readFolders.set(path, (folder = { reads: path }));
    return folder;
  };
  // The folders a word names. One with an expansion is unknown to the write
  // rules; where each value is known, the read rules get it.
  const wordFolders = (
    word: ShellWord,
    directories: DirectorySet,
  ): DirectorySet => {
    if (!dynamicDirectoryTarget(word))
      return directorySet(resolveDirectory(word.text, directories, word));
    const { unresolvable, unknownValue, results } = expandWord(word, variables);
    const tilde = expandTilde(
      results.map((pieces) => ({
        text: pieces.map((piece) => piece.text).join(""),
        raws: [],
      })),
      variables,
    );
    if (unresolvable) return new Set([UNKNOWN_DIRECTORY]);
    // A name set under a condition keeps its known values, beside the
    // unknown one.
    const known = tilde.results.filter(
      ({ text }) => text && !/[\s$`*?[\]{}]/.test(text),
    );
    const complete =
      !unknownValue &&
      !tilde.state &&
      !tilde.unresolvable &&
      known.length === tilde.results.length;
    const folders = [...directories].flatMap((directory) =>
      known.map(({ text }) =>
        readFolder(resolvePath(text, readFolderOf(directory), shell.home)),
      ),
    );
    return directorySet(complete ? folders : [UNKNOWN_DIRECTORY, ...folders]);
  };

  // Where a command runs after its wrappers' directory changes (env -C,
  // sudo -D, su -l, systemd-run). Its redirects still open in the shell's
  // directory.
  const movingShells = new WeakMap<ShellCall, DataMove>();
  const shellMoves = (call: ShellCall): DataMove => {
    let moves = movingShells.get(call);
    if (moves === undefined) {
      moves = shellDataMoves(call.name, call.args, variables);
      movingShells.set(call, moves);
    }
    return moves;
  };
  const runDirectories = (
    candidate: EffectiveCommand,
    directories: DirectorySet,
  ): DirectorySet => {
    // A command a shell's line may start at a data word ("$@") runs
    // where that line may have moved (task 52b95e34).
    const moves = candidate.dataOf?.map(shellMoves) ?? [];
    let current: DirectorySet = moves.includes("unknown")
      ? new Set([UNKNOWN_DIRECTORY])
      : moves.includes("unread")
        ? unreadFolders(directories)
        : directories;
    for (const step of candidate.cwd ?? [])
      current =
        step === "unknown"
          ? new Set([UNKNOWN_DIRECTORY])
          : step === "home"
            ? new Set(resolveDirectory("~", current))
            : wordFolders(step, current);
    return current;
  };

  return {
    namedMove,
    resolveDirectory,
    unreadFolders,
    wordFolders,
    runDirectories,
  };
}
