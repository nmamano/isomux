// git and rm option grammars for the destructive check (task e2daebfa):
// options in any order, short ones clustered, long ones by any prefix
// (getopt.ts).

import { longReadings } from "./getopt.ts";

/** A word, as the destructive check reads it. */
type Word = { text: string };

/**
 * The options one git subcommand reads. Every long option name is listed,
 * for its prefixes (getopt.ts, git parse-options); `value` names the ones
 * that take the next word. Short options cluster.
 */
export type GitGrammar = {
  long: readonly string[];
  longValue: readonly string[];
  shortValue: string;
};

// git 2.43 `git <subcommand> -h`.
export const GIT_GRAMMARS: Record<string, GitGrammar> = {
  reset: {
    long: [
      "hard",
      "intent-to-add",
      "keep",
      "merge",
      "mixed",
      "no-refresh",
      "patch",
      "pathspec-file-nul",
      "pathspec-from-file",
      "quiet",
      "recurse-submodules",
      "refresh",
      "soft",
    ],
    longValue: ["pathspec-from-file"],
    shortValue: "",
  },
  clean: {
    long: ["dry-run", "exclude", "force", "interactive", "quiet"],
    longValue: ["exclude"],
    shortValue: "e",
  },
  push: {
    long: [
      "all",
      "atomic",
      "branches",
      "delete",
      "dry-run",
      "exec",
      "follow-tags",
      "force",
      "force-if-includes",
      "force-with-lease",
      "ipv4",
      "ipv6",
      "mirror",
      "no-verify",
      "porcelain",
      "progress",
      "prune",
      "push-option",
      "quiet",
      "receive-pack",
      "recurse-submodules",
      "repo",
      "set-upstream",
      "signed",
      "tags",
      "thin",
      "verbose",
      "verify",
    ],
    longValue: ["exec", "push-option", "receive-pack", "repo"],
    shortValue: "o",
  },
  branch: {
    long: [
      "abbrev",
      "all",
      "color",
      "column",
      "contains",
      "copy",
      "create-reflog",
      "delete",
      "edit-description",
      "force",
      "format",
      "ignore-case",
      "list",
      "merged",
      "move",
      "no-contains",
      "no-merged",
      "omit-empty",
      "points-at",
      "quiet",
      "recurse-submodules",
      "remotes",
      "set-upstream-to",
      "show-current",
      "sort",
      "track",
      "unset-upstream",
      "verbose",
    ],
    longValue: ["format", "points-at", "set-upstream-to", "sort"],
    shortValue: "u",
  },
  checkout: {
    long: [
      "conflict",
      "detach",
      "force",
      "guess",
      "ignore-other-worktrees",
      "ignore-skip-worktree-bits",
      "merge",
      "orphan",
      "ours",
      "overlay",
      "overwrite-ignore",
      "patch",
      "pathspec-file-nul",
      "pathspec-from-file",
      "progress",
      "quiet",
      "recurse-submodules",
      "theirs",
      "track",
    ],
    longValue: ["orphan", "pathspec-from-file"],
    shortValue: "bB",
  },
  switch: {
    long: [
      "conflict",
      "create",
      "detach",
      "discard-changes",
      "force",
      "force-create",
      "guess",
      "ignore-other-worktrees",
      "merge",
      "orphan",
      "overwrite-ignore",
      "progress",
      "quiet",
      "recurse-submodules",
      "track",
    ],
    longValue: ["create", "force-create", "orphan"],
    shortValue: "cC",
  },
  restore: {
    long: [
      "conflict",
      "ignore-skip-worktree-bits",
      "ignore-unmerged",
      "merge",
      "ours",
      "overlay",
      "patch",
      "pathspec-file-nul",
      "pathspec-from-file",
      "progress",
      "quiet",
      "recurse-submodules",
      "source",
      "staged",
      "theirs",
      "worktree",
    ],
    longValue: ["pathspec-from-file", "source"],
    shortValue: "s",
  },
};

/**
 * The options of one git subcommand's words, read as parse-options reads
 * them: in any order before `--`, short options clustered, and a long option
 * by any prefix. A prefix that names several options counts as each
 * (`some`), and only an option every reading names counts as certain
 * (`sure`): `git clean -f --d` stays a force when `--d` could be something
 * other than --dry-run.
 */
export function gitOptions(
  args: readonly Word[],
  grammar: GitGrammar,
): {
  some: Set<string>;
  sure: Set<string>;
  operands: string[];
  paths: string[];
} {
  const some = new Set<string>();
  const sure = new Set<string>();
  const operands: string[] = [];
  const paths: string[] = [];
  let endOfOptions = false;
  for (let i = 0; i < args.length; i++) {
    const text = args[i].text;
    if (endOfOptions) {
      paths.push(text);
      continue;
    }
    if (text === "--") {
      endOfOptions = true;
      continue;
    }
    if (text.startsWith("--")) {
      const eq = text.indexOf("=");
      const readings = longReadings(
        text.slice(2, eq === -1 ? undefined : eq),
        grammar.long,
      ).map((reading) => `--${reading}`);
      for (const reading of readings) some.add(reading);
      if (readings.length === 1) sure.add(readings[0]);
      if (
        eq === -1 &&
        readings.length &&
        readings.every((r) => grammar.longValue.includes(r.slice(2)))
      )
        i++;
      continue;
    }
    if (text.length > 1 && text.startsWith("-")) {
      for (let j = 1; j < text.length; j++) {
        some.add(`-${text[j]}`);
        sure.add(`-${text[j]}`);
        if (!grammar.shortValue.includes(text[j])) continue;
        if (j === text.length - 1) i++;
        break;
      }
      continue;
    }
    operands.push(text);
  }
  return { some, sure, operands, paths };
}

/** An operand that cannot be a ref name (git check-ref-format), so git
 *  reads it as a pathspec. */
export function isPathspecOperand(text: string): boolean {
  return (
    text === "." ||
    text === ".." ||
    /^\.\.?\//.test(text) ||
    /^:[/(]/.test(text) ||
    /[*?[:]/.test(text)
  );
}

// GNU rm 9.4 --help.
export const RM_LONG_OPTIONS = [
  "dir",
  "force",
  "help",
  "interactive",
  "no-preserve-root",
  "one-file-system",
  "preserve-root",
  "recursive",
  "verbose",
  "version",
];
