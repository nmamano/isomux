// A program can be installed under another name (task 53447e7a): a version
// or arch suffix (perl5.38.2, perl5.38-x86_64-linux-gnu, gawk-5.1.0,
// zsh-5.9, openssl3), the g prefix of GNU tools on macOS Homebrew (gsed,
// gcp, gtimeout), or a distro name (nc.openbsd, nodejs, sudo-rs,
// bash-static). The hook reads such a name as the program it runs, so the
// program's own checks apply. A name that is a different program keeps its
// own meaning. These commands are classified only; none of them execute.

import { describe, expect, it } from "bun:test";
import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction, type PolicyContext } from "./safety-policy.ts";
import { programName } from "./shell-wrappers.ts";

const CONTEXT: PolicyContext = { cwd: "/tmp/probe-project" };

function decide(command: string) {
  return evaluateProposedAction({ kind: "shell", command }, CONTEXT);
}

// The reason paragraph of a denial, without the echoed command or target.
function reason(command: string): string {
  const result = decide(command);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason.split("\n\n")[1];
}

// perl and awk do no ~ expansion inside their code: name the state by its
// absolute path (bun's preload moves the state root to a temp dir).
const P = `${STATE_ROOT}/x`;

// Each row: [the command under another name, the same command under the
// program's own name]. The plain command is denied, and the other name gets
// the same reason.
const SAME_PROGRAM: [string, string][] = [
  // perl: version and arch suffixes (Debian, Ubuntu, macOS), by path too.
  ["perl5.38.2 -pi -e 1 ~/.isomux/x", "perl -pi -e 1 ~/.isomux/x"],
  [
    "perl5.38-x86_64-linux-gnu -pi -e 1 ~/.isomux/x",
    "perl -pi -e 1 ~/.isomux/x",
  ],
  ["perl5 -pi -e 1 ~/.isomux/x", "perl -pi -e 1 ~/.isomux/x"],
  ["perl5.34 -pi -e 1 ~/.isomux/x", "perl -pi -e 1 ~/.isomux/x"],
  ["/usr/bin/perl5.38.2 -pi -e 1 ~/.isomux/x", "perl -pi -e 1 ~/.isomux/x"],
  // perl's -n loop operands (task e24f713f).
  [`perl5.38.2 -ne print '>${P}'`, `perl -ne print '>${P}'`],
  // sed
  ["gsed -i s/a/b/ ~/.isomux/x", "sed -i s/a/b/ ~/.isomux/x"],
  ["ssed -i s/a/b/ ~/.isomux/x", "sed -i s/a/b/ ~/.isomux/x"],
  // the awk family
  ["gawk-5.1.0 -i inplace 1 ~/.isomux/x", "gawk -i inplace 1 ~/.isomux/x"],
  [
    `gawk-5.1.0 'BEGIN{system("touch ~/.isomux/x")}'`,
    `gawk 'BEGIN{system("touch ~/.isomux/x")}'`,
  ],
  [`original-awk 'BEGIN{print > "${P}"}'`, `awk 'BEGIN{print > "${P}"}'`],
  // shells
  ["zsh-5.9 -c 'touch ~/.isomux/x'", "zsh -c 'touch ~/.isomux/x'"],
  ["ksh93 -c 'touch ~/.isomux/x'", "ksh -c 'touch ~/.isomux/x'"],
  ["bash5.2 -c 'touch ~/.isomux/x'", "bash -c 'touch ~/.isomux/x'"],
  ["bash-static -c 'touch ~/.isomux/x'", "bash -c 'touch ~/.isomux/x'"],
  ["zsh-static -c 'touch ~/.isomux/x'", "zsh -c 'touch ~/.isomux/x'"],
  ["mksh-static -c 'touch ~/.isomux/x'", "mksh -c 'touch ~/.isomux/x'"],
  ["c=bash5.2; $c -c 'touch ~/.isomux/x'", "c=bash; $c -c 'touch ~/.isomux/x'"],
  // openssl (RHEL/EPEL)
  ["openssl3 req -out ~/.isomux/x", "openssl req -out ~/.isomux/x"],
  ["openssl11 req -out ~/.isomux/x", "openssl req -out ~/.isomux/x"],
  // GNU tools with the g prefix: writers, readers of secrets, the
  // destructive check, and a wrapper's own write. The g-prefixed wrappers,
  // toybox, coreutils, sudo-rs and su-rs are rows of
  // safety-policy-wrappers.test.ts.
  ["gcp a ~/.isomux/x", "cp a ~/.isomux/x"],
  ["gmv a ~/.isomux/x", "mv a ~/.isomux/x"],
  ["gtouch ~/.isomux/x", "touch ~/.isomux/x"],
  ["gtee ~/.isomux/x", "tee ~/.isomux/x"],
  ["gdd of=~/.isomux/x", "dd of=~/.isomux/x"],
  ["gln -s a ~/.isomux/x", "ln -s a ~/.isomux/x"],
  ["ginstall a ~/.isomux/x", "install a ~/.isomux/x"],
  ["gtruncate -s0 ~/.isomux/x", "truncate -s0 ~/.isomux/x"],
  ["gfind . -exec touch ~/.isomux/x ;", "find . -exec touch ~/.isomux/x ;"],
  ["grm -rf ~/x", "rm -rf ~/x"],
  ["gcat .env", "cat .env"],
  ["ggrep x .env", "grep x .env"],
  ["gxargs touch ~/.isomux/x", "xargs touch ~/.isomux/x"],
  ["gtime -o ~/.isomux/x true", "time -o ~/.isomux/x true"],
  // The admin socket check (Debian names of netcat and node).
  ["nc.openbsd -U ~/.isomux/admin.sock", "nc -U ~/.isomux/admin.sock"],
  ["nc.traditional -U ~/.isomux/admin.sock", "nc -U ~/.isomux/admin.sock"],
  [
    "nodejs server/admin-cli.ts owner-login",
    "node server/admin-cli.ts owner-login",
  ],
  [
    "npx nodejs server/admin-cli.ts owner-login",
    "npx node server/admin-cli.ts owner-login",
  ],
  // A command name from a variable that is a wrapper may move the directory
  // a later relative write lands in.
  [
    "c=gtimeout; $c 5 true; touch .isomux/x",
    "c=timeout; $c 5 true; touch .isomux/x",
  ],
  [
    "c=bash5.2; $c -c true; touch .isomux/x",
    "c=bash; $c -c true; touch .isomux/x",
  ],
];

