/**
 * What diff, git diff --no-index and git grep read (task 0400a9a8): the
 * files and folders each names, the folders it searches, and the words of a
 * git grep that name nothing it writes.
 */

import { posix } from "path";
import { resolvePath, searchReachesSecretStore } from "./safety-policy-core.ts";
import {
  layoutWith,
  type OptionLayout,
  type OptionTable,
} from "./safety-policy-options.ts";
import { expandBraces } from "./safety-policy-scan.ts";
import { expands, gitCall, gitReadsPath } from "./safety-policy-unlisted.ts";
import type {
  EffectiveCommand,
  Pathspec,
  ShellWord,
} from "./safety-policy-words.ts";

const words = (text: string): string[] => text.trim().split(/\s+/);
const longNames = (options: string[]): string[] =>
  options.filter((o) => o.startsWith("--")).map((o) => o.slice(2));

// GNU diffutils 3.10 --help.
const DIFF_VALUES = words(`-C -U -W --width -F --show-function-line -L --label
  --tabsize -x --exclude -X --exclude-from -S --starting-file --from-file
  --to-file -I --ignore-matching-lines -D --ifdef --horizon-lines --palette
  --line-format --old-line-format --new-line-format --unchanged-line-format
  --old-group-format --new-group-format --unchanged-group-format
  --changed-group-format`);
const DIFF_TABLE: OptionTable = {
  value: new Set(DIFF_VALUES),
  long: [
    ...longNames(DIFF_VALUES),
    ...words(`normal brief report-identical-files context unified ed rcs
      side-by-side left-column suppress-common-lines show-c-function
      expand-tabs initial-tab suppress-blank-empty paginate recursive
      no-dereference new-file unidirectional-new-file ignore-file-name-case
      no-ignore-file-name-case ignore-case ignore-tab-expansion
      ignore-trailing-space ignore-space-change ignore-all-space
      ignore-blank-lines text strip-trailing-cr minimal speed-large-files
      color help version`),
  ],
};
/** The diff options whose value names a file it reads. */
const DIFF_FILES = ["-X", "--exclude-from", "--from-file", "--to-file"];

// git 2.43. git looks for --no-index by its full name.
const GIT_DIFF_TABLE: OptionTable = {
  value: new Set(
    words(`-S -G -O -I -U -l --output --src-prefix --dst-prefix --line-prefix
      --anchored --diff-filter --skip-to --rotate-to --inter-hunk-context`),
  ),
};

// git 2.43 grep -h.
const GIT_GREP_VALUES = words(`-e -f -m --max-count -A --after-context -B
  --before-context -C --context --max-depth --threads`);
const GIT_GREP_TABLE: OptionTable = {
  value: new Set(GIT_GREP_VALUES),
  optional: new Set(["-O"]),
  long: [
    ...longNames(GIT_GREP_VALUES),
    ...words(`cached no-index index untracked exclude-standard
      recurse-submodules invert-match ignore-case word-regexp text textconv
      recursive extended-regexp basic-regexp fixed-strings perl-regexp
      line-number column full-name files-with-matches name-only
      files-without-match null only-matching count color break heading
      show-function function-context and or not quiet all-match
      open-files-in-pager ext-grep no-cached no-untracked no-exclude-standard
      no-recurse-submodules no-invert-match no-ignore-case no-word-regexp
      no-text no-textconv no-recursive no-line-number no-column no-color`),
  ],
};

/** What one call reads. */
export type NamedRead = {
  /** The files and folders it names. */
  paths: string[];
  /** The folder its relative paths start in; null when a git -C value is
   *  unknown. */
  cwd: unknown;
  /** The folders whose whole tree it reads. */
  roots: string[];
  /** The file names it leaves out of a tree (diff -x). */
  excludedNames: string[];
  /** The exclusion pathspecs of a git grep. */
  excludedPathspecs: Pathspec[];
};

const SHORT_MAGIC: Record<string, string> = {
  "/": "top",
  "!": "exclude",
  "^": "exclude",
};

/** A pathspec's magic, `:(top,glob)X` or `:/X`, and its pattern. A lone :
 *  stands for no pathspec: the whole folder. */
function pathspec(text: string): Pathspec {
  const long = /^:\(([^)]*)\)/.exec(text);
  if (long)
    return { magic: long[1].split(","), pattern: text.slice(long[0].length) };
  const short = /^:([/!^]*):?/.exec(text);
  if (short)
    return {
      magic: [...short[1]].map((mark) => SHORT_MAGIC[mark]),
      pattern: text.slice(short[0].length),
    };
  return { magic: [], pattern: text };
}

/** The folder a pathspec's tree starts in: the text before its first glob
 *  character, up to its last slash. The * of a pathspec matches a / too. */
