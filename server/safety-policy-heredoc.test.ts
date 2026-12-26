// Where a heredoc's body starts and ends (task d7ba5663). A command the hook
// takes for body text is not checked, and body text it takes for a command
// refuses a harmless line. Every row was compared with bash 5.2: § runs in
// each denied row (but see the last block), and is data in each allowed one.
// These commands are classified only; none of them execute.

import { describe, expect, it } from "bun:test";
import { homedir } from "os";
import { evaluateProposedAction } from "./safety-policy.ts";

const WRITE = "touch ~/.isomux/f";

function decide(command: string) {
  return evaluateProposedAction({ kind: "shell", command }, { cwd: homedir() });
}

// The reason paragraph of a denial, without the echoed command or target.
function reason(command: string): string {
  const result = decide(command);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason.split("\n\n")[1];
}

// § is the write, which the line runs.
function runs(forms: string[]) {
  it.each(forms)("runs § in %j", (form) => {
    expect(reason(form.replaceAll("§", WRITE))).toBe(reason(WRITE));
  });
}

// § is the write, as text of a body.
function data(forms: string[]) {
  it.each(forms)("§ is data in %j", (form) => {
    expect(decide(form.replaceAll("§", WRITE)).decision).toBe("allow");
  });
}

describe("a newline that ends no command does not start the body", () => {
  const commands = [
    'echo "a\nb"',
    "echo 'a\nb'",
    "echo $'a\nb'",
    "echo a\\\nb",
    ": && \\\n:",
    "echo $(:\n)",
    'echo "$(:\n:)"',
    'echo "a$(echo "x\ny")b"',
    "echo $( (:\n:) )",
    "echo $([[ a &&\nb ]])",
    "echo $(: # it's )\n:)",
    'x=$(case a in a) echo "q\nr";; esac)',
    "echo `:\n:`",
    "echo ${x:-a\nb}",
    'echo "${x:-a\nb}"',
    "echo $((1 +\n2))",
    "echo $((1 <<\n2))",
    "echo $[1 +\n2]",
    "((1 +\n2))",
    "for ((i = 1;\ni < 2; i++)); do :; done",
    "a[1 +\n1]=3",
    "cat <(:\n:)",
    '[[ a == "x\ny" ]]',
    "[[ a == @(a|\nb) ]]",
    // With extglob on.
    "echo @(a|\nb)",
    'cat <<<"p\nq"',
    'git commit -am "title\n\nmore"',
  ];
  runs(commands.map((command) => `cat <<E; ${command}; §\nbody\nE`));
  // The body holds text that would open a string or a list on a line.
  const BODY = "it's a \" $( ( ` <<X";
  runs(commands.map((command) => `cat <<'E'; ${command}\n${BODY}\nE\n§`));
  data(
    commands.map((command) => `cat <<'E'; ${command}\n${BODY}\n§\nE\necho hi`),
  );

  runs([
    "cat > n.md <<'E' && \\\n§\nbody\nE",
    'cat <<E > "f\ng"; §\nbody\nE',
    'cat <<A <<B; echo "x\ny"; §\na\nA\nb\nB',
    'cat <<A; echo "x\ny"; cat <<B; §\na\nA\nb\nB',
    'cat <<-E; echo "x\ny"; §\n\tbody\n\tE',
    '(cat <<E; echo "a\nb"; §\nbody\nE\n)',
    'cat <<E; echo "c\nd"\nbody\nE\ncat <<F; echo "e\nf"; §\nq\nF',
    'x=`cat <<E; echo "a\nb"; §\nbody\nE\n`',
    "x=\"`cat <<E; echo 'a\nb'; §\nbody\nE\n`\"",
  ]);
  data([
    'cat <<A <<B; echo "x\ny"\n§\nA\n§\nB',
    // The text ends with the second body.
    "cat <<A <<B; :\na\nA\n:; §\nB",
    "cat <<A <<B\na\nA\n:; §",
    "x=$(cat <<A) y=$(cat <<B)\na\nA\n:; §\nB",
    // A ' in ${ } in double quotes opens no string.
    'echo "${x:-it\'s}"; cat <<E\n§\nE',
    'cat <<-E; echo "x\ny"\n\t§\n\tE',
    'x=`cat <<E; echo "a\nb"\n§\nE\n`',
    "x=`cat <<'E'\na \\`; §\nE\n`",
  ]);

  it("reads another command than a write there too", () => {
    for (const line of [
      "cat > notes.md <<'EOF' && \\\n rm -rf ~\nbody\nEOF",
      "cat > notes.md <<'EOF' && git commit -am \"title\n\nmore\" && rm -rf ~\nbody\nEOF",
    ])
      expect(reason(line)).toBe(reason("rm -rf ~"));
  });
});

