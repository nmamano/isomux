// deploy/install.sh hand_over_old_updater - an updater from before v2026.10.8
// runs the target's dependency sync before it stops the office. In that step
// the installer puts the target's updater in its place, ends the old run and
// starts the update again. The whole installer is loaded minus its final
// `main "$@"`, and main runs it in the deps mode, so the call, its place in
// deps_only and the installer's lock are the real ones.
//
// The parent is a stand-in for the old updater: it makes the same call, and it
// ends itself when the installer asked for its end (a systemctl restart in the
// update unit, a kill in a terminal). Both are stubs, so no signal is sent.
// Nothing is installed. Zero LLM.

import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { randomBytes } from "crypto";
import { spawn, spawnSync } from "child_process";
import { tmpdir } from "os";
import { join } from "path";

const SOURCE = readFileSync(new URL("./install.sh", import.meta.url), "utf8");
// A test process is never root, and main takes the installer's lock only as
// root.
const DEFINITIONS = SOURCE.slice(
  0,
  SOURCE.lastIndexOf('\nmain "$@"'),
).replaceAll("$EUID -eq 0", "0 -eq 0");
const TODAYS_UPDATER = readFileSync(
  new URL("../scripts/update.sh", import.meta.url),
  "utf8",
);
// What tells an updater that stops the office for its state copy.
const OLD_TEXT = "fail_snapshot() {\n  :\n}\n";

const TARGET = "v2026.12.31";
const TARGET_WITHOUT_UPDATER = "v2026.12.29";
const TARGET_WITH_OLD_UPDATER = "v2026.12.28";
const NEW_UPDATER = "#!/usr/bin/env bash\n# the target's updater\n";
const unitOf = (tag: string) => `isomux-update@${tag}.service`;

// Every step of deps_only that changes the box, read from its body. Not
// restore_caddy_state, which each failure calls and which does nothing before
// the snapshot.
const DEPS_STEPS = (() => {
  const at = SOURCE.lastIndexOf("\ndeps_only() {");
  const body = SOURCE.slice(at, SOURCE.indexOf("\n}\n", at));
  const names = [
    ...body.matchAll(/^\s*(?:if ! )?(?:\(set -Ee; )?([a-z_]+)\b/gm),
  ]
    .map((m) => m[1]!)
    .filter((n) => new RegExp(`^${n}\\(\\) `, "m").test(SOURCE));
  return [...new Set(names)].filter(
    (n) =>
      ![
        "log",
        "die",
        "step",
        "outcome_add",
        "deps_only",
        "restore_caddy_state",
        "hand_over_old_updater",
      ].includes(n),
  );
})();

let trust: string;
const fixtures: string[] = [];

function sh(cwd: string, cmd: string) {
  const r = spawnSync("sh", ["-c", cmd], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd} failed: ${r.stderr}`);
}

beforeAll(() => {
  trust = mkdtempSync(join(tmpdir(), "isomux-hand-over-trust-"));
  const src = join(trust, "src");
  mkdirSync(join(src, "scripts"), { recursive: true });
  sh(
    src,
    "git init -q -b main && git config user.email t@t && git config user.name T",
  );
  writeFileSync(join(src, "scripts/update.sh"), `#!/bin/bash\n${OLD_TEXT}`);
  sh(
    src,
    `git add . && git commit -qm a && git tag -a ${TARGET_WITH_OLD_UPDATER} -m a`,
  );
  sh(
    src,
    `git rm -q scripts/update.sh && git commit -qm b && git tag -a ${TARGET_WITHOUT_UPDATER} -m b`,
  );
  mkdirSync(join(src, "scripts"), { recursive: true });
  writeFileSync(join(src, "scripts/update.sh"), NEW_UPDATER);
  sh(src, `git add . && git commit -qm c && git tag -a ${TARGET} -m c`);
  sh(trust, "git clone -q --bare src trust.git");
});

afterEach(() => {
  for (const dir of fixtures.splice(0))
    rmSync(dir, { recursive: true, force: true });
});
afterAll(() => rmSync(trust, { recursive: true, force: true }));

function stub(bin: string, name: string, body: string) {
  writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
}

