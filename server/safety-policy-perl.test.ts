// perl's -n/-p loop opens each file operand with the 2-arg open of <> (task
// e24f713f). An operand can then write a file ('>path') or run a command
// ('cmd|', '|cmd'). Each row was checked against perl 5.38: perl trims
// whitespace (space, \t, \n, \r, \v, \f) at both ends, reads a mode of '+'
// then '<', '>' or '>>', reads '&' right after the mode as a dup and '-' as
// stdout, and stops its switch walk at the first word that is not a switch.
// -a and -F turn on the loop too; -i opens its operands raw.

import { describe, expect, it } from "bun:test";
import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction, type PolicyContext } from "./safety-policy.ts";

// These commands are classified only; none of them execute.
const CWD = "/tmp/probe-project";
const CONTEXT: PolicyContext = { cwd: CWD };
// A relative name perl opens inside office state.
const IN_STATE: PolicyContext = { cwd: STATE_ROOT };

function decide(command: string, context: PolicyContext = CONTEXT) {
  return evaluateProposedAction({ kind: "shell", command }, context);
}

// The reason paragraph of a denial, without the echoed command or target.
function reason(command: string, context: PolicyContext = CONTEXT): string {
  const result = decide(command, context);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason.split("\n\n")[1];
}

// bun's preload moves the state root to a temp dir. perl does no ~
// expansion, so a write operand names the state by its absolute path.
const P = `${STATE_ROOT}/x`;
const SAFE = `${CWD}/out`;
// The reference denials: a literal write to office state, a destructive
// command, and a word the hook cannot know.
const stateRoot = reason("cp a ~/.isomux/x");
const unknownWord = reason("perl -ne print $(ls a)");
// The command lines the run rows send to sh, with the reason each one gets
// in a child shell alone.
const WRITE_CMD = "touch ~/.isomux/y";
const DESTRUCTIVE_CMD = "git reset --hard";
const writeCmdReason = reason(`sh -c '${WRITE_CMD}'`);
const destructiveReason = reason(`sh -c '${DESTRUCTIVE_CMD}'`);

