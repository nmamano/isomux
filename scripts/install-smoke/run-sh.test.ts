// run.sh's Kubernetes cleanup deletes the fixed-name k3d cluster only when
// this run created it. Driven with PATH stubs for docker, k3d and kubectl, so
// no image is built and no cluster is touched.
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FREE_LIMIT_NOT_CHECKED } from "./check.ts";

const RUN_SH = join(import.meta.dir, "run.sh");
const GIT = Bun.which("git")!;
// The stubs, logs and records of one case, in a new folder.
function makeBase(): string {
  const base = mkdtempSync(join(tmpdir(), "isomux-smoke-run-"));
  const stub = (name: string, body: string) => {
    writeFileSync(
      join(base, name),
      `#!/usr/bin/env bash\necho "${name} $*" >> "${base}/calls.log"\n${body}\n`,
    );
    chmodSync(join(base, name), 0o755);
  };
  // A docker call whose arguments match STUB_FAIL_MATCH prints the file
  // STUB_FAIL_OUT and exits with STUB_FAIL_RC: a step that fails with a
  // given log. A build logs each --secret's id and the file's content, read
  // while the build runs, as BuildKit does.
  // A docker call whose arguments match STUB_HANG_MATCH prints the file
  // STUB_HANG_OUT and then hangs through a child sleep, as a docker client
  // waits on its daemon: killing only the stub leaves the sleep. The stub
  // records "<its pid> <sleep pid>" in hang-pids.
  stub(
    "docker",
    `if [[ -n \${STUB_HANG_MATCH:-} && "$*" =~ $STUB_HANG_MATCH ]]; then
  [[ -z \${STUB_HANG_OUT:-} ]] || cat "$STUB_HANG_OUT"
  sleep 30 >/dev/null 2>&1 &
  echo "$$ $!" >> "${base}/hang-pids"
  wait
  exit 0
fi
if [[ -n \${STUB_FAIL_MATCH:-} && "$*" =~ $STUB_FAIL_MATCH ]]; then
  [[ -z \${STUB_FAIL_OUT:-} ]] || cat "$STUB_FAIL_OUT"
  exit "\${STUB_FAIL_RC:-1}"
fi
case "$1 $2" in
  "build "*) for a in "$@"; do
      [[ $a =~ id=([^,]+),src=(.+)$ ]] &&
        echo "secret \${BASH_REMATCH[1]}=$(cat "\${BASH_REMATCH[2]}")" >> "${base}/calls.log"
    done
    [[ $STUB_MODE == build-fails ]] && exit 17
    [[ $STUB_MODE == build-hangs ]] && { echo "stub-build-progress"; exec sleep 30; }
    cat >/dev/null; exit 0 ;;
  "image inspect") echo "sha256:0 linux/amd64" ;;
  "cp "*/isomux.git) echo "served $(git --git-dir="$2" rev-parse --verify --quiet refs/heads/smoke)" >> "${base}/calls.log" ;;
  "run "*) [[ $STUB_MODE == checks-fail ]] && exit 1
    [[ $STUB_MODE == free-limit ]] && echo "$STUB_CHECK_LINE" ;;
esac
exit 0`,
  );
  stub(
    "k3d",
    `case "$1 $2" in
  "cluster get") [[ $STUB_MODE == cluster-exists ]] && exit 0; exit 1 ;;
  "cluster create") printf 'contexts:\\n- name: k3d-isomux-verify\\n' >> "$KUBECONFIG"; exit 0 ;;
  "cluster delete") sed -i '/k3d-isomux-verify/d' "$KUBECONFIG"; exit 0 ;;
esac
exit 0`,
  );
  // The CSI driver clone gets a no-op deploy script.
  // serve_revision's fetch and init fail as STUB_GIT asks. A failed fetch
  // leaves a file in the bare repo, as a half-written pack would, and each
  // fetch records whether it found one. fsck exits with STUB_FSCK (0 by
  // default; 124 is what timeout returns when it stops the command).
  // A fetch that passes fetches nothing: a real one packs the whole tree of
  // HEAD, about a second of CPU per run. Only STUB_GIT=real-fetch runs it.
  stub(
    "git",
    `if [[ $1 == init && $STUB_GIT == init-fails ]]; then echo "fatal: stub-init-failed" >&2; exit 1; fi
if [[ $1 == fsck ]]; then exit "\${STUB_FSCK:-0}"; fi
if [[ $1 == -C && $3 == fetch ]]; then
  n=$(( $(cat "${base}/fetches" 2>/dev/null || echo 0) + 1 )); echo "$n" > "${base}/fetches"
  [[ -e $2/objects/pack/tmp_pack_stub ]] && echo "fetch $n found a leftover" >> "${base}/calls.log"
  if [[ $STUB_GIT == fetch-fails-twice || ( $STUB_GIT == fetch-fails-once && $n == 1 ) ]]; then
    mkdir -p "$2/objects/pack"; : > "$2/objects/pack/tmp_pack_stub"
    echo "fatal: stub-try-$n inflate: data stream error" >&2; exit 128
  fi
  [[ $STUB_GIT == real-fetch ]] || exit 0
fi
[[ $1 == clone ]] || exec "${GIT}" "$@"
d="\${@: -1}/deploy/kubernetes-latest"; mkdir -p "$d"; printf '#!/bin/sh\\n' > "$d/deploy.sh"; chmod +x "$d/deploy.sh"`,
  );
  // The Ubuntu archive probe. STUB_ARCHIVE=stalls answers as curl does when
  // --max-time stops a slow download; STUB_ARCHIVE=hangs hangs as the docker
  // stub does for STUB_HANG_MATCH.
  stub(
    "curl",
    `if [[ $STUB_ARCHIVE == stalls ]]; then echo "curl: (28) Operation timed out" >&2; exit 28; fi
if [[ $STUB_ARCHIVE == hangs ]]; then sleep 30 >/dev/null 2>&1 & echo "$$ $!" >> "${base}/hang-pids"; wait; exit 0; fi
echo "2000000 bytes in 0.5s from 192.0.2.1: \${@: -1}"`,
  );
  // deploy/container/build.sh exports the source with python3 first.
  stub("python3", 'touch "$3"; echo 0000000');
  // Unless the checks fail instead, the first kubectl call in run.sh up fails,
  // after the cluster exists.
  stub(
    "kubectl",
    `[[ $STUB_MODE == checks-fail || $STUB_MODE == free-limit || $STUB_MODE == passes ]]`,
  );
  return base;
}

// The folder of the running case. Each describe asks for it, except the one
// whose cases run at the same time.
let base: string;
function freshBasePerCase() {
  beforeEach(() => {
    base = makeBase();
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));
}

