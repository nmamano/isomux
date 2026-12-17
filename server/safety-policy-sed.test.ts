// sed writes files through its script (w, W and the w flag of s) and runs
// commands through it (e, and the e flag of s), with or without -i. The hook
// reads the script as GNU sed 4.9 does (task 054f00ee). A script the hook
// cannot read is refused when it holds w, W, r, R, e or an unknown value:
// GNU sed opens each w file when it compiles that command, before a later
// syntax error (task 21214cfa). A double-quoted unknown value in a
// script passes only where sed reads it as text (an s regex or replacement, a
// y side, an address regex, a/i/c text) or as a line number in an address
// (merged task 215a659e). Each row's sed behaviour was checked
// with GNU sed 4.9 in a scratch folder. These commands are classified only;
// none of them execute.

import { describe, expect, it } from "bun:test";
import { homedir } from "os";
import { STATE_ROOT } from "./config.ts";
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

// Reference denials: a literal write to office state, and a write target
// the hook cannot resolve.
const stateRoot = reason("cp a ~/.isomux/x");
const nonLiteral = reason('cat > "$X/.isomux/x"');
const unknownWord = reason("perl -ne print $(ls a)");
// The reference denial of a sed script the hook does not let pass: it runs
// a command.
const sedRefusal = reason("sed '1e true' /tmp/f");

