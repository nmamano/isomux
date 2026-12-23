// A recursive search rooted at the secret store or above it reads the store
// (secrets loop, B4). The hooks refuse it unless it excludes secrets/.
// Accident protection, as for the direct reads of the store.

import { describe, expect, it } from "bun:test";
import { basename, dirname, join } from "path";

import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction } from "./safety-policy.ts";

const ABOVE = dirname(STATE_ROOT);
const OUTSIDE = "/tmp/probe-project";
const NAME = basename(STATE_ROOT);

// The rows name the state root STATE, by its last name NAME, and the folder
// above it ABOVE, so that a test keeps its name in each run.
const places = { STATE: STATE_ROOT, ABOVE, NAME };
const place = (text: string) =>
  text.replace(
    /STATE|ABOVE|NAME/g,
    (name) => places[name as keyof typeof places],
  );

const bash = (command: string, cwd: string = OUTSIDE) =>
  evaluateProposedAction({ kind: "shell", command }, { cwd }).decision;
const grep = (input: Record<string, unknown>, cwd: string = OUTSIDE) =>
  evaluateProposedAction(
    { kind: "read-files", toolName: "Grep", input },
    { cwd },
  ).decision;

describe("a search that reaches the secret store", () => {
  it("is refused for grep -r, rg and ag rooted at the state root or above", () => {
    for (const command of [
      `grep -r token ${STATE_ROOT}`,
      `grep -rn token ${ABOVE}`,
      `grep --recursive token ${STATE_ROOT}/`,
      `grep -R -i token ${join(STATE_ROOT, "secrets")}`,
      `egrep -d recurse token ${STATE_ROOT}`,
      `grep -d rec token ${STATE_ROOT}`,
      `grep -r token {${STATE_ROOT},/tmp/x}`,
      `rg token ${STATE_ROOT}`,
      `rg -g '*.json' token ${ABOVE}`,
      `ag token ${STATE_ROOT}`,
      `sudo grep -r token ${STATE_ROOT}`,
      `bash -c "grep -r token ${STATE_ROOT}"`,
    ])
      expect(bash(command), command).toBe("deny");
  });

  it("is refused when the working directory is the root and no path is given", () => {
    expect(bash("grep -r token", ABOVE)).toBe("deny");
    expect(bash("rg token", STATE_ROOT)).toBe("deny");
    expect(grep({ pattern: "token" }, ABOVE)).toBe("deny");
  });

  // With no path the root is the working directory, whatever options stand on
  // the line.
  it.each([
    "grep -rn --include=*.json token",
    "grep -rn --include='*.json' token",
    "grep -rn --exclude-dir='node_modules' token",
    "grep -r -f words.txt",
    "grep '-r' token .",
    "rg -g '*.json' token",
    "rg --glob='*.json' token",
    "rg --color never token",
  ])("is refused with options and no path: %s", (command) => {
    expect(bash(command, ABOVE)).toBe("deny");
    expect(bash(command)).toBe("allow");
  });

  it("is refused for the Grep tool rooted at the state root or above", () => {
    expect(grep({ pattern: "token", path: STATE_ROOT })).toBe("deny");
    expect(grep({ pattern: "token", path: ABOVE, glob: "*.json" })).toBe(
      "deny",
    );
  });
});