// The old updater's deps step, then what follows it: a result of 0 goes on
// into the old path, any other result is its own failure. Its first line of
// output must survive the hand-over's message in the same file.
const PARENT = `
echo "old updater output"
echo "$$" > "$FIX/parent.pid"
readlink "/proc/$$/fd/1" > "$FIX/parent.stdout"
env -i PATH="$FIX/bin:/usr/bin:/bin" HOME="$FIX" TMPDIR="$FIX/tmp" FIX="$FIX" \\
  FAIL_VERB="$FAIL_VERB" NO_END="$NO_END" ISOMUX_DEPS_ONLY=1 \\
  /bin/bash "$INSTALLER" > "$DEPS_OUTPUT" 2>&1 255<&- &
child=$!
while [[ -e /proc/$child/exe ]]; do
  if [[ -e $FIX/end-parent ]]; then echo parent-ended >> "$FIX/events"; exit 143; fi
  sleep 0.02
done
rc=0
wait "$child" || rc=$?
if ((rc == 0)); then echo old-run-goes-on >> "$FIX/events"
else echo old-run-fails >> "$FIX/events"; fi
exit "$rc"
`;

// One line per call, with what holds at that moment: is the parent alive, is
// the installer's lock taken, does the caller ignore TERM and HUP.
const SYSTEMCTL = `
pid=$(cat "$FIX/parent.pid")
parent=gone; [[ ! -e /proc/$pid/exe ]] || parent=alive
lock=free; flock -n "$FIX/install.lock" true || lock=held
ign=$((16#$(sed -n 's/^SigIgn:[[:space:]]*//p' /proc/$$/status)))
stops=heard; (((ign & 16385) != 16385)) || stops=ignored
printf 'systemctl %s | parent=%s lock=%s stops=%s\\n' "$*" "$parent" "$lock" "$stops" >> "$FIX/events"
wc -c < "$FIX/stdout" > "$FIX/stdout-size"
verb=""
for a in "$@"; do [[ $a == -* ]] || { verb=$a; break; }; done
if [[ $verb == "$FAIL_VERB" ]]; then exit 1; fi
if [[ $verb == restart && -z $NO_END ]]; then : > "$FIX/end-parent"; fi
exit 0`;

interface Opts {
  // Where the update runs: the office's update unit, or a shell.
  where: "unit" | "terminal";
  target?: string;
  flags?: string[];
  // The parent's script text: an old updater, today's, or none that can be
  // read (fd 255 of the parent is a pipe, as a terminal's shell has its tty
  // there).
  parentText?: "old" | "today" | "unreadable";
  // The parent has no release tag among its arguments.
  noTag?: boolean;
  // The installed updater, when it is not the parent's own text.
  installed?: string;
  updaterPath?: string;
  serviceUser?: string;
  failVerb?: string;
  // The stop of the old run does not come.
  noEnd?: boolean;
  // The old run's stdout is a socket, as under a server that spawned it.
  socketStdout?: boolean;
}

