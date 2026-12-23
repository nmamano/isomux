/**
 * Searches that read the office's secret store: grep -r, rg, ag, diff -r,
 * git diff --no-index and git grep, and the exclusions that keep one out of
 * it.
 */

import { dirname, join, posix, relative } from "path";
import {
  allow,
  deny,
  isAtOrBelow,
  ISOMUX_DIR,
  type PolicyDecision,
  resolvePath,
  SECRET_STORE_DIR,
  searchReachesSecretStore,
} from "./safety-policy-core.ts";
import {
  gitSearchRoot,
  namedRead,
  optionIs,
  optionTexts,
  pathMatch,
  pathspecExcludes,
  programArgs,
  starMatch,
} from "./safety-policy-diff-grep.ts";
import {
  layoutWith,
  type OptionLayout,
  type OptionTable,
} from "./safety-policy-options.ts";
import { collectCommands } from "./safety-policy-payloads.ts";
import { READER_GRAMMAR } from "./safety-policy-readers.ts";
import { expandBraces } from "./safety-policy-scan.ts";
import type {
  EffectiveCommand,
  Pathspec,
  ShellWord,
} from "./safety-policy-words.ts";

// A recursive search rooted at the secret store or above it (the state root,
// the home directory, /) reads the store. Accident protection, as for the
// direct reads (bashSensitiveReadTarget): the search is refused unless it
// excludes secrets/.

// An exclusion covers the store when it leaves out both files. No file of
// the store has these names, so only an exclusion of the folder does.
const STORE_FILES = ["abc", "defg/hijkl"].map((file) =>
  join(SECRET_STORE_DIR, file),
);

const GREP_FAMILY = new Set(["grep", "egrep", "fgrep"]);
// Recursive with no flag.
const RECURSIVE_SEARCHERS = new Set(["rgrep", "rg", "ag"]);
const STDIN_SEARCHERS = new Set(["rg", "ag"]);

// Options that take a value, on top of READER_GRAMMAR's: the direct read
// check reads such a value as a path, but a search with only these has no
// root on the line. rg 14 --help, ag 2.2.
const MORE_VALUES: Record<string, string[]> = {
  rg: [
    "--color",
    "--dfa-size-limit",
    "--engine",
    "--field-context-separator",
    "--generate",
    "--hostname-bin",
    "--hyperlink-format",
    "--pre-glob",
    "--regex-size-limit",
    "--type-clear",
  ],
  ag: [
    "--color-line-number",
    "--color-match",
    "--color-path",
    "--depth",
    "--ignore-dir",
    "--pager",
    "-W",
    "--width",
    "-p",
  ],
};
const SEARCH_TABLES: Record<string, OptionTable> = Object.fromEntries(
  [...GREP_FAMILY, ...RECURSIVE_SEARCHERS].map((name) => {
    const { value, long } = READER_GRAMMAR[name];
    return [
      name,
      { value: new Set([...value, ...(MORE_VALUES[name] ?? [])]), long },
    ];
  }),
);

const isRecursiveGrep = (layout: OptionLayout): boolean =>
  optionIs(layout, "-r", "-R", "--recursive", "--dereference-recursive") ||
  optionTexts(layout, ["-d", "--directories"]).some((value) =>
    /^rec(?:u(?:r(?:se?)?)?)?$/.test(value),
  );

/** Each path a walk from root to a file enters, the file last. */
function walkTo(file: string, root: string): string[] {
  const entries: string[] = [];
  for (let at = file; at !== root && at !== dirname(at); at = dirname(at))
    entries.unshift(at);
  return entries;
}

/** Whether a pattern of a folder's own name leaves the store out of a walk
 *  from root. */
function namesExclude(names: string[], root: string): boolean {
  const folders = walkTo(SECRET_STORE_DIR, root).map((entry) =>
    relative(dirname(entry), entry),
  );
  return names.some((name) =>
    folders.some((folder) => starMatch(name, folder)),
  );
}

