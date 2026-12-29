// scripts/ci-remote.sh: the headroom checks it runs here before the remote
// (agent reference pages, system prompts, file size), in --gate and in a CI
// run.

import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import {
  AGENT_REFERENCE_PAGE_CAP,
  AGENT_REFERENCE_WARN_AT,
} from "../server/agent-reference-size.ts";
import { FILE_SIZE_WARN_AT, MAX_FILE_LINES } from "./file-size-headroom.ts";
import {
  SYSTEM_PROMPT_CAPS,
  SYSTEM_PROMPT_WARN_AT,
} from "../server/system-prompt-caps.ts";
import {
  HOOK,
  TARGET,
  removeDirs,
  git,
  read,
  type Local,
  local,
  keptLog,
  gateCommit,
  expectFrame,
} from "./ci-remote-fixture.ts";

afterEach(removeDirs);

// --- gate mode: the agent reference headroom check --------------------------

// The gate fails the diff that makes an agent reference page grow while it is
// over 90% of the cap (scripts/reference-headroom.ts, task f3858003). The
// verdict is local, so it holds whatever the remote says, and with no remote.
/** The largest served size that is not over the share. */
const SHARE_BYTES = Math.floor(
  AGENT_REFERENCE_PAGE_CAP * AGENT_REFERENCE_WARN_AT,
);
const REF_PAGE = "server/agent-reference/headroom-probe.md";
const refPage = (bytes: number) => "a".repeat(bytes - 1) + "\n";

/** The page at `before` bytes on main, at `after` bytes on the lane. */
function pageLane(
  f: Local,
  before: number,
  after: number,
): { base: string; head: string } {
  gateCommit(f);
  mkdirSync(join(f.repo, "server", "agent-reference"), { recursive: true });
  writeFileSync(join(f.repo, REF_PAGE), refPage(before));
  git(f.repo, "add", ".");
  git(f.repo, "commit", "-qm", "page");
  const base = git(f.repo, "rev-parse", "HEAD");
  git(f.repo, "checkout", "-qb", "lane");
  writeFileSync(join(f.repo, REF_PAGE), refPage(after));
  git(f.repo, "commit", "-qam", "grow the page");
  return { base, head: git(f.repo, "rev-parse", "HEAD") };
}

/** The output lines that name the probe page. */
const pageLines = (out: string) =>
  out.split("\n").filter((l) => l.includes("headroom-probe"));

