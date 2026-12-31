// deploy/install.sh and the package lock: the wait before each apt call.
//
// A new cloud server runs its own package update on its first boot. Behind a
// slow mirror it held the lock for about 12 minutes, and the installer gave up
// after 2.
//
// The installer's definitions are sourced without its main, with its real ERR
// trap. The clock is a stand-in: only `sleep` moves it. lslocks, systemctl and
// apt-get are stand-ins that answer from a timeline in seconds.

import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

const SOURCE = readFileSync(
  new URL("./install.sh", import.meta.url).pathname,
  "utf8",
);
const DEFINITIONS = SOURCE.slice(0, SOURCE.lastIndexOf('\nmain "$@"'));
const LIMIT = 1800;
const HOLDER = "unattended-upgr";
const HOLDER_PID = "4242";
const SSH_SESSION = "0::/user.slice/user-0.slice/session-1.scope";
const NEVER = 1_000_000;

const fixtures: string[] = [];
afterAll(() => {
  for (const dir of fixtures.splice(0)) rmSync(dir, { recursive: true });
});

interface Timeline {
  // Seconds between two looks at the lock. A larger step keeps a case that
  // runs to the limit cheap; its times are then multiples of it.
  poll?: number;
  // When the package lock is held: [from, to) each.
  held?: [number, number][];
  // cloud-init of this boot: its last unit is queued from 0, runs from
  // `starts` and ends at `ends`. Absent: it ended before the installer began.
  cloudInit?: { starts?: number; ends: number };
  // The installer's own /proc/self/cgroup.
  cgroup?: string;
  // The holder lets go between the last look at the lock and its name.
  holderGone?: boolean;
  noSystemctl?: boolean;
  dryRun?: boolean;
  // What runs. The default is the first apt call of an install.
  body?: string;
}

function run(t: Timeline) {
  const poll = t.poll ?? 10;
  const fix = mkdtempSync(join(tmpdir(), "isomux-apt-lock-"));
  fixtures.push(fix);
  for (const f of ["calls", "log"]) writeFileSync(join(fix, f), "");
  writeFileSync(join(fix, "cgroup"), `${t.cgroup ?? SSH_SESSION}\n`);
  writeFileSync(
    join(fix, "run.sh"),
    `${DEFINITIONS}
APT_LOCK_POLL_SECONDS=${poll}
SELF_CGROUP_FILE="$FIX/cgroup"
DRY_RUN="${t.dryRun ? "1" : ""}"
NOW=0
HELD="${(t.held ?? []).map(([from, to]) => `${from}-${to}`).join(" ")}"
CLOUD_STARTS=${t.cloudInit?.starts ?? 0}
CLOUD_ENDS=${t.cloudInit?.ends ?? 0}
sleep() {
  NOW=$((NOW + $1))
  ((NOW < 20000)) || { echo "the wait does not end"; exit 99; }
}
log() {
  printf '%s %s\\n' "$NOW" "$*" >> "$FIX/log"
  printf '%s\\n' "$*"
}
# The columns the caller asks for, one row per lock file, padded as lslocks
# pads them.
lslocks() {
  local span columns="" column file row
  while (($#)); do
    case $1 in
      -o | --output) columns=$2; shift ;;
      --output=*) columns=\${1#*=} ;;
    esac
    shift
  done
  [[ -z "${t.holderGone ? "1" : ""}" || $columns != *COMMAND* ]] || return 0
  for span in $HELD; do
    ((NOW >= \${span%-*} && NOW < \${span#*-})) || continue
    for file in /var/lib/dpkg/lock-frontend /var/lib/dpkg/lock /var/cache/apt/archives/lock; do
      row=""
      for column in \${columns//,/ }; do
        case $column in
          PID) row+="\${row:+ }   ${HOLDER_PID}" ;;
          PATH) row+="\${row:+ }$file" ;;
          COMMAND) row+="\${row:+ }${HOLDER}" ;;
        esac
      done
      printf '%s\\n' "$row"
    done
  done
  # A lock that is not a package lock.
  [[ $columns == *COMMAND* ]] || echo /run/other.lock
}
systemctl() {
  [[ -z "${t.noSystemctl ? "1" : ""}" ]] || return 127
  [[ $1 == show && " $* " == *" cloud-final"* ]] || return 0
  local job="" state=active
  if ((NOW < CLOUD_ENDS)); then
    job=77 state=activating
    ((NOW >= CLOUD_STARTS)) || state=inactive
  fi
  case " $* " in
    *Job*) echo "$job" ;;
    *ActiveState*) echo "$state" ;;
  esac
}
apt-get() { printf '%s %s\\n' "$NOW" "$*" >> "$FIX/calls"; }
timeout() {
  while [[ $1 == -* ]]; do shift; done
  shift
  "$@"
}
step install-packages
${t.body ?? "refresh_apt_lists"}
`,
  );
  const result = Bun.spawnSync(["bash", join(fix, "run.sh")], {
    env: { PATH: "/usr/bin:/bin", HOME: fix, TMPDIR: fix, FIX: fix },
    timeout: 4_000,
    killSignal: "SIGKILL",
  });
  const timed = (file: string) =>
    readFileSync(join(fix, file), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const at = line.indexOf(" ");
        return { at: Number(line.slice(0, at)), text: line.slice(at + 1) };
      });
  const log = timed("log");
  return {
    poll,
    code: result.exitCode,
    out: `${result.stdout}${result.stderr}`,
    calls: timed("calls"),
    // The lines about the wait: all but the step's own.
    log: log.filter((l) => !l.text.startsWith("--- step:")),
    lastLine: log.at(-1)?.text ?? "",
  };
}

