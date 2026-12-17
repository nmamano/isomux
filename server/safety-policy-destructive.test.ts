// The destructive check reads rm and git options, not regex text (task
// e2daebfa): any order, short clusters, separate words, and any prefix of a
// long option (git parse-options and GNU getopt take one). A prefix that
// names more than one option reads as each of them. `git checkout -f`,
// `git switch -f/--discard-changes` and a checkout of a pathspec that cannot
// be a ref name discard changes like `git checkout --`. These commands are
// classified only; none of them execute.

import { describe, expect, it } from "bun:test";
import { homedir } from "os";
import { evaluateProposedAction } from "./safety-policy.ts";

const home = homedir();

function decide(command: string) {
  return evaluateProposedAction({ kind: "shell", command }, { cwd: home });
}

// The reason paragraph of a denial, without the echoed command or target.
function reason(command: string): string {
  const result = decide(command);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason.split("\n\n")[1];
}

// The destructive reasons the hook gives today. A new form may give any of
// them, but nothing else (not a write or a read denial).
const DESTRUCTIVE = [
  "git checkout -- ./x",
  "git checkout HEAD -- a",
  "git restore a",
  "git reset --hard",
  "git reset --merge",
  "git clean -f",
  "git push --force",
  "git push -f",
  "git branch -D x",
  "rm -rf ~/x",
  "rm -rf /tmp/x ./x",
  "rm -r -f ./x",
  "rm --recursive --force ./x",
].map(reason);

describe("a destructive git or rm command, in any spelling", () => {
  it.each([
    // reset
    "git reset --har",
    "git reset HEAD --hard",
    "git reset --hard HEAD~1",
    "git reset --mer",
    "git -C /tmp/r reset --har",
    // clean
    "git clean --force",
    "git clean --for",
    "git clean -d -f",
    "git clean -xdf",
    "git clean -d --force -x",
    // push
    "git push --forc",
    "git push origin main --force",
    "git push -u -f origin main",
    "git push origin +main",
    "git push origin +HEAD:main",
    // --mirror force-updates every remote ref.
    "git push --mirror",
    "git push --mirror origin",
    // Ambiguous: force, force-with-lease, force-if-includes, follow-tags.
    "git push --f",
    "git push --fo",
    // branch
    "git branch -d -f x",
    "git branch -df x",
    "git branch -fd x",
    "git branch --delete --force x",
    "git branch --del --forc x",
    "git branch -d --force x",
    "git branch x -D",
    // checkout and switch
    "git checkout -f",
    "git checkout --force",
    "git checkout --forc main",
    "git checkout -f main",
    "git checkout main -f",
    "git switch -f main",
    "git switch --force main",
    "git switch --discard-changes main",
    "git switch --disc main",
    "git checkout ./x",
    "git checkout HEAD ./x",
    "git checkout HEAD~1 ./x",
    "git checkout ./src",
    "git checkout ../x",
    "git checkout :/",
    "git checkout ':(top)'",
    "git checkout '*.ts'",
    "git checkout main 'src/*'",
    // rm
    "rm -r --force ./x",
    "rm --rec --for ./x",
    "rm --r --f ./x",
    "rm --force -R ./x",
    "rm --recursive -f ./x",
    "rm -r ./x -f",
    "rm -fr ./x",
    "rm -f -v -r ./x",
  ])("denies %p", (command) => {
    expect(DESTRUCTIVE).toContain(reason(command));
  });

  it.each([
    "git reset --soft HEAD~1",
    "git reset HEAD file.ts",
    "git reset --mixed",
    "git clean -n",
    "git clean -fn",
    "git clean -f --dry-run",
    "git clean --dry-run -d",
    "git push origin main",
    "git push -u origin main",
    "git push --force-with-lease",
    "git push --force-w",
    "git push --force-with-lease=main:abc",
    "git push --force-if-includes --force-with-lease",
    "git push origin main:main",
    "git branch -d x",
    "git branch --delete x",
    "git branch -f x HEAD",
    "git branch -m x y",
    "git checkout main",
    "git checkout -b x",
    "git checkout -b x origin/main",
    "git checkout HEAD~1",
    "git checkout origin/main",
    "git checkout @{-1}",
    "git checkout -",
    "git switch main",
    "git switch -c x",
    "git switch -",
    "rm -rf /tmp/x",
    "rm -r ./x",
    "rm -f ./x",
    "rm --force ./x",
    "rm --recursive ./x",
  ])("allows %p", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
});
