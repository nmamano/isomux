// deploy/install.sh on a box that lost power during the first update that
// carries a resume (task 16627d00): the older updater syncs nothing it
// fetches, so a tag or an object in the checkout and in the updater's own
// repository can be empty. That updater then refuses every release, so the
// installer is the member's way out. Real git, a local origin, no network.
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  chmodSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { spawnSync } from "child_process";

const SOURCE = readFileSync(new URL("./install.sh", import.meta.url), "utf8");
const DEFINITIONS = SOURCE.slice(0, SOURCE.lastIndexOf('\nmain "$@"'));
const OLD = "v2026.7.18";
const TORN = "v2026.7.20";
const LATER = "v2026.7.21";

const root = mkdtempSync(join(tmpdir(), "isomux-torn-git-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function sh(cwd: string, cmd: string): string {
  const r = spawnSync("bash", ["-c", cmd], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd}: ${r.stderr}`);
  return r.stdout.trim();
}
// The updater's two fetches of a release: into its own repository, and into
// the checkout.
const trustFetches = (tag: string) =>
  spawnSync("git", [
    ...["-C", trust, "fetch", "-q", "--depth", "1", origin],
    `refs/tags/${tag}:refs/tags/${tag}`,
  ]).status === 0;
const checkoutFetches = (tag: string) =>
  spawnSync("git", ["-C", checkout, "fetch", "-q", origin, `refs/tags/${tag}`])
    .status === 0;

let base: string;
let origin: string;
let checkout: string;
let trust: string;

// What the older updater's fetch of TORN leaves, before anything is torn.
beforeEach(() => {
  base = mkdtempSync(join(root, "box-"));
  const src = join(base, "src");
  mkdirSync(join(src, "scripts"), { recursive: true });
  sh(
    src,
    "git init -q -b main && git config user.email t@t && git config user.name T",
  );
  writeFileSync(join(src, "scripts", "update.sh"), "# updater\n");
  const release = (tag: string) => {
    writeFileSync(join(src, "app.txt"), `${tag}\n`);
    sh(
      src,
      `git add . && git commit -qm ${tag} && git tag -a ${tag} -m ${tag}`,
    );
  };
  release(OLD);
  sh(base, "git clone -q --bare src origin.git");
  origin = `file://${join(base, "origin.git")}`;
  sh(base, `git clone -q ${origin} checkout && git init -q --bare trust.git`);
  checkout = join(base, "checkout");
  trust = join(base, "trust.git");
  sh(checkout, `git checkout -q --detach ${OLD}`);
  release(TORN);
  sh(src, `git push -q ../origin.git main ${TORN}`);
  expect(trustFetches(TORN)).toBe(true);
  // The updater records a release as a plain tag; the origin has annotated ones.
  sh(
    checkout,
    `git fetch -q ${origin} refs/tags/${TORN} && git update-ref refs/tags/${TORN} FETCH_HEAD^{commit}`,
  );
  release(LATER);
  sh(src, `git push -q ../origin.git main ${LATER}`);
  // Git keeps an empty file on purpose here: "do not repack this pack".
  const packs = join(checkout, ".git", "objects", "pack");
  const pack = readdirSync(packs).find((f) => f.endsWith(".pack"))!;
  writeFileSync(join(packs, pack.replace(/pack$/, "keep")), "");
});

const tear = (path: string) => {
  expect(existsSync(path)).toBe(true);
  chmodSync(path, 0o644);
  truncateSync(path, 0);
};
const objectFile = (dir: string, rev: string) => {
  const sha = sh(dir, `git rev-parse ${rev}`);
  return join(
    dir === checkout ? join(dir, ".git") : dir,
    "objects",
    sha.slice(0, 2),
    sha.slice(2),
  );
};

