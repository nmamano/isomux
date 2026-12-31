/**
 * What the write checks of one line share: the shell it runs in, the folders
 * that shell may be in, and the refusal.
 */

import type { AgentShell, PolicyDecision } from "./safety-policy-core.ts";
import { collectCommands } from "./safety-policy-payloads.ts";
import type {
  FindBudget,
  ShellSyntax,
  Payload,
  ShellWord,
  Variables,
} from "./safety-policy-words.ts";
import type { ReadCheck } from "./safety-policy-read-flow.ts";

// null means the envelope omitted cwd; UNKNOWN_DIRECTORY means a shell operation
// made it unresolvable; a NamedMove means only a command named by an
// expansion (movedBy, as written) may have moved it. Keep the causes separate
// for the denial message.
export const UNKNOWN_DIRECTORY = Symbol("unknown shell directory");
export type NamedMove = { movedBy: string };
// A folder a cd or a wrapper names through a value ($HOME, a name of the
// line): unknown to the write rules, which refuse a relative write there,
// and known to the read rules (task ea403755).
export type ReadFolder = { reads: string };
// The folder a shell starts in, for a data word of its script, where only
// that script may move first and the check cannot read it (DataMove, task
// 03af12ae).
export type UnreadMove = { unreadFrom: string };
export type ShellDirectory =
  | string
  | null
  | typeof UNKNOWN_DIRECTORY
  | NamedMove
  | ReadFolder
  | UnreadMove;
export type DirectorySet = Set<ShellDirectory>;
export type DirectoryFlow = { success: DirectorySet; failure: DirectorySet };

/** The most folders one command may be in: each relative cd before a ;
 *  doubles them. Past it the folder is unknown. */
const DIRECTORY_CAP = 256;

export const unchanged = (directories: DirectorySet): DirectoryFlow => ({
  success: directories,
  failure: directories,
});

export function directorySet(directories: ShellDirectory[]): DirectorySet {
  const set = new Set(directories);
  return set.size > DIRECTORY_CAP ? new Set([UNKNOWN_DIRECTORY]) : set;
}

export function unionDirectories(...sets: DirectorySet[]): DirectorySet {
  return directorySet(sets.flatMap((set) => [...set]));
}

export const unreadFromOf = (directory: ShellDirectory): string | null =>
  directory !== null &&
  typeof directory === "object" &&
  "unreadFrom" in directory
    ? directory.unreadFrom
    : null;

export const readFolderOf = (directory: ShellDirectory): string | null =>
  typeof directory === "string"
    ? directory
    : directory !== null &&
        typeof directory === "object" &&
        "reads" in directory
      ? directory.reads
      : null;

// What on a line can remove or rename a directory before a copy writes it
// (newTreeBy): rm, rmdir, unlink, rename, find -delete or a command whose
// name the hook does not know (other), and how many mv commands run.
export type LineRemovals = { other: boolean; moves: number };

export function lineRemovals(command: string): LineRemovals {
  let other = false;
  let moves = 0;
  for (const cmd of collectCommands(command)) {
    if (cmd.name === "mv") moves++;
    else if (
      ["rm", "rmdir", "unlink", "rename"].includes(cmd.name) ||
      (cmd.name === "find" &&
        cmd.args.some((word) => word.text === "-delete")) ||
      /[$`]/.test(cmd.name)
    )
      other = true;
  }
  return { other, moves };
}

/** The nesting level from which a line's payloads are not read. */
export const PAYLOAD_DEPTH = 4;

export type WriteShell = AgentShell & {
  removals: LineRemovals;
  reads: ReadCheck;
  /** One ReadFolder per path, so that sets dedupe. */
  readFolders: Map<string, ReadFolder>;
  /** How many more times a command with $PWD is checked for one folder. */
  folderChecks: { left: number };
  /** The whole line, and whether it names a protected folder, once asked. */
  line: string;
  namesProtected?: boolean;
  /** Whether a cd of the whole line names one, once asked
   *  (movesToProtected). */
  movesToProtected?: boolean;
  /** Set for a line that takes a refusal away (lineMayWrite): whether a
   *  payload past PAYLOAD_DEPTH was not read. */
  unread?: { past: boolean };
};

/** One line that the write check walks, and what the checks of it share. The
 *  fields from `decision` on change while they run: read and set them on this
 *  object only. A copy goes stale. */
export type LineCheck = {
  command: string;
  initialCwd: unknown;
  shell: WriteShell;
  depth: number;
  /** One object for the line: `positional` changes with each command. */
  variables: Variables;
  /** The payload the line is, when a command of the line above may run it. */
  payload: Payload | undefined;
  /** Whether a relative cd of the line may lead anywhere (cdMaySearch). */
  cdSearch: boolean;
  runBudget: FindBudget;
  /** The first refusal of the line. */
  decision: PolicyDecision | null;
  /** The last systemd refusal, and the same one with another target line. */
  systemdDenial: {
    decision: PolicyDecision;
    shown: (word: string) => PolicyDecision;
  } | null;
  /** How many find or xargs runs the command under check is in. */
  runDepth: number;
  /** Whether the stdin of the command under check is a file or a pipe. */
  hasInput: boolean;
};

/** The check of one simple command of the line, in each folder it may run
 *  in. split: it is one of the checks of a command with $PWD. */
export type SimpleCheck = (
  written: Extract<ShellSyntax, { words: ShellWord[] }>,
  directories: DirectorySet,
  split?: boolean,
) => DirectoryFlow;
