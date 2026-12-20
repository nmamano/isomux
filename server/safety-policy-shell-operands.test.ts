// A shell reads its options up to the first operand (task 2ecda2ce). With
// -c (from a short cluster that starts with - or +), that operand is the
// command line; without it, the operand is the script file. Each o and O in
// a cluster takes the next word. `--` or a lone `-` ends the options. The
// words after the code are $0 and the positional parameters: never options
// or write targets, so command output there is allowed. A literal one can
// still be code the line runs (task 52b95e34, in constructs.test.ts).
// A word the hook cannot read is refused where bash may still read it as an
// option or as code, and the refusal names that word as written. Every
// shell shape in these tables was run in real bash, dash and busybox ash
// with a harmless payload. These commands are classified only; none of them
// execute.

import { describe, expect, it } from "bun:test";
import { homedir } from "os";
import { evaluateProposedAction, type PolicyContext } from "./safety-policy.ts";

const home = homedir();

function decide(command: string, context: PolicyContext = { cwd: home }) {
  return evaluateProposedAction({ kind: "shell", command }, context);
}

// The reason paragraph of a denial, without the echoed command or target.
function reason(command: string): string {
  const result = decide(command);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason.split("\n\n")[1];
}

const stateRoot = reason("touch ~/.isomux/x");
const WRITE = "'touch ~/.isomux/x'";
const HARMLESS = "'touch /tmp/x'";

describe("a shell's script arguments are data", () => {
  // Each row was refused on 5bece775c as an unknown write target.
  const rows = [
    "bash x.sh $(ls a)",
    "sh x.sh $(ls a)",
    "dash x.sh $(ls a)",
    "ash x.sh $(ls a)",
    "rbash x.sh $(ls a)",
    "bash x.sh $(echo a)",
    'bash x.sh "$(ls a)"',
    'bash ./x.sh $(ls a) "$(ls b)" $(echo c) $X',
    // Option-looking data: bash passes -c and the line to the script.
    `bash x.sh $(echo -c) ${HARMLESS}`,
    `bash x.sh -c $(ls a) ${HARMLESS}`,
    "bash -- x.sh $(ls a)",
    "bash - x.sh $(ls a)",
    "bash -O extglob x.sh $(ls a)",
    "bash -o errexit -x x.sh $(ls a)",
    "bash -eu +x x.sh $(ls a)",
    "bash --norc x.sh $(ls a)",
    // A quoted script word that holds a literal / cannot be an option:
    // bash, dash and ash reject an option word that holds a /.
    'bash "$D/x.sh" $(ls a)',
    'bash "$(git rev-parse --show-toplevel)/x.sh" $(ls a)',
    `bash "$(echo -c)/x.sh" ${HARMLESS}`,
    // $0 and the parameters of a -c line, and of a stdin script.
    "bash -c 'echo hi' name $(ls a)",
    "bash -c -x 'echo hi' name $(ls a)",
    "bash -s x $(ls a)",
    "cat x.sh | bash -s $(ls a)",
    `bash -c 'echo "$1"' _ $(ls a)`,
    `bash -s $(ls a) <<< 'echo "$1"'`,
    `bash <(echo 'echo "$1"') $(ls a)`,
    "bash x.sh $(ls a) > /tmp/x",
    // Unknown code alone is not covered, as a script file is not.
    "bash $(ls a)",
    'bash -c "$(cat f)"',
  ];
  for (const command of rows)
    it(command, () => expect(decide(command).decision).toBe("allow"));

  // A wrapper runs the shell as the shell runs alone.
  for (const wrapper of ["sudo", "env A=1", "timeout 5", "nice -n 5"])
    it(`${wrapper} bash x.sh $(ls a)`, () =>
      expect(decide(`${wrapper} bash x.sh $(ls a)`).decision).toBe("allow"));
});

describe("the command line of a shell is the first operand after its options", () => {
  // Each pair: the line that writes to the state root is refused for it,
  // and the same shape with a harmless line is allowed, so the refusal
  // comes from reading the right word as code.
  const shapes = [
    // c in a + cluster sets command mode too.
    "bash +c LINE",
    "sh +c LINE",
    "bash +xc LINE",
    // Each o and O in a cluster takes the next word.
    "bash -co errexit LINE",
    "bash -oc errexit LINE",
    "bash -coo errexit nounset LINE",
    "bash -cOO extglob dotglob LINE",
    "bash -cxo errexit LINE a",
    // Options after -c come before the line.
    "bash -c -x LINE",
    "bash -c +x LINE",
    "bash -c -o errexit LINE",
    "bash -c -O extglob LINE",
    "bash -c -- LINE",
    // A lone - or + ends the options as -- does.
    "bash -c - LINE",
    "bash -c + LINE",
    "dash -c + LINE",
    "bash -c -s LINE",
    "bash -s -c LINE",
    "dash -c -x LINE",
    "sudo bash -c -x LINE",
    // busybox ash takes no value after --rcfile or --init-file: it skips
    // any -- word and reads on. sh can be busybox ash.
    "ash --rcfile -c LINE",
    "ash --init-file -c LINE",
    "sh --rcfile -c LINE",
  ];
  for (const shape of shapes) {
    it(shape.replace("LINE", WRITE), () =>
      expect(reason(shape.replace("LINE", WRITE))).toBe(stateRoot),
    );
    it(shape.replace("LINE", HARMLESS), () =>
      expect(decide(shape.replace("LINE", HARMLESS)).decision).toBe("allow"),
    );
  }

  // A lone - ends the options: the next operand is the script file.
  it("bash - <(echo LINE)", () => {
    expect(reason("bash - <(echo 'touch ~/.isomux/x')")).toBe(stateRoot);
    expect(decide("bash - <(echo 'touch /tmp/x')").decision).toBe("allow");
  });

  // A line that writes is still refused when data words follow it.
  it("bash -c LINE name $(ls a)", () =>
    expect(reason(`bash -c ${WRITE} name $(ls a)`)).toBe(stateRoot));
});

