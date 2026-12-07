// Source hygiene: properties of every tracked file that no build or type
// check sees.
//
// 1. No raw NUL (0x00) bytes in tracked TypeScript source.
//
// A literal NUL byte inside a string/template literal compiles fine (Bun and
// tsc accept it) and runs correctly, but it flips the WHOLE file to "binary"
// for text tooling: grep then silently matches NOTHING (exit 1, no output),
// and ripgrep stops searching at the first NUL. Agents and humans searching
// the file get false negatives and draw wrong conclusions ("this isn't wired"),
// while the build and server stay green. A silent navigation hazard.
//
// Regression guard for the collision-proof composite keys in server/isomux-office.ts
// and server/transport/idempotency.ts: the NUL delimiter MUST be written as a
// JS escape (the six characters backslash u 0 0 0 0), never as a raw 0x00 byte.
//
// 2. No literal Stripe live key or webhook signing secret in any tracked text
// file. GitHub push protection refuses a push that carries one, fake or real
// (task 985873a9), so a test fixture builds the string at run time
// ("sk_live_" + "..."), which leaves the value the same and the source clean.
//
// 3. No server code finds one agent through a copy of the whole roster
// (task c7917a93). getAllAgents() copies every agent's info and queue; a
// lookup by id through it, run per agent inside a per-update re-check,
// stalled the server for seconds. One agent: agentManager.getAgent. Ids:
// agentManager.agentIds.
//
// Pure T0: reads tracked files, no server, no FS writes, no LLM.

import { describe, it, expect } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";

const REPO_ROOT = join(import.meta.dir, "..", "..");
const NUL = String.fromCharCode(0);

// The tracked TypeScript files, at any depth (a pathspec glob matches across
// slashes).
const TS_PATHSPECS = ["*.ts", "*.tsx", "*.mts", "*.cts"];

