// diff, cmp, comm, git diff --no-index and git grep read the files they name,
// as cat and grep do (task 0400a9a8). Their searches of the secret store are
// in safety-policy-store-search.test.ts. These commands are classified only;
// none of them execute.

import { describe, expect, it } from "bun:test";
import { join } from "path";

import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction } from "./safety-policy.ts";

const OUTSIDE = "/tmp/probe-project";

const decide = (command: string, cwd = OUTSIDE) =>
  evaluateProposedAction({ kind: "shell", command }, { cwd });

// The reason paragraph of a denial, without the echoed command or target.
function reason(command: string, cwd?: string): string {
  const result = decide(command, cwd);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason.split("\n\n")[1];
}

const ENV = ".env";
const KEY = "~/.ssh/id_rsa";
const STORED = "~/.isomux/secrets/x";

// Each row: the command, and the file it is refused for. The reason is the
// one cat gets for that file.
const refusesRead = (rows: [command: string, file: string][]) =>
  it.each(rows)("refuses %s", (command, file) => {
    expect(reason(command)).toBe(reason(`cat ${file}`));
  });

const allows = (commands: string[]) =>
  it.each(commands)("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

describe("diff, cmp and comm", () => {
  refusesRead([
    ["diff .env .env.example", ENV],
    ["diff -u .env.example .env", ENV],
    [`diff /dev/null ${KEY}`, KEY],
    [`diff /dev/null ${STORED}`, STORED],
    // Two folders: diff prints the files at their top.
    ["diff ~/.isomux/secrets /tmp/x", "~/.isomux/secrets"],
    ["diff -- .env a", ENV],
    ["bash -c 'diff .env a'", ENV],
    // The options that name a file diff reads.
    ["diff --from-file .env a", ENV],
    ["diff --from-file=.env a b", ENV],
    ["diff --to-file=.env a", ENV],
    ["diff --to-f .env a", ENV],
    ["diff -X .env a b", ENV],
    ["diff --exclude-from=.env a b", ENV],
    // An option takes its own value and no more.
    ["diff --label old .env a", ENV],
    ["diff -L old .env a", ENV],
    ["diff -ux skip .env a", ENV],
    ["diff -U3 .env a", ENV],
    ["cmp .env a", ENV],
    ["cmp -l a .env", ENV],
    [`cmp /dev/null ${STORED}`, STORED],
    ["comm .env a", ENV],
    ["comm -12 a .env", ENV],
  ]);

  allows([
    "diff a b",
    "diff -ru a b",
    "diff .env.example .env.sample",
    "cmp a b",
    "comm -12 a .env.example",
    // A value that is no file diff reads.
    "diff -r -x .env a b",
    "diff -rx .env a b",
    "diff -r --exclude .env a b",
    "diff -r --exclude=.env a b",
    "diff --label .env a b",
    "diff -L .env a b",
    "diff -I .env a b",
    "diff -F .env a b",
    "diff -D .env a b",
    "diff -r -S .env a b",
  ]);
});

describe("git diff --no-index", () => {
  refusesRead([
    ["git diff --no-index /dev/null .env", ENV],
    ["git diff --no-index .env .env.example", ENV],
    [`git diff --no-index -- /dev/null ${KEY}`, KEY],
    [`git diff --no-index /dev/null ${STORED}`, STORED],
    ["git diff .env a --no-index", ENV],
    ["git --no-pager diff --stat --no-index a .env", ENV],
    // git -C moves the folder of a relative path, and adds up.
    ["git -C ~/.isomux/secrets diff --no-index /dev/null x", STORED],
    ["git -C ~/.isomux -C secrets diff --no-index /dev/null x", STORED],
  ]);

  // Plain git diff, show and log print what the repo holds already.
  allows([
    "git diff --no-index a b",
    "git diff --no-index a .env.example",
    "git diff",
    "git diff -- .env",
    "git diff HEAD~1 -- .env",
    // After -- it is a path.
    "git diff -- --no-index .env",
    "git show HEAD:.env",
    "git log -p -- .env",
  ]);
});

describe("git grep", () => {
  refusesRead([
    ["git grep x -- .env", ENV],
    ["git grep x .env", ENV],
    ["git grep -n x -- config/.env", ENV],
    ["git grep -h x -- **/.env", ENV],
    ["git grep --no-index x -- .env", ENV],
    [`git grep --no-index x -- ${KEY}`, KEY],
    [`git grep --no-index x ${STORED}`, STORED],
    [`S=${STORED}; git grep --no-index x -- $S`, STORED],
    ["git -C ~/.isomux grep --no-index x -- secrets/x", STORED],
    ["git grep x -- '*.pem'", "*.pem"],
    ["echo .env | xargs git grep x --", ENV],
    // The pattern stands after --, or in -e.
    ["git grep --no-index -- x .env", ENV],
    ["git grep -e x .env", ENV],
    ["git grep -ne x .env", ENV],
    ["git grep -e x --and -e y -- .env", ENV],
    // A pattern file is read too.
    ["git grep -f .env -- src", ENV],
    ["git grep -nf .env src", ENV],
    // An option takes its own value and no more.
    ["git grep -A 3 x .env", ENV],
    ["git grep --max-depth 1 x .env", ENV],
    ["git grep --threads 2 x .env", ENV],
    // Pathspec magic in front of the name.
    ["git grep x -- ':(top).env'", ENV],
    ["git grep x -- ':/.env'", ENV],
    ["git grep x -- ':(top,glob)**/.env'", ENV],
    ["git grep x -- .env ':!docs'", ENV],
  ]);

  allows([
    "git grep x",
    "git grep x -- .env.example",
    "git grep --no-index x -- .env.example src",
    // The pattern is no path.
    "git grep .env",
    "git grep -n .env -- src",
    "git grep -e .env -- src",
    "git grep -e.env -- src",
    "git grep --no-index -- .env src",
    "git grep -A 3 .env src",
    "git grep '~/.isomux/secrets'",
    "git grep -e '~/.isomux/secrets' -- src",
    // An exclusion is no read.
    "git grep x -- ':!.env'",
    "git grep x -- ':^.env'",
    "git grep x -- ':!/.env'",
    "git grep x -- ':(exclude).env'",
    "git grep x -- . ':(top,exclude)config/.env'",
  ]);
});

// git grep writes no path it names, but the read checks do not see each form
// of a path. The write check goes on refusing the words they cannot judge.
describe("a git grep word the read checks do not judge", () => {
  it.each([
    "$HOME/.isomux/secrets/x",
    "${HOME}/.isomux",
    "~/.isomux/{secrets,logs}",
    "~/.isomux/*/x",
    "~/.isomux/s*/x",
    "~/.isomux/secret[s]/x",
    "'~/.isomux/apps/u*/a.env'",
    "~/.isomux/$(cat n)",
  ])("stays refused: %s", (word) => {
    for (const command of [
      `git grep --no-index x -- ${word}`,
      `git grep --no-index x ${word}`,
      `git grep x -- ${word}`,
    ])
      expect(decide(command).decision, command).toBe("deny");
  });

  it.each([
    "read f; git grep --no-index x -- ~/.isomux/$f",
    "cd ~/.isomux; git grep --no-index x -- secrets/x",
    "cd ~/.isomux/secrets; git grep --no-index x -- x",
    'set -- ~/.isomux/secrets/x; git grep --no-index x -- "$@"',
    "env -C ~/.isomux git grep --no-index x -- secrets/x",
    "git grep --no-index x -- $HOME/.isomux ':!*secrets/*'",
  ])("stays refused: %s", (command) => {
    expect(decide(command).decision).toBe("deny");
  });

  // What the call can still write.
  const write = reason("cp a ~/.isomux/x");
  it.each([
    "git grep -Orm x -- ~/.isomux/logs",
    "git grep --open-files-in-pager=rm x ~/.isomux/logs",
    "git grep x > ~/.isomux/logs/x",
    "git ls-files ~/.isomux/logs",
    "git blame ~/.isomux/logs/x",
  ])("keeps the reason of a write: %s", (command) => {
    expect(reason(command)).toBe(write);
  });

  it("is allowed a file of the office that holds no secret, as grep is", () => {
    for (const command of [
      "grep x ~/.isomux/logs/a.log",
      "git grep --no-index x ~/.isomux/logs/a.log",
      "git grep --no-index x -- ~/.isomux/logs",
      `git grep --no-index x -- ${join(STATE_ROOT, "logs")}`,
    ])
      expect(decide(command).decision, command).toBe("allow");
  });
});
