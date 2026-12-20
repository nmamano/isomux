// Shell constructs that hide a command, a read or a write from the checks
// (task e2daebfa): other shells' -c, a script fed to a shell on stdin (a
// heredoc, a here-string, or a literal piped from cat or echo), process
// substitution, the redirect forms >&WORD and <>, input redirects on any
// compound command, `function NAME {` and coproc. These commands are
// classified only; none of them execute.

import { describe, expect, it } from "bun:test";
import { homedir } from "os";
import { evaluateProposedAction, type PolicyContext } from "./safety-policy.ts";

const home = homedir();

function decide(command: string, context: PolicyContext = { cwd: home }) {
  return evaluateProposedAction({ kind: "shell", command }, context);
}

// The reason paragraph of a denial, without the echoed command or target.
function reason(command: string, context?: PolicyContext): string {
  const result = decide(command, context);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason.split("\n\n")[1];
}

function allows(command: string) {
  expect(decide(command).decision).toBe("allow");
}

const BODIES = [
  "touch ~/.isomux/x",
  "cat .env",
  "pkill node",
  "git reset --hard",
];

describe("a shell's -c payload", () => {
  const SHELLS = [
    "ash",
    "mksh",
    "rbash",
    "posh",
    "yash",
    "fish",
    "csh",
    "tcsh",
    "busybox sh",
    "busybox ash",
  ];
  const rows = SHELLS.flatMap((shell) => BODIES.map((body) => [shell, body]));
  it.each(rows)("%s -c %p", (shell, body) => {
    expect(reason(`${shell} -c '${body}'`)).toBe(reason(body));
  });

  it.each(SHELLS)("%s -c with a harmless payload", (shell) => {
    allows(`${shell} -c 'ls /tmp'`);
  });
});

describe("a script fed to a shell on stdin", () => {
  const FORMS = [
    "bash <<'EOF'\n%\nEOF",
    "bash <<EOF\n%\nEOF",
    "sh -s <<'EOF'\n%\nEOF",
    "bash -s arg <<'EOF'\n%\nEOF",
    "bash - <<'EOF'\n%\nEOF",
    "bash -e <<'EOF'\n%\nEOF",
    "zsh <<< '%'",
    "sh -s <<< '%'",
    "cat <<'EOF' | bash\n%\nEOF",
    "cat <<EOF | sh -s\n%\nEOF",
    "cat <<< '%' | bash",
    "echo '%' | sh",
    "echo '%' | bash -s",
    "echo -e '%' | sh",
  ];
  const rows = FORMS.flatMap((form) => BODIES.map((body) => [form, body]));
  it.each(rows)("%p | %p", (form, body) => {
    expect(reason(form.replace("%", body))).toBe(reason(body));
  });

  it.each(FORMS)("%p with a harmless script", (form) => {
    allows(form.replace("%", "ls ~/.isomux"));
  });

  it.each([
    // The shell runs a script file or a -c line, so stdin is data.
    "bash /tmp/s.sh <<'EOF'\ntouch ~/.isomux/x\nEOF",
    "bash -c 'cat' <<'EOF'\ntouch ~/.isomux/x\nEOF",
    "echo 'touch ~/.isomux/x' | bash /tmp/s.sh",
    // No shell reads it.
    "cat <<'EOF' | grep x\ntouch ~/.isomux/x\nEOF",
    "echo 'touch ~/.isomux/x' | grep x",
  ])("allows %p", (command) => allows(command));
});

describe("printf writes a shell's script (task 071e809f)", () => {
  const FORMS = [
    (body: string) => `printf '${body}' | bash`,
    (body: string) => `printf '%s\\n' '${body}' | sh`,
    (body: string) => `printf -- '%b' '${body}' | bash -s`,
  ];
  const rows = FORMS.flatMap((form) => BODIES.map((body) => form(body)));
  it.each(rows.map((command, i) => [command, BODIES[i % BODIES.length]]))(
    "%p",
    (command, body) => {
      expect(reason(command)).toBe(reason(body));
    },
  );

  it.each(FORMS.map((form) => form("ls ~/.isomux")))("allows %p", allows);

  it.each([
    ["printf 'cat .e\\x6ev' | sh", "cat .env"],
    ["printf 'cat .e\\156v' | sh", "cat .env"],
    ["printf '%b' 'cat .e\\0156v' | sh", "cat .env"],
    // %b also reads \NNN without the leading 0; echo -e needs the 0.
    ["printf '%b' 'cat .e\\156v' | sh", "cat .env"],
    ["printf 'pkill\\tnode' | bash", "pkill node"],
    ["printf '%s %s\\n' cat .env | sh", "cat .env"],
  ])("%p decodes as %p", (command, bare) => {
    expect(reason(command)).toBe(reason(bare));
  });
});

