// Test support for the tests of deploy/oom-protect.sh: a fake /proc, the copies
// of the script that a test can source or run, and the fake box of --fit-box.
//
// Real pids cannot be used: the interesting cases are a refused write and a pid
// that gets recycled mid-stamp, neither of which is reproducible on demand
// against a live /proc. The script therefore reads and writes through a
// PROC_ROOT variable, and these tests point it at a directory tree they build.
// `main "$@"` is stripped from the copy under test so the functions can be
// sourced; oom-protect.test.ts pins that the real script still calls it.

import { expect } from "bun:test";
import {
  chmodSync,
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

export const SCRIPT = new URL("./oom-protect.sh", import.meta.url).pathname;
export const SRC = readFileSync(SCRIPT, "utf8");

export let dir = "";
export let testable = "";
export let mainable = "";
let fitable = "";
let noGrowpartBin = "";

export function setUpOomProtect(): void {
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
  // the guard is pinned in oom-protect.test.ts so stripping it cannot hide a
  // removal.)
  mainable = join(dir, "mainable.sh");
  const unguarded = SRC.replace(
    /^ {2}\[\[ \$EUID -eq 0 \]\] \|\| \{\n[^}]*\}\n/m,
    "",
  ).replace("\nPROC_ROOT=/proc\n", "\nPROC_ROOT=${PROC_ROOT:-/proc}\n");
  expect(unguarded).not.toContain("EUID");
  expect(unguarded).toContain("PROC_ROOT:-/proc");
  writeFileSync(mainable, unguarded);
  setUpFitBox();
}

function setUpFitBox(): void {
  // The root guard and the entry call removed, so a case can set the seams
  // and then call main itself.
  fitable = join(dir, "fitable.sh");
  const body = readFileSync(mainable, "utf8").replace(/\nmain "\$@"\n$/, "\n");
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
}

export function tearDownOomProtect(): void {
  rmSync(dir, { recursive: true, force: true });
}

/** A fake /proc holding one process: a start time, a score, and a cgroup. */
export function fakeProc(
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
export async function run(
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

// The drop-in that the tool wrote on an Entry box (7941 MiB) before task
// 61268af1, with the brake that an update takes away.
export const ENTRY_DROPIN = [
  "# Written by isomux-oom-protect from this box's RAM at the time the tool ran.",
  "[Service]",
  "MemoryMax=6917M",
  "MemoryHigh=5879M",
  "MemorySwapMax=6144M",
  "",
].join("\n");
// The box after the move: MemoryMax = 85% of 24000 - 1024.
export const POWER_MIB = 24000;
export const POWER_VALUES = {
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

export interface Box {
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

export async function fitBox(box: Box) {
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
  const read = (f: string) => (existsSync(f) ? readFileSync(f, "utf8") : null);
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
        (l) => l.startsWith("[isomux-oom-protect]") && !l.includes("root disk"),
      ),
    systemCgroupMax: cg(SYSTEM_CGROUP),
    userCgroupMax: cg(USER_CGROUP),
    systemCgroupHigh: cg(SYSTEM_CGROUP, "memory.high"),
    userCgroupHigh: cg(USER_CGROUP, "memory.high"),
  };
}

/** The [Service] settings of a drop-in, and whether it carries our marker. */
export function parseDropin(text: string | null) {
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
export async function installText(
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
