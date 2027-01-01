// The owner's own changes to the code of this office: commits that are in no
// CalVer release and did not come from the upstream repository, and files that
// are not committed. The Updates page and `rescue status` show them.
//
// The updater keeps replaced commits by a wider rule (scripts/update.sh
// keep_replaced_commits): there a commit of upstream main counts too.

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { OwnChanges } from "../shared/types.ts";
import { CALVER_RELEASE_RE, newestRelease } from "./version.ts";

const GIT_TIMEOUT_MS = 10_000;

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

/** Null: no own changes, no git checkout, or git could not tell.
 *  `upstreamUrl`: REPO_URL of update.conf. With it, only a remote or a fetch
 *  with that URL is upstream; null (no update.conf): origin and upstream. */
export async function readOwnChanges(
  root: string,
  upstreamUrl: string | null,
): Promise<OwnChanges | null> {
  const [head, status, refs, remotes, merged, fetched] = await Promise.all([
    git(root, ["rev-parse", "HEAD"]),
    git(root, ["status", "--porcelain"]),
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
      ? "0"
      : git(
          root,
          ["rev-list", "--count", "--ignore-missing", "--stdin"],
          [head, ...upstream.map((ref) => `^${ref}`)].join("\n") + "\n",
        ),
    reachable === null
      ? null
      : git(root, ["rev-list", "--count", `refs/tags/${reachable}..${head}`]),
  ]);
  if (own === null) return null;
  const commits = Number(own);
  const files = linesOf(status).length;
  if (commits === 0 && files === 0) return null;
  return {
    commits,
    files,
    release: past === own ? reachable : null,
    branch: commits > 0 && files === 0 ? keptBranch(head) : null,
  };
}
