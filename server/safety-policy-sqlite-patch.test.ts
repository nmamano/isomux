// sqlite3, patch and git apply write files that their text names (task
// 024ad5ad, folded in from 92dccde6). sqlite3 writes its database and, with
// no -safe, any file its dot commands and SQL name, and runs commands: a
// write or run the hook cannot rule out is refused with -safe as the fix.
// patch and git apply write each file their diff names, under every -p
// reading: the hook reads a diff the line gives as text, and refuses one
// it cannot read. These commands are classified only; none of them run.

import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "fs";
import { homedir, tmpdir } from "os";
import { join } from "path";
import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction, type PolicyContext } from "./safety-policy.ts";

const home = homedir();
// A project folder: no protected path is in it or above it.
const repo = mkdtempSync(join(tmpdir(), "safety-sqlite-patch-"));
mkdirSync(join(repo, "src"));
afterAll(() => rmSync(repo, { recursive: true, force: true }));

const atRepo: PolicyContext = { cwd: repo };
const atHome: PolicyContext = { cwd: home };

function decide(command: string, context: PolicyContext = atRepo) {
  return evaluateProposedAction({ kind: "shell", command }, context);
}

function denial(command: string, context: PolicyContext = atRepo) {
  const result = decide(command, context);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result;
}

const reason = (command: string, context?: PolicyContext) =>
  denial(command, context).reason.split("\n\n")[1];

// The fixed line a refusal shows, if any: the reason shows it, and the
// check allows it.
function fixOf(command: string, context: PolicyContext = atRepo) {
  const result = denial(command, context);
  if (result.fix !== undefined) {
    expect(result.reason).toContain(result.fix);
    expect(decide(result.fix, context).decision).toBe("allow");
  }
  return result.fix;
}

// Reference denial: a literal write to office state.
const stateRoot = reason("cp a ~/.isomux/x");

