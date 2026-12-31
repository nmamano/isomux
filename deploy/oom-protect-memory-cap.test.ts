// deploy/oom-protect.sh - the memory caps of the office and of the members'
// runners, as an install, an update and a boot (--fit-box) write them.

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import {
  OFFICE_GROUPS_ENV,
  splitOfficeGroups,
} from "../server/office-groups.ts";
import {
  type Box,
  ENTRY_DROPIN,
  POWER_MIB,
  POWER_VALUES,
  dir,
  fakeProc,
  fitBox,
  installText,
  parseDropin,
  run,
  setUpOomProtect,
  tearDownOomProtect,
  testable,
} from "./oom-protect-fixture.ts";

beforeAll(setUpOomProtect);
afterAll(tearDownOomProtect);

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

// The memory cap. The root disk and the boot unit are in oom-protect.test.ts,
// and the fake box in oom-protect-fixture.ts.
describe("--fit-box: a resized box at boot", () => {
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
});
