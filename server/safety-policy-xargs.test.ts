// xargs appends the words it reads from stdin to its command, or puts each
// line in place of a -I string (task 071e809f). The hooks judge each run
// xargs makes as they judge the plain command. Text the hook cannot read
// stands for any words, as a $(...) does. These commands are classified
// only; none of them execute.

import { describe, expect, it } from "bun:test";
import { homedir } from "os";

import { evaluateProposedAction } from "./safety-policy.ts";

const OUTSIDE = "/tmp/probe-project";
const home = homedir();

const decide = (command: string) =>
  evaluateProposedAction({ kind: "shell", command }, { cwd: OUTSIDE });

// The reason paragraph of a denial, without the echoed command or target.
function reason(command: string): string | null {
  const result = decide(command);
  return result.decision === "deny" ? result.reason.split("\n\n")[1] : null;
}

// The line of a write refusal that names the target it could not read.
function target(command: string): string {
  const result = decide(command);
  if (result.decision !== "deny") return "allowed";
  return result.reason.match(/^Bash target: .*$/m)?.[0] ?? "no target line";
}

// Test names stay the same from run to run.
const named = (command: string) =>
  command.split(home).join("<home>").replaceAll("\n", "\\n");

// A find past the run bound of one line: an input past the text bound is
// refused for the same reason.
const startPaths = (count: number) =>
  Array.from({ length: count }, (_, i) => `${OUTSIDE}/over${i}`).join(" ");
const overCap = `find ${startPaths(129)} -exec grep x {} +`;

const WRITE = "touch ~/.isomux/x";
// A write target the hook cannot read.
const UNKNOWN_WRITE = "touch $(ls)";

type Refusal = {
  name?: string;
  command: string;
  // Plain commands refused for the reason the xargs form must give.
  plain: string[];
};

