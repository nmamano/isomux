// deploy/install.sh configure_needrestart - the needrestart exclusion that
// keeps a package upgrade (unattended-upgrades runs needrestart after each
// one) from restarting the office's units and cutting every turn in flight
// (task 64773f9d). The step runs against a temp conf.d, and the file it writes
// is then evaluated by perl exactly the way needrestart loads its snippets
// (/etc/needrestart/needrestart.conf: `eval do { local(@ARGV, $/) = $fn; <>}`
// over the sorted conf.d/*.conf, dying on an error) and matched the way
// needrestart decides a restart (the override_rc loop in /usr/sbin/needrestart).
// Nothing is installed. Zero LLM.

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
} from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { spawnSync } from "child_process";

const SRC = readFileSync(new URL("./install.sh", import.meta.url), "utf8");

/** The FIRST definition of a multi-line function, through its closing brace. */
function extract(fn: string): string {
  const start = SRC.search(new RegExp(`^${fn}\\(\\) \\{$`, "m"));
  expect(start).toBeGreaterThanOrEqual(0);
  const end = SRC.indexOf("\n}\n", start);
  expect(end).toBeGreaterThan(start);
  return SRC.slice(start, end + 3);
}

/** The value of the installer's first top-level `NAME=value` line. */
function constant(name: string): string {
  const m = SRC.match(new RegExp(`^${name}=(.*)$`, "m"));
  expect(m).not.toBeNull();
  return m![1];
}

let base: string;

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "isomux-needrestart-test-"));
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

