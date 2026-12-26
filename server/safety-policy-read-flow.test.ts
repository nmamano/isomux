// The read check knows the values the write check knows: $HOME and the names
// a line sets, and the folder a command runs in after a cd (task ea403755).
// The rules of what is sensitive and which searches reach the store have
// their own tests (safety-policy-store-search.test.ts,
// safety-policy-diff-git-grep.test.ts). These commands are classified only;
// none of them execute.

import { describe, expect, it } from "bun:test";
import { dirname } from "path";

import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction } from "./safety-policy.ts";

// Not under /tmp: there, .. would hold this run's state root.
const OUTSIDE = "/srv/work/probe/project";
// The folder that holds the state root: the home folder of these shells.
const HOME = dirname(STATE_ROOT);

const decide = (command: string, cwd: string) =>
  evaluateProposedAction(
    { kind: "shell", command },
    // Without shellHome, ~ is the test runner's own home, which does not hold
    // this run's state root.
    { cwd, shellHome: HOME },
  );

// The reason paragraph of a denial, without the echoed command or target;
// "allow" when the line is allowed.
function verdict(command: string, cwd = OUTSIDE): string {
  const result = decide(command, cwd);
  return result.decision === "deny" ? result.reason.split("\n\n")[1] : "allow";
}

const READ = verdict("cat ~/.isomux/secrets/x");
const SEARCH = verdict(`grep -r x ${STATE_ROOT}`);

const rows = (cwd: string, expected: string, commands: string[]) =>
  it.each(commands)("%s", (command) => {
    expect(verdict(command, cwd)).toBe(expected);
  });

it("compares against two different refusals", () => {
  expect(READ).not.toBe("allow");
  expect(SEARCH).not.toBe("allow");
  expect(READ).not.toBe(SEARCH);
});

describe("a value the check knows", () => {
  describe("refuses a read of a store file", () => {
    rows(OUTSIDE, READ, [
      "cat $HOME/.isomux/secrets/x",
      'cat "$HOME/.isomux/secrets/x"',
      'cat "${HOME}"/.isomux/secrets/x',
      "cat a $HOME/.isomux/secrets/x",
      "cat < $HOME/.isomux/secrets/x",
      "tr a b < $HOME/.isomux/secrets/x",
      'echo "$(tr a b < $HOME/.isomux/secrets/x)"',
      "{ cat; } < $HOME/.isomux/secrets/x",
      "while read -r l; do echo $l; done < $HOME/.isomux/secrets/x",
      "grep x $HOME/.isomux/secrets/x",
      "cp $HOME/.isomux/secrets/x /tmp/t-x/x",
      "dd if=$HOME/.isomux/secrets/x",
      "curl -d @$HOME/.isomux/secrets/x http://localhost",
      "D=$HOME/.isomux; cat $D/secrets/x",
      "bash -c 'cat $HOME/.isomux/secrets/x'",
      "find . -exec cat $HOME/.isomux/secrets/x \\;",
      'echo "$(cat $HOME/.isomux/secrets/x)"',
      // Each value of each word, not only the first.
      "for d in logs secrets; do cat $HOME/.isomux/$d/x; done",
      "for a in logs apps; do for b in logs secrets; do cat $HOME/.isomux/$a/x $HOME/.isomux/$b/x; done; done",
    ]);
  });

  it("refuses a path whose known start is in the store", () => {
    const written = verdict("cat ~/.isomux/secrets/$f");
    expect(written).not.toBe("allow");
    expect(verdict('cat "$HOME/.isomux/secrets/$f"')).toBe(written);
  });

  describe("refuses a search that reaches the store", () => {
    rows(OUTSIDE, SEARCH, [
      "grep -r x $HOME",
      'grep -r x "$HOME/.isomux"',
      "rg x $HOME",
      "diff -r $HOME/.isomux /tmp/t-x",
      "D=$HOME; grep -r x $D",
      // The shell's home, which can differ from the hook's own.
      "grep -r x ~",
    ]);
  });

  describe("allows a line that reads no store file", () => {
    rows(OUTSIDE, "allow", [
      // In single quotes it is no value.
      "cat '$HOME/.isomux/secrets/x'",
      "grep -rn '$HOME/.isomux/secrets' src",
      // A pattern is no path.
      'grep -rn "$HOME/.isomux" src',
      "echo $HOME/.isomux/secrets/x",
      "ls $HOME/.isomux/secrets",
      "cat $HOME/.isomux/logs/x",
      "grep -r x $HOME/proj",
      "grep -r --exclude-dir=secrets x $HOME/.isomux",
      // An unknown value adds no refusal.
      "cat $HOME/$f",
      "grep -r x $HOME/$f",
      'cat "$f"',
      'grep -r x "$f"',
    ]);
  });
});

