// Variables that make a program write the file they name (task 109c5e30).
// `SSLKEYLOGFILE=~/.isomux/k curl https://x` makes curl write its TLS key log
// into office state. The write check reads such a variable's value as a write
// target wherever the line gives it: a prefix assignment, an assignment env,
// sudo, systemd-run or a find run passes on, export and declare, an outer line.
// A value the hook does not know passes (Nil's ruling on 00553c4f): only a
// value it can see is checked.
//
// Every denied case here is allowed by the policy before this task.

import { describe, expect, it } from "bun:test";
import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction, type PolicyContext } from "./safety-policy.ts";

// These commands are classified only; none of them execute.
const CWD = "/tmp/probe-project";
const CONTEXT: PolicyContext = { cwd: CWD };

function decide(command: string, context: PolicyContext = CONTEXT) {
  return evaluateProposedAction({ kind: "shell", command }, context);
}

// The reason paragraph of a denial, without the echoed command or target.
function reason(command: string, context: PolicyContext = CONTEXT): string {
  const result = decide(command, context);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason.split("\n\n")[1];
}

// bun's preload moves the state root to a temp dir; ~/.isomux still resolves
// to it, and an absolute path names it as it is.
const ROOT = STATE_ROOT;
// The reference denial: a literal write to office state.
const stateRoot = reason("cp a ~/.isomux/x");

// Each variable with a program that writes the file it names.
const ANY_VALUE: [string, string][] = [
  ["SSLKEYLOGFILE", "curl https://x"],
  ["HISTFILE", "bash -ic exit"],
  ["LESSHISTFILE", "less README.md"],
  ["GIT_INDEX_FILE", "git read-tree HEAD"],
  ["LD_DEBUG_OUTPUT", "ls"],
  ["NODE_REPL_HISTORY", "node"],
  ["PYTHON_HISTORY", "python3"],
  ["PSQL_HISTORY", "psql"],
  ["MYSQL_HISTFILE", "mysql"],
  // sqlite3 runs text from stdin, which -safe confines (task 024ad5ad).
  ["SQLITE_HISTORY", "sqlite3 -safe"],
  ["REDISCLI_HISTFILE", "redis-cli"],
  ["GDBHISTFILE", "gdb"],
  ["CCACHE_LOGFILE", "ccache gcc -c a.c"],
  ["GIT_CONFIG_GLOBAL", "git config --global a.b c"],
  ["GIT_CONFIG_SYSTEM", "git config --system a.b c"],
  ["GIT_CONFIG", "git config a.b c"],
  ["AWS_CONFIG_FILE", "aws configure set region x"],
  ["AWS_SHARED_CREDENTIALS_FILE", "aws configure set region x"],
  ["KUBECONFIG", "kubectl config set-context x"],
];
// git writes a trace only to an absolute path: 1, 2 and true are stderr,
// 3-9 an fd, and a relative value only warns.
const ABSOLUTE_ONLY = [
  "GIT_TRACE",
  "GIT_TRACE2",
  "GIT_TRACE2_EVENT",
  "GIT_TRACE2_PERF",
  "GIT_TRACE_PACKET",
  "GIT_TRACE_PACK_ACCESS",
  "GIT_TRACE_PERFORMANCE",
  "GIT_TRACE_SETUP",
  "GIT_TRACE_SHALLOW",
  "GIT_TRACE_CURL",
  "GIT_TRACE_REFS",
  "GIT_TRACE_FSMONITOR",
];