describe("sqlite3", () => {
  const safe = (command: string) =>
    command.replace(/^sqlite3 /, "sqlite3 -safe ");

  // Each row writes or runs through text with no -safe. The fix adds -safe,
  // and sqlite3 then refuses the write itself.
  it.each([
    // The task's lines.
    'sqlite3 :memory: ".save ~/.isomux/x"',
    "sqlite3 a.db \"ATTACH '/tmp/t-x/b.db' AS b\"",
    ...".output .once .backup .clone .open .log .trace .cd .excel .load"
      .split(" ")
      .map((dot) => `sqlite3 a.db "${dot} /tmp/t-x/o"`),
    'sqlite3 a.db ".import /tmp/t-x/c.csv t"',
    'sqlite3 a.db ".read /tmp/t-x/q.sql"',
    "sqlite3 a.db '.shell touch x'",
    "sqlite3 a.db '.system touch x'",
    "sqlite3 a.db '.output |touch x'",
    "sqlite3 a.db \"VACUUM INTO '/tmp/t-x/b.db'\"",
    "sqlite3 a.db \"select writefile('/tmp/t-x/x', 'a')\"",
    "sqlite3 a.db \"select edit('a')\"",
    "sqlite3 a.db \"select load_extension('x')\"",
    // A dot command off the read list counts as a writer.
    "sqlite3 a.db '.unknowncommand x'",
    // Text in -cmd, a heredoc and an echo pipe.
    "sqlite3 -cmd '.shell touch x' a.db",
    "sqlite3 a.db <<'EOF'\nselect 1;\n.shell touch x\nEOF",
    "echo '.system touch x' | sqlite3 a.db",
    // Text the hook cannot read.
    "sqlite3 a.db < q.sql",
    "sqlite3 -init q.sql a.db",
    'sqlite3 a.db "select * from $t"',
  ])("refuses %s with -safe as the fix", (command) => {
    // A pipe or a heredoc: -safe goes on the sqlite3 command.
    const fixed = command.includes("| sqlite3 ")
      ? command.replace("| sqlite3 ", "| sqlite3 -safe ")
      : safe(command);
    expect(fixOf(command)).toBe(fixed);
  });

  it.each([
    "sqlite3 a.db 'create table t(a)'",
    "sqlite3 a.db .tables",
    "sqlite3 a.db '.schema t'",
    "sqlite3 a.db '.headers on' '.mode column' 'select 1'",
    "sqlite3 -cmd '.mode json' a.db 'select 1'",
    "echo '.tables' | sqlite3 a.db",
    "sqlite3 a.db <<'EOF'\n.mode box\nselect 1;\nEOF",
    // With -safe, sqlite3 refuses a write or run of its text itself.
    "sqlite3 -safe a.db < q.sql",
    "sqlite3 -safe a.db '.shell touch x'",
    "sqlite3 -safe a.db \"ATTACH '/tmp/t-x/b.db' AS b\"",
    'sqlite3 -safe a.db "select * from $t"',
    // The archive list only reads.
    "sqlite3 a.db -At",
    // A read of office state.
    "sqlite3 -readonly ~/.isomux/x.db 'select 1'",
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  it("refuses a write to the database operand, with -readonly as the fix", () => {
    const command = "sqlite3 ~/.isomux/x.db 'select 1'";
    expect(reason(command)).toContain(stateRoot);
    expect(fixOf(command)).toBe("sqlite3 -readonly ~/.isomux/x.db 'select 1'");
    expect(reason("S=sqlite3; $S ~/.isomux/x.db 'select 1'")).toContain(
      stateRoot,
    );
  });

  it.each([
    // -safe does not block .trace.
    "sqlite3 -safe a.db '.trace ~/.isomux/x'",
    // -nonce and -unsafe-testing leave safe mode.
    "sqlite3 -safe -nonce N a.db '.nonce N' '.shell touch x'",
    "sqlite3 -safe -unsafe-testing a.db '.shell touch x'",
    // -A writes, with -safe too, unless it only lists.
    "sqlite3 a.db -Ac src/a.ts",
    "sqlite3 -safe a.db -Ax",
    "sqlite3 a.db -A --create src/a.ts",
  ])("refuses %s", (command) => {
    expect(decide(command).decision).toBe("deny");
  });
});

// A unified diff that changes one file.
const diffOf = (old: string, next = old) =>
  [`--- ${old}`, `+++ ${next}`, "@@ -1 +1 @@", "-a", "+b"].join("\n");
const unified = (path: string) => diffOf(`a/${path}`, `b/${path}`);
const heredoc = (command: string, text: string) =>
  `${command} <<'EOF'\n${text}\nEOF`;

describe("patch", () => {
  it.each([
    // A name under every -p reading: -p1 gives .isomux/x below home.
    [heredoc("patch -p1", unified(".isomux/x")), atHome],
    [heredoc("patch", diffOf("x/.isomux/y")), atHome],
    [heredoc("patch -p0", diffOf(`${STATE_ROOT}/x`)), atRepo],
    [heredoc("patch", diffOf(`${STATE_ROOT}/x`)), atRepo],
    // Each header form.
    [
      heredoc(
        "patch -p1",
        [
          "*** a/.isomux/x",
          "--- b/.isomux/x",
          "***************",
          "*** 1 ****",
          "! a",
          "--- 1 ----",
          "! b",
        ].join("\n"),
      ),
      atHome,
    ],
    [
      heredoc(
        "patch -p1",
        [
          "diff --git a/src/a.ts b/.isomux/x",
          "similarity index 100%",
          "rename from src/a.ts",
          "rename to .isomux/x",
        ].join("\n"),
      ),
      atHome,
    ],
    // The run folder.
    [heredoc("patch -d ~ -p1", unified(".isomux/x")), atRepo],
    // The options that name a file of their own.
    [heredoc("patch -o ~/.isomux/x src/a.ts", unified("src/a.ts")), atRepo],
    [heredoc("patch -r ~/.isomux/rej -p1", unified("src/a.ts")), atRepo],
    [heredoc("patch -B ~/.isomux/ -p1", unified("src/a.ts")), atRepo],
    [heredoc("patch ~/.isomux/x", unified("src/a.ts")), atRepo],
    // An echo or printf pipe.
    [
      "printf '%s\\n' '--- a/.isomux/x' '+++ b/.isomux/x' '@@ -1 +1 @@' '-a' '+b' | patch -p1",
      atHome,
    ],
    // A diff the hook cannot read: from a file, an ed script, no headers.
    ["patch -p1 < x.diff", atRepo],
    ["patch -i x.diff", atRepo],
    ["patch src/a.ts x.diff", atRepo],
    ["patch -d ~/.isomux < d", atRepo],
    [heredoc("patch -e src/a.ts", "1d"), atRepo],
    [heredoc("patch src/a.ts", "@@ -1 +1 @@\n-a\n+b"), atRepo],
    ['patch -p1 <<< "$(cat x.diff)"', atRepo],
  ] as [string, PolicyContext][])("refuses %s", (command, context) => {
    expect(decide(command, context).decision).toBe("deny");
  });

  it.each([
    heredoc("patch -p1", unified("src/a.ts")),
    heredoc("patch -d src -p2", unified("src/a.ts")),
    "printf '%s\\n' '--- a/src/a.ts' '+++ b/src/a.ts' '@@ -1 +1 @@' '-a' '+b' | patch -p1",
    `patch -p1 <<< '${unified("src/a.ts")}'`,
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
});

describe("git apply", () => {
  it.each([
    [heredoc("git apply", unified(".isomux/x")), atHome],
    [heredoc("git -C ~ apply", unified(".isomux/x")), atRepo],
    [heredoc("git apply --directory=.isomux", unified("x")), atHome],
    [
      heredoc(
        "git am",
        [
          "From: a <a@example.com>",
          "Subject: x",
          "",
          "---",
          unified(".isomux/x"),
        ].join("\n"),
      ),
      atHome,
    ],
    // Out of the work tree.
    ["git apply --unsafe-paths x.diff", atRepo],
  ] as [string, PolicyContext][])("refuses %s", (command, context) => {
    expect(decide(command, context).decision).toBe("deny");
  });

  it.each([
    // git confines a diff file to the work tree.
    ["git apply x.diff", atRepo],
    ["git apply -p1 --3way x.diff", atRepo],
    [heredoc("git apply", unified("src/a.ts")), atRepo],
    // --check only reads.
    [heredoc("git apply --check", unified(".isomux/x")), atHome],
  ] as [string, PolicyContext][])("allows %s", (command, context) => {
    expect(decide(command, context).decision).toBe("allow");
  });
});
