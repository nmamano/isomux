// Which names a line may call as functions (task d3ee7d1c). Text in quotes or
// in a heredoc body that reads as a definition is data, unless something on
// the line can run text. These commands are classified only; none of them
// execute.

import { describe, expect, it } from "bun:test";
import { dirname } from "path";
import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction } from "./safety-policy.ts";

const check = (command: string) =>
  evaluateProposedAction({ kind: "shell", command }, { cwd: "/tmp/t-x" });
const decide = (command: string) => check(command).decision;

/** The reason paragraph of a refusal, without the command it echoes. */
function reason(command: string): string {
  const result = check(command);
  return result.decision === "deny" ? result.reason.split("\n\n")[1] : "allow";
}

const HARM = "git reset --hard";
// As a line of its own, this script runs a command named $/b/.
const SED = "sed 's/a;$/b/' f.ts > g.ts";
// As a command that starts at its argument, this is a program that writes to /.
const GREP = "grep 'x / y' a.txt";
// Data that reads as a definition of a function whose name is not literal.
const ODD = "echo '$w()'; ";

describe("a definition in data makes no command a function", () => {
  const BODIES = [
    "$w()",
    "x = $w()",
    "${x.y()}",
    "${Date.now() - s}",
    "a$x.now()",
    // The name of a program the line runs.
    "def sed():\n  pass",
    "function sed(a) { return `${a}`; }",
    // Beside text that reads as a ${ cmd; } of bash 5.3.
    "`${ x }`; $w()",
  ];
  it.each(
    BODIES.flatMap((body) =>
      ["cat", "python3 -"].map(
        (reader) => `cd /tmp/a; ${reader} <<'EOF'\n${body}\nEOF\n${SED}`,
      ),
    ),
  )("%s", (line) => {
    expect(decide(line)).toBe("allow");
  });

  it.each([
    `cd /tmp/a; cat <<'EOF'\n$w()\nEOF\ngit add . && ${SED}`,
    "cat <<EOF\n${ x }\nEOF\nls",
  ])("%s", (line) => {
    expect(decide(line)).toBe("allow");
  });

  it("a call of an exported function is still no program that writes", () => {
    const call = (name: string) =>
      `${ODD}p(){ ls "$1"; }; export -f p; ${name} ${dirname(STATE_ROOT)}`;
    expect([decide(call("p")), decide(call("q"))]).toEqual(["allow", "deny"]);
  });

  it.each([ODD + SED, `node -e 'f($x())'; ${SED}`, `echo 'sed()'; ${SED}`])(
    "%s",
    (line) => {
      expect(decide(line)).toBe("allow");
    },
  );

  // A shell that runs a script file is a child of this shell, whatever the
  // name of the file.
  const SCRIPTS = [
    "bash go.sh",
    "sh -e ./go.sh a b",
    "timeout 5 bash -- go.sh",
    "bash 'my dir/go.sh'",
    "bash ~/go.sh",
    'bash "$D/go.sh"',
    "D=/tmp/a; bash $D/go.sh",
    'bash "$(pwd)/go.sh"',
    'bash "$F"',
  ];
  it.each(SCRIPTS)("before %s", (script) => {
    expect(decide(`cat <<'EOF'\n$w()\nEOF\n${GREP}\n${script}`)).toBe("allow");
  });

  // No shell reads a definition after ${ and a plain name.
  it.each(
    ["${f()}", "${a.b.c()}"].flatMap((body) =>
      [
        "bash go.sh",
        "eval 'echo a'",
        "trap 'echo x' EXIT",
        "source ./x.sh",
      ].map((last) => `cat <<'EOF'\n${body}\nEOF\n${GREP}\n${last}`),
    ),
  )("a template of JavaScript: %s", (line) => {
    expect(decide(line)).toBe("allow");
  });
});

describe("a definition in data hides no refusal", () => {
  const HARMFUL = [
    "cat .env",
    "rm -rf ~",
    `touch ${STATE_ROOT}/x`,
    HARM,
    // The arguments reach the program through functions of the line.
    'b(){ cat "$1"; }; b .env',
    'b(){ cat "$1"; }; a(){ b "$1"; }; a .env',
    `b(){ touch "$1"; }; b ${STATE_ROOT}/x`,
  ];
  it.each(
    HARMFUL.flatMap((line) => [
      ODD + line,
      `echo 'x()'; ${line}`,
      `cd /tmp/a; cat <<'EOF'\n\${x.y()}\nEOF\n${line}`,
      `echo 'a$'; ${line}`,
    ]),
  )("%s", (line) => {
    expect(decide(line)).toBe("deny");
  });
});