async function handOver(opts: Opts) {
  const fix = mkdtempSync(join(tmpdir(), "isomux-hand-over-"));
  fixtures.push(fix);
  const bin = join(fix, "bin");
  for (const d of ["bin", "sbin", "tmp", "state"]) mkdirSync(join(fix, d));
  sh(fix, `cp -r ${trust}/trust.git state/trust.git`);
  stub(bin, "systemctl", SYSTEMCTL);
  stub(bin, "systemd-cat", `sed 's/^/journal: /' >> "$FIX/events"`);
  stub(bin, "apt-get", "exit 0");
  const target = opts.target ?? TARGET;
  writeFileSync(join(fix, "events"), "");
  writeFileSync(
    join(fix, "cgroup"),
    opts.where === "unit"
      ? `0::/system.slice/system-isomux\\x2dupdate.slice/${unitOf(target)}\n`
      : "0::/user.slice/user-0.slice/session-3.scope\n",
  );
  const updater = join(fix, "sbin", "isomux-update");
  const parentText = opts.parentText ?? "old";
  // The parent runs PARENT and exits before the text that follows it.
  const script = `#!/usr/bin/env bash\n${PARENT}\n${parentText === "today" ? TODAYS_UPDATER : OLD_TEXT}`;
  const installed = opts.installed ?? script;
  writeFileSync(updater, installed, { mode: 0o755 });
  const before = statSync(updater);
  // The name the old updaters give their copy of the target's installer.
  const installer = `/tmp/isomux-deps.${randomBytes(8).toString("hex")}`;
  // And the name of the file that holds its output, from v2026.9.1 on.
  const output = `/tmp/isomux-deps-output.${randomBytes(8).toString("hex")}`;
  fixtures.push(installer, output);
  // Open here, so the text can be read after the installer removes the file.
  const outputFd = openSync(output, "w+");
  writeFileSync(
    installer,
    `${DEFINITIONS}
echo "$$" > "$FIX/installer.pid"
trap 'echo "installer-exit $?" >> "$FIX/events"' EXIT
CONTAINER_DIR="$FIX/no-container"
CONTAINER_UNIT="$FIX/no-container.service"
CONTAINER_LOCK="$FIX/install.lock"
SERVICE_USER=${opts.serviceUser ?? "$(id -un)"}
CADDYFILE="$FIX/Caddyfile"
UPDATE_STATE_DIR="$FIX/state"
UPDATE_UNIT="$FIX/isomux-update@.service"
CADDY_SNAPSHOT_FILE="$FIX/state/caddy-snapshot"
UPDATER_PATH=${opts.updaterPath ?? '"$FIX/sbin/isomux-update"'}
SELF_CGROUP_FILE="$FIX/cgroup"
HANDOVER_WAIT_SECONDS=${opts.noEnd ? 1 : 10}
kill() {
  local who=other
  [[ " $* " != *" $(cat "$FIX/parent.pid") "* ]] || who=parent
  local stops=heard
  [[ $(trap -p TERM)$(trap -p HUP) != "trap -- '' SIGTERMtrap -- '' SIGHUP" ]] || stops=ignored
  echo "kill $1 $who | stops=$stops" >> "$FIX/events"
  [[ -n $NO_END ]] || : > "$FIX/end-parent"
}
${DEPS_STEPS.filter((n) => n !== "write_update_unit")
  .map((n) => `${n}() { echo "step ${n}" >> "$FIX/events"; }`)
  .join("\n")}
main
`,
  );
  const args =
    parentText === "unreadable"
      ? ["-c", `exec 255<>"$FIX/pipe"\n${PARENT}`, "isomux-update"]
      : [updater];
  if (parentText === "unreadable") sh(fix, "mkfifo pipe");
  if (!opts.noTag) args.push(target);
  args.push(...(opts.flags ?? []));
  const stdoutFile = join(fix, "stdout");
  writeFileSync(stdoutFile, "");
  const fd = openSync(stdoutFile, "w");
  const child = spawn("bash", args, {
    env: {
      PATH: process.env.PATH,
      FIX: fix,
      INSTALLER: installer,
      DEPS_OUTPUT: output,
      FAIL_VERB: opts.failVerb ?? "none",
      NO_END: opts.noEnd ? "1" : "",
    },
    stdio: ["ignore", opts.socketStdout ? "pipe" : fd, "ignore"],
  });
  closeSync(fd);
  let ended = false;
  child.on("exit", () => (ended = true));
  const read = (f: string) =>
    existsSync(join(fix, f)) ? readFileSync(join(fix, f), "utf8") : "";
  // The installer outlives the parent on the way through a terminal.
  const done = () =>
    ended && !existsSync(`/proc/${read("installer.pid").trim() || "none"}/exe`);
  for (let i = 0; i < 1000 && !done(); i++) await Bun.sleep(10);
  const finished = done();
  if (!finished) {
    // Ends the parent, and with it a read that waits on its pipe.
    writeFileSync(join(fix, "end-parent"), "");
    for (let i = 0; i < 500 && !done(); i++) await Bun.sleep(10);
  }
  const events = read("events").split("\n").filter(Boolean);
  const depsOutput = readFileSync(outputFd, "utf8");
  closeSync(outputFd);
  const detail = `${read("events")}--- installer\n${depsOutput}`;
  if (!finished) throw new Error(`the installer hung\n${detail}`);
  // No call fell through to a missing stub.
  expect(depsOutput).not.toContain("command not found");
  const exit = events.find((e) => e.startsWith("installer-exit "));
  return {
    detail,
    events,
    installerCode: Number(exit?.split(" ")[1] ?? NaN),
    // What became of the old run.
    oldRun: events.find((e) =>
      ["parent-ended", "old-run-goes-on", "old-run-fails"].includes(e),
    ),
    steps: events.filter((e) => e.startsWith("step ")).map((e) => e.slice(5)),
    // Calls that start, restart or end something.
    acts: events.filter((e) => /^(kill|systemctl (re)?start)\b/.test(e)),
    systemctl: events.filter((e) => e.startsWith("systemctl ")),
    journal: events.filter((e) => e.startsWith("journal: ")),
    stdout: read("stdout"),
    stdoutTarget: read("parent.stdout"),
    stdoutSizeAtLastCall: Number(read("stdout-size")),
    updater: readFileSync(updater, "utf8"),
    updaterStat: statSync(updater),
    installedBefore: installed,
    statBefore: before,
    unit: read("isomux-update@.service"),
    // Files the ended run and this installer would leave in /tmp.
    leftovers: [
      ...readdirSync(join(fix, "tmp")),
      ...(existsSync(installer) ? ["installer copy"] : []),
      ...(existsSync(output) ? ["installer output"] : []),
    ],
    sbin: readdirSync(join(fix, "sbin")),
  };
}
type Result = Awaited<ReturnType<typeof handOver>>;