describe("another name of a program is checked as the program", () => {
  it.each(SAME_PROGRAM)("%s", (other, plain) => {
    expect(reason(other)).toBe(reason(plain));
  });
});

// Each row: [the harmless command under another name, under its own name].
// Both are allowed: the other name does not make the hook stricter.
const HARMLESS: [string, string][] = [
  ["perl5.38.2 -e 1", "perl -e 1"],
  ["perl5.38.2 -pi -e 1 out", "perl -pi -e 1 out"],
  ["gsed -n p a", "sed -n p a"],
  ["gawk-5.1.0 1 a", "gawk 1 a"],
  ["zsh-5.9 -c 'echo hi'", "zsh -c 'echo hi'"],
  ["gcp a b", "cp a b"],
  ["nc.openbsd -z localhost 80", "nc -z localhost 80"],
  ["nodejs app.js", "node app.js"],
];

describe("another name of a program allows what the program allows", () => {
  it.each(HARMLESS)("%s", (other, plain) => {
    expect(decide(plain).decision).toBe("allow");
    expect(decide(other).decision).toBe("allow");
  });
});

describe("a name that is a different program keeps its own meaning", () => {
  // Digits and a g prefix are no rule on their own: each of these is a
  // program in its own right.
  it.each([
    "killall5", // kills every process; not killall
    "run0",
    "sqlite3",
    "base64",
    "sha256sum",
    "python3",
    "cpan5.38-x86_64-linux-gnu",
    "perldoc",
    "gzip",
    "gunzip",
    "gdb",
    "git",
    "gpg",
    "gmake",
    "getconf",
    "gem",
    "gold",
    "bash-completion",
  ])("%s", (name) => {
    expect(programName(name)).toBe(name);
  });
});