describe("a definition in the line's code counts", () => {
  // let runs the substitution in its operand. Only the definition makes the
  // word of the call that operand.
  const BODY = '{ let "$1"; }';
  const DEFINED = `b()${BODY}`;
  const CALL = `b 'a[$(${HARM})]'`;
  it.each([
    `${DEFINED}; ${CALL}`,
    `function b ${BODY}; ${CALL}`,
    `function b() ${BODY}; ${CALL}`,
    // The body is an if, and its { is a word of echo.
    `function b if X=1 echo {; then let "$1"; fi; ${CALL}`,
    // zsh gives each name the body.
    `a b() ${BODY}; ${CALL}`,
    `if true; then ${DEFINED}; fi; ${CALL}`,
    `if true; then function b ${BODY}; fi; ${CALL}`,
    `for x in 1; do ${DEFINED}; done; ${CALL}`,
    `{ ${DEFINED}; }; ${CALL}`,
    `! ${DEFINED}; ${CALL}`,
    `time ${DEFINED}; ${CALL}`,
    `case x in x) ${DEFINED};; esac; ${CALL}`,
    `(${DEFINED}; ${CALL})`,
    `echo "$(${DEFINED}; ${CALL})"`,
    `echo \${x:-$(${DEFINED}; ${CALL})}`,
    `cat <(${DEFINED}; ${CALL})`,
    `cat <<EOF\n$(${DEFINED}; ${CALL})\nEOF`,
    `cat <<'EOF'\nx\nEOF\n${DEFINED}; ${CALL}`,
  ])("%s", (line) => {
    expect(reason(line)).toBe(reason(HARM));
  });

  it("the call alone is no refusal", () => {
    expect(decide(CALL)).toBe("allow");
  });
});

describe("a definition in data counts where the line can run text", () => {
  const TEXT = `'b(){ eval "$1"; }'`;
  const CALL = `b '${HARM}'`;
  const SIGNS: [why: string, line: string][] = [
    ["eval", `eval ${TEXT}; ${CALL}`],
    ["a runner of eval", `command eval ${TEXT}; ${CALL}`],
    ["eval by a name", `E=eval; $E ${TEXT}; ${CALL}`],
    ["an unknown name", `read E; "$E" ${TEXT}; ${CALL}`],
    ["eval as an argument", `r(){ "$@"; }; r eval ${TEXT}; ${CALL}`],
    ["source", `. /dev/stdin <<< ${TEXT}; ${CALL}`],
    ["a file the line sources", `echo ${TEXT} > f.sh; . ./f.sh; ${CALL}`],
    [
      "a file an unknown name can source",
      `echo ${TEXT} > f.sh; read E; "$E" ./f.sh; ${CALL}`,
    ],
    [
      "source after a word of zsh",
      `echo ${TEXT} > f.sh; noglob source ./f.sh; ${CALL}`,
    ],
    [
      "source by . after a word of zsh",
      `echo ${TEXT} > f.sh; noglob . ./f.sh; ${CALL}`,
    ],
    ["trap", `trap ${TEXT} DEBUG; ${CALL}`],
    ["a shell's line", `bash -c 'b(){ eval "$1"; }; b "${HARM}"'`],
    ["a shell's stdin", `bash <<'EOF'\nb(){ eval "$1"; }; ${CALL}\nEOF`],
    // A name word with no reference that bash still expands.
    ["a glob that finds eval", `ev?l ${TEXT}; ${CALL}`],
    ["braces that make eval", `e{v,}al ${TEXT}; ${CALL}`],
    ["a runner of a glob", `command ev?l ${TEXT}; ${CALL}`],
    ["jobs -x", `read E; jobs -x $E ${TEXT}; ${CALL}`],
    // bash 5.3 runs these in the shell of the line.
    ["${ cmd; }", `echo \${ b(){ eval "$1"; }; }; ${CALL}`],
    ['"${ cmd; }"', `echo "\${ b(){ eval "$1"; }; }"; ${CALL}`],
    [
      "${ cmd; } in a heredoc",
      `cat <<EOF\n\${ b(){ eval "$1"; }; }\nEOF\n${CALL}`,
    ],
    [
      "${ cmd; } in arithmetic",
      `echo $(( \${ b(){ eval "$1"; }; echo 1; } )); ${CALL}`,
    ],
    ["${| cmd; }", `echo \${| b(){ eval "$1"; }; }; ${CALL}`],
    // The name of the function is a value.
    ["eval of ${N}()", `read N; eval "\${N}()"'{ eval "$1"; }'; ${CALL}`],
    // The parts of a coproc's body share one shell.
    ["a glob in a coproc", `coproc { ev?l ${TEXT}; ${CALL}; }`],
    // The line's own function has the name of a program that runs a child.
    ["a function env", `env(){ "$@"; }; env ev?l ${TEXT}; ${CALL}`],
    ["a script's word", `echo ${TEXT} > go.sh; bash go.sh "${CALL}"`],
    ["a value that is -c", `F=-c; bash "$F" 'b(){ eval "$1"; }; b "${HARM}"'`],
    [
      "a value that is stdin",
      `F=/dev/stdin; bash $F <<< 'b(){ eval "$1"; }; b "${HARM}"'`,
    ],
  ];
  it.each(SIGNS)("%s | %s", (_why, line) => {
    expect(reason(line)).toBe(reason(HARM));
  });

  // The line's own function runs the text of its argument.
  const ARGUMENT = `'c(){ eval "$1"; }; c "${HARM}"'`;
  it.each([
    'let "$1"',
    'test -v "$1"',
    '[[ 1 -eq "$1" ]]',
    'unset "$1"',
    'python3 -c "$1"',
    'crontab - <<< "$1"',
  ])("an argument given to %s", (body) => {
    expect(reason(`f(){ ${body}; }; f ${ARGUMENT}`)).toBe(reason(HARM));
  });
});

