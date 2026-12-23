// deploy/install.sh dependency sync under a stop signal or a kill (task
// 6c29eab5, finding F4 of formal/update). The whole installer is loaded minus
// its final `main "$@"`, so the top-level traps are the real ones, and
// install_packages, snapshot_caddy_state, restore_caddy_state and deps_only
// run for real. A stateful systemctl stub holds Caddy's active, enabled and
// masked state; `apt-get update` is where the sync waits while Caddy is
// masked. The run is its own process group, and a stop signal goes to the
// whole group, the way isomux-update@.service stops its control group.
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
import { spawn } from "child_process";

const SOURCE = readFileSync(new URL("./install.sh", import.meta.url), "utf8");
const DEFINITIONS = SOURCE.slice(0, SOURCE.lastIndexOf('\nmain "$@"'));
// deps_only refuses a non-root run; a test process is never root.
const ROOT_GUARD = '[[ $EUID -eq 0 ]] || die "ISOMUX_DEPS_ONLY needs root';
const NO_ROOT_GUARD = DEFINITIONS.replace(
  ROOT_GUARD,
  'true || die "ISOMUX_DEPS_ONLY needs root',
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
  stub(
    bin,
    "apt-get",
    `printf 'apt-get %s\\n' "$*" >> "$FIX/events"
if [[ -n \${BLOCK_APT:-} ]]; then : > "$FIX/apt-started"; exec sleep 30; fi
exit 0`,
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
    .map((f) => `${f}() { :; }`)
    .join("\n");
  const script = `${NO_ROOT_GUARD}
DRY_RUN=""
ISOMUX_DEPS_ONLY=${opts.full ? '""' : "1"}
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
apt_install() { :; }
# apt's own refresh, without apt_fetch's log file in /tmp.
refresh_apt_lists() { apt-get update; }
${stubs}
${opts.full ? "main" : "deps_only"}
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

it("loads the installer with the root guard of deps_only removed", () => {
  expect(DEFINITIONS.split(ROOT_GUARD).length).toBe(2);
  expect(NO_ROOT_GUARD.includes(ROOT_GUARD)).toBe(false);
  expect(MAIN_STEPS.length).toBeGreaterThan(20);
});
