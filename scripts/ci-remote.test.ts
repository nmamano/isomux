// scripts/ci-remote.sh: which machine runs CI for a commit, and which exit
// code becomes the verdict. ssh, bun and the remote's system tools are stubs;
// git, flock and jq are real. Zero LLM, no network. The other areas are in
// the ci-remote-*.test.ts files; the shared fixture is ci-remote-fixture.ts.

import { afterEach, describe, expect, it } from "bun:test";
import { spawnSync } from "child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import {
  SCRIPT,
  HOOK,
  REMOTE_ROOT,
  TARGET,
  SSH_DOWN,
  removeDirs,
  git,
  stub,
  read,
  type Local,
  NO_RETRY,
  RETRY_NOW,
  local,
  causeLines,
  attempts,
  keptLog,
  expectFrame,
} from "./ci-remote-fixture.ts";

afterEach(removeDirs);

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
    // A green run deletes its log.
    expect(f.logs()).toEqual([]);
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