describe("ci-remote --gate, the agent reference headroom", () => {
  // A remote red is red with or without the check: only these two rows show
  // that the check's red wins.
  it.each([
    ["passes", 0],
    ["gives no verdict", 3],
  ])(
    "fails a page that grew over the share when the remote %s, and still runs the remote",
    (_, remoteCode) => {
      const f = local(remoteCode, 0);
      const { head } = pageLane(f, SHARE_BYTES + 100, SHARE_BYTES + 150);
      const r = f.run(["--gate"], { target: TARGET, merge: true });
      expectFrame(r, head, 1);
      expect(f.remoteRuns(), r.out).toHaveLength(1);
      expect(f.bunCalls()).toEqual([]);
      const flagged = pageLines(r.out);
      expect(flagged, r.out).toHaveLength(1);
      expect(flagged[0]).toContain(String(SHARE_BYTES + 100));
      expect(flagged[0]).toContain(String(SHARE_BYTES + 150));
    },
  );

  // The check runs before the gate looks for a remote.
  it("fails a page that grew over the share when no remote is set", () => {
    const f = local(0, 0);
    const { head } = pageLane(f, SHARE_BYTES - 500, SHARE_BYTES + 1);
    const r = f.run(["--gate"], { merge: true });
    expectFrame(r, head, 1);
    expect(f.sshCalls()).toEqual([]);
    expect(pageLines(r.out), r.out).toHaveLength(1);
  });

  // That a passing check keeps the remote's 3 is "the file size check" rows.
  it("keeps the remote's code when the changed page passes", () => {
    const f = local(0, 0);
    // Over the share and shrunk: the page passes.
    const { head } = pageLane(f, SHARE_BYTES + 150, SHARE_BYTES + 100);
    const r = f.run(["--gate"], { target: TARGET, merge: true });
    expectFrame(r, head, 0);
    expect(f.remoteRuns(), r.out).toHaveLength(1);
    expect(pageLines(r.out), r.out).toEqual([]);
  });

  // The base is the merge base with main, not main's tip: main cut the page
  // after the lane left it, and the lane did not touch the page.
  it("diffs from the merge base, so a cut on main does not fail the lane", () => {
    const f = local(0);
    gateCommit(f);
    mkdirSync(join(f.repo, "server", "agent-reference"), { recursive: true });
    writeFileSync(join(f.repo, REF_PAGE), refPage(SHARE_BYTES + 300));
    git(f.repo, "add", ".");
    git(f.repo, "commit", "-qm", "page");
    git(f.repo, "checkout", "-qb", "lane");
    writeFileSync(join(f.repo, "f.txt"), "lane\n");
    git(f.repo, "commit", "-qam", "lane change");
    const head = git(f.repo, "rev-parse", "HEAD");
    git(f.repo, "checkout", "-q", "main");
    writeFileSync(join(f.repo, REF_PAGE), refPage(2_000));
    git(f.repo, "commit", "-qam", "cut the page on main");
    git(f.repo, "checkout", "-q", "lane");
    const r = f.run(["--gate"], { target: TARGET, merge: true });
    expectFrame(r, head, 0);
    expect(pageLines(r.out), r.out).toEqual([]);
  });

  // A check that cannot run must not turn into a gate that checks less. An
  // exit other than 0 (pass) or 1 (a page failed) is a broken check.
  it("refuses, sending nothing, when the headroom check exits with another code", () => {
    const f = local(0);
    pageLane(f, SHARE_BYTES + 100, SHARE_BYTES + 101);
    writeFileSync(
      join(f.repo, "scripts", "reference-headroom.ts"),
      'console.log("headroom-broke");\nprocess.exit(7);\n',
    );
    git(f.repo, "commit", "-qam", "break the check");
    const head = git(f.repo, "rev-parse", "HEAD");
    const r = f.run(["--gate"], { target: TARGET, merge: true });
    expectFrame(r, head, 2);
    expect(r.out).toContain("headroom-broke");
    expect(f.sshCalls()).toEqual([]);
  });

  // bun exits 1 on an uncaught throw, the same code as a failed page: the
  // gate cannot tell them apart, but it must fail, and show the error.
  it("fails, and shows the error, when the headroom check throws", () => {
    const f = local(0);
    pageLane(f, SHARE_BYTES + 100, SHARE_BYTES + 101);
    writeFileSync(
      join(f.repo, "scripts", "reference-headroom.ts"),
      'throw new Error("headroom-threw");\n',
    );
    git(f.repo, "commit", "-qam", "break the check");
    const head = git(f.repo, "rev-parse", "HEAD");
    const r = f.run(["--gate"], { target: TARGET, merge: true });
    const lines = r.out.trimEnd().split("\n");
    expect(lines[0], r.out).toBe(head);
    expect(["exit=1", "exit=2"], r.out).toContain(lines.at(-1)!);
    expect(r.out).toContain("headroom-threw");
  });

  it("refuses, sending nothing, when the headroom check is missing", () => {
    const f = local(0);
    pageLane(f, SHARE_BYTES + 100, SHARE_BYTES + 101);
    git(f.repo, "rm", "-q", "scripts/reference-headroom.ts");
    git(f.repo, "commit", "-qm", "drop the check");
    const head = git(f.repo, "rev-parse", "HEAD");
    const r = f.run(["--gate"], { target: TARGET, merge: true });
    expectFrame(r, head, 2);
    expect(f.sshCalls()).toEqual([]);
  });
});

// --- gate mode: the system prompt headroom check ----------------------------

