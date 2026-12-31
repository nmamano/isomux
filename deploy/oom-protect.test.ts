// deploy/oom-protect.sh - the kill-order logic, exercised against a fake /proc.
//
// This task (c5b4e89e) exists because the original verification trusted
// `systemctl show`, which reports the value that was ASKED for. The kernel held
// something else for a week and nobody noticed. So the behaviour that has to be
// pinned here is not "the tool writes a number" but "the tool reads the number
// back and says so when it did not take" - a later refactor that quietly drops
// the readback would recreate the July bug exactly.
//
// Real pids cannot be used: the interesting cases are a refused write and a pid
// that gets recycled mid-stamp, neither of which is reproducible on demand
// against a live /proc. The script therefore reads and writes through a
// PROC_ROOT variable, and these tests point it at a directory tree they build.
// `main "$@"` is stripped from the copy under test so the functions can be
// sourced; a separate test pins that the real script still calls it.

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  readFileSync,
  writeFileSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  chmodSync,
  existsSync,
  readdirSync,
  symlinkSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { MACHINE_NOW } from "../server/memory-guard.ts";
import {
  OFFICE_GROUPS_ENV,
  splitOfficeGroups,
} from "../server/office-groups.ts";

const SCRIPT = new URL("./oom-protect.sh", import.meta.url).pathname;
const SRC = readFileSync(SCRIPT, "utf8");

let dir = "";
let testable = "";
let mainable = "";

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "oom-protect-test-"));
  testable = join(dir, "sourceable.sh");
  // Everything except the entry point call, so sourcing runs no side effects.
  const body = SRC.replace(/\nmain "\$@"\n$/, "\n");
  expect(body).not.toBe(SRC);
  writeFileSync(testable, body);
  // A second copy that CAN be run as an unprivileged user: the root guard
  // removed, and the /proc seam taken from the environment. The exit status of
  // `--restamp` is what the timer's unit reports to systemd, so it has to be
  // exercised through main itself and not through the function underneath.
  // (`deploy/harden-ssh.test.ts` strips that script's root guard the same way;
  // the guard is pinned separately below so stripping it cannot hide a
  // removal.)
  mainable = join(dir, "mainable.sh");
  const unguarded = SRC.replace(
    /^ {2}\[\[ \$EUID -eq 0 \]\] \|\| \{\n[^}]*\}\n/m,
    "",
  ).replace("\nPROC_ROOT=/proc\n", "\nPROC_ROOT=${PROC_ROOT:-/proc}\n");
  expect(unguarded).not.toContain("EUID");
  expect(unguarded).toContain("PROC_ROOT:-/proc");
  writeFileSync(mainable, unguarded);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A fake /proc holding one process: a start time, a score, and a cgroup. */
function fakeProc(
  procRoot: string,
  pid: number,
  opts: {
    starttime?: number;
    score?: string;
    comm?: string;
    cgroup?: string;
    ppid?: number;
    readOnlyScore?: boolean;
  } = {},
): string {
  const d = join(procRoot, String(pid));
  mkdirSync(d, { recursive: true });
  const comm = opts.comm ?? "bun";
  // Laid out as the kernel does: field 1 the pid, field 2 the name in parens,
  // field 3 the state, then filler up to the start time at field 22. Tests pass
  // names containing spaces and parens, which is what breaks naive splitting.
  const pad = Array(18).fill("0").join(" ");
  writeFileSync(
    join(d, "stat"),
    `${pid} (${comm}) S ${pad} ${opts.starttime ?? 12345} 0 0\n`,
  );
  const score = join(d, "oom_score_adj");
  writeFileSync(score, `${opts.score ?? "0"}\n`);
  if (opts.readOnlyScore) chmodSync(score, 0o444);
  writeFileSync(join(d, "comm"), `${comm}\n`);
  writeFileSync(join(d, "cgroup"), `${opts.cgroup ?? "0::/init.scope"}\n`);
  writeFileSync(
    join(d, "status"),
    `Name:\t${comm}\nPPid:\t${opts.ppid ?? 1}\n`,
  );
  return d;
}