// A call that may run its arguments as a command gets the answer of that
// command, also where an argument has the shape of an assignment or ends in a
// slash, so that the word after it could be a name.
describe("a command run by a function of the line", () => {
  const COMMANDS: [answer: "allow" | "deny", command: string][] = [
    ["deny", 'dd if=/dev/zero "$X"'],
    ["deny", 'sed -e s/a/b/ "$X"'],
    ["deny", "sed -e s/a/b/ *"],
    ["deny", 'mytool A=b "$X"'],
    ["allow", 'echo a=b "$X"'],
    ["allow", 'grep s/a/ "$X"'],
    ["allow", 'ls src/ "$X"'],
    ["allow", "sed -e s/a/b/ f.ts"],
  ];
  it.each(COMMANDS)("%s: %s", (answer, command) => {
    expect([
      decide(`read X; ${command}`),
      decide(`run(){ "$@"; }; read X; run ${command}`),
    ]).toEqual([answer, answer]);
  });

  it("on a line that may give any command a function's name", () => {
    expect(
      decide(`${ODD}eval :; run(){ "$@"; }; read X; run dd if=/dev/zero "$X"`),
    ).toBe("deny");
  });
});

// The words after a shell's line run where the line moved to, also when the
// line's $0 or a data word names a program that runs its own words.
describe("a shell's data words after a cd in its line", () => {
  it.each([
    "x touch x",
    '"$0" touch x',
    "sh touch x",
    "env touch x",
    "sh env touch x",
    "x bash touch x",
  ])("%s", (words) => {
    expect([
      decide(`bash -c 'cd ${STATE_ROOT}; "$@"' ${words}`),
      decide(`bash -c 'echo a; "$@"' ${words}`),
    ]).toEqual(["deny", "allow"]);
  });

  // The outer shell cannot read the inner line: it holds an unknown value.
  it("the cd is in the line of an inner shell", () => {
    const run = (line: string) =>
      `read Y; bash -c '"$@"' x bash -c "${line}; echo $Y; \\"\\$@\\"" sh touch x`;
    expect([decide(run(`cd ${STATE_ROOT}`)), decide(run("echo a"))]).toEqual([
      "deny",
      "allow",
    ]);
  });
});