// The gate fails the diff that makes a rendered system prompt grow while it is
// over 90% of its cap (scripts/prompt-headroom.ts, task 3886eae4), next to the
// reference page check and with the same verdict rules. The fixture's size
// module is a stub that reads its sizes from a file in the commit.
const PROMPT_SIZE_STUB = `import { readFileSync } from "node:fs";
export function largestSystemPromptSizes() {
  return JSON.parse(readFileSync(new URL("./prompt-sizes.json", import.meta.url), "utf8"));
}
`;
/** The largest Claude prompt that is not over the share. */
const CLAUDE_SHARE = Math.floor(
  SYSTEM_PROMPT_CAPS.claude * SYSTEM_PROMPT_WARN_AT,
);
const promptSizes = (claude: number) =>
  JSON.stringify({ claude, codex: 1_000, opencode: 1_000, privileged: 100 });

/** The Claude prompt at `before` bytes on main, at `after` on the lane. */
function promptLane(
  f: Local,
  before: number,
  after: number,
): { base: string; head: string } {
  gateCommit(f);
  writeFileSync(
    join(f.repo, "server", "system-prompt-size.ts"),
    PROMPT_SIZE_STUB,
  );
  writeFileSync(
    join(f.repo, "server", "prompt-sizes.json"),
    promptSizes(before),
  );
  git(f.repo, "add", ".");
  git(f.repo, "commit", "-qm", "prompt sizes");
  const base = git(f.repo, "rev-parse", "HEAD");
  git(f.repo, "checkout", "-qb", "lane");
  writeFileSync(
    join(f.repo, "server", "prompt-sizes.json"),
    promptSizes(after),
  );
  git(f.repo, "commit", "-qam", "grow the prompt");
  return { base, head: git(f.repo, "rev-parse", "HEAD") };
}

/**
 * The ✗ lines that name a prompt size of the lane. The size is a word of its
 * own: a ✗ line can also name a log, and its path can hold the same digits.
 */
const promptLines = (out: string, ...sizes: number[]) =>
  out.split("\n").filter((l) => {
    const words = l.split(/\s+/);
    return l.includes("✗") && sizes.some((n) => words.includes(String(n)));
  });

describe("ci-remote --gate, the system prompt headroom", () => {
  // How a red check and the remote's code combine is the page rows'.
  it("fails a prompt that grew over the share, still runs the remote, and names it last", () => {
    const f = local(0, 0);
    const { head } = promptLane(f, CLAUDE_SHARE - 50, CLAUDE_SHARE + 40);
    const r = f.run(["--gate"], { target: TARGET, merge: true });
    expectFrame(r, head, 1);
    expect(f.remoteRuns(), r.out).toHaveLength(1);
    const flagged = promptLines(r.out, CLAUDE_SHARE + 40);
    expect(flagged, r.out).toHaveLength(1);
    expect(flagged[0]).toContain(String(CLAUDE_SHARE - 50));
    // The red check is named again after the remote's output (task f0a2e8c3).
    const tail = afterRemote(r.out);
    expect(tail, r.out).toHaveLength(1);
    expect(tail[0]).toStartWith("✗");
  });

  it("keeps the remote's code, and adds no last line, when the prompt over the share shrank", () => {
    const f = local(0, 0);
    const { head } = promptLane(f, CLAUDE_SHARE + 40, CLAUDE_SHARE + 10);
    const r = f.run(["--gate"], { target: TARGET, merge: true });
    expectFrame(r, head, 0);
    expect(promptLines(r.out, CLAUDE_SHARE + 10), r.out).toEqual([]);
    expect(afterRemote(r.out), r.out).toEqual([]);
  });

  // One failed check does not hide the other: the worker sees every cut to
  // make in one run.
  it("runs both checks when both fail, and shows both", () => {
    const f = local(0, 0);
    const { head } = promptLane(f, CLAUDE_SHARE - 50, CLAUDE_SHARE + 40);
    mkdirSync(join(f.repo, "server", "agent-reference"), { recursive: true });
    writeFileSync(join(f.repo, REF_PAGE), refPage(SHARE_BYTES + 100));
    git(f.repo, "add", ".");
    git(f.repo, "commit", "-qm", "and a new page over the share");
    const r = f.run(["--gate"], { target: TARGET, merge: true });
    expectFrame(r, git(f.repo, "rev-parse", "HEAD"), 1);
    expect(head).not.toBe(git(f.repo, "rev-parse", "HEAD"));
    expect(pageLines(r.out), r.out).toHaveLength(1);
    expect(promptLines(r.out, CLAUDE_SHARE + 40), r.out).toHaveLength(1);
  });
});