const refused: Refusal[] = [
  // The forms of literal text on stdin.
  { command: "echo ~/.isomux/x | xargs touch", plain: [WRITE] },
  { command: "printf '%s\\n' ~/.isomux/x | xargs touch", plain: [WRITE] },
  { command: "cat <<< ~/.isomux/x | xargs touch", plain: [WRITE] },
  { command: "xargs touch <<< ~/.isomux/x", plain: [WRITE] },
  {
    command: `xargs touch <<'EOF'\n${home}/.isomux/x\nEOF`,
    plain: [WRITE],
  },
  // A heredoc body and piped text are read with the line's values.
  {
    command: `f=${home}/.isomux/x; xargs touch <<EOF\n$f\nEOF`,
    plain: [WRITE],
  },
  { command: `f=${home}/.isomux/x; echo $f | xargs touch`, plain: [WRITE] },
  { command: "f=.env; echo $f | xargs cat", plain: ["cat .env"] },
  { command: "f=.env; xargs cat <<EOF\n$f\nEOF", plain: ["cat .env"] },
  // xargs does not expand ~; the hook reads it as the home directory, the
  // stricter reading.
  { command: "echo '~/.isomux/x' | xargs touch", plain: [WRITE] },
  // printf: the format repeats while arguments remain.
  {
    command: "printf '%s\\n' /tmp/a ~/.isomux/x | xargs touch",
    plain: [WRITE],
  },
  // printf decodes the escapes of its format and of a %b argument.
  { command: "printf '\\x7e/.isomux/x' | xargs touch", plain: [WRITE] },
  { command: "printf '%b\\n' '\\x7e/.isomux/x' | xargs touch", plain: [WRITE] },
  // bash's printf prints \c of a format as it is; the hook must not end the
  // text there.
  {
    command: "printf '/tmp/a\\c ~/.isomux/x' | xargs touch",
    plain: [WRITE, UNKNOWN_WRITE],
  },
  // Each run is a command of its own: a shell's -c line, an option.
  {
    command: `echo "'${WRITE}'" | xargs bash -c`,
    plain: [`bash -c '${WRITE}'`],
  },
  {
    command: "printf '%s\\n' -t ~/.isomux /tmp/a | xargs cp",
    plain: ["cp -t ~/.isomux /tmp/a"],
  },
  { command: "echo ~/.isomux/x | xargs cp /tmp/a", plain: [WRITE] },
  { command: "echo .env | xargs cat", plain: ["cat .env"] },
  // -I puts each line in place of the string, in every word of the command.
  { command: "echo .isomux/x | xargs -I{} touch ~/{}", plain: [WRITE] },
  { command: "echo .isomux/x | xargs -i touch ~/{}", plain: [WRITE] },
  { command: "echo .isomux/x | xargs -I @ touch ~/@", plain: [WRITE] },
  { command: "echo .isomux/x | xargs --replace=@ touch ~/@", plain: [WRITE] },
  { command: "echo touch | xargs -I{} {} ~/.isomux/x", plain: [WRITE] },
  {
    command: `echo '${WRITE}' | xargs -I{} sh -c {}`,
    plain: [`sh -c '${WRITE}'`],
  },
  // -n and -L cut the items into runs: here the second item is the target
  // of the first run.
  {
    command: `echo /tmp/a ${home}/.isomux/x /tmp/b | xargs -n2 cp`,
    plain: [WRITE],
  },
  {
    command: `printf '%s\\n' '/tmp/a ${home}/.isomux/x' /tmp/b | xargs -L1 cp`,
    plain: [WRITE],
  },
  // -0 and -d split on their delimiter only.
  {
    command: `printf '%s\\0' /tmp/a ${home}/.isomux/x | xargs -0 touch`,
    plain: [WRITE],
  },
  {
    command: `printf '%s\\0' /tmp/a ${home}/.isomux/x | xargs -r0 touch`,
    plain: [WRITE],
  },
  {
    command: `echo /tmp/a,${home}/.isomux/x | xargs -d , touch`,
    plain: [WRITE],
  },
  // GNU and BSD xargs differ on which of -I, -L and -n wins; a reading
  // either one gives is judged.
  {
    command: `echo "/tmp/a ${home}/.isomux/x" | xargs -n1 -I{} touch {}`,
    plain: [WRITE],
  },
  // Text the hook cannot read: any words, as a $(...) is.
  { command: "ls | xargs touch", plain: [UNKNOWN_WRITE] },
  { command: "cat list | xargs touch", plain: [UNKNOWN_WRITE] },
  { command: "xargs touch < list", plain: [UNKNOWN_WRITE] },
  { command: "xargs -a list touch", plain: [UNKNOWN_WRITE] },
  { command: "echo $X | xargs touch", plain: [UNKNOWN_WRITE] },
  { command: "echo $(ls) | xargs touch", plain: [UNKNOWN_WRITE] },
  { command: "xargs touch", plain: [UNKNOWN_WRITE] },
  { command: "ls | xargs -I{} touch {}", plain: [UNKNOWN_WRITE] },
  // A shell -c line does not get the stdin of the line around it.
  {
    command: "echo ~/.isomux/x | bash -c 'xargs touch'",
    plain: [UNKNOWN_WRITE],
  },
  // sudo -S reads its password from stdin first.
  { command: "echo /tmp/a | sudo -S xargs touch", plain: [UNKNOWN_WRITE] },
  // The command before | is a group: its text is all of its commands'.
  {
    command: "(echo ~/.isomux/x; echo /tmp/a) | xargs touch",
    plain: [WRITE, UNKNOWN_WRITE],
  },
  {
    command: "{ echo ~/.isomux/x; echo /tmp/a; } | xargs touch",
    plain: [WRITE, UNKNOWN_WRITE],
  },
  {
    command: "for i in 1; do echo ~/.isomux/x; done | xargs touch",
    plain: [WRITE, UNKNOWN_WRITE],
  },
  {
    command: "if true; then echo ~/.isomux/x; fi | xargs touch",
    plain: [WRITE, UNKNOWN_WRITE],
  },
  // The last redirect of stdin wins over the pipe and over the ones before.
  { command: "echo /tmp/a | xargs touch < list", plain: [UNKNOWN_WRITE] },
  { command: "xargs touch <<< /tmp/a < list", plain: [UNKNOWN_WRITE] },
  { command: "echo /tmp/a | xargs touch 0<<< ~/.isomux/x", plain: [WRITE] },
  // A here-string on another descriptor is not stdin.
  { command: "echo ~/.isomux/x | xargs touch 2<<< /tmp/a", plain: [WRITE] },
  // cat reads its last fd-0 redirect, not the here-string before it.
  { command: "cat <<< /tmp/a < list | xargs touch", plain: [UNKNOWN_WRITE] },
  { command: "cat <<< /tmp/a <&3 | xargs touch", plain: [UNKNOWN_WRITE] },
  { command: "cat <<< /tmp/a 0<&3 | xargs touch", plain: [UNKNOWN_WRITE] },
  // A -I string the hook cannot read may be in any word.
  {
    command: 'echo .isomux/x | xargs -I "$R" touch ~/{}',
    plain: [UNKNOWN_WRITE],
  },
  {
    command: 'echo .isomux/x | xargs -i"$R" touch ~/{}',
    plain: [UNKNOWN_WRITE],
  },
  {
    command: 'echo .isomux/x | xargs --replace="$R" touch ~/{}',
    plain: [UNKNOWN_WRITE],
  },
  // A word the hook cannot read may be any options, -I with any string too.
  {
    command: "echo .isomux/x | xargs $OPT touch ~/{}",
    plain: [UNKNOWN_WRITE],
  },
  // A word that may split into options may hold -I with any string, so
  // every word of the command may change: a script's operand too.
  { command: "xargs -n $(ls a) ./x.sh /tmp/x", plain: [UNKNOWN_WRITE] },
  { command: "xargs -n $(ls a) ./x.sh ~/.isomux/x", plain: [UNKNOWN_WRITE] },
  { command: "echo /tmp/a | xargs -P $(nproc) touch", plain: [UNKNOWN_WRITE] },
  // A quoted -P value is xargs's own option value, which it only reads:
  // each run is judged (task 19bcd751).
  {
    command: 'echo ~/.isomux/x | xargs -P "$(nproc)" touch',
    plain: [WRITE],
  },
  // An unread -P value leaves the input read; an unread -I string may be
  // in any word, a reader's too.
  { command: 'echo .env | xargs -P "$(nproc)" cat', plain: ["cat .env"] },
  {
    command: 'echo .env | xargs -I "$R" cat {}',
    plain: [UNKNOWN_WRITE],
  },
  // The destructive check judges each run.
  {
    command: "echo --hard | xargs git reset",
    plain: ["git reset --hard"],
  },
  {
    command: "echo hard | xargs -I{} git reset --{}",
    plain: ["git reset --hard"],
  },
  {
    command: "echo --force | xargs git push",
    plain: ["git push --force"],
  },
  { command: "echo -rf / | xargs rm", plain: ["rm -rf /"] },
  // Wrappers and other names of xargs.
  { command: "echo ~/.isomux/x | sudo xargs touch", plain: [WRITE] },
  { command: "echo ~/.isomux/x | env xargs touch", plain: [WRITE] },
  { command: "echo ~/.isomux/x | timeout 5 xargs touch", plain: [WRITE] },
  { command: "echo ~/.isomux/x | nice -n 5 xargs touch", plain: [WRITE] },
  { command: "echo ~/.isomux/x | command xargs touch", plain: [WRITE] },
  { command: "echo ~/.isomux/x | /usr/bin/xargs touch", plain: [WRITE] },
  { command: "echo ~/.isomux/x | gxargs touch", plain: [WRITE] },
  { command: "echo ~/.isomux/x | xargs -- touch", plain: [WRITE] },
  // Every check judges the runs, and the existing rules stay.
  { command: "pgrep -f foo | xargs kill", plain: ["kill $(pgrep -f foo)"] },
  { command: "echo bun | xargs pkill", plain: ["pkill bun"] },
  // Every check parses each run again, so the input text is bounded.
  {
    name: "xargs echo with a 42 KB here-string",
    command: `xargs echo <<< '${"/tmp/a ".repeat(6000)}'`,
    plain: [overCap],
  },
];

