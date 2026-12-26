// scripts/update.sh: the records of the installed and the previous release, the
// downgrade guard that reads them, and the Bun that each release pins.
import { describe, it, expect, beforeEach } from "bun:test";
import {
  writeFileSync,
  mkdirSync,
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
} from "fs";
import { join } from "path";
import {
  buildFixture,
  buildSteps,
  bunDir,
  bunModeInstaller,
  bunPath,
  bunVersion,
  fx,
  head,
  OLD_BUN,
  PIN,
  pinnedRelease,
  readJournal,
  readRecord,
  runUpdate,
  sh,
  status,
  stubCalls,
  useUpdateFixture,
  writeRecord,
} from "./update-sh-fixture.ts";

useUpdateFixture();

describe("update.sh downgrade guard", () => {
  beforeEach(async () => {
    await buildFixture({ readyAfterStarts: 1 });
    // Make the CURRENT checkout the newer commit and target the older tag:
    // tag c1 as an older release on origin, sit at c2.
    await sh(fx.repo, `git tag -a v2026.7.18 -m old ${fx.oldCommit}`);
    await sh(fx.repo, "git push -q origin --tags");
    await sh(fx.repo, "git tag -d v2026.7.18");
    await sh(fx.repo, "git fetch -q --tags origin");
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
  });

  it("refuses without --allow-downgrade, proceeds with it", async () => {
    const refused = await runUpdate(["v2026.7.18"]);
    expect(refused.code).not.toBe(0);
    expect(refused.out).toContain("--allow-downgrade");
    expect(head()).toBe(fx.newCommit);

    const r = await runUpdate(["v2026.7.18", "--allow-downgrade"]);
    expect(r.code).toBe(0);
    expect(head()).toBe(fx.oldCommit);
  });
});

// What an update before the fix leaves behind: the root-owned trust repo
// holds the tag it installed, and no record exists.
async function seedTrust(tag: string): Promise<void> {
  const trust = join(fx.statusDir, "trust.git");
  mkdirSync(fx.statusDir, { recursive: true });
  await sh(fx.base, `git init -q --bare ${trust}`);
  await sh(
    fx.base,
    `git -C ${trust} fetch -q --depth 1 ${join(fx.base, "origin.git")} refs/tags/${tag}:refs/tags/${tag}`,
  );
}

async function ancestry(older: string): Promise<string> {
  return await sh(
    fx.repo,
    `git merge-base --is-ancestor ${older} HEAD && echo ancestor || echo not-ancestor`,
  );
}

// Each leaves the service checkout clean, and each hides the older release
// from the ancestry walk in the checkout. Run as the service user, which
// owns the checkout.
const TAMPERS: Record<string, string> = {
  graft: "git replace --graft HEAD",
  shallow: "git rev-parse HEAD > .git/shallow",
  orphan: "git checkout -q --orphan tamper && git commit -qm orphan",
};

const INSTALLED_UPDATER = "# installed updater marker\n";