function pathspecRoot(pattern: string): string {
  const glob = pattern.search(/[*?[\\]/);
  if (glob === -1) return pattern || ".";
  return pattern.slice(0, pattern.lastIndexOf("/", glob) + 1) || ".";
}

/** The folder a git grep searches for a pathspec, and whether that counts
 *  from the top of the repo. */
export function gitSearchRoot(text: string): { root: string; top: boolean } {
  const { magic, pattern } = pathspec(text);
  return { root: pathspecRoot(pattern), top: magic.includes("top") };
}

/** A call's words without its redirects, each brace group with no quote or
 *  escape in its word as the words bash makes of it. */
export function programArgs(args: ShellWord[]): ShellWord[] {
  return args.flatMap((word) => {
    if (word.redirect) return [];
    if (word.raw !== word.text || !word.text.includes("{")) return [word];
    // The scanner gives the words from the last to the first.
    const texts = expandBraces(word.text)?.reverse() ?? [];
    return texts.length < 2 ? [word] : texts.map((text) => ({ ...word, text }));
  });
}

export const optionIs = (layout: OptionLayout, ...names: string[]): boolean =>
  layout.options.some((o) => o.names.some((name) => names.includes(name)));

export const optionTexts = (layout: OptionLayout, names: string[]): string[] =>
  layout.options.flatMap((o) =>
    o.value && o.names.some((name) => names.includes(name))
      ? [o.value.text]
      : [],
  );

// They change what every pathspec on the line means.
const PATHSPEC_OPTION = /^--(?:literal|glob|noglob|icase)-pathspecs$/;
// A pattern that starts with a glob, before any folder.
const FIRST_GLOB = /^[^/]*[*?[]/;

/** The words of a git grep call, whose subcommand is at the index. The first
 *  operand is the pattern when no -e or -f gives one. */
function gitGrepCall(args: ShellWord[], subcommand: number) {
  const layout = layoutWith(GIT_GREP_TABLE, args.slice(subcommand + 1));
  const [first, ...rest] = layout.operands;
  const given = optionIs(layout, "-e", "-f");
  const operands = given ? layout.operands : rest;
  const specs = operands
    // With -e, a pattern may group its parts: \( -e a --or -e b \).
    .filter((word) => !(given && ["(", ")"].includes(word.text)))
    .map((word) => ({ word, ...pathspec(word.text) }));
  const excluded = specs.filter((spec) => spec.magic.includes("exclude"));
  return {
    layout,
    pattern: given ? undefined : first,
    paths: specs.filter((spec) => !spec.magic.includes("exclude")),
    excluded,
    /** Those the check can judge. */
    exclusions: args
      .slice(0, subcommand)
      .some((word) => PATHSPEC_OPTION.test(word.text))
      ? []
      : excluded,
    // Both also read files that git does not track.
    searches: optionIs(layout, "--no-index", "--untracked"),
  };
}

/** The folder a git call runs in: each -C moves it. */
function gitFolder(before: ShellWord[], cwd: unknown): unknown {
  const { values } = gitCall(before);
  let folder = cwd;
  before.forEach((word, k) => {
    const value = before[k + 1];
    if (values.has(word) || word.text !== "-C" || !value) return;
    folder =
      expands(value) || value.dynamic ? null : resolvePath(value.text, folder);
  });
  return folder;
}

/** What a diff, git diff --no-index or git grep call reads, or null for any
 *  other call. */
export function namedRead(
  command: EffectiveCommand,
  cwd: unknown,
): NamedRead | null {
  const args = programArgs(command.args);
  const none = { excludedNames: [], excludedPathspecs: [] };
  if (command.name === "diff") {
    const layout = layoutWith(DIFF_TABLE, args);
    const paths = [
      ...layout.operands.map((word) => word.text),
      ...optionTexts(layout, DIFF_FILES),
    ];
    return {
      ...none,
      paths,
      cwd,
      roots: optionIs(layout, "-r", "--recursive") ? paths : [],
      excludedNames: optionTexts(layout, ["-x", "--exclude"]),
    };
  }
  if (command.name !== "git") return null;
  const { subcommand } = gitCall(args);
  const folder = gitFolder(args.slice(0, subcommand), cwd);
  const rest = args.slice(subcommand + 1);
  if (args[subcommand]?.text === "diff") {
    const layout = layoutWith(GIT_DIFF_TABLE, rest);
    // Plain git diff shows what the repo holds.
    if (!optionIs(layout, "--no-index")) return null;
    const paths = layout.operands.map((word) => word.text);
    return { ...none, paths, cwd: folder, roots: paths };
  }
  if (args[subcommand]?.text !== "grep") return null;
  const call = gitGrepCall(args, subcommand);
  // Plain git grep reads the files of the repo it is in, so only a folder
  // the line names counts as a search.
  const roots = call.paths
    .filter(({ pattern }) => call.searches || !FIRST_GLOB.test(pattern))
    .map(({ pattern }) => pathspecRoot(pattern));
  return {
    ...none,
    paths: [
      ...call.paths.map(({ pattern }) => pattern),
      ...optionTexts(call.layout, ["-f"]),
    ],
    cwd: folder,
    roots: call.searches && !call.paths.length ? ["."] : roots,
    excludedPathspecs: call.exclusions,
  };
}

/** What the write check does with a word of a git grep: true for no write
 *  target, false for the check any word gets, and a search for a word it
 *  judges in each folder the line may be in (ShellWord.search). */
type GrepWord = boolean | NonNullable<ShellWord["search"]>;

/** How the write check takes each word (by its index) of a git call. The
 *  words of a git grep that the read checks judge are no write target: the
 *  subcommand, the pattern, an exclusion, or a path written out from / or
 *  ~/. They do not judge a path with an expansion or a glob, nor what counts
 *  from the folder, which a cd or env -C on the line may have moved. */
export function gitGrepWords(
  command: EffectiveCommand,
  args: ShellWord[],
): (k: number) => GrepWord {
  if (command.name !== "git") return () => false;
  const { values, subcommand } = gitCall(args);
  // Any word that may be -O makes each word one that git may write.
  if (
    args[subcommand]?.text !== "grep" ||
    !gitReadsPath(command, args, subcommand + 1)
  )
    return () => false;
  const call = gitGrepCall(args, subcommand);
  const { exclusions } = call;
  const excluded = new Set(call.excluded.map((spec) => spec.word));
  const paths = new Map(call.paths.map((spec) => [spec.word, spec.pattern]));
  const valuesOf = (name: string) =>
    new Set(
      call.layout.options
        .filter((o) => o.names.includes(name))
        .map((o) => o.at + subcommand + 1),
    );
  const files = valuesOf("-f");
  const patterns = valuesOf("-e");
  // git's own folder options move the folder a search starts in.
  const search = (path: boolean): GrepWord =>
    values.size === 0 && { exclusions, path };
  return (k) => {
    const word = args[k];
    if (k < subcommand || expands(word) || word.dynamic) return false;
    if (excluded.has(word)) return true;
    const pattern = paths.get(word);
    const file = files.has(k);
    // A word with no span holds a value ("$@", an xargs item).
    if (
      (pattern !== undefined || file) &&
      word.span !== undefined &&
      /^(?:\/|~(?:\/|$))/.test(word.text) &&
      !/[*?[\\]/.test(word.text)
    )
      // Its exclusions still count from the folder.
      return exclusions.length && searchReachesSecretStore(word.text, null)
        ? search(true)
        : true;
    if (file) return false;
    if (pattern !== undefined)
      return (call.searches || !FIRST_GLOB.test(pattern)) && search(true);
    if (call.searches && !paths.size) return search(false);
    return k === subcommand || word === call.pattern || patterns.has(k);
  };
}

/** Whether text matches a pattern of literal characters, ? and *, where a *
 *  matches any characters. */
export function starMatch(pattern: string, text: string): boolean {
  let p = 0;
  let star = -1;
  let from = 0;
  for (let t = 0; t < text.length;) {
    if (pattern[p] === "*") {
      star = p++;
      from = t;
    } else if (
      p < pattern.length &&
      (pattern[p] === "?" || pattern[p] === text[t])
    ) {
      p++;
      t++;
    } else if (star !== -1) {
      p = star + 1;
      t = ++from;
    } else return false;
  }
  return /^\**$/.test(pattern.slice(p));
}

/** Whether a path matches a glob whose * stays inside a segment and whose
 *  ** segment stands for any number of them (at least one at the end). */
export function pathMatch(pattern: string, path: string): boolean {
  const segments = path.split("/");
  // reached[t]: the pattern segments so far match the first t of the path.
  let reached = [true, ...segments.map(() => false)];
  const parts = pattern.split("/");
  parts.forEach((part, p) => {
    const next = reached.map(() => false);
    if (part === "**") {
      const least = p === parts.length - 1 ? 1 : 0;
      const first = reached.indexOf(true);
      if (first !== -1)
        for (let t = first + least; t < next.length; t++) next[t] = true;
    } else
      segments.forEach((segment, t) => {
        if (reached[t] && starMatch(part, segment)) next[t + 1] = true;
      });
    reached = next;
  });
  return reached[segments.length];
}

/** Whether an exclusion pathspec leaves out a file, by its path from the
 *  folder git runs in. A magic word or a pattern the check does not read
 *  leaves out nothing: "top" counts from the top of the repo, which the
 *  check does not know. */
export function pathspecExcludes(spec: Pathspec, file: string): boolean {
  if (spec.magic.some((m) => !["exclude", "glob", ""].includes(m)))
    return false;
  if (/[[\\]/.test(spec.pattern)) return false;
  const pattern = posix.normalize(spec.pattern || ".").replace(/\/$/, "");
  if (!/[*?]/.test(pattern))
    return (
      pattern === "." || file === pattern || file.startsWith(`${pattern}/`)
    );
  return spec.magic.includes("glob")
    ? pathMatch(pattern, file)
    : starMatch(pattern, file);
}