const allowed: string[] = [
  // The refused forms on paths outside the state root.
  "echo /tmp/a | xargs touch",
  "printf '%s\\n' /tmp/a | xargs touch",
  "printf '/tmp/a\\n' | xargs touch",
  "cat <<< /tmp/a | xargs touch",
  "xargs touch <<< /tmp/a",
  "xargs touch <<'EOF'\n/tmp/a\nEOF",
  "f=/tmp/a; xargs touch <<EOF\n$f\nEOF",
  "f=/tmp/a; echo $f | xargs touch",
  "f=x.txt; echo $f | xargs cat",
  "f=x.txt; xargs cat <<EOF\n$f\nEOF",
  "echo x.txt | xargs cat",
  "echo .isomux/x | xargs -I{} touch /tmp/{}",
  "echo /tmp/a | sudo xargs touch",
  // A quoted -P value is xargs's own option value (task 19bcd751).
  'echo /tmp/a | xargs -P "$(nproc)" touch',
  "echo /tmp/a | /usr/bin/xargs touch",
  // Without -n2 the last item is cp's target: reading the state root.
  `echo /tmp/a ${home}/.isomux/x /tmp/b | xargs cp`,
  `printf '%s\\n' '/tmp/a ${home}/.isomux/x' /tmp/b | xargs cp`,
  // One item with a blank in it, below /tmp/a.
  `printf '%s\\0' '/tmp/a ${home}/.isomux/x' | xargs -0 touch`,
  `printf '%s\\0' '/tmp/a ${home}/.isomux/x' | xargs -r0 touch`,
  `echo '/tmp/a ${home}/.isomux/x' | xargs -d , touch`,
  // %s prints a backslash as it is, and xargs reads it as an escape.
  "printf '%s\\n' '\\x7e/.isomux/x' | xargs touch",
  // bash -c runs its first word; the second is $0.
  `echo '${WRITE}' | xargs bash -c`,
  // An item is a word, never a redirect.
  "echo '> ~/.isomux/x' | xargs echo",
  // A here-string or a file on stdin replaces the pipe.
  "echo ~/.isomux/x | xargs touch <<< /tmp/a",
  "xargs touch < list <<< /tmp/a",
  // A quoted value xargs takes for certain as -P's value does not move,
  // and -P does not change the runs.
  `find . -name '*.ts' -print0 | xargs -0 -P "$(nproc)" -n 50 grep foo`,
  // cat passes the text piped into it on.
  "echo /tmp/a | cat | xargs touch",
  "echo --soft | xargs git reset",
  "echo status | xargs git",
  // Text the hook cannot read, for a command that does not write.
  "ls | xargs cat",
  "xargs cat < list",
  "xargs -a list cat",
  "git ls-files | xargs wc -l",
  "ls | xargs -n1 echo",
  "ls | xargs",
  "ls | xargs -I{} cat {}",
  // Without the -I string in a word, the input does not reach it.
  "ls | xargs -I{} touch /tmp/a",
];
// A 2 KB input stays under the bound.
const allowedLong = `xargs echo <<< '${"/tmp/a ".repeat(256)}'`;