describe("an unknown word where bash may read an option or code is refused", () => {
  // Command output there can be -c (or -o) and turn a later word into the
  // command line. Each row has an allowed twin of the same shape.
  const rows: [deny: string, allow: string][] = [
    [`bash $(echo -c) ${HARMLESS}`, `bash "$(echo -c)/x" ${HARMLESS}`],
    [`bash "$(echo -c)" ${HARMLESS}`, `bash "$(echo -c)/x" ${HARMLESS}`],
    [`bash -c $(ls a) ${HARMLESS}`, "bash -c $(ls a)"],
    [`bash -c "$(ls a)" ${HARMLESS}`, `bash -c "$(ls a)"`],
    ["bash $(ls a)/x.sh arg", 'bash "$(ls a)/x.sh" arg'],
    ["D=$(pwd); bash $D/x.sh arg", 'D=$(pwd); bash "$D/x.sh" arg'],
    [`bash -s $(echo -c) ${HARMLESS}`, `bash -s x $(echo -c) ${HARMLESS}`],
    [`bash -s "$(echo -c)" ${HARMLESS}`, `bash -s x "$(echo -c)" ${HARMLESS}`],
    ["bash -o $(ls a) x.sh", "bash -o errexit x.sh $(ls a)"],
    ["bash $X x.sh $(ls a)", "bash x.sh $X $(ls a)"],
    ["sudo bash $(echo -c) x", "sudo bash x $(echo -c)"],
    // A wrapper's unknown option value can split into a command that runs
    // with the shell's words as operands: timeout 5 touch bash x.sh <f>.
    [
      "timeout $(ls a) bash x.sh ~/.isomux/x",
      "timeout 5 bash x.sh ~/.isomux/x $(ls a)",
    ],
    [
      "sudo -u $(ls a) bash x.sh ~/.isomux/x",
      "sudo -u root bash x.sh ~/.isomux/x $(ls a)",
    ],
    [
      "nice -n $(ls a) bash x.sh ~/.isomux/x",
      "nice -n 5 bash x.sh ~/.isomux/x $(ls a)",
    ],
  ];
  for (const [denied, allowed] of rows) {
    it(denied, () => expect(decide(denied).decision).toBe("deny"));
    it(allowed, () => expect(decide(allowed).decision).toBe("allow"));
  }

  // Shells whose option parse was not checked keep the refusal.
  for (const shell of ["zsh", "ksh", "mksh", "yash", "posh"])
    it(`${shell} x.sh $(ls a)`, () => {
      expect(decide(`${shell} x.sh $(ls a)`).decision).toBe("deny");
      expect(decide(`${shell} x.sh a`).decision).toBe("allow");
    });
});

describe("a script argument still reaches the checks that read it", () => {
  // The positional parameters of a script the line shows are unknown.
  const rows = [
    `bash -c 'touch "$1"' _ $(ls a)`,
    `bash -s $(ls a) <<< 'touch "$1"'`,
    `bash <(echo 'touch "$1"') $(ls a)`,
    `bash /dev/stdin $(ls a) <<< 'touch "$1"'`,
  ];
  for (const command of rows)
    it(command, () => expect(decide(command).decision).toBe("deny"));

  it("a redirect of the shell is a write target", () =>
    expect(reason("bash x.sh $(ls a) > ~/.isomux/x")).toBe(stateRoot));
});

describe("the refusal of an unknown word names it", () => {
  // The parser keeps `$()` as the text of command output; the member can
  // act only on the word as written.
  const rows = [
    ["bash $(ls zq)/x.sh arg", "$(ls zq)/x.sh"],
    [`bash -s $(echo zq) ${HARMLESS}`, "$(echo zq)"],
    ["zsh x.sh $(ls zq)", "$(ls zq)"],
    ["cp $(ls zq) /tmp/y", "$(ls zq)"],
  ];
  for (const [command, word] of rows)
    it(command, () => {
      const result = decide(command);
      expect(result.decision).toBe("deny");
      if (result.decision !== "deny") return;
      expect(result.reason).toContain(word);
      expect(result.reason).not.toContain("$()");
    });
});
