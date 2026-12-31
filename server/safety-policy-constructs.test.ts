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
    // It may stand inside a word (task 704de0c3).
    ["wc -l --files0-from=<(pkill node)", "pkill node"],
    ["echo x<(pkill node)", "pkill node"],
    ["echo x>(pkill node)", "pkill node"],
    ["echo 2>(pkill node)", "pkill node"],
    ['echo "$a"<(pkill node)y', "pkill node"],
    ["v=<(pkill node)", "pkill node"],
    // A case in it, inside $( ), keeps its pattern's ).
    ['echo "$(echo x<(case a in a) :;; esac); pkill node)"', "pkill node"],
    ["echo x<(touch ~/.isomux/x)", "touch ~/.isomux/x"],
    ["echo x<(cat .env)", "cat .env"],
  ])("%p", (command, bare) => {
    expect(reason(command)).toBe(reason(bare));
  });

  it.each([
    "diff <(ls /tmp) <(ls ~/.isomux)",
    "diff --from-file=<(ls /tmp) /tmp/a",
    "v=<(ls /tmp)",
  ])("allows the harmless %p", allows);
});

// bash ends the body at the closing backtick, so the next line is a command.
describe("a heredoc in backticks with no body in them", () => {
  it.each([
    "x=`cat <<E`\n§\nE",
    'x="`cat <<E`"\n§\nE',
    "x=$(echo `cat <<E`)\n§\nE",
    "x=`echo \\`cat <<E\\``\n§\nE",
  ])("%j", (form) => {
    expect(reason(form.replace("§", "pkill node"))).toBe(reason("pkill node"));
  });

  it.each(["x=`cat <<E\npkill node\nE\n`; ls", "x=$(cat <<E)\npkill node\nE"])(
    "allows the body %j",
    allows,
  );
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

  // bash refuses the redirect, and an interactive one runs the next line.
  it.each(["cat <\n", "cat < < ||\n", "echo x >\n"])(
    "reads the command after %j, a redirect with no target",
    (start) => {
      expect(reason(`${start}touch ~/.isomux/x`)).toBe(stateRoot);
    },
  );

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

// The words after a shell's -c line, after -s, or after its script are $0
// and the positional parameters, and the line may run them: "$@" as a
// command, one of them as a line (eval "$1"), or the parameters joined
// (eval "$*"). The line reads them with the values of the child shell. The
// arguments of source and . are positional parameters in this shell (task
// 52b95e34). Each bash, dash and sh form checked in bash 5.2.21 with a
// harmless payload.
describe("a value given to a shell's line or script", () => {
  const FORMS = [
    "bash -c 'eval \"$1\"' _ '§'",
    "bash -c '\"$@\"' _ eval '§'",
    "sh -c 'eval \"$0\"' '§'",
    "dash -c 'eval \"$1\"' _ '§'",
    "bash -c 'shift; eval \"$1\"' _ x '§'",
    "bash -c 'for a; do eval \"$a\"; done' _ '§'",
    "bash -c 'set -- \"$2\"; eval \"$1\"' _ x '§'",
    // After the line, -- and an option-like word are $0.
    "bash -c -- 'eval \"$1\"' -- '§'",
    "bash -c 'eval \"$1\"' -x '§'",
    "bash -O extglob -c 'eval \"$1\"' _ '§'",
    // A stdin script: the operands are $1 and on.
    "bash -s '§' <<< 'eval \"$1\"'",
    "echo 'eval \"$1\"' | bash -s '§'",
    // A script operand, read by the check or not.
    "bash <(echo 'eval \"$1\"') '§'",
    "bash /dev/stdin '§' <<< 'eval \"$1\"'",
    "bash x.sh '§'",
    "source /dev/stdin '§' <<< 'eval \"$1\"'",
    ". <(echo 'eval \"$1\"') '§'",
    "source x.sh '§'",
    // A shell that another command runs.
    "env bash -c 'eval \"$1\"' _ '§'",
    "sudo bash -c 'eval \"$1\"' _ '§'",
    "find . -exec sh -c 'eval \"$1\"' _ '§' \\;",
    "xargs -0 sh -c 'eval \"$1\"' _ '§'",
    // xargs -0 and -d keep the blanks of an input item in one word.
    "xargs -0 sh -c 'eval \"$1\"' _ <<< '§'",
    "echo '§' | xargs -d '\\n' sh -c 'eval \"$1\"' _",
    // Shells whose option parse was not checked.
    "zsh -c 'eval \"$1\"' _ '§'",
    "tcsh -c 'eval $argv[1]' '§'",
  ];
  const rows = FORMS.flatMap((form) => HIDDEN.map((body) => [form, body]));
  it.each(rows)("%p | %p", (form, body) => {
    expect(reason(at(form, body))).toBe(reason(body));
  });

  it.each(FORMS)("%p with a harmless payload", (form) => {
    allows(at(form, "echo hi"));
  });

  // Each parameter may start a command ("$@"): no word is a line.
  const COMMANDS = [
    "bash -c '\"$@\"' _ §",
    "bash -c 'shift; \"$@\"' _ x §",
    "find . -exec sh -c '\"$@\"' _ § \\;",
    "source x.sh §",
  ];
  const commands = COMMANDS.flatMap((form) =>
    HIDDEN.map((body) => [form, body]),
  );
  it.each(commands)("%p | %p", (form, body) => {
    expect(reason(at(form, body))).toBe(reason(body));
  });

  // No parameter alone is a line that reads .env: only the parameters
  // joined are. fish and tcsh give no $0, so their first word is a
  // parameter too.
  it.each([
    "bash -c 'eval \"$*\"' _ §",
    "bash -s § <<< 'eval \"$*\"'",
    "bash x.sh §",
    "source x.sh §",
    "fish -c 'eval $argv' §",
  ])("reads the parameters joined as one line | %p", (form) => {
    expect(reason(at(form, "'cat -n' .env"))).toBe(reason("cat -n .env"));
    allows(at(form, "'echo -n' .env"));
  });

  // A child shell gets the names the line exports; source runs in this
  // shell, with every name the line sets.
  it("reads a parameter with the values of the shell that runs it", () => {
    const set = "P='touch ~/.isomux/x'";
    const write = reason("touch ~/.isomux/x");
    expect(reason(`export ${set}; bash -c 'eval "$1"' _ '$P'`)).toBe(write);
    expect(reason(`${set}; source /dev/stdin '$P' <<< 'eval "$1"'`)).toBe(
      write,
    );
  });

  // A parameter runs in the folder its runner is in then: after a cd in
  // the shell's line, or in a child that a wrapper starts in another
  // folder. The refusal names the state root or a folder the hook cannot
  // resolve. Each row checked in bash 5.2.21 with a scratch folder.
  it.each([
    "bash -c 'cd ~/.isomux; eval \"$1\"' _ 'touch x'",
    "bash -c 'cd ~/.isomux; \"$@\"' _ touch x",
    "bash -s 'touch x' <<< 'cd ~/.isomux; eval \"$1\"'",
    "set -- 'touch x'; env -C ~/.isomux bash -c \"$1\"",
    "set -- 'touch x'; bash -c 'cd ~/.isomux; eval \"$1\"' _ \"$1\"",
    "f(){ env -C ~/.isomux bash -c \"$1\"; }; f 'touch x'",
    "read c; $c -- 'touch x'; env -C ~/.isomux bash -c \"$1\"",
    // c can be set, and the later runner runs after a cd, or after two
    // more names the hook cannot read (cd and eval "$1").
    "read c; $c -- 'touch x'; cd ~/.isomux; eval \"$1\"",
    "read c d e; $c -- 'touch x'; $d; $e",
    // A data word is the cd: ${@:1:2} runs cd ~/.isomux.
    "bash -c '${@:1:2}; eval \"$3\"' _ cd ~/.isomux 'touch x' \"$(ls a)\"",
  ])("reads a parameter in the folder it runs in | %p", (command) => {
    expect([
      reason("touch ~/.isomux/x"),
      reason('cd "$(ls a)"; touch x'),
      reason("read c; $c; touch x"),
    ]).toContain(reason(command));
  });

  // A word such as . or cd that no command runs moves nothing.
  it.each([
    "bash -c 'eval \"$1\"' _ 'touch x'",
    "set -- 'touch x'; bash -c \"$1\"",
    "bash -c '${@:1:2}; eval \"$3\"' _ echo ~/.isomux 'touch x' \"$(ls a)\"",
    "$SHELL -c 'echo hi > out.txt'; ls .",
    "read c; $c 'echo hi > out.txt'; find . -name x",
    "f(){ eval \"$1\"; }; f 'echo hi > out.txt'; git add .",
  ])("allows %p, which writes in this folder", (command) => allows(command));

  // A command that starts at a parameter is no unlisted program, as one
  // that starts at a function's argument is not.
  it.each([
    "bash -c 'cat \"$1\"' _ ~/.isomux/x",
    "find ~/.isomux -name '*.json' -exec sh -c 'jq . \"$1\"' _ {} \\;",
    "sh -c 'grep foo \"$1\"' _ {}",
    "bash -c 'echo \"$1\"' _ 'a b'",
    "bash x.sh 'a b' $(ls a)",
  ])("allows %p", (command) => allows(command));

  it("still reads a parameter as a write target of the line", () => {
    expect(reason("bash -c 'rm \"$1\"' _ ~/.isomux/x")).toBe(
      reason("rm ~/.isomux/x"),
    );
  });

  // Each parameter may start a command: a long literal list stays within
  // the line's budget.
  it("allows a shell line with many parameters", () => {
    const words = Array.from({ length: 300 }, (_, k) => `src/a${k}.ts`);
    allows(`bash -c 'ls "$@"' _ ${words.join(" ")}`);
  });
});

// A command whose name the hook cannot read (command output, or a value it
// does not know) can be eval, set, source, a function or a shell: each
// literal argument with shell syntax is a line, all of them joined are a
// line, and a command may start at each later word (task 52b95e34). Each
// form checked in bash 5.2.21 with a harmless payload.
describe("a command named by a value the hook cannot read", () => {
  const FORMS = [
    "c=$(echo eval); $c '§'",
    "$(echo eval) '§'",
    "`echo eval` '§'",
    "\"$X\" '§'",
    "$1 '§'",
    "${c:-eval} '§'",
    "read c; $c '§'",
    // c can be set, and a later eval reads the operand.
    "read c; $c -- '§'; eval \"$1\"",
    "read c; $c -c 'eval \"$1\"' _ '§'",
    // An unquoted name can split into a shell and its -c.
    "read c; sudo $c '§'",
  ];
  const rows = FORMS.flatMap((form) => HIDDEN.map((body) => [form, body]));
  it.each(rows)("%p | %p", (form, body) => {
    expect(reason(at(form, body))).toBe(reason(body));
  });

  it.each(FORMS)("%p with a harmless payload", (form) => {
    allows(at(form, "echo hi"));
  });

  // c can be command, sudo -u or a function that shifts: a command may
  // start at each later word. A word that names a path is a write target
  // of the unknown command already, so these bodies name none.
  const COMMANDS = ["read c; $c §", "read c; $c x §", "$(echo command) §"];
  const commands = COMMANDS.flatMap((form) =>
    ["cat .env", "pkill node"].map((body) => [form, body]),
  );
  it.each(commands)("%p | %p", (form, body) => {
    expect(reason(at(form, body))).toBe(reason(body));
  });

  it("reads the arguments joined as one line", () => {
    expect(reason("read c; $c 'cat -n' .env")).toBe(reason("cat -n .env"));
    allows("read c; $c 'echo -n' .env");
  });

  // A name the line gives a known value is that command, as the write
  // check reads it.
  it.each(HIDDEN)("c=echo; $c '%s' allows", (body) => {
    allows(`c=echo; $c '${body}'`);
  });

  it.each([
    "$EDITOR 'my file.txt'",
    "\"$PY\" -c 'import sys; print(sys.argv)' a b",
    "$(command -v python3) -c 'print(1)'",
  ])("allows %p", (command) => allows(command));

  // An argument that "$@" may start a command at is no assignment of the
  // command before it: f's quoted subscript is data, and X keeps /tmp/a.
  it.each([
    'f(){ :; }; f "a[\\$(touch ~/.isomux/x)]=$Y" z',
    'set -- "a[\\$(touch ~/.isomux/x)]=$Y" z',
    "f(){ :; }; X=/tmp/a; f X=~/.isomux z; touch $X/y",
    "set -- X=~/.isomux z; X=/tmp/a; touch $X/y",
  ])("allows %p", (command) => allows(command));

  it("allows an unknown command with many arguments", () => {
    const words = Array.from({ length: 300 }, (_, k) => `src/a${k}.c`);
    allows(`"$CC" -c ${words.join(" ")}`);
  });
});

// bash reads a reserved word with no separator before it after the head
// `for (( ))` or `for NAME`, and after a ]], a (( )), a group and a closing
// word (task a40c9aa2). The body runs, so it gets the verdict of the form
// with a ; there. Each row was checked with bash -n.
describe("a body with no separator before it", () => {
  const HEADS = [
    "for ((i=0;i<2;i++)) { §; }",
    "for ((i=0;i<2;i++)) \\\n{ §; }",
    "for ((i=0;i<2;i++)) do §; done",
    "for f do §; done",
    "select f do §; done",
    "if [[ a ]] then §; fi",
    "if ! [[ a && b ]] then §; fi",
    "while [[ a ]] do §; done",
    "until [[ a ]] do §; done",
    "if :; then [[ a ]] else §; fi",
    "if :; then [[ a ]] elif §; then :; fi",
    "if if :; then [[ a ]] fi then §; fi",
    "if while :; do [[ a ]] done then §; fi",
    "if case a in a) [[ a ]] esac then §; fi",
    "if { [[ a ]] } then §; fi",
    // The for of a longer command, and a body in a body.
    "time for ((;;)) { §; }",
    "coproc for f do §; done",
    "g() for ((;;)) { §; }",
    "function g for f do §; done",
    "for ((;;)) { for f do §; done; }",
  ];
  // One command for each rule: write, read, kill, destructive. git with -C,
  // since a plain git reset --hard is refused from the raw line.
  const RUNS = [...HIDDEN, "git -C a reset --hard"];
  it.each(HEADS.flatMap((form) => RUNS.map((body) => [form, body])))(
    "%p | %p",
    (form, body) => {
      expect(reason(at(form, body))).toBe(reason(body));
    },
  );

  it.each(HEADS)("%p with a harmless body", (form) => {
    allows(at(form, "ls ~/.isomux"));
  });

  it("gives the names a body sets to the rest of the line", () => {
    expect(reason("D=/tmp/a; for ((;;)) { D=~/.isomux; }; touch $D/x")).toBe(
      reason("touch ~/.isomux/x"),
    );
  });

  // The whole block is the child of the pipe, so the cd in it counts for
  // the rest of its body.
  it.each([
    "echo a | if ((1))§ then cd ~/.isomux; touch x; fi",
    "echo a | if [[ a ]]§ then cd ~/.isomux; touch x; fi",
    "echo a | while ((1))§ do cd ~/.isomux; touch x; done",
  ])("reads the folder in %p as with a ;", (form) => {
    expect(reason(at(form, ""))).toBe(reason(at(form, ";")));
  });

  // The same words as data: no command starts there.
  it.each([
    "echo for f do touch ~/.isomux/x",
    'echo "for" f do touch ~/.isomux/x',
    "cat ~/.isomux/a then do",
    "echo ]] then touch ~/.isomux/x",
    "[[ a == do ]] && echo then ~/.isomux/x",
    '[[ a ]] && echo "]]" then touch ~/.isomux/x',
    "for f in for x do; do echo touch ~/.isomux/x; done",
  ])("allows %p", (command) => allows(command));

  // The elements of an array are data too, and stay one list.
  it.each([
    "a=(fi then ~/.isomux/x); touch ${a[2]}",
    "declare -a a=(for f do ~/.isomux/x); touch ${a[3]}",
  ])("reads every element in %p", (command) => {
    expect(reason(command)).toBe(reason("touch ~/.isomux/x"));
  });
  it("runs no element of an array", () => {
    allows("a=(if fi then pkill node); echo ${a[0]}");
  });
  it("reads a body after an array", () => {
    const command = "a=(x); if [[ a ]] then touch ~/.isomux/x; fi";
    expect(reason(command)).toBe(reason("touch ~/.isomux/x"));
  });

  // In "$( )", a case that is not seen ends the substitution at its
  // pattern's ), and what it runs is read as quoted text.
  describe("in a quoted substitution, with a case", () => {
    const BLOCKS = [
      "for ((;;)) { §; }",
      "for ((;;)) do §; done",
      "for f do §; done",
      "select f do §; done",
      "if [[ a ]] then §; fi",
      "if :; then [[ a ]] else §; fi",
      "if ((1)) then §; fi",
      "if (:) then §; fi",
      "if { :; } then §; fi",
      "if if :; then :; fi then §; fi",
      "while while :; do :; done do §; done",
      "if case b in b) :;; esac then §; fi",
    ];
    const quoted = (form: string, body: string) =>
      `x="$(${at(form, `case b in b) ${body};; esac`)})"`;
    it.each(BLOCKS.flatMap((form) => HIDDEN.map((body) => [form, body])))(
      "%p | %p",
      (form, body) => {
        expect(reason(quoted(form, body))).toBe(reason(body));
      },
    );

    it.each(BLOCKS)("%p with a harmless body", (form) => {
      allows(quoted(form, "ls ~/.isomux"));
    });

    // No case starts here, so the first ) ends the substitution and the
    // rest is text.
    it.each([
      'x="$(echo ]] then case b in b) pkill node"',
      'x="$(echo for f do case b in b) pkill node"',
      'x="$(echo fi then case b in b) pkill node"',
      'x="$(echo a; echo } then case b in b) pkill node"',
      'x="$([[ a ]] && echo then case b in b) pkill node"',
    ])("allows %p", (command) => allows(command));
  });
});