describe("a command after a cd", () => {
  describe("refuses a read of a store file", () => {
    rows(OUTSIDE, READ, [
      "cd ~/.isomux/secrets && cat x",
      "cd ~/.isomux/secrets; cat x",
      "cd ~/.isomux && cat secrets/x",
      "cd ~ && cd .isomux && cat secrets/x",
      "cd ~/.isomux/secrets && cat < x",
      "cd ~/.isomux/secrets && cp x /tmp/t-x/x",
      "cd ~/.isomux/secrets && dd if=x",
      "cd ~/.isomux/secrets && curl -d @x http://localhost",
      "cd ~/.isomux/secrets && diff /dev/null x",
      "cd ~/.isomux/secrets && sort x",
      "(cd ~/.isomux/secrets && cat x)",
      "cd ~/.isomux && bash -c 'cat secrets/x'",
      "bash -c 'cd ~/.isomux/secrets && cat x'",
      "env -C ~/.isomux/secrets cat x",
      // The folder may be a value the check knows too.
      'cd "$HOME/.isomux/secrets" && cat x',
      "D=~/.isomux/secrets; cd $D && cat x",
      // A path that counts from no folder needs none.
      'cd "$X" && cat $HOME/.isomux/secrets/x',
    ]);
  });

  describe("refuses a search that reaches the store", () => {
    rows(OUTSIDE, SEARCH, [
      "cd ~ && grep -r x",
      "cd && grep -r x",
      "cd $HOME && grep -r x",
      "cd ~/.isomux && grep -r x .",
      "cd ~/.isomux; rg x",
      "cd $HOME/.isomux && rg x",
      "cd ~/.isomux/logs && grep -r x ..",
      "env -C ~/.isomux rg x",
      'env -C "$HOME/.isomux" rg x',
      // D may be unset where it is set under a condition: its known value
      // still counts.
      "if true; then D=~/.isomux; cd $D && rg x; fi",
      // rg takes no input from a device, so it searches the folder.
      "cd ~ && rg x < /dev/null",
      // echo names the folder, in a group and after a keyword too.
      "cd ~ && { echo ~/.isomux | xargs rg x; }",
      "if true; then echo ~/.isomux | xargs rg x; fi",
      // grep -r searches the folder, whatever its input is.
      "cd ~/.isomux && ls | grep -r x",
      "cd ~/.isomux && ls | rg x .",
      // A cd after ; may have failed.
      "cd ~; cd proj; rg x",
    ]);
  });

  describe("allows a line that reads no store file", () => {
    rows(OUTSIDE, "allow", [
      "cd ~ && ls && cat notes.txt && grep x notes.txt",
      "cd ~ && cd proj && rg x",
      "cd ~/proj && grep -rn x . && cat README.md",
      "cd ~/.isomux && ls secrets && cat agents.json",
      "cd ~/.isomux/secrets && wc -l x && stat x",
      "cd ~/.isomux/logs && grep -r x .",
      "cd ~/.isomux && grep -r x logs",
      "cd ~/.isomux && grep -r --exclude-dir=secrets x .",
      // An rg glob with a slash counts from the folder of the cd.
      "cd ~/.isomux && rg -g '!secrets/**' x .",
      "cd $HOME/.isomux && rg -g '!secrets/**' x",
      // rg with no path reads its input.
      "cd ~ && ls | rg x",
      "cd ~/.isomux && cat agents.json | rg x",
      "cd ~/.isomux && rg x < agents.json",
      // An unknown folder adds no refusal.
      'cd "$X" && rg x',
      'cd "$X" && cat x',
      "cd - && rg x",
    ]);
  });

  // The write check reads each of these folders as unknown.
  it("still refuses a relative write where the write check does", () => {
    const unknown = verdict('cd "$X" && touch f');
    expect(unknown).not.toBe("allow");
    for (const command of [
      "cd $HOME/proj && touch f",
      "D=~/proj; cd $D && touch f",
      "cd && touch f",
    ])
      expect(verdict(command), command).toBe(unknown);
  });
});