/** Source the script with PROC_ROOT pointed at `procRoot`, then run `code`. */
async function run(
  procRoot: string,
  code: string,
): Promise<{ out: string; exit: number }> {
  const proc = Bun.spawn(
    [
      "bash",
      "-c",
      // `set +e` AFTER sourcing: the script sets `-e` itself, and every case
      // here deliberately provokes a non-zero return we then want to inspect.
      `source ${testable}; set +e; PROC_ROOT=${procRoot}; DRY_RUN=""; ${code}`,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [out, err] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { out: out + err, exit: await proc.exited };
}

describe("stamp_pid: the readback that this task exists for", () => {
  it("confirms a value it can actually verify in the kernel", async () => {
    const root = mkdtempSync(join(dir, "proc-ok-"));
    fakeProc(root, 42, { score: "0" });
    const { out } = await run(
      root,
      `stamp_pid 42 -500 "the office"; echo "rc=$?"`,
    );
    expect(out).toContain("confirmed");
    expect(out).toContain("oom_score_adj=-500");
    expect(out).toContain("rc=0");
    expect(readFileSync(join(root, "42", "oom_score_adj"), "utf8").trim()).toBe(
      "-500",
    );
  });

  it("reports the REAL value, loudly, when the write is refused", async () => {
    // The July failure in miniature: the ask is -500, the kernel keeps 100, and
    // the tool must say so rather than report the value it wanted.
    const root = mkdtempSync(join(dir, "proc-refused-"));
    fakeProc(root, 42, { score: "100", readOnlyScore: true });
    const { out } = await run(
      root,
      `stamp_pid 42 -500 "the office"; echo "rc=$?"`,
    );
    expect(out).toContain("kill order NOT applied");
    expect(out).toContain("asked for -500");
    expect(out).toContain("the kernel reports 100");
    expect(out).toContain("rc=1");
    expect(out).not.toContain("confirmed");
  });

  it("does not claim success when the pid was recycled mid-stamp", async () => {
    // The identity check has to bracket the READBACK, not just the write: a
    // stranger that happens to hold the requested value would otherwise be
    // reported as a confirmed success. Start times differ, so it must not be.
    const root = mkdtempSync(join(dir, "proc-recycled-"));
    fakeProc(root, 42, { score: "0" });
    // A marker file, not a shell variable: stamp_pid calls this inside a
    // command substitution, so a counter kept in a variable would be lost with
    // the subshell and both reads would return the same value.
    const { out } = await run(
      root,
      `proc_starttime() {
         if [[ -e ${root}/seen ]]; then echo 999; else touch ${root}/seen; echo 111; fi
       }
       stamp_pid 42 -500 "the office"; echo "rc=$?"`,
    );
    expect(out).toContain("exited mid-write");
    expect(out).toContain("rc=1");
    expect(out).not.toContain("confirmed");
  });

  it("authenticates the READBACK, not just the write", async () => {
    // Pins the ordering, which the case above cannot: there, the two start
    // times differ, so any ordering warns. The real hole was narrower - a
    // process that exits AFTER the identity check and before the value is read.
    // Both start times then come from the original while the value comes from
    // whatever inherited the pid, and a stranger holding the asked-for value by
    // coincidence reads as a confirmed success.
    //
    // Simulated by a stub that keeps the identity stable but rewrites the score
    // to the requested value on its second call, standing in for the stranger.
    // The write itself is refused, so the only way -500 can appear is from the
    // impostor. Read the value before the second identity check and this
    // reports success against the wrong process; read it after and it does not.
    const root = mkdtempSync(join(dir, "proc-impostor-"));
    fakeProc(root, 42, { score: "100", readOnlyScore: true });
    const score = join(root, "42", "oom_score_adj");
    const { out } = await run(
      root,
      `proc_starttime() {
         if [[ -e ${root}/seen ]]; then chmod 644 ${score}; echo -500 > ${score}
         else touch ${root}/seen; fi
         echo 111
       }
       stamp_pid 42 -500 "the office"; echo "rc=$?"`,
    );
    expect(out).not.toContain("confirmed");
    expect(out).toContain("kill order NOT applied");
    expect(out).toContain("the kernel reports 100");
    expect(out).toContain("rc=1");
  });

  it("treats a vanished process as unconfirmed, not as success", async () => {
    const root = mkdtempSync(join(dir, "proc-gone-"));
    fakeProc(root, 42, { score: "0" });
    const { out } = await run(
      root,
      `proc_starttime() { echo ""; }
       stamp_pid 42 -500 "the office"; echo "rc=$?"`,
    );
    expect(out).toContain("exited mid-write");
    expect(out).toContain("rc=1");
  });

  it("is a silent no-op for a pid that is not there at all", async () => {
    const root = mkdtempSync(join(dir, "proc-empty-"));
    mkdirSync(root, { recursive: true });
    const { out } = await run(root, `stamp_pid 999 -500 "gone"; echo "rc=$?"`);
    expect(out).toContain("rc=1");
    expect(out).not.toContain("warning");
    expect(out).not.toContain("confirmed");
  });

  it("changes nothing under --dry-run", async () => {
    const root = mkdtempSync(join(dir, "proc-dry-"));
    fakeProc(root, 42, { score: "7" });
    const { out } = await run(
      root,
      `DRY_RUN=1; stamp_pid 42 -500 "the office"; echo "rc=$?"`,
    );
    expect(out).toContain("DRY-RUN");
    expect(out).toContain("rc=0");
    expect(readFileSync(join(root, "42", "oom_score_adj"), "utf8").trim()).toBe(
      "7",
    );
  });

  it("reads the start time past a process name containing spaces", async () => {
    const root = mkdtempSync(join(dir, "proc-spacey-"));
    fakeProc(root, 42, { comm: "we ird (name", starttime: 8675309 });
    const { out } = await run(root, `proc_starttime 42`);
    expect(out.trim()).toBe("8675309");
  });
});

describe("find_user_isomux_pid: the unit's first process, not the agents in it", () => {
  const USER_CG =
    "0::/user.slice/user-1000.slice/user@1000.service/app.slice/isomux.service";

  it("picks the service root over its own descendants", async () => {
    // The office and everything it spawns share one cgroup, so the one whose
    // parent sits outside the cgroup is the one that counts.
    const root = mkdtempSync(join(dir, "proc-user-"));
    fakeProc(root, 500, { cgroup: USER_CG, ppid: 1 });
    fakeProc(root, 501, { cgroup: USER_CG, ppid: 500, comm: "claude" });
    fakeProc(root, 502, { cgroup: USER_CG, ppid: 501, comm: "bun" });
    const { out } = await run(root, `find_user_isomux_pid`);
    expect(out.trim()).toBe("500");
  });

  it("is never an agent's orphan in a split unit, also one of an earlier start", async () => {
    const root = mkdtempSync(join(dir, "proc-user-split-"));
    // Its parent is the user manager, as the server's is.
    fakeProc(root, 400, { cgroup: `${USER_CG}/agents`, ppid: 1, comm: "sh" });
    const none = await run(root, `find_user_isomux_pid`);
    expect(none.out.trim()).toBe("");
    fakeProc(root, 500, { cgroup: `${USER_CG}/office`, ppid: 1 });
    fakeProc(root, 501, { cgroup: `${USER_CG}/agents`, ppid: 500 });
    const { out } = await run(root, `find_user_isomux_pid`);
    expect(out.trim()).toBe("500");
  });

  it("stamps and confirms a user-level office when there is one", async () => {
    const root = mkdtempSync(join(dir, "proc-user2-"));
    // An ExecStart that runs the server itself: one process, no outer bun.
    fakeProc(root, 500, {
      cgroup: USER_CG,
      ppid: 1,
      comm: "isomux",
      score: "100",
    });
    const { out } = await run(root, `configure_user_level_office`);
    expect(out).toContain("found a user-level office (pid 500)");
    expect(out).toContain("oom_score_adj=-500 confirmed");
    // The old advice was "re-run this tool after restarts". A timer does it now
    // (task b584901d), and telling an operator to do it by hand again would be
    // both wrong and, per Nil, not an acceptable answer in the first place.
    expect(out).not.toContain("re-run this tool");
  });
});

describe("--restamp: what the timer runs every minute", () => {
  const USER_CG =
    "0::/user.slice/user-1000.slice/user@1000.service/app.slice/isomux.service";

  /** Drive the real `main --restamp`, exactly as the timer's unit does. */
  async function runRestamp(
    procRoot: string,
  ): Promise<{ out: string; exit: number }> {
    const proc = Bun.spawn(["bash", mainable, "--restamp"], {
      env: { ...process.env, PROC_ROOT: procRoot },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    return { out: out + err, exit: await proc.exited };
  }

  // The unit of docs/hosting/blocks/service.md: the user manager starts
  // "bun run dev", and the server is a process below that bun (task a7fd02df).
  const MANAGER = 90;
  const OUTER = 500;
  const SERVER = 501;

  function fakeManager(root: string): void {
    fakeProc(root, MANAGER, {
      cgroup: "0::/user.slice/user-1000.slice/user@1000.service/init.scope",
      comm: "systemd",
      score: "100",
    });
  }

  function fakeOuter(
    root: string,
    opts: Parameters<typeof fakeProc>[2] = {},
  ): void {
    const own = { ppid: MANAGER, starttime: 8000, score: "200" };
    fakeProc(root, OUTER, { cgroup: USER_CG, ...own, ...opts });
  }

  function fakeServer(
    root: string,
    opts: Parameters<typeof fakeProc>[2] = {},
  ): void {
    const own = { ppid: OUTER, starttime: 9000, score: "200" };
    fakeProc(root, SERVER, {
      ...{ cgroup: USER_CG, comm: "isomux" },
      ...own,
      ...opts,
    });
  }

  const scoreOf = (root: string, pid: number): string =>
    readFileSync(join(root, String(pid), "oom_score_adj"), "utf8").trim();

  /** The pids the output calls the office itself, with a confirmed score. */
  const confirmedOffices = (out: string): string[] =>
    [
      ...out.matchAll(
        /^\[[\w-]+\] +user-level office \(pid (\d+)\).*confirmed/gm,
      ),
    ].map((m) => m[1]);

  it.each([
    ["200", "200", ["501"]],
    // What the tool left behind before it knew the two apart.
    ["-500", "200", ["501"]],
    // The outer bun's end stops the unit, and the server with it.
    ["200", "-500", null],
  ])(
    "protects the server and the bun that started it (outer at %s, server at %s)",
    async (outer, server, confirmed) => {
      const root = mkdtempSync(join(dir, "proc-restamp-pair-"));
      fakeManager(root);
      fakeOuter(root, { score: outer });
      fakeServer(root, { score: server });
      const first = await runRestamp(root);
      expect([scoreOf(root, OUTER), scoreOf(root, SERVER)]).toEqual([
        "-500",
        "-500",
      ]);
      if (confirmed) expect(confirmedOffices(first.out)).toEqual(confirmed);
      expect(confirmedOffices(first.out)).not.toContain(String(OUTER));
      expect(first.exit).toBe(0);
      // The whole login session is not this tool's to protect.
      expect(scoreOf(root, MANAGER)).toBe("100");
      // The timer's next run has nothing to do, and says nothing.
      expect(await runRestamp(root)).toEqual({ out: "", exit: 0 });
    },
  );

  it("protects a shell between the two as well", async () => {
    const root = mkdtempSync(join(dir, "proc-restamp-shell-"));
    fakeManager(root);
    fakeOuter(root);
    fakeProc(root, 510, {
      ...{ cgroup: USER_CG, ppid: OUTER, comm: "sh" },
      ...{ starttime: 8500, score: "200" },
    });
    fakeServer(root, { ppid: 510 });
    const { exit } = await runRestamp(root);
    expect([OUTER, 510, SERVER].map((pid) => scoreOf(root, pid))).toEqual([
      "-500",
      "-500",
      "-500",
    ]);
    expect(exit).toBe(0);
  });

  it("claims nothing for the office while the UI builds, and stamps the server once it is there", async () => {
    const root = mkdtempSync(join(dir, "proc-restamp-building-"));
    fakeManager(root);
    fakeOuter(root);
    const building = await runRestamp(root);
    expect(scoreOf(root, OUTER)).toBe("-500");
    expect(building.out).toContain(`pid ${OUTER}`);
    expect(confirmedOffices(building.out)).toEqual([]);
    expect(building.exit).toBe(0);
    expect(await runRestamp(root)).toEqual({ out: "", exit: 0 });

    fakeServer(root);
    const running = await runRestamp(root);
    expect(scoreOf(root, SERVER)).toBe("-500");
    expect(confirmedOffices(running.out)).toEqual([String(SERVER)]);
    expect(running.exit).toBe(0);
  });

  it.each([
    ["the server", SERVER, OUTER],
    ["the outer bun", OUTER, SERVER],
  ])(
    "fails the run when the stamp of %s could not be verified, and still stamps the other",
    async (_what, refused, other) => {
      // systemd is the only thing watching this. Exiting 0 on a refused write
      // would write a minute-by-minute history of success for protection that
      // is not there - the same lie about a written-but-ineffective value that
      // started all of this (task c5b4e89e).
      const root = mkdtempSync(join(dir, "proc-restamp-refused-"));
      fakeManager(root);
      fakeOuter(root, { readOnlyScore: refused === OUTER });
      fakeServer(root, { readOnlyScore: refused === SERVER });
      const { out, exit } = await runRestamp(root);
      expect(out).toContain("kill order NOT applied");
      expect(confirmedOffices(out)).toEqual(
        other === SERVER ? [String(SERVER)] : [],
      );
      expect(scoreOf(root, other)).toBe("-500");
      expect(exit).toBe(1);
    },
  );

  // An agent can run an office of its own, whose server has the same name.
  // Their pids are below the server's, so neither the order of /proc nor the
  // name alone finds the right one.
  it.each([
    // One group: what an agent started is younger than the server.
    { shape: "a unit in one group", office: "", agents: "", start: 10000 },
    // Split: one that outlived an earlier start of the unit can be older.
    {
      ...{ shape: "a split unit", office: "/office", agents: "/agents" },
      start: 7000,
    },
  ])(
    "leaves the agents and their own offices alone in $shape",
    async ({ office, agents, start }) => {
      const root = mkdtempSync(join(dir, "proc-restamp-agents-"));
      fakeManager(root);
      fakeOuter(root, { cgroup: USER_CG + office });
      fakeServer(root, { cgroup: USER_CG + office });
      const theirs = { cgroup: USER_CG + agents, score: "300" };
      const claude = { ppid: SERVER, comm: "claude", starttime: start };
      fakeProc(root, 400, { ...theirs, ...claude });
      const scratch = { comm: "isomux", starttime: start + 1 };
      fakeProc(root, 401, { ...theirs, ...scratch, ppid: 400 });
      // An orphan: its parent is the user manager, as the outer bun's is.
      fakeProc(root, 402, { ...theirs, ...scratch, ppid: MANAGER });
      const { out, exit } = await runRestamp(root);
      expect([OUTER, SERVER].map((pid) => scoreOf(root, pid))).toEqual([
        "-500",
        "-500",
      ]);
      expect([400, 401, 402].map((pid) => scoreOf(root, pid))).toEqual([
        "300",
        "300",
        "300",
      ]);
      expect(confirmedOffices(out)).toEqual([String(SERVER)]);
      expect(exit).toBe(0);
    },
  );

  it("leaves a full run best-effort when a stamp is refused", async () => {
    // The opposite call from the timer's: an interactive run has earlyoom, the
    // tiers, swappiness and swap still to do, and aborting over one refused
    // write would cost the operator all of it. The warning is the signal there.
    const root = mkdtempSync(join(dir, "proc-full-refused-"));
    fakeManager(root);
    fakeOuter(root, { readOnlyScore: true });
    fakeServer(root, { readOnlyScore: true });
    const { out } = await run(
      root,
      `configure_user_level_office; echo "rc=$?"`,
    );
    expect(out).toContain("kill order NOT applied");
    expect(out).toContain("rc=0");
  });

  // Every hosted box: the office is a system unit and carries -500 from its
  // unit file. The timer is installed there anyway and must cost nothing, and
  // a full run passes over the user-level step.
  it.each(["1", ""])(
    "stays quiet on a box with no user-level office at all (RESTAMP=%p)",
    async (restamp) => {
      const root = mkdtempSync(join(dir, "proc-restamp-none-"));
      fakeProc(root, 600, { cgroup: "0::/system.slice/isomux.service" });
      const { out } = await run(
        root,
        `RESTAMP=${restamp}; configure_user_level_office; echo "rc=$?"`,
      );
      expect(out).not.toContain("found a user-level office");
      expect(out).toContain("rc=0");
    },
  );
});

describe("the re-stamp timer", () => {
  it("installs units that run THIS copy of the tool, once a minute", async () => {
    const root = mkdtempSync(join(dir, "proc-timer-"));
    const { out } = await run(root, `DRY_RUN=1; install_restamp_timer`);
    // A box set up before --restamp existed has an older copy at the canonical
    // path, and the unit points there. Refreshing it is not optional: the old
    // copy would answer --restamp with a usage error every single minute.
    expect(out).toContain("install -D -m 755");
    expect(out).toContain("/usr/local/sbin/isomux-oom-protect");
    expect(out).toContain(
      "ExecStart=/usr/local/sbin/isomux-oom-protect --restamp",
    );
    expect(out).toContain("OnUnitActiveSec=1min");
    expect(out).toContain("OnBootSec=1min");
    expect(out).toContain("systemctl enable --now isomux-oom-restamp.timer");
    // A oneshot on a one-minute timer costs a Starting/Finished pair per run
    // unless PID 1's own messages about it are filtered too. LogLevelMax does
    // that; SyslogLevel is what keeps the tool's output from falling below the
    // same ceiling and disappearing with them.
    expect(out).toContain("LogLevelMax=notice");
    expect(out).toContain("SyslogLevel=notice");
  });

  it("swaps the copy in by rename, never writing it in place", async () => {
    // The timer may be starting a run from that exact path right now, and
    // truncating the file underneath it would hand the shell half a script.
    const root = mkdtempSync(join(dir, "proc-timer-atomic-"));
    const { out } = await run(root, `DRY_RUN=1; install_restamp_timer`);
    const staged = out.match(
      /install -D -m 755 \S+ (\/usr\/local\/sbin\/isomux-oom-protect\.new\.\d+)/,
    );
    expect(staged).not.toBeNull();
    // Staged first, then renamed onto the real name, in that order.
    const stagedPath = staged?.[1] as string;
    expect(out).toContain(
      `mv -f ${stagedPath} /usr/local/sbin/isomux-oom-protect`,
    );
    expect(out.indexOf("install -D -m 755")).toBeLessThan(
      out.indexOf("mv -f "),
    );
  });

  it("does not copy the tool over itself when it IS the installed copy", async () => {
    // The hosted path: deploy/install.sh writes the tool to the canonical path
    // and runs it from there, so there is nothing to refresh.
    const root = mkdtempSync(join(dir, "proc-timer-self-"));
    const { out } = await run(
      root,
      `DRY_RUN=1; OOM_TOOL_PATH=${testable}; install_restamp_timer`,
    );
    expect(out).not.toContain("install -D -m 755");
    expect(out).not.toContain("mv -f");
    expect(out).toContain(`ExecStart=${testable} --restamp`);
  });
});

describe("the kill-order tiers", () => {
  /**
   * configure_kill_order with everything that touches the box stubbed out, so
   * the tier table itself can be read off its output: which unit got a drop-in,
   * and what score went into it.
   */
  async function tiers(): Promise<string> {
    const root = mkdtempSync(join(dir, "proc-tiers-"));
    const { out } = await run(
      root,
      [
        // write_file's stdin is the drop-in body; label each line with its
        // destination so unit and score can be asserted together.
        `write_file() { local p=$1; sed "s|^|${"$"}{p}: |"; }`,
        `systemctl() { echo 0; }`,
        `run() { :; }`,
        `configure_user_level_office() { :; }`,
        `install_restamp_timer() { :; }`,
        `configure_kill_order`,
      ].join("; "),
    );
    return out;
  }

  it("keeps the box reachable: ssh and tailscaled last of all", async () => {
    const out = await tiers();
    expect(out).toContain(
      "/etc/systemd/system/ssh.service.d/isomux-oom.conf: OOMScoreAdjust=-900",
    );
    expect(out).toContain(
      "/etc/systemd/system/tailscaled.service.d/isomux-oom.conf: OOMScoreAdjust=-900",
    );
  });

  // Task 193b8d38. During the capacity benchmark earlyoom killed systemd-resolved
  // off a box under memory pressure and it never came back; the box answered ssh
  // and every liveness probe for three hours while nothing on it could resolve a
  // hostname. earlyoom's --avoid did not save it, and cannot: it is a 300-point
  // bias, and every small daemon on a box sits at the same oom_score of 666, so
  // the ordering among them is arbitrary. A negative score is what moves them
  // off the list, and it applies to the kernel's own killer too.
  it("keeps the box usable: the daemons whose death is silent", async () => {
    const out = await tiers();
    // Ubuntu already ships dbus at -900 and journald at -250, so neither is
    // here; every unit below was measured running at 0 on a real box.
    for (const unit of [
      "systemd-resolved",
      "systemd-networkd",
      "systemd-logind",
    ]) {
      expect(out).toContain(
        `/etc/systemd/system/${unit}.service.d/isomux-oom.conf: OOMScoreAdjust=-900`,
      );
    }
  });

  // The three-hour half of the same incident. resolved was killed five times in
  // two seconds (it restarts at RestartSec=0), hit systemd's default limit of
  // five starts per ten seconds, and stayed `failed` long after the pressure
  // was gone. Protecting a daemon from being chosen while leaving it unable to
  // come back fixes the cheaper half of the outage.
  it("lets a unit it protects come back, however often it is killed", async () => {
    const out = await tiers();
    // Every unit oom_tier touches, so the invariant this test states is the one
    // it pins: a later change that made the guard conditional on the tier, or
    // skipped the units nobody thinks about, would otherwise pass here.
    for (const unit of [
      "ssh",
      "tailscaled",
      "systemd-resolved",
      "systemd-networkd",
      "systemd-logind",
      "caddy",
      "isomux",
    ]) {
      const file = `/etc/systemd/system/${unit}.service.d/isomux-oom.conf`;
      expect(out).toContain(`${file}: StartLimitIntervalSec=0`);
      // Retrying forever without a backoff would spin on a unit that cannot
      // start at all, which is what the rate limit used to prevent.
      expect(out).toContain(`${file}: RestartSec=5s`);
    }
  });

  it("gives only Caddy the ruled on-failure restart policy", async () => {
    const out = await tiers();
    expect(out).toContain(
      "/etc/systemd/system/caddy.service.d/isomux-oom.conf: Restart=on-failure",
    );
    for (const unit of ["ssh", "isomux"]) {
      expect(out).not.toContain(
        `/etc/systemd/system/${unit}.service.d/isomux-oom.conf: Restart=`,
      );
    }
  });

  it("keeps the office above the agents it starts, not below them", async () => {
    const out = await tiers();
    expect(out).toContain(
      "/etc/systemd/system/isomux.service.d/isomux-oom.conf: OOMScoreAdjust=-500",
    );
    expect(out).toContain(
      "/etc/systemd/system/caddy.service.d/isomux-oom.conf: OOMScoreAdjust=-500",
    );
  });
});

describe("office memory cap", () => {
  async function runCap(opts: {
    memMib: number;
    dryRun?: boolean;
    running?: boolean;
    mismatch?: boolean;
    /** memory.high of the running office, "max" when not given. */
    high?: number;
  }) {
    const root = mkdtempSync(join(dir, "memory-cap-"));
    const meminfo = join(root, "meminfo");
    const dropin = join(root, "20-memory.conf");
    const cgroupRoot = join(root, "cgroup");
    const cgroup = "/system.slice/isomux.service";
    const cgroupDir = join(cgroupRoot, cgroup);
    writeFileSync(meminfo, `MemTotal:       ${opts.memMib * 1024} kB\n`);
    if (opts.running) {
      mkdirSync(cgroupDir, { recursive: true });
      const maxMib = Math.floor(((opts.memMib - 1024) * 85) / 100);
      writeFileSync(
        join(cgroupDir, "memory.max"),
        `${opts.mismatch ? 1 : maxMib * 1024 * 1024}\n`,
      );
      writeFileSync(join(cgroupDir, "memory.high"), `${opts.high ?? "max"}\n`);
      writeFileSync(
        join(cgroupDir, "memory.swap.max"),
        `${6144 * 1024 * 1024}\n`,
      );
    }
    // The user drop-in, /proc, id and runuser are pointed away from the real
    // box: this block covers the system unit only, and the user-level office
    // on the test machine (if any) must not change its result.
    const procRoot = join(root, "proc");
    mkdirSync(procRoot);
    const script = `
source ${testable}
MEMINFO_PATH=${meminfo}
OFFICE_MEMORY_DROPIN=${dropin}
OFFICE_USER_MEMORY_DROPIN=${join(root, "user-20-memory.conf")}
RUNNER_MEMORY_DROPIN=${join(root, "runner-20-memory.conf")}
CGROUP_ROOT=${cgroupRoot}
PROC_ROOT=${procRoot}
DRY_RUN=${opts.dryRun ? "1" : '""'}
systemctl() {
  if [[ $1 == daemon-reload ]]; then echo daemon-reload; return 0; fi
  if [[ "$*" == "show isomux.service "* ]]; then ${opts.running ? `echo ${cgroup}` : "return 1"}; return 0; fi
  if [[ $1 == show ]]; then return 0; fi
  return 1
}
id() { echo "unexpected id call"; return 1; }
runuser() { echo "unexpected runuser call"; return 1; }
configure_office_memory_cap
`;
    const proc = Bun.spawn(["bash", "-c", script], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    const out = stdout + stderr;
    expect(out).not.toContain("unexpected");
    const exit = await proc.exited;
    return {
      out,
      exit,
      dropin: existsSync(dropin) ? readFileSync(dropin, "utf8") : null,
    };
  }

  // The cap is 85% of the RAM less 1 GiB. A MemoryHigh there slowed every
  // process of the office, the server among them, and ended none (task
  // 61268af1). Written out and not only left out: a reload then resets a
  // running office.
  it("writes the measured entry-box values, a fixed 6 GiB swap cap and no brake", async () => {
    const r = await runCap({ memMib: 7941 });
    expect(r.exit).toBe(0);
    expect(r.dropin).toMatch(/^MemoryMax=5879M$/m);
    expect(r.dropin).toMatch(/^MemoryHigh=infinity$/m);
    expect(r.dropin).toContain("MemorySwapMax=6144M");
    expect(r.out).toContain("daemon-reload");
  });

  // server/office-groups.ts makes the groups. Only the memory controller:
  // more would change how the box shares CPU time between its services.
  it("lets the office split its unit, and says so to the start that can", async () => {
    const { dropin } = await runCap({ memMib: 7941 });
    expect(dropin).toMatch(/^Delegate=memory$/m);
    expect(dropin).toMatch(
      new RegExp(`^Environment=${OFFICE_GROUPS_ENV}=1$`, "m"),
    );
  });

  // With the split still on, one process that outlived the stop makes systemd
  // refuse each later start (219/CGROUP). A failure of the line itself must
  // not count, and it runs in the unit's .control group.
  it.each([
    ["a split unit", ["office", "agents", ".control"], "/.control", "-memory"],
    ["a split unit, from its own folder", ["office", "agents"], "", "-memory"],
    ["a unit that is not split", [".control"], "/.control", "untouched"],
  ])("turns the split off after the stop of %s", async (_n, made, at, want) => {
    const { dropin } = await runCap({ memMib: 7941 });
    const [, line] = /^ExecStopPost=-\/bin\/sh -c '(.*)'$/m.exec(dropin!)!;
    const root = mkdtempSync(join(dir, "stop-post-"));
    const unit = join(root, "cg", "isomux.service");
    for (const name of made) mkdirSync(join(unit, name), { recursive: true });
    writeFileSync(join(unit, "cgroup.subtree_control"), "untouched\n");
    writeFileSync(join(root, "self"), `0::/isomux.service${at}\n`);
    // As systemd reads it.
    const text = line.replaceAll("$$", "$").replaceAll("%%", "%");
    expect(text).toContain("/proc/self/cgroup");
    expect(text).toContain("/sys/fs/cgroup");
    const proc = Bun.spawn([
      "/bin/sh",
      "-c",
      text
        .replaceAll("/proc/self/cgroup", join(root, "self"))
        .replaceAll("/sys/fs/cgroup", join(root, "cg")),
    ]);
    await proc.exited;
    const control = readFileSync(join(unit, "cgroup.subtree_control"), "utf8");
    expect(control.trim()).toBe(want);
  });

  it("does not make a previously usable box below 4 GiB smaller", async () => {
    const r = await runCap({ memMib: 2048 });
    expect(r.exit).toBe(0);
    expect(r.dropin).toBeNull();
    expect(r.out).toContain("leaving the office uncapped");
    expect(r.out).toContain("below 4096 MiB");
  });

  it("keeps dry-run non-mutating and prints the generated unit file", async () => {
    const r = await runCap({ memMib: 7941, dryRun: true });
    expect(r.exit).toBe(0);
    expect(r.dropin).toBeNull();
    expect(r.out).toContain("would write");
    expect(r.out).toContain("MemoryMax=5879M");
    expect(r.out).toContain("MemorySwapMax=6144M");
  });

  it("reads all three effective cgroup values back", async () => {
    const ok = await runCap({ memMib: 7941, running: true });
    expect(ok.out).toContain(
      "office memory cap confirmed in the running cgroup",
    );
    const bad = await runCap({
      memMib: 7941,
      running: true,
      mismatch: true,
    });
    expect(bad.out).toContain("office memory cap NOT confirmed");
    expect(bad.out).toContain("kernel reports 1/");
    // The brake of an older version is still on.
    const braked = await runCap({ memMib: 7941, running: true, high: 1 });
    expect(braked.out).toContain("office memory cap NOT confirmed");
    expect(braked.exit).toBe(0);
    // Task 644649b3: only --fit-box turns an unconfirmed readback into a
    // failed run. The install keeps going, under the script's own set -e.
    expect(bad.exit).toBe(0);
  });
});

// Task c48c6009. A user-level office (systemctl --user isomux, the shape in
// docs/hosting/blocks/service.md) used to get no cap while the run said one
// would apply. The cap now also goes into the drop-in directory every user
// manager reads for isomux.service, and a running user-level office's manager
// is reloaded so the cap applies without a restart. The run reports what the
// kernel holds, as on the system-unit shape.
describe("office memory cap on a user-level office", () => {
  const UID = 1001;
  const USER = "operator";
  const USER_CGROUP = `/user.slice/user-${UID}.slice/user@${UID}.service/app.slice/isomux.service`;
  const SYSTEM_CGROUP = "/system.slice/isomux.service";
  // 7941 MiB of RAM: the entry-box values pinned in the block above.
  const MAX = 5879 * 1024 * 1024;
  const HIGH = "max";
  const SWAP = 6144 * 1024 * 1024;

  function writeCgroup(d: string, max: string, high: string, swap: string) {
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "memory.max"), `${max}\n`);
    writeFileSync(join(d, "memory.high"), `${high}\n`);
    writeFileSync(join(d, "memory.swap.max"), `${swap}\n`);
  }

  async function runUserCap(opts: {
    memMib?: number;
    dryRun?: boolean;
    userOffice?: boolean;
    systemOffice?: boolean;
    reload?: "applies" | "mismatch" | "fails";
    unknownUid?: boolean;
    /** The server's group in a split unit. */
    group?: string;
  }) {
    const root = mkdtempSync(join(dir, "user-memory-cap-"));
    const meminfo = join(root, "meminfo");
    const systemDropin = join(root, "system", "20-memory.conf");
    const userDropin = join(root, "user", "20-memory.conf");
    const cgroupRoot = join(root, "cgroup");
    const procRoot = join(root, "proc");
    const calls = join(root, "runuser-calls");
    mkdirSync(procRoot);
    writeFileSync(calls, "");
    writeFileSync(
      meminfo,
      `MemTotal:       ${(opts.memMib ?? 7941) * 1024} kB\n`,
    );
    const userDir = join(cgroupRoot, USER_CGROUP);
    if (opts.userOffice) {
      // The server, whose parent is outside the unit's cgroup.
      const cgroup = `0::${USER_CGROUP}${opts.group ?? ""}`;
      fakeProc(procRoot, 4242, { cgroup, ppid: 1 });
      // Before the reload the user manager has not applied the drop-in.
      writeCgroup(userDir, "max", "max", "max");
    }
    if (opts.systemOffice) {
      writeCgroup(
        join(cgroupRoot, SYSTEM_CGROUP),
        `${MAX}`,
        `${HIGH}`,
        `${SWAP}`,
      );
    }
    // The stub reload does what the real one does on success: the user
    // manager re-reads the drop-in and writes it into the unit's cgroup. So a
    // confirmed readback is only possible after a reload that ran.
    const reload = opts.reload ?? "applies";
    const onReload =
      reload === "fails"
        ? "return 1"
        : `printf '%s\\n' ${reload === "mismatch" ? 1 : MAX} >${userDir}/memory.max
  printf '%s\\n' ${HIGH} >${userDir}/memory.high
  printf '%s\\n' ${SWAP} >${userDir}/memory.swap.max
  return 0`;
    const script = `
source ${testable}
MEMINFO_PATH=${meminfo}
OFFICE_MEMORY_DROPIN=${systemDropin}
OFFICE_USER_MEMORY_DROPIN=${userDropin}
RUNNER_MEMORY_DROPIN=${join(root, "runner", "20-memory.conf")}
CGROUP_ROOT=${cgroupRoot}
PROC_ROOT=${procRoot}
DRY_RUN=${opts.dryRun ? "1" : '""'}
systemctl() {
  if [[ $1 == daemon-reload ]]; then echo daemon-reload; return 0; fi
  if [[ "$*" == "show isomux.service "* ]]; then ${opts.systemOffice ? `echo ${SYSTEM_CGROUP}` : "return 1"}; return 0; fi
  if [[ $1 == show ]]; then return 0; fi
  return 1
}
id() {
  ${opts.unknownUid ? "return 1" : ""}
  if [[ $1 == -nu && $2 == ${UID} ]]; then echo ${USER}; return 0; fi
  return 1
}
runuser() {
  printf '%s\\n' "$*" >>${calls}
  ${onReload}
}
configure_office_memory_cap
echo "rc=$?"
`;
    const proc = Bun.spawn(["bash", "-c", script], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    const out = stdout + stderr;
    const lines = out.split("\n");
    return {
      out,
      exit: await proc.exited,
      warnings: lines.filter((l) => l.includes("warning:")),
      // Logged lines that report a cap in effect: they carry the values and
      // are not warnings. (A dry run prints the drop-in indented, untagged.)
      confirmations: lines.filter(
        (l) =>
          l.startsWith("[isomux-oom-protect]") &&
          l.includes("MemoryMax=5879M") &&
          !l.includes("warning:"),
      ),
      // Everything the run logged (the stub systemctl and rc= are untagged).
      tagged: lines.filter((l) => l.startsWith("[isomux-oom-protect]")),
      runuserCalls: readFileSync(calls, "utf8").split("\n").filter(Boolean),
      systemDropin: existsSync(systemDropin)
        ? readFileSync(systemDropin, "utf8")
        : null,
      userDropin: existsSync(userDropin)
        ? readFileSync(userDropin, "utf8")
        : null,
    };
  }

  it("writes the user drop-in with the system drop-in's content, also with no office running", async () => {
    const r = await runUserCap({});
    expect(r.out).toContain("rc=0");
    expect(r.systemDropin).toContain("MemoryMax=5879M");
    expect(r.userDropin).toBe(r.systemDropin);
    expect(r.runuserCalls).toEqual([]);
    // No office runs on either shape, so it names no unit: the old line
    // promised the cap "when isomux.service starts", which never happens on a
    // box whose office is a user unit.
    expect(r.out).not.toContain("isomux.service");
    expect(r.warnings).toEqual([]);
    expect(r.confirmations).toEqual([]);
  });

  it("writes no user drop-in below 4 GiB or on a dry run, and the dry run shows it", async () => {
    const small = await runUserCap({ memMib: 2048, userOffice: true });
    expect(small.out).toContain("rc=0");
    expect(small.userDropin).toBeNull();
    expect(small.runuserCalls).toEqual([]);
    const dry = await runUserCap({ dryRun: true });
    expect(dry.userDropin).toBeNull();
    expect(dry.out).toContain(join("user", "20-memory.conf"));
  });

  it.each([
    ["", undefined],
    // The cap is the unit's, not that of the server's group.
    [", in a split unit too", "/office"],
  ])(
    "reloads the running office's user manager as its user, then confirms the cap in its cgroup%s",
    async (_name, group) => {
      const r = await runUserCap({ userOffice: true, group });
      expect(r.out).toContain("rc=0");
      expect(r.runuserCalls).toEqual([
        `-u ${USER} -- env -i XDG_RUNTIME_DIR=/run/user/${UID} systemctl --user daemon-reload`,
      ]);
      expect(r.warnings).toEqual([]);
      expect(r.confirmations).toHaveLength(1);
      // The confirmation is the whole report: no "when the office starts".
      expect(r.tagged).toEqual(r.confirmations);
    },
  );

  it("warns with the kernel's values when the reload did not apply the cap", async () => {
    const r = await runUserCap({ userOffice: true, reload: "mismatch" });
    expect(r.out).toContain("rc=0");
    expect(r.runuserCalls).toHaveLength(1);
    expect(r.confirmations).toEqual([]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toContain(`${MAX}`);
    expect(r.warnings[0]).toContain("1/");
  });

  it("warns with the command to run when the reload fails, and does not stop the run", async () => {
    const r = await runUserCap({ userOffice: true, reload: "fails" });
    expect(r.out).toContain("rc=0");
    expect(r.userDropin).toContain("MemoryMax=5879M");
    expect(r.confirmations).toEqual([]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toContain("systemctl --user daemon-reload");
  });

  it("warns and does not reload when the office's uid has no user name", async () => {
    const r = await runUserCap({ userOffice: true, unknownUid: true });
    expect(r.out).toContain("rc=0");
    expect(r.runuserCalls).toEqual([]);
    expect(r.confirmations).toEqual([]);
    expect(r.warnings).toHaveLength(1);
  });

  it("only prints the reload on a dry run", async () => {
    const r = await runUserCap({ dryRun: true, userOffice: true });
    expect(r.out).toContain("rc=0");
    expect(r.runuserCalls).toEqual([]);
    // Nothing was applied, so nothing is read back or reported as missing.
    expect(r.warnings).toEqual([]);
    expect(r.confirmations).toEqual([]);
    const reloadLines = r.out
      .split("\n")
      .filter((l) => l.includes("systemctl --user daemon-reload"));
    expect(reloadLines).toHaveLength(1);
    expect(reloadLines[0]).toContain("DRY-RUN");
    expect(reloadLines[0]).toContain(`/run/user/${UID}`);
  });

  it("reports both shapes when a system office and a user-level office both run", async () => {
    const r = await runUserCap({ systemOffice: true, userOffice: true });
    expect(r.out).toContain("rc=0");
    expect(r.runuserCalls).toHaveLength(1);
    expect(r.warnings).toEqual([]);
    expect(r.confirmations).toHaveLength(2);
    expect(r.tagged).toEqual(r.confirmations);
  });
});

describe("swap sizing", () => {
  /**
   * A box with a given swap situation, as /proc reports it. `devices` is what
   * /proc/swaps lists; the sizes are MiB.
   */
  /**
   * Where the tool's own swapfile lives for these tests: a path that does not
   * exist, so the create branch cannot be short-circuited by whatever
   * /swapfile the machine running the tests happens to have.
   */
  const swapPath = () => join(dir, "swapfile-under-test");

  function fakeSwap(opts: {
    totalMib: number;
    usedMib?: number;
    availMib?: number;
    devices?: string[];
  }): string {
    const root = mkdtempSync(join(dir, "proc-swap-"));
    const used = opts.usedMib ?? 0;
    writeFileSync(
      join(root, "meminfo"),
      [
        `MemTotal:       ${8 * 1024 * 1024} kB`,
        `MemAvailable:   ${(opts.availMib ?? 6144) * 1024} kB`,
        `SwapTotal:      ${opts.totalMib * 1024} kB`,
        `SwapFree:       ${(opts.totalMib - used) * 1024} kB`,
        "",
      ].join("\n"),
    );
    const devices = opts.devices ?? (opts.totalMib > 0 ? [swapPath()] : []);
    writeFileSync(
      join(root, "swaps"),
      ["Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority"]
        .concat(
          devices.map((d) => `${d}\tfile\t\t${opts.totalMib * 1024}\t0\t-2`),
        )
        .join("\n") + "\n",
    );
    return root;
  }

  /**
   * configure_swap against that box, always dry: every case here is about the
   * decision, and the do-it path runs swapoff and mkswap for real. `diskMib` is
   * what the filesystem reports free, stubbed for the same reason /proc is -
   * otherwise the answers would depend on the machine running the tests.
   */
  const decide = (root: string, diskMib = 40960, extra = "") =>
    run(
      root,
      // Every command that could change this machine's swap is stubbed to
      // announce itself instead of running. That is what makes "leaves it
      // alone" testable as behaviour rather than as the absence of a word:
      // the advice text below deliberately CONTAINS "swapoff" and "mkswap",
      // so matching on the prose would prove nothing.
      `DRY_RUN=1; SWAPFILE=${swapPath()}; swap_fs_avail_mib() { echo ${diskMib}; };` +
        ` swapoff() { echo "RAN: swapoff $*"; }; swapon() { echo "RAN: swapon $*"; };` +
        ` mkswap() { echo "RAN: mkswap $*"; }; fallocate() { echo "RAN: fallocate $*"; };` +
        ` ${extra} configure_swap`,
    );

  it("creates 8 GiB on a box that has no swap at all", async () => {
    const { out } = await decide(fakeSwap({ totalMib: 0 }));
    expect(out).toContain("would create a 8192 MiB swap file");
  });

  // The load-bearing safety property, and the one an earlier draft of this got
  // wrong. Replacing live swap means swapoff, then a window where the old file
  // is deleted and the new one is not yet proven; a failure anywhere in it
  // leaves a running box with NO swap, unattended, mid-install. And /swapfile
  // is the conventional path on Ubuntu and cloud images, so finding swap there
  // does not make it ours to replace. Every case below asserts the same thing
  // from a different angle: existing swap is never touched.
  const destructive = /^RAN: /m;
  /** The advisory line the tool prints only when existing swap is undersized. */
  const TOO_SMALL = "this tool makes on a box with no swap";

  // Whatever the disk looks like: the has-swap check comes first.
  it.each([undefined, 5000])(
    "leaves the 2 GiB file an earlier install left behind exactly where it is (disk %p MiB)",
    async (diskMib) => {
      const { out } = await decide(
        fakeSwap({ totalMib: 2048, usedMib: 100 }),
        diskMib,
      );
      expect(out).toContain("swap already set up: 2048 MiB");
      expect(out).not.toMatch(destructive);
    },
  );

  // Left alone is not the same as unmentioned: 2 GiB exhausted is the worst
  // configuration measured, so the operator is told what this tool would make
  // and how to do it themselves when the box is quiet.
  it("tells the operator how to change a swap file that is too small", async () => {
    const { out } = await decide(fakeSwap({ totalMib: 2048 }));
    expect(out).toContain(TOO_SMALL);
    expect(out).toContain("8192 MiB");
    expect(out).toContain(`swapoff ${swapPath()}`);
    expect(out).toContain(`mkswap ${swapPath()}`);
  });

  it("says nothing about resizing when the box already has enough", async () => {
    const { out } = await decide(fakeSwap({ totalMib: 16384 }));
    expect(out).toContain("swap already set up: 16384 MiB");
    expect(out).not.toContain(TOO_SMALL);
  });

  // What an 8192 MiB file actually reports, measured: mkswap takes a page for
  // its header and SwapTotal is kB, so it comes back 1 MiB short. Compared
  // exactly, the tool would nag about its own correctly-sized swap file on
  // every single run.
  it("does not nag about the file it made itself", async () => {
    const { out } = await decide(fakeSwap({ totalMib: 8191 }));
    expect(out).not.toContain(TOO_SMALL);
  });

  // The advice is only right for a box whose swap IS the file this tool would
  // have made. Handing the swapfile recipe to someone running on a partition
  // tells them to swapoff a path that is not their swap and then to fallocate
  // over whatever is sitting there - the same unfounded /swapfile assumption
  // that kept the automatic resize out, pointed at the operator instead.
  it("leaves a swap partition alone, and does not prescribe a swapfile recipe", async () => {
    const { out } = await decide(
      fakeSwap({ totalMib: 2048, devices: ["/dev/sda2"] }),
    );
    expect(out).toContain("/dev/sda2");
    expect(out).toContain("depends on how this box's swap is set up");
    expect(out).not.toContain(`swapoff ${swapPath()}`);
    expect(out).not.toContain(`fallocate`);
    expect(out).not.toMatch(destructive);
  });

  // meminfo says there is swap and /proc/swaps lists nothing usable. The device
  // list is then not $SWAPFILE either, so the same rule keeps a command that
  // could target the wrong path from being printed on the strength of a number
  // alone.
  it("prescribes nothing when it cannot tell where the swap is", async () => {
    const { out } = await decide(fakeSwap({ totalMib: 2048, devices: [] }));
    expect(out).toContain("an unreadable device list");
    expect(out).not.toContain(`swapoff ${swapPath()}`);
    expect(out).not.toContain("fallocate");
  });

  it("says the same to a box with several swap devices", async () => {
    const { out } = await decide(
      fakeSwap({ totalMib: 2048, devices: [swapPath(), "/dev/zram0"] }),
    );
    expect(out).toContain("/dev/zram0");
    expect(out).toContain("depends on how this box's swap is set up");
    expect(out).not.toContain(`swapoff ${swapPath()}`);
    expect(out).not.toMatch(destructive);
  });

  // 8 GiB plus the headroom asks for 12 GiB of disk where the old 2 GiB default
  // asked for 6. Without a fallback this change would hand a small-disk box no
  // swap at all, which is worse than the 2 GiB it used to get.
  it("takes what fits when the disk is too small for the full size", async () => {
    const { out } = await decide(fakeSwap({ totalMib: 0 }), 9000);
    expect(out).toContain("would create a 4096 MiB swap file");
    expect(out).toContain("instead of 8192 MiB");
  });

  it("creates nothing when not even the old size fits", async () => {
    const { out } = await decide(fakeSwap({ totalMib: 0 }), 5000);
    expect(out).toContain("not creating a swap file");
  });
});

describe("the command line", () => {
  /** Run the real script (not the sourceable copy) as an unprivileged user. */
  async function runScript(
    ...args: string[]
  ): Promise<{ out: string; exit: number }> {
    const proc = Bun.spawn(["bash", SCRIPT, ...args], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    return { out: out + err, exit: await proc.exited };
  }

  it("takes --restamp and --dry-run together", async () => {
    // Both reach the root check, which is as far as an unprivileged run gets.
    // If either had been rejected we would see the usage text instead.
    const { out, exit } = await runScript("--restamp", "--dry-run");
    expect(out).toContain("must run as root");
    expect(out).not.toContain("Usage:");
    expect(exit).toBe(3);
  });

  // The update path: an update never adds swap or a memory cap to a box
  // installed without one. Each step is a stand-in that says it ran.
  it.each([
    [
      "--update-converge",
      [
        "install_earlyoom",
        "configure_earlyoom",
        // Only what this tool wrote before.
        "fit_office_memory_cap",
        "configure_kill_order",
        "install_fit_box_unit",
        "configure_swappiness",
      ],
    ],
    [
      "",
      [
        "install_earlyoom",
        "configure_earlyoom",
        "configure_office_memory_cap",
        "configure_kill_order",
        "install_fit_box_unit",
        "configure_swappiness",
        "configure_swap",
      ],
    ],
    // What the boot unit runs: the two fit steps and nothing of the install.
    ["--fit-box", ["fit_office_memory_cap", "grow_root_filesystem"]],
  ])("runs these steps for %p", (flag, steps) => {
    const STEPS = [
      "install_earlyoom",
      "configure_earlyoom",
      "configure_office_memory_cap",
      "configure_kill_order",
      "install_fit_box_unit",
      "configure_swappiness",
      "configure_swap",
      "fit_office_memory_cap",
      "grow_root_filesystem",
    ];
    // Task 644649b3: a boot unit that cannot be written must not fail an
    // install or an update, so its stand-in fails here.
    const FAILS = new Set(["install_fit_box_unit"]);
    const sourceable = readFileSync(mainable, "utf8").replace(
      /\nmain "\$@"\n$/,
      "\n",
    );
    expect(sourceable).not.toContain('\nmain "$@"');
    const script = join(dir, "converge.sh");
    writeFileSync(script, sourceable);
    const result = Bun.spawnSync([
      "bash",
      "-c",
      `source "$1"; ${STEPS.map((s) => `${s}() { echo "STEP ${s}"; return ${FAILS.has(s) ? 1 : 0}; };`).join(" ")} main ${flag}`,
      "_",
      script,
    ]);
    expect(result.exitCode).toBe(0);
    expect(
      result.stdout
        .toString()
        .split("\n")
        .filter((l) => l.startsWith("STEP "))
        .map((l) => l.slice(5)),
    ).toEqual(steps);
  });

  // The boot unit's verdict is this exit status: systemd records a failed unit
  // only when one of the two fit steps failed, and one failing step does not
  // keep the other from running.
  it.each([
    [0, 0, 0],
    [1, 0, 1],
    [0, 1, 1],
    [1, 1, 1],
  ])(
    "--fit-box with memory step rc=%p and disk step rc=%p exits %p",
    (memRc, diskRc, want) => {
      const sourceable = readFileSync(mainable, "utf8").replace(
        /\nmain "\$@"\n$/,
        "\n",
      );
      const script = join(dir, "fit-main.sh");
      writeFileSync(script, sourceable);
      const result = Bun.spawnSync([
        "bash",
        "-c",
        `source "$1"; fit_office_memory_cap() { echo "STEP fit"; return ${memRc}; }; ` +
          `grow_root_filesystem() { echo "STEP grow"; return ${diskRc}; }; main --fit-box`,
        "_",
        script,
      ]);
      expect(
        result.stdout
          .toString()
          .split("\n")
          .filter((l) => l.startsWith("STEP ")),
      ).toEqual(["STEP fit", "STEP grow"]);
      expect(result.exitCode).toBe(want);
    },
  );

  it("never restarts Caddy", () => {
    expect(
      SRC.split("\n")
        .filter((line) => !line.trimStart().startsWith("#"))
        .join("\n"),
    ).not.toContain("systemctl restart caddy");
  });

  it("still refuses an unknown flag", async () => {
    const { out, exit } = await runScript("--nope");
    expect(out).toContain("Usage:");
    expect(exit).toBe(3);
  });

  it("documents --restamp in its own help", async () => {
    const { out, exit } = await runScript("--help");
    expect(out).toContain("--restamp");
    expect(exit).toBe(0);
  });
});

describe("the shipped script", () => {
  it("still refuses to run as anyone but root", () => {
    // The `--restamp` tests above run a copy with this guard stripped out, so
    // it gets pinned here: stripping it in a test must never be able to hide
    // its removal from the real script.
    expect(SRC).toContain("[[ $EUID -eq 0 ]] ||");
    expect(SRC).toContain("must run as root");
  });

  it("reads every score back through the seam, never a hardcoded /proc", () => {
    const body = SRC.split("\n").filter((l) => !l.trim().startsWith("#"));
    const hardcoded = body.filter((l) => /\/proc\/\$/.test(l));
    expect(hardcoded).toEqual([]);
  });
});

describe("the earlyoom drop-in", () => {
  // Task 416a473f. The office stamps every process it starts with one score
  // (server/oom-stamp.ts), so among them size decides who dies. A name-based
  // earlyoom bias on top tips that choice: --prefer once gave `claude` 300
  // points, and earlyoom killed the agent instead of the multi-GB `bun` build
  // it had started.
  /** The arguments of the earlyoom command line the drop-in installs. */
  async function earlyoomArgs(): Promise<string[]> {
    const root = mkdtempSync(join(dir, "proc-earlyoom-"));
    const { out, exit } = await run(
      root,
      [
        `write_file() { cat; }`,
        `systemctl() { :; }`,
        `run() { :; }`,
        `configure_earlyoom`,
      ].join("; "),
    );
    expect(exit).toBe(0);
    const line = out
      .split("\n")
      .find((l) => l.startsWith("ExecStart=") && l !== "ExecStart=");
    expect(line).toBeDefined();
    // Shell words, with single quotes removed, as systemd splits them.
    const args = (
      line!.slice("ExecStart=".length).match(/'[^']*'|\S+/g) ?? []
    ).map((w) => w.replace(/^'(.*)'$/, "$1"));
    expect(args[0]).toBe("/usr/bin/earlyoom");
    return args;
  }

  // With a second, lower value it sends SIGTERM first, and a program that
  // ignores it can stay between the two for ever (task 61268af1).
  it("sends SIGKILL from the start, after the memory guard had its turn", async () => {
    const args = await earlyoomArgs();
    const [warn, kill] = args[args.indexOf("-m") + 1].split(",").map(Number);
    expect(kill).toBe(warn);
    // server/memory-guard.ts says in the chat what it ended.
    expect(warn / 100).toBeLessThan(MACHINE_NOW);
  });

  it("gives no process a bonus for its name: --avoid is the only name rule", async () => {
    const args = await earlyoomArgs();
    // earlyoom's three name-matching options.
    const nameRules = args.filter((a) =>
      ["--avoid", "--prefer", "--ignore"].includes(a),
    );
    expect(nameRules).toEqual(["--avoid"]);
  });

  it("shields the box's daemons and the office, never an agent or its build", async () => {
    const args = await earlyoomArgs();
    const avoid = new RegExp(args[args.indexOf("--avoid") + 1]);
    for (const name of [
      "systemd",
      "systemd-resolved",
      "sshd",
      "tailscaled",
      "caddy",
      "earlyoom",
      "isomux",
    ]) {
      expect({ name, avoided: avoid.test(name) }).toEqual({
        name,
        avoided: true,
      });
    }
    for (const name of ["bun", "claude", "codex", "node", "chrome"]) {
      expect({ name, avoided: avoid.test(name) }).toEqual({
        name,
        avoided: false,
      });
    }
  });
});

// Task 644649b3. A Hosted box moves from Entry to Poweruser by a live
// migration in the provider's panel, and comes back from one reboot with more
// RAM and a bigger disk. Nobody may log in to a customer box after setup, so
// the isomux-fit-box unit runs `isomux-oom-protect --fit-box` at each boot:
// it brings a memory cap THIS tool wrote to the new RAM, and on a Hosted box
// grows the root partition and its ext4 filesystem to the disk.
//
// Each case runs main --fit-box, as the unit does, against a fake box: fake
// meminfo, drop-ins, cgroups, /proc and /sys/class/block, and stand-in
// commands on PATH that record their calls. A stand-in reload writes the
// drop-in's values into the fake cgroup, as systemd does, so a confirmed
// readback is only possible after a reload of the right file.
describe("--fit-box: a resized box at boot", () => {
  // The drop-in that the tool wrote on an Entry box (7941 MiB) before task
  // 61268af1, with the brake that an update takes away.
  const ENTRY_DROPIN = [
    "# Written by isomux-oom-protect from this box's RAM at the time the tool ran.",
    "[Service]",
    "MemoryMax=6917M",
    "MemoryHigh=5879M",
    "MemorySwapMax=6144M",
    "",
  ].join("\n");
  // The box after the move: MemoryMax = 85% of 24000 - 1024.
  const POWER_MIB = 24000;
  const POWER_VALUES = {
    MemoryMax: "19529M",
    MemoryHigh: "infinity",
    MemorySwapMax: "6144M",
  };
  const SYSTEM_CGROUP = "/system.slice/isomux.service";
  const UID = 1001;
  const USER_CGROUP = `/user.slice/user-${UID}.slice/user@${UID}.service/app.slice/isomux.service`;

  // systemd escapes the hyphens of the template's name in its slice.
  const runnerCgroup = (name: string) =>
    `/system.slice/system-isomux\\x2dmember\\x2drunner.slice/isomux-member-runner@${name}.service`;

  let fitable = "";
  let noGrowpartBin = "";

  beforeAll(() => {
    // The root guard and the entry call removed, so a case can set the seams
    // and then call main itself.
    fitable = join(dir, "fitable.sh");
    const body = readFileSync(mainable, "utf8").replace(
      /\nmain "\$@"\n$/,
      "\n",
    );
    expect(body).not.toContain('\nmain "$@"');
    writeFileSync(fitable, body);
    // A PATH with every system command except growpart, for the box whose
    // image has no cloud-guest-utils.
    noGrowpartBin = join(dir, "no-growpart-bin");
    mkdirSync(noGrowpartBin);
    for (const sys of ["/usr/sbin", "/usr/bin"]) {
      for (const name of readdirSync(sys)) {
        if (name === "growpart") continue;
        const link = join(noGrowpartBin, name);
        if (!existsSync(link)) symlinkSync(join(sys, name), link);
      }
    }
  });

  interface Box {
    memMib: number;
    systemDropin?: string;
    userDropin?: string;
    /** The drop-in of the template unit of the members' runners. */
    runnerDropin?: string;
    /** The loaded instances of that unit, in the order systemd names them. */
    runners?: {
      name: string;
      /** "takes" and "ignores": what its cgroup does at a reload. */
      state: "takes" | "ignores" | "stopped" | "restarting";
    }[];
    /** A system-unit office runs; its cgroup holds these byte values. */
    systemOffice?: boolean;
    /** A user-level office runs as uid 1001 (pid 4242). */
    userOffice?: boolean;
    /** Whether a manager reload writes the office's drop-in into its cgroup.
     * "fails": the system manager refuses the reload. */
    reload?: "applies" | "ignored" | "fails";
    hosted?: boolean;
    /** The root mount, as findmnt reports it. Defaults to /dev/sda1 ext4. */
    root?: {
      source: string;
      fstype: string;
      /** The sysfs view: parent disk and partition number, or none (LVM). */
      partition?: { disk: string; number: number };
    };
    growpart?: "changed" | "nochange" | "fail" | "absent";
    resize2fs?: "ok" | "fail";
    /** The script's own writer (write_file) fails, as on a full or
     * read-only /etc. A directory mode cannot model it: write_file runs
     * install -d, which restores the mode of a directory its caller owns. */
    failWrite?: "all" | "office";
    /** What runs. Default: main --fit-box, as at a boot. */
    command?: string;
  }

  const SDA1 = {
    source: "/dev/sda1",
    fstype: "ext4",
    partition: { disk: "sda", number: 1 },
  };

  function stub(bin: string, name: string, body: string) {
    const p = join(bin, name);
    writeFileSync(p, `#!/usr/bin/env bash\nsource "$FAKE_LIB"\n${body}\n`);
    chmodSync(p, 0o755);
  }

  async function fitBox(box: Box) {
    const root = mkdtempSync(join(dir, "fit-box-"));
    const bin = join(root, "bin");
    mkdirSync(bin);
    const calls = join(root, "calls");
    writeFileSync(calls, "");
    const meminfo = join(root, "meminfo");
    writeFileSync(meminfo, `MemTotal:       ${box.memMib * 1024} kB\n`);
    const systemDir = join(root, "system", "isomux.service.d");
    const userDir = join(root, "user", "isomux.service.d");
    const systemDropin = join(systemDir, "20-memory.conf");
    const userDropin = join(userDir, "20-memory.conf");
    const runnerDropin = join(root, "runner.d", "20-memory.conf");
    if (box.runnerDropin !== undefined) {
      mkdirSync(join(root, "runner.d"));
      writeFileSync(runnerDropin, box.runnerDropin);
    }
    mkdirSync(systemDir, { recursive: true });
    mkdirSync(userDir, { recursive: true });
    if (box.systemDropin !== undefined)
      writeFileSync(systemDropin, box.systemDropin);
    if (box.userDropin !== undefined) writeFileSync(userDropin, box.userDropin);
    const cgroupRoot = join(root, "cgroup");
    const writeCgroup = (cg: string) => {
      const d = join(cgroupRoot, cg);
      mkdirSync(d, { recursive: true });
      // What the kernel held before the reload: the Entry cap.
      writeFileSync(join(d, "memory.max"), `${6917 * 1024 * 1024}\n`);
      writeFileSync(join(d, "memory.high"), `${5879 * 1024 * 1024}\n`);
      writeFileSync(join(d, "memory.swap.max"), `${6144 * 1024 * 1024}\n`);
    };
    if (box.systemOffice) writeCgroup(SYSTEM_CGROUP);
    const procRoot = join(root, "proc");
    mkdirSync(procRoot);
    if (box.userOffice) {
      writeCgroup(USER_CGROUP);
      fakeProc(procRoot, 4242, { cgroup: `0::${USER_CGROUP}`, ppid: 1 });
    }
    const runners = box.runners ?? [];
    for (const { name, state } of runners) {
      if (state !== "takes" && state !== "ignores") continue;
      const d = join(cgroupRoot, runnerCgroup(name));
      mkdirSync(d, { recursive: true });
      for (const file of ["memory.max", "memory.high", "memory.swap.max"])
        writeFileSync(join(d, file), "max\n");
    }
    // As systemctl prints it: a blank line between the units, and an empty
    // value for a unit that does not run.
    const shownRunners = join(root, "shown-runners");
    writeFileSync(
      shownRunners,
      runners
        .map(({ name, state }) =>
          state === "stopped" ? "\n" : `${runnerCgroup(name)}\n`,
        )
        .join("\n"),
    );
    const enrollment = join(root, "renewal", "enrollment.json");
    if (box.hosted) {
      mkdirSync(join(root, "renewal"));
      writeFileSync(enrollment, "{}\n");
    }
    // /sys/class/block as the kernel lays it out: each entry a link into the
    // device tree, a partition below its disk, with a `partition` file.
    const sysClassBlock = join(root, "sys", "class", "block");
    mkdirSync(sysClassBlock, { recursive: true });
    const rootMount = box.root ?? SDA1;
    if (rootMount.partition) {
      const name = rootMount.source.replace(/^\/dev\//, "");
      const { disk, number } = rootMount.partition;
      const diskDir = join(root, "sys", "devices", disk);
      const partDir = join(diskDir, name);
      mkdirSync(partDir, { recursive: true });
      writeFileSync(join(partDir, "partition"), `${number}\n`);
      symlinkSync(diskDir, join(sysClassBlock, disk));
      symlinkSync(partDir, join(sysClassBlock, name));
    }

    // Shared by the stand-ins: record the call, and apply a drop-in to a
    // cgroup the way a manager reload does.
    const lib = join(root, "fake-lib.sh");
    writeFileSync(
      lib,
      `echo "$(basename "$0") $*" >>"${calls}"
apply_dropin() {
  local file=$1 cg=$2 key value
  [[ -f $file && -d $cg ]] || return 0
  while IFS='=' read -r key value; do
    case $key in
      MemoryMax) echo $(( \${value%M} * 1024 * 1024 )) >"$cg/memory.max" ;;
      MemoryHigh) if [[ $value == infinity ]]; then echo max; else echo $(( \${value%M} * 1024 * 1024 )); fi >"$cg/memory.high" ;;
      MemorySwapMax) echo $(( \${value%M} * 1024 * 1024 )) >"$cg/memory.swap.max" ;;
    esac
  done <"$file"
}
`,
    );
    const applies = (box.reload ?? "applies") === "applies";
    stub(
      bin,
      "systemctl",
      `case $1 in
  daemon-reload)
    ${box.reload === "fails" ? "exit 1" : ":"}
    ${applies && box.systemOffice ? `apply_dropin "${systemDropin}" "${join(cgroupRoot, SYSTEM_CGROUP)}"` : ":"}
${runners
  .filter(({ state }) => state === "takes")
  .map(
    ({ name }) =>
      `    apply_dropin "${runnerDropin}" '${join(cgroupRoot, runnerCgroup(name))}'\n`,
  )
  .join("")}    ;;
  show)
    case $2 in
      isomux.service) echo "${box.systemOffice ? SYSTEM_CGROUP : ""}" ;;
      'isomux-member-runner@*.service') cat "${shownRunners}" ;;
      *) echo "unexpected systemctl $*" ;;
    esac ;;
esac
exit 0`,
    );
    stub(
      bin,
      "runuser",
      `if [[ "$*" == *"systemctl --user daemon-reload"* ]]; then
  ${applies && box.userOffice ? `apply_dropin "${userDropin}" "${join(cgroupRoot, USER_CGROUP)}"` : ":"}
fi
exit 0`,
    );
    stub(
      bin,
      "id",
      `[[ $1 == -nu && $2 == ${UID} ]] && { echo operator; exit 0; }
exec /usr/bin/id "$@"`,
    );
    stub(
      bin,
      "findmnt",
      // Answers the columns asked for, in order, for the root mount only.
      `cols=""
for a in "$@"; do
  case $a in
    --output=*) cols=\${a#--output=} ;;
  esac
done
prev=""
for a in "$@"; do
  case $prev in -o | --output | -no | -rno | -nro | -ro | -nlo) cols=$a ;; esac
  prev=$a
done
out=()
IFS=, read -ra want <<<"\${cols:-SOURCE,FSTYPE}"
for c in "\${want[@]}"; do
  case \${c^^} in
    SOURCE) out+=("${rootMount.source}") ;;
    FSTYPE) out+=("${rootMount.fstype}") ;;
    TARGET) out+=("/") ;;
  esac
done
echo "\${out[*]}"`,
    );
    stub(
      bin,
      "lsblk",
      `cols=""
prev=""
for a in "$@"; do
  case $a in --output=*) cols=\${a#--output=} ;; esac
  case $prev in -o | --output | -no | -ndo | -nro | -rno | -ro) cols=$a ;; esac
  prev=$a
done
out=()
IFS=, read -ra want <<<"$cols"
for c in "\${want[@]}"; do
  case \${c^^} in
    PKNAME) out+=("${rootMount.partition?.disk ?? ""}") ;;
    PARTN) out+=("${rootMount.partition?.number ?? ""}") ;;
    FSTYPE) out+=("${rootMount.fstype}") ;;
    TYPE) out+=("${rootMount.partition ? "part" : "lvm"}") ;;
    NAME|KNAME) out+=("\${prev##*/}") ;;
  esac
done
echo "\${out[*]}"`,
    );
    const growpart = box.growpart ?? "changed";
    if (growpart !== "absent") {
      stub(
        bin,
        "growpart",
        growpart === "changed"
          ? `echo "CHANGED: partition=$2 start=2048 old: size=209711104 end=209713152 new: size=629143519 end=629145567"; exit 0`
          : growpart === "nochange"
            ? `echo "NOCHANGE: partition $2 is size 629143519. it cannot be grown"; exit 1`
            : `echo "FAILED: failed to resize" >&2; exit 2`,
      );
    }
    stub(
      bin,
      "resize2fs",
      (box.resize2fs ?? "ok") === "ok"
        ? `echo "The filesystem on $1 is now 78642939 (4k) blocks long."; exit 0`
        : `echo "resize2fs: Permission denied while trying to open $1" >&2; exit 1`,
    );

    const path =
      growpart === "absent"
        ? `${bin}:${noGrowpartBin}`
        : `${bin}:${process.env.PATH}`;
    const script = `
source ${fitable}
MEMINFO_PATH=${meminfo}
OFFICE_MEMORY_DROPIN=${systemDropin}
OFFICE_USER_MEMORY_DROPIN=${userDropin}
RUNNER_MEMORY_DROPIN=${runnerDropin}
CGROUP_ROOT=${cgroupRoot}
PROC_ROOT=${procRoot}
HOSTED_ENROLLMENT=${enrollment}
SYS_CLASS_BLOCK=${sysClassBlock}
export FAKE_LIB=${lib}
PATH=${path}
hash -r
if command -v growpart >/dev/null; then echo "PROBE growpart=present"; else echo "PROBE growpart=absent"; fi
${
  box.failWrite
    ? `eval "real_$(declare -f write_file)"
write_file() {
  if [[ ${box.failWrite} == all || $1 == "$OFFICE_MEMORY_DROPIN" ]]; then cat >/dev/null; return 1; fi
  real_write_file "$@"
}`
    : ""
}
${box.command ?? "main --fit-box"}
`;
    const proc = Bun.spawn(["bash", "-c", script], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    const exit = await proc.exited;
    const out = stdout + stderr;
    const callLines = readFileSync(calls, "utf8").split("\n").filter(Boolean);
    const read = (f: string) =>
      existsSync(f) ? readFileSync(f, "utf8") : null;
    const cg = (c: string, file = "memory.max") => {
      const d = join(cgroupRoot, c);
      return existsSync(d) ? readFileSync(join(d, file), "utf8").trim() : null;
    };
    return {
      out,
      exit,
      probe: out.match(/PROBE growpart=(\w+)/)?.[1],
      calls: callLines,
      reloads: callLines.filter(
        (l) =>
          l === "systemctl daemon-reload" ||
          l.includes("systemctl --user daemon-reload"),
      ),
      disk: callLines.filter(
        (l) => l.startsWith("growpart ") || l.startsWith("resize2fs "),
      ),
      systemDropin: read(systemDropin),
      userDropin: read(userDropin),
      runnerDropin: read(runnerDropin),
      runnerDropinPath: runnerDropin,
      runnerMax: runners.map(({ name }) => cg(runnerCgroup(name))),
      // What the tool logged on the caps, not on the disk.
      tagged: out
        .split("\n")
        .filter(
          (l) =>
            l.startsWith("[isomux-oom-protect]") && !l.includes("root disk"),
        ),
      systemCgroupMax: cg(SYSTEM_CGROUP),
      userCgroupMax: cg(USER_CGROUP),
      systemCgroupHigh: cg(SYSTEM_CGROUP, "memory.high"),
      userCgroupHigh: cg(USER_CGROUP, "memory.high"),
    };
  }

  /** The [Service] settings of a drop-in, and whether it carries our marker. */
  function parseDropin(text: string | null) {
    expect(text).not.toBeNull();
    const lines = (text as string).split("\n");
    const values: Record<string, string> = {};
    for (const l of lines) {
      const m = l.match(/^(Memory\w+)=(\S+)$/);
      if (m) values[m[1]] = m[2];
    }
    return {
      marked: lines.some((l) => l.includes("Written by isomux-oom-protect")),
      values,
    };
  }

  /** What an install writes on a box with this RAM: the converged text. */
  async function installText(
    memMib: number,
    whose: "office" | "runner" = "office",
  ): Promise<string> {
    const root = mkdtempSync(join(dir, "fit-install-"));
    const meminfo = join(root, "meminfo");
    writeFileSync(meminfo, `MemTotal:       ${memMib * 1024} kB\n`);
    const file = join(root, "20-memory.conf");
    const runnerFile = join(root, "runner.conf");
    const procRoot = join(root, "proc");
    mkdirSync(procRoot);
    const proc = Bun.spawnSync([
      "bash",
      "-c",
      `source ${testable}
MEMINFO_PATH=${meminfo}
OFFICE_MEMORY_DROPIN=${file}
OFFICE_USER_MEMORY_DROPIN=${join(root, "user.conf")}
RUNNER_MEMORY_DROPIN=${runnerFile}
CGROUP_ROOT=${join(root, "cgroup")}
PROC_ROOT=${procRoot}
DRY_RUN=""
systemctl() { return 0; }
configure_office_memory_cap`,
    ]);
    expect(proc.exitCode).toBe(0);
    const written = whose === "office" ? file : runnerFile;
    expect({ whose, written: existsSync(written) }).toEqual({
      whose,
      written: true,
    });
    return readFileSync(written, "utf8");
  }

  // ---- the memory cap ----------------------------------------------------

  it("brings both of its own drop-ins to the new RAM at boot, before any office runs", async () => {
    const first = await fitBox({
      memMib: POWER_MIB,
      systemDropin: ENTRY_DROPIN,
      userDropin: ENTRY_DROPIN,
    });
    // At boot no office runs yet, so there is no cgroup to read back, and
    // that is not a failure: the cap takes effect when the office starts.
    expect(first.systemCgroupMax).toBeNull();
    expect(first.userCgroupMax).toBeNull();
    expect(first.exit).toBe(0);
    const sys = parseDropin(first.systemDropin);
    expect(sys.marked).toBe(true);
    expect(sys.values).toEqual(POWER_VALUES);
    expect(first.userDropin).toBe(first.systemDropin);
    // The system manager re-reads the file before isomux.service starts.
    expect(first.reloads).toContain("systemctl daemon-reload");
    // The text is what an install on this RAM writes, so the fit converges
    // on the install's own output rather than on a second format.
    expect(first.systemDropin).toBe(await installText(POWER_MIB));
  });

  it("leaves drop-ins that already fit alone: no write, no reload, no output", async () => {
    const fitted = await installText(POWER_MIB);
    const r = await fitBox({
      memMib: POWER_MIB,
      systemDropin: fitted,
      userDropin: fitted,
      runnerDropin: await installText(POWER_MIB, "runner"),
      runners: [{ name: "alice", state: "takes" }],
      // A write that is tried fails the run.
      failWrite: "all",
    });
    expect(r.exit).toBe(0);
    expect(r.reloads).toEqual([]);
    expect(r.tagged).toEqual([]);
  });

  it("rewrites an older wording of its own drop-in, even with today's values", async () => {
    const fitted = await installText(POWER_MIB);
    const older = fitted.replace(
      /^# Written by isomux-oom-protect[^\n]*\n/,
      "# Written by isomux-oom-protect.\n# An older comment line.\n",
    );
    expect(older).not.toBe(fitted);
    expect(parseDropin(older).values).toEqual(POWER_VALUES);
    const r = await fitBox({ memMib: POWER_MIB, systemDropin: older });
    expect(r.exit).toBe(0);
    expect(r.systemDropin).toBe(fitted);
    expect(r.reloads).toContain("systemctl daemon-reload");
  });

  // main, where the steps that are not of the cap only say they ran.
  const capSteps = (flags: string) =>
    [
      ...["install_earlyoom", "configure_earlyoom", "configure_kill_order"],
      ...["install_fit_box_unit", "configure_swappiness", "configure_swap"],
    ]
      .map((step) => `${step}() { echo "STEP ${step}"; }`)
      .join("\n") + `\nmain ${flags}`;
  const INSTALL = capSteps("");
  const UPDATE = capSteps("--update-converge");
  const BOOT = "main --fit-box";

  // Boxes that have the brake lose it with the update that brings this, not
  // at their next boot.
  describe("an update", () => {
    const command = UPDATE;
    const box = { memMib: 7941, command };

    it("takes the brake from a running office, system or user level", async () => {
      const system = await fitBox({
        ...box,
        ...{ systemDropin: ENTRY_DROPIN, systemOffice: true },
      });
      expect(system.exit).toBe(0);
      expect(system.systemCgroupHigh).toBe("max");
      expect(system.systemCgroupMax).toBe(`${5879 * 1024 * 1024}`);
      expect(system.systemDropin).toBe(await installText(7941));
      const user = await fitBox({
        ...box,
        ...{ userDropin: ENTRY_DROPIN, userOffice: true },
      });
      expect(user.exit).toBe(0);
      expect(user.userCgroupHigh).toBe("max");
    });

    it("goes on to the kill order when the kernel did not take the cap", async () => {
      const r = await fitBox({
        ...box,
        ...{ systemDropin: ENTRY_DROPIN, systemOffice: true },
        reload: "ignored",
      });
      expect(r.systemCgroupHigh).toBe(`${5879 * 1024 * 1024}`);
      expect(r.reloads).toContain("systemctl daemon-reload");
      expect(r.out).toContain("NOT confirmed");
      expect(r.out).toContain("STEP configure_kill_order");
      expect(r.out).toContain("STEP configure_swappiness");
      expect(r.exit).toBe(0);
    });

    it("leaves an operator's own drop-in and an uncapped box as they are", async () => {
      const operators = "[Service]\nMemoryHigh=3000M\n";
      const mine = await fitBox({ ...box, systemDropin: operators });
      const none = await fitBox(box);
      expect([mine.exit, none.exit]).toEqual([0, 0]);
      expect(mine.systemDropin).toBe(operators);
      expect([none.systemDropin, none.userDropin]).toEqual([null, null]);
      expect([...mine.reloads, ...none.reloads]).toEqual([]);
      expect(none.out).toContain("STEP configure_kill_order");
    });
  });

  it("never touches a drop-in without its marker, nor adds one where there is none", async () => {
    const operators = "[Service]\nMemoryMax=4000M\nMemoryHigh=3000M\n";
    const mine = await fitBox({ memMib: POWER_MIB, systemDropin: operators });
    expect(mine.exit).toBe(0);
    expect(mine.systemDropin).toBe(operators);
    // The user drop-in did not exist, and an update or a boot never adds a cap.
    expect(mine.userDropin).toBeNull();
    expect(mine.reloads).toEqual([]);

    const none = await fitBox({ memMib: POWER_MIB });
    expect(none.exit).toBe(0);
    expect(none.systemDropin).toBeNull();
    expect(none.userDropin).toBeNull();
    expect(none.reloads).toEqual([]);
  });

  it("rewrites only the user drop-in on a box whose office is a user unit", async () => {
    const r = await fitBox({ memMib: POWER_MIB, userDropin: ENTRY_DROPIN });
    expect(r.exit).toBe(0);
    expect(parseDropin(r.userDropin).values).toEqual(POWER_VALUES);
    expect(r.systemDropin).toBeNull();
  });

  it("leaves its drop-in alone on a box below 4 GiB", async () => {
    const r = await fitBox({ memMib: 2048, systemDropin: ENTRY_DROPIN });
    expect(r.exit).toBe(0);
    expect(r.systemDropin).toBe(ENTRY_DROPIN);
    expect(r.reloads).toEqual([]);
  });

  it("fails the unit when it cannot write the drop-in", async () => {
    const r = await fitBox({
      memMib: POWER_MIB,
      systemDropin: ENTRY_DROPIN,
      failWrite: "all",
    });
    expect(r.systemDropin).toBe(ENTRY_DROPIN);
    expect(r.exit).toBe(1);
  });

  it("confirms the new cap in a running system office's cgroup, and fails the unit when the kernel did not take it", async () => {
    const ok = await fitBox({
      memMib: POWER_MIB,
      systemDropin: ENTRY_DROPIN,
      systemOffice: true,
    });
    expect(ok.systemCgroupMax).toBe(`${19529 * 1024 * 1024}`);
    expect(ok.exit).toBe(0);

    const ignored = await fitBox({
      memMib: POWER_MIB,
      systemDropin: ENTRY_DROPIN,
      systemOffice: true,
      reload: "ignored",
    });
    // The enabling condition: the office runs and the kernel kept the old cap.
    expect(ignored.systemCgroupMax).toBe(`${6917 * 1024 * 1024}`);
    expect(ignored.reloads).toContain("systemctl daemon-reload");
    expect(ignored.exit).toBe(1);
  });

  it("reloads a running user-level office's manager and fails the unit when the kernel did not take it", async () => {
    const ok = await fitBox({
      memMib: POWER_MIB,
      userDropin: ENTRY_DROPIN,
      userOffice: true,
    });
    expect(
      ok.reloads.filter((l) => l.includes("systemctl --user daemon-reload")),
    ).toHaveLength(1);
    expect(ok.userCgroupMax).toBe(`${19529 * 1024 * 1024}`);
    expect(ok.exit).toBe(0);

    const ignored = await fitBox({
      memMib: POWER_MIB,
      userDropin: ENTRY_DROPIN,
      userOffice: true,
      reload: "ignored",
    });
    expect(ignored.userCgroupMax).toBe(`${6917 * 1024 * 1024}`);
    expect(
      ignored.reloads.filter((l) =>
        l.includes("systemctl --user daemon-reload"),
      ),
    ).toHaveLength(1);
    expect(ignored.exit).toBe(1);
  });

  // Task 33f3ada5. The agents of a member with their own OS user run in an
  // instance of isomux-member-runner@.service, outside the office's unit.
  describe("the runners of members", () => {
    const OPERATORS = "[Service]\nMemoryMax=3000M\n";
    const ALICE = { name: "alice", state: "takes" } as const;
    const settings = (text: string | null) =>
      (text ?? "").split("\n").filter((l) => /^[^#]/.test(l));

    it("names the drop-in of the template unit: every member's runner has it", async () => {
      expect(
        existsSync(
          new URL("./isomux-member-runner@.service", import.meta.url).pathname,
        ),
      ).toBe(true);
      const { out } = await run("/nowhere", 'echo "$RUNNER_MEMORY_DROPIN"');
      expect(out.trim()).toBe(
        "/etc/systemd/system/isomux-member-runner@.service.d/20-memory.conf",
      );
    });

    /** What the office gives its agents of this limit of its unit. */
    function agentsMaxMib(unitMib: number): number {
      let agentsMax = "";
      const groups = splitOfficeGroups({
        env: { [OFFICE_GROUPS_ENV]: "1" },
        target: { dir: "/unit", keep: [] },
        files: {
          mkdir() {},
          read: (path) =>
            path.endsWith("/memory.max") ? `${unitMib * 2 ** 20}\n` : "",
          write(path, text) {
            if (path === "/unit/agents/memory.max") agentsMax = text;
          },
          readLater: () => Promise.reject(new Error("not at the start")),
          writeLater: () => Promise.reject(new Error("not at the start")),
        },
      });
      expect(groups).not.toBeNull();
      return Math.floor(Number(agentsMax) / 2 ** 20);
    }

    // 9036 MiB and less: 20% stays for the server. Above it, 1.5 GiB.
    it.each([4096, 7941, 9000, 9100, 24000, 65536])(
      "get the limit of the office's agents on a box with %p MiB",
      async (memMib) => {
        const r = await fitBox({ memMib, command: INSTALL, runners: [ALICE] });
        expect(r.exit).toBe(0);
        const office = parseDropin(r.systemDropin).values.MemoryMax;
        const max = agentsMaxMib(parseInt(office));
        expect(parseDropin(r.runnerDropin).marked).toBe(true);
        // No other setting: a runner splits nothing.
        expect(settings(r.runnerDropin)).toEqual([
          "[Service]",
          `MemoryMax=${max}M`,
          "MemoryHigh=infinity",
          "MemorySwapMax=6144M",
        ]);
        expect(r.runnerMax).toEqual([`${max * 2 ** 20}`]);
      },
    );

    // The office's own drop-in fits already, so only this one is written.
    it.each([
      ["an update", UPDATE],
      ["a boot", BOOT],
    ])(
      "get it from %s on a box that has the office's cap already",
      async (_name, command) => {
        const office = await installText(7941);
        const r = await fitBox({
          ...{ memMib: 7941, command, systemDropin: office },
          systemOffice: true,
          runners: [ALICE, { name: "bob", state: "takes" }],
        });
        expect(r.exit).toBe(0);
        expect(r.runnerDropin).toBe(await installText(7941, "runner"));
        // It reached both without a restart.
        const max = `${4703 * 2 ** 20}`;
        expect(r.runnerMax).toEqual([max, max]);
        expect(r.reloads).toEqual(["systemctl daemon-reload"]);
        expect(r.systemDropin).toBe(office);
      },
    );

    it("follow the RAM of a resized box, with one reload for all", async () => {
      const r = await fitBox({
        memMib: POWER_MIB,
        systemDropin: await installText(7941),
        runnerDropin: await installText(7941, "runner"),
        systemOffice: true,
        runners: [ALICE],
      });
      expect(r.exit).toBe(0);
      expect(r.runnerDropin).toBe(await installText(POWER_MIB, "runner"));
      expect(r.systemCgroupMax).toBe(`${19529 * 2 ** 20}`);
      expect(r.runnerMax).toEqual([`${17993 * 2 ** 20}`]);
      expect(r.reloads).toEqual(["systemctl daemon-reload"]);
    });

    // Each file is judged by its own marker.
    it("follow the RAM also where the office's cap is the operator's own", async () => {
      const r = await fitBox({
        memMib: POWER_MIB,
        systemDropin: OPERATORS,
        runnerDropin: await installText(7941, "runner"),
        runners: [ALICE],
      });
      expect(r.exit).toBe(0);
      expect(r.runnerMax).toEqual([`${17993 * 2 ** 20}`]);
      expect(r.systemDropin).toBe(OPERATORS);
    });

    it.each([
      ["an install", INSTALL],
      ["an update", UPDATE],
      ["a boot", BOOT],
    ])("keep an operator's own drop-in at %s", async (_name, command) => {
      const r = await fitBox({
        ...{ memMib: POWER_MIB, command, runnerDropin: OPERATORS },
        systemDropin: ENTRY_DROPIN,
        runners: [{ name: "alice", state: "ignores" }],
      });
      expect(r.runnerDropin).toBe(OPERATORS);
      // The run got past it, and did not call the operator's value a failure.
      expect(parseDropin(r.systemDropin).values).toEqual(POWER_VALUES);
      expect(r.out).not.toContain("warning:");
      expect(r.exit).toBe(0);
    });

    // An update or a boot adds no cap where the office has none of ours.
    it.each<[string, Partial<Box>]>([
      ["no cap", {}],
      ["the operator's own cap", { systemDropin: OPERATORS }],
      ["a cap as a user unit only", { userDropin: ENTRY_DROPIN }],
    ])("get none on a box whose office has %s", async (_name, office) => {
      for (const command of [UPDATE, BOOT]) {
        const r = await fitBox({
          ...{ memMib: POWER_MIB, command, runners: [ALICE], ...office },
        });
        expect(r.exit).toBe(0);
        expect(r.runnerDropin).toBeNull();
        expect(r.runnerMax).toEqual(["max"]);
      }
    });

    it("get none below 4 GiB, and keep what they have", async () => {
      const mine = await installText(7941, "runner");
      for (const command of [INSTALL, UPDATE, BOOT]) {
        const box = { memMib: 2048, command, systemDropin: ENTRY_DROPIN };
        const none = await fitBox(box);
        const had = await fitBox({ ...box, runnerDropin: mine });
        expect([none.exit, had.exit]).toEqual([0, 0]);
        expect(none.runnerDropin).toBeNull();
        expect(had.runnerDropin).toBe(mine);
        expect([...none.reloads, ...had.reloads]).toEqual([]);
      }
    });

    // A fresh box has no drop-in of the office that a dry run could look at.
    it.each<[string, string, Partial<Box>]>([
      ["an install", capSteps("--dry-run"), {}],
      ["a boot", `${BOOT} --dry-run`, { systemDropin: "installed" }],
    ])("are part of a dry run of %s", async (_name, command, office) => {
      const r = await fitBox({
        ...{ memMib: 7941, command, runners: [ALICE], ...office },
        ...(office.systemDropin && { systemDropin: await installText(7941) }),
      });
      expect(r.exit).toBe(0);
      expect(r.out).toContain(r.runnerDropinPath);
      expect(r.out).toContain("MemoryMax=4703M");
      expect(r.runnerDropin).toBeNull();
      expect(r.reloads).toEqual([]);
      expect(r.runnerMax).toEqual(["max"]);
      // Nothing was applied, so nothing is reported as missing.
      expect(r.out).not.toContain("warning:");
    });

    // bob first: neither the end of the loop nor its last status may hide him.
    it.each([
      ["an install", INSTALL, 0],
      ["an update", UPDATE, 0],
      ["a boot", BOOT, 1],
    ])(
      "are read back one by one: at %s, one that did not take the limit",
      async (_name, command, exit) => {
        const r = await fitBox({
          ...{ memMib: 7941, command },
          systemDropin: await installText(7941),
          runners: [{ name: "bob", state: "ignores" }, ALICE],
        });
        expect(r.runnerMax).toEqual(["max", `${4703 * 2 ** 20}`]);
        const warned = r.tagged.filter((l) => l.includes("warning:"));
        expect(warned).toHaveLength(1);
        expect(warned[0]).toContain("bob");
        const told = r.tagged.filter(
          (l) => !l.includes("warning:") && l.includes("alice"),
        );
        expect(told).toHaveLength(1);
        expect(told[0]).toContain("MemoryMax=4703M");
        if (command !== BOOT)
          expect(r.out).toContain("STEP configure_kill_order");
        expect(r.exit).toBe(exit);
      },
    );

    it("are no failure while they are stopped or between two starts", async () => {
      const r = await fitBox({
        memMib: 7941,
        systemDropin: await installText(7941),
        runners: [
          { name: "carol", state: "stopped" },
          { name: "dave", state: "restarting" },
          ALICE,
        ],
      });
      expect(r.exit).toBe(0);
      expect(r.runnerMax).toEqual([null, null, `${4703 * 2 ** 20}`]);
      expect(r.out).not.toContain("warning:");
      expect(r.out).not.toMatch(/carol|dave/);
    });

    // Under `|| fit_rc=1` bash ignores set -e: each step has its own check.
    it.each<[string, Partial<Box>]>([
      ["the drop-in cannot be written", { failWrite: "all" }],
      ["the reload fails", { reload: "fails" }],
    ])("fail the boot unit when %s", async (_name, broken) => {
      const r = await fitBox({
        memMib: 7941,
        systemDropin: await installText(7941),
        ...broken,
      });
      expect(r.tagged.some((l) => l.includes("warning:"))).toBe(true);
      expect(r.exit).toBe(1);
    });

    it.each<[string, Partial<Box>]>([
      ["take", { reload: "ignored" }],
      ["get", { failWrite: "office" }],
    ])("do not hide that the office did not %s its cap", async (_n, broken) => {
      const r = await fitBox({
        memMib: POWER_MIB,
        systemDropin: ENTRY_DROPIN,
        ...{ systemOffice: true, runners: [ALICE], ...broken },
      });
      expect(r.systemCgroupMax).toBe(`${6917 * 2 ** 20}`);
      expect(r.runnerMax).toEqual([`${17993 * 2 ** 20}`]);
      expect(r.exit).toBe(1);
    });
  });

  // ---- the root disk -----------------------------------------------------

  it("grows the root partition, then its filesystem, on a Hosted box", async () => {
    const r = await fitBox({ memMib: POWER_MIB, hosted: true });
    expect(r.probe).toBe("present");
    expect(r.disk).toEqual(["growpart /dev/sda 1", "resize2fs /dev/sda1"]);
    expect(r.exit).toBe(0);
  });

  it("finds the disk and partition number of an NVMe root from sysfs", async () => {
    const r = await fitBox({
      memMib: POWER_MIB,
      hosted: true,
      root: {
        source: "/dev/nvme0n1p2",
        fstype: "ext4",
        partition: { disk: "nvme0n1", number: 2 },
      },
    });
    expect(r.disk).toEqual([
      "growpart /dev/nvme0n1 2",
      "resize2fs /dev/nvme0n1p2",
    ]);
    expect(r.exit).toBe(0);
  });

  it("still grows the filesystem when the partition already fills the disk", async () => {
    // A boot that ended between the two steps: the partition is grown and the
    // filesystem is not. NOCHANGE is growpart's answer, not a failure.
    const r = await fitBox({
      memMib: POWER_MIB,
      hosted: true,
      growpart: "nochange",
    });
    expect(r.disk).toEqual(["growpart /dev/sda 1", "resize2fs /dev/sda1"]);
    expect(r.exit).toBe(0);
  });

  it.each([
    ["growpart", { growpart: "fail" as const }],
    ["resize2fs", { resize2fs: "fail" as const }],
  ])("fails the unit when %s fails", async (step, opts) => {
    const r = await fitBox({ memMib: POWER_MIB, hosted: true, ...opts });
    expect(r.disk.some((l) => l.startsWith(`${step} `))).toBe(true);
    expect(r.exit).toBe(1);
  });

  it("never touches the disk of a self-hosted box, and still fits its memory cap", async () => {
    const r = await fitBox({
      memMib: POWER_MIB,
      hosted: false,
      systemDropin: ENTRY_DROPIN,
    });
    expect(r.probe).toBe("present");
    expect(
      r.calls.filter((l) => /^(growpart|resize2fs|lsblk) /.test(l)),
    ).toEqual([]);
    expect(parseDropin(r.systemDropin).values).toEqual(POWER_VALUES);
    expect(r.exit).toBe(0);
  });

  it.each([
    [
      "an xfs root",
      {
        source: "/dev/sda1",
        fstype: "xfs",
        partition: { disk: "sda", number: 1 },
      },
    ],
    [
      "an LVM root",
      { source: "/dev/mapper/ubuntu--vg-ubuntu--lv", fstype: "ext4" },
    ],
  ])("leaves %s alone", async (_label, root) => {
    const r = await fitBox({
      memMib: POWER_MIB,
      hosted: true,
      root,
      systemDropin: ENTRY_DROPIN,
    });
    expect(r.probe).toBe("present");
    expect(r.disk).toEqual([]);
    // The run reached its end: the memory step after or before it still ran.
    expect(parseDropin(r.systemDropin).values).toEqual(POWER_VALUES);
    expect(r.exit).toBe(0);
  });

  it("skips the disk without failing on an image that has no growpart", async () => {
    const r = await fitBox({
      memMib: POWER_MIB,
      hosted: true,
      growpart: "absent",
      systemDropin: ENTRY_DROPIN,
    });
    expect(r.probe).toBe("absent");
    expect(r.disk).toEqual([]);
    expect(parseDropin(r.systemDropin).values).toEqual(POWER_VALUES);
    expect(r.exit).toBe(0);
  });

  // ---- the unit ----------------------------------------------------------

  it("installs a boot unit that runs before the office and before any user manager, and only enables it", async () => {
    const root = mkdtempSync(join(dir, "proc-fit-unit-"));
    const { out, exit } = await run(
      root,
      `DRY_RUN=1; OOM_TOOL_PATH=/usr/local/sbin/isomux-oom-protect; install_fit_box_unit`,
    );
    expect(exit).toBe(0);
    const unit = out
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => /^[A-Za-z]+=/.test(l));
    const all = (key: string) =>
      unit
        .filter((l) => l.startsWith(`${key}=`))
        .flatMap((l) => l.slice(key.length + 1).split(/\s+/))
        .filter(Boolean);
    expect(all("Type")).toEqual(["oneshot"]);
    expect(all("ExecStart")).toEqual([
      "/usr/local/sbin/isomux-oom-protect",
      "--fit-box",
    ]);
    expect(all("Before")).toContain("isomux.service");
    // user@.service runs After=systemd-user-sessions.service: a lingering
    // user manager must not load the old user drop-in before this rewrites it.
    expect(all("Before")).toContain("systemd-user-sessions.service");
    expect(all("After")).toContain("local-fs.target");
    expect(all("WantedBy")).toEqual(["multi-user.target"]);
    const systemctl = out
      .split("\n")
      .filter((l) => l.includes("DRY-RUN: systemctl"));
    expect(
      systemctl.some((l) => /enable\b.*isomux-fit-box\.service/.test(l)),
    ).toBe(true);
    // Enabled for the next boot, never started by an install or an update:
    // a start would grow the disk in the middle of an update.
    expect(systemctl.filter((l) => /--now|\bstart\b|restart/.test(l))).toEqual(
      [],
    );
  });
});