// apt ran once, at `at` or at the next look after it, and nothing failed.
function expectAptAt(r: ReturnType<typeof run>, at: number) {
  expect(r.out).not.toContain("INSTALL FAILED");
  expect(r.code).toBe(0);
  expect(r.calls).toHaveLength(1);
  expect(r.calls[0]!.at).toBeGreaterThanOrEqual(at);
  expect(r.calls[0]!.at).toBeLessThanOrEqual(at + r.poll);
}

describe("install.sh: the wait for the package lock", () => {
  for (const [name, body, heldFor] of [
    ["update", "refresh_apt_lists", 720],
    ["install", "apt_get install -y curl", LIMIT],
  ] as const) {
    it(`apt-get ${name} outwaits a lock held for ${heldFor} seconds`, () => {
      const r = run({ held: [[0, heldFor]], body, poll: 30 });
      expectAptAt(r, heldFor);
      expect(r.calls[0]!.text).toContain(`DPkg::Lock::Timeout=${LIMIT} `);
    });
  }

  it("fails past the limit, and the last line names the holder once", () => {
    const r = run({ held: [[0, NEVER]], poll: 30 });
    expect(r.code).toBe(100);
    expect(r.calls).toEqual([]);
    expect(r.out).toContain("INSTALL FAILED at step: install-packages");
    expect(r.log.at(-1)!.at).toBe(LIMIT);
    expect(r.lastLine.split(HOLDER)).toHaveLength(2);
    expect(r.lastLine.split(HOLDER_PID)).toHaveLength(2);
  });

  it("gives a whole last line when the holder lets go at the limit", () => {
    const ordinary = run({ body: "false" }).lastLine;
    const r = run({ held: [[0, NEVER]], holderGone: true, poll: 30 });
    expect(r.code).toBe(100);
    expect(r.lastLine).not.toBe(ordinary);
    // No gap where the name would be.
    expect(r.lastLine).not.toMatch(/\(\W*\)|\s{2}|\s[,.;:)]|process\W*[,.;)]/);
  });

  it("drops that last line once the installer went on to another step", () => {
    const ordinary = run({ body: "false" });
    expect(ordinary.code).toBe(1);
    const r = run({
      poll: 30,
      held: [[0, NEVER]],
      body: "rc=0\nrefresh_apt_lists || rc=$?\n[[ $rc == 100 ]]\nstep next\nfalse",
    });
    expect(r.out).toContain("INSTALL FAILED at step: next");
    expect(r.lastLine).toBe(ordinary.lastLine);
  });

  it("does not wait in a dry run", () => {
    const r = run({
      held: [[0, NEVER]],
      cloudInit: { ends: NEVER },
      dryRun: true,
      body: 'refresh_apt_lists\napt_get install -y curl\necho "ENDED AT $NOW"',
    });
    expect(r.code).toBe(0);
    expect(r.out).toContain("ENDED AT 0\n");
    expect(r.calls).toEqual([]);
  });

  it("says that it still waits, each minute", () => {
    for (const t of [
      { held: [[0, 300]] },
      // The lock is free for up to 100 seconds at a time.
      {
        held: [
          [100, 110],
          [210, 220],
        ],
        cloudInit: { ends: 300 },
      },
    ] satisfies Timeline[]) {
      const r = run(t);
      expectAptAt(r, 300);
      const times = r.log.map((l) => l.at);
      expect(times[0]).toBe(0);
      expect(times.length).toBeLessThanOrEqual(7);
      for (const [i, at] of [...times, 300].entries())
        if (i > 0) expect(at - times[i - 1]!).toBeLessThanOrEqual(60 + r.poll);
    }
  });
});

