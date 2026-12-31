// deploy/install.sh install_updater - the root-owned record of the installed
// release that scripts/update.sh bases its downgrade refusal on. The function
// runs in bash with its system paths (/etc unit and polkit files) redirected
// into a temp dir and systemctl stubbed; the release refs come from a local
// bare origin. Nothing outside the temp dir is touched.

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
  existsSync,
  statSync,
} from "fs";
import { spawnSync } from "child_process";
import { tmpdir } from "os";
import { join } from "path";

const INSTALL_SH = new URL("./install.sh", import.meta.url).pathname;

let base: string;
let origin: string;
let stateDir: string;

function git(cwd: string, cmd: string): void {
  const r = spawnSync("sh", ["-c", cmd], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd} failed: ${r.stderr}`);
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "isomux-install-updater-test-"));
  const src = join(base, "src");
  mkdirSync(join(src, "scripts"), { recursive: true });
  git(
    src,
    "git init -q -b main && git config user.email t@t && git config user.name T",
  );
  writeFileSync(join(src, "scripts", "update.sh"), "# fake updater\n");
  git(src, "git add . && git commit -qm c1 && git tag -a v2026.7.18 -m c1");
  writeFileSync(join(src, "app.txt"), "new\n");
  git(src, "git add . && git commit -qm c2 && git tag -a v2026.7.20 -m c2");
  origin = join(base, "origin.git");
  git(base, `git clone -q --bare ${src} ${origin}`);
  stateDir = join(base, "update-state");
  mkdirSync(join(base, "sbin"));
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

function runInstallUpdater(ref: string): string {
  const script = `
set -Eeuo pipefail
log() { echo "LOG: $*"; }
die() { echo "DIE: $*"; exit 1; }
step() { :; }
eval "$(sed -n '/^drop_torn_git()/,/^}$/p' "$INSTALL_SH")"
eval "$(sed -n '/^install_updater()/,/^}$/p' "$INSTALL_SH")"
eval "$(sed -n '/^write_update_unit()/,/^}$/p' "$INSTALL_SH")"
eval "$(sed -n '/^install_rescue_command()/,/^ISOMUX_RESCUE_ROOT_SH$/p' "$INSTALL_SH"; echo "}")"
# The member OS user command has its own test; here it only must not stop
# install_updater.
install_member_user_command() { :; }
reroot() { if [[ $1 == /etc/* ]]; then echo "$BASE/root$1"; else echo "$1"; fi; }
write_file() {
  local path
  path=$(reroot "$1")
  mkdir -p "$(dirname "$path")"
  cat >"$path"
  chmod "$2" "$path"
}
install() {
  local args=() a
  for a in "$@"; do args+=("$(reroot "$a")"); done
  command install "\${args[@]}"
}
systemctl() { :; }
DRY_RUN=""
UPDATE_CONF=$BASE/etc/isomux/update.conf
UPDATE_UNIT=$BASE/root/etc/systemd/system/isomux-update@.service
UPDATE_STATE_DIR=$BASE/update-state
UPDATER_PATH=$BASE/sbin/isomux-update
RESCUE_PATH=$BASE/sbin/isomux-rescue
ISOMUX_REPO=$BASE/origin.git
ISOMUX_REF=$REF
INSTALL_DIR=$BASE/checkout
SERVICE_USER=isomux
SERVICE_HOME=$BASE/home
install_updater
echo INSTALLED
`;
  const r = spawnSync("bash", ["-c", script], {
    env: { PATH: process.env.PATH ?? "", INSTALL_SH, BASE: base, REF: ref },
    encoding: "utf8",
  });
  const out = `${r.stdout}${r.stderr}`;
  // The enabling condition: the function ran to the end and installed the
  // updater, so an absent record is the function's choice.
  expect(out).toContain("INSTALLED");
  expect(existsSync(join(base, "sbin", "isomux-update"))).toBe(true);
  return out;
}

const recordPath = () => join(stateDir, "installed-release");

describe("install.sh install_updater installed-release record", () => {
  // Root-owned for the updater's reason: the service user can edit the
  // checkout (task cdd7883d).
  it("puts the rescue command next to the updater, byte for byte and executable", () => {
    runInstallUpdater("v2026.7.18");
    const path = join(base, "sbin", "isomux-rescue");
    expect(readFileSync(path, "utf8")).toBe(
      readFileSync(
        new URL("../scripts/rescue-root.sh", import.meta.url),
        "utf8",
      ),
    );
    expect(statSync(path).mode & 0o777).toBe(0o755);
  });

  it("a release ref is recorded, also over a record of a newer release", () => {
    mkdirSync(stateDir, { mode: 0o700 });
    writeFileSync(recordPath(), "v2026.7.20\n");
    runInstallUpdater("v2026.7.18");
    expect(readFileSync(recordPath(), "utf8").trim()).toBe("v2026.7.18");
  });

  // A stop signal runs the update's rollback (scripts/update.sh on_signal),
  // and systemd SIGKILLs it at the unit's stop timeout. The longest
  // rollback, fail_ready, waits up to 60 s for the stop and 90 s for
  // readiness, plus an install and a UI build.
  it("gives the update unit a stop timeout a rollback fits in", () => {
    runInstallUpdater("v2026.7.18");
    const unit = readFileSync(
      join(base, "root/etc/systemd/system/isomux-update@.service"),
      "utf8",
    );
    const m = /^TimeoutStopSec=(\d+)(s|min)?$/m.exec(unit);
    const seconds = m ? Number(m[1]) * (m[2] === "min" ? 60 : 1) : NaN;
    expect(seconds).toBeGreaterThanOrEqual(300);
    expect(/^ExecStart=(.*)$/m.exec(unit)?.[1]).toBe(
      `${join(base, "sbin", "isomux-update")} %i`,
    );
    // A killed updater's update is finished or taken back with no restart of
    // the machine.
    expect(/^OnFailure=(.*)$/m.exec(unit)?.[1]).toBe(
      "isomux-update-resume.service",
    );
  });

  it("a ref that is not a release leaves the record as it is", () => {
    mkdirSync(stateDir, { mode: 0o700 });
    writeFileSync(recordPath(), "v2026.7.20\n");
    runInstallUpdater("main");
    expect(readFileSync(recordPath(), "utf8").trim()).toBe("v2026.7.20");
  });
});
