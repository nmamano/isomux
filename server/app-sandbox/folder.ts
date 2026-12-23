// The app's folder: which one may go into a sandbox, and what in it stays out.

import { readdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";

export interface FolderLimits {
  // Entries the walk reads before it refuses.
  maxEntries: number;
  // Covered names (COVERED_NAMES) before it refuses.
  maxCovers: number;
}

export const FOLDER_LIMITS: FolderLimits = {
  maxEntries: 500_000,
  maxCovers: 200,
};

// The agent's, not the app's: each is covered with an empty mount.
export const COVERED_NAMES = [
  ".git",
  ".claude",
  ".codex",
  ".opencode",
  ".mcp.json",
] as const;

export interface FolderScan {
  // Absolute real paths to cover, by what covers them.
  coverDirs: string[];
  coverFiles: string[];
}

// Is `inner` the folder `outer` or below it?
export function holds(outer: string, inner: string): boolean {
  return inner === outer || inner.startsWith(outer === "/" ? "/" : `${outer}/`);
}

const errno = (error: unknown): string | undefined =>
  (error as NodeJS.ErrnoException).code;

// Walk the folder and follow no link. `refusal`: a socket or FIFO outside a
// covered folder (a read-only mount does not stop a connect), too many
// entries, or a folder that cannot be read. An entry that disappears during
// the walk is no error.
export function scanAppFolder(
  root: string,
  limits: FolderLimits,
): { scan: FolderScan } | { refusal: string } {
  const dirs = new Set<string>();
  const files = new Set<string>();
  const endpoints: string[] = [];
  const queue = [root];
  let entries = 0;
  for (let folder = queue.pop(); folder !== undefined; folder = queue.pop()) {
    let list;
    try {
      list = readdirSync(folder, { withFileTypes: true });
    } catch (error) {
      if (folder !== root && errno(error) === "ENOENT") continue;
      return {
        refusal: `the folder ${folder} cannot be read (${errno(error) ?? "error"})`,
      };
    }
    entries += list.length;
    if (entries > limits.maxEntries)
      return {
        refusal: `the app's folder has more than ${limits.maxEntries} files and folders`,
      };
    for (const entry of list) {
      const path = join(folder, entry.name);
      if ((COVERED_NAMES as readonly string[]).includes(entry.name)) {
        if (entry.isDirectory()) dirs.add(path);
        else if (entry.isFile()) files.add(path);
        else if (entry.isSymbolicLink()) coverTarget(path);
        continue;
      }
      if (entry.isDirectory()) queue.push(path);
      else if (entry.isSocket() || entry.isFIFO()) endpoints.push(path);
    }
  }

  // The content shows under the target's own name, so that is what a cover
  // hides. A target outside the folder is not in the sandbox.
  function coverTarget(link: string): void {
    try {
      const target = realpathSync(link);
      if (target === root || !holds(root, target)) return;
      (statSync(target).isDirectory() ? dirs : files).add(target);
    } catch {
      // A link to nothing.
    }
  }

  const inCover = (path: string) =>
    [...dirs].some((dir) => dir !== path && holds(dir, path));
  const open = endpoints.find((path) => !inCover(path));
  if (open !== undefined)
    return {
      refusal: `the app's folder holds a socket or a FIFO, which the app could use to reach a program outside: ${open}`,
    };
  const scan = {
    coverDirs: [...dirs].filter((path) => !inCover(path)),
    coverFiles: [...files].filter((path) => !inCover(path)),
  };
  if (scan.coverDirs.length + scan.coverFiles.length > limits.maxCovers)
    return {
      refusal: `the app's folder has more than ${limits.maxCovers} files and folders named ${COVERED_NAMES.join(", ")}`,
    };
  return { scan };
}

// The part of the folder rule that needs nothing of the office, checked again
// at every start: the real path is the one named, strictly below home, with no
// component below home that starts with ".", and apart from the state root.
export function staticFolderRefusal(input: {
  cwd: string;
  // What cwd resolves to now, or null when it does not.
  realCwd: string | null;
  home: string;
  stateRoot: string;
}): string | null {
  const { cwd, realCwd, home, stateRoot } = input;
  if (realCwd === null) return `the app's folder ${cwd} is not there`;
  if (realCwd !== cwd)
    return `the app's folder ${cwd} now leads to another folder`;
  if (cwd === home || !holds(home, cwd))
    return `the app's folder must be below the home folder ${home}`;
  if (
    cwd
      .slice(home.length)
      .split("/")
      .some((part) => part.startsWith("."))
  )
    return "the app's folder must not be in a hidden folder";
  if (holds(cwd, stateRoot) || holds(stateRoot, cwd))
    return "the app's folder must be apart from the office's own files";
  return null;
}
