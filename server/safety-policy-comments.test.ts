// A # comment ends at its line (task 595e2ef8): a quote in it opens nothing,
// so the lines after it are commands. A # that bash reads as a character
// hides nothing after it on its line. Each row was compared with bash 5.2 or
// tmux 3.4. These commands are classified only; none of them execute.

import { describe, expect, it } from "bun:test";
import { homedir } from "os";
import { evaluateProposedAction } from "./safety-policy.ts";

function decide(command: string) {
  return evaluateProposedAction({ kind: "shell", command }, { cwd: homedir() });
}

// The reason paragraph of a denial, without the echoed command or target.
function reason(command: string): string {
  const result = decide(command);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason.split("\n\n")[1];
}

const RESET = "git reset --hard";

// § is the command, which bash runs.
function runs(forms: string[], command = RESET) {
  it.each(forms)(`%j with ${command}`, (form) => {
    expect(reason(form.replace("§", command))).toBe(reason(command));
  });
}

function allows(commands: string[]) {
  it.each(commands)("allows %j", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
}

describe("a command on the line after a comment", () => {
  it.each([
    RESET,
    "git clean -fdx",
    "git push --force",
    "pkill node",
    "kill -9 -1",
    "rm -rf /home",
    "rm -rf ~/x",
  ])("# don't, then %s", (command) => {
    expect(reason(`# don't\n${command}`)).toBe(reason(command));
  });

  // What the comment holds.
  runs([
    '# a 5" disk\n§',
    "# it's a `tick\n§",
    "# see $(foo\n§",
    "# see ${foo\n§",
    "# don't <<EOF\n§",
  ]);
  // A backslash at its end joins no line.
  runs(["# a \\\n§"], "kill -9 -1");

  // Where the comment starts.
  runs([
    "ls # don't\n§",
    "ls\t# don't\n§",
    "ls;# don't\n§",
    "ls &# don't\n§",
    "ls |# don't\ncat; §",
    "(ls)# don't\n§",
    "(# don't\n§)",
    "ls \\\n# don't\n§",
    "[[ a =~ (#b) ]] # don't\n§",
    "cat <<'EOF' # don't\nx\nEOF\n§",
  ]);

  // The text a comment stands in.
  runs([
    'echo "$(# don\'t\n§)"',
    "echo `# don't\n§`",
    "bash <<'EOF'\n#!/bin/bash\n# don't\n§\nEOF",
    'bash -c "# don\'t\n§"',
    'tmux run-shell "# don\'t\n§"',
  ]);

  allows([
    "# don't\ngit status",
    "# don't run git reset --hard\ngit status",
    "ls # git reset --hard",
    "ls;# rm -rf ~/x",
    'tmux run-shell "ls # git reset --hard"',
  ]);
});

describe("a # that starts no comment", () => {
  const FORMS = [
    'echo ""#; §',
    "echo ''#; §",
    'echo ""\\\n#; §',
    "echo a#b; §",
    "echo a\\\n#; §",
    "echo \\#; §",
    "echo '#'; §",
    'echo "a\n# don\'t\n"; §',
    "x=ab; echo ${x#a} ${x##a} ${#x}; §",
    "echo $#; §",
    "echo $(ls)#; §",
    "echo `ls`#; §",
    "cat <(ls)#; §",
    "echo $((16#ff)); §",
    "cat <<'EOF'\n# don't\nEOF\n§",
  ];
  runs(FORMS);
  // The write check reads the line in its own pass.
  runs(FORMS, "touch ~/.isomux/x");
});

describe("a # in the regex of [[ =~ ]]", () => {
  runs([
    "[[ $m =~ (^| )#([0-9]+) ]] && §",
    "[[ a =~ (#b) ]]; §",
    "[[ a =~ ( #b) ]]; §",
    "[[ a =~ (x(#b)) ]]; §",
    "[[ a =~ b|#c ]]; §",
    "[[ a =~ |#c ]]; §",
    "[[ -n a && a =~ (#b) ]]; §",
    "[[ a =~ (#b) || b =~ (#c) ]]; §",
    "if ! [[ a =~ (#b) ]]; then §; fi",
    "while read -r l; do [[ $l =~ ^(#|$) ]] || §; done < /tmp/f",
    "f() { [[ $1 =~ (#b) ]] && §; }; f '#b'",
    "function f { [[ $1 =~ (#b) ]] && §; }; f '#b'",
  ]);

  // In $( ), where the # would hide the closing paren.
  runs([
    'x="$([[ a =~ (#b) ]] && echo y)"\n§',
    'x="$([[ a =~ b|#c ]] && echo y)"\n§',
    "x=$([[ a =~ (#b) ]] || echo y)\n§",
  ]);

  // Commands beside or in the regex still run.
  runs([
    "[[ a =~ ($(§)) ]]",
    "[[ a =~ b ]]|§",
    "[[ a =~ b ]] || (§)",
    "[[ a =~ a && -n $(§) ]]",
  ]);
  // A =~ outside the test command is a plain word, so the | is a pipe. The
  // command is kill: git reset is also found in the text of the line.
  runs(
    ["echo [[ a =~ b|§", ">/tmp/f [[ a =~ b|§", "[[ a =~ b ]]; echo =~ b|§"],
    "kill -9 -1",
  );

  // The words of a regex are not commands.
  allows([
    '[[ "$b" =~ ^(main|master)$ ]] && echo no',
    "[[ $m =~ (git reset --hard|x) ]] && echo no",
  ]);
});

describe("a # that tmux replaces before sh reads the line", () => {
  runs([
    "tmux run-shell 'echo #S; §'",
    "tmux run-shell 'echo #h; §'",
    "tmux run-shell 'echo #(date); §'",
    "tmux run-shell 'echo #,; §'",
    "tmux run-shell 'echo #}; §'",
    "tmux run-shell 'echo #{pane_id}; §'",
    "tmux if-shell 'echo #S; §' 'display x'",
  ]);

  allows([
    "tmux display-message -p '#S'",
    "tmux run-shell 'echo #S'",
    "tmux run-shell 'echo #(date)'",
  ]);
});