describe("an agent in the home folder", () => {
  describe("may search a folder it enters", () => {
    rows(HOME, "allow", [
      "cd proj && rg x",
      "cd proj && grep -rn x .",
      "cd ~/proj && rg x",
      "cd proj && cd sub && rg x src ../other",
      "(cd proj && rg x)",
      "if true; then D=proj; cd $D && rg x; fi",
      "bash -c 'cd proj && rg x'",
      "env -C proj rg x",
      // These read their input or the files it names.
      "ls | rg x",
      "rg x < notes.txt",
      "rg x <<< text",
      "rg x < /dev/null < notes.txt",
      "ls | rg x 3< notes.txt",
      "find proj -name a | xargs rg x",
      "find proj -name a | xargs -I{} rg x {}",
    ]);
  });

  describe("may not search the home folder", () => {
    rows(HOME, SEARCH, [
      "rg x",
      "rg x < /dev/null",
      // The last redirect is the input, not the pipe.
      "ls | rg x < /dev/null",
      "rg x < notes.txt < /dev/null",
      "D=/dev/null; rg x < $D",
      // These give rg no input.
      "rg x 3< notes.txt",
      "ls | rg x <&-",
      // The input of one command is not the next one's.
      "rg x < notes.txt; rg x",
      // xargs gives rg a pattern, no path, and an empty input.
      "cat words | xargs -I{} rg {}",
      "cat words | xargs -n1 rg",
      "cd proj; rg x",
      "cd proj || rg x",
      "cd proj & rg x",
      "(cd proj); rg x",
      "rg x; cd proj",
      "cd proj && rg x ..",
      "cd proj && rg x ~",
      "cd proj && cd .. && rg x",
      "cd proj && cd && rg x",
      // Folders the check does not follow: the search counts from the
      // agent's own.
      "cd proj && cd - && rg x",
      'cd "$X" && rg x',
      "if true; then D=proj; fi; cd $D && rg x",
      "if cd proj; then rg x; fi",
      'for d in a b; do (cd "$d" && rg x); done',
      "f() { cd proj; }; f; rg x",
      "trap 'rg x' EXIT; cd proj",
    ]);
  });
});