describe("install.sh: the first-boot update of a new server", () => {
  it("waits for its end through the moments with a free lock", () => {
    const r = run({
      held: [
        [20, 140],
        [170, 700],
      ],
      cloudInit: { starts: 10, ends: 720 },
    });
    expectAptAt(r, 720);
  });

  it("counts a free lock from the last time it was held", () => {
    const r = run({
      held: [
        [0, 10],
        [110, 120],
        [220, 230],
      ],
      cloudInit: { ends: 300 },
    });
    expectAptAt(r, 300);
  });

  // For example user data that starts the installer through `su -`.
  it("goes on after 2 minutes of a free lock when cloud-init never ends", () => {
    expectAptAt(run({ cloudInit: { ends: NEVER } }), 120);
  });

  it("goes on at the limit when the lock is free then", () => {
    const held = Array.from(
      { length: 200 },
      (_, i) => [i * 120 + 60, i * 120 + 120] as [number, number],
    );
    expectAptAt(run({ poll: 30, held, cloudInit: { ends: NEVER } }), LIMIT);
  });

  it("is waited for once: a later apt call looks at the lock alone", () => {
    const r = run({
      held: [[200, 300]],
      cloudInit: { ends: NEVER },
      body: `refresh_apt_lists
apt_get install -y first
sleep $((200 - NOW))
apt_get install -y second`,
    });
    expect(r.code).toBe(0);
    expect(r.calls.map((c) => c.at)).toEqual([120, 120, 300]);
  });

  it("is over, or there is no cloud-init: apt starts at once", () => {
    for (const t of [{}, { noSystemctl: true }] satisfies Timeline[]) {
      const r = run(t);
      expectAptAt(r, 0);
      expect(r.log).toEqual([]);
    }
  });
});

describe("install.sh: started by cloud-init, as user data", () => {
  for (const cgroup of [
    "0::/system.slice/cloud-final.service",
    "0::/system.slice/cloud-init-main.service",
    "0::/system.slice/cloud-config.service/inner",
    "12:pids:/system.slice/cloud-final.service\n1:name=systemd:/system.slice/cloud-final.service",
  ])
    it(`does not wait for cloud-init to end: ${JSON.stringify(cgroup)}`, () => {
      const r = run({ cgroup, cloudInit: { ends: NEVER } });
      expectAptAt(r, 0);
      expect(r.log).toEqual([]);
    });

  it("still waits for a held lock", () => {
    const r = run({
      cgroup: "0::/system.slice/cloud-final.service",
      held: [[0, 300]],
      cloudInit: { ends: NEVER },
    });
    expectAptAt(r, 300);
  });

  it("is not assumed from another unit with a like name", () => {
    const r = run({
      cgroup: "0::/system.slice/my-cloud-agent.service",
      cloudInit: { ends: 100 },
    });
    expectAptAt(r, 100);
  });
});