describe("a newline that ends a command starts the body", () => {
  const lines = [
    ["cat <<E; (:", ":)"],
    ["cat <<E; { :", ":; }"],
    ["cat <<E |", "cat"],
    ["cat <<E &&", ":"],
    ["cat <<E; case a in", "a) :;; esac"],
    ["cat <<E; f() {", ":; }"],
    ["cat <<E; [[ a ||", "b ]]"],
    ["cat <<E # it's \"x", ":"],
    // A comment takes no line continuation.
    ["cat <<E # x \\", ":"],
    ["cat <<E; echo a\\\\", ":"],
  ];
  runs(lines.map(([before, after]) => `${before}\nbody\nE\n${after}; §`));
  data(lines.map(([before, after]) => `${before}\n§\nE\n${after}`));
});

describe("a $( ) or <( ) takes the bodies of its own heredocs only", () => {
  runs([
    "cat <<A; echo $(cat <<B\nb\nB\n); §\na\nA",
    'cat <<A; echo $(cat <<B; echo "p\nq"\nb\nB\n); §\na\nA',
    "cat <<A; echo $(:\n§\n)\na\nA",
  ]);
  data(["cat <<A; echo $(cat <<B\n§\nB\n)\n§\nA"]);

  // A ) before the end of the line: the body is the lines after that line,
  // and the line goes on after them.
  runs([
    "x=$(cat <<E); §\nbody\nE",
    "x=$(cat <<E); :\nbody\nE\n§",
    'x=$(cat <<E); y="a\nbody\nE\nb"; §',
    "x=\"$(cat <<E)\"; y='a\nbody\nE\nb'; §",
    "x=$(cat <<E) \\\nbody\nE\n; §",
    "cat <(cat <<E) \\\nbody\nE\n; §",
    "cat <<A; echo $(cat <<B); §\nb\nB\na\nA",
    "echo $(cat <<A; echo $(cat <<B)); §\nb\nB\na\nA",
  ]);
  data([
    "x=$(cat <<E); echo hi\n§\nE",
    "x=$(cat <<'E'); y=\"a\n' §\nE\nb\"",
    "x=$(cat <<E) \\\n§\nE\n; echo hi",
    "cat <<A; echo $(cat <<B)\n§\nB\n§\nA",
  ]);

  // The end may stand right before the ).
  runs([
    "x=$(cat <<E\nbody\nE); §",
    "x=$(cat <<'E'\nit's\nE); §",
    "x=$(cat <<-E\n\tbody\n\tE); §",
    "x=$(cat <<A <<B\na\nA\nb\nB); §",
    "x=$( (cat <<E\nbody\nE) ); §",
    "cat <(cat <<E\nbody\nE); §",
    "[[ $(cat <<'E'\nit's\nE) == a ]]; §",
    "[[ $(cat <<E\nb\nE\n) == a && b =~ (x<<y) ]]\n§\ny",
    "git commit -m \"$(cat <<'EOF'\nit's done\nEOF)\"; §",
  ]);
  data([
    "x=$(cat <<'E'\nan E) §\nE\n)",
    "x=$(cat <<E\nE §\nE\n)",
    // Not in a ( ) or in backticks.
    "(cat <<E\nbody\nE); §\nE\n)",
    "x=`cat <<E\nbody\nE); §\nE\n`",
  ]);
});

describe("the end of the body", () => {
  // The word after the <<, and the line that ends the body.
  const words = [
    ["$'E'", "E"],
    ['$"E"', "E"],
    ["$'a\\tb'", "a\tb"],
    ["E$'O'F", "EOF"],
    ["E'O'\"F\"", "EOF"],
    ['"a\\"b"', 'a"b'],
    ['"a\\b"', "a\\b"],
    ["\\\nE", "E"],
    ["E\\\nF", "EF"],
    ["''", ""],
    ["$(a b)", "$(a b)"],
    ["${a b}", "${a b}"],
    ["`a b`", "`a b`"],
    ["$((1 + 2))", "$((1 + 2))"],
    ["a<(b c)", "a<(b c)"],
    // Only a blank, a newline or an operator ends the word.
    ["E\r", "E\r"],
    ["E\f", "E\f"],
    ["E\u00a0", "E\u00a0"],
  ];
  runs(words.map(([word, end]) => `cat <<${word}\nbody\n${end}\n§`));
  data(words.map(([word, end]) => `cat <<${word}\n§\n${end}\necho hi`));

  // A backslash joins two lines of a body that expands.
  runs([
    "cat <<'E'\nbo\\\nE\n§",
    "cat <<E\nbo\\\\\nE\n§",
    "cat <<E\nbody\nE\\\n\n§",
  ]);
  data(["cat <<E\nbo\\\nE\n§\nE", "cat <<-E\nbo\\\n\tE\n§\n\tE"]);
});