function expectNewUpdater(r: Result) {
  expect(r.updater).toBe(NEW_UPDATER);
  expect(r.updaterStat.mode & 0o777).toBe(0o755);
  // Renamed into place: bash still reads the old file while the old run ends.
  expect(r.updaterStat.ino).not.toBe(r.statBefore.ino);
  expect(r.sbin).toEqual(["isomux-update"]);
}

function expectUntouched(r: Result) {
  expect(r.acts).toEqual([]);
  expect(r.updater).toBe(r.installedBefore);
  expect(r.updaterStat.ino).toBe(r.statBefore.ino);
}

describe("install.sh deps mode under an updater that needs no hand-over", () => {
  it.each<[string, Opts]>([
    // Also the guard that today's updater never carries the old one's mark:
    // with it, each update would hand itself over without end.
    ["today's updater", { where: "unit", parentText: "today" }],
    [
      "a shell in a terminal",
      { where: "terminal", parentText: "unreadable", noTag: true },
    ],
    [
      "an updater whose text cannot be read, with a new one installed",
      { where: "unit", parentText: "unreadable", installed: NEW_UPDATER },
    ],
  ])(
    "%s: the sync runs in full",
    async (_name, opts) => {
      const r = await handOver(opts);
      expect({ code: r.installerCode, oldRun: r.oldRun }).toEqual({
        code: 0,
        oldRun: "old-run-goes-on",
      });
      expect(r.steps).toContain("install_packages");
      expect(r.steps.at(-1)).toBe("write_update_outcome");
      expectUntouched(r);
    },
    20_000,
  );
});

