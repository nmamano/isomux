// Every symlink in git points to something in git. An office is a checkout:
// a link into a folder that only a build makes points to nothing there. The
// code check of members with their own OS user (server/split/trusted-checks.ts)
// refuses such a link, and then none of these members can run an agent.
import { expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(["git", ...args], { cwd });
  if (run.exitCode !== 0) throw new Error(`git ${args[0]}: ${run.stderr}`);
  return run.stdout.toString();
}

// From git's index, never from the disk: a developer's checkout can hold the
// target of a link that no office has.
function brokenLinks(repo: string): string[] {
  const entries = git(repo, "ls-files", "-s", "-z")
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const [, mode, blob, path] = /^(\d+) (\w+) \d\t(.+)$/s.exec(line)!;
      return { mode, blob, path };
    });
  const names = new Set<string>();
  for (const { path } of entries)
    for (let at = path; at !== "."; at = posix.dirname(at)) names.add(at);
  return entries
    .filter(({ mode }) => mode === "120000")
    .map(({ blob, path }) => ({ path, to: git(repo, "cat-file", "-p", blob) }))
    .filter(
      ({ path, to }) => !names.has(posix.join(posix.dirname(path), to, ".")),
    )
    .map(({ path, to }) => `${path} -> ${to}`);
}

test("no symlink in git points to something that is not in git", () => {
  expect(brokenLinks(join(import.meta.dir, ".."))).toEqual([]);
});

test("a link into an ignored folder is found, also when the folder is on the disk", () => {
  const repo = mkdtempSync(join(tmpdir(), "tracked-links-"));
  try {
    for (const dir of ["app", "docs", "node_modules/lib"])
      mkdirSync(join(repo, dir), { recursive: true });
    writeFileSync(join(repo, ".gitignore"), "node_modules/\n");
    writeFileSync(join(repo, "docs/guide.md"), "guide\n");
    writeFileSync(join(repo, "node_modules/lib/index.js"), "\n");
    symlinkSync("../docs", join(repo, "app/docs"));
    symlinkSync("../docs/guide.md", join(repo, "app/guide.md"));
    symlinkSync("../node_modules/lib", join(repo, "app/lib"));
    symlinkSync("/etc/hostname", join(repo, "app/absolute"));
    git(repo, "init", "-q");
    git(repo, "add", "-A");
    expect(brokenLinks(repo)).toEqual([
      "app/absolute -> /etc/hostname",
      "app/lib -> ../node_modules/lib",
    ]);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