describe("xargs runs the words it reads", () => {
  for (const { name, command, plain } of refused) {
    it(`refuses ${name ?? named(command)}`, () => {
      const expected = plain.map(reason);
      // The plain commands must themselves be refused.
      expect(expected).not.toContain(null);
      const actual = reason(command);
      expect(actual).not.toBeNull();
      expect(expected).toContain(actual);
    });
  }

  for (const command of allowed) {
    it(`allows ${named(command)}`, () => {
      expect(decide(command).decision).toBe("allow");
    });
  }

  // rm under xargs has no temp-root exception (its reason has no hint
  // about /tmp, so no plain command gives it).
  it("refuses find ~ | xargs rm -rf /tmp/x", () => {
    expect(decide("find ~ | xargs rm -rf /tmp/x").decision).toBe("deny");
  });

  it("allows xargs echo with a 2 KB here-string", () => {
    expect(decide(allowedLong).decision).toBe("allow");
  });
});

describe("a write target the hook cannot read is named", () => {
  it("names the input of xargs", () => {
    const line = target("ls | xargs touch");
    expect(line).toContain("xargs");
    expect(line).not.toContain("$()");
  });

  it("names the -I string", () => {
    expect(target("ls | xargs -I{} touch {}")).toContain("{}");
  });

  it("names a command substitution as written", () => {
    expect(target("touch $(ls)")).toContain("$(ls)");
  });
});
