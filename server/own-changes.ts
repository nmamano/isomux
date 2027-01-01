// The owner's own changes to the code of this office: commits that are in no
// CalVer release and did not come from the upstream repository, and files that
// are not committed. The Updates page and `rescue status` show them.
//
// The updater keeps replaced commits by a wider rule (scripts/update.sh
// keep_replaced_commits): there a commit of upstream main counts too.

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { OwnChanges, OwnFiles } from "../shared/types.ts";
import { CALVER_RELEASE_RE, newestRelease } from "./version.ts";

const GIT_TIMEOUT_MS = 10_000;
const LISTED_FILES = 10;

/** The branch in which an update keeps `commit`; the same name as in
 *  scripts/update.sh and deploy/install.sh. */
export function keptBranch(commit: string): string {
  return `before-update-${commit.slice(0, 7)}`;
}

// Git's output, or null when it failed or took too long. No optional locks: a
// status that refreshes the index could make a commit of the owner or the
// updater's checkout fail.
async function git(
  root: string,
  args: string[],
  stdin = "",
): Promise<string | null> {
  try {
    const child = Bun.spawn(["git", ...args], {
      cwd: root,
      env: {
        ...process.env,
        GIT_OPTIONAL_LOCKS: "0",
        GIT_CEILING_DIRECTORIES: dirname(root),
      },
      stdin: new Blob([stdin]),
      stdout: "pipe",
      stderr: "ignore",
      timeout: GIT_TIMEOUT_MS,
      killSignal: "SIGKILL",
    });
    const [out, code] = await Promise.all([
      new Response(child.stdout).text(),
      child.exited,
    ]);
    return code === 0 ? out.trimEnd() : null;
  } catch {
    return null;
  }
}

const linesOf = (out: string | null): string[] =>
  (out ?? "").split("\n").filter(Boolean);

// As git writes an address in FETCH_HEAD.
const plainUrl = (url: string): string =>
  url.replace(/\/+$/, "").replace(/\.git$/, "");

// The commits that the last fetch brought from `url`. An install of a raw
// commit, and an update by an updater from before f332cc51d, leave no other
// trace of where a commit came from.
async function fetchedFrom(root: string, url: string): Promise<string[]> {
  const text = await readFile(join(root, ".git", "FETCH_HEAD"), "utf8").catch(
    () => "",
  );
  return linesOf(text).flatMap((line) => {
    const [sha, , source = ""] = line.split("\t");
    const from = source.slice(source.lastIndexOf(" of ") + 1);
    return /^[0-9a-f]{40,64}$/.test(sha) &&
      plainUrl(from.replace(/^of /, "")) === plainUrl(url)
      ? [sha]
      : [];
  });
}

// The names in `git status --porcelain -z`: "XY name", and after a rename or a
// copy, marked in either column, the old name as an entry of its own.
function openFiles(status: string): string[] {
  const entries = status.split("\0").filter(Boolean);
  const names: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    names.push(entries[i].slice(3));
    if (/[RC]/.test(entries[i].slice(0, 2))) i++;
  }
  return names;
}

// The files that `commits` (rev-list output) changed, each once. Of a merge,
// only what differs from every parent: not the files that it brought in. The
// last answer stays, because a long list takes git a second and a waiting page
// asks every few seconds.
let lastCommitted: { root: string; commits: string; files: string[] } | null =
  null;
async function committedFiles(
  root: string,
  commits: string,
): Promise<string[] | null> {
  if (commits === "") return [];
  if (lastCommitted?.root === root && lastCommitted.commits === commits)
    return lastCommitted.files;
  const out = await git(
    root,
    "diff-tree --stdin -r -c -M --root --no-commit-id --name-only -z".split(
      " ",
    ),
    `${commits}\n`,
  );
  if (out === null) return null;
  const files = [...new Set(out.split("\0").filter(Boolean))];
  lastCommitted = { root, commits, files };
  return files;
}

function ownFiles(open: string[], committed: string[]): OwnFiles {
  const isOpen = new Set(open);
  const all = [
    ...[...isOpen].sort().map((path) => ({ path, open: true })),
    ...committed
      .filter((path) => !isOpen.has(path))
      .sort()
      .map((path) => ({ path, open: false })),
  ];
  return {
    files: all.slice(0, LISTED_FILES),
    more: Math.max(0, all.length - LISTED_FILES),
  };
}

/** Null: no own changes, no git checkout, or git could not tell.
 *  `upstreamUrl`: REPO_URL of update.conf. With it, only a remote or a fetch
 *  with that URL is upstream; null (no update.conf): origin and upstream. */
export async function readOwnChanges(
  root: string,
  upstreamUrl: string | null,
): Promise<OwnChanges | null> {
  return (await readOwnWork(root, upstreamUrl))?.changes ?? null;
}

/** As readOwnChanges, with the files. `files` is null when git could not list
 *  those of the commits. */
export async function readOwnWork(
  root: string,
  upstreamUrl: string | null,
): Promise<{ changes: OwnChanges; files: OwnFiles | null } | null> {
  const [head, status, refs, remotes, merged, fetched] = await Promise.all([
    git(root, ["rev-parse", "HEAD"]),
    git(root, ["status", "--porcelain", "-z"]),
    git(root, [
      "for-each-ref",
      "--format=%(refname)",
      "refs/tags",
      "refs/remotes",
    ]),
    git(root, ["config", "--get-regexp", "^remote\\..*\\.url$"]),
    git(root, ["tag", "--merged", "HEAD", "--list", "v*"]),
    upstreamUrl === null ? [] : fetchedFrom(root, upstreamUrl),
  ]);
  if (!head || status === null || refs === null) return null;
  const upstreamRemotes =
    upstreamUrl === null
      ? ["origin", "upstream"]
      : linesOf(remotes).flatMap((line) => {
          const [, name, url] = /^remote\.(.+)\.url (.*)$/.exec(line) ?? [];
          return name && plainUrl(url) === plainUrl(upstreamUrl) ? [name] : [];
        });
  const upstream = [
    ...linesOf(refs).filter((ref) =>
      ref.startsWith("refs/tags/")
        ? CALVER_RELEASE_RE.test(ref.slice("refs/tags/".length))
        : upstreamRemotes.some((r) => ref.startsWith(`refs/remotes/${r}/`)),
    ),
    ...fetched,
  ];
  const reachable = newestRelease(merged);
  const [own, past] = await Promise.all([
    // With nothing known of upstream, no commit can be called the owner's.
    upstream.length === 0
      ? ""
      : git(
          root,
          ["rev-list", "--ignore-missing", "--stdin"],
          [head, ...upstream.map((ref) => `^${ref}`)].join("\n") + "\n",
        ),
    reachable === null
      ? null
      : git(root, ["rev-list", "--count", `refs/tags/${reachable}..${head}`]),
  ]);
  if (own === null) return null;
  const commits = linesOf(own).length;
  const open = openFiles(status);
  const files = open.length;
  if (commits === 0 && files === 0) return null;
  const committed = await committedFiles(root, own);
  return {
    changes: {
      commits,
      files,
      release: past !== null && Number(past) === commits ? reachable : null,
      branch: commits > 0 && files === 0 ? keptBranch(head) : null,
    },
    files: committed && ownFiles(open, committed),
  };
}