describe("what stays allowed", () => {
  it("a search that excludes secrets/", () => {
    expect(bash(`grep -r --exclude-dir=secrets token ${STATE_ROOT}`)).toBe(
      "allow",
    );
    expect(bash(`grep -rn --exclude-dir secrets token ${ABOVE}`)).toBe("allow");
    // A glob with a / inside counts from the working directory of rg.
    expect(bash("rg -g '!secrets/**' token", STATE_ROOT)).toBe("allow");
    expect(bash(`rg -g '!${NAME}/secrets/**' token`, ABOVE)).toBe("allow");
    expect(bash(`rg -g '!secrets' token ${STATE_ROOT}`)).toBe("allow");
    expect(bash(`rg -g '!**/secrets/**' token ${STATE_ROOT}`)).toBe("allow");
    expect(bash(`rg --glob='!**/secrets/**' token ${ABOVE}`)).toBe("allow");
    expect(bash(`ag --ignore-dir secrets token ${STATE_ROOT}`)).toBe("allow");
    expect(
      grep({ pattern: "token", path: ABOVE, glob: "!**/secrets/**" }),
    ).toBe("allow");
    // The Grep tool's glob counts from its path.
    expect(
      grep({ pattern: "token", path: STATE_ROOT, glob: "!secrets/**" }),
    ).toBe("allow");
  });

  it("a search beside the store or below it elsewhere, and a plain grep of one file", () => {
    expect(bash(`grep -r token ${join(STATE_ROOT, "logs")}`)).toBe("allow");
    expect(bash(`grep -r token ${OUTSIDE}`)).toBe("allow");
    expect(bash("grep -r token .")).toBe("allow");
    expect(bash("rg token")).toBe("allow");
    expect(bash(`grep token ${join(STATE_ROOT, "agents.json")}`)).toBe("allow");
    // Not recursive: grep reads only the named file.
    expect(bash(`grep -n token ${ABOVE}/notes.txt`)).toBe("allow");
    expect(bash(`grep -e r token ${ABOVE}/notes.txt`)).toBe("allow");
    expect(grep({ pattern: "token" })).toBe("allow");
    expect(grep({ pattern: "token", path: join(STATE_ROOT, "logs") })).toBe(
      "allow",
    );
  });
});

describe("an exclusion that does not cover the store", () => {
  it.each([
    ["rg -g '!secrets/**' token STATE", OUTSIDE],
    ["rg '-g!secrets/**' token STATE", OUTSIDE],
    ["rg --glob='!secrets/**' token ABOVE", OUTSIDE],
    ["rg -g '!/secrets' token STATE", OUTSIDE],
    ["rg -g '!STATE/secrets/**' token STATE", OUTSIDE],
    // The last glob that matches a file decides.
    ["rg -g '!**/secrets/**' -g '*.json' token STATE", OUTSIDE],
    ["rg -g '!**/secrets/**' -g '*.[j]son' token STATE", OUTSIDE],
    // rg matches a root above its folder as written: ../secrets/x.
    ["rg -g '!secrets/**' token ../NAME", "STATE"],
    ["rg -g '!NAME/secrets/**' token NAME//", "ABOVE"],
    ["rg -g '!NAME/secrets/**' token NAME/.", "ABOVE"],
    ["rg -g '!NAME/secrets/**' token ABOVE/work/../NAME", "ABOVE"],
    // rg reads each --iglob after every --glob, in any case.
    ["rg --iglob '*.JSON' -g '!**/secrets/**' token STATE", OUTSIDE],
    [
      "rg --glob-case-insensitive -g '!**/secrets/**' -g '*.JSON' token STATE",
      OUTSIDE,
    ],
    ["rg -g '!**/secrets/**' -g '*.{json}' token STATE", OUTSIDE],
    // The store holds more than one kind of file.
    ["rg -g '!*.json' -g '!*.key' token STATE", OUTSIDE],
    ["git grep --no-index token -- . ':!*.json' ':!*.key'", "STATE"],
    ["git grep --no-index token -- . ':!secrets/users' ':!*.key'", "STATE"],
    // Neither does a glob of the length of a name, or of one level.
    ["rg -g '!???' token STATE", OUTSIDE],
    ["rg -g '!????' token STATE", OUTSIDE],
    ["rg -g '!**/secrets/*/**' token STATE", OUTSIDE],
    ["git grep --no-index token -- . ':!secrets/*/*'", "STATE"],
    // An include after the exclusion brings back a file, whatever its name.
    ["rg -g '!**/secrets/**' -g '*.env' token STATE", OUTSIDE],
    ["rg -g '!**/secrets/**' -g 'x*' token STATE", OUTSIDE],
    ["rg -g '!**/secrets/**' -g 'NAME/secrets/x.env' token", "ABOVE"],
    ["rg -g '!secrets/**' --iglob 'SECRETS/x.env' token", "STATE"],
    ["rg -g '!*' -g '/x.env' token", "STATE/secrets"],
    // bash reads an unquoted brace, grep reads none.
    ["grep -r '--exclude-dir={secrets,b}' token ABOVE", OUTSIDE],
    // The pattern of -e.
    ["grep -r -e --exclude-dir=secrets -e token ABOVE", OUTSIDE],
    // grep and diff compare a folder's own name; diff keeps a last slash.
    ["grep -r --exclude-dir=NAME/secrets token ABOVE", OUTSIDE],
    ["diff -r -x secrets/ STATE /tmp/x", OUTSIDE],
  ])("is refused: %s (in %s)", (command, cwd) => {
    expect(bash(place(command), place(cwd))).toBe("deny");
  });

  it.each([
    // The exclusion is the last glob rg reads.
    "rg -g '*.json' -g '!**/secrets/**' token STATE",
    "rg --iglob '!**/secrets/**' -g '*.json' token STATE",
    "grep -r --exclude-dir={secrets,b} token ABOVE",
    // rg does not enter the folder, so no include brings back a file in it.
    "rg -g '!secrets' -g '*.env' token STATE",
    "rg -g '!**/secrets' -g '**/secrets/**' token STATE",
  ])("is no reason to refuse one that does: %s", (command) => {
    expect(bash(place(command))).toBe("allow");
  });

  it("covers it when the include after it is of another folder", () => {
    expect(bash("rg -g '!**/secrets/**' -g 'src/**' token", STATE_ROOT)).toBe(
      "allow",
    );
  });

  it("is refused for the Grep tool with a path above the state root", () => {
    expect(grep({ pattern: "token", path: ABOVE, glob: "!secrets/**" })).toBe(
      "deny",
    );
  });
});

