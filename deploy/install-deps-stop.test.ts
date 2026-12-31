// deploy/install.sh dependency sync under a stop signal or a kill (task
// 6c29eab5, finding F4 of formal/update). The whole installer is loaded minus
// its final `main "$@"`, so the top-level traps are the real ones, and
// install_packages, snapshot_caddy_state, restore_caddy_state and deps_only
// run for real. A stateful systemctl stub holds Caddy's active, enabled and
// masked state; `apt-get update` is where the sync waits while Caddy is
// masked. The run is its own process group, and a stop signal goes to the
// whole group, the way isomux-update@.service stops its control group.
// ISOMUX_DEPS_RECOVER=1, which the updater's resume runs after a power cut, and
// the step that covers an update with a resume (task 16627d00) are here too.
// Nothing is installed. Zero LLM.

import { afterAll, describe, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { spawn, spawnSync } from "child_process";

const SOURCE = readFileSync(new URL("./install.sh", import.meta.url), "utf8");
const DEFINITIONS = SOURCE.slice(0, SOURCE.lastIndexOf('\nmain "$@"'));
// deps_only refuses a non-root run; a test process is never root.
const ROOT_GUARD = '[[ $EUID -eq 0 ]] || die "ISOMUX_DEPS_ONLY needs root';
// deps_recover has the same guard, with its own words.
const NO_ROOT_GUARD = DEFINITIONS.replace(
  ROOT_GUARD,
  'true || die "ISOMUX_DEPS_ONLY needs root',
).replace(/^deps_recover\(\) \{[\s\S]*?^\}$/m, (body) =>
  body.replace("[[ $EUID -eq 0 ]] ||", "true ||"),
);

// The full-install steps in main, read from its body, so a new step is
// stubbed too. install_packages runs for real.
const MAIN_STEPS = (() => {
  const at = SOURCE.lastIndexOf("\nmain() {");
  const body = SOURCE.slice(at, SOURCE.indexOf("\n}\n", at));
  return [...body.matchAll(/^ {2}([a-z_]+)$/gm)]
    .map((m) => m[1]!)
    .filter((name) => new RegExp(`^${name}\\(\\) `, "m").test(SOURCE))
    .filter((name) => name !== "install_packages");
})();

// The steps deps_only runs after the package step. Each one is a stub.
const LATER_STEPS = [
  "converge_bun",
  "configure_oom_protection",
  "install_rescue_command",
  "install_member_user_command",
  "backfill_firewall_record",
  "restore_recorded_firewall_rules",
  "install_harden_tool",
  "install_hardening_verifier",
  "install_browser",
  "configure_codex_sandbox",
  "configure_bwrap_apparmor",
  "configure_app_sandbox",
  "configure_user_manager",
  "unlink_bundled_claude",
  "refresh_hosted_tls_renewal",
  "migrate_managed_caddyfile",
  "write_loopback_bind_if_proxied",
  "write_update_outcome",
  // Reads the real unit path under /etc.
  "write_update_unit",
];

const fixtures: string[] = [];
afterAll(() => {
  for (const dir of fixtures.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function stub(bin: string, name: string, body: string) {
  writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
}

interface Caddy {
  active: boolean;
  enabled: boolean;
  masked: boolean;
}

// One box: a scratch dir with the Caddy state files, the stubs and the
// snapshot file's path.
function box(caddy: Caddy) {
  const fix = mkdtempSync(join(tmpdir(), "isomux-deps-stop-"));
  fixtures.push(fix);
  const bin = join(fix, "bin");
  mkdirSync(bin);
  mkdirSync(join(fix, "state"), { mode: 0o700 });
  setCaddy(fix, caddy);
  // Real systemd: start and enable fail on a masked unit, mask and unmask
  // leave the running state alone, is-enabled reports "masked".
  stub(
    bin,
    "systemctl",
    `printf 'systemctl %s\\n' "$*" >> "$FIX/events"
verb=""
for a in "$@"; do [[ $a == -* ]] || { verb=$a; break; }; done
c="$FIX/caddy"
masked=$(cat "$c/masked")
if [[ -n \${FAIL_VERB:-} && $verb == "$FAIL_VERB" ]]; then exit 1; fi
case $verb in
  cat) exit 0 ;;
  start) [[ $masked == 1 ]] && exit 1; echo 1 > "$c/active" ;;
  stop) echo 0 > "$c/active" ;;
  enable) [[ $masked == 1 ]] && exit 1; echo 1 > "$c/enabled" ;;
  disable) echo 0 > "$c/enabled" ;;
  mask) echo 1 > "$c/masked" ;;
  unmask) echo 0 > "$c/masked" ;;
  is-active) [[ $(cat "$c/active") == 1 ]] || exit 3 ;;
  is-enabled)
    if [[ $masked == 1 ]]; then [[ " $* " == *" -q "* ]] || echo masked; exit 1; fi
    [[ $(cat "$c/enabled") == 1 ]] || exit 1 ;;
esac
exit 0`,
  );
  // BLOCK_APT: the package refresh waits until the test stops the run.
  // Real apt repairs what a cut left (the files of the type Cut) in two ways:
  // --fix-broken skips an upgrade, and a named package is refused while a
  // dependency is missing.
  stub(
    bin,
    "apt-get",
    `printf 'apt-get %s\\n' "$*" >> "$FIX/events"
if [[ -n \${BLOCK_APT:-} ]]; then : > "$FIX/apt-started"; exec sleep 30; fi
[[ " $* " == *" install "* && " $* " != *" --download-only "* ]] || exit 0
if [[ \${APT_REPAIRS:-yes} != yes ]]; then [[ $APT_REPAIRS == no ]]; exit; fi
if [[ " $* " == *" --fix-broken "* ]]; then rm -f "$FIX/half-new" "$FIX/no-dependency"; exit 0; fi
[[ ! -e $FIX/half-new && ! -e $FIX/no-dependency ]] || exit 100
[[ " $* " != *" --reinstall "*" half-upgrade "* ]] || rm -f "$FIX/half-upgrade"`,
  );
  // Real dpkg starts a service through its maintainer scripts, which a mask
  // stops. --configure -a says nothing about a half unpacked package, and
  // --audit also names old faults of the box, which no update made.
  stub(
    bin,
    "dpkg",
    `printf 'dpkg %s frontend=%s\\n' "$*" "\${DEBIAN_FRONTEND:-}" >> "$FIX/events"
if [[ $* == --audit ]]; then echo "an old fault"; exit 0; fi
[[ ! -e $FIX/no-dependency ]] || exit 1
exit "\${DPKG_RC:-0}"`,
  );
  stub(
    bin,
    "dpkg-query",
    `[[ $* == *'\${db:Status-Eflag} \${binary:Package}'* ]] || exit 2
echo "ok whole"
for p in half-new half-upgrade; do [[ ! -e $FIX/$p ]] || echo "reinstreq $p"; done`,
  );
  return { fix, snapshot: join(fix, "state", "caddy-snapshot") };
}

function setCaddy(fix: string, c: Caddy) {
  const dir = join(fix, "caddy");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "active"), c.active ? "1\n" : "0\n");
  writeFileSync(join(dir, "enabled"), c.enabled ? "1\n" : "0\n");
  writeFileSync(join(dir, "masked"), c.masked ? "1\n" : "0\n");
}

function caddyOf(fix: string): Caddy {
  const read = (f: string) =>
    readFileSync(join(fix, "caddy", f), "utf8").trim() === "1";
  return {
    active: read("active"),
    enabled: read("enabled"),
    masked: read("masked"),
  };
}

// What a cut of dpkg leaves: a new package or an upgrade that is half
// unpacked, or an unpacked package whose dependency is not there yet.
type Cut = "half-new" | "half-upgrade" | "no-dependency";

interface RunOpts {
  // Every package and the pinned Caddy are present: the sync runs no apt.
  present: boolean;
  // An office with an owner behind the managed Caddyfile: Caddy stays up.
  claimed?: boolean;
  // Stop the run with this signal once apt is running.
  signal?: "SIGTERM" | "SIGKILL";
  failVerb?: string;
  // A full install (main) instead of a dependency sync.
  full?: boolean;
  // ISOMUX_DEPS_RECOVER=1 instead of a dependency sync.
  recover?: boolean;
  // dpkg's exit code.
  dpkgRc?: number;
  // What apt's install does for what a cut left (default: repairs it).
  aptRepairs?: "fails" | "no";
}

interface Result {
  code: number | null;
  signal: string | null;
  out: string;
  // The sync reached its end.
  done: boolean;
  // Caddy was masked and down while apt ran (only with a signal).
  maskedDuringApt: boolean | null;
}

async function run(
  fix: string,
  snapshot: string,
  opts: RunOpts,
): Promise<Result> {
  rmSync(join(fix, "apt-started"), { force: true });
  const stubs = (opts.full ? MAIN_STEPS : LATER_STEPS)
    .map((f) =>
      f === "install_service" || f === "fetch_isomux"
        ? `${f}() { if [[ -e $FIX/state/update-journal ]]; then echo "${f} with a journal"; else echo "${f} without a journal"; fi >> "$FIX/events"; }`
        : `${f}() { :; }`,
    )
    .join("\n");
  const script = `${NO_ROOT_GUARD}
DRY_RUN=""
ISOMUX_DEPS_ONLY=${opts.full || opts.recover ? '""' : "1"}
ISOMUX_DEPS_RECOVER=${opts.recover ? "1" : '""'}
ISOMUX_BUN_ONLY=""
ISOMUX_INSTALL_MODE=host
INSTALL_CALLBACK_URL=""
CONTAINER_DIR="$FIX/no-container"
CONTAINER_UNIT="$FIX/no-container.service"
SERVICE_USER=$(id -un)
CADDYFILE="$FIX/Caddyfile"
UPDATE_STATE_DIR="$FIX/state"
CADDY_SNAPSHOT_FILE=${JSON.stringify(snapshot)}
wait_for_package_manager() { :; }
apt_packages_present() { ${opts.present ? "return 0" : "return 1"}; }
caddy_at_pin() { return 0; }
caddy_serving_claimed_office() { ${opts.claimed ? "return 0" : "return 1"}; }
remove_caddy_apt_source() { :; }
install_github_cli() { :; }
install_caddy_release() { :; }
${opts.recover ? 'apt_fetch() { apt-get "$@"; }; conffile_markers() { :; }' : "apt_install() { :; }"}
# apt's own refresh, without apt_fetch's log file in /tmp.
refresh_apt_lists() { apt-get update; }
${stubs}
${opts.full || opts.recover ? "main" : "deps_only"}
echo SYNC-DONE
`;
  // A file, not -c: the installer is larger than one argument may be.
  writeFileSync(join(fix, "run.sh"), script);
  const child = spawn("bash", [join(fix, "run.sh")], {
    detached: true,
    env: {
      PATH: `${join(fix, "bin")}:${process.env.PATH}`,
      HOME: fix,
      TMPDIR: fix,
      FIX: fix,
      ...(opts.signal ? { BLOCK_APT: "1" } : {}),
      ...(opts.failVerb ? { FAIL_VERB: opts.failVerb } : {}),
      ...(opts.dpkgRc ? { DPKG_RC: String(opts.dpkgRc) } : {}),
      ...(opts.aptRepairs ? { APT_REPAIRS: opts.aptRepairs } : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout!.on("data", (d) => (out += d));
  child.stderr!.on("data", (d) => (out += d));
  const exited = new Promise<{ code: number | null; signal: string | null }>(
    (resolve) => child.on("close", (code, signal) => resolve({ code, signal })),
  );
  let maskedDuringApt: boolean | null = null;
  if (opts.signal) {
    const started = join(fix, "apt-started");
    for (let i = 0; i < 500 && !existsSync(started); i++) await Bun.sleep(10);
    const c = caddyOf(fix);
    maskedDuringApt = existsSync(started) && c.masked && !c.active;
    // The whole group, as systemd stops the unit's control group.
    process.kill(-child.pid!, opts.signal);
  }
  const { code, signal } = await exited;
  return {
    code,
    signal,
    out,
    done: out.includes("SYNC-DONE"),
    maskedDuringApt,
  };
}

const UP: Caddy = { active: true, enabled: true, masked: false };

describe("install.sh dependency sync: a stop signal or a kill while Caddy is masked", () => {
  it("puts a running Caddy back and unmasks it when the sync is stopped", async () => {
    const { fix, snapshot } = box(UP);
    const r = await run(fix, snapshot, { present: false, signal: "SIGTERM" });
    expect(r.maskedDuringApt).toBe(true);
    expect(r.done).toBe(false);
    expect(r.code === 0).toBe(false);
    expect(caddyOf(fix)).toEqual(UP);
    // The restore worked, so no later sync has to finish it.
    expect(existsSync(snapshot)).toBe(false);
  }, 20_000);

  it("after a kill, the next sync puts Caddy back as the killed run found it", async () => {
    const { fix, snapshot } = box(UP);
    const killed = await run(fix, snapshot, {
      present: false,
      signal: "SIGKILL",
    });
    expect(killed.maskedDuringApt).toBe(true);
    expect(killed.signal).toBe("SIGKILL");
    // No handler runs on a kill: the mask stays, and the file says what the
    // killed run found.
    expect(caddyOf(fix)).toEqual({
      active: false,
      enabled: false,
      masked: true,
    });
    expect(existsSync(snapshot)).toBe(true);
    // The retry needs no apt, so install_packages does not touch Caddy.
    const retry = await run(fix, snapshot, { present: true });
    expect({ code: retry.code, done: retry.done }).toEqual({
      code: 0,
      done: true,
    });
    expect(caddyOf(fix)).toEqual(UP);
    expect(existsSync(snapshot)).toBe(false);
  }, 20_000);

  it("keeps the file when the restore fails, so a later sync can still put Caddy back", async () => {
    const { fix, snapshot } = box(UP);
    await run(fix, snapshot, { present: false, signal: "SIGKILL" });
    expect(existsSync(snapshot)).toBe(true);
    const recorded = readFileSync(snapshot, "utf8");
    const failed = await run(fix, snapshot, {
      present: true,
      failVerb: "start",
    });
    expect(failed.done).toBe(false);
    expect(failed.code === 0).toBe(false);
    expect(caddyOf(fix).active).toBe(false);
    expect(readFileSync(snapshot, "utf8")).toBe(recorded);
    const later = await run(fix, snapshot, { present: true });
    expect(later.done).toBe(true);
    expect(caddyOf(fix)).toEqual(UP);
    expect(existsSync(snapshot)).toBe(false);
  }, 20_000);

  it("ignores a snapshot file it cannot read and keeps Caddy as the box has it", async () => {
    // The operator turned Caddy off. The file claims it ran, with one line
    // that is not part of the format.
    const off: Caddy = { active: false, enabled: false, masked: false };
    const { fix, snapshot } = box(off);
    const pwned = join(fix, "pwned");
    writeFileSync(
      snapshot,
      `unit=1\nactive=1\nenabled=1\nmasked=0\n$(touch ${pwned})\n`,
      { mode: 0o600 },
    );
    const r = await run(fix, snapshot, { present: true });
    expect({ code: r.code, done: r.done }).toEqual({ code: 0, done: true });
    expect(caddyOf(fix)).toEqual(off);
    expect(existsSync(pwned)).toBe(false);
    expect(existsSync(snapshot)).toBe(false);
  }, 20_000);
});

describe("install.sh dependency sync: an operator's mask", () => {
  it("stays on a claimed office, where the package step leaves Caddy alone", async () => {
    const masked: Caddy = { active: false, enabled: false, masked: true };
    const { fix, snapshot } = box(masked);
    const r = await run(fix, snapshot, { present: false, claimed: true });
    expect({ code: r.code, done: r.done }).toEqual({ code: 0, done: true });
    expect(caddyOf(fix)).toEqual(masked);
  }, 20_000);

  it("is put back on an unclaimed office, where the package step drops it", async () => {
    const masked: Caddy = { active: false, enabled: false, masked: true };
    const { fix, snapshot } = box(masked);
    const r = await run(fix, snapshot, { present: false });
    expect({ code: r.code, done: r.done }).toEqual({ code: 0, done: true });
    // The package step unmasked it on its way (the condition under test).
    const events = readFileSync(join(fix, "events"), "utf8");
    expect(events).toContain("systemctl unmask caddy");
    expect(caddyOf(fix)).toEqual(masked);
  }, 20_000);
});

describe("install.sh full install", () => {
  it("drops a snapshot file a dependency sync left, since it brings Caddy up itself", async () => {
    const { fix, snapshot } = box(UP);
    writeFileSync(snapshot, "unit=1\nactive=0\nenabled=0\nmasked=0\n", {
      mode: 0o600,
    });
    expect(MAIN_STEPS).toContain("configure_caddy");
    const r = await run(fix, snapshot, { present: false, full: true });
    expect({ code: r.code, done: r.done }).toEqual({ code: 0, done: true });
    expect(existsSync(snapshot)).toBe(false);
  }, 20_000);
});

// The updater's resume runs it after a power cut (scripts/update.sh).
describe("install.sh ISOMUX_DEPS_RECOVER: the repair after a dependency sync that was cut", () => {
  const events = (fix: string) =>
    readFileSync(join(fix, "events"), "utf8").trim().split("\n");

  it("finishes dpkg's half-installed packages while Caddy is still masked, then puts Caddy back", async () => {
    const { fix, snapshot } = box(UP);
    await run(fix, snapshot, { present: false, signal: "SIGKILL" });
    expect(caddyOf(fix).masked).toBe(true);
    rmSync(join(fix, "events"));

    const r = await run(fix, snapshot, { present: false, recover: true });
    expect({ code: r.code, done: r.done }).toEqual({ code: 0, done: true });
    expect(caddyOf(fix)).toEqual(UP);
    expect(existsSync(snapshot)).toBe(false);
    const did = events(fix);
    const dpkg = did.findIndex((l) => /^dpkg .*--configure -a/.test(l));
    expect(dpkg).toBeGreaterThan(-1);
    // No question can hold the boot: no debconf dialog, no conffile prompt.
    expect(did[dpkg]).toContain("--force-confold");
    expect(did[dpkg]).toEndWith("frontend=noninteractive");
    expect(did.indexOf("systemctl unmask caddy")).toBeGreaterThan(dpkg);
    // A repair, with no network: it installs nothing.
    expect(did.filter((l) => l.startsWith("apt-get"))).toEqual([]);
  }, 20_000);

  it("puts Caddy back also when dpkg fails", async () => {
    const { fix, snapshot } = box(UP);
    await run(fix, snapshot, { present: false, signal: "SIGKILL" });
    const r = await run(fix, snapshot, {
      present: false,
      recover: true,
      dpkgRc: 1,
    });
    expect(r.code).toBeGreaterThan(0);
    expect(caddyOf(fix)).toEqual(UP);
  }, 20_000);

  const cutBox = async (cuts: readonly Cut[]) => {
    const b = box(UP);
    await run(b.fix, b.snapshot, { present: false, signal: "SIGKILL" });
    for (const c of cuts) writeFileSync(join(b.fix, c), "");
    rmSync(join(b.fix, "events"));
    return b;
  };

  for (const [what, cuts, named] of [
    ["a half unpacked new package", ["half-new"], false],
    ["a half unpacked upgrade", ["half-upgrade"], true],
    ["a package without its dependency", ["no-dependency"], false],
    ["an upgrade and a dependency", ["half-upgrade", "no-dependency"], true],
  ] as const)
    it(`repairs ${what} while Caddy is still masked, and removes no package`, async () => {
      const { fix, snapshot } = await cutBox(cuts);
      const r = await run(fix, snapshot, { present: false, recover: true });
      expect({ code: r.code, done: r.done }).toEqual({ code: 0, done: true });
      expect(cuts.filter((c) => existsSync(join(fix, c)))).toEqual([]);
      expect(caddyOf(fix)).toEqual(UP);
      const did = events(fix);
      const installs = did.filter((l) => /^apt-get .*\binstall\b/.test(l));
      expect(installs.some((l) => l.includes("--reinstall"))).toBe(named);
      // Without it, apt may repair by a removal of the member's packages.
      for (const l of installs) expect(l).toContain("--no-remove");
      expect(did.indexOf("systemctl unmask caddy")).toBeGreaterThan(
        did.lastIndexOf(installs.at(-1)!),
      );
    }, 20_000);

  for (const [why, aptRepairs] of [
    ["fails", "fails"],
    ["changes nothing", "no"],
  ] as const)
    it(`reports a half unpacked package when apt ${why}, and puts Caddy back`, async () => {
      const { fix, snapshot } = await cutBox(["half-upgrade"]);
      const r = await run(fix, snapshot, {
        present: false,
        recover: true,
        aptRepairs,
      });
      expect(r.code).toBeGreaterThan(0);
      expect(caddyOf(fix)).toEqual(UP);
      expect(existsSync(snapshot)).toBe(false);
    }, 20_000);

  it("leaves Caddy as it is when no sync was cut", async () => {
    const off: Caddy = { active: false, enabled: false, masked: false };
    const { fix, snapshot } = box(off);
    const r = await run(fix, snapshot, { present: false, recover: true });
    expect({ code: r.code, done: r.done }).toEqual({ code: 0, done: true });
    expect(caddyOf(fix)).toEqual(off);
  }, 20_000);
});

describe("install.sh and an interrupted update", () => {
  const journal = (fix: string) => join(fix, "state", "update-journal");

  it("a full install drops the update's journal before it changes the checkout", async () => {
    // The journal would take the fresh install back to the old release at the
    // next boot, or in the middle of the install: a resume that failed runs
    // again every few minutes.
    const { fix, snapshot } = box(UP);
    writeFileSync(journal(fix), `commit=${"a".repeat(40)}\nbun=\n`);
    const r = await run(fix, snapshot, { present: false, full: true });
    expect({ code: r.code, done: r.done }).toEqual({ code: 0, done: true });
    expect(
      readFileSync(join(fix, "events"), "utf8")
        .split("\n")
        .filter((l) => l.endsWith(" a journal")),
    ).toEqual([
      "fetch_isomux without a journal",
      "install_service without a journal",
    ]);
    expect(existsSync(journal(fix))).toBe(false);
  }, 20_000);

  // The first update that carries the resume is run by an older updater: only
  // the target's dependency sync can arm it, before that updater's checkout.
  function trustRepo(fix: string, updater: string): void {
    const src = join(fix, "src");
    mkdirSync(join(src, "scripts"), { recursive: true });
    writeFileSync(join(src, "scripts", "update.sh"), updater);
    const r = spawnSync(
      "bash",
      [
        "-ec",
        `cd "${src}"
git init -q -b main && git add . && git -c user.name=T -c user.email=t@t commit -qm c && git tag v2026.7.20
git init -q --bare "${fix}/state/trust.git"
git -C "${fix}/state/trust.git" fetch -q "${src}" refs/tags/v2026.7.20:refs/tags/v2026.7.20`,
      ],
      { encoding: "utf8" },
    );
    if (r.status !== 0) throw new Error(r.stderr);
  }

  it("a dependency sync arms the target updater's resume before the package step", async () => {
    const { fix, snapshot } = box(UP);
    trustRepo(
      fix,
      `#!/usr/bin/env bash\necho "updater $*" >> "${fix}/events"\n`,
    );
    const r = await run(fix, snapshot, { present: false });
    expect({ code: r.code, done: r.done }).toEqual({ code: 0, done: true });
    const did = events(fix);
    const armed = did.indexOf("updater --arm-resume");
    expect(armed).toBeGreaterThan(-1);
    const apt = did.findIndex((l) => l.startsWith("apt-get"));
    expect(apt).toBeGreaterThan(armed);
    expect(did.indexOf("systemctl mask caddy")).toBeGreaterThan(armed);
  }, 20_000);

  it("a dependency sync that cannot arm the resume warns and goes on", async () => {
    const { fix, snapshot } = box(UP);
    trustRepo(
      fix,
      `#!/usr/bin/env bash\necho "updater $*" >> "${fix}/events"\nexit 1\n`,
    );
    const r = await run(fix, snapshot, { present: true });
    // The condition: it tried.
    expect(events(fix)).toContain("updater --arm-resume");
    expect({ code: r.code, done: r.done }).toEqual({ code: 0, done: true });
    expect(r.out).toMatch(/ISOMUX_UPDATE_WARNING=\S/);
  }, 20_000);

  function events(fix: string): string[] {
    return readFileSync(join(fix, "events"), "utf8").trim().split("\n");
  }
});

it("loads the installer with the root guard of deps_only removed", () => {
  expect(DEFINITIONS.split(ROOT_GUARD).length).toBe(2);
  expect(NO_ROOT_GUARD.includes(ROOT_GUARD)).toBe(false);
  expect(MAIN_STEPS.length).toBeGreaterThan(20);
});