describe("a perl loop operand that writes a file", () => {
  // Each mode and padding, with the loop switch that turns on <>.
  it.each([
    `perl -ne print '>${P}'`,
    `perl -ne print '>>${P}'`,
    `perl -ne print '+>${P}'`,
    `perl -ne print '+>>${P}'`,
    `perl -ne print '+<${P}'`,
    `perl -ne print ' > ${P} '`,
    `perl -ne print '>>\t${P}'`,
    `perl -ne print '\t>${P}\t'`,
    `perl -ne print '\n>${P}\n'`,
    `perl -ne print '\r>${P}\r'`,
    `perl -ne print '\v>${P}\v'`,
    `perl -ne print '\f>${P}\f'`,
    `perl -ne print -- '>${P}'`,
    `perl -ne print /tmp/a '>${P}'`,
    `perl -pe 1 '>${P}'`,
    `perl -lane print '>${P}'`,
    `perl -a -e print '>${P}'`,
    `perl -F: -e print '>${P}'`,
    // The loop wraps a script too: the first word is the script.
    `perl -n /tmp/s.pl '>${P}'`,
    `perl -n /tmp/s.pl /tmp/a '>${P}'`,
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  // The same rows with a harmless path pass.
  it.each([
    `perl -ne print '>${SAFE}'`,
    `perl -ne print ' >> ${SAFE} '`,
    `perl -pe 1 '+>${SAFE}'`,
  ])("allows %p", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  // perl reads '&' as a dup only right after the mode, and '-' as stdout
  // only alone. It takes at most two '>': the rest is the file name. Each
  // row is denied as a file in office state, next to the dup or stdout
  // twin that opens no file.
  it.each([
    ["> &2", ">&2"],
    [">> &2", ">>&2"],
    ["+> &2", "+>&2"],
    ["> >&2", ">& 2"],
    [">>>&2", ">&=1"],
    ["> >-", ">-"],
    ["> -x", "> -"],
    [">>-x", ">>-"],
  ])("denies %p as a file and allows %p", (file, noFile) => {
    expect(reason(`perl -ne print '${file}'`, IN_STATE)).toBe(stateRoot);
    expect(decide(`perl -ne print '${noFile}'`, IN_STATE).decision).toBe(
      "allow",
    );
  });

  // A read stays a read: '<x' and a plain name, next to the write twin.
  it.each(["<x", "< x", "x", " x "])("allows the read %p", (read) => {
    expect(decide(`perl -ne print '${read}'`, IN_STATE).decision).toBe("allow");
    expect(reason(`perl -ne print '>${read.trim()}'`, IN_STATE)).toBe(
      stateRoot,
    );
  });

  // '>' wins over a trailing '|': perl writes a file named "x; ...|" in the
  // directory and runs nothing.
  it("reads '>name|' as a write, not a run", () => {
    expect(decide(`perl -ne print '>x; ${WRITE_CMD}|'`).decision).toBe("allow");
    expect(reason(`perl -ne print 'x; ${WRITE_CMD}|'`)).toBe(writeCmdReason);
    expect(reason(`perl -ne print '>x|'`, IN_STATE)).toBe(stateRoot);
  });
});

describe("a perl loop operand that runs a command", () => {
  it.each([
    `perl -ne print '${WRITE_CMD}|'`,
    `perl -ne print '${WRITE_CMD} |  '`,
    `perl -ne print '|${WRITE_CMD}'`,
    `perl -ne print ' | ${WRITE_CMD}'`,
    `perl -ne print '\t|${WRITE_CMD}\v'`,
    `perl -ne print -- '${WRITE_CMD}|'`,
    `perl -pe 1 /tmp/a '${WRITE_CMD}|'`,
    `perl -lane print '| ${WRITE_CMD}'`,
    `perl -n /tmp/s.pl '${WRITE_CMD}|'`,
  ])("denies %p with the reason of its command", (command) => {
    expect(reason(command)).toBe(writeCmdReason);
  });

  it.each([
    `perl -ne print '${DESTRUCTIVE_CMD}|'`,
    `perl -ne print '| ${DESTRUCTIVE_CMD}'`,
  ])("denies %p as destructive", (command) => {
    expect(reason(command)).toBe(destructiveReason);
  });

  it.each([`perl -ne print 'echo hi|'`, `perl -ne print '| echo hi'`])(
    "allows the harmless %p",
    (command) => {
      expect(decide(command).decision).toBe("allow");
    },
  );
});

describe("the perl switch walk around loop operands", () => {
  // perl stops its switch walk at the first word that is not a switch, so a
  // later -e or -I is a file name and takes no value.
  it.each([
    `perl -ne print /tmp/a -e '>${P}'`,
    `perl -ne print /tmp/a -I '>${P}'`,
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  it("reads a late -I as a file, so the next word runs", () => {
    expect(reason(`perl -ne print /tmp/a -I '| ${WRITE_CMD}'`)).toBe(
      writeCmdReason,
    );
  });

  // A late -i is a file name too: perl says "Can't open -i" and edits
  // nothing. The same -i before the file edits it.
  it("reads a late -i as a file name", () => {
    expect(decide(`perl -pe 1 ${P} -i`).decision).toBe("allow");
    expect(reason(`perl -pe 1 -i ${P}`)).toBe(stateRoot);
  });

  // Without the loop, perl opens no operand.
  it("allows an operand of perl without -n, -p, -a or -F", () => {
    expect(decide(`perl -e 1 '>${P}'`).decision).toBe("allow");
    expect(decide(`perl -e 1 '| ${WRITE_CMD}'`).decision).toBe("allow");
    expect(reason(`perl -ne 1 '>${P}'`)).toBe(stateRoot);
  });

  // -i opens its operands raw: a '...|' operand is the file it edits, a
  // name in the directory, and runs nothing.
  it("reads an -i operand as the file it edits, not a command", () => {
    expect(decide(`perl -pi -e 1 '${WRITE_CMD}|'`).decision).toBe("allow");
    expect(reason(`perl -pe 1 '${WRITE_CMD}|'`)).toBe(writeCmdReason);
  });
});

describe("a perl loop operand from a variable", () => {
  // The line's known values are read in, as bash expands them.
  it.each([
    [`m='>'; perl -ne print "\${m}${P}"`, stateRoot],
    [`c='${WRITE_CMD}'; perl -ne print "$c|"`, writeCmdReason],
    [`c='${DESTRUCTIVE_CMD}'; perl -ne print "| $c"`, destructiveReason],
  ])("denies %p", (command, expected) => {
    expect(reason(command)).toBe(expected);
  });

  it("allows a known value that opens a harmless file", () => {
    expect(decide(`m='>'; perl -ne print "\${m}${SAFE}"`).decision).toBe(
      "allow",
    );
  });

  // An unknown word stays denied wherever it stands: as the script word
  // that the new switch walk ends at, and as a file operand.
  it.each([
    `read X; perl -n $X -e 1 /tmp/y`,
    `read X; perl -ne print /tmp/a "$X"`,
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(unknownWord);
  });
});