describe("update.sh root-side downgrade basis", () => {
  beforeEach(async () => {
    // Same layout as the downgrade guard: v2026.7.18 at c1, v2026.7.20 at
    // c2, the checkout at c2 with both tags.
    await buildFixture({ readyAfterStarts: 1 });
    await sh(fx.repo, `git tag -a v2026.7.18 -m old ${fx.oldCommit}`);
    await sh(fx.repo, "git push -q origin --tags");
    await sh(fx.repo, "git tag -d v2026.7.18");
    await sh(fx.repo, "git fetch -q --tags origin");
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    writeFileSync(join(fx.base, "installed-updater"), INSTALLED_UPDATER);
    expect(await ancestry(fx.oldCommit)).toBe("ancestor");
  });

  // A tamper can leave the checkout on a branch, so git says its commit.
  const atCommit = () => sh(fx.repo, "git rev-parse HEAD");

  async function tamper(name: string): Promise<string> {
    await sh(fx.repo, TAMPERS[name]!);
    // The enabling condition: the checkout passes the clean check, and its
    // history no longer shows the older release.
    expect(await sh(fx.repo, "git status --porcelain")).toBe("");
    expect(await ancestry(fx.oldCommit)).toBe("not-ancestor");
    return await atCommit();
  }

  async function expectRefused(
    r: { code: number; out: string },
    headBefore: string,
  ): Promise<void> {
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("--allow-downgrade");
    expect(status().result).toBe("failed");
    expect(await atCommit()).toBe(headBefore);
    expect(readFileSync(join(fx.base, "installed-updater"), "utf8")).toBe(
      INSTALLED_UPDATER,
    );
    expect(stubCalls().filter((l) => / (stop|start) /.test(l))).toEqual([]);
  }

  for (const name of Object.keys(TAMPERS)) {
    it(`the ${name} tamper does not let an older release pass the record`, async () => {
      writeRecord("v2026.7.20\n");
      const before = await tamper(name);
      await expectRefused(await runUpdate(["v2026.7.18"]), before);
      expect(readRecord()).toBe("v2026.7.20");
    });
  }

  it("a checkout moved to the older release gets no root-side repair of it", async () => {
    writeRecord("v2026.7.20\n");
    // Clean, and the target is now the checkout's own HEAD and tag.
    await sh(fx.repo, "git checkout -q --detach v2026.7.18");
    expect(await sh(fx.repo, "git status --porcelain")).toBe("");
    const r = await runUpdate(["v2026.7.18"]);
    await expectRefused(r, fx.oldCommit);
    // Refused before the target's dependency sync and Bun switch.
    expect(r.out).not.toContain("--- deps");
    expect(readRecord()).toBe("v2026.7.20");
  });

  it("with no record, the trust repo's newest release is the basis, and it is recorded", async () => {
    await seedTrust("v2026.7.20");
    expect(readRecord()).toBeNull();
    const before = await tamper("graft");
    await expectRefused(await runUpdate(["v2026.7.18"]), before);
    expect(readRecord()).toBe("v2026.7.20");
  });

  it("a malformed record is not a basis; the trust repo is", async () => {
    writeRecord("not-a-release\n");
    await seedTrust("v2026.7.20");
    const before = await tamper("graft");
    await expectRefused(await runUpdate(["v2026.7.18"]), before);
  });

  it("an allowed downgrade records the older release", async () => {
    writeRecord("v2026.7.20\n");
    await tamper("graft");
    const r = await runUpdate(["v2026.7.18", "--allow-downgrade"]);
    expect(r.code).toBe(0);
    expect(head()).toBe(fx.oldCommit);
    expect(readRecord()).toBe("v2026.7.18");
  });

  it("a failed update to a newer release does not raise the basis", async () => {
    // v2026.7.21 at c3 and a broken v2026.7.22 at c4, both after c2.
    const scratch = join(fx.base, "scratch");
    await sh(fx.base, `git clone -q ${join(fx.base, "origin.git")} scratch`);
    await sh(scratch, "git config user.email t@t && git config user.name T");
    await sh(scratch, `git checkout -q --detach ${fx.newCommit}`);
    writeFileSync(join(scratch, "app.txt"), "newer\n");
    await sh(scratch, "git commit -qam c3 && git tag -a v2026.7.21 -m c3");
    const c3 = await sh(scratch, "git rev-parse HEAD");
    writeFileSync(join(scratch, "BREAK_BUILD"), "");
    await sh(scratch, "git add . && git commit -qm c4");
    await sh(scratch, "git tag -a v2026.7.22 -m c4");
    await sh(scratch, "git push -q origin --tags");
    await seedTrust("v2026.7.20");

    const failed = await runUpdate(["v2026.7.22"]);
    expect(failed.code).not.toBe(0);
    expect(head()).toBe(fx.newCommit);
    expect(
      await sh(fx.base, `git -C ${join(fx.statusDir, "trust.git")} tag -l`),
    ).toContain("v2026.7.22");

    const r = await runUpdate(["v2026.7.21"]);
    expect(r.code).toBe(0);
    expect(head()).toBe(c3);
    expect(readRecord()).toBe("v2026.7.21");
  });
});

describe("update.sh installed-release record", () => {
  beforeEach(async () => {
    await buildFixture({ readyAfterStarts: 1 });
  });

  it("an update records the release it installed", async () => {
    expect(readRecord()).toBeNull();
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    expect(readRecord()).toBe("v2026.7.20");
  });

  it("a repair of the release the checkout is on records it", async () => {
    await sh(fx.repo, "git fetch -q --tags origin");
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("--- deps");
    expect(readRecord()).toBe("v2026.7.20");
  });

  it("a failed update does not record the release", async () => {
    fx.env.FAIL_STARTS = "99";
    expect((await runUpdate(["v2026.7.20"])).code).not.toBe(0);
    expect(readRecord()).toBeNull();
  });
});

