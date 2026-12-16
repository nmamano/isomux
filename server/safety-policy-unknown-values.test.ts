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
// A word the hook cannot read, in a command that may write.
const unknownWord = reason("cp $(ls a) x");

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
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });

  it.each([
    // A parameter that is a word of a command that may write: it can be
    // the option that makes another word the target.
    'set -- -t ~/.isomux; cp "$@" x',
    "bash -c 'cp \"$1\" ~/.isomux x' _ -t",
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(unknownWord);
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
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });

  it("denies a command that writes, with an unknown word", () => {
    expect(reason('cp "$(cat /tmp/p)" /tmp/t-x/out')).toBe(unknownWord);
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
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(unknownWord);
  });

  it("denies an mv source, which is written too", () => {
    expect(reason('while read f; do mv "$f" /tmp/out/; done < /tmp/list')).toBe(
      nonLiteral,
    );
  });

  it("denies a sed script from an unknown word", () => {
    // bash: sed 'w ~/.isomux/x' /tmp/a. The hook refuses the script it
    // cannot check (task 21214cfa).
    expect(reason('read S; sed "$S" /tmp/a')).toBe(
      reason("sed '1e true' /tmp/a"),
    );
  });
});

// A command that writes can also read: a curl URL, a sed or awk input file,
// a find start path, dd's if=, truncate's -r, openssl's -in. One quoted
// unknown word there adds no write, so the line passes on its real write
// target (task eb3749cc). The word is read as the parse sees it, as an
// operand or an option's value, whatever its text. The same word where the
// command writes, or where the command can write through it, fails closed.
describe("an unknown word a writer only reads", () => {
  const loop = (body: string) => `for f in $(ls /tmp/t-x); do ${body}; done`;
  const url = "localhost:4000/r";
  // Not the home folder: there the ./* that -O writes can be ~/.isomux.
  const at = { cwd: "/tmp" };

  // The enabling condition of every allowed row: f is unknown, so the same
  // word as a write target fails closed.
  const fUnknown = () =>
    expect(reason(loop(`touch "$f"`), at)).toBe(nonLiteral);

  it("allows the task's lines", () => {
    const curlLine =
      'while read u; do curl -s -o /dev/null -w "%{http_code}" "$u"; done < /tmp/file';
    const sedLine =
      'f=$(ls dir/*.srt | head -1); [ -n "$f" ] && sed -n 1,200p "$f" | grep ...';
    // u and f are unknown there: the same word written to fails closed.
    expect(
      reason(
        'while read u; do curl -s -o "$u" localhost:4000/r; done < /tmp/file',
      ),
    ).toBe(nonLiteral);
    expect(reason('f=$(ls dir/*.srt | head -1); sed -i 1d "$f"')).toBe(
      nonLiteral,
    );
    expect(decide(curlLine).decision).toBe("allow");
    expect(decide(sedLine).decision).toBe("allow");
  });

  it.each([
    // curl: a URL operand or --url value, with no -O, -T or -K.
    loop(`curl -s -o /dev/null "$f"`),
    loop(`curl -o /tmp/t-x/out "$f"`),
    loop(`curl -s "$f" -o /tmp/t-x/out`),
    loop(`curl -o /tmp/t-x/out --url "$f"`),
    loop(`curl -o /tmp/t-x/out --url "x$f"`),
    loop(`curl --output-dir /tmp/t-x -o out "$f"`),
    loop(`curl -o /tmp/t-x/out -d "$f" "$f"`),
    // sed: an input file, not in place; the script writes a literal file.
    loop(`sed -n 1p "$f" > /tmp/t-x/out`),
    loop(`sed -n 'w /tmp/t-x/out' "$f"`),
    loop(`sed -n -e 1p "$f" /tmp/t-x/in`),
    loop(`sed --expression=1p -- "$f"`),
    loop(`sed -E -n 's/a/b/w /tmp/t-x/out' "$f" "$f"`),
    // awk: an input file, not in place.
    loop(`awk '{print > "/tmp/t-x/out"}' "$f"`),
    loop(`awk -F, -v n=1 '{print $n > "/tmp/t-x/out"}' "$f"`),
    // find: a start path, with no -delete and no -exec family.
    loop(`find "$f" -name '*.srt'`),
    loop(`find -L "$f" /tmp/t-x -type f -fprint /tmp/t-x/out`),
    // dd: the value of a key dd only reads.
    loop(`dd if="$f" of=/dev/null`),
    loop(`dd if="$f" of=/tmp/t-x/out bs=1k count="$f" skip="$f"`),
    // truncate: the size or the reference file.
    loop(`truncate -r "$f" /tmp/t-x/out`),
    loop(`truncate --reference="$f" /tmp/t-x/out`),
    loop(`truncate -s "$f" /tmp/t-x/out`),
    loop(`truncate --size "$f" /tmp/t-x/out`),
    // openssl: input files.
    loop(`openssl x509 -in "$f" -out /tmp/t-x/out`),
    loop(`openssl pkeyutl -sign -inkey "$f" -in /tmp/t-x/d -out /tmp/t-x/out`),
    loop(
      `openssl cms -verify -in /tmp/t-x/m -CAfile "$f" -untrusted "$f" -out /tmp/t-x/out`,
    ),
  ])("allows %p", (command) => {
    fUnknown();
    expect(decide(command, at).decision).toBe("allow");
  });

  it.each([
    // curl: each spelling of an output option with the word as its value.
    loop(`curl -o "$f" ${url}`),
    loop(`curl --output "$f" ${url}`),
    loop(`curl -o"$f" ${url}`),
    loop(`curl --output="$f" ${url}`),
    loop(`curl -so"$f" ${url}`),
    loop(`curl --output-dir "$f" -o out ${url}`),
    loop(`curl -D "$f" -o /dev/null ${url}`),
    // An upload writes a file: URL.
    loop(`curl -T /tmp/t-x/a "$f"`),
    loop(`curl --upload-file /tmp/t-x/a --url "$f"`),
    // sed in place, in each spelling and place of -i.
    loop(`sed -i 1d "$f"`),
    loop(`sed -i.bak 1d "$f"`),
    loop(`sed --in-place 1d "$f"`),
    loop(`sed --in-place=.bak 1d "$f"`),
    loop(`sed -ni 1p "$f"`),
    loop(`sed 1d -i "$f"`),
    loop(`sed -n 1p "$f" -i`),
    // awk in place.
    loop(`awk -i inplace 1 "$f"`),
    loop(`awk --include=inplace 1 "$f"`),
    // find: -delete removes the start path; an -exec family {} names a
    // file below it; -fprint writes its value.
    loop(`find "$f" -delete`),
    loop(`find "$f" -name x -exec rm {} \\;`),
    loop(`find "$f" -ok rm {} \\;`),
    loop(`find /tmp/t-x -fprint "$f"`),
    // dd: of=.
    loop(`dd if=/tmp/t-x/in of="$f"`),
    // truncate: the file it resizes.
    loop(`truncate -s 0 "$f"`),
    loop(`truncate -r /tmp/t-x/in "$f"`),
    // openssl: an output.
    loop(`openssl x509 -in /tmp/t-x/c -out "$f"`),
    // The source of a move is written too.
    loop(`mv "$f" /tmp/t-x/`),
  ])("denies %p", (command) => {
    expect(reason(command, at)).toBe(nonLiteral);
  });

  // The word itself is what the command may read as an option or a file
  // it writes.
  it.each([
    // -O and -J name the written file from the URL; -O anywhere.
    loop(`curl -O "$f"`),
    loop(`curl --remote-name "$f"`),
    loop(`curl -OJ "$f"`),
    loop(`curl -sO "$f"`),
    loop(`curl --remote-name-all "$f"`),
    loop(`curl -s "$f" -O`),
    loop(`curl -O ${url}/a "$f"`),
    // A config file the hook does not read can set remote-name-all.
    loop(`curl -K /tmp/t-x/cfg -o /dev/null "$f"`),
    loop(`curl --config /tmp/t-x/cfg -o /dev/null "$f"`),
    // sed: the file of its script.
    loop(`sed -f "$f" /tmp/t-x/in`),
    // find: an -exec family {} names a file below the start path.
    loop(`find "$f" -execdir cat {} +`),
    // dd: a bare word (it can be of=...), an unquoted value (it can split
    // into of=...), and a key dd does not have.
    loop(`dd if=/tmp/t-x/in "$f"`),
    loop(`dd if=$f of=/tmp/t-x/out`),
    loop(`dd if=/tmp/t-x/in foo="$f" of=/tmp/t-x/out`),
    // perl -n opens its files with a 2-arg open: '>x' writes x.
    loop(`perl -ne print "$f"`),
    // The source of a copy names the file written in the directory.
    loop(`cp "$f" /tmp/t-x/`),
    // A wrapper holds the word too.
    loop(`timeout 5 curl -s -o /dev/null "$f"`),
    loop(`env sed -n 1p "$f"`),
  ])("denies %p", (command) => {
    expect(reason(command, at)).toBe(unknownWord);
  });

  it("denies a sed script from the word", () => {
    expect(reason(loop(`sed "$f" /tmp/t-x/in`), at)).toBe(
      reason("sed '1e true' /tmp/a"),
    );
  });

  // An earlier word that bash expands to a known option makes the unknown
  // word its value: bash runs curl -s -o <f> localhost:4000/r. The command
  // as written has no write.
  it.each([
    `read f; x=-o; curl -s $x "$f" ${url}`,
    `read f; x=--output; curl "$x" "$f" ${url}`,
    `read f; x=-O; curl -s $x "$f"`,
    `read f; x=-i; sed -n $x 1p "$f"`,
    `read f; x=inplace; awk -i $x 1 "$f"`,
    `read f; x=-out; openssl x509 -in /tmp/t-x/c $x "$f"`,
  ])("denies %p", (command) => {
    expect(reason(command, at)).toBe(unknownWord);
  });

  it("checks more word lists than it can follow by the command", () => {
    // Six names with two values each: 64 word lists, over the cap.
    const values = ["a", "b", "c", "d", "e", "g"]
      .map((name) => `[ -t 0 ] && ${name}=1 || ${name}=2;`)
      .join(" ");
    const words = "$a $b $c $d $e $g";
    // A writer whose write an expansion can make fails closed.
    expect(
      reason(`${values} read f; x=-o; curl -s ${words} $x "$f" ${url}`, at),
    ).toBe(unknownWord);
    // A command that writes nothing whatever its words passes.
    expect(decide(`${values} read f; echo ${words} "$f"`, at).decision).toBe(
      "allow",
    );
    expect(decide(`${values} echo ${words}`, at).decision).toBe("allow");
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
    // A URL operand that is an option as written: a leading -, or an
    // unquoted reference that can split. A quoted unknown word with no
    // literal first character is read as the operand curl's parse sees
    // (task eb3749cc, "an unknown word a writer only reads").
    loop(`curl -o /tmp/t-x/out "-$f"`),
    loop(`curl -o /tmp/t-x/out 'h'$f`),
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
    expect(reason(command)).toBe(unknownWord);
  });

  it.each([
    // The -o target itself.
    loop(`curl -s -o "$f" ${url}`),
    loop(`curl -s -d x -o "/tmp/$f" ${url}`),
    loop(`curl -od"$f" ${url}`),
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