describe("install.sh deps mode under an old updater", () => {
  it("in the update unit: installs the target's updater and restarts the unit", async () => {
    const r = await handOver({ where: "unit" });
    expect(r.oldRun, r.detail).toBe("parent-ended");
    expect(r.steps).toEqual([]);
    expectNewUpdater(r);
    expect(r.unit).toContain("TimeoutStopSec=");
    // systemd ends the old run and starts the new one in one job. The stop
    // reaches the installer too, which must not report a failure for it.
    expect(r.systemctl).toEqual([
      expect.stringMatching(/^systemctl daemon-reload \|/),
      `systemctl restart --no-block ${unitOf(TARGET)} | parent=alive lock=held stops=ignored`,
    ]);
    expect(r.acts).toHaveLength(1);
    // The old run's journal says why it ends.
    expect(r.journal.length).toBeGreaterThan(0);
    // Any other code than 0: the old run can never take it for a finished sync.
    expect(r.installerCode).toBeGreaterThan(0);
    expect(r.leftovers).toEqual([]);
  }, 20_000);

  it("in a terminal: ends the old run, then starts the update unit", async () => {
    const r = await handOver({ where: "terminal" });
    expect(r.oldRun, r.detail).toBe("parent-ended");
    expect(r.steps).toEqual([]);
    expectNewUpdater(r);
    // The new run takes both locks, so the old run and this installer's lock
    // are gone when it starts.
    expect(r.systemctl[0]).toMatch(/^systemctl daemon-reload .*lock=held/);
    expect(r.acts).toEqual([
      "kill -TERM parent | stops=ignored",
      `systemctl start --no-block ${unitOf(TARGET)} | parent=gone lock=free stops=ignored`,
    ]);
    // The person reads where the update goes on, below what was there.
    expect(r.stdout).toStartWith("old updater output\n");
    expect(r.stdout).toContain(unitOf(TARGET));
    expect(r.installerCode).toBeGreaterThan(0);
    expect(r.leftovers).toEqual([]);
  }, 20_000);

  it("in a terminal whose output is a socket: hands over the same way", async () => {
    const r = await handOver({ where: "terminal", socketStdout: true });
    // The condition under test: /proc/<pid>/fd/1 of a socket cannot be opened.
    expect(r.stdoutTarget).toStartWith("socket:");
    expect(r.oldRun, r.detail).toBe("parent-ended");
    expect(r.acts.at(-1)).toMatch(/^systemctl start .*parent=gone/);
  }, 20_000);

  it("whose text cannot be read: takes the installed updater for it", async () => {
    const r = await handOver({
      where: "unit",
      parentText: "unreadable",
      installed: OLD_TEXT,
    });
    expect(r.oldRun, r.detail).toBe("parent-ended");
    expect(r.steps).toEqual([]);
    expectNewUpdater(r);
  }, 20_000);

  it("with --allow-downgrade, which the unit cannot carry: only installs the updater, for the next try", async () => {
    const r = await handOver({
      where: "terminal",
      flags: ["--allow-downgrade"],
    });
    expect(r.oldRun, r.detail).toBe("old-run-fails");
    expect(r.steps).toEqual([]);
    expect(r.acts).toEqual([]);
    expectNewUpdater(r);
  }, 20_000);

  it("in a terminal, when the update unit does not start: says so after the old run is gone", async () => {
    const r = await handOver({ where: "terminal", failVerb: "start" });
    expect(r.oldRun, r.detail).toBe("parent-ended");
    expect(r.acts.at(-1)).toMatch(/^systemctl start /);
    expect(r.stdout.length).toBeGreaterThan(r.stdoutSizeAtLastCall);
    expectNewUpdater(r);
  }, 20_000);

  // The old run ends in its own failure, with the office up: never a 0, never
  // a later step of the sync.
  it.each<[string, Opts, "old" | "new", RegExp | null]>([
    [
      "a target without an updater",
      { where: "unit", target: TARGET_WITHOUT_UPDATER },
      "old",
      null,
    ],
    [
      "a target with an old updater",
      { where: "unit", target: TARGET_WITH_OLD_UPDATER },
      "old",
      null,
    ],
    [
      "an updater that cannot be written",
      { where: "unit", updaterPath: "/proc/isomux-no-such-dir/isomux-update" },
      "old",
      null,
    ],
    [
      "a box without the service account",
      { where: "unit", serviceUser: "isomux-no-such-user" },
      "old",
      null,
    ],
    [
      "a unit that systemd does not load",
      { where: "unit", failVerb: "daemon-reload" },
      "new",
      null,
    ],
    [
      "a restart that systemd refuses",
      { where: "unit", failVerb: "restart" },
      "new",
      /^systemctl restart /,
    ],
    [
      "a unit whose stop does not come",
      { where: "unit", noEnd: true },
      "new",
      /^systemctl restart /,
    ],
    [
      "an old run that does not end",
      { where: "terminal", noEnd: true },
      "new",
      /^kill -TERM parent /,
    ],
  ])(
    "%s: the old run fails and the office stays up",
    async (_name, opts, updater, act) => {
      const r = await handOver(opts);
      expect({ oldRun: r.oldRun, steps: r.steps }, r.detail).toEqual({
        oldRun: "old-run-fails",
        steps: [],
      });
      expect(r.installerCode).toBeGreaterThan(0);
      expect(r.acts).toHaveLength(act ? 1 : 0);
      if (act) expect(r.acts[0]).toMatch(act);
      expect(r.updater).toBe(
        updater === "new" ? NEW_UPDATER : r.installedBefore,
      );
      expect(r.sbin).toEqual(["isomux-update"]);
      // The journal tells the reason, not only the old run's own words for it.
      expect(r.detail).toContain("ERROR: ");
    },
    20_000,
  );
});

it("reads the steps of the dependency sync from its body", () => {
  expect(DEPS_STEPS).toContain("install_packages");
  expect(DEPS_STEPS).toContain("configure_needrestart");
  expect(DEPS_STEPS.at(-1)).toBe("write_update_outcome");
  expect(DEFINITIONS).not.toContain("$EUID -eq 0");
});
