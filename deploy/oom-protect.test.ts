// deploy/oom-protect.sh - the kill-order logic, exercised against a fake /proc.
//
// This task (c5b4e89e) exists because the original verification trusted
// `systemctl show`, which reports the value that was ASKED for. The kernel held
// something else for a week and nobody noticed. So the behaviour that has to be
// pinned here is not "the tool writes a number" but "the tool reads the number
// back and says so when it did not take" - a later refactor that quietly drops
// the readback would recreate the July bug exactly.

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { MACHINE_NOW } from "../server/memory-guard.ts";
import {
  ENTRY_DROPIN,
  POWER_MIB,
  POWER_VALUES,
  SCRIPT,
  SRC,
  dir,
  fakeProc,
  fitBox,
  mainable,
  parseDropin,
  run,
  setUpOomProtect,
  tearDownOomProtect,
  testable,
} from "./oom-protect-fixture.ts";

beforeAll(setUpOomProtect);
afterAll(tearDownOomProtect);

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

// The root disk and the boot unit. The memory cap of --fit-box is in
// oom-protect-memory-cap.test.ts, and the fake box in oom-protect-fixture.ts.
describe("--fit-box: a resized box at boot", () => {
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