function install(
  ref: string,
  dryRun = "",
  steps = "fetch_isomux\ninstall_updater",
): { code: number | null; out: string } {
  writeFileSync(
    join(base, "run.sh"),
    `${DEFINITIONS}
trap - ERR EXIT
# runuser -u USER -- CMD...
runuser() { shift 3; "$@"; }
SERVICE_HOME=${base}
write_file() { cat >/dev/null; }
write_update_unit() { :; }
install_rescue_command() { :; }
install_member_user_command() { :; }
systemctl() { :; }
install() { [[ $* == */etc/polkit* ]] || command install "$@"; }
DRY_RUN="${dryRun}"
INSTALL_DIR=${checkout}
SERVICE_USER=$(id -un)
UPDATE_STATE_DIR=${join(base, "state")}
UPDATE_CONF=${join(base, "etc", "update.conf")}
UPDATER_PATH=${join(base, "isomux-update")}
ISOMUX_REPO=${origin}
ISOMUX_REF=${ref}
${steps}
echo INSTALLED
`,
  );
  sh(base, "mkdir -p state && ln -sfn ../trust.git state/trust.git");
  const r = spawnSync("bash", [join(base, "run.sh")], {
    cwd: base,
    env: { PATH: process.env.PATH ?? "", HOME: base, TMPDIR: base },
    encoding: "utf8",
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

describe("a full install over what a power cut in an older updater's fetch left", () => {
  for (const [what, damage] of [
    [
      "empty tags",
      () => {
        tear(join(checkout, ".git", "refs", "tags", TORN));
        tear(join(trust, "refs", "tags", TORN));
      },
    ],
    [
      "whole tags of an empty commit",
      () => {
        tear(objectFile(checkout, `${TORN}^{commit}`));
        tear(objectFile(trust, `${TORN}^{commit}`));
      },
    ],
  ] as const)
    for (const ref of [TORN, LATER])
      it(`${what}: installs ${ref === TORN ? "that" : "a later"} release, and the updater can fetch again`, () => {
        damage();
        // The condition: the older updater can take no release.
        expect(checkoutFetches(LATER)).toBe(false);
        const r = install(ref);
        expect({ code: r.code, out: r.out }).toMatchObject({ code: 0 });
        expect(r.out).toContain("INSTALLED");
        expect(sh(checkout, "git rev-parse HEAD")).toBe(
          sh(join(base, "src"), `git rev-parse ${ref}^{commit}`),
        );
        for (const tag of [TORN, LATER]) {
          expect(trustFetches(tag)).toBe(true);
          expect(checkoutFetches(tag)).toBe(true);
          expect(sh(trust, `git rev-parse ${tag}^{commit}`)).toBe(
            sh(join(base, "src"), `git rev-parse ${tag}^{commit}`),
          );
        }
        sh(checkout, "git fsck --connectivity-only");
        sh(trust, "git fsck --connectivity-only");
      });

  it("works on a whole checkout that the updater updated, and removes nothing", () => {
    const keep = () =>
      readdirSync(join(checkout, ".git", "objects", "pack")).filter((f) =>
        f.endsWith(".keep"),
      );
    expect(keep()).toHaveLength(1);
    const tags = sh(trust, "git show-ref --tags");
    const r = install(TORN);
    expect({ code: r.code, out: r.out }).toMatchObject({ code: 0 });
    expect(keep()).toHaveLength(1);
    expect(sh(trust, "git show-ref --tags")).toBe(tags);
  });

  // The installer runs from /root, which the service user cannot read, and
  // find fails in such a folder.
  it("works from a folder that the service user cannot read", () => {
    tear(join(checkout, ".git", "refs", "tags", TORN));
    const locked = join(base, "locked");
    mkdirSync(locked);
    const r = install(
      TORN,
      "",
      `cd ${locked}\nchmod 000 .\nif ls . 2>/dev/null; then exit 9; fi\nfetch_isomux`,
    );
    chmodSync(locked, 0o755);
    expect({ code: r.code, out: r.out }).toMatchObject({ code: 0 });
    expect(sh(checkout, "git rev-parse HEAD")).toBe(
      sh(join(base, "src"), `git rev-parse ${TORN}^{commit}`),
    );
  });

  // A container install has no checkout, and its updater the same repository.
  it("a container install fetches its release over an empty tag", () => {
    tear(join(trust, "refs", "tags", TORN));
    expect(trustFetches(TORN)).toBe(false);
    const stage = join(base, "stage");
    mkdirSync(stage);
    writeFileSync(join(stage, "install-update-support.sh"), ":\n");
    const commit = sh(join(base, "src"), `git rev-parse ${TORN}^{commit}`);
    const r = install(
      TORN,
      "",
      `CONTAINER_STAGE=${stage}\nCONTAINER_REVISION=${commit}\ncontainer_install_updater`,
    );
    expect({ code: r.code, out: r.out }).toMatchObject({ code: 0 });
    expect(readFileSync(join(stage, "update.sh"), "utf8")).toBe("# updater\n");
    expect(trustFetches(TORN)).toBe(true);
  });

  it("a dry run leaves the damage as it is", () => {
    const tag = join(checkout, ".git", "refs", "tags", TORN);
    const object = objectFile(checkout, `${TORN}^{commit}`);
    tear(tag);
    tear(object);
    const r = install(TORN, "1");
    expect({ code: r.code, out: r.out }).toMatchObject({ code: 0 });
    expect(existsSync(tag)).toBe(true);
    expect(existsSync(object)).toBe(true);
  });
});
