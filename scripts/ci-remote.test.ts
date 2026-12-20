// scripts/ci-remote.sh: which machine runs CI for a commit, and which exit
// code becomes the verdict. ssh, bun and the remote's system tools are stubs;
// git, flock and jq are real. Zero LLM, no network.

import { afterEach, describe, expect, it } from "bun:test";
import { spawn, spawnSync } from "child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "fs";
import { connect } from "net";
import { tmpdir } from "os";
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

const SCRIPT = join(import.meta.dir, "ci-remote.sh");
const HOOK = join(import.meta.dir, "..", ".githooks", "pre-push");
const REMOTE_ROOT = ".cache/isomux-ci-remote";
const TARGET = "ci@ci-box";
/** The test selector and the files it imports, copied into each fixture. */
const SELECTOR = ["gate-tests.ts", "test-shards.ts"];
/**
 * The agent reference headroom check and the one module it imports, copied
 * into each fixture at the same paths (task f3858003).
 */
const HEADROOM = [
  "scripts/reference-headroom.ts",
  "server/agent-reference-size.ts",
  // The system prompt headroom check and its caps (task 3886eae4). The size
  // module it runs is not copied: it loads the whole server. A fixture
  // without one is not measured at its base; promptLane commits a stub.
  "scripts/prompt-headroom.ts",
  "server/system-prompt-caps.ts",
  // The file size check (task 7c822650). It warns and never fails.
  "scripts/file-size-headroom.ts",
];
/**
 * The CI run history writer and what it imports, copied beside a patched
 * copy of the script: the local half runs the one next to itself.
 */
const HISTORY = ["ci-history.ts", "ci.ts", "heap-report.ts", "test-shards.ts"];
/** What the stub ssh prints when it cannot connect. */
const SSH_DOWN = "ssh: connect to host ci-box port 22: Connection timed out";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function stub(path: string, body: string): void {
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(path, 0o755);
}

function read(path: string): string {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

// --- local half ---------------------------------------------------------

type Local = {
  dir: string;
  repo: string;
  /** The remote's home directory; the stub ssh runs commands in it. */
  home: string;
  shas: [string, string];
  /** With merge, stderr goes into stdout as in a caller's `> log 2>&1`. */
  run(
    args: string[],
    opts?: {
      target?: string;
      stdin?: string;
      entry?: string;
      merge?: boolean;
      /** What `uname` answers; unset, the host's own uname runs. */
      os?: string;
    },
  ): { status: number | null; out: string; stdout: string; stderr: string };
  /** As run, with a target and merge, but does not wait for the exit. */
  start(args: string[]): Promise<{ status: number | null; out: string }>;
  /** One line per `bun` call: its arguments and the commit checked out. */
  bunCalls(): string[];
  /** One line per remote half started: its arguments. */
  remoteRuns(): string[];
  sshCalls(): string[];
  /** One line per call of the stub `uname`: its arguments. */
  unameCalls(): string[];
  /** The files the script left in its TMPDIR. */
  logs(): string[];
};

/**
 * Replaces the script's CI_RETRY_FOR and CI_RETRY_EVERY (seconds): the run
 * uses a patched copy, so a no-verdict does not wait 6 minutes.
 */
type Retry = { for: number; every: number };
/** Never retries: no attempt can start before the window ends. */
const NO_RETRY: Retry = { for: 0, every: 1 };
/** Retries at once, for longer than any test runs. */
const RETRY_NOW: Retry = { for: 600, every: 0 };

function patchRetry(dir: string, retry: Retry): string {
  let text = readFileSync(SCRIPT, "utf8");
  for (const [name, value] of [
    ["CI_RETRY_FOR", retry.for],
    ["CI_RETRY_EVERY", retry.every],
  ] as const) {
    const before = text;
    text = text.replace(new RegExp(`^${name}=\\d+$`, "m"), `${name}=${value}`);
    if (text === before)
      throw new Error(`ci-remote.sh has no ${name}=<seconds>`);
  }
  const script = join(dir, "ci-remote.sh");
  writeFileSync(script, text);
  for (const file of HISTORY)
    copyFileSync(join(import.meta.dir, file), join(dir, file));
  return script;
}

/**
 * Empties the selector copy's whole-tree table: its keys are this repo's
 * tests, which the fixture repo does not hold, and a key that is not tracked
 * fails the selector.
 */
function emptyWholeTreeTable(path: string): void {
  const text = readFileSync(path, "utf8");
  const table =
    /^(export const WHOLE_TREE_TESTS: Record<string, string\[\]> = )\{\n[\s\S]*?\n\};$/m;
  if (!table.test(text))
    throw new Error("gate-tests.ts has no WHOLE_TREE_TESTS table");
  writeFileSync(path, text.replace(table, "$1{};"));
}

function local(remoteCode: number, localCode = 0, retry?: Retry): Local {
  const dir = mkdtempSync(join(tmpdir(), "isomux-ci-remote-"));
  dirs.push(dir);
  const repo = join(dir, "repo");
  const home = join(dir, "home");
  const bin = join(dir, "bin");
  mkdirSync(home);
  mkdirSync(bin);
  mkdirSync(join(dir, "tmp"));
  git(dir, "init", "-q", "-b", "main", repo);
  git(repo, "config", "user.email", "probe@probe");
  git(repo, "config", "user.name", "Probe");
  writeFileSync(join(repo, "f.txt"), "one\n");
  // The gate's local half runs the checkout's own test selector.
  mkdirSync(join(repo, "scripts"));
  for (const file of SELECTOR)
    copyFileSync(join(import.meta.dir, file), join(repo, "scripts", file));
  mkdirSync(join(repo, "server"));
  for (const file of HEADROOM)
    copyFileSync(join(import.meta.dir, "..", file), join(repo, file));
  emptyWholeTreeTable(join(repo, "scripts", "gate-tests.ts"));
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "one");
  const first = git(repo, "rev-parse", "HEAD");
  writeFileSync(join(repo, "f.txt"), "two\n");
  git(repo, "commit", "-qam", "two");
  const second = git(repo, "rev-parse", "HEAD");

  // ssh: drops options, then runs the command in the remote's home. The
  // remote half itself (CI or gate) is not run; it answers with remoteCode,
  // or with the next "<code>|<seconds>|<last line>[|<down>]" of
  // remote-queue. Any other piped script runs for real. With push-fails,
  // every push fails. unreachable fails every ssh call, or as many as the
  // number it holds; a queue line's <down> writes it as the remote half ends
  // (a number, or - for every later call), as a crash of the box does.
  stub(
    join(bin, "ssh"),
    `printf '%s\\n' "$*" >> "$FIX/ssh.log"
while [[ $1 == -o ]]; do shift 2; done
if [[ -e $FIX/unreachable ]]; then
  left=$(cat "$FIX/unreachable")
  if [[ -z $left ]] || ((left > 0)); then
    [[ -z $left ]] || echo $((left - 1)) > "$FIX/unreachable"
    echo "${SSH_DOWN}" >&2
    exit 255
  fi
fi
# With init-barrier (a count), each call that creates the bare repo waits
# until that many have arrived, so they start together.
if [[ -e $FIX/init-barrier && $* == *"git init -q --bare"* ]]; then
  flock "$FIX/init-barrier.lock" bash -c 'echo x >> "$FIX/init-arrived"'
  for _ in $(seq 500); do
    (($(wc -l < "$FIX/init-arrived") >= $(cat "$FIX/init-barrier"))) && break
    sleep 0.02
  done
  (($(wc -l < "$FIX/init-arrived") >= $(cat "$FIX/init-barrier"))) || touch "$FIX/init-barrier-timeout"
fi
shift
cd "$FIX/home" || exit 1
# The remote's own tools, when a test gives it some.
[[ -d $FIX/remote-bin ]] && PATH=$FIX/remote-bin:$PATH
if [[ -e $FIX/push-fails && $* == *receive-pack* ]]; then
  n=$(($(cat "$FIX/push-count" 2>/dev/null || echo 0) + 1))
  echo "$n" > "$FIX/push-count"
  echo "fatal: bad object refs/ci-base (push $n)" >&2
  exit 1
fi
if [[ $1 == bash && $2 == -s && ( $4 == --remote || $4 == --remote-gate ) ]]; then
  cat > "$FIX/remote-script"
  printf '%s\\n' "$*" >> "$FIX/remote.log"
  echo "remote output for $5"
  if [[ -s $FIX/remote-queue ]]; then
    IFS='|' read -r code pause line down < "$FIX/remote-queue"
    sed -i 1d "$FIX/remote-queue"
    sleep "$pause"
    # ssh prints its own error on stderr; the remote half prints on stdout.
    if ((code == 255)); then echo "$line" >&2; else echo "$line"; fi
    if [[ $down == - ]]; then : > "$FIX/unreachable"
    elif [[ -n $down ]]; then echo "$down" > "$FIX/unreachable"; fi
    exit "$code"
  fi
  [[ -e $FIX/red-$5 ]] && exit 1
  exit ${remoteCode}
fi
exec bash -c "$*"`,
  );
  // The test selector, the headroom check and the run history writer run on
  // the real bun and are not logged calls.
  stub(
    join(bin, "bun"),
    `if [[ $1 == */scripts/gate-tests.ts || $1 == *scripts/reference-headroom.ts || $1 == *scripts/prompt-headroom.ts || $1 == *scripts/file-size-headroom.ts ]]; then exec "$REAL_BUN" "$@"; fi
for a in "$@"; do [[ $a == */ci-history.ts ]] && exec "$REAL_BUN" "$@"; done
echo "$* $(git rev-parse HEAD)" >> "$FIX/bun.log"
exit ${localCode}`,
  );

  const script = retry ? patchRetry(dir, retry) : SCRIPT;
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith("GIT_")) env[k] = v;
  }
  Object.assign(env, {
    PATH: `${bin}:${process.env.PATH}`,
    TMPDIR: join(dir, "tmp"),
    FIX: dir,
    REAL_BUN: process.execPath,
    // Only the fixture repo's own config names a target.
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  });

  return {
    dir,
    repo,
    home,
    shas: [first, second],
    run(args, opts = {}) {
      if (opts.target) git(repo, "config", "isomux.ciRemote", opts.target);
      if (opts.os)
        stub(
          join(bin, "uname"),
          `printf '%s\\n' "$*" >> "$FIX/uname.log"\necho ${opts.os}`,
        );
      const entry = [opts.entry ?? script, ...args];
      const argv = opts.merge
        ? ["-c", 'exec bash "$@" 2>&1', "_", ...entry]
        : entry;
      const r = spawnSync("bash", argv, {
        cwd: repo,
        env,
        input: opts.stdin ?? "",
        encoding: "utf8",
        timeout: 30_000,
      });
      return {
        status: r.status,
        out: `${r.stdout}\n${r.stderr}`,
        stdout: r.stdout,
        stderr: r.stderr,
      };
    },
    start(args) {
      git(repo, "config", "isomux.ciRemote", TARGET);
      const argv = ["-c", 'exec bash "$@" 2>&1', "_", script, ...args];
      const child = spawn("bash", argv, {
        cwd: repo,
        env,
        stdio: ["ignore", "pipe", "inherit"],
        timeout: 30_000,
      });
      let out = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => (out += chunk));
      return new Promise((resolve) =>
        child.on("close", (status) => resolve({ status, out })),
      );
    },
    bunCalls: () => read(join(dir, "bun.log")).split("\n").filter(Boolean),
    remoteRuns: () => read(join(dir, "remote.log")).split("\n").filter(Boolean),
    sshCalls: () => read(join(dir, "ssh.log")).split("\n").filter(Boolean),
    unameCalls: () => read(join(dir, "uname.log")).split("\n").filter(Boolean),
    logs: () => readdirSync(join(dir, "tmp")).sort(),
  };
}

/**
 * The lines in which the local half names the target and why its attempt
 * gave no verdict: one per failed attempt, whether it retries or runs here.
 */
const causeLines = (out: string, cause: string) =>
  out.split("\n").filter((l) => l.includes(TARGET) && l.includes(cause));

/** One per attempt: each one starts by creating the remote's bare repo. */
const attempts = (f: Local) =>
  f.sshCalls().filter((l) => l.includes("git init -q --bare")).length;

// A red run keeps its log, and the verdict (the last line) names it.
function keptLog(f: Local, out: string, prefix: string): string {
  const logs = f.logs();
  expect(logs, out).toHaveLength(1);
  expect(logs[0]).toMatch(new RegExp(`^${prefix}-.+\\.log$`));
  const path = join(f.dir, "tmp", logs[0]!);
  expect(out.trim().split("\n").at(-1)).toContain(path);
  return path;
}