// Runs configure_needrestart (and the installer's real write_file) with the
// conf path moved under `root`. Returns the run's status and output.
function runStep(
  root: string,
  env: Record<string, string> = {},
): { code: number; out: string; conf: string } {
  const conf = join(root, "etc/needrestart/conf.d/zz-isomux.conf");
  const script = `
set -Eeuo pipefail
DRY_RUN=\${DRY_RUN:-}
step() { echo "STEP:$1"; }
log() { echo "LOG: $*"; }
die() { echo "DIE: $*"; exit 1; }
${extract("write_file")}
${extract("configure_needrestart")}
NEEDRESTART_CONF=${JSON.stringify(conf)}
configure_needrestart
echo REACHED-END
`;
  const res = spawnSync("bash", ["-c", script], {
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
  return { code: res.status ?? -1, out: `${res.stdout}${res.stderr}`, conf };
}

// needrestart's view of a conf.d: a base override_rc (a few of its shipped
// defaults), then every *.conf in sorted order, evaluated as needrestart does.
// Prints one `<unit> <restart>` line per unit, 1 = needrestart restarts it,
// then `keys <n>` for the size of the override hash.
const NEEDRESTART_PL = String.raw`
use strict;
use warnings;
our %nrconf;
$nrconf{defno} = 0;
$nrconf{override_rc} = {
    qr(^dbus) => 0,
    qr(^user@\d+\.service) => 0,
    qr(^docker) => 0,
};
my $dir = shift @ARGV;
foreach my $fn (sort <$dir/*.conf>) {
    eval do { local(@ARGV, $/) = $fn; <>};
    die "Error parsing $fn: $@" if($@);
}
foreach my $rc (@ARGV) {
    my $restart = !$nrconf{defno};
    foreach my $re (keys %{$nrconf{override_rc}}) {
        next unless($rc =~ /$re/);
        $restart = $nrconf{override_rc}->{$re};
        last;
    }
    print "$rc ", ($restart ? 1 : 0), "\n";
}
print "keys ", scalar(keys %{$nrconf{override_rc}}), "\n";
`;

function needrestartDecides(
  confDir: string,
  units: string[],
): { code: number; out: string; restart: Map<string, boolean>; keys: number } {
  const pl = join(base, "needrestart-view.pl");
  writeFileSync(pl, NEEDRESTART_PL);
  const res = spawnSync("perl", [pl, confDir, ...units], { encoding: "utf8" });
  const restart = new Map<string, boolean>();
  let keys = -1;
  for (const line of res.stdout.split("\n")) {
    const [name, v] = line.split(" ");
    if (name === "keys") keys = Number(v);
    else if (name) restart.set(name, v === "1");
  }
  return {
    code: res.status ?? -1,
    out: `${res.stdout}${res.stderr}`,
    restart,
    keys,
  };
}

const OFFICE_UNITS = [
  "isomux.service",
  "isomux-member-runner@alice.service",
  "isomux-container.service",
  // The in-UI update runs apt inside this unit: needrestart restarting it
  // would kill the update in the middle of the package step.
  "isomux-update@v2026.12.9.service",
];
const OTHER_UNITS = ["caddy.service", "cron.service", "foo-isomux.service"];

describe("install.sh configure_needrestart", () => {
  it("writes a snippet into needrestart's conf.d that needrestart reads after its own", () => {
    // needrestart reads /etc/needrestart/conf.d/*.conf in sorted order: a
    // file anywhere else, or with another suffix, is never read.
    const path = constant("NEEDRESTART_CONF");
    expect(dirname(path)).toBe("/etc/needrestart/conf.d");
    expect(path.endsWith(".conf")).toBe(true);
  });

  it("keeps needrestart from restarting every office unit, and only those", () => {
    const root = mkdtempSync(join(base, "case-"));
    const r = runStep(root);
    expect(r.code).toBe(0);
    expect(r.out).toContain("REACHED-END");
    // conf.d did not exist: a box without needrestart yet gets the file, and
    // a later install of needrestart finds it.
    expect(existsSync(r.conf)).toBe(true);
    expect(statSync(r.conf).mode & 0o777).toBe(0o644);

    // Another admin snippet sorts before ours and adds its own key.
    writeFileSync(
      join(dirname(r.conf), "50-local.conf"),
      "$nrconf{override_rc}->{qr(^caddy)} = 0;\n",
    );
    const d = needrestartDecides(dirname(r.conf), [
      ...OFFICE_UNITS,
      ...OTHER_UNITS,
      "dbus.service",
    ]);
    expect(d.code).toBe(0);
    for (const u of OFFICE_UNITS)
      expect([u, d.restart.get(u)]).toEqual([u, false]);
    expect(d.restart.get("cron.service")).toBe(true);
    expect(d.restart.get("foo-isomux.service")).toBe(true);
    // The snippet adds its key, never reassigns the hash: needrestart's own
    // defaults and the other snippet's key still hold.
    expect(d.restart.get("dbus.service")).toBe(false);
    expect(d.restart.get("caddy.service")).toBe(false);
    expect(d.keys).toBe(3 + 1 + 1);
  });

  it("writes the same snippet again on a second run, and needrestart still parses it", () => {
    const root = mkdtempSync(join(base, "case-"));
    const first = runStep(root);
    expect(first.code).toBe(0);
    const once = readFileSync(first.conf, "utf8");
    const second = runStep(root);
    expect(second.code).toBe(0);
    expect(readFileSync(second.conf, "utf8")).toBe(once);
    expect(readdirSync(dirname(second.conf))).toEqual(["zz-isomux.conf"]);
    const d = needrestartDecides(dirname(second.conf), ["isomux.service"]);
    expect(d.code).toBe(0);
    expect(d.restart.get("isomux.service")).toBe(false);
    expect(d.keys).toBe(3 + 1);
  });

  it("writes nothing on a dry run", () => {
    const root = mkdtempSync(join(base, "case-"));
    const r = runStep(root, { DRY_RUN: "1" });
    expect(r.code).toBe(0);
    expect(r.out).toContain("REACHED-END");
    expect(existsSync(join(root, "etc"))).toBe(false);
  });

  it("fails when the snippet cannot be written", () => {
    // A conf.d that cannot be created: the step reports it, so a full
    // install stops and a dependency sync warns (install-deps-mode.test.ts).
    const root = join(base, "no-dir");
    writeFileSync(root, "a file, not a directory\n");
    const r = runStep(root);
    expect(r.code).not.toBe(0);
    expect(r.out).not.toContain("REACHED-END");
  });
});

describe("install.sh runs the exclusion before its own package step", () => {
  // install_packages runs apt, and apt runs needrestart: the exclusion must be
  // on disk first, so the installer's own upgrade (an installer re-run on a
  // live box, or the first update that carries this step) restarts nothing.
  function bodyOf(header: string): string[] {
    const start = SRC.lastIndexOf(`\n${header}\n`);
    expect(start).toBeGreaterThanOrEqual(0);
    const stop = SRC.indexOf(
      header.endsWith("(") ? "\n)\n" : "\n}\n",
      start + 1,
    );
    expect(stop).toBeGreaterThan(start);
    return SRC.slice(start, stop)
      .split("\n")
      .map((l) => l.trim());
  }

  function before(lines: string[], first: RegExp, then: RegExp) {
    const a = lines.findIndex((l) => first.test(l));
    const b = lines.findIndex((l) => then.test(l));
    expect(a).toBeGreaterThanOrEqual(0);
    expect(b).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(b);
  }

  it("in the full host install", () => {
    // The last main() is the installer's own (install-deps-mode.test.ts).
    before(bodyOf("main() {"), /^configure_needrestart$/, /^install_packages$/);
  });

  it("in a container install", () => {
    before(
      bodyOf("container_main() ("),
      /^configure_needrestart$/,
      /^container_install_packages$/,
    );
  });
});
