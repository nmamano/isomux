// The targets of a kill (task 078d2ae8): -1 is every process of the office's
// user, and procps /usr/bin/kill reads a group with no `--` before it by its
// first digit, so -1234 becomes -1. Kills by name are in safety-hooks.test.ts.
//
// These commands are classified only. Never run one, not even in a test: a
// signal goes to a real process group (the office went down that way).

import { describe, expect, it } from "bun:test";

import { evaluateProposedAction } from "./safety-policy.ts";

// The reason paragraph of a denial, without the echoed command; "allow" when
// the line is allowed.
function verdict(command: string): string {
  const result = evaluateProposedAction(
    { kind: "shell", command },
    { cwd: "/tmp/probe-project" },
  );
  return result.decision === "deny" ? result.reason.split("\n\n")[1] : "allow";
}

// One line per reason. Each other line must get the same one.
const everyProcess = () => verdict("kill -9 -1");
const groupByFirstDigit = () => verdict("/usr/bin/kill -s KILL -1234");
const byName = () => verdict("pkill bun");

const refuses = (reason: () => string, commands: string[]) =>
  it.each(commands)("refuses %s", (command) => {
    expect(reason()).not.toBe("allow");
    expect(verdict(command)).toBe(reason());
  });

const allows = (commands: string[]) =>
  it.each(commands)("allows %s", (command) => {
    expect(verdict(command)).toBe("allow");
  });

it("gives each kind of kill its own reason, and the group's names the safe form", () => {
  const reasons = [everyProcess(), groupByFirstDigit(), byName()];
  expect(reasons).not.toContain("allow");
  expect(new Set(reasons).size).toBe(3);
  expect(groupByFirstDigit()).toContain("kill -KILL -- -");
});

describe("a kill of -1, every process of the user", () => {
  refuses(everyProcess, [
    // Each way to give the signal, and none.
    "kill -KILL -1",
    "kill -s KILL -1",
    "kill -sKILL -1",
    "kill -n 9 -1",
    "kill --signal KILL -1",
    "kill --signal=KILL -1",
    "kill -1 -1",
    "kill -0 -1",
    "kill -- -1",
    "kill -KILL -- -1",
    "kill -s KILL -- -1",
    // Beside another target.
    "kill 1234 -1",
    "kill -9 1234 -1",
    "kill -s KILL -1 1234",
    // Other spellings of the number.
    "kill -9 -01",
    'kill -9 "-1"',
    "p=1; kill -9 -$p",
    "p=-1; kill -9 $p",
    "S=9; kill -$S -1",
    // An unknown signal still leaves the target known.
    "kill -$SIG -1",
    // A list option after a target lists nothing.
    "kill -9 -1 -l",
    // A quoted # starts no comment.
    "kill -9 '#x' -1",
    // Every place that runs a command.
    "/usr/bin/kill -9 -1",
    "command kill -9 -1",
    "sudo kill -9 -1",
    "timeout 5 kill -9 -1",
    "bash -c 'kill -9 -1'",
    "trap 'kill -9 -1' EXIT",
    "true && { kill -9 -1; }",
    "find . -exec kill -9 -1 \\;",
    "echo -1 | xargs kill -9",
    "echo 1 | xargs -I{} kill -9 -- -{}",
  ]);

  allows([
    // -1 is the signal SIGHUP here.
    "kill -1 1234",
    "kill -1 $(cat pidfile)",
    "kill -1 -- 1234",
    "sudo kill -1 1234",
    "cat pids | xargs kill -1",
    "kill -1",
    // A signal's name or number is asked for.
    "kill -l -1",
    "kill -l 9 -1",
    // A comment.
    "kill -9 1234 # never -1",
    "sudo kill -9 1234 # never -5678",
    // Text.
    "echo kill -9 -1",
    'git commit -m "refuse kill -9 -1"',
  ]);
});