describe("ci-remote, with no target", () => {
  it("runs bun run ci here, once, and never calls ssh", () => {
    const f = local(0, 1);
    const [first, second] = f.shas;
    const r = f.run(["--pre-push"], {
      entry: HOOK,
      os: "Linux",
      stdin: `refs/heads/main ${second} refs/heads/main ${first}\nrefs/heads/x ${first} refs/heads/x ${first}\n`,
    });
    expect(r.status, r.out).toBe(1);
    expect(f.bunCalls()).toEqual([`run ci ${second}`]);
    expect(f.sshCalls()).toEqual([]);
    keptLog(f, r.out, "isomux-pre-push");
  });

  it("deletes its log after a green run", () => {
    const f = local(0, 0);
    const r = f.run(["--pre-push"], {
      entry: HOOK,
      os: "Linux",
      stdin: `refs/heads/main ${f.shas[1]} refs/heads/main ${f.shas[0]}\n`,
    });
    expect(r.status, r.out).toBe(0);
    expect(f.bunCalls()).toEqual([`run ci ${f.shas[1]}`]);
    expect(f.logs()).toEqual([]);
  });

  // The full suite is Linux-only; off Linux the pull request's checks run it.
  it("skips the hook's gate off Linux, and says so in one line", () => {
    for (const os of ["Darwin", "FreeBSD"]) {
      const f = local(1, 1);
      const r = f.run(["--pre-push"], {
        entry: HOOK,
        os,
        stdin: `refs/heads/main ${f.shas[1]} refs/heads/main ${f.shas[0]}\n`,
      });
      expect(r.status, `${os}: ${r.out}`).toBe(0);
      expect(f.bunCalls(), os).toEqual([]);
      expect(f.sshCalls(), os).toEqual([]);
      expect(f.logs(), os).toEqual([]);
      const lines = r.out.split("\n").filter((l) => l.trim());
      expect(lines, os).toHaveLength(1);
      // The verdict came from the stub's answer, not the host's.
      expect(f.unameCalls(), os).not.toEqual([]);
    }
  });

  it("runs bun run ci off Linux when asked directly, not from the hook", () => {
    const f = local(0, 0);
    const r = f.run([], { os: "Darwin" });
    expect(r.status, r.out).toBe(0);
    expect(f.bunCalls()).toEqual([`run ci ${f.shas[1]}`]);
  });
});

describe("ci-remote, with a target", () => {
  it("takes the remote green as the verdict and runs nothing here", () => {
    const f = local(0);
    const head = f.shas[1];
    const r = f.run([], { target: TARGET });
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("remote output");
    expect(f.bunCalls()).toEqual([]);
    const [run] = f.remoteRuns();
    expect(run).toMatch(new RegExp(`^bash -s -- --remote ${head} \\S+$`));
    // The remote half is this script, and the commit is in the remote repo.
    expect(read(join(f.dir, "remote-script"))).toBe(
      readFileSync(SCRIPT, "utf8"),
    );
    const bare = join(f.home, REMOTE_ROOT, "repo.git");
    expect(git(bare, "cat-file", "-t", head)).toBe("commit");
    // The ref that carried it is gone once the run ends.
    expect(git(bare, "for-each-ref", "refs/ci/")).toBe("");
    // A green has nothing to keep: the caller has the output.
    expect(f.logs()).toEqual([]);
  });

  it("tests the commit it is given, not HEAD", () => {
    const f = local(0);
    const r = f.run(["HEAD~1"], { target: TARGET });
    expect(r.status, r.out).toBe(0);
    expect(f.remoteRuns()[0]).toContain(` ${f.shas[0]} `);
  });

  it("takes a remote red as the verdict and never retries or falls back", () => {
    const f = local(0, 0, RETRY_NOW);
    // A retry would get a green.
    writeFileSync(join(f.dir, "remote-queue"), "1|0|\n");
    const r = f.run([], { target: TARGET });
    expect(r.status, r.out).toBe(1);
    expect(f.remoteRuns()).toHaveLength(1);
    expect(f.bunCalls()).toEqual([]);
    expect(read(keptLog(f, r.out, "isomux-ci"))).toContain("remote output");
  });

  it.each([
    [0, 0],
    [1, 1],
  ])(
    "runs here when the remote cannot run the suite (local exit %d)",
    (localCode, expected) => {
      const f = local(3, localCode, NO_RETRY);
      const r = f.run([], { target: TARGET });
      expect(r.status, r.out).toBe(expected);
      expect(f.remoteRuns()).toHaveLength(1);
      expect(f.bunCalls()).toEqual([`run ci ${f.shas[1]}`]);
      if (expected === 0) expect(f.logs()).toEqual([]);
      else keptLog(f, r.out, "isomux-ci");
    },
  );

  it("retries an unreachable remote and takes its verdict when it comes back", () => {
    const f = local(0, 0, RETRY_NOW);
    writeFileSync(join(f.dir, "unreachable"), "2");
    const r = f.run([], { target: TARGET });
    expect(r.status, r.out).toBe(0);
    expect(attempts(f)).toBe(3);
    expect(f.remoteRuns()).toHaveLength(1);
    expect(f.bunCalls()).toEqual([]);
    // Each failed attempt says why, in ssh's own words.
    expect(causeLines(r.out, SSH_DOWN), r.out).toHaveLength(2);
  });

  // The window is real seconds, so the attempt count is a lower bound.
  it("runs here once the retry window passes, and names ssh's error", () => {
    const f = local(0, 1, { for: 1, every: 0 });
    writeFileSync(join(f.dir, "unreachable"), "");
    const r = f.run([], { target: TARGET });
    expect(r.status, r.out).toBe(1);
    expect(f.remoteRuns()).toEqual([]);
    expect(f.bunCalls()).toEqual([`run ci ${f.shas[1]}`]);
    const n = attempts(f);
    expect(n).toBeGreaterThanOrEqual(2);
    // The last of these lines is the one that falls back.
    expect(causeLines(r.out, SSH_DOWN), r.out).toHaveLength(n);
    const log = read(keptLog(f, r.out, "isomux-ci"));
    expect(causeLines(log, SSH_DOWN), log).toHaveLength(n);
  }, 10_000);

  it("counts the retry window from the failure, not from the start of the run", () => {
    const f = local(0, 0, { for: 1, every: 0 });
    // The connection drops 2 s into the run, past a window counted from
    // its start.
    const drop = "Timeout, server ci-box not responding.";
    writeFileSync(join(f.dir, "remote-queue"), `255|2|${drop}\n`);
    const r = f.run([], { target: TARGET });
    expect(r.status, r.out).toBe(0);
    expect(f.remoteRuns()).toHaveLength(2);
    expect(f.bunCalls()).toEqual([]);
    expect(causeLines(r.out, drop), r.out).toHaveLength(1);
  }, 10_000);

  it("names the remote's own reason for each attempt it could not run", () => {
    const f = local(0, 0, RETRY_NOW);
    // As the remote half's setup_failed prints them.
    const docker = "Docker is not running";
    const port = "port 5433 is in use";
    writeFileSync(
      join(f.dir, "remote-queue"),
      `3|0|✗ remote-host could not run CI: ${docker}\n3|0|✗ remote-host could not run CI: ${port}\n`,
    );
    const r = f.run([], { target: TARGET });
    expect(r.status, r.out).toBe(0);
    expect(f.remoteRuns()).toHaveLength(3);
    expect(f.bunCalls()).toEqual([]);
    const lines = [...causeLines(r.out, docker), ...causeLines(r.out, port)];
    expect(lines, r.out).toHaveLength(2);
    expect(lines[0]).not.toContain(port);
    expect(lines[1]).not.toContain(docker);
  });

  it("reads an attempt's reason from that attempt's output only", () => {
    const f = local(0, 0, RETRY_NOW);
    // The second attempt gives no reason; the first one's is still in the log.
    const docker = "Docker is not running";
    writeFileSync(
      join(f.dir, "remote-queue"),
      `3|0|✗ remote-host could not run CI: ${docker}\n3|0|\n`,
    );
    const r = f.run([], { target: TARGET });
    expect(r.status, r.out).toBe(0);
    expect(f.remoteRuns()).toHaveLength(3);
    expect(causeLines(r.out, docker), r.out).toHaveLength(1);
  });

  it("does not run the pre-push hook for its own push", () => {
    const f = local(0);
    const hooks = join(f.dir, "hooks");
    mkdirSync(hooks);
    stub(join(hooks, "pre-push"), 'touch "$FIX/hook-ran"; exit 1');
    git(f.repo, "config", "core.hooksPath", hooks);
    const r = f.run([], { target: TARGET });
    expect(r.status, r.out).toBe(0);
    expect(existsSync(join(f.dir, "hook-ran"))).toBe(false);
  });

  it("tests the pushed commit on the remote from the hook off Linux", () => {
    const f = local(0, 1);
    const [first, second] = f.shas;
    const r = f.run([], {
      entry: HOOK,
      target: TARGET,
      os: "Darwin",
      stdin: `refs/heads/main ${second} refs/heads/main ${first}\n`,
    });
    expect(r.status, r.out).toBe(0);
    expect(f.remoteRuns().map((line) => line.split(" ")[4])).toEqual([second]);
    expect(f.bunCalls()).toEqual([]);
  });

  it("tests each pushed commit once from the hook and skips deletions", () => {
    const f = local(0);
    const [first, second] = f.shas;
    const zero = "0".repeat(40);
    const r = f.run([], {
      entry: HOOK,
      target: TARGET,
      stdin: [
        `refs/heads/main ${second} refs/heads/main ${first}`,
        `refs/tags/v1 ${second} refs/tags/v1 ${zero}`,
        `(delete) ${zero} refs/heads/gone ${first}`,
        `refs/heads/old ${first} refs/heads/old ${zero}`,
      ].join("\n"),
    });
    expect(r.status, r.out).toBe(0);
    expect(f.remoteRuns().map((line) => line.split(" ")[4])).toEqual([
      second,
      first,
    ]);
  });

  it("stops the hook at the first red commit", () => {
    const f = local(1);
    const [first, second] = f.shas;
    const r = f.run([], {
      entry: HOOK,
      target: TARGET,
      stdin: `refs/heads/a ${second} refs/heads/a ${first}\nrefs/heads/b ${first} refs/heads/b ${first}\n`,
    });
    expect(r.status, r.out).toBe(1);
    expect(f.remoteRuns()).toHaveLength(1);
  });

  it("keeps only the log of the red commit when the hook tests several", () => {
    const f = local(0);
    const [first, second] = f.shas;
    // The hook tests second, then first; the second one tested is red.
    writeFileSync(join(f.dir, `red-${first}`), "");
    const r = f.run([], {
      entry: HOOK,
      target: TARGET,
      stdin: `refs/heads/a ${second} refs/heads/a ${first}\nrefs/heads/b ${first} refs/heads/b ${first}\n`,
    });
    expect(r.status, r.out).toBe(1);
    expect(f.remoteRuns().map((line) => line.split(" ")[4])).toEqual([
      second,
      first,
    ]);
    const log = read(keptLog(f, r.out, "isomux-ci"));
    expect(log).toContain(first);
    expect(log).not.toContain(second);
  });

  it("runs nothing for a push that only deletes", () => {
    const f = local(1, 1);
    const zero = "0".repeat(40);
    const r = f.run([], {
      entry: HOOK,
      target: TARGET,
      stdin: `(delete) ${zero} refs/heads/gone ${f.shas[0]}\n`,
    });
    expect(r.status, r.out).toBe(0);
    expect(f.sshCalls()).toEqual([]);
    expect(f.bunCalls()).toEqual([]);
  });
});

// --- gate mode, local half ---------------------------------------------------

/** Adds a test file and a control-plane test file, commits, returns HEAD. */
function gateCommit(f: Local): string {
  for (const d of ["server", "control-plane"])
    mkdirSync(join(f.repo, d), { recursive: true });
  writeFileSync(join(f.repo, "server", "a.test.ts"), "// a\n");
  writeFileSync(join(f.repo, "control-plane", "store.test.ts"), "// pg\n");
  git(f.repo, "add", ".");
  git(f.repo, "commit", "-qm", "tests");
  return git(f.repo, "rev-parse", "HEAD");
}