/** Whether a glob may match a file below a folder, whatever its name. */
function mayMatchBelow(pattern: string, folder: string): boolean {
  const parts = pattern.split("/");
  return (
    !folder ||
    parts.some((_, i) => pathMatch(parts.slice(0, i + 1).join("/"), folder))
  );
}

/** Whether rg globs leave the store out of a walk from root. A glob with a
 *  slash inside counts from the folder rg runs in, any other matches at each
 *  level, and the last one that matches a path decides. So an include after
 *  the exclusion may bring back a file of the store, unless the exclusion
 *  leaves out the folder itself. A glob the check cannot read leaves out
 *  nothing, and may bring back any file. */
export function globsExcludeStore(
  globs: string[],
  root: string,
  cwd: unknown,
): boolean {
  const start = resolvePath(root, cwd);
  if (start === null || !globs.some((glob) => glob.startsWith("!")))
    return false;
  const base = resolvePath(".", cwd);
  // rg matches the path as the root is written: ../x, x/./y and x//y count
  // from no folder.
  const written = root.replace(/^(?:\.\/+)+(?=.)/, "").replace(/(.)\/$/, "$1");
  const plain =
    posix.normalize(written) === written && !/^\.\.(?:\/|$)|.\/$/.test(written);
  const patterns = globs.flatMap((glob) => {
    const excludes = glob.startsWith("!");
    const text = excludes ? glob.slice(1) : glob;
    return (expandBraces(text) ?? [text]).map((each) => {
      const pattern = each.replace(/\/+$/, "");
      const anchored = pattern.includes("/") && !pattern.startsWith("**/");
      return {
        excludes,
        anchored,
        pattern: pattern.includes("/")
          ? pattern.replace(/^\//, "")
          : `**/${pattern}`,
        read: !/[[\\{}]/.test(pattern) && (plain || !anchored),
      };
    });
  });
  const excluded = (entry: string): boolean => {
    const inside = base !== null && isAtOrBelow(entry, base);
    const from = inside ? base : "/";
    const path = relative(from, entry);
    const below =
      entry !== SECRET_STORE_DIR && isAtOrBelow(entry, SECRET_STORE_DIR);
    const last = patterns.findLast(({ excludes, anchored, pattern, read }) => {
      if (!read) return !excludes;
      if (anchored && !inside) return false;
      // --iglob and --glob-case-insensitive match in any case.
      if (excludes) return pathMatch(pattern, path);
      const include = pattern.toLowerCase();
      return below
        ? mayMatchBelow(include, relative(from, SECRET_STORE_DIR).toLowerCase())
        : pathMatch(include, path.toLowerCase());
    });
    return last?.excludes ?? false;
  };
  return STORE_FILES.every((file) => walkTo(file, start).some(excluded));
}

/** Whether git exclusion pathspecs leave the store out of a search that git
 *  runs in folder. In a folder that does not hold the store, a file there
 *  has a path that starts with ../, or that counts from the top of the
 *  repo. */
function pathspecsExcludeStore(exclusions: Pathspec[], folder: string) {
  return (
    isAtOrBelow(SECRET_STORE_DIR, folder) &&
    STORE_FILES.every((file) =>
      exclusions.some((spec) => pathspecExcludes(spec, relative(folder, file))),
    )
  );
}

/** What the word of a git grep (ShellWord.search) means in one folder the
 *  shell may be in: a refusal when the search reads the store, allow when it
 *  is of the state root or above and leaves the store out, or null when the
 *  write check judges the word. text: the word after expansion. */
export function gitSearchDecision(
  search: NonNullable<ShellWord["search"]>,
  text: string,
  folder: unknown,
): PolicyDecision | null {
  const start = resolvePath(".", folder);
  const { root, top } = gitSearchRoot(search.path ? text : ".");
  if (start === null || !searchReachesSecretStore(root, start)) return null;
  if (!pathspecsExcludeStore(search.exclusions, start))
    return denyStoreSearch(root, "Bash");
  // From the top of the repo it may search more than this folder.
  return !top && isAtOrBelow(ISOMUX_DIR, resolvePath(root, start)!)
    ? allow()
    : null;
}

export type Search = {
  roots: string[];
  /** The folder its relative roots start in. */
  cwd: unknown;
  /** Whether its exclusions leave the store out of the walk from a root. */
  excludes: (root: string) => boolean;
};

/** The recursive search one command runs in a folder, or null. hasInput: its
 *  stdin is a file or a pipe. */
export function commandSearch(
  cmd: EffectiveCommand,
  cwd: unknown,
  hasInput = false,
): Search | null {
  const read = namedRead(cmd, cwd);
  if (read) {
    const folder = resolvePath(".", read.cwd);
    return {
      roots: read.roots,
      cwd: read.cwd,
      excludes: (root) => {
        const start = resolvePath(root, read.cwd);
        if (start !== null && namesExclude(read.excludedNames, start))
          return true;
        return (
          folder !== null &&
          pathspecsExcludeStore(read.excludedPathspecs, folder)
        );
      },
    };
  }
  const table = SEARCH_TABLES[cmd.name];
  if (!table) return null;
  const layout = layoutWith(table, programArgs(cmd.args));
  if (!RECURSIVE_SEARCHERS.has(cmd.name) && !isRecursiveGrep(layout))
    return null;
  const operands = layout.operands.map((word) => word.text);
  const { patternFlags } = READER_GRAMMAR[cmd.name];
  const roots = optionIs(layout, ...patternFlags)
    ? operands
    : operands.slice(1);
  // With no path and an input, rg and ag read the input.
  if (!roots.length && hasInput && STDIN_SEARCHERS.has(cmd.name))
    roots.push("-");
  // grep and ag drop a last slash.
  const names = optionTexts(layout, ["--exclude-dir", "--ignore-dir"]).map(
    (name) => name.replace(/\/+$/, ""),
  );
  // rg reads each --iglob after every --glob.
  const globs =
    cmd.name === "rg"
      ? [
          ...optionTexts(layout, ["-g", "--glob"]),
          ...optionTexts(layout, ["--iglob"]),
        ].map((glob) => glob.replace(/^=/, ""))
      : [];
  return {
    roots: roots.length > 0 ? roots : ["."],
    cwd,
    excludes: (root) => {
      const start = resolvePath(root, cwd);
      return (
        (start !== null && namesExclude(names, start)) ||
        globsExcludeStore(globs, root, cwd)
      );
    },
  };
}

/** Each recursive search a bash line runs, in the agent's folder. */
export function recursiveSearches(command: string, cwd: unknown): Search[] {
  return collectCommands(command, true).flatMap(
    (cmd) => commandSearch(cmd, cwd) ?? [],
  );
}

/** The first root of a search that reads the secret store, or null. */
export function storeSearchRoot(search: Search): string | null {
  return (
    search.roots.find(
      (root) =>
        searchReachesSecretStore(root, search.cwd) && !search.excludes(root),
    ) ?? null
  );
}

/** Each command of a line whose search reads the secret store from the
 *  agent's folder, and the root it does so from. */
export function bashStoreSearches(
  line: string,
  cwd: unknown,
): { command: EffectiveCommand; root: string }[] {
  return collectCommands(line, true).flatMap((command) => {
    const search = commandSearch(command, cwd);
    const root = search && storeSearchRoot(search);
    return root === null ? [] : { command, root };
  });
}

export function denyStoreSearch(target: string, tool: string): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: this search would read the office's secret store ` +
      `(${SECRET_STORE_DIR}). Agents are not allowed to read it.\n\n` +
      `${tool} target: ${target}\n\n` +
      `Exclude the store and run it again: grep --exclude-dir=secrets, ` +
      `rg -g '!secrets', diff -x secrets, git grep PATTERN -- ` +
      `':!*secrets/*', or Grep with glob "!**/secrets/**".`,
  );
}