// --- the headroom checks in a CI run (task f0a2e8c3) ------------------------

// The gate's headroom checks also run in every CI run (ci:remote <rev>, the
// pre-push hook), here and before the remote, so a merge holds them whatever
// its worker ran. The base is the merge base with main, or with origin/main
// for a commit already on main.

/** The lines between the last line the remote half printed and exit=<n>. */
function afterRemote(out: string): string[] {
  const lines = out.trimEnd().split("\n");
  const last = lines.findLastIndex((l) => l.startsWith("remote output"));
  expect(last, out).toBeGreaterThan(-1);
  return lines.slice(last + 1, -1);
}

/** The size module stub and the Claude size, committed on the branch checked out. */
function commitPrompt(f: Local, claude: number): string {
  writeFileSync(
    join(f.repo, "server", "system-prompt-size.ts"),
    PROMPT_SIZE_STUB,
  );
  writeFileSync(
    join(f.repo, "server", "prompt-sizes.json"),
    promptSizes(claude),
  );
  git(f.repo, "add", ".");
  git(f.repo, "commit", "-qm", `prompt at ${claude}`);
  return git(f.repo, "rev-parse", "HEAD");
}

describe("ci-remote, the headroom checks before the remote", () => {
  it("fails a lane whose prompt grew over the share, sending nothing and keeping the log", () => {
    const f = local(0, 0);
    const { base, head } = promptLane(f, CLAUDE_SHARE - 50, CLAUDE_SHARE + 40);
    // The commit under test is not HEAD: ci:remote <rev> tests the commit.
    git(f.repo, "checkout", "-q", "main");
    const r = f.run([head], { target: TARGET, merge: true });
    expect(r.status, r.out).toBe(1);
    expect(f.sshCalls(), r.out).toEqual([]);
    expect(f.bunCalls(), r.out).toEqual([]);
    const flagged = promptLines(r.out, CLAUDE_SHARE + 40);
    expect(flagged, r.out).toHaveLength(1);
    expect(flagged[0]).toContain(String(CLAUDE_SHARE - 50));
    // One line names what was compared: the merge base and the commit.
    expect(
      r.out
        .split("\n")
        .filter(
          (l) => l.includes(base.slice(0, 8)) && l.includes(head.slice(0, 8)),
        ),
      r.out,
    ).toHaveLength(1);
    const log = keptLog(f, r.out, "isomux-ci");
    expect(promptLines(read(log), CLAUDE_SHARE + 40)).toHaveLength(1);
  });

  // A remote red is relayed as "with a target" shows; that both checks run
  // is the gate's "runs both checks when both fail" (one headroom_checks).
  it("runs the remote when the prompt over the share shrank", () => {
    const f = local(0, 0);
    const { head } = promptLane(f, CLAUDE_SHARE + 40, CLAUDE_SHARE + 10);
    const r = f.run([head], { target: TARGET, merge: true });
    expect(r.status, r.out).toBe(0);
    expect(f.remoteRuns(), r.out).toHaveLength(1);
    expect(f.remoteRuns()[0]).toContain(head);
    expect(promptLines(r.out, CLAUDE_SHARE + 10), r.out).toEqual([]);
  });

  // main cut the prompt after the lane left it, and the lane did not touch
  // it: from main's tip the lane grew it, from the merge base it did not.
  it("measures from the merge base with main, not main's tip", () => {
    const f = local(0, 0);
    gateCommit(f);
    commitPrompt(f, CLAUDE_SHARE + 40);
    git(f.repo, "checkout", "-qb", "lane");
    writeFileSync(join(f.repo, "f.txt"), "lane\n");
    git(f.repo, "commit", "-qam", "lane change");
    const head = git(f.repo, "rev-parse", "HEAD");
    git(f.repo, "checkout", "-q", "main");
    commitPrompt(f, CLAUDE_SHARE - 500);
    git(f.repo, "checkout", "-q", "lane");
    const r = f.run([head], { target: TARGET, merge: true });
    expect(r.status, r.out).toBe(0);
    expect(f.remoteRuns(), r.out).toHaveLength(1);
    expect(promptLines(r.out, CLAUDE_SHARE + 40), r.out).toEqual([]);
  });

  // A push from main: the commit is on main, so the base is what origin has.
  // The growth is in an earlier commit of the push, not in the pushed tip.
  it("fails a push from main whose commits grew the prompt since origin/main", () => {
    const f = local(0, 0);
    gateCommit(f);
    const pushed = commitPrompt(f, CLAUDE_SHARE - 50);
    git(f.repo, "update-ref", "refs/remotes/origin/main", pushed);
    commitPrompt(f, CLAUDE_SHARE + 40);
    writeFileSync(join(f.repo, "f.txt"), "after the growth\n");
    git(f.repo, "commit", "-qam", "unrelated");
    const tip = git(f.repo, "rev-parse", "HEAD");
    const r = f.run([], {
      entry: HOOK,
      target: TARGET,
      merge: true,
      stdin: `refs/heads/main ${tip} refs/heads/main ${pushed}\n`,
    });
    expect(r.status, r.out).toBe(1);
    expect(f.sshCalls(), r.out).toEqual([]);
    const flagged = promptLines(r.out, CLAUDE_SHARE + 40);
    expect(flagged, r.out).toHaveLength(1);
    expect(flagged[0]).toContain(String(CLAUDE_SHARE - 50));
  });

  // No base to compare with: the run goes on to the remote. The commit grew
  // the prompt over the share since its parent, which no rule names a base.
  it("goes on to the remote when the commit is on main and there is no origin/main", () => {
    const f = local(0, 0);
    gateCommit(f);
    commitPrompt(f, CLAUDE_SHARE - 50);
    const tip = commitPrompt(f, CLAUDE_SHARE + 40);
    const r = f.run([tip], { target: TARGET, merge: true });
    expect(r.status, r.out).toBe(0);
    expect(f.remoteRuns(), r.out).toHaveLength(1);
    expect(promptLines(r.out, CLAUDE_SHARE + 40), r.out).toEqual([]);
  });

  // A check that cannot run is red, not a pass: no CI run skips the headroom.
  it("fails, sending nothing, when a check exits with another code", () => {
    const f = local(0);
    const { head } = promptLane(f, CLAUDE_SHARE - 50, CLAUDE_SHARE - 40);
    writeFileSync(
      join(f.repo, "scripts", "prompt-headroom.ts"),
      'console.log("prompt-headroom-broke");\nprocess.exit(7);\n',
    );
    const r = f.run([head], { target: TARGET, merge: true });
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain("prompt-headroom-broke");
    expect(f.sshCalls(), r.out).toEqual([]);
  });

  it("fails, sending nothing, when a check is missing", () => {
    const f = local(0);
    const { head } = promptLane(f, CLAUDE_SHARE - 50, CLAUDE_SHARE - 40);
    rmSync(join(f.repo, "scripts", "reference-headroom.ts"));
    const r = f.run([head], { target: TARGET, merge: true });
    expect(r.status, r.out).toBe(1);
    expect(f.sshCalls(), r.out).toEqual([]);
  });
});

