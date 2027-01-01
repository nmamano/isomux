// scripts/update.sh keeps the commits that it replaces: before its first
// change it makes the branch before-update-<7> at the old commit, when that
// commit holds work that is in neither the target nor a release (task
// c2cd1f7f).
import { beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import {
  buildFixture,
  buildSteps,
  fx,
  head,
  progress,
  readJournal,
  runUpdate,
  serviceOps,
  sh,
  status,
  useUpdateFixture,
} from "./update-sh-fixture.ts";
import { TAG, writeJournal } from "./update-sh-boot.ts";

useUpdateFixture();

const OLDER = "v2026.7.18";

// A commit of the owner on what the checkout is at. Returns its hash.
let made = 0;
async function ownCommit(): Promise<string> {
  writeFileSync(join(fx.repo, "own.txt"), `own ${made++}\n`);
  await sh(fx.repo, "git add own.txt && git commit -qm own");
  return await sh(fx.repo, "git rev-parse HEAD");
}
const kept = (commit: string) => `before-update-${commit.slice(0, 7)}`;
// Each branch in which an update kept something, with its commit.
async function branches(): Promise<Record<string, string>> {
  const out = await sh(
    fx.repo,
    "git for-each-ref --format='%(refname:lstrip=2) %(objectname)' 'refs/heads/before-update-*'",
  );
  return Object.fromEntries(
    out
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split(" ") as [string, string]),
  );
}
// The run changed nothing: the owner's code runs and no record says that an
// update is in flight.
async function expectUntouched(own: string): Promise<void> {
  expect(await sh(fx.repo, "git rev-parse HEAD")).toBe(own);
  expect(buildSteps()).toEqual([]);
  expect(serviceOps()).toEqual([]);
  expect(readJournal()).toBeNull();
  expect(status().result).toBe("failed");
  expect(progress().phases?.map(([p]) => p)).not.toContain("deps");
}

