// The owner's own changes to the office's code (server/own-changes.ts), read
// from real repositories: a bare upstream with two releases and a later main,
// and a clone of it for each case.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readOwnChanges, readOwnWork } from "./own-changes.ts";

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
// One commit that writes each of `paths`.
const commitFiles = (cwd: string, paths: string[]) => {
  for (const path of paths) writeFileSync(join(cwd, path), `${made++}\n`);
  git(cwd, "add", "--", ...paths);
  git(cwd, "commit", "-qm", paths.join(" "));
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
  commits(src, 1);
  commitFiles(src, ["upstream-release.txt"]);
  git(src, "tag", "-a", LATEST, "-m", LATEST);
  commits(src, 1);
  commitFiles(src, ["upstream-main.txt"]);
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

// The names behind the counts (task 5371cbf1). "+": not committed.
describe("the files", () => {
  const listed = async (dir: string) => {
    const files = (await readOwnWork(dir, upstream))?.files;
    return (
      files && {
        names: files.files.map((f) => (f.open ? `+${f.path}` : f.path)),
        more: files.more,
      }
    );
  };

  it("not committed ones first, each group by name, a file in both once", async () => {
    const dir = box(LATEST);
    // No setting of the owner changes the names.
    git(dir, "config", "core.quotePath", "true");
    git(dir, "config", "diff.renames", "false");
    git(dir, "config", "diff.noprefix", "true");
    commitFiles(dir, ["both.txt", "amé.txt", "my own.txt"]);
    commitFiles(dir, ["both.txt", "my own.txt"]);
    writeFileSync(join(dir, "both.txt"), "again\n");
    writeFileSync(join(dir, "abé new.txt"), "new\n");
    rmSync(join(dir, "app.txt"));
    mkdirSync(join(dir, "folder"));
    writeFileSync(join(dir, "folder", "one.txt"), "1\n");
    writeFileSync(join(dir, "folder", "two.txt"), "2\n");
    const work = await readOwnWork(dir, upstream);
    expect(work?.files).toEqual({
      files: [
        { path: "abé new.txt", open: true },
        { path: "app.txt", open: true },
        { path: "both.txt", open: true },
        // A new folder is one entry, as in the count.
        { path: "folder/", open: true },
        { path: "amé.txt", open: false },
        { path: "my own.txt", open: false },
      ],
      more: 0,
    });
    expect(work?.changes).toEqual({
      commits: 2,
      files: 4,
      release: LATEST,
      branch: null,
    });
  });

  // Git writes the old name of a rename as an entry of its own, and the mark
  // of the rename in either column.
  it.each([
    ["staged", (dir: string) => git(dir, "add", "-A")],
    ["not staged", (dir: string) => git(dir, "add", "-N", "moved.txt")],
  ])("a rename that is %s is one file, by its new name", async (_n, stage) => {
    const dir = box(LATEST);
    commits(dir, 1);
    renameSync(join(dir, "app.txt"), join(dir, "moved.txt"));
    stage(dir);
    writeFileSync(join(dir, "other.txt"), "new\n");
    // The condition: git reads it as a rename.
    expect(git(dir, "status", "--porcelain")).toContain("app.txt -> moved.txt");
    expect(await listed(dir)).toEqual({
      names: ["+moved.txt", "+other.txt"],
      more: 0,
    });
    expect((await readOwnChanges(dir, upstream))?.files).toBe(2);
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "moved");
    expect(await listed(dir)).toEqual({
      names: ["moved.txt", "other.txt"],
      more: 0,
    });
  });

  it("a merge of a later release brings none of upstream's files, and alone it lists none", async () => {
    const dir = box(OLD);
    git(dir, "merge", "-q", "--no-ff", "-m", "merge", LATEST);
    const merged = await readOwnWork(dir, upstream);
    expect(merged?.changes.commits).toBe(1);
    expect(merged?.files).toEqual({ files: [], more: 0 });
    commitFiles(dir, ["mine.txt"]);
    expect(await listed(dir)).toEqual({ names: ["mine.txt"], more: 0 });
  });

  it("a merge that changes a file itself lists that file, and still none of upstream's", async () => {
    const dir = box(OLD);
    git(dir, "merge", "-q", "--no-ff", "--no-commit", LATEST);
    writeFileSync(join(dir, "mine.txt"), "in the merge\n");
    git(dir, "add", "mine.txt");
    git(dir, "commit", "-q", "-m", "merge");
    expect(await listed(dir)).toEqual({ names: ["mine.txt"], more: 0 });
  });

  it("on upstream main: only the files of the own commits", async () => {
    const dir = box("origin/main");
    commitFiles(dir, ["mine.txt"]);
    const work = await readOwnWork(dir, upstream);
    expect(work?.changes.release).toBeNull();
    expect(work?.files?.files).toEqual([{ path: "mine.txt", open: false }]);
  });

  it("the first ten, and how many more there are", async () => {
    const dir = box(LATEST);
    const named = (c: string, n: number) =>
      Array.from({ length: n }, (_, i) => `${c}${i}.txt`);
    commitFiles(dir, named("c", 7));
    for (const path of [...named("o", 3), "c0.txt"])
      writeFileSync(join(dir, path), "open\n");
    const ten = [
      "+c0.txt",
      "+o0.txt",
      "+o1.txt",
      "+o2.txt",
      ...named("c", 7).slice(1),
    ];
    // c0.txt is in both groups and counts once.
    expect(await listed(dir)).toEqual({ names: ten, more: 0 });
    commitFiles(dir, ["o0.txt", "z1.txt", "z2.txt", "z3.txt"]);
    expect(await listed(dir)).toEqual({
      names: ["+c0.txt", "+o1.txt", "+o2.txt", ...ten.slice(4), "o0.txt"],
      more: 3,
    });
  });

  // The office reads them every few seconds while a page waits for a commit.
  it("follows a commit that takes the place of another", async () => {
    const dir = box(LATEST);
    commitFiles(dir, ["first.txt"]);
    expect(await listed(dir)).toEqual({ names: ["first.txt"], more: 0 });
    git(dir, "reset", "-q", "--hard", "HEAD~1");
    commitFiles(dir, ["second.txt"]);
    expect(await listed(dir)).toEqual({ names: ["second.txt"], more: 0 });
  });

  it("git cannot read an own commit's files: the counts stay", async () => {
    const dir = box(LATEST);
    commitFiles(dir, ["first.txt"]);
    const tree = git(dir, "rev-parse", "HEAD^{tree}");
    commitFiles(dir, ["second.txt"]);
    rmSync(join(dir, ".git", "objects", tree.slice(0, 2), tree.slice(2)));
    const work = await readOwnWork(dir, upstream);
    expect(work?.changes.commits).toBe(2);
    expect(work?.files).toBeNull();
  });

  it("none at a release", async () => {
    expect(await readOwnWork(box(LATEST), upstream)).toBeNull();
  });
});
