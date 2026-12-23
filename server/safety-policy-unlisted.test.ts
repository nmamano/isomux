// A program the hook does not know counts as one that can write (task
// 024ad5ad). A short list of programs only reads; any other program with
// no grammar of its own may write each literal operand, and a word the hook
// cannot read is refused before its options end. Each refusal of a word
// shows a fix that the hook allows. A script's data words (python, node,
// bun, deno, ruby) pass as bash's do. The runners ifne, lckdo, zrun, pee and
// mispipe run a command the hook checks. These commands are classified
// only; none of them run.

import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "fs";
import { homedir, tmpdir } from "os";
import { dirname, join } from "path";
import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction, type PolicyContext } from "./safety-policy.ts";

const home = homedir();
// A project folder: no protected path is in it or above it.
const repo = mkdtempSync(join(tmpdir(), "safety-unlisted-"));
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

// The reason paragraph of a denial.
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

describe("a program off the read list may write each literal operand", () => {
  // Each row is allowed on main: the program was not known as a writer.
  it.each([
    // The task's lines and the corpus shapes.
    ["ffmpeg -i /tmp/t-x/v.mp4 ~/.isomux/o.png", atRepo],
    ["cd ~/.isomux && git log", atRepo],
    ["cd ~/.isomux/apps && prettier --check x.ts", atRepo],
    // Each place of an operand: a plain one, after --, the value of a
    // literal --opt=VALUE and of NAME=VALUE (bash expands ~ there).
    ["prog ~/.isomux/x", atRepo],
    ["prog -- ~/.isomux/x", atRepo],
    ["prog --out=.isomux/x", atHome],
    ["prog x=~/.isomux/y", atRepo],
    ["prog .isomux/x", atHome],
    [".venv/bin/tool .isomux/x", atHome],
    // The command name from a variable the line sets.
    ["C=ffmpeg; $C -i a.mp4 ~/.isomux/o.png", atRepo],
    // Inside a runner the hook knows, and under find -exec.
    ["timeout 5 prog ~/.isomux/x", atRepo],
    ["find . -exec prog ~/.isomux/x \\;", atRepo],
  ] as [string, PolicyContext][])(
    "refuses %s as a write to office state",
    (command, context) => {
      expect(reason(command, context)).toContain(stateRoot);
    },
  );

  it.each([
    // An absolute path to the state root.
    `prog ${STATE_ROOT}/x`,
    `prog --out=${STATE_ROOT}/x`,
    // A glob, as an operand and after --.
    "prog ~/.isom*",
    "prog -- ~/.isom*/x",
    // Known text first, an unknown rest: the known text is checked as a
    // glob, everything below it.
    'prog ~/.isomux/"$f"',
    'read f; prog ~/.isom"$f"',
    'read f; prog -- ~/"$f"',
  ])("refuses %s", (command) => {
    expect(decide(command).decision).toBe("deny");
  });

  it.each([
    // Relative operands in a folder the hook does not know: the program may
    // write nothing, and git status is not a path.
    'read W; cd "$W" && git status',
    'read W; cd "$W" && prog x/y',
    // An input of ffmpeg and ffprobe only reads (an ffprobe operand too:
    // safety-policy-unlisted-fixes.test.ts).
    "ffmpeg -i ~/.isomux/apps/data/v.mp4 o.png",
    "ffprobe -i ~/.isomux/apps/data/v.mp4",
    // Unprotected literals.
    "ffmpeg -y -i /tmp/t-x/in.mp4 -vf scale=640:-1 /tmp/t-x/out.mp4",
    "gh pr view 12 --json title",
    "git log --oneline -5",
    `prog --out=${repo}/x src/a.ts`,
    "prog ~/nil/x",
    'read f; prog -- ~/nil/"$f"',
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  // A relative operand under an unknown folder that names a .isomux
  // segment is refused all the same.
  it.each([
    'read W; cd "$W" && prog x/.isomux/y',
    'read W; cd "$W" && prog .isomux',
    'read W; cd "$W" && prog --out=.isomux/y',
  ])("refuses %s", (command) => {
    expect(decide(command).decision).toBe("deny");
  });

  // A literal operand that is a folder above office state: the program may
  // write the tree below it.
  it.each([
    ["prog ~", atRepo],
    ["prog /", atRepo],
    ["prog .", atHome],
    ["cd ~ && prog .", atRepo],
    ["prog -d ~/", atRepo],
    ["cd ~/.isomux/.. && prog .", atRepo],
    ["git checkout -- .", atHome],
  ] as [string, PolicyContext][])(
    "refuses %s as a tree above office state",
    (command, context) => {
      expect(decide(command, context).decision).toBe("deny");
    },
  );

  it.each([
    "prog ~/nil",
    "cd ~/nil && prog .",
    "prog .",
    // bash keeps ~ as written after --opt=.
    "prog --dir=~/",
    // A read-only program reads the tree.
    "du -sh ~",
    "ls /",
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  // A refusal of a folder names the word that holds office state.
  it("names the folder operand it refuses", () => {
    const lines = denial("prog ~/../nil/..")
      .reason.split("\n")
      .filter((line) => !line.startsWith("Command:"));
    expect(lines.some((line) => line.includes("~/../nil/.."))).toBe(true);
  });

  // A word with known text first and an unknown rest is checked by its
  // known text, with ~ too, and with known text after the unknown part.
  // (The tests' state root is below /tmp.)
  it.each([
    'read f; prog -- /tmp/t-x/"$f"',
    'read f; prog /tmp/t-x/"$f"',
    'read f; ffmpeg -i a.mp4 /tmp/t-x/"$f".png',
    'read f; prog a/"$f".png',
    'read f; prog ./"$f".png',
    `read f; prog -- ${repo}/"$f"`,
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  // The value of --opt= and NAME= is a write target when its rest is
  // unknown too.
  it.each([
    [`read x; prog --out=${dirname(STATE_ROOT)}/"$x"`, atRepo],
    [`read x; prog x=${dirname(STATE_ROOT)}/"$x"`, atRepo],
    [`read x; cd ${dirname(STATE_ROOT)} && prog --out="$x"`, atRepo],
    ['read x; prog --out="$x"', atHome],
    ['read x; prog x="$x"', atHome],
  ] as [string, PolicyContext][])("refuses %s", (command, context) => {
    expect(decide(command, context).decision).toBe("deny");
  });

  it.each(['read x; prog --out="$x"', `read x; prog --out=${repo}/"$x"`])(
    "allows %s",
    (command) => {
      expect(decide(command).decision).toBe("allow");
    },
  );

  // A short option with its value in the same word.
  it.each([`prog -o${STATE_ROOT}/x`, `prog -vo${STATE_ROOT}/x`])(
    "refuses %s",
    (command) => {
      expect(decide(command).decision).toBe("deny");
    },
  );

  it("allows a short option's value outside office state", () => {
    expect(decide("prog -o/tmp/t-x/a").decision).toBe("allow");
  });

  // $PWD and $(pwd) hold the shell folder, where the check knows it.
  it.each([
    "cd /tmp/t-x && docker run -v $PWD/a:/a img",
    'docker run -v "$(pwd)/a:/a" img',
    'docker run -v "$(pwd)":/w img',
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  it("refuses $(pwd) where the shell folder holds office state", () => {
    expect(decide('docker run -v "$(pwd)" img', atHome).decision).toBe("deny");
  });

  // An unknown operand after -- may name any file in the shell folder.
  it("checks an unknown operand after -- below the shell folder", () => {
    expect(decide('read f; cd ~/.isomux/agents && prog -- "$f"').decision).toBe(
      "deny",
    );
    expect(decide('read f; cd ~ && prog -- "$f"').decision).toBe("deny");
    expect(decide(`read f; cd ${repo} && prog -- "$f"`).decision).toBe("allow");
    // Command output whose text names office state.
    expect(decide('prog -- "$(ls ~/.isomux)"').decision).toBe("deny");
    expect(decide('prog -- "$(ls /tmp/t-x)"').decision).toBe("allow");
  });

  // The refusal adds how to only read the file to the known writer's
  // refusal, and that way passes.
  it("shows how to read the file instead", () => {
    const lines = (command: string) =>
      denial(command)
        .reason.split("\n")
        .filter((line) => line && !line.startsWith("Command:"));
    const unlisted = lines("prog ~/.isomux/x.mp4");
    const writer = lines("touch ~/.isomux/x.mp4");
    for (const line of writer) expect(unlisted).toContain(line);
    expect(unlisted.length).toBeGreaterThan(writer.length);
    expect(decide("cat ~/.isomux/x.mp4 | prog -").decision).toBe("allow");
    expect(decide("cp ~/.isomux/x.mp4 /tmp/t-x/v.mp4").decision).toBe("allow");
  });
});

describe("a word the hook cannot read, in a program off the read list", () => {
  // Each row: the refused line and the fixed line it shows, which passes.
  it.each([
    [
      "prettier --write $(git diff --name-only)",
      "prettier --write -- $(git diff --name-only)",
    ],
    [
      "bunx prettier --check $(git diff --name-only main)",
      "bunx prettier --check -- $(git diff --name-only main)",
    ],
    // A list stays unquoted after --: each file is its own operand.
    ["bun test $(cat files.txt)", "bun test -- $(cat files.txt)"],
    ['read f; prog "$f"', 'read f; prog -- "$f"'],
    ["prog *.ts", "prog -- *.ts"],
    // git ends its options with --end-of-options: -- starts pathspecs.
    [
      "git log --oneline $(git merge-base main HEAD)..HEAD",
      "git log --oneline --end-of-options $(git merge-base main HEAD)..HEAD",
    ],
    [
      'read base; git diff "$base"..HEAD -- src',
      'read base; git diff --end-of-options "$base"..HEAD -- src',
    ],
    ['read c; git show "$c"', 'read c; git show --end-of-options "$c"'],
    [
      'git -C "$W" log $(git merge-base main HEAD)..HEAD',
      'git -C "$W" log --end-of-options $(git merge-base main HEAD)..HEAD',
    ],
    // After a long option without =, the joined form comes first.
    [
      "gh run list --commit $(git rev-parse HEAD)",
      'gh run list --commit="$(git rev-parse HEAD)"',
    ],
  ])("refuses %s and shows %s", (command, fixed) => {
    expect(fixOf(command)).toBe(fixed);
  });

  it("shows the -- line second after a long option", () => {
    const shown = denial("gh run list --commit $(git rev-parse HEAD)").reason;
    const dash = "gh run list --commit -- $(git rev-parse HEAD)";
    expect(shown).toContain(dash);
    expect(decide(dash).decision).toBe("allow");
  });

  // No fix line where neither -- nor a join keeps the meaning: a short
  // option's value of a program with no table of its options, and a git
  // command that does not take --end-of-options as an end of options.
  // (ffmpeg -ss and git rev-parse: safety-policy-unlisted-fixes.test.ts.)
  it.each(["prog -o $(x) a", 'read b; git checkout "$b"'])(
    "refuses %s with no fixed line",
    (command) => {
      expect(fixOf(command)).toBeUndefined();
    },
  );

  // A git name is no file: the advice for it does not suggest ./.
  it("does not suggest a path prefix for a git name", () => {
    const lines = denial('read b; git checkout "$b"')
      .reason.split("\n")
      .filter((line) => !line.startsWith("Command:"));
    expect(lines.some((line) => line.includes("./"))).toBe(false);
  });

  // An option's value that only reads or is text is still one word: bash
  // splits it unquoted, and the fix quotes it.
  it.each([
    ["read x; ffmpeg -i $x o.mp4", 'read x; ffmpeg -i "$x" o.mp4'],
    ["read W; git -C $W status", 'read W; git -C "$W" status'],
    ["read m; git commit -m $m", 'read m; git commit -m "$m"'],
  ])("refuses %s and shows %s", (command, fixed) => {
    expect(fixOf(command)).toBe(fixed);
  });

  // A message option's value is text: no option, no target.
  it.each([
    "git commit -m \"$(cat <<'EOF'\nFix the check.\n\nCo-Authored-By: A <a@example.com>\nEOF\n)\"",
    'read m; git commit -am "$m"',
    'read m; git tag -a v1 -m "$m"',
    'read t; gh pr create --title "$t" --body "$(cat x)"',
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  it("refuses a target after a message", () => {
    expect(reason('read m; git commit -m "$m" -- ~/.isomux/x')).toContain(
      stateRoot,
    );
  });

  // The advice for an option's value: known text first passes.
  it("allows the value with known text first", () => {
    expect(decide('read t; ffmpeg -ss ./"$t" -i a.mp4 o.mp4').decision).toBe(
      "allow",
    );
    expect(decide('read x; prog -o ./"$x" a').decision).toBe("allow");
  });

  it.each([
    // Words after an end of options.
    'read a b; git log --end-of-options "$a" "$b"',
    // git's global value options take the next word as a value.
    'read W; git -C "$W" status',
    'read W; git -C "$W" status --short',
    // Known text first.
    'read f; prog ./"$f"',
    'read v; prog x="$v"',
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  it.each([
    // The script word can move: refused as any unknown word.
    'read S; python3 "$S" x',
    "node $(x) s.js",
    // An interpreter's own option before the script.
    'read o; python3 -X "$o" x.py',
  ])("refuses %s before the script", (command) => {
    expect(decide(command).decision).toBe("deny");
  });
});

describe("a function the line defines", () => {
  // A call of a function the line has defined by then passes its words to
  // the body, which the check reads: they are data.
  it.each([
    'g(){ wc -l "$1"; }; g ~/.isomux/x',
    'read p; g(){ grep -n "$2" "$1"; }; g src/a.ts "$p"',
    'g() { wc -l "$1"; }\ng ~/.isomux/x',
    "g() ( :; ); g ~/.isomux/x",
    "function g() { :; }; g ~/.isomux/x",
    'B(){ :; }; R=$(B \'{"a":"b/c"}\')',
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  // Each row runs the program, not a function: the definition comes later,
  // may not run, is removed, is only text, or the call goes through a
  // program that runs programs.
  it.each([
    "prog ~/.isomux/x; prog(){ :; }",
    "false && prog(){ :; }; prog ~/.isomux/x",
    "prog(){ :; }; unset -f prog; prog ~/.isomux/x",
    'prog(){ command prog "$@"; }; prog ~/.isomux/x',
    "prog(){ :; }; command prog ~/.isomux/x",
    "alias prog=:; prog ~/.isomux/x",
    "A=(prog x); prog ~/.isomux/x",
    'echo "see prog()"; prog ~/.isomux/x',
    "g(){ :; }; sudo g ~/.isomux/x",
    "g(){ :; }; echo a | xargs g ~/.isomux/x",
    "g(){ :; }; find . -exec g ~/.isomux/x \\;",
    "g(){ :; }; env g ~/.isomux/x",
    "g(){ :; }; bash -c 'g ~/.isomux/x'",
    // The body ends inside a pipeline; eval may remove the function; a
    // runner's name defined as a function still runs its command.
    "g(){ { :; }; } | x; g ~/.isomux/x",
    "function g { { :; }; } | x; g ~/.isomux/x",
    "g(){ :; }; eval 'unset -f g'; g ~/.isomux/x",
    "timeout(){ :; }; timeout 5 prog ~/.isomux/x",
    // Each spelling of unset, eval and source that bash runs.
    "g(){ :; }; builtin unset -f g; g ~/.isomux/x",
    "g(){ :; }; command unset -f g; g ~/.isomux/x",
    "g(){ :; }; time unset -f g; g ~/.isomux/x",
    'g(){ :; }; "unset" -f g; g ~/.isomux/x',
    "g(){ :; }; \\unset -f g; g ~/.isomux/x",
    "g(){ :; }; u\\nset -f g; g ~/.isomux/x",
    "g(){ :; }; \"eval\" 'unset -f g'; g ~/.isomux/x",
    "g(){ :; }; builtin eval 'unset -f g'; g ~/.isomux/x",
    "g(){ :; }; command source /tmp/t-x/u.sh; g ~/.isomux/x",
    'g(){ :; }; "." /tmp/t-x/u.sh; g ~/.isomux/x',
  ])("refuses %s", (command) => {
    expect(decide(command).decision).toBe("deny");
  });
});

describe("a function the line defines after the call's text", () => {
  // bash runs a body only at the call, so a body may call a function that
  // is defined after it, and itself (task 0c9ee4d8).
  it.each([
    `a(){ b "$1" "$2"; }; b(){ grep "$1" "$2"; }; a 'ab' '*.ts'`,
    `a(){ b "$1"; }; b(){ c "$1"; }; c(){ grep "$1" x.ts; }; a ab`,
    `function a { b "$1"; }; echo hi; function b { grep "$1" x.ts; }; a ab`,
    'walk(){ for f in "$1"/*; do walk "$f"; done; }; walk src',
    'a(){ b "$1"; }; b(){ a "$1"; }; a ab',
    [
      "set -euo pipefail",
      "# main runs each step",
      "main() {",
      '  step "$1"',
      "}",
      "# step is called by main",
      "step() {",
      '  grep -n "$1" x.ts',
      "}",
      'main "$@"',
    ].join("\n"),
    "a(){ b ~/.isomux/x; }; b(){ :; }; for i in 1 2; do a; done",
    "function a { b ~/.isomux/x; }; b(){ :; }; a",
    "a(){ b ~/.isomux/x; }; echo start; b(){ :; }; a",
    // An assignment is no option of export, so it exports no function.
    "export A=$x; a(){ b ~/.isomux/x; }; b(){ :; }; a",
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  // The function a may run before b is defined, so its b may be a program.
  // With b defined first the same line is allowed: only the order refuses.
  const early = "a(){ b ~/.isomux/x; }";
  it.each([
    `${early}; a; b(){ :; }`,
    "function a { b ~/.isomux/x; }; a; b(){ :; }",
    `${early}; "a"; b(){ :; }`,
    `${early}; \\a; b(){ :; }`,
    `${early}; $'\\x61'; b(){ :; }`,
    `${early}; a & b(){ :; }`,
    `${early}; a & wait; b(){ :; }`,
    `${early}; a | cat; b(){ :; }`,
    `${early}; { a; }; b(){ :; }`,
    `${early}; for i in 1; do a; done; b(){ :; }`,
    `${early}; y=$(a); b(){ :; }`,
    `${early}; y=\`a\`; b(){ :; }`,
    `${early}; cat <<E\n$(a)\nE\nb(){ :; }`,
    `${early}; cat <<<"$(a)"; b(){ :; }`,
    `${early}; cat < <(a); b(){ :; }`,
    `${early}; echo $(( $(a) )); b(){ :; }`,
    `${early}; (( $(a) )); b(){ :; }`,
    `${early}; h(){ a; }; h; b(){ :; }`,
    `${early}; h(){ g; }; g(){ a; }; h; b(){ :; }`,
    // bash calls this function for an unknown command.
    `${early}; command_not_found_handle(){ a; }; zzz; b(){ :; }`,
    "command_not_found_handle(){ b ~/.isomux/x; }; zzz; b(){ :; }",
    // Text that bash runs as a command later.
    `${early}; PS4='$(a)'; set -x; :; b(){ :; }`,
    `aa(){ b ~/.isomux/x; }; PS4='$(a""a)'; set -x; :; b(){ :; }`,
    `${early}; n=a; z='$('"$n"')'; echo "\${z@P}"; b(){ :; }`,
    // Names that are no plain identifier, or that braces make.
    "my-a(){ b ~/.isomux/x; }; my-a; b(){ :; }",
    "aa(){ b ~/.isomux/x; }; a{a,}; b(){ :; }",
    // The definition of b may not run, or runs in a child shell.
    `${early}; false && b(){ :; }; a`,
    `${early}; (b(){ :; }); a`,
    `${early}; b(){ :; } & wait; a`,
    `${early}; if false; then\nb(){ :; }\nfi; a`,
    `${early}; for i in 1 2; do a; b(){ :; }; done`,
    // The call that gives b its values stands before the definition of b.
    `a(){ b "$1" "$2"; }; a ~/.isomux/x '*.ts'; b(){ grep "$1" "$2"; }`,
  ])("refuses %s", (command) => {
    expect(decide(command).decision).toBe("deny");
    expect(decide(`b(){ :; }; ${command}`).decision).toBe("allow");
  });

  it.each([
    // The line removes b before the call.
    `${early}; b(){ :; }; unset -f b; a`,
    `${early}; b(){ :; }; eval 'unset -f b'; a`,
    // The body of b is checked with the values the call gives.
    'a(){ b "$1"; }; b(){ rm "$1"; }; a ~/.isomux/x',
    'a(){ b "$1"; }; b(){ prog "$1"; }; a ~/.isomux/x',
    // The call goes through a program that runs programs.
    'a(){ command b "$1"; }; b(){ :; }; a ~/.isomux/x; command b ~/.isomux/x',
  ])("refuses %s", (command) => {
    expect(decide(command).decision).toBe("deny");
  });
});

describe("a function whose definition may not run", () => {
  // The list of an if, a loop or an else may not run.
  it.each([
    "if false; then\nb(){ :; }\nfi; b ~/.isomux/x",
    "if true; then :\nelse\nb(){ :; }\nfi; b ~/.isomux/x",
    "if false; then\nb(){ :; }\nelse b ~/.isomux/x; fi",
    "if false; then\nb(){ :; }\nelif b ~/.isomux/x; then :; fi",
    "while false; do :; b(){ :; }; done; b ~/.isomux/x",
    "until true; do :; b(){ :; }; done; b ~/.isomux/x",
    "for i in; do :; b(){ :; }; done; b ~/.isomux/x",
    "select i in; do :; b(){ :; }; done; b ~/.isomux/x",
    "if true; then\nif false; then\nb(){ :; }\nfi; b ~/.isomux/x\nfi",
    "time if false; then\nb(){ :; }\nfi; b ~/.isomux/x",
    "time -p while false; do :; b(){ :; }; done; b ~/.isomux/x",
    // A block inside another one, or that coproc or a brace body hides.
    "if false; then time if false; then :; fi; b(){ :; }; fi; b ~/.isomux/x",
    "coproc while false; do :; b(){ :; }; done; b ~/.isomux/x",
    "if false; then\nfor i in 1; { :; }\nb(){ :; }\nfi; b ~/.isomux/x",
    // A newline after &&, || or | does not end the list.
    "false &&\nb(){ :; }\nb ~/.isomux/x",
    "true ||\n\nb(){ :; }\nb ~/.isomux/x",
    "echo hi |\nb(){ :; }\nb ~/.isomux/x",
  ])("refuses a call after the list: %s", (command) => {
    expect(decide(command).decision).toBe("deny");
  });

  it.each([
    "if true; then\nb(){ :; }\nb ~/.isomux/x\nfi",
    "for i in 1; do :; b(){ :; }; if true; then b ~/.isomux/x; fi; done",
    "if true; then :; fi; b(){ :; }; b ~/.isomux/x",
    // Lists that end before the definition.
    "cd src && (make)\nb(){ :; }\nb ~/.isomux/x",
    "echo hi | cat\nb(){ :; }\nb ~/.isomux/x",
    "case $1 in a) if true; then :; fi;; esac; b(){ :; }; b ~/.isomux/x",
    "case $1 in a) :;; if) :;; esac; b(){ :; }; b ~/.isomux/x",
    "for i do echo; done; b(){ :; }; b ~/.isomux/x",
    "for i in 1; { :; }; b(){ :; }; b ~/.isomux/x",
    "time for i in 1; do :; done; b(){ :; }; b ~/.isomux/x",
    "coproc for i in 1; do :; done; b(){ :; }; b ~/.isomux/x",
    "function a { if true; then :; fi; }; a ~/.isomux/x",
    // Blocks after the definition do not end its list.
    "b(){ :; }; time for i in 1 2; do b ~/.isomux/x; done",
    "b(){ :; }; time -p if true; then b ~/.isomux/x; fi",
    "b(){ :; }; coproc while true; do b ~/.isomux/x; done",
    "b(){ :; }; if true; then for i in 1; do :; done; fi; b ~/.isomux/x",
    "b(){ :; }; case $1 in a) :;; fi) :;; esac; b ~/.isomux/x",
    "function a { if true; then :; fi; }; b(){ :; }; a; b ~/.isomux/x",
  ])("allows a call in the same list: %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
});

describe("a function a child shell gets", () => {
  // The child has only the exported functions: there b is a program.
  const both = "b(){ :; }; a(){ b ~/.isomux/x; }";
  it.each([
    `${both}; export -f a; bash -c a`,
    `${both}; declare -fx a; bash -c a`,
    `${both}; typeset -x -f a; bash -c a`,
    `${both}; l=a; export -f $l; bash -c a`,
    `${both}; export -f a b; export -nf b; bash -c a`,
    `${both}; x=n; export -f a b; export -f$x b; bash -c a`,
    `${both}; x=' a'; export -f$x; bash -c a`,
    // Only a function defined after set -a is exported.
    "b(){ :; }; set -a; a(){ b ~/.isomux/x; }; bash -c a",
    "b(){ :; }; set -o allexport; a(){ b ~/.isomux/x; }; bash -c a",
    "b(){ :; }; shopt -so allexport; a(){ b ~/.isomux/x; }; bash -c a",
    "a(){ b ~/.isomux/x; }; export -f a; bash -c a; b(){ :; }",
    "set -a; a(){ b ~/.isomux/x; }; bash -c a; b(){ :; }",
    // A script may call step, which no word before the definition of b names.
    "set -a; step(){ b ~/.isomux/x; }; ./run.sh; b(){ :; }; export -f b",
    // The exported body is where the check finds no definition.
    "b(){ :; }; { a(){ b ~/.isomux/x; }; }; export -f a; bash -c a",
    "b(){ :; }; set -a; { a(){ b ~/.isomux/x; }; }; bash -c a",
    "b(){ :; }; set -a; if true; then a(){ b ~/.isomux/x; }; fi; bash -c a",
  ])("refuses %s", (command) => {
    expect(decide(command).decision).toBe("deny");
  });

  it.each([
    `${both}; a`,
    `${both}; export -f a b; bash -c a`,
    `${both}; export -f b; a`,
    `${both}; set -a; X=1; set +a; a`,
    `${both}; declare -f a; a`,
    // The line does not define the exported function.
    "b(){ :; }; export -f log; b ~/.isomux/x",
    'walk(){ for f in "$1"/*; do walk "$f"; done; }; export -f walk; walk src',
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
});

describe("a script's data words", () => {
  // Each interpreter's call: the words after it are the script's data.
  const calls = [
    "python3 x.py",
    "python3.12 x.py",
    "python3 -m pytest",
    "python3 -c 'import sys'",
    "python3 -",
    "node s.js",
    "node -e 'console.log(1)'",
    "bun s.ts",
    "bun run s.ts",
    "deno run s.ts",
    "ruby s.rb",
    "ruby -e 'p 1'",
  ];
  const data = ['"$V"', "$(cat files.txt)", "--out ~/.isomux/x", "-- $V"];

  // A data word decides as it does after a bash script.
  it.each(calls.flatMap((call) => data.map((words) => [call, words])))(
    "decides %s %s as bash does",
    (call, words) => {
      const line = `read V; ${call} ${words}`;
      expect(decide(line).decision).toBe(
        decide(`read V; bash x.sh ${words}`).decision,
      );
      expect(decide(line).decision).toBe("allow");
    },
  );

  // The script word and the interpreter's option words stay operands: a
  // value option the hook does not know leaves its value as the script.
  it.each([
    "node --cpu-prof-dir ~/.isomux s.js",
    "cd ~ && node --redirect-warnings=.isomux/w s.js",
    "python3 -X pycache_prefix=~/.isomux/c x.py",
    "python3 ~/.isomux/x.py",
  ])("refuses %s", (command) => {
    expect(reason(command)).toContain(stateRoot);
  });
});

describe("the read list", () => {
  // Each read-only program: an unknown word passes as on main.
  it.each([
    "cat $(git ls-files)",
    'read d; grep -rn foo "$d"',
    "rg foo $(git ls-files)",
    'read d; ls -la "$d"',
    "wc -l $(git ls-files)",
    'read f; jq . "$f"',
    'read f; head -5 "$f"',
    'read a b; diff "$a" "$b"',
    'read f; sha256sum "$f"',
    'read v; echo "$v"',
    "read v; printf '%s\\n' \"$v\"",
    'read f; test -f "$f"',
    'read pid; kill "$pid"',
    'read n; sleep "$n"',
    "/usr/bin/cat $(git ls-files)",
    // A read-only program reads office state.
    "ls ~/.isomux",
    "zgrep foo ~/.isomux/logs/a.gz",
    "wc -l ~/.isomux/x",
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  it.each([
    // Off the list: an option writes or runs a program.
    "bat ~/.isomux/x",
    "batcat --pager 'touch ~/.isomux/x' a",
    "tree -o ~/.isomux/x",
    "base64 -o ~/.isomux/x a",
    "less -o ~/.isomux/x a",
    "history -w ~/.isomux/x",
    "enable -f ~/.isomux/x.so foo",
    // A path outside a system bin folder is not the program it is named.
    "./cat ~/.isomux/x",
    "/tmp/t-x/grep foo ~/.isomux/x",
    // rg and ag options that run a program.
    "rg --pre 'touch ~/.isomux/x' foo",
    "rg --hostname-bin='touch ~/.isomux/x' foo",
    "ag --pager 'touch ~/.isomux/x' foo",
    // compgen keeps its -C payload check.
    "compgen -C 'touch ~/.isomux/x' w",
    // zgrep runs the program GREP names.
    "GREP='touch ~/.isomux/x;' zgrep foo f.gz",
    "export GREP='touch ~/.isomux/x;'; zgrep foo f.gz",
    // hash -p binds a name to another program, as an alias does.
    "hash -p /usr/bin/tee cat; cat ~/.isomux/x",
  ])("refuses %s", (command) => {
    expect(decide(command).decision).toBe("deny");
  });

  it.each([
    "bat $(x)",
    "./cat $(x)",
    "hostname $(x)",
    // A file of rg options can hold --pre.
    "RIPGREP_CONFIG_PATH=/tmp/t-x/rc rg foo $(x)",
  ])("refuses the unknown word in %s", (command) => {
    expect(decide(command).decision).toBe("deny");
  });
});

describe("the runners", () => {
  // Each runner, with the command it runs refused alone.
  it.each([
    ["ifne touch ~/.isomux/x", "touch ~/.isomux/x"],
    ["ifne -n touch ~/.isomux/x", "touch ~/.isomux/x"],
    ['read f; ifne touch "$f"', 'read f; touch "$f"'],
    ["lckdo /tmp/t-x/l touch ~/.isomux/x", "touch ~/.isomux/x"],
    ["lckdo -w /tmp/t-x/l touch ~/.isomux/x", "touch ~/.isomux/x"],
    ["zrun touch ~/.isomux/x", "touch ~/.isomux/x"],
    ["pee cat 'touch ~/.isomux/x'", "touch ~/.isomux/x"],
    ["mispipe 'echo hi' 'tee ~/.isomux/x'", "echo hi | tee ~/.isomux/x"],
    ["find . -exec ifne touch ~/.isomux/x \\;", "touch ~/.isomux/x"],
  ])("refuses %s as the command it runs", (command, alone) => {
    expect(reason(command)).toBe(reason(alone));
  });

  it("refuses the lock file lckdo writes", () => {
    expect(reason("lckdo ~/.isomux/lock true")).toContain(stateRoot);
  });

  it.each([
    "ifne wc -l",
    "lckdo /tmp/t-x/l git status",
    "pee cat 'wc -l'",
    "mispipe 'echo hi' 'wc -l'",
    'read f; zrun wc -l "$f"',
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
});

// Task dfc2c0c9: a variable that may still hold its value from before the
// line (a loop over a word with ~, a value set after &&) has the empty
// value too. An empty value names no file, as the literal word "" does:
// it is no folder the program may write in. The other values of the same
// variable stay write targets, refused as the literal word is.
describe("an empty value of a word an unlisted program may write", () => {
  // A folder that holds the state root, as a member's home does.
  const holder = dirname(STATE_ROOT);
  const atHolder: PolicyContext = { cwd: holder, shellHome: holder };

  it.each([
    // The task's lines, with neutral paths.
    `for d in /tmp/rev-a /tmp/rev-b ~/src/site; do echo "== $d"; git -C $d log --format='%H %s' -2 2>/dev/null; done; ls ~/src/notes/bin/; sed -n 1,30p ~/src/notes/bin/push.sh | grep -E "^#|usage|Usage" | head -15`,
    `cd ~/src/game && F=assets/sounds/phew-1.mp3; ls -la "$F"; sha256sum "$F"; git status --short "$F"; git check-ignore -v "$F"; ffprobe -v error -show_entries format=duration -of csv=p=0 "$F"`,
    'F=; prog "$F"',
    'F=; prog --dir="$F"',
    "for d in ~/x; do git -C $d status; done",
  ])("allows %s", (command) => {
    // The condition: the literal empty word passes here, and the folder
    // holds the state root.
    expect(decide('prog ""', atHolder).decision).toBe("allow");
    expect(decide("prog .", atHolder).decision).toBe("deny");
    expect(decide(command, atHolder).decision).toBe("allow");
  });

  // A known value of the same variable stays a target, named by its path.
  it.each(['cd /tmp && F=~; prog "$F"', 'F=; prog "${F:-~}"'])(
    "refuses %s as the folder it names",
    (command) => {
      expect(reason(command, atHolder)).toBe(
        reason(`prog ${holder}`, atHolder),
      );
    },
  );
});

// Task c2a31e82: a loop over a glob gives each match to the program, so a
// loop value is checked as the direct glob is: allowed where the direct
// form is, and refused where the glob may name or hold the state root.
// A glob that may match a folder holding the state root is refused in the
// direct form too, as the literal folder is.
describe("a for-loop value that is a glob", () => {
  // A folder that holds the state root, as a member's home does, and a
  // glob that may match it.
  const holder = dirname(STATE_ROOT);
  const atHolder: PolicyContext = { cwd: holder, shellHome: holder };
  const holderGlob = `${holder.slice(0, -3)}*`;
  const atTmp: PolicyContext = { cwd: "/tmp" };

  it.each([
    'for f in *.pdf; do mutool show -- "$f"; done',
    'for f in ./*.pdf; do mutool show "$f"; done',
    'for f in ~/*.pdf; do mutool show "$f"; done',
  ])("allows %s", (command) => {
    // The condition: the direct glob passes in the same folder.
    expect(decide("mutool show -- *.pdf", atHolder).decision).toBe("allow");
    expect(decide(command, atHolder).decision).toBe("allow");
  });

  it.each([
    ['cd /tmp; for f in *.pdf; do mutool show "$f" trailer/Info; done', atTmp],
    ['for f in *.pdf; do mutool show "$f" trailer/Info; done', atHolder],
  ] as const)("refuses %s with a fix that passes", (command, context) => {
    // A match may be named like an option: the fix ends the options.
    expect(fixOf(command, context)).toBeDefined();
  });

  // The label keeps the temp folder out of the test name.
  it.each([
    ["*", 'for f in *; do prog -- "$f"; done', "prog -- *", atHolder],
    [
      "**/*.pdf",
      'for f in **/*.pdf; do prog -- "$f"; done',
      "prog -- **/*.pdf",
      atHolder,
    ],
    [
      "a glob that may match the holder",
      `for d in ${holderGlob}; do prog -- "$d"; done`,
      `prog -- ${holderGlob}`,
      atTmp,
    ],
  ] as const)(
    "refuses a loop over %s as the direct glob",
    (_label, command, direct, context) => {
      expect(decide(direct, context).decision).toBe("deny");
      expect(reason(command, context)).toBe(reason(direct, context));
    },
  );

  it("refuses a direct glob that may match a folder holding the state root", () => {
    expect(decide(`prog -- ${holder}`, atTmp).decision).toBe("deny");
    expect(decide(`prog -- ${holderGlob}`, atTmp).decision).toBe("deny");
  });
});

// Task c2a31e82: git reads a cluster of short options as git does: flags
// that take no value, then a value option whose value is the next word. A
// commit or tag message is then read, not written.
describe("a git cluster of short options", () => {
  const holder = dirname(STATE_ROOT);
  const atHolder: PolicyContext = { cwd: holder, shellHome: holder };
  // The message as an operand: a path the command may write.
  const operand = () => reason('git commit "a ~/.isomux b"', atHolder);

  it.each([
    'git commit -qam "a ~/.isomux \\`x\\` b"',
    'git commit -qam "a ~/.isomux b"',
    'git commit -sm "a ~/.isomux b"',
    'git commit -qm "a ~/.isomux b"',
    'git commit -am "a ~/.isomux b"',
    'git commit -vsaF "a ~/.isomux b"',
    'git tag -am "a ~/.isomux b" v1',
    'git tag -sfm "a ~/.isomux b" v1',
  ])("allows %s", (command) => {
    // The condition: the message with a plain -m passes.
    expect(decide('git commit -m "a ~/.isomux b"', atHolder).decision).toBe(
      "allow",
    );
    expect(decide(command, atHolder).decision).toBe("allow");
  });

  it.each([
    // -u takes an attached value: -uam is -u with the mode "am".
    'git commit -uam "a ~/.isomux b"',
    // -C takes the next word, a commit: the message word is an operand.
    'git commit -qC HEAD "a ~/.isomux b"',
    // A letter git commit does not know.
    'git commit -xam "a ~/.isomux b"',
    // The value is attached: the next word is an operand.
    'git commit -qamfoo "a ~/.isomux b"',
    // -n<num> takes an attached value in git tag.
    'git tag -nam "a ~/.isomux b" v1',
  ])("refuses %s, the message word an operand", (command) => {
    expect(reason(command, atHolder)).toBe(operand());
  });
});