describe("update.sh keeps the commits it replaces", () => {
  beforeEach(() => buildFixture({}));

  it("in a branch at the old commit, named before the first change and in the final status", async () => {
    const own = await ownCommit();
    const r = await runUpdate([TAG]);
    expect({ code: r.code, out: r.out }).toMatchObject({ code: 0 });
    expect(head()).toBe(fx.newCommit);
    expect(await branches()).toEqual({ [kept(own)]: own });
    // The log says it while the office still runs the old code.
    const named = r.out.indexOf(kept(own));
    expect(named).toBeGreaterThan(-1);
    expect(named).toBeLessThan(r.out.indexOf("--- deps"));
    expect(status().result).toBe("ok");
    expect(status().message).toContain(kept(own));
  });

  it("also when the owner has a branch of their own there, which stays", async () => {
    await sh(fx.repo, "git checkout -q -b mine");
    const own = await ownCommit();
    expect((await runUpdate([TAG])).code).toBe(0);
    expect(head()).toBe(fx.newCommit);
    expect(await branches()).toEqual({ [kept(own)]: own });
    expect(await sh(fx.repo, "git rev-parse refs/heads/mine")).toBe(own);
  });

  // Neither an own tag nor a copy on the remote makes them part of a release.
  it("also with an own tag on them and a copy on the remote", async () => {
    const own = await ownCommit();
    await sh(fx.repo, `git tag v-mine && git tag ${TAG}-custom`);
    await sh(fx.repo, "git push -q origin HEAD:refs/heads/own");
    await sh(fx.repo, "git fetch -q --no-tags origin");
    expect((await runUpdate([TAG])).code).toBe(0);
    expect(await branches()).toEqual({ [kept(own)]: own });
  });

  // isomux-rescue rollback runs the updater like this.
  it("also on the way to an older release", async () => {
    await sh(fx.repo, `git tag -a ${OLDER} -m old ${fx.oldCommit}`);
    await sh(fx.repo, "git push -q origin --tags && git fetch -q --tags");
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    const own = await ownCommit();
    const r = await runUpdate([OLDER, "--allow-downgrade"]);
    expect({ code: r.code, out: r.out }).toMatchObject({ code: 0 });
    expect(head()).toBe(fx.oldCommit);
    expect(await branches()).toEqual({ [kept(own)]: own });
  });

  it("makes no branch when nothing is lost: a release, a target that holds the commits, or already on the target", async () => {
    // The old commit is in no release, but the target holds it.
    expect(await sh(fx.repo, "git tag --contains HEAD")).toBe("");
    expect((await runUpdate([TAG])).code).toBe(0);
    expect(await branches()).toEqual({});
    // From a release to another one that does not hold it.
    await sh(fx.repo, `git tag -a ${OLDER} -m old ${fx.oldCommit}`);
    await sh(fx.repo, `git push -q origin ${OLDER}`);
    expect((await runUpdate([OLDER, "--allow-downgrade"])).code).toBe(0);
    expect(head()).toBe(fx.oldCommit);
    // On the target, whose tag the checkout does not know: a repair.
    await sh(fx.repo, `git tag -d ${OLDER} ${TAG}`);
    const r = await runUpdate([OLDER, "--allow-downgrade"]);
    expect({ code: r.code, out: r.out }).toMatchObject({ code: 0 });
    expect(await branches()).toEqual({});
  });

  it("open files still stop the update, before any branch", async () => {
    const own = await ownCommit();
    writeFileSync(join(fx.repo, "app.txt"), "open\n");
    const r = await runUpdate([TAG]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("app.txt");
    await expectUntouched(own);
    expect(await branches()).toEqual({});
  });
});

describe("a branch of that name is there already", () => {
  beforeEach(() => buildFixture({}));

  it("and holds the old commit, as when the owner went on in it: it stays as it is", async () => {
    const own = await ownCommit();
    await sh(fx.repo, `git checkout -q -b ${kept(own)}`);
    const later = await ownCommit();
    await sh(fx.repo, `git checkout -q --detach ${own}`);
    // The owner's own commit there may hold this lock now.
    const lock = join(fx.repo, ".git/refs/heads", `${kept(own)}.lock`);
    writeFileSync(lock, "");
    const r = await runUpdate([TAG]);
    expect({ code: r.code, out: r.out }).toMatchObject({ code: 0 });
    expect(await branches()).toEqual({ [kept(own)]: later });
    expect(existsSync(lock)).toBe(true);
  });

  it("and holds other commits: the update stops before any change and names it", async () => {
    const own = await ownCommit();
    await sh(fx.repo, `git branch ${kept(own)} ${fx.oldCommit}`);
    const r = await runUpdate([TAG]);
    expect(r.code).not.toBe(0);
    expect(status().message).toContain(kept(own));
    await expectUntouched(own);
    expect(await branches()).toEqual({ [kept(own)]: fx.oldCommit });
  });
});

describe("the branch cannot be made", () => {
  beforeEach(() => buildFixture({}));

  it("stops the update before any change", async () => {
    const own = await ownCommit();
    // git has no branch a beside a branch a/b.
    await sh(fx.repo, `git branch ${kept(own)}/x ${fx.oldCommit}`);
    const r = await runUpdate([TAG]);
    expect(r.code).not.toBe(0);
    expect(status().message).toContain(kept(own));
    await expectUntouched(own);
  });

  it("a lock that a cut run left, with no branch, does not stop it", async () => {
    const own = await ownCommit();
    const dir = join(fx.repo, ".git/refs/heads");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${kept(own)}.lock`), "");
    const r = await runUpdate([TAG]);
    expect({ code: r.code, out: r.out }).toMatchObject({ code: 0 });
    expect(await branches()).toEqual({ [kept(own)]: own });
  });
});

describe("an update that does not land the first time", () => {
  it("goes back to the owner's code, and the next one keeps it in the same branch", async () => {
    await buildFixture({ failStarts: 1 });
    const own = await ownCommit();
    const first = await runUpdate([TAG]);
    expect(first.code).not.toBe(0);
    expect(serviceOps()).toEqual(["stop", "start", "stop", "start"]);
    expect(head()).toBe(own);
    expect(await branches()).toEqual({ [kept(own)]: own });
    const again = await runUpdate([TAG]);
    expect({ code: again.code, out: again.out }).toMatchObject({ code: 0 });
    expect(head()).toBe(fx.newCommit);
    expect(await branches()).toEqual({ [kept(own)]: own });
  });

  // An older updater was cut after its checkout: HEAD is the target, and only
  // the journal names the owner's commit.
  it("a run that finds a journal keeps the commit that the journal names", async () => {
    await buildFixture({});
    const own = await ownCommit();
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    writeJournal({ commit: own, phase: "mixed" });
    const r = await runUpdate([TAG]);
    expect({ code: r.code, out: r.out }).toMatchObject({ code: 0 });
    expect(head()).toBe(fx.newCommit);
    expect(await branches()).toEqual({ [kept(own)]: own });
  });
});