// Every gate log has one frame, whatever the outcome: the tested sha on the
// first line, the exit code on the last, so a log counts as gate evidence.
function expectFrame(
  r: { status: number | null; out: string },
  sha: string,
  code: number,
): void {
  const lines = r.out.trimEnd().split("\n");
  expect(lines[0], r.out).toBe(sha);
  expect(lines.at(-1), r.out).toBe(`exit=${code}`);
  expect(r.status, r.out).toBe(code);
}

// --- the CI run history (task bb1f152b) ----------------------------------

/** The run history lines of the fixture clone, parsed. */
function history(f: Local): Record<string, unknown>[] {
  return read(join(f.repo, ".git", "isomux-ci-history.jsonl"))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** A record line as ci.ts prints it, with the given total. */
const recordLine = (total: number) =>
  `ci record: ${JSON.stringify({ total, stages: [], failed: [], cases: [] })}`;

/**
 * Two fixtures differ in their run ids, commit shas and temp dirs: masked,
 * so two runs' output can be compared.
 */
const maskIds = (text: string) =>
  text
    .replace(/\d{8}T\d{6}Z-[0-9a-f]+/g, "<id>")
    .replace(/\b[0-9a-f]{40}\b/g, "<sha>")
    // The headroom line names commits by their first 8 hex digits.
    .replace(/\b[0-9a-f]{8}\b/g, "<sha8>")
    .replace(/isomux-ci-remote-[A-Za-z0-9]+/g, "<dir>");

describe("ci-remote, the run history", () => {
  it("writes one line for a remote green, with its record, and still deletes the log", () => {
    const f = local(0);
    writeFileSync(join(f.dir, "remote-queue"), `0|0|${recordLine(42)}\n`);
    const r = f.run([], { target: TARGET });
    expect(r.status, r.out).toBe(0);
    expect(f.logs()).toEqual([]);
    const lines = history(f);
    expect(lines, r.out).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      sha: f.shas[1],
      entry: "ci:remote",
      host: TARGET,
      exit: 0,
      verdict: "green",
      exact: true,
      retries: [],
      ci: { total: 42 },
    });
  });

  it("writes one line for a remote red and keeps the log", () => {
    const f = local(1);
    const r = f.run(["HEAD~1"], { target: TARGET });
    expect(r.status, r.out).toBe(1);
    keptLog(f, r.out, "isomux-ci");
    const lines = history(f);
    expect(lines, r.out).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      sha: f.shas[0],
      host: TARGET,
      exit: 1,
      verdict: "red",
      ci: null,
    });
    expect(lines[0]!.cause).not.toBe("");
  });

  it("records the causes of the tries before the last, and the last try's record only", () => {
    const f = local(0, 0, RETRY_NOW);
    // Try 1 prints a record, then its connection drops; try 2 is red with
    // no record.
    writeFileSync(
      join(f.dir, "remote-queue"),
      `255|0|${recordLine(1)}\n1|0|no summary here\n`,
    );
    const r = f.run([], { target: TARGET });
    expect(r.status, r.out).toBe(1);
    expect(f.remoteRuns()).toHaveLength(2);
    const lines = history(f);
    expect(lines, r.out).toHaveLength(1);
    expect(lines[0]).toMatchObject({ host: TARGET, verdict: "red", ci: null });
    expect(lines[0]!.retries).toHaveLength(1);
  });

  it("writes one line for the fallback run here, with the remote's cause", () => {
    const f = local(0, 0, NO_RETRY);
    writeFileSync(join(f.dir, "unreachable"), "");
    const r = f.run([], { target: TARGET });
    expect(r.status, r.out).toBe(0);
    expect(f.bunCalls()).toEqual([`run ci ${f.shas[1]}`]);
    expect(f.logs()).toEqual([]);
    const lines = history(f);
    expect(lines, r.out).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      sha: f.shas[1],
      host: "here",
      verdict: "green",
      exact: true,
    });
    const retries = lines[0]!.retries as string[];
    expect(retries).toHaveLength(1);
    expect(retries[0]).toContain(SSH_DOWN);
  });

  it("marks a fallback run for a pushed commit that is not HEAD as not exact", () => {
    const f = local(0, 1, NO_RETRY);
    writeFileSync(join(f.dir, "unreachable"), "");
    const [first] = f.shas;
    const r = f.run(["--pre-push"], {
      target: TARGET,
      stdin: `refs/heads/x ${first} refs/heads/x ${"0".repeat(40)}\n`,
    });
    expect(r.status, r.out).toBe(1);
    const lines = history(f);
    expect(lines, r.out).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      sha: first,
      entry: "pre-push",
      host: "here",
      verdict: "red",
      exact: false,
    });
  });

  it("writes one line per pushed commit from the hook", () => {
    const f = local(0);
    const [first, second] = f.shas;
    const r = f.run(["--pre-push"], {
      entry: HOOK,
      target: TARGET,
      stdin: `refs/heads/main ${second} refs/heads/main ${first}\nrefs/heads/x ${first} refs/heads/x ${first}\n`,
    });
    expect(r.status, r.out).toBe(0);
    const lines = history(f);
    expect(lines.map((l) => l.sha).sort()).toEqual([first, second].sort());
    for (const line of lines)
      expect(line).toMatchObject({ entry: "pre-push", verdict: "green" });
  });

  it("writes one line for a run here with no target, exact only for a clean tree", () => {
    const f = local(0, 1);
    const [first, second] = f.shas;
    const r = f.run(["--pre-push"], {
      entry: HOOK,
      os: "Linux",
      stdin: `refs/heads/main ${second} refs/heads/main ${first}\n`,
    });
    expect(r.status, r.out).toBe(1);
    expect(history(f)).toHaveLength(1);
    expect(history(f)[0]).toMatchObject({
      sha: second,
      entry: "pre-push",
      host: "here",
      verdict: "red",
      exact: true,
    });
    writeFileSync(join(f.repo, "f.txt"), "edited\n");
    const dirty = f.run([], {});
    expect(dirty.status, dirty.out).toBe(1);
    const lines = history(f);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatchObject({
      sha: second,
      entry: "ci:remote",
      host: "here",
      exact: false,
    });
  });

  it("writes no line for a gate run", () => {
    const f = local(0);
    gateCommit(f);
    const r = f.run(["--gate", "server/a.test.ts"], {
      target: TARGET,
      merge: true,
    });
    expect(r.status, r.out).toBe(0);
    expect(existsSync(join(f.repo, ".git", "isomux-ci-history.jsonl"))).toBe(
      false,
    );
  });

  it.each([
    ["missing", 0],
    ["missing", 1],
    ["broken", 0],
    ["broken", 1],
  ] as const)(
    "keeps the exit code and the output when the history writer is %s (remote exit %i)",
    (kind, remoteCode) => {
      // A patched copy runs the writer next to itself, so it can be broken.
      const control = local(remoteCode, 0, NO_RETRY);
      const ok = control.run([], { target: TARGET });
      expect(history(control), ok.out).toHaveLength(1);

      const f = local(remoteCode, 0, NO_RETRY);
      const writer = join(f.dir, "ci-history.ts");
      if (kind === "missing") rmSync(writer);
      else
        writeFileSync(
          writer,
          'console.log("writer output");\nconsole.error("writer error");\nthrow new Error("boom");\n',
        );
      const r = f.run([], { target: TARGET });
      expect(r.status, r.out).toBe(remoteCode);
      expect(maskIds(r.stdout)).toBe(maskIds(ok.stdout));
      // One line says the history was not written, and nothing else.
      const extra = (s: string) => s.split("\n").filter(Boolean).length;
      expect(extra(r.stderr) - extra(ok.stderr), r.stderr).toBe(1);
      expect(history(f)).toEqual([]);
    },
  );
});

describe("ci-remote --gate, the local half", () => {
  it("runs the gate for HEAD on the target and keeps no local file", () => {
    const f = local(0);
    const head = gateCommit(f);
    const r = f.run(["--gate", "server/a.test.ts"], {
      target: TARGET,
      merge: true,
    });
    expectFrame(r, head, 0);
    expect(r.out).toContain("remote output");
    const runs = f.remoteRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatch(
      new RegExp(
        `^bash -s -- --remote-gate ${head} \\S+ -- server/a\\.test\\.ts$`,
      ),
    );
    const bare = join(f.home, REMOTE_ROOT, "repo.git");
    expect(git(bare, "cat-file", "-t", head)).toBe("commit");
    expect(f.bunCalls()).toEqual([]);
    // The caller redirects the output; the script writes no log of its own.
    expect(f.logs()).toEqual([]);
  });

  it("sends no test arguments when it is given none", () => {
    const f = local(0);
    const head = gateCommit(f);
    const r = f.run(["--gate"], { target: TARGET, merge: true });
    expectFrame(r, head, 0);
    expect(f.remoteRuns()[0]).toMatch(
      new RegExp(`^bash -s -- --remote-gate ${head} \\S+( --)?$`),
    );
  });

  it.each([
    ["red", 1, 1],
    ["no verdict", 3, 3],
  ])(
    "relays a remote %s and never runs anything here",
    (_, remoteCode, expected) => {
      const f = local(remoteCode, 0);
      const head = gateCommit(f);
      const r = f.run(["--gate", "server/a.test.ts"], {
        target: TARGET,
        merge: true,
      });
      expectFrame(r, head, expected);
      expect(f.remoteRuns()).toHaveLength(1);
      expect(f.bunCalls()).toEqual([]);
      expect(f.logs()).toEqual([]);
    },
  );

  it("gives no verdict, and runs nothing here, when the remote is unreachable", () => {
    const f = local(0, 0);
    const head = gateCommit(f);
    writeFileSync(join(f.dir, "unreachable"), "");
    const r = f.run(["--gate", "server/a.test.ts"], {
      target: TARGET,
      merge: true,
    });
    expectFrame(r, head, 3);
    expect(f.remoteRuns()).toEqual([]);
    expect(f.bunCalls()).toEqual([]);
  });

  it("gives no verdict, and runs nothing here, with no target", () => {
    const f = local(0, 0);
    const head = gateCommit(f);
    const r = f.run(["--gate", "server/a.test.ts"], { merge: true });
    expectFrame(r, head, 3);
    expect(f.sshCalls()).toEqual([]);
    expect(f.bunCalls()).toEqual([]);
  });

  // Each case breaks one rule and names its offender. bun reads a bare
  // argument as a substring filter, so only a tracked path outside
  // control-plane/ keeps the run off the Postgres that CI holds there.
  const refusals: [string, string[], string, "" | "dirty" | "untracked"][] = [
    [
      "a tracked file differs from HEAD",
      ["server/a.test.ts"],
      "f.txt",
      "dirty",
    ],
    [
      "an argument is under control-plane/",
      ["control-plane/store.test.ts"],
      "control-plane/store.test.ts",
      "",
    ],
    ["an argument holds control-plane/", ["."], "control-plane/", ""],
    [
      "an argument is not a tracked path",
      ["store.test.ts"],
      "store.test.ts",
      "",
    ],
    [
      "an argument is untracked",
      ["server/new.test.ts"],
      "server/new.test.ts",
      "untracked",
    ],
    [
      "an argument is a flag",
      ["--timeout", "server/a.test.ts"],
      "--timeout",
      "",
    ],
  ];
  it.each(refusals)(
    "refuses, sending nothing, when %s",
    (_, args, offender, setup) => {
      const f = local(0, 0);
      const head = gateCommit(f);
      if (setup === "dirty") writeFileSync(join(f.repo, "f.txt"), "edited\n");
      if (setup === "untracked")
        writeFileSync(join(f.repo, "server", "new.test.ts"), "// new\n");
      const r = f.run(["--gate", ...args], { target: TARGET, merge: true });
      expectFrame(r, head, 2);
      expect(r.out).toContain(offender);
      expect(f.sshCalls()).toEqual([]);
      expect(f.bunCalls()).toEqual([]);
    },
  );

  it("accepts a tracked directory with no control-plane file in it", () => {
    const f = local(0);
    const head = gateCommit(f);
    const r = f.run(["--gate", "server"], { target: TARGET, merge: true });
    expectFrame(r, head, 0);
    expect(f.remoteRuns()).toHaveLength(1);
  });
});

// The paths a remote-gate run tests: what follows its last " -- ".
function sentPaths(run: string | undefined): string[] {
  const at = run?.lastIndexOf(" -- ") ?? -1;
  return at < 0
    ? []
    : run!
        .slice(at + 4)
        .split(" ")
        .sort();
}

/**
 * main holds a module, a test of it, and a control-plane test of it; the
 * branch "lane" changes the module. Returns main's sha and the lane's HEAD.
 */