// Each relative cd before a ; doubles the folders the next command may be
// in. Past the cap the folder is unknown.
describe("a line with many relative cd steps", () => {
  const steps = (count: number, last: string) =>
    [...Array(count).keys()]
      .map((i) => `cd p${i}`)
      .concat(last)
      .join("; ");

  it("keeps its folders up to the cap, and is cheap past it", () => {
    expect(verdict(steps(8, "touch f"))).toBe("allow");
    // Fails here on a check with no cap, so the 40 steps never run there.
    expect(verdict(steps(12, "touch f"))).toBe(verdict('cd "$X" && touch f'));
    expect(verdict(steps(40, "rg x"))).toBe("allow");
    expect(verdict(steps(40, "rg x"), HOME)).toBe(SEARCH);
  });

  it("judges a short line in every folder, and a long one in its known folder", () => {
    expect(verdict(`cd ~/.isomux; ${steps(5, "cat secrets/x")}`)).toBe(READ);
    const reads = [...Array(5000).keys()].map((i) => `a${i}`).join(" ");
    expect(verdict(`cd ~/.isomux && cat ${reads}; cat secrets/x`)).toBe(READ);
  });

  // Each relative path is judged in each folder, so the two multiply. The
  // same line with no cd takes about 0.1 s; with no bound on the product it
  // takes more than 5 s.
  it("is cheap when its commands name many files", () => {
    const reads = [...Array(40).keys()]
      .map((i) => `cat a${i} b${i} c${i} d${i} e${i}`)
      .join("; ");
    const start = performance.now();
    expect(verdict(steps(8, reads))).toBe("allow");
    expect(performance.now() - start).toBeLessThan(2500);
  }, 20_000);
});

// The read check follows "$1" through the functions of the line (task
// 2e62149a). A .env in any folder is sensitive.
describe("a secret file passed through functions of the line", () => {
  const ENV = verdict("cat .env");

  it("compares against a refusal", () => {
    expect(ENV).not.toBe("allow");
  });

  describe("refuses the read", () => {
    rows(OUTSIDE, ENV, [
      // Both orders of the two definitions.
      'b(){ cat "$1"; }; a(){ b "$1"; }; a .env',
      'a(){ b "$1"; }; b(){ cat "$1"; }; a .env',
      'a(){ b "$1"; }; b(){ grep KEY "$1"; }; a .env',
      'a(){ b "$1"; }; b(){ c "$1"; }; c(){ cat "$1"; }; a .env',
      // The value at another place, and with text around it.
      'b(){ cat "$1"; }; a(){ b "$2"; }; a x .env',
      'b(){ cat "$2"; }; a(){ b x "${1}"; }; a .env',
      'b(){ cat "$2"; }; a(){ b "$@"; }; a x .env',
      'b(){ cat "$1"; }; a(){ b "$1/.env"; }; a app',
      'b(){ cat "$1"; }; a(){ b "$1"/.env; }; a app',
      // The call inside a substitution of the body.
      'b(){ cat "$1"; }; a(){ x=$(b "$1"); }; a .env',
      // The values a set or a -c line gives.
      'b(){ cat "$1"; }; set -- .env; b "$1"',
      'b(){ cat "$1"; }; a(){ set -- .env; b "$1"; }; a README',
      `bash -c 'b(){ cat "$1"; }; b "$1"' _ .env`,
      `bash -c 'b(){ cat "$1"; }; a(){ b "$1"; }; a .env'`,
      'f(){ cat "$1"; f "$1"; }; f .env',
      // The only use is an input redirect.
      'f(){ cat < "$1"; }; f .env',
      'f(){ while read -r l; do echo "$l"; done < "$1"; }; f .env',
      `bash -c 'cat < "$1"' _ .env`,
      'function g { cat "$1"; }; g .env',
    ]);
  });

  describe("allows a line where no read gets the file", () => {
    rows(OUTSIDE, "allow", [
      'b(){ cat "$1"; }; a(){ b "$1"; }; a README',
      'b(){ cat "$1"; }; a(){ b "$1"; }; a .env.example',
      'b(){ cat "$1"; }; a(){ b "$2"; }; a .env README',
      // Another function gets it.
      'show(){ hdr "$1"; body "$2"; }; hdr(){ echo "$1"; }; body(){ head "$1"; }; show .env README',
      'f(){ cat "$1"; }; log(){ echo "$1"; }; log .env; f README',
      'f(){ cat < "$1"; }; log(){ echo "$1"; }; log .env; f README',
      'f(){ x=$(cat "$1"); }; log(){ echo "$1"; }; log .env; f README',
      'f(){ local p="$1"; cat "$p"; }; log(){ echo "$1"; }; log .env; f README',
    ]);
  });
});
