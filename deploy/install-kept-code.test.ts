// deploy/install.sh keeps code that it replaces, or that an updater from before
// task c2cd1f7f replaces: that updater runs the target's dependency sync before
// its checkout, and knows no branch. The whole installer is loaded minus its
// final `main "$@"`; the steps of the sync that touch the machine are stubs,
// git and the outcome note are real.
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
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
import { spawnSync } from "child_process";

const SOURCE = readFileSync(new URL("./install.sh", import.meta.url), "utf8");
const DEFINITIONS = SOURCE.slice(0, SOURCE.lastIndexOf('\nmain "$@"'));
const OLD = "v2026.7.18";
const NEW = "v2026.7.20";

const root = mkdtempSync(join(tmpdir(), "isomux-kept-code-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let base: string;
let origin: string;
let checkout: string;

function sh(cwd: string, cmd: string): string {
  const r = spawnSync("bash", ["-c", cmd], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd}: ${r.stderr}`);
  return r.stdout.trim();
}
const at = (rev: string) => sh(checkout, `git rev-parse '${rev}^{commit}'`);
const kept = (commit: string) => `before-update-${commit.slice(0, 7)}`;
function branches(): Record<string, string> {
  const out = sh(
    checkout,
    "git for-each-ref --format='%(refname:lstrip=2) %(objectname)' 'refs/heads/before-update-*'",
  );
  return Object.fromEntries(
    out
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split(" ") as [string, string]),
  );
}

// An office at the older of two releases, whose origin's main is past both.
beforeEach(() => {
  base = mkdtempSync(join(root, "box-"));
  const src = join(base, "src");
  mkdirSync(join(src, "scripts"), { recursive: true });
  sh(src, "git init -q -b main");
  sh(src, "git config user.email t@t && git config user.name T");
  writeFileSync(join(src, "scripts", "update.sh"), "# updater\n");
  for (const name of [OLD, NEW, "later"]) {
    writeFileSync(join(src, "app.txt"), `${name}\n`);
    sh(src, `git add . && git commit -qm ${name}`);
    if (name !== "later") sh(src, `git tag -a ${name} -m ${name}`);
  }
  sh(base, "git clone -q --bare src origin.git");
  origin = `file://${join(base, "origin.git")}`;
  sh(base, `git clone -q ${origin} checkout`);
  checkout = join(base, "checkout");
  sh(checkout, "git config user.email t@t && git config user.name T");
  sh(checkout, `git checkout -q --detach ${OLD}`);
  mkdirSync(join(base, "bin"));
  writeFileSync(join(base, "bin", "apt-get"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(base, "bin", "apt-get"), 0o755);
});
function ownCommit(): string {
  writeFileSync(join(checkout, "own.txt"), "own\n");
  sh(checkout, "git add own.txt && git commit -qm own");
  return at("HEAD");
}

function run(
  steps: string,
  env: Record<string, string> = {},
): { code: number | null; out: string } {
  writeFileSync(
    join(base, "run.sh"),
    `${DEFINITIONS}
trap - ERR EXIT
as_service_user() { "$@"; }
INSTALL_DIR=${checkout}
SERVICE_USER=$(id -un)
UPDATE_STATE_DIR=${join(base, "private")}
UPDATE_OUTCOME_FILE=${join(base, "public", "outcome.json")}
ISOMUX_REPO=${origin}
${steps}
echo DONE
`,
  );
  const r = spawnSync("bash", [join(base, "run.sh")], {
    cwd: base,
    env: {
      PATH: `${join(base, "bin")}:${process.env.PATH ?? ""}`,
      HOME: base,
      TMPDIR: base,
      ...env,
    },
    encoding: "utf8",
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

// The dependency sync of NEW, as an updater runs it: `branch` is what the
// updater kept ("" for nothing), undefined for an updater that knows none.
function sync(branch?: string) {
  mkdirSync(join(base, "private"), { recursive: true });
  writeFileSync(
    join(base, "private", "status.json"),
    JSON.stringify({ target: NEW }),
  );
  const machine = [
    "hand_over_old_updater",
    "configure_needrestart",
    "arm_update_resume",
    "snapshot_caddy_state",
    "install_packages",
    "restore_caddy_state",
    "converge_bun",
    "configure_oom_protection",
    "install_rescue_command",
    "install_member_user_command",
    "install_browser",
    "configure_codex_sandbox",
    "configure_bwrap_apparmor",
    "configure_app_sandbox",
    "configure_user_manager",
    "unlink_bundled_claude",
    "refresh_hosted_tls_renewal",
    "install_office_down_page",
    "migrate_managed_caddyfile",
    "write_loopback_bind_if_proxied",
  ];
  return run(
    `for f in ${machine.join(" ")}; do
  declare -F "$f" >/dev/null || { echo "NO SUCH STEP: $f"; exit 9; }
  eval "$f() { :; }"
done
die() { echo "DIE: $*"; [[ $* == *root* ]] || exit 1; }
CADDYFILE=${join(base, "no-caddyfile")}
UPDATE_UNIT=${join(base, "no-unit")}
PROGRESS_FILE_PUBLIC=${join(base, "no-progress")}
FAILURE_SENTINEL=""
deps_only`,
    {
      ISOMUX_DEPS_ONLY: "1",
      ...(branch === undefined ? {} : { ISOMUX_KEPT_BRANCH: branch }),
    },
  );
}
// The lines that the Updates page shows after the update.
function notes(): string[] {
  const path = join(base, "public", "outcome.json");
  return existsSync(path)
    ? (JSON.parse(readFileSync(path, "utf8")) as { messages: string[] })
        .messages
    : [];
}

describe("the dependency sync under an updater that keeps no code itself", () => {
  it("keeps the owner's commits in a branch and tells its name", () => {
    const own = ownCommit();
    const r = sync();
    expect({ code: r.code, out: r.out }).toMatchObject({ code: 0 });
    expect(r.out).toContain("DONE");
    expect(branches()).toEqual({ [kept(own)]: own });
    expect(notes().filter((m) => m.includes(kept(own)))).toHaveLength(1);
    // The updater does the checkout, after the sync.
    expect(at("HEAD")).toBe(own);
  });

  it("does nothing on a box at a release", () => {
    const r = sync();
    expect({ code: r.code, out: r.out }).toMatchObject({ code: 0 });
    expect(branches()).toEqual({});
    expect(notes()).toEqual([]);
  });

  // An office installed from main between two releases: the updater has put
  // the target's tag in the checkout by now, and the target holds its commit.
  it("does nothing on a commit that the next release holds", () => {
    sh(checkout, `git tag -d ${OLD}`);
    const r = sync();
    expect({ code: r.code, out: r.out }).toMatchObject({ code: 0 });
    expect(branches()).toEqual({});
    expect(notes()).toEqual([]);
  });

  it("warns when the branch cannot be made, and the sync goes on", () => {
    const own = ownCommit();
    sh(checkout, `git branch ${kept(own)}/x ${OLD}`);
    const r = sync();
    expect({ code: r.code, out: r.out }).toMatchObject({ code: 0 });
    expect(r.out).toContain("DONE");
    expect(r.out).toMatch(/^.*warning: .*before-update-/m);
  });
});

describe("the dependency sync under an updater that names its branch", () => {
  it("tells the name and makes no branch itself; with nothing kept it tells nothing", () => {
    const own = ownCommit();
    let r = sync("");
    expect({ code: r.code, out: r.out }).toMatchObject({ code: 0 });
    expect(notes()).toEqual([]);
    r = sync(kept(own));
    expect({ code: r.code, out: r.out }).toMatchObject({ code: 0 });
    expect(notes().filter((m) => m.includes(kept(own)))).toHaveLength(1);
    expect(branches()).toEqual({});
  });

  it("does not repeat a name of another form", () => {
    ownCommit();
    for (const name of [
      "main",
      "before-update-0123456; id",
      "before-update-012345",
      "before-update-0123456\nsecond line",
    ]) {
      const r = sync(name);
      expect([name, r.code]).toEqual([name, 0]);
      expect([name, notes()]).toEqual([name, []]);
      expect([name, branches()]).toEqual([name, {}]);
    }
  });
});

describe("a new run of the installer over an existing office", () => {
  const install = (ref: string) => {
    const r = run(`ISOMUX_REF=${ref}\nfetch_isomux`);
    expect({ code: r.code, out: r.out }).toMatchObject({ code: 0 });
    return r.out;
  };

  it("keeps the owner's commits in a branch before its checkout, and says so", () => {
    const own = ownCommit();
    const out = install(NEW);
    expect(at("HEAD")).toBe(at(NEW));
    expect(branches()).toEqual({ [kept(own)]: own });
    expect(out).toContain(kept(own));
  });

  // Some offices follow main with the installer: no branch for each run.
  it("makes no branch from a release or from a commit of its repository", () => {
    install(NEW);
    install("main");
    expect(at("HEAD")).toBe(at("origin/main"));
    // main went on, and the office is one commit behind it.
    const src = join(base, "src");
    writeFileSync(join(src, "app.txt"), "main\n");
    sh(src, "git commit -qam main && git push -q ../origin.git main");
    install("main");
    expect(at("HEAD")).toBe(sh(src, "git rev-parse main"));
    expect(branches()).toEqual({});
  });

  it("a first install has nothing to keep", () => {
    rmSync(checkout, { recursive: true });
    install(NEW);
    expect(at("HEAD")).toBe(at(NEW));
    expect(branches()).toEqual({});
  });
});
