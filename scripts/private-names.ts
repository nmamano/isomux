// Fails when a tracked file names the maintainers' own infrastructure: box
// and host names, the tailnet name, addresses. The isomux repo is public, and
// the list of those names must not be: it lives in the gitignored
// internal-docs/private/public-deny-list.txt of the main checkout, one literal
// per line, matched with no regard to case; blank lines and lines that start
// with # are skipped. Where that file is absent (a fork, the CI remote,
// GitHub), the check prints one skip line and passes. scripts/ci-remote.sh
// runs it here on the commit, in CI and --gate, never in the remote half.
//
//   bun scripts/private-names.ts          the tracked files of the working tree
//   bun scripts/private-names.ts <rev>    the tree of a commit
//
// Exit 0: no hit, or no list. Exit 1: a hit; each line is file:line, never
// the name, so the output is safe to paste anywhere.
// Exit 2: git failed. ISOMUX_PRIVATE_DENY_LIST overrides the list path.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const DENY_LIST_PATH = "internal-docs/private/public-deny-list.txt";

/** The literals of a deny list file: no blanks, no comments. */
export function denyPatterns(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

function git(args: string[], cwd?: string) {
  try {
    return Bun.spawnSync(["git", ...args], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch {
    // No git on the PATH: no checkout to find a list in.
    return undefined;
  }
}

/** The deny list of the main checkout this checkout shares its repo with. */
export function denyListFile(cwd?: string): string | undefined {
  const override = process.env.ISOMUX_PRIVATE_DENY_LIST;
  if (override) return override;
  const common = git(
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    cwd,
  );
  if (common?.exitCode !== 0) return undefined;
  return join(dirname(common.stdout.toString().trim()), DENY_LIST_PATH);
}

export type Hit = { path: string; line: number };

/**
 * Each hit, from `git grep -n -z` output (with or without a rev): records of
 * `[<rev>:]<path>\0<line>\0<text>`. The text is dropped here.
 */
export function parseHits(out: string, rev?: string): Hit[] {
  const prefix = rev ? `${rev}:` : "";
  return out
    .split("\n")
    .filter((record) => record !== "")
    .map((record) => {
      const [where = "", line = ""] = record.split("\0");
      const path = where.startsWith(prefix)
        ? where.slice(prefix.length)
        : where;
      return { path, line: Number(line) };
    });
}

export function main(argv: string[], cwd?: string): number {
  const rev = argv[0];
  const file = denyListFile(cwd);
  if (!file || !existsSync(file)) {
    console.log(
      `→ private names: skipped, no ${DENY_LIST_PATH} in this checkout's main checkout`,
    );
    return 0;
  }
  const patterns = denyPatterns(readFileSync(file, "utf8"));
  if (patterns.length === 0) {
    console.log(`→ private names: skipped, ${file} lists no name`);
    return 0;
  }
  const result = git(
    [
      "grep",
      "-I",
      "-i",
      "-F",
      "-n",
      "-z",
      ...patterns.flatMap((pattern) => ["-e", pattern]),
      ...(rev ? [rev] : []),
      "--",
      ".",
      `:!${dirname(DENY_LIST_PATH)}`,
    ],
    cwd,
  );
  if (!result) {
    console.log(`✗ private names: git is not on the PATH`);
    return 2;
  }
  if (result.exitCode === 1) {
    console.log(`✓ private names: no tracked file names our infrastructure`);
    return 0;
  }
  if (result.exitCode !== 0) {
    console.log(
      `✗ private names: git grep failed: ${result.stderr.toString().trim()}`,
    );
    return 2;
  }
  const hits = parseHits(result.stdout.toString(), rev);
  console.log(
    `✗ private names: ${hits.length} tracked line(s) name our infrastructure (a box, host or tailnet name from ${file}). Describe the machine generically, for example "a test box" or office-host.example-tailnet.ts.net:`,
  );
  for (const hit of hits) console.log(`  ${hit.path}:${hit.line}`);
  console.log(`  See the lines with: git grep -n -i -F -f ${file} -- <file>`);
  return 1;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