function laneCommit(f: Local): { base: string; head: string } {
  gateCommit(f);
  writeFileSync(join(f.repo, "server", "mod.ts"), "export const mod = 1;\n");
  writeFileSync(
    join(f.repo, "server", "mod.test.ts"),
    'import { mod } from "./mod.ts";\n',
  );
  writeFileSync(
    join(f.repo, "control-plane", "mod.test.ts"),
    'import { mod } from "../server/mod.ts";\n',
  );
  git(f.repo, "add", ".");
  git(f.repo, "commit", "-qm", "module");
  const base = git(f.repo, "rev-parse", "HEAD");
  git(f.repo, "checkout", "-qb", "lane");
  writeFileSync(join(f.repo, "server", "mod.ts"), "export const mod = 2;\n");
  git(f.repo, "commit", "-qam", "change the module");
  return { base, head: git(f.repo, "rev-parse", "HEAD") };
}

describe("ci-remote --gate, the tests the diff selects", () => {
  it("sends the selected tests with the given paths, once each", () => {
    const f = local(0);
    const { base, head } = laneCommit(f);
    const r = f.run(["--gate", "server/a.test.ts", "server/mod.test.ts"], {
      target: TARGET,
      merge: true,
    });
    expectFrame(r, head, 0);
    const runs = f.remoteRuns();
    expect(runs).toHaveLength(1);
    expect(sentPaths(runs[0])).toEqual([
      "server/a.test.ts",
      "server/mod.test.ts",
    ]);
    expect(runs[0]).toMatch(new RegExp(`--remote-gate ${head} \\S+ -- `));
    // The log names the base it diffed against, and the control-plane test
    // it selected but did not send.
    expect(r.out).toContain(base);
    expect(r.out).toContain("control-plane/mod.test.ts");
  });

  it("sends the selected tests when it is given no paths", () => {
    const f = local(0);
    const { head } = laneCommit(f);
    const r = f.run(["--gate"], { target: TARGET, merge: true });
    expectFrame(r, head, 0);
    expect(sentPaths(f.remoteRuns()[0])).toEqual(["server/mod.test.ts"]);
  });

  it("asks the remote for ci:web when the diff changes control-plane/web", () => {
    const f = local(0);
    laneCommit(f);
    mkdirSync(join(f.repo, "control-plane", "web"));
    writeFileSync(
      join(f.repo, "control-plane", "web", "page.tsx"),
      "// page\n",
    );
    git(f.repo, "add", ".");
    git(f.repo, "commit", "-qm", "web page");
    const head = git(f.repo, "rev-parse", "HEAD");
    const r = f.run(["--gate"], { target: TARGET, merge: true });
    expectFrame(r, head, 0);
    expect(f.remoteRuns()[0]).toMatch(
      new RegExp(`--remote-gate ${head} \\S+ --web -- `),
    );
  });

  it("runs the given paths only when there is no main to diff against", () => {
    const f = local(0);
    const { head } = laneCommit(f);
    git(f.repo, "branch", "-m", "main", "trunk");
    const r = f.run(["--gate", "server/a.test.ts"], {
      target: TARGET,
      merge: true,
    });
    expectFrame(r, head, 0);
    expect(sentPaths(f.remoteRuns()[0])).toEqual(["server/a.test.ts"]);
  });

  // A selector that fails must not turn into a gate that tests less.
  it("refuses, sending nothing, when the selector fails", () => {
    const f = local(0);
    laneCommit(f);
    writeFileSync(
      join(f.repo, "scripts", "gate-tests.ts"),
      'throw new Error("selector-broke");\n',
    );
    git(f.repo, "commit", "-qam", "break the selector");
    const head = git(f.repo, "rev-parse", "HEAD");
    const r = f.run(["--gate", "server/a.test.ts"], {
      target: TARGET,
      merge: true,
    });
    expectFrame(r, head, 2);
    expect(r.out).toContain("selector-broke");
    expect(f.sshCalls()).toEqual([]);
  });
});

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
  it.each([
    ["passes", 0],
    ["fails", 1],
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

  it.each([
    ["passes", 0],
    ["fails", 1],
    ["gives no verdict", 3],
  ])(
    "keeps the remote's code when the remote %s and the changed page passes",
    (_, remoteCode) => {
      const f = local(remoteCode, 0);
      // Over the share and shrunk: the page passes.
      const { head } = pageLane(f, SHARE_BYTES + 150, SHARE_BYTES + 100);
      const r = f.run(["--gate"], { target: TARGET, merge: true });
      expectFrame(r, head, remoteCode);
      expect(f.remoteRuns(), r.out).toHaveLength(1);
      expect(pageLines(r.out), r.out).toEqual([]);
    },
  );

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

/** The output lines that name a prompt size of the lane. */
const promptLines = (out: string, ...sizes: number[]) =>
  out
    .split("\n")
    .filter((l) => l.includes("✗") && sizes.some((n) => l.includes(String(n))));

describe("ci-remote --gate, the system prompt headroom", () => {
  it.each([
    ["passes", 0],
    ["gives no verdict", 3],
  ])(
    "fails a prompt that grew over the share when the remote %s, and still runs the remote",
    (_, remoteCode) => {
      const f = local(remoteCode, 0);
      const { head } = promptLane(f, CLAUDE_SHARE - 50, CLAUDE_SHARE + 40);
      const r = f.run(["--gate"], { target: TARGET, merge: true });
      expectFrame(r, head, 1);
      expect(f.remoteRuns(), r.out).toHaveLength(1);
      const flagged = promptLines(r.out, CLAUDE_SHARE + 40);
      expect(flagged, r.out).toHaveLength(1);
      expect(flagged[0]).toContain(String(CLAUDE_SHARE - 50));
    },
  );

  it("keeps the remote's code when the prompt over the share shrank", () => {
    const f = local(0, 0);
    const { head } = promptLane(f, CLAUDE_SHARE + 40, CLAUDE_SHARE + 10);
    const r = f.run(["--gate"], { target: TARGET, merge: true });
    expectFrame(r, head, 0);
    expect(promptLines(r.out, CLAUDE_SHARE + 10), r.out).toEqual([]);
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

  it("refuses, sending nothing, when the prompt check exits with another code", () => {
    const f = local(0);
    promptLane(f, CLAUDE_SHARE - 50, CLAUDE_SHARE - 40);
    writeFileSync(
      join(f.repo, "scripts", "prompt-headroom.ts"),
      'console.log("prompt-headroom-broke");\nprocess.exit(7);\n',
    );
    git(f.repo, "commit", "-qam", "break the check");
    const head = git(f.repo, "rev-parse", "HEAD");
    const r = f.run(["--gate"], { target: TARGET, merge: true });
    expectFrame(r, head, 2);
    expect(r.out).toContain("prompt-headroom-broke");
    expect(f.sshCalls()).toEqual([]);
  });

  it("refuses, sending nothing, when the prompt check is missing", () => {
    const f = local(0);
    promptLane(f, CLAUDE_SHARE - 50, CLAUDE_SHARE - 40);
    git(f.repo, "rm", "-q", "scripts/prompt-headroom.ts");
    git(f.repo, "commit", "-qm", "drop the check");
    const head = git(f.repo, "rev-parse", "HEAD");
    const r = f.run(["--gate"], { target: TARGET, merge: true });
    expectFrame(r, head, 2);
    expect(f.sshCalls()).toEqual([]);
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

  it.each([0, 1])(
    "runs the remote and relays its %i when the prompt over the share shrank",
    (remoteCode) => {
      const f = local(remoteCode, 0);
      const { head } = promptLane(f, CLAUDE_SHARE + 40, CLAUDE_SHARE + 10);
      const r = f.run([head], { target: TARGET, merge: true });
      expect(r.status, r.out).toBe(remoteCode);
      expect(f.remoteRuns(), r.out).toHaveLength(1);
      expect(f.remoteRuns()[0]).toContain(head);
      expect(promptLines(r.out, CLAUDE_SHARE + 10), r.out).toEqual([]);
    },
  );

  // Both checks run, and a page that grew is red as well.
  it("fails on a page that grew too, and shows both", () => {
    const f = local(0, 0);
    promptLane(f, CLAUDE_SHARE - 50, CLAUDE_SHARE + 40);
    mkdirSync(join(f.repo, "server", "agent-reference"), { recursive: true });
    writeFileSync(join(f.repo, REF_PAGE), refPage(SHARE_BYTES + 100));
    git(f.repo, "add", ".");
    git(f.repo, "commit", "-qm", "and a new page over the share");
    const r = f.run(["HEAD"], { target: TARGET, merge: true });
    expect(r.status, r.out).toBe(1);
    expect(f.sshCalls(), r.out).toEqual([]);
    expect(pageLines(r.out), r.out).toHaveLength(1);
    expect(promptLines(r.out, CLAUDE_SHARE + 40), r.out).toHaveLength(1);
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
  it.each([0, 1, 3])(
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

  it("prints no ⚠ line for a file that stays under the band", () => {
    const f = local(0, 0);
    const { head } = bigFileLane(f, 100, BAND_LINES - 1);
    const r = f.run(["--gate"], { target: TARGET, merge: true });
    expectFrame(r, head, 0);
    expect(bigFileWarnings(r.out), r.out).toEqual([]);
  });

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
// exit=<n>, where a reader of the log looks (task f0a2e8c3).
describe("ci-remote --gate, the last lines", () => {
  it("names a red headroom check after the remote's output", () => {
    const f = local(0, 0);
    const { head } = promptLane(f, CLAUDE_SHARE - 50, CLAUDE_SHARE + 40);
    const r = f.run(["--gate"], { target: TARGET, merge: true });
    expectFrame(r, head, 1);
    const tail = afterRemote(r.out);
    expect(tail, r.out).toHaveLength(1);
    expect(tail[0]).toStartWith("✗");
  });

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

  it("adds nothing when every local check passes", () => {
    const f = local(0, 0);
    const { head } = promptLane(f, CLAUDE_SHARE + 40, CLAUDE_SHARE + 10);
    const r = f.run(["--gate"], { target: TARGET, merge: true });
    expectFrame(r, head, 0);
    expect(afterRemote(r.out), r.out).toEqual([]);
  });
});

// A remote-gate ssh that ends with 255 lost its connection: the gate waits for
// the remote to answer and runs once more, on the same commit. A remote 3, a
// first push that fails and a remote down from the start are never retried
// (the "relays a remote no verdict", "remote is unreachable" and "second push
// failure" tests above).
describe("ci-remote --gate, a lost connection", () => {
  const DROP = "client_loop: send disconnect: Broken pipe";
  // ssh calls that fail after the drop: the lost attempt's ref cleanup and
  // the first polls. A retry that does not wait for the box fails its push.
  const DOWN = 4;

  it.each([0, 1])(
    "waits for the remote, runs the gates once more and relays its %i",
    (verdict) => {
      const f = local(verdict, 0, RETRY_NOW);
      const head = gateCommit(f);
      writeFileSync(join(f.dir, "remote-queue"), `255|0|${DROP}|${DOWN}\n`);
      const r = f.run(["--gate", "server/a.test.ts"], {
        target: TARGET,
        merge: true,
      });
      expectFrame(r, head, verdict);
      // The box was down for DOWN ssh calls after the drop, and is up again.
      expect(read(join(f.dir, "unreachable")).trim()).toBe("0");
      const runs = f.remoteRuns().map((line) => line.split(" "));
      expect(runs).toHaveLength(2);
      // The same commit and paths, with a new run id.
      expect(runs[1]![4]).toBe(head);
      expect(runs[0]![4]).toBe(head);
      expect(runs[1]!.slice(6)).toEqual(runs[0]!.slice(6));
      expect(runs[1]![5]).not.toBe(runs[0]![5]);
      expect(attempts(f)).toBe(2);
      // The log names the retry between the drop and the second run.
      const lines = r.out.split("\n");
      const drop = lines.indexOf(DROP);
      const second = lines.findLastIndex((l) => l.startsWith("remote output"));
      expect(drop, r.out).toBeGreaterThan(-1);
      expect(second, r.out).toBeGreaterThan(drop);
      expect(
        lines.slice(drop + 1, second).filter((l) => l.includes(TARGET)),
        r.out,
      ).not.toEqual([]);
      // Neither attempt's ref stays: the lost one's cleanup failed while
      // the box was down.
      const bare = join(f.home, REMOTE_ROOT, "repo.git");
      expect(git(bare, "for-each-ref", "refs/gate/")).toBe("");
      expect(f.bunCalls()).toEqual([]);
      expect(f.logs()).toEqual([]);
    },
  );

  it.each([
    ["loses the connection again", `255|0|${DROP}`],
    ["gives no verdict", "3|0|"],
  ])("gives no verdict, with no third run, when the retry %s", (_, retry) => {
    const f = local(0, 0, RETRY_NOW);
    const head = gateCommit(f);
    writeFileSync(join(f.dir, "remote-queue"), `255|0|${DROP}\n${retry}\n`);
    const r = f.run(["--gate", "server/a.test.ts"], {
      target: TARGET,
      merge: true,
    });
    expectFrame(r, head, 3);
    expect(f.remoteRuns()).toHaveLength(2);
    expect(f.bunCalls()).toEqual([]);
  });

  // The window is real seconds, so the poll count is a lower bound.
  it("gives no verdict when the remote does not answer within the window", () => {
    const f = local(0, 0, { for: 2, every: 1 });
    const head = gateCommit(f);
    writeFileSync(join(f.dir, "remote-queue"), `255|0|${DROP}|-\n`);
    const start = Date.now();
    const r = f.run(["--gate", "server/a.test.ts"], {
      target: TARGET,
      merge: true,
    });
    expectFrame(r, head, 3);
    expect(Date.now() - start).toBeGreaterThanOrEqual(1000);
    expect(f.remoteRuns()).toHaveLength(1);
    expect(attempts(f)).toBe(1);
    // After the drop: the ref cleanup and at least two polls, all refused.
    const calls = f.sshCalls();
    const drop = calls.findIndex((l) => l.includes("--remote-gate"));
    expect(calls.length - drop - 1, calls.join("\n")).toBeGreaterThanOrEqual(3);
    expect(f.bunCalls()).toEqual([]);
  }, 10_000);
});

// --- push repair, both modes ------------------------------------------------

/**
 * A remote bare repo as a crash left it: an empty loose object, and refs
 * that point at it (the base refs and a killed run's ref). refs/heads/keep points
 * at a valid commit and must survive the repair.
 */
function corruptRemote(f: Local): {
  bare: string;
  empty: string;
  inFlight: string[];
} {
  const bare = join(f.home, REMOTE_ROOT, "repo.git");
  git(f.dir, "init", "-q", "--bare", bare);
  git(f.repo, "push", "-q", bare, `${f.shas[0]}:refs/heads/keep`);
  const bad = "0123456789abcdef0123456789abcdef01234567";
  const empty = join(bare, "objects", bad.slice(0, 2), bad.slice(2));
  mkdirSync(join(bare, "objects", bad.slice(0, 2)), { recursive: true });
  writeFileSync(empty, "");
  for (const ref of ["refs/ci-base", "refs/gate-base", "refs/ci/old-run"]) {
    mkdirSync(join(bare, ref, ".."), { recursive: true });
    writeFileSync(join(bare, ref), `${bad}\n`);
  }
  // Empty files that a push in progress writes: a loose object before its
  // rename, a pack before index-pack fills it, and the quarantine of a
  // receive-pack. Another lane can push while a repair runs.
  const inFlight = [
    join(bare, "objects", bad.slice(0, 2), "tmp_obj_AbC123"),
    join(bare, "objects", "pack", "tmp_pack_AbC123"),
    join(bare, "objects", "incoming-AbC123", bad.slice(0, 2), bad.slice(2)),
  ];
  for (const file of inFlight) {
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "");
  }
  // The fixture breaks a push as the 2026-10-23 crash did.
  const probe = spawnSync(
    "git",
    ["push", "-q", bare, `${f.shas[1]}:refs/probe`],
    { cwd: f.repo, encoding: "utf8" },
  );
  expect(probe.status, probe.stderr).not.toBe(0);
  return { bare, empty, inFlight };
}

const receivePacks = (f: Local) =>
  f.sshCalls().filter((line) => line.includes("receive-pack")).length;

describe("ci-remote, push repair", () => {
  const modes: [string, string[]][] = [
    ["ci", []],
    ["gate", ["--gate"]],
  ];
  it.each(modes)(
    "%s: removes the empty object and the refs it broke, then pushes",
    (_, mode) => {
      const f = local(0, 0);
      const { bare, empty, inFlight } = corruptRemote(f);
      const r = f.run([...mode], { target: TARGET, merge: true });
      expect(r.status, r.out).toBe(0);
      expect(f.remoteRuns()).toHaveLength(1);
      expect(f.bunCalls()).toEqual([]);
      expect(existsSync(empty)).toBe(false);
      // Only a final object name is never empty; another push's files stay.
      for (const file of inFlight) expect(existsSync(file), file).toBe(true);
      const refs = git(bare, "for-each-ref", "--format=%(refname)").split("\n");
      expect(refs).toContain("refs/heads/keep");
      for (const ref of ["refs/ci-base", "refs/gate-base", "refs/ci/old-run"])
        expect(refs).not.toContain(ref);
      expect(git(bare, "cat-file", "-t", f.shas[1])).toBe("commit");
      // The repair is visible: it names what it deleted.
      if (mode.length) expect(r.out).toContain("refs/ci-base");
    },
  );

  it("gate: a second push failure is final, with no verdict and no local run", () => {
    const f = local(0, 0);
    writeFileSync(join(f.dir, "push-fails"), "");
    const r = f.run(["--gate"], { target: TARGET, merge: true });
    expectFrame(r, f.shas[1], 3);
    expect(receivePacks(f)).toBe(2);
    expect(f.remoteRuns()).toEqual([]);
    expect(f.bunCalls()).toEqual([]);
  });

  it("ci: a second push failure falls back to a run here and names git's error", () => {
    const f = local(0, 0, NO_RETRY);
    writeFileSync(join(f.dir, "push-fails"), "");
    const r = f.run([], { target: TARGET });
    expect(r.status, r.out).toBe(0);
    expect(receivePacks(f)).toBe(2);
    expect(f.remoteRuns()).toEqual([]);
    expect(f.bunCalls()).toEqual([`run ci ${f.shas[1]}`]);
    // git's first error from the push after the repair, not its last line.
    const lines = causeLines(r.out, "fatal: bad object refs/ci-base (push 2)");
    expect(lines, r.out).toHaveLength(1);
  });
});

/**
 * Gives the remote a git whose `git init` holds the new repo's config.lock
 * for half a second, as git itself does for a few milliseconds: two inits of
 * one repo that overlap then fail as on 2026-11-16 ("could not lock config
 * file"). Every other git call is the real one.
 */
function slowInit(f: Local): void {
  const bin = join(f.dir, "remote-bin");
  mkdirSync(bin);
  stub(
    join(bin, "git"),
    `if [[ " $* " == *" init "* ]]; then
  repo=$FIX/home/${REMOTE_ROOT}/repo.git
  mkdir -p "$repo"
  if ! (set -C; : > "$repo/config.lock") 2>/dev/null; then
    echo "error: could not lock config file $repo/config: File exists" >&2
    exit 128
  fi
  sleep 0.5
  rm -f "$repo/config.lock"
fi
exec ${Bun.which("git")} "$@"`,
  );
}

describe("ci-remote, two pushes at once", () => {
  it.each([
    ["no cache yet", false],
    ["an existing cache", true],
  ])(
    "%s: two gates started together both give a verdict",
    async (_, existing) => {
      const f = local(0);
      const bare = join(f.home, REMOTE_ROOT, "repo.git");
      const config = join(bare, "config");
      // A rewrite gives the file the current time. (Not its inode: a
      // filesystem can hand a freed inode number to the next new file.)
      const old = new Date("2000-01-01T00:00:00Z");
      if (existing) {
        git(f.dir, "init", "-q", "--bare", bare);
        utimesSync(config, old, old);
      } else {
        expect(existsSync(bare)).toBe(false);
      }
      slowInit(f);
      writeFileSync(join(f.dir, "init-barrier"), "2");
      const [a, b] = await Promise.all([
        f.start(["--gate"]),
        f.start(["--gate"]),
      ]);
      // Both pushes reached the remote together.
      expect(
        read(join(f.dir, "init-arrived")).split("\n").filter(Boolean),
      ).toHaveLength(2);
      expect(existsSync(join(f.dir, "init-barrier-timeout"))).toBe(false);
      expectFrame(a, f.shas[1], 0);
      expectFrame(b, f.shas[1], 0);
      expect(f.remoteRuns()).toHaveLength(2);
      expect(git(bare, "cat-file", "-t", f.shas[1])).toBe("commit");
      // A push never rewrites an existing repo's config.
      if (existing) expect(statSync(config).mtimeMs).toBe(old.getTime());
    },
    20_000,
  );
});

// --- remote half --------------------------------------------------------

// A port nothing listens on, by construction, for the script's Postgres-port
// check: port 9 is below the ephemeral range, so no port-0 listener in the
// suite can get it, and below 1024, so a non-root test cannot bind it. A freed
// ephemeral port is not closed: another listener can take it before the
// script checks it (task f5c01a27).
const CLOSED_PORT = 9;

/** How a TCP connect to 127.0.0.1:<port> ends: an error code, or neither. */
function connectOutcome(port: number): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect({ port, host: "127.0.0.1" });
    const done = (outcome: string) => {
      socket.destroy();
      resolve(outcome);
    };
    socket.setTimeout(1000, () => done("timeout"));
    socket.on("connect", () => done("answered"));
    socket.on("error", (err: NodeJS.ErrnoException) =>
      done(err.code ?? String(err)),
    );
  });
}

type Remote = {
  home: string;
  root: string;
  sha: string;
  /** Runs the remote half for one run id. */
  run(id: string): { status: number | null; out: string; stderr: string };
  /** One line per bun call inside the sandbox. */
  bunCalls(): string[];
  /** The directory each bun call ran in, in call order. */
  bunDirs(): string[];
  /** Nanosecond timestamps of the bun calls, in call order. */
  bunTimes(): bigint[];
  /**
   * The TMPDIR of each bun call that could write a file there, in call
   * order: [call, TMPDIR].
   */
  bunTmpdirs(): [string, string][];
  /** The data directory each initdb call created. */
  pgDataDirs(): string[];
  /**
   * Runs the gate half for one run id, with its test arguments and the
   * flags that go before them (--web).
   */
  gate(
    id: string,
    args: string[],
    flags?: string[],
  ): { status: number | null; out: string };
  /**
   * The same, without waiting: for runs that overlap. The output so far is in
   * gateOut(id).
   */
  gateAsync(
    id: string,
    args: string[],
  ): Promise<{ status: number; out: string }>;
  gateOut(id: string): string;
  /** The fixture directory: block-tsc and unblock live here. */
  dir: string;
  systemctlCalls(): string[];
  /** Docker's resources by kind ("containers/<name>") and their labels. */
  docker: string;
};

/**
 * The remote half against a remote home whose toolchain is stubs. `ci` is
 * the exit code of `bun run ci`; `docker` and `pg` fail the Docker check or
 * the Postgres start; `pin` is the bun version the commit names.
 */
async function remote(opts: {
  ci?: number;
  docker?: number;
  pg?: number;
  pin?: string;
  scopeStuck?: boolean;
  /** bun calls ("run typecheck", "run build:ui", ...) that exit 1. */
  fail?: readonly string[];
  /**
   * bun calls that die by SIGKILL, as `bun run` does when the OOM killer
   * stops its child: bun re-raises the child's signal on itself.
   */
  killed?: readonly string[];
  /** This bun call kills its process group: timeout and the gate's shell. */
  killsGroup?: string;
  /** `bun run typecheck` writes this to stderr and exits with this code. */
  tsc?: { stderr: string; exit: number };
  /** Replaces the script's GATE_WAIT (seconds). */
  gateWait?: number;
  /** pg_ctl writes this many lines to its -l log; by default it writes none. */
  pgLogLines?: number;
  /** `bun run ci` sleeps this long (a sleep(1) argument) before it exits. */
  ciSleep?: string;
  /**
   * `bun run ci` leaves Docker resources labelled with its SMOKE_DOCKER_LABEL,
   * as an install smoke stage killed before run.sh's cleanup does.
   */
  ciLeavesSmoke?: boolean;
  /**
   * The Cedar CLI is not installed yet and `cargo install` exits with this
   * code (the policy proofs stage, task 00d83732).
   */
  cedarBuild?: number;
}): Promise<Remote> {
  const dir = mkdtempSync(join(tmpdir(), "isomux-ci-remote-half-"));
  dirs.push(dir);
  const home = join(dir, "home");
  const root = join(home, REMOTE_ROOT);
  const tools = join(root, "toolchain");
  const bin = join(dir, "bin");
  const src = join(dir, "src");
  for (const d of [bin, src]) mkdirSync(d, { recursive: true });
  // The toolchain versions come from the script, so a bump edits the script only.
  const text = readFileSync(SCRIPT, "utf8");
  const pinOf = (name: string) => {
    const m = new RegExp(`^${name}=(\\S+)$`, "m").exec(text);
    if (!m) throw new Error(`ci-remote.sh has no ${name}`);
    return m[1];
  };
  const bunVersion = pinOf("BUN_VERSION");

  // The commit under test.
  git(dir, "init", "-q", "-b", "main", src);
  git(src, "config", "user.email", "probe@probe");
  git(src, "config", "user.name", "Probe");
  writeFileSync(
    join(src, "package.json"),
    JSON.stringify({ packageManager: `bun@${opts.pin ?? bunVersion}` }),
  );
  mkdirSync(join(src, "server"));
  writeFileSync(join(src, "server", "a.test.ts"), "// a\n");
  git(src, "add", ".");
  git(src, "commit", "-qm", "commit under test");
  const sha = git(src, "rev-parse", "HEAD");
  const bare = join(root, "repo.git");
  git(dir, "init", "-q", "--bare", bare);

  const nodeBin = join(tools, `node-${pinOf("NODE_VERSION")}-linux-x64`, "bin");
  const bunDir = join(tools, `bun-${bunVersion}`);
  const pgBin = join(
    tools,
    `pg-${pinOf("PG_VERSION")}/node_modules/@embedded-postgres/linux-x64/native/bin`,
  );
  for (const d of [nodeBin, bunDir, pgBin]) mkdirSync(d, { recursive: true });
  stub(join(nodeBin, "node"), "exit 0");
  // The policy proofs' tools: installed, or the Cedar CLI's build fails.
  const cvc5Bin = join(tools, `cvc5-${pinOf("CVC5_VERSION")}`, "bin");
  const cedarBin = join(tools, `cedar-${pinOf("CEDAR_VERSION")}`, "bin");
  mkdirSync(cvc5Bin, { recursive: true });
  stub(join(cvc5Bin, "cvc5"), "exit 0");
  if (opts.cedarBuild === undefined) {
    mkdirSync(cedarBin, { recursive: true });
    stub(join(cedarBin, "cedar"), "exit 0");
  } else
    stub(
      join(bin, "cargo"),
      `echo "$*" >> "${dir}/cargo.log"; exit ${opts.cedarBuild}`,
    );
  // Docker keeps its containers, volumes and images as files under
  // docker/<kind>/<name>, each holding the resource's labels, one per line.
  const dockerState = join(dir, "docker");
  for (const kind of ["containers", "volumes", "images"])
    mkdirSync(join(dockerState, kind), { recursive: true });
  const docker = `echo "$*" >> "${dir}/docker.log"
state="${dockerState}"
[[ $1 == version || "$1 $2" == "compose version" ]] && exit ${opts.docker ?? 0}
kind=""; action=""
case "$1 $2" in
  "ps "*|"container ls"|"container list"|"container ps") kind=containers; action=ls ;;
  "volume ls"|"volume list") kind=volumes; action=ls ;;
  "image ls"|"image list"|"images "*|"images") kind=images; action=ls ;;
  "rm "*|"container rm") kind=containers; action=rm ;;
  "volume rm") kind=volumes; action=rm ;;
  "image rm"|"rmi "*) kind=images; action=rm ;;
  "container prune") kind=containers; action=prune ;;
  "volume prune") kind=volumes; action=prune ;;
  "image prune") kind=images; action=prune ;;
esac
[[ -n $action ]] || exit 0
[[ $1 == ps || $1 == rm || $1 == rmi || $1 == images ]] && shift || shift 2
filters=(); names=()
while (($#)); do
  case $1 in
    --filter|-f) [[ $action == prune && $1 == -f ]] && { shift; continue; }; filters+=("$2"); shift 2 ;;
    --filter=*) filters+=("\${1#--filter=}"); shift ;;
    --format) shift 2 ;;
    -*) shift ;;
    *) names+=("$1"); shift ;;
  esac
done
matches() {
  local file=$1 f want
  for f in "\${filters[@]}"; do
    [[ $f == label=* ]] || continue
    want=\${f#label=}
    grep -qxF -- "$want" "$file" || grep -q -- "^$want=" "$file" || return 1
  done
}
case $action in
  ls) for file in "$state/$kind"/*; do [[ -e $file ]] && matches "$file" && basename "$file"; done; exit 0 ;;
  rm) for n in "\${names[@]}"; do rm -f "$state/$kind/$n"; done; exit 0 ;;
  prune) ((\${#filters[@]})) || exit 0
    for file in "$state/$kind"/*; do [[ -e $file ]] && matches "$file" && rm -f "$file"; done; exit 0 ;;
esac`;
  stub(join(nodeBin, "docker"), docker);
  stub(join(bin, "docker"), docker);
  stub(
    join(bunDir, "bun"),
    `[[ $1 == --version ]] && { echo ${bunVersion}; exit 0; }
echo "$* $(pwd)" >> "${dir}/bun.log"
date +%s%N >> "${dir}/bun-times"
# A suite writes temp files; record only a TMPDIR that took one.
touch "$TMPDIR/bun-was-here" && echo "$*|$TMPDIR" >> "${dir}/bun-tmpdirs"
# What CI is told to label its smoke resources with, and any labelled
# resource that is already there when CI starts.
if [[ $* == "run ci" ]]; then
  printf '%s' "\${SMOKE_DOCKER_LABEL-<unset>}" > "${dir}/ci-smoke-label"
  printf '%s\n' "\${POLICY_PROOFS_REQUIRED-<unset>}" "$(command -v cedar)" "$(command -v cvc5)" > "${dir}/ci-proof-tools"
  if [[ -n \${SMOKE_DOCKER_LABEL:-} ]]; then
    for file in "${dockerState}"/*/*; do
      [[ -e $file ]] && grep -qxF -- "$SMOKE_DOCKER_LABEL" "$file" && echo "$file" >> "${dir}/ci-saw-smoke"
    done
  fi
  ${
    opts.ciLeavesSmoke
      ? `for r in containers/isomux-smoke-installer-left volumes/isomux-smoke-installer-left-data images/isomux-smoke-installer-left-box; do
    printf '%s\\n' "$SMOKE_DOCKER_LABEL" > "${dockerState}/$r"
  done`
      : ":"
  }
fi
[[ $* == "run ci" ]] && { ${opts.ciSleep ? `sleep ${opts.ciSleep}; ` : ""}echo "ci output"; exit ${opts.ci ?? 0}; }
[[ $* == "run typecheck" && -e "${dir}/tsc-stderr" ]] && cat "${dir}/tsc-stderr" >&2
# With block-tsc, tsc waits for unblock (at most 20 s).
if [[ $* == "run typecheck" && -e "${dir}/block-tsc" ]]; then
  for _ in $(seq 200); do [[ -e "${dir}/unblock" ]] && break; sleep 0.1; done
fi
${(opts.fail ?? []).map((c) => `[[ $* == "${c}" ]] && exit 1`).join("\n")}
${(opts.killed ?? []).map((c) => `[[ $* == "${c}" ]] && kill -KILL $$`).join("\n")}
${
  opts.killsGroup
    ? `if [[ $* == "${opts.killsGroup}" ]]; then
  # Only timeout's own group: the test runner's must survive.
  pg=$(ps -o pgid= -p $$ | tr -d ' ')
  [[ $(ps -o comm= -p "$pg") == timeout ]] || { echo "fixture: the step is not in timeout's process group" >&2; exit 99; }
  kill -KILL -- "-$pg"
fi`
    : ""
}
${opts.tsc ? `[[ $* == "run typecheck" ]] && exit ${opts.tsc.exit}` : ""}
exit 0`,
  );
  if (opts.tsc) writeFileSync(join(dir, "tsc-stderr"), `${opts.tsc.stderr}\n`);
  // initdb creates its -D directory, as the real one does.
  stub(
    join(pgBin, "initdb"),
    `while (($#)); do [[ $1 == -D ]] && mkdir -p "$2" && touch "$2/PG_VERSION" && echo "$2" >> "${dir}/pg-datadirs"; shift; done
exit 0`,
  );
  stub(join(pgBin, "postgres"), "cat >/dev/null; exit 0");
  stub(
    join(pgBin, "pg_ctl"),
    `${opts.pgLogLines ? `while (($#)); do [[ $1 == -l ]] && seq -f "pg log line %g" ${opts.pgLogLines} | tee "${dir}/pg-log-written" >"$2"; shift; done\n` : ""}exit ${opts.pg ?? 0}`,
  );
  // systemd: the scope runs its command in place; is-active answers for the
  // scope this test leaves running, or for none.
  stub(
    join(bin, "systemd-run"),
    'while [[ $1 != -- ]]; do shift; done; shift; exec "$@"',
  );
  stub(
    join(bin, "systemctl"),
    `echo "$*" >> "${dir}/systemctl.log"
[[ $2 == is-active ]] && exit ${opts.scopeStuck ? 0 : 3}
exit 0`,
  );
  // clear_dir gives up after a count of polls, not a time: skip its sleeps.
  if (opts.scopeStuck) stub(join(bin, "sleep"), "exit 0");

  // The suite's Postgres port is busy on a dev box; the check needs a closed
  // one. The script reads any failed connect as free, so require a refusal,
  // which a filtered port does not give.
  const refused = await connectOutcome(CLOSED_PORT);
  expect({ closedPort: CLOSED_PORT, refused }).toEqual({
    closedPort: CLOSED_PORT,
    refused: "ECONNREFUSED",
  });
  let patched = text.replace(/^PG_PORT=5433$/m, `PG_PORT=${CLOSED_PORT}`);
  expect(patched).not.toBe(text);
  if (opts.gateWait !== undefined) {
    const before = patched;
    patched = patched.replace(/^GATE_WAIT=\d+$/m, `GATE_WAIT=${opts.gateWait}`);
    if (patched === before)
      throw new Error("ci-remote.sh has no GATE_WAIT=<seconds>");
  }
  const script = join(dir, "ci-remote.sh");
  writeFileSync(script, patched);

  // TMPDIR keeps anything that ignores the script's own temp paths in the
  // fixture.
  mkdirSync(join(dir, "tmp"));
  const remoteEnv = {
    PATH: `${bin}:/usr/local/bin:/usr/bin:/bin`,
    HOME: home,
    USER: process.env.USER ?? "probe",
    TMPDIR: join(dir, "tmp"),
  };

  return {
    home,
    root,
    sha,
    run(id) {
      // The script's own cleanup removes this; a test whose cleanup is meant
      // to fail must not leave it behind.
      dirs.push(`/dev/shm/icr-${id.split("-")[1]}`);
      git(src, "push", "-q", bare, `${sha}:refs/ci/${id}`);
      const r = spawnSync("bash", ["-s", "--", "--remote", sha, id], {
        cwd: home,
        input: readFileSync(script),
        env: {
          PATH: `${bin}:/usr/local/bin:/usr/bin:/bin`,
          HOME: home,
          USER: process.env.USER ?? "probe",
        },
        encoding: "utf8",
        timeout: 30_000,
      });
      return {
        status: r.status,
        out: `${r.stdout}\n${r.stderr}`,
        stderr: r.stderr,
      };
    },
    bunCalls: () =>
      read(join(dir, "bun.log"))
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split(" /")[0]),
    bunDirs: () =>
      read(join(dir, "bun.log"))
        .split("\n")
        .filter(Boolean)
        .map((line) => line.slice(line.indexOf(" /") + 1)),
    bunTimes: () =>
      read(join(dir, "bun-times"))
        .split("\n")
        .filter(Boolean)
        .map((t) => BigInt(t)),
    bunTmpdirs: () =>
      read(join(dir, "bun-tmpdirs"))
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split("|") as [string, string]),
    pgDataDirs: () =>
      read(join(dir, "pg-datadirs")).split("\n").filter(Boolean),
    gate(id, args, flags = []) {
      dirs.push(`/dev/shm/igr-${id.split("-")[1]}`);
      git(src, "push", "-q", bare, `${sha}:refs/gate/${id}`);
      const r = spawnSync(
        "bash",
        [
          "-c",
          'exec bash "$@" 2>&1',
          "_",
          "-s",
          "--",
          "--remote-gate",
          sha,
          id,
          ...flags,
          "--",
          ...args,
        ],
        {
          cwd: home,
          input: readFileSync(script),
          env: remoteEnv,
          encoding: "utf8",
          timeout: 30_000,
        },
      );
      return { status: r.status, out: r.stdout };
    },
    async gateAsync(id, args) {
      dirs.push(`/dev/shm/igr-${id.split("-")[1]}`);
      git(src, "push", "-q", bare, `${sha}:refs/gate/${id}`);
      const proc = Bun.spawn(
        [
          "bash",
          "-c",
          `exec bash "$@" >"${dir}/gate-${id}.out" 2>&1`,
          "_",
          "-s",
          "--",
          "--remote-gate",
          sha,
          id,
          "--",
          ...args,
        ],
        {
          cwd: home,
          stdin: readFileSync(script),
          env: remoteEnv,
        },
      );
      const timer = setTimeout(() => proc.kill(), 30_000);
      const status = await proc.exited;
      clearTimeout(timer);
      return { status, out: read(join(dir, `gate-${id}.out`)) };
    },
    gateOut: (id) => read(join(dir, `gate-${id}.out`)),
    dir,
    systemctlCalls: () =>
      read(join(dir, "systemctl.log")).split("\n").filter(Boolean),
    docker: dockerState,
  };
}

function runId(): string {
  return `20261006T000000Z-${Math.random().toString(16).slice(2, 10).padEnd(8, "0")}`;
}

describe("ci-remote, the remote half", () => {
  it("exits 0 for a green run and leaves only its cache", async () => {
    const r = await remote({ ci: 0 });
    const id = runId();
    const res = r.run(id);
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("ci output");
    expect(r.bunCalls()).toEqual([
      "install --frozen-lockfile",
      "install --cwd control-plane/web --frozen-lockfile",
      "run ci",
    ]);
    expect(readdirSync(join(r.root, "runs"))).toEqual([]);
    expect(existsSync(`/dev/shm/icr-${id.split("-")[1]}`)).toBe(false);
    const bare = join(r.root, "repo.git");
    expect(git(bare, "for-each-ref", "--format=%(refname)")).toBe(
      "refs/ci-base",
    );
  });

  // The policy proofs stage fails, not skips, on the remote: CI gets the
  // pinned tools on PATH and POLICY_PROOFS_REQUIRED=1 (task 00d83732).
  it("gives CI the pinned Cedar CLI and cvc5, and requires the policy proofs", async () => {
    const r = await remote({ ci: 0 });
    const res = r.run(runId());
    expect(res.status, res.out).toBe(0);
    const [required, cedar, cvc5] = read(join(r.dir, "ci-proof-tools")).split(
      "\n",
    );
    expect(required).toBe("1");
    expect(cedar!.startsWith(join(r.root, "toolchain", "cedar-"))).toBe(true);
    expect(cvc5!.startsWith(join(r.root, "toolchain", "cvc5-"))).toBe(true);
  });

  // The suite's temp files and the database are most of a run's writes:
  // they stay in memory, off the remote's disk.
  it.each([0, 1])(
    "keeps the suite's TMPDIR and the database in memory, and deletes both after a run (ci exit %d)",
    async (code) => {
      const r = await remote({ ci: code });
      const res = r.run(runId());
      expect(res.status, res.out).toBe(code);
      const tmp = r
        .bunTmpdirs()
        .filter(([call]) => call === "run ci")
        .map(([, t]) => t);
      const pg = r.pgDataDirs();
      // bun run ci wrote to its TMPDIR, and initdb created its directory.
      expect({ tmp: tmp.length, pg: pg.length }).toEqual({ tmp: 1, pg: 1 });
      expect([...tmp, ...pg].filter((d) => !d.startsWith("/dev/shm/"))).toEqual(
        [],
      );
      expect([...tmp, ...pg].filter((d) => existsSync(d))).toEqual([]);
    },
  );

  // 3 from CI is red, not "no verdict"; 124 is red and names the time limit.
  it.each([3, 124])(
    "exits 1 when bun run ci ran and exited %d",
    async (code) => {
      const r = await remote({ ci: code });
      const res = r.run(runId());
      expect(res.status, res.out).toBe(1);
      const limit = /^RUN_LIMIT=(\S+)$/m.exec(readFileSync(SCRIPT, "utf8"));
      expect(limit).not.toBeNull();
      expect(res.out.includes(limit![1]!)).toBe(code === 124);
    },
  );

  it.each([
    [1, 1],
    [0, 0],
  ])(
    "keeps the verdict of bun run ci exit %d when its cleanup fails, and says so",
    async (ci, verdict) => {
      const r = await remote({ ci, scopeStuck: true });
      const id = runId();
      const run = join(r.root, "runs", id);
      const res = r.run(id);
      // CI ran, and its processes outlived the cleanup.
      expect(r.bunCalls()).toContain("run ci");
      expect(existsSync(run)).toBe(true);
      expect(existsSync(`/dev/shm/icr-${id.split("-")[1]}`)).toBe(true);
      expect(res.stderr).toContain(run);
      expect(res.status, res.out).toBe(verdict);
    },
    30_000,
  );

  // A red run on a loaded remote must say whether the box stalled: the load
  // and pressure before and after the run, and the end of the Postgres log,
  // which the run's cleanup deletes.
  it.each([0, 1, 124])(
    "prints load, pressure and the end of pg.log only for a red run (ci exit %d)",
    async (code) => {
      const r = await remote({ ci: code, pgLogLines: 1000, ciSleep: "1.2" });
      const res = r.run(runId());
      expect(res.status, res.out).toBe(code === 0 ? 0 : 1);
      // Each line of /proc/loadavg: "0.52 0.58 0.59 1/467 12345".
      const loadavg = res.out.match(/\d+\.\d+ \d+\.\d+ \d+\.\d+ \d+\/\d+ \d+/g);
      const pgLines = res.out.match(/^pg log line \d+$/gm) ?? [];
      // Postgres wrote its log in every case, green included.
      expect(read(join(r.dir, "pg-log-written"))).toContain("pg log line 1000");
      if (code === 0) {
        expect({ loadavg, pgLines }).toEqual({ loadavg: null, pgLines: [] });
        return;
      }
      expect(loadavg?.length, res.out).toBe(2);
      // The end of the log, bounded: never the whole file.
      expect(pgLines).toContain("pg log line 1000");
      expect(pgLines).not.toContain("pg log line 1");
      // The start snapshot is taken before bun run ci, the end one after it:
      const stamps = res.out.match(/\b\d\d:\d\d:\d\d\b/g) ?? [];
      expect(stamps.length, res.out).toBe(2);
      // ciSleep puts more than a second between them, and the end stamp of
      // a run that crosses midnight wraps.
      expect(stamps[0]! < stamps[1]! || stamps[1]! < "00:00:02").toBe(true);
      // Whole pressure lines (total= included) in both snapshots, when the
      // kernel has them; this box's kernel decides which branch runs.
      const io = res.out.match(/\bio\b.*\bavg10=.*\btotal=\d+/g) ?? [];
      expect(io.length, res.out).toBe(existsSync("/proc/pressure/io") ? 4 : 0);
    },
    30_000,
  );

  it.each([
    ["Docker is not running", { docker: 1 }],
    ["Postgres does not start", { pg: 1 }],
    ["the commit pins another bun", { pin: "1.3.12" }],
    ["the Cedar CLI does not build", { cedarBuild: 1 }],
  ])("exits 3 without running CI when %s", async (_, opts) => {
    const r = await remote(opts);
    const res = r.run(runId());
    expect(res.status, res.out).toBe(3);
    expect(r.bunCalls()).not.toContain("run ci");
    expect(readdirSync(join(r.root, "runs"))).toEqual([]);
  });

  // Task d5249443: CI's install smoke stage runs a systemd box in Docker. The
  // box belongs to the Docker daemon, so a CI run killed before run.sh's own
  // cleanup (the stage ceiling, RUN_LIMIT, a lost ssh session) leaves it
  // running. The remote half removes what carries CI's label, and never what
  // a run started by hand on the same machine made.
  describe("the install smoke's Docker resources", () => {
    const resources = (r: Remote) =>
      ["containers", "volumes", "images"]
        .flatMap((kind) =>
          readdirSync(join(r.docker, kind)).map((name) => `${kind}/${name}`),
        )
        .sort();
    const seed = (r: Remote, resource: string, label: string) =>
      writeFileSync(join(r.docker, resource), label ? `${label}\n` : "");
    // The label CI was given, which a first run reads back.
    const ciLabel = (r: Remote) => read(join(r.dir, "ci-smoke-label"));
    const hand = [
      "containers/isomux-smoke-installer-hand",
      "images/isomux-smoke-installer-hand-box",
      "volumes/isomux-smoke-container-hand-data",
    ];

    it("removes what the run's own CI left, and keeps a run by hand", async () => {
      const r = await remote({ ci: 1, ciLeavesSmoke: true });
      for (const resource of hand) seed(r, resource, "");
      seed(r, "containers/isomux-smoke-other", "other.label=1");
      const res = r.run(runId());
      expect(res.status, res.out).toBe(1);
      expect(ciLabel(r)).not.toBe("<unset>");
      expect(ciLabel(r)).not.toBe("");
      expect(resources(r)).toEqual(
        [...hand, "containers/isomux-smoke-other"].sort(),
      );
    });

    it("removes what a killed run left before CI starts", async () => {
      const r = await remote({ ci: 0 });
      const first = r.run(runId());
      expect(first.status, first.out).toBe(0);
      const label = ciLabel(r);
      expect(label).not.toBe("<unset>");
      expect(label).not.toBe("");
      for (const resource of [
        "containers/isomux-smoke-installer-dead",
        "volumes/isomux-smoke-installer-dead-data",
        "images/isomux-smoke-installer-dead-box",
      ])
        seed(r, resource, label);
      for (const resource of hand) seed(r, resource, "");

      const res = r.run(runId());
      expect(res.status, res.out).toBe(0);
      // CI itself found none of them: the sweep ran before it, not only at
      // the end.
      expect(existsSync(join(r.dir, "ci-saw-smoke"))).toBe(false);
      expect(resources(r)).toEqual([...hand].sort());
    });
  });

  it("removes a run that was killed before its own cleanup", async () => {
    const r = await remote({ ci: 0 });
    const stale = runId();
    const staleTmp = `/dev/shm/icr-${stale.split("-")[1]}`;
    mkdirSync(join(r.root, "runs", stale, "src"), { recursive: true });
    mkdirSync(staleTmp);
    dirs.push(staleTmp);
    const res = r.run(runId());
    expect(res.status, res.out).toBe(0);
    expect(readdirSync(join(r.root, "runs"))).toEqual([]);
    expect(existsSync(staleTmp)).toBe(false);
  });
});

// --- gate mode, remote half ---------------------------------------------------

const INSTALLS = [
  "install --frozen-lockfile",
  "install --cwd control-plane/web --frozen-lockfile",
];
const TSC = "run typecheck";

async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (cond()) return;
    await Bun.sleep(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const count = (lines: string[], line: string) =>
  lines.filter((l) => l === line).length;

/**
 * A process that holds the CI lock until unblock appears (at most 20 s).
 * Wrapped, because an async function would await the returned promise.
 */
async function holdCiLock(r: Remote): Promise<{ exited: Promise<number> }> {
  const held = join(r.dir, "lock-held");
  const proc = Bun.spawn([
    "flock",
    join(r.root, "lock"),
    "bash",
    "-c",
    `touch "${held}"; for _ in $(seq 200); do [[ -e "${r.dir}/unblock" ]] && break; sleep 0.1; done; date +%s%N > "${r.dir}/lock-released"`,
  ]);
  await until(() => existsSync(held), "the CI lock");
  return { exited: proc.exited };
}

describe("ci-remote --remote-gate, the remote half", () => {
  it("installs, runs tsc, builds the UI and tests the given paths, then cleans up", async () => {
    const r = await remote({});
    const id = runId();
    const res = r.gate(id, ["server/a.test.ts"]);
    expect(res.status, res.out).toBe(0);
    expect(r.bunCalls()).toEqual([
      ...INSTALLS,
      TSC,
      "run build:ui",
      // ./ makes bun read a path, not a substring filter.
      "test ./server/a.test.ts",
    ]);
    // Every step ran in the checkout of slot 1.
    for (const d of r.bunDirs())
      expect(d).toBe(join(r.root, "gate-runs", "slot-1", "src"));
    const runs = join(r.root, "gate-runs");
    expect(existsSync(runs) ? readdirSync(runs) : []).toEqual([]);
    expect(existsSync(`/dev/shm/igr-${id.split("-")[1]}`)).toBe(false);
    // Every step wrote its temp files in memory, and they are gone.
    const tmp = r.bunTmpdirs();
    expect(tmp.map(([call]) => call)).toEqual(r.bunCalls());
    expect(tmp.filter(([, t]) => !t.startsWith("/dev/shm/"))).toEqual([]);
    expect(tmp.filter(([, t]) => existsSync(t))).toEqual([]);
    const bare = join(r.root, "repo.git");
    expect(git(bare, "for-each-ref", "--format=%(refname)")).toBe(
      "refs/gate-base",
    );
  });

  it("runs tsc only when it is given no paths", async () => {
    const r = await remote({});
    const res = r.gate(runId(), []);
    expect(res.status, res.out).toBe(0);
    expect(r.bunCalls()).toEqual([...INSTALLS, TSC]);
  });

  it.each([
    [["server/a.test.ts"], [TSC, "run build:ui", "test ./server/a.test.ts"]],
    [[], [TSC]],
  ])("runs ci:web last with --web, given paths %p", async (args, steps) => {
    const r = await remote({});
    const res = r.gate(runId(), args, ["--web"]);
    expect(res.status, res.out).toBe(0);
    expect(r.bunCalls()).toEqual([...INSTALLS, ...steps, "run ci:web"]);
  });

  // ci:web is a step as the others: red is red, and a kill is no verdict
  // unless another step is red.
  it.each([
    { killed: [], fail: ["run ci:web"], exit: 1 },
    { killed: ["run ci:web"], fail: [], exit: 3 },
    { killed: ["run ci:web"], fail: ["test ./server/a.test.ts"], exit: 1 },
  ])(
    "exits $exit with --web when $killed is killed and $fail is red",
    async ({ killed, fail, exit }) => {
      const r = await remote({ killed, fail });
      const res = r.gate(runId(), ["server/a.test.ts"], ["--web"]);
      expect(res.status, res.out).toBe(exit);
      expect(r.bunCalls()).toEqual([
        ...INSTALLS,
        TSC,
        "run build:ui",
        "test ./server/a.test.ts",
        "run ci:web",
      ]);
    },
  );

  it.each([
    [TSC, [TSC, "run build:ui", "test ./server/a.test.ts"]],
    [
      "test ./server/a.test.ts",
      [TSC, "run build:ui", "test ./server/a.test.ts"],
    ],
    ["run build:ui", [TSC, "run build:ui"]],
  ])("is red when %s fails", async (failing, reached) => {
    // tsc and the tests are independent: either runs when the other fails.
    // The tests need the built UI, so they may be skipped when the build fails.
    const r = await remote({ fail: [failing] });
    const res = r.gate(runId(), ["server/a.test.ts"]);
    expect(res.status, res.out).toBe(1);
    for (const step of reached) expect(r.bunCalls()).toContain(step);
  });

  // A step stopped by a signal ran no check: it is no verdict, unless another
  // step is red, which is a verdict about the commit.
  it.each([
    {
      killed: [TSC],
      fail: [],
      exit: 3,
      reached: [TSC, "run build:ui", "test ./server/a.test.ts"],
    },
    {
      killed: ["test ./server/a.test.ts"],
      fail: [],
      exit: 3,
      reached: [TSC, "run build:ui", "test ./server/a.test.ts"],
    },
    // The tests need the built UI.
    {
      killed: ["run build:ui"],
      fail: [],
      exit: 3,
      reached: [TSC, "run build:ui"],
    },
    {
      killed: [TSC],
      fail: ["test ./server/a.test.ts"],
      exit: 1,
      reached: [TSC, "run build:ui", "test ./server/a.test.ts"],
    },
  ])(
    "exits $exit when $killed is killed and $fail is red",
    async ({ killed, fail, exit, reached }) => {
      const r = await remote({ killed, fail });
      const res = r.gate(runId(), ["server/a.test.ts"]);
      expect(res.status, res.out).toBe(exit);
      expect(r.bunCalls()).toEqual([...INSTALLS, ...reached]);
      // It names the signal (bash's own report of the kill says "Killed").
      if (exit === 3) expect(res.out).toMatch(/\bKILL\b/);
    },
  );

  // Go's runtime ends with exit 2 and a goroutine dump.
  const goOom = (fatal: string) =>
    [
      "runtime: out of memory: cannot allocate 4194304-byte block (1543503872 in use)",
      fatal,
      "",
      "goroutine 1 gp=0xc000002380 m=0 mp=0x1abcde0 [running]:",
      "runtime.throw({0x1b2c3d4?, 0x0?})",
    ].join("\n");

  it.each([
    "fatal error: out of memory",
    "fatal error: runtime: out of memory",
  ])(
    "gives no verdict when tsc runs out of memory (%s), and shows its output",
    async (fatal) => {
      const r = await remote({ tsc: { stderr: goOom(fatal), exit: 2 } });
      const res = r.gate(runId(), ["server/a.test.ts"]);
      expect(res.status, res.out).toBe(3);
      expect(res.out).toContain(goOom(fatal));
      // The tests still run, and could still give a red.
      expect(r.bunCalls()).toContain("test ./server/a.test.ts");
    },
  );

  it("is red when a type error only quotes an out-of-memory line", async () => {
    const r = await remote({
      tsc: {
        stderr: `server/a.ts(1,7): error TS2322: Type '"fatal error: out of memory"' is not assignable to type 'number'.`,
        exit: 2,
      },
    });
    const res = r.gate(runId(), ["server/a.test.ts"]);
    expect(res.status, res.out).toBe(1);
  });

  it("gives no verdict when the gate's processes are killed together", async () => {
    // As the OOM killer does to a whole scope: the shell that runs the steps
    // gives no exit of its own.
    const r = await remote({ killsGroup: "test ./server/a.test.ts" });
    const res = r.gate(runId(), ["server/a.test.ts"]);
    expect(res.status, res.out).toBe(3);
    expect(r.bunCalls()).toEqual([
      ...INSTALLS,
      TSC,
      "run build:ui",
      "test ./server/a.test.ts",
    ]);
  });

  it("shows tsc's output while tsc still runs", async () => {
    // A tsc that hangs until the run limit must still leave its output.
    const r = await remote({ tsc: { stderr: "tsc progress line", exit: 0 } });
    writeFileSync(join(r.dir, "block-tsc"), "");
    const id = runId();
    const run = r.gateAsync(id, []);
    await until(
      () => r.gateOut(id).includes("tsc progress line"),
      "tsc's output in the gate's output",
    );
    expect(r.bunCalls()).toEqual([...INSTALLS, TSC]);
    writeFileSync(join(r.dir, "unblock"), "");
    const res = await run;
    expect(res.status, res.out).toBe(0);
  }, 20_000);

  it("gives no verdict when the install fails", async () => {
    const r = await remote({ fail: [INSTALLS[0]!] });
    const res = r.gate(runId(), ["server/a.test.ts"]);
    expect(res.status, res.out).toBe(3);
    expect(r.bunCalls()).not.toContain(TSC);
  });

  it("waits while CI holds its lock, and starts after it", async () => {
    const r = await remote({});
    const released = await holdCiLock(r);
    const id = runId();
    const run = r.gateAsync(id, []);
    // Its first line says it waits for the CI run.
    await until(() => r.gateOut(id) !== "", "the gate to wait");
    expect(r.bunCalls()).toEqual([]);
    writeFileSync(join(r.dir, "unblock"), "");
    expect(await released.exited).toBe(0);
    const res = await run;
    expect(res.status, res.out).toBe(0);
    const releasedAt = BigInt(read(join(r.dir, "lock-released")).trim());
    expect(r.bunTimes()[0]! > releasedAt).toBe(true);
  }, 20_000);

  it("does not hold up CI, and CI leaves the running gate alone", async () => {
    const r = await remote({ ci: 0 });
    writeFileSync(join(r.dir, "block-tsc"), "");
    const gate = r.gateAsync(runId(), ["server/a.test.ts"]);
    await until(() => r.bunCalls().includes(TSC), "the gate's tsc");
    const ci = r.run(runId());
    expect(ci.status, ci.out).toBe(0);
    // The gate is still in tsc while CI ran to its end.
    expect(r.bunCalls()).not.toContain("run build:ui");
    writeFileSync(join(r.dir, "unblock"), "");
    const res = await gate;
    expect(res.status, res.out).toBe(0);
    expect(r.bunCalls()).toContain("test ./server/a.test.ts");
  }, 20_000);

  it("runs two gates at once and holds a third until a slot frees", async () => {
    const r = await remote({});
    writeFileSync(join(r.dir, "block-tsc"), "");
    const first = [r.gateAsync(runId(), []), r.gateAsync(runId(), [])];
    await until(() => count(r.bunCalls(), TSC) === 2, "two gates in tsc");
    const id = runId();
    const third = r.gateAsync(id, []);
    await until(() => r.gateOut(id) !== "", "the third gate to wait");
    // It waits, without a third slot: take_gate_slot opens a slot's lock
    // file before the gate prints anything.
    expect(existsSync(join(r.root, "gate-slot-2"))).toBe(true);
    expect(existsSync(join(r.root, "gate-slot-3"))).toBe(false);
    expect(count(r.bunCalls(), INSTALLS[0]!)).toBe(2);
    writeFileSync(join(r.dir, "unblock"), "");
    for (const res of await Promise.all([...first, third]))
      expect(res.status, res.out).toBe(0);
    expect(count(r.bunCalls(), TSC)).toBe(3);
  }, 20_000);

  it.each(["both slots are taken", "CI holds its lock"])(
    "gives no verdict, without running a step, when %s past GATE_WAIT",
    async (busy) => {
      const r = await remote({ gateWait: 0 });
      let held: Promise<unknown>[] = [];
      if (busy === "CI holds its lock") held = [(await holdCiLock(r)).exited];
      else {
        writeFileSync(join(r.dir, "block-tsc"), "");
        held = [r.gateAsync(runId(), []), r.gateAsync(runId(), [])];
        await until(() => count(r.bunCalls(), TSC) === 2, "two gates in tsc");
      }
      const before = r.bunCalls().length;
      const res = await r.gateAsync(runId(), []);
      expect(res.status, res.out).toBe(3);
      expect(r.bunCalls()).toHaveLength(before);
      writeFileSync(join(r.dir, "unblock"), "");
      await Promise.all(held);
    },
    20_000,
  );

  it("clears what a killed run left in its slot before it checks out", async () => {
    const r = await remote({});
    const stale = join(r.root, "gate-runs", "slot-1", "src");
    mkdirSync(stale, { recursive: true });
    writeFileSync(join(stale, "left-behind"), "");
    const res = r.gate(runId(), []);
    expect(res.status, res.out).toBe(0);
    expect(r.bunCalls()).toEqual([...INSTALLS, TSC]);
    expect(existsSync(join(stale, "left-behind"))).toBe(false);
    expect(
      r
        .systemctlCalls()
        .some((c) => c.includes("kill") && c.includes("isomux-gate-slot-1")),
    ).toBe(true);
  });

  // The slot's note names the temp directory of a killed run. The next holder
  // deletes it, and deletes nothing the note names outside the gate's own.
  it.each([
    ["deletes the killed run's temp directory that its note names", true],
    ["keeps a directory the note names outside the gate's own", false],
  ])("the next holder of a slot %s", async (_, own) => {
    const r = await remote({});
    const slot = join(r.root, "gate-runs", "slot-1");
    const named = own
      ? `/dev/shm/igr-${runId().split("-")[1]}`
      : join(r.dir, "igr-deadbeef");
    mkdirSync(named);
    dirs.push(named);
    writeFileSync(join(named, "left-behind"), "");
    mkdirSync(slot, { recursive: true });
    writeFileSync(join(slot, "tmpdir"), `${named}\n`);
    const res = r.gate(runId(), []);
    expect(res.status, res.out).toBe(0);
    expect(existsSync(join(named, "left-behind"))).toBe(!own);
  });

  it("gives no verdict and keeps the slot's files while a killed run's processes live", async () => {
    const r = await remote({ scopeStuck: true });
    const stale = join(r.root, "gate-runs", "slot-1", "src");
    mkdirSync(stale, { recursive: true });
    writeFileSync(join(stale, "left-behind"), "");
    const res = r.gate(runId(), []);
    expect(res.status, res.out).toBe(3);
    expect(r.bunCalls()).toEqual([]);
    expect(existsSync(join(stale, "left-behind"))).toBe(true);
  }, 30_000);
});