describe("a sed script that writes a file", () => {
  it.each([
    // Each write form.
    "sed 'w ~/.isomux/x' /tmp/f",
    "sed -n 'W ~/.isomux/x' /tmp/f",
    "sed 's/a/b/w ~/.isomux/x' /tmp/f",
    "sed 's/a/b/gw ~/.isomux/x' /tmp/f",
    "sed -n 's/a/b/2pw ~/.isomux/x' /tmp/f",
    "sed -n 's/a/b/mw ~/.isomux/x' /tmp/f",
    `sed -n 'w ${STATE_ROOT}/x' /tmp/f`,
    "sed -n 'w .isomux/x' /tmp/f",
    // Each place a command sits: after an address, in a block, after ;.
    "sed -n '/x/w ~/.isomux/x' /tmp/f",
    "sed -n '/x/{p;w ~/.isomux/x\n}' /tmp/f",
    "sed -n 'p;w ~/.isomux/x' /tmp/f",
    "sed -n '1~2,+3!W ~/.isomux/x' /tmp/f",
    // sed opens the file when it compiles the command, also one no line
    // ever reaches.
    "sed -n 'b end;w ~/.isomux/x\n:end' /tmp/f",
    // A bracket ends no regex; it ends no replacement or y side either.
    "sed 's/[/]/x/;w ~/.isomux/x' /tmp/f",
    "sed 's/a/[/w ~/.isomux/x]/' /tmp/f",
    "sed 'y/[/]/;w ~/.isomux/x' /tmp/f",
    // An escaped backslash ends a/i/c text, so the next line is a command.
    "sed '1a foo\\\\\nw ~/.isomux/x' /tmp/f",
    "sed '1a foo\nw ~/.isomux/x' /tmp/f",
    // Each way the script reaches sed.
    "sed -i 'w ~/.isomux/x' /tmp/f",
    "sed -i.bak 's/a/b/w ~/.isomux/x' /tmp/f",
    "sed --in-place 'w ~/.isomux/x' /tmp/f",
    // A prefix of --in-place makes the file operand a write target.
    "sed --in-pl 's/a/b/' ~/.isomux/x",
    "sed --in 's/a/b/' ~/.isomux/x",
    "sed -ne 'w ~/.isomux/x' /tmp/f",
    "sed -n -e p -e 'w ~/.isomux/x' /tmp/f",
    "sed -n --expression='w ~/.isomux/x' /tmp/f",
    "sed -n --expression 'w ~/.isomux/x' /tmp/f",
    // GNU takes an unambiguous prefix of a long option.
    "sed -n --expr='w ~/.isomux/x'",
    "sed -n --e='w ~/.isomux/x'",
    "sed -n --exp 'w ~/.isomux/x' /tmp/f",
    // -e words are read when -f names a script too.
    "sed -f /tmp/s.sed -e 'w ~/.isomux/x' /tmp/f",
    // Options after an operand, -l with its value, -s with none, --.
    "sed /tmp/f -n -e 'w ~/.isomux/x'",
    "sed -l 5 'w ~/.isomux/x' /tmp/f",
    "sed -n -s 'w ~/.isomux/x' /tmp/f",
    "sed -E -n -z 'w ~/.isomux/x' /tmp/f",
    "sed -- 'w ~/.isomux/x' /tmp/f",
    // A quoted flag is still a flag.
    "sed '-n' 'w ~/.isomux/x' /tmp/f",
    // A script from a known value, a wrapper or a nested shell.
    "S='w ~/.isomux/x'; sed \"$S\" /tmp/f",
    // A name Isomux sets to a state path, in a file name.
    'sed -n "w $ISOMUX_HOME/x" /tmp/f',
    'sed -n "s/a/b/w ${CODEX_HOME}/x" /tmp/f',
    "xargs sed -n 'w ~/.isomux/x'",
    "env sed -n 'w ~/.isomux/x' /tmp/f",
    "bash -c \"sed -n 'w ~/.isomux/x' /tmp/f\"",
  ])("denies %p as a write to office state", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  it.each([
    "sed -n 'w /tmp/t-x/out' /tmp/f",
    "sed -n 'W /tmp/t-x/out' /tmp/f",
    "sed 's/a/b/w /tmp/t-x/out' /tmp/f",
    "sed -n 'w /dev/stdout' /tmp/f",
    "sed -i 's/a/b/w /tmp/t-x/out' /tmp/t-x/f",
    // A known value is read as sed reads it, not as written.
    "S='w /tmp/t-x/out'; sed -n \"$S\" /tmp/f",
    "S='s/a/b/'; sed \"$S\" /tmp/f",
  ])("allows %p, which writes outside office state", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  it("checks a relative file name against the shell's folder", () => {
    // A relative name is sed's folder: out passes in /tmp, and after an
    // unknown cd its folder is unknown, as for a redirect.
    expect(decide("sed -n 'w out' /tmp/f", { cwd: "/tmp" }).decision).toBe(
      "allow",
    );
    expect(reason("read D; cd \"$D\" && sed -n 'w out' /tmp/f")).toBe(
      reason('read D; cd "$D" && echo hi > out'),
    );
  });

  it.each([
    // The words look like a write, but sed reads them as text, a comment
    // or the name of an input file.
    "sed '1a w ~/.isomux/x' /tmp/f",
    "sed '2c\\\nw ~/.isomux/x' /tmp/f",
    "sed '1a foo\\\nw ~/.isomux/x' /tmp/f",
    "sed -e '1i\\' -e 'w ~/.isomux/x' /tmp/f",
    "sed 's/a/b/;#w ~/.isomux/x' /tmp/f",
    "sed 's/w ~/x/' /tmp/f",
    "sed 's/a/w ~\\/.isomux\\/x/' /tmp/f",
    "sed 's/\\//w ~\\/.isomux\\/x/' /tmp/f",
    "sed 'y/w/W/' /tmp/f",
    "sed -n '/w ~\\/.isomux\\/x/p' /tmp/f",
    "sed -e p 'w ~/.isomux/x'",
    "sed -n p /tmp/f 'w ~/.isomux/x'",
  ])("allows %p, which writes no file", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
});

describe("a sed script that runs a command", () => {
  it.each([
    "sed '1e touch /tmp/t-x/y' /tmp/f",
    "sed 'e' /tmp/f",
    "sed -n '/x/{e\n}' /tmp/f",
    "sed 's/.*/date/e' /tmp/f",
    "sed 's/a/b/ge' /tmp/f",
    "sed -i 's/a/b/e' /tmp/f",
    "sed -n -e p -e '$e date' /tmp/f",
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(sedRefusal);
  });
});

describe("a sed script the hook cannot read", () => {
  // sed refuses these scripts at compile (task 21214cfa). Only w, W, r, R
  // and e (also as s flags) write, read or run a file. A script that holds
  // none of them and no unknown value does nothing, and sed reports its own
  // error. The rows are read-only, so they pass.
  it.each([
    // The task's line: 1-15p is not a range in sed.
    "cd ~/nil/isomux; sed -n 620,640p ui/App.tsx; sed -n 1-15p ui/chat-trail.ts",
    // Both range forms, alone and as the second command.
    "sed -n 1-15p /tmp/f",
    "sed -n 1,15p /tmp/f",
    "sed -n 620,640p /tmp/a; sed -n 1-15p /tmp/b",
    "sed -n 1-15p /tmp/a; sed -n 620,640p /tmp/b",
    "sed -e 1-15p /tmp/f",
    "sed -n -e p -e 1-15p /tmp/f",
    "sed 's/a/b' /tmp/f",
    "sed 's/a/b/z' /tmp/f",
  ])("allows %p", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  it.each([
    // One row per letter: the file names are outside office state, so only
    // the letter keeps the script refused. The letter follows the error.
    "sed -n '1-15p;w /tmp/t-x/out' /tmp/f",
    "sed -n '1-15p;W /tmp/t-x/out' /tmp/f",
    "sed -n '1-15p;s/a/b/w /tmp/t-x/out' /tmp/f",
    "sed '1-15p;r /tmp/t-x/in' /tmp/f",
    "sed '1-15p;R /tmp/t-x/in' /tmp/f",
    "sed '1-15p;e ls' /tmp/f",
    "sed '1-15p;s/a/b/e' /tmp/f",
    // The letter comes first: sed has opened the w file before the error.
    "sed -n 'w /tmp/t-x/out\n1-15p' /tmp/f",
  ])("denies %p, a script that may write, read or run a file", (command) => {
    expect(reason(command)).toBe(sedRefusal);
  });

  it.each([
    // An unknown value could be any command, in data or not.
    'read P; sed -n "1-15p;$P" /tmp/f',
    'read P; sed -n "$P;1-15p" /tmp/f',
    'read P; sed "s/$P/x/;1-15p" /tmp/f',
  ])("denies %p, an unreadable script with an unknown value", (command) => {
    expect(reason(command)).toBe(sedRefusal);
  });

  it("denies a write to office state before a syntax error", () => {
    // sed has opened the file before it finds the error.
    expect(reason("sed 'w ~/.isomux/x\ns/x' /tmp/f")).toBe(sedRefusal);
    expect(reason("sed -n '1-15p;w ~/.isomux/x' /tmp/f")).toBe(sedRefusal);
  });

  it("denies -i on office state, whatever the script", () => {
    expect(reason("sed -i 1-15p ~/.isomux/x")).toBe(stateRoot);
    expect(reason("sed -i 1p ~/.isomux/x")).toBe(stateRoot);
    // The script is refused too; the reason names the target.
    expect(reason("sed -i '1e true' ~/.isomux/x")).toBe(stateRoot);
    expect(reason("sed -i '1-15p;w /tmp/t-x/out' ~/.isomux/x")).toBe(stateRoot);
  });

  it("names the sed script, not a write target, as the cause", () => {
    // The reason an agent reads for a sed script it cannot check is not the
    // reason for a write target that is not a literal path.
    expect(sedRefusal).not.toBe(nonLiteral);
    expect(sedRefusal).not.toBe(stateRoot);
  });

  it.each([
    // Scripts agents write, one per form the reader must follow.
    "sed -n '1,5p' /tmp/f",
    "sed '/^$/d' /tmp/f",
    "sed 's/\\s\\+$//' /tmp/f",
    "sed -E 's/(a|b)+/x/g' /tmp/f",
    "sed '$!N;s/\\n/ /' /tmp/f",
    "sed -n '/start/,/end/{/x/p}' /tmp/f",
    "sed -n '/a/,/b/!{/c/p}' /tmp/f",
    "sed -n '0~ 2p;1,+ 2p' /tmp/f",
    "sed '1~3d' /tmp/f",
    "sed -n '0,/re/s//x/p' /tmp/f",
    "sed 'N;N;s/\\n/+/2' /tmp/f",
    "sed ':a;N;$!ba;s/\\n/,/g' /tmp/f",
    "sed -n '$=' /tmp/f",
    "sed 'y/abc/xyz/' /tmp/f",
    "sed '/a/I,+2d' /tmp/f",
    "sed 's#/a#/b#g' /tmp/f",
    "sed 'q5' /tmp/f",
    "sed -n 'l 40' /tmp/f",
    "sed 's/x/\\n/;P;D' /tmp/f",
    "sed '1{h;d};G' /tmp/f",
    "sed '1!G;h;$!d' /tmp/f",
    "sed 's/a/b/ ; p' /tmp/f",
    "sed -n 's/[/]/x/p' /tmp/f",
    "sed -n 's/[^]/]/x/p' /tmp/f",
    "sed -n 's/[[:alpha:]/]/x/p' /tmp/f",
    "sed -n '\\,[,],p' /tmp/f",
    "sed 'y/[/]/' /tmp/f",
    "sed '1i\\\nheader' /tmp/f",
    "sed -n 'r /tmp/t-x/in' /tmp/f",
    "sed -f /tmp/s.sed /tmp/f",
    "git log --oneline | sed 's/^/- /'",
  ])("allows %p", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
});

describe("an unknown value in a sed script", () => {
  it.each([
    // The task's line: $1 is a function argument the hook does not follow.
    'g(){ git show "HEAD:$1" | grep -n "$2" | head -3 | sed "s|^|$1:|"; }; g server/a.ts "x"; g server/b.ts "y"',
    'f(){ sed "s|^|$1:|" /tmp/f; }',
    // Each text place.
    'read P; sed -n "s/$P/x/p" /tmp/f',
    'read P; sed "s/x/$P/g" /tmp/f',
    'read P; sed "y/abc/$P/" /tmp/f',
    'read P; sed -n "/$P/p" /tmp/f',
    'read P; sed -n "\\,$P,p" /tmp/f',
    'read P; sed "/$P/,/$P/d" /tmp/f',
    'read P; sed "1a $P" /tmp/f',
    'read P; sed "2c $P" /tmp/f',
    'read P; sed "1i\\\\\n$P" /tmp/f',
    // Each way the script reaches sed.
    'read P; sed -e "s/a/$P/" --expression="s/b/$P/" /tmp/f',
    'read P; sed -i "s/a/$P/" /tmp/t-x/f',
    // "$*" is one word.
    'f(){ sed "s/a/$*/" /tmp/f; }',
    // A known value next to an unknown one.
    'K=a; read P; sed "s/$K/$P/" /tmp/f',
    // The reference's own text holds the delimiter.
    'f(){ sed "s|a|${1/|/-}|" /tmp/f; }',
    // Quoted command output in text.
    'sed "s/@V@/$(git describe)/" /tmp/f',
    'sed -n "/$(date +%F)/p" /tmp/f',
    // A literal write outside office state next to the text.
    'read P; sed -n "s/$P/x/w /tmp/t-x/o" /tmp/f',
    // Line numbers in an address. The line from task 215a659e.
    "cd /tmp/x && n=$(grep -n 'function foo' f.ts | cut -d: -f1); sed -n \"$n,$((n+45))p\" f.ts",
    'read N; sed -n "${N}p" /tmp/f',
    'read N; sed -n "1,+${N}p" /tmp/f',
    'read N; sed -n "1,~${N}p" /tmp/f',
    'read N; sed -n "${N}~3p" /tmp/f',
    'read N; sed -n "$((N+1)),\\$p" /tmp/f',
    'sed -n "$((2+1)),\\$p" /tmp/f',
  ])("allows %p, where the value is text or a line number", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  it.each([
    // The whole script, a command letter, an s flag, a file name, a label,
    // a number, a delimiter.
    'read S; sed "$S" /tmp/f',
    'f(){ sed "$1" /tmp/f; }',
    'read C; sed "1$C" /tmp/f',
    'read F; sed "s/a/b/$F" /tmp/f',
    'read F; sed "w $F" /tmp/f',
    'read F; sed -n "s/a/b/w $F" /tmp/f',
    'read F; sed -n "/x/W $F" /tmp/f',
    'read L; sed "b $L" /tmp/f',
    'read Q; sed "q$Q" /tmp/f',
    'read N; sed -n "l $N" /tmp/f',
    'read D; sed "s${D}a${D}b${D}" /tmp/f',
    'sed "w $(mktemp)" /tmp/f',
    // One value in text and one outside it.
    'read P; read F; sed "s/a/$P/w $F" /tmp/f',
    'read P; sed -e "s/a/$P/" -e "$P" /tmp/f',
  ])("denies %p, a value that may be a command", (command) => {
    expect(reason(command)).toBe(sedRefusal);
  });

  it.each([
    // Unquoted, or quoted but more than one word: bash splits it, and a
    // word can be -i.
    "read P; sed s/a/$P/ /tmp/f",
    "read N; sed -n ${N}p /tmp/f",
    "sed s/a/$(date)/ /tmp/f",
    'f(){ sed "s/a/$@/" /tmp/f; }',
    'read -a A; sed "s/a/${A[@]}/" /tmp/f',
    // An unknown word that is not the script.
    'read P; sed "s/a/$P/" "$P"',
    'read P; sed -f "$P" /tmp/f',
    "read P; sed -l \"$P\" 's/a/b/' /tmp/f",
    // A known value outside quotes splits: bash gives "1a <P>x" and -i.
    'K="x -i"; read P; sed "1a $P"$K ~/.isomux/x',
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(unknownWord);
  });

  it.each([
    // A command name from a value.
    'read P; C=sed; $C "s/a/$P/" /tmp/f',
    // An expansion turns the script word into a file operand of -i.
    'O="-i -e p"; read P; sed "s/a/$P/" $O',
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });

  it.each([
    'read P; sed "s/$P/x/;w ~/.isomux/x" /tmp/f',
    'read P; sed "1a $P\nw ~/.isomux/x" /tmp/f',
    'read N; sed -n "${N}w ~/.isomux/x" /tmp/f',
  ])("denies %p, a literal write next to the value", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  it("denies a run flag next to the text", () => {
    expect(reason('read P; sed "s/$P/x/e" /tmp/f')).toBe(sedRefusal);
  });
});

describe("a sed script that reads a file", () => {
  // r and R read a file into the output; the secret-read check sees it like
  // a file operand (task e2daebfa).
  const secret = reason("cat .env");
  it.each([
    "sed 'r .env' /tmp/f",
    "sed '1R .env' /tmp/f",
    "sed -n '$r .env' /tmp/f",
    "sed -e p -e 'r .env' /tmp/f",
    "sed -n --expression='r .env' /tmp/f",
    "sed -n --expr='r .env' /tmp/f",
    "sed -i 'r .env' /tmp/f",
    "sed 's/a/b/;r .env' /tmp/f",
    "sed -n '/x/{r .env\n}' /tmp/f",
    "sed '1a foo\nr .env' /tmp/f",
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(secret);
  });

  it.each([
    // The same characters as data: an s regex, a/i/c text, a y side.
    "sed 's/r .env/x/' /tmp/f",
    "sed '1a r .env' /tmp/f",
    "sed 'y/r .env/r_xenv/' /tmp/f",
    "sed -n 'r /tmp/t-x/in' /tmp/f",
  ])("allows %p", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  it("denies the private half of a key", () => {
    expect(reason(`sed 'R ${home}/.ssh/id_rsa' /tmp/f`)).toBe(
      reason(`cat ${home}/.ssh/id_rsa`),
    );
  });
});
