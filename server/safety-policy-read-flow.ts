/**
 * The read rules in the walk of the write check (task ea403755): what each
 * command of a line reads, in each folder it may run in and with the values
 * the line gives its words. Accident protection, as for every read rule: a
 * value or a folder the check does not know adds no refusal.
 */

import { homedir } from "os";
import {
  isAtOrBelow,
  policyCwd,
  type PolicyDecision,
  resolvePath,
} from "./safety-policy-core.ts";
import {
  commandReadFiles,
  denyBashSecretRead,
  type SensitiveFiles,
} from "./safety-policy-rules.ts";
import {
  bashStoreSearches,
  commandSearch,
  denyStoreSearch,
  storeSearchRoot,
} from "./safety-policy-store-search.ts";
import type { EffectiveCommand, ShellWord } from "./safety-policy-words.ts";
import { expandWord } from "./safety-policy-expansion.ts";
import { commandCandidates } from "./safety-policy-wrappers.ts";
import {
  type DirectorySet,
  type LineCheck,
  readFolderOf,
} from "./safety-policy-write-line.ts";

/** What the walk asks of each command and input redirect. A folder is null
 *  when the check does not know it: then the agent's own stands for it, as
 *  the raw line is read. */
export type ReadCheck = {
  /** hasInput: the command's stdin is a file or a pipe. */
  command: (
    command: EffectiveCommand,
    folders: (string | null)[],
    hasInput: boolean,
  ) => PolicyDecision | null;
  input: (path: string, folders: (string | null)[]) => PolicyDecision | null;
  /** The refusal of a search that reaches the store from the agent's folder
   *  and that the walk did not judge. A backstop: no line is known to need
   *  it, since the walk goes as deep as collectCommands. */
  unjudged: () => PolicyDecision | null;
};

/** The most relative paths and searches the check judges for one line, each
 *  counted once per folder of a command with more than one. Past it the
 *  folder is unknown. */
const JUDGEMENT_CAP = 4096;

/** A command by its text as written, the same in every parse of the line. */
const commandKey = (command: EffectiveCommand): string =>
  JSON.stringify([
    command.name,
    ...command.args
      .filter((word) => !word.redirect)
      .map((word) => word.beforeFolder ?? word.text),
  ]);

const isRelative = (path: string): boolean => !/^[/~]/.test(path);

export function readCheck(
  line: string,
  cwd: unknown,
  isSensitive: SensitiveFiles,
  home: string,
): ReadCheck {
  const own = policyCwd(cwd);
  const judged = new Set<string>();
  // The read rules take ~ from the hook's own home, which can differ from
  // the shell's (AgentShell). ~/.isomux is office state in both.
  const inHome = (text: string): string => {
    if (home === homedir() || !/^~(?:\/|$)/.test(text)) return text;
    const path = resolvePath(text, null)!;
    return isAtOrBelow(path, resolvePath("~/.isomux", null)!)
      ? text
      : home + text.slice(1);
  };
  const inHomeWord = (word: ShellWord): ShellWord => {
    const text = inHome(word.text);
    return text === word.text ? word : { ...word, text };
  };
  let left = JUDGEMENT_CAP;
  // count: how many judgements one folder takes.
  const from = (folders: (string | null)[], count: () => number) => {
    const all = new Set(folders.map((folder) => folder ?? own));
    if (all.size === 1) return all;
    left -= all.size * count();
    return left < 0 ? new Set([own]) : all;
  };
  return {
    command(written, folders, hasInput) {
      const command = { ...written, args: written.args.map(inHomeWord) };
      const count = () =>
        commandReadFiles(command, own).paths.filter(isRelative).length +
        (commandSearch(command, own, hasInput) ? 1 : 0);
      for (const folder of from(folders, count)) {
        const search = commandSearch(command, folder, hasInput);
        if (search) {
          judged.add(commandKey(written));
          const root = storeSearchRoot(search);
          if (root !== null) return denyStoreSearch(root, "Bash");
        }
        const read = commandReadFiles(command, folder);
        for (const path of read.paths)
          if (isSensitive(path, read.cwd))
            return denyBashSecretRead(path, line);
        // No folder changes what such a command reads.
        if (!search && !read.paths.some(isRelative)) return null;
      }
      return null;
    },
    input(path, folders) {
      const target = inHome(path);
      for (const folder of from(folders, () => 1))
        if (isSensitive(target, folder))
          return denyBashSecretRead(target, line);
      return null;
    },
    unjudged() {
      for (const { command, root } of bashStoreSearches(line, cwd))
        if (!judged.has(commandKey(command)))
          return denyStoreSearch(root, "Bash");
      return null;
    },
  };
}

/** How many word lists of one command the read rules check
 *  (checkExpandedReads). */
const READ_LIST_CAP = 256;

const DEVICE = /^\/dev\/+(?!shm\/|fd\/|stdin$|tcp\/|udp\/)/;

/** The read checks of the commands of one line. A refusal goes in
 *  ctx.decision. */
export function lineReads(
  ctx: LineCheck,
  runDirectories: (
    command: EffectiveCommand,
    directories: DirectorySet,
  ) => DirectorySet,
) {
  const { shell, variables } = ctx;

  // What a command reads, before what it writes (task ea403755).
  const checkReads = (command: EffectiveCommand, directories: DirectorySet) => {
    ctx.decision ??= shell.reads.command(
      command,
      [...runDirectories(command, directories)].map(readFolderOf),
      ctx.hasInput,
    );
  };
  // A device is no input: rg < /dev/null searches the folder.
  const opensDevice = (word: ShellWord) =>
    expandWord(word, variables).results.some((pieces) =>
      DEVICE.test(pieces.map((piece) => piece.text).join("")),
    );
  const checkInputs = (words: ShellWord[], directories: DirectorySet) => {
    const folders = [...directories].map(readFolderOf);
    for (const word of words)
      for (const pieces of word.refs?.length
        ? expandWord(word, variables).results
        : [[word]])
        ctx.decision ??= shell.reads.input(
          pieces.map((piece) => piece.text).join(""),
          folders,
        );
  };
  // The words of a command with the values the line gives them: each at its
  // first value, then each other value in turn. Not every combination, so
  // that a long line stays cheap.
  const checkExpandedReads = (
    alternatives: ShellWord[][][],
    directories: DirectorySet,
  ) => {
    const first = alternatives.map((lists) => lists[0] ?? []);
    const check = (list: ShellWord[]) => {
      for (const command of commandCandidates(list))
        if (!ctx.decision) checkReads(command, directories);
    };
    check(first.flat());
    let left = READ_LIST_CAP;
    alternatives.forEach((lists, i) => {
      for (const other of lists.slice(1)) {
        if (ctx.decision || left-- <= 0) return;
        check(first.flatMap((words, k) => (k === i ? other : words)));
      }
    });
  };

  return { checkReads, opensDevice, checkInputs, checkExpandedReads };
}
