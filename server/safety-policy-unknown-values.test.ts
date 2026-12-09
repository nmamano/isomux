// A shell write target passes only when the hook knows every value bash can
// give it (task 0b12c74c, merged with c816e271). A glob is known as a pattern:
// it is denied when some path it can match would be denied as a literal.
// A positional or special parameter, a name bash sets by itself, a name on a
// line with a setter the hook does not follow, an operator the hook does not
// compute, and command output are unknown: a write through one fails closed.

import { describe, expect, it } from "bun:test";
import { homedir, userInfo } from "os";
import { basename, dirname } from "path";
import { STATE_ROOT } from "./config.ts";
import { unitPrefixFor } from "./office-units.ts";
import { evaluateProposedAction, type PolicyContext } from "./safety-policy.ts";
import { AGENT_ROOT, AGENT_ROOT_IS_DEFAULT } from "./split/roots.ts";

// These commands are classified only; none of them execute.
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

// Reference denials: a literal write to office state, and a write target
// the hook cannot resolve.
const stateRoot = reason("cp a ~/.isomux/x");
const nonLiteral = reason('cat > "$X/.isomux/x"');

describe("a glob in a write target", () => {
  // Each glob row, with a literal path it can match. The literal is denied
  // too, so the row tests the glob and not the path. bun's preload moves the
  // state root to a temp dir; ~/.isomux and .isomux in the home folder still
  // resolve to it, and an absolute path names it as it is.
  const root = STATE_ROOT;
  const name = basename(root);
  it.each([
    // The task's lines.
    ["touch .isom*", "touch .isomux"],
    ["touch .isomu?/x", "touch .isomux/x"],
    ['D=".isom*"; touch $D', 'D=".isomux"; touch $D'],
    ['D=".isomu?/x"; touch $D', 'D=".isomux/x"; touch $D'],
    // Each glob form, and each place a write target sits.
    ["touch .isomu[x]/y", "touch .isomux/y"],
    ["touch .isomu[!a]/y", "touch .isomux/y"],
    ["touch ~/.isom*/x", "touch ~/.isomux/x"],
    [`touch ${root.slice(0, -1)}?/x`, `touch ${root}/x`],
    ["echo hi > .isom*/x", "echo hi > .isomux/x"],
    ["cp x .isom*", "cp x .isomux"],
    ["cp -t .isom* x", "cp -t .isomux x"],
    [
      "for f in ~/.isom*; do touch $f/x; done",
      "for f in ~/.isomux; do touch $f/x; done",
    ],
    // * may match a leading dot: dotglob can be on.
    ["touch ~/*/x", "touch ~/.isomux/x"],
    ["rm -r ~/.i*", "rm -r ~/.isomux"],
    // globstar spans any number of segments.
    ["touch ~/**/x", "touch ~/.isomux/x"],
    [`touch ${dirname(dirname(root))}/**/${name}/x`, `touch ${root}/x`],
    // extglob matches any name.
    ["shopt -s extglob; touch .isomu@(x)/y", "touch .isomux/y"],
    ["shopt -s extglob; touch ~/!(nil)/x", "touch ~/.isomux/x"],
    // nocaseglob can be on.
    ["touch ~/.ISOMU?/x", "touch ~/.isomux/x"],
    // A quoted ) does not close an extglob group: the touch is a command.
    ["echo @(a|')'); touch ~/.isomux/x", "touch ~/.isomux/x"],
    ['echo @(a|")"); touch ~/.isomux/x', "touch ~/.isomux/x"],
  ])("denies %p as it denies the path it can match", (glob, literal) => {
    const expected = reason(literal);
    expect(reason(glob)).toBe(expected);
  });

  it.each([
    // bash expands braces first, then ~, then the glob.
    "touch .isomu{x,y}/z",
    "touch {~,/tmp}/.isomu?/x",
    "touch {/tmp/a,~}/.isomux/x",
  ])("expands braces before it matches: %p", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  it("resolves a .. from a brace before it matches", () => {
    expect(reason("touch {..,a}/.isomu?/x", { cwd: `${home}/sub` })).toBe(
      stateRoot,
    );
  });

  it.each([
    // .* can match .. (globskipdots off, or bash before 5.2), so the
    // directory it names is unknown.
    `shopt -u globskipdots; cd /tmp && touch .*${home}/.isomu?/x`,
    "touch .?/x",
    "cd /tmp && echo hi > .*/y",
  ])("fails closed on a segment that can match . or ..: %p", (command) => {
    expect(reason(command, { cwd: "/tmp" })).toBe(nonLiteral);
  });

  it.each([
    ["rm -f /tmp/t-x/*.log", "/tmp"],
    ["touch /tmp/t-x/*/y", "/tmp"],
    ["cp a /tmp/t-x/**/y", "/tmp"],
    ["D=/tmp/t-x; touch $D/*.log", "/tmp"],
    ["for f in /tmp/t-x/*.log; do mv $f $f.bak; done", "/tmp"],
    // * never matches . or .., even with dotglob.
    ["touch *", "/tmp/t-x"],
    // A segment that cannot be .isomux.
    ["touch ~/nil/*.txt", home],
    ["touch ~/a*/x", home],
    ["touch ~/.isomux-*/x", home],
    ["touch ~/.isomu?x/y", home],
    // A literal path is case-sensitive.
    ["touch ~/.ISOMUX/x", home],
    // Reads of a glob stay allowed.
    ["cat ~/.isom*/x", home],
    ["cp ~/.isom*/x /tmp/t-x/", home],
  ])("allows %p", (command, cwd) => {
    expect(decide(command, { cwd }).decision).toBe("allow");
  });
});

describe("a glob in a systemd unit path", () => {
  const HOME = "/home/probe";
  const OFFICE = "isomux-office-a.service";
  const PREFIX = unitPrefixFor(AGENT_ROOT, AGENT_ROOT_IS_DEFAULT);
  const context: PolicyContext = {
    cwd: "/tmp/probe-project",
    shellHome: HOME,
    officeUnit: OFFICE,
  };
  const environment = reason("touch ~/.config/environment.d/x.conf", context);
  const unit = reason(`touch ~/.config/systemd/user/${OFFICE}`, context);

  it("denies a glob that can match the manager's environment", () => {
    expect(reason("touch ~/.config/environment.?/x.conf", context)).toBe(
      environment,
    );
    expect(reason("touch ~/.config/systemd/user.con?", context)).toBe(
      environment,
    );
  });

  it("denies a glob that can match a unit directory", () => {
    expect(reason(`touch ~/.config/systemd/use?/${OFFICE}`, context)).toBe(
      unit,
    );
    expect(reason(`touch ~/.config/*/user/${PREFIX}a.service`, context)).toBe(
      unit,
    );
  });

  it.each([
    "touch ~/.config/systemd/user/isomux-*",
    "touch ~/.config/systemd/user/*.service",
  ])("fails closed on a glob unit entry: %p", (command) => {
    expect([unit, nonLiteral]).toContain(reason(command, context));
  });

  it("fails closed on a name -O takes from an unknown URL", () => {
    // curl saves the URL under its last path segment: any unit name.
    const command =
      'for f in $(ls /tmp/t-x); do curl -O "https://example.com/$f"; done';
    expect([unit, nonLiteral]).toContain(
      reason(command, { ...context, cwd: `${HOME}/.config/systemd/user` }),
    );
  });

  it("allows a glob outside the unit directories", () => {
    expect(decide("touch ~/.config/foo/*.conf", context).decision).toBe(
      "allow",
    );
  });
});

describe("a positional or special parameter in a write target", () => {
  it.each([
    // The lines of c816e271.
    'set -- -t ~/.isomux; cp "$@" x',
    "bash -c 'touch $1' _ ~/.isomux/x",
    "bash -c 'touch \"$0\"' ~/.isomux/x",
    'f() { touch "$1"; }; f ~/.isomux/x',
    // Each parameter that can hold a path.
    "touch $1",
    'touch "${1}/x"',
    "touch ${10}",
    'touch "$*"',
    "touch ${@:2}",
    "touch ${!#}",
    'ls ~/.isomux/x; touch "$_"',
    // A for loop with no list walks "$@".
    'for f; do touch "$f/x"; done',
    'for f in "$@"; do touch "$f"; done',
    // The cost Nil chose: these fail closed too.
    'find . -exec sh -c \'mv "$1" "${1%.a}.b"\' _ {} \\;',
    // A positional parameter that makes another word the target.
    "bash -c 'cp \"$1\" ~/.isomux x' _ -t",
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });

  it.each([
    "echo $$ > /tmp/t-x/pid",
    "echo $? > /tmp/t-x/rc",
    "touch /tmp/t-x/$#",
    "touch /tmp/t-x/a$!",
    "echo $- > /tmp/t-x/flags",
    // A positional parameter that is not a write target.
    "bash -c 'cat \"$1\" > /tmp/t-x/out' _ ~/.isomux/x",
  ])("allows %p, which holds no path", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
});

describe("a name bash sets by itself", () => {
  it.each([
    "_",
    "OLDPWD",
    "DIRSTACK",
    "BASH_REMATCH",
    "REPLY",
    "OPTARG",
    "MAPFILE",
    "COPROC",
    "BASH_ARGV",
    "BASH_ARGV0",
    "BASH_SOURCE",
    "FUNCNAME",
    "READLINE_LINE",
  ])("denies a write through $%s", (name) => {
    expect(reason(`touch "\${${name}}/x"`)).toBe(nonLiteral);
    expect(reason(`cp a \${${name}[0]}/x`)).toBe(nonLiteral);
  });

  it.each([
    "[[ ~/.isomux =~ .* ]]; touch ${BASH_REMATCH[0]}/x",
    "getopts a: o -a ~/.isomux; touch $OPTARG/x",
    "read <<< ~/.isomux; touch $REPLY/x",
    // bash: ~/.isomux/x. The directory is /tmp, so the hook sees /tmp/x.
    'cd ~/.isomux; cd /tmp && touch "$OLDPWD/x"',
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });

  it("resolves $PWD to the directory when the line does not move", () => {
    const parent = { cwd: dirname(STATE_ROOT) };
    expect(reason(`touch ${STATE_ROOT}/x`, parent)).toBe(stateRoot);
    expect(reason(`touch "$PWD/${basename(STATE_ROOT)}/x"`, parent)).toBe(
      stateRoot,
    );
    expect(reason("touch $PWD/x", { cwd: STATE_ROOT })).toBe(stateRoot);
    expect(decide('touch "$PWD/x"', { cwd: "/tmp" }).decision).toBe("allow");
  });

  it("fails closed on $PWD after a directory change", () => {
    expect(reason('cd /tmp; touch "$PWD/x"')).toBe(nonLiteral);
    expect(reason('pushd /tmp; touch "$PWD/x"')).toBe(nonLiteral);
    expect([nonLiteral, stateRoot]).toContain(
      reason('cd ~/.isomux && touch "$PWD/x"'),
    );
  });
});

describe("a line with a setter the hook does not follow", () => {
  it.each([
    // The setter names the name in the target.
    "eval 'D=~/.isomux'; touch $D/x",
    "source /tmp/t-x/env.sh; touch $D/x",
    ". /tmp/t-x/env.sh; touch $D/x",
    "read D <<< ~/.isomux; touch $D/x",
    "read -a A <<< ~/.isomux; touch ${A[0]}/x",
    'mapfile -t A < /tmp/t-x/l; touch "${A[0]}"',
    'readarray A < /tmp/t-x/l; touch "${A[0]}"',
    "getopts a: D -a ~/.isomux; touch $D/x",
    "wait -p D; touch $D/x",
    // Every untracked name is unknown, not only the one the setter names.
    "read -d '' X <<< a; touch $D/x",
    "printf -v X %s a; touch $D/x",
    "coproc cat; touch $D/x",
    // The mv source is written too.
    'while read f; do mv "$f" /tmp/out/; done < /tmp/list',
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });

  it.each([
    // The target is literal, or the name is only read.
    "read X; echo $X > /tmp/t-x/out",
    "read D; cat $D",
    'while read f; do cat "$f" >> /tmp/out/all; done < /tmp/list',
    // No setter on the line: an untracked name holds what the office gave.
    "touch $D/x",
  ])("allows %p", (command) => {
    expect(decide(command, { cwd: "/tmp" }).decision).toBe("allow");
  });
});

describe("an operator on a name the line never sets", () => {
  it.each([
    // bash: /home/<user>/.isomux/x.
    'touch "${USER/*/$HOME\\/.isom}ux/x"',
    "touch ${U%/*}/x",
    "touch ${U:0:3}/x",
    "touch ${U^^}/x",
    "touch ${U@P}/x",
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });

  it.each(["mkdir -p ${TMPDIR:-/tmp}/foo", "cp a ${U:-/tmp/b}"])(
    "allows a default operator: %p",
    (command) => {
      expect(decide(command, { cwd: "/tmp" }).decision).toBe("allow");
    },
  );
});

describe("command output in a write target", () => {
  it.each([
    'touch "$(echo ~/.isomu""x)/x"',
    'touch "$(cat /tmp/p)"',
    "touch `cat /tmp/p`",
    "D=$(cat /tmp/p); touch $D/x",
    "x=$(mktemp); echo hi > $x",
    'echo hi > "$(git rev-parse --show-toplevel)/x"',
    "touch /tmp/t-x/log-$(date +%s)",
    // A command that writes, with an unknown word.
    'cp "$(cat /tmp/p)" /tmp/t-x/out',
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });

  it.each([
    'echo "$(date)" > /tmp/t-x/log',
    'cat "$(mktemp)"',
    'cat "$(cat /tmp/p)" > /tmp/t-x/out',
    "D=$(mktemp); cat $D",
    // Arithmetic gives a number, not command output.
    "touch /tmp/t-x/$((1 + 2))",
  ])("allows %p", (command) => {
    expect(decide(command, { cwd: "/tmp" }).decision).toBe("allow");
  });
});

describe("an unknown word in a command that may write", () => {
  it.each([
    // One quoted word, but bash gives the command its text: a flag, an
    // operand or a script that names the write target.
    // bash: cp -t ~/.isomux x.
    'read T; cp "$T" ~/.isomux x',
    // bash: dd of=~/.isomux/x.
    'read X; dd if=/dev/zero "$X"',
    // f can be --target-directory=~/.isomux.
    'while read f; do cp "$f" /tmp/out/; done < /tmp/list',
    // The mv source is written too.
    'while read f; do mv "$f" /tmp/out/; done < /tmp/list',
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });

  it("denies a sed script from an unknown word", () => {
    // bash: sed 'w ~/.isomux/x' /tmp/a. The hook refuses the script it
    // cannot check (task 21214cfa).
    expect(reason('read S; sed "$S" /tmp/a')).toBe(
      reason("sed '1e true' /tmp/a"),
    );
  });
});

// curl takes a quoted word after a data option as that option's value,
// whatever its text, so an unknown value there adds no write; the -o target
// is still checked (task 4226708c). f comes from command output: unknown.
describe("an unknown value curl sends as data", () => {
  const loop = (body: string) => `for f in $(ls /tmp/t-x); do ${body}; done`;
  const url = "localhost:4000/r";

  it.each([
    "-d",
    "--data",
    "--data-ascii",
    "--data-binary",
    "--data-raw",
    "--data-urlencode",
    "--json",
    "-H",
    "--header",
    "--proxy-header",
    "-F",
    "--form",
    "--form-string",
    "--url-query",
  ])("allows an unknown value of %p next to -o", (option) => {
    // The enabling condition: f is unknown, so the same word as the -o
    // target fails closed.
    expect(reason(loop(`curl -s -o /dev/null -o "x$f" ${url}`))).toBe(
      nonLiteral,
    );
    expect(
      decide(loop(`curl -s -o /dev/null ${option} "x$f" ${url}`)).decision,
    ).toBe("allow");
  });

  it.each([
    // The task's line.
    loop(
      `curl -s -o /dev/null -X POST localhost:4000/api/agents/a/read-file -H 'Content-Type: application/json' -d "{\\"path\\":\\"/tmp/t-x/$f\\"}"`,
    ),
    loop(`curl -s -o /tmp/t-x/out -H "X: $f" ${url}`),
    // The value attached to its option.
    loop(`curl -o /tmp/t-x/out --data="$f" ${url}`),
    loop(`curl -o /tmp/t-x/out -sd"$f" ${url}`),
    // An earlier unknown data value does not move the parse.
    loop(`curl -H "X: $f" -d "$f" -o /tmp/t-x/out ${url}`),
    // Quoted command output is one word too.
    `curl -o /tmp/t-x/out -d "$(cat /tmp/t-x/p)" ${url}`,
    // A URL whose first character is literal and not - is never an
    // option.
    loop(`curl -o /tmp/t-x/out "localhost:4000/$f"`),
    // Earlier sent values and URLs that hold a name the office gives the
    // shell: one word each, whatever the value.
    loop(
      `curl -s -o /dev/null -H "Authorization: Bearer $ISOMUX_AGENT_TOKEN" -d "$f" ${url}`,
    ),
    loop(
      `curl -s -o /dev/null "localhost:4000/api/agents/$ISOMUX_AGENT_ID/read-file" -d "$f"`,
    ),
  ])("allows %p", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  it.each([
    // The -o target itself.
    loop(`curl -s -o "$f" ${url}`),
    loop(`curl -s -d x -o "/tmp/$f" ${url}`),
    loop(`curl -od"$f" ${url}`),
    // Unquoted: f can split into -o <path>.
    loop(`curl -o /tmp/t-x/out -d $f ${url}`),
    // An unquoted glob after the quotes: any number of words.
    loop(`curl -o /tmp/t-x/out -d "$f"* ${url}`),
    // "$@" and "${a[@]}" give any number of words.
    `curl -o /tmp/t-x/out -d "$@" ${url}`,
    `read -a a; curl -o /tmp/t-x/out -d "\${a[@]}" ${url}`,
    // Options whose value can name a written file.
    loop(`curl -o /tmp/t-x/out -w "$f" ${url}`),
    loop(`curl -o /tmp/t-x/out -K "$f" ${url}`),
    loop(`curl -o /tmp/t-x/out --variable "$f" ${url}`),
    loop(`curl -o /tmp/t-x/out --expand-data "$f" ${url}`),
    // A URL operand that can be an option: no literal first character, a
    // leading -, an unquoted reference, or the value of an option that is
    // not sent.
    loop(`curl -o /tmp/t-x/out "$f"`),
    loop(`curl -o /tmp/t-x/out "-$f"`),
    loop(`curl -o /tmp/t-x/out 'h'$f`),
    loop(`curl -o /tmp/t-x/out --url "x$f"`),
    // The unknown text is in the option, not its value.
    loop(`curl -o /tmp/t-x/out "--$f=x" ${url}`),
    loop(`curl -o /tmp/t-x/out "-s\${f}d" x ${url}`),
    // --hea reads as --header and as --head, which takes no value.
    loop(`curl -o /tmp/t-x/out --hea "$f" ${url}`),
    // An earlier word that bash expands can take the -d, so f is read as
    // an option: bash runs curl -o /tmp/t-x/out -H -d <f>.
    loop(`x=-H; curl -o /tmp/t-x/out $x -d "$f" ${url}`),
    loop(`x=-H; curl -o /tmp/t-x/out "$x" -d "$f" ${url}`),
    // A wrapper holds the word too.
    loop(`env curl -o /tmp/t-x/out -d "$f" ${url}`),
    loop(`timeout 5 curl -o /tmp/t-x/out -d "$f" ${url}`),
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });
});

describe("a command named by an unknown value", () => {
  it.each([
    // Its words can be write targets: each one is checked as one.
    "$(echo touch) ~/.isomux/x",
    "C=$(echo touch); $C ~/.isomux/x",
    'read C; "$C" ~/.isomux/x',
    "bash -c '\"$0\" ~/.isomux/x' touch",
    'read C; $C "$D"',
  ])("denies %p", (command) => {
    expect([stateRoot, nonLiteral]).toContain(reason(command));
  });

  it.each([
    'eval "$CMD"',
    'eval "$(fnm env)"',
    '"$(git rev-parse --show-toplevel)/s.sh" --x',
    "$(which python) /tmp/t-x/s.py",
  ])("allows %p, whose words name nothing protected", (command) => {
    expect(decide(command, { cwd: "/tmp" }).decision).toBe("allow");
  });
});

// bash expands the word after :- - := = :+ + and gives it as the value
// (task 8df2ed7f). A word the hook can resolve is followed as a path; one
// that holds command output, a reference, a quote or a ~ the hook does not
// expand is unknown, as a plain $( ) target is.
describe("a default or alternative word in a write target", () => {
  const forms = [":-", "-", ":=", "=", ":+", "+"];
  const outputs = ["$(cat /tmp/p)", "`cat /tmp/p`"];
  it.each(
    forms.flatMap((form) =>
      outputs.flatMap((output) => [
        `echo x > \${a${form}${output}}`,
        `echo x > \${a${form}${output}}/foo`,
      ]),
    ),
  )("denies command output in %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });

  it.each([
    // Plain `> $1` and `> $b` are unknown too.
    "echo x > ${a:-$1}",
    "b=$(cat /tmp/p); echo x > ${a:-$b}",
    "echo x > ${a:-${b:-$(cat /tmp/p)}}",
    "echo x > ${a:-a$(cat /tmp/p)}",
    // A name the line sets: its value and the word both count.
    "a=/tmp/t-x; echo x > ${a:-$(cat /tmp/p)}",
    "a=/tmp/t-x; echo x > ${a:+$(cat /tmp/p)}/foo",
    // An assignment keeps the unknown value.
    "b=${a:-$(cat /tmp/p)}; echo x > $b",
    "b=${a:+$(cat /tmp/p)}; touch $b/x",
  ])("denies an unknown word: %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });

  it.each([
    // bash expands a ~ in the word also mid-word, and ~user ~+ ~-, which
    // the hook does not resolve. a is empty, so bash uses the word.
    // bash: the state root.
    [`echo x > \${a:-~+}/${basename(STATE_ROOT)}/x`, dirname(STATE_ROOT)],
    // bash: <home>/.isomux/x.
    [`a=; echo x > \${a:-~${userInfo().username}}/.isomux/x`, "/tmp"],
    ["a=; echo x > /${a:-~}/.isomux/x", "/tmp"],
    // bash: the directory before the last cd, which the hook does not know.
    ["echo x > ${a:-~-}/x", home],
  ])("denies a ~ the hook does not expand: %p", (command, cwd) => {
    expect(reason(command, { cwd })).toBe(nonLiteral);
  });

  it.each([
    // The word is followed: a ~ at the start of the target, a glob, a
    // path, also when the line sets the name.
    "echo x > ${a:-~/.isomux}/x",
    "echo x > ${a:-~/.isom*}/x",
    `echo x > \${a:-${STATE_ROOT}}/x`,
    "a=/tmp/t-x; echo x > ${a:+~/.isomux/x}",
    `a=/tmp/t-x; echo x > \${a:+${STATE_ROOT}/x}`,
    "a=/tmp/t-x; b=${a:+~/.isomux}; echo x > $b/x",
    `a=/tmp/t-x; b=\${a:+${STATE_ROOT}}; echo x > $b/x`,
    // The other value: N under - and =, nothing under +.
    `a=${STATE_ROOT}; echo x > \${a:-/tmp/t-x}/x`,
    `a=${STATE_ROOT}; echo x > \${a=/tmp/t-x}/x`,
    `echo x > \${a:+/tmp/t-x}${STATE_ROOT}/x`,
    // A name Isomux sets to a state path stays one under each operator.
    "echo x > ${ISOMUX_HOME:+/tmp/t-x}/x",
  ])("denies a word that names office state: %p", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  it.each([
    "echo x > ${a:-/tmp/t-x/y}",
    "echo x > ${a:+/tmp/t-x}/foo",
    "echo x > ${a:?msg}/foo",
    "echo x > ${a-}/tmp/t-x/y",
    "a=/tmp/t-x; echo x > ${a:-/tmp/t-y}/z",
    "b=${a:-/tmp/t-x}; echo x > $b/y",
  ])("allows a word the hook resolves: %p", (command) => {
    expect(decide(command, { cwd: "/tmp" }).decision).toBe("allow");
  });

  it.each(["cat ${a:-.env}", "cat ${a:+.env}", "a=/tmp; cat ${a:-.env}"])(
    "reads the word as a file: %p",
    (command) => {
      expect(reason(command, { cwd: "/tmp" })).toBe(
        reason("cat .env", { cwd: "/tmp" }),
      );
    },
  );
});