// diff -r, git diff --no-index and git grep read a tree too (task 0400a9a8).
describe("diff and git searches of the secret store", () => {
  // The reason paragraph, without the echoed target.
  const reason = (command: string, cwd = OUTSIDE) => {
    const result = evaluateProposedAction({ kind: "shell", command }, { cwd });
    return result.decision === "deny" ? result.reason.split("\n\n")[1] : "";
  };
  const search = reason(`grep -r token ${STATE_ROOT}`);
  const procSearch = reason("grep -r token /proc");
  const row = (command: string, cwd = OUTSIDE): [string, string] => [
    command,
    cwd,
  ];

  it.each([
    row("diff -r STATE /tmp/x"),
    row("diff /tmp/x ABOVE -r"),
    row("diff --recursive ABOVE /tmp/x"),
    row("diff --rec ABOVE /tmp/x"),
    row("diff -Nur ABOVE /tmp/x"),
    row("diff -rx node_modules ABOVE /tmp/x"),
    row("diff -r . /tmp/x", "ABOVE"),
    row("git diff --no-index STATE /tmp/x"),
    row("git diff --no-index . /tmp/x", "ABOVE"),
    row("git -C ABOVE diff --no-index . /tmp/x"),
    row("git grep --no-index token -- STATE"),
    row("git grep --no-index token ABOVE"),
    row("git grep --no-index token -- ~/.isomux"),
    row("git grep --no-ind token -- STATE"),
    row("git grep --untracked token -- STATE"),
    // Plain git grep: a path the line names.
    row("git grep token -- STATE"),
    // With no path the root is the working directory.
    row("git grep --no-index token", "ABOVE"),
    row("git grep --no-index -e token", "ABOVE"),
    row("git grep --no-index token -- ':!docs'", "ABOVE"),
    row("git -C ABOVE grep --no-index token"),
    row("git -C ABOVE -C NAME grep --no-index token"),
    // A pathspec's * crosses /, so the root is its literal folder.
    row("git grep --no-index token -- '*.json'", "ABOVE"),
    row("git grep --no-index token -- ':(glob)**/*.json'", "ABOVE"),
    row("git grep --no-index token -- 'NAME/*.json'", "ABOVE"),
  ])("refuses a search: %s (in %s)", (command, cwd) => {
    expect(search).not.toBe("");
    expect(reason(place(command), place(cwd))).toBe(search);
  });

  it.each([
    // diff -x is compared with each file's own name.
    row("diff -r -x NAME/secrets ABOVE /tmp/x"),
    // -x is diff's exclusion, not git grep's or git diff's.
    row("git diff --no-index STATE /tmp/x --exclude=secrets"),
    // A git exclusion counts from the working directory.
    row("git grep --no-index token -- ':!secrets'", "ABOVE"),
    row("git grep --no-index token -- ':!*/secrets/*'", "STATE"),
    row("git grep --no-index token -- ':(exclude,glob)*/secrets'", "STATE"),
    // With glob, * stops at a slash.
    row("git grep --no-index token -- ':(exclude,glob)*secrets/*'", "ABOVE"),
    row("git -C ABOVE grep --no-index token -- ':!secrets'", "STATE"),
    row(
      `read D; git -C "$D" grep --no-index token -- STATE ':!secrets'`,
      "STATE",
    ),
  ])(
    "refuses an exclusion that misses the store: %s (in %s)",
    (command, cwd) => {
      expect(reason(place(command), place(cwd))).toBe(search);
    },
  );

  it.each([
    row("diff -r -x secrets STATE /tmp/x"),
    row("diff -rx secrets ABOVE /tmp/x"),
    row("diff -r --exclude secrets ABOVE /tmp/x"),
    row("diff -r --exclude=secrets ABOVE /tmp/x"),
    row("git grep --no-index token -- ':!*secrets/*'", "ABOVE"),
    row("git grep --no-index token -- ':!*secrets/*'", "STATE"),
    row("git grep --no-index token -- STATE ':^*secrets/*'", "ABOVE"),
    row("git grep --no-index token -- ':(exclude,glob)**/secrets/**'", "ABOVE"),
    row("git grep --no-index token -- ':(exclude)NAME/secrets'", "ABOVE"),
    row("git grep --no-index token -- . ':!NAME'", "ABOVE"),
    row("git grep --no-index token -- ':!secrets'", "STATE"),
  ])(
    "allows an exclusion that covers the store: %s (in %s)",
    (command, cwd) => {
      expect(bash(place(command), place(cwd))).toBe("allow");
    },
  );

  it.each([
    row("diff -r a b"),
    row("diff -r STATE/logs /tmp/x"),
    // Not recursive: the files at the top of the folder.
    row("diff ABOVE /tmp/x"),
    row("diff -x r ABOVE /tmp/x"),
    row("git grep --no-index token"),
    row("git grep --no-index token -- 'docs/*.md'", "ABOVE"),
    row("git diff STATE"),
    // Plain git grep reads the repo it is in.
    row("git grep token", "ABOVE"),
    row("git grep token", "STATE"),
    row("git grep -e token", "STATE"),
    row("git grep -etoken", "STATE"),
    row("git grep token -- '*.ts'", "ABOVE"),
    row("cd ABOVE; git grep token -- '*.ts'"),
    // After -- it is a path, and after -e the pattern.
    row("git grep token -- --no-index", "ABOVE"),
    row("git grep -e --no-index", "ABOVE"),
  ])(
    "allows a line that does not search the store: %s (in %s)",
    (command, cwd) => {
      expect(bash(place(command), place(cwd))).toBe("allow");
    },
  );

  // The line may move git to another folder first. A cd can also fail, so
  // the folder it starts in counts too.
  it.each([
    row("cd STATE; git grep --no-index x -- . ':!NAME'"),
    row("cd STATE; git grep --no-index x -- ':!NAME'"),
    row("cd STATE; git grep --no-index x -- secrets/x ':!NAME'"),
    row("cd STATE; git grep --no-index x -- user-env ':!secrets'"),
    row("cd STATE; git grep --no-index x -- ABOVE ':!NAME'", "ABOVE"),
    row("env -C STATE git grep --no-index x -- STATE ':!NAME'", "ABOVE"),
    row("cd ABOVE; git grep --no-index x -- . ':!secrets'"),
    row("cd ABOVE; git grep --no-index x -- . ':!secrets'", "STATE"),
    row("cd ABOVE; git grep --no-index x -- ':!secrets'", "STATE"),
    row("cd ..; git grep --no-index x -- ':!secrets'", "STATE"),
    row("pushd ABOVE; git grep --no-index x -- ':!secrets'", "STATE"),
    // A folder the check does not know: no exclusion counts.
    row(`cd "$D"; git grep --no-index x -- . ':!secrets'`, "STATE"),
    // The top of a repo in /tmp.
    row("cd /tmp; git grep --no-index x -- :/ ':!secrets'", "STATE"),
    row("cd /srv/x; git grep --no-index x -- :/ ':!secrets'", "STATE"),
    row("cd ABOVE || cd STATE; git grep --no-index x -- . ':!NAME'"),
  ])("refuses an exclusion after a move: %s (in %s)", (command, cwd) => {
    expect(bash(place(command), place(cwd))).toBe("deny");
  });

  it.each([
    row("cd ABOVE; git grep --no-index x -- . ':!*secrets/*'"),
    row("cd STATE; git grep --no-index x -- . ':!secrets'"),
    row("cd STATE; git grep --no-index x -- STATE/logs ':!old'"),
  ])("allows an exclusion that holds after a move: %s", (command, cwd) => {
    expect(bash(place(command), place(cwd))).toBe("allow");
  });

  // In a repo, a pathspec counts from git's folder and :/ from the top of the
  // repo, which can be any folder above.
  it.each([
    row("git grep --untracked x -- ABOVE ':!*secrets/*'", "ABOVE/work"),
    row("git grep --untracked x -- STATE ':!**/secrets/**'"),
    row("git grep --untracked x -- ':!/secrets'", "STATE"),
    row("git grep --no-index x -- . ':(top,exclude)secrets'", "STATE"),
    // The exclusion is read as a file name.
    row(
      "git --literal-pathspecs grep --no-index x -- . ':!*secrets/*'",
      "ABOVE",
    ),
    // A lone : is no pathspec: git reads all of the folder.
    row("git grep --no-index x -- :", "ABOVE"),
  ])(
    "refuses a pathspec that reaches the store: %s (in %s)",
    (command, cwd) => {
      expect(reason(place(command), place(cwd))).toBe(search);
    },
  );

  // The folder of git -C itself is refused as a write target, as it is for
  // git status, so the reason shows which check spoke.
  it("counts an exclusion from the folder of git -C", () => {
    const folder = reason(place("git -C ABOVE status"));
    expect(folder).not.toBe("");
    expect(folder).not.toBe(search);
    const command = "git -C ABOVE grep --no-index token -- ':!NAME/secrets'";
    expect(reason(place(command))).toBe(folder);
  });

  it("refuses a search of /proc as grep -r does", () => {
    expect(procSearch).not.toBe("");
    expect(reason("diff -r /proc/1 /tmp/x")).toBe(procSearch);
    expect(reason("git diff --no-index /proc/1 /tmp/x")).toBe(procSearch);
    expect(reason("git grep --no-index token", "/proc")).toBe(procSearch);
  });

  // An agent runs the line again with an exclusion the refusal names.
  it("names only exclusions that the check accepts", () => {
    const result = evaluateProposedAction(
      { kind: "shell", command: `rg token ${STATE_ROOT}` },
      { cwd: OUTSIDE },
    );
    const text = result.decision === "deny" ? result.reason : "";
    const named = (pattern: RegExp) => pattern.exec(text)?.[1] ?? "none";
    const lines = [
      `grep -r ${named(/grep (--exclude-dir=\S*\w)/)} token ${ABOVE}`,
      `rg ${named(/rg (-g '[^']+')/)} token ${ABOVE}`,
      `diff -r ${named(/diff (?:-r )?(-x [\w'*]+)/)} ${ABOVE} /tmp/x`,
    ];
    for (const line of lines) expect(bash(line), line).toBe("allow");
    const pathspec = named(/('?:!\S+')/);
    for (const cwd of [ABOVE, STATE_ROOT])
      expect(bash(`git grep --no-index token -- ${pathspec}`, cwd), cwd).toBe(
        "allow",
      );
  });
});