describe("echo -e decodes its escapes before the shell reads them", () => {
  it.each([
    ["echo -e 'cat .e\\x6ev' | sh", "cat .env"],
    ["echo -e 'cat .e\\0156v' | sh", "cat .env"],
    ["echo -e 'pkill\\tnode' | bash", "pkill node"],
  ])("%p", (command, bare) => {
    expect(reason(command)).toBe(reason(bare));
  });
});

describe("process substitution", () => {
  it.each([
    ["wc -l <(cat .env)", "cat .env"],
    ["cat <(cat .env) /tmp/a", "cat .env"],
    ["tee >(cat > ~/.isomux/x) < /tmp/a", "touch ~/.isomux/x"],
    ["echo x > >(cat > ~/.isomux/x)", "touch ~/.isomux/x"],
    ["wc -l <(pkill node)", "pkill node"],
  ])("%p", (command, bare) => {
    expect(reason(command)).toBe(reason(bare));
  });

  it("allows a harmless substitution", () => {
    allows("diff <(ls /tmp) <(ls ~/.isomux)");
  });
});

describe("redirect forms", () => {
  const stateRoot = reason("touch ~/.isomux/x");
  it.each([
    "echo x >& ~/.isomux/x",
    "echo x >&~/.isomux/x",
    "echo x 1>& ~/.isomux/x",
    "exec 3<> ~/.isomux/x",
    "cat <> ~/.isomux/x",
  ])("denies the write %p", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  it.each(["cat 0<> .env", "cat <> .env"])("denies the read %p", (command) => {
    expect(reason(command)).toBe(reason("cat .env"));
  });

  it.each(["echo x >&2", "echo x 2>&1", "echo x >&-", "echo x >& /tmp/x"])(
    "allows %p",
    (command) => allows(command),
  );
});

describe("an input redirect on any command", () => {
  it.each([
    "{ cat; } < .env",
    "(cat) < .env",
    "while read l; do echo $l; done < .env",
    "for i in 1; do cat; done < .env",
    "if true; then cat; fi < .env",
    "exec 3<.env",
    "exec < .env",
    'echo "$(<.env)"',
    "x=$(< .env)",
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(reason("cat .env"));
  });

  it.each([
    "{ cat; } < /tmp/a",
    "while read l; do echo $l; done < /tmp/a",
    'echo "$(< /tmp/a)"',
  ])("allows %p", (command) => allows(command));
});

describe("function bodies and coproc", () => {
  const rows = [
    "function f { % ; }",
    "function f { % ; }; f",
    "function f\n{\n%\n}",
    "coproc %",
    "coproc NAME { % ; }",
  ].flatMap((form) => BODIES.map((body) => [form, body]));
  it.each(rows)("%p | %p", (form, body) => {
    expect(reason(form.replace("%", body))).toBe(reason(body));
  });

  it.each(["function f { echo hi; }", "coproc NAME { ls /tmp; }"])(
    "allows %p",
    (command) => allows(command),
  );
});

// Two parse gaps that hid a command bash runs (task d6c358b2), each row
// checked in bash 5.2.21 with a harmless echo in place of the payload:
// a backtick body is read after bash's backslash removal (\\ \` \$, and \"
// inside "..."), and a case inside $( ), <( ) or "$( )" keeps its pattern
// ) from closing the substitution. § stands for the payload.
const at = (form: string, body: string) => form.split("§").join(body);
// git reset --hard is refused from the raw line wherever it stands.
const HIDDEN = BODIES.filter((body) => !body.startsWith("git"));

describe("a backtick body nested in a backtick body", () => {
  const FORMS = [
    "echo `echo \\`§\\``",
    'echo "`echo \\`§\\``"',
    "echo `echo \\`echo \\\\\\`§\\\\\\`\\``",
    // An unquoted heredoc body, an arithmetic body and a ${ } word.
    "cat <<X\n`echo \\`§\\``\nX",
    "echo $(( `echo \\`§\\`` ))",
    "echo ${x:-`echo \\`§\\``}",
    // In "...", bash also removes the backslash of \": the body is
    // echo "'"; §; echo "'".
    'echo "`echo \\"\'\\"; §; echo \\"\'\\"`"',
    // The scanner for heredocs: bash quotes <<X, so no heredoc hides line 2.
    "echo `echo \\\\\\'<<X'`\n§",
    'echo "`echo \\"<<X\\"`"\n§',
  ];
  const rows = FORMS.flatMap((form) => HIDDEN.map((body) => [form, body]));
  it.each(rows)("%p | %p", (form, body) => {
    expect(reason(at(form, body))).toBe(reason(body));
  });

  it.each(FORMS)("%p with a harmless payload", (form) => {
    allows(at(form, "ls /tmp"));
  });

  // Outside "...", \" keeps its backslash: the body is the one word
  // echo \"'\"; touch ~/.isomux/x; echo \"'\" with a single-quoted middle.
  it("allows a body whose quote bash keeps escaped", () => {
    allows('echo `echo \\"\'\\"; touch ~/.isomux/x; echo \\"\'\\"`');
  });
});

describe("a case inside a substitution", () => {
  const FORMS = [
    "echo $(case a in a) §;; esac)",
    'echo "$(case a in a) §;; esac)"',
    "echo <(case a in a) §;; esac)",
    "echo $(case a in a|b) §;; esac)",
    "echo $(case a in b) :;; a) §;; esac)",
    "echo $(case a in a) §;& b) :;; esac)",
    "echo $(case a in a) :;;& a) §;; esac)",
    "echo $(case a in a) §\nesac)",
    "echo $(case a in a) case b in b) :;; esac; §;; esac)",
    // Each place where bash reads case as a keyword.
    "echo $(f() case a in a) §;; esac; f)",
    "echo $(f () case a in a) §;; esac; f)",
    "echo $(function f case a in a) §;; esac; f)",
    "echo $(function f() case a in a) §;; esac; f)",
    "echo $(coproc case a in a) §;; esac)",
    "echo $(coproc x case a in a) §;; esac)",
    "echo $(time case a in a) §;; esac)",
    "echo $(time -p case a in a) §;; esac)",
    "echo $(time -p -- case a in a) §;; esac)",
    "echo $(! case a in a) §;; esac)",
    "echo $({ case a in a) §;; esac; })",
    "echo $( (case a in a) §;; esac) )",
    "echo $(if case a in a) §;; esac; then :; fi)",
    "echo $(if :; then case a in a) §;; esac; fi)",
    "echo $(if false; then :; else case a in a) §;; esac; fi)",
    "echo $(if false; then :; elif case a in a) §;; esac; then :; fi)",
    "echo $(while case a in a) §;; esac; false; do :; done)",
    "echo $(until case a in a) §;; esac; true; do :; done)",
    "echo $(for i in 1; do case a in a) §;; esac; done)",
    "echo $(: && case a in a) §;; esac)",
    "echo $(false || case a in a) §;; esac)",
    "echo $(: | case a in a) §;; esac)",
    "echo $(: |& case a in a) §;; esac)",
    "echo $(:; case a in a) §;; esac)",
    "echo $(:\ncase a in a) §;; esac)",
    // The scanner for heredocs: the "<<X" in the arm is quoted.
    'echo "$(case a in a) echo "<<X";; esac)"\n§',
    'echo "$(f() case a in a) echo "<<X";; esac)"\n§',
    // A line continuation inside the keyword: bash reads case.
    'echo "$(ca\\\nse a in a) echo "<<X";; esac)"\n§',
  ];
  const rows = FORMS.flatMap((form) => HIDDEN.map((body) => [form, body]));
  it.each(rows)("%p | %p", (form, body) => {
    expect(reason(at(form, body))).toBe(reason(body));
  });

  it.each(FORMS)("%p with a harmless payload", (form) => {
    allows(at(form, "ls /tmp"));
  });

  // A heredoc inside $( ) in an unquoted heredoc body: its body line ) is
  // data, so the $( ) goes on to the line after the delimiter.
  it.each(HIDDEN)("reads past a heredoc body in $( ) | %p", (body) => {
    expect(reason(at("cat <<X\n$(cat <<Y\n)\nY\n§)\nX", body))).toBe(
      reason(body),
    );
  });

  it("reads past a heredoc body in $( ) with a harmless payload", () => {
    allows("cat <<X\n$(cat <<Y\n)\nY\nls /tmp)\nX");
  });

  // A word read as case where bash does not, or an esac missed, takes the
  // ) that closes the substitution for a pattern's: the quotes after it
  // pair the other way, and line 2 hides in a phantom heredoc or a string.
  it.each([
    'echo "$(echo do case x in)" "<<X"\n§',
    // A line continuation joins the lines: case is an argument of echo.
    'echo "$(echo \\\ncase x in)" "<<X"\n§',
    'echo "$(echo do case x in)"; §',
    'echo "$(echo time case x in)"; §',
    'echo "$(echo coproc x)" "<<X"\n§',
    'echo "$(x=1 case x in)" "<<X"\n§',
    'echo "$(>/dev/null case x in)" "<<X"\n§',
    'echo "$("case" x in)" "<<X"\n§',
    'echo "$(ca\\se x in)" "<<X"\n§',
    'echo "$([[ case == x ]])" "<<X"\n§',
    'echo "$(case a in a) :;; esac)" "<<X"\n§',
    'echo "$(case a in a) :;;esac)" "<<X"\n§',
    'echo "$(case a in a) :\nesac)" "<<X"\n§',
    'echo "$(case a in a) :;; esac)"; §',
    // A heredoc body in $( ) is data, not a case.
    'echo "$(cat <<Y\ncase x in\nY\n)" "<<X"\n§',
  ])("%p keeps line 2 in view", (form) => {
    expect(reason(at(form, "touch ~/.isomux/x"))).toBe(
      reason("touch ~/.isomux/x"),
    );
  });
});

// A function the line defines runs its arguments: "$@" as a command, an
// argument or all of them joined as a line (eval "$1", eval "$*"), with
// every value the line gives a name, its prefix assignments too (task
// d6c358b2). Each row checked in bash 5.2.21 with a harmless payload.
describe("a function that runs its arguments", () => {
  const FORMS = [
    "f(){ \"$@\"; }; P='§' f eval '$P'",
    "git(){ \"$@\"; }; P='§' git eval '$P'",
    "P='§'; f(){ \"$@\"; }; f eval '$P'",
    "f(){ eval \"$1\"; }; P='§' f '$P'",
    "f(){ shift; \"$@\"; }; P='§' f x eval '$P'",
    // The RETURN trap runs while the prefix value is still set.
    "f(){ \"$@\"; }; P='§' f trap '$P' RETURN",
    "eval 'f(){ \"$@\"; }'; P='§' f eval '$P'",
    // The definition's ( comes only from a $'...' escape.
    "eval $'f\\x28\\x29{ \"$@\"; }'; P='§' f eval '$P'",
    "function f { \"$@\"; }; P='§' f eval '$P'",
    "function f() { \"$@\"; }; P='§' f eval '$P'",
    "f(){ \"$@\"; }; eval \"P='§' f eval '\\$P'\"",
    'bash -c \'f(){ "$@"; }; P="§" f eval "\\$P"\'',
    // A name that is not literal: any command may be a function.
    "N=f; eval \"$N(){ \\\"\\$@\\\"; }\"; P='§' f eval '$P'",
    // A function a child bash imports from its environment.
    "env 'BASH_FUNC_f%%=() { \"$@\"; }' bash -c \"P='§' f eval '\\$P'\"",
    // Names bash takes beyond [A-Za-z_][A-Za-z0-9_]*.
    ...["a-b", "a.b", "a:b", "a/b", "[x", "1x", "a@b"].map(
      (name) => `${name}(){ "$@"; }; P='§' ${name} eval '$P'`,
    ),
    // "$@" runs the arguments as written.
    'f(){ "$@"; }; f §',
  ];
  const rows = FORMS.flatMap((form) => HIDDEN.map((body) => [form, body]));
  it.each(rows)("%p | %p", (form, body) => {
    expect(reason(at(form, body))).toBe(reason(body));
  });

  // Not ls /tmp: f stays a program that may write below each folder it
  // names, and /tmp holds the test's state root.
  it.each(FORMS)("%p with a harmless payload", (form) => {
    allows(at(form, "echo hi"));
  });

  // No argument is a command or a line that writes: only the joined
  // arguments are (touch ~/.isomux/x).
  it("reads the arguments joined as one line", () => {
    const line = (t: string) =>
      `T=${t}; D=~/.isomux; f(){ eval "$*"; }; f '$T' '$D/x'`;
    expect(reason(line("touch"))).toBe(reason("touch ~/.isomux/x"));
    allows(line("echo"));
  });

  // An argument line is read like an eval payload: a program the check has
  // no rule for still writes below each folder it names.
  it("reads a program off the read list in an argument line", () => {
    expect(reason("D=~/.isomux; f(){ eval \"$1\"; }; f './mytool $D/x'")).toBe(
      reason("./mytool ~/.isomux/x"),
    );
  });

  // A helper that runs each line of a script: no refusal, and the line's
  // payload budget holds.
  it("allows a helper called on every line of a script", () => {
    const calls = Array.from(
      { length: 40 },
      (_, k) => `run git log --oneline -n ${k} --stat -- src/a${k}.ts`,
    );
    allows(['run(){ echo "+ $*"; "$@"; }', ...calls].join("\n"));
  });
});

// A value given with set (its operands, as bash 5.2 parses set's options)
// may run as a positional parameter: "$@" as a command, an operand or all
// of them joined as a line (eval "$1", eval "$*"), as for a function's
// arguments (task ad6eac41). Each form checked in bash 5.2.21 with a
// harmless payload.
describe("a value given with set", () => {
  const FORMS = [
    "set -- '§'; eval \"$1\"",
    "set -- eval '§'; \"$@\"",
    'set -- §; "$@"',
    'set -- x §; shift; "$@"',
    "set -- a '§'; shift; eval \"$1\"",
    "set -- '§'; eval \"$@\"",
    "set -- '§'; eval $*",
    "set -- '§'; eval \"${1}\"",
    "set -- '§'; bash -c \"$1\"",
    "set -- '§'; for x; do eval \"$x\"; done",
    // Where set's options end: no --, after an option, at -.
    "set '§'; eval \"$1\"",
    "set -e -- '§'; eval \"$1\"",
    "set - '§'; eval \"$1\"",
    // After -- or -, a word that looks like -o is an operand.
    "set -- -o '§'; eval \"$2\"",
    "set - -o '§'; eval \"$2\"",
    "set -euo pipefail '§'; eval \"$1\"",
    "set +o pipefail '§'; eval \"$1\"",
    "set -oo pipefail errexit '§'; eval \"$1\"",
    // -o takes no word that starts with - as its name: -- ends the options.
    "set -o -- -o '§'; eval \"$2\"",
    // A word the hook does not know can be --: it starts the operands.
    "read n; set -o $n -o '§'; eval \"$2\"",
    "read o; set $o -o '§'; eval \"$2\"",
    // A set the check reads as bash does.
    "builtin set -- '§'; eval \"$1\"",
    "command set -- '§'; eval \"$1\"",
    "time set -- '§'; eval \"$1\"",
    '"se"t -- \'§\'; eval "$1"',
    "s\\et -- '§'; eval \"$1\"",
    "x=set; $x -- '§'; eval \"$1\"",
    'eval "set -- \'§\'"; eval "$1"',
    'x=\'§\'; set -- "$x"; eval "$1"',
    // A function named set keeps the function reading: all its arguments.
    "set(){ eval \"$2\"; }; set -o '§'",
  ];
  const rows = FORMS.flatMap((form) => HIDDEN.map((body) => [form, body]));
  it.each(rows)("%p | %p", (form, body) => {
    expect(reason(at(form, body))).toBe(reason(body));
  });

  it.each(FORMS)("%p with a harmless payload", (form) => {
    allows(at(form, "echo hi"));
  });

  // The word after an o in an option cluster is an option name, not a
  // value: bash refuses the name and keeps the parameters.
  const NAMES = ["set -o '§'", "set +o '§'", "set -eo '§'"];
  const named = NAMES.flatMap((form) => HIDDEN.map((body) => [form, body]));
  it.each(named)("%p | %p allows", (form, body) => {
    allows(`${at(form, body)}; eval "$1"`);
  });

  it("reads the operands joined as one line", () => {
    const line = (t: string) =>
      `T=${t}; D=~/.isomux; set -- '$T' '$D/x'; eval "$*"`;
    expect(reason(line("touch"))).toBe(reason("touch ~/.isomux/x"));
    allows(line("echo"));
  });

  // Each operand may start a command: a long literal list stays within
  // the line's budget.
  it("allows a set with many operands", () => {
    const words = Array.from({ length: 300 }, (_, k) => `src/a${k}.ts`);
    allows(`set -- ${words.join(" ")}; ls "$@"`);
  });
});
