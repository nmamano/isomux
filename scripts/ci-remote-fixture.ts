// The local half's fixture for scripts/ci-remote.sh tests (the ci-remote*.test.ts
// files): a fixture repo, a remote home, and stub ssh, bun and uname. git,
// flock and jq are real. Zero LLM, no network.

import { expect } from "bun:test";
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
  symlinkSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";

export const SCRIPT = join(import.meta.dir, "ci-remote.sh");
export const HOOK = join(import.meta.dir, "..", ".githooks", "pre-push");
export const REMOTE_ROOT = ".cache/isomux-ci-remote";
export const TARGET = "ci@ci-box";
/** The test selector and the files it imports, copied into each fixture. */
export const SELECTOR = [
  "gate-tests.ts",
  "shell-pipe-grep.ts",
  "test-shards.ts",
];
/**
 * The agent reference headroom check and the one module it imports, copied
 * into each fixture at the same paths (task f3858003).
 */
export const HEADROOM = [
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
 * The gate's check of the formal models. Each fixture gets an empty file, which
 * finds nothing: the real file needs node_modules, and only the test of the
 * whole path links them (linkFormal).
 */
export const FORMAL = "formal/sources.ts";
/**
 * The CI run history writer and what it imports, copied beside a patched
 * copy of the script: the local half runs the one next to itself.
 */
export const HISTORY = [
  "ci-history.ts",
  "ci.ts",
  "heap-report.ts",
  "test-shards.ts",
];
/** What the stub ssh prints when it cannot connect. */
export const SSH_DOWN =
  "ssh: connect to host ci-box port 22: Connection timed out";

export const dirs: string[] = [];
/** Removes the fixtures' temp dirs: each test file runs it in its afterEach. */
export function removeDirs(): void {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
}

export function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

export function stub(path: string, body: string): void {
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(path, 0o755);
}

export function read(path: string): string {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

// --- local half ---------------------------------------------------------

export type Local = {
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
export type Retry = { for: number; every: number };
/** Never retries: no attempt can start before the window ends. */
export const NO_RETRY: Retry = { for: 0, every: 1 };
/** Retries at once, for longer than any test runs. */
export const RETRY_NOW: Retry = { for: 600, every: 0 };

export function patchRetry(dir: string, retry: Retry): string {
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
 * Empties the selector copy's whole-tree and path-list tables: their keys are
 * this repo's tests, which the fixture repo does not hold, and a key that is
 * not tracked fails the selector.
 */
export function emptyGateTables(path: string): void {
  let text = readFileSync(path, "utf8");
  for (const name of ["WHOLE_TREE_TESTS", "PATH_LIST_TESTS"]) {
    const table = new RegExp(
      `^(export const ${name}: Record<string, string\\[\\]> = )\\{\\n[\\s\\S]*?\\n\\};$`,
      "m",
    );
    if (!table.test(text))
      throw new Error(`gate-tests.ts has no ${name} table`);
    text = text.replace(table, "$1{};");
  }
  writeFileSync(path, text);
}

export function local(remoteCode: number, localCode = 0, retry?: Retry): Local {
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
  mkdirSync(join(repo, "formal"));
  writeFileSync(join(repo, FORMAL), "");
  emptyGateTables(join(repo, "scripts", "gate-tests.ts"));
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
  // The test selector, the headroom checks, the check of the formal models and
  // the run history writer run on the real bun and are not logged calls.
  stub(
    join(bin, "bun"),
    `# An empty check finds nothing: no real bun for it, in every gate run.
[[ $1 == */formal/sources.ts && -f $1 && ! -s $1 ]] && exit 0
if [[ $1 == */scripts/gate-tests.ts || $1 == *scripts/reference-headroom.ts || $1 == *scripts/prompt-headroom.ts || $1 == *scripts/file-size-headroom.ts || $1 == *formal/sources.ts ]]; then exec "$REAL_BUN" "$@"; fi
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
export const causeLines = (out: string, cause: string) =>
  out.split("\n").filter((l) => l.includes(TARGET) && l.includes(cause));

/** One per attempt: each one starts by creating the remote's bare repo. */
export const attempts = (f: Local) =>
  f.sshCalls().filter((l) => l.includes("git init -q --bare")).length;

// A red run keeps its log, and the verdict (the last line) names it.
export function keptLog(f: Local, out: string, prefix: string): string {
  const logs = f.logs();
  expect(logs, out).toHaveLength(1);
  expect(logs[0]).toMatch(new RegExp(`^${prefix}-.+\\.log$`));
  const path = join(f.dir, "tmp", logs[0]!);
  expect(out.trim().split("\n").at(-1)).toContain(path);
  return path;
}

// --- gate mode, local half ---------------------------------------------------

/** Adds a test file and a control-plane test file, commits, returns HEAD. */
export function gateCommit(f: Local): string {
  for (const d of ["server", "control-plane"])
    mkdirSync(join(f.repo, d), { recursive: true });
  writeFileSync(join(f.repo, "server", "a.test.ts"), "// a\n");
  writeFileSync(join(f.repo, "control-plane", "store.test.ts"), "// pg\n");
  git(f.repo, "add", ".");
  git(f.repo, "commit", "-qm", "tests");
  return git(f.repo, "rev-parse", "HEAD");
}

/** Puts the real formal/sources.ts and the packages it imports in the repo. */
export function linkFormal(f: Local): void {
  const root = join(import.meta.dir, "..");
  copyFileSync(join(root, FORMAL), join(f.repo, FORMAL));
  writeFileSync(join(f.repo, ".git", "info", "exclude"), "node_modules\n");
  symlinkSync(join(root, "node_modules"), join(f.repo, "node_modules"));
}

/** The lines between the last line the remote half printed and exit=<n>. */
export function afterRemote(out: string): string[] {
  const lines = out.trimEnd().split("\n");
  const last = lines.findLastIndex((l) => l.startsWith("remote output"));
  expect(last, out).toBeGreaterThan(-1);
  return lines.slice(last + 1, -1);
}

// Every gate log has one frame, whatever the outcome: the tested sha on the
// first line, the exit code on the last, so a log counts as gate evidence.
export function expectFrame(
  r: { status: number | null; out: string },
  sha: string,
  code: number,
): void {
  const lines = r.out.trimEnd().split("\n");
  expect(lines[0], r.out).toBe(sha);
  expect(lines.at(-1), r.out).toBe(`exit=${code}`);
  expect(r.status, r.out).toBe(code);
}