describe("a << that shifts opens no heredoc", () => {
  runs([
    "for ((i = 1 << 2;\ni < 5; i++)); do §; done",
    "((1<<2))\n§",
    "echo $((1<<2))\n§",
    "echo $[1<<2]\n§",
    "a[1<<2]=x\n§",
    "b=1 a[1<<2]=x\n§",
    "case a in a) a[1<<2]=x;; esac\n§",
    // Also where the end of a $( ) is looked for.
    'echo "$(a[1<<2]=x\n:)"; §',
    'echo "$(echo $[1<<2]\n:)"; §',
  ]);
  // Not a subscript.
  data(["echo a[1<<2]\n§\n2]"]);
});

describe("a test with a heredoc in it is read again after each body", () => {
  const TERM = "$(cat <<E\nb\nE\n)";
  it("reads many such tests", () => {
    expect(decide(`[[ a == ${TERM} ]]\n`.repeat(100)).decision).toBe("allow");
  });
  // Each body costs a read of the whole test.
  it("refuses one test with too many of them", () => {
    expect(decide(`[[ a${` || ${TERM}`.repeat(200)} ]]`).decision).toBe("deny");
  });
});

describe("two lists in (( or $((, not arithmetic", () => {
  runs([
    "((cat <<E\nbody\nE\n) ; §)",
    "((cat <<E) ; :); §\nbody\nE",
    "x=$((cat <<E\nbody\nE\n) ; §)",
    "x=$((cat <<E\n$(§)\nE\n) ; :)",
    "cat <<E; x=$((echo a\n) ; :); §\nbody\nE",
    // bash reads a $(( to its end first, so a heredoc in it takes no lines
    // after it.
    "x=$((cat <<E) ; :)\n§\nE",
    // The same for <(( and >((.
    "cat <((cat <<E) ; :)\n§\nE",
    ": >((cat <<E) ; :)\n§\nE",
  ]);
  data([
    "((cat <<E) ; :)\n§\nE",
    "x=$((cat <<E\n§\nE\n) ; :)",
    "cat <((cat <<E\n§\nE\n) ; :)",
    // With a blank it is a ( ) in a list.
    "x=$( (cat <<E) ; :)\n§\nE",
    "cat <( (cat <<E) ; :)\n§\nE",
    // A $( ) in it does take them.
    "x=$((:); echo $(cat <<E))\n:; §\nE",
  ]);
});

describe("a substitution in a body runs", () => {
  runs([
    'cat <<E; echo "a\nb"\n$(§)\nE',
    "cat <<E && \\\n:\n`§`\nE",
    'x=$(cat <<E); y="a\n$(§)\nE\nb"',
    "x=$(cat <<E\n$(§)\nE); :",
    "cat <<E <<F\n$(§)\nE\nit's\nF",
    // Each one is read alone.
    "cat <<E\n$(cat <<F) $(§)\nE",
    'cat <<E\n$(cat <<F; echo "a\nb"; §\nq\nF\n)\nE',
    'x=`cat <<E; echo "a\nb"\n$(§)\nE\n`',
  ]);
  data([
    "cat <<'E'; echo \"a\nb\"\n$(§)\nE",
    "x=$(cat <<'E'\n$(§)\nE); :",
    // Text of A after a substitution that has a heredoc of its own.
    "cat <<A\n$(cat <<'B'\nit's\nB); §\nA",
    "cat <<A\n$( (cat <<'B')\nit's\nB\n); §\nA",
  ]);
});

describe("text around a heredoc in backticks", () => {
  // The hook reads the path in the text of the span.
  it.each([
    "x=`cat <<E\nbody\nE\ntouch $HOME/.isomux/f`",
    'x="`cat <<E\nbody\nE\ntouch \\"$HOME\\"/.isomux/f`"',
    "x=`cat <<E\nbody\nE\necho \\`touch ~/.isomux/f\\``",
  ])("denies %j", (line) => {
    expect(reason(line)).toBe(reason(WRITE));
  });
});

// bash runs the lines before one that never closes, and nothing of that line.
// The hook gives that line the verdict it gets with no heredoc in it.
describe("a string or list that never closes after a heredoc", () => {
  runs(['cat <<E\nbody\nE\n§\necho "a', '§\ncat <<E; echo "a\nbody\nE']);
  // Not run, but not hidden.
  it.each([
    "cat <<E; echo $(:\n§\nE",
    "cat <<E; echo `:\n§\nE",
    "cat <<E; echo ${x:-a\n§\nE",
    'cat <<E; §; echo "a\nbody\nE',
  ])("denies %j", (form) => {
    expect(reason(form.replace("§", WRITE))).toBe(reason(WRITE));
  });
});