async function run(
  mode: string,
  path = "kubernetes",
  env: Record<string, string> = {},
) {
  const child = Bun.spawn(["bash", RUN_SH, path], {
    env: {
      ...process.env,
      ...env,
      PATH: `${base}:${process.env.PATH}`,
      STUB_MODE: mode,
      STUB_CHECK_LINE: FREE_LIMIT_NOT_CHECKED,
      SMOKE_LOG_DIR: join(base, "logs"),
      GITHUB_STEP_SUMMARY: join(base, "summary.md"),
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const out =
    (await new Response(child.stdout).text()) +
    (await new Response(child.stderr).text());
  const code = await child.exited;
  const calls = readFileSync(join(base, "calls.log"), "utf8");
  return {
    code,
    out,
    calls,
    deletes: calls
      .split("\n")
      .filter((l) => l.startsWith("k3d cluster delete")),
  };
}

describe("run.sh kubernetes cleanup", () => {
  freshBasePerCase();

  it("does not delete a cluster when the image build fails before the cluster step", async () => {
    const r = await run("build-fails");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("FAIL at step image");
    expect(r.deletes).toEqual([]);
  }, 60_000);

  it("refuses a cluster that already exists and leaves it alone", async () => {
    const r = await run("cluster-exists");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("FAIL at step cluster-free");
    expect(r.deletes).toEqual([]);
  }, 60_000);

  it("deletes the cluster once when up fails after creating it", async () => {
    const r = await run("created-then-fails");
    // A cluster step with no sign of an infra cause stays product.
    expect(r.code).toBe(1);
    expect(r.out).toContain("FAIL at step cluster ");
    expect(r.out).toContain("[smoke:kubernetes] cause: product (");
    expect(r.deletes).toEqual(["k3d cluster delete isomux-verify"]);
  }, 60_000);

  it("deletes the cluster it created when a step after up fails", async () => {
    const r = await run("checks-fail");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("FAIL at step office-checks");
    expect(r.deletes).toEqual(["k3d cluster delete isomux-verify"]);
  }, 60_000);
});

// Task a5c551e4: check.ts runs inside a container or a cluster client with
// no summary file, so run.sh copies its not-checked line to the job summary.
// Every path's checks are the office-checks step.
describe("run.sh job summary", () => {
  freshBasePerCase();

  const summary = () => {
    const file = join(base, "summary.md");
    return existsSync(file) ? readFileSync(file, "utf8") : "";
  };

  it("copies the free agent's not-checked line to the job summary", async () => {
    const r = await run("free-limit");
    expect(r.code).toBe(0);
    expect(summary()).toContain(FREE_LIMIT_NOT_CHECKED);
  }, 60_000);

  it("writes no such line when the checks pass without it", async () => {
    const r = await run("passes");
    expect(r.code).toBe(0);
    expect(summary()).not.toContain(FREE_LIMIT_NOT_CHECKED);
  }, 60_000);
});

// Task d5249443: CI's install smoke stage can be killed before run.sh's own
// cleanup runs, and its box belongs to the Docker daemon, not to the killed
// process tree. CI sets SMOKE_DOCKER_LABEL so that scripts/ci-remote.sh can
// remove what is left; a run started by hand sets nothing and is never swept.
describe("run.sh Docker label", () => {
  freshBasePerCase();

  // The calls that make a Docker resource.
  const creates = (calls: string) =>
    calls
      .split("\n")
      .filter((l) => /^docker (build|run|create|volume create)( |$)/.test(l));

  // installer-gate is the path CI's stage runs.
  it("labels every Docker resource of the gate path when CI asks", async () => {
    const label = "isomux-test-sweep=1";
    const r = await run("passes", "installer-gate", {
      SMOKE_DOCKER_LABEL: label,
    });
    expect(r.code, r.out).toBe(0);
    const made = creates(r.calls);
    expect(made.some((l) => l.startsWith("docker build "))).toBe(true);
    expect(made.some((l) => l.startsWith("docker run "))).toBe(true);
    expect(
      made.filter((l) => !new RegExp(` --label[ =]${label}( |$)`).test(l)),
    ).toEqual([]);
  }, 60_000);

  it("labels nothing for a run started by hand", async () => {
    const r = await run("passes", "installer-gate", { SMOKE_DOCKER_LABEL: "" });
    expect(r.code, r.out).toBe(0);
    const made = creates(r.calls);
    expect(made.some((l) => l.startsWith("docker run "))).toBe(true);
    expect(made.filter((l) => l.includes("--label"))).toEqual([]);
  }, 60_000);
});

// CI's stage ceiling reports the stage log's last line. A stalled step must
// be named there, so run.sh says which step it starts before it ends.
describe("run.sh step progress", () => {
  freshBasePerCase();

  it("names a step while the step still runs", async () => {
    const child = Bun.spawn(["bash", RUN_SH, "installer"], {
      env: {
        ...process.env,
        PATH: `${base}:${process.env.PATH}`,
        STUB_MODE: "build-hangs",
        SMOKE_LOG_DIR: join(base, "logs"),
        SMOKE_HEARTBEAT_SECONDS: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
      detached: true,
    });
    let out = "";
    const decoder = new TextDecoder();
    const reader = child.stdout.getReader();
    const deadline = Date.now() + 10_000;
    try {
      // A heartbeat names the step and carries the last line of its log.
      const beat = /box-image.*stub-build-progress/;
      while (!beat.test(out) && Date.now() < deadline) {
        const next = await Promise.race([
          reader.read(),
          Bun.sleep(deadline - Date.now()).then(() => undefined),
        ]);
        if (!next || next.done) break;
        out += decoder.decode(next.value, { stream: true });
      }
      expect(out).toMatch(beat);
      // The enabling condition: the step has started and still runs (the
      // stub sleeps). run.sh names the step before it starts the command.
      const calls = () => readFileSync(join(base, "calls.log"), "utf8");
      while (!calls().includes("docker build") && Date.now() < deadline)
        await Bun.sleep(20);
      expect(calls()).toContain("docker build");
      expect(out).not.toMatch(/(PASS|FAIL at step) box-image/);
    } finally {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // Already gone.
      }
      await child.exited;
    }
  }, 30_000);

  // Task 01edf40e: a forked bash holds its parent's traps for a moment. A
  // TERM in that moment ran run.sh's own cleanup in the heartbeat, which
  // deleted the work folder under the running script. The moment is inside
  // bash, so this checks the order: BASH_ENV replaces two builtins in run.sh.
  // `trap` makes each heartbeat slow to set its TERM trap, and `kill` records
  // whether the trap was set when a TERM was sent.
  it("sends a step's heartbeat no TERM before the heartbeat has its own trap", async () => {
    const terms = join(base, "terms");
    writeFileSync(
      join(base, "bash-env"),
      `if [[ $0 == */run.sh ]]; then
  trap() {
    if ((BASHPID != $$)) && [[ \${!#} == TERM ]]; then
      sleep 0.2
      builtin trap "$@"
      : >"${base}/trapped-$BASHPID"
    else
      builtin trap "$@"
    fi
  }
  kill() {
    if [[ $1 != -KILL && $1 != -STOP ]]; then
      if [[ -e ${base}/trapped-\${!#} ]]; then echo trapped; else echo early; fi >>"${terms}"
    fi
    builtin kill "$@"
  }
fi
`,
    );
    const r = await run("passes", "installer-gate", {
      BASH_ENV: join(base, "bash-env"),
      STUB_FAIL_MATCH: "^build ",
    });
    expect(r.out).toContain("FAIL at step box-image ");
    // One TERM for each step that ran.
    const steps = r.out.match(/^\[smoke:installer-gate\] step \S+$/gm) ?? [];
    expect(steps.length).toBeGreaterThan(1);
    expect(readFileSync(terms, "utf8").trim().split("\n")).toEqual(
      steps.map(() => "trapped"),
    );
  }, 30_000);
});

// 2026-11-10: a stalled Ubuntu archive held apt in the install step until
// CI's wall-clock limit. The probe's verdict sets the order of the box's apt
// mirrors: the archive first while it answers, the fallback first when it
// does not, with a warning in run.sh's own output.
// Task aaebc4f0: the order must not be part of the box image's cache key, or
// a run with the other order rebuilds the image from a cold cache (301 s on
// 2026-11-22). The build gets it as a secret, which BuildKit leaves out of
// the key; a cached layer keeps the order of the build that made it, so the
// box gets this run's order before the installer's apt runs.
describe("run.sh Ubuntu archive probe", () => {
  freshBasePerCase();

  const lines = (calls: string) => calls.split("\n");
  const builds = (calls: string) =>
    lines(calls).filter((l) => l.startsWith("docker build "));
  // The values of the build's --build-arg flags.
  const buildArgs = (build: string) =>
    [...build.matchAll(/--build-arg[ =](\S+)/g)].map((m) => m[1]);
  const ordered = async (order: "archive" | "fallback") => {
    // One test may make two runs: each reads only its own calls.
    rmSync(join(base, "calls.log"), { force: true });
    const r = await run(
      "passes",
      "installer-gate",
      order === "fallback" ? { STUB_ARCHIVE: "stalls" } : {},
    );
    expect(r.code, r.out).toBe(0);
    expect(builds(r.calls)).toHaveLength(1);
    // The box's apt order is set to this run's order after the box starts
    // and before the installer runs.
    const all = lines(r.calls);
    const machine = all.findIndex((l) => /^docker run -d /.test(l));
    const install = all.findIndex((l) =>
      /^docker exec .* bash \/root\/install\.sh$/.test(l),
    );
    const mirrors = all.findIndex((l) =>
      new RegExp(`^docker exec \\S+ isomux-smoke-apt-mirrors ${order}$`).test(
        l,
      ),
    );
    expect(machine).toBeGreaterThan(-1);
    expect(install).toBeGreaterThan(-1);
    expect(mirrors, r.calls).toBeGreaterThan(machine);
    expect(mirrors, r.calls).toBeLessThan(install);
    // The build reads the order from its apt-order secret, written for this
    // run, and from no build arg.
    expect(all.filter((l) => l.startsWith("secret apt-order="))).toEqual([
      `secret apt-order=${order}`,
    ]);
    expect(builds(r.calls)[0]).not.toContain("APT_ORDER");
    return { ...r, build: builds(r.calls)[0]! };
  };

  it("puts the fallback mirror first, with a warning, when the archive stalls", async () => {
    const r = await ordered("fallback");
    expect(r.out).toMatch(
      /\[smoke:installer-gate\] warning:.*archive\.ubuntu\.com/,
    );
  }, 60_000);

  it("keeps the archive first when it answers", async () => {
    const r = await ordered("archive");
    expect(r.out).not.toMatch(/warning:/);
  }, 60_000);

  it("passes the box image build the same build args for either order", async () => {
    const archive = buildArgs((await ordered("archive")).build);
    const fallback = buildArgs((await ordered("fallback")).build);
    // The enabling condition: the gate path's build has its PACKAGES arg.
    expect(archive.some((a) => a!.startsWith("PACKAGES="))).toBe(true);
    expect(fallback).toEqual(archive);
  }, 60_000);
});

// apt-mirrors.sh on a copy of the ubuntu:24.04 sources: both archive hosts
// become mirror lists, in the order asked, and nothing else changes.
describe("apt-mirrors.sh", () => {
  freshBasePerCase();

  const SOURCES = [
    "Types: deb",
    "URIs: http://archive.ubuntu.com/ubuntu/",
    "Suites: noble noble-updates noble-backports",
    "",
    "Types: deb",
    "URIs: http://security.ubuntu.com/ubuntu/",
    "Suites: noble-security",
    "",
  ].join("\n");
  const apply = (order: string) => {
    const root = join(base, `root-${order}`);
    mkdirSync(join(root, "etc/apt/sources.list.d"), { recursive: true });
    mkdirSync(join(root, "etc/apt/apt.conf.d"), { recursive: true });
    writeFileSync(join(root, "etc/apt/sources.list.d/ubuntu.sources"), SOURCES);
    const r = Bun.spawnSync(
      ["bash", join(import.meta.dir, "apt-mirrors.sh"), order],
      { env: { ...process.env, APT_ROOT: root } },
    );
    const read = (p: string) => readFileSync(join(root, p), "utf8");
    return { code: r.exitCode, read, root };
  };
  const hosts = (list: string) =>
    list
      .trim()
      .split("\n")
      .map((l) => new URL(l.split("\t")[0]!).host);

  it("lists the archive first for archive and the fallback first for fallback", () => {
    for (const [order, first] of [
      ["archive", 0],
      ["fallback", 1],
    ] as const) {
      const { code, read } = apply(order);
      expect(code).toBe(0);
      const sources = read("etc/apt/sources.list.d/ubuntu.sources");
      expect(sources).not.toMatch(/^URIs: http:/m);
      expect(sources).toMatch(/^Suites: noble noble-updates noble-backports$/m);
      for (const [list, archive] of [
        ["ubuntu.list", "archive.ubuntu.com"],
        ["ubuntu-security.list", "security.ubuntu.com"],
      ]) {
        expect(sources).toContain(`URIs: mirror+file:/etc/apt/mirrors/${list}`);
        const order2 = hosts(read(`etc/apt/mirrors/${list}`));
        expect(order2).toHaveLength(2);
        expect(order2[first]).toBe(archive);
        expect(order2[1 - first]).not.toBe(archive);
      }
    }
  });

  // Task aaebc4f0: run.sh sets the order again in a box whose image layers
  // were made with the other order, so archive|fallback run again on
  // sources they already configured.
  it("sets only the order when it runs again on a configured box", () => {
    const { code, read, root } = apply("archive");
    expect(code).toBe(0);
    const sources = read("etc/apt/sources.list.d/ubuntu.sources");
    const conf = read("etc/apt/apt.conf.d/99isomux-smoke-mirrors");
    for (const [order, first] of [
      ["fallback", "mirrors.edge.kernel.org"],
      ["archive", "archive.ubuntu.com"],
    ] as const) {
      const r = Bun.spawnSync(
        ["bash", join(import.meta.dir, "apt-mirrors.sh"), order],
        { env: { ...process.env, APT_ROOT: root } },
      );
      expect(r.exitCode, r.stderr.toString()).toBe(0);
      expect(read("etc/apt/sources.list.d/ubuntu.sources")).toBe(sources);
      expect(read("etc/apt/apt.conf.d/99isomux-smoke-mirrors")).toBe(conf);
      expect(hosts(read("etc/apt/mirrors/ubuntu.list"))[0]).toBe(first);
      expect(hosts(read("etc/apt/mirrors/ubuntu-security.list"))[0]).toBe(
        order === "archive" ? "security.ubuntu.com" : first,
      );
    }
  });

  // A configured box is accepted per host: each host must point at its own
  // list. The fixture is a configured box with one line changed, so the
  // test above is its positive control.
  it("refuses a configured box with a host it does not recognise", () => {
    for (const bad of [
      // The security host on the archive's list.
      [
        "URIs: mirror+file:/etc/apt/mirrors/ubuntu-security.list",
        "URIs: mirror+file:/etc/apt/mirrors/ubuntu.list",
      ],
      // The security host replaced by an unknown one.
      [
        "URIs: mirror+file:/etc/apt/mirrors/ubuntu-security.list",
        "URIs: http://example.org/ubuntu/",
      ],
      // The archive host replaced by an unknown one.
      [
        "URIs: mirror+file:/etc/apt/mirrors/ubuntu.list",
        "URIs: http://example.org/ubuntu/",
      ],
    ] as const) {
      const { code, read, root } = apply("archive");
      expect(code).toBe(0);
      const file = join(root, "etc/apt/sources.list.d/ubuntu.sources");
      const sources = read("etc/apt/sources.list.d/ubuntu.sources");
      // The enabling condition: the line to change is there, once.
      expect(sources.split(bad[0])).toHaveLength(2);
      writeFileSync(file, sources.replace(bad[0], bad[1]));
      const r = Bun.spawnSync(
        ["bash", join(import.meta.dir, "apt-mirrors.sh"), "fallback"],
        { env: { ...process.env, APT_ROOT: root } },
      );
      expect(r.exitCode, bad[1]).not.toBe(0);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses sources it does not recognise", () => {
    const root = join(base, "root-other");
    mkdirSync(join(root, "etc/apt/sources.list.d"), { recursive: true });
    writeFileSync(
      join(root, "etc/apt/sources.list.d/ubuntu.sources"),
      "URIs: http://example.org/ubuntu/\n",
    );
    const r = Bun.spawnSync(
      ["bash", join(import.meta.dir, "apt-mirrors.sh"), "archive"],
      { env: { ...process.env, APT_ROOT: root } },
    );
    expect(r.exitCode).not.toBe(0);
  });

  // 2026-11-10: apt-get update logged "Ign:3 ... noble InRelease" (no mirror
  // sent it), exited 0, and the install found no packages. The apt-get stub
  // acts as apt does then: exit 0, or 100 with --error-on=any. The Nth word
  // of STUB_IGNORES says whether call N ignores an index.
  const update = (order: string, ignores: string) => {
    const { root, read } = apply(order);
    const bin = join(base, "apt-bin");
    mkdirSync(bin, { recursive: true });
    const log = join(base, "apt-calls.log");
    writeFileSync(log, "");
    writeFileSync(
      join(bin, "apt-get"),
      `#!/usr/bin/env bash
n=$(grep -c '^apt-get' "${log}")
ignores=($STUB_IGNORES)
first=$(head -n 1 "$APT_ROOT/etc/apt/mirrors/ubuntu.list" | cut -f1)
echo "apt-get ignores=\${ignores[$n]} first=$first $*" >> "${log}"
[[ \${ignores[$n]} == 1 && " $* " == *" --error-on=any "* ]] && exit 100
exit 0
`,
    );
    writeFileSync(
      join(bin, "sleep"),
      `#!/usr/bin/env bash\necho "sleep $*" >> "${log}"\n`,
    );
    chmodSync(join(bin, "apt-get"), 0o755);
    chmodSync(join(bin, "sleep"), 0o755);
    const r = Bun.spawnSync(
      ["bash", join(import.meta.dir, "apt-mirrors.sh"), "update"],
      {
        env: {
          ...process.env,
          APT_ROOT: root,
          PATH: `${bin}:${process.env.PATH}`,
          STUB_IGNORES: ignores,
        },
      },
    );
    const calls = readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
    const apt = calls.filter((l) => l.startsWith("apt-get "));
    const firstHost = (l: string) => new URL(/ first=(\S+)/.exec(l)![1]!).host;
    return { code: r.exitCode, calls, apt, firstHost, read };
  };

  it("runs apt-get update once when it gets every index", () => {
    const u = update("archive", "0");
    expect(u.code).toBe(0);
    expect(u.apt).toHaveLength(1);
    expect(u.calls.filter((l) => l.startsWith("sleep "))).toHaveLength(0);
  });

  it("tries again, after a pause, with the other mirror first when an index is ignored", () => {
    for (const [order, firstBefore] of [
      ["archive", "archive.ubuntu.com"],
      ["fallback", "mirrors.edge.kernel.org"],
    ] as const) {
      const u = update(order, "1 0");
      expect(u.code, u.calls.join("\n")).toBe(0);
      expect(u.apt).toHaveLength(2);
      expect(u.apt[0]).toMatch(/ ignores=1 /);
      expect(u.firstHost(u.apt[0]!)).toBe(firstBefore);
      expect(u.firstHost(u.apt[1]!)).not.toBe(firstBefore);
      const lists = ["ubuntu.list", "ubuntu-security.list"].map(
        (l) => hosts(u.read(`etc/apt/mirrors/${l}`))[0],
      );
      expect(lists[0]).toBe(u.firstHost(u.apt[1]!));
      expect(lists[1]).toBe(
        order === "archive" ? "mirrors.edge.kernel.org" : "security.ubuntu.com",
      );
      expect(u.calls.indexOf(u.apt[1]!)).toBeGreaterThan(
        u.calls.findIndex((l) => l.startsWith("sleep ")),
      );
      expect(u.calls.findIndex((l) => l.startsWith("sleep "))).toBeGreaterThan(
        0,
      );
    }
  });

  it("fails when the index is ignored with either mirror first", () => {
    const u = update("archive", "1 1");
    expect(u.code).not.toBe(0);
    expect(u.apt).toHaveLength(2);
    expect(u.apt[1]).toMatch(/ ignores=1 /);
  });
});

// Task cc5c205b: serve_revision's local fetch once failed with a corrupt
// pack while the stored objects were intact. It tries twice, each time into
// a fresh bare repo, checks the source with fsck after a failed first try,
// and a pass on the second try leaves one line in run.sh's own output, the
// only place a green CI run keeps it.
describe("run.sh serve-revision retry", () => {
  freshBasePerCase();

  const lines = (out: string, marker: string) =>
    out.split("\n").filter((l) => l.includes(marker));
  const stepLog = () =>
    readFileSync(join(base, "logs", "serve-revision.log"), "utf8");
  const gitCalls = (calls: string, sub: string) =>
    calls
      .split("\n")
      .filter((l) => new RegExp(`^git (-C \\S+ )?${sub}( |$)`).test(l));

  it("passes on a second try into an empty repo, and says so once", async () => {
    const r = await run("passes", "installer-gate", {
      STUB_GIT: "fetch-fails-once",
    });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/PASS serve-revision/);
    // The enabling condition: the first try failed and a second one ran.
    expect(gitCalls(r.calls, "fetch")).toHaveLength(2);
    expect(r.calls).not.toMatch(/fetch \d+ found a leftover/);
    // One line in run.sh's output carries the first error, the fsck verdict
    // and the 1-minute load.
    const notes = lines(r.out, "stub-try-1");
    expect(notes, r.out).toHaveLength(1);
    expect(notes[0]).toMatch(/serve-revision/);
    expect(notes[0]).toMatch(/fsck\W+ok\b/);
    expect(notes[0]).toMatch(/\d+\.\d\d/);
    // fsck ran between the two tries.
    const order = r.calls
      .split("\n")
      .filter((l) => /^git (fsck|-C \S+ fetch)( |$)/.test(l))
      .map((l) => (l.startsWith("git fsck") ? "fsck" : "fetch"));
    expect(order).toEqual(["fetch", "fsck", "fetch"]);
    // The step log keeps the diagnostics: the load triple and free memory.
    const log = stepLog();
    expect(log).toMatch(/\d+\.\d\d \d+\.\d\d \d+\.\d\d/);
    expect(log).toMatch(/MemAvailable/);
  }, 60_000);

  it("reports a failed or stopped fsck without failing the step", async () => {
    for (const [exit, verdict] of [
      ["1", /fsck\W+failed\b/],
      ["124", /fsck\W+timeout\b/],
    ] as const) {
      rmSync(join(base, "fetches"), { force: true });
      const r = await run("passes", "installer-gate", {
        STUB_GIT: "fetch-fails-once",
        STUB_FSCK: exit,
      });
      expect(r.code, r.out).toBe(0);
      expect(gitCalls(r.calls, "fsck").length).toBeGreaterThan(0);
      const notes = lines(r.out, "stub-try-1");
      expect(notes, r.out).toHaveLength(1);
      expect(notes[0]).toMatch(verdict);
    }
  }, 120_000);

  it("fails the step after two failed tries, with both errors", async () => {
    const r = await run("passes", "installer-gate", {
      STUB_GIT: "fetch-fails-twice",
    });
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/FAIL at step serve-revision/);
    expect(gitCalls(r.calls, "fetch")).toHaveLength(2);
    expect(r.calls).not.toMatch(/fetch \d+ found a leftover/);
    expect(r.out).toContain("stub-try-1");
    expect(r.out).toContain("stub-try-2");
  }, 60_000);

  // The one case with a real fetch: the box gets a repo with this commit as
  // its smoke branch.
  it("runs no fsck and prints no retry line when the first try passes", async () => {
    const r = await run("passes", "installer-gate", { STUB_GIT: "real-fetch" });
    expect(r.code, r.out).toBe(0);
    const head = Bun.spawnSync(["git", "rev-parse", "HEAD"], {
      cwd: join(import.meta.dir, "../.."),
    })
      .stdout.toString()
      .trim();
    expect(r.calls).toContain(`served ${head}`);
    expect(gitCalls(r.calls, "fetch")).toHaveLength(1);
    expect(gitCalls(r.calls, "fsck")).toEqual([]);
    expect(r.out).not.toMatch(/second try/i);
  }, 60_000);

  it("does not fetch when the bare repo cannot be made", async () => {
    const r = await run("passes", "installer-gate", { STUB_GIT: "init-fails" });
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/FAIL at step serve-revision/);
    expect(gitCalls(r.calls, "init").length).toBeGreaterThan(0);
    expect(gitCalls(r.calls, "fetch")).toEqual([]);
  }, 60_000);
});

// Task d381f3e2: a failed step prints its cause class in run.sh's own
// output, and run.sh exits 75 (EX_TEMPFAIL) for an infra class (network,
// vm), so that CI retries only those. A sign counts only at the failure
// point: the installer prints its network advice also on failures it
// survives, and box-image keeps apt's errors from a first update that the
// second one repaired. A product failure must stay exit 1.
describe("run.sh failure cause", () => {
  freshBasePerCase();

  const INSTALL = String.raw`bash /root/install\.sh$`;
  const BOX_IMAGE = "^build ";
  const MACHINE = "^run -d ";
  const CHECKS = String.raw`check\.ts`;
  const STEP = (name: string) => `[isomux-install] --- step: ${name}`;
  const GITHUB_DOWN =
    "[isomux-install] could not download https://github.com/caddyserver/caddy/releases/download/v2.11.7/caddy_2.11.7_linux_amd64.deb. GitHub did not answer after 6 tries. Try again in a few minutes.";
  const ADVICE =
    "The cause is the network or the package mirror, not Isomux. Try again later, or switch apt to another mirror.";
  const MIRRORS_DOWN =
    "apt-mirrors: apt-get update did not get every index with either mirror first (archive.ubuntu.com and security.ubuntu.com, http://mirrors.edge.kernel.org/ubuntu/). This is outside isomux.";
  const MIRRORS_RETRY =
    "apt-mirrors: apt-get update did not get every index (above); trying again in 10s with the fallback mirror first";

  async function failStep(
    match: string,
    lines: string[],
    rc = 1,
    path = "installer-gate",
  ) {
    const out = join(base, "step-out.txt");
    writeFileSync(out, `${lines.join("\n")}\n`);
    const r = await run("passes", path, {
      STUB_FAIL_MATCH: match,
      STUB_FAIL_OUT: out,
      STUB_FAIL_RC: String(rc),
    });
    // The cause lines run.sh printed, as [class, sign].
    const causes = r.out
      .split("\n")
      .map((l) => /^\[smoke:[\w-]+\] cause: (\w+) \((.*)\)$/.exec(l))
      .filter((m) => m !== null)
      .map((m) => [m[1], m[2]]);
    return { ...r, causes };
  }

  // The enabling condition of every case: the stub failed the step meant.
  const failedAt = (out: string, step: string) =>
    expect(out).toMatch(new RegExp(`FAIL at step ${step} `));

  it("classifies GitHub that did not answer in the failing install section as network", async () => {
    const r = await failStep(INSTALL, [
      STEP("caddy"),
      "curl: (22) The requested URL returned error: 504",
      GITHUB_DOWN,
    ]);
    failedAt(r.out, "install");
    expect(r.code, r.out).toBe(75);
    expect(r.causes).toHaveLength(1);
    expect(r.causes[0]![0]).toBe("network");
    expect(r.causes[0]![1]).not.toBe("");
  }, 60_000);

  it("keeps a GitHub 4xx red as product, a wrong URL or pin", async () => {
    const r = await failStep(INSTALL, [
      STEP("caddy"),
      "curl: (22) The requested URL returned error: 404",
      GITHUB_DOWN,
    ]);
    failedAt(r.out, "install");
    expect(r.code, r.out).toBe(1);
    expect(r.causes.map((c) => c[0])).toEqual(["product"]);
  }, 60_000);

  it("counts a GitHub 429 or 408 as network, as install.sh does", async () => {
    for (const code of ["429", "408"]) {
      const r = await failStep(INSTALL, [
        STEP("caddy"),
        `curl: (22) The requested URL returned error: ${code}`,
        GITHUB_DOWN,
      ]);
      failedAt(r.out, "install");
      expect(r.code, r.out).toBe(75);
      expect(r.causes.map((c) => c[0])).toEqual(["network"]);
    }
  }, 120_000);

  // Every 4xx at the failure point counts, not only the first line that
  // has one.
  it("keeps a 4xx red when an earlier line of the section had a 429", async () => {
    const r = await failStep(INSTALL, [
      STEP("caddy"),
      "curl: (22) The requested URL returned error: 429",
      "curl: (22) The requested URL returned error: 404",
      GITHUB_DOWN,
    ]);
    failedAt(r.out, "install");
    expect(r.code, r.out).toBe(1);
    expect(r.causes.map((c) => c[0])).toEqual(["product"]);
  }, 60_000);

  it("does not read an apt download size as an HTTP 4xx", async () => {
    const r = await failStep(INSTALL, [
      STEP("packages"),
      "Get:5 http://archive.ubuntu.com/ubuntu noble/main amd64 jq amd64 1.7.1-3build1 [404 kB]",
      "E: Failed to fetch http://archive.ubuntu.com/ubuntu/pool/main/t/tmux/tmux_3.4-1build1_amd64.deb  Could not connect to archive.ubuntu.com:80 (91.189.91.81), connection timed out",
      `[isomux-install] apt could not download from: archive.ubuntu.com. ${ADVICE}`,
    ]);
    failedAt(r.out, "install");
    expect(r.code, r.out).toBe(75);
    expect(r.causes.map((c) => c[0])).toEqual(["network"]);
  }, 60_000);

  it("ignores the network advice on a warning line", async () => {
    const r = await failStep(INSTALL, [
      STEP("packages"),
      `[isomux-install] warning: apt could not download from: archive.ubuntu.com. ${ADVICE}`,
      "[isomux-install] ERROR: the office did not answer within 60 s",
    ]);
    failedAt(r.out, "install");
    expect(r.code, r.out).toBe(1);
    expect(r.causes.map((c) => c[0])).toEqual(["product"]);
  }, 60_000);

  // install.sh survives a failed GitHub CLI install: apt_report_hosts prints
  // the advice without "warning:", and the install goes on.
  it("ignores a network sign from an earlier install section", async () => {
    const r = await failStep(INSTALL, [
      STEP("github-cli"),
      `[isomux-install] apt could not download from: cli.github.com. ${ADVICE}`,
      "[isomux-install] warning: could not install GitHub CLI. The office will continue without it. Install it later with: apt-get install gh",
      STEP("service"),
      "[isomux-install] ERROR: isomux.service did not start",
    ]);
    failedAt(r.out, "install");
    expect(r.code, r.out).toBe(1);
    expect(r.causes.map((c) => c[0])).toEqual(["product"]);
  }, 60_000);

  it("classifies apt-mirrors failing with both mirrors in box-image as network", async () => {
    const r = await failStep(BOX_IMAGE, [
      "#9 [4/5] RUN isomux-smoke-apt-mirrors update && apt-get install -y",
      MIRRORS_RETRY,
      MIRRORS_DOWN,
      'ERROR: failed to solve: process "/bin/sh -c isomux-smoke-apt-mirrors update" did not complete successfully: exit code: 1',
    ]);
    failedAt(r.out, "box-image");
    expect(r.code, r.out).toBe(75);
    expect(r.causes.map((c) => c[0])).toEqual(["network"]);
  }, 60_000);

  it("keeps a box-image failure red when apt's errors were repaired by the second update", async () => {
    const r = await failStep(BOX_IMAGE, [
      "#9 Err:1 http://archive.ubuntu.com/ubuntu noble InRelease",
      "#9   Temporary failure resolving 'archive.ubuntu.com'",
      "#9 W: Failed to fetch http://archive.ubuntu.com/ubuntu/dists/noble/InRelease  Temporary failure resolving 'archive.ubuntu.com'",
      "#9 E: Failed to fetch http://security.ubuntu.com/ubuntu/dists/noble-security/InRelease  503  Service Unavailable [IP: 91.189.91.82 80]",
      "#9   Cannot initiate the connection to security.ubuntu.com:80 (2620:2d:4000:1::101). - connect (101: Network is unreachable)",
      MIRRORS_RETRY,
      "#9 Hit:1 http://mirrors.edge.kernel.org/ubuntu noble InRelease",
      "#10 [5/5] RUN test -x /usr/local/bin/missing",
      'ERROR: failed to solve: process "/bin/sh -c test -x /usr/local/bin/missing" did not complete successfully: exit code: 1',
    ]);
    failedAt(r.out, "box-image");
    expect(r.code, r.out).toBe(1);
    expect(r.causes.map((c) => c[0])).toEqual(["product"]);
  }, 60_000);

  // Task b5c1c32b: a failed DNS lookup is a network failure. Docker prints
  // Go's resolver error; bun prints DNSResolveFailed. The line is from CI's
  // log of 2026-11-22, when the CI box could not reach its DNS server.
  const DOCKER_DNS =
    '#2 ERROR: failed to authorize: failed to fetch anonymous token: Get "https://auth.docker.io/token?scope=repository%3Alibrary%2Fubuntu%3Apull&service=registry.docker.io": dial tcp: lookup auth.docker.io on [fd7a:115c:a1e0::53]:53: dial udp [fd7a:115c:a1e0::53]:53: connect: network is unreachable';
  const BUN_DNS =
    'error: DNSResolveFailed downloading tarball hono@4.9.0 from "https://registry.npmjs.org/hono/-/hono-4.9.0.tgz"';

  it("classifies a failed DNS lookup of the base image as network", async () => {
    const r = await failStep(BOX_IMAGE, [
      "#2 [internal] load metadata for docker.io/library/ubuntu:24.04",
      DOCKER_DNS,
      `ERROR: failed to build: failed to solve: ${DOCKER_DNS.slice(DOCKER_DNS.indexOf("failed to fetch"))}`,
    ]);
    failedAt(r.out, "box-image");
    expect(r.code, r.out).toBe(75);
    expect(r.causes.map((c) => c[0])).toEqual(["network"]);
  }, 60_000);

  // Every end of a failed lookup counts, with and without the server.
  it("classifies each failed Go lookup as network", async () => {
    for (const end of [
      "lookup registry-1.docker.io: no such host",
      "lookup auth.docker.io on 127.0.0.53:53: server misbehaving",
      "lookup auth.docker.io on 127.0.0.53:53: read udp 127.0.0.1:41000->127.0.0.53:53: i/o timeout",
    ]) {
      const r = await failStep(BOX_IMAGE, [
        `#2 ERROR: failed to do request: Head "https://registry-1.docker.io/v2/library/ubuntu/manifests/24.04": dial tcp: ${end}`,
      ]);
      failedAt(r.out, "box-image");
      expect(r.code, `${end}\n${r.out}`).toBe(75);
      expect(r.causes.map((c) => c[0])).toEqual(["network"]);
    }
  }, 120_000);

  it("classifies bun's DNSResolveFailed in the failing install section as network", async () => {
    const r = await failStep(INSTALL, [
      STEP("dependencies"),
      BUN_DNS,
      "[isomux-install] ERROR: bun install failed",
    ]);
    failedAt(r.out, "install");
    expect(r.code, r.out).toBe(75);
    expect(r.causes.map((c) => c[0])).toEqual(["network"]);
  }, 60_000);

  // A DNS sign counts only at the failure point, as the other network signs.
  it("ignores a failed DNS lookup from an earlier install section or on a warning line", async () => {
    for (const [before, label] of [
      [[STEP("dependencies"), BUN_DNS, STEP("service")], "earlier section"],
      [
        [
          STEP("service"),
          `[isomux-install] warning: ${DOCKER_DNS.slice(DOCKER_DNS.indexOf("dial tcp"))}`,
        ],
        "warning line",
      ],
    ] as const) {
      const r = await failStep(INSTALL, [
        ...before,
        "[isomux-install] ERROR: isomux.service did not start",
      ]);
      failedAt(r.out, "install");
      expect(r.code, `${label}\n${r.out}`).toBe(1);
      expect(r.causes.map((c) => c[0])).toEqual(["product"]);
    }
  }, 120_000);

  it("keeps a 4xx red as product when the section also has a failed DNS lookup", async () => {
    const r = await failStep(INSTALL, [
      STEP("caddy"),
      BUN_DNS,
      "curl: (22) The requested URL returned error: 404",
      GITHUB_DOWN,
    ]);
    failedAt(r.out, "install");
    expect(r.code, r.out).toBe(1);
    expect(r.causes.map((c) => c[0])).toEqual(["product"]);
  }, 60_000);

  // Task a7a055bf: the npm registry answered 403 for many packages of one bun
  // install, and some minutes later 200. Refusals for several packages are the
  // registry; a refusal for one package can be a wrong pin.
  const refused = (path: string, status = 403, level = "error") =>
    `${level}: GET https://registry.npmjs.org/${path} - ${status}`;
  const URI_JS = "uri-js/-/uri-js-4.4.1.tgz";
  const TYPES_NODE = "@types/node/-/node-25.5.0.tgz";
  const EE_FIRST = "ee-first/-/ee-first-1.1.1.tgz";
  const many = (status = 403) =>
    [URI_JS, TYPES_NODE, EE_FIRST].map((path) => refused(path, status));
  // Each row fails the installer's bun install step with these lines.
  async function expectInstallCause(
    rows: [label: string, lines: string[]][],
    cause: "network" | "product",
  ) {
    for (const [label, lines] of rows) {
      const r = await failStep(INSTALL, [STEP("build-isomux"), ...lines]);
      failedAt(r.out, "install");
      expect(
        r.causes.map((c) => c[0]),
        `${label}\n${r.out}`,
      ).toEqual([cause]);
      expect(r.code, label).toBe(cause === "network" ? 75 : 1);
    }
  }

  it("classifies registry refusals for several packages as network", async () => {
    await expectInstallCause(
      [
        ["403", many()],
        ["429", many(429)],
        ["503", many(503)],
        [
          "packages of one scope",
          ["node", "react", "bun"].map((n) =>
            refused(`@types/${n}/-/${n}-1.0.0.tgz`),
          ),
        ],
        [
          "one name in several scopes",
          ["types", "babel", "eslint"].map((s) =>
            refused(`@${s}/node/-/node-1.0.0.tgz`),
          ),
        ],
        // An optional package: bun goes on without it.
        [
          "a wrong pin on a warn line",
          [...many(), refused(URI_JS, 404, "warn")],
        ],
      ],
      "network",
    );
  }, 120_000);

  it("keeps registry refusals for one or two packages red as product", async () => {
    await expectInstallCause(
      [
        [
          "one package, repeated and in several versions",
          ["4.4.1", "4.4.1", "4.4.0", "4.3.0"].map((v) =>
            refused(`uri-js/-/uri-js-${v}.tgz`),
          ),
        ],
        // The manifest URL of a scoped package has its slash encoded.
        [
          "two packages, one with both URL forms",
          [refused(URI_JS), refused(TYPES_NODE), refused("@types%2fnode")],
        ],
        [
          "warn lines",
          [URI_JS, TYPES_NODE, EE_FIRST].map((p) => refused(p, 403, "warn")),
        ],
      ],
      "product",
    );
  }, 120_000);

  it("keeps many registry refusals red as product when one answer names a wrong pin", async () => {
    await expectInstallCause(
      [404, 401].map((status) => [
        String(status),
        [...many(), refused("hono/-/hono-99.0.0.tgz", status)],
      ]),
      "product",
    );
  }, 60_000);

  it("ignores registry refusals from an earlier install section", async () => {
    const r = await failStep(INSTALL, [
      STEP("build-isomux"),
      ...many(),
      STEP("service"),
      "[isomux-install] ERROR: isomux.service did not start",
    ]);
    failedAt(r.out, "install");
    expect(r.code, r.out).toBe(1);
    expect(r.causes.map((c) => c[0])).toEqual(["product"]);
  }, 60_000);

  // BuildKit puts a step number and a time before each line, and repeats the
  // end of a failed step with the time only.
  it("reads registry refusals in an image build's output", async () => {
    for (const [lines, cause, code] of [
      [many(), "network", 75],
      [[refused(URI_JS)], "product", 1],
    ] as const) {
      const r = await failStep(BOX_IMAGE, [
        ...lines.map((l) => `#12 14.84 ${l}`),
        "------",
        ...lines.map((l) => `14.84 ${l}`),
        "------",
        'ERROR: failed to build: failed to solve: process "/bin/sh -c bun install --frozen-lockfile" did not complete successfully: exit code: 1',
      ]);
      failedAt(r.out, "box-image");
      expect(
        r.causes.map((c) => c[0]),
        r.out,
      ).toEqual([cause]);
      expect(r.code).toBe(code);
    }
  }, 60_000);

  it("classifies a machine that did not start as vm", async () => {
    const r = await failStep(
      MACHINE,
      [
        "docker: Error response from daemon: failed to create task for container: stub.",
      ],
      125,
    );
    failedAt(r.out, "machine");
    expect(r.code, r.out).toBe(75);
    expect(r.causes.map((c) => c[0])).toEqual(["vm"]);
  }, 60_000);

  it("classifies a Docker daemon that went away during the checks as vm", async () => {
    const r = await failStep(CHECKS, [
      "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?",
    ]);
    failedAt(r.out, "office-checks");
    expect(r.code, r.out).toBe(75);
    expect(r.causes.map((c) => c[0])).toEqual(["vm"]);
  }, 60_000);

  // Task 91aa554f: only Docker and the k3d node take part in the import.
  it("classifies a failed image import into the cluster as vm", async () => {
    const r = await failStep(
      "^exec .* ctr .*import",
      [
        "ctr: short read: expected 2226327 bytes but got 293344: unexpected EOF",
      ],
      1,
      "kubernetes",
    );
    failedAt(r.out, "cluster");
    expect(r.code, r.out).toBe(75);
    expect(r.causes.map((c) => c[0])).toEqual(["vm"]);
    expect(r.deletes).toEqual(["k3d cluster delete isomux-verify"]);
  }, 60_000);

  it("keeps a failed office check red as product", async () => {
    const r = await failStep(CHECKS, [
      "FAIL claim: the invite link answered 500",
    ]);
    failedAt(r.out, "office-checks");
    expect(r.code, r.out).toBe(1);
    expect(r.causes.map((c) => c[0])).toEqual(["product"]);
    expect(r.causes[0]![1]).not.toBe("");
  }, 60_000);

  it("does not pass on a step command's own exit 75 without a sign", async () => {
    const r = await failStep(
      INSTALL,
      [STEP("service"), "[isomux-install] ERROR: isomux.service did not start"],
      75,
    );
    failedAt(r.out, "install");
    expect(r.code, r.out).toBe(1);
    expect(r.causes.map((c) => c[0])).toEqual(["product"]);
  }, 60_000);

  it("prints no cause line when every step passes", async () => {
    const r = await failStep("^no-such-docker-call$", []);
    expect(r.code, r.out).toBe(0);
    expect(r.causes).toEqual([]);
  }, 60_000);
});

// Task 95430591: CI's ceiling SIGKILLs run.sh, so a step stalled in a slow
// apt download got no cause and no retry. With SMOKE_DEADLINE_SECONDS, run.sh
// stops the running step itself, classifies it and cleans up. Each run starts
// in a session of its own (detached), and nothing in it starts another: a
// process still in that session after run.sh exits was left behind.
// Most cases wait out a 3 s deadline, so they run at the same time.
describe.concurrent("run.sh step deadline", () => {
  const bases: string[] = [];
  const newBase = () => {
    const base = makeBase();
    bases.push(base);
    return base;
  };
  afterAll(() => {
    for (const base of bases) rmSync(base, { recursive: true, force: true });
  });

  // The session of a process, from /proc/<pid>/stat, or undefined for a
  // zombie (a killed process init has not reaped yet) or a process gone.
  const sessionOf = (pid: number | string) => {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      // Fields after the command name: state ppid pgrp session ...
      const [state, , , session] = stat
        .slice(stat.lastIndexOf(")") + 2)
        .split(" ");
      return state === "Z" ? undefined : Number(session);
    } catch {
      return undefined;
    }
  };

  // The live processes of the session, other than its leader.
  const inSession = (session: number) =>
    readdirSync("/proc")
      .filter((entry) => /^\d+$/.test(entry) && Number(entry) !== session)
      .filter((entry) => sessionOf(entry) === session)
      .map(Number);

  // A killed process is reaped by init a moment later: poll briefly. Each
  // left process as "<pid> <command line>".
  const leftovers = async (session: number) => {
    const until = Date.now() + 3_000;
    let left = inSession(session);
    while (left.length > 0 && Date.now() < until) {
      await Bun.sleep(50);
      left = inSession(session);
    }
    return left.map((pid) => {
      try {
        const argv = readFileSync(`/proc/${pid}/cmdline`, "utf8");
        return `${pid} ${argv.split("\0").join(" ").trim()}`;
      } catch {
        return `${pid} (gone)`;
      }
    });
  };

  const hangPids = (base: string) => {
    const file = join(base, "hang-pids");
    return existsSync(file)
      ? readFileSync(file, "utf8").split(/\s+/).filter(Boolean).map(Number)
      : [];
  };

  const killAll = (session: number) => {
    for (const pid of inSession(session)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
  };

  const spawnRun = (
    base: string,
    path: string,
    env: Record<string, string>,
  ) => {
    const child = Bun.spawn(["bash", RUN_SH, path], {
      env: {
        ...process.env,
        ...env,
        PATH: `${base}:${process.env.PATH}`,
        STUB_MODE: "passes",
        SMOKE_LOG_DIR: join(base, "logs"),
      },
      stdout: "pipe",
      stderr: "pipe",
      detached: true,
    });
    // The enabling condition of the leftover check: run.sh leads its session.
    expect(sessionOf(child.pid)).toBe(child.pid);
    return { child, session: child.pid };
  };

  // run.sh to its end, or SIGKILLed with its group after boundMs (a run that
  // does not stop its hung step: the stubs hang for 30 s).
  async function runWithin(
    base: string,
    path: string,
    env: Record<string, string>,
    boundMs = 15_000,
  ) {
    const { child, session } = spawnRun(base, path, env);
    const started = performance.now();
    const bound = setTimeout(() => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }, boundMs);
    try {
      const [stdout, stderr] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      const code = await child.exited;
      const ms = performance.now() - started;
      const out = stdout + stderr;
      const left = await leftovers(session);
      return {
        code,
        out,
        ms,
        left,
        calls: readFileSync(join(base, "calls.log"), "utf8"),
        causes: out
          .split("\n")
          .map((l) => /^\[smoke:[^\]]+\] cause: (\w+) \(/.exec(l)?.[1])
          .filter((c) => c !== undefined),
      };
    } finally {
      clearTimeout(bound);
      killAll(session);
    }
  }

  const hangOut = (base: string, lines: string[]) => {
    const file = join(base, "hang-out.txt");
    writeFileSync(file, `${lines.join("\n")}\n`);
    return file;
  };

  // The enabling condition of a stopped step: the stub hung, with a child.
  const hung = (base: string) => {
    const pids = hangPids(base);
    expect(pids.length).toBeGreaterThanOrEqual(2);
    return pids;
  };

  it("stops a box image build stalled in an apt download at the deadline as network, and cleans up", async () => {
    const base = newBase();
    const r = await runWithin(base, "installer-gate", {
      SMOKE_DEADLINE_SECONDS: "3",
      STUB_HANG_MATCH: "^build ",
      // BuildKit's plain progress prefixes each line of the RUN; apt's last
      // fetch line is followed by an empty line.
      STUB_HANG_OUT: hangOut(base, [
        "#7 [2/3] RUN --mount=type=secret,id=apt-order apt-get install -y git",
        "#7 11.92 Get:12 http://mirrors.edge.kernel.org/ubuntu noble-updates/main amd64 git-man all 1:2.43.0-1ubuntu7.3 [1100 kB]",
        "",
      ]),
    });
    hung(base);
    expect(r.out).toMatch(/FAIL at step box-image /);
    expect(r.code, r.out).toBe(75);
    expect(r.causes).toEqual(["network"]);
    // run.sh's own cleanup ran, and nothing of the step is left.
    expect(r.calls).toMatch(/^docker rm -f isomux-smoke-installer-gate-/m);
    expect(r.left).toEqual([]);
  }, 30_000);

  it("counts apt's other fetch lines in the install step as network", async () => {
    const base = newBase();
    const r = await runWithin(base, "installer-gate", {
      SMOKE_DEADLINE_SECONDS: "3",
      STUB_HANG_MATCH: String.raw`bash /root/install\.sh$`,
      STUB_HANG_OUT: hangOut(base, [
        "[isomux-install] --- step: packages",
        "Hit:1 http://archive.ubuntu.com/ubuntu noble InRelease",
      ]),
    });
    hung(base);
    expect(r.out).toMatch(/FAIL at step install /);
    expect(r.code, r.out).toBe(75);
    expect(r.causes).toEqual(["network"]);
    expect(r.left).toEqual([]);
  }, 30_000);

  it("stops a hung step run by a shell function as product when its log shows no download", async () => {
    // The archive probe is a function of run.sh; its curl hangs.
    const base = newBase();
    const r = await runWithin(base, "installer-gate", {
      SMOKE_DEADLINE_SECONDS: "3",
      STUB_ARCHIVE: "hangs",
    });
    hung(base);
    expect(r.out).toMatch(/FAIL at step ubuntu-archive /);
    expect(r.code, r.out).toBe(1);
    expect(r.causes).toEqual(["product"]);
    expect(r.calls).toMatch(/^docker rm -f isomux-smoke-installer-gate-/m);
    expect(r.left).toEqual([]);
  }, 30_000);

  it("keeps a non-apt last line at the deadline as product", async () => {
    const base = newBase();
    const r = await runWithin(base, "installer-gate", {
      SMOKE_DEADLINE_SECONDS: "3",
      STUB_HANG_MATCH: "^build ",
      STUB_HANG_OUT: hangOut(base, [
        "#7 [2/3] RUN --mount=type=secret,id=apt-order apt-get install -y git",
        "#7 11.92 Setting up git-man (1:2.43.0-1ubuntu7.3) ...",
      ]),
    });
    hung(base);
    expect(r.out).toMatch(/FAIL at step box-image /);
    expect(r.code, r.out).toBe(1);
    expect(r.causes).toEqual(["product"]);
    expect(r.left).toEqual([]);
  }, 30_000);

  it("leaves a run that ends before its deadline alone, with nothing behind", async () => {
    const base = newBase();
    const r = await runWithin(base, "installer-gate", {
      SMOKE_DEADLINE_SECONDS: "60",
    });
    expect(r.code, r.out).toBe(0);
    expect(r.causes).toEqual([]);
    expect(r.ms).toBeLessThan(20_000);
    expect(r.left).toEqual([]);
  }, 30_000);

  it("stops the running step and cleans up when run.sh gets SIGTERM", async () => {
    const base = newBase();
    const { child, session } = spawnRun(base, "installer-gate", {
      STUB_HANG_MATCH: "^build ",
    });
    try {
      const until = Date.now() + 10_000;
      while (hangPids(base).length < 2 && Date.now() < until)
        await Bun.sleep(50);
      const pids = hung(base);
      // The instrument sees the hung step's processes while they run.
      expect(inSession(session)).toEqual(expect.arrayContaining(pids));
      process.kill(child.pid, "SIGTERM");
      const code = await Promise.race([
        child.exited,
        Bun.sleep(10_000).then(() => "still running"),
      ]);
      expect(code).toBe(143);
      expect(readFileSync(join(base, "calls.log"), "utf8")).toMatch(
        /^docker rm -f isomux-smoke-installer-gate-/m,
      );
      expect(await leftovers(session)).toEqual([]);
    } finally {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // Already gone.
      }
      killAll(session);
      await child.exited;
    }
  }, 30_000);
});