describe("a group with no -- before it, for the external kill", () => {
  refuses(groupByFirstDigit, [
    "/usr/bin/kill -9 -1234",
    "/bin/kill -KILL -1234",
    "/usr/bin/kill --signal KILL -1234",
    "/usr/bin/kill --signal=KILL -1234",
    // Too large for a signal, so it is the group.
    "/usr/bin/kill -1234",
    "/usr/bin/kill -9 1234 -5678",
    // Small enough for a signal, but the signal is given.
    "sudo kill -9 -12",
    "K=/usr/bin/kill; $K -9 -1234",
    // A program, not the shell, runs these.
    "env kill -9 -1234",
    "sudo -n kill -9 -1234",
    "setpriv --reuid=1000 kill -9 -1234",
    "timeout 5 kill -9 -1234",
    "nohup kill -9 -1234 &",
    "exec kill -9 -1234",
    "/usr/bin/time kill -9 -1234",
    "find . -maxdepth 0 -exec kill -9 -1234 \\;",
    "echo -1234 | xargs kill -9",
    "echo 1234 | xargs -I{} kill -9 -{}",
    "bash -c 'env kill -9 -1234'",
    "pid=1234; env kill -9 -$pid",
  ]);

  // The number is unknown, the missing -- is not.
  refuses(groupByFirstDigit, [
    "env kill -9 -$pid",
    '/usr/bin/kill -s KILL -"$pid"',
    'sudo kill -9 "-${pid}"',
    "env kill -9 -$(cat pidfile)",
    "cat pids | xargs -I{} kill -9 -{}",
    // xargs takes any replace string.
    "cat pids | xargs -I% kill -9 -%",
    "cat pids | xargs -I PID kill -9 -PID",
  ]);

  allows([
    // The safe form.
    "/usr/bin/kill -KILL -- -1234",
    "sudo kill -9 -- -1234",
    "env kill -s KILL -- -1234",
    'env kill -KILL -- -"$pid"',
    "echo -1234 | xargs kill -9 --",
    "cat pids | xargs -I{} kill -9 -- -{}",
    "cat pids | xargs -I% kill -9 -- -%",
    // The shell's own kill reads the group right.
    "kill -9 -1234",
    "kill -s KILL -1234",
    "kill -9 -$pid",
    "kill -- -1234",
    "command kill -9 -1234",
    "builtin kill -9 -1234",
    "if true; then kill -9 -1234; fi",
    "time kill -9 -1234",
    "time -p kill -9 -1234",
    "sudo bash -c 'kill -9 -1234'",
    "trap 'kill -9 -$$' EXIT",
    "find . -exec sh -c 'kill -9 -1234' \\;",
    // One process.
    "sudo kill 1234",
    "sudo kill -9 1234",
    "sudo kill -s KILL 1234",
    "sudo kill $PID",
    "echo 1234 | xargs kill -9",
    "cat pids | xargs kill -$SIG",
    "env kill -$SIG 1234",
    // procps takes the signal after the PID too.
    "sudo kill 1234 -9",
    "sudo kill 1234 -KILL",
    "sudo kill 1234 -$SIG",
    // An option that is no signal leaves the place open for one.
    "/usr/bin/kill --verbose -9 1234",
    "/usr/bin/kill -a -9 1234",
    "/usr/bin/kill -s KILL -a 1234",
    "/usr/bin/kill -q 3 -9 1234",
    "/usr/bin/kill --queue 3 -9 1234",
  ]);
});

describe("a kill beside a process lookup", () => {
  // The lookup gives the target.
  refuses(byName, [
    "pgrep x | xargs kill -9 -- -1234",
    "kill -9 -- -$(pgrep x)",
    "pgrep x; kill -9 -- -$pid",
  ]);

  // The line names its target, so the lookup does not choose it.
  allows([
    "pgrep x; kill -KILL -- -1234",
    "pgrep x; kill -9 -1234",
    "pgrep x; kill -9 -- -$!",
    "pgrep x; kill -n TERM 1234",
    "pgrep x; /usr/bin/kill --signal KILL 1234",
    "pgrep x; kill 1234 -9",
    "pgrep x; kill 1234 -KILL",
    "pgrep x; kill -9 1234 # the old pid",
  ]);
});