// --- the file size check, in the gate and in a CI run (task 7c822650) -------

// The third headroom check warns about a code file the diff makes grow to
// FILE_SIZE_WARN_AT of ESLint's max-lines limit or more. It only warns: the
// verdict stays the remote's, and the ⚠ line is in the output, where the
// worker reads the gate log and Isomux Main the CI log.
const BAND_LINES = MAX_FILE_LINES * FILE_SIZE_WARN_AT;
const BIG_FILE = "lib/big-probe.ts";
const codeLines = (n: number) => "x;\n".repeat(n);

/** The big file at `before` lines on main, at `after` lines on the lane. */
function bigFileLane(
  f: Local,
  before: number,
  after: number,
): { base: string; head: string } {
  gateCommit(f);
  mkdirSync(join(f.repo, "lib"), { recursive: true });
  writeFileSync(join(f.repo, BIG_FILE), codeLines(before));
  git(f.repo, "add", ".");
  git(f.repo, "commit", "-qm", "big file");
  const base = git(f.repo, "rev-parse", "HEAD");
  git(f.repo, "checkout", "-qb", "lane");
  writeFileSync(join(f.repo, BIG_FILE), codeLines(after));
  git(f.repo, "commit", "-qam", "grow the big file");
  return { base, head: git(f.repo, "rev-parse", "HEAD") };
}

