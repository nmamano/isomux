// The owner's own changes to the office's code (server/own-changes.ts), read
// from real repositories: a bare upstream with two releases and a later main,
// and a clone of it for each case.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readOwnChanges } from "./own-changes.ts";

const OLD = "v2026.12.29";
const LATEST = "v2026.12.30";

let base: string;
let upstream: string;
let boxes = 0;

function git(cwd: string, ...args: string[]): string {
  const r = Bun.spawnSync(
    ["git", "-c", "user.name=T", "-c", "user.email=t@example.com", ...args],
    { cwd, stdout: "pipe", stderr: "pipe" },
  );
  if (r.exitCode !== 0)
    throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
}
// Each has its own text: equal ones in one second are one commit to git.
let made = 0;
const commits = (cwd: string, n: number) => {
  for (let i = 0; i < n; i++)
    git(cwd, "commit", "-q", "--allow-empty", "-m", `change ${made++}`);
};
// A clone of the upstream, detached at `at`.
function box(at: string): string {
  const dir = join(base, `box-${boxes++}`);
  git(base, "clone", "-q", upstream, dir);
  git(dir, "checkout", "-q", "--detach", at);
  return dir;
}

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "isomux-own-changes-"));
  upstream = join(base, "upstream.git");
  const src = join(base, "src");
  git(base, "init", "-q", "-b", "main", src);
  writeFileSync(join(src, "app.txt"), "one\n");
  git(src, "add", ".");
  git(src, "commit", "-qm", "one");
  git(src, "tag", "-a", OLD, "-m", OLD);
  commits(src, 2);
  git(src, "tag", "-a", LATEST, "-m", LATEST);
  commits(src, 2);
  git(base, "clone", "-q", "--bare", src, upstream);
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("no own changes", () => {
  it("at a release, on upstream main, and with no git checkout", async () => {
    const plain = join(base, "plain");
    git(base, "init", "-q", plain);
    rmSync(join(plain, ".git"), { recursive: true });
    for (const [name, dir] of [
      ["a release", box(LATEST)],
      ["main", box("origin/main")],
      ["no git", plain],
    ] as const)
      for (const url of [null, upstream])
        expect([name, await readOwnChanges(dir, url)]).toEqual([name, null]);
  });

  // An older updater, and an install of a raw commit, fetch by address: no
  // tag and no branch of the checkout holds the commit then.
  it("on upstream commits that only a fetch by address brought", async () => {
    const dir = box(OLD);
    git(dir, "tag", "-d", LATEST);
    for (const ref of git(
      dir,
      "for-each-ref",
      "--format=%(refname)",
      "refs/remotes",
    ).split("\n"))
      git(dir, "update-ref", "--no-deref", "-d", ref);
    git(dir, "fetch", "-q", "--no-tags", upstream, `refs/tags/${LATEST}`);
    git(dir, "checkout", "-q", "--detach", "FETCH_HEAD");
    // The condition: only FETCH_HEAD tells that these are upstream's.
    expect(git(dir, "tag", "--points-at", "HEAD")).toBe("");
    expect(await readOwnChanges(dir, upstream)).toBeNull();
    // An own commit on top still counts, alone.
    commits(dir, 1);
    expect((await readOwnChanges(dir, upstream))?.commits).toBe(1);
  });
});

describe("own commits", () => {
  it("on a release: their number, the release and the branch that an update keeps them in", async () => {
    const dir = box(LATEST);
    commits(dir, 3);
    const head = git(dir, "rev-parse", "HEAD");
    for (const url of [null, upstream])
      expect(await readOwnChanges(dir, url)).toEqual({
        commits: 3,
        files: 0,
        release: LATEST,
        branch: `before-update-${head.slice(0, 7)}`,
      });
  });

  it("on upstream main: no release is named, since upstream commits are in between", async () => {
    const dir = box("origin/main");
    commits(dir, 1);
    expect(await readOwnChanges(dir, upstream)).toMatchObject({
      commits: 1,
      release: null,
    });
  });

  it("an own tag that is no release hides none of them", async () => {
    const dir = box(LATEST);
    commits(dir, 1);
    git(dir, "tag", "v-mine");
    git(dir, "tag", `${LATEST}-custom`);
    commits(dir, 1);
    expect(await readOwnChanges(dir, upstream)).toMatchObject({
      commits: 2,
      release: LATEST,
    });
  });

  // The remote's address decides, not its name.
  it("a push to the owner's own repository hides none; a push to the update's repository does", async () => {
    const mine = join(base, "mine.git");
    git(base, "clone", "-q", "--bare", upstream, mine);
    const dir = box(LATEST);
    git(dir, "remote", "set-url", "origin", mine);
    commits(dir, 2);
    git(dir, "push", "-q", "origin", "HEAD:refs/heads/mine");
    git(dir, "fetch", "-q", "origin");
    expect((await readOwnChanges(dir, upstream))?.commits).toBe(2);
    // An office installed from a fork: its commits are the fork's.
    expect(await readOwnChanges(dir, mine)).toBeNull();
    expect(await readOwnChanges(dir, `${mine}/`)).toBeNull();
  });

  it("with no update.conf, origin and upstream are both upstream, another remote is not", async () => {
    const dir = box(LATEST);
    commits(dir, 2);
    git(dir, "update-ref", "refs/remotes/backup/main", "HEAD");
    expect((await readOwnChanges(dir, null))?.commits).toBe(2);
    git(dir, "update-ref", "refs/remotes/upstream/main", "HEAD~1");
    expect((await readOwnChanges(dir, null))?.commits).toBe(1);
  });
});

describe("open files", () => {
  it("counts changed and untracked files; with own commits too, no branch is named, since a commit of the files changes the name", async () => {
    const dir = box(LATEST);
    writeFileSync(join(dir, "app.txt"), "changed\n");
    writeFileSync(join(dir, "new file.txt"), "new\n");
    expect(await readOwnChanges(dir, upstream)).toEqual({
      commits: 0,
      files: 2,
      release: LATEST,
      branch: null,
    });
    commits(dir, 1);
    expect(await readOwnChanges(dir, upstream)).toEqual({
      commits: 1,
      files: 2,
      release: LATEST,
      branch: null,
    });
  });

  // A refresh of the index takes index.lock, so an hourly read could make a
  // commit of the owner or a checkout of the updater fail.
  it("leaves git's index as it is", async () => {
    const dir = box(LATEST);
    const index = join(dir, ".git", "index");
    const later = new Date(Date.now() - 3_600_000);
    const touch = () => {
      writeFileSync(join(dir, "app.txt"), "one\n");
      const r = Bun.spawnSync([
        "touch",
        "-d",
        later.toISOString(),
        join(dir, "app.txt"),
      ]);
      expect(r.exitCode).toBe(0);
    };
    touch();
    const before = readFileSync(index);
    expect(await readOwnChanges(dir, upstream)).toBeNull();
    expect(readFileSync(index).equals(before)).toBe(true);
    // The condition: a plain status does rewrite it here.
    git(dir, "status", "--porcelain");
    expect(readFileSync(index).equals(before)).toBe(false);
  });
});