describe("source hygiene: no raw NUL bytes in tracked TS source", () => {
  it("every tracked .ts/.tsx/.mts/.cts file is free of 0x00 bytes", () => {
    // Fail closed: the pathspecs must reach nested files. No listing (no git,
    // an exported tree) or a root-only pathspec would check nothing.
    const listed = execFileSync(
      "git",
      ["ls-files", "-z", "--", ...TS_PATHSPECS],
      {
        cwd: REPO_ROOT,
        maxBuffer: 64 * 1024 * 1024,
      },
    )
      .toString("utf8")
      .split(NUL);
    const self = relative(REPO_ROOT, import.meta.path);
    // A check, not toContain: a failed toContain prints every tracked path.
    if (!listed.includes(self)) {
      throw new Error(
        `git ls-files ${TS_PATHSPECS.join(" ")} does not list ${self} ` +
          `(${listed.filter(Boolean).length} paths): the scan would skip files`,
      );
    }

    // One git grep in its own process: the whole scan reads no file into this
    // process. -P is the only form that takes a NUL pattern, and it finds a
    // NUL past git's 8000-byte binary check.
    const run = Bun.spawnSync(
      [
        "git",
        "grep",
        "--no-color",
        "-l",
        "-z",
        "-P",
        "\\x00",
        "--",
        ...TS_PATHSPECS,
      ],
      { cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" },
    );
    // Exit 1 is no match. Any exit but 0 or 1 (for example a git built
    // without PCRE2) is a failed scan: fail closed.
    if (run.exitCode !== 0 && run.exitCode !== 1) {
      throw new Error(
        `git grep failed (exit ${run.exitCode}): ${run.stderr.toString()}`,
      );
    }
    const offenders = run.stdout.toString("utf8").split(NUL).filter(Boolean);
    if (offenders.length > 0) {
      throw new Error(
        "Raw NUL (0x00) byte in tracked source (write the NUL delimiter as a " +
          "JS escape, not a literal byte; a raw NUL makes grep/ripgrep skip " +
          "the file): " +
          offenders.join(", "),
      );
    }
    expect(run.exitCode).toBe(1);
  });
});

describe("source hygiene: no literal Stripe live credential in a tracked file", () => {
  it("git grep finds no live key or signing secret shape", () => {
    // The guard must name the prefixes, so it looks for a credential-shaped
    // BODY after them (GitHub's Stripe pattern has no checksum, so a fake
    // body is refused as a real one is). -I skips binary files.
    const pattern =
      "\\b(sk|rk)_live_[A-Za-z0-9]{20,}|\\bwhsec_[A-Za-z0-9]{20,}";
    const run = Bun.spawnSync(
      ["git", "grep", "-z", "-n", "-I", "-E", "-e", pattern],
      { cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" },
    );
    // Exit 1 is no match. Any exit but 0 or 1 is a failed scan: fail closed.
    if (run.exitCode !== 0 && run.exitCode !== 1) {
      throw new Error(
        `git grep failed (exit ${run.exitCode}): ${run.stderr.toString()}`,
      );
    }
    // With -z each hit is path NUL line NUL text. Report path:line only: a
    // real key must not reach the test log.
    const offenders = run.stdout
      .toString("utf8")
      .split("\n")
      .filter(Boolean)
      .map((hit) => hit.split(NUL).slice(0, 2).join(":"));
    expect(offenders).toEqual([]);
    expect(run.exitCode).toBe(1);
  });
});

// A lookup BY ID through the roster copy, also when formatting splits the
// chain over lines. A predicate over the whole roster (a name clash, any
// agent in the lobby) is a pass, not a lookup.
const ROSTER_LOOKUP = [
  /getAllAgents\(\)\s*\.(?:find|some)\(\s*\(?\s*(\w+)\s*\)?\s*=>\s*\1\.id\s*===/g,
  /getAllAgents\(\)\s*\.map\(\s*\(?\s*(\w+)\s*\)?\s*=>\s*\1\.id\s*\)/g,
];
// guard-deps.ts keeps one: the fallback for a reader without getAgent.
const ROSTER_LOOKUP_ALLOWED: Record<string, number> = {
  "server/identity/guard-deps.ts": 1,
};

function rosterLookups(text: string): number {
  return ROSTER_LOOKUP.reduce((n, re) => n + [...text.matchAll(re)].length, 0);
}

describe("source hygiene: no agent lookup through a copy of the whole roster", () => {
  it("the matcher sees a lookup in every form formatting gives it", () => {
    for (const text of [
      "agentManager.getAllAgents().find((a) => a.id === id)",
      "live\n        .getAllAgents()\n        .find((agent) => agent.id === agentId)",
      "agentManager.getAllAgents().some((a) => a.id === agentId)",
      "agentManager.getAllAgents().map((agent) => agent.id)",
      "agentManager.getAllAgents().map(a => a.id)",
      "agentManager.getAllAgents().find(a => a.id === id)",
    ])
      expect({ text, n: rosterLookups(text) }).toEqual({ text, n: 1 });
    // A pass over the whole roster is not a lookup.
    for (const text of [
      "agentManager.getAllAgents().filter((a) => a.userId === member)",
      "agentManager.getAllAgents().map((a) => a.name)",
      "agentManager\n  .getAllAgents()\n  .some((a) => a.name.toLowerCase() === nameLower)",
      "agentManager.getAllAgents().some((agent) => agent.roomId === LOBBY_ROOM_ID)",
    ])
      expect({ text, n: rosterLookups(text) }).toEqual({ text, n: 0 });
  });

  it("server code outside tests has none but the allowed fallback", () => {
    const out = execFileSync("git", ["ls-files", "-z", "server"], {
      cwd: REPO_ROOT,
      maxBuffer: 64 * 1024 * 1024,
    });
    const files = out
      .toString("utf8")
      .split(NUL)
      .filter(
        (rel) =>
          /\.(ts|tsx)$/.test(rel) &&
          !/\.test\.tsx?$/.test(rel) &&
          !rel.startsWith("server/test-support/"),
      );
    // Fail closed: no listing checks nothing.
    expect(files.length).toBeGreaterThan(100);
    const offenders: string[] = [];
    for (const rel of files) {
      const n = rosterLookups(readFileSync(join(REPO_ROOT, rel), "utf8"));
      if (n > (ROSTER_LOOKUP_ALLOWED[rel] ?? 0))
        offenders.push(`${rel} (${n})`);
    }
    expect(offenders).toEqual([]);
  });
});
