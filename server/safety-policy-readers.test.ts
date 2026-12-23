// The text tools that print a file they name count as readers of it, as cat
// does (task ea403755). diff, cmp, comm and git grep have their own file
// (safety-policy-diff-git-grep.test.ts). These commands are classified only;
// none of them execute.

import { describe, expect, it } from "bun:test";

import { evaluateProposedAction } from "./safety-policy.ts";

// The reason paragraph of a denial, without the echoed command or target;
// "allow" when the line is allowed.
function verdict(command: string): string {
  const result = evaluateProposedAction(
    { kind: "shell", command },
    { cwd: "/tmp/probe-project" },
  );
  return result.decision === "deny" ? result.reason.split("\n\n")[1] : "allow";
}

const refuses = (file: string, commands: string[]) =>
  it.each(commands)("refuses %s", (command) => {
    const reason = verdict(`cat ${file}`);
    expect(reason).not.toBe("allow");
    expect(verdict(command)).toBe(reason);
  });

const allows = (commands: string[]) =>
  it.each(commands)("allows %s", (command) => {
    expect(verdict(command)).toBe("allow");
  });

describe("a tool that prints the files it names", () => {
  refuses(".env", [
    "column -t .env",
    "expand .env",
    "fold -w 80 .env",
    "paste a .env",
    "rev .env",
    "unexpand .env",
    "base32 .env",
    "basenc --base64 .env",
    "diff3 a .env b",
    "fmt .env",
    "iconv -f utf8 -t ascii .env",
    "join a .env",
    "pr .env",
    "ptx .env",
    "sdiff .env a",
    "shuf .env",
    "sort .env",
    "sort -t = -k 1 .env",
    "tsort .env",
    "uniq -c .env",
    "zcat .env",
    "zgrep x .env",
    "zgrep -e x .env",
    // Behind a wrapper, and at the end of a pipe.
    "sudo sort .env",
    "cat a | paste - .env",
  ]);

  allows([
    "sort .env.example",
    "sort a | uniq -c | column -t",
    "paste a b",
    // A file it writes is no read.
    "sort -o .env a",
    "sort a -o .env",
    "sort --output=.env a",
    "shuf -o .env a",
    // The pattern is no path.
    "zgrep .env notes.gz",
  ]);
});

describe("jq", () => {
  refuses("credentials.json", [
    "jq . credentials.json",
    "jq -r .key credentials.json",
    "jq .a package.json credentials.json",
    "jq --arg a b . credentials.json",
    "jq --indent 2 . credentials.json",
    // With -f, each operand is a file.
    "jq -f prog.jq credentials.json",
    "jq --from-file prog.jq credentials.json",
    // The options that name a file jq reads.
    "jq --slurpfile a credentials.json . package.json",
    "jq --rawfile a credentials.json . package.json",
  ]);

  allows([
    "jq . package.json",
    // The filter is no path.
    "jq .env package.json",
    "jq -r .env package.json",
    // Nor is the value of an option that names none.
    "jq --arg name .env . package.json",
    "jq --argjson n 1 .env package.json",
    "jq --indent 2 .env package.json",
    "jq -L lib .env package.json",
  ]);
});

describe("a tool that prints no content", () => {
  allows([
    "wc -l .env",
    "ls -la .env",
    "stat .env",
    "du -h .env",
    "test -f .env",
    "[ -f .env ]",
    "md5sum .env",
    "sha256sum .env",
    "basename .env",
    "realpath .env",
    "echo .env",
    "source .env",
    "tr a b",
  ]);
});