/** The ⚠ lines that name the big file. */
const bigFileWarnings = (out: string) =>
  out.split("\n").filter((l) => l.startsWith("⚠") && l.includes("big-probe"));

describe("ci-remote, the file size check", () => {
  // A remote red stays red with or without the check; 0 and 3 show the
  // warning changes neither.
  it.each([0, 3])(
    "prints the ⚠ line in the gate and keeps the remote's code %i",
    (remoteCode) => {
      const f = local(remoteCode, 0);
      const { head } = bigFileLane(f, 100, BAND_LINES + 20);
      const r = f.run(["--gate"], { target: TARGET, merge: true });
      expectFrame(r, head, remoteCode);
      expect(f.remoteRuns(), r.out).toHaveLength(1);
      const w = bigFileWarnings(r.out);
      expect(w, r.out).toHaveLength(1);
      expect(w[0]).toContain(String(BAND_LINES + 20));
    },
  );

  it("prints the ⚠ line in a CI run, before the remote, and runs the remote", () => {
    const f = local(0, 0);
    const { head } = bigFileLane(f, 100, BAND_LINES + 20);
    // The commit under test is not HEAD: ci:remote <rev> tests the commit.
    git(f.repo, "checkout", "-q", "main");
    const r = f.run([head], { target: TARGET, merge: true });
    expect(r.status, r.out).toBe(0);
    expect(f.remoteRuns(), r.out).toHaveLength(1);
    expect(f.remoteRuns()[0]).toContain(head);
    expect(bigFileWarnings(r.out), r.out).toHaveLength(1);
  });
});

// The gate's local verdicts are repeated after the remote's output, next to
// exit=<n>, where a reader of the log looks (task f0a2e8c3). One red check,
// and none, are "the system prompt headroom" cases.
describe("ci-remote --gate, the last lines", () => {
  // The fixture's bun stub exits 1 for the private-names check, a hit.
  it("names each red local check, headroom and private names", () => {
    const f = local(0, 1);
    promptLane(f, CLAUDE_SHARE - 50, CLAUDE_SHARE + 40);
    writeFileSync(join(f.repo, "scripts", "private-names.ts"), "// stub\n");
    git(f.repo, "add", ".");
    git(f.repo, "commit", "-qm", "a private-names check");
    const r = f.run(["--gate"], { target: TARGET, merge: true });
    expectFrame(r, git(f.repo, "rev-parse", "HEAD"), 1);
    expect(
      f.bunCalls().filter((l) => l.includes("private-names")),
    ).toHaveLength(1);
    const tail = afterRemote(r.out);
    expect(tail, r.out).toHaveLength(2);
    for (const line of tail) expect(line).toStartWith("✗");
    expect(tail[0]).not.toBe(tail[1]!);
  });
});