function bunModeLog(): string | null {
  const path = join(fx.base, "bun-mode.log");
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

describe("update.sh side-by-side Bun", () => {
  it("switches to the target's pinned Bun through the target's installer before building it", async () => {
    await buildFixture({ newFiles: pinnedRelease() });
    // An unrelated old version and a file that is not a version: the prune
    // removes the first and never touches the second.
    mkdirSync(join(bunDir(), "0.0.9"), { recursive: true });
    writeFileSync(join(bunDir(), "0.0.9", "bun"), "#!/bin/sh\necho 0.0.9\n");
    writeFileSync(join(bunDir(), "notes.txt"), "kept\n");
    fx.env.DRY_RUN = "1";

    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(bunVersion()).toBe(PIN);
    // Built and started on the new Bun only.
    expect(buildSteps()).toEqual([
      `install ${PIN}`,
      `build ${PIN}`,
      "stop",
      "start",
    ]);
    // The mode, its paths, and a fixed environment (an inherited DRY_RUN
    // would turn the switch into a reported success that did nothing).
    const log = bunModeLog();
    expect(log).toContain("ISOMUX_BUN_ONLY=1\n");
    expect(log).toContain(`LINK=${bunPath()}\n`);
    expect(log).toContain(`DIR=${bunDir()}\n`);
    expect(log).toContain("DRY_RUN=unset\n");
    // The old Bun stays for the next rollback; nothing else of the past does.
    expect(readdirSync(bunDir()).sort()).toEqual([OLD_BUN, PIN, "notes.txt"]);
  });

  it("a failed build switches Bun back before the old code is rebuilt", async () => {
    await buildFixture({ newFiles: pinnedRelease({ BREAK_BUILD: "1" }) });
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(status().result).toBe("failed");
    expect(head()).toBe(fx.oldCommit);
    expect(bunVersion()).toBe(OLD_BUN);
    // The target was built on the new Bun (the switch happened), and the
    // old code was reinstalled and rebuilt on its own Bun.
    expect(buildSteps()).toEqual([
      `install ${PIN}`,
      `build ${PIN}`,
      `install ${OLD_BUN}`,
      `build ${OLD_BUN}`,
    ]);
  });

  it("a failed readiness switches Bun back before the old code restarts", async () => {
    await buildFixture({
      newFiles: pinnedRelease(),
      readyAfterStarts: 2,
    });
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("rolled the code back");
    expect(head()).toBe(fx.oldCommit);
    expect(bunVersion()).toBe(OLD_BUN);
    expect(buildSteps()).toEqual([
      `install ${PIN}`,
      `build ${PIN}`,
      "stop",
      "start",
      "stop",
      `install ${OLD_BUN}`,
      `build ${OLD_BUN}`,
      "start",
    ]);
  });

  it("a failed Bun switch fails the update before the checkout and puts Bun back", async () => {
    // The installer swaps $BUN and then fails, so the updater's own restore
    // is what puts the old Bun back.
    await buildFixture({
      newFiles: pinnedRelease({}, bunModeInstaller({ failAfterSwitch: true })),
    });
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(status().result).toBe("failed");
    expect(bunModeLog()).toContain("ISOMUX_BUN_ONLY=1\n");
    expect(head()).toBe(fx.oldCommit);
    expect(bunVersion()).toBe(OLD_BUN);
    expect(buildSteps()).toEqual([]);
    expect(readJournal()).toBeNull();
  });

  it("never runs a target installer that only mentions the Bun mode", async () => {
    // Running an installer without the mode would run a FULL install on a
    // live box. The update itself goes on, on the installed Bun.
    await buildFixture({
      newFiles: pinnedRelease(
        {},
        `#!/usr/bin/env bash
# ISOMUX_BUN_ONLY=1 installs only the pinned Bun.
# ISOMUX_INSTALL_BUN_MODE_VERSION=1 is the marker the updater looks for.
echo "  ISOMUX_INSTALL_BUN_MODE_VERSION=1"
touch "@BASE@/bun-mode.log"
`,
      ),
    });
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(bunModeLog()).toBeNull();
    expect(bunVersion()).toBe(OLD_BUN);
    // It warns about the mismatch before it touches the checkout.
    const warn = r.out.indexOf(`bun@${PIN}`);
    const checkout = r.out.indexOf("--- checkout");
    expect(warn).toBeGreaterThan(-1);
    expect(checkout).toBeGreaterThan(-1);
    expect(warn).toBeLessThan(checkout);
  });

  it("a box already on the target but on another Bun switches and restarts", async () => {
    // A box an older updater moved to this release, or a member's
    // `bun upgrade`: the release and its dependency record are in place, so
    // only the Bun check can tell this from a no-op.
    await buildFixture({ newFiles: pinnedRelease() });
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    expect(bunVersion()).toBe(PIN);
    // On the target and on its Bun: a no-op.
    const switched = buildSteps().length;
    const noop = await runUpdate(["v2026.7.20"]);
    expect(noop.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(buildSteps()).toHaveLength(switched);
    // Replaced by rename, as `bun upgrade` does, so the file in the Bun
    // directory keeps its bytes.
    writeFileSync(
      `${bunPath()}.upgrade`,
      readFileSync(bunPath(), "utf8").replace(/^V=.*$/m, `V=${OLD_BUN}`),
      { mode: 0o755 },
    );
    renameSync(`${bunPath()}.upgrade`, bunPath());
    expect(bunVersion()).toBe(OLD_BUN);
    const before = buildSteps().length;

    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(head()).toBe(fx.newCommit);
    expect(bunVersion()).toBe(PIN);
    expect(buildSteps().slice(before)).toEqual(["stop", "start"]);
  });
});

// $STATUS_DIR/previous-release names the release the last successful update
// replaced, for `isomux-rescue rollback`. A release this box ran: never one
// the trust repo only fetched.
function previousPath(): string {
  return join(fx.statusDir, "previous-release");
}

function readPrevious(): string | null {
  return existsSync(previousPath())
    ? readFileSync(previousPath(), "utf8").trim()
    : null;
}

describe("update.sh previous-release record", () => {
  beforeEach(async () => {
    await buildFixture({ readyAfterStarts: 1 });
  });

  it("an update from a recorded release records that release", async () => {
    writeRecord("v2026.7.18\n");
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    expect({ installed: readRecord(), previous: readPrevious() }).toEqual({
      installed: "v2026.7.20",
      previous: "v2026.7.18",
    });
  });

  it("an allowed downgrade records the newer release it left, so a rollback can go back up", async () => {
    await sh(fx.repo, `git tag -a v2026.7.18 -m old ${fx.oldCommit}`);
    await sh(fx.repo, "git push -q origin --tags");
    await sh(fx.repo, "git tag -d v2026.7.18");
    await sh(fx.repo, "git fetch -q --tags origin");
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    writeRecord("v2026.7.20\n");
    const r = await runUpdate(["v2026.7.18", "--allow-downgrade"]);
    expect(r.code).toBe(0);
    expect({ installed: readRecord(), previous: readPrevious() }).toEqual({
      installed: "v2026.7.18",
      previous: "v2026.7.20",
    });
  });

  it("without the record, the trust repo's guess is not recorded as a release this box ran", async () => {
    await sh(fx.repo, `git tag -a v2026.7.18 -m old ${fx.oldCommit}`);
    await sh(fx.repo, "git push -q origin --tags");
    await sh(fx.repo, "git tag -d v2026.7.18");
    await seedTrust("v2026.7.18");
    expect(readRecord()).toBeNull();
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    expect({ installed: readRecord(), previous: readPrevious() }).toEqual({
      installed: "v2026.7.20",
      previous: null,
    });
  });

  it("a repair of the release the checkout is on records none", async () => {
    writeRecord("v2026.7.20\n");
    await sh(fx.repo, "git fetch -q --tags origin");
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    expect(readPrevious()).toBeNull();
  });

  it("a failed update records none", async () => {
    writeRecord("v2026.7.18\n");
    fx.env.FAIL_STARTS = "99";
    expect((await runUpdate(["v2026.7.20"])).code).not.toBe(0);
    expect(readPrevious()).toBeNull();
  });
});