describe("a variable that makes a program write a file", () => {
  it.each([
    ...ANY_VALUE,
    ...ABSOLUTE_ONLY.map((name): [string, string] => [name, "git status"]),
  ])("%s to a state path is a write to office state", (name, program) => {
    // The same line with a safe value passes: the value is what is denied.
    expect(decide(`${name}=/tmp/probe-project/k ${program}`).decision).toBe(
      "allow",
    );
    expect(reason(`${name}=~/.isomux/k ${program}`)).toBe(stateRoot);
    expect(reason(`${name}=${ROOT}/k ${program}`)).toBe(stateRoot);
  });

  // Each way a line gives a program a variable. Each row is denied with the
  // state path and allowed with /tmp/k in its place.
  it.each([
    // A prefix assignment, and those a wrapper passes on.
    "SSLKEYLOGFILE=STATE curl https://x",
    "env SSLKEYLOGFILE=STATE curl https://x",
    "env -i SSLKEYLOGFILE=STATE curl https://x",
    "sudo SSLKEYLOGFILE=STATE curl https://x",
    "timeout 5 env SSLKEYLOGFILE=STATE curl https://x",
    "echo x | xargs env SSLKEYLOGFILE=STATE curl",
    "systemd-run --user -E SSLKEYLOGFILE=STATE curl https://x",
    "systemd-run --user --setenv=SSLKEYLOGFILE=STATE curl https://x",
    "systemd-run --user -ESSLKEYLOGFILE=STATE curl https://x",
    "systemd-run --user -p Environment=SSLKEYLOGFILE=STATE curl https://x",
    "systemd-run --user --property=Environment=SSLKEYLOGFILE=STATE curl https://x",
    // Environment= takes several assignments, split on spaces.
    "systemd-run --user -p 'Environment=A=1 SSLKEYLOGFILE=STATE' curl https://x",
    // A find run: its words are not shell syntax of the line.
    "find /tmp -maxdepth 0 -exec env SSLKEYLOGFILE=STATE curl https://x \\;",
    "find /tmp -maxdepth 0 -execdir env SSLKEYLOGFILE=STATE curl https://x +",
    // Exported, declared, or set before the export.
    "export SSLKEYLOGFILE=STATE; curl https://x",
    "export SSLKEYLOGFILE=STATE && curl https://x",
    "SSLKEYLOGFILE=STATE; export SSLKEYLOGFILE; curl https://x",
    "declare -x SSLKEYLOGFILE=STATE; curl https://x",
    "typeset -x SSLKEYLOGFILE=STATE; curl https://x",
    ": ${SSLKEYLOGFILE:=STATE}; export SSLKEYLOGFILE; curl https://x",
    // Through another variable.
    "D=STATE; SSLKEYLOGFILE=$D curl https://x",
    'D=STATE; SSLKEYLOGFILE="$D" curl https://x',
    // Inside a payload, and from an outer line into a payload.
    "bash -c 'SSLKEYLOGFILE=STATE curl https://x'",
    "SSLKEYLOGFILE=STATE bash -c 'curl https://x'",
    "export SSLKEYLOGFILE=STATE; sh -c 'curl https://x'",
    "eval 'SSLKEYLOGFILE=STATE curl https://x'",
    // The scope is the line: a value from one command's prefix counts at a
    // later command.
    "SSLKEYLOGFILE=STATE true; curl https://x",
  ])("%p", (line) => {
    expect(decide(line.replaceAll("STATE", "/tmp/k")).decision).toBe("allow");
    expect(reason(line.replaceAll("STATE", "~/.isomux/k"))).toBe(stateRoot);
    expect(reason(line.replaceAll("STATE", `${ROOT}/k`))).toBe(stateRoot);
  });

  it("a value from a variable Isomux sets to a state path", () => {
    expect(reason("SSLKEYLOGFILE=$ISOMUX_HOME/k curl https://x")).toBe(
      stateRoot,
    );
    expect(reason("SSLKEYLOGFILE=${CODEX_HOME}/k curl https://x")).toBe(
      stateRoot,
    );
    expect(reason("export SSLKEYLOGFILE=$ISOMUX_HOME; curl https://x")).toBe(
      stateRoot,
    );
    // A word a find run passes on is not assigned on the line.
    expect(
      reason(
        "find /tmp -maxdepth 0 -exec env SSLKEYLOGFILE=$ISOMUX_HOME/k curl https://x \\;",
      ),
    ).toBe(stateRoot);
  });

  // A relative value names a file in the directory the program runs in.
  it.each([
    "cd ~/.isomux && SSLKEYLOGFILE=k curl https://x",
    "cd ~/.isomux; export SSLKEYLOGFILE=k; curl https://x",
    "SSLKEYLOGFILE=k; cd ~/.isomux; export SSLKEYLOGFILE; curl https://x",
    "env -C ~/.isomux SSLKEYLOGFILE=k curl https://x",
    "SSLKEYLOGFILE=k env -C ~/.isomux curl https://x",
    // The payload changes the directory; the value is the outer line's.
    "SSLKEYLOGFILE=k bash -c 'cd ~/.isomux && curl https://x'",
    "export HISTFILE=h; bash -c 'cd ~/.isomux; history -s x; history -w'",
    "cd ~/.isomux && GIT_INDEX_FILE=i git read-tree HEAD",
  ])("%p resolves the value in the run directory", (line) => {
    expect(reason(line)).toBe(stateRoot);
    // The same line in another directory passes.
    expect(
      decide(line.replaceAll("~/.isomux", "/tmp/probe-project")).decision,
    ).toBe("allow");
  });

  it("a git trace value counts only when it is absolute", () => {
    for (const value of ["1", "2", "true", "7", "k", ".isomux/k"])
      expect(
        decide(
          `cd ~ && GIT_TRACE=${value} GIT_TRACE2_EVENT=${value} git status`,
        ).decision,
      ).toBe("allow");
    expect(reason("cd ~ && GIT_TRACE=~/.isomux/k git status")).toBe(stateRoot);
    expect(reason("GIT_TRACE2_EVENT=$ISOMUX_HOME git status")).toBe(stateRoot);
    // Any other variable resolves a relative value.
    expect(reason("cd ~ && SSLKEYLOGFILE=.isomux/k curl https://x")).toBe(
      stateRoot,
    );
  });

  it("KUBECONFIG is a list: each path in it counts", () => {
    expect(
      decide("KUBECONFIG=/tmp/a:/tmp/b kubectl config set-context x").decision,
    ).toBe("allow");
    expect(
      reason(`KUBECONFIG=/tmp/a:${ROOT}/k kubectl config set-context x`),
    ).toBe(stateRoot);
    expect(
      reason("cd ~/.isomux && KUBECONFIG=/tmp/a:k kubectl config view"),
    ).toBe(stateRoot);
  });

  // bash globs an argument word, also one of the shape NAME=value; it does
  // not glob an assignment, also not one of export or declare.
  it("a glob in a value counts as the paths it can match", () => {
    const glob = `${ROOT.slice(0, -1)}?/k`;
    expect(reason(`env SSLKEYLOGFILE=${glob} curl https://x`)).toBe(stateRoot);
    expect(
      reason(
        `find /tmp -maxdepth 0 -exec env SSLKEYLOGFILE=${glob} curl https://x \\;`,
      ),
    ).toBe(stateRoot);
    expect(decide("env SSLKEYLOGFILE=/tmp/k? curl https://x").decision).toBe(
      "allow",
    );
  });

  // bash expands braces in an argument word before env reads it: each word
  // the braces give is an assignment of its own, and the last one wins.
  it("each word of a brace expansion in an argument counts", () => {
    expect(reason(`env SSLKEYLOGFILE={/tmp,${ROOT}}/k curl https://x`)).toBe(
      stateRoot,
    );
    expect(reason(`env {X,SSLKEYLOGFILE}=${ROOT}/k curl https://x`)).toBe(
      stateRoot,
    );
    expect(
      reason(
        `find /tmp -maxdepth 0 -exec env SSLKEYLOGFILE={/tmp,${ROOT}}/k curl https://x \\;`,
      ),
    ).toBe(stateRoot);
    expect(
      decide("env SSLKEYLOGFILE={/tmp/a,/tmp/b} curl https://x").decision,
    ).toBe("allow");
  });

  it("braces past the expansion bound deny as a write target does", () => {
    // 2^9 words, past the hook's brace bound.
    const many = `/tmp/${"{a,b}".repeat(9)}`;
    const bound = reason(`touch ${many}`);
    expect(reason(`env SSLKEYLOGFILE=${many} curl https://x`)).toBe(bound);
    // A name not in the list is not a write target.
    expect(decide(`env OUT=${many} curl https://x`).decision).toBe("allow");
  });

  it("a value in a protected systemd unit directory", () => {
    const context: PolicyContext = {
      cwd: CWD,
      shellHome: "/home/probe",
      officeUnit: "isomux-office-a.service",
    };
    const unit = "/home/probe/.config/systemd/user/isomux-office-a.service";
    const systemd = reason(`touch ${unit}`, context);
    expect(systemd).not.toBe(stateRoot);
    expect(reason(`SSLKEYLOGFILE=${unit} curl https://x`, context)).toBe(
      systemd,
    );
  });
});

describe("a value the hook does not see passes", () => {
  it.each([
    // Unknown values: command output, a name the hook does not know, read.
    "SSLKEYLOGFILE=$(cat f) curl https://x",
    "SSLKEYLOGFILE=$SOME_NAME/k curl https://x",
    "read -r SSLKEYLOGFILE; export SSLKEYLOGFILE; curl https://x",
    'printf -v SSLKEYLOGFILE %s "$x"; export SSLKEYLOGFILE; curl https://x',
    // An unknown directory: the relative value is unknown, not a denial.
    'cd "$X" && SSLKEYLOGFILE=k curl https://x',
    'env -C "$X" SSLKEYLOGFILE=k curl https://x',
    // An assignment with no command after it: nothing runs that reads it.
    "SSLKEYLOGFILE=~/.isomux/k",
    // A variable not in the list.
    "OUT=~/.isomux/k curl https://x",
    "env OUT=~/.isomux/k curl https://x",
  ])("%p", (line) => {
    expect(decide(line).decision).toBe("allow");
  });
});
